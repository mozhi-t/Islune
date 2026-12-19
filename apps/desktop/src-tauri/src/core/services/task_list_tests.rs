use super::*;
use serde_json::json;
use std::sync::Arc;

fn setup() -> (tempfile::TempDir, Arc<Database>, CoreServices) {
    let directory = tempfile::tempdir().unwrap();
    let db = Arc::new(Database::open(&directory.path().join("data.db")).unwrap());
    db.seed_official_plugins().unwrap();
    let services = CoreServices::new(directory.path().to_path_buf(), db.clone()).unwrap();
    (directory, db, services)
}
const PLUGIN: &str = "official.task-list";
fn save(s: &CoreServices, values: Value) -> Value {
    s.request(PLUGIN, "taskList.save", json!({"values":values}))
        .unwrap()
}

#[test]
fn task_dates_use_end_of_day_and_validate_dst_and_notification_dependencies() {
    let (_d, _db, s) = setup();
    let no_date = save(&s, json!({"title":"无日期"}));
    assert!(no_date["due_at"].is_null());
    assert_eq!(no_date["reminder_minutes"], -1);
    let date = save(
        &s,
        json!({"title":"一天的任务","due_date":"2026-11-05","timezone":"Asia/Shanghai"}),
    );
    assert_eq!(date["due_at"], "2026-11-05T15:59:00+00:00");
    assert!(date["due_time"].is_null());
    for values in [
        json!({"title":"无日期通知","notify_enabled":1,"reminder_offsets":[0]}),
        json!({"title":"无提醒选项","due_date":"2026-11-05","notify_enabled":1,"reminder_offsets":[]}),
        json!({"title":"时区跳时","due_date":"2026-03-08","due_time":"02:30","timezone":"America/New_York"}),
    ] {
        assert!(
            s.request(PLUGIN, "taskList.save", json!({"values":values}))
                .is_err()
        );
    }
}

#[test]
fn automatic_occurrences_are_unique_and_completion_undo_does_not_change_series() {
    let (_d, db, s) = setup();
    let today = chrono::Utc::now().format("%Y-%m-%d").to_string();
    let first=s.request(PLUGIN,"taskList.save",json!({"values":{"title":"每天","due_date":today,"timezone":"UTC"},"repeatRule":"FREQ=DAILY;COUNT=4"})).unwrap();
    assert_eq!(s.materialize_tasks().unwrap(), 3);
    assert_eq!(s.materialize_tasks().unwrap(), 0);
    let count = || {
        db.dispatch(PLUGIN, "count", json!({"table":"tasks"}))
            .unwrap()
    };
    let before = count();
    let done = s
        .request(
            PLUGIN,
            "taskList.complete",
            json!({"id":first["id"],"expectedVersion":first["version"],"completed":true}),
        )
        .unwrap();
    s.request(PLUGIN,"taskList.undo",json!({"id":first["id"],"kind":"complete","expectedVersion":done["version"],"previous":{"completed":0,"completed_at":null}})).unwrap();
    assert_eq!(before, count());
    assert_eq!(s.materialize_tasks().unwrap(), 0);
}

#[test]
fn deleting_an_occurrence_and_purging_after_thirty_days_never_regenerates_it() {
    let (_d, db, s) = setup();
    let first=s.request(PLUGIN,"taskList.save",json!({"values":{"title":"重复","due_date":chrono::Utc::now().format("%Y-%m-%d").to_string(),"timezone":"UTC"},"repeatRule":"FREQ=DAILY;COUNT=2"})).unwrap();
    s.materialize_tasks().unwrap();
    let removed = s
        .request(
            PLUGIN,
            "taskList.trash",
            json!({"id":first["id"],"expectedVersion":first["version"]}),
        )
        .unwrap();
    let deleted = chrono::DateTime::parse_from_rfc3339(removed["deleted_at"].as_str().unwrap())
        .unwrap()
        .with_timezone(&chrono::Utc);
    assert_eq!(
        db.purge_expired_records(
            deleted + chrono::Duration::days(30) - chrono::Duration::seconds(1)
        )
        .unwrap(),
        0
    );
    assert_eq!(
        db.purge_expired_records(deleted + chrono::Duration::days(30))
            .unwrap(),
        1
    );
    assert_eq!(
        db.purge_expired_records(deleted + chrono::Duration::days(31))
            .unwrap(),
        0
    );
    assert!(
        s.request(PLUGIN, "taskList.restore", json!({"id":first["id"]}))
            .is_err()
    );
    assert!(
        db.dispatch(
            PLUGIN,
            "restore",
            json!({"table":"tasks","where":{"id":first["id"]}})
        )
        .is_err()
    );
    assert_eq!(s.materialize_tasks().unwrap(), 0);
    let feed = s.request(PLUGIN, "taskList.list", json!({})).unwrap();
    assert_eq!(feed["tasks"].as_array().unwrap().len(), 1);
}

#[test]
fn stale_undo_and_failed_series_creation_leave_no_partial_writes() {
    let (_d, db, s) = setup();
    let row = save(&s, json!({"title":"初始"}));
    let done = s
        .request(
            PLUGIN,
            "taskList.complete",
            json!({"id":row["id"],"completed":true}),
        )
        .unwrap();
    s.request(
        PLUGIN,
        "taskList.save",
        json!({"id":row["id"],"expectedVersion":done["version"],"values":{"title":"新的内容"}}),
    )
    .unwrap();
    assert_eq!(s.request(PLUGIN,"taskList.undo",json!({"id":row["id"],"kind":"complete","expectedVersion":done["version"],"previous":{"completed":0,"completed_at":null}})).unwrap_err().code,"VERSION_CONFLICT");
    let before = db
        .dispatch(PLUGIN, "count", json!({"table":"tasks"}))
        .unwrap();
    assert!(
        s.request(
            PLUGIN,
            "taskList.save",
            json!({"values":{"title":"坏规则","due_date":"2026-11-05"},"repeatRule":"FREQ=HOURLY"})
        )
        .is_err()
    );
    assert_eq!(
        before,
        db.dispatch(PLUGIN, "count", json!({"table":"tasks"}))
            .unwrap()
    );
}

#[test]
fn multiple_reminders_are_deduplicated_and_permission_revocation_is_immediate() {
    let (_d, db, s) = setup();
    let now = chrono::Utc::now();
    let row = save(
        &s,
        json!({"title":"多个提醒","due_date":now.format("%Y-%m-%d").to_string(),"due_time":now.format("%H:%M").to_string(),"timezone":"UTC","notify_enabled":1,"reminder_offsets":[0,5,5]}),
    );
    let notices = s.due_notifications().unwrap();
    assert_eq!(notices.len(), 2);
    assert_eq!(notices[0]["persistentInApp"], true);
    assert!(s.due_notifications().unwrap().is_empty());
    for notice in notices {
        s.mark_notification_delivered(notice["id"].as_str().unwrap())
            .unwrap();
    }
    assert_eq!(
        s.request(PLUGIN, "notifications.list", json!({}))
            .unwrap()
            .as_array()
            .unwrap()
            .len(),
        2
    );
    s.request(
        PLUGIN,
        "taskList.save",
        json!({"id":row["id"],"values":{"reminder_offsets":[10]}}),
    )
    .unwrap();
    db.set_plugin_permissions(PLUGIN, &["storage.own".into()])
        .unwrap();
    assert!(s.due_notifications().unwrap().is_empty());
}

#[test]
fn stop_series_keeps_current_and_overridden_occurrences() {
    let (_d, _db, s) = setup();
    let row=s.request(PLUGIN,"taskList.save",json!({"values":{"title":"重复","due_date":chrono::Utc::now().format("%Y-%m-%d").to_string(),"timezone":"UTC"},"repeatRule":"FREQ=DAILY;COUNT=4"})).unwrap();
    s.materialize_tasks().unwrap();
    let feed = s.request(PLUGIN, "taskList.list", json!({})).unwrap();
    let next = feed["tasks"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["id"] != row["id"])
        .unwrap();
    s.request(
        PLUGIN,
        "taskList.save",
        json!({"id":next["id"],"values":{"title":"单独修改"}}),
    )
    .unwrap();
    s.request(
        PLUGIN,
        "taskList.stopSeries",
        json!({"id":row["series_id"],"after":row["occurrence_at"]}),
    )
    .unwrap();
    let feed = s.request(PLUGIN, "taskList.list", json!({})).unwrap();
    let active = feed["tasks"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|r| r["deleted_at"].is_null())
        .count();
    assert_eq!(active, 2);
}

#[test]
fn category_deletion_is_atomic_and_updates_series_templates() {
    let (_d, db, s) = setup();
    let category = db
        .dispatch(
            PLUGIN,
            "insert",
            json!({"table":"categories","values":{"name":"工作"}}),
        )
        .unwrap();
    let row = save(&s, json!({"title":"任务","project_id":category["id"]}));
    s.request(
        PLUGIN,
        "taskList.deleteCategory",
        json!({"id":category["id"]}),
    )
    .unwrap();
    let feed = s.request(PLUGIN, "taskList.list", json!({})).unwrap();
    assert!(feed["categories"].as_array().unwrap().is_empty());
    assert!(
        feed["tasks"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["id"] == row["id"])
            .unwrap()["project_id"]
            .is_null()
    );
}

#[test]
fn completed_limit_can_trash_or_purge_oldest_without_touching_active_tasks() {
    let (_directory, db, services) = setup();
    let old = save(&services, json!({"title":"先完成"}));
    let new = save(&services, json!({"title":"后完成"}));
    let active = save(&services, json!({"title":"待办"}));
    for (task, timestamp) in [(&old, "2026-01-01T00:00:00Z"), (&new, "2026-01-02T00:00:00Z")] {
        db.dispatch(PLUGIN, "update", json!({
            "table":"tasks","where":{"id":task["id"]},"values":{"completed":1,"completed_at":timestamp}
        })).unwrap();
    }
    let at = chrono::Utc::now();
    let set = |key: &str, value| {
        db.dispatch(PLUGIN, "settings.set", json!({"key":key,"value":value}))
            .unwrap()
    };
    set("completedLimit", json!(1));
    assert_eq!(services.cleanup_completed_tasks(at).unwrap(),0);
    set("completedCleanup", json!(true));
    set("completedLimit", json!(2));
    assert_eq!(services.cleanup_completed_tasks(at).unwrap(),0);
    set("completedLimit", json!(1));
    assert_eq!(services.cleanup_completed_tasks(at).unwrap(),1);
    let list = || services.request(PLUGIN,"taskList.list",json!({})).unwrap();
    let feed = list();
    let tasks = feed["tasks"].as_array().unwrap();
    assert!(tasks.iter().any(|row| row["id"] == old["id"] && row["deleted_at"].is_string()));
    assert!(tasks.iter().any(|row| row["id"] == active["id"] && row["deleted_at"].is_null()));

    services.request(PLUGIN,"taskList.restore",json!({"id":old["id"]})).unwrap();
    set("completedOverflow",json!("purge"));
    assert_eq!(services.cleanup_completed_tasks(at).unwrap(),1);
    let feed = list();
    let tasks = feed["tasks"].as_array().unwrap();
    assert!(tasks.iter().any(|row| row["id"] == old["id"] && row["deleted_at"].is_null()));
    assert!(!tasks.iter().any(|row| row["id"] == new["id"]));
}
