use super::*;
use serde_json::json;

fn legacy(db: &Database) {
    let mut schema = fixture_schemas()
        .into_iter()
        .find(|(id, _)| id == "official.task-list")
        .unwrap()
        .1;
    schema["schemaVersion"] = json!(1);
    schema["tables"]
        .as_array_mut()
        .unwrap()
        .retain(|t| t["name"] != "series");
    for t in schema["tables"].as_array_mut().unwrap() {
        if t["name"] == "tasks" {
            t.as_object_mut().unwrap().remove("retention");
            t["columns"].as_array_mut().unwrap().retain(|c| {
                ![
                    "due_date",
                    "due_time",
                    "timezone",
                    "pinned",
                    "notify_enabled",
                    "reminder_offsets",
                    "series_id",
                    "occurrence_at",
                    "overridden",
                    "purged_at",
                    "legacy_event",
                ]
                .contains(&c["name"].as_str().unwrap())
            });
        }
    }
    let spec = schema::normalize_schema(&schema).unwrap();
    let manifest = json!({"id":"official.calendar","name":"日程与任务","version":"1.0.0","apiVersion":"1.x","dbNamespace":"calendar","official":true,"permissions":["storage.own","notifications.send","resources.read","resources.write"]});
    let c = db.lock().unwrap();
    c.execute("INSERT INTO core_plugins(id,name,version,api_version,db_namespace,manifest,schema_json,schema_version,official,installed_at,updated_at) VALUES('official.calendar','日程与任务','1.0.0','1.x','calendar',?1,?2,1,1,?3,?3)",params![manifest.to_string(),serde_json::to_string(&spec).unwrap(),now()]).unwrap();
    schema::install_schema(&c, "official.calendar", "calendar", &spec, None).unwrap();
    for permission in [
        "storage.own",
        "notifications.send",
        "resources.read",
        "resources.write",
    ] {
        c.execute("INSERT INTO core_plugin_permissions(plugin_id,permission,granted,updated_at) VALUES('official.calendar',?1,?2,?3)",params![permission,i64::from(permission!="notifications.send"),now()]).unwrap();
    }
    query::mutate(&c,"official.calendar","insert",json!({"table":"tasks","values":{"id":"old-task","title":"保留原任务","due_at":"2026-11-05T01:00:00Z","priority":1,"tags":["工作"]}}),false).unwrap();
    query::mutate(&c,"official.calendar","insert",json!({"table":"events","values":{"id":"old-event","title":"旧日程","start_at":"2026-11-06T01:00:00Z","end_at":"2026-11-06T02:00:00Z","location":"会议室"}}),false).unwrap();
}

#[test]
fn task_identity_upgrade_preserves_records_denials_and_signed_history() {
    let dir = tempfile::tempdir().unwrap();
    let db = Database::open(&dir.path().join("old.db")).unwrap();
    legacy(&db);
    let history: Vec<String> = {
        let c = db.lock().unwrap();
        let mut st = c
            .prepare("SELECT payload FROM core_sync_changes ORDER BY sequence")
            .unwrap();
        st.query_map([], |r| r.get(0))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap()
    };
    db.seed_legacy_workspace().unwrap();
    db.seed_legacy_workspace().unwrap();
    let tasks = db
        .dispatch("official.task-list", "select", json!({"table":"tasks"}))
        .unwrap();
    assert_eq!(tasks.as_array().unwrap().len(), 1);
    assert!(
        tasks
            .as_array()
            .unwrap()
            .iter()
            .any(|r| r["id"] == "old-task" && r["title"] == "保留原任务" && r["priority"] == 1)
    );
    let events = db
        .dispatch("official.task-list", "select", json!({"table":"events"}))
        .unwrap();
    assert_eq!(events[0]["location"], "会议室");
    let c = db.lock().unwrap();
    assert!(require_permission(&c, "official.task-list", "notifications.send").is_err());
    let current: Vec<String> = c
        .prepare("SELECT payload FROM core_sync_changes ORDER BY sequence LIMIT 2")
        .unwrap()
        .query_map([], |r| r.get(0))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    assert_eq!(history, current);
    assert!(std::fs::read_dir(dir.path()).unwrap().any(|f| {
        f.unwrap()
            .file_name()
            .to_string_lossy()
            .starts_with("pre-task-list-")
    }));
}

#[test]
fn task_identity_conflict_and_migration_failure_leave_both_registries_intact() {
    let dir = tempfile::tempdir().unwrap();
    let db = Database::open(&dir.path().join("conflict.db")).unwrap();
    db.seed_legacy_workspace().unwrap();
    db.dispatch(
        "official.task-list",
        "insert",
        json!({"table":"tasks","values":{"title":"新清单也有数据"}}),
    )
    .unwrap();
    legacy(&db);
    assert_eq!(
        db.seed_legacy_workspace().unwrap_err().code,
        "PLUGIN_IDENTITY_CONFLICT"
    );
    assert_eq!(db.lock().unwrap().query_row("SELECT count(*) FROM core_plugins WHERE id IN ('official.calendar','official.task-list')",[],|r|r.get::<_,i64>(0)).unwrap(),2);
    let db = Database::open(&dir.path().join("rollback.db")).unwrap();
    legacy(&db);
    db.lock().unwrap().execute_batch("CREATE TRIGGER fail_task_migration BEFORE UPDATE OF id ON core_plugins WHEN OLD.id='official.calendar' BEGIN SELECT RAISE(ABORT,'test rollback'); END;").unwrap();
    assert!(db.seed_legacy_workspace().is_err());
    assert_eq!(
        db.lock()
            .unwrap()
            .query_row("SELECT count(*) FROM calendar_tasks", [], |r| r
                .get::<_, i64>(0))
            .unwrap(),
        1
    );
    db.lock()
        .unwrap()
        .execute_batch("DROP TRIGGER fail_task_migration")
        .unwrap();
    db.seed_legacy_workspace().unwrap();
}

#[test]
fn an_empty_new_placeholder_does_not_skip_legacy_data_conversion() {
    let dir = tempfile::tempdir().unwrap();
    let db = Database::open(&dir.path().join("empty.db")).unwrap();
    db.seed_legacy_workspace().unwrap();
    legacy(&db);
    db.seed_legacy_workspace().unwrap();
    let tasks = db
        .dispatch("official.task-list", "select", json!({"table":"tasks"}))
        .unwrap();
    assert_eq!(tasks.as_array().unwrap().len(), 1);
}

#[test]
fn task_refs_are_rewritten_structurally_and_legacy_backup_restores() {
    let dir = tempfile::tempdir().unwrap();
    let db = Database::open(&dir.path().join("old.db")).unwrap();
    legacy(&db);
    db.set_setting(
        "ui.bookmarks",
        json!([{ "path":"/calendar?id=old-event","title":"原书签" }]),
    )
    .unwrap();
    let backup = dir.path().join("backup.db");
    db.create_backup(&backup).unwrap();
    db.seed_legacy_workspace().unwrap();
    assert_eq!(
        db.get_setting("ui.bookmarks").unwrap()[0]["path"],
        "/task-list?id=old-event"
    );
    let other = Database::open(&dir.path().join("restored.db")).unwrap();
    other.restore_from_backup(&backup).unwrap();
    other.seed_legacy_workspace().unwrap();
    assert_eq!(
        other
            .dispatch("official.task-list", "count", json!({"table":"tasks"}))
            .unwrap()["count"],
        1
    );
}

#[test]
fn pre_upgrade_sync_envelopes_replay_with_original_values_without_rewriting_history() {
    let dir = tempfile::tempdir().unwrap();
    let source = Database::open(&dir.path().join("source.db")).unwrap();
    legacy(&source);
    let original = source
        .pending_sync_changes()
        .unwrap()
        .into_iter()
        .find(|c| c.table_name == "calendar_tasks")
        .unwrap();
    let destination = Database::open(&dir.path().join("destination.db")).unwrap();
    destination.seed_legacy_workspace().unwrap();
    assert!(matches!(
        destination.apply_remote_change(&original).unwrap(),
        crate::core::sync::types::RemoteApplyOutcome::Applied
    ));
    let task = destination
        .dispatch(
            "official.task-list",
            "select",
            json!({"table":"tasks","where":{"id":"old-task"}}),
        )
        .unwrap();
    assert_eq!(task[0]["due_at"], original.payload["due_at"]);
    let stored: String = destination
        .lock()
        .unwrap()
        .query_row(
            "SELECT plugin_id FROM core_sync_changes WHERE operation_id=?1",
            [&original.operation_id],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(stored, "official.calendar");
}
