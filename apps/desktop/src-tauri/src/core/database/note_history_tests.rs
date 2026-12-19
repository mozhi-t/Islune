use super::Database;
use serde_json::{Value, json};

fn setup() -> (tempfile::TempDir, Database, Value) {
    let dir = tempfile::TempDir::new().unwrap();
    let db = Database::open(&dir.path().join("workspace.db")).unwrap();
    db.seed_official_plugins().unwrap();
    db.dispatch(
        "official.notes",
        "settings.set",
        json!({"key":"historyEnabled","value":true}),
    )
    .unwrap();
    let row = db.dispatch("official.notes","insert",json!({"table":"documents","values":{"id":"n","title":"当前标题","tags":["保留"],"favorite":1,"content":{"format":"islune.note","blocks":[block("a","原文"),block("b","不变")]}}})).unwrap();
    (dir, db, row)
}
fn block(id: &str, text: &str) -> Value {
    json!({"id":id,"revision":1,"type":"paragraph","attrs":{},"inlines":[{"text":text,"marks":[]}],"children":[]})
}
fn edit(db: &Database, row: &Value, values: Value) -> Value {
    db.dispatch("official.notes","update",json!({"table":"documents","where":{"id":"n"},"values":values,"expectedVersion":row["version"]})).unwrap()
}
fn list(db: &Database) -> Vec<Value> {
    db.dispatch("official.notes", "notes.history", json!({"documentId":"n"}))
        .unwrap()["items"]
        .as_array()
        .unwrap()
        .clone()
}
fn restore(
    db: &Database,
    source: &Value,
    version: &Value,
) -> crate::core::error::CoreResult<Value> {
    db.dispatch(
        "official.notes",
        "notes.restoreHistory",
        json!({"documentId":"n","revisionId":source["id"],"expectedVersion":version}),
    )
}

#[test]
fn paused_note_skips_document_and_block_snapshots_across_global_toggles() {
    let (_dir, db, row) = setup();
    let mut schema = super::official_schemas()
        .into_iter()
        .find(|(id, _)| id == "official.notes")
        .unwrap()
        .1;
    // A test-only policy deliberately uses a different column from the real package.
    schema["schemaVersion"] = json!(7);
    schema["tables"][0]["columns"]
        .as_array_mut()
        .unwrap()
        .push(json!({"name":"capture","type":"INTEGER","default":1,"notNull":true}));
    schema["tables"][0]["history"] = json!({"setting":"historyEnabled","enabledColumn":"capture"});
    let manifest = super::legacy_official_registrations()
        .find(|m| m["id"] == "official.notes")
        .unwrap();
    db.register_legacy_official(&manifest, &schema).unwrap();
    let count = || {
        db.dispatch(
            "official.notes",
            "count",
            json!({"table":"block_revisions"}),
        )
        .unwrap()["count"]
            .as_i64()
            .unwrap()
    };
    let initial = (list(&db).len(), count());
    let mut row = edit(&db, &row, json!({"capture":0}));
    for enabled in [false, true] {
        db.dispatch(
            "official.notes",
            "settings.set",
            json!({"key":"historyEnabled","value":enabled}),
        )
        .unwrap();
        let mut content = row["content"].clone();
        content["blocks"][0] = block("a", if enabled { "第二次" } else { "第一次" });
        row = edit(&db, &row, json!({"content":content}));
        assert_eq!((list(&db).len(), count()), initial);
    }
    row = edit(&db, &row, json!({"capture":1}));
    let mut content = row["content"].clone();
    content["blocks"][0] = block("a", "恢复");
    edit(&db, &row, json!({"content":content}));
    assert_eq!((list(&db).len(), count()), (initial.0 + 1, initial.1 + 1));
}

#[test]
fn history_content_restore_keeps_metadata_and_writes_a_new_event_with_monotonic_block_revisions() {
    let (_dir, db, mut row) = setup();
    let baseline = list(&db)[0].clone();
    let mut content = row["content"].clone();
    content["blocks"][0]["inlines"][0]["text"] = json!("修改后的正文");
    content["blocks"]
        .as_array_mut()
        .unwrap()
        .push(block("c", "新段落"));
    row = edit(
        &db,
        &row,
        json!({"content":content,"title":"保持这个标题","tags":["新标签"]}),
    );
    let mut content = row["content"].clone();
    content["blocks"][0]["attrs"]["bookmarked"] = json!(true);
    row = edit(&db, &row, json!({"content":content,"archived":1}));
    assert_eq!(list(&db).len(), 2); // bookmark/metadata saves are hidden
    let restored = restore(&db, &baseline, &row["version"]).unwrap();
    assert_eq!(restored["title"], "保持这个标题");
    assert_eq!(restored["tags"], json!(["新标签"]));
    assert_eq!(restored["favorite"], 1);
    assert_eq!(restored["archived"], 1);
    assert_eq!(restored["plain_text"], "原文\n不变");
    assert_eq!(restored["content"]["blocks"][0]["revision"], 3);
    assert_eq!(restored["content"]["blocks"][1]["revision"], 1);
    assert_eq!(
        restored["content"]["blocks"][0]["attrs"]["bookmarked"],
        true
    );
    let events = list(&db);
    assert_eq!(events.len(), 3);
    assert_eq!(events[0]["operation"], "restore");
    let detail = db
        .dispatch(
            "official.notes",
            "notes.historyDetail",
            json!({"documentId":"n","revisionId":events[0]["id"]}),
        )
        .unwrap();
    assert_eq!(detail["source_revision_id"], baseline["id"]);
    assert_eq!(detail["result_content"], restored["content"]);
    assert_eq!(detail["summary"]["deleted"], 1);
    // Restoring identical body is still an explicit restore event, without
    // manufacturing another paragraph revision.
    let again = restore(&db, &baseline, &restored["version"]).unwrap();
    assert_eq!(again["content"], restored["content"]);
    assert_eq!(list(&db).len(), 4);
}

#[test]
fn history_restore_rejects_stale_locked_deleted_and_foreign_sources_without_side_effects() {
    let (_dir, db, row) = setup();
    let source = list(&db)[0].clone();
    let locked = edit(&db, &row, json!({"locked":1}));
    let logs = db.pending_sync_changes().unwrap().len();
    assert_eq!(
        restore(&db, &source, &locked["version"]).unwrap_err().code,
        "NOTE_LOCKED"
    );
    let unlocked = edit(&db, &locked, json!({"locked":0}));
    assert_eq!(
        restore(&db, &source, &row["version"]).unwrap_err().code,
        "VERSION_CONFLICT"
    );
    let missing = json!({"id":"missing"});
    assert_eq!(
        restore(&db, &missing, &unlocked["version"])
            .unwrap_err()
            .code,
        "RECORD_NOT_FOUND"
    );
    assert_eq!(db.pending_sync_changes().unwrap().len(), logs + 2);
    assert_eq!(list(&db).len(), 1);
    db.dispatch(
        "official.notes",
        "insert",
        json!({"table":"documents","values":{"id":"other","title":"另一篇"}}),
    )
    .unwrap();
    assert_eq!(
        db.dispatch(
            "official.notes",
            "notes.restoreHistory",
            json!({"documentId":"other","revisionId":source["id"],"expectedVersion":1})
        )
        .unwrap_err()
        .code,
        "RECORD_NOT_FOUND"
    );
    db.dispatch(
        "official.notes",
        "delete",
        json!({"table":"documents","where":{"id":"n"}}),
    )
    .unwrap();
    assert_eq!(
        restore(&db, &source, &unlocked["version"])
            .unwrap_err()
            .code,
        "RECORD_NOT_FOUND"
    );
}

#[test]
fn history_cursor_orders_same_millisecond_events_and_includes_exact_date_boundaries() {
    let (_dir, db, mut row) = setup();
    for i in 0..5 {
        row = edit(
            &db,
            &row,
            json!({"content":{"format":"islune.note","blocks":[block("a",&i.to_string())]}}),
        );
    }
    db.connection
        .lock()
        .unwrap()
        .execute(
            "UPDATE notes_revisions SET created_at='2026-10-28T01:00:00.000Z'",
            [],
        )
        .unwrap();
    let mut cursor = Value::Null;
    let mut collected = Vec::new();
    loop {
        let page = db.dispatch("official.notes","notes.history",json!({"documentId":"n","limit":2,"cursor":cursor,"from":"2026-10-28T09:00:00+08:00","to":"2026-10-28T01:00:00Z"})).unwrap();
        collected.extend(page["items"].as_array().unwrap().clone());
        cursor = page["cursor"].clone();
        if cursor.is_null() {
            break;
        }
    }
    assert_eq!(collected.len(), 6);
    assert_eq!(
        collected
            .iter()
            .map(|v| v["document_version"].as_i64().unwrap())
            .collect::<Vec<_>>(),
        vec![6, 5, 4, 3, 2, 1]
    );
    assert!(
        db.dispatch(
            "official.notes",
            "notes.history",
            json!({"documentId":"n","from":"bad"})
        )
        .is_err()
    );
    assert!(
        db.dispatch(
            "official.notes",
            "notes.history",
            json!({"documentId":"n","limit":201})
        )
        .is_err()
    );
}

#[test]
fn history_restore_rolls_back_body_block_events_and_sync_if_history_write_fails() {
    let (_dir, db, mut row) = setup();
    let source = list(&db)[0].clone();
    row = edit(
        &db,
        &row,
        json!({"content":{"format":"islune.note","blocks":[block("a","新内容")]}}),
    );
    let logs = db.pending_sync_changes().unwrap().len();
    let block_count = db
        .dispatch(
            "official.notes",
            "count",
            json!({"table":"block_revisions"}),
        )
        .unwrap();
    db.connection.lock().unwrap().execute_batch("CREATE TRIGGER fail_history BEFORE INSERT ON notes_revisions BEGIN SELECT RAISE(ABORT,'history write failed'); END;").unwrap();
    assert!(restore(&db, &source, &row["version"]).is_err());
    assert_eq!(
        db.dispatch(
            "official.notes",
            "select",
            json!({"table":"documents","where":{"id":"n"}})
        )
        .unwrap()[0],
        row
    );
    assert_eq!(db.pending_sync_changes().unwrap().len(), logs);
    assert_eq!(
        db.dispatch(
            "official.notes",
            "count",
            json!({"table":"block_revisions"})
        )
        .unwrap(),
        block_count
    );
}

#[test]
fn history_legacy_snapshot_upgrade_and_new_history_survive_reopen_and_sync() {
    let (dir, db, row) = setup();
    db.dispatch("official.notes","insert",json!({"table":"revisions","values":{"id":"old","document_id":"n","content":{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"早期内容"}]}]}}})).unwrap();
    let source = json!({"id":"old"});
    let restored = restore(&db, &source, &row["version"]).unwrap();
    assert_eq!(restored["plain_text"], "早期内容");
    let target = Database::open(&dir.path().join("target.db")).unwrap();
    target.seed_official_plugins().unwrap();
    for change in db.pending_sync_changes().unwrap() {
        assert_eq!(
            target.apply_remote_change(&change).unwrap(),
            crate::core::sync::types::RemoteApplyOutcome::Applied
        );
    }
    assert_eq!(list(&target), list(&db));
    drop(db);
    let reopened = Database::open(&dir.path().join("workspace.db")).unwrap();
    assert_eq!(list(&reopened), list(&target));
}

#[test]
fn history_schema_three_upgrade_keeps_old_snapshots_and_backup_keeps_restore_events() {
    let dir = tempfile::TempDir::new().unwrap();
    let db = Database::open(&dir.path().join("legacy.db")).unwrap();
    let mut schema = super::official_schemas()
        .into_iter()
        .find(|(id, _)| id == "official.notes")
        .unwrap()
        .1;
    schema["schemaVersion"] = json!(3);
    for table in schema["tables"].as_array_mut().unwrap() {
        if table["name"] == "revisions" {
            table["columns"].as_array_mut().unwrap().retain(|c| {
                !matches!(
                    c["name"].as_str(),
                    Some("result_content" | "operation" | "source_revision_id" | "summary")
                )
            });
        }
    }
    let manifest = super::legacy_official_registrations()
        .find(|m| m["id"] == "official.notes")
        .unwrap();
    db.register_legacy_official(&manifest, &schema).unwrap();
    let content = json!({"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"旧快照"}]}]});
    {
        let connection = db.connection.lock().unwrap();
        connection.execute("INSERT INTO notes_documents(id,title,content,created_at,updated_at) VALUES('n','保留标题','{}','2020-01-01T01:00:00.000Z','2020-01-01T01:00:00.000Z')",[]).unwrap();
        connection.execute("INSERT INTO notes_revisions(id,document_id,content,created_at,updated_at) VALUES('old','n',?1,'2020-01-01T01:00:00.000Z','2020-01-01T01:00:00.000Z')",[content.to_string()]).unwrap();
    }
    db.seed_official_plugins().unwrap();
    db.dispatch(
        "official.notes",
        "settings.set",
        json!({"key":"historyEnabled","value":true}),
    )
    .unwrap();
    let old = list(&db)[0].clone();
    assert_eq!(old["operation"], "");
    let detail = db
        .dispatch(
            "official.notes",
            "notes.historyDetail",
            json!({"documentId":"n","revisionId":"old"}),
        )
        .unwrap();
    assert_eq!(detail["content"], content);
    assert!(detail["result_content"].is_null());
    let restored = restore(&db, &old, &json!(1)).unwrap();
    assert_eq!(restored["plain_text"], "旧快照");
    let backup = dir.path().join("snapshot.db");
    db.create_backup(&backup).unwrap();
    let target = Database::open(&dir.path().join("target.db")).unwrap();
    target.seed_official_plugins().unwrap();
    target.restore_from_backup(&backup).unwrap();
    assert_eq!(list(&db), list(&target));
    let restored_history = list(&target)[0].clone();
    assert_eq!(restored_history["operation"], "restore");
    let baseline = list(&target)
        .into_iter()
        .find(|e| e["operation"] == "baseline")
        .unwrap();
    // The current body predating this legacy restore is independently selectable.
    let back = restore(&target, &baseline, &restored["version"]).unwrap();
    assert_eq!(back["plain_text"], "");
}

#[test]
fn disabled_history_writes_no_snapshots_and_batch_clear_preserves_document() {
    let directory = tempfile::tempdir().unwrap();
    let db = Database::open(&directory.path().join("notes.db")).unwrap();
    db.seed_official_plugins().unwrap();
    let request = |op, payload| db.dispatch("official.notes", op, payload).unwrap();
    let save = |text| json!({"table":"documents","values":{"id":"n","title":"原笔记","content":{"format":"islune.note","blocks":[block("a",text)]}}});
    let mut row = request("insert", save("原文"));
    assert!(list(&db).is_empty());
    assert_eq!(request("select",json!({"table":"block_revisions"})), json!([]));

    request("settings.set", json!({"key":"historyEnabled","value":true}));
    let mut content = row["content"].clone();
    content["blocks"][0]["inlines"][0]["text"] = json!("编辑");
    row = edit(&db,&row,json!({"content":content}));
    assert!(!list(&db).is_empty());
    assert_eq!(request("notes.historyInventory",json!({"search":"原笔记"}))["items"][0]["id"],"n");

    let deleted = request("notes.historyClear",json!({"documentIds":["n"]}));
    assert!(deleted["deleted"].as_u64().unwrap() > 0);
    assert!(list(&db).is_empty());
    assert_eq!(request("select",json!({"table":"documents","where":{"id":"n"}}))[0],row);
    assert_eq!(request("select",json!({"table":"block_revisions"})), json!([]));

    let mut content = row["content"].clone();
    content["blocks"][0]["inlines"][0]["text"] = json!("再次编辑");
    let later = edit(&db,&row,json!({"content":content}));
    assert_eq!(later["content"]["blocks"][0]["revision"], 3);
    assert!(!list(&db).is_empty());
}
