use super::{Database, fragments, query, schema};
use serde_json::{Value, json};
use tempfile::TempDir;
fn database() -> Database {
    let db = Database::open(std::path::Path::new(":memory:")).unwrap();
    db.seed_official_plugins().unwrap();
    db
}
fn insert(db: &Database, content: &str) -> Value {
    db.dispatch(
        fragments::PLUGIN,
        "insert",
        json!({"table":"items","values":{"content":content}}),
    )
    .unwrap()
}
#[test]
fn fragment_tags_counts_filters_trash_restore_and_purge_are_consistent() {
    let db = database();
    let one = insert(&db, "想法 #学习 #学习/前端 #学习/前端");
    let _two = insert(&db, "另一个 #学习/前端/React");
    assert_eq!(one["document"]["format"], "islune.fragment");
    assert_eq!(one["tags"].as_array().unwrap().len(), 2);
    let tree = db
        .dispatch(fragments::PLUGIN, "fragments.tagTree", json!({}))
        .unwrap();
    assert_eq!(
        tree.as_array()
            .unwrap()
            .iter()
            .find(|r| r["path"] == "学习")
            .unwrap()["count"],
        2
    );
    let list = db
        .dispatch(
            fragments::PLUGIN,
            "fragments.list",
            json!({"tagPath":"学习"}),
        )
        .unwrap();
    assert_eq!(list["items"].as_array().unwrap().len(), 2);
    db.dispatch(
        fragments::PLUGIN,
        "delete",
        json!({"table":"items","where":{"id":one["id"]}}),
    )
    .unwrap();
    let trash = db
        .dispatch(
            fragments::PLUGIN,
            "fragments.list",
            json!({"deletedOnly":true}),
        )
        .unwrap();
    assert_eq!(trash["items"][0]["id"], one["id"]);
    db.dispatch(
        fragments::PLUGIN,
        "restore",
        json!({"table":"items","where":{"id":one["id"]}}),
    )
    .unwrap();
    db.dispatch(
        fragments::PLUGIN,
        "delete",
        json!({"table":"items","where":{"id":one["id"]}}),
    )
    .unwrap();
    db.purge_record(fragments::PLUGIN, "items", one["id"].as_str().unwrap())
        .unwrap();
    assert_eq!(
        db.dispatch(
            fragments::PLUGIN,
            "fragments.list",
            json!({"deletedOnly":true})
        )
        .unwrap()["items"],
        json!([])
    );
    let conn = db.connection.lock().unwrap();
    assert_eq!(
        conn.query_row(
            "SELECT count(*) FROM fragments_items WHERE id=?1",
            [one["id"].as_str().unwrap()],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        0
    );
}
#[test]
fn fragment_cursor_projection_validation_and_stale_writes_are_atomic() {
    let db = database();
    let first = insert(&db, "中文 #标签/子标签");
    insert(&db, "普通 C# https://site/#anchor");
    insert(&db, "第三条");
    let page = db
        .dispatch(fragments::PLUGIN, "fragments.list", json!({"limit":2}))
        .unwrap();
    let next = db
        .dispatch(
            fragments::PLUGIN,
            "fragments.list",
            json!({"limit":2,"cursor":page["nextCursor"]}),
        )
        .unwrap();
    assert_eq!(next["items"].as_array().unwrap().len(), 1);
    let current=db.dispatch(fragments::PLUGIN,"update",json!({"table":"items","where":{"id":first["id"]},"values":{"content":"替换 #新标签"},"expectedVersion":1})).unwrap();
    let count = db.pending_sync_changes().unwrap().len();
    assert_eq!(db.dispatch(fragments::PLUGIN,"update",json!({"table":"items","where":{"id":first["id"]},"values":{"content":"旧编辑"},"expectedVersion":1})).unwrap_err().code,"VERSION_CONFLICT");
    assert!(db.dispatch(fragments::PLUGIN,"update",json!({"table":"items","where":{"id":first["id"]},"values":{"document":{"format":"bad"}},"expectedVersion":current["version"]})).is_err());
    assert_eq!(db.pending_sync_changes().unwrap().len(), count);
    assert_eq!(
        fragments::tag_paths("C# https://site/#anchor #中文/子标签 #a//b"),
        vec!["中文/子标签"]
    );
}
fn legacy_database(path: &std::path::Path) -> Database {
    let db = Database::open(path).unwrap();
    let mut raw = super::official_schemas()
        .into_iter()
        .find(|(id, _)| id == fragments::PLUGIN)
        .unwrap()
        .1;
    raw["schemaVersion"] = json!(1);
    for table in raw["tables"].as_array_mut().unwrap() {
        table["columns"].as_array_mut().unwrap().retain(|c| {
            !matches!(
                c["name"].as_str(),
                Some("document" | "path" | "parent_id" | "purged_at")
            )
        });
    }
    let spec = schema::normalize_schema(&raw).unwrap();
    {
        let conn = db.connection.lock().unwrap();
        conn.execute("INSERT INTO core_plugins(id,name,version,api_version,db_namespace,manifest,schema_json,schema_version,official,installed_at,updated_at) VALUES('official.ideas','碎片想法','1.0.0','1.x','ideas','{}',?1,1,1,'2026','2026')",[serde_json::to_string(&spec).unwrap()]).unwrap();
        schema::install_schema(&conn, "official.ideas", "ideas", &spec, None).unwrap();
        conn.execute("INSERT INTO core_plugin_permissions(plugin_id,permission,granted,updated_at) VALUES('official.ideas','storage.own',1,'2026')",[]).unwrap();
        let tx = conn.unchecked_transaction().unwrap();
        query::mutate(&tx,"official.ideas","insert",json!({"table":"items","values":{"id":"legacy","content":"旧内容 #学习/前端","tags":["旧标签 空格"],"attachment_ids":["image"]}}),false).unwrap();
        tx.commit().unwrap();
        conn.execute(
            "UPDATE core_dashboards SET layouts=?1 WHERE id='default'",
            [
                json!({"widgets":[{"pluginId":"official.ideas","widgetId":"recent-ideas"}]})
                    .to_string(),
            ],
        )
        .unwrap();
    }
    db
}

fn add_empty_placeholder(db: &Database, schema_version: i64) {
    let (manifest, mut raw) = (
        super::legacy_official_registrations()
            .find(|value| value["id"] == fragments::PLUGIN)
            .unwrap(),
        super::official_schemas()
            .into_iter()
            .find(|(id, _)| id == fragments::PLUGIN)
            .unwrap()
            .1,
    );
    raw["schemaVersion"] = json!(schema_version);
    if schema_version < 3 {
        for table in raw["tables"].as_array_mut().unwrap() {
            table["columns"]
                .as_array_mut()
                .unwrap()
                .retain(|column| column["name"] != "purged_at");
        }
    }
    if schema_version == 1 {
        raw["schemaVersion"] = json!(1);
        for table in raw["tables"].as_array_mut().unwrap() {
            table["columns"].as_array_mut().unwrap().retain(|column| {
                !matches!(
                    column["name"].as_str(),
                    Some("document" | "path" | "parent_id" | "purged_at")
                )
            });
        }
    }
    let spec = schema::normalize_schema(&raw).unwrap();
    let connection = db.connection.lock().unwrap();
    connection.execute("INSERT INTO core_plugins(id,name,version,api_version,db_namespace,manifest,schema_json,schema_version,official,installed_at,updated_at) VALUES(?1,'碎片笔记','1.0.0','1.x','fragments',?2,?3,?4,1,'2026','2026')",rusqlite::params![fragments::PLUGIN,manifest.to_string(),serde_json::to_string(&spec).unwrap(),schema_version]).unwrap();
    schema::install_schema(&connection, fragments::PLUGIN, "fragments", &spec, None).unwrap();
    connection.execute("INSERT INTO core_plugin_permissions(plugin_id,permission,granted,updated_at) VALUES(?1,'storage.own',1,'2026')",[fragments::PLUGIN]).unwrap();
    connection.execute("INSERT INTO core_plugin_migrations(plugin_id,version,checksum,applied_at) VALUES(?1,?2,'placeholder','2026')",rusqlite::params![fragments::PLUGIN,schema_version]).unwrap();
    if schema_version == 2 {
        connection
            .execute(
                "INSERT INTO core_meta(key,value) VALUES('fragments_projection_v1','1')",
                [],
            )
            .unwrap();
    }
}

#[test]
fn coexistence_with_empty_placeholder_preserves_legacy_data_and_rebuilds_projection() {
    for version in [1, 2] {
        let directory = TempDir::new().unwrap();
        let db = legacy_database(&directory.path().join("coexisting.db"));
        add_empty_placeholder(&db, version);
        let original = db.pending_sync_changes().unwrap();
        db.seed_official_plugins().unwrap();
        db.seed_official_plugins().unwrap();
        let rows = db
            .dispatch(fragments::PLUGIN, "select", json!({"table":"items"}))
            .unwrap();
        assert_eq!(rows.as_array().unwrap().len(), 1);
        assert_eq!(rows[0]["id"], "legacy");
        assert_eq!(rows[0]["document"]["format"], "islune.fragment");
        assert_eq!(rows[0]["created_at"], original[0].payload["created_at"]);
        assert_eq!(rows[0]["version"], original[0].payload["version"]);
        assert_eq!(
            rows[0]["attachment_ids"],
            original[0].payload["attachment_ids"]
        );
        assert_eq!(db.pending_sync_changes().unwrap().len(), original.len());
        assert!(
            !db.dispatch(fragments::PLUGIN, "fragments.tagTree", json!({}))
                .unwrap()
                .as_array()
                .unwrap()
                .is_empty()
        );
        let connection = db.connection.lock().unwrap();
        assert_eq!(
            connection
                .query_row(
                    "SELECT count(*) FROM core_plugins WHERE id='official.ideas'",
                    [],
                    |row| row.get::<_, i64>(0)
                )
                .unwrap(),
            0
        );
        assert_eq!(
            connection
                .query_row("SELECT count(*) FROM pragma_foreign_key_check", [], |row| {
                    row.get::<_, i64>(0)
                })
                .unwrap(),
            0
        );
    }
}

#[test]
fn coexistence_never_discards_tombstones_history_or_private_storage() {
    for evidence in ["row", "history", "storage"] {
        let directory = TempDir::new().unwrap();
        let db = legacy_database(&directory.path().join("protected.db"));
        add_empty_placeholder(&db, 1);
        {
            let connection = db.connection.lock().unwrap();
            match evidence {
                "row" => {
                    connection.execute("INSERT INTO fragments_items(id,created_at,updated_at,deleted_at,version,content) VALUES('deleted-new','2026','2026','2026',1,'preserved')",[]).unwrap();
                }
                "history" => {
                    connection.execute("INSERT INTO core_record_heads(table_name,record_id,revision,tombstone) VALUES('fragments_items','purged-new','new-revision',1)",[]).unwrap();
                }
                _ => {
                    connection.execute("INSERT INTO core_plugin_storage(plugin_id,kind,key,value,updated_at) VALUES(?1,'storage','user-value','{}','2026')",[fragments::PLUGIN]).unwrap();
                }
            }
        }
        assert_eq!(
            db.seed_official_plugins().unwrap_err().code,
            "PLUGIN_IDENTITY_CONFLICT"
        );
        let connection = db.connection.lock().unwrap();
        assert_eq!(connection.query_row("SELECT count(*) FROM core_plugins WHERE id IN ('official.ideas','official.fragments')",[],|row|row.get::<_,i64>(0)).unwrap(),2);
        assert_eq!(
            connection
                .query_row("SELECT count(*) FROM ideas_items", [], |row| row
                    .get::<_, i64>(0))
                .unwrap(),
            1
        );
        if evidence == "row" {
            assert_eq!(
                connection
                    .query_row(
                        "SELECT content FROM fragments_items WHERE id='deleted-new'",
                        [],
                        |row| row.get::<_, String>(0)
                    )
                    .unwrap(),
                "preserved"
            );
        }
    }
}

#[test]
fn failed_upgrade_restores_the_empty_placeholder_and_both_registries() {
    let directory = TempDir::new().unwrap();
    let db = legacy_database(&directory.path().join("rollback.db"));
    add_empty_placeholder(&db, 1);
    db.connection
        .lock()
        .unwrap()
        .execute("UPDATE ideas_items SET tags='[\"invalid//tag\"]'", [])
        .unwrap();
    assert!(db.seed_official_plugins().is_err());
    let connection = db.connection.lock().unwrap();
    assert_eq!(connection.query_row("SELECT count(*) FROM core_plugins WHERE id IN ('official.ideas','official.fragments')",[],|row|row.get::<_,i64>(0)).unwrap(),2);
    assert_eq!(
        connection
            .query_row("SELECT count(*) FROM fragments_items", [], |row| row
                .get::<_, i64>(0))
            .unwrap(),
        0
    );
    assert_eq!(
        connection
            .query_row("SELECT count(*) FROM ideas_items", [], |row| row
                .get::<_, i64>(0))
            .unwrap(),
        1
    );
}
#[test]
fn legacy_identity_upgrade_preserves_ids_timestamps_history_and_replays_old_envelopes() {
    let directory = TempDir::new().unwrap();
    let db = legacy_database(&directory.path().join("old.db"));
    let original = db.pending_sync_changes().unwrap();
    db.seed_official_plugins().unwrap();
    db.seed_official_plugins().unwrap();
    assert_eq!(
        db.pending_sync_changes().unwrap()[0].plugin_id,
        "official.ideas"
    );
    let row = db
        .dispatch(
            fragments::PLUGIN,
            "select",
            json!({"table":"items","where":{"id":"legacy"}}),
        )
        .unwrap()[0]
        .clone();
    assert_eq!(row["created_at"], original[0].payload["created_at"]);
    assert_eq!(row["version"], 1);
    assert_eq!(row["attachment_ids"], json!(["image"]));
    assert!(
        row["tags"]
            .as_array()
            .unwrap()
            .contains(&json!("旧标签 空格"))
    );
    let other = database();
    other.apply_remote_change(&original[0]).unwrap();
    assert_eq!(
        other
            .dispatch(
                fragments::PLUGIN,
                "fragments.list",
                json!({"tagPath":"学习"})
            )
            .unwrap()["items"][0]["id"],
        "legacy"
    );
    assert!(other.pending_sync_changes().unwrap().is_empty());
    let conn = db.connection.lock().unwrap();
    let layout: String = conn
        .query_row(
            "SELECT layouts FROM core_dashboards WHERE id='default'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert!(layout.contains("official.fragments"));
    assert!(layout.contains("recent-fragments"));
    assert_eq!(
        conn.query_row(
            "SELECT count(*) FROM core_plugins WHERE id='official.ideas'",
            [],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        0
    );
}
#[test]
fn old_backup_is_upgraded_on_restore_and_failed_migration_rolls_back() {
    let directory = TempDir::new().unwrap();
    let old = legacy_database(&directory.path().join("old.db"));
    let backup = directory.path().join("backup.db");
    old.create_backup(&backup).unwrap();
    let target = database();
    target.restore_from_backup(&backup).unwrap();
    target.seed_official_plugins().unwrap();
    assert_eq!(
        target
            .dispatch(fragments::PLUGIN, "fragments.list", json!({}))
            .unwrap()["items"][0]["id"],
        "legacy"
    );
    {
        let conn = old.connection.lock().unwrap();
        conn.execute("UPDATE ideas_items SET tags='[\"invalid//tag\"]'", [])
            .unwrap();
    }
    assert!(old.seed_official_plugins().is_err());
    let conn = old.connection.lock().unwrap();
    assert_eq!(
        conn.query_row(
            "SELECT count(*) FROM core_plugins WHERE id='official.ideas'",
            [],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        1
    );
    assert_eq!(
        conn.query_row("SELECT count(*) FROM ideas_items", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        1
    );
}

#[test]
fn legacy_resource_grants_work_but_explicit_new_revocation_wins() {
    let db = database();
    let connection = db.connection.lock().unwrap();
    connection.execute("INSERT INTO core_plugin_permissions(plugin_id,permission,granted,updated_at) VALUES('official.notes','resources.official.ideas.items.read',1,'2026')",[]).unwrap();
    assert!(
        super::require_permission(
            &connection,
            "official.notes",
            "resources.official.fragments.items.read"
        )
        .is_ok()
    );
    connection.execute("INSERT INTO core_plugin_permissions(plugin_id,permission,granted,updated_at) VALUES('official.notes','resources.official.fragments.items.read',0,'2026')",[]).unwrap();
    assert!(
        super::require_permission(
            &connection,
            "official.notes",
            "resources.official.fragments.items.read"
        )
        .is_err()
    );
}

#[test]
fn trash_retention_uses_exact_30_day_boundary_and_keeps_restored_or_invalid_dates() {
    let db = database();
    let expiry = chrono::DateTime::parse_from_rfc3339("2026-12-04T00:00:00Z")
        .unwrap()
        .with_timezone(&chrono::Utc);
    let dates = [
        ("overdue", "2026-11-03T23:59:59.999Z"),
        ("boundary", "2026-11-04T08:00:00+08:00"),
        ("recent", "2026-11-04T00:00:00.001Z"),
        ("restored", "2026-11-01T00:00:00Z"),
        ("invalid", "invalid"),
    ];
    for (id, deleted) in dates {
        db.dispatch(fragments::PLUGIN,"insert",json!({"table":"items","values":{"id":id,"content":"原文 #保留/分类","attachment_ids":["image"]}})).unwrap();
        db.dispatch(
            fragments::PLUGIN,
            "delete",
            json!({"table":"items","where":{"id":id}}),
        )
        .unwrap();
        // Restore a freshly deleted row. Only the expiry scanner uses the simulated clock.
        if id == "restored" {
            continue;
        }
        db.connection
            .lock()
            .unwrap()
            .execute(
                "UPDATE fragments_items SET deleted_at=?1,trash_expires_at=NULL WHERE id=?2",
                rusqlite::params![deleted, id],
            )
            .unwrap();
    }
    db.dispatch(
        fragments::PLUGIN,
        "restore",
        json!({"table":"items","where":{"id":"restored"}}),
    )
    .unwrap();
    let baseline = db.pending_sync_changes().unwrap().len();
    assert_eq!(
        db.purge_expired_records(expiry - chrono::Duration::milliseconds(1))
            .unwrap(),
        1
    );
    assert_eq!(db.purge_expired_records(expiry).unwrap(), 1);
    assert_eq!(
        db.purge_expired_records(expiry + chrono::Duration::milliseconds(1))
            .unwrap(),
        1
    );
    assert_eq!(
        db.purge_expired_records(expiry + chrono::Duration::milliseconds(1))
            .unwrap(),
        0
    );
    let trash = db
        .dispatch(
            fragments::PLUGIN,
            "fragments.list",
            json!({"deletedOnly":true}),
        )
        .unwrap();
    assert_eq!(trash["trashRetentionDays"], 30);
    assert_eq!(trash["items"].as_array().unwrap().len(), 1);
    assert_eq!(trash["items"][0]["id"], "invalid");
    let active = db
        .dispatch(fragments::PLUGIN, "fragments.list", json!({}))
        .unwrap();
    assert_eq!(active["items"][0]["id"], "restored");
    let changes = db.pending_sync_changes().unwrap();
    assert_eq!(changes.len(), baseline + 3);
    for change in &changes[baseline..] {
        assert!(change.payload["purged_at"].is_string());
        assert_eq!(change.payload["content"], "");
        assert_eq!(change.payload["attachment_ids"], json!([]));
    }
}

#[test]
fn synced_permanent_deletion_never_reappears_in_trash_or_echoes_cleanup_operations() {
    let db = database();
    let other = database();
    let row = insert(&db, "回收站 #同步");
    db.dispatch(
        fragments::PLUGIN,
        "delete",
        json!({"table":"items","where":{"id":row["id"]}}),
    )
    .unwrap();
    db.purge_record(fragments::PLUGIN, "items", row["id"].as_str().unwrap())
        .unwrap();
    for change in db.pending_sync_changes().unwrap() {
        other.apply_remote_change(&change).unwrap();
    }
    assert_eq!(
        other
            .dispatch(
                fragments::PLUGIN,
                "fragments.list",
                json!({"deletedOnly":true})
            )
            .unwrap()["items"],
        json!([])
    );
    assert_eq!(
        other
            .purge_expired_records(chrono::Utc::now() + chrono::Duration::days(31))
            .unwrap(),
        0
    );
    assert!(other.pending_sync_changes().unwrap().is_empty());
    assert!(
        other
            .dispatch(
                fragments::PLUGIN,
                "restore",
                json!({"table":"items","where":{"id":row["id"]}})
            )
            .is_err()
    );
    assert_eq!(
        other
            .connection
            .lock()
            .unwrap()
            .query_row("SELECT count(*) FROM fragments_items", [], |r| r
                .get::<_, i64>(0))
            .unwrap(),
        0
    );
}

#[test]
fn retention_failure_rolls_back_all_business_rows_and_sync_operations() {
    let db = database();
    for id in ["first", "second"] {
        db.dispatch(
            fragments::PLUGIN,
            "insert",
            json!({"table":"items","values":{"id":id,"content":"受保护的正文"}}),
        )
        .unwrap();
        db.dispatch(
            fragments::PLUGIN,
            "delete",
            json!({"table":"items","where":{"id":id}}),
        )
        .unwrap();
    }
    {
        let connection = db.connection.lock().unwrap();
        connection
            .execute(
                "UPDATE fragments_items SET deleted_at='2026-01-01T00:00:00Z',trash_expires_at=NULL WHERE id='first'",
                [],
            )
            .unwrap();
        connection.execute("UPDATE fragments_items SET deleted_at='2026-01-02T00:00:00Z',trash_expires_at=NULL,version=?1 WHERE id='second'",[i64::MAX]).unwrap();
    }
    let baseline = db.pending_sync_changes().unwrap().len();
    assert!(db.purge_expired_records(chrono::Utc::now()).is_err());
    assert_eq!(db.pending_sync_changes().unwrap().len(), baseline);
    assert_eq!(
        db.connection
            .lock()
            .unwrap()
            .query_row(
                "SELECT count(*) FROM fragments_items WHERE content='受保护的正文'",
                [],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
        2
    );
}

#[test]
fn upgrading_schema_two_adds_retention_marker_without_rewriting_a_note() {
    let db = Database::open(std::path::Path::new(":memory:")).unwrap();
    add_empty_placeholder(&db, 2);
    let before = {
        let connection = db.connection.lock().unwrap();
        let transaction = connection.unchecked_transaction().unwrap();
        let row = query::mutate(
            &transaction,
            fragments::PLUGIN,
            "insert",
            json!({"table":"items","values":{"id":"v2","content":"升级保留 #标签"}}),
            false,
        )
        .unwrap();
        transaction.commit().unwrap();
        row
    };
    db.seed_official_plugins().unwrap();
    let after = db
        .dispatch(fragments::PLUGIN, "select", json!({"table":"items"}))
        .unwrap();
    assert_eq!(after[0]["document"], before["document"]);
    assert_eq!(after[0]["version"], before["version"]);
    assert_eq!(after[0]["updated_at"], before["updated_at"]);
    assert!(after[0]["purged_at"].is_null());
}

#[test]
fn fragment_expiry_is_stamped_at_trash_time_and_oldest_cursor_is_stable() {
    let db = database();
    let call = |op, payload| db.dispatch(fragments::PLUGIN, op, payload).unwrap();
    for id in ["a","b","c"] {
        call("insert",json!({"table":"items","values":{"id":id,"content":id}}));
    }
    let first = call("fragments.list",json!({"sort":"oldest","limit":1}));
    assert_eq!(first["items"][0]["id"],"a");
    let second = call("fragments.list",json!({"sort":"oldest","limit":1,"cursor":first["nextCursor"]}));
    assert_eq!(second["items"][0]["id"],"b");
    let older = call("delete",json!({"table":"items","where":{"id":"a"}}));
    call("settings.set", json!({"key":"trashRetentionDays","value":1}));
    let later = call("delete",json!({"table":"items","where":{"id":"b"}}));
    let difference = |row: Value| {
        let parse = |key: &str| chrono::DateTime::parse_from_rfc3339(row[key].as_str().unwrap()).unwrap();
        (parse("trash_expires_at") - parse("deleted_at")).num_days()
    };
    assert_eq!(difference(older), 30);
    assert_eq!(difference(later), 1);
    assert_eq!(
        db.purge_expired_records(chrono::Utc::now() + chrono::Duration::days(2))
            .unwrap(),
        1
    );
}
