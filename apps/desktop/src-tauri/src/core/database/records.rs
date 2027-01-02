use rusqlite::{OptionalExtension, TransactionBehavior, params};
use serde_json::{Value, json};

use super::{
    Database, now,
    query::{self, TableAccess},
    schema::{TableSpec, quote},
    sync,
};
use crate::core::error::{CoreError, CoreResult};

pub(crate) fn dashboard_access() -> CoreResult<TableAccess> {
    let schema = super::schema::normalize_schema(
        &json!({"schemaVersion":1,"tables":[{"name":"dashboards","columns":[{"name":"name","type":"TEXT","notNull":true,"default":"主页"},{"name":"layouts","type":"JSON","notNull":true,"default":{}}]}]}),
    )?;
    Ok(TableAccess {
        physical: "core_dashboards".into(),
        spec: schema.tables.into_iter().next().unwrap(),
        schema_version: 1,
    })
}

pub(crate) fn purge_in_transaction(
    connection: &rusqlite::Connection,
    plugin_id: &str,
    logical: &str,
    id: &str,
    time: &str,
) -> CoreResult<Value> {
    let table = query::access(connection, plugin_id, logical)?;
    let before = query::read_rows(
        connection,
        &table,
        &json!({"where":{"id":id},"limit":1}),
        true,
        1,
    )?
    .into_iter()
    .next()
    .ok_or_else(|| CoreError::new("RECORD_NOT_FOUND", "记录不存在"))?;
    if before["deleted_at"].is_null() || !before["purged_at"].is_null() {
        return Err(CoreError::new(
            "CONFIRMATION_REQUIRED",
            "请先将记录移入回收站",
        ));
    }
    purge_row(connection, plugin_id, &table, &before, time)
}

// A purge also removes recovery copies made before a column or table
// rename. Look up aliases through the owner's registry, never a prefix match.
pub(super) fn forget_retired(
    connection: &rusqlite::Connection,
    plugin_id: &str,
    logical: &str,
    id: &str,
) -> CoreResult<()> {
    connection.execute(
        "DELETE FROM core_retired_data WHERE plugin_id=?1 AND record_id=?3
         AND table_name IN (
            SELECT ?2 UNION ALL
            SELECT substr(a.physical_name, length(p.db_namespace)+2)
            FROM core_plugin_aliases a JOIN core_plugins p ON p.id=a.plugin_id
            WHERE a.plugin_id=?1 AND a.logical_name=?2
         )",
        params![plugin_id, logical, id],
    )?;
    Ok(())
}

pub(super) fn scrub_fields(table: &TableSpec, row: &mut serde_json::Map<String, Value>) {
    for column in table.columns.iter().skip(5) {
        if table
            .retention
            .as_ref()
            .is_some_and(|rule| column.name == "purged_at" || rule.preserve.contains(&column.name))
        {
            continue;
        }
        row.insert(
            column.name.clone(),
            column.default.clone().unwrap_or_default(),
        );
    }
}

pub(crate) fn purge_row(
    connection: &rusqlite::Connection,
    plugin_id: &str,
    table: &TableAccess,
    before: &Value,
    time: &str,
) -> CoreResult<Value> {
    let id = before["id"].as_str().unwrap();
    let mut cleared = before.as_object().unwrap().clone();
    if before["deleted_at"].is_null() {
        cleared.insert("deleted_at".into(), json!(time));
    }
    let base = before["version"].as_i64().unwrap_or(0);
    forget_retired(connection, plugin_id, &table.spec.name, id)?;
    scrub_fields(&table.spec, &mut cleared);
    cleared.insert("updated_at".into(), json!(time));
    cleared.insert("version".into(), json!(super::next_version(base)?));
    if let Some(rule) = &table.spec.retention {
        cleared.insert("purged_at".into(), json!(time));
        if rule.tombstone {
            let row = Value::Object(cleared);
            query::insert_row(connection, table, row.as_object().unwrap(), true)?;
            sync::append_change(connection, plugin_id, table, "delete", &row, base)?;
            query::index_record(connection, plugin_id, table, &row)?;
            return Ok(json!({"id":id,"purged":true}));
        }
    }
    let row = Value::Object(cleared);
    sync::append_change(connection, plugin_id, table, "delete", &row, base)?;
    query::guarded(connection, &table.physical, || {
        connection.execute(
            &format!("DELETE FROM {} WHERE id=?1", quote(&table.physical)),
            [id],
        )?;
        Ok(())
    })?;
    query::index_record(connection, plugin_id, table, &row)?;
    Ok(json!({"id":id,"purged":true}))
}

pub(super) fn purge_plugin_data(connection: &rusqlite::Connection, id: &str) -> CoreResult<()> {
    let tables = {
        let mut statement = connection.prepare(
            "SELECT logical_name FROM core_plugin_tables WHERE plugin_id=?1 ORDER BY logical_name",
        )?;
        statement
            .query_map([id], |row| row.get::<_, String>(0))?
            .collect::<Result<Vec<_>, _>>()?
    };
    let time = now();
    for logical in tables {
        let mut table = query::access(connection, id, &logical)?;
        // Uninstall must work even if the guest is disabled, revoked or already staged for removal.
        // All derived tables are discarded below, so no guest index callback is needed.
        table.spec.on_index = None;
        if table.spec.derived == Some(true) {
            query::guarded(connection, &table.physical, || {
                connection.execute(&format!("DELETE FROM {}", quote(&table.physical)), [])?;
                Ok(())
            })?;
            continue;
        }
        let mut after = String::new();
        loop {
            let ids = {
                let mut statement = connection.prepare(&format!(
                    "SELECT id FROM {} WHERE id>?1 ORDER BY id LIMIT 100",
                    quote(&table.physical)
                ))?;
                statement
                    .query_map([&after], |row| row.get::<_, String>(0))?
                    .collect::<Result<Vec<_>, _>>()?
            };
            if ids.is_empty() {
                break;
            }
            for record_id in ids {
                after = record_id;
                if let Some(row) = query::read_rows(
                    connection,
                    &table,
                    &json!({"where":{"id":after},"limit":1}),
                    true,
                    1,
                )?
                .pop()
                    && row["purged_at"].is_null()
                {
                    purge_row(connection, id, &table, &row, &time)?;
                }
            }
        }
    }
    for table in [
        "core_search",
        "core_search_keys",
        "core_plugin_storage",
        "core_retired_data",
        "core_sync_adoption_records",
        "core_notifications",
        "core_notification_jobs",
    ] {
        connection.execute(&format!("DELETE FROM {table} WHERE plugin_id=?1"), [id])?;
    }
    for table in [
        "core_plugin_jobs",
        "core_event_subscriptions",
        "core_events",
    ] {
        let exists: bool = connection.query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name=?1)",
            [table],
            |row| row.get(0),
        )?;
        if exists {
            connection.execute(&format!("DELETE FROM {table} WHERE plugin_id=?1"), [id])?;
        }
    }
    connection.execute(
        "DELETE FROM core_resource_links WHERE source_plugin_id=?1 OR target_plugin_id=?1",
        [id],
    )?;
    connection.execute(
        "UPDATE core_attachments SET deleted_at=?2 WHERE plugin_id=?1 AND deleted_at IS NULL",
        params![id, time],
    )?;
    if let Some(namespace) = connection
        .query_row(
            "SELECT db_namespace FROM core_plugins WHERE id=?1",
            [id],
            |row| row.get::<_, String>(0),
        )
        .optional()?
    {
        super::schema::identifier(&namespace)?;
        for prefix in ["draft", "ui"] {
            connection.execute(
                "DELETE FROM core_settings WHERE scope='app' AND section='' AND key GLOB ?1||'.*' AND key<>?2",
                params![format!("{prefix}.{namespace}"), super::settings::DEVELOPER_PREVIEW],
            )?;
        }
    }
    Ok(())
}

fn dashboard_images(layout: &Value) -> std::collections::HashSet<&str> {
    let mut ids = std::collections::HashSet::new();
    for tile in ["board", "portrait", "landscape"]
        .iter()
        .filter_map(|key| layout[*key].as_array())
        .flatten()
    {
        if tile["pluginId"] == "system" && tile["widgetId"] == "photo" {
            let settings = &tile["settings"];
            if let Some(images) = settings["images"].as_array() {
                ids.extend(images.iter().filter_map(|image| image["id"].as_str()));
            } else if let Some(id) = settings["id"].as_str() {
                ids.insert(id);
            }
        }
    }
    ids
}

impl Database {
    pub fn load_dashboard(&self, id: &str) -> CoreResult<Value> {
        if id.is_empty() || id.len() > 128 {
            return Err(CoreError::new("INVALID_ARGUMENT", "主页 ID 无效"));
        }
        let connection = self.lock()?;
        let encoded: Option<String> = connection
            .query_row(
                "SELECT layouts FROM core_dashboards WHERE id=?1 AND deleted_at IS NULL",
                [id],
                |row| row.get(0),
            )
            .optional()?;
        encoded
            .map(|value| serde_json::from_str(&value).map_err(Into::into))
            .unwrap_or(Ok(json!({})))
    }

    #[cfg(test)]
    pub fn save_dashboard(&self, id: &str, layout: Value) -> CoreResult<Value> {
        self.write_dashboard(id, layout, None, Vec::new())
    }

    pub(crate) fn write_dashboard(
        &self,
        id: &str,
        layout: Value,
        data_dir: Option<&std::path::Path>,
        discarded_images: Vec<String>,
    ) -> CoreResult<Value> {
        if id.is_empty() || id.len() > 128 || !layout.is_object() {
            return Err(CoreError::new("INVALID_ARGUMENT", "主页布局格式无效"));
        }
        let _publication = self.lock_attachments()?;
        let mut connection = self.lock()?;
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let existing: Option<(String, i64, String)> = transaction
            .query_row(
                "SELECT created_at,version,layouts FROM core_dashboards WHERE id=?1",
                [id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .optional()?;
        let time = now();
        let mut paths = Vec::new();
        if ["board", "portrait", "landscape"]
            .iter()
            .any(|key| layout[*key].is_array())
        {
            let previous = existing
                .as_ref()
                .map(|(_, _, raw)| serde_json::from_str::<Value>(raw))
                .transpose()?
                .unwrap_or_default();
            let mut candidates = dashboard_images(&previous);
            // Also cover imports removed during editing before the first save.
            candidates.extend(discarded_images.iter().map(String::as_str));
            let live = dashboard_images(&layout);
            candidates.retain(|image| !live.contains(image));
            // A photo can be reused across orientations or dashboard IDs.
            // Check all surviving layouts in this transaction before reclaiming it.
            if !candidates.is_empty() {
                let mut statement = transaction.prepare(
                    "SELECT layouts FROM core_dashboards WHERE id<>?1 AND deleted_at IS NULL",
                )?;
                let rows = statement.query_map([id], |row| row.get::<_, String>(0))?;
                for row in rows {
                    let other: Value = serde_json::from_str(&row?)?;
                    for image in dashboard_images(&other) {
                        candidates.remove(image);
                    }
                    if candidates.is_empty() {
                        break;
                    }
                }
            }
            for image in candidates {
                let path: Option<String> = transaction.query_row(
                    "UPDATE core_attachments SET deleted_at=?2
                     WHERE id=?1 AND plugin_id='core.dashboard' AND deleted_at IS NULL RETURNING path",
                    params![image, time], |row| row.get(0),
                ).optional()?;
                if let Some(path) = path {
                    paths.push(path);
                }
            }
        }
        let base = existing
            .as_ref()
            .map(|(_, version, _)| *version)
            .unwrap_or(0);
        let row = json!({"id":id,"name":"主页","layouts":layout,"created_at":existing.map(|(created,_,_)|created).unwrap_or_else(||time.clone()),"updated_at":time,"deleted_at":null,"version":super::next_version(base)?});
        let table = dashboard_access()?;
        query::insert_row(&transaction, &table, row.as_object().unwrap(), true)?;
        sync::append_change(
            &transaction,
            "core.dashboard",
            &table,
            if base == 0 { "insert" } else { "update" },
            &row,
            base,
        )?;
        transaction.commit()?;
        if let Some(root) = data_dir {
            for path in paths {
                if let Err(error) =
                    crate::core::sync_core::remove_deleted_attachment_file(root, &connection, &path)
                {
                    log::warn!("Dashboard attachment pending reclamation: {}", error.code);
                }
            }
        }
        Ok(row["layouts"].clone())
    }

    /// Core-only permanent deletion, authorized by confirmation or trash retention.
    pub fn purge_record(&self, plugin_id: &str, logical: &str, id: &str) -> CoreResult<Value> {
        let mut connection = self.lock()?;
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let result = purge_in_transaction(&transaction, plugin_id, logical, id, &now())?;
        transaction.commit()?;
        Ok(result)
    }

    pub fn purge_expired_records(&self, at: chrono::DateTime<chrono::Utc>) -> CoreResult<usize> {
        let tables = {
            let conn = self.lock()?;
            let mut stmt=conn.prepare(
                "SELECT t.plugin_id,t.logical_name FROM core_plugin_tables t
                 JOIN core_plugins p ON p.id=t.plugin_id
                 JOIN core_plugin_permissions g ON g.plugin_id=t.plugin_id AND g.permission='storage.own'
                 WHERE p.installed=1 AND p.enabled=1 AND g.granted=1 AND
                 EXISTS(SELECT 1 FROM json_each(t.schema_json,'$.columns') c WHERE json_extract(c.value,'$.name')='purged_at')"
            )?;
            stmt.query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })?
            .collect::<Result<Vec<_>, _>>()?
        };
        let mut count = 0;
        for (plugin, logical) in tables {
            count += self.purge_expired_trash(&plugin, &logical, at)?;
        }
        Ok(count)
    }

    fn purge_expired_trash(
        &self,
        plugin: &str,
        logical: &str,
        at: chrono::DateTime<chrono::Utc>,
    ) -> CoreResult<usize> {
        let mut connection = self.lock()?;
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        super::ensure_active(&transaction, plugin)?;
        super::require_permission(&transaction, plugin, "storage.own")?;
        let table = query::access(&transaction, plugin, logical)?;
        let Some(rule) = &table.spec.retention else {
            return Ok(0);
        };
        let physical = &table.physical;
        let candidates = {
            let expiry = if table
                .spec
                .columns
                .iter()
                .any(|column| column.name == "trash_expires_at")
            {
                "trash_expires_at"
            } else {
                "NULL"
            };
            let mut statement = transaction.prepare(&format!(
                "SELECT id,deleted_at,{expiry} FROM {} WHERE deleted_at IS NOT NULL AND purged_at IS NULL ORDER BY deleted_at,id",
                quote(physical)
            ))?;
            statement
                .query_map([], |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, Option<String>>(2)?,
                    ))
                })?
                .collect::<Result<Vec<_>, _>>()?
        };
        let ids: Vec<String> = candidates
            .into_iter()
            .filter_map(|(id, deleted, stored)| {
                rule.expires(&deleted, stored.as_deref())
                    .filter(|expiry| *expiry <= at)
                    .map(|_| id)
            })
            .take(100)
            .collect();
        let time = at.to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
        for id in &ids {
            purge_in_transaction(&transaction, plugin, logical, id, &time)?;
        }
        transaction.commit()?;
        Ok(ids.len())
    }

    pub fn sync_conflicts(&self) -> CoreResult<Value> {
        let connection = self.lock()?;
        let mut statement=connection.prepare("SELECT id,plugin_id,table_name,record_id,payload,created_at,coalesce(json_extract(payload,'$.adoptionLocal'),0) FROM core_sync_conflicts WHERE resolved_at IS NULL ORDER BY created_at DESC")?;
        let mut result = Vec::new();
        for item in statement.query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, String>(4)?,
                row.get::<_, String>(5)?,
                row.get::<_, bool>(6)?,
            ))
        })? {
            let (id, plugin, physical, record, encoded, created, adoption_local) = item?;
            let change: crate::core::sync_core::SyncChange = serde_json::from_str(&encoded)?;
            let table = if physical == "core_dashboards" && plugin == "core.dashboard" {
                Some(dashboard_access()?)
            } else {
                let logical:Option<String>=connection.query_row("SELECT logical_name FROM core_plugin_tables WHERE physical_name=?1 AND plugin_id=?2",params![physical,plugin],|row|row.get(0)).optional()?;
                logical
                    .map(|logical| query::access(&connection, &plugin, &logical))
                    .transpose()?
            };
            let local = table
                .map(|table| {
                    query::read_rows(
                        &connection,
                        &table,
                        &json!({"where":{"id":record},"limit":1}),
                        true,
                        1,
                    )
                })
                .transpose()?
                .unwrap_or_default()
                .into_iter()
                .next()
                .unwrap_or(Value::Null);
            result.push(json!({"id":id,"pluginId":plugin,"tableName":physical,"recordId":record,"local":local,"remote":change.payload,"createdAt":created,"adoptionLocal":adoption_local}));
        }
        Ok(Value::Array(result))
    }

    pub fn resolve_sync_conflict(&self, id: &str, use_remote: bool) -> CoreResult<Value> {
        let mut connection = self.lock()?;
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let encoded: Option<String> = transaction
            .query_row(
                "SELECT payload FROM core_sync_conflicts WHERE id=?1 AND resolved_at IS NULL",
                [id],
                |row| row.get(0),
            )
            .optional()?;
        let encoded =
            encoded.ok_or_else(|| CoreError::new("CONFLICT_NOT_FOUND", "冲突不存在或已经解决"))?;
        let remote: crate::core::sync_core::SyncChange = serde_json::from_str(&encoded)?;
        let table = sync::conflict_table(&transaction, &remote)?;
        let (plugin, _) = sync::identity(&remote);
        let local_row = query::read_rows(
            &transaction,
            &table,
            &json!({"where":{"id":remote.record_id},"limit":1}),
            true,
            1,
        )?
        .into_iter()
        .next();
        let head: String = transaction.query_row(
            "SELECT revision FROM core_record_heads WHERE table_name=?1 AND record_id=?2",
            params![table.physical, remote.record_id],
            |row| row.get(0),
        )?;
        let local = if let Some(row) = local_row {
            row
        } else {
            sync::head_row(&transaction, &table, &head)?
        };
        let base = local["version"].as_i64().unwrap_or(0);
        let mut selected = if use_remote {
            sync::select_remote(&transaction, &table, &remote, &local)?
        } else {
            local.clone()
        };
        selected["version"] = json!(super::next_version(base)?);
        selected["updated_at"] = json!(now());
        if table.spec.retention.is_some() && !selected["purged_at"].is_null() {
            forget_retired(&transaction, plugin, &table.spec.name, &remote.record_id)?;
            scrub_fields(&table.spec, selected.as_object_mut().unwrap());
        } else if let Some(hook) = &table.spec.on_write {
            let mut fields = selected
                .as_object()
                .cloned()
                .ok_or_else(|| CoreError::new("INVALID_DATA", "冲突内容无效"))?;
            for key in ["id", "created_at", "updated_at", "deleted_at", "version"] {
                fields.remove(key);
            }
            if table.spec.retention.is_some() {
                fields.remove("purged_at");
                fields.remove("trash_expires_at");
            }
            let output = query::before_write(
                &transaction,
                plugin,
                &table,
                hook,
                json!({
                    "operation":"merge","table":table.spec.name,"id":local["id"],"before":local,"values":fields,"now":selected["updated_at"]
                }),
            )?;
            for (key, value) in output {
                selected[key] = value;
            }
        }
        query::project_before_update(&transaction, plugin, &table, &local)?;
        query::insert_row(
            &transaction,
            &table,
            selected
                .as_object()
                .ok_or_else(|| CoreError::new("INVALID_DATA", "冲突内容无效"))?,
            true,
        )?;
        query::index_record(&transaction, plugin, &table, &selected)?;
        let mut revisions = vec![head, remote.new_revision.clone()];
        {
            let mut statement=transaction.prepare("SELECT remote_revision FROM core_sync_conflicts WHERE table_name=?1 AND record_id=?2 AND resolved_at IS NULL")?;
            for revision in statement
                .query_map(params![table.physical, remote.record_id], |row| {
                    row.get::<_, String>(0)
                })?
            {
                revisions.push(revision?);
            }
        }
        revisions.sort();
        revisions.dedup();
        sync::append_resolving_change(
            &transaction,
            plugin,
            &table,
            if selected["deleted_at"].is_null() {
                "update"
            } else {
                "delete"
            },
            &selected,
            base,
            revisions,
        )?;
        transaction.execute("UPDATE core_sync_conflicts SET resolved_at=?3,resolution=?4 WHERE table_name=?1 AND record_id=?2 AND resolved_at IS NULL",params![table.physical,remote.record_id,now(),if use_remote{"remote"}else{"local"}])?;
        transaction.commit()?;
        Ok(selected)
    }
}
