use super::Database;
use serde_json::{Value, json};
use tempfile::TempDir;
fn seeded(path: &std::path::Path) -> Database {
    let db = Database::open(path).unwrap();
    db.seed_official_plugins().unwrap();
    db.dispatch(
        "official.notes",
        "settings.set",
        json!({"key":"historyEnabled","value":true}),
    )
    .unwrap();
    db
}

fn block(id: &str, text: &str) -> Value {
    json!({"id":id,"revision":1,"type":"paragraph","attrs":{},"inlines":[{"text":text,"marks":[]}],"children":[]})
}
fn create(db: &Database) -> Value {
    db.dispatch("official.notes", "insert", json!({"table":"documents","values":{"id":"n","title":"测试","content":{"format":"islune.note","blocks":[block("a","第一段"),block("b","第二段")]}}})).unwrap()
}
fn update(db: &Database, row: &Value, values: Value) -> Value {
    db.dispatch("official.notes", "update", json!({"table":"documents","where":{"id":"n"},"expectedVersion":row["version"],"values":values})).unwrap()
}
fn history(db: &Database) -> Vec<Value> {
    db.dispatch("official.notes", "select", json!({"table":"block_revisions","where":{"document_id":"n"},"orderBy":"revision","limit":100})).unwrap().as_array().unwrap().clone()
}

#[test]
fn paragraph_revisions_only_count_semantic_saves() {
    let temp = TempDir::new().unwrap();
    let db = seeded(&temp.path().join("db"));
    let mut row = create(&db);
    assert_eq!(history(&db).len(), 2);
    let mut content = row["content"].clone();
    content["blocks"][0]["inlines"][0]["text"] = json!("修改第一段");
    row = update(&db, &row, json!({"content":content}));
    assert_eq!(row["content"]["blocks"][0]["revision"], 2);
    assert_eq!(row["content"]["blocks"][1]["revision"], 1);
    assert_eq!(row["plain_text"], "修改第一段\n第二段");
    row = update(&db, &row, json!({"content":row["content"]}));
    assert_eq!(history(&db).len(), 3);
    content = row["content"].clone();
    content["blocks"][0]["attrs"]["bookmarked"] = json!(true);
    row = update(&db, &row, json!({"content":content,"title":"新标题"}));
    assert_eq!(history(&db).len(), 3);
    content = row["content"].clone();
    content["blocks"][1]["attrs"]["backgroundColor"] = json!("#fff3c4");
    row = update(&db, &row, json!({"content":content}));
    assert_eq!(row["content"]["blocks"][1]["revision"], 2);
    assert_eq!(history(&db).len(), 4);
}

#[test]
fn delete_undo_and_stale_retry_keep_history_monotonic_and_atomic() {
    let temp = TempDir::new().unwrap();
    let db = seeded(&temp.path().join("db"));
    let initial = create(&db);
    let row = update(
        &db,
        &initial,
        json!({"content":{"format":"islune.note","blocks":[block("a","第一段")]}}),
    );
    assert!(history(&db).iter().any(|entry| entry["block_id"] == "b"
        && entry["operation"] == "delete"
        && entry["revision"] == 2));
    let row = update(&db, &row, json!({"content":initial["content"]}));
    assert_eq!(row["content"]["blocks"][1]["revision"], 3);
    let count = history(&db).len();
    let sync_count = db.pending_sync_changes().unwrap().len();
    assert!(db.dispatch("official.notes", "update", json!({"table":"documents","where":{"id":"n"},"expectedVersion":initial["version"],"values":{"content":initial["content"]}})).is_err());
    assert_eq!(history(&db).len(), count);
    assert_eq!(db.pending_sync_changes().unwrap().len(), sync_count);
    // Fail the transaction after history writes: every new snapshot must roll back.
    db.connection.lock().unwrap().execute_batch("CREATE TRIGGER fail_note BEFORE UPDATE ON notes_documents BEGIN SELECT RAISE(ABORT,'test rollback'); END;").unwrap();
    assert!(db.dispatch("official.notes", "update", json!({"table":"documents","where":{"id":"n"},"values":{"content":{"format":"islune.note","blocks":[block("a","不会提交")]}}})).is_err());
    assert_eq!(history(&db).len(), count);
    assert_eq!(db.pending_sync_changes().unwrap().len(), sync_count);
}

#[test]
fn locked_notes_reject_content_writes_and_folder_cycles_are_rejected() {
    let temp = TempDir::new().unwrap();
    let db = seeded(&temp.path().join("db"));
    let row = create(&db);
    let locked = update(&db, &row, json!({"locked":1}));
    assert_eq!(history(&db).len(), 2);
    for values in [
        json!({"title":"不能修改"}),
        json!({"locked":0,"content":{"format":"islune.note","blocks":[]}}),
    ] {
        let error = db
            .dispatch(
                "official.notes",
                "update",
                json!({"table":"documents","where":{"id":"n"},"values":values}),
            )
            .unwrap_err();
        assert_eq!(error.code, "NOTE_LOCKED");
    }
    update(&db, &locked, json!({"locked":0}));
    for (id, parent) in [("parent", Value::Null), ("child", json!("parent"))] {
        db.dispatch(
            "official.notes",
            "insert",
            json!({"table":"folders","values":{"id":id,"name":id,"parent_id":parent}}),
        )
        .unwrap();
    }
    assert!(
        db.dispatch(
            "official.notes",
            "update",
            json!({"table":"folders","where":{"id":"parent"},"values":{"parent_id":"child"}})
        )
        .is_err()
    );
}

#[test]
fn legacy_baseline_and_block_histories_survive_reopen_and_sync() {
    let temp = TempDir::new().unwrap();
    let path = temp.path().join("db");
    let db = seeded(&path);
    // Simulate a pre-upgrade record which has not been rewritten on read.
    create(&db);
    db.connection.lock().unwrap().execute_batch("DELETE FROM notes_block_revisions; UPDATE notes_documents SET content='{\"type\":\"doc\",\"content\":[{\"type\":\"paragraph\",\"content\":[{\"type\":\"text\",\"text\":\"旧正文\"}]}]}' WHERE id='n';").unwrap();
    let old = db
        .dispatch(
            "official.notes",
            "select",
            json!({"table":"documents","where":{"id":"n"}}),
        )
        .unwrap()[0]
        .clone();
    let mut content = super::note_format::normalize(&old["content"], "n").unwrap();
    content["blocks"][0]["inlines"][0]["text"] = json!("新正文");
    update(&db, &old, json!({"content":content}));
    assert_eq!(history(&db).len(), 2);
    assert_eq!(history(&db)[0]["snapshot"]["inlines"][0]["text"], "旧正文");
    let changes = db.pending_sync_changes().unwrap();
    let target = seeded(&temp.path().join("other"));
    for change in changes {
        target.apply_remote_change(&change).unwrap();
    }
    assert_eq!(
        history(&target)
            .iter()
            .filter(|entry| entry["block_id"].as_str().unwrap().starts_with("legacy-"))
            .count(),
        2
    );
    drop(db);
    let reopened = seeded(&path);
    assert_eq!(history(&reopened).len(), 2);
}

#[test]
fn notes_schema_upgrade_keeps_legacy_content_and_adds_history_and_lock_defaults() {
    let temp = TempDir::new().unwrap();
    let db = Database::open(&temp.path().join("upgrade.db")).unwrap();
    let mut schema = super::official_schemas()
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
    let manifest = super::legacy_official_registrations()
        .find(|manifest| manifest["id"] == "official.notes")
        .unwrap();
    db.register_legacy_official(&manifest, &schema).unwrap();
    let content = json!({"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"升级前正文"}]}]});
    db.connection.lock().unwrap().execute("INSERT INTO notes_documents(id,title,content,plain_text,created_at,updated_at) VALUES('old','旧笔记',?1,'升级前正文','before','before')", [content.to_string()]).unwrap();
    db.seed_official_plugins().unwrap();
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
    let source = seeded(&temp.path().join("source"));
    let target = seeded(&temp.path().join("target"));
    create(&source);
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
    assert_eq!(history(&target).len(), 2);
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
