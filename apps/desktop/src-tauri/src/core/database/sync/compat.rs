//! Resolve the destination of an authenticated envelope without changing it.
//! Operations, pending uploads and conflict payloads always retain their wire identity.
use super::*;
use crate::core::database::{
    plugin_migrations::{Projection, hooks},
    records,
};
use std::borrow::Cow;

pub(super) fn recoverable(error: &CoreError) -> bool {
    matches!(
        error.code.as_str(),
        "INVALID_SCHEMA"
            | "INVALID_ARGUMENT"
            | "INVALID_DATA"
            | "DATABASE_CONSTRAINT"
            | "PLUGIN_UNAVAILABLE"
            | "PLUGIN_ERROR"
            | "PLUGIN_TIMEOUT"
            | "PLUGIN_RUNTIME_ERROR"
            | "INVALID_PROCEDURE"
            | "LIMIT_EXCEEDED"
    )
}

pub(super) fn apply_row(
    c: &Connection,
    plugin: &str,
    table: &TableAccess,
    row: &Value,
) -> CoreResult<()> {
    let values = row
        .as_object()
        .ok_or_else(|| schema::invalid("同步记录必须是对象"))?;
    if table.spec.retention.is_some() && !row["purged_at"].is_null() {
        records::forget_retired(
            c,
            plugin,
            &table.spec.name,
            row["id"].as_str().unwrap_or_default(),
        )?;
    }
    query::insert_row(c, table, values, true)?;
    if values.len() == table.spec.columns.len() {
        return query::index_record(c, plugin, table, row);
    }
    // UPSERT only changes supplied columns. Read the effective defaults and any
    // later local fields before calling hooks or projecting search content.
    let stored = query::read_rows(
        c,
        table,
        &json!({"where":{"id":row["id"]},"limit":1}),
        true,
        1,
    )?
    .pop()
    .ok_or_else(|| schema::invalid("同步记录写入后不可读取"))?;
    query::index_record(c, plugin, table, &stored)
}

pub(super) enum Route {
    Active(Box<TableAccess>),
    Retired(i64),
    Deferred(&'static str),
}

// Only the frozen beta identity map may redirect a different plugin's wire ID.
pub(super) const LEGACY_IDENTITIES: &str = include_str!("../migrations/legacy-identities.json");

pub(in crate::core::database) fn identity(change: &SyncChange) -> (&str, Cow<'_, str>) {
    canonical_identity(&change.plugin_id, &change.table_name)
}

fn canonical_identity<'a>(owner: &'a str, physical: &'a str) -> (&'a str, Cow<'a, str>) {
    static ALIASES: std::sync::LazyLock<Vec<[&'static str; 4]>> = std::sync::LazyLock::new(|| {
        serde_json::from_str(LEGACY_IDENTITIES).expect("beta identities")
    });
    for &[legacy, plugin, old, new] in ALIASES.iter() {
        if owner == legacy || owner == plugin {
            let table = match physical.strip_prefix(old) {
                Some(suffix) => Cow::Owned(format!("{new}{suffix}")),
                None => Cow::Borrowed(physical),
            };
            return (plugin, table);
        }
    }
    (owner, Cow::Borrowed(physical))
}

// The same record may appear under the pre-package wire identity, a
// previous table name, or its current physical name. Never match an ID alone.
fn same_target(
    c: &Connection,
    plugin: &str,
    table: &TableAccess,
    owner: &str,
    physical: &str,
) -> CoreResult<bool> {
    let (owner, physical) = canonical_identity(owner, physical);
    if owner != plugin {
        return Ok(false);
    }
    if physical == table.physical {
        return Ok(true);
    }
    Ok(c.prepare(
        "SELECT 1 FROM core_plugin_aliases
         WHERE physical_name=?1 AND plugin_id=?2 AND logical_name=?3",
    )?
    .exists(params![physical, plugin, table.spec.name])?)
}

pub(super) fn already_resolved(
    c: &Connection,
    plugin: &str,
    table: &TableAccess,
    change: &SyncChange,
) -> CoreResult<bool> {
    let mut statement = c.prepare(
        "SELECT c.plugin_id,c.table_name FROM core_sync_resolutions r
         JOIN core_sync_changes c ON c.operation_id=r.operation_id
         JOIN json_each(r.resolved_revisions) resolved
         WHERE c.record_id=?1 AND resolved.value=?2",
    )?;
    let mut rows = statement.query(params![change.record_id, change.new_revision])?;
    while let Some(row) = rows.next()? {
        if same_target(
            c,
            plugin,
            table,
            &row.get::<_, String>(0)?,
            &row.get::<_, String>(1)?,
        )? {
            return Ok(true);
        }
    }
    Ok(false)
}

#[cfg(not(target_os = "android"))]
pub(super) fn pending_for_record(
    c: &Connection,
    plugin: &str,
    table: &TableAccess,
    id: &str,
) -> CoreResult<bool> {
    let mut statement = c.prepare(
        "SELECT json_extract(payload,'$.plugin_id'),json_extract(payload,'$.table_name'),
            json_extract(payload,'$.schema_version')
         FROM core_sync_inbox WHERE json_extract(CASE WHEN json_valid(payload) THEN payload END,'$.record_id')=?1",
    )?;
    let mut rows = statement.query([id])?;
    while let Some(row) = rows.next()? {
        let owner: String = row.get(0)?;
        let physical: String = row.get(1)?;
        let version: i64 = row.get(2)?;
        // A later schema may rename this table. Older clients cannot know
        // that alias yet. Only park the matching ID within the same owner.
        if same_target(c, plugin, table, &owner, &physical)?
            || (version > table.schema_version && canonical_identity(&owner, &physical).0 == plugin)
        {
            return Ok(true);
        }
    }
    Ok(false)
}

pub(super) fn active_schema(
    c: &Connection,
    plugin: &str,
) -> CoreResult<Option<(i64, Option<i64>)>> {
    Ok(c.query_row(
        "SELECT schema_version,json_extract(schema_json,'$.syncFrom') FROM core_plugins p
         WHERE id=?1 AND installed=1 AND enabled=1
            AND EXISTS(SELECT 1 FROM core_plugin_permissions g WHERE g.plugin_id=p.id AND g.permission='storage.own' AND g.granted=1)",
        [plugin],
        |row| Ok((row.get(0)?,row.get(1)?)),
    ).optional()?)
}

pub(super) fn route(c: &Connection, change: &SyncChange) -> CoreResult<Route> {
    let (plugin, physical) = identity(change);
    let mismatch = Route::Deferred("schema_version_mismatch");
    if plugin == "core.dashboard" && physical == "core_dashboards" {
        let table = records::dashboard_access()?;
        return Ok(if table.schema_version == change.schema_version {
            Route::Active(Box::new(table))
        } else {
            mismatch
        });
    }
    let registered = active_schema(c, plugin)?;
    let Some((current, floor)) = registered else {
        return Ok(Route::Deferred("plugin_unavailable"));
    };
    if !(floor.unwrap_or(current)..=current).contains(&change.schema_version) {
        return Ok(mismatch);
    }
    let logical: Option<String> = c
        .query_row(
            "SELECT logical_name FROM core_plugin_tables
         WHERE plugin_id=?1 AND physical_name=?2 AND schema_version=?3",
            params![plugin, physical, current],
            |row| row.get(0),
        )
        .optional()?;
    let logical = match logical {
        Some(name) => name,
        None => {
            let alias: Option<(Option<String>, i64)> = c
                .query_row(
                    "SELECT logical_name,retired_version FROM core_plugin_aliases
                 WHERE plugin_id=?1 AND physical_name=?2 AND retired_version>?3",
                    params![plugin, physical, change.schema_version],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()?;
            match alias {
                Some((Some(name), _)) => name,
                Some((None, version)) => return Ok(Route::Retired(version)),
                None => return Ok(mismatch),
            }
        }
    };
    Ok(Route::Active(Box::new(query::access(c, plugin, &logical)?)))
}

/// A resolution is uploaded as a full row at the current schema version.
/// Keep fields an older peer could not have edited, including explicit local
/// nulls. Archive the original wire values before replacing the selected row.
pub(in crate::core::database) fn select_remote(
    c: &Connection,
    table: &TableAccess,
    change: &SyncChange,
    local: &Value,
) -> CoreResult<Value> {
    let (mut row, destructive) = project(c, table, change)?;
    if destructive {
        archive(c, change, table.schema_version)?;
    }
    if change.schema_version < table.schema_version {
        let fields = row
            .as_object_mut()
            .ok_or_else(|| schema::invalid("同步记录必须是对象"))?;
        for column in &table.spec.columns {
            fields.entry(&column.name).or_insert_with(|| {
                local
                    .get(&column.name)
                    .cloned()
                    .or_else(|| column.default.clone())
                    .unwrap_or_default()
            });
        }
        query::validate_values(table, fields, true)?;
        if serde_json::to_vec(&row)?.len() > 1024 * 1024 {
            return Err(schema::invalid("合并后的同步记录超过大小限制"));
        }
    }
    Ok(row)
}

pub(super) fn project(
    c: &Connection,
    table: &TableAccess,
    change: &SyncChange,
) -> CoreResult<(Value, bool)> {
    let (plugin, physical) = identity(change);
    let mut record = change.payload.clone();
    let mut destructive = false;
    if change.schema_version < table.schema_version && table.spec.derived != Some(true) {
        let (namespace, encoded): (String, String) = c.query_row(
            "SELECT db_namespace,schema_json FROM core_plugins WHERE id=?1",
            [plugin],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        let spec: schema::SchemaSpec = serde_json::from_str(&encoded)?;
        let logical = physical
            .strip_prefix(&format!("{namespace}_"))
            .ok_or_else(|| schema::invalid("同步表不属于该插件"))?;
        let projection = Projection::new(&spec, change.schema_version, logical)?;
        if projection
            .target
            .is_none_or(|target| target.name != table.spec.name)
        {
            return Err(schema::invalid("同步目标与已注册的迁移不一致"));
        }
        let fields = record
            .as_object_mut()
            .ok_or_else(|| schema::invalid("同步记录必须是对象"))?;
        destructive = projection.transform(fields)?;
        if !spec.migrations.is_empty()
            && let Some(entry) = spec.procedures.get("upgradeRecord")
        {
            let before = record.clone();
            hooks::upgrade_record(c, plugin, table, change.schema_version, entry, &mut record)?;
            destructive |= before.as_object().is_some_and(|fields| {
                fields
                    .iter()
                    .any(|(key, value)| !value.is_null() && record.get(key) != Some(value))
            });
        }
    }
    if table.spec.retention.is_some() && !record["purged_at"].is_null() {
        if record["deleted_at"].is_null() {
            return Err(schema::invalid("清理记录缺少删除时间"));
        }
        records::scrub_fields(&table.spec, record.as_object_mut().unwrap());
        destructive = false;
    }
    let object = record
        .as_object()
        .ok_or_else(|| CoreError::new("INVALID_SYNC_CHANGE", "同步记录必须是对象"))?;
    query::validate_values(table, object, true)?;
    if change.schema_version < table.schema_version
        && serde_json::to_vec(&record)?.len() > 1024 * 1024
    {
        return Err(schema::invalid("迁移后的同步记录超过大小限制"));
    }
    Ok((record, destructive))
}

/// Rebind the local conflict index, never the authenticated envelope. A
/// snapshot can already use an intermediate name even when its head is older.
/// Retired candidates have no live row to resolve against. Archive both sides
/// locally (the head is handled by the table migration or snapshot importer).
pub(in crate::core::database) fn reconcile_conflicts(
    c: &Connection,
    only_plugin: Option<&str>,
) -> CoreResult<()> {
    let mut statement = c.prepare(
        "SELECT f.id,f.plugin_id,a.retired_version,t.physical_name
         FROM core_sync_conflicts f
         JOIN core_plugin_aliases a ON a.plugin_id=f.plugin_id AND a.physical_name=f.table_name
         LEFT JOIN core_plugin_tables t ON t.plugin_id=a.plugin_id AND t.logical_name=a.logical_name
         WHERE f.resolved_at IS NULL AND (?1 IS NULL OR f.plugin_id=?1)",
    )?;
    // Snapshot the IDs before changing the indexed table names.
    let candidates = statement
        .query_map([only_plugin], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, i64>(2)?,
                r.get::<_, Option<String>>(3)?,
            ))
        })?
        .collect::<Result<Vec<_>, _>>()?;
    for (id, owner, version, target) in candidates {
        if let Some(table) = target {
            c.execute(
                "UPDATE core_sync_conflicts SET table_name=?2 WHERE id=?1",
                params![id, table],
            )?;
        } else {
            let payload: String = c.query_row(
                "SELECT payload FROM core_sync_conflicts WHERE id=?1",
                [&id],
                |row| row.get(0),
            )?;
            let change: SyncChange = serde_json::from_str(&payload)?;
            if identity(&change).0 != owner {
                return Err(schema::invalid("冲突记录与所属插件不一致"));
            }
            archive(c, &change, version)?;
            c.execute(
                "UPDATE core_sync_conflicts SET resolved_at=?2,resolution='retired' WHERE id=?1",
                params![id, now()],
            )?;
        }
    }
    Ok(())
}

pub(super) fn archive(c: &Connection, change: &SyncChange, version: i64) -> CoreResult<()> {
    let (plugin, physical) = identity(change);
    let namespace: String = c.query_row(
        "SELECT db_namespace FROM core_plugins WHERE id=?1",
        [plugin],
        |r| r.get(0),
    )?;
    let source = physical
        .strip_prefix(&format!("{namespace}_"))
        .ok_or_else(|| schema::invalid("归档表不属于该插件"))?;
    c.execute(
        "INSERT INTO core_retired_data(plugin_id,table_name,record_id,source_version,retired_version,payload,revision)
         VALUES(?1,?2,?3,?4,?5,?6,?7)",
        params![plugin,source,change.record_id,change.schema_version,version,
            serde_json::to_string(&change.payload)?,change.new_revision])?;
    Ok(())
}

/// Reject an operation ID reused for a different stream or inbox payload. The
/// durable inbox must be covered even after receipt cursors have been compacted.
pub(super) fn duplicate(c: &Connection, change: &SyncChange) -> CoreResult<bool> {
    let invalid = || {
        CoreError::new(
            "INVALID_SYNC_CHANGE",
            "同步操作标识或设备序号已被不同的记录使用",
        )
    };
    let applied = c.query_row(
        "SELECT operation_id,device_id,sequence,plugin_id,table_name,record_id,action,
            payload,base_version,version,parent_revision,new_revision,created_at,schema_version,
            coalesce((SELECT resolved_revisions FROM core_sync_resolutions r WHERE r.operation_id=c.operation_id),'[]')
           FROM core_sync_changes c WHERE operation_id=?1 OR (device_id=?2 AND sequence=?3)",
        params![change.operation_id,change.device_id,change.sequence],change_from_row,
    ).optional()?;
    if let Some(mut stored) = applied {
        // Compaction is allowed to discard the old body, never the lineage.
        if stored.payload.is_null() {
            stored.payload = change.payload.clone();
        }
        if identity(&stored) == identity(change) {
            stored.plugin_id.clone_from(&change.plugin_id);
            stored.table_name.clone_from(&change.table_name);
        }
        return if stored == *change {
            Ok(true)
        } else {
            Err(invalid())
        };
    }
    let inbox: Option<String> = c
        .query_row(
            "SELECT payload FROM core_sync_inbox WHERE operation_id=?1 OR
            (json_extract(CASE WHEN json_valid(payload) THEN payload END,'$.device_id')=?2 AND
             json_extract(CASE WHEN json_valid(payload) THEN payload END,'$.sequence')=?3)",
            params![change.operation_id, change.device_id, change.sequence],
            |r| r.get(0),
        )
        .optional()?;
    if let Some(payload) = inbox
        && serde_json::from_str::<SyncChange>(&payload)? != *change
    {
        return Err(invalid());
    }
    Ok(false)
}
