use super::Database;
use serde_json::{Value, json};

// Frozen input for pre-package upgrade tests, never linked into the application.
pub(super) fn fixture_schemas() -> Vec<(String, Value)> {
    let mut schemas = super::legacy_fixtures::official_schemas();
    let old = serde_json::from_str(include_str!(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../../tests/fixtures/notes-v6.json"
    )))
    .unwrap();
    schemas.insert(0, ("official.notes".into(), old));
    schemas
}

#[test]
fn empty_workspace_waits_for_plugin_installation() {
    let dir = tempfile::tempdir().unwrap();
    let db = Database::open(&dir.path().join("test.db")).unwrap();
    assert_eq!(db.plugin_list().unwrap(), json!([]));
    assert_eq!(db.purge_expired_fragments(chrono::Utc::now()).unwrap(), 0);
    assert_eq!(db.purge_expired_notes(chrono::Utc::now()).unwrap(), 0);
    let conn = db.lock().unwrap();
    for sql in [
        "SELECT count(*) FROM core_plugin_tables",
        "SELECT count(*) FROM sqlite_master WHERE name GLOB 'notes_*' OR name='core_note_block_versions'",
    ] {
        assert_eq!(
            conn.query_row(sql, [], |row| row.get::<_, i64>(0)).unwrap(),
            0
        );
    }
}

#[test]
fn legacy_revision_counters_survive_reopening_and_remain_private() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("test.db");
    let db = Database::open(&path).unwrap();
    db.seed_official_plugins().unwrap();
    db.lock().unwrap().execute_batch(
        "CREATE TABLE core_note_block_versions(document_id TEXT,block_id TEXT,revision INTEGER);
         INSERT INTO core_note_block_versions VALUES('doc','part',12);"
    ).unwrap();
    drop(db);
    let db = Database::open(&path).unwrap();
    let row = db.dispatch("official.notes","insert",json!({"table":"documents","values":{
        "id":"doc","content":{"type":"doc","content":[{"type":"paragraph","attrs":{"blockId":"part"}}]}
    }})).unwrap();
    assert_eq!(row["content"]["blocks"][0]["revision"], 13);
    assert!(
        db.dispatch("official.notes", "storage.get", json!({"key":"part"}))
            .unwrap()
            .is_null()
    );
}

#[test]
fn invalid_package_policies_fail_before_registration() {
    for fragment in [
        json!({"history":{"setting":"enabled","enabledColumn":"missing"}}),
        json!({"indexes":[{"name":"test","columns":["not_a_column"]}]}),
        json!({"indexes":[{"name":"test;","columns":["id"]}]}),
    ] {
        let mut table = fragment;
        table["name"] = json!("entries");
        table["columns"] = json!([]);
        assert!(
            super::schema::normalize_schema(&json!({"schemaVersion":1,"tables":[table]})).is_err()
        );
    }
    assert!(
        super::schema::normalize_schema(&json!({"schemaVersion":1,"syncFrom":2,"tables":[]}))
            .is_err()
    );
}

#[test]
#[ignore = "requires ISLUNE_TEST_NOTES_PLUGIN pointing at the independent notes plugin"]
fn notes_package_installs_cleanly_and_upgrades_existing_documents() {
    let root = std::path::PathBuf::from(std::env::var_os("ISLUNE_TEST_NOTES_PLUGIN").unwrap());
    let read = |name: &str| -> Value {
        serde_json::from_slice(&std::fs::read(root.join(name)).unwrap()).unwrap()
    };
    let manifest = read("manifest.json");
    let schema = read("database/schema.json");
    let settings = read("settings.json");
    let permissions: Vec<String> = serde_json::from_value(manifest["permissions"].clone()).unwrap();
    for legacy in [false, true] {
        let dir = tempfile::tempdir().unwrap();
        let db = Database::open(&dir.path().join("test.db")).unwrap();
        let call = |op, payload| db.dispatch("official.notes", op, payload).unwrap();
        let create = || {
            call(
                "insert",
                json!({"table":"documents","values":{"id":"n","title":"existing"}}),
            )
        };
        if legacy {
            db.seed_official_plugins().unwrap();
            create();
            let peer = Database::open(&dir.path().join("peer.db")).unwrap();
            peer.register_official_package(&manifest, &schema, &permissions, Some(&settings))
                .unwrap();
            let change = db
                .pending_sync_changes()
                .unwrap()
                .into_iter()
                .find(|change| change.table_name == "notes_documents")
                .unwrap();
            assert_eq!(change.schema_version, 6);
            assert_eq!(
                peer.apply_remote_change(&change).unwrap(),
                crate::core::sync::types::RemoteApplyOutcome::Applied
            );
            let synced = peer
                .dispatch(
                    "official.notes",
                    "select",
                    json!({"table":"documents","where":{"id":"n"}}),
                )
                .unwrap();
            assert_eq!(synced[0]["history_enabled"], 1);
        }
        db.register_official_package(&manifest, &schema, &permissions, Some(&settings))
            .unwrap();
        if !legacy {
            create();
        }
        let row = call("select", json!({"table":"documents","where":{"id":"n"}}))[0].clone();
        assert_eq!(row["title"], "existing");
        assert_eq!(row["history_enabled"], 1);
        call("settings.set", json!({"key":"historyEnabled","value":true}));
        let edit = |v, values| {
            call(
                "update",
                json!({"table":"documents","where":{"id":"n"},"expectedVersion":v,"values":values}),
            )
        };
        edit(1, json!({"history_enabled":0}));
        edit(
            2,
            json!({"content":{"type":"doc","content":[{"type":"paragraph"}]}}),
        );
        for table in ["revisions", "block_revisions"] {
            assert_eq!(call("count", json!({"table":table}))["count"], 0);
        }
        edit(3, json!({"history_enabled":1}));
        edit(
            4,
            json!({"content":{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"edited"}]}]}}),
        );
        assert!(
            call("count", json!({"table":"revisions"}))["count"]
                .as_i64()
                .unwrap()
                > 0
        );
        let conn = db.lock().unwrap();
        assert_eq!(conn.query_row("SELECT count(*) FROM sqlite_master WHERE type='index' AND name IN ('idx_notes_block_revisions_identity','idx_notes_revisions_timeline')",[],|r| r.get::<_,i64>(0)).unwrap(),2);
    }
}
