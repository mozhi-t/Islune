use crate::core::error::CoreResult;
use rusqlite::{Connection, params};
use serde_json::{Value, json};
pub const PLUGIN: &str = "official.task-list";

pub fn canonical_refs(value: &mut Value) {
    super::archive()
        .renames
        .iter()
        .find(|r| r.target == PLUGIN)
        .unwrap()
        .canonical_refs(value);
}
use super::query;
pub fn rows(connection: &Connection, table: &str, deleted: bool) -> CoreResult<Vec<Value>> {
    query::read_rows(
        connection,
        &query::access(connection, PLUGIN, table)?,
        &json!({"limit":100000}),
        deleted,
        100000,
    )
}

/// Additive conversion runs within plugin registration's writer transaction.
pub fn migrate_data(connection: &Connection) -> CoreResult<()> {
    let done: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM core_meta WHERE key='task_list_v2')",
        [],
        |r| r.get(0),
    )?;
    if done {
        return Ok(());
    }
    let reminders = rows(connection, "reminders", true)?;
    let zone: chrono_tz::Tz = super::settings::read_app(connection, "general.preferences")
        .ok()
        .and_then(|v| v["timezone"].as_str().and_then(|s| s.parse().ok()))
        .unwrap_or(chrono_tz::Asia::Shanghai);
    let original = rows(connection, "tasks", true)?;
    for task in &original {
        migrate_task(connection, task, &reminders, zone)?;
    }
    for event in rows(connection, "events", true)? {
        let linked = original.iter().find(|t| t["event_id"] == event["id"]);
        let id = linked
            .map(|t| t["id"].as_str().unwrap().to_owned())
            .unwrap_or_else(|| format!("legacy-event-{}", event["id"].as_str().unwrap()));
        if linked.is_none() {
            let task = query::mutate(
                connection,
                PLUGIN,
                "insert",
                json!({"table":"tasks","values":{"id":id,"title":event["title"],"description":event["description"],"due_at":event["start_at"],"event_id":event["id"],"project_id":event["category_id"],"recurrence":event["recurrence"],"reminder_minutes":event["reminder_minutes"],"timezone":event["timezone"],"legacy_event":event}}),
                false,
            )?;
            let mut event_reminders = reminders.clone();
            for r in &mut event_reminders {
                if r["resource_type"] == "events" && r["resource_id"] == event["id"] {
                    r["resource_type"] = json!("tasks");
                    r["resource_id"] = json!(id);
                }
            }
            migrate_task(connection, &task, &event_reminders, zone)?;
        } else {
            query::mutate(
                connection,
                PLUGIN,
                "update",
                json!({"table":"tasks","where":{"id":id},"values":{"legacy_event":event}}),
                false,
            )?;
        }
        if !event["deleted_at"].is_null()
            || event["status"] == "cancelled"
            || event["status"] == "canceled"
        {
            query::mutate(
                connection,
                PLUGIN,
                "delete",
                json!({"table":"tasks","where":{"id":id}}),
                false,
            )?;
        }
        query::mutate(
            connection,
            PLUGIN,
            "update",
            json!({"table":"events","where":{"id":event["id"]},"values":{"status":"migrated","reminder_minutes":-1}}),
            false,
        )?;
        connection.execute("UPDATE core_notification_jobs SET resource_id=?2 WHERE plugin_id=?1 AND resource_id=?3",params![PLUGIN,id,event["id"].as_str()])?;
        for (table, column) in [
            ("core_notifications", "resource_ref"),
            ("core_notification_jobs", "payload"),
        ] {
            let mut st = connection.prepare(&format!(
                "SELECT id,{column} FROM {table} WHERE plugin_id=?1 AND {column} IS NOT NULL"
            ))?;
            let entries = st
                .query_map([PLUGIN], |r| {
                    Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
                })?
                .collect::<Result<Vec<_>, _>>()?;
            for (key, encoded) in entries {
                if let Ok(mut value) = serde_json::from_str::<Value>(&encoded) {
                    let reference = if table == "core_notifications" {
                        &mut value
                    } else {
                        &mut value["resourceRef"]
                    };
                    if reference["resourceType"] == "events"
                        && reference["resourceId"] == event["id"]
                    {
                        reference["resourceType"] = json!("tasks");
                        reference["resourceId"] = json!(id);
                        connection.execute(
                            &format!("UPDATE {table} SET {column}=?2 WHERE id=?1"),
                            params![key, value.to_string()],
                        )?;
                    }
                }
            }
        }
    }
    // Reconnect already-materialized recurrence chains to a single series.
    let mut st = connection.prepare("SELECT source_id,target_id FROM core_resource_links WHERE source_plugin_id=?1 AND target_plugin_id=?1 AND source_type='tasks' AND target_type='tasks' AND deleted_at IS NULL")?;
    let links = st
        .query_map([PLUGIN], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
        })?
        .collect::<Result<Vec<_>, _>>()?;
    for _ in 0..links.len().max(1) {
        for (source, target) in &links {
            let series: Option<String> = connection
                .query_row(
                    "SELECT series_id FROM task_list_tasks WHERE id=?1",
                    [source],
                    |r| r.get(0),
                )
                .ok()
                .flatten();
            if let Some(series) = series {
                let current: Option<String> = connection
                    .query_row(
                        "SELECT series_id FROM task_list_tasks WHERE id=?1",
                        [target],
                        |r| r.get(0),
                    )
                    .ok()
                    .flatten();
                if let Some(old) = current.filter(|s| s != &series) {
                    connection.execute(
                        "UPDATE task_list_series SET enabled=0,deleted_at=?2 WHERE id=?1",
                        params![old, super::now()],
                    )?;
                }
                connection.execute(
                    "UPDATE task_list_tasks SET series_id=?2 WHERE id=?1",
                    params![target, series],
                )?;
            }
        }
    }
    connection.execute_batch("CREATE UNIQUE INDEX IF NOT EXISTS idx_task_list_occurrence ON task_list_tasks(series_id,occurrence_at) WHERE series_id IS NOT NULL; CREATE INDEX IF NOT EXISTS idx_task_list_due ON task_list_tasks(deleted_at,completed,due_date);")?;
    connection.execute(
        "INSERT INTO core_meta(key,value) VALUES('task_list_v2','1')",
        [],
    )?;
    Ok(())
}

fn migrate_task(
    connection: &Connection,
    task: &Value,
    reminders: &[Value],
    fallback: chrono_tz::Tz,
) -> CoreResult<()> {
    let zone = task["timezone"]
        .as_str()
        .and_then(|s| s.parse::<chrono_tz::Tz>().ok())
        .unwrap_or(fallback);
    let due = task["due_at"]
        .as_str()
        .and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok())
        .map(|d| d.with_timezone(&zone));
    let offsets: Vec<i64> = reminders
        .iter()
        .filter(|r| {
            r["resource_type"] == "tasks"
                && r["resource_id"] == task["id"]
                && r["deleted_at"].is_null()
        })
        .filter_map(|r| r["minutes_before"].as_i64())
        .collect();
    let minutes = task["reminder_minutes"].as_i64().unwrap_or(15);
    let offsets = if offsets.is_empty() {
        vec![minutes.max(0)]
    } else {
        offsets
    };
    let mut values = json!({"due_date":due.map(|d|d.format("%Y-%m-%d").to_string()),"due_time":due.map(|d|d.format("%H:%M").to_string()),"timezone":zone.name(),"notify_enabled":i64::from(due.is_some() && minutes>=0),"reminder_offsets":offsets});
    if !task["recurrence"]["rrule"]
        .as_str()
        .unwrap_or_default()
        .is_empty()
        && let Some(due) = due
    {
        let series_id = format!("legacy-series-{}", task["id"].as_str().unwrap());
        let mut template = task.clone();
        for (k, v) in values.as_object().unwrap() {
            template[k] = v.clone();
        }
        let recurrence = task["recurrence"].clone();
        let exists: bool = connection.query_row(
            "SELECT EXISTS(SELECT 1 FROM task_list_series WHERE id=?1)",
            [&series_id],
            |r| r.get(0),
        )?;
        if !exists {
            query::mutate(
                connection,
                PLUGIN,
                "insert",
                json!({"table":"series","values":{"id":series_id,"template":template,"recurrence":recurrence,"anchor":task["recurrence"]["anchor"].as_str().unwrap_or(task["due_at"].as_str().unwrap()),"timezone":zone.name(),"generated_until":chrono::Utc::now().to_rfc3339()}}),
                false,
            )?;
        }
        values["series_id"] = json!(series_id);
        values["occurrence_at"] = json!(due.with_timezone(&chrono::Utc).to_rfc3339());
        values["recurrence"] = json!({});
    }
    query::mutate(
        connection,
        PLUGIN,
        "update",
        json!({"table":"tasks","where":{"id":task["id"]},"values":values,"includeDeleted":true}),
        false,
    )?;
    Ok(())
}

/// Upgrade recurrence metadata received from an authenticated pre-v2 peer.
pub fn reconcile_legacy_tasks(connection: &Connection) -> CoreResult<()> {
    let reminders = rows(connection, "reminders", false)?;
    for task in rows(connection, "tasks", true)? {
        if task["series_id"].is_null()
            && !task["recurrence"]["rrule"]
                .as_str()
                .unwrap_or_default()
                .is_empty()
        {
            migrate_task(connection, &task, &reminders, chrono_tz::Asia::Shanghai)?;
        }
    }
    Ok(())
}

pub(super) fn legacy_remote(result: &mut crate::core::sync::types::SyncChange) {
    if result.plugin_id == PLUGIN
        && result.table_name == "task_list_tasks"
        && result.schema_version == 1
    {
        let zone = chrono_tz::Asia::Shanghai;
        if let Some(due) = result.payload["due_at"]
            .as_str()
            .and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok())
        {
            let local = due.with_timezone(&zone);
            result.payload["due_date"] = json!(local.format("%Y-%m-%d").to_string());
            result.payload["due_time"] = json!(local.format("%H:%M").to_string());
            result.payload["timezone"] = json!(zone.name());
            let minutes = result.payload["reminder_minutes"].as_i64().unwrap_or(15);
            result.payload["notify_enabled"] = json!(i64::from(minutes >= 0));
            result.payload["reminder_offsets"] =
                json!(if minutes >= 0 { vec![minutes] } else { vec![] });
        }
    }
}
