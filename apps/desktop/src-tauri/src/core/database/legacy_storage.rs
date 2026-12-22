//! Import the immutable, pre-package workspace format. Only a fingerprinted archive
//! descriptor can name physical tables. Plugin manifests cannot supply SQL or aliases.
use super::{CoreResult, Database, now};
#[cfg(test)]
use super::{query, settings, trash};
use crate::core::{error::CoreError, sync::types::SyncChange};
use rusqlite::{Connection, params};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{collections::BTreeMap, sync::LazyLock};

#[derive(Default, Deserialize)]
struct Archive {
    owners: BTreeMap<String, String>,
    renames: Vec<Rename>,
    documents: Vec<(String, String)>,
    references: Vec<(String, String)>,
    counters: Vec<Counter>,
    preferences: Vec<Preference>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Rename {
    source: String,
    target: String,
    namespace: String,
    old_namespace: String,
    old_path: String,
    new_path: String,
    widgets: BTreeMap<String, String>,
    tables: Vec<String>,
    optional_tables: Vec<String>,
    last_placeholder: i64,
    marker: String,
    snapshot: Option<String>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Counter {
    owner: String,
    table: String,
    group: String,
    key: String,
    value: String,
    old_bucket: String,
    bucket: String,
}
#[derive(Deserialize)]
struct Preference {
    owner: String,
    source: String,
    bucket: String,
    key: String,
}

// This descriptor predates the plugin sandbox and names physical columns. Pin
// the historical file exactly, even for signed packages. Never accept SQL or
// allow an update to expand the set of legacy tables.
static ARCHIVE: std::sync::OnceLock<Archive> = std::sync::OnceLock::new();
static EMPTY: LazyLock<Archive> = LazyLock::new(Archive::default);
fn archive() -> &'static Archive {
    #[cfg(test)]
    if ARCHIVE.get().is_none() {
        load(include_str!(
            "../../../../../../tests/fixtures/legacy-plugins/workspace-v0.json"
        ))
        .expect("legacy fixture");
    }
    ARCHIVE.get().unwrap_or(&EMPTY)
}

fn load(text: &str) -> CoreResult<()> {
    use sha2::{Digest, Sha256};
    if text.len() > 16384
        || hex::encode(Sha256::digest(text.replace("\r\n", "\n").as_bytes()))
            != "c777633438296a410732f5a89c8d821e7e0df28ffa558f2d08c55339f5e056c5"
    {
        return Err(CoreError::new(
            "INVALID_PLUGIN",
            "历史数据迁移声明与已知格式不符",
        ));
    }
    if ARCHIVE.get().is_none() {
        let _ = ARCHIVE.set(serde_json::from_str(text)?);
    }
    Ok(())
}

pub(crate) fn prepare(text: &str) -> CoreResult<()> {
    load(text)
}

pub(super) fn record(connection: &Connection, text: &str) -> CoreResult<()> {
    load(text)?;
    connection.execute(
        "INSERT OR IGNORE INTO core_meta(key,value) VALUES('workspace_archive_v0',?1)",
        [text],
    )?;
    upgrade(connection)
}

pub(super) fn reserved(namespace: &str, id: &str) -> bool {
    archive()
        .owners
        .get(namespace)
        .is_some_and(|owner| owner != id)
}

pub(crate) fn is_snapshot(name: &str) -> bool {
    archive()
        .renames
        .iter()
        .filter_map(|item| item.snapshot.as_ref())
        .any(|prefix| name.starts_with(prefix))
}

pub(super) fn upgrade(connection: &Connection) -> CoreResult<()> {
    use rusqlite::OptionalExtension;
    if let Some(text) = connection
        .query_row(
            "SELECT value FROM core_meta WHERE key='workspace_archive_v0'",
            [],
            |row| row.get::<_, String>(0),
        )
        .optional()?
    {
        load(&text)?;
    }
    for rule in &archive().counters {
        let Counter {
            table,
            group,
            key,
            value,
            ..
        } = rule;
        if connection.query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name=?1)",
            [table],
            |r| r.get::<_, bool>(0),
        )? {
            connection.execute(&format!("INSERT INTO core_plugin_storage(plugin_id,kind,key,value,updated_at)
        SELECT ?1,?2||{group},{key},{value},?3 FROM {table} WHERE true
        ON CONFLICT(plugin_id,kind,key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at WHERE CAST(value AS INTEGER)<CAST(excluded.value AS INTEGER)"),params![rule.owner,rule.old_bucket,now()])?;
            connection.execute_batch(&format!("DROP TABLE {table}"))?;
        }
        connection.execute("INSERT OR IGNORE INTO core_plugin_storage(plugin_id,kind,key,value,updated_at)
     SELECT plugin_id,?3||substr(kind,length(?2)+1),key,value,updated_at FROM core_plugin_storage WHERE plugin_id=?1 AND substr(kind,1,length(?2))=?2",params![rule.owner,rule.old_bucket,rule.bucket])?;
    }
    for rule in &archive().preferences {
        let args = params![rule.owner, rule.source, rule.bucket, rule.key];
        connection.execute("INSERT OR IGNORE INTO core_plugin_storage(plugin_id,kind,key,value,updated_at)
    SELECT ?1,?3,?4,value,updated_at FROM core_settings WHERE scope='app' AND key=?2 AND EXISTS(SELECT 1 FROM core_plugins WHERE id=?1)",args)?;
        connection.execute("DELETE FROM core_settings WHERE scope='app' AND key=?2 AND EXISTS(SELECT 1 FROM core_plugin_storage WHERE plugin_id=?1 AND kind=?3 AND key=?4)",args)?;
    }
    Ok(())
}
pub(super) fn snapshot_before_rename(db: &Database, c: &Connection, id: &str) -> CoreResult<()> {
    for rule in &archive().renames {
        if rule.target == id
            && let Some(prefix) = &rule.snapshot
            && let Some(path) = c.path().filter(|p| !p.is_empty())
            && c.query_row(
                "SELECT EXISTS(SELECT 1 FROM core_plugins WHERE id=?1)",
                [&rule.source],
                |r| r.get::<_, bool>(0),
            )?
        {
            db.write_snapshot(
                c,
                &std::path::Path::new(path)
                    .with_file_name(format!("{prefix}{}.db", uuid::Uuid::new_v4())),
            )?;
        }
    }
    Ok(())
}
pub(crate) fn resource_provider(id: &str) -> &str {
    archive()
        .renames
        .iter()
        .find(|item| item.source == id)
        .map_or(id, |item| item.target.as_str())
}
pub(super) fn previous_permission(permission: &str) -> Option<String> {
    let path = permission.strip_prefix("resources.")?;
    archive().renames.iter().find_map(|item| {
        path.strip_prefix(&item.target)?
            .strip_prefix('.')
            .map(|name| format!("resources.{}.{name}", item.source))
    })
}
pub(super) fn canonical_change(change: &SyncChange) -> SyncChange {
    let mut result = change.clone();
    for rule in &archive().renames {
        if change.plugin_id == rule.source {
            result.plugin_id.clone_from(&rule.target);
        }
        if result.plugin_id == rule.target
            && let Some(suffix) = result
                .table_name
                .strip_prefix(&rule.old_namespace)
                .and_then(|s| s.strip_prefix('_'))
        {
            result.table_name = format!("{}_{suffix}", rule.namespace);
        }
        if change.plugin_id == rule.source || change.plugin_id == "core.dashboard" {
            rule.canonical_refs(&mut result.payload);
        }
    }
    #[cfg(test)]
    task_list::legacy_remote(&mut result);
    result
}
pub(super) fn migrate_identity(c: &Connection, id: &str) -> CoreResult<()> {
    if let Some(rule) = archive().renames.iter().find(|item| item.target == id) {
        rule.migrate(c)?;
    }
    Ok(())
}

impl Rename {
    fn canonical_refs(&self, value: &mut Value) {
        match value {
            Value::Object(map) => {
                for (field, value) in map {
                    if let Some(text) = value.as_str() {
                        match field.as_str() {
                            "pluginId" | "provider" | "plugin_id" | "target_plugin_id"
                            | "source_plugin_id"
                                if text == self.source =>
                            {
                                *value = json!(self.target)
                            }
                            "widgetId" | "widgetType" | "widget_type" | "type" => {
                                if let Some(to) = self.widgets.get(text) {
                                    *value = json!(to);
                                }
                            }
                            "path" | "url" | "href" | "link" => {
                                if let Some(suffix) = text.strip_prefix(&self.old_path)
                                    && (suffix.is_empty() || suffix.starts_with(['?', '#']))
                                {
                                    *value = json!(format!("{}{suffix}", self.new_path));
                                } else if text
                                    .starts_with(&format!("islune-resource://{}/", self.source))
                                {
                                    *value = json!(text.replacen(&self.source, &self.target, 1));
                                }
                            }
                            _ => {}
                        }
                    } else {
                        self.canonical_refs(value);
                    }
                }
            }
            Value::Array(rows) => {
                for row in rows {
                    self.canonical_refs(row);
                }
            }
            _ => {}
        }
    }
    fn migrate(&self, connection: &Connection) -> CoreResult<()> {
        let target = self.target.as_str();
        if !connection.query_row("SELECT EXISTS(SELECT 1 FROM core_plugins WHERE id=?1 AND db_namespace=?2 AND official=1)",params![self.source,self.old_namespace],|r|r.get::<_,bool>(0))?{return Ok(());}
        connection.execute_batch("PRAGMA defer_foreign_keys=ON;")?;
        if connection.query_row(
            "SELECT EXISTS(SELECT 1 FROM core_plugins WHERE id=?1)",
            [target],
            |r| r.get::<_, bool>(0),
        )? {
            self.remove_empty_placeholder(connection)?;
        }
        for logical in &self.tables {
            let old = format!("{}_{logical}", self.old_namespace);
            let new = format!("{}_{logical}", self.namespace);
            connection.execute_batch(&format!("ALTER TABLE \"{old}\" RENAME TO \"{new}\""))?;
            connection.execute(
                "UPDATE core_plugin_tables SET physical_name=?1 WHERE physical_name=?2",
                params![new, old],
            )?;
            for table in [
                "core_record_heads",
                "core_sync_conflicts",
                "core_search_keys",
            ] {
                connection.execute(
                    &format!("UPDATE {table} SET table_name=?1 WHERE table_name=?2"),
                    params![new, old],
                )?;
            }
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
            "core_plugin_jobs",
            "core_event_subscriptions",
            "core_events",
        ] {
            if exists(connection, table)? {
                connection.execute(
                    &format!("UPDATE {table} SET plugin_id=?1 WHERE plugin_id=?2"),
                    params![target, self.source],
                )?;
            }
        }
        connection.execute(
            "UPDATE core_settings SET owner_id=?1 WHERE scope='plugin' AND owner_id=?2",
            params![target, self.source],
        )?;
        connection.execute(
            "UPDATE core_plugins SET id=?1,db_namespace=?2 WHERE id=?3",
            params![target, self.namespace, self.source],
        )?;
        connection.execute("DELETE FROM core_search WHERE plugin_id=?1", [&self.source])?;
        for (table, column) in [
            ("core_resource_links", "source_plugin_id"),
            ("core_resource_links", "target_plugin_id"),
        ]
        .into_iter()
        .chain(
            archive()
                .references
                .iter()
                .map(|(t, c)| (t.as_str(), c.as_str())),
        ) {
            if exists(connection, table)? {
                connection.execute(
                    &format!("UPDATE {table} SET {column}=?1 WHERE {column}=?2"),
                    params![target, self.source],
                )?;
            }
        }
        for (old, new) in &self.widgets {
            connection.execute("UPDATE core_widget_instances SET widget_type=?1 WHERE plugin_id=?2 AND widget_type=?3",params![new,target,old])?;
        }
        for (table, column) in [
            ("core_dashboards", "layouts"),
            ("core_settings", "value"),
            ("core_widget_instances", "configuration"),
            ("core_notifications", "resource_ref"),
            ("core_notification_jobs", "payload"),
        ]
        .into_iter()
        .chain(
            archive()
                .documents
                .iter()
                .map(|(t, c)| (t.as_str(), c.as_str())),
        ) {
            if !exists(connection, table)? {
                continue;
            }
            let mut stmt = connection.prepare(&format!(
                "SELECT rowid,{column} FROM {table} WHERE {column} IS NOT NULL"
            ))?;
            let rows = stmt.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))?;
            for row in rows {
                let (key, text) = row?;
                if let Ok(mut value) = serde_json::from_str::<Value>(&text) {
                    self.canonical_refs(&mut value);
                    let updated = serde_json::to_string(&value)?;
                    if text != updated {
                        connection.execute(
                            &format!("UPDATE {table} SET {column}=?1 WHERE rowid=?2"),
                            params![updated, key],
                        )?;
                    }
                }
            }
        }
        Ok(())
    }
    /// An earlier rename-only build could seed an empty new identity beside the
    /// legacy one. Consolidate only that placeholder, inside the caller's IMMEDIATE
    /// transaction. Tombstones, sync history and private storage count as user data.
    fn remove_empty_placeholder(&self, connection: &Connection) -> CoreResult<()> {
        fn conflict() -> CoreError {
            CoreError::new(
                "PLUGIN_IDENTITY_CONFLICT",
                "新旧插件均有数据或历史，已保留两份数据，无法自动合并",
            )
        }
        let (namespace, version, official): (String, i64, bool) = connection.query_row(
            "SELECT db_namespace,schema_version,official FROM core_plugins WHERE id=?1",
            [self.target.as_str()],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )?;
        if namespace != self.namespace
            || !(1..=self.last_placeholder).contains(&version)
            || !official
        {
            return Err(conflict());
        }
        let mut statement = connection.prepare(
            "SELECT physical_name,logical_name FROM core_plugin_tables WHERE plugin_id=?1",
        )?;
        let tables = statement
            .query_map([self.target.as_str()], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })?
            .collect::<Result<Vec<_>, _>>()?;

        if !self
            .tables
            .iter()
            .all(|name| tables.iter().any(|(_, logical)| logical == name))
        {
            return Err(conflict());
        }
        for (physical, logical) in &tables {
            if !(self.tables.contains(logical) || self.optional_tables.contains(logical))
                || physical != &format!("{}_{logical}", self.namespace)
            {
                return Err(conflict());
            }
            let count: i64 = connection.query_row(
                &format!("SELECT count(*) FROM \"{physical}\""),
                [],
                |row| row.get(0),
            )?;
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
                [self.target.as_str()],
                |row| row.get(0),
            )?;
            if used {
                return Err(conflict());
            }
        }
        let has_heads:bool=connection.query_row("SELECT EXISTS(SELECT 1 FROM core_record_heads WHERE table_name IN (SELECT physical_name FROM core_plugin_tables WHERE plugin_id=?1))",[&self.target],|row|row.get(0))?;
        let has_inbox: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM core_sync_inbox WHERE json_extract(payload,'$.plugin_id')=?1)",
        [self.target.as_str()],
        |row| row.get(0),
    )?;
        if has_heads || has_inbox {
            return Err(conflict());
        }
        // Preserve explicit denials from either identity; never broaden old grants
        // using the defaults of the newly seeded placeholder.
        connection.execute("UPDATE core_plugin_permissions SET granted=0 WHERE plugin_id=?2 AND permission IN (SELECT permission FROM core_plugin_permissions WHERE plugin_id=?1 AND granted=0)",params![self.target,self.source])?;
        connection.execute("UPDATE core_plugins SET enabled=0 WHERE id=?2 AND EXISTS(SELECT 1 FROM core_plugins WHERE id=?1 AND enabled=0)",params![self.target,self.source])?;
        for (physical, _) in &tables {
            connection.execute_batch(&format!("DROP TABLE \"{physical}\""))?;
        }
        for table in [
            "core_plugin_tables",
            "core_plugin_permissions",
            "core_plugin_migrations",
        ] {
            connection.execute(
                &format!("DELETE FROM {table} WHERE plugin_id=?1"),
                [self.target.as_str()],
            )?;
        }
        connection.execute(
            "DELETE FROM core_plugins WHERE id=?1",
            [self.target.as_str()],
        )?;
        connection.execute("DELETE FROM core_meta WHERE key=?1", [&self.marker])?;
        Ok(())
    }
}
fn exists(db: &Connection, table: &str) -> CoreResult<bool> {
    Ok(db.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?1)",
        [table],
        |row| row.get(0),
    )?)
}
pub(super) fn aliases() -> &'static str {
    if archive().renames.is_empty() {
        return "{}";
    }
    static ALIASES: LazyLock<String> = LazyLock::new(|| {
        serde_json::to_string(
            &archive()
                .renames
                .iter()
                .map(|r| (&r.source, &r.target))
                .collect::<BTreeMap<_, _>>(),
        )
        .unwrap()
    });
    &ALIASES
}

#[cfg(test)]
#[path = "../../../../../../tests/fixtures/legacy-plugins/fragments.rs"]
pub(crate) mod fragments;

#[cfg(test)]
#[path = "../../../../../../tests/fixtures/legacy-plugins/task_list.rs"]
pub(crate) mod task_list;

#[cfg(test)]
#[test]
fn refuses_modified_archive_even_if_another_migration_already_ran() {
    assert!(load(r#"{"counters":[{"table":"core_settings"}]}"#).is_err());
}
