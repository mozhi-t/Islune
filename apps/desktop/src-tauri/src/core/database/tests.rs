use std::path::Path;

use serde_json::{Value, json};
use tempfile::TempDir;

use super::Database;
use crate::core::sync_core::RemoteApplyOutcome;

fn seeded(path: &Path) -> Database {
    let database = Database::open(path).unwrap();
    database.seed_test_packages().unwrap();
    database
}
fn note(database: &Database, id: &str, title: &str) -> Value {
    database.dispatch("org.example.library","insert",json!({"table":"documents","values":{"id":id,"title":title,"content":{"type":"doc","content":[]}}})).unwrap()
}

#[test]
fn stale_editor_update_does_not_write_data_history_or_sync_changes() {
    let temp = TempDir::new().unwrap();
    let database = seeded(&temp.path().join("db"));
    let read_by_editor = note(&database, "n", "version one");
    let latest = database
        .dispatch(
            "org.example.library",
            "update",
            json!({"table":"documents","where":{"id":"n"},"values":{"title":"updated elsewhere"},"expectedVersion":read_by_editor["version"]}),
        )
        .unwrap();
    assert_eq!(latest["version"], 2);
    let pending_before = database.pending_sync_changes().unwrap().len();
    let revisions_before = database
        .dispatch("org.example.library", "count", json!({"table":"revisions"}))
        .unwrap();
    let failure = database
        .dispatch(
            "org.example.library",
            "update",
            json!({"table":"documents","where":{"id":"n"},"values":{"title":"stale local draft"},"expectedVersion":read_by_editor["version"]}),
        )
        .unwrap_err();
    assert_eq!(failure.code, "VERSION_CONFLICT");
    let actual = database
        .dispatch(
            "org.example.library",
            "select",
            json!({"table":"documents","where":{"id":"n"}}),
        )
        .unwrap();
    assert_eq!(actual[0], latest);
    assert_eq!(
        database.pending_sync_changes().unwrap().len(),
        pending_before
    );
    assert_eq!(
        database
            .dispatch("org.example.library", "count", json!({"table":"revisions"}))
            .unwrap(),
        revisions_before
    );
    // Internal Core operations may omit the token; callers that supply one must
    // supply an integer, so null or a floating point token cannot skip the guard.
    for invalid in [Value::Null, json!(1.5), json!("2"), json!(0), json!(-1)] {
        assert_eq!(database.dispatch("org.example.library", "update", json!({"table":"documents","where":{"id":"n"},"values":{"title":"invalid"},"expectedVersion":invalid})).unwrap_err().code,"INVALID_ARGUMENT");
    }
    let saved = database.dispatch("org.example.library", "update", json!({"table":"documents","where":{"id":"n"},"values":{"title":"fresh editor"},"expectedVersion":latest["version"]})).unwrap();
    assert_eq!(saved["version"], 3);
    assert_eq!(
        database.pending_sync_changes().unwrap().len(),
        pending_before + 1
    );
}
fn plugin() -> Value {
    json!({"id":"com.example.test","name":"Test","version":"1.0.0","apiVersion":"1.x","dbNamespace":"sample","permissions":["storage.own"],"contributes":{"resources":[{"type":"sessions","table":"sessions","fields":["title"],"actions":["read"]}]}})
}
fn plugin_schema(version: i64) -> Value {
    json!({"schemaVersion":version,"tables":[{"name":"sessions","columns":[{"name":"title","type":"TEXT","default":"","notNull":true}]}]})
}

#[test]
fn pagination_uses_a_stable_id_tiebreaker_without_repeated_or_missing_rows() {
    let temp = TempDir::new().unwrap();
    let database = Database::open(&temp.path().join("db")).unwrap();
    database
        .register_plugin(&plugin(), &plugin_schema(1))
        .unwrap();
    for id in ["c", "a", "f", "b", "g", "e", "d"] {
        database
            .dispatch(
                "com.example.test",
                "insert",
                json!({"table":"sessions","values":{"id":id,"title":"same sort value"}}),
            )
            .unwrap();
    }
    for descending in [false, true] {
        let mut collected = Vec::new();
        for offset in [0, 2, 4, 6, 8] {
            let page = database.dispatch("com.example.test", "select", json!({"table":"sessions","orderBy":"title","descending":descending,"limit":2,"offset":offset})).unwrap();
            collected.extend(
                page.as_array()
                    .unwrap()
                    .iter()
                    .map(|row| row["id"].as_str().unwrap().to_string()),
            );
        }
        let mut expected = ["a", "b", "c", "d", "e", "f", "g"]
            .map(String::from)
            .to_vec();
        if descending {
            expected.reverse();
        }
        assert_eq!(collected, expected);
    }
    let by_id = database
        .dispatch(
            "com.example.test",
            "select",
            json!({"table":"sessions","orderBy":"id","limit":2,"offset":2}),
        )
        .unwrap();
    assert_eq!(by_id[0]["id"], "c");
    assert_eq!(by_id[1]["id"], "d");
    let first = database
        .dispatch(
            "com.example.test",
            "select",
            json!({"table":"sessions","orderBy":"title","limit":2}),
        )
        .unwrap();
    let explicit_zero = database
        .dispatch(
            "com.example.test",
            "select",
            json!({"table":"sessions","orderBy":"title","limit":2,"offset":0}),
        )
        .unwrap();
    assert_eq!(first, explicit_zero);
    assert!(
        database
            .dispatch(
                "com.example.test",
                "select",
                json!({"table":"sessions","offset":1_000_000})
            )
            .unwrap()
            .as_array()
            .unwrap()
            .is_empty()
    );
}

#[test]
fn pagination_rejects_invalid_offsets_instead_of_coercing_them() {
    let temp = TempDir::new().unwrap();
    let database = Database::open(&temp.path().join("db")).unwrap();
    database
        .register_plugin(&plugin(), &plugin_schema(1))
        .unwrap();
    for invalid in [
        json!(-1),
        json!(1.5),
        json!("1"),
        json!("0; DROP TABLE sample_sessions"),
        Value::Null,
        json!(true),
        json!(1_000_001),
        json!(u64::MAX),
        json!({}),
        json!([]),
    ] {
        let failure = database
            .dispatch(
                "com.example.test",
                "select",
                json!({"table":"sessions","offset":invalid}),
            )
            .unwrap_err();
        assert_eq!(failure.code, "INVALID_ARGUMENT");
    }
    assert!(
        database
            .dispatch(
                "com.example.test",
                "select",
                json!({"table":"sessions","offset":0})
            )
            .is_ok()
    );
}

#[test]
fn persists_json_and_searches_chinese_after_reopen() {
    let temp = TempDir::new().unwrap();
    let path = temp.path().join("workspace.db");
    {
        let database = seeded(&path);
        note(&database, "n1", "我的中文笔记");
        database
            .set_setting("appearance", json!({"theme":"dark"}))
            .unwrap();
    }
    let database = seeded(&path);
    let rows = database
        .dispatch(
            "org.example.library",
            "select",
            json!({"table":"documents"}),
        )
        .unwrap();
    assert_eq!(rows[0]["content"], json!({"type":"doc","content":[]}));
    assert_eq!(database.get_setting("appearance").unwrap()["theme"], "dark");
    assert_eq!(database.search("中文").unwrap()[0]["id"], "n1");
}

#[test]
fn ownership_rejects_cross_plugin_core_and_injected_identifiers() {
    let temp = TempDir::new().unwrap();
    let database = seeded(&temp.path().join("db"));
    note(&database, "n", "secret");
    for table in [
        "library_documents",
        "core_settings",
        "documents; DROP TABLE library_documents;--",
    ] {
        assert_eq!(
            database
                .dispatch("org.example.store", "select", json!({"table":table}))
                .unwrap_err()
                .code,
            "PERMISSION_DENIED"
        );
    }
    assert!(
        database
            .dispatch(
                "org.example.library",
                "select",
                json!({"table":"documents","orderBy":"title; DROP TABLE library_documents"})
            )
            .is_err()
    );
    assert_eq!(
        database
            .dispatch(
                "org.example.library",
                "select",
                json!({"table":"documents"})
            )
            .unwrap()
            .as_array()
            .unwrap()
            .len(),
        1
    );
}

#[test]
fn sqlite_authorizer_denies_core_reads_and_attach_then_clears_its_scope() {
    let temp = TempDir::new().unwrap();
    let database = seeded(&temp.path().join("db"));
    let registered = database.plugin_list().unwrap().as_array().unwrap().len() as i64;
    let connection = database.lock().unwrap();
    let forbidden = super::query::guarded(&connection, "library_documents", || {
        let _: i64 =
            connection.query_row("SELECT count(*) FROM core_plugins", [], |row| row.get(0))?;
        Ok(())
    });
    assert!(forbidden.is_err());
    let attach = super::query::guarded(&connection, "library_documents", || {
        connection.execute_batch("ATTACH DATABASE ':memory:' AS escape")?;
        Ok(())
    });
    assert!(attach.is_err());
    let core_count: i64 = connection
        .query_row("SELECT count(*) FROM core_plugins", [], |row| row.get(0))
        .unwrap();
    assert_eq!(core_count, registered);
}

#[test]
fn count_uses_owned_table_and_excludes_tombstones() {
    let temp = TempDir::new().unwrap();
    let database = seeded(&temp.path().join("db"));
    note(&database, "a", "one");
    note(&database, "b", "two");
    assert_eq!(
        database
            .dispatch("org.example.library", "count", json!({"table":"documents"}))
            .unwrap()["count"],
        2
    );
    database
        .dispatch(
            "org.example.library",
            "delete",
            json!({"table":"documents","where":{"id":"a"}}),
        )
        .unwrap();
    assert_eq!(
        database
            .dispatch("org.example.library", "count", json!({"table":"documents"}))
            .unwrap()["count"],
        1
    );
    assert!(
        database
            .dispatch(
                "org.example.store",
                "count",
                json!({"table":"library_documents"})
            )
            .is_err()
    );
}

#[test]
fn permission_revocation_and_disable_apply_immediately() {
    let temp = TempDir::new().unwrap();
    let database = seeded(&temp.path().join("db"));
    database
        .set_plugin_permissions("org.example.library", &[])
        .unwrap();
    assert_eq!(
        database
            .dispatch(
                "org.example.library",
                "select",
                json!({"table":"documents"})
            )
            .unwrap_err()
            .code,
        "PERMISSION_DENIED"
    );
    database.seed_test_packages().unwrap();
    assert!(
        database
            .plugin_permissions("org.example.library")
            .unwrap()
            .is_empty()
    );
    database
        .set_plugin_permissions("org.example.library", &["storage.own".into()])
        .unwrap();
    database
        .set_plugin_enabled("org.example.library", false)
        .unwrap();
    assert_eq!(
        database
            .dispatch(
                "org.example.library",
                "select",
                json!({"table":"documents"})
            )
            .unwrap_err()
            .code,
        "PLUGIN_DISABLED"
    );
}

#[test]
fn money_is_integer_and_metadata_cannot_be_spoofed() {
    let temp = TempDir::new().unwrap();
    let database = seeded(&temp.path().join("db"));
    assert!(
        database
            .dispatch(
                "org.example.store",
                "insert",
                json!({"table":"services","values":{"name":"Example","price_minor":12.34}})
            )
            .is_err()
    );
    assert!(
        database
            .dispatch(
                "org.example.library",
                "insert",
                json!({"table":"documents","values":{"title":"bad","version":900}})
            )
            .is_err()
    );
    let row = database
        .dispatch(
            "org.example.store",
            "insert",
            json!({"table":"services","values":{"name":"Example","price_minor":1234}}),
        )
        .unwrap();
    assert_eq!(row["price_minor"], 1234);
}

#[test]
fn migration_is_transactional_and_namespace_is_immutable() {
    let temp = TempDir::new().unwrap();
    let database = Database::open(&temp.path().join("db")).unwrap();
    let manifest = plugin();
    database
        .register_plugin(&manifest, &plugin_schema(1))
        .unwrap();
    database
        .dispatch(
            "com.example.test",
            "insert",
            json!({"table":"sessions","values":{"id":"s","title":"kept"}}),
        )
        .unwrap();
    let mut next = plugin_schema(2);
    next["tables"][0]["columns"]
        .as_array_mut()
        .unwrap()
        .push(json!({"name":"duration","type":"INTEGER","notNull":true,"default":1500}));
    database.register_plugin(&manifest, &next).unwrap();
    assert_eq!(
        database
            .dispatch("com.example.test", "select", json!({"table":"sessions"}))
            .unwrap()[0]["duration"],
        1500
    );
    let mut broken = next.clone();
    broken["schemaVersion"] = json!(3);
    broken["tables"][0]["columns"][0]["type"] = json!("INTEGER");
    assert!(database.register_plugin(&manifest, &broken).is_err());
    assert_eq!(database.plugin_list().unwrap()[0]["schemaVersion"], 2);
    let mut hijack = manifest;
    hijack["dbNamespace"] = json!("stolen");
    assert!(database.register_plugin(&hijack, &next).is_err());
}

#[test]
fn migration_failure_rolls_back_schema_registry_and_new_columns() {
    let temp = TempDir::new().unwrap();
    let database = Database::open(&temp.path().join("db")).unwrap();
    database
        .register_plugin(&plugin(), &plugin_schema(1))
        .unwrap();
    let next = json!({"schemaVersion":2,"tables":[{"name":"sessions","columns":[{"name":"title","type":"TEXT","notNull":true,"default":""},{"name":"good","type":"INTEGER","default":1},{"name":"bad","type":"TEXT","notNull":true}]}]});
    assert!(database.register_plugin(&plugin(), &next).is_err());
    assert_eq!(database.plugin_list().unwrap()[0]["schemaVersion"], 1);
    let connection = database.lock().unwrap();
    assert!(
        !connection
            .column_exists(None::<&str>, "sample_sessions", "good")
            .unwrap()
    );
}

#[test]
fn writes_and_sync_log_roll_back_together() {
    let temp = TempDir::new().unwrap();
    let database = seeded(&temp.path().join("db"));
    database.lock().unwrap().execute_batch("CREATE TRIGGER fail_outbox BEFORE INSERT ON core_sync_changes BEGIN SELECT RAISE(ABORT,'outbox unavailable'); END;").unwrap();
    assert!(
        database
            .dispatch(
                "org.example.library",
                "insert",
                json!({"table":"documents","values":{"id":"n","title":"must rollback"}})
            )
            .is_err()
    );
    assert!(
        database
            .dispatch(
                "org.example.library",
                "select",
                json!({"table":"documents"})
            )
            .unwrap()
            .as_array()
            .unwrap()
            .is_empty()
    );
    assert!(database.pending_sync_changes().unwrap().is_empty());
}

#[test]
fn updates_keep_versions_and_delete_creates_tombstone() {
    let temp = TempDir::new().unwrap();
    let database = seeded(&temp.path().join("db"));
    note(&database, "n", "first");
    let updated = database
        .dispatch(
            "org.example.library",
            "update",
            json!({"table":"documents","where":{"id":"n"},"values":{"title":"second"}}),
        )
        .unwrap();
    assert_eq!(updated["version"], 2);
    let revisions = database
        .dispatch(
            "org.example.library",
            "select",
            json!({"table":"revisions"}),
        )
        .unwrap();
    assert_eq!(
        revisions,
        json!([]),
        "the host must not invent undeclared history writes"
    );
    let deleted = database
        .dispatch(
            "org.example.library",
            "delete",
            json!({"table":"documents","where":{"id":"n"}}),
        )
        .unwrap();
    assert_eq!(deleted["version"], 3);
    assert!(deleted["deleted_at"].is_string());
    assert!(
        database
            .dispatch(
                "org.example.library",
                "select",
                json!({"table":"documents"})
            )
            .unwrap()
            .as_array()
            .unwrap()
            .is_empty()
    );
    assert_eq!(
        database
            .pending_sync_changes()
            .unwrap()
            .last()
            .unwrap()
            .action,
        "delete"
    );
}

#[test]
fn remote_changes_are_idempotent_and_never_echo_to_outbox() {
    let temp = TempDir::new().unwrap();
    let first = seeded(&temp.path().join("a"));
    let second = seeded(&temp.path().join("b"));
    note(&first, "n", "synced");
    let change = first.pending_sync_changes().unwrap().remove(0);
    assert_eq!(
        second.apply_remote_change(&change).unwrap(),
        RemoteApplyOutcome::Applied
    );
    assert_eq!(
        second.apply_remote_change(&change).unwrap(),
        RemoteApplyOutcome::Duplicate
    );
    assert!(second.pending_sync_changes().unwrap().is_empty());
    assert_eq!(
        second
            .dispatch(
                "org.example.library",
                "select",
                json!({"table":"documents"})
            )
            .unwrap()[0]["title"],
        "synced"
    );
}

#[test]
fn concurrent_edits_keep_both_payloads() {
    let temp = TempDir::new().unwrap();
    let first = seeded(&temp.path().join("a"));
    let second = seeded(&temp.path().join("b"));
    note(&first, "n", "initial");
    second
        .apply_remote_change(&first.pending_sync_changes().unwrap()[0])
        .unwrap();
    for (database, title) in [(&first, "first"), (&second, "second")] {
        database
            .dispatch(
                "org.example.library",
                "update",
                json!({"table":"documents","where":{"id":"n"},"values":{"title":title}}),
            )
            .unwrap();
    }
    let change = first
        .pending_sync_changes()
        .unwrap()
        .into_iter()
        .rfind(|change| change.table_name == "library_documents")
        .unwrap();
    assert_eq!(
        second.apply_remote_change(&change).unwrap(),
        RemoteApplyOutcome::Conflict
    );
    assert_eq!(
        second
            .dispatch(
                "org.example.library",
                "select",
                json!({"table":"documents"})
            )
            .unwrap()[0]["title"],
        "second"
    );
    let encoded: String = second
        .lock()
        .unwrap()
        .query_row("SELECT payload FROM core_sync_conflicts", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(
        serde_json::from_str::<Value>(&encoded).unwrap()["payload"]["title"],
        "first"
    );
}

#[test]
fn setup_finds_synced_widgets_without_records_and_maps_legacy_ids() {
    let temp = TempDir::new().unwrap();
    let first = Database::open(&temp.path().join("a")).unwrap();
    let second = Database::open(&temp.path().join("b")).unwrap();
    first
        .save_dashboard(
            "default",
            json!({"board":[
                {"pluginId":"system","widgetId":"clock"},
                {"pluginId":"official.calendar","widgetId":"agenda"},
                {"pluginId":"official.task-list","widgetId":"tasks"},
                {"pluginId":"official.ideas","widgetId":"ideas"},
            ]}),
        )
        .unwrap();
    first
        .save_dashboard(
            "mobile",
            json!({
                "gridVersion":2,
                "portrait":[{"pluginId":"com.example.portrait","widgetId":"portrait"}],
                "landscape":[{"pluginId":"com.example.wide","widgetId":"wide"}],
                "ignored":[{"pluginId":"com.example.ignore"}]
            }),
        )
        .unwrap();
    assert!(first.synced_plugin_ids().unwrap().is_empty());
    for change in first.pending_sync_changes().unwrap() {
        second.apply_remote_change(&change).unwrap();
    }
    assert_eq!(
        second.synced_plugin_ids().unwrap(),
        [
            "com.example.portrait",
            "com.example.wide",
            "official.fragments",
            "official.task-list"
        ]
    );
}

#[test]
fn missing_plugin_changes_replay_after_install() {
    let temp = TempDir::new().unwrap();
    let first = Database::open(&temp.path().join("a")).unwrap();
    let second = Database::open(&temp.path().join("b")).unwrap();
    first.register_plugin(&plugin(), &plugin_schema(1)).unwrap();
    first
        .dispatch(
            "com.example.test",
            "insert",
            json!({"table":"sessions","values":{"title":"wait for install"}}),
        )
        .unwrap();
    let change = first.pending_sync_changes().unwrap().remove(0);
    #[cfg(not(target_os = "android"))]
    assert!(first.synced_plugin_ids().unwrap().is_empty());
    assert_eq!(
        second.apply_remote_change(&change).unwrap(),
        RemoteApplyOutcome::Deferred
    );
    #[cfg(not(target_os = "android"))]
    assert_eq!(second.synced_plugin_ids().unwrap(), ["com.example.test"]);
    second
        .register_plugin(&plugin(), &plugin_schema(1))
        .unwrap();
    assert_eq!(second.replay_deferred_changes().unwrap(), 1);
    #[cfg(not(target_os = "android"))]
    assert_eq!(second.synced_plugin_ids().unwrap(), ["com.example.test"]);
    assert_eq!(
        second
            .dispatch("com.example.test", "select", json!({"table":"sessions"}))
            .unwrap()[0]["title"],
        "wait for install"
    );
}

#[test]
fn parked_sync_change_wakes_after_schema_upgrade() {
    let temp = TempDir::new().unwrap();
    let writer = Database::open(&temp.path().join("writer")).unwrap();
    let receiver = Database::open(&temp.path().join("receiver")).unwrap();
    writer
        .register_plugin(&plugin(), &plugin_schema(2))
        .unwrap();
    receiver
        .register_plugin(&plugin(), &plugin_schema(1))
        .unwrap();
    writer.dispatch(
        "com.example.test", "insert",
        json!({"table":"sessions","values":{"title":"saved while the old schema was installed"}}),
    ).unwrap();
    let change = writer.pending_sync_changes().unwrap().remove(0);
    assert_eq!(
        receiver.apply_remote_change(&change).unwrap(),
        RemoteApplyOutcome::Deferred
    );
    receiver
        .connection
        .lock()
        .unwrap()
        .execute(
            "UPDATE core_sync_inbox SET received_at='2000-01-01T00:00:00.000Z'",
            [],
        )
        .unwrap();
    receiver.delay_sync_inbox(&change.operation_id, 10).unwrap();
    assert!(receiver.due_sync_inbox().unwrap().is_empty());

    receiver
        .register_plugin(&plugin(), &plugin_schema(1))
        .unwrap();
    assert!(receiver.due_sync_inbox().unwrap().is_empty());
    receiver
        .register_plugin(&plugin(), &plugin_schema(2))
        .unwrap();
    let ready = receiver.due_sync_inbox().unwrap();
    assert_eq!(ready.len(), 1);
    let saved = serde_json::from_str(&ready[0].1).unwrap();
    assert_eq!(
        receiver.apply_remote_change(&saved).unwrap(),
        RemoteApplyOutcome::Applied
    );
    assert!(receiver.due_sync_inbox().unwrap().is_empty());
}

#[test]
fn developer_mode_is_opt_in_and_cannot_be_enabled_by_a_backup() {
    use super::settings::{DEVELOPER_MODE, DEVELOPER_PREVIEW};
    let temp = TempDir::new().unwrap();
    let db = Database::open(&temp.path().join("db")).unwrap();
    let backup = temp.path().join("backup.sqlite");
    assert!(!db.developer_mode().unwrap());
    assert!(db.set_setting(DEVELOPER_MODE, json!("true")).is_err());
    assert!(db.set_setting(DEVELOPER_PREVIEW, json!(true)).is_err());
    db.set_setting(DEVELOPER_MODE, json!(true)).unwrap();
    db.set_setting(DEVELOPER_PREVIEW, json!(true)).unwrap();
    db.create_backup(&backup).unwrap();
    db.set_setting(DEVELOPER_PREVIEW, json!(false)).unwrap();
    db.set_setting(DEVELOPER_MODE, json!(false)).unwrap();
    db.restore_from_backup(&backup).unwrap();
    assert!(!db.developer_mode().unwrap());
    assert_eq!(db.get_setting(DEVELOPER_PREVIEW).unwrap(), false);
}

#[test]
fn removing_an_overlapping_plugin_namespace_keeps_developer_options() {
    use super::settings::{DEVELOPER_MODE, DEVELOPER_PREVIEW};
    let temp = TempDir::new().unwrap();
    let db = Database::open(&temp.path().join("db")).unwrap();
    let mut manifest = plugin();
    manifest["dbNamespace"] = json!("developer");
    db.register_plugin(&manifest, &plugin_schema(1)).unwrap();
    db.set_setting(DEVELOPER_MODE, json!(true)).unwrap();
    db.set_setting(DEVELOPER_PREVIEW, json!(true)).unwrap();
    db.set_setting("ui.developer.color", json!("blue")).unwrap();
    db.remove_plugin(manifest["id"].as_str().unwrap(), true)
        .unwrap();
    assert_eq!(db.get_setting("ui.developer.color").unwrap(), Value::Null);
    assert_eq!(db.get_setting(DEVELOPER_MODE).unwrap(), true);
    assert!(db.developer_mode().unwrap());
    assert_eq!(db.get_setting(DEVELOPER_PREVIEW).unwrap(), true);
}

#[test]
fn backup_is_consistent_and_restore_rotates_device_identity() {
    let temp = TempDir::new().unwrap();
    let database = seeded(&temp.path().join("db"));
    note(&database, "old", "saved");
    let original: String = database
        .lock()
        .unwrap()
        .query_row(
            "SELECT value FROM core_meta WHERE key='device_id'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    let backup = temp.path().join("snapshot.sqlite");
    database.create_backup(&backup).unwrap();
    note(&database, "new", "after snapshot");
    database.restore_from_backup(&backup).unwrap();
    assert_eq!(
        database
            .dispatch(
                "org.example.library",
                "select",
                json!({"table":"documents"})
            )
            .unwrap()
            .as_array()
            .unwrap()
            .len(),
        1
    );
    assert_eq!(database.pending_sync_changes().unwrap().len(), 1);
    let restored: String = database
        .lock()
        .unwrap()
        .query_row(
            "SELECT value FROM core_meta WHERE key='device_id'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_ne!(original, restored);
    note(&database, "fresh", "new device");
    assert_eq!(
        database
            .pending_sync_changes()
            .unwrap()
            .iter()
            .find(|change| change.device_id == restored)
            .unwrap()
            .sequence,
        1
    );
}

#[test]
fn plugin_storage_is_separate_and_uninstall_retains_data() {
    let temp = TempDir::new().unwrap();
    let database = seeded(&temp.path().join("db"));
    database
        .register_plugin(&plugin(), &plugin_schema(1))
        .unwrap();
    database
        .dispatch(
            "com.example.test",
            "storage.set",
            json!({"key":"shared","value":{"secret":true}}),
        )
        .unwrap();
    assert!(
        database
            .dispatch(
                "org.example.library",
                "storage.get",
                json!({"key":"shared"})
            )
            .unwrap()
            .is_null()
    );
    database
        .dispatch(
            "com.example.test",
            "insert",
            json!({"table":"sessions","values":{"title":"retained"}}),
        )
        .unwrap();
    database.remove_plugin("com.example.test", false).unwrap();
    database
        .register_plugin(&plugin(), &plugin_schema(1))
        .unwrap();
    database
        .set_plugin_enabled("com.example.test", true)
        .unwrap();
    assert_eq!(
        database
            .dispatch("com.example.test", "select", json!({"table":"sessions"}))
            .unwrap()[0]["title"],
        "retained"
    );
}

#[test]
fn resource_api_checks_grants_and_exported_fields() {
    let temp = TempDir::new().unwrap();
    let database = seeded(&temp.path().join("db"));
    database
        .register_plugin(&plugin(), &plugin_schema(1))
        .unwrap();
    database
        .dispatch(
            "com.example.test",
            "insert",
            json!({"table":"sessions","values":{"title":"export"}}),
        )
        .unwrap();
    let rows = database
        .dispatch(
            "org.example.library",
            "resources.query",
            json!({"provider":"com.example.test","resource":"sessions","action":"read"}),
        )
        .unwrap();
    assert_eq!(rows[0]["title"], "export");
    assert!(rows[0].get("version").is_none());
    assert!(
        database
            .dispatch(
                "com.example.test",
                "resources.query",
                json!({"provider":"org.example.library","resource":"documents"})
            )
            .is_err()
    );
}

#[test]
fn trash_restore_and_permanent_delete_are_distinct() {
    let temp = TempDir::new().unwrap();
    let database = seeded(&temp.path().join("db"));
    note(&database, "n", "trash");
    assert_eq!(
        database
            .purge_record("org.example.library", "documents", "n")
            .unwrap_err()
            .code,
        "CONFIRMATION_REQUIRED"
    );
    database
        .dispatch(
            "org.example.library",
            "delete",
            json!({"table":"documents","where":{"id":"n"}}),
        )
        .unwrap();
    assert_eq!(
        database
            .dispatch(
                "org.example.library",
                "select",
                json!({"table":"documents","deletedOnly":true})
            )
            .unwrap()
            .as_array()
            .unwrap()
            .len(),
        1
    );
    database
        .dispatch(
            "org.example.library",
            "restore",
            json!({"table":"documents","where":{"id":"n"}}),
        )
        .unwrap();
    assert_eq!(
        database
            .dispatch(
                "org.example.library",
                "select",
                json!({"table":"documents"})
            )
            .unwrap()[0]["title"],
        "trash"
    );
    database
        .dispatch(
            "org.example.library",
            "delete",
            json!({"table":"documents","where":{"id":"n"}}),
        )
        .unwrap();
    database
        .purge_record("org.example.library", "documents", "n")
        .unwrap();
    assert!(
        database
            .dispatch(
                "org.example.library",
                "select",
                json!({"table":"documents","includeDeleted":true})
            )
            .unwrap()
            .as_array()
            .unwrap()
            .is_empty()
    );
}

#[test]
fn large_dashboard_round_trips_through_sync() {
    let temp = TempDir::new().unwrap();
    let first = seeded(&temp.path().join("a"));
    let second = seeded(&temp.path().join("b"));
    let layout = json!({"board":[{"settings":{"text":"x".repeat(1024 * 1024)}}]});
    first.save_dashboard("default", layout.clone()).unwrap();
    let change = first.pending_sync_changes().unwrap().remove(0);
    assert_eq!(
        second.apply_remote_change(&change).unwrap(),
        RemoteApplyOutcome::Applied
    );
    assert_eq!(second.load_dashboard("default").unwrap(), layout);
}

#[test]
fn concurrent_phone_and_desktop_layout_edits_sync_without_replacing_each_other() {
    let temp = TempDir::new().unwrap();
    let desktop = seeded(&temp.path().join("desktop"));
    let phone = seeded(&temp.path().join("phone"));
    let wide = json!({"board":[{"instanceId":"clock","x":10,"y":0,"w":2,"h":2}]});
    let mobile = json!({
        "gridVersion": 2,
        "portrait": [],
        "landscape": [{"instanceId":"clock","x":6,"y":0,"w":2,"h":2}]
    });
    // Each user edits the same widget locally before the next sync.
    desktop.save_dashboard("default", wide.clone()).unwrap();
    phone.save_dashboard("mobile", mobile.clone()).unwrap();
    let desktop_edit = desktop.pending_sync_changes().unwrap().remove(0);
    let phone_edit = phone.pending_sync_changes().unwrap().remove(0);
    assert_eq!(
        desktop.apply_remote_change(&phone_edit).unwrap(),
        RemoteApplyOutcome::Applied
    );
    assert_eq!(
        phone.apply_remote_change(&desktop_edit).unwrap(),
        RemoteApplyOutcome::Applied
    );
    for db in [&desktop, &phone] {
        assert_eq!(db.load_dashboard("default").unwrap(), wide);
        assert_eq!(db.load_dashboard("mobile").unwrap(), mobile);
    }
}

#[test]
fn dashboard_layouts_sync_through_a_core_whitelist() {
    let temp = TempDir::new().unwrap();
    let first = seeded(&temp.path().join("a"));
    let second = seeded(&temp.path().join("b"));
    first
        .save_dashboard(
            "default",
            json!({"widgets":[{"id":"widget","x":0,"y":1,"w":4,"h":3}]}),
        )
        .unwrap();
    let change = first.pending_sync_changes().unwrap().remove(0);
    assert_eq!(change.plugin_id, "core.dashboard");
    assert_eq!(
        second.apply_remote_change(&change).unwrap(),
        RemoteApplyOutcome::Applied
    );
    assert_eq!(
        second.load_dashboard("default").unwrap()["widgets"][0]["id"],
        "widget"
    );
    let mut forged = change;
    forged.operation_id = uuid::Uuid::new_v4().to_string();
    forged.new_revision = forged.operation_id.clone();
    forged.table_name = "core_settings".into();
    assert!(second.apply_remote_change(&forged).is_err());
}

#[test]
fn conflict_resolution_propagates_and_preserves_user_choice() {
    let temp = TempDir::new().unwrap();
    let first = seeded(&temp.path().join("a"));
    let second = seeded(&temp.path().join("b"));
    note(&first, "n", "initial");
    second
        .apply_remote_change(&first.pending_sync_changes().unwrap()[0])
        .unwrap();
    for (database, title) in [(&first, "first"), (&second, "second")] {
        database
            .dispatch(
                "org.example.library",
                "update",
                json!({"table":"documents","where":{"id":"n"},"values":{"title":title}}),
            )
            .unwrap();
    }
    let first_edit = first
        .pending_sync_changes()
        .unwrap()
        .into_iter()
        .rfind(|change| change.table_name == "library_documents")
        .unwrap();
    second.apply_remote_change(&first_edit).unwrap();
    let conflicts = second.sync_conflicts().unwrap();
    let chosen = second
        .resolve_sync_conflict(conflicts[0]["id"].as_str().unwrap(), true)
        .unwrap();
    assert_eq!(chosen["title"], "first");
    assert!(
        second
            .sync_conflicts()
            .unwrap()
            .as_array()
            .unwrap()
            .is_empty()
    );
    let resolution = second
        .pending_sync_changes()
        .unwrap()
        .into_iter()
        .find(|change| !change.resolved_revisions.is_empty())
        .unwrap();
    assert_eq!(
        first.apply_remote_change(&resolution).unwrap(),
        RemoteApplyOutcome::Applied
    );
    assert_eq!(
        first
            .dispatch(
                "org.example.library",
                "select",
                json!({"table":"documents"})
            )
            .unwrap()[0]["title"],
        "first"
    );
}

#[test]
fn a_late_resolved_branch_does_not_reopen_the_conflict() {
    let temp = TempDir::new().unwrap();
    let first = seeded(&temp.path().join("a"));
    let second = seeded(&temp.path().join("b"));
    let third = seeded(&temp.path().join("c"));
    note(&first, "n", "initial");
    let initial = first.pending_sync_changes().unwrap().remove(0);
    second.apply_remote_change(&initial).unwrap();
    third.apply_remote_change(&initial).unwrap();
    for (database, title) in [(&first, "first"), (&second, "second")] {
        database
            .dispatch(
                "org.example.library",
                "update",
                json!({"table":"documents","where":{"id":"n"},"values":{"title":title}}),
            )
            .unwrap();
    }
    let first_edit = first
        .pending_sync_changes()
        .unwrap()
        .into_iter()
        .rfind(|change| change.table_name == "library_documents")
        .unwrap();
    let second_edit = second
        .pending_sync_changes()
        .unwrap()
        .into_iter()
        .rfind(|change| change.table_name == "library_documents")
        .unwrap();
    second.apply_remote_change(&first_edit).unwrap();
    let conflict = second.sync_conflicts().unwrap();
    second
        .resolve_sync_conflict(conflict[0]["id"].as_str().unwrap(), true)
        .unwrap();
    let resolution = second
        .pending_sync_changes()
        .unwrap()
        .into_iter()
        .find(|change| !change.resolved_revisions.is_empty())
        .unwrap();
    third.apply_remote_change(&second_edit).unwrap();
    third.apply_remote_change(&resolution).unwrap();
    assert_eq!(
        third.apply_remote_change(&first_edit).unwrap(),
        RemoteApplyOutcome::Duplicate
    );
    assert!(
        third
            .sync_conflicts()
            .unwrap()
            .as_array()
            .unwrap()
            .is_empty()
    );
    assert_eq!(
        third
            .dispatch(
                "org.example.library",
                "select",
                json!({"table":"documents"})
            )
            .unwrap()[0]["title"],
        "first"
    );
}

#[test]
fn declared_projection_obeys_settings_and_uninstall_modes() {
    let directory = tempfile::tempdir().unwrap();
    let database = Database::open(&directory.path().join("audit.db")).unwrap();
    let plugin = "org.example.audit";
    let install = || {
        database.register_plugin(
        &json!({"id":plugin,"name":"Audit","version":"1.0.0","apiVersion":"1.x","dbNamespace":"audit","permissions":["storage.own"]}),
        &json!({"schemaVersion":1,"tables":[
            {"name":"items","columns":[{"name":"title","type":"TEXT"}],"beforeUpdate":{"into":"revisions","setting":"auditEnabled","fields":{"title":"title"}}},
            {"name":"revisions","columns":[{"name":"title","type":"TEXT"}]}
        ]})).unwrap()
    };
    install();
    let request = |operation, payload| database.dispatch(plugin, operation, payload).unwrap();
    let revision_count = || {
        request("count", json!({"table":"revisions"}))["count"]
            .as_u64()
            .unwrap()
    };
    let history = || request("settings.get", json!({"key":"auditEnabled"}));

    request(
        "insert",
        json!({"table":"items","values":{"id":"board","title":"原记录"}}),
    );
    request(
        "update",
        json!({"table":"items","where":{"id":"board"},"values":{"title":"更新"}}),
    );
    assert_eq!(revision_count(), 1);
    request("settings.set", json!({"key":"auditEnabled","value":false}));
    request(
        "update",
        json!({"table":"items","where":{"id":"board"},"values":{"title":"停用后更新"}}),
    );
    assert_eq!(revision_count(), 1);

    database.remove_plugin(plugin, false).unwrap();
    install();
    assert_eq!(history(), false);
    assert_eq!(
        request("select", json!({"table":"items"}))[0]["title"],
        "停用后更新"
    );

    database.remove_plugin(plugin, true).unwrap();
    install();
    assert_eq!(history(), Value::Null);
    assert_eq!(request("select", json!({"table":"items"})), json!([]));
    assert_eq!(revision_count(), 0);
}
