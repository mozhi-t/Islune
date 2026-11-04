use super::query;
use crate::core::error::{CoreError, CoreResult};
use rusqlite::{Connection, params};
use serde_json::{Value, json};
pub const PLUGIN: &str = "official.task-list";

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
    let zone: chrono_tz::Tz = connection
        .query_row(
            "SELECT value FROM core_settings WHERE key='general.preferences'",
            [],
            |r| r.get::<_, String>(0),
        )
        .ok()
        .and_then(|s| serde_json::from_str::<Value>(&s).ok())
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
/// Normalize identities only after the caller/envelope has been authenticated.
pub fn canonical_change(
    change: &crate::core::sync::types::SyncChange,
) -> crate::core::sync::types::SyncChange {
    let mut result = change.clone();
    if result.plugin_id == "official.calendar" {
        result.plugin_id = PLUGIN.into();
    }
    if result.plugin_id == PLUGIN && result.table_name.starts_with("calendar_") {
        result.table_name = result.table_name.replacen("calendar_", "task_list_", 1);
    }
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
    canonical_refs(&mut result.payload);
    result
}
pub fn canonical_refs(value: &mut Value) {
    match value {
        Value::Object(object) => {
            for (k, v) in object.iter_mut() {
                if matches!(
                    k.as_str(),
                    "pluginId" | "provider" | "plugin_id" | "target_plugin_id" | "source_plugin_id"
                ) && v == "official.calendar"
                {
                    *v = json!(PLUGIN);
                } else if matches!(
                    k.as_str(),
                    "widgetId" | "widgetType" | "widget_type" | "type"
                ) {
                    if let Some(s) = v.as_str() {
                        let target = match s {
                            "today-events" | "calendar.today" => Some("today-tasks"),
                            "week-calendar" | "calendar.week" => Some("seven-day-tasks"),

                            _ => None,
                        };
                        if let Some(target) = target {
                            *v = json!(target);
                        }
                    }
                } else if matches!(k.as_str(), "path" | "url" | "href" | "link") {
                    if let Some(s) = v.as_str() {
                        if s == "/calendar"
                            || s.starts_with("/calendar?")
                            || s.starts_with("/calendar#")
                        {
                            *v = json!(s.replacen("/calendar", "/task-list", 1));
                        } else if s.starts_with("islune-resource://official.calendar/") {
                            *v = json!(s.replacen("official.calendar", PLUGIN, 1));
                        }
                    }
                } else {
                    canonical_refs(v);
                }
            }
        }
        Value::Array(array) => {
            for v in array {
                canonical_refs(v);
            }
        }
        _ => {}
    }
}
pub fn migrate_identity(connection: &Connection) -> CoreResult<()> {
    let old: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM core_plugins WHERE id='official.calendar')",
        [],
        |r| r.get(0),
    )?;
    if !old {
        return Ok(());
    }
    let new: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM core_plugins WHERE id=?1)",
        [PLUGIN],
        |r| r.get(0),
    )?;
    connection.execute_batch("PRAGMA defer_foreign_keys=ON;")?;
    if new {
        remove_empty_placeholder(connection)?;
    }
    for logical in [
        "events",
        "tasks",
        "subtasks",
        "categories",
        "reminders",
        "recurrence",
    ] {
        let old = format!("calendar_{logical}");
        let new = format!("task_list_{logical}");
        connection.execute_batch(&format!("ALTER TABLE \"{old}\" RENAME TO \"{new}\""))?;
        connection.execute(
            "UPDATE core_plugin_tables SET physical_name=?1 WHERE physical_name=?2",
            params![new, old],
        )?;
        connection.execute(
            "UPDATE core_record_heads SET table_name=?1 WHERE table_name=?2",
            params![new, old],
        )?;
        connection.execute(
            "UPDATE core_sync_conflicts SET table_name=?1 WHERE table_name=?2",
            params![new, old],
        )?;
        connection.execute(
            "UPDATE core_search_keys SET table_name=?1 WHERE table_name=?2",
            params![new, old],
        )?;
    }
    for table in [
        "core_plugin_tables",
        "core_plugin_permissions",
        "core_plugin_migrations",
        "core_plugin_storage",
        "core_widget_instances",
        "core_attachments",
        "core_notifications",
        "core_notification_jobs",
        "core_sync_conflicts",
        "core_search_keys",
    ] {
        connection.execute(
            &format!("UPDATE {table} SET plugin_id=?1 WHERE plugin_id='official.calendar'"),
            [PLUGIN],
        )?;
    }
    connection.execute(
        "UPDATE core_plugins SET id=?1,db_namespace='task_list' WHERE id='official.calendar'",
        [PLUGIN],
    )?;
    for table in [
        "core_plugin_jobs",
        "core_event_subscriptions",
        "core_events",
    ] {
        let exists: bool = connection.query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?1)",
            [table],
            |r| r.get(0),
        )?;
        if exists {
            connection.execute(
                &format!("UPDATE {table} SET plugin_id=?1 WHERE plugin_id='official.calendar'"),
                [PLUGIN],
            )?;
        }
    }
    connection.execute(
        "DELETE FROM core_search WHERE plugin_id='official.calendar'",
        [],
    )?;
    for (table, column) in [
        ("core_resource_links", "source_plugin_id"),
        ("core_resource_links", "target_plugin_id"),
        ("notes_links", "target_plugin_id"),
        ("whiteboard_resources", "plugin_id"),
    ] {
        let exists: bool = connection.query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?1)",
            [table],
            |r| r.get(0),
        )?;
        if exists {
            connection.execute(
                &format!("UPDATE {table} SET {column}=?1 WHERE {column}='official.calendar'"),
                [PLUGIN],
            )?;
        }
    }
    for (old, new) in [
        ("today-events", "today-tasks"),
        ("week-calendar", "seven-day-tasks"),
    ] {
        connection.execute(
            "UPDATE core_widget_instances SET widget_type=?1 WHERE plugin_id=?2 AND widget_type=?3",
            params![new, PLUGIN, old],
        )?;
    }
    // Only known structured references are rewritten. Sync envelopes remain immutable.
    for (table, column) in [
        ("core_dashboards", "layouts"),
        ("core_settings", "value"),
        ("core_widget_instances", "configuration"),
        ("core_notifications", "resource_ref"),
        ("core_notification_jobs", "payload"),
        ("notes_documents", "content"),
        ("notes_revisions", "content"),
        ("whiteboard_boards", "elements"),
        ("whiteboard_revisions", "elements"),
    ] {
        let exists: bool = connection.query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?1)",
            [table],
            |r| r.get(0),
        )?;
        if !exists {
            continue;
        }
        let mut statement = connection.prepare(&format!(
            "SELECT rowid,{column} FROM {table} WHERE {column} IS NOT NULL"
        ))?;
        let values = statement
            .query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))?
            .collect::<Result<Vec<_>, _>>()?;
        for (id, text) in values {
            if let Ok(mut value) = serde_json::from_str::<Value>(&text) {
                canonical_refs(&mut value);
                connection.execute(
                    &format!("UPDATE {table} SET {column}=?1 WHERE rowid=?2"),
                    params![serde_json::to_string(&value)?, id],
                )?;
            }
        }
    }
    Ok(())
}

/// An earlier rename-only build could seed an empty new identity beside the
/// legacy one. Consolidate only that placeholder, inside the caller's IMMEDIATE
/// transaction. Tombstones, sync history and private storage count as user data.
fn remove_empty_placeholder(connection: &Connection) -> CoreResult<()> {
    fn conflict() -> CoreError {
        CoreError::new(
            "PLUGIN_IDENTITY_CONFLICT",
            "新旧任务清单均有数据或历史，已保留两份数据，无法自动合并",
        )
    }
    let (namespace, version, official): (String, i64, bool) = connection.query_row(
        "SELECT db_namespace,schema_version,official FROM core_plugins WHERE id=?1",
        [PLUGIN],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
    )?;
    if namespace != "task_list" || !matches!(version, 1..=2) || !official {
        return Err(conflict());
    }
    let mut statement = connection
        .prepare("SELECT physical_name,logical_name FROM core_plugin_tables WHERE plugin_id=?1")?;
    let tables = statement
        .query_map([PLUGIN], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })?
        .collect::<Result<Vec<_>, _>>()?;
    if tables.len() < 6 {
        return Err(conflict());
    }
    for (physical, logical) in &tables {
        if !matches!(
            logical.as_str(),
            "tasks" | "events" | "subtasks" | "categories" | "reminders" | "recurrence" | "series"
        ) || physical != &format!("task_list_{logical}")
        {
            return Err(conflict());
        }
        let count: i64 =
            connection.query_row(&format!("SELECT count(*) FROM \"{physical}\""), [], |row| {
                row.get(0)
            })?;
        if count != 0 {
            return Err(conflict());
        }
    }
    for table in [
        "core_sync_changes",
        "core_sync_conflicts",
        "core_plugin_storage",
        "core_search_keys",
    ] {
        let used: bool = connection.query_row(
            &format!("SELECT EXISTS(SELECT 1 FROM {table} WHERE plugin_id=?1)"),
            [PLUGIN],
            |row| row.get(0),
        )?;
        if used {
            return Err(conflict());
        }
    }
    let has_heads:bool=connection.query_row("SELECT EXISTS(SELECT 1 FROM core_record_heads WHERE table_name IN ('task_list_tasks','task_list_events','task_list_categories'))",[],|row|row.get(0))?;
    let has_inbox: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM core_sync_inbox WHERE json_extract(payload,'$.plugin_id')=?1)",
        [PLUGIN],
        |row| row.get(0),
    )?;
    if has_heads || has_inbox {
        return Err(conflict());
    }
    // Preserve explicit denials from either identity; never broaden old grants
    // using the defaults of the newly seeded placeholder.
    connection.execute("UPDATE core_plugin_permissions SET granted=0 WHERE plugin_id='official.calendar' AND permission IN (SELECT permission FROM core_plugin_permissions WHERE plugin_id=?1 AND granted=0)",[PLUGIN])?;
    connection.execute("UPDATE core_plugins SET enabled=0 WHERE id='official.calendar' AND EXISTS(SELECT 1 FROM core_plugins WHERE id=?1 AND enabled=0)",[PLUGIN])?;
    for (physical, _) in &tables {
        connection.execute_batch(&format!("DROP TABLE \"{physical}\""))?;
    }
    for table in [
        "core_plugin_tables",
        "core_plugin_permissions",
        "core_plugin_migrations",
    ] {
        connection.execute(&format!("DELETE FROM {table} WHERE plugin_id=?1"), [PLUGIN])?;
    }
    connection.execute("DELETE FROM core_plugins WHERE id=?1", [PLUGIN])?;
    connection.execute("DELETE FROM core_meta WHERE key='task_list_v2'", [])?;
    Ok(())
}
