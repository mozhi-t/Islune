//! Never turn an unverified name from a package or a restored registry into DDL.
use super::{
    Action, CoreError, CoreResult, Projection, SchemaSpec, TableSpec, identifier, invalid,
};
use crate::core::database::schema;
use rusqlite::{Connection, OptionalExtension, params};
use sha2::{Digest, Sha256};

pub(super) fn physical(namespace: &str, logical: &str) -> CoreResult<String> {
    identifier(namespace)?;
    identifier(logical)?;
    let name = format!("{namespace}_{logical}");
    identifier(&name)?;
    if ["core_", "sqlite_", "main_", "temp_"]
        .iter()
        .any(|p| name.starts_with(p))
    {
        return Err(invalid("数据库命名空间被保留"));
    }
    Ok(name)
}

type Aliases = std::collections::BTreeMap<String, (Option<String>, i64)>;

pub(super) fn aliases(schema: &SchemaSpec, namespace: &str) -> CoreResult<Aliases> {
    let mut aliases = Aliases::new();
    for migration in &schema.migrations {
        for action in &migration.steps {
            if !matches!(
                action,
                Action::RenameTable { .. } | Action::RetireTable { .. }
            ) {
                continue;
            }
            let name = physical(namespace, action.table())?;
            let projected = Projection::new(schema, migration.to - 1, action.table())?;
            let logical = projected.target.map(|t| t.name.clone());
            aliases.insert(name, (logical, migration.to));
        }
    }
    Ok(aliases)
}

pub(super) fn check_available(db: &Connection, physical: &str, id: &str) -> CoreResult<()> {
    let taken: bool = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM core_plugin_tables WHERE physical_name=?1 AND plugin_id<>?2)
          OR EXISTS(SELECT 1 FROM core_plugin_aliases WHERE physical_name=?1 AND plugin_id<>?2)",
        params![physical, id],
        |r| r.get(0),
    )?;
    if taken {
        return Err(CoreError::new(
            "PERMISSION_DENIED",
            "数据表或历史表名已经属于其他插件",
        ));
    }
    Ok(())
}

fn inconsistent(id: &str) -> CoreError {
    CoreError::new(
        "PLUGIN_SCHEMA_INVALID",
        format!("插件 {id} 的数据表、迁移记录或所有权不一致，已停止写入"),
    )
}

pub(super) fn verify_table(
    db: &Connection,
    id: &str,
    namespace: &str,
    version: i64,
    table: &TableSpec,
) -> CoreResult<()> {
    let name = physical(namespace, &table.name)?;
    let registered: Option<String> = db
        .query_row(
            "SELECT schema_json FROM core_plugin_tables
         WHERE plugin_id=?1 AND logical_name=?2 AND physical_name=?3 AND schema_version=?4",
            params![id, table.name, name, version],
            |r| r.get(0),
        )
        .optional()?;
    let stored: TableSpec = serde_json::from_str(&registered.ok_or_else(|| inconsistent(id))?)?;
    if serde_json::to_value(&stored)? != serde_json::to_value(table)? {
        return Err(inconsistent(id));
    }
    // Older ADD COLUMN installations may differ in order, default and indexes.
    // Do not rebuild a table containing additional, unaccounted-for user columns.
    let safe: bool = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM pragma_table_list WHERE schema='main' AND name=?1 AND type='table')
            AND NOT EXISTS(SELECT 1 FROM pragma_foreign_key_list(?1))
            AND NOT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND tbl_name=?1)",
        [&name],
        |row| row.get(0),
    )?;
    if !safe {
        return Err(inconsistent(id));
    }
    let mut query = db.prepare("SELECT name,type,pk,hidden FROM pragma_table_xinfo(?1)")?;
    let mut rows = query.query([name])?;
    let mut count = 0;
    while let Some(row) = rows.next()? {
        let name: String = row.get(0)?;
        let kind: String = row.get(1)?;
        let pk: bool = row.get(2)?;
        if row.get::<_, i64>(3)? != 0
            || !table.columns.iter().any(|c| {
                c.name == name
                    && c.primary_key == pk
                    && (c.kind == kind || (c.kind == "JSON" && kind == "TEXT"))
            })
        {
            return Err(inconsistent(id));
        }
        count += 1;
    }
    if count != table.columns.len() {
        return Err(inconsistent(id));
    }
    Ok(())
}

pub(in crate::core::database) fn verify_plugin(
    db: &Connection,
    id: &str,
    namespace: &str,
    encoded: &str,
) -> CoreResult<SchemaSpec> {
    let stored: SchemaSpec = serde_json::from_str(encoded).map_err(|_| inconsistent(id))?;
    let normalized = schema::normalize_schema(&serde_json::to_value(&stored)?)?;
    if serde_json::to_value(&normalized)? != serde_json::to_value(&stored)? {
        return Err(inconsistent(id));
    }
    let matches: bool = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM core_plugins p JOIN core_plugin_migrations m
            ON m.plugin_id=p.id AND m.version=p.schema_version
            WHERE p.id=?1 AND p.schema_version=?2 AND m.checksum=?3)
          AND NOT EXISTS(SELECT 1 FROM core_plugin_migrations WHERE plugin_id=?1 AND version>?2)
          AND (SELECT count(*) FROM core_plugin_tables WHERE plugin_id=?1)=?4",
        params![
            id,
            stored.schema_version,
            hex::encode(Sha256::digest(encoded.as_bytes())),
            stored.tables.len() as i64
        ],
        |row| row.get(0),
    )?;
    if !matches {
        return Err(inconsistent(id));
    }
    for table in &stored.tables {
        verify_table(db, id, namespace, stored.schema_version, table)?;
    }
    let expected = aliases(&stored, namespace)?;
    if db
        .prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='core_plugin_aliases'")?
        .exists([])?
    {
        let actual = db
            .prepare(
                "SELECT physical_name,logical_name,retired_version
                 FROM core_plugin_aliases WHERE plugin_id=?1",
            )?
            .query_map([id], |row| Ok((row.get(0)?, (row.get(1)?, row.get(2)?))))?
            .collect::<Result<Aliases, _>>()?;
        if actual != expected {
            return Err(inconsistent(id));
        }
    } else if !expected.is_empty() {
        return Err(inconsistent(id));
    }
    Ok(stored)
}

pub(in crate::core::database) fn verify_registry(db: &Connection) -> CoreResult<()> {
    // Only the pre-v3 ADD COLUMN installer could legitimately leave the
    // declared column order, defaults or indexes different from physical SQLite.
    let canonical: bool = db.query_row(
        "SELECT CAST(value AS INTEGER)>=3 FROM core_meta WHERE key='core_schema_version'",
        [],
        |row| row.get(0),
    )?;
    let mut q = db.prepare("SELECT id,db_namespace,schema_json FROM core_plugins")?;
    let mut rows = q.query([])?;
    while let Some(row) = rows.next()? {
        let (id, namespace, raw): (String, String, String) =
            (row.get(0)?, row.get(1)?, row.get(2)?);
        let schema = verify_plugin(db, &id, &namespace, &raw)?;
        if canonical {
            for table in &schema.tables {
                let name = physical(&namespace, &table.name)?;
                if !super::install::matches_layout(db, &name, table)? {
                    return Err(inconsistent(&id));
                }
            }
        }
    }
    Ok(())
}
