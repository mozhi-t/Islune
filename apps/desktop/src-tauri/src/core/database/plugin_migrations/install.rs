use super::{
    CoreResult, Projection, SchemaSpec, TableSpec, invalid,
    registry::{check_available, physical},
};
use crate::core::database::{
    query::{self, TableAccess},
    schema::{column_sql, quote},
};
use rusqlite::{Connection, params};
use std::collections::{BTreeMap, HashSet};
use uuid::Uuid;

fn create_sql(physical: &str, table: &TableSpec) -> CoreResult<String> {
    let columns = table
        .columns
        .iter()
        .map(column_sql)
        .collect::<CoreResult<Vec<_>>>()?
        .join(",");
    Ok(format!("CREATE TABLE {} ({columns})", quote(physical)))
}

fn expected_indexes(physical: &str, spec: &TableSpec) -> BTreeMap<String, String> {
    let mut expected = BTreeMap::new();
    let mut add = |suffix: &str, unique: bool, columns: &str| {
        let name = format!("idx_{physical}_{suffix}");
        let sql = format!(
            "CREATE {}INDEX {} ON {} ({columns})",
            if unique { "UNIQUE " } else { "" },
            quote(&name),
            quote(physical)
        );
        expected.insert(name, sql);
    };
    add("updated", false, "deleted_at,updated_at");
    for index in &spec.indexes {
        let columns = index
            .columns
            .iter()
            .map(|column| quote(column))
            .collect::<Vec<_>>()
            .join(",");
        add(&index.name, index.unique == Some(true), &columns);
    }
    expected
}

fn stored_indexes(db: &Connection, physical: &str) -> CoreResult<BTreeMap<String, String>> {
    let mut statement = db.prepare(
        "SELECT name,sql FROM sqlite_schema
         WHERE type='index' AND tbl_name=?1 AND sql IS NOT NULL",
    )?;
    Ok(statement
        .query_map([physical], |row| Ok((row.get(0)?, row.get(1)?)))?
        .collect::<Result<_, _>>()?)
}

fn matches_table(db: &Connection, physical: &str, spec: &TableSpec) -> CoreResult<bool> {
    let sql: String = db.query_row(
        "SELECT sql FROM sqlite_schema WHERE type='table' AND name=?1",
        [physical],
        |row| row.get(0),
    )?;
    Ok(sql == create_sql(physical, spec)?)
}

pub(super) fn matches_layout(
    db: &Connection,
    physical: &str,
    spec: &TableSpec,
) -> CoreResult<bool> {
    Ok(matches_table(db, physical, spec)?
        && stored_indexes(db, physical)? == expected_indexes(physical, spec))
}

fn indexes(db: &Connection, physical: &str, spec: &TableSpec) -> CoreResult<()> {
    let mut expected = expected_indexes(physical, spec);
    let actual = stored_indexes(db, physical)?;
    for (name, sql) in actual {
        if expected.get(&name) == Some(&sql) {
            expected.remove(&name);
        } else {
            // Only names found on this verified physical table can be dropped.
            db.execute(&format!("DROP INDEX {}", quote(&name)), [])?;
        }
    }
    for sql in expected.into_values() {
        // A namespace collision or a duplicate key aborts the entire upgrade.
        db.execute(&sql, [])?;
    }
    Ok(())
}

struct Upgrade<'a> {
    db: &'a Connection,
    plugin: &'a str,
    namespace: &'a str,
    previous: i64,
    schema: &'a SchemaSpec,
}

impl Upgrade<'_> {
    fn migrate_table(&self, old: &TableSpec, projection: &Projection<'_>) -> CoreResult<bool> {
        let db = self.db;
        let source = physical(self.namespace, &old.name)?;
        let target = projection
            .target
            .map(|t| physical(self.namespace, &t.name))
            .transpose()?;
        let becoming_derived =
            old.derived != Some(true) && projection.target.is_some_and(|t| t.derived == Some(true));
        let identical = if let (Some(dest), Some(spec)) = (&target, projection.target) {
            source == *dest
                && !becoming_derived
                && projection.actions.is_empty()
                && matches_table(db, dest, spec)?
        } else {
            false
        };
        if !identical {
            let scratch = format!("_migration_{}", Uuid::new_v4().simple());
            if let Some(spec) = projection.target {
                db.execute(&create_sql(&scratch, spec)?, [])?;
            }
            if projection.target.is_some() && projection.actions.is_empty() && !becoming_derived {
                let columns = column_names(old);
                db.execute(
                    &format!(
                        "INSERT INTO {} ({columns}) SELECT {columns} FROM {}",
                        quote(&scratch),
                        quote(&source)
                    ),
                    [],
                )?;
            } else {
                self.copy_rows(&source, old, projection, &scratch)?;
            }
            self.copy_pending(old, projection)?;
            if let Some(dest) = &target {
                let count = |name: &str| {
                    db.query_row(&format!("SELECT count(*) FROM {}", quote(name)), [], |r| {
                        r.get::<_, i64>(0)
                    })
                };
                if count(&source)? != count(&scratch)? {
                    return Err(invalid("迁移前后记录数量不一致"));
                }
                if dest != &source {
                    db.execute(
                        "UPDATE core_record_heads SET table_name=?2 WHERE table_name=?1",
                        params![source, dest],
                    )?;
                }
            }
            db.execute(&format!("DROP TABLE {}", quote(&source)), [])?;
            if let Some(dest) = target {
                db.execute(
                    &format!("ALTER TABLE {} RENAME TO {}", quote(&scratch), quote(&dest)),
                    [],
                )?;
            }
        }
        let changed = !identical || projection.target.is_some_and(|t| t.search != old.search);
        if changed {
            db.execute(
                "DELETE FROM core_search WHERE plugin_id=?1 AND table_name=?2",
                params![self.plugin, old.name],
            )?;
            db.execute(
                "DELETE FROM core_search_keys WHERE plugin_id=?1 AND table_name=?2",
                params![self.plugin, old.name],
            )?;
        }
        Ok(changed)
    }

    fn copy_rows(
        &self,
        source: &str,
        old: &TableSpec,
        projection: &Projection<'_>,
        scratch: &str,
    ) -> CoreResult<()> {
        let db = self.db;
        let target = projection.target.map(|t| TableAccess {
            physical: scratch.to_owned(),
            spec: t.clone(),
            schema_version: self.schema.schema_version,
        });
        let mut select = db.prepare(&format!(
            "SELECT {} FROM {}",
            column_names(old),
            quote(source)
        ))?;
        let mut archive = db.prepare(
            "INSERT INTO core_retired_data(
                plugin_id,table_name,record_id,source_version,retired_version,payload
             ) VALUES(?1,?2,?3,?4,?5,?6)",
        )?;
        for item in select.query_map([], |r| query::row_values(r, old))? {
            let original = item?;
            let mut row = original.as_object().unwrap().clone();
            let changed = projection.transform(&mut row)?;
            if changed
                || (old.derived != Some(true)
                    && projection.target.is_some_and(|t| t.derived == Some(true)))
            {
                archive.execute(params![
                    self.plugin,
                    old.name,
                    original["id"].as_str(),
                    self.previous,
                    self.schema.schema_version,
                    serde_json::to_string(&original)?
                ])?;
            }
            if let Some(target) = &target {
                if serde_json::to_vec(&row)?.len() > 1024 * 1024 {
                    return Err(invalid("迁移后的记录超过同步大小限制"));
                }
                query::insert_row(db, target, &row, false)?;
            }
        }
        Ok(())
    }

    fn copy_pending(&self, old: &TableSpec, projection: &Projection<'_>) -> CoreResult<()> {
        let target = match projection.target {
            Some(spec) => Some(TableAccess {
                physical: physical(self.namespace, &spec.name)?,
                spec: spec.clone(),
                schema_version: self.schema.schema_version,
            }),
            None => None,
        };
        super::pending::project(
            self.db,
            self.plugin,
            &old.name,
            self.previous,
            self.schema.schema_version,
            target.as_ref(),
            |row| {
                let fields = row
                    .as_object_mut()
                    .ok_or_else(|| invalid("暂存记录必须是对象"))?;
                projection.transform(fields)
            },
        )
    }
}

fn column_names(table: &TableSpec) -> String {
    table
        .columns
        .iter()
        .map(|c| quote(&c.name))
        .collect::<Vec<_>>()
        .join(",")
}

pub(in crate::core::database) fn install(
    db: &Connection,
    plugin: &str,
    namespace: &str,
    schema: &SchemaSpec,
    previous: Option<&SchemaSpec>,
) -> CoreResult<()> {
    let mut migrated = HashSet::new();
    let mut reindex = HashSet::new();
    for table in &schema.tables {
        let name = physical(namespace, &table.name)?;
        check_available(db, &name, plugin)?;
        if db
            .prepare("SELECT 1 FROM core_plugin_aliases WHERE physical_name=?1")?
            .exists([name])?
        {
            return Err(invalid("历史表名仍用于接收旧记录，不能重复使用"));
        }
    }
    if let Some(old) = previous {
        let upgrade = Upgrade {
            db,
            plugin,
            namespace,
            previous: old.schema_version,
            schema,
        };
        for source in &old.tables {
            let projection = Projection::new(schema, old.schema_version, &source.name)?;
            let changed = upgrade.migrate_table(source, &projection)?;
            if let Some(target) = projection.target {
                if !migrated.insert(&target.name) {
                    return Err(invalid("多张旧表不能隐式覆盖同一张表"));
                }
                if changed {
                    reindex.insert(&target.name);
                }
            }
        }
        db.execute(
            "DELETE FROM core_plugin_tables WHERE plugin_id=?1",
            [plugin],
        )?;
    }
    for table in &schema.tables {
        let name = physical(namespace, &table.name)?;
        if !migrated.contains(&table.name) {
            db.execute(&create_sql(&name, table)?, [])?;
        }
        indexes(db, &name, table)?;
        db.execute("INSERT INTO core_plugin_tables(physical_name,plugin_id,logical_name,schema_json,schema_version)
            VALUES(?1,?2,?3,?4,?5)", params![name,plugin,table.name,serde_json::to_string(table)?,schema.schema_version])?;
        if reindex.contains(&table.name) && table.search.is_some() {
            query::reindex(db, plugin, &table.name)?;
        }
    }
    // Install aliases on clean devices too. Old encrypted envelopes keep their
    // original table names, payloads, revisions and operation IDs.
    for (name, (logical, retired)) in super::registry::aliases(schema, namespace)? {
        check_available(db, &name, plugin)?;
        db.execute("INSERT INTO core_plugin_aliases(physical_name,plugin_id,logical_name,retired_version)
            VALUES(?1,?2,?3,?4) ON CONFLICT(physical_name) DO UPDATE SET logical_name=excluded.logical_name",
            params![name,plugin,logical,retired])?;
    }
    super::super::sync::reconcile_conflicts(db, Some(plugin))
}
