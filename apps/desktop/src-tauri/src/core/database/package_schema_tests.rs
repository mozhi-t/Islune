use super::Database;
use serde_json::{Value, json};

// Data only. Compatibility tests never replace host operations with plugin code.
fn registrations() -> &'static [Value] {
    static ROWS: std::sync::LazyLock<Vec<Value>> = std::sync::LazyLock::new(|| {
        serde_json::from_str(include_str!(
            "../../../../../../tests/fixtures/legacy-plugins/registrations.json"
        ))
        .unwrap()
    });
    &ROWS
}

pub(super) fn fixture_manifests() -> impl Iterator<Item = Value> {
    registrations().iter().map(|row| row["manifest"].clone())
}
pub(super) fn fixture_schemas() -> Vec<(String, Value)> {
    registrations()
        .iter()
        .map(|row| {
            (
                row["manifest"]["id"].as_str().unwrap().to_owned(),
                row["schema"].clone(),
            )
        })
        .collect()
}

fn bind_engine(
    db: &Database,
    dir: &std::path::Path,
    source: &std::path::Path,
    id: &str,
) -> std::sync::Arc<super::procedures::Pool> {
    let root = dir.join("plugins");
    std::fs::create_dir_all(root.join(id)).unwrap();
    std::fs::copy(
        source.join("engine.wasm"),
        root.join(id).join("engine.wasm"),
    )
    .unwrap();
    super::procedures::Pool::bind(db, root.canonicalize().unwrap()).unwrap()
}

#[test]
fn empty_workspace_waits_for_plugin_installation() {
    let dir = tempfile::tempdir().unwrap();
    let db = Database::open(&dir.path().join("test.db")).unwrap();
    assert_eq!(db.plugin_list().unwrap(), json!([]));
    assert_eq!(db.purge_expired_records(chrono::Utc::now()).unwrap(), 0);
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
    db.seed_legacy_workspace().unwrap();
    db.lock().unwrap().execute_batch(
        "CREATE TABLE core_note_block_versions(document_id TEXT,block_id TEXT,revision INTEGER);
         INSERT INTO core_note_block_versions VALUES('doc','part',12);"
    ).unwrap();
    drop(db);
    let db = Database::open(&path).unwrap();
    let row = db
        .lock()
        .unwrap()
        .query_row(
            "SELECT value FROM core_plugin_storage WHERE plugin_id=?1 AND key='part' LIMIT 1",
            ["official.notes"],
            |row| row.get::<_, String>(0),
        )
        .unwrap();
    assert_eq!(row, "12");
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
        let _pool = bind_engine(&db, dir.path(), &root, "official.notes");
        let call = |op, payload| db.dispatch("official.notes", op, payload).unwrap();
        let create = || {
            call(
                "insert",
                json!({"table":"documents","values":{"id":"n","title":"existing"}}),
            )
        };
        if legacy {
            db.seed_legacy_workspace().unwrap();
            create();
            let peer = Database::open(&dir.path().join("peer.db")).unwrap();
            let _peer_pool = bind_engine(&peer, dir.path(), &root, "official.notes");
            peer.register_catalog_package(&manifest, &schema, &permissions, Some(&settings))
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
        db.register_catalog_package(&manifest, &schema, &permissions, Some(&settings))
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

#[test]
fn package_controls_which_fields_are_indexed_and_projected() {
    let dir = tempfile::tempdir().unwrap();
    let db = Database::open(&dir.path().join("test.db")).unwrap();
    let id = "org.example.museum";
    let manifest = json!({"id":id,"name":"Museum","version":"1.0.0","dbNamespace":"museum","permissions":["storage.own"]});
    let mut schema = json!({"schemaVersion":1,"tables":[
        {"name":"exhibits","columns":[{"name":"label","type":"TEXT"},{"name":"catalog","type":"TEXT"}],
         "search":{"title":"label","fields":["catalog"]},
         "beforeUpdate":{"into":"changes","fields":{"object_id":"id","prior":"label","sequence":"version"}}},
        {"name":"changes","columns":[{"name":"object_id","type":"TEXT"},{"name":"prior","type":"TEXT"},{"name":"sequence","type":"INTEGER"}],"search":{}}
    ]});
    let mut invalid = schema.clone();
    invalid["tables"][0]["beforeUpdate"]["into"] = json!("core_plugins");
    assert!(db.register_plugin(&manifest, &invalid).is_err());
    db.register_plugin(&manifest, &schema).unwrap();
    db.dispatch(
        id,
        "insert",
        json!({"table":"exhibits","values":{"id":"a","label":"Marble","catalog":"AXYZ"}}),
    )
    .unwrap();
    let step = json!({"operation":"update","table":"exhibits","id":"a","values":{"label":"Porcelain"},"expectedVersion":1});
    assert!(
        db.dispatch(id, "transaction", json!({"operations":[step,step]}))
            .is_err()
    );
    db.dispatch(id, "transaction", json!({"operations":[step]}))
        .unwrap();
    let changes = db
        .dispatch(id, "select", json!({"table":"changes"}))
        .unwrap();
    assert_eq!(changes.as_array().unwrap().len(), 1);
    assert_eq!(changes[0]["prior"], "Marble");
    assert_eq!(changes[0]["sequence"], 1);
    assert_eq!(db.search("Marble").unwrap(), json!([]));
    assert_eq!(db.search("AXYZ").unwrap().as_array().unwrap().len(), 1);
    schema["schemaVersion"] = json!(2);
    schema["tables"][0]["search"] = json!({});
    db.register_plugin(&manifest, &schema).unwrap();
    assert_eq!(db.search("AXYZ").unwrap(), json!([]));
}

#[test]
#[ignore = "requires ISLUNE_TEST_PACKAGE pointing at an independent plugin directory"]
fn external_package_supports_install_and_upgrade() {
    let root = std::path::PathBuf::from(std::env::var_os("ISLUNE_TEST_PACKAGE").unwrap());
    let read = |name: &str| -> Value {
        serde_json::from_slice(&std::fs::read(root.join(name)).unwrap()).unwrap()
    };
    let manifest = read("manifest.json");
    let id = manifest["id"].as_str().unwrap();
    let schema = read("database/schema.json");
    let settings = read("settings.json");
    let permissions: Vec<String> = serde_json::from_value(manifest["permissions"].clone()).unwrap();
    for legacy in [false, true] {
        let dir = tempfile::tempdir().unwrap();
        let db = Database::open(&dir.path().join("test.db")).unwrap();
        let _pool = bind_engine(&db, dir.path(), &root, id);
        if legacy {
            db.seed_legacy_workspace().unwrap();
        }
        db.register_catalog_package(&manifest, &schema, &permissions, Some(&settings))
            .unwrap();
        for table in schema["tables"].as_array().unwrap() {
            db.dispatch(id, "count", json!({"table":table["name"]}))
                .unwrap();
        }
        if !legacy {
            assert_eq!(db.plugin_list().unwrap().as_array().unwrap().len(), 1);
        }
    }
}

#[test]
fn third_party_retention_honors_expiry_and_preserves_only_declared_keys() {
    let dir = tempfile::tempdir().unwrap();
    let db = Database::open(&dir.path().join("test.db")).unwrap();
    let id = "org.example.survey";
    let manifest = json!({"id":id,"name":"Survey","version":"1.0.0","dbNamespace":"survey","permissions":["storage.own"]});
    let schema = json!({"schemaVersion":1,"tables":[{"name":"answers","columns":[
        {"name":"code","type":"TEXT"},{"name":"answer","type":"TEXT"},
        {"name":"purged_at","type":"TEXT"},{"name":"trash_expires_at","type":"TEXT"}],
        "retention":{"days":2,"tombstone":true,"preserve":["code"]}}]});
    db.register_plugin(&manifest, &schema).unwrap();
    db.dispatch(
        id,
        "insert",
        json!({"table":"answers","values":{"id":"a","code":"x","answer":"private"}}),
    )
    .unwrap();
    let deleted = db
        .dispatch(id, "delete", json!({"table":"answers","where":{"id":"a"}}))
        .unwrap();
    let at = deleted["deleted_at"]
        .as_str()
        .unwrap()
        .parse::<chrono::DateTime<chrono::Utc>>()
        .unwrap();
    assert_eq!(
        db.purge_expired_records(at + chrono::Duration::days(1))
            .unwrap(),
        0
    );
    assert_eq!(
        db.purge_expired_records(at + chrono::Duration::days(2))
            .unwrap(),
        1
    );
    assert!(
        db.dispatch(id, "restore", json!({"table":"answers","where":{"id":"a"}}))
            .is_err()
    );
    let changes = db.pending_sync_changes().unwrap();
    let payload = &changes.last().unwrap().payload;
    assert_eq!(payload["code"], "x");
    assert_eq!(payload["answer"], Value::Null);
}

#[test]
fn projected_pages_use_id_to_break_ties_and_validate_columns() {
    let dir = tempfile::tempdir().unwrap();
    let db = Database::open(&dir.path().join("test.db")).unwrap();
    let id = "org.example.playlist";
    db.register_plugin(&json!({"id":id,"name":"Playlist","version":"1.0.0","dbNamespace":"playlist","permissions":["storage.own"]}),
        &json!({"schemaVersion":1,"tables":[{"name":"tracks","columns":[{"name":"rank","type":"INTEGER","notNull":true,"default":1}]}]})).unwrap();
    for key in ["a", "b", "c"] {
        db.dispatch(id, "insert", json!({"table":"tracks","values":{"id":key}}))
            .unwrap();
    }
    let mut page = json!({"table":"tracks","fields":["id"],"ids":["a","b","c"],"orderBy":"rank","after":{"value":1,"id":"b"}});
    assert_eq!(
        db.dispatch(id, "select", page.clone()).unwrap(),
        json!([{"id":"c"}])
    );
    page["descending"] = json!(true);
    assert_eq!(
        db.dispatch(id, "select", page.clone()).unwrap(),
        json!([{"id":"a"}])
    );
    let first = db
        .dispatch(
            id,
            "select",
            json!({"table":"tracks","orderBy":["rank","created_at"],"limit":1}),
        )
        .unwrap();
    let after = json!({"id":first[0]["id"],"value":[1,first[0]["created_at"]]});
    let next=db.dispatch(id,"select",json!({"table":"tracks","orderBy":["rank","created_at"],"after":after,"conditions":[{"field":"id","op":"ne","value":"c"}]})).unwrap();
    assert_eq!(next.as_array().unwrap().len(), 1);
    assert_eq!(next[0]["id"], "b");
    page["fields"] = json!(["not_a_field"]);
    assert!(db.dispatch(id, "select", page).is_err());
}

#[test]
fn notes_schema_upgrade_keeps_legacy_content_and_adds_history_and_lock_defaults() {
    let temp = tempfile::tempdir().unwrap();
    let db = Database::open(&temp.path().join("upgrade.db")).unwrap();
    let mut schema = super::fixture_schemas()
        .into_iter()
        .find(|(id, _)| id == "official.notes")
        .unwrap()
        .1;
    schema["schemaVersion"] = json!(1);
    schema["tables"]
        .as_array_mut()
        .unwrap()
        .retain(|table| table["name"] != "block_revisions");
    schema["tables"][0]["columns"]
        .as_array_mut()
        .unwrap()
        .retain(|column| column["name"] != "locked");
    let manifest = super::fixture_manifests()
        .find(|manifest| manifest["id"] == "official.notes")
        .unwrap();
    db.register_legacy_fixture(&manifest, &schema).unwrap();
    let content = json!({"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"升级前正文"}]}]});
    db.connection.lock().unwrap().execute("INSERT INTO notes_documents(id,title,content,plain_text,created_at,updated_at) VALUES('old','旧笔记',?1,'升级前正文','before','before')", [content.to_string()]).unwrap();
    db.seed_legacy_workspace().unwrap();
    let row = db
        .dispatch(
            "official.notes",
            "select",
            json!({"table":"documents","where":{"id":"old"}}),
        )
        .unwrap()[0]
        .clone();
    assert_eq!(row["content"], content);
    assert_eq!(row["locked"], 0);
    assert_eq!(
        db.dispatch(
            "official.notes",
            "count",
            json!({"table":"block_revisions"})
        )
        .unwrap()["count"],
        0
    );
    assert_eq!(db.connection.lock().unwrap().query_row("SELECT count(*) FROM sqlite_master WHERE type='index' AND name='idx_notes_block_revisions_identity'", [], |row| row.get::<_, i64>(0)).unwrap(), 1);
}

#[test]
fn pending_notes_changes_from_before_the_sorting_upgrade_remain_replayable() {
    let temp = tempfile::tempdir().unwrap();
    let source = Database::open(&temp.path().join("source")).unwrap();
    let target = Database::open(&temp.path().join("target")).unwrap();
    source.seed_legacy_workspace().unwrap();
    target.seed_legacy_workspace().unwrap();
    source
        .dispatch(
            "official.notes",
            "insert",
            json!({"table":"documents","values":{"id":"n","title":"legacy"}}),
        )
        .unwrap();
    for mut change in source.pending_sync_changes().unwrap() {
        change.schema_version = 2;
        if change.table_name == "notes_documents" {
            let fields = change.payload.as_object_mut().unwrap();
            fields.remove("sort_order");
            fields.remove("purged_at");
        }
        assert_eq!(
            target.apply_remote_change(&change).unwrap(),
            crate::core::sync::types::RemoteApplyOutcome::Applied
        );
    }
    let row = target
        .dispatch(
            "official.notes",
            "select",
            json!({"table":"documents","where":{"id":"n"}}),
        )
        .unwrap()[0]
        .clone();
    assert_eq!(row["sort_order"], 0);
    assert_eq!(row["title"], "legacy");
    source
        .dispatch(
            "official.notes",
            "insert",
            json!({"table":"documents","values":{"id":"future","title":"future"}}),
        )
        .unwrap();
    let mut future = source.pending_sync_changes().unwrap().pop().unwrap();
    future.schema_version += 1;
    assert_eq!(
        target.apply_remote_change(&future).unwrap(),
        crate::core::sync::types::RemoteApplyOutcome::Deferred
    );
}
