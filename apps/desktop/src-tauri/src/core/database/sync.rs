use std::{path::Path, time::Duration};

use rusqlite::{
    Connection, OpenFlags, OptionalExtension, TransactionBehavior, backup::Backup, params,
};
use serde_json::{Value, json};
use uuid::Uuid;

use super::{
    Database, cipher, now,
    query::{self, TableAccess},
    schema, settings,
};
use crate::core::{
    error::{CoreError, CoreResult},
    sync::types::{RemoteApplyOutcome, SyncChange},
};

#[cfg(not(target_os = "android"))]
mod adoption;
#[cfg(not(target_os = "android"))]
mod bootstrap;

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
    update_head(connection, &change)?;
    Ok(())
}

fn update_head(connection: &Connection, change: &SyncChange) -> CoreResult<()> {
    // When a head from an already archived range is replaced, only its lineage
    // is needed locally. Until then conflict resolution may need its row snapshot.
    connection.execute(
        "UPDATE core_sync_changes SET payload='null'
         WHERE new_revision=(SELECT revision FROM core_record_heads WHERE table_name=?1 AND record_id=?2)
         AND new_revision<>?3 AND synced_at IS NOT NULL AND payload<>'null'
         AND EXISTS (SELECT 1 FROM core_sync_compacted a WHERE a.device_id=core_sync_changes.device_id AND a.sequence>=core_sync_changes.sequence)",
        params![change.table_name,change.record_id,change.new_revision],
    )?;
    connection.execute("INSERT INTO core_record_heads(table_name,record_id,revision,tombstone) VALUES(?1,?2,?3,?4) ON CONFLICT(table_name,record_id) DO UPDATE SET revision=excluded.revision,tombstone=excluded.tombstone",params![change.table_name,change.record_id,change.new_revision,change.action=="delete"])?;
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
        let duplicate = transaction
            .query_row(
                "SELECT 1 FROM core_sync_changes WHERE operation_id=?1",
                [&change.operation_id],
                |_| Ok(()),
            )
            .optional()?
            .is_some();
        if duplicate {
            return Ok(RemoteApplyOutcome::Duplicate);
        }
        // A sequence may never be reused for different content, even after a device reconnects.
        if transaction
            .query_row(
                "SELECT 1 FROM core_sync_changes WHERE device_id=?1 AND sequence=?2",
                params![change.device_id, change.sequence],
                |_| Ok(()),
            )
            .optional()?
            .is_some()
        {
            return Err(CoreError::new(
                "INVALID_SYNC_CHANGE",
                "设备序号重复但操作不同",
            ));
        }
        let is_dashboard =
            change.plugin_id == "core.dashboard" && change.table_name == "core_dashboards";
        let registered: Option<(String, i64, bool, Option<i64>)> = if is_dashboard {
            Some(("dashboards".into(), 1, true, None))
        } else {
            transaction.query_row("SELECT t.logical_name,t.schema_version,p.installed AND ((json_extract(t.schema_json,'$.onIndex') IS NULL AND json_extract(p.schema_json,'$.procedures.upgradeRecord') IS NULL) OR (p.enabled=1 AND EXISTS(SELECT 1 FROM core_plugin_permissions g WHERE g.plugin_id=p.id AND g.permission='storage.own' AND g.granted=1))),json_extract(p.schema_json,'$.syncFrom') FROM core_plugin_tables t JOIN core_plugins p ON p.id=t.plugin_id WHERE t.plugin_id=?1 AND t.physical_name=?2",params![change.plugin_id,change.table_name],|row|Ok((row.get(0)?,row.get(1)?,row.get(2)?,row.get(3)?))).optional()?
        };
        let Some((logical, schema_version, true, sync_from)) = registered else {
            defer(&transaction, change, "plugin_unavailable")?;
            transaction.commit()?;
            return Ok(RemoteApplyOutcome::Deferred);
        };
        if !compatible_schema(change, schema_version, sync_from) {
            defer(&transaction, change, "schema_version_mismatch")?;
            transaction.commit()?;
            return Ok(RemoteApplyOutcome::Deferred);
        }
        let table = if is_dashboard {
            super::records::dashboard_access()?
        } else {
            query::access(&transaction, &change.plugin_id, &logical)?
        };
        let normalized = normalize_remote(&transaction, &table, change)?;
        let object = normalized
            .as_object()
            .ok_or_else(|| CoreError::new("INVALID_SYNC_CHANGE", "同步记录必须是对象"))?;
        query::validate_values(&table, object, true)?;
        let local: Option<String> = transaction
            .query_row(
                "SELECT revision FROM core_record_heads WHERE table_name=?1 AND record_id=?2",
                params![change.table_name, change.record_id],
                |row| row.get(0),
            )
            .optional()?;
        let time = now();
        let already_resolved:bool=transaction.query_row("SELECT EXISTS(SELECT 1 FROM core_sync_resolutions r JOIN core_sync_changes c ON c.operation_id=r.operation_id, json_each(r.resolved_revisions) resolved WHERE c.table_name=?1 AND c.record_id=?2 AND resolved.value=?3)",params![change.table_name,change.record_id,change.new_revision],|row|row.get(0))?;
        if already_resolved {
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
            transaction.execute("INSERT INTO core_sync_conflicts(id,operation_id,plugin_id,table_name,record_id,local_revision,remote_revision,payload,created_at) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9)",params![Uuid::new_v4().to_string(),change.operation_id,change.plugin_id,change.table_name,change.record_id,local,change.new_revision,serde_json::to_string(change)?,time])?;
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
            update_head(&transaction, change)?;
            transaction.execute(
                "DELETE FROM core_sync_inbox WHERE operation_id=?1",
                [&change.operation_id],
            )?;
            transaction.commit()?;
            return Ok(RemoteApplyOutcome::Applied);
        }
        query::insert_row(&transaction, &table, object, true)?;
        query::index_record(&transaction, &change.plugin_id, &table, &normalized)?;
        store_change(&transaction, change, Some(&time))?;
        update_head(&transaction, change)?;
        for revision in &change.resolved_revisions {
            transaction.execute("UPDATE core_sync_conflicts SET resolved_at=?2,resolution='remote-resolution' WHERE remote_revision=?1 AND resolved_at IS NULL",params![revision,time])?;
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
                 AND (i.received_at >= ?2 OR i.reason NOT IN ('plugin_unavailable','schema_version_mismatch'))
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

    pub fn replay_deferred_changes(&self) -> CoreResult<usize> {
        let changes = {
            let connection = self.lock()?;
            let mut statement = connection
                .prepare("SELECT payload FROM core_sync_inbox ORDER BY received_at LIMIT 1000")?;
            statement
                .query_map([], |row| row.get::<_, String>(0))?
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

    pub fn create_backup(&self, path: &Path) -> CoreResult<()> {
        if let Some(parent) = path
            .parent()
            .filter(|parent| !parent.as_os_str().is_empty())
        {
            std::fs::create_dir_all(parent)?;
        }
        let connection = self.lock()?;
        if connection
            .path()
            .is_some_and(|source| same_file(Path::new(source), path))
        {
            return Err(CoreError::new(
                "INVALID_ARGUMENT",
                "备份位置不能是当前数据库",
            ));
        }
        if let Some(vault) = self.vault.as_ref().filter(|_| self.encrypted) {
            let source = connection
                .path()
                .filter(|name| !name.is_empty())
                .ok_or_else(|| CoreError::new("DATABASE_UNAVAILABLE", "无法定位数据库"))?
                .to_owned();
            drop(connection);
            let reader =
                cipher::open_keyed(Path::new(&source), OpenFlags::SQLITE_OPEN_READ_ONLY, vault)?;
            reader.busy_timeout(Duration::from_secs(5))?;
            reader.execute_batch("BEGIN; SELECT count(*) FROM sqlite_schema;")?;
            return self.write_snapshot(&reader, path);
        }
        self.write_snapshot(&connection, path)
    }

    pub(super) fn write_snapshot(&self, source: &Connection, path: &Path) -> CoreResult<()> {
        self.write_snapshot_from(source, path, self.encrypted)
    }

    fn write_snapshot_from(
        &self,
        source: &Connection,
        path: &Path,
        source_encrypted: bool,
    ) -> CoreResult<()> {
        let parent = path
            .parent()
            .filter(|path| !path.as_os_str().is_empty())
            .unwrap_or(Path::new("."));
        let temporary = tempfile::NamedTempFile::new_in(parent)?;
        if let Some(vault) = self.vault.as_ref().filter(|_| !source_encrypted) {
            cipher::export_to(source, temporary.path(), Some(vault), |_| {})?;
        } else {
            let mut target = match &self.vault {
                Some(vault) => {
                    cipher::open_keyed(temporary.path(), OpenFlags::SQLITE_OPEN_READ_WRITE, vault)?
                }
                None => Connection::open(temporary.path())?,
            };
            target.execute_batch("PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL;")?;
            {
                let backup = Backup::new(source, &mut target)?;
                backup.run_to_completion(128, Duration::from_millis(2), None)?;
            }
            target.close().map_err(|(_, error)| error)?;
        }
        if let Some(vault) = &self.vault {
            let reopened =
                cipher::open_keyed(temporary.path(), OpenFlags::SQLITE_OPEN_READ_ONLY, vault)?;
            cipher::check_vault(&reopened, vault)?;
            cipher::validate_encrypted(&reopened)?;
        } else {
            cipher::validate(&Connection::open_with_flags(
                temporary.path(),
                OpenFlags::SQLITE_OPEN_READ_ONLY,
            )?)?;
        }
        temporary.as_file().sync_all()?;
        cipher::publish(temporary, path, false)?;
        Ok(())
    }

    #[cfg(test)]
    pub fn restore_from_backup(&self, path: &Path) -> CoreResult<()> {
        self.restore_with_safety(path, None, None)
    }

    pub(crate) fn restore_with_safety(
        &self,
        path: &Path,
        safety_created_at: Option<&str>,
        preferences_override: Option<&Value>,
    ) -> CoreResult<()> {
        let source = match &self.vault {
            Some(vault) => cipher::open_keyed(path, OpenFlags::SQLITE_OPEN_READ_ONLY, vault)?,
            None => Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?,
        };
        Self::validate_restore_source(&source)?;
        let packages = Self::local_packages(&*self.lock()?)?;
        let stage = if let Some(vault) = &self.vault {
            cipher::check_vault(&source, vault)?;
            let directory = tempfile::tempdir_in(path.parent().unwrap_or(Path::new(".")))?;
            let staged_path = directory.path().join("restore.db");
            self.write_snapshot_from(&source, &staged_path, true)?;
            let staged = Self::open_keyed(&staged_path, vault.clone())?;
            let _engines = super::procedures::Pool::for_restore(self, &staged)?;
            staged.restore_local_packages(&packages)?;
            Self::reset_restore_state(&mut *staged.lock()?, safety_created_at)?;
            cipher::validate(&*staged.lock()?)?;
            Some((staged, directory))
        } else {
            None
        };
        let mut connection = self.lock()?;
        if connection
            .path()
            .is_some_and(|active| same_file(Path::new(active), path))
        {
            return Err(CoreError::new(
                "INVALID_ARGUMENT",
                "恢复来源不能是当前数据库",
            ));
        }
        if Self::local_packages(&connection)? != packages {
            return Err(CoreError::new(
                "PLUGIN_CHANGED",
                "恢复期间本机插件发生变化，请重试",
            ));
        }
        // Include writes committed between packaging the archive and replacing the live data.
        if let Some(active) = connection.path().filter(|path| !path.is_empty()) {
            let safety_path =
                Path::new(active).with_file_name(format!("pre-restore-{}.db", Uuid::new_v4()));
            self.write_snapshot(&connection, &safety_path)?;
            log::info!("Pre-restore safety snapshot: {}", safety_path.display());
        }
        let sync_preferences = match preferences_override {
            Some(value) => value.clone(),
            None => settings::read_app(&connection, "sync.preferences")?,
        };
        // A backup must not opt this installation into development signing or previews.
        let developer_mode = settings::read_app(&connection, settings::DEVELOPER_MODE)? == true;
        let preview = settings::read_app(&connection, settings::DEVELOPER_PREVIEW)? == true;
        let restore_local_settings = |target: &Connection| -> CoreResult<()> {
            let time = now();
            settings::write_app(target, "sync.preferences", &sync_preferences, &time)?;
            settings::write_app(
                target,
                settings::DEVELOPER_MODE,
                &json!(developer_mode),
                &time,
            )?;
            settings::write_app(target, settings::DEVELOPER_PREVIEW, &json!(preview), &time)
        };
        {
            let mut staged_connection = stage
                .as_ref()
                .map(|(staged, _)| staged.lock())
                .transpose()?;
            if let Some(staged) = staged_connection.as_mut() {
                let tx = staged.transaction_with_behavior(TransactionBehavior::Immediate)?;
                restore_local_settings(&tx)?;
                let privacy_password: Option<String> = connection
                    .query_row(
                        "SELECT value FROM core_meta WHERE key=?1",
                        [super::PRIVACY_PASSWORD_KEY],
                        |row| row.get(0),
                    )
                    .optional()?;
                tx.execute(
                    "DELETE FROM core_meta WHERE key=?1",
                    [super::PRIVACY_PASSWORD_KEY],
                )?;
                if let Some(value) = privacy_password {
                    tx.execute(
                        "INSERT INTO core_meta(key,value) VALUES(?1,?2)",
                        params![super::PRIVACY_PASSWORD_KEY, value],
                    )?;
                }
                tx.commit()?;
            }
            let temporary = if let Some(staged) =
                staged_connection.as_deref().filter(|_| !self.encrypted)
            {
                let (_, directory) = stage.as_ref().expect("staged restore");
                let path = directory.path().join("restore-plain.db");
                std::fs::File::create(&path)?;
                cipher::export_to(staged, &path, None, |_| {})?;
                let plain = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
                cipher::validate(&plain)?;
                Some(plain)
            } else {
                None
            };
            let backup = Backup::new(
                temporary
                    .as_ref()
                    .or(staged_connection.as_deref())
                    .unwrap_or(&source),
                &mut connection,
            )?;
            backup.run_to_completion(128, Duration::from_millis(2), None)?;
        }
        Self::configure(&connection, self.encrypted)?;
        if stage.is_none() {
            schema::init_core(&connection)?;
            restore_local_settings(&connection)?;
            Self::reset_restore_state(&mut connection, safety_created_at)?;
            drop(connection);
            self.restore_local_packages(&packages)?;
        }
        Ok(())
    }

    pub(crate) fn validate_restore_source(source: &Connection) -> CoreResult<()> {
        source.execute_batch("PRAGMA trusted_schema=OFF; PRAGMA temp_store=MEMORY;")?;
        cipher::validate(source)?;
        let version: Option<String> = source
            .query_row(
                "SELECT value FROM core_meta WHERE key='core_schema_version'",
                [],
                |row| row.get(0),
            )
            .optional()?;
        if version.as_deref() != Some("1") {
            return Err(CoreError::new("INVALID_BACKUP", "备份数据库版本不受支持"));
        }
        let unsafe_objects: i64 = source.query_row(
            "SELECT count(*) FROM sqlite_schema WHERE type IN ('trigger','view')",
            [],
            |row| row.get(0),
        )?;
        if unsafe_objects > 0 {
            return Err(CoreError::new(
                "INVALID_BACKUP",
                "备份包含未经允许的数据库对象",
            ));
        }
        // Verify registry before replacing live data. No SQL supplied by a backup is executed.
        {
            let mut by_owner =
                std::collections::HashMap::<String, Vec<super::schema::TableSpec>>::new();
            let mut statement = source.prepare("SELECT t.physical_name,t.schema_json,p.db_namespace FROM core_plugin_tables t JOIN core_plugins p ON p.id=t.plugin_id")?;
            for item in statement.query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                ))
            })? {
                let (physical, encoded, namespace) = item?;
                schema::identifier(&physical)?;
                schema::identifier(&namespace)?;
                let table: super::schema::TableSpec = serde_json::from_str(&encoded)?;
                if physical.starts_with("core_")
                    || physical != format!("{namespace}_{}", table.name)
                {
                    return Err(CoreError::new("INVALID_BACKUP", "备份的数据表所有权不正确"));
                }
                by_owner.entry(namespace).or_default().push(table);
            }
            for tables in by_owner.into_values() {
                schema::normalize_schema(&json!({"schemaVersion":1,"tables":tables}))?;
            }
        }
        Ok(())
    }

    fn reset_restore_state(
        connection: &mut Connection,
        safety_created_at: Option<&str>,
    ) -> CoreResult<()> {
        let transaction = connection.transaction()?;
        transaction.execute("INSERT INTO core_meta(key,value) VALUES('device_id',?1) ON CONFLICT(key) DO UPDATE SET value=excluded.value",[Uuid::new_v4().to_string()])?;
        transaction.execute("INSERT INTO core_meta(key,value) VALUES('sync_sequence','0') ON CONFLICT(key) DO UPDATE SET value='0'",[])?;
        // Keep the snapshot's unuploaded operations with their original identity.
        // Later writes use the fresh identity, while these fill missing ancestors.
        Self::reset_sync_remote_state(&transaction)?;
        // Backup contents never grant a different device permission to publish files.
        transaction.execute("DELETE FROM core_plugin_data", [])?;
        if let Some(created_at) = safety_created_at {
            transaction.execute("INSERT INTO core_meta(key,value) VALUES('last_backup_at',?1) ON CONFLICT(key) DO UPDATE SET value=excluded.value", [created_at])?;
        }
        transaction.commit()?;
        Ok(())
    }

    pub(crate) fn reset_restored_workspace(&self) -> CoreResult<()> {
        self.restore_local_packages(&[])?;
        let mut connection = self.lock()?;
        Self::reset_restore_state(&mut connection, None)?;
        connection.execute(
            "DELETE FROM core_meta WHERE key=?1",
            [super::PRIVACY_PASSWORD_KEY],
        )?;
        Ok(())
    }

    fn reset_plugin_data_remote(connection: &Connection) -> CoreResult<()> {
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

/// Keep the authenticated envelope untouched, including its original version and payload.
pub(super) fn normalize_remote(
    c: &Connection,
    table: &query::TableAccess,
    change: &SyncChange,
) -> CoreResult<Value> {
    let mut record = change.payload.clone();
    if change.schema_version < table.schema_version && table.spec.derived != Some(true) {
        let extra = super::procedures::metadata(
            c,
            &change.plugin_id,
            "upgradeRecord",
            json!({"previousVersion":change.schema_version,"table":table.spec.name,"row":record}),
        )?;
        if let Some(fields) = extra.as_object() {
            query::validate_values(table, fields, false)?;
            if fields.contains_key("id") {
                return Err(CoreError::new("INVALID_SYNC_CHANGE", "不可修改同步标识"));
            }
            if let Some(row) = record.as_object_mut() {
                row.extend(fields.clone());
            }
        }
    }
    Ok(record)
}

fn compatible_schema(change: &SyncChange, schema_version: i64, sync_from: Option<i64>) -> bool {
    if let Some(minimum) = sync_from {
        return (minimum..=schema_version).contains(&change.schema_version);
    }
    change.schema_version == schema_version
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
         WHERE reason IN ('plugin_unavailable','schema_version_mismatch') AND EXISTS (
             SELECT 1 FROM core_plugins p WHERE p.installed=1 AND (?1 IS NULL OR p.id=?1)
             AND p.id=json_extract(CASE WHEN json_valid(payload) THEN payload ELSE '{}' END,'$.plugin_id')
         ) RETURNING operation_id",
    )?;
    let operations = wake
        .query_map([plugin], |row| row.get::<_, String>(0))?
        .collect::<Result<Vec<_>, _>>()?;
    let mut clear =
        connection.prepare("DELETE FROM core_sync_inbox_retry WHERE operation_id=?1")?;
    for operation in operations {
        clear.execute([operation])?;
    }
    Ok(())
}

fn same_file(first: &Path, second: &Path) -> bool {
    match (first.canonicalize(), second.canonicalize()) {
        (Ok(first), Ok(second)) => first == second,
        _ => first == second,
    }
}
