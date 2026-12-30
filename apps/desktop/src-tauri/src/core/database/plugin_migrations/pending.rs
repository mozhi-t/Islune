//! A storage-source merge holds local rows outside the live tables until
//! remote history has been replayed. Project them without indexing or uploading.
use super::{CoreResult, invalid};
use crate::core::database::query::{self, TableAccess};
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::Value;

pub(super) fn project(
    db: &Connection,
    plugin: &str,
    source: &str,
    from: i64,
    to: i64,
    target: Option<&TableAccess>,
    mut convert: impl FnMut(&mut Value) -> CoreResult<bool>,
) -> CoreResult<()> {
    let mut next = db.prepare(
        "SELECT record_id,payload FROM core_sync_adoption_records
         WHERE plugin_id=?1 AND table_name=?2 AND record_id>?3 ORDER BY record_id LIMIT 1",
    )?;
    let mut update = db.prepare(
        "UPDATE core_sync_adoption_records SET payload=?4,table_name=?5
         WHERE plugin_id=?1 AND table_name=?2 AND record_id=?3",
    )?;
    let mut cursor = String::new();
    loop {
        let item: Option<(String, String)> = next
            .query_row(params![plugin, source, cursor], |row| {
                Ok((row.get(0)?, row.get(1)?))
            })
            .optional()?;
        let Some((id, raw)) = item else {
            return Ok(());
        };
        let mut row: Value = serde_json::from_str(&raw)?;
        if row["id"].as_str() != Some(&id) {
            return Err(invalid("暂存记录标识不一致"));
        }
        if convert(&mut row)? {
            // When a subsequent upgradeRecord hook touches this row again,
            // keep the original staged value from before either conversion.
            db.execute(
                "INSERT INTO core_retired_data(
                    plugin_id,table_name,record_id,source_version,retired_version,payload,revision
                 ) VALUES(?1,?2,?3,?4,?5,?6,'pending-adoption')
                 ON CONFLICT(plugin_id,table_name,record_id,retired_version,revision) DO NOTHING",
                params![plugin, source, id, from, to, raw],
            )?;
        }
        let Some(target) = target else {
            // A retired table can never finish adopting into a live row.
            // Only dequeue once the original is safely archived in this transaction.
            if db.execute(
                "DELETE FROM core_sync_adoption_records WHERE plugin_id=?1 AND table_name=?2
                 AND record_id=?3 AND EXISTS (
                     SELECT 1 FROM core_retired_data WHERE plugin_id=?1 AND table_name=?2
                     AND record_id=?3 AND retired_version=?4 AND revision='pending-adoption'
                     AND payload=?5)",
                params![plugin, source, id, to, raw],
            )? != 1
            {
                return Err(invalid("无法保留已废弃表的暂存记录"));
            }
            cursor = id;
            continue;
        };
        let fields = row
            .as_object_mut()
            .ok_or_else(|| invalid("暂存记录必须是对象"))?;
        for column in &target.spec.columns {
            fields
                .entry(&column.name)
                .or_insert_with(|| column.default.clone().unwrap_or_default());
        }
        query::validate_values(target, fields, true)?;
        let encoded = serde_json::to_string(&row)?;
        if encoded.len() > 1024 * 1024 {
            return Err(invalid("迁移后的暂存记录超过同步大小限制"));
        }
        if target.spec.name != source || encoded != raw {
            update.execute(params![plugin, source, id, encoded, target.spec.name])?;
        }
        cursor = id;
    }
}
