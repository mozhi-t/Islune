use std::{path::Path, time::Duration};

use rusqlite::{
    Connection, OpenFlags, OptionalExtension, TransactionBehavior, backup::Backup, params,
};
use serde_json::{Value, json};
use uuid::Uuid;

use super::{
    Database, cipher, now,
    query::{self, TableAccess},
    schema,
};
use crate::core::{
    error::{CoreError, CoreResult},
    sync::types::{RemoteApplyOutcome, SyncChange},
};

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
        let original = change;
        let canonical =
            super::task_list::canonical_change(&super::fragments::canonical_change(change));
        let change = &canonical;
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
        let registered: Option<(String, i64, bool)> = if is_dashboard {
            Some(("dashboards".into(), 1, true))
        } else {
            transaction.query_row("SELECT t.logical_name,t.schema_version,p.installed FROM core_plugin_tables t JOIN core_plugins p ON p.id=t.plugin_id WHERE t.plugin_id=?1 AND t.physical_name=?2",params![change.plugin_id,change.table_name],|row|Ok((row.get(0)?,row.get(1)?,row.get(2)?))).optional()?
        };
        let Some((logical, schema_version, true)) = registered else {
            defer(&transaction, original, "plugin_unavailable")?;
            transaction.commit()?;
            return Ok(RemoteApplyOutcome::Deferred);
        };
        // Notes v2-v5 only add fields/tables. Keep pending pre-upgrade changes
        // replayable; missing fields receive defaults without changing lineage.
        let compatible_notes = change.plugin_id == "official.notes"
            && matches!(schema_version, 2..=6)
            && (1..=schema_version).contains(&change.schema_version);
        let compatible_fragments = change.plugin_id == super::fragments::PLUGIN
            && matches!(schema_version, 2..=4)
            && (1..=schema_version).contains(&change.schema_version);
        if schema_version != change.schema_version
            && !compatible_notes
            && !compatible_fragments
            && !(change.plugin_id == super::task_list::PLUGIN
                && (1..schema_version).contains(&change.schema_version)
                && matches!(schema_version, 2 | 3))
        {
            defer(&transaction, original, "schema_version_mismatch")?;
            transaction.commit()?;
            return Ok(RemoteApplyOutcome::Deferred);
        }
        let table = if is_dashboard {
            super::records::dashboard_access()?
        } else {
            query::access(&transaction, &change.plugin_id, &logical)?
        };
        let object = change
            .payload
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
            store_change(&transaction, original, Some(&time))?;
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
            defer(&transaction, original, "missing_parent_revision")?;
            transaction.commit()?;
            return Ok(RemoteApplyOutcome::Deferred);
        }
        if local != change.parent_revision && !resolves_current {
            transaction.execute("INSERT INTO core_sync_conflicts(id,operation_id,plugin_id,table_name,record_id,local_revision,remote_revision,payload,created_at) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9)",params![Uuid::new_v4().to_string(),change.operation_id,change.plugin_id,change.table_name,change.record_id,local,change.new_revision,serde_json::to_string(change)?,time])?;
            store_change(&transaction, original, Some(&time))?;
            transaction.execute(
                "DELETE FROM core_sync_inbox WHERE operation_id=?1",
                [&change.operation_id],
            )?;
            transaction.commit()?;
            return Ok(RemoteApplyOutcome::Conflict);
        }
        // Legacy tag operations are retained as history; the current tag tables
        // are projections of item documents and cannot be overwritten remotely.
        if change.plugin_id == super::fragments::PLUGIN && logical != "items" {
            store_change(&transaction, original, Some(&time))?;
            update_head(&transaction, change)?;
            transaction.execute(
                "DELETE FROM core_sync_inbox WHERE operation_id=?1",
                [&change.operation_id],
            )?;
            transaction.commit()?;
            return Ok(RemoteApplyOutcome::Applied);
        }
        query::insert_row(&transaction, &table, object, true)?;
        query::index_record(&transaction, &change.plugin_id, &table, &change.payload)?;
        store_change(&transaction, original, Some(&time))?;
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
            let change: SyncChange = serde_json::from_str(&encoded)?;
            if self.apply_remote_change(&change)? == RemoteApplyOutcome::Applied {
                applied += 1;
            }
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
        let stage = if let Some(vault) = &self.vault {
            cipher::check_vault(&source, vault)?;
            let directory = tempfile::tempdir_in(path.parent().unwrap_or(Path::new(".")))?;
            let staged_path = directory.path().join("restore.db");
            self.write_snapshot_from(&source, &staged_path, true)?;
            let staged = Self::open_keyed(&staged_path, vault.clone())?;
            staged.seed_official_plugins()?;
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
        // Include writes committed between packaging the archive and replacing the live data.
        if let Some(active) = connection.path().filter(|path| !path.is_empty()) {
            let safety_path =
                Path::new(active).with_file_name(format!("pre-restore-{}.db", Uuid::new_v4()));
            self.write_snapshot(&connection, &safety_path)?;
            log::info!("Pre-restore safety snapshot: {}", safety_path.display());
        }
        let sync_preferences = match preferences_override {
            Some(value) => value.clone(),
            None => super::settings::read_app(&connection, "sync.preferences")?,
        };
        {
            let mut staged_connection = stage
                .as_ref()
                .map(|(staged, _)| staged.lock())
                .transpose()?;
            if let Some(staged) = staged_connection.as_mut() {
                let tx = staged.transaction_with_behavior(TransactionBehavior::Immediate)?;
                super::settings::write_app(&tx, "sync.preferences", &sync_preferences, &now())?;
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
            super::settings::write_app(&connection, "sync.preferences", &sync_preferences, &now())?;
            Self::reset_restore_state(&mut connection, safety_created_at)?;
            drop(connection);
            self.seed_official_plugins()?;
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
                schema::normalize_schema(&json!({"schemaVersion":1,"tables":[table]}))?;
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
        transaction.execute_batch("DELETE FROM core_sync_cursors; DELETE FROM core_sync_attachment_state; DELETE FROM core_sync_attachment_receipts;")?;
        if let Some(created_at) = safety_created_at {
            transaction.execute("INSERT INTO core_meta(key,value) VALUES('last_backup_at',?1) ON CONFLICT(key) DO UPDATE SET value=excluded.value", [created_at])?;
        }
        transaction.commit()?;
        Ok(())
    }

    pub(crate) fn reset_restored_workspace(&self) -> CoreResult<()> {
        Self::reset_restore_state(&mut *self.lock()?, None)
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
        || serde_json::to_vec(&change.payload)?.len() > 1024 * 1024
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

fn same_file(first: &Path, second: &Path) -> bool {
    match (first.canonicalize(), second.canonicalize()) {
        (Ok(first), Ok(second)) => first == second,
        _ => first == second,
    }
}
