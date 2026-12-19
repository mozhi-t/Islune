use super::*;
use crate::core::vault::VaultKey;

const COPY_SYNC_STATE: &str = "
    INSERT INTO main.core_sync_resolutions SELECT * FROM sync_source.core_sync_resolutions;
    INSERT INTO main.core_record_heads SELECT * FROM sync_source.core_record_heads;
    INSERT INTO main.core_sync_conflicts
    SELECT * FROM sync_source.core_sync_conflicts
    WHERE NOT coalesce(json_extract(payload,'$.adoptionLocal'),0);
    INSERT INTO main.core_sync_inbox SELECT * FROM sync_source.core_sync_inbox;
    INSERT INTO main.core_sync_cursors SELECT * FROM sync_source.core_sync_cursors;
";

fn invalid_baseline() -> CoreError {
    CoreError::new(
        "SYNC_BASELINE_UNAVAILABLE",
        "这份快照或备份无法用作同步起点",
    )
}

fn meta(connection: &Connection, key: &str) -> CoreResult<Option<String>> {
    Ok(connection
        .query_row("SELECT value FROM core_meta WHERE key=?1", [key], |row| {
            row.get(0)
        })
        .optional()?)
}

fn is_empty(connection: &Connection, merge_local: bool) -> CoreResult<bool> {
    let has_sync_state: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM core_sync_changes)
             OR EXISTS(SELECT 1 FROM core_sync_cursors WHERE sequence>0)
             OR EXISTS(SELECT 1 FROM core_sync_inbox)
             OR EXISTS(SELECT 1 FROM core_record_heads)",
        [],
        |row| row.get(0),
    )?;
    Ok(!has_sync_state && (merge_local || !Database::has_plugin_data(connection)?))
}

fn with_sync_source<T>(
    connection: &mut Connection,
    path: &Path,
    key: Option<&VaultKey>,
    action: impl FnOnce(&Connection) -> CoreResult<T>,
) -> CoreResult<T> {
    let path = path.to_str().ok_or_else(invalid_baseline)?;
    let key = key.map(cipher::raw_key);
    connection.execute(
        "ATTACH DATABASE ?1 AS sync_source KEY ?2",
        params![path, key.as_deref().map_or("", String::as_str)],
    )?;
    let result = (|| {
        let tx = connection.transaction()?;
        let value = action(&tx)?;
        tx.commit()?;
        Ok(value)
    })();
    if let Err(error) = connection.execute_batch("DETACH DATABASE sync_source") {
        log::warn!("Could not detach the temporary sync database: {error}");
    }
    result
}

fn copy_baseline(connection: &Connection, trim_history_payloads: bool) -> CoreResult<()> {
    let incomplete: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM sync_source.core_sync_changes WHERE synced_at IS NULL)
             OR EXISTS(SELECT 1 FROM sync_source.core_sync_received)
             OR EXISTS(SELECT 1 FROM sync_source.core_sync_history_repair)
             OR EXISTS(SELECT 1 FROM sync_source.core_sync_adoption_records)
             OR EXISTS(SELECT 1 FROM sync_source.core_meta WHERE key='sync_storage_seed')",
        [],
        |row| row.get(0),
    )?;
    if incomplete {
        return Err(invalid_baseline());
    }
    connection.execute(
        "INSERT INTO main.core_sync_changes(
            id,operation_id,device_id,sequence,plugin_id,table_name,record_id,action,payload,
            base_version,version,parent_revision,new_revision,schema_version,created_at,synced_at)
         SELECT id,operation_id,device_id,sequence,plugin_id,table_name,record_id,action,
            CASE WHEN ?1 AND new_revision NOT IN (SELECT revision FROM sync_source.core_record_heads)
                 THEN 'null' ELSE payload END,
            base_version,version,parent_revision,new_revision,schema_version,created_at,synced_at
         FROM sync_source.core_sync_changes",
        [trim_history_payloads],
    )?;
    connection.execute_batch(COPY_SYNC_STATE)?;
    // A backup may have been taken after upload, but before the device read back its own stream.
    connection.execute(
        "INSERT INTO main.core_sync_cursors(device_id,sequence,updated_at)
         SELECT c.device_id,max(c.sequence),?1 FROM sync_source.core_sync_changes c
         WHERE c.device_id=(SELECT value FROM sync_source.core_meta WHERE key='device_id')
         GROUP BY c.device_id
         ON CONFLICT(device_id) DO UPDATE SET sequence=max(sequence,excluded.sequence)",
        [now()],
    )?;
    // Verify coverage from durable operations and inbox entries, including snapshots of
    // older clients which could acknowledge operations before persisting their payloads.
    let missing: bool = connection.query_row(
        "WITH operations(device,sequence) AS (
             SELECT device_id,sequence FROM main.core_sync_changes
             UNION
             SELECT json_extract(payload,'$.device_id'),json_extract(payload,'$.sequence')
             FROM main.core_sync_inbox
         ), coverage AS (
             SELECT c.device_id,c.sequence,count(o.sequence) AS present
             FROM main.core_sync_cursors c LEFT JOIN operations o
             ON o.device=c.device_id AND o.sequence BETWEEN 1 AND c.sequence
             GROUP BY c.device_id,c.sequence
         )
         SELECT EXISTS(SELECT 1 FROM coverage WHERE sequence<>present)",
        [],
        |row| row.get(0),
    )?;
    if missing {
        return Err(invalid_baseline());
    }
    Ok(())
}

fn restore_records(connection: &Connection) -> CoreResult<()> {
    let mut statement = connection.prepare(
        "SELECT c.operation_id,c.device_id,c.sequence,c.plugin_id,c.table_name,c.record_id,
                c.action,c.payload,c.base_version,c.version,c.parent_revision,c.new_revision,
                c.created_at,c.schema_version,'[]'
         FROM main.core_record_heads h LEFT JOIN main.core_sync_changes c ON c.new_revision=h.revision
         ORDER BY c.plugin_id,c.table_name,c.record_id",
    )?;
    for row in statement.query_map([], change_from_row)? {
        let original = row?;
        validate_change(&original)?;
        let change = super::super::task_list::canonical_change(
            &super::super::fragments::canonical_change(&original),
        );
        let table = if change.plugin_id == "core.dashboard"
            && change.table_name == "core_dashboards"
        {
            super::super::records::dashboard_access()?
        } else {
            let registered: Option<(String, i64, Option<i64>)> = connection
                    .query_row(
                        "SELECT t.logical_name,t.schema_version,json_extract(p.schema_json,'$.syncFrom') FROM core_plugin_tables t
                 JOIN core_plugins p ON p.id=t.plugin_id
                 WHERE t.physical_name=?1 AND t.plugin_id=?2 AND p.installed=1",
                        params![change.table_name, change.plugin_id],
                        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
                    )
                    .optional()?;
            let (logical, version, sync_from) = registered.ok_or_else(invalid_baseline)?;
            if !compatible_schema(&change, version, sync_from) {
                return Err(invalid_baseline());
            }
            if change.plugin_id == super::super::fragments::PLUGIN && logical != "items" {
                continue;
            }
            query::access(connection, &change.plugin_id, &logical)?
        };
        let values = change.payload.as_object().ok_or_else(invalid_baseline)?;
        query::insert_row(connection, &table, values, true)?;
        query::index_record(connection, &change.plugin_id, &table, &change.payload)?;
    }
    Ok(())
}

fn restore_attachment_metadata(connection: &Connection) -> CoreResult<()> {
    let collision: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM main.core_attachments local
         JOIN sync_source.core_attachments remote USING(id)
         WHERE local.path<>remote.path OR local.sha256<>remote.sha256
            OR local.plugin_id<>remote.plugin_id)",
        [],
        |row| row.get(0),
    )?;
    if collision {
        return Err(invalid_baseline());
    }
    connection.execute_batch(
        "INSERT INTO main.core_attachments(id,plugin_id,name,path,mime_type,size,sha256,created_at,deleted_at)
         SELECT id,plugin_id,name,path,mime_type,size,sha256,created_at,deleted_at
         FROM sync_source.core_attachments WHERE true
         ON CONFLICT(id) DO UPDATE SET deleted_at=coalesce(core_attachments.deleted_at,excluded.deleted_at);",
    )?;
    Ok(())
}

impl Database {
    pub(crate) fn sync_bootstrap_method(&self) -> CoreResult<Option<String>> {
        meta(&*self.lock()?, "sync_bootstrap_method")
    }

    pub(crate) fn can_bootstrap_sync(&self, merge_local: bool) -> CoreResult<bool> {
        is_empty(&*self.lock()?, merge_local)
    }

    pub(crate) fn create_sync_snapshot(&self, path: &Path, object: &str) -> CoreResult<()> {
        let vault = self.vault.as_ref().ok_or_else(invalid_baseline)?;
        let main_path = self
            .lock()?
            .path()
            .map(str::to_owned)
            .ok_or_else(invalid_baseline)?;
        let snapshot = Database::initialize_keyed(path, vault.clone())?;
        let mut connection = snapshot.lock()?;
        with_sync_source(
            &mut connection,
            Path::new(&main_path),
            self.encrypted.then_some(vault.as_ref()),
            |tx| {
                copy_baseline(tx, true)?;
                tx.execute_batch(
                    "INSERT INTO main.core_meta(key,value)
                     SELECT key,value FROM sync_source.core_meta WHERE key='sync_storage_namespace';",
                )?;
                tx.execute(
                    "INSERT INTO main.core_meta(key,value) VALUES('sync_snapshot_object',?1)",
                    [object],
                )?;
                Ok(())
            },
        )?;
        // Publish only the self-contained, encrypted main file.
        connection.execute_batch("PRAGMA wal_checkpoint(TRUNCATE); PRAGMA journal_mode=DELETE;")?;
        Ok(())
    }

    pub(crate) fn import_sync_baseline(
        &self,
        path: &Path,
        snapshot_object: Option<&str>,
        merge_local: bool,
    ) -> CoreResult<()> {
        let vault = self.vault.as_ref().ok_or_else(invalid_baseline)?;
        let candidate = cipher::open_keyed(path, OpenFlags::SQLITE_OPEN_READ_ONLY, vault)?;
        cipher::check_vault(&candidate, vault)?;
        if let Some(object) = snapshot_object {
            if meta(&candidate, "sync_snapshot_object")?.as_deref() != Some(object) {
                return Err(invalid_baseline());
            }
            cipher::validate_page_authentication(&candidate)?;
            Self::validate_restore_source(&candidate)?;
        }
        let source_namespace = meta(&candidate, "sync_storage_namespace")?;
        let method = if snapshot_object.is_some() { "A" } else { "B" };
        drop(candidate);
        let mut connection = self.lock()?;
        with_sync_source(&mut connection, path, Some(vault), |tx| {
            if !is_empty(tx, merge_local)?
                || meta(tx, "sync_storage_namespace")? != source_namespace
            {
                return Err(invalid_baseline());
            }
            tx.execute("DELETE FROM main.core_sync_cursors WHERE sequence=0", [])?;
            copy_baseline(tx, false)?;
            restore_records(tx)?;
            if snapshot_object.is_none() {
                restore_attachment_metadata(tx)?;
            }
            tx.execute_batch(
                "INSERT INTO main.core_sync_bootstrap_cursors
                 SELECT device_id,sequence FROM main.core_sync_cursors;",
            )?;
            tx.execute(
                "INSERT INTO main.core_meta(key,value) VALUES('sync_bootstrap_method',?1)",
                [method],
            )?;
            Ok(())
        })
    }
}
