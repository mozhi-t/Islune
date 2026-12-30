//! Declarative plugin migrations. Packages describe logical rows, never physical
//! names or SQL. The host compiles one projection per source table, applies each
//! version in order and materializes the final layout only once.
pub(super) mod hooks;
mod install;
mod pending;
mod registry;
#[cfg(test)]
mod tests;
mod transform;

use super::{
    CoreError, CoreResult,
    schema::{SchemaSpec, TableSpec, identifier, invalid},
};
pub(super) use install::install;
pub(super) use registry::{verify_plugin, verify_registry};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::{HashMap, HashSet};
use transform::{Expression, Field};

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub(crate) struct Migration {
    pub(super) to: i64,
    steps: Vec<Action>,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(
    tag = "op",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Action {
    RenameTable {
        from: String,
        to: String,
    },
    RetireTable {
        table: String,
    },
    RenameColumn {
        table: String,
        from: String,
        to: String,
    },
    RetireColumn {
        table: String,
        column: String,
    },
    Set {
        table: String,
        column: String,
        value: Expression,
        #[serde(default)]
        when_null: bool,
    },
}

fn writable(name: &str, retention: bool) -> CoreResult<()> {
    identifier(name)?;
    if matches!(
        name,
        "id" | "version" | "created_at" | "updated_at" | "deleted_at"
    ) || (retention && matches!(name, "purged_at" | "trash_expires_at"))
    {
        return Err(invalid("迁移不能改写 Core 管理的字段"));
    }
    Ok(())
}

impl Action {
    fn table(&self) -> &str {
        match self {
            Self::RenameTable { from, .. } => from,
            Self::RetireTable { table }
            | Self::RenameColumn { table, .. }
            | Self::RetireColumn { table, .. }
            | Self::Set { table, .. } => table,
        }
    }
}

pub(super) fn validate(schema: &SchemaSpec) -> CoreResult<()> {
    if schema.migrations.len() > 256
        || schema
            .migrations
            .iter()
            .map(|m| m.steps.len())
            .sum::<usize>()
            > 512
    {
        return Err(invalid("迁移声明过长"));
    }
    // Walk backwards to catch names that accidentally point at a removed object,
    // even during a clean installation with no source rows.
    let mut tables: HashMap<&str, HashSet<&str>> = schema
        .tables
        .iter()
        .map(|t| {
            (
                t.name.as_str(),
                t.columns.iter().map(|c| c.name.as_str()).collect(),
            )
        })
        .collect();
    let mut retention: HashSet<&str> = schema
        .tables
        .iter()
        .filter(|t| t.retention.is_some())
        .map(|t| t.name.as_str())
        .collect();
    let mut retired = HashSet::new();
    let mut aliases = HashSet::new();
    let mut next = schema.schema_version;
    for migration in schema.migrations.iter().rev() {
        if migration.to != next || next < 2 {
            return Err(invalid("迁移版本必须连续递增并以 schemaVersion 结束"));
        }
        next -= 1;
        for step in migration.steps.iter().rev() {
            let name = step.table();
            identifier(name)?;
            if matches!(
                step,
                Action::RenameTable { .. } | Action::RetireTable { .. }
            ) && (!aliases.insert(name) || schema.tables.iter().any(|t| t.name == name))
            {
                return Err(invalid("不能重复使用历史表名"));
            }
            match step {
                Action::RenameTable { from, to } => {
                    identifier(to)?;
                    if retention.remove(to.as_str()) {
                        retention.insert(from.as_str());
                    }
                    if retired.remove(to.as_str()) {
                        retired.insert(from.as_str());
                    }
                    let columns = tables
                        .remove(to.as_str())
                        .ok_or_else(|| invalid("表重命名的目标不存在"))?;
                    if from == to || tables.insert(from, columns).is_some() {
                        return Err(invalid("不能重复使用历史表名"));
                    }
                }
                Action::RetireTable { table } => {
                    retired.insert(table.as_str());
                    if tables.insert(table, HashSet::new()).is_some() {
                        return Err(invalid("废弃表不能仍在使用"));
                    }
                }
                _ => {
                    let fields = tables
                        .get_mut(name)
                        .ok_or_else(|| invalid("迁移引用了不存在的表"))?;
                    match step {
                        Action::RenameColumn { from, to, .. } => {
                            writable(from, retention.contains(name))?;
                            writable(to, retention.contains(name))?;
                            if from == to
                                || (!fields.remove(to.as_str()) && !retired.contains(name))
                                || !fields.insert(from)
                            {
                                return Err(invalid("字段重命名的目标不存在或名称冲突"));
                            }
                        }
                        Action::RetireColumn { column, .. } => {
                            writable(column, retention.contains(name))?;
                            if !fields.insert(column) {
                                return Err(invalid("废弃字段不能仍在使用"));
                            }
                        }
                        Action::Set { column, value, .. } => {
                            writable(column, retention.contains(name))?;
                            if !retired.contains(name) && !fields.contains(column.as_str()) {
                                return Err(invalid("迁移写入的字段未声明"));
                            }
                            value.validate()?;
                            for col in value.columns() {
                                identifier(col)?;
                                if !retired.contains(name) && !fields.contains(col.as_str()) {
                                    return Err(invalid(format!("迁移读取了未声明的字段：{col}")));
                                }
                            }
                        }
                        _ => unreachable!(),
                    }
                }
            }
        }
    }
    Ok(())
}

pub(super) fn validate_upgrade(old: &SchemaSpec, new: &SchemaSpec) -> CoreResult<()> {
    if old.schema_version > new.schema_version {
        return Err(CoreError::new(
            "PLUGIN_DATABASE_TOO_NEW",
            format!(
                "已有插件数据库版本 {} 高于安装包支持的版本 {}，请更新插件后重试",
                old.schema_version, new.schema_version
            ),
        ));
    }
    if !new.migrations.starts_with(&old.migrations)
        || new
            .migrations
            .iter()
            .skip(old.migrations.len())
            .any(|m| m.to <= old.schema_version)
    {
        return Err(invalid("不可修改或补写已经发布的迁移"));
    }
    if old.schema_version == new.schema_version
        && serde_json::to_value(old)? != serde_json::to_value(new)?
    {
        return Err(invalid("修改 Schema 必须增加 schemaVersion"));
    }
    for table in &old.tables {
        Projection::new(new, old.schema_version, &table.name)?.validate_source(table)?;
    }
    Ok(())
}

pub(super) struct Projection<'a> {
    pub target: Option<&'a TableSpec>,
    actions: Vec<&'a Action>,
}

impl<'a> Projection<'a> {
    pub fn new(schema: &'a SchemaSpec, from: i64, source: &str) -> CoreResult<Self> {
        let mut name = source;
        let mut actions = Vec::new();
        for migration in schema.migrations.iter().filter(|m| m.to > from) {
            for step in &migration.steps {
                if step.table() != name {
                    continue;
                }
                match step {
                    Action::RenameTable { to, .. } => name = to,
                    Action::RetireTable { .. } => {
                        return Ok(Self {
                            target: None,
                            // The entire row goes into recovery storage. Obsolete
                            // conversions must not block archiving the original.
                            actions: Vec::new(),
                        });
                    }
                    _ => actions.push(step),
                }
            }
        }
        let target = schema
            .tables
            .iter()
            .find(|t| t.name == name)
            .ok_or_else(|| invalid(format!("缺少表 {source} 的重命名或废弃声明")))?;
        Ok(Self {
            target: Some(target),
            actions,
        })
    }

    fn validate_source(&self, source: &TableSpec) -> CoreResult<()> {
        let Some(target) = self.target else {
            return Ok(());
        };
        let mut fields: HashMap<_, _> = source
            .columns
            .iter()
            .map(|col| {
                (
                    col.name.as_str(),
                    Field {
                        kind: &col.kind,
                        required: col.not_null,
                        assigned: false,
                    },
                )
            })
            .collect();
        for action in &self.actions {
            match action {
                Action::RenameColumn { from, to, .. } => {
                    let field = fields
                        .remove(from.as_str())
                        .ok_or_else(|| invalid("重命名字段不存在"))?;
                    if fields.insert(to, field).is_some() {
                        return Err(invalid("重命名将覆盖已有字段"));
                    }
                }
                Action::RetireColumn { column, .. } => {
                    fields.remove(column.as_str());
                }
                Action::Set {
                    column,
                    value,
                    when_null,
                    ..
                } => {
                    let mut output = value.output(&fields)?;
                    if *when_null && let Some(old) = fields.get(column.as_str()) {
                        output = old.or(output);
                    }
                    fields.insert(column, output);
                }
                _ => unreachable!(),
            }
        }
        for column in &target.columns {
            match fields.remove(column.name.as_str()) {
                Some(field) if !field.fits(&column.kind, column.not_null) => {
                    return Err(invalid(format!(
                        "字段 {} 变更类型或收紧约束需要显式转换或回填",
                        column.name
                    )));
                }
                None if column.not_null && column.default.is_none() => {
                    return Err(invalid("新增必填字段必须提供默认值或回填规则"));
                }
                _ => (),
            }
        }
        if !fields.is_empty() {
            return Err(invalid("不能隐式删除字段，请声明重命名或废弃操作"));
        }
        Ok(())
    }

    // The return value tracks overwritten values at the point of each
    // operation, including columns already renamed earlier in this chain.
    pub fn transform(&self, row: &mut Map<String, Value>) -> CoreResult<bool> {
        let tombstone = self.target.filter(|table| {
            table.retention.is_some() && row.get("purged_at").is_some_and(|v| !v.is_null())
        });
        if let Some(table) = tombstone
            && table
                .retention
                .as_ref()
                .is_some_and(|rule| rule.preserve.is_empty())
        {
            // A cleared row may contain an old default which cannot be cast
            // (for example, empty text to an integer). No business data remains.
            row.retain(|field, _| {
                matches!(
                    field.as_str(),
                    "id" | "version" | "created_at" | "updated_at" | "deleted_at" | "purged_at"
                )
            });
            super::records::scrub_fields(table, row);
            return Ok(false);
        }
        let mut destructive = self.target.is_none();
        let mut generated = 0usize;
        for action in &self.actions {
            match action {
                Action::RenameColumn { from, to, .. } => {
                    if let Some(value) = row.remove(from)
                        && row.insert(to.clone(), value).is_some()
                    {
                        return Err(invalid("重命名将覆盖已有字段"));
                    }
                }
                Action::RetireColumn { column, .. } => {
                    destructive |= row.remove(column).is_some_and(|v| !v.is_null());
                }
                Action::Set {
                    column,
                    value,
                    when_null,
                    ..
                } => {
                    if !when_null || row.get(column).is_none_or(Value::is_null) {
                        let result = value.evaluate(row)?;
                        generated += serde_json::to_vec(&result)?.len();
                        if generated > 8 * 1024 * 1024 {
                            return Err(invalid("单条记录的迁移中间结果过大"));
                        }
                        destructive |= row
                            .get(column)
                            .is_some_and(|v| !v.is_null() && *v != result);
                        row.insert(column.clone(), result);
                    }
                }
                _ => unreachable!(),
            }
        }
        if let Some(table) = tombstone {
            super::records::scrub_fields(table, row);
            return Ok(false);
        }
        Ok(destructive)
    }
}
