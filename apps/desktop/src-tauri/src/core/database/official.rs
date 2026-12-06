use serde_json::{Value, json};

use crate::core::plugin::official::IDENTITIES;

fn columns(fields: &[(&str, &str, Value)]) -> Vec<Value> {
    fields
        .iter()
        .map(|(name, kind, default)| {
            let mut column = json!({"name":name,"type":kind});
            if !default.is_null() {
                column["default"] = default.clone();
                column["notNull"] = json!(true);
            }
            column
        })
        .collect()
}

fn table(name: &str, fields: &[(&str, &str, Value)]) -> Value {
    json!({"name":name,"columns":columns(fields)})
}

fn text(name: &'static str) -> (&'static str, &'static str, Value) {
    (name, "TEXT", json!(""))
}
fn optional(name: &'static str) -> (&'static str, &'static str, Value) {
    (name, "TEXT", Value::Null)
}
fn integer(name: &'static str, value: i64) -> (&'static str, &'static str, Value) {
    (name, "INTEGER", json!(value))
}
fn array(name: &'static str) -> (&'static str, &'static str, Value) {
    (name, "JSON", json!([]))
}
fn object(name: &'static str) -> (&'static str, &'static str, Value) {
    (name, "JSON", json!({}))
}

/// Schemas from before signed plugin packages, used to upgrade and restore older vaults.
pub fn official_schemas() -> Vec<(String, Value)> {
    vec![
        (
            "official.notes".into(),
            json!({"schemaVersion":6,"tables":[
                table("documents",&[text("title"),object("content"),text("plain_text"),optional("import_markdown"),optional("folder_id"),array("tags"),integer("favorite",0),integer("archived",0),optional("last_opened_at"),integer("locked",0),integer("sort_order",0),optional("purged_at"),optional("trash_expires_at")]),
                table("folders",&[text("name"),optional("parent_id"),integer("sort_order",0)]),
                table("block_revisions",&[text("document_id"),text("block_id"),integer("revision",1),object("snapshot"),text("operation")]),
                table("tags",&[text("name"),text("color")]),
                table("revisions",&[text("document_id"),text("title"),object("content"),text("plain_text"),integer("document_version",1),("result_content","JSON",Value::Null),text("operation"),optional("source_revision_id"),object("summary")]),
                table("document_tags",&[text("document_id"),text("tag_id")]),
                table("links",&[text("source_id"),text("target_plugin_id"),text("target_type"),text("target_id")])
            ]}),
        ),
        (
            "official.task-list".into(),
            json!({"schemaVersion":3,"tables":[
                table("events",&[text("title"),text("description"),text("start_at"),text("end_at"),integer("all_day",0),("timezone","TEXT",json!("Asia/Shanghai")),text("location"),object("recurrence"),text("color"),integer("reminder_minutes",15),("status","TEXT",json!("confirmed")),optional("category_id")]),
                table("tasks",&[text("title"),text("description"),optional("due_at"),integer("completed",0),integer("priority",0),optional("event_id"),optional("parent_id"),optional("project_id"),integer("reminder_minutes",15),array("tags"),object("recurrence"),optional("completed_at"),optional("due_date"),optional("due_time"),("timezone","TEXT",json!("Asia/Shanghai")),integer("pinned",0),integer("notify_enabled",0),array("reminder_offsets"),optional("series_id"),optional("occurrence_at"),integer("overridden",0),optional("purged_at"),optional("trash_expires_at"),optional("completed_cleanup_at"),object("legacy_event")]),
                table("series",&[object("template"),object("recurrence"),text("anchor"),("timezone","TEXT",json!("Asia/Shanghai")),integer("enabled",1),optional("generated_until")]),
                table("subtasks",&[text("task_id"),text("title"),integer("completed",0),integer("sort_order",0)]),
                table("categories",&[text("name"),text("color"),text("description")]),
                table("reminders",&[text("resource_type"),text("resource_id"),text("remind_at"),integer("minutes_before",15),("status","TEXT",json!("pending"))]),
                table("recurrence",&[text("resource_type"),text("resource_id"),text("rule"),array("exceptions"),optional("until_at")])
            ]}),
        ),
        (
            "official.fragments".into(),
            json!({"schemaVersion":4,"tables":[
                table("items",&[text("title"),("document","JSON",Value::Null),optional("purged_at"),optional("trash_expires_at"),text("content"),text("url"),text("category"),("status","TEXT",json!("inbox")),integer("favorite",0),array("tags"),array("attachment_ids"),object("converted_to")]),
                table("tags",&[text("name"),text("color"),text("path"),optional("parent_id")]),
                table("item_tags",&[text("item_id"),text("tag_id")])
            ]}),
        ),
        (
            "official.subscriptions".into(),
            json!({"schemaVersion":1,"tables":[
                table("services",&[text("name"),text("category"),text("description"),integer("price_minor",0),("currency","TEXT",json!("CNY")),("billing_cycle","TEXT",json!("month")),integer("billing_interval",1),text("start_date"),text("next_billing_date"),optional("trial_end_date"),optional("cancel_before_date"),integer("auto_renew",1),text("payment_method"),("status","TEXT",json!("active")),object("reminder_policy"),text("url"),text("notes"),integer("reminder_days",3)]),
                table("payments",&[text("service_id"),integer("amount_minor",0),("currency","TEXT",json!("CNY")),text("paid_at"),text("notes")]),
                table("categories",&[text("name"),text("color"),text("icon")]),
                table("reminders",&[text("service_id"),text("remind_at"),("kind","TEXT",json!("billing")),("status","TEXT",json!("pending"))])
            ]}),
        ),
        (
            "official.whiteboard".into(),
            json!({"schemaVersion":1,"tables":[
                table("boards",&[text("title"),array("elements"),object("app_state"),object("files"),integer("favorite",0)]),
                table("revisions",&[text("board_id"),array("elements"),object("app_state"),object("files"),integer("board_version",1)]),
                table("resources",&[text("board_id"),text("element_id"),text("plugin_id"),text("resource_type"),text("resource_id")])
            ]}),
        ),
    ]
}

/// Database registrations for restoring data created before signed packages were introduced.
pub(crate) fn legacy_official_registrations() -> impl Iterator<Item = Value> {
    IDENTITIES.iter().filter_map(|&(id, namespace)| {
        let (name, version, writable, readable, notifications): (
            &str,
            &str,
            &[&str],
            &[&str],
            bool,
        ) = match id {
            "official.notes" => ("笔记", "1.0.0", &["documents", "tags"], &[], false),
            "official.task-list" => (
                "任务清单",
                "2.0.0",
                &["events", "tasks", "categories"],
                &[],
                true,
            ),
            "official.fragments" => ("碎片笔记", "2.0.0", &["items"], &["tags"], false),
            "official.subscriptions" => (
                "订阅与开销",
                "1.0.0",
                &["services", "payments", "categories"],
                &[],
                true,
            ),
            "official.whiteboard" => ("白板", "1.0.0", &["boards"], &[], false),
            _ => return None,
        };
        let mut permissions = vec!["storage.own", "resources.read", "resources.write"];
        if notifications {
            permissions.push("notifications.send");
        }
        let resources = writable
            .iter()
            .map(|table| json!({"type":table,"table":table,"actions":["read","create"]}))
            .chain(
                readable
                    .iter()
                    .map(|table| json!({"type":table,"table":table,"actions":["read"]})),
            )
            .collect::<Vec<_>>();
        Some(json!({
            "id": id,
            "name": name,
            "version": version,
            "apiVersion": "1.x",
            "dbNamespace": namespace,
            "author": "Islune",
            "permissions": permissions,
            "contributes": {"resources": resources},
        }))
    })
}
