use super::*;
use serde_json::json;
use std::sync::Arc;

fn workspace() -> (tempfile::TempDir, Arc<Database>, CoreServices) {
    let directory = tempfile::tempdir().unwrap();
    let db = Arc::new(Database::open(&directory.path().join("user_data/workspace.db")).unwrap());
    db.seed_official_plugins().unwrap();
    let services = CoreServices::new(directory.path().to_path_buf(), db.clone()).unwrap();
    (directory, db, services)
}

#[test]
fn attachment_content_deduplicates_and_owner_permissions_hold() {
    let (directory, db, services) = workspace();
    let one = services
        .import_attachment_bytes("official.notes", "hello.txt", b"private document")
        .unwrap();
    let two = services
        .import_attachment_bytes("official.fragments", "same.txt", b"private document")
        .unwrap();
    assert_ne!(one["id"], two["id"]);
    assert_eq!(one["sha256"], two["sha256"]);
    let paths: i64 = db
        .connection
        .lock()
        .unwrap()
        .query_row(
            "SELECT count(DISTINCT path) FROM core_attachments",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(paths, 1);
    assert!(
        services
            .read_attachment("official.fragments", one["id"].as_str().unwrap())
            .is_err()
    );
    let read = services
        .read_attachment("official.notes", one["id"].as_str().unwrap())
        .unwrap();
    assert!(
        read["dataUrl"]
            .as_str()
            .unwrap()
            .starts_with("data:application/octet-stream;base64,")
    );
    let hash = one["sha256"].as_str().unwrap();
    std::fs::write(
        directory
            .path()
            .join("attachments")
            .join(&hash[..2])
            .join(hash),
        b"tampered",
    )
    .unwrap();
    assert_eq!(
        services
            .read_attachment("official.notes", one["id"].as_str().unwrap())
            .unwrap_err()
            .code,
        "ATTACHMENT_INTEGRITY_ERROR"
    );
}

#[test]
fn note_attachments_use_the_document_directory_and_detected_extension() {
    let (directory, db, services) = workspace();
    let note_id = uuid::Uuid::new_v4().to_string();
    let other_note = uuid::Uuid::new_v4().to_string();
    let png = b"\x89PNG\r\n\x1a\nexample";
    let jpeg = b"\xff\xd8\xffexample";
    let pasted = services
        .request(
            "official.notes",
            "attachments.create",
            json!({"resourceId":note_id,"name":"wrong.jpg","dataUrl":"data:image/png;base64,iVBORw0KGgpleGFtcGxl"}),
        )
        .unwrap();
    let imported = services
        .import_resource_attachment_bytes("official.notes", &note_id, "test.jpeg", jpeg)
        .unwrap();
    let copied = services
        .import_resource_attachment_bytes("official.notes", &other_note, "test.png", png)
        .unwrap();
    let root = directory.path().join("attachments");
    let note_dir = root.join(format!("resource-{note_id}"));
    let other_dir = root.join(format!("resource-{other_note}"));
    let path = |attachment: &Value| {
        let relative: String = db
            .connection
            .lock()
            .unwrap()
            .query_row(
                "SELECT path FROM core_attachments WHERE id=?1",
                [attachment["id"].as_str().unwrap()],
                |row| row.get(0),
            )
            .unwrap();
        root.join(relative)
    };
    let png_file = path(&pasted);
    let jpeg_file = path(&imported);
    assert_eq!(png_file.parent(), Some(note_dir.as_path()));
    assert_eq!(jpeg_file.parent(), Some(note_dir.as_path()));
    assert_eq!(path(&copied).parent(), Some(other_dir.as_path()));
    assert_eq!(png_file.extension().unwrap(), "png");
    assert_eq!(jpeg_file.extension().unwrap(), "jpg");
    assert_eq!(std::fs::read(&png_file).unwrap(), png);
    assert_eq!(std::fs::read(&jpeg_file).unwrap(), jpeg);
    assert_eq!(
        services
            .read_attachment("official.notes", imported["id"].as_str().unwrap())
            .unwrap()["mimeType"],
        "image/jpeg"
    );
}

#[test]
fn resource_writes_check_exports_grants_and_roll_back_links_with_data() {
    let (_directory, db, _) = workspace();
    let a = "org.example.catalog";
    let b = "org.example.collection";
    let schema = json!({"schemaVersion":1,"tables":[{"name":"items","columns":[
        {"name":"title","type":"TEXT"},{"name":"entries","type":"JSON","default":[]},
        {"name":"hidden","type":"JSON","default":[]}
    ]}]});
    for (id, namespace) in [(a, "catalog"), (b, "collection")] {
        db.register_plugin(&json!({"id":id,"name":namespace,"dbNamespace":namespace,
            "version":"1.0.0","permissions":["storage.own","resources.write"],"contributes":{"resources":[
                {"type":"list","table":"items","actions":["read","create","append"],"appendFields":["entries"]}
            ]}}), &schema).unwrap();
    }
    db.dispatch(
        a,
        "insert",
        json!({"table":"items","values":{"id":"one","title":"Source"}}),
    )
    .unwrap();
    let run = |ops: Value| db.dispatch(a, "transaction", json!({"operations":ops}));
    let links = || {
        db.connection
            .lock()
            .unwrap()
            .query_row("SELECT COUNT(*) FROM core_resource_links", [], |row| {
                row.get::<_, i64>(0)
            })
            .unwrap()
    };
    let read = || db.dispatch(b, "select", json!({"table":"items"})).unwrap();
    let create = json!({"operation":"createResource","provider":b,"resource":"list","values":{"id":"two","title":"List"},"linkFrom":{"resource":"list","id":"one"}});
    let mut append = json!({"operation":"appendResource","provider":b,"resource":"list","id":"two","field":"entries","value":{"name":"Leaf"},"expectedVersion":1});
    let update = json!({"operation":"update","table":"items","id":"one","values":{"title":"Done"},"expectedVersion":1});
    let mut missing = create.clone();
    missing["linkFrom"]["id"] = json!("absent");
    assert!(run(json!([missing])).is_err());
    let mut bad = append.clone();
    bad["field"] = json!("hidden");
    assert!(run(json!([create, update, bad])).is_err());
    assert_eq!(links(), 0);
    assert_eq!(read(), json!([]));
    assert_eq!(db.pending_sync_changes().unwrap().len(), 1);
    assert_eq!(
        run(json!([create, append, update])).unwrap()[1]["version"],
        2
    );
    assert_eq!(links(), 1);
    assert_eq!(read()[0]["entries"], json!([{"name":"Leaf"}]));
    assert!(run(json!([append])).is_err());
    append["expectedVersion"] = json!(2);
    assert!(run(json!([append, update])).is_err());
    assert_eq!(read()[0]["version"], 2);
    db.set_plugin_permissions(a, &["storage.own".into()])
        .unwrap();
    assert!(run(json!([append])).is_err());
    assert_eq!(read()[0]["version"], 2);
}

#[test]
fn reminder_queue_persists_and_does_not_duplicate_after_delivery() {
    let (_directory, db, services) = workspace();
    let start = (chrono::Utc::now() - chrono::Duration::seconds(5)).to_rfc3339();
    db.dispatch("official.task-list","insert",json!({"table":"events","values":{"id":"event","title":"测试会议","start_at":start,"end_at":start,"reminder_minutes":0}})).unwrap();
    let due = services.due_notifications().unwrap();
    assert_eq!(due.len(), 1);
    assert_eq!(due[0]["title"], "日程即将开始");
    services
        .mark_notification_delivered(due[0]["id"].as_str().unwrap())
        .unwrap();
    assert!(services.due_notifications().unwrap().is_empty());
    assert_eq!(
        services
            .request("official.task-list", "notifications.list", json!({}))
            .unwrap()
            .as_array()
            .unwrap()
            .len(),
        1
    );
    services
        .request("official.task-list", "notifications.readAll", json!({}))
        .unwrap();
    assert!(
        services
            .request(
                "official.task-list",
                "notifications.list",
                json!({"unreadOnly":true})
            )
            .unwrap()
            .as_array()
            .unwrap()
            .is_empty()
    );
}

fn register_worker(db: &Database) {
    db.register_plugin(&json!({"id":"com.example.worker","name":"Worker","version":"1.0.0","apiVersion":"1.x","dbNamespace":"worker","permissions":["storage.own","scheduler.own","notifications.send","events.publish","events.subscribe"]}),&json!({"schemaVersion":1,"tables":[{"name":"state","columns":[{"name":"value","type":"TEXT","default":""}]}]})).unwrap();
}

#[test]
fn plugin_schedule_notification_and_event_queues_are_real_and_permission_checked() {
    let (_directory, db, services) = workspace();
    register_worker(&db);
    let at = (chrono::Utc::now() - chrono::Duration::seconds(1)).to_rfc3339();
    services.request("com.example.worker","scheduler.schedule",json!({"id":"focus-complete","at":at,"entrypoint":"complete","payload":{"session":"one"}})).unwrap();
    let jobs = services.due_plugin_jobs().unwrap();
    assert_eq!(jobs.len(), 1);
    assert_eq!(jobs[0]["entrypoint"], "complete");
    assert_eq!(jobs[0]["payload"]["session"], "one");
    assert!(services.due_plugin_jobs().unwrap().is_empty());
    services
        .mark_plugin_job(jobs[0]["id"].as_str().unwrap(), true)
        .unwrap();
    services
        .request(
            "com.example.worker",
            "notifications.send",
            json!({"title":"专注完成","body":"休息片刻"}),
        )
        .unwrap();
    let notifications = services.due_notifications().unwrap();
    assert_eq!(notifications.len(), 1);
    assert_eq!(notifications[0]["title"], "专注完成");
    services
        .request(
            "com.example.worker",
            "events.subscribe",
            json!({"topic":"focus.completed","entrypoint":"on_event"}),
        )
        .unwrap();
    services
        .request(
            "com.example.worker",
            "events.publish",
            json!({"topic":"focus.completed","data":{"duration":25}}),
        )
        .unwrap();
    db.set_plugin_permissions(
        "com.example.worker",
        &[
            "storage.own".into(),
            "scheduler.own".into(),
            "notifications.send".into(),
            "events.publish".into(),
        ],
    )
    .unwrap();
    assert!(services.due_plugin_jobs().unwrap().is_empty());
    db.set_plugin_permissions(
        "com.example.worker",
        &[
            "storage.own".into(),
            "scheduler.own".into(),
            "notifications.send".into(),
            "events.publish".into(),
            "events.subscribe".into(),
        ],
    )
    .unwrap();
    let events = services.due_plugin_jobs().unwrap();
    assert_eq!(events.len(), 1);
    assert_eq!(events[0]["kind"], "event");
    assert_eq!(events[0]["payload"]["data"]["duration"], 25);
}

#[test]
fn explicit_calendar_reminders_do_not_duplicate_or_fire_after_completion() {
    let (_directory, db, services) = workspace();
    let time = (chrono::Utc::now() - chrono::Duration::seconds(2)).to_rfc3339();
    db.dispatch("official.task-list","insert",json!({"table":"events","values":{"id":"e","title":"一次提醒","start_at":time,"end_at":time,"reminder_minutes":0}})).unwrap();
    db.dispatch("official.task-list","insert",json!({"table":"reminders","values":{"id":"r","resource_type":"events","resource_id":"e","remind_at":time,"minutes_before":0}})).unwrap();
    let due = services.due_notifications().unwrap();
    assert_eq!(due.len(), 1);
    assert_eq!(due[0]["resourceRef"]["resourceType"], "events");
    assert_eq!(due[0]["resourceRef"]["resourceId"], "e");
    db.dispatch("official.task-list","insert",json!({"table":"events","values":{"id":"off","title":"不提醒","start_at":time,"end_at":time,"reminder_minutes":-1}})).unwrap();
    assert!(services.due_notifications().unwrap().is_empty());
}

#[test]
fn completion_does_not_generate_or_delete_other_occurrences() {
    let (_directory, db, services) = workspace();
    let row=services.request("official.task-list","taskList.save",json!({"values":{"title":"每天一次","due_date":chrono::Utc::now().format("%Y-%m-%d").to_string()},"repeatRule":"FREQ=DAILY;COUNT=2"})).unwrap();
    services.materialize_tasks().unwrap();
    let before = db
        .dispatch("official.task-list", "count", json!({"table":"tasks"}))
        .unwrap();
    let done = services
        .request(
            "official.task-list",
            "taskList.complete",
            json!({"id":row["id"],"completed":true,"expectedVersion":row["version"]}),
        )
        .unwrap();
    assert_eq!(done["completed"], 1);
    let after = db
        .dispatch("official.task-list", "count", json!({"table":"tasks"}))
        .unwrap();
    assert_eq!(before, after);
    services.request("official.task-list","taskList.undo",json!({"id":row["id"],"kind":"complete","expectedVersion":done["version"],"previous":{"completed":0,"completed_at":null}})).unwrap();
    assert_eq!(
        before,
        db.dispatch("official.task-list", "count", json!({"table":"tasks"}))
            .unwrap()
    );
}

#[test]
fn recurring_task_completion_excludes_current_occurrence_and_honors_end_dates() {
    let (_directory, db, services) = workspace();
    for (id, recurrence) in [
        ("single", json!({"rrule":"FREQ=DAILY;COUNT=1"})),
        (
            "until",
            json!({"rrule":"FREQ=DAILY;UNTIL=20261024T010000Z"}),
        ),
        (
            "excluded",
            json!({"rrule":"FREQ=DAILY;COUNT=2","exceptions":["2026-10-25T01:00:00Z"]}),
        ),
    ] {
        db.dispatch("official.task-list", "insert", json!({"table":"tasks","values":{"id":id,"title":"最后一次","due_at":"2026-10-24T01:00:00Z","recurrence":recurrence}})).unwrap();
        let result = services
            .request(
                "official.task-list",
                "calendar.complete",
                json!({"id":id,"completed":true}),
            )
            .unwrap();
        assert!(
            result["nextTask"].is_null(),
            "{id} must not create another occurrence"
        );
        assert_eq!(result["task"]["completed"], 1);
    }
}

#[test]
fn scheduling_task_reuses_event_and_moves_reminders_in_one_transaction() {
    let (_directory, db, services) = workspace();
    db.dispatch("official.task-list", "insert", json!({"table":"tasks","values":{"id":"schedule","title":"准备材料","description":"保持任务原文","reminder_minutes":10}})).unwrap();
    db.dispatch("official.task-list", "insert", json!({"table":"reminders","values":{"id":"schedule-reminder","resource_type":"tasks","resource_id":"schedule","minutes_before":10,"remind_at":"2026-10-24T08:50:00Z"}})).unwrap();
    let payload = json!({"taskId":"schedule","startAt":"2026-10-25T09:00:00+08:00","endAt":"2026-10-25T10:00:00+08:00","timezone":"Asia/Shanghai"});
    let first = services
        .request("official.task-list", "calendar.schedule", payload.clone())
        .unwrap();
    assert_eq!(first["event"]["title"], "准备材料");
    assert_eq!(first["event"]["reminder_minutes"], -1);
    assert_eq!(first["task"]["event_id"], first["event"]["id"]);
    assert_eq!(first["task"]["due_at"], "2026-10-25T01:00:00+00:00");
    let reminders = db
        .dispatch("official.task-list", "select", json!({"table":"reminders"}))
        .unwrap();
    assert_eq!(reminders[0]["remind_at"], "2026-10-25T00:50:00+00:00");
    let second = services
        .request("official.task-list", "calendar.schedule", payload)
        .unwrap();
    assert_eq!(first["event"]["id"], second["event"]["id"]);
    let events = db
        .dispatch("official.task-list", "select", json!({"table":"events"}))
        .unwrap();
    assert_eq!(events.as_array().unwrap().len(), 1);
    let change_tables: Vec<String> = db
        .connection
        .lock()
        .unwrap()
        .prepare(
            "SELECT DISTINCT table_name FROM core_sync_changes WHERE plugin_id='official.task-list'",
        )
        .unwrap()
        .query_map([], |row| row.get(0))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    assert!(change_tables.iter().any(|table| table.ends_with("events")));
    assert!(change_tables.iter().any(|table| table.ends_with("tasks")));
    assert!(
        change_tables
            .iter()
            .any(|table| table.ends_with("reminders"))
    );
}

#[test]
fn scheduling_failure_rolls_back_event_task_and_sync_log() {
    let (_directory, db, services) = workspace();
    db.dispatch(
        "official.task-list",
        "insert",
        json!({"table":"tasks","values":{"id":"rollback","title":"不能半成功"}}),
    )
    .unwrap();
    let before: i64 = db
        .connection
        .lock()
        .unwrap()
        .query_row("SELECT count(*) FROM core_sync_changes", [], |row| {
            row.get(0)
        })
        .unwrap();
    db.connection.lock().unwrap().execute_batch("CREATE TRIGGER fail_schedule BEFORE UPDATE OF event_id ON task_list_tasks BEGIN SELECT RAISE(ABORT,'simulated task failure'); END;").unwrap();
    assert!(services.request("official.task-list", "calendar.schedule", json!({"taskId":"rollback","startAt":"2026-10-25T01:00:00Z","endAt":"2026-10-25T02:00:00Z","timezone":"Asia/Shanghai"})).is_err());
    let events = db
        .dispatch("official.task-list", "select", json!({"table":"events"}))
        .unwrap();
    assert!(events.as_array().unwrap().is_empty());
    let tasks = db
        .dispatch("official.task-list", "select", json!({"table":"tasks"}))
        .unwrap();
    assert!(tasks[0]["event_id"].is_null());
    let after: i64 = db
        .connection
        .lock()
        .unwrap()
        .query_row("SELECT count(*) FROM core_sync_changes", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(before, after);
}

#[test]
fn scheduling_rejects_invalid_owner_dates_deleted_tasks_and_revoked_permissions() {
    let (_directory, db, services) = workspace();
    db.dispatch(
        "official.task-list",
        "insert",
        json!({"table":"tasks","values":{"id":"guarded","title":"受控安排"}}),
    )
    .unwrap();
    let payload = json!({"taskId":"guarded","startAt":"2026-10-25T01:00:00Z","endAt":"2026-10-25T02:00:00Z","timezone":"Asia/Shanghai"});
    assert!(
        services
            .request("official.notes", "calendar.schedule", payload.clone())
            .is_err()
    );
    for (field, value) in [
        ("timezone", "Unknown/Timezone"),
        ("startAt", "2026-10-25"),
        ("endAt", "2026-10-25T00:00:00Z"),
    ] {
        let mut invalid = payload.clone();
        invalid[field] = json!(value);
        assert!(
            services
                .request("official.task-list", "calendar.schedule", invalid)
                .is_err()
        );
    }
    db.dispatch(
        "official.task-list",
        "delete",
        json!({"table":"tasks","where":{"id":"guarded"}}),
    )
    .unwrap();
    assert!(
        services
            .request("official.task-list", "calendar.schedule", payload.clone())
            .is_err()
    );
    db.dispatch(
        "official.task-list",
        "restore",
        json!({"table":"tasks","where":{"id":"guarded"}}),
    )
    .unwrap();
    db.set_plugin_permissions("official.task-list", &[])
        .unwrap();
    assert!(
        services
            .request("official.task-list", "calendar.schedule", payload)
            .is_err()
    );
    let count: i64 = db
        .connection
        .lock()
        .unwrap()
        .query_row("SELECT count(*) FROM task_list_events", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(count, 0);
}

#[test]
fn notification_history_migrates_expires_orders_and_survives_restart() {
    use chrono::{Duration, Utc};
    let (directory, db, services) = workspace();
    for (id, days) in [("expired", 16), ("old", 14)] {
        db.connection.lock().unwrap().execute(
            "INSERT INTO core_notifications(id,plugin_id,title,body,created_at) VALUES(?1,'official.notes','old','note',?2)",
            rusqlite::params![id,(Utc::now()-Duration::days(days)).to_rfc3339()]
        ).unwrap();
    }
    for notice in [
        json!({"id":"low","title":"saved","priority":1}),
        json!({"id":"downloading","type":1,"title":"download"}),
        json!({"id":"high","action":"sync","priority":9,"title":"sync"}),
        json!({"id":"temp","temporary":true,"title":"temp"}),
    ] {
        services.save_notification(&notice).unwrap();
    }
    let items = services.list_notifications(false).unwrap();
    assert_eq!(items.as_array().unwrap().len(), 4);
    assert_eq!(items[0]["priority"], 0);
    assert_eq!(items[1]["type"], 2);
    assert_eq!(items[2]["source"], "official.notes");
    assert_eq!(items[3]["source"], "Islune");
    assert!(
        items
            .as_array()
            .unwrap()
            .iter()
            .all(|item| item.get("deviceId").is_none())
    );
    let path = directory.path().join("local/notifications.json");
    let mut legacy = items.clone();
    legacy[0]["deviceId"] = json!("old-device");
    std::fs::write(&path, legacy.to_string()).unwrap();
    assert_eq!(services.unread_count().unwrap(), 4);
    assert!(!std::fs::read_to_string(path).unwrap().contains("deviceId"));
    services.mark_notification_read(Some("old")).unwrap();
    services.delete_notification("low").unwrap();
    let reopened = CoreServices::new(directory.path().to_path_buf(), db).unwrap();
    assert_eq!(reopened.unread_count().unwrap(), 2);
    assert_eq!(reopened.list_notifications(false).unwrap()[0]["id"], "high");
    reopened.mark_notification_read(None).unwrap();
    assert_eq!(reopened.unread_count().unwrap(), 0);
    assert_eq!(
        reopened
            .list_notifications(false)
            .unwrap()
            .as_array()
            .unwrap()
            .len(),
        3
    );
}

#[test]
fn temporary_plugin_notifications_skip_history_and_retries_preserve_read_state() {
    let (_directory, db, services) = workspace();
    register_worker(&db);
    for temporary in [true, false] {
        services
            .request(
                "com.example.worker",
                "notifications.send",
                json!({"title":"message","priority":8,"temporary":temporary}),
            )
            .unwrap();
    }
    let notices = services.due_notifications().unwrap();
    assert_eq!(notices.len(), 2);
    let items = services.list_notifications(false).unwrap();
    assert_eq!(items.as_array().unwrap().len(), 1);
    assert_eq!(items[0]["source"], "com.example.worker");
    assert_eq!(items[0]["priority"], 8);
    services.mark_notification_read(None).unwrap();
    services
        .mark_notification_failed(items[0]["id"].as_str().unwrap())
        .unwrap();
    assert_eq!(services.due_notifications().unwrap().len(), 1);
    assert_eq!(services.unread_count().unwrap(), 0);
}

#[test]
fn notification_batch_delete_preserves_other_and_new_entries() {
    let (_directory, _db, services) = workspace();
    for id in ["a", "b", "read", "new"] {
        services
            .save_notification(&json!({"id":id,"title":id}))
            .unwrap();
    }
    services.mark_notification_read(Some("read")).unwrap();
    let ids = ["a".to_string(), "b".to_string()].into_iter().collect();
    assert_eq!(services.delete_notifications(&ids).unwrap()["deleted"], 2);
    assert_eq!(services.list_notifications(true).unwrap()[0]["id"], "new");
    assert_eq!(services.unread_count().unwrap(), 1);
    assert_eq!(
        services
            .list_notifications(false)
            .unwrap()
            .as_array()
            .unwrap()
            .len(),
        2
    );
}

#[test]
fn notification_history_migrates_sealed_files_to_plain_json_and_rejects_damage() {
    use crate::core::{sync::encryption, vault::VaultKey};
    use base64::{Engine, engine::general_purpose::STANDARD};
    let directory = tempfile::tempdir().unwrap();
    let key = Arc::new(
        VaultKey::new(uuid::Uuid::new_v4().to_string(), encryption::random_key()).unwrap(),
    );
    let path = directory
        .path()
        .join("local")
        .join(&key.id)
        .join("notifications.json");
    let db = Arc::new(
        Database::initialize_keyed(
            &directory.path().join("user_data/workspace.db"),
            key.clone(),
        )
        .unwrap(),
    );
    let s = CoreServices::new(directory.path().to_path_buf(), db).unwrap();
    s.save_notification(&json!({"id":"one","title":"plain text"}))
        .unwrap();
    let raw = fs::read(&path).unwrap();
    assert_eq!(
        serde_json::from_slice::<Value>(&raw).unwrap()[0]["title"],
        "plain text"
    );
    let sealed = encryption::seal(&key.staging, &raw, b"islune/local-notifications/v1").unwrap();
    fs::write(
        &path,
        json!({"version":1,"sealed":STANDARD.encode(sealed)}).to_string(),
    )
    .unwrap();
    assert_eq!(
        s.list_notifications(false).unwrap()[0]["title"],
        "plain text"
    );
    assert_eq!(
        serde_json::from_slice::<Value>(&fs::read(&path).unwrap()).unwrap()[0]["title"],
        "plain text"
    );
    fs::write(&path, b"{}").unwrap();
    assert!(s.save_notification(&json!({"id":"two"})).is_err());
    assert_eq!(fs::read_to_string(&path).unwrap(), "{}");
}

#[test]
fn dashboard_images_are_not_owned_by_plugins() {
    let (_dir, _db, services) = workspace();
    assert!(services.import_dashboard_image(b"not an image").is_err());
    let image = services.import_dashboard_image(b"RIFF0000WEBP").unwrap();
    let id = image["id"].as_str().unwrap();
    assert!(services.read_attachment("official.notes", id).is_err());
    assert!(services.read_attachment("core.dashboard", id).is_err());
    assert_eq!(
        services.read_dashboard_image(id).unwrap()["mimeType"],
        "image/webp"
    );
}

#[test]
fn dashboard_photos_reclaim_only_unreferenced_owned_files_after_save() {
    let (dir, db, services) = workspace();
    let legacy = services.import_dashboard_image(b"RIFF0000WEBP").unwrap();
    let single = services.import_dashboard_image(b"RIFF1111WEBP").unwrap();
    let shared = services.import_dashboard_image(b"RIFF2222WEBP").unwrap();
    let plugin = services
        .import_attachment_bytes("official.notes", "shared.webp", b"RIFF2222WEBP")
        .unwrap();
    let file = |image: &Value| {
        let hash = image["sha256"].as_str().unwrap();
        dir.path().join("attachments").join(&hash[..2]).join(hash)
    };
    let photo =
        |settings: Value| json!({"pluginId":"system","widgetId":"photo","settings":settings});
    let copy = photo(json!({"images":[legacy, single, shared]}));
    let save = |board: Value, ids| {
        db.write_dashboard("default", json!({"board":board}), Some(dir.path()), ids)
            .unwrap()
    };
    save(json!([photo(legacy.clone()), copy]), vec![]);
    save(
        json!([copy]),
        vec![legacy["id"].as_str().unwrap().to_owned()],
    );
    assert!(file(&legacy).exists());
    assert!(
        db.write_dashboard("default", Value::Null, Some(dir.path()), vec![])
            .is_err()
    );
    assert!(file(&single).exists());
    save(json!([photo(json!({"images":[shared]}))]), vec![]);
    assert!(!file(&single).exists());
    assert!(!file(&legacy).exists());
    let transient = services.import_dashboard_image(b"RIFF3333WEBP").unwrap();
    save(
        json!([]),
        vec![
            transient["id"].as_str().unwrap().to_owned(),
            plugin["id"].as_str().unwrap().to_owned(),
        ],
    );
    assert!(!file(&transient).exists());
    assert!(
        services
            .read_dashboard_image(shared["id"].as_str().unwrap())
            .is_err()
    );
    assert!(file(&plugin).exists());
    assert!(
        services
            .read_attachment("official.notes", plugin["id"].as_str().unwrap())
            .is_ok()
    );
}

#[test]
fn third_party_notifications_follow_current_records_and_grants() {
    let dir = tempfile::tempdir().unwrap();
    let db = Arc::new(Database::open(&dir.path().join("db")).unwrap());
    let services = CoreServices::new(dir.path().to_path_buf(), db.clone()).unwrap();
    let id = "org.example.library";
    let manifest = json!({"id":id,"name":"Library","dbNamespace":"library","version":"1.0.0","permissions":["storage.own","notifications.send"]});
    let schema = json!({"schemaVersion":1,"tables":[{"name":"loans","columns":[
        {"name":"book","type":"TEXT"},{"name":"due","type":"TEXT"},{"name":"returned","type":"INTEGER"},{"name":"lead","type":"INTEGER"}],
        "notification":{"at":"due","title":"Return","body":"book","filter":{"returned":[0]},"advance":"lead","unitMinutes":60}}]});
    db.register_plugin(&manifest, &schema).unwrap();
    let due = (chrono::Utc::now() + chrono::Duration::minutes(30)).to_rfc3339();
    for i in 0..2 {
        db.dispatch(id,"insert",json!({"table":"loans","values":{"id":i.to_string(),"book":"Novel","due":due,"returned":i,"lead":1}})).unwrap();
    }
    db.register_plugin_with_grants(&manifest, &schema, &["storage.own".into()], None)
        .unwrap();
    assert!(services.due_notifications().unwrap().is_empty());
    db.register_plugin_with_grants(
        &manifest,
        &schema,
        &["storage.own".into(), "notifications.send".into()],
        None,
    )
    .unwrap();
    let jobs = services.due_notifications().unwrap();
    assert_eq!(jobs.len(), 1);
    assert_eq!(jobs[0]["body"], "Novel");
    assert_eq!(jobs[0]["resourceRef"]["resourceId"], "0");
    assert!(services.due_notifications().unwrap().is_empty());
}
