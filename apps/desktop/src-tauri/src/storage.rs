use std::{
    ffi::OsString,
    fs, io,
    path::{Path, PathBuf},
    time::Duration,
};

use rusqlite::{Connection, OpenFlags, backup::Backup};
use tauri::{
    Context, Manager, Runtime, plugin::TauriPlugin, utils::config::AppDirectoriesOverride,
};

use crate::core::database::{DATABASE_DIRECTORY, workspace_database_path};

const LEGACY_DATABASE_PATH: &str = "data/workspace.db";

fn debug_override(candidate: Option<OsString>, debug: bool) -> Option<PathBuf> {
    candidate
        .map(PathBuf::from)
        .filter(|path| debug && path.is_absolute())
}

fn project_root() -> &'static Path {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .ancestors()
        .nth(3)
        .expect("desktop crate must be below the project root")
}

/// Release uses the executable-relative path from tauri.conf.json.
pub(super) fn configure<R: Runtime>(context: &mut Context<R>) -> bool {
    if !cfg!(debug_assertions) {
        return false;
    }
    let isolated = debug_override(std::env::var_os("ISLUNE_DATA_DIR"), true);
    let data_dir = isolated
        .clone()
        .unwrap_or_else(|| project_root().join("data"));
    context.config_mut().app.app_directories_override =
        Some(AppDirectoriesOverride::Root(data_dir));
    isolated.is_some()
}

pub(super) fn plugin<R: Runtime>(isolated: bool) -> TauriPlugin<R> {
    // Prepare the directory before the window-state plugin and WebView2 open it.
    tauri::plugin::Builder::new("islune-storage")
        .setup(move |app, _| {
            let data_dir = app.path().app_data_dir()?;
            let legacy = if isolated {
                None
            } else {
                Some(app.path().data_dir()?.join(&app.config().identifier))
            };
            prepare(&data_dir, legacy.as_deref())
                .map_err(|error| format!("无法准备数据目录 {}：{error}", data_dir.display()))?;
            Ok(())
        })
        .build()
}

fn prepare(data_dir: &Path, legacy: Option<&Path>) -> Result<(), Box<dyn std::error::Error>> {
    if !workspace_database_path(data_dir).try_exists()? {
        if data_dir.join(LEGACY_DATABASE_PATH).try_exists()? {
            // Move the closed SQLite database, its WAL and its safety snapshots together.
            fs::rename(data_dir.join("data"), data_dir.join(DATABASE_DIRECTORY))?;
            return Ok(());
        }
        if let Some(legacy) = legacy {
            let source_db = legacy.join(LEGACY_DATABASE_PATH);
            if source_db.try_exists()? {
                return import_legacy(data_dir, legacy, &source_db);
            }
        }
    }
    fs::create_dir_all(data_dir)?;
    Ok(())
}

fn import_legacy(
    data_dir: &Path,
    legacy: &Path,
    source_db: &Path,
) -> Result<(), Box<dyn std::error::Error>> {
    let parent = data_dir.parent().ok_or("数据目录缺少父目录")?;
    fs::create_dir_all(parent)?;
    let stage = tempfile::Builder::new()
        .prefix(".islune-import-")
        .tempdir_in(parent)?;
    for name in [
        "attachments",
        "plugins",
        "sync",
        "backups",
        ".window-state.json",
    ] {
        let source = legacy.join(name);
        if source.try_exists()? {
            copy_entry(&source, &stage.path().join(name))?;
        }
    }

    let target_db = workspace_database_path(stage.path());
    let snapshot_dir = stage.path().join(DATABASE_DIRECTORY);
    fs::create_dir_all(&snapshot_dir)?;
    for entry in fs::read_dir(legacy.join("data"))? {
        let entry = entry?;
        let name = entry.file_name();
        if !matches!(
            name.to_str(),
            Some("workspace.db" | "workspace.db-wal" | "workspace.db-shm" | "workspace.db-journal")
        ) {
            copy_entry(&entry.path(), &snapshot_dir.join(name))?;
        }
    }

    // The online backup includes committed changes in the WAL without copying a live database file.
    let source = Connection::open_with_flags(source_db, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    source.busy_timeout(Duration::from_secs(5))?;
    source.execute_batch("BEGIN; SELECT count(*) FROM sqlite_schema;")?;
    let mut target = Connection::open(target_db)?;
    Backup::new(&source, &mut target)?.run_to_completion(128, Duration::from_millis(2), None)?;
    if target.query_row("PRAGMA quick_check", [], |row| row.get::<_, String>(0))? != "ok" {
        return Err("迁移后的数据库未通过完整性检查".into());
    }
    target.close().map_err(|(_, error)| error)?;

    // Publish only a complete import. An existing nonempty destination must never be overwritten.
    if data_dir.try_exists()? {
        fs::remove_dir(data_dir)?;
    }
    fs::rename(stage.path(), data_dir)?;
    Ok(())
}

fn copy_entry(source: &Path, target: &Path) -> io::Result<()> {
    let kind = fs::symlink_metadata(source)?.file_type();
    if kind.is_dir() {
        fs::create_dir(target)?;
        for entry in fs::read_dir(source)? {
            let entry = entry?;
            copy_entry(&entry.path(), &target.join(entry.file_name()))?;
        }
    } else if kind.is_file() {
        fs::copy(source, target)?;
    } else {
        return Err(io::Error::other(format!(
            "无法导入非普通文件 {}",
            source.display()
        )));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture() -> tempfile::TempDir {
        let test_root = project_root().join(".test-runtime");
        fs::create_dir_all(&test_root).unwrap();
        tempfile::tempdir_in(test_root).unwrap()
    }

    #[test]
    fn renames_the_local_database_directory_with_its_snapshots() {
        let fixture = fixture();
        let root = fixture.path();
        let previous = root.join("data");
        fs::create_dir(&previous).unwrap();
        let db = Connection::open(root.join(LEGACY_DATABASE_PATH)).unwrap();
        db.execute_batch("CREATE TABLE items(id); INSERT INTO items VALUES(1);")
            .unwrap();
        db.close().unwrap();
        fs::write(previous.join("pre-task-list-test.db"), b"snapshot").unwrap();

        prepare(root, None).unwrap();
        prepare(root, None).unwrap();
        assert!(!previous.exists());
        let db = Connection::open(workspace_database_path(root)).unwrap();
        assert_eq!(
            db.query_row("SELECT id FROM items", [], |row| row.get::<_, i64>(0))
                .unwrap(),
            1
        );
        assert_eq!(
            fs::read(root.join(DATABASE_DIRECTORY).join("pre-task-list-test.db")).unwrap(),
            b"snapshot"
        );
    }

    #[test]
    fn imports_wal_and_companion_data_once() {
        let fixture = fixture();
        let legacy = fixture.path().join("legacy");
        let current = fixture.path().join("current");
        fs::create_dir_all(legacy.join("data")).unwrap();
        fs::create_dir(legacy.join("attachments")).unwrap();
        fs::write(legacy.join("attachments/sample"), b"attachment").unwrap();
        fs::create_dir(&current).unwrap();
        let db = Connection::open(legacy.join(LEGACY_DATABASE_PATH)).unwrap();
        db.execute_batch(
            "PRAGMA journal_mode=WAL; CREATE TABLE items(id); INSERT INTO items VALUES(1);",
        )
        .unwrap();
        assert!(legacy.join("data/workspace.db-wal").exists());

        prepare(&current, Some(&legacy)).unwrap();
        db.execute("INSERT INTO items VALUES(2)", []).unwrap();
        prepare(&current, Some(&legacy)).unwrap();
        let imported = Connection::open(workspace_database_path(&current)).unwrap();
        assert_eq!(
            imported
                .query_row("SELECT count(*) FROM items", [], |row| row.get::<_, i64>(0))
                .unwrap(),
            1
        );
        assert_eq!(
            fs::read(current.join("attachments/sample")).unwrap(),
            b"attachment"
        );
        assert!(legacy.join(LEGACY_DATABASE_PATH).exists());
    }

    #[test]
    fn override_requires_an_absolute_debug_path() {
        let absolute = std::env::temp_dir().join("islune-storage-test");
        assert_eq!(
            debug_override(Some(absolute.clone().into_os_string()), true),
            Some(absolute.clone())
        );
        assert!(debug_override(Some(absolute.into_os_string()), false).is_none());
        assert!(debug_override(Some("relative-data".into()), true).is_none());
    }
}
