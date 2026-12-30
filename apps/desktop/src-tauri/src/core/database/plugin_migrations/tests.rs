use super::*;
use crate::core::database::Database;
use rusqlite::Connection;
use serde_json::json;
use tempfile::tempdir;

const ID: &str = "org.example.migration";

fn manifest() -> Value {
    json!({"id":ID,"name":"Contacts","version":"1.0.0","dbNamespace":"book","entrypoints":{"wasm":"engine.wasm"},"permissions":["storage.own"]})
}

fn v1() -> Value {
    json!({"schemaVersion":1,"tables":[
        {"name":"contacts","columns":[
            {"name":"name","type":"TEXT"},{"name":"points","type":"TEXT"},
            {"name":"notes","type":"TEXT"},{"name":"old","type":"JSON"}
        ],"indexes":[{"name":"score","columns":["name"]},{"name":"old","columns":["old"]}],
        "search":{"title":"name","fields":["notes"]}},
        {"name":"unused","columns":[{"name":"data","type":"TEXT"}]}
    ]})
}

fn v2() -> Value {
    json!({"schemaVersion":2,"syncFrom":1,"tables":[
        {"name":"people","columns":[
            {"name":"full","type":"TEXT"},{"name":"points","type":"INTEGER"},
            {"name":"notes","type":"TEXT"},{"name":"old","type":"JSON"}
        ],"search":{"title":"full","fields":["notes"]}},
        {"name":"unused","columns":[{"name":"data","type":"TEXT"}]}
    ],"migrations":[{"to":2,"steps":[
        {"op":"renameTable","from":"contacts","to":"people"},
        {"op":"renameColumn","table":"people","from":"name","to":"full"},
        {"op":"set","table":"people","column":"points","value":{"kind":"column","column":"points","cast":"INTEGER"}}
    ]}]})
}

fn v3() -> Value {
    let mut next = v2();
    next["schemaVersion"] = json!(3);
    next["tables"] = json!([
        {"name":"people","columns":[
            {"name":"first","type":"TEXT"},{"name":"last","type":"TEXT"},
            {"name":"points","type":"INTEGER","default":10,"notNull":true},
            {"name":"notes","type":"TEXT","notNull":true,"default":"ready"},
            {"name":"copy","type":"TEXT"},{"name":"label","type":"TEXT"}
        ],"indexes":[{"name":"score","columns":["points","first"]}],
        "search":{"title":"label","fields":["notes"]}},
        {"name":"created","columns":[]}
    ]);
    next["migrations"].as_array_mut().unwrap().push(json!({"to":3,"steps":[
        {"op":"set","table":"people","column":"first","value":{"kind":"split","column":"full","separator":" ","index":0}},
        {"op":"set","table":"people","column":"last","value":{"kind":"split","column":"full","separator":" ","index":1}},
        {"op":"set","table":"people","column":"points","whenNull":true,"value":{"kind":"literal","value":10}},
        {"op":"set","table":"people","column":"notes","whenNull":true,"value":{"kind":"literal","value":"unknown"}},
        {"op":"set","table":"people","column":"copy","value":{"kind":"column","column":"notes"}},
        {"op":"set","table":"people","column":"label","value":{"kind":"concat","columns":["last","first"],"separator":", "}},
        {"op":"retireColumn","table":"people","column":"full"},
        {"op":"retireColumn","table":"people","column":"old"},
        {"op":"retireTable","table":"unused"}
    ]}));
    next
}

fn install(db: &Database, schema: &Value) {
    db.register_plugin(&manifest(), schema).unwrap();
}

fn insert(db: &Database, id: &str, score: &str) -> Value {
    db.dispatch(
        ID,
        "insert",
        json!({"table":"contacts","values":{
            "id":id,"name":"Ada Lovelace","points":score,"old":{"kept":true}
        }}),
    )
    .unwrap()
}

fn layout(db: &Connection) -> Vec<(String, String)> {
    db.prepare("SELECT name,sql FROM sqlite_schema WHERE tbl_name GLOB 'book_*' AND sql IS NOT NULL ORDER BY name")
        .unwrap().query_map([],|r|Ok((r.get(0)?,r.get(1)?))).unwrap().collect::<Result<_,_>>().unwrap()
}

#[test]
fn published_guide_migrates_v1_rows_to_v3() {
    let guide = include_str!(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../../docs/plugin-development/migrations.md"
    ));
    let mut examples = guide
        .split("```json")
        .skip(1)
        .map(|block| serde_json::from_str::<Value>(block.split("```").next().unwrap()).unwrap());
    let dir = tempdir().unwrap();
    let db = Database::open(&dir.path().join("example")).unwrap();
    install(&db, &examples.next().unwrap());
    db.dispatch(
        ID,
        "insert",
        json!({"table":"items","values":{"id":"one","code":"CN/42","quantity":"7"}}),
    )
    .unwrap();
    install(&db, &examples.next().unwrap());
    let row = db
        .lock()
        .unwrap()
        .query_row(
            "SELECT region,sku,count FROM book_stock WHERE id='one'",
            [],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, i64>(2)?,
                ))
            },
        )
        .unwrap();
    assert_eq!(row, ("CN".to_owned(), "42".to_owned(), 7));
}

#[test]
fn cross_version_rebuild_is_identical_to_fresh_and_incremental_installations() {
    let dir = tempdir().unwrap();
    let fresh = Database::open(&dir.path().join("fresh")).unwrap();
    install(&fresh, &v3());
    let target = layout(&fresh.lock().unwrap());
    for steps in [false, true] {
        let path = dir.path().join(format!("old-{steps}"));
        let db = Database::open(&path).unwrap();
        install(&db, &v1());
        let original = insert(&db, "one", "42");
        insert(&db, "two", "7");
        db.dispatch(
            ID,
            "delete",
            json!({"table":"contacts","where":{"id":"two"}}),
        )
        .unwrap();
        db.dispatch(
            ID,
            "insert",
            json!({"table":"unused","values":{"id":"kept","data":"retired"}}),
        )
        .unwrap();
        let history = db.pending_sync_changes().unwrap();
        if steps {
            install(&db, &v2());
        }
        install(&db, &v3());
        install(&db, &v3());
        drop(db);
        let db = Database::open(&path).unwrap();
        assert_eq!(layout(&db.lock().unwrap()), target);
        assert_eq!(db.pending_sync_changes().unwrap(), history);
        let row = &db
            .dispatch(ID, "select", json!({"table":"people"}))
            .unwrap()[0];
        assert_eq!(row["label"], "Lovelace, Ada");
        assert_eq!(row["points"], 42);
        assert_eq!(row["copy"], "unknown");
        assert_eq!(row["created_at"], original["created_at"]);
        assert_eq!(row["version"], 1);
        assert!(row.get("old").is_none());
        assert_eq!(
            db.dispatch(ID, "select", json!({"table":"people","deletedOnly":true}))
                .unwrap()[0]["id"],
            "two"
        );
        let new = db
            .dispatch(
                ID,
                "insert",
                json!({"table":"people","values":{"id":"new"}}),
            )
            .unwrap();
        assert_eq!(new["points"], 10);
        assert_eq!(new["notes"], "ready");
        assert_eq!(db.search("Lovelace").unwrap()[0]["title"], "Lovelace, Ada");
        let db = db.lock().unwrap();
        assert_eq!(
            db.query_row(
                "SELECT count(*) FROM core_plugin_migrations WHERE plugin_id=?1",
                [ID],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
            3
        );
        assert!(db.prepare("SELECT 1 FROM core_retired_data WHERE plugin_id=?1 AND record_id='kept' AND json_extract(payload,'$.data')='retired'").unwrap().exists([ID]).unwrap());
        assert!(db.prepare("SELECT 1 FROM core_retired_data WHERE plugin_id=?1 AND record_id='one' AND json_extract(payload,'$.old.kept')=1").unwrap().exists([ID]).unwrap());
    }
}

#[test]
fn preflight_checks_expression_types_and_nullability_even_for_empty_sources() {
    let dir = tempdir().unwrap();
    let db = Database::open(&dir.path().join("empty")).unwrap();
    install(&db, &v1());
    for expression in [
        json!({"kind":"literal","value":"42"}),
        json!({"kind":"column","column":"points"}),
        json!({"kind":"column","column":"points","cast":"REAL"}),
        json!({"kind":"split","column":"full","separator":" ","index":1}),
    ] {
        let mut invalid = v2();
        invalid["migrations"][0]["steps"][2]["value"] = expression;
        assert!(db.register_plugin(&manifest(), &invalid).is_err());
    }
    let mut required = v2();
    required["tables"][0]["columns"][1]["notNull"] = json!(true);
    assert!(db.register_plugin(&manifest(), &required).is_err());
    required["migrations"][0]["steps"]
        .as_array_mut()
        .unwrap()
        .push(json!({
            "op":"set","table":"people","column":"points",
            "value":{"kind":"coalesce","columns":["points"],"fallback":0}
        }));
    install(&db, &required);
}

#[test]
fn failed_conversion_or_unique_constraint_leaves_data_registry_and_receipts_unchanged() {
    let dir = tempdir().unwrap();
    let db = Database::open(&dir.path().join("old")).unwrap();
    install(&db, &v1());
    insert(&db, "first", "1");
    insert(&db, "bad", "1.6");
    let old = layout(&db.lock().unwrap());
    let history = db.pending_sync_changes().unwrap();
    assert!(db.register_plugin(&manifest(), &v3()).is_err());
    assert_eq!(db.pending_sync_changes().unwrap(), history);
    let mut unique = v1();
    unique["schemaVersion"] = json!(2);
    unique["tables"][0]["indexes"][0]["unique"] = json!(true);
    assert!(db.register_plugin(&manifest(), &unique).is_err());
    assert_eq!(db.plugin_list().unwrap()[0]["schemaVersion"], 1);
    let db = db.lock().unwrap();
    assert_eq!(layout(&db), old);
    assert_eq!(
        db.query_row("SELECT points FROM book_contacts WHERE id='bad'", [], |r| r
            .get::<_, String>(0))
            .unwrap(),
        "1.6"
    );
    assert!(
        !db.prepare("SELECT 1 FROM core_retired_data")
            .unwrap()
            .exists([])
            .unwrap()
    );
    assert!(
        !db.prepare("SELECT 1 FROM sqlite_schema WHERE name GLOB '_migration_*'")
            .unwrap()
            .exists([])
            .unwrap()
    );
}

#[test]
fn schema_history_and_ownership_are_not_editable_by_the_package() {
    let dir = tempdir().unwrap();
    let db = Database::open(&dir.path().join("db")).unwrap();
    install(&db, &v2());
    let mut changed = v3();
    changed["migrations"][0]["steps"][2]["value"]["cast"] = json!("REAL");
    assert!(db.register_plugin(&manifest(), &changed).is_err());
    let mut gap = v3();
    gap["migrations"][1]["to"] = json!(4);
    assert!(db.register_plugin(&manifest(), &gap).is_err());
    let mut bad = v3();
    bad["migrations"][1]["steps"][0]["column"] = json!("id");
    assert!(db.register_plugin(&manifest(), &bad).is_err());
    let mut other = manifest();
    other["id"] = json!("org.example.bad");
    other["dbNamespace"] = json!("core_plugin");
    assert!(
        db.register_plugin(
            &other,
            &json!({"schemaVersion":1,"tables":[{"name":"tables","columns":[]}]})
        )
        .is_err()
    );
    assert_eq!(
        db.register_plugin(&manifest(), &v1()).unwrap_err().code,
        "PLUGIN_DATABASE_TOO_NEW"
    );
    db.lock()
        .unwrap()
        .execute("UPDATE core_plugin_migrations SET checksum='wrong'", [])
        .unwrap();
    assert_eq!(
        db.register_plugin(&manifest(), &v3()).unwrap_err().code,
        "PLUGIN_SCHEMA_INVALID"
    );
}

#[test]
fn same_named_index_replacement_default_changes_and_retained_reinstalls_are_safe() {
    let dir = tempdir().unwrap();
    let db = Database::open(&dir.path().join("db")).unwrap();
    install(&db, &v1());
    insert(&db, "retained", "1");
    let mut changed = v1();
    changed["schemaVersion"] = json!(2);
    changed["tables"][0]["indexes"] = json!([{"name":"score","columns":["points"],"unique":true}]);
    changed["tables"][0]["columns"][1]["default"] = json!("0");
    db.set_plugin_enabled(ID, false).unwrap();
    install(&db, &changed);
    assert_eq!(db.plugin_list().unwrap()[0]["enabled"], false);
    db.remove_plugin(ID, false).unwrap();
    install(&db, &changed);
    assert_eq!(
        db.dispatch(ID, "select", json!({"table":"contacts"}))
            .unwrap()[0]["points"],
        "1"
    );
    assert_eq!(
        db.dispatch(
            ID,
            "insert",
            json!({"table":"contacts","values":{"id":"new"}})
        )
        .unwrap()["points"],
        "0"
    );
    assert!(
        db.dispatch(
            ID,
            "insert",
            json!({"table":"contacts","values":{"id":"duplicate","points":"1"}})
        )
        .is_err()
    );
    let actual = layout(&db.lock().unwrap());
    assert!(!actual.iter().any(|(name, _)| name.ends_with("_old")));
    db.remove_plugin(ID, true).unwrap();
    assert!(
        !db.lock()
            .unwrap()
            .prepare("SELECT 1 FROM core_retired_data WHERE plugin_id=?1")
            .unwrap()
            .exists([ID])
            .unwrap()
    );
}

use crate::core::sync_core::RemoteApplyOutcome::{Applied, Conflict, Deferred, Duplicate};

#[test]
fn delayed_renamed_rows_preserve_wire_history_heads_conflicts_and_tombstones() {
    let dir = tempdir().unwrap();
    let old = Database::open(&dir.path().join("old")).unwrap();
    let new = Database::open(&dir.path().join("new")).unwrap();
    install(&old, &v1());
    let mut current = v3();
    current["tables"][0]["columns"]
        .as_array_mut()
        .unwrap()
        .push(json!({"name":"only_new","type":"TEXT","default":"fresh"}));
    install(&new, &current);
    insert(&old, "x", "5");
    let initial = old.pending_sync_changes().unwrap().remove(0);
    old.dispatch(
        ID,
        "update",
        json!({"table":"contacts","where":{"id":"x"},"values":{"points":"8"}}),
    )
    .unwrap();
    let second = old.pending_sync_changes().unwrap().pop().unwrap();
    assert_eq!(new.apply_remote_change(&second).unwrap(), Deferred);
    assert_eq!(new.apply_remote_change(&initial).unwrap(), Applied);
    assert_eq!(new.replay_deferred_changes().unwrap(), 1);
    assert_eq!(new.apply_remote_change(&second).unwrap(), Duplicate);
    assert!(new.pending_sync_changes().unwrap().is_empty());
    let people = || {
        new.dispatch(ID, "select", json!({"table":"people"}))
            .unwrap()
    };
    assert_eq!(people()[0]["points"], 8);
    assert!(people()[0].get("old").is_none());
    let stored:String=new.lock().unwrap().query_row("SELECT payload FROM core_sync_changes WHERE table_name='book_contacts' AND operation_id=?1",[&second.operation_id],|r|r.get(0)).unwrap();
    assert_eq!(
        serde_json::from_str::<Value>(&stored).unwrap(),
        second.payload
    );

    old.dispatch(
        ID,
        "update",
        json!({"table":"contacts","where":{"id":"x"},"values":{"points":"9"}}),
    )
    .unwrap();
    let remote = old.pending_sync_changes().unwrap().pop().unwrap();
    new.dispatch(
        ID,
        "update",
        json!({"table":"people","where":{"id":"x"},"values":{"points":20,"only_new":"keep"}}),
    )
    .unwrap();
    let local = new.pending_sync_changes().unwrap().pop().unwrap();
    assert_eq!(local.parent_revision, Some(second.operation_id));
    assert_eq!(old.apply_remote_change(&local).unwrap(), Deferred);
    assert_eq!(new.apply_remote_change(&remote).unwrap(), Conflict);
    assert_eq!(people()[0]["points"], 20);
    let conflict = &new.sync_conflicts().unwrap()[0];
    assert_eq!(conflict["tableName"], "book_people");
    new.resolve_sync_conflict(conflict["id"].as_str().unwrap(), true)
        .unwrap();
    assert_eq!(people()[0]["points"], 9);
    assert_eq!(people()[0]["only_new"], "keep");
    assert!(new.lock().unwrap().prepare(
        "SELECT 1 FROM core_retired_data WHERE revision=?1 AND json_extract(payload,'$.old.kept')=1"
    ).unwrap().exists([&remote.new_revision]).unwrap());
    install(&old, &current);
    old.replay_deferred_changes().unwrap();
    let resolution = new.pending_sync_changes().unwrap().pop().unwrap();
    assert_eq!(resolution.payload, people()[0]);
    assert_eq!(old.apply_remote_change(&resolution).unwrap(), Applied);
    assert_eq!(
        old.dispatch(ID, "select", json!({"table":"people"}))
            .unwrap(),
        people()
    );
    assert!(old.sync_conflicts().unwrap().as_array().unwrap().is_empty());
    let deleted = new
        .dispatch(ID, "delete", json!({"table":"people","where":{"id":"x"}}))
        .unwrap();
    let delete = new.pending_sync_changes().unwrap().pop().unwrap();
    assert_eq!(old.apply_remote_change(&delete).unwrap(), Applied);
    assert_eq!(
        old.dispatch(ID, "select", json!({"table":"people","deletedOnly":true}))
            .unwrap()[0],
        deleted
    );
}

fn create_retirement_conflict(local: &Database, peer: &Database) {
    install(peer, &v1());
    for (db, data) in [(local, "local"), (peer, "remote")] {
        db.dispatch(
            ID,
            "insert",
            json!({"table":"unused","values":{"id":"one","data":data}}),
        )
        .unwrap();
    }
    let change = peer.pending_sync_changes().unwrap().remove(0);
    assert_eq!(local.apply_remote_change(&change).unwrap(), Conflict);
    assert_eq!(
        local.sync_conflicts().unwrap()[0]["remote"]["data"],
        "remote"
    );
}

fn archived_candidates(db: &Database) -> Vec<String> {
    db.lock()
        .unwrap()
        .prepare(
            "SELECT json_extract(payload,'$.data') FROM core_retired_data
         WHERE plugin_id=?1 AND table_name='unused' AND record_id='one' ORDER BY 1",
        )
        .unwrap()
        .query_map([ID], |r| r.get(0))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap()
}

#[test]
fn retiring_a_table_preserves_all_candidates_and_keeps_other_conflicts_resolvable() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("local");
    let local = Database::open(&path).unwrap();
    let peer = Database::open(&dir.path().join("peer")).unwrap();
    install(&local, &v1());
    create_retirement_conflict(&local, &peer);
    insert(&local, "one", "1");
    insert(&peer, "one", "2");
    let change = peer.pending_sync_changes().unwrap().pop().unwrap();
    assert_eq!(local.apply_remote_change(&change).unwrap(), Conflict);
    let pending = local.pending_sync_changes().unwrap();
    let mut staged = pending[0].payload.clone();
    staged["data"] = json!("staged");
    local
        .lock()
        .unwrap()
        .execute(
            "INSERT INTO core_sync_adoption_records VALUES(?1,'unused','one',?2)",
            rusqlite::params![ID, staged.to_string()],
        )
        .unwrap();
    // A failed archival must keep the source table and both pending queues.
    local
        .lock()
        .unwrap()
        .execute_batch(
            "CREATE TEMP TRIGGER fail_archive BEFORE INSERT ON core_retired_data
         WHEN json_extract(new.payload,'$.data')='remote'
         BEGIN SELECT RAISE(ABORT,'simulated archive failure'); END;",
        )
        .unwrap();
    assert!(local.register_plugin(&manifest(), &v3()).is_err());
    assert!(archived_candidates(&local).is_empty());
    assert_eq!(local.sync_conflicts().unwrap().as_array().unwrap().len(), 2);
    assert!(
        local
            .lock()
            .unwrap()
            .prepare("SELECT 1 FROM core_sync_adoption_records WHERE plugin_id=?1")
            .unwrap()
            .exists([ID])
            .unwrap()
    );
    drop(local);
    let local = Database::open(&path).unwrap();
    install(&local, &v3());
    install(&local, &v3());
    assert_eq!(local.pending_sync_changes().unwrap(), pending);
    assert_eq!(archived_candidates(&local), ["local", "remote", "staged"]);
    assert!(
        !local
            .lock()
            .unwrap()
            .prepare("SELECT 1 FROM core_sync_adoption_records WHERE plugin_id=?1")
            .unwrap()
            .exists([ID])
            .unwrap()
    );
    let conflicts = local.sync_conflicts().unwrap();
    assert_eq!(conflicts.as_array().unwrap().len(), 1);
    assert_eq!(conflicts[0]["tableName"], "book_people");
    let selected = local
        .resolve_sync_conflict(conflicts[0]["id"].as_str().unwrap(), true)
        .unwrap();
    assert_eq!(selected["points"], 2);
}

#[test]
fn conversion_errors_disabled_plugins_and_duplicate_receipts_do_not_overwrite_data() {
    let dir = tempdir().unwrap();
    let old = Database::open(&dir.path().join("old")).unwrap();
    let new = Database::open(&dir.path().join("new")).unwrap();
    install(&old, &v1());
    install(&new, &v3());
    insert(&old, "bad", "invalid");
    insert(&old, "good", "100");
    old.dispatch(
        ID,
        "insert",
        json!({"table":"unused","values":{"id":"retired","data":"offline value"}}),
    )
    .unwrap();
    let changes = old.pending_sync_changes().unwrap();
    assert_eq!(new.apply_remote_change(&changes[0]).unwrap(), Deferred);
    let mut collision = changes[0].clone();
    collision.payload["points"] = json!("1");
    assert!(new.apply_remote_change(&collision).is_err());
    collision.operation_id = uuid::Uuid::new_v4().to_string();
    collision.new_revision = collision.operation_id.clone();
    assert!(new.apply_remote_change(&collision).is_err());
    new.set_plugin_enabled(ID, false).unwrap();
    assert_eq!(new.apply_remote_change(&changes[1]).unwrap(), Deferred);
    new.set_plugin_permissions(ID, &[]).unwrap();
    new.set_plugin_enabled(ID, true).unwrap();
    assert_eq!(new.replay_deferred_changes().unwrap(), 0);
    new.set_plugin_permissions(ID, &["storage.own".into()])
        .unwrap();
    assert_eq!(new.replay_deferred_changes().unwrap(), 1);
    assert_eq!(new.apply_remote_change(&changes[2]).unwrap(), Applied);
    assert_eq!(new.apply_remote_change(&changes[2]).unwrap(), Duplicate);
    let mut changed = changes[2].clone();
    changed.payload["data"] = json!("changed");
    assert_eq!(
        new.apply_remote_change(&changed).unwrap_err().code,
        "INVALID_SYNC_CHANGE"
    );
    assert_eq!(
        new.dispatch(ID, "select", json!({"table":"people"}))
            .unwrap()[0]["points"],
        100
    );
    let conn = new.lock().unwrap();
    assert_eq!(
        conn.query_row("SELECT count(*) FROM core_sync_inbox", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        1
    );
    assert_eq!(
        conn.query_row(
            "SELECT json_extract(payload,'$.data') FROM core_retired_data WHERE revision=?1",
            [&changes[2].operation_id],
            |r| r.get::<_, String>(0)
        )
        .unwrap(),
        "offline value"
    );
}

#[test]
fn older_backup_is_upgraded_in_staging_and_a_newer_plugin_backup_is_rejected() {
    let dir = tempdir().unwrap();
    let old = Database::open(&dir.path().join("old")).unwrap();
    let new = Database::open(&dir.path().join("new")).unwrap();
    let backup = dir.path().join("snapshot.db");
    install(&old, &v1());
    install(&new, &v3());
    insert(&old, "data", "12");
    old.create_backup(&backup).unwrap();
    new.restore_from_backup(&backup).unwrap();
    assert_eq!(
        new.dispatch(ID, "select", json!({"table":"people"}))
            .unwrap()[0]["points"],
        12
    );
    let future = dir.path().join("future.db");
    new.create_backup(&future).unwrap();
    assert_eq!(
        old.restore_from_backup(&future).unwrap_err().code,
        "PLUGIN_DATABASE_TOO_NEW"
    );
    assert_eq!(
        old.dispatch(ID, "select", json!({"table":"contacts"}))
            .unwrap()[0]["points"],
        "12"
    );
    insert(&old, "bad", "invalid");
    let invalid = dir.path().join("invalid.db");
    old.create_backup(&invalid).unwrap();
    assert!(new.restore_from_backup(&invalid).is_err());
    assert_eq!(
        new.dispatch(ID, "select", json!({"table":"people"}))
            .unwrap()
            .as_array()
            .unwrap()
            .len(),
        1
    );
}

#[cfg(not(target_os = "android"))]
#[test]
fn renamed_heads_in_snapshots_and_backup_baselines_accept_later_old_device_edits() {
    use crate::core::vault::VaultKey;
    use std::sync::Arc;
    let dir = tempdir().unwrap();
    let key = Arc::new(
        VaultKey::new(
            uuid::Uuid::new_v4().to_string(),
            zeroize::Zeroizing::new([3; 32]),
        )
        .unwrap(),
    );
    let source = Database::initialize_keyed(&dir.path().join("first"), key.clone()).unwrap();
    install(&source, &v1());
    insert(&source, "one", "8");
    let original = source.pending_sync_changes().unwrap().pop().unwrap();
    source
        .mark_sync_uploaded(std::slice::from_ref(&original.operation_id))
        .unwrap();
    let peer = Database::open(&dir.path().join("peer")).unwrap();
    create_retirement_conflict(&source, &peer);
    let retirement = source.pending_sync_changes().unwrap().remove(0);
    source
        .mark_sync_uploaded(&[retirement.operation_id])
        .unwrap();
    let snapshot = dir.path().join("snapshot");
    let backup = dir.path().join("backup");
    source.create_sync_snapshot(&snapshot, "base").unwrap();
    source.create_backup(&backup).unwrap();
    source.dispatch(ID,"update",json!({"table":"contacts","where":{"id":"one"},"expectedVersion":1,"values":{"points":"9"}})).unwrap();
    let edit = source.pending_sync_changes().unwrap().pop().unwrap();
    for (index, (path, object)) in [(&snapshot, Some("base")), (&backup, None)]
        .into_iter()
        .enumerate()
    {
        let receiver =
            Database::initialize_keyed(&dir.path().join(format!("receiver-{index}")), key.clone())
                .unwrap();
        install(&receiver, &v3());
        receiver.import_sync_baseline(path, object, false).unwrap();
        assert_eq!(archived_candidates(&receiver), ["local", "remote"]);
        assert!(
            receiver
                .sync_conflicts()
                .unwrap()
                .as_array()
                .unwrap()
                .is_empty()
        );
        assert_eq!(receiver.apply_remote_change(&original).unwrap(), Duplicate);
        assert_eq!(receiver.apply_remote_change(&edit).unwrap(), Applied);
        assert_eq!(
            receiver
                .dispatch(ID, "select", json!({"table":"people"}))
                .unwrap()[0]["points"],
            9
        );
        assert!(receiver.pending_sync_changes().unwrap().is_empty());
        let c = receiver.lock().unwrap();
        assert_eq!(
            c.query_row(
                "SELECT table_name FROM core_record_heads WHERE record_id='one'",
                [],
                |r| r.get::<_, String>(0)
            )
            .unwrap(),
            "book_people"
        );
        c.execute(
            "UPDATE core_sync_changes SET payload='null' WHERE operation_id=?1",
            [&original.operation_id],
        )
        .unwrap();
        assert!(c.prepare("SELECT 1 FROM core_retired_data WHERE revision=?1 AND json_extract(payload,'$.old.kept')=1").unwrap().exists([&original.operation_id]).unwrap());
        drop(c);
        assert_eq!(receiver.apply_remote_change(&original).unwrap(), Duplicate);
    }
}

#[test]
fn unique_key_collision_is_retryable_and_does_not_block_the_device_stream() {
    let dir = tempdir().unwrap();
    let old = Database::open(&dir.path().join("old")).unwrap();
    let current = Database::open(&dir.path().join("new")).unwrap();
    let mut spec = v1();
    spec["tables"][0]["indexes"][0]["unique"] = json!(true);
    for db in [&old, &current] {
        install(db, &spec);
    }
    insert(&current, "existing", "1");
    insert(&old, "late", "2");
    old.dispatch(
        ID,
        "insert",
        json!({"table":"contacts","values":{"id":"another","name":"unrelated"}}),
    )
    .unwrap();
    let changes = old.pending_sync_changes().unwrap();
    assert_eq!(current.apply_remote_change(&changes[0]).unwrap(), Deferred);
    assert_eq!(current.apply_remote_change(&changes[1]).unwrap(), Applied);
    current.dispatch(ID,"update",json!({"table":"contacts","where":{"id":"existing"},"expectedVersion":1,"values":{"name":"different"}})).unwrap();
    assert_eq!(current.replay_deferred_changes().unwrap(), 1);
    assert_eq!(
        current
            .dispatch(ID, "count", json!({"table":"contacts"}))
            .unwrap()["count"],
        3
    );
}

#[test]
fn a_later_retirement_can_follow_earlier_renames_and_conversions() {
    let dir = tempdir().unwrap();
    let db = Database::open(&dir.path().join("old")).unwrap();
    install(&db, &v1());
    insert(&db, "one", "not-a-number");
    let mut retired = v3();
    retired["schemaVersion"] = json!(4);
    retired["tables"] = json!([{"name":"created","columns":[]}]);
    retired["migrations"]
        .as_array_mut()
        .unwrap()
        .push(json!({"to":4,"steps":[{"op":"retireTable","table":"people"}]}));
    install(&db, &retired);
    let connection = db.lock().unwrap();
    assert!(connection.prepare("SELECT 1 FROM core_retired_data WHERE json_extract(payload,'$.points')='not-a-number'").unwrap().exists([]).unwrap());
    assert!(connection.prepare("SELECT 1 FROM core_plugin_aliases WHERE physical_name='book_contacts' AND logical_name IS NULL").unwrap().exists([]).unwrap());
}

#[test]
fn purged_records_stay_empty_and_purge_follows_archived_table_names() {
    let dir = tempdir().unwrap();
    let db = Database::open(&dir.path().join("upgrade")).unwrap();
    let peer = Database::open(&dir.path().join("peer")).unwrap();
    let old = json!({"schemaVersion":1,"tables":[{
        "name":"contacts","columns":[
            {"name":"score","type":"TEXT","default":""},
            {"name":"private","type":"TEXT"},
            {"name":"purged_at","type":"TEXT"},{"name":"trash_expires_at","type":"TEXT"}
        ],"retention":{"days":30,"tombstone":true}
    }]});
    let next = json!({"schemaVersion":2,"syncFrom":1,"tables":[{
        "name":"people","columns":[
            {"name":"score","type":"INTEGER","default":0},
            {"name":"purged_at","type":"TEXT"},{"name":"trash_expires_at","type":"TEXT"}
        ],"retention":{"days":30,"tombstone":true}
    }],"migrations":[{"to":2,"steps":[
        {"op":"renameTable","from":"contacts","to":"people"},
        {"op":"set","table":"people","column":"score",
            "value":{"kind":"column","column":"score","cast":"INTEGER"}},
        {"op":"retireColumn","table":"people","column":"private"}
    ]}]});
    let mut unsafe_rule = next.clone();
    unsafe_rule["migrations"][0]["steps"][1]["column"] = json!("purged_at");
    assert!(crate::core::database::schema::normalize_schema(&unsafe_rule).is_err());
    install(&db, &old);
    for id in ["early", "late"] {
        db.dispatch(
            ID,
            "insert",
            json!({"table":"contacts","values":{
                "id":id,"score":"10","private":"erase this"
            }}),
        )
        .unwrap();
    }
    db.dispatch(
        ID,
        "delete",
        json!({"table":"contacts","where":{"id":"early"}}),
    )
    .unwrap();
    db.purge_record(ID, "contacts", "early").unwrap();
    install(&db, &next);
    install(&peer, &next);
    let pending = db.pending_sync_changes().unwrap();
    for change in &pending {
        assert_eq!(peer.apply_remote_change(change).unwrap(), Applied);
    }
    let is_archived = |db: &Database, id: &str| {
        db.lock()
            .unwrap()
            .prepare("SELECT 1 FROM core_retired_data WHERE plugin_id=?1 AND record_id=?2")
            .unwrap()
            .exists([ID, id])
            .unwrap()
    };
    for target in [&db, &peer] {
        assert!(!is_archived(target, "early"));
        assert!(is_archived(target, "late"));
    }
    db.dispatch(
        ID,
        "delete",
        json!({"table":"people","where":{"id":"late"}}),
    )
    .unwrap();
    db.purge_record(ID, "people", "late").unwrap();
    for change in &db.pending_sync_changes().unwrap()[pending.len()..] {
        assert_eq!(peer.apply_remote_change(change).unwrap(), Applied);
    }
    for target in [&db, &peer] {
        assert!(!is_archived(target, "late"));
        let cleared: i64 = target
            .lock()
            .unwrap()
            .query_row(
                "SELECT count(*) FROM book_people WHERE score=0 AND purged_at IS NOT NULL",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(cleared, 2);
    }
}

#[cfg(not(target_os = "android"))]
#[test]
fn a_staged_merge_waits_for_only_the_record_with_a_future_table_name() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("local");
    let local = Database::open(&path).unwrap();
    let peer = Database::open(&dir.path().join("remote")).unwrap();
    install(&local, &v1());
    install(&peer, &v3());
    insert(&local, "waiting", "5");
    insert(&local, "ready", "7");
    Database::stage_storage_adoption(&local.lock().unwrap(), true).unwrap();
    peer.dispatch(
        ID,
        "insert",
        json!({"table":"people","values":{"id":"waiting","points":90}}),
    )
    .unwrap();
    let future = peer.pending_sync_changes().unwrap().pop().unwrap();
    assert_eq!(local.apply_remote_change(&future).unwrap(), Deferred);
    assert_eq!(local.merge_storage_adoption().unwrap(), 1);
    assert_eq!(local.pending_sync_changes().unwrap()[0].record_id, "ready");
    assert_eq!(local.merge_storage_adoption().unwrap(), 1);
    assert_eq!(local.pending_sync_changes().unwrap().len(), 1);
    assert!(Database::stage_storage_adoption(&local.lock().unwrap(), true).is_err());
    drop(local);
    let local = Database::open(&path).unwrap();
    install(&local, &v3());
    assert_eq!(local.replay_deferred_changes().unwrap(), 1);
    assert_eq!(local.merge_storage_adoption().unwrap(), 0);
    assert!(!local.storage_merge_pending().unwrap());
    let conflicts = local.sync_conflicts().unwrap();
    assert_eq!(conflicts.as_array().unwrap().len(), 1);
    assert_eq!(conflicts[0]["adoptionLocal"], true);
    assert_eq!(conflicts[0]["local"]["points"], 90);
    assert_eq!(conflicts[0]["remote"]["points"], 5);
    let selected = local
        .resolve_sync_conflict(conflicts[0]["id"].as_str().unwrap(), true)
        .unwrap();
    assert_eq!(selected["points"], 5);
    assert_eq!(local.pending_sync_changes().unwrap().len(), 2);
}

#[cfg(not(target_os = "android"))]
#[test]
fn a_staged_unique_collision_retries_without_duplicate_uploads_or_resurrecting_purged_data() {
    let dir = tempdir().unwrap();
    let local = Database::open(&dir.path().join("local")).unwrap();
    let peer = Database::open(&dir.path().join("remote")).unwrap();
    let mut spec = v1();
    spec["tables"][0]["indexes"][0]["unique"] = json!(true);
    for db in [&local, &peer] {
        install(db, &spec);
    }
    insert(&local, "a", "3");
    local
        .dispatch(
            ID,
            "insert",
            json!({"table":"contacts","values":{"id":"z","name":"free"}}),
        )
        .unwrap();
    Database::stage_storage_adoption(&local.lock().unwrap(), true).unwrap();
    insert(&peer, "b", "7");
    let remote = peer.pending_sync_changes().unwrap().pop().unwrap();
    assert_eq!(local.apply_remote_change(&remote).unwrap(), Applied);
    for _ in 0..2 {
        assert_eq!(local.merge_storage_adoption().unwrap(), 1);
        assert_eq!(local.pending_sync_changes().unwrap().len(), 1);
        assert_eq!(local.pending_sync_changes().unwrap()[0].record_id, "z");
    }
    local.remove_plugin(ID, true).unwrap();
    assert!(!local.storage_merge_pending().unwrap());
    install(&local, &spec);
    assert_eq!(local.merge_storage_adoption().unwrap(), 0);
    assert_eq!(
        local
            .dispatch(ID, "count", json!({"table":"contacts"}))
            .unwrap()["count"],
        0
    );
}
