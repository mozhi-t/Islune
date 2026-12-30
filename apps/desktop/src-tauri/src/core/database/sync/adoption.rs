use super::*;

const DASHBOARD: &str = "core.dashboard";
const DASHBOARD_ROWS: &str = "WHERE layouts <> '{}' OR deleted_at IS NOT NULL
    OR EXISTS(SELECT 1 FROM core_record_heads WHERE table_name='core_dashboards' AND record_id=core_dashboards.id)";
const STORAGE_SEED: &str = "sync_storage_seed";
const STORAGE_NAMESPACE: &str = "sync_storage_namespace";

fn plugin_tables(connection: &Connection) -> CoreResult<Vec<(String, TableAccess)>> {
    let mut statement = connection.prepare(
        "SELECT plugin_id,logical_name FROM core_plugin_tables ORDER BY plugin_id,logical_name",
    )?;
    statement
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })?
        .map(|result| {
            let (plugin, logical) = result?;
            let table = query::access(connection, &plugin, &logical)?;
            schema::identifier(&table.physical)?;
            Ok((plugin, table))
        })
        .collect()
}

impl Database {
    pub(crate) fn has_local_plugin_data(&self) -> CoreResult<bool> {
        let connection = self.lock()?;
        Self::has_plugin_data(&connection)
    }

    pub(crate) fn has_plugin_data(connection: &Connection) -> CoreResult<bool> {
        for (_, table) in plugin_tables(connection)? {
            let sql = format!(
                "SELECT EXISTS(SELECT 1 FROM {})",
                schema::quote(&table.physical)
            );
            if connection.query_row(&sql, [], |row| row.get::<_, bool>(0))? {
                return Ok(true);
            }
        }
        Ok(connection.query_row(
            "SELECT EXISTS(SELECT 1 FROM core_attachments WHERE deleted_at IS NULL)
               OR EXISTS(SELECT 1 FROM core_sync_adoption_records)
               OR EXISTS(SELECT 1 FROM core_retired_data)
               OR EXISTS(SELECT 1 FROM core_plugin_storage)
               OR EXISTS(SELECT 1 FROM core_plugin_data)
               OR EXISTS(SELECT 1 FROM core_dashboards WHERE layouts <> '{}' OR deleted_at IS NOT NULL)",
            [],
            |row| row.get(0),
        )?)
    }

    pub(crate) fn stage_storage_adoption(connection: &Connection, merge: bool) -> CoreResult<()> {
        if merge
            && connection
                .prepare("SELECT 1 FROM core_sync_adoption_records LIMIT 1")?
                .exists([])?
        {
            return Err(CoreError::new(
                "STORAGE_MERGE_PENDING",
                "上一次合并仍有未处理的本地数据，已保留原记录",
            ));
        }
        if merge {
            stage_records(
                connection,
                DASHBOARD,
                &super::super::records::dashboard_access()?,
                DASHBOARD_ROWS,
            )?;
        }
        // Leave dashboard rows in place for widget foreign keys. Reset them to
        // placeholders so the first cloud revision can apply over them.
        connection.execute_batch(
            "UPDATE core_dashboards SET name='主页', layouts='{}', deleted_at=NULL, version=1;",
        )?;
        for (plugin, table) in plugin_tables(connection)? {
            let physical = schema::quote(&table.physical);
            // Derived rows are rebuilt when the source record is applied.
            if merge && table.spec.derived != Some(true) {
                stage_records(connection, &plugin, &table, "")?;
            }
            connection.execute(&format!("DELETE FROM {physical}"), [])?;
        }
        if !merge {
            connection.execute_batch(
                "DELETE FROM core_sync_adoption_records;
                 DELETE FROM core_attachments;
                 DELETE FROM core_plugin_storage;
                 DELETE FROM core_retired_data;
                 DELETE FROM core_plugin_data;
                 DELETE FROM core_resource_links;
                 DELETE FROM core_notification_jobs;
                 DELETE FROM core_notifications;",
            )?;
        } else {
            // Keep local folders discoverable, but require fresh approval to
            // publish them into a different vault.
            connection.execute(
                "UPDATE core_plugin_data SET sync='local',token=hex(randomblob(16))
                 WHERE sync IN ('enabled','pending')",
                [],
            )?;
        }
        connection.execute_batch(
            "DELETE FROM core_search;
             DELETE FROM core_search_keys;
             DELETE FROM core_sync_conflicts;
             DELETE FROM core_sync_inbox_retry;
             DELETE FROM core_sync_inbox;
             DELETE FROM core_sync_resolutions;
             DELETE FROM core_record_heads;
             DELETE FROM core_sync_changes;
             DELETE FROM core_meta WHERE key IN ('last_sync_at','sync_inbox_history_repair_v1','sync_storage_seed','sync_storage_namespace');",
        )?;
        connection.execute(
            "UPDATE core_meta SET value=?1 WHERE key='device_id'",
            [Uuid::new_v4().to_string()],
        )?;
        connection.execute(
            "UPDATE core_meta SET value='0' WHERE key='sync_sequence'",
            [],
        )?;
        Self::reset_sync_remote_state(connection)
    }

    pub(crate) fn storage_merge_pending(&self) -> CoreResult<bool> {
        Ok(self.lock()?.query_row(
            "SELECT EXISTS(SELECT 1 FROM core_sync_adoption_records)",
            [],
            |row| row.get(0),
        )?)
    }

    pub(crate) fn storage_seed_device(&self) -> CoreResult<Option<String>> {
        Ok(self
            .lock()?
            .query_row(
                "SELECT value FROM core_meta WHERE key=?1",
                [STORAGE_SEED],
                |row| row.get(0),
            )
            .optional()?)
    }

    pub(crate) fn finish_storage_seed(&self, device: &str) -> CoreResult<()> {
        self.lock()?.execute(
            "DELETE FROM core_meta WHERE key=?1 AND value=?2",
            params![STORAGE_SEED, device],
        )?;
        Ok(())
    }

    pub(crate) fn join_storage_namespace(
        &self,
        seed: &str,
        has_remote_stream: bool,
    ) -> CoreResult<()> {
        let mut connection = self.lock()?;
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let known: Option<String> = transaction
            .query_row(
                "SELECT value FROM core_meta WHERE key=?1",
                [STORAGE_NAMESPACE],
                |row| row.get(0),
            )
            .optional()?;
        if known.as_deref() == Some(seed) {
            return Ok(());
        }
        if !has_remote_stream {
            let (pending, prior_uploads): (bool, bool) = transaction.query_row(
                "SELECT EXISTS(SELECT 1 FROM core_sync_changes WHERE synced_at IS NULL),
                        EXISTS(SELECT 1 FROM core_sync_changes
                               WHERE device_id=(SELECT value FROM core_meta WHERE key='device_id')
                               AND synced_at IS NOT NULL)
                        OR EXISTS(SELECT 1 FROM core_sync_changes
                                  WHERE device_id<>(SELECT value FROM core_meta WHERE key='device_id')
                                  AND synced_at IS NULL)",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )?;
            if pending && prior_uploads {
                return Err(CoreError::new(
                    "STORAGE_NAMESPACE_LOCAL_PENDING",
                    "本机还有未上传的记录。请先切回原存储源上传这些记录，再接入新位置。",
                ));
            }
            if !pending {
                rotate_sync_device(&transaction, &Uuid::new_v4().to_string())?;
            }
        }
        Self::reset_plugin_data_remote(&transaction)?;
        set_storage_namespace(&transaction, seed)?;
        transaction.commit()?;
        Ok(())
    }

    pub(crate) fn queue_storage_seed(&self, device: &str) -> CoreResult<()> {
        let mut connection = self.lock()?;
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let current: String = transaction.query_row(
            "SELECT value FROM core_meta WHERE key='device_id'",
            [],
            |row| row.get(0),
        )?;
        let queued: Option<String> = transaction
            .query_row(
                "SELECT value FROM core_meta WHERE key=?1",
                [STORAGE_SEED],
                |row| row.get(0),
            )
            .optional()?;
        transaction.execute(
            "INSERT INTO core_meta(key,value) VALUES(?1,?2) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
            params![STORAGE_SEED, device],
        )?;
        if current == device || queued.as_deref() == Some(device) {
            set_storage_namespace(&transaction, device)?;
            transaction.commit()?;
            return Ok(());
        }
        let deferred: bool =
            transaction.query_row("SELECT EXISTS(SELECT 1 FROM core_sync_inbox)", [], |row| {
                row.get(0)
            })?;
        if deferred {
            return Err(CoreError::new(
                "STORAGE_SEED_REMOTE_PENDING",
                "本机还有未应用的远端记录。请先切回原存储源处理这些记录，再迁移到空桶。",
            ));
        }
        Self::reset_sync_remote_state(&transaction)?;
        rotate_sync_device(&transaction, device)?;
        transaction.execute(
            "DELETE FROM core_meta WHERE key IN ('last_sync_at','sync_inbox_history_repair_v1')",
            [],
        )?;
        // The new stream contains the current record state. Keep the old revisions for
        // local conflict resolution, and retire their uploads for the new location.
        transaction.execute(
            "UPDATE core_sync_changes SET synced_at=?1 WHERE synced_at IS NULL",
            [now()],
        )?;
        for (plugin, table) in plugin_tables(&transaction)? {
            if table.spec.derived != Some(true) {
                queue_seed_records(&transaction, &plugin, &table, "")?;
            }
        }
        queue_seed_records(
            &transaction,
            DASHBOARD,
            &super::super::records::dashboard_access()?,
            DASHBOARD_ROWS,
        )?;
        set_storage_namespace(&transaction, device)?;
        transaction.commit()?;
        Ok(())
    }

    /// Merge independent records even if a different plugin has newer wire
    /// data or needs an engine. A parked row retains its original local copy.
    pub(crate) fn merge_storage_adoption(&self) -> CoreResult<usize> {
        let mut connection = self.lock()?;
        let mut tx = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let mut deferred = 0;
        let mut cursor = (String::new(), String::new(), String::new());
        loop {
            let row: Option<(String, String, String, String)> = tx
                .prepare_cached(
                    "SELECT plugin_id,table_name,record_id,payload FROM core_sync_adoption_records
                 WHERE (plugin_id,table_name,record_id)>(?1,?2,?3)
                 ORDER BY plugin_id,table_name,record_id LIMIT 1",
                )?
                .query_row(params![cursor.0, cursor.1, cursor.2], |r| {
                    Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))
                })
                .optional()?;
            let Some((plugin, logical, id, encoded)) = row else {
                break;
            };
            cursor = (plugin, logical, id);
            let (plugin, logical, id) = &cursor;
            let table = if plugin == DASHBOARD {
                super::super::records::dashboard_access()?
            } else {
                query::access(&tx, plugin, logical)?
            };
            if compat::pending_for_record(&tx, plugin, &table, id)?
                || (table.spec.on_index.is_some() && compat::active_schema(&tx, plugin)?.is_none())
            {
                deferred += 1;
                continue;
            }
            let savepoint = tx.savepoint()?;
            match merge_adoption_record(&savepoint, plugin, &table, id, &encoded) {
                Ok(()) => {
                    savepoint.execute(
                        "DELETE FROM core_sync_adoption_records WHERE plugin_id=?1 AND table_name=?2 AND record_id=?3",
                        params![plugin,logical,id],
                    )?;
                    savepoint.commit()?;
                }
                Err(err) if compat::recoverable(&err) => {
                    // Roll back partially updated projections, including onIndex writes.
                    savepoint.finish()?;
                    deferred += 1;
                }
                Err(err) => return Err(err),
            }
        }
        tx.commit()?;
        Ok(deferred)
    }
}

fn merge_adoption_record(
    db: &Connection,
    plugin: &str,
    table: &TableAccess,
    id: &str,
    encoded: &str,
) -> CoreResult<()> {
    let dashboard = plugin == DASHBOARD;
    let mut local: Value = serde_json::from_str(encoded)?;
    if local["id"].as_str() != Some(id) {
        return Err(schema::invalid("暂存记录标识不一致"));
    }
    let cloud = query::read_rows(db, table, &json!({"where":{"id":id},"limit":1}), true, 1)?.pop();
    let head: Option<String> = db
        .query_row(
            "SELECT revision FROM core_record_heads WHERE table_name=?1 AND record_id=?2",
            params![table.physical, id],
            |row| row.get(0),
        )
        .optional()?;
    if (!dashboard || head.is_some())
        && cloud
            .as_ref()
            .is_some_and(|cloud| same_plugin_data(cloud, &local))
    {
        return Ok(());
    }
    if let Some(head) = head {
        return save_adoption_conflict(db, plugin, table, id, &head, local);
    }
    if cloud.is_some() && !dashboard {
        return Err(CoreError::new(
            "STORAGE_MERGE_UNTRACKED",
            "此记录缺少同步版本，迁移前的记录仍保留",
        ));
    }
    local["version"] = json!(1);
    let action = if local["deleted_at"].is_null() {
        "insert"
    } else {
        "delete"
    };
    query::insert_row(db, table, local.as_object().unwrap(), dashboard)?;
    query::index_record(db, plugin, table, &local)?;
    append_change(db, plugin, table, action, &local, 0)
}

fn rotate_sync_device(connection: &Connection, device: &str) -> CoreResult<()> {
    connection.execute(
        "UPDATE core_meta SET value=?1 WHERE key='device_id'",
        [device],
    )?;
    connection.execute(
        "UPDATE core_meta SET value='0' WHERE key='sync_sequence'",
        [],
    )?;
    Ok(())
}

fn set_storage_namespace(connection: &Connection, seed: &str) -> CoreResult<()> {
    connection.execute(
        "INSERT INTO core_meta(key,value) VALUES(?1,?2) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        params![STORAGE_NAMESPACE, seed],
    )?;
    Ok(())
}

fn stage_records(
    connection: &Connection,
    plugin: &str,
    table: &TableAccess,
    filter: &str,
) -> CoreResult<()> {
    visit_records(connection, table, filter, |row| {
        connection.execute(
            "INSERT INTO core_sync_adoption_records VALUES(?1,?2,?3,?4)",
            params![
                plugin,
                table.spec.name,
                row["id"].as_str(),
                serde_json::to_string(&row)?
            ],
        )?;
        Ok(())
    })
}

fn visit_records(
    connection: &Connection,
    table: &TableAccess,
    filter: &str,
    mut visit: impl FnMut(Value) -> CoreResult<()>,
) -> CoreResult<()> {
    let columns = table
        .spec
        .columns
        .iter()
        .map(|column| schema::quote(&column.name))
        .collect::<Vec<_>>()
        .join(",");
    let physical = schema::quote(&table.physical);
    let mut statement =
        connection.prepare(&format!("SELECT {columns} FROM {physical} {filter}"))?;
    for row in statement.query_map([], |row| query::row_values(row, &table.spec))? {
        visit(row?)?;
    }
    Ok(())
}

fn queue_seed_records(
    connection: &Connection,
    plugin: &str,
    table: &TableAccess,
    filter: &str,
) -> CoreResult<()> {
    let physical = schema::quote(&table.physical);
    let tombstones = {
        let mut statement = connection.prepare(&format!(
            "SELECT h.revision FROM core_record_heads h JOIN core_sync_changes c ON c.new_revision=h.revision
             WHERE h.table_name=?1 AND h.tombstone=1 AND NOT EXISTS(SELECT 1 FROM {physical} t WHERE t.id=h.record_id)"
        ))?;
        statement
            .query_map([&table.physical], |row| row.get::<_, String>(0))?
            .collect::<Result<Vec<_>, _>>()?
    };
    let send = |row: Value| {
        let version = row["version"]
            .as_i64()
            .filter(|version| *version > 0)
            .ok_or_else(|| CoreError::new("INVALID_RECORD_VERSION", "记录缺少有效版本"))?;
        if plugin != DASHBOARD && serde_json::to_vec(&row)?.len() > 1024 * 1024 {
            return Err(CoreError::new(
                "INVALID_SYNC_CHANGE",
                "有记录超过单条同步大小限制，无法初始化存储桶",
            ));
        }
        let record = row["id"]
            .as_str()
            .ok_or_else(|| CoreError::new("INVALID_DATA", "记录缺少 ID"))?;
        let ancestry = {
            let mut statement = connection.prepare(
                "WITH RECURSIVE ancestors(revision) AS (
                    SELECT revision FROM core_record_heads WHERE table_name=?1 AND record_id=?2
                    UNION
                    SELECT c.parent_revision FROM core_sync_changes c JOIN ancestors a ON c.new_revision=a.revision
                    WHERE c.parent_revision IS NOT NULL AND c.record_id=?2
                    LIMIT 128
                 ) SELECT revision FROM ancestors",
            )?;
            statement
                .query_map(params![table.physical, record], |row| {
                    row.get::<_, String>(0)
                })?
                .collect::<Result<Vec<_>, _>>()?
        };
        connection.execute(
            "DELETE FROM core_record_heads WHERE table_name=?1 AND record_id=?2",
            params![table.physical, record],
        )?;
        let action = if row["deleted_at"].is_null() {
            "insert"
        } else {
            "delete"
        };
        append_resolving_change(
            connection,
            plugin,
            table,
            action,
            &row,
            version - 1,
            ancestry,
        )
    };
    visit_records(connection, table, filter, send)?;
    for revision in tombstones {
        send(head_row(connection, table, &revision)?)?;
    }
    Ok(())
}

fn same_plugin_data(cloud: &Value, local: &Value) -> bool {
    let fields = |value: &Value| {
        let mut data = value.as_object().cloned().unwrap_or_default();
        for field in ["version", "created_at", "updated_at"] {
            data.remove(field);
        }
        // Independently trashed copies can have different deletion timestamps.
        data.insert("deleted_at".into(), json!(!value["deleted_at"].is_null()));
        data
    };
    fields(cloud) == fields(local)
}

fn save_adoption_conflict(
    connection: &Connection,
    plugin: &str,
    table: &TableAccess,
    id: &str,
    head: &str,
    mut local: Value,
) -> CoreResult<()> {
    let operation_id = Uuid::new_v4().to_string();
    local["version"] = json!(1);
    // This is a resolution candidate, not an outbound operation. Only the
    // chosen resolution gets a device sequence and becomes uploadable.
    let payload = json!({
        "operation_id": operation_id, "device_id": "", "sequence": 0, "plugin_id": plugin,
        "table_name": table.physical, "record_id": id,
        "action": if local["deleted_at"].is_null() { "insert" } else { "delete" },
        "payload": local, "base_version": 0, "version": 1, "parent_revision": null,
        "new_revision": operation_id, "created_at": now(), "schema_version": table.schema_version,
        "adoptionLocal": true,
    });
    connection.execute(
        "INSERT INTO core_sync_conflicts(id,operation_id,plugin_id,table_name,record_id,local_revision,remote_revision,payload,created_at)
         VALUES(?1,?1,?2,?3,?4,?5,?1,?6,?7)",
        params![operation_id, plugin, table.physical, id, head, serde_json::to_string(&payload)?, now()],
    )?;
    Ok(())
}
