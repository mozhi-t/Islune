//! Upgrade historic package identifiers in authenticated workspaces and sync envelopes.

use crate::core::error::{CoreError, CoreResult};
use rusqlite::{Connection, params};
use serde_json::{Value, json};
pub const PLUGIN: &str = "official.task-list";

#[cfg(test)]
include!("../../../../../../../tests/fixtures/legacy-plugins/task_list.rs");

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
    #[cfg(test)]
    legacy_remote(&mut result);
    if change.plugin_id == "official.calendar" || change.plugin_id == "core.dashboard" {
        canonical_refs(&mut result.payload);
    }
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
        "UPDATE core_settings SET owner_id=?1 WHERE scope='plugin' AND owner_id=?2",
        [PLUGIN, "official.calendar"],
    )?;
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
    if namespace != "task_list" || !matches!(version, 1..=3) || !official {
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
