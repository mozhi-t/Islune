use super::*;
use crate::core::vault::VaultKey;
use rusqlite::OpenFlags;
use serde_json::json;
use std::{path::PathBuf, sync::Arc};
use zeroize::Zeroizing;

fn beta(db: &Connection) {
    db.execute_batch(include_str!("001.sql")).unwrap();
    db.execute_batch(
        "INSERT INTO core_meta VALUES('device_id','original'),('sync_sequence','17');
         INSERT INTO core_settings VALUES('general.preferences','{\"timezone\":\"UTC\"}','then');
         INSERT INTO core_settings VALUES('keep','42','then');
         INSERT INTO core_note_block_versions VALUES('note','block',9);
         INSERT INTO core_search VALUES('org.example.lib','books','a','old','text');
         INSERT INTO core_search VALUES('org.example.lib','books','a','latest','text');
         INSERT INTO core_dashboards(id,name,layouts,created_at,updated_at) VALUES('default','Home','{}','then','then');"
    ).unwrap();
}

fn snapshots(root: &Path) -> Vec<PathBuf> {
    std::fs::read_dir(root)
        .unwrap()
        .map(|item| item.unwrap().path())
        .filter(|path| {
            path.file_name()
                .unwrap()
                .to_string_lossy()
                .starts_with("pre-migration-")
        })
        .collect()
}

#[test]
fn both_beta_layouts_and_intermediate_versions_reach_exactly_the_fresh_schema() {
    let dir = tempfile::tempdir().unwrap();
    let fresh = Database::open(&dir.path().join("fresh")).unwrap();
    let expected = layout(&fresh.lock().unwrap()).unwrap();
    assert!(snapshots(dir.path()).is_empty());
    // The two v1 variants occupy slots 0 and 1. Automatically cover every
    // subsequent intermediate ledger as new migrations are appended.
    for i in 0..CURRENT {
        let path = dir.path().join(format!("v{i}"));
        let db = Connection::open(&path).unwrap();
        beta(&db);
        db.execute_batch("PRAGMA foreign_keys=OFF;").unwrap();
        if i == 1 {
            // Intermediate app builds added this column at the end and already
            // split settings. The pre-ledger dev build also removed the block cache.
            db.execute_batch("ALTER TABLE core_plugins ADD COLUMN settings_json TEXT;
                ALTER TABLE core_settings RENAME TO old;
                CREATE TABLE core_settings(scope TEXT,owner_id TEXT,key TEXT,section TEXT,value TEXT,active INTEGER,updated_at TEXT);
                INSERT INTO core_settings SELECT 'app','',key,'',value,1,updated_at FROM old;
                DROP TABLE old; DROP TABLE core_note_block_versions;").unwrap();
        } else if i >= 2 {
            migrate(&db, 1, i).unwrap();
        }
        drop(db);
        let migrated = Database::open(&path).unwrap();
        assert_eq!(migrated.get_setting("keep").unwrap(), 42);
        assert_eq!(
            migrated.get_setting("general.preferences").unwrap(),
            json!({"timezone":"UTC"})
        );
        let db = migrated.lock().unwrap();
        assert_eq!(version(&db).unwrap(), CURRENT);
        assert_eq!(layout(&db).unwrap(), expected);
        assert_eq!(db.query_row("SELECT group_concat(value) FROM (SELECT value FROM core_meta WHERE key IN ('device_id','sync_sequence') ORDER BY key)",[],|r|r.get::<_,String>(0)).unwrap(),"original,17");
        assert_eq!(
            db.query_row("SELECT group_concat(title) FROM core_search", [], |r| {
                r.get::<_, String>(0)
            })
            .unwrap(),
            "latest"
        );
        if i != 1 {
            assert_eq!(
                db.query_row(
                    "SELECT json_extract(payload,'$.revision') FROM core_retired_data",
                    [],
                    |r| r.get::<_, i64>(0)
                )
                .unwrap(),
                9
            );
        }
        drop(db);
        drop(migrated);
        drop(Database::open(&path).unwrap());
        assert_eq!(snapshots(dir.path()).len(), i + 1);
    }
}

#[test]
fn legacy_sync_attachment_tables_survive_upgrade_reopen_and_restore() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("legacy.db");
    let db = Connection::open(&path).unwrap();
    // f22688d created these in the sync service. Later IF NOT EXISTS statements
    // kept the space between each table name and its opening parenthesis.
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS core_sync_attachment_state (path TEXT PRIMARY KEY,sha256 TEXT NOT NULL,remote_manifest TEXT NOT NULL);
         CREATE TABLE IF NOT EXISTS core_sync_attachment_receipts (object_key TEXT PRIMARY KEY,received_at TEXT NOT NULL);
         INSERT INTO core_sync_attachment_state VALUES('a b','digest','remote');
         INSERT INTO core_sync_attachment_receipts VALUES('remote','then');",
    )
    .unwrap();
    beta(&db);
    db.execute(
        "INSERT INTO core_attachments(id,plugin_id,name,path,size,sha256,created_at)
         VALUES('file','official.notes','sample','a b',42,'digest','then')",
        [],
    )
    .unwrap();
    drop(db);

    for _ in 0..2 {
        let workspace = Database::open(&path).unwrap();
        let db = workspace.lock().unwrap();
        assert_eq!(version(&db).unwrap(), CURRENT);
        let mut query = db
            .prepare(
                "SELECT 1 FROM core_attachments a
                 JOIN core_sync_attachment_state s ON s.path=a.path AND s.sha256=a.sha256
                 JOIN core_sync_attachment_receipts r ON r.object_key=s.remote_manifest
                 WHERE a.id='file' AND a.path='a b' AND a.sha256='digest'
                   AND r.object_key='remote' AND r.received_at='then'",
            )
            .unwrap();
        assert!(query.exists([]).unwrap());
    }
    let backups = snapshots(dir.path());
    assert_eq!(backups.len(), 1);

    // Restore keeps the attachment but starts a new device's sync state.
    let restored = Database::open(&dir.path().join("restored.db")).unwrap();
    restored.restore_from_backup(&backups[0]).unwrap();
    let db = restored.lock().unwrap();
    assert_eq!(version(&db).unwrap(), CURRENT);
    let mut query = db
        .prepare(
            "SELECT 1 FROM core_attachments WHERE id='file' AND path='a b' AND sha256='digest'
             AND NOT EXISTS(SELECT 1 FROM core_sync_attachment_state)
             AND NOT EXISTS(SELECT 1 FROM core_sync_attachment_receipts)",
        )
        .unwrap();
    assert!(query.exists([]).unwrap());
}

#[test]
fn bootstrap_repairs_legacy_plugin_defaults_and_indexes_without_running_a_package() {
    use crate::core::database::schema::normalize_schema;
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("v1");
    let db = Connection::open(&path).unwrap();
    beta(&db);
    let schema = normalize_schema(&json!({
        "schemaVersion":4,
        "tables":[{"name":"items","columns":[
            {"name":"auto_renew","type":"INTEGER","notNull":true,"default":0}
        ],"indexes":[{"name":"renew","columns":["auto_renew"]}]}]
    }))
    .unwrap();
    let encoded = serde_json::to_string(&schema).unwrap();
    let checksum = hex::encode(Sha256::digest(encoded.as_bytes()));
    db.execute(
        "INSERT INTO core_plugins VALUES('org.example.plans','Plans','1.0.0','1.x','plans',
             '{}',?1,4,0,0,0,'then','then')",
        [&encoded],
    )
    .unwrap();
    db.execute(
        "INSERT INTO core_plugin_tables VALUES('plans_items','org.example.plans','items',?1,4)",
        [serde_json::to_string(&schema.tables[0]).unwrap()],
    )
    .unwrap();
    db.execute(
        "INSERT INTO core_plugin_migrations VALUES('org.example.plans',4,?1,'then')",
        [checksum],
    )
    .unwrap();
    // ADD COLUMN and CREATE INDEX IF NOT EXISTS did not change previously created objects.
    db.execute_batch(
        "CREATE TABLE plans_items(
             id TEXT PRIMARY KEY NOT NULL,created_at TEXT NOT NULL DEFAULT '',
             updated_at TEXT NOT NULL DEFAULT '',deleted_at TEXT,version INTEGER NOT NULL DEFAULT 1,
             auto_renew INTEGER NOT NULL DEFAULT 1
         );
         CREATE INDEX idx_plans_items_renew ON plans_items(version);
         CREATE INDEX idx_plans_items_unused ON plans_items(deleted_at);
         INSERT INTO plans_items(id) VALUES('old');",
    )
    .unwrap();
    Database::validate_restore_source(&db).unwrap();
    drop(db);
    let migrated = Database::open(&path).unwrap();
    let db = migrated.lock().unwrap();
    db.execute("INSERT INTO plans_items(id) VALUES('new')", [])
        .unwrap();
    let values: String = db
        .query_row(
            "SELECT group_concat(auto_renew) FROM (SELECT auto_renew FROM plans_items ORDER BY id)",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(values, "0,1");
    let column: String = db
        .query_row(
            "SELECT name FROM pragma_index_info('idx_plans_items_renew')",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(column, "auto_renew");
    assert!(
        !db.prepare("SELECT 1 FROM sqlite_schema WHERE name='idx_plans_items_unused'")
            .unwrap()
            .exists([])
            .unwrap()
    );
    // After v3 the same discrepancy must be treated as damage, not an old installation.
    db.execute_batch("DROP INDEX idx_plans_items_renew")
        .unwrap();
    assert_eq!(
        Database::validate_restore_source(&db).unwrap_err().code,
        "PLUGIN_SCHEMA_INVALID"
    );
    drop(db);
    drop(migrated);
    assert_eq!(
        Database::open(&path).err().unwrap().code,
        "PLUGIN_SCHEMA_INVALID"
    );
}

#[test]
fn migration_snapshots_are_encrypted_and_restorable_for_both_local_formats() {
    for encrypted in [true, false] {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("workspace.db");
        let key =
            Arc::new(VaultKey::new(Uuid::new_v4().to_string(), Zeroizing::new([9; 32])).unwrap());
        let db = Connection::open(&path).unwrap();
        if encrypted {
            cipher::apply_key(&db, &key).unwrap();
        }
        beta(&db);
        db.execute(
            "INSERT INTO core_meta VALUES('sync_vault_id',?1)",
            [&key.id],
        )
        .unwrap();
        db.execute_batch("PRAGMA journal_mode=WAL;").unwrap();
        drop(db);
        let migrated = Database::open_bound(&path, key.clone(), encrypted).unwrap();
        let before = snapshots(dir.path()).pop().unwrap();
        assert!(!cipher::is_plaintext(&before).unwrap());
        let original = cipher::open_keyed(&before, OpenFlags::SQLITE_OPEN_READ_ONLY, &key).unwrap();
        assert_eq!(version(&original).unwrap(), 1);
        drop(original);
        migrated.set_setting("keep", json!(88)).unwrap();
        migrated.restore_from_backup(&before).unwrap();
        assert_eq!(migrated.get_setting("keep").unwrap(), 42);
        assert_eq!(version(&migrated.lock().unwrap()).unwrap(), CURRENT);
        assert_eq!(snapshots(dir.path()).len(), 1);
    }
}

#[test]
fn newer_unknown_and_corrupt_databases_and_backups_never_replace_the_workspace() {
    let dir = tempfile::tempdir().unwrap();
    let live = Database::open(&dir.path().join("live.db")).unwrap();
    live.set_setting("keep", json!(42)).unwrap();
    for (index, (sql, code)) in [
        (
            "UPDATE core_meta SET value='999' WHERE key='core_schema_version'",
            "DATABASE_TOO_NEW",
        ),
        (
            "DELETE FROM core_meta WHERE key='core_schema_version'",
            "DATABASE_SCHEMA_INVALID",
        ),
        (
            "UPDATE core_meta SET value='garbage' WHERE key='core_schema_version'",
            "DATABASE_SCHEMA_INVALID",
        ),
        (
            "UPDATE core_migrations SET checksum='changed' WHERE version=2",
            "DATABASE_SCHEMA_INVALID",
        ),
        (
            "DELETE FROM core_migrations WHERE version=2",
            "DATABASE_SCHEMA_INVALID",
        ),
        ("DROP INDEX idx_sync_pending", "DATABASE_SCHEMA_INVALID"),
        (
            "ALTER TABLE core_sync_attachment_receipts DROP COLUMN received_at",
            "DATABASE_SCHEMA_INVALID",
        ),
        (
            "DROP TABLE core_sync_attachment_state;
             CREATE TABLE core_sync_attachment_state (path TEXT PRIMARY KEY,sha256 TEXT,remote_manifest TEXT NOT NULL)",
            "DATABASE_SCHEMA_INVALID",
        ),
        (
            "DROP TABLE core_sync_devices;
             CREATE TABLE core_sync_devices (id TEXT PRIMARY KEY,name TEXT NOT NULL DEFAULT ' ',last_seen_at TEXT NOT NULL,retired_at TEXT)",
            "DATABASE_SCHEMA_INVALID",
        ),
        (
            "CREATE VIEW extra AS SELECT * FROM core_meta",
            "DATABASE_SCHEMA_INVALID",
        ),
    ]
    .iter()
    .enumerate()
    {
        let path = dir.path().join(format!("invalid-{index}"));
        live.create_backup(&path).unwrap();
        let bad = Connection::open(&path).unwrap();
        bad.execute_batch("PRAGMA journal_mode=DELETE;").unwrap();
        bad.execute_batch(sql).unwrap();
        drop(bad);
        let bytes = std::fs::read(&path).unwrap();
        assert_eq!(Database::open(&path).err().unwrap().code, *code);
        assert_eq!(live.restore_from_backup(&path).unwrap_err().code, *code);
        assert_eq!(std::fs::read(&path).unwrap(), bytes);
        assert_eq!(live.get_setting("keep").unwrap(), 42);
    }
    assert!(snapshots(dir.path()).is_empty());
}

#[test]
fn failed_step_rolls_back_prior_steps_and_retries_from_original_version() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("beta.db");
    let db = Connection::open(&path).unwrap();
    beta(&db);
    db.execute_batch("CREATE TABLE core_retired_data(unexpected TEXT);")
        .unwrap();
    drop(db);
    assert!(Database::open(&path).is_err());
    let db = Connection::open(&path).unwrap();
    assert_eq!(version(&db).unwrap(), 1);
    assert!(
        !db.column_exists(None::<&str>, "core_plugins", "settings_json")
            .unwrap()
    );
    assert!(has_table(&db, "core_note_block_versions").unwrap());
    db.execute_batch("DROP TABLE core_retired_data;").unwrap();
    drop(db);
    assert_eq!(
        Database::open(&path).unwrap().get_setting("keep").unwrap(),
        42
    );
}

#[test]
fn process_exit_during_ddl_recovers_and_retries() {
    const CHILD: &str = "ISLUNE_TEST_INTERRUPTED_MIGRATION";
    if let Some(path) = std::env::var_os(CHILD) {
        let db = Connection::open(path).unwrap();
        db.execute_batch("PRAGMA foreign_keys=OFF; PRAGMA cache_size=2; BEGIN IMMEDIATE;")
            .unwrap();
        migrate(&db, 1, 2).unwrap();
        db.execute_batch("DELETE FROM core_settings;").unwrap();
        // Deliberately bypass Drop, leaving unfinished journal/WAL frames on disk.
        std::process::exit(77);
    }
    for mode in ["DELETE", "WAL"] {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("interrupted.db");
        let db = Connection::open(&path).unwrap();
        beta(&db);
        db.execute_batch(&format!("PRAGMA journal_mode={mode};"))
            .unwrap();
        drop(db);
        let status = std::process::Command::new(std::env::current_exe().unwrap())
            .arg("--exact")
            .arg(std::thread::current().name().unwrap())
            .env(CHILD, &path)
            .status()
            .unwrap();
        assert_eq!(status.code(), Some(77));
        let reopened = Database::open(&path).unwrap();
        assert_eq!(reopened.get_setting("keep").unwrap(), 42);
        assert_eq!(version(&reopened.lock().unwrap()).unwrap(), CURRENT);
    }
}

#[test]
fn sqlite_full_and_failed_backup_never_publish_a_new_version() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("full.db");
    let db = Connection::open(&path).unwrap();
    beta(&db);
    let workspace = Database::unconfigured(db, None, false);
    {
        let mut db = workspace.lock().unwrap();
        db.execute_batch("PRAGMA foreign_keys=OFF;").unwrap();
        let pages: i64 = db
            .pragma_query_value(None, "page_count", |r| r.get(0))
            .unwrap();
        db.pragma_update(None, "max_page_count", pages + 52)
            .unwrap();
        let error = workspace
            .migration_transaction(&mut db, true, |tx| {
                migrate(tx, 1, CURRENT)?;
                tx.execute(
                    "INSERT INTO core_meta VALUES('large',zeroblob(4194304))",
                    [],
                )?;
                Ok(())
            })
            .unwrap_err();
        assert_eq!(error.code, "DATABASE_FULL");
        assert!(db.is_autocommit());
        assert_eq!(version(&db).unwrap(), 1);
        assert!(!has_table(&db, "core_migrations").unwrap());
    }
    drop(workspace);
    // A mismatched vault binding makes verification of an exported snapshot fail.
    let key = Arc::new(VaultKey::new(Uuid::new_v4().to_string(), Zeroizing::new([7; 32])).unwrap());
    let workspace = Database::unconfigured(Connection::open(&path).unwrap(), Some(key), false);
    assert_eq!(
        workspace.initialize_schema(false, false).unwrap_err().code,
        "MIGRATION_BACKUP_FAILED"
    );
    assert_eq!(version(&workspace.lock().unwrap()).unwrap(), 1);
    assert_eq!(snapshots(dir.path()).len(), 1);
    drop(workspace);
    assert_eq!(
        Database::open(&path).unwrap().get_setting("keep").unwrap(),
        42
    );
}

#[test]
fn unrecognized_beta_extensions_are_preserved_without_advancing_the_ledger() {
    let dir = tempfile::tempdir().unwrap();
    for table in ["core_plugins", "core_settings", "core_note_block_versions"] {
        let path = dir.path().join(table);
        let db = Connection::open(&path).unwrap();
        beta(&db);
        db.execute_batch(&format!(
            "ALTER TABLE {table} ADD COLUMN extra TEXT DEFAULT 'recoverable';"
        ))
        .unwrap();
        drop(db);
        assert_eq!(
            Database::open(&path).err().unwrap().code,
            "DATABASE_SCHEMA_INVALID"
        );
        let original = Connection::open(&path).unwrap();
        assert!(
            original
                .column_exists(None::<&str>, table, "extra")
                .unwrap()
        );
        assert_eq!(version(&original).unwrap(), 1);
    }
}

#[test]
#[ignore = "run scripts/test-beta-database.mjs to generate a workspace with the released client"]
fn upgrade_released_database() {
    use crate::core::sync_core::{RemoteApplyOutcome, SyncChange};
    use serde_json::Value;

    let source = PathBuf::from(std::env::var_os("ISLUNE_TEST_BETA_DIR").unwrap());
    let history: Vec<SyncChange> =
        serde_json::from_slice(&std::fs::read(source.join("history.json")).unwrap()).unwrap();
    let dir = tempfile::tempdir().unwrap();
    let old = source.join("beta.db");
    let copy = dir.path().join("upgrade.db");
    std::fs::copy(&old, &copy).unwrap();
    let db = Database::open(&copy).unwrap();
    assert_eq!(snapshots(dir.path()).len(), 1);
    let restored = Database::open(&dir.path().join("restore.db")).unwrap();
    restored.restore_from_backup(&old).unwrap();

    let vault_id = db
        .lock()
        .unwrap()
        .query_row(
            "SELECT value FROM core_meta WHERE key='sync_vault_id'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    let vault = std::sync::Arc::new(
        crate::core::vault::VaultKey::new(vault_id, zeroize::Zeroizing::new([42; 32])).unwrap(),
    );
    let archive =
        crate::core::sync_core::prepare_restore(&source.join("beta.islune-backup"), &vault)
            .unwrap();
    let fresh_dir = tempfile::tempdir().unwrap();
    let from_archive = crate::core::sync_core::restore_new_workspace(
        fresh_dir.path(),
        &fresh_dir.path().join("restored.db"),
        archive,
        vault,
    )
    .unwrap();
    assert_eq!(
        std::fs::read(fresh_dir.path().join("attachments/beta.txt")).unwrap(),
        b"beta attachment"
    );
    for target in [&db, &restored, &from_archive] {
        let sentinel = target.get_setting("migration.sentinel").unwrap();
        assert_eq!(sentinel, json!({"local":true}));
        assert_eq!(target.pending_sync_changes().unwrap(), history);
        let c = target.lock().unwrap();
        assert_eq!(version(&c).unwrap(), CURRENT);
        let offline: i64 = c
            .query_row(
                "SELECT count(*) FROM core_plugins WHERE installed=0 AND enabled=0",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(offline, 5);
    }

    if let Some(root) = std::env::var_os("ISLUNE_TEST_PLUGINS") {
        let root = PathBuf::from(root);
        let peer = Database::open(&dir.path().join("new.db")).unwrap();
        let mut declarations = vec![];
        let engines = dir.path().join("plugins");
        for name in [
            "fragments",
            "notes",
            "subscriptions",
            "task-list",
            "whiteboard",
        ] {
            let package = root.join(name);
            let read = |name: &str| -> Value {
                serde_json::from_slice(&std::fs::read(package.join(name)).unwrap()).unwrap()
            };
            let manifest = read("manifest.json");
            let dest = engines.join(manifest["id"].as_str().unwrap());
            std::fs::create_dir_all(&dest).unwrap();
            std::fs::copy(package.join("engine.wasm"), dest.join("engine.wasm")).unwrap();
            let settings = package
                .join("settings.json")
                .exists()
                .then(|| read("settings.json"));
            declarations.push((manifest, read("database/schema.json"), settings));
        }
        let register = |db: &Database| {
            let pool =
                crate::core::database::procedures::Pool::bind(db, engines.canonicalize().unwrap())
                    .unwrap();
            for (manifest, schema, settings) in &declarations {
                let permissions: Vec<String> =
                    serde_json::from_value(manifest["permissions"].clone()).unwrap();
                db.register_catalog_package(manifest, schema, &permissions, settings.as_ref())
                    .unwrap_or_else(|e| panic!("{}: {e:?}", manifest["id"]));
            }
            pool
        };
        let _pools = [
            register(&db),
            register(&restored),
            register(&from_archive),
            register(&peer),
        ];
        restored.restore_from_backup(&old).unwrap();
        for change in &history {
            assert_eq!(
                peer.apply_remote_change(change).unwrap(),
                RemoteApplyOutcome::Applied,
                "{} {}",
                change.plugin_id,
                change.table_name
            );
        }
        let physical = |db: &Database| {
            db.lock().unwrap().prepare(
                "SELECT sql FROM sqlite_schema WHERE sql IS NOT NULL AND tbl_name NOT GLOB 'core_*' ORDER BY name"
            ).unwrap().query_map([], |r| r.get::<_,String>(0)).unwrap().collect::<Result<Vec<_>,_>>().unwrap()
        };
        for target in [&db, &restored, &from_archive, &peer] {
            assert_eq!(physical(target), physical(&peer));
            let c = target.lock().unwrap();
            for sql in [
                "SELECT 1 FROM notes_revisions WHERE id='old-note' AND result_content=content",
                "SELECT 1 FROM task_list_tasks WHERE id='old-task' AND title='保留的任务'",
                "SELECT 1 FROM core_retired_data WHERE record_id='old-task' AND json_extract(payload,'$.legacy_event.room')='B'",
                "SELECT 1 FROM fragments_items WHERE id='old-fragment' AND document IS NOT NULL AND url='https://example.org/'",
                "SELECT 1 FROM fragments_items WHERE id='old-tagged-fragment' AND title='片段' AND json_extract(tags,'$[0]')='history/old'",
                "SELECT 1 FROM subs_services WHERE id='old-service' AND auto_renew=1 AND price_minor=12099",
                "SELECT 1 FROM whiteboard_boards WHERE id='old-board' AND json_extract(elements,'$[0].id')='shape'",
            ] {
                assert!(c.prepare(sql).unwrap().exists([]).unwrap(), "{sql}");
            }
        }
        assert_eq!(db.pending_sync_changes().unwrap(), history);
        assert!(peer.pending_sync_changes().unwrap().is_empty());
    }
    std::fs::write(source.join("verified"), b"ok").unwrap();
}
