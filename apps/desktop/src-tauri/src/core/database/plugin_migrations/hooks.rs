//! Reuse the read-only upgradeRecord hook for local rows and remote envelopes.
//! This path never mutates revision counters and never emits local sync operations.
use super::{CoreResult, SchemaSpec, invalid};
use crate::core::database::{
    procedures,
    query::{self, TableAccess},
    schema::quote,
};
use rusqlite::{Connection, params};
use serde_json::{Value, json};

pub(in crate::core::database) fn upgrade_record(
    db: &Connection,
    plugin: &str,
    table: &TableAccess,
    from: i64,
    entry: &str,
    row: &mut Value,
) -> CoreResult<()> {
    if table.spec.retention.is_some() && !row["purged_at"].is_null() {
        return Ok(());
    }
    let extra = procedures::invoke(
        db,
        plugin,
        entry,
        json!({"action":"upgradeRecord","payload":{
            "previousVersion":from,"table":table.spec.name,"row":row
        }}),
        true,
    )?;
    if extra.is_null() {
        return Ok(());
    }
    let fields = extra
        .as_object()
        .ok_or_else(|| invalid("upgradeRecord 必须返回字段对象"))?;
    query::validate_values(table, fields, false)?;
    if fields.contains_key("id")
        || (table.spec.retention.is_some()
            && (fields.contains_key("purged_at") || fields.contains_key("trash_expires_at")))
    {
        return Err(invalid("转换不能修改记录标识或回收站状态"));
    }
    row.as_object_mut()
        .ok_or_else(|| invalid("迁移记录必须是对象"))?
        .extend(fields.clone());
    if serde_json::to_vec(row)?.len() > 1024 * 1024 {
        return Err(invalid("迁移后的记录超过同步大小限制"));
    }
    Ok(())
}

pub(in crate::core::database) fn needs_projection(spec: &SchemaSpec) -> bool {
    !spec.migrations.is_empty()
        && (spec.procedures.contains_key("upgradeRecord")
            || spec.tables.iter().any(|t| t.on_index.is_some()))
}

pub(in crate::core::database) fn rebuild(
    db: &Connection,
    plugin: &str,
    from: i64,
    spec: &SchemaSpec,
) -> CoreResult<()> {
    let hook = spec.procedures.get("upgradeRecord");
    if spec.tables.iter().any(|t| t.on_index.is_some()) {
        for derived in spec.tables.iter().filter(|t| t.derived == Some(true)) {
            let table = query::access(db, plugin, &derived.name)?;
            db.execute(&format!("DELETE FROM {}", quote(&table.physical)), [])?;
        }
    }
    for source in spec
        .tables
        .iter()
        .filter(|t| t.derived != Some(true) && (hook.is_some() || t.on_index.is_some()))
    {
        let table = query::access(db, plugin, &source.name)?;
        if let Some(entry) = hook {
            super::pending::project(
                db,
                plugin,
                &source.name,
                from,
                spec.schema_version,
                Some(&table),
                |row| {
                    let original = row.clone();
                    upgrade_record(db, plugin, &table, from, entry, row)?;
                    Ok(*row != original)
                },
            )?;
        }
        let mut page = json!({"table":source.name,"limit":32,"orderBy":"id"});
        loop {
            let rows = query::select(db, plugin, &page, true)?;
            let rows = rows.as_array().ok_or_else(|| invalid("无法读取升级记录"))?;
            if rows.is_empty() {
                break;
            }
            for original in rows {
                let mut row = original.clone();
                if let Some(entry) = hook {
                    upgrade_record(db, plugin, &table, from, entry, &mut row)?;
                }
                if row != *original {
                    db.execute("INSERT OR IGNORE INTO core_retired_data(plugin_id,table_name,record_id,source_version,retired_version,payload)
                        VALUES(?1,?2,?3,?4,?5,?6)",params![plugin,source.name,row["id"].as_str(),from,
                            spec.schema_version,serde_json::to_string(original)?])?;
                    query::insert_row(db, &table, row.as_object().unwrap(), true)?;
                }
                if row != *original || source.on_index.is_some() {
                    query::index_record(db, plugin, &table, &row)?;
                }
                page["after"] = json!({"id":row["id"]});
            }
        }
    }
    Ok(())
}
