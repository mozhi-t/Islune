use std::path::Path;

use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde_json::{Value, json};
use uuid::Uuid;

use super::{
    Database, now,
    query::{self, TableAccess},
    schema,
};
use crate::core::{
    error::{CoreError, CoreResult},
    sync_core::{RemoteApplyOutcome, SyncChange},
};

mod adoption;
mod bootstrap;
mod compat;
use compat::{Route, route};
pub(super) use compat::{identity, reconcile_conflicts, select_remote};

pub(crate) fn append_change(
    connection: &Connection,
    plugin_id: &str,
    table: &TableAccess,
    action: &str,
    row: &Value,
    base_version: i64,
) -> CoreResult<()> {
    append_resolving_change(
        connection,
        plugin_id,
        table,
        action,
        row,
        base_version,
        Vec::new(),
    )
}

pub(super) fn append_resolving_change(
    connection: &Connection,
    plugin_id: &str,
    table: &TableAccess,
    action: &str,
    row: &Value,
    base_version: i64,
    resolved_revisions: Vec<String>,
) -> CoreResult<()> {
    let operation_id = Uuid::new_v4().to_string();
    let device_id: String = connection.query_row(
        "SELECT value FROM core_meta WHERE key='device_id'",
        [],
        |row| row.get(0),
    )?;
    let sequence: i64 = connection.query_row(
        "SELECT CAST(value AS INTEGER) FROM core_meta WHERE key='sync_sequence'",
        [],
        |row| row.get(0),
    )?;
    let sequence = sequence
        .checked_add(1)
        .ok_or_else(|| CoreError::new("SYNC_SEQUENCE_EXHAUSTED", "设备变更序号已用尽"))?;
    let record_id = row["id"]
        .as_str()
        .ok_or_else(|| CoreError::new("INVALID_DATA", "记录缺少 ID"))?;
    let parent_revision: Option<String> = connection
        .query_row(
            "SELECT revision FROM core_record_heads WHERE table_name=?1 AND record_id=?2",
            params![table.physical, record_id],
            |row| row.get(0),
        )
        .optional()?;
    let change = SyncChange {
        operation_id: operation_id.clone(),
        device_id,
        sequence,
        plugin_id: plugin_id.into(),
        table_name: table.physical.clone(),
        record_id: record_id.into(),
        action: action.into(),
        payload: row.clone(),
        base_version,
        version: row["version"]
            .as_i64()
            .ok_or_else(|| CoreError::new("INVALID_RECORD_VERSION", "记录缺少有效版本"))?,
        parent_revision,
        new_revision: operation_id,
        created_at: now(),
        schema_version: table.schema_version,
        resolved_revisions,
    };
    store_change(connection, &change, None)?;
    connection.execute(
        "UPDATE core_meta SET value=?1 WHERE key='sync_sequence'",
        [sequence.to_string()],
    )?;
    update_head(connection, &change, &table.physical)?;
    Ok(())
}

fn update_head(connection: &Connection, change: &SyncChange, physical: &str) -> CoreResult<()> {
    // When a head from an already archived range is replaced, only its lineage
    // is needed locally. Until then conflict resolution may need its row snapshot.
    connection.execute(
        "UPDATE core_sync_changes SET payload='null'
         WHERE new_revision=(SELECT revision FROM core_record_heads WHERE table_name=?1 AND record_id=?2)
         AND new_revision<>?3 AND synced_at IS NOT NULL AND payload<>'null'
         AND EXISTS (SELECT 1 FROM core_sync_compacted a WHERE a.device_id=core_sync_changes.device_id AND a.sequence>=core_sync_changes.sequence)",
        params![physical,change.record_id,change.new_revision],
    )?;
    connection.execute("INSERT INTO core_record_heads(table_name,record_id,revision,tombstone) VALUES(?1,?2,?3,?4) ON CONFLICT(table_name,record_id) DO UPDATE SET revision=excluded.revision,tombstone=excluded.tombstone",params![physical,change.record_id,change.new_revision,change.action=="delete"])?;
    Ok(())
}

fn store_change(
    connection: &Connection,
    change: &SyncChange,
    synced_at: Option<&str>,
) -> CoreResult<()> {
    connection.execute("INSERT INTO core_sync_changes(id,operation_id,device_id,sequence,plugin_id,table_name,record_id,action,payload,base_version,version,parent_revision,new_revision,schema_version,created_at,synced_at) VALUES(?1,?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15)",params![change.operation_id,change.device_id,change.sequence,change.plugin_id,change.table_name,change.record_id,change.action,serde_json::to_string(&change.payload)?,change.base_version,change.version,change.parent_revision,change.new_revision,change.schema_version,change.created_at,synced_at])?;
    if !change.resolved_revisions.is_empty() {
        connection.execute(
            "INSERT INTO core_sync_resolutions(operation_id,resolved_revisions) VALUES(?1,?2)",
            params![
                change.operation_id,
                serde_json::to_string(&change.resolved_revisions)?
            ],
        )?;
    }
    Ok(())
}

fn change_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<SyncChange> {
    let encoded: String = row.get(7)?;
    let payload = serde_json::from_str(&encoded).map_err(|error| {
        rusqlite::Error::FromSqlConversionFailure(7, rusqlite::types::Type::Text, Box::new(error))
    })?;
    Ok(SyncChange {
        operation_id: row.get(0)?,
        device_id: row.get(1)?,
        sequence: row.get(2)?,
        plugin_id: row.get(3)?,
        table_name: row.get(4)?,
        record_id: row.get(5)?,
        action: row.get(6)?,
        payload,
        base_version: row.get(8)?,
        version: row.get(9)?,
        parent_revision: row.get(10)?,
        new_revision: row.get(11)?,
        created_at: row.get(12)?,
        schema_version: row.get(13)?,
        resolved_revisions: serde_json::from_str(&row.get::<_, String>(14)?).map_err(|error| {
            rusqlite::Error::FromSqlConversionFailure(
                14,
                rusqlite::types::Type::Text,
                Box::new(error),
            )
        })?,
    })
}

pub(super) fn conflict_table(c: &Connection, change: &SyncChange) -> CoreResult<Box<TableAccess>> {
    match route(c, change)? {
        Route::Active(table) => Ok(table),
        _ => Err(CoreError::new(
            "PLUGIN_UNAVAILABLE",
            "当前无法处理此版本的冲突记录，请更新并启用相关插件",
        )),
    }
}

pub(super) fn head_row(c: &Connection, table: &TableAccess, revision: &str) -> CoreResult<Value> {
    let change = c.query_row(
        "SELECT operation_id,device_id,sequence,plugin_id,table_name,record_id,action,payload,
        base_version,version,parent_revision,new_revision,created_at,schema_version,'[]'
        FROM core_sync_changes WHERE new_revision=?1",
        [revision],
        change_from_row,
    )?;
    compat::project(c, table, &change).map(|(row, _)| row)
}

impl Database {
    pub fn pending_sync_changes(&self) -> CoreResult<Vec<SyncChange>> {
        let connection = self.lock()?;
        let mut statement=connection.prepare("SELECT operation_id,device_id,sequence,plugin_id,table_name,record_id,action,payload,base_version,version,parent_revision,new_revision,created_at,schema_version,coalesce((SELECT resolved_revisions FROM core_sync_resolutions r WHERE r.operation_id=core_sync_changes.operation_id),'[]') FROM core_sync_changes WHERE synced_at IS NULL ORDER BY sequence LIMIT 1000")?;
        Ok(statement
            .query_map([], change_from_row)?
            .collect::<Result<Vec<_>, _>>()?)
    }

    pub fn mark_sync_uploaded(&self, operation_ids: &[String]) -> CoreResult<()> {
        let mut connection = self.lock()?;
        let transaction = connection.transaction()?;
        let time = now();
        for id in operation_ids {
            transaction.execute(
                "UPDATE core_sync_changes SET synced_at=?2 WHERE operation_id=?1",
                params![id, time],
            )?;
        }
        transaction.commit()?;
        Ok(())
    }

    pub fn apply_remote_change(&self, change: &SyncChange) -> CoreResult<RemoteApplyOutcome> {
        validate_change(change)?;
        let mut connection = self.lock()?;
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        if compat::duplicate(&transaction, change)? {
            transaction.execute(
                "DELETE FROM core_sync_inbox WHERE operation_id=?1",
                [&change.operation_id],
            )?;
            transaction.commit()?;
            return Ok(RemoteApplyOutcome::Duplicate);
        }
        let table = match route(&transaction, change)? {
            Route::Active(table) => table,
            Route::Deferred(reason) => {
                defer(&transaction, change, reason)?;
                transaction.commit()?;
                return Ok(RemoteApplyOutcome::Deferred);
            }
            Route::Retired(version) => {
                compat::archive(&transaction, change, version)?;
                store_change(&transaction, change, Some(&now()))?;
                transaction.execute(
                    "DELETE FROM core_sync_inbox WHERE operation_id=?1",
                    [&change.operation_id],
                )?;
                transaction.commit()?;
                return Ok(RemoteApplyOutcome::Applied);
            }
        };
        let (plugin, _) = identity(change);
        let (normalized, archive) = match compat::project(&transaction, &table, change) {
            Ok(row) => row,
            Err(err)
                if change.schema_version < table.schema_version && compat::recoverable(&err) =>
            {
                log::warn!("Deferred history conversion for {plugin}: {}", err.code);
                defer(&transaction, change, "schema_conversion_failed")?;
                transaction.commit()?;
                return Ok(RemoteApplyOutcome::Deferred);
            }
            Err(err) => return Err(err),
        };
        let local: Option<String> = transaction
            .query_row(
                "SELECT revision FROM core_record_heads WHERE table_name=?1 AND record_id=?2",
                params![table.physical, change.record_id],
                |row| row.get(0),
            )
            .optional()?;
        let time = now();
        if compat::already_resolved(&transaction, plugin, &table, change)? {
            // A resolution can arrive before one of the branches it references.
            // Preserve that late operation as history without reopening the conflict.
            store_change(&transaction, change, Some(&time))?;
            transaction.execute(
                "DELETE FROM core_sync_inbox WHERE operation_id=?1",
                [&change.operation_id],
            )?;
            transaction.commit()?;
            return Ok(RemoteApplyOutcome::Duplicate);
        }
        let resolves_current = local
            .as_ref()
            .is_some_and(|head| change.resolved_revisions.contains(head));
        if !resolves_current
            && change.parent_revision.is_some()
            && transaction
                .query_row(
                    "SELECT 1 FROM core_sync_changes WHERE new_revision=?1",
                    [&change.parent_revision],
                    |_| Ok(()),
                )
                .optional()?
                .is_none()
        {
            defer(&transaction, change, "missing_parent_revision")?;
            transaction.commit()?;
            return Ok(RemoteApplyOutcome::Deferred);
        }
        if local != change.parent_revision && !resolves_current {
            transaction.execute("INSERT INTO core_sync_conflicts(id,operation_id,plugin_id,table_name,record_id,local_revision,remote_revision,payload,created_at) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9)",params![Uuid::new_v4().to_string(),change.operation_id,plugin,table.physical,change.record_id,local,change.new_revision,serde_json::to_string(change)?,time])?;
            store_change(&transaction, change, Some(&time))?;
            transaction.execute(
                "DELETE FROM core_sync_inbox WHERE operation_id=?1",
                [&change.operation_id],
            )?;
            transaction.commit()?;
            return Ok(RemoteApplyOutcome::Conflict);
        }
        // Keep the remote operation in history without overwriting local projections.
        if table.spec.derived == Some(true) {
            store_change(&transaction, change, Some(&time))?;
            update_head(&transaction, change, &table.physical)?;
            transaction.execute(
                "DELETE FROM core_sync_inbox WHERE operation_id=?1",
                [&change.operation_id],
            )?;
            transaction.commit()?;
            return Ok(RemoteApplyOutcome::Applied);
        }
        transaction.execute_batch("SAVEPOINT remote_row;")?;
        if archive {
            compat::archive(&transaction, change, table.schema_version)?;
        }
        if let Err(error) = compat::apply_row(&transaction, plugin, &table, &normalized) {
            if compat::recoverable(&error)
                && (change.schema_version < table.schema_version
                    || matches!(
                        error.code.as_str(),
                        "PLUGIN_UNAVAILABLE" | "DATABASE_CONSTRAINT"
                    ))
            {
                transaction.execute_batch("ROLLBACK TO remote_row; RELEASE remote_row;")?;
                // A unique key may become available after another device's delete.
                // Keep retrying without blocking unrelated operations in this stream.
                let reason = if error.code == "DATABASE_CONSTRAINT" {
                    "constraint_conflict"
                } else {
                    "schema_conversion_failed"
                };
                defer(&transaction, change, reason)?;
                transaction.commit()?;
                return Ok(RemoteApplyOutcome::Deferred);
            }
            return Err(error);
        }
        transaction.execute_batch("RELEASE remote_row;")?;
        store_change(&transaction, change, Some(&time))?;
        update_head(&transaction, change, &table.physical)?;
        for revision in &change.resolved_revisions {
            transaction.execute("UPDATE core_sync_conflicts SET resolved_at=?2,resolution='remote-resolution' WHERE remote_revision=?1 AND resolved_at IS NULL AND plugin_id=?3 AND table_name=?4 AND record_id=?5",params![revision,time,plugin,table.physical,change.record_id])?;
        }
        transaction.execute(
            "DELETE FROM core_sync_inbox WHERE operation_id=?1",
            [&change.operation_id],
        )?;
        transaction.commit()?;
        Ok(RemoteApplyOutcome::Applied)
    }

    pub(crate) fn due_sync_inbox(&self) -> CoreResult<Vec<(String, String, u32)>> {
        let connection = self.lock()?;
        let now = chrono::Utc::now();
        let cutoff =
            (now - chrono::Duration::days(90)).to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
        // The cursor already acknowledged these payloads. Age only parks retries.
        // A relevant registry change wakes the original entry with its lineage intact.
        let mut statement = connection.prepare(
            "SELECT i.operation_id,i.payload,coalesce(r.attempts,0) FROM core_sync_inbox i
             LEFT JOIN core_sync_inbox_retry r USING(operation_id)
             WHERE (
                 (r.next_at IS NULL OR r.next_at <= ?1)
                 AND (i.received_at >= ?2 OR i.reason NOT IN ('plugin_unavailable','schema_version_mismatch','schema_conversion_failed'))
             ) OR (
                 i.reason='missing_parent_revision' AND EXISTS (
                     SELECT 1 FROM core_sync_changes c WHERE c.new_revision=
                         json_extract(CASE WHEN json_valid(i.payload) THEN i.payload ELSE '{}' END,'$.parent_revision')
                 ))
             ORDER BY CASE WHEN i.reason='plugin_registry_changed' THEN 0 ELSE coalesce(r.next_at,0) END,
                 i.received_at,i.operation_id LIMIT 1000",
        )?;
        Ok(statement
            .query_map(params![now.timestamp(), cutoff], |row| {
                Ok((row.get(0)?, row.get(1)?, row.get(2)?))
            })?
            .collect::<Result<Vec<_>, _>>()?)
    }

    pub(crate) fn delay_sync_inbox(&self, operation: &str, attempts: u32) -> CoreResult<()> {
        let delay = (60i64 << attempts.min(11)).min(86_400);
        self.lock()?.execute(
            "INSERT INTO core_sync_inbox_retry(operation_id,attempts,next_at) VALUES(?1,?2,?3)
             ON CONFLICT(operation_id) DO UPDATE SET attempts=excluded.attempts,next_at=excluded.next_at",
            params![operation, attempts.saturating_add(1), chrono::Utc::now().timestamp() + delay],
        )?;
        Ok(())
    }

    pub(crate) fn prepare_sync_history_repair(&self) -> CoreResult<()> {
        let mut connection = self.lock()?;
        let initialized: bool = connection.query_row(
            "SELECT EXISTS(SELECT 1 FROM core_meta WHERE key='sync_inbox_history_repair_v1')",
            [],
            |row| row.get(0),
        )?;
        if initialized {
            return Ok(());
        }
        let tx = connection.transaction()?;
        // Existing cursors prove these sequences were previously acknowledged.
        // Populate only holes with no applied change or retained inbox payload.
        tx.execute_batch(
            "WITH RECURSIVE
                inbox AS (
                    SELECT CASE WHEN json_valid(payload) THEN payload ELSE '{}' END AS payload
                    FROM core_sync_inbox
                ),
                present AS (
                    SELECT c.device_id,c.sequence FROM core_sync_cursors d
                    JOIN core_sync_changes c ON c.device_id=d.device_id AND c.sequence<=d.sequence
                    UNION
                    SELECT d.device_id,json_extract(i.payload,'$.sequence') FROM inbox i
                    JOIN core_sync_cursors d ON d.device_id=json_extract(i.payload,'$.device_id')
                    WHERE json_extract(i.payload,'$.sequence') BETWEEN 1 AND d.sequence
                ),
                edges AS (
                    SELECT device_id,sequence,lag(sequence,1,0) OVER (PARTITION BY device_id ORDER BY sequence) AS previous
                    FROM present
                ),
                ends AS (
                    SELECT d.device_id,d.sequence,coalesce(max(p.sequence),0) AS last_present
                    FROM core_sync_cursors d LEFT JOIN present p ON p.device_id=d.device_id
                    GROUP BY d.device_id
                ),
                missing(device_id,sequence,through) AS (
                    SELECT device_id,previous+1,sequence-1 FROM edges WHERE sequence-previous>1
                    UNION ALL
                    SELECT device_id,last_present+1,sequence FROM ends WHERE last_present<sequence
                    UNION ALL
                    SELECT device_id,sequence+1,through FROM missing WHERE sequence<through
                )
                INSERT OR IGNORE INTO core_sync_history_repair(device_id,sequence)
                SELECT device_id,sequence FROM missing;
             INSERT INTO core_sync_history_repair(device_id,sequence,operation_id)
                SELECT r.device_id,r.sequence,r.operation_id FROM core_sync_received r
                LEFT JOIN core_sync_inbox i USING(operation_id)
                LEFT JOIN core_sync_changes c USING(operation_id)
                WHERE i.operation_id IS NULL AND c.operation_id IS NULL
                ON CONFLICT(device_id,sequence) DO UPDATE SET operation_id=excluded.operation_id;
             INSERT INTO core_meta(key,value) VALUES('sync_inbox_history_repair_v1','1');",
        )?;
        wake_plugin_inbox(&tx, None)?;
        tx.commit()?;
        Ok(())
    }

    pub(crate) fn pending_sync_history_repairs(
        &self,
    ) -> CoreResult<Vec<(String, i64, Option<String>)>> {
        let connection = self.lock()?;
        let mut statement = connection.prepare(
            "SELECT device_id,sequence,operation_id FROM core_sync_history_repair WHERE next_at<=?1
             ORDER BY next_at,device_id,sequence LIMIT 128",
        )?;
        Ok(statement
            .query_map([chrono::Utc::now().timestamp()], |row| {
                Ok((row.get(0)?, row.get(1)?, row.get(2)?))
            })?
            .collect::<Result<Vec<_>, _>>()?)
    }

    pub(crate) fn finish_sync_history_repair(
        &self,
        device: &str,
        sequence: i64,
        repaired: bool,
    ) -> CoreResult<()> {
        let connection = self.lock()?;
        if repaired {
            connection.execute(
                "DELETE FROM core_sync_history_repair WHERE device_id=?1 AND sequence=?2",
                params![device, sequence],
            )?;
        } else {
            connection.execute(
                "UPDATE core_sync_history_repair SET next_at=?3 WHERE device_id=?1 AND sequence=?2",
                params![device, sequence, chrono::Utc::now().timestamp() + 300],
            )?;
        }
        Ok(())
    }

    // New devices may have no plugin tables yet. Their authenticated changes
    // are waiting in the inbox until the matching package registers its schema.
    pub(crate) fn synced_plugin_ids(&self) -> CoreResult<Vec<String>> {
        let connection = self.lock()?;
        let mut statement = connection.prepare(
            "WITH owners(id) AS (
                SELECT plugin_id FROM core_sync_changes WHERE synced_at IS NOT NULL
                UNION SELECT json_extract(CASE WHEN json_valid(payload) THEN payload END,'$.plugin_id')
                    FROM core_sync_inbox
                UNION SELECT plugin_id FROM core_plugin_data WHERE remote=1
                UNION SELECT CASE WHEN tile.type='object' THEN tile.value->>'pluginId' END
                    FROM core_dashboards d
                    JOIN core_record_heads h ON h.table_name='core_dashboards' AND h.record_id=d.id
                    JOIN core_sync_changes c ON c.new_revision=h.revision
                    CROSS JOIN json_each(CASE WHEN json_valid(d.layouts) THEN d.layouts END) layout
                    CROSS JOIN json_each(CASE WHEN layout.type='array' THEN layout.value END) tile
                    WHERE layout.key IN ('board','portrait','landscape')
                    AND d.deleted_at IS NULL AND c.synced_at IS NOT NULL
            )
            SELECT DISTINCT coalesce(aliases.value->>1, owners.id)
            FROM owners LEFT JOIN json_each(?1) aliases ON aliases.value->>0=owners.id
            WHERE typeof(owners.id)='text' AND owners.id NOT IN ('', 'core.dashboard', 'system')
            ORDER BY 1",
        )?;
        Ok(statement
            .query_map([compat::LEGACY_IDENTITIES], |row| row.get(0))?
            .collect::<Result<Vec<_>, _>>()?)
    }

    #[cfg(test)]
    pub fn replay_deferred_changes(&self) -> CoreResult<usize> {
        self.replay_pending_plugin(None)
    }

    // Other missing plugins must not occupy the entire first batch. The
    // scheduled retry queue retains the rest if the device has a large inbox.
    pub(crate) fn replay_pending_plugin(&self, plugin: Option<&str>) -> CoreResult<usize> {
        let changes = {
            let connection = self.lock()?;
            let mut statement = connection.prepare(
                "SELECT payload FROM core_sync_inbox
                 WHERE ?1 IS NULL OR
                     json_extract(CASE WHEN json_valid(payload) THEN payload END,'$.plugin_id') IN (
                         SELECT ?1 UNION SELECT value->>0 FROM json_each(?2) WHERE value->>1=?1
                     )
                 ORDER BY received_at,operation_id LIMIT 1000",
            )?;
            statement
                .query_map(params![plugin, compat::LEGACY_IDENTITIES], |row| {
                    row.get::<_, String>(0)
                })?
                .collect::<Result<Vec<_>, _>>()?
        };
        let mut applied = 0;
        for encoded in changes {
            let change = serde_json::from_str(&encoded)?;
            applied +=
                usize::from(self.apply_remote_change(&change)? == RemoteApplyOutcome::Applied);
        }
        Ok(applied)
    }

    pub(super) fn reset_plugin_data_remote(connection: &Connection) -> CoreResult<()> {
        // Catalog ETags, pending reads and object cleanup belong to a single
        // storage namespace, even when both buckets share the same vault key.
        connection.execute_batch(
            "DELETE FROM core_plugin_data_files;
             DELETE FROM core_plugin_data_gc;
             UPDATE core_plugin_data SET remote=0,etag=NULL,preset=NULL,preset_version=NULL,download_all=NULL,
                 remote_count=0,remote_bytes=0,token=hex(randomblob(16)) WHERE remote=1;",
        )?;
        Ok(())
    }

    pub(crate) fn reset_sync_remote_state(connection: &Connection) -> CoreResult<()> {
        Self::reset_plugin_data_remote(connection)?;
        connection.execute_batch(
            "DELETE FROM core_sync_cursors;
             DELETE FROM core_sync_received;
             DELETE FROM core_sync_history_repair;
             DELETE FROM core_sync_compacted;
             DELETE FROM core_sync_bootstrap_cursors;
             DELETE FROM core_sync_attachment_state;
             DELETE FROM core_sync_attachment_receipts;
             DELETE FROM core_sync_attachment_catalogs;
             DELETE FROM core_sync_attachment_legacy;
             DELETE FROM core_sync_attachment_objects;
             DELETE FROM core_sync_attachment_gc;
             DELETE FROM core_sync_attachment_tombstones;
             DELETE FROM core_meta WHERE key='last_sync_issues';
             DELETE FROM core_meta WHERE key='sync_bootstrap_method';
             DELETE FROM core_meta WHERE key='last_cloud_backup_at';
             DELETE FROM core_meta WHERE key LIKE 'sync_attachment_legacy:%';",
        )?;
        Ok(())
    }
}

fn validate_change(change: &SyncChange) -> CoreResult<()> {
    if change.operation_id.is_empty()
        || change.operation_id.len() > 128
        || change.device_id.is_empty()
        || change.device_id.len() > 128
        || change.record_id.is_empty()
        || change.record_id.len() > 256
        || change.sequence < 1
        || change.schema_version < 1
        || change.plugin_id.is_empty()
        || change.plugin_id.len() > 128
        || change
            .parent_revision
            .as_ref()
            .is_some_and(|revision| revision.is_empty() || revision.len() > 128)
        || change.new_revision != change.operation_id
        || change.version < 1
        || change.base_version < 0
        || Some(change.version) != change.base_version.checked_add(1)
        || change.resolved_revisions.len() > 128
        || change
            .resolved_revisions
            .iter()
            .any(|revision| revision.is_empty() || revision.len() > 128)
        || !["insert", "update", "delete"].contains(&change.action.as_str())
        || (!(change.plugin_id == "core.dashboard" && change.table_name == "core_dashboards")
            && serde_json::to_vec(&change.payload)?.len() > 1024 * 1024)
    {
        return Err(CoreError::new("INVALID_SYNC_CHANGE", "同步变更内容无效"));
    }
    schema::identifier(&change.table_name)?;
    if (change.table_name.starts_with("core_")
        && !(change.plugin_id == "core.dashboard" && change.table_name == "core_dashboards"))
        || change.payload["id"].as_str() != Some(&change.record_id)
        || change.payload["version"].as_i64() != Some(change.version)
        || !change.payload["created_at"].is_string()
        || !change.payload["updated_at"].is_string()
        || ((change.action == "delete") != change.payload["deleted_at"].is_string())
    {
        return Err(CoreError::new(
            "INVALID_SYNC_CHANGE",
            "同步记录身份、版本或删除状态无效",
        ));
    }
    Ok(())
}

fn defer(connection: &Connection, change: &SyncChange, reason: &str) -> CoreResult<()> {
    connection.execute("INSERT INTO core_sync_inbox(operation_id,payload,reason,received_at) VALUES(?1,?2,?3,?4) ON CONFLICT(operation_id) DO UPDATE SET reason=excluded.reason",params![change.operation_id,serde_json::to_string(change)?,reason,now()])?;
    Ok(())
}

pub(super) fn wake_plugin_inbox(connection: &Connection, plugin: Option<&str>) -> CoreResult<()> {
    let mut wake = connection.prepare(
        "UPDATE core_sync_inbox SET reason='plugin_registry_changed'
         WHERE reason IN ('plugin_unavailable','schema_version_mismatch','schema_conversion_failed','constraint_conflict') AND EXISTS (
             SELECT 1 FROM core_plugins p WHERE p.installed=1 AND (?1 IS NULL OR p.id=?1)
             AND json_extract(CASE WHEN json_valid(payload) THEN payload END,'$.plugin_id') IN (
                 SELECT p.id UNION ALL SELECT value->>0 FROM json_each(?2) WHERE value->>1=p.id
             )
         ) RETURNING operation_id",
    )?;
    let operations = wake
        .query_map(params![plugin, compat::LEGACY_IDENTITIES], |row| {
            row.get::<_, String>(0)
        })?
        .collect::<Result<Vec<_>, _>>()?;
    let mut clear =
        connection.prepare("DELETE FROM core_sync_inbox_retry WHERE operation_id=?1")?;
    for operation in operations {
        clear.execute([operation])?;
    }
    Ok(())
}
