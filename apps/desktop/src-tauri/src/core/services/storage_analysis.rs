use std::{
    collections::BTreeMap,
    fs::{self, DirEntry, Metadata},
    io,
    path::Path,
};

use rusqlite::Connection;
use serde::Serialize;

use super::{CoreServices, unavailable};
use crate::{
    core::{
        database::{DATABASE_DIRECTORY, DATABASE_FILENAME},
        error::{CoreError, CoreResult},
    },
    storage,
};

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "camelCase")]
enum Category {
    Database,
    Backups,
    Attachments,
    Plugins,
    Sync,
    Cache,
    Webview,
    Logs,
    Settings,
    Other,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct Usage {
    bytes: u64,
    file_count: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Entry {
    path: String,
    directory: bool,
    #[serde(flatten)]
    usage: Usage,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct FolderCategory {
    id: Category,
    entries: Vec<Entry>,
    #[serde(flatten)]
    usage: Usage,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct StorageAnalysis {
    categories: Vec<FolderCategory>,
    total_bytes: u64,
    skipped_entries: u64,
    scanned_at: String,
    database: Result<DatabaseUsage, CoreError>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DatabaseUsage {
    page_size: i64,
    page_count: i64,
    table_bytes: i64,
    index_bytes: i64,
    free_bytes: i64,
    internal_bytes: i64,
    plugins: Vec<PluginUsage>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PluginUsage {
    id: String,
    name: String,
    bytes: i64,
}

impl CoreServices {
    pub(crate) fn storage_analysis(&self) -> CoreResult<StorageAnalysis> {
        let (categories, skipped_entries) = scan_directory(&self.data_dir)?;
        let total_bytes = categories.iter().map(|category| category.usage.bytes).sum();
        let database = (|| {
            let mut connection = self.db.connection.lock().map_err(|_| unavailable())?;
            let transaction = connection.transaction()?;
            let usage = database_usage(&transaction)?;
            transaction.commit()?;
            Ok(usage)
        })();
        Ok(StorageAnalysis {
            categories,
            total_bytes,
            skipped_entries,
            scanned_at: chrono::Utc::now().to_rfc3339(),
            database,
        })
    }
}

fn root_category(name: &str, directory: bool) -> Category {
    match (name, directory) {
        ("backups", true) => Category::Backups,
        ("attachments", true) => Category::Attachments,
        ("plugins" | "plugin-data", true) => Category::Plugins,
        ("sync", true) => Category::Sync,
        ("cache", true) => Category::Cache,
        ("EBWebView", true) => Category::Webview,
        ("logs", true) => Category::Logs,
        (".window-state.json" | "vault.json" | ".vault.lock", false) => Category::Settings,
        _ => Category::Other,
    }
}

fn database_category(name: &str, directory: bool) -> Category {
    if directory {
        return Category::Other;
    }
    let is_current = name
        .strip_prefix(DATABASE_FILENAME)
        .is_some_and(|suffix| matches!(suffix, "" | "-wal" | "-shm" | "-journal"));
    if is_current {
        Category::Database
    } else if name.ends_with(".db")
        && (name.starts_with("pre-restore-") || name.starts_with("pre-migration-"))
    {
        Category::Backups
    } else {
        Category::Other
    }
}

fn scan_directory(root: &Path) -> io::Result<(Vec<FolderCategory>, u64)> {
    storage::metadata(root)?.ok_or_else(|| io::Error::from(io::ErrorKind::NotFound))?;
    let mut categories: BTreeMap<Category, Vec<Entry>> = BTreeMap::new();
    let mut skipped = 0;
    for item in fs::read_dir(root)? {
        let Some((item, metadata)) = scan_entry(item, &mut skipped) else {
            continue;
        };
        let name = item.file_name();
        let name = name.to_string_lossy();
        let path = item.path();
        let category = root_category(&name, metadata.is_dir());
        let in_database_directory = name == DATABASE_DIRECTORY;
        if metadata.is_dir() && (in_database_directory || category != Category::Other) {
            if !in_database_directory {
                categories.entry(category).or_default();
            }
            if let Some(children) = count_error(fs::read_dir(&path), &mut skipped) {
                for child in children {
                    let Some((child, metadata)) = scan_entry(child, &mut skipped) else {
                        continue;
                    };
                    let category = if in_database_directory {
                        database_category(&child.file_name().to_string_lossy(), metadata.is_dir())
                    } else {
                        category
                    };
                    categories.entry(category).or_default().push(measure(
                        root,
                        &child.path(),
                        metadata,
                        &mut skipped,
                    ));
                }
            }
        } else {
            categories.entry(category).or_default().push(measure(
                root,
                &path,
                metadata,
                &mut skipped,
            ));
        }
    }
    let categories = categories
        .into_iter()
        .map(|(id, mut entries)| {
            entries.sort_by(|a, b| {
                b.usage
                    .bytes
                    .cmp(&a.usage.bytes)
                    .then_with(|| a.path.cmp(&b.path))
            });
            let usage = Usage {
                bytes: entries.iter().map(|entry| entry.usage.bytes).sum(),
                file_count: entries.iter().map(|entry| entry.usage.file_count).sum(),
            };
            FolderCategory { id, entries, usage }
        })
        .collect();
    Ok((categories, skipped))
}

fn count_error<T>(result: io::Result<T>, skipped: &mut u64) -> Option<T> {
    match result {
        Ok(value) => Some(value),
        Err(error) => {
            // SQLite sidecars and browser cache files may disappear during the scan.
            *skipped += u64::from(error.kind() != io::ErrorKind::NotFound);
            None
        }
    }
}

fn scan_entry(entry: io::Result<DirEntry>, skipped: &mut u64) -> Option<(DirEntry, Metadata)> {
    let entry = count_error(entry, skipped)?;
    let metadata = count_error(fs::symlink_metadata(entry.path()), skipped)?;
    if storage::is_link(&metadata) || !(metadata.is_dir() || metadata.is_file()) {
        *skipped += 1;
        return None;
    }
    Some((entry, metadata))
}

fn measure(root: &Path, path: &Path, metadata: Metadata, skipped: &mut u64) -> Entry {
    let directory = metadata.is_dir();
    let mut usage = Usage::default();
    if directory {
        let mut pending = vec![path.to_path_buf()];
        while let Some(directory) = pending.pop() {
            if let Some(children) = count_error(fs::read_dir(directory), skipped) {
                for child in children {
                    let Some((child, metadata)) = scan_entry(child, skipped) else {
                        continue;
                    };
                    if metadata.is_dir() {
                        pending.push(child.path());
                    } else {
                        usage.bytes += metadata.len();
                        usage.file_count += 1;
                    }
                }
            }
        }
    } else {
        usage.bytes = metadata.len();
        usage.file_count = 1;
    }
    Entry {
        path: path
            .strip_prefix(root)
            .unwrap_or(path)
            .to_string_lossy()
            .into_owned(),
        directory,
        usage,
    }
}

fn database_usage(connection: &Connection) -> rusqlite::Result<DatabaseUsage> {
    // SQLCipher can expose this PRAGMA as text.
    let page_size: i64 = connection.query_row(
        "SELECT CAST(page_size AS INTEGER) FROM pragma_page_size",
        [],
        |row| row.get(0),
    )?;
    let page_count: i64 = connection.pragma_query_value(None, "page_count", |row| row.get(0))?;
    let free_pages: i64 =
        connection.pragma_query_value(None, "freelist_count", |row| row.get(0))?;
    let total_bytes = page_count * page_size;
    let free_bytes = free_pages * page_size;
    // Assign table and index pages through their registered table owner. Shared
    // Core tables, including search and sync, cannot be split by SQLite page.
    let mut usage = connection.prepare(
        "SELECT owned.plugin_id, COALESCE(schema.type = 'index', 0) AS is_index, SUM(stat.pgsize)
         FROM dbstat('main', 1) AS stat
         LEFT JOIN main.sqlite_schema AS schema ON schema.name = stat.name
         LEFT JOIN core_plugin_tables AS owned ON owned.physical_name = schema.tbl_name
         WHERE stat.name <> 'sqlite_schema'
         GROUP BY owned.plugin_id, is_index",
    )?;
    let mut table_bytes = 0;
    let mut index_bytes = 0;
    let mut by_plugin = BTreeMap::<String, i64>::new();
    for row in usage.query_map([], |row| {
        Ok((
            row.get::<_, Option<String>>(0)?,
            row.get::<_, bool>(1)?,
            row.get::<_, i64>(2)?,
        ))
    })? {
        let (plugin_id, is_index, bytes) = row?;
        if is_index {
            index_bytes += bytes;
        } else {
            table_bytes += bytes;
        }
        if let Some(plugin_id) = plugin_id {
            *by_plugin.entry(plugin_id).or_default() += bytes;
        }
    }
    let mut statement = connection.prepare("SELECT id, name, installed FROM core_plugins")?;
    let mut plugins = Vec::new();
    for row in statement.query_map([], |row| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, bool>(2)?,
        ))
    })? {
        let (id, name, installed) = row?;
        let bytes = by_plugin.get(&id).copied().unwrap_or_default();
        if installed || bytes > 0 {
            plugins.push(PluginUsage { id, name, bytes });
        }
    }
    plugins.sort_by(|a, b| {
        b.bytes
            .cmp(&a.bytes)
            .then_with(|| a.name.cmp(&b.name))
            .then_with(|| a.id.cmp(&b.id))
    });
    Ok(DatabaseUsage {
        page_size,
        page_count,
        table_bytes,
        index_bytes,
        free_bytes,
        internal_bytes: total_bytes - table_bytes - index_bytes - free_bytes,
        plugins,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::core::database::{Database, workspace_database_path};
    use crate::core::vault::VaultKey;
    use std::sync::Arc;

    #[test]
    fn scans_files_once_and_separates_live_database_from_backups() {
        let directory = tempfile::tempdir().unwrap();
        for (path, contents) in [
            ("user_data/workspace.db", "database"),
            ("user_data/workspace.db-wal", "wal"),
            ("user_data/workspace.db-shm", "shm"),
            ("user_data/pre-restore-test.db", "snapshot"),
            ("backups/records/test.json", "record"),
            ("attachments/ab/example", "attachment"),
            ("plugins/org.example.library/manifest.json", "{}"),
            ("plugin-data/org.example.library/books/cover.jpg", "cover"),
            ("other/sub/file", "other"),
        ] {
            let path = directory.path().join(path);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, contents).unwrap();
        }
        let (report, skipped) = scan_directory(directory.path()).unwrap();
        assert_eq!(skipped, 0);
        let categories: BTreeMap<_, _> = report.iter().map(|item| (item.id, &item.usage)).collect();
        assert_eq!(categories[&Category::Database].bytes, 14);
        assert_eq!(categories[&Category::Database].file_count, 3);
        assert_eq!(categories[&Category::Backups].bytes, 14);
        assert_eq!(categories[&Category::Attachments].bytes, 10);
        assert_eq!(categories[&Category::Plugins].bytes, 7);
        assert_eq!(categories[&Category::Plugins].file_count, 2);
        assert_eq!(categories[&Category::Other].bytes, 5);
        assert_eq!(report.iter().map(|item| item.usage.bytes).sum::<u64>(), 50);
    }

    #[test]
    fn attributes_plugin_tables_and_indexes_in_encrypted_wal() {
        let directory = tempfile::tempdir().unwrap();
        let key = VaultKey::new(uuid::Uuid::new_v4().to_string(), [7; 32].into()).unwrap();
        let path = workspace_database_path(directory.path());
        let db = Arc::new(Database::initialize_keyed(&path, Arc::new(key)).unwrap());
        db.seed_test_packages().unwrap();
        let services = CoreServices::new(directory.path().into(), db.clone()).unwrap();
        let before = services.storage_analysis().unwrap().database.unwrap();
        let usage_for_notes = |usage: &DatabaseUsage| {
            usage
                .plugins
                .iter()
                .find(|plugin| plugin.id == "org.example.library")
                .unwrap()
                .bytes
        };
        db.connection
            .lock()
            .unwrap()
            .execute_batch(
                "CREATE TABLE notes_storage_example(id INTEGER PRIMARY KEY, body TEXT);
             CREATE INDEX example_body ON notes_storage_example(body);
             INSERT INTO notes_storage_example(body) VALUES ('hello');
             INSERT INTO core_plugin_tables VALUES
                ('notes_storage_example', 'org.example.library', 'storage_example', '{}', 1);
             CREATE TABLE discarded(value BLOB);
             INSERT INTO discarded VALUES (zeroblob(65536));
             DROP TABLE discarded;",
            )
            .unwrap();

        let report = services.storage_analysis().unwrap();
        let database = report.database.unwrap();
        let table_and_index_bytes: i64 = db
            .connection
            .lock()
            .unwrap()
            .query_row(
                "SELECT SUM(pgsize) FROM dbstat('main', 1)
             WHERE name IN ('notes_storage_example', 'example_body')",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(
            usage_for_notes(&database) - usage_for_notes(&before),
            table_and_index_bytes
        );
        assert!(database.free_bytes >= 65_536);
        assert!(database.index_bytes > before.index_bytes);
        assert!(database.internal_bytes >= database.page_size);
        assert!(
            database
                .plugins
                .iter()
                .map(|plugin| plugin.bytes)
                .sum::<i64>()
                < database.table_bytes + database.index_bytes
        );
    }
}
