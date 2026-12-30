use super::Database;
use serde_json::{Value, json};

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
    assert_eq!(
        conn.query_row(
            "SELECT count(*) FROM pragma_table_info('core_settings') WHERE pk>0",
            [],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        4
    );
    conn.prepare("SELECT settings_json FROM core_plugins LIMIT 0")
        .unwrap();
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
fn notes_package_installs_cleanly_and_tracks_document_history() {
    let root = std::path::PathBuf::from(std::env::var_os("ISLUNE_TEST_NOTES_PLUGIN").unwrap());
    let read = |name: &str| -> Value {
        serde_json::from_slice(&std::fs::read(root.join(name)).unwrap()).unwrap()
    };
    let manifest = read("manifest.json");
    let schema = read("database/schema.json");
    let settings = read("settings.json");
    let permissions: Vec<String> = serde_json::from_value(manifest["permissions"].clone()).unwrap();
    {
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
        db.register_catalog_package(&manifest, &schema, &permissions, Some(&settings))
            .unwrap();
        create();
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
fn external_package_installs_into_an_empty_workspace() {
    let root = std::path::PathBuf::from(std::env::var_os("ISLUNE_TEST_PACKAGE").unwrap());
    let read = |name: &str| -> Value {
        serde_json::from_slice(&std::fs::read(root.join(name)).unwrap()).unwrap()
    };
    let manifest = read("manifest.json");
    let id = manifest["id"].as_str().unwrap();
    let schema = read("database/schema.json");
    let settings = read("settings.json");
    let permissions: Vec<String> = serde_json::from_value(manifest["permissions"].clone()).unwrap();
    {
        let dir = tempfile::tempdir().unwrap();
        let db = Database::open(&dir.path().join("test.db")).unwrap();
        let _pool = bind_engine(&db, dir.path(), &root, id);
        db.register_catalog_package(&manifest, &schema, &permissions, Some(&settings))
            .unwrap();
        for table in schema["tables"].as_array().unwrap() {
            db.dispatch(id, "count", json!({"table":table["name"]}))
                .unwrap();
        }
        {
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

fn official_records() -> [(&'static str, &'static str, Value); 5] {
    [
        (
            "task-list",
            "tasks",
            json!({"title":"old task","event_id":"event",
            "legacy_event":{"location":"library"},"due_at":"2026-12-02T19:30:00Z","reminder_minutes":10}),
        ),
        (
            "fragments",
            "items",
            json!({"title":"original","content":"fragment text","tags":["one/two"],
            "url":"https://example.org/","attachment_ids":["photo"]}),
        ),
        (
            "subscriptions",
            "services",
            json!({"name":"existing","price_minor":423}),
        ),
        (
            "notes",
            "revisions",
            json!({"document_id":"doc","content":{"type":"doc","content":[]}}),
        ),
        (
            "whiteboard",
            "boards",
            json!({"title":"art","elements":[{"id":"shape","x":3.5}]}),
        ),
    ]
}

fn layout(db: &Database) -> Vec<String> {
    let db = db.lock().unwrap();
    db.prepare("SELECT sql FROM sqlite_schema WHERE sql IS NOT NULL AND tbl_name NOT GLOB 'core_*' ORDER BY name")
              .unwrap().query_map([],|row|row.get::<_,String>(0)).unwrap()
              .collect::<Result<Vec<_>,_>>().unwrap()
}

#[test]
#[ignore = "requires ISLUNE_TEST_PLUGINS pointing at the built independent plugins/official tree"]
fn published_plugins_upgrade_restore_and_replay_the_same_records() {
    use crate::core::sync_core::RemoteApplyOutcome::{Applied, Duplicate};
    let root = std::path::PathBuf::from(std::env::var_os("ISLUNE_TEST_PLUGINS").unwrap());
    for (name, table, mut data) in official_records() {
        let source = root.join(name);
        let read = |file: &str| -> Value {
            serde_json::from_slice(&std::fs::read(source.join(file)).unwrap()).unwrap()
        };
        let manifest = read("manifest.json");
        let id = manifest["id"].as_str().unwrap();
        let permissions =
            serde_json::from_value::<Vec<String>>(manifest["permissions"].clone()).unwrap();
        let settings = source
            .join("settings.json")
            .is_file()
            .then(|| read("settings.json"));
        let old = read("database/schema.previous.json");
        let current = read("database/schema.json");
        let temp = tempfile::tempdir().unwrap();
        let db = Database::open(&temp.path().join("upgrade.db")).unwrap();
        let fresh = Database::open(&temp.path().join("fresh.db")).unwrap();
        let _pool = bind_engine(&db, temp.path(), &source, id);
        let _fresh_pool = bind_engine(&fresh, &temp.path().join("other"), &source, id);
        let register = |db: &Database, schema: &Value| {
            db.register_catalog_package(&manifest, schema, &permissions, settings.as_ref())
                .unwrap_or_else(|e| panic!("{id}: {e:?}"));
        };
        register(&db, &old);
        data["id"] = json!("one");
        db.dispatch(id, "insert", json!({"table":table,"values":data}))
            .unwrap();
        if name == "subscriptions" {
            db.dispatch(
                id,
                "insert",
                json!({"table":table,"values":{"id":"two","auto_renew":0}}),
            )
            .unwrap();
        }
        if name == "notes" {
            db.dispatch(id,"insert",json!({"table":table,"values":{"id":"two","content":{"original":true},"result_content":{"kept":true}}})).unwrap();
        }
        let backup = temp.path().join("old.db");
        db.create_backup(&backup).unwrap();
        let history = db.pending_sync_changes().unwrap();
        let original = history
            .iter()
            .find(|change| change.record_id == "one")
            .unwrap();
        db.lock()
            .unwrap()
            .execute(
                "INSERT INTO core_sync_adoption_records VALUES(?1,?2,'one',?3)",
                rusqlite::params![id, table, serde_json::to_string(&original.payload).unwrap()],
            )
            .unwrap();
        register(&db, &current);
        assert_eq!(db.pending_sync_changes().unwrap(), history);
        register(&fresh, &current);
        assert_eq!(layout(&db), layout(&fresh), "{id}");
        for change in &history {
            assert_eq!(fresh.apply_remote_change(change).unwrap(), Applied, "{id}");
            assert_eq!(fresh.apply_remote_change(change).unwrap(), Duplicate);
        }
        let get = |db: &Database, record: &str| {
            db.dispatch(
                id,
                "select",
                json!({
                    "table":table,"where":{"id":record}
                }),
            )
            .unwrap()[0]
                .clone()
        };
        let upgraded = get(&db, "one");
        assert_eq!(upgraded, get(&fresh, "one"), "{id}");
        let pending: String = db
            .lock()
            .unwrap()
            .query_row(
                "SELECT payload FROM core_sync_adoption_records
             WHERE plugin_id=?1 AND table_name=?2 AND record_id='one'",
                [id, table],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(
            upgraded,
            serde_json::from_str::<Value>(&pending).unwrap(),
            "{id}"
        );
        assert_eq!(upgraded["version"], 1);
        assert!(fresh.pending_sync_changes().unwrap().is_empty());
        match name {
            "task-list" => {
                assert!(
                    upgraded.get("event_id").is_none() && upgraded.get("legacy_event").is_none()
                );
                assert_eq!(db.lock().unwrap().query_row(
                    "SELECT json_extract(payload,'$.legacy_event.location') FROM core_retired_data WHERE plugin_id=?1 AND record_id='one'",
                    [id],|r|r.get::<_,String>(0)).unwrap(),"library");
                let mut late = history[0].clone();
                late.operation_id = "calendar-late".into();
                late.new_revision = late.operation_id.clone();
                late.plugin_id = "official.calendar".into();
                late.table_name = "calendar_tasks".into();
                late.record_id = "calendar-task".into();
                late.sequence += 20;
                late.payload["id"] = json!(late.record_id);
                late.schema_version = 1;
                let mut branch = late.clone();
                branch.operation_id = "late-other-branch".into();
                branch.new_revision = branch.operation_id.clone();
                branch.sequence += 1;
                branch.plugin_id = id.to_owned();
                branch.table_name.clone_from(&history[0].table_name);
                branch.payload["title"] = json!("older conflict");
                late.resolved_revisions = vec![branch.new_revision.clone()];
                assert_eq!(fresh.apply_remote_change(&late).unwrap(), Applied);
                // A resolution written under the pre-package calendar name
                // must still recognize a late branch with the newer wire ID.
                assert_eq!(fresh.apply_remote_change(&branch).unwrap(), Duplicate);
                assert_eq!(fresh.sync_conflicts().unwrap(), json!([]));
                let row = get(&fresh, "calendar-task");
                assert_eq!(row["due_date"], "2026-12-03");
                assert_eq!(row["due_time"], "03:30");
                assert_eq!(row["reminder_offsets"], json!([10]));
            }
            "fragments" => {
                assert_eq!(upgraded["document"]["format"], "islune.fragment");
                assert_eq!(upgraded["attachment_ids"], json!(["photo"]));
                assert_eq!(upgraded["title"], "original");
                assert_eq!(upgraded["url"], "https://example.org/");
                for workspace in [&db, &fresh] {
                    assert_eq!(
                        workspace
                            .dispatch(id, "count", json!({"table":"tags"}))
                            .unwrap()["count"],
                        2
                    );
                    assert_eq!(
                        workspace
                            .dispatch(id, "count", json!({"table":"item_tags"}))
                            .unwrap()["count"],
                        1
                    );
                }
            }
            "subscriptions" => {
                assert_eq!(upgraded["auto_renew"], 1);
                assert_eq!(get(&db, "two")["auto_renew"], 0);
                for workspace in [&db, &fresh] {
                    let new = workspace
                        .dispatch(id, "insert", json!({"table":table,"values":{"id":"new"}}))
                        .unwrap();
                    assert_eq!(new["auto_renew"], 0);
                }
            }
            "notes" => {
                assert_eq!(upgraded["result_content"], upgraded["content"]);
                assert_eq!(get(&db, "two")["result_content"], json!({"kept":true}));
            }
            "whiteboard" => assert_eq!(upgraded["elements"], data["elements"]),
            _ => unreachable!(),
        }
        db.restore_from_backup(&backup)
            .unwrap_or_else(|e| panic!("{id}: {e:?}"));
        assert_eq!(layout(&db), layout(&fresh), "{id}");
        assert_eq!(get(&db, "one"), upgraded, "{id}");

        if name == "fragments" {
            let pending_migration = || {
                db.lock()
                    .unwrap()
                    .prepare(
                        "SELECT 1 FROM core_plugin_storage
                     WHERE plugin_id=?1 AND kind='migration' AND key='from'",
                    )
                    .unwrap()
                    .exists([id])
                    .unwrap()
            };
            db.set_plugin_enabled(id, false).unwrap();
            db.restore_from_backup(&backup).unwrap();
            assert!(pending_migration());
            db.set_plugin_enabled(id, true).unwrap();
            assert!(!pending_migration());
            assert_eq!(get(&db, "one"), upgraded);

            db.set_plugin_permissions(id, &[]).unwrap();
            db.restore_from_backup(&backup).unwrap();
            assert!(pending_migration());
            assert!(db.plugin_permissions(id).unwrap().is_empty());
            db.set_plugin_permissions(id, &permissions).unwrap();
            assert!(!pending_migration());
            assert_eq!(get(&db, "one"), upgraded);

            // With no installed package, keep the source version intact until
            // a compatible engine and a new installation grant are available.
            db.remove_plugin(id, false).unwrap();
            db.restore_from_backup(&backup).unwrap();
            let offline: i64 = db.lock().unwrap().query_row(
                "SELECT schema_version FROM core_plugins WHERE id=?1 AND installed=0 AND enabled=0",
                [id], |row| row.get(0)
            ).unwrap();
            assert_eq!(Some(offline), old["schemaVersion"].as_i64());
            register(&db, &current);
            assert_eq!(get(&db, "one"), upgraded);

            let absent = Database::open(&temp.path().join("missing.db")).unwrap();
            absent.restore_from_backup(&backup).unwrap();
            assert!(!absent.plugin_install_record(id).unwrap().unwrap().installed);
            assert!(
                absent
                    .dispatch(id, "select", json!({"table":table}))
                    .is_err()
            );
            let _pool = bind_engine(&absent, &temp.path().join("reinstall"), &source, id);
            register(&absent, &current);
            assert_eq!(get(&absent, "one"), upgraded);
        }
    }
}

#[test]
#[ignore = "requires a built ISLUNE_TEST_PLUGINS checkout with full Git history"]
fn every_historical_plugin_layout_converges_after_reinstallation_and_sync() {
    use super::{Registration, query, sync};
    use crate::core::sync_core::RemoteApplyOutcome::Applied;
    let root = std::path::PathBuf::from(std::env::var_os("ISLUNE_TEST_PLUGINS").unwrap());
    let path =
        std::env::var_os("ISLUNE_TEST_PLUGIN_HISTORY").expect("use pnpm test:database:plugins");
    let history: Value = serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap();
    for (name, table, data) in official_records() {
        let source = root.join(name);
        let read = |file: &str| -> Value {
            serde_json::from_slice(&std::fs::read(source.join(file)).unwrap()).unwrap()
        };
        let manifest = read("manifest.json");
        let id = manifest["id"].as_str().unwrap();
        let current = read("database/schema.json");
        let versions = history[id].as_array().unwrap();
        assert!(!versions.is_empty(), "No history for {id}");
        let permissions =
            serde_json::from_value::<Vec<String>>(manifest["permissions"].clone()).unwrap();
        let settings = source
            .join("settings.json")
            .is_file()
            .then(|| read("settings.json"));
        let dir = tempfile::tempdir().unwrap();
        let fresh = Database::open(&dir.path().join("fresh.db")).unwrap();
        let _peer = bind_engine(&fresh, dir.path(), &source, id);
        let register = |db: &Database| {
            db.register_catalog_package(&manifest, &current, &permissions, settings.as_ref())
                .unwrap()
        };
        register(&fresh);
        for (i, old) in versions.iter().enumerate() {
            let label = format!("{id} v{}", old["schemaVersion"]);
            let key = format!("record-{i}");
            let dir = tempfile::tempdir().unwrap();
            let db = Database::open(&dir.path().join("retained.db")).unwrap();
            // Simulate retained data. Historical WASM exports no longer need
            // to exist in the current package, even on an entirely offline host.
            db.register_inner(
                &manifest,
                old,
                None,
                None,
                Registration {
                    managed: true,
                    receipt: None,
                    restored_state: Some((false, false)),
                },
            )
            .unwrap_or_else(|e| panic!("{label}: {e:?}"));
            {
                let c = db.lock().unwrap();
                let access = query::access(&c, id, table).unwrap();
                let mut fields = data.as_object().unwrap().clone();
                fields.retain(|name, _| access.spec.columns.iter().any(|col| col.name == *name));
                fields.insert("id".into(), json!(key));
                fields.insert("created_at".into(), json!(super::now()));
                fields.insert("updated_at".into(), json!(super::now()));
                query::insert_row(&c, &access, &fields, false)
                    .unwrap_or_else(|e| panic!("{label}: {e:?}"));
                let row = query::read_rows(&c, &access, &json!({"limit":1}), true, 1)
                    .unwrap()
                    .pop()
                    .unwrap();
                sync::append_change(&c, id, &access, "insert", &row, 0).unwrap();
            }
            let change = db.pending_sync_changes().unwrap().pop().unwrap();
            let _local = bind_engine(&db, dir.path(), &source, id);
            register(&db);
            assert_eq!(layout(&db), layout(&fresh), "{label}");
            assert_eq!(
                fresh.apply_remote_change(&change).unwrap(),
                Applied,
                "{label}"
            );
            let row = |db: &Database| {
                db.dispatch(id, "select", json!({"table":table,"where":{"id":key}}))
                    .unwrap()[0]
                    .clone()
            };
            let actual = row(&db);
            assert_eq!(actual["id"], key, "{label}");
            assert_eq!(actual, row(&fresh), "{label}");
            if name == "subscriptions" {
                assert_eq!(
                    actual["auto_renew"], change.payload["auto_renew"],
                    "{label}"
                );
            }
            assert_eq!(db.pending_sync_changes().unwrap(), [change], "{label}");
        }
    }
}
