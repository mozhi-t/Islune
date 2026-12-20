//! Conservative reclamation of failed-import/download leftovers, never business data.
use super::{SyncService, busy, poisoned};
use crate::core::{
    attachment_paths::{content_directory, content_hash},
    database::{DATABASE_DIRECTORY, cipher},
    error::{CoreError, CoreResult},
    vault::VaultKey,
};
use cap_std::fs::{Dir, Metadata};
use rusqlite::{Connection, OpenFlags};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    collections::HashSet,
    ffi::OsStr,
    io::{Read, Seek, SeekFrom, Write},
    path::{Component, Path, PathBuf},
    time::{Duration, SystemTime},
};

const GRACE_DAYS: u64 = 7;
const MAX_SNAPSHOT_BYTES: u64 = 2 * 1024 * 1024 * 1024;
const MAX_SNAPSHOTS: usize = 1_000;
const MAX_ENTRIES: usize = 1_000_000;
const MAX_CANDIDATE_BYTES: u64 = 256 * 1024 * 1024;

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AttachmentCleanupReport {
    pub dry_run: bool,
    pub grace_period_days: u64,
    pub scanned_files: u64,
    pub protected_files: u64,
    pub recent_files: u64,
    pub unsafe_entries: u64,
    pub candidate_files: u64,
    pub candidate_bytes: u64,
    pub deleted_files: u64,
    pub deleted_bytes: u64,
    pub retained_snapshots: u64,
    pub warnings: Vec<String>,
}

fn unsafe_store() -> CoreError {
    CoreError::new(
        "ATTACHMENT_CLEANUP_UNSAFE",
        "附件目录或恢复快照无法安全确认，已停止清理；请保留现有文件并检查日志",
    )
}

fn linked(metadata: &Metadata) -> bool {
    if metadata.file_type().is_symlink() {
        return true;
    }
    #[cfg(windows)]
    {
        use cap_std::fs::MetadataExt;
        // Includes directory junctions and other reparse points, not just symlinks.
        metadata.file_attributes() & 0x400 != 0
    }
    #[cfg(not(windows))]
    false
}

fn ordinary_dir(parent: &Dir, name: &Path) -> CoreResult<Dir> {
    let metadata = parent.symlink_metadata(name)?;
    if linked(&metadata) || !metadata.is_dir() {
        return Err(unsafe_store());
    }
    // Resolve only inside the already opened capability. A renamed directory
    // cannot redirect subsequent file operations outside that capability.
    if parent.canonicalize(name)? != name {
        return Err(unsafe_store());
    }
    #[cfg(windows)]
    let directory = {
        use cap_std::fs::{OpenOptions, OpenOptionsExt};
        let mut options = OpenOptions::new();
        // Open the reparse point itself and deny directory rename/replacement
        // while this handle is alive. No Win32 path is reconstructed for deletion.
        options
            .read(true)
            .custom_flags(0x02000000 | 0x00200000)
            .share_mode(1 | 2);
        let file = parent.open_with(name, &options)?;
        if linked(&file.metadata()?) || !file.metadata()?.is_dir() {
            return Err(unsafe_store());
        }
        Dir::from_std_file(file.into_std())
    };
    #[cfg(not(windows))]
    let directory = parent.open_dir(name)?;
    if linked(&directory.dir_metadata()?) {
        return Err(unsafe_store());
    }
    Ok(directory)
}

fn ordinary_file(parent: &Dir, name: &Path) -> CoreResult<cap_std::fs::File> {
    #[cfg(windows)]
    let file = {
        use cap_std::fs::{OpenOptions, OpenOptionsExt};
        let mut options = OpenOptions::new();
        options.read(true).custom_flags(0x00200000).share_mode(1);
        parent.open_with(name, &options)?
    };
    #[cfg(not(windows))]
    let file = parent.open(name)?;
    if linked(&file.metadata()?) || !file.metadata()?.is_file() {
        return Err(unsafe_store());
    }
    Ok(file)
}

fn content_path(value: &str) -> bool {
    value
        .split_once('/')
        .is_some_and(|(directory, file)| content_hash(directory, file).is_some())
}

fn sqlite_name(path: &Path) -> bool {
    path.extension()
        .and_then(OsStr::to_str)
        .is_some_and(|extension| {
            ["db", "sqlite", "sqlite3"]
                .iter()
                .any(|allowed| extension.eq_ignore_ascii_case(allowed))
        })
}

fn collect_references(connection: &Connection, protected: &mut HashSet<String>) -> CoreResult<()> {
    // No deleted_at filter: tombstones and every retained metadata row protect blobs.
    let table: i64 = connection.query_row(
        "SELECT count(*) FROM sqlite_master WHERE type='table' AND name='core_attachments'",
        [],
        |row| row.get(0),
    )?;
    if table != 1 {
        return Err(unsafe_store());
    }
    for row in connection
        .prepare("SELECT path FROM core_attachments")?
        .query_map([], |row| row.get::<_, String>(0))?
    {
        let path = row?;
        if !content_path(&path) {
            return Err(unsafe_store());
        }
        protected.insert(path);
    }
    let sync_table: i64 = connection.query_row(
        "SELECT count(*) FROM sqlite_master WHERE type='table' AND name='core_sync_attachment_state'",
        [], |row| row.get(0),
    )?;
    if sync_table == 1 {
        for row in connection
            .prepare("SELECT path FROM core_sync_attachment_state")?
            .query_map([], |row| row.get::<_, String>(0))?
        {
            let path = row?;
            if !content_path(&path) {
                return Err(unsafe_store());
            }
            protected.insert(path);
        }
    }
    Ok(())
}

fn snapshot_references(
    parent: &Dir,
    name: &Path,
    protected: &mut HashSet<String>,
    vault: Option<&VaultKey>,
) -> CoreResult<()> {
    let metadata = parent.symlink_metadata(name)?;
    if linked(&metadata) || !metadata.is_file() || metadata.len() > MAX_SNAPSHOT_BYTES {
        return Err(unsafe_store());
    }
    // SQLite never opens a metadata-supplied path. Copy from a confined capability
    // into an owned temporary file, avoiding path replacement and SQLite sidecars.
    if parent.canonicalize(name)? != name {
        return Err(unsafe_store());
    }
    for suffix in ["-wal", "-shm", "-journal"] {
        let sidecar = format!("{}{suffix}", name.to_string_lossy());
        match parent.symlink_metadata(&sidecar) {
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            _ => return Err(unsafe_store()),
        }
    }
    let mut source = ordinary_file(parent, name)?;
    if linked(&source.metadata()?) || !source.metadata()?.is_file() {
        return Err(unsafe_store());
    }
    let mut header = [0; 16];
    source.read_exact(&mut header).map_err(|_| unsafe_store())?;
    if (&header == b"SQLite format 3\0") == vault.is_some() {
        return Err(unsafe_store());
    }
    source.seek(SeekFrom::Start(0))?;
    let mut temporary = tempfile::NamedTempFile::new()?;
    let copied = std::io::copy(
        &mut Read::by_ref(&mut source).take(MAX_SNAPSHOT_BYTES + 1),
        &mut temporary,
    )?;
    if copied != metadata.len() || copied > MAX_SNAPSHOT_BYTES {
        return Err(unsafe_store());
    }
    temporary.flush()?;
    let snapshot = match vault {
        Some(vault) => {
            let snapshot =
                cipher::open_keyed(temporary.path(), OpenFlags::SQLITE_OPEN_READ_ONLY, vault)?;
            cipher::check_vault(&snapshot, vault)?;
            snapshot
        }
        None => Connection::open_with_flags(temporary.path(), OpenFlags::SQLITE_OPEN_READ_ONLY)?,
    };
    snapshot.execute_batch("PRAGMA trusted_schema=OFF; PRAGMA query_only=ON;")?;
    let executable_schema: i64 = snapshot.query_row(
        "SELECT count(*) FROM sqlite_master WHERE type IN ('view','trigger')",
        [],
        |row| row.get(0),
    )?;
    let integrity: String = snapshot.query_row("PRAGMA quick_check", [], |row| row.get(0))?;
    if executable_schema != 0 || integrity != "ok" {
        return Err(unsafe_store());
    }
    collect_references(&snapshot, protected)
}

fn collect_backup_directory(
    directory: &Dir,
    relative: &Path,
    protected: &mut HashSet<String>,
    snapshots: &mut HashSet<PathBuf>,
    entries: &mut usize,
    vault: Option<&VaultKey>,
) -> CoreResult<()> {
    for entry in directory.entries()? {
        let entry = entry?;
        *entries += 1;
        if *entries > MAX_ENTRIES {
            return Err(unsafe_store());
        }
        let name = PathBuf::from(entry.file_name());
        let metadata = directory.symlink_metadata(&name)?;
        if linked(&metadata) {
            return Err(unsafe_store());
        }
        if metadata.is_dir() {
            // Do not let an unexpected recursive tree exhaust the stack.
            if relative.components().count() > 16 {
                return Err(unsafe_store());
            }
            collect_backup_directory(
                &ordinary_dir(directory, &name)?,
                &relative.join(&name),
                protected,
                snapshots,
                entries,
                vault,
            )?;
        } else if sqlite_name(&name) {
            if snapshots.len() >= MAX_SNAPSHOTS {
                return Err(unsafe_store());
            }
            snapshot_references(directory, &name, protected, vault)?;
            snapshots.insert(relative.join(&name));
        } else if !metadata.is_file() {
            return Err(unsafe_store());
        }
    }
    Ok(())
}

fn registered_snapshot_path(value: &str, data_dir: &Path) -> CoreResult<Option<PathBuf>> {
    let path = Path::new(value);
    if path
        .extension()
        .and_then(OsStr::to_str)
        .is_some_and(|extension| {
            ["islune-backup", "enc"]
                .iter()
                .any(|allowed| extension.eq_ignore_ascii_case(allowed))
        })
    {
        return Ok(None);
    }
    if !sqlite_name(path) {
        return Err(unsafe_store());
    }
    // Lexical containment first; do not canonicalize/open arbitrary stored paths.
    let relative = if path.is_absolute() {
        path.strip_prefix(data_dir).map_err(|_| unsafe_store())?
    } else {
        path
    };
    if relative
        .components()
        .any(|part| !matches!(part, Component::Normal(_)))
        || !relative.starts_with("backups")
    {
        return Err(unsafe_store());
    }
    Ok(Some(relative.to_owned()))
}

fn open_data_dir(data_dir: &Path) -> CoreResult<Dir> {
    #[cfg(windows)]
    let root = {
        use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
        // Bind the root itself without following a last-component junction,
        // and hold it against rename just like its child directory handles.
        let handle = std::fs::OpenOptions::new()
            .read(true)
            .custom_flags(0x02000000 | 0x00200000)
            .share_mode(1 | 2)
            .open(data_dir)?;
        let data_metadata = handle.metadata()?;
        if data_metadata.file_attributes() & 0x400 != 0 {
            return Err(unsafe_store());
        }
        if !data_metadata.is_dir() {
            return Err(unsafe_store());
        }
        Dir::from_std_file(handle)
    };
    #[cfg(not(windows))]
    let root = {
        let data_metadata = std::fs::symlink_metadata(data_dir)?;
        if !data_metadata.is_dir() || data_metadata.file_type().is_symlink() {
            return Err(unsafe_store());
        }
        Dir::open_ambient_dir(data_dir, cap_std::ambient_authority())?
    };
    Ok(root)
}

// The caller holds the attachment publication lock and a current database view.
pub(crate) fn remove_deleted_attachment_file(
    data_dir: &Path,
    connection: &Connection,
    path: &str,
) -> CoreResult<()> {
    let Some((directory, filename)) = path.split_once('/') else {
        return Ok(());
    };
    if content_hash(directory, filename).is_none() {
        return Ok(());
    }
    let eligible: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM core_attachments WHERE path=?1 AND deleted_at IS NOT NULL)
         AND NOT EXISTS(SELECT 1 FROM core_attachments WHERE path=?1 AND deleted_at IS NULL)",
        [path],
        |row| row.get(0),
    )?;
    if !eligible {
        return Ok(());
    }
    let missing = |error: &std::io::Error| error.kind() == std::io::ErrorKind::NotFound;
    let root = open_data_dir(data_dir)?;
    match root.symlink_metadata("attachments") {
        Err(error) if missing(&error) => return Ok(()),
        other => {
            other?;
        }
    }
    let attachments = ordinary_dir(&root, Path::new("attachments"))?;
    match attachments.symlink_metadata(directory) {
        Err(error) if missing(&error) => return Ok(()),
        other => {
            other?;
        }
    }
    let parent = ordinary_dir(&attachments, Path::new(directory))?;
    let metadata = match parent.symlink_metadata(filename) {
        Err(error) if missing(&error) => return Ok(()),
        other => other?,
    };
    if linked(&metadata) || !metadata.is_file() {
        return Err(unsafe_store());
    }
    parent.remove_file(filename)?;
    Ok(())
}

impl SyncService {
    pub fn cleanup_orphan_attachments(&self, dry_run: bool) -> CoreResult<AttachmentCleanupReport> {
        let _operation = self.operation_gate.try_lock().map_err(|_| busy())?;
        let _publication = self.db.lock_attachments()?;
        // Import finalization also holds this lock from publication through commit.
        let connection = self.db.connection.lock().map_err(|_| poisoned())?;
        let root = open_data_dir(&self.data_dir)?;
        let attachment_dir = ordinary_dir(&root, Path::new("attachments"))?;
        let mut protected = HashSet::new();
        collect_references(&connection, &mut protected)?;
        let mut snapshots = HashSet::new();
        let mut entries = 0;
        let backups = ordinary_dir(&root, Path::new("backups"))?;
        collect_backup_directory(
            &backups,
            Path::new("backups"),
            &mut protected,
            &mut snapshots,
            &mut entries,
            self.db.vault.as_deref(),
        )?;
        // JSON backup records are untrusted metadata too. Inspect only bounded
        // regular files in the fixed records directory, then compare raw SQLite
        // paths with the already discovered safe set rather than opening them.
        let records = ordinary_dir(&backups, Path::new("records"))?;
        for entry in records.entries()? {
            let name = PathBuf::from(entry?.file_name());
            if name.extension() != Some(OsStr::new("json")) {
                continue;
            }
            let mut input = ordinary_file(&records, &name)?;
            if input.metadata()?.len() > 64 * 1024 {
                return Err(unsafe_store());
            }
            let mut bytes = Vec::new();
            Read::by_ref(&mut input)
                .take(64 * 1024 + 1)
                .read_to_end(&mut bytes)?;
            let record: super::BackupRecord =
                serde_json::from_slice(&bytes).map_err(|_| unsafe_store())?;
            if let Some(path) = registered_snapshot_path(&record.path, &self.data_dir)?
                && !snapshots.contains(&path)
            {
                return Err(unsafe_store());
            }
        }
        // Online pre-restore snapshots live next to the active database. Accept
        // only the application's fixed safety directory, never a stored DB path.
        let database_path = connection.path().ok_or_else(unsafe_store)?;
        let database_parent = Path::new(database_path).parent().ok_or_else(unsafe_store)?;
        if database_parent.canonicalize()?
            != self.data_dir.join(DATABASE_DIRECTORY).canonicalize()?
        {
            return Err(unsafe_store());
        }
        let data = ordinary_dir(&root, Path::new(DATABASE_DIRECTORY))?;
        for entry in data.entries()? {
            let name = PathBuf::from(entry?.file_name());
            let text = name.to_string_lossy().to_ascii_lowercase();
            if (text.starts_with("pre-restore-")
                || crate::core::database::legacy_storage::is_snapshot(&text))
                && text.ends_with(".db")
            {
                if snapshots.len() >= MAX_SNAPSHOTS {
                    return Err(unsafe_store());
                }
                snapshot_references(&data, &name, &mut protected, self.db.vault.as_deref())?;
                snapshots.insert(Path::new(DATABASE_DIRECTORY).join(name));
            }
        }
        // Legacy registered raw SQLite backups must have been discovered inside
        // the confined backups tree. An outside/missing record blocks deletion.
        for row in connection
            .prepare("SELECT path FROM core_backup_records WHERE provider='local'")?
            .query_map([], |row| row.get::<_, String>(0))?
        {
            if let Some(path) = registered_snapshot_path(&row?, &self.data_dir)?
                && !snapshots.contains(&path)
            {
                return Err(unsafe_store());
            }
        }
        let mut report = AttachmentCleanupReport {
            dry_run,
            grace_period_days: GRACE_DAYS,
            retained_snapshots: snapshots.len() as u64,
            ..Default::default()
        };
        let now = SystemTime::now();
        // Complete snapshot validation precedes any mutation. Protected files are
        // counted without reading their content, keeping normal stores inexpensive.
        for shard in attachment_dir.entries()? {
            let shard = shard?;
            let shard_name = shard.file_name();
            let Some(shard_text) = shard_name.to_str().filter(|name| content_directory(name))
            else {
                report.unsafe_entries += 1;
                continue;
            };
            let metadata = attachment_dir.symlink_metadata(&shard_name)?;
            if linked(&metadata) || !metadata.is_dir() {
                report.unsafe_entries += 1;
                continue;
            }
            let shard_dir = match ordinary_dir(&attachment_dir, Path::new(&shard_name)) {
                Ok(directory) => directory,
                Err(_) => {
                    report.unsafe_entries += 1;
                    continue;
                }
            };
            for entry in shard_dir.entries()? {
                let entry = entry?;
                report.scanned_files += 1;
                if report.scanned_files > MAX_ENTRIES as u64 {
                    return Err(unsafe_store());
                }
                let name = entry.file_name();
                let Some(file_name) = name.to_str() else {
                    report.unsafe_entries += 1;
                    continue;
                };
                let Some(hash) = content_hash(shard_text, file_name) else {
                    report.unsafe_entries += 1;
                    continue;
                };
                let metadata = shard_dir.symlink_metadata(&name)?;
                if linked(&metadata) || !metadata.is_file() {
                    report.unsafe_entries += 1;
                    continue;
                }
                let relative = format!("{shard_text}/{file_name}");
                if protected.contains(&relative) {
                    report.protected_files += 1;
                    continue;
                }
                if metadata.len() > MAX_CANDIDATE_BYTES {
                    report.unsafe_entries += 1;
                    continue;
                }
                let old_enough = metadata
                    .modified()
                    .ok()
                    .and_then(|modified| now.duration_since(modified.into_std()).ok())
                    .is_some_and(|age| age >= Duration::from_secs(GRACE_DAYS * 86400));
                if !old_enough {
                    report.recent_files += 1;
                    continue;
                }
                if shard_dir.canonicalize(&name)? != Path::new(&name) {
                    report.unsafe_entries += 1;
                    continue;
                }
                let mut file = ordinary_file(&shard_dir, Path::new(&name))?;
                let opened = file.metadata()?;
                if linked(&opened) || !opened.is_file() || opened.len() != metadata.len() {
                    report.unsafe_entries += 1;
                    continue;
                }
                let mut digest = Sha256::new();
                let mut bytes = 0u64;
                let mut buffer = [0u8; 64 * 1024];
                loop {
                    let count = file.read(&mut buffer)?;
                    if count == 0 {
                        break;
                    }
                    bytes += count as u64;
                    if bytes > MAX_CANDIDATE_BYTES {
                        return Err(unsafe_store());
                    }
                    digest.update(&buffer[..count]);
                }
                if bytes != metadata.len() || hex::encode(digest.finalize()) != hash {
                    report.unsafe_entries += 1;
                    continue;
                }
                report.candidate_files += 1;
                report.candidate_bytes += bytes;
                if !dry_run {
                    // No recursive directory operation, no metadata/history deletion.
                    // Removing a last-component symlink removes the link itself;
                    // the shard handle prevents a swapped parent escaping the store.
                    drop(file);
                    shard_dir.remove_file(&name)?;
                    report.deleted_files += 1;
                    report.deleted_bytes += bytes;
                }
            }
        }
        if report.unsafe_entries > 0 {
            report
                .warnings
                .push("已保留名称、类型或内容无法确认的文件".into());
        }
        Ok(report)
    }
}

#[cfg(test)]
#[path = "maintenance/tests.rs"]
mod tests;
