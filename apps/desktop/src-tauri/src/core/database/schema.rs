use std::collections::HashSet;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::plugin_migrations;
use crate::core::error::{CoreError, CoreResult};

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ColumnSpec {
    pub name: String,
    #[serde(rename = "type")]
    pub kind: String,
    #[serde(default)]
    pub primary_key: bool,
    #[serde(default)]
    pub not_null: bool,
    #[serde(default)]
    pub default: Option<Value>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct TableSpec {
    #[serde(default, rename = "onWrite", skip_serializing_if = "Option::is_none")]
    pub on_write: Option<String>,
    #[serde(default, rename = "onIndex", skip_serializing_if = "Option::is_none")]
    pub on_index: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub derived: Option<bool>,
    pub name: String,
    pub columns: Vec<ColumnSpec>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub indexes: Vec<IndexSpec>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub history: Option<HistoryPolicy>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub search: Option<SearchSpec>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub notification: Option<NotificationRule>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub retention: Option<Retention>,
    #[serde(
        default,
        rename = "beforeUpdate",
        skip_serializing_if = "Option::is_none"
    )]
    pub before_update: Option<Projection>,
}

#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct SearchSpec {
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub fields: Vec<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Projection {
    pub into: String,
    pub fields: std::collections::BTreeMap<String, String>,
    #[serde(default)]
    pub setting: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct IndexSpec {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unique: Option<bool>,
    pub name: String,
    pub columns: Vec<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct HistoryPolicy {
    pub setting: String,
    pub enabled_column: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SchemaSpec {
    #[serde(default, skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    pub procedures: std::collections::BTreeMap<String, String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub maintenance: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub migrate: Option<String>,
    pub schema_version: i64,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub migrations: Vec<plugin_migrations::Migration>,
    pub tables: Vec<TableSpec>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sync_from: Option<i64>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct NotificationRule {
    pub at: String,
    pub title: String,
    pub body: String,
    #[serde(default)]
    pub local_time: Option<String>,
    #[serde(default)]
    pub advance: Option<String>,
    #[serde(default)]
    pub unit_minutes: Option<i64>,
    #[serde(default)]
    pub filter: std::collections::BTreeMap<String, Vec<Value>>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Retention {
    pub days: i64,
    #[serde(default)]
    pub setting: Option<String>,
    #[serde(default)]
    pub tombstone: bool,
    #[serde(default)]
    pub preserve: Vec<String>,
}

pub fn invalid(message: impl Into<String>) -> CoreError {
    CoreError::new("INVALID_SCHEMA", message)
}

pub fn identifier(value: &str) -> CoreResult<()> {
    if value.is_empty()
        || value.len() > 64
        || !value.as_bytes()[0].is_ascii_lowercase()
        || !value
            .bytes()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'_')
    {
        return Err(invalid(format!("无效的数据库标识符：{value}")));
    }
    Ok(())
}

pub fn quote(value: &str) -> String {
    format!("\"{}\"", value.replace('"', "\"\""))
}

impl SchemaSpec {
    pub(crate) fn exports(&self) -> impl Iterator<Item = &String> {
        self.procedures
            .values()
            .chain(self.migrate.iter())
            .chain(self.maintenance.iter())
            .chain(
                self.tables
                    .iter()
                    .flat_map(|t| t.on_write.iter().chain(t.on_index.iter())),
            )
    }
}
pub fn normalize_schema(value: &Value) -> CoreResult<SchemaSpec> {
    let mut schema: SchemaSpec =
        serde_json::from_value(value.clone()).map_err(|_| invalid("数据库 Schema 格式不正确"))?;
    if !(1..=9_007_199_254_740_991).contains(&schema.schema_version) || schema.tables.len() > 64 {
        return Err(invalid("Schema 版本或表数量超出限制"));
    }
    if schema
        .sync_from
        .is_some_and(|v| !(1..=schema.schema_version).contains(&v))
    {
        return Err(invalid("同步兼容版本无效"));
    }
    if schema.procedures.len() > 128
        || schema.procedures.keys().chain(schema.exports()).any(|s| {
            s.is_empty()
                || s.len() > 128
                || !s
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'.' | b'-'))
        })
    {
        return Err(invalid("无效的事务入口"));
    }
    let mut tables = HashSet::new();
    for table in &mut schema.tables {
        identifier(&table.name)?;
        if table.derived == Some(true)
            && (table.on_write.is_some() || table.on_index.is_some() || table.retention.is_some())
        {
            return Err(invalid("派生表不可定义写入回调或清理规则"));
        }
        if !tables.insert(table.name.clone()) || table.columns.len() > 133 {
            return Err(invalid("数据表重复或字段数量超出限制"));
        }
        let mut columns = HashSet::new();
        for column in &mut table.columns {
            identifier(&column.name)?;
            column.kind = column.kind.to_ascii_uppercase();
            if !matches!(column.kind.as_str(), "TEXT" | "INTEGER" | "REAL" | "JSON")
                || !columns.insert(column.name.clone())
                || (column.primary_key && column.name != "id")
            {
                return Err(invalid("字段类型、名称或主键无效"));
            }
            if matches!(
                column.name.as_str(),
                "id" | "created_at" | "updated_at" | "deleted_at" | "version"
            ) {
                let expected = if column.name == "version" {
                    "INTEGER"
                } else {
                    "TEXT"
                };
                if column.kind != expected {
                    return Err(invalid("保留字段类型不能修改"));
                }
            }
            if let Some(default) = &column.default {
                if column.kind == "TEXT" && default.as_str().is_some_and(|s| s.contains('\0')) {
                    return Err(invalid("默认文本不能包含空字符"));
                }
                super::query::sql_value(default, &column.kind)?;
            }
        }
        table.columns.retain(|column| {
            !matches!(
                column.name.as_str(),
                "id" | "created_at" | "updated_at" | "deleted_at" | "version"
            )
        });
        if table.columns.len() > 128 {
            return Err(invalid("插件业务字段数量超出限制"));
        }
        let mut common = vec![
            ColumnSpec {
                name: "id".into(),
                kind: "TEXT".into(),
                primary_key: true,
                not_null: true,
                default: None,
            },
            ColumnSpec {
                name: "created_at".into(),
                kind: "TEXT".into(),
                primary_key: false,
                not_null: true,
                default: Some(Value::String(String::new())),
            },
            ColumnSpec {
                name: "updated_at".into(),
                kind: "TEXT".into(),
                primary_key: false,
                not_null: true,
                default: Some(Value::String(String::new())),
            },
            ColumnSpec {
                name: "deleted_at".into(),
                kind: "TEXT".into(),
                primary_key: false,
                not_null: false,
                default: None,
            },
            ColumnSpec {
                name: "version".into(),
                kind: "INTEGER".into(),
                primary_key: false,
                not_null: true,
                default: Some(Value::from(1)),
            },
        ];
        common.append(&mut table.columns);
        table.columns = common;
        if table.indexes.len() > 16 {
            return Err(invalid("索引数量超出限制"));
        }
        let mut names = HashSet::new();
        for index in &table.indexes {
            identifier(&index.name)?;
            if index.name == "updated"
                || !names.insert(&index.name)
                || !(1..=8).contains(&index.columns.len())
                || index
                    .columns
                    .iter()
                    .any(|name| !table.columns.iter().any(|c| c.name == *name))
            {
                return Err(invalid("索引名称或字段无效"));
            }
        }
        if let Some(rule) = &table.history
            && (rule.setting.is_empty()
                || rule.setting.len() > 256
                || rule.setting.chars().any(char::is_control)
                || !table.columns.iter().any(|column| {
                    column.name == rule.enabled_column
                        && column.kind == "INTEGER"
                        && column.not_null
                        && column.default.as_ref().and_then(Value::as_i64) == Some(1)
                }))
        {
            return Err(invalid("历史记录开关需要默认开启的非空整数字段"));
        }
    }
    for table in &schema.tables {
        let column = |name: &str| table.columns.iter().find(|c| c.name == name);
        if let Some(search) = &table.search
            && (search.fields.len() > 32
                || (search.title.is_empty() && !search.fields.is_empty())
                || (!search.title.is_empty()
                    && column(&search.title).is_none_or(|c| c.kind != "TEXT"))
                || search.fields.iter().any(|name| column(name).is_none()))
        {
            return Err(invalid("搜索字段无效"));
        }
        if let Some(rule) = &table.retention
            && (!(1..=3650).contains(&rule.days)
                || rule
                    .setting
                    .as_ref()
                    .is_some_and(|s| s.is_empty() || s.len() > 96)
                || ["purged_at", "trash_expires_at"].iter().any(|field| {
                    column(field)
                        .is_none_or(|c| c.kind != "TEXT" || c.not_null || c.default.is_some())
                })
                || (!rule.tombstone && !rule.preserve.is_empty())
                || rule.preserve.iter().any(|field| {
                    !table.columns.iter().skip(5).any(|c| c.name == *field)
                        || matches!(field.as_str(), "purged_at" | "trash_expires_at")
                })
                || table
                    .columns
                    .iter()
                    .skip(5)
                    .any(|c| c.not_null && c.default.is_none() && !rule.preserve.contains(&c.name)))
        {
            return Err(invalid("保留期限或清理字段无效"));
        }
        if let Some(rule) = &table.notification
            && (rule.title.trim().is_empty()
                || rule.title.len() > 512
                || column(&rule.at).is_none_or(|c| c.kind != "TEXT")
                || column(&rule.body).is_none_or(|c| c.kind != "TEXT")
                || rule
                    .advance
                    .as_ref()
                    .is_some_and(|name| column(name).is_none_or(|c| c.kind != "INTEGER"))
                || !(1..=10080).contains(&rule.unit_minutes.unwrap_or(1))
                || rule
                    .local_time
                    .as_ref()
                    .is_some_and(|time| chrono::NaiveTime::parse_from_str(time, "%H:%M").is_err())
                || rule.filter.len() > 16
                || rule.filter.iter().any(|(field, choices)| {
                    column(field).is_none() || choices.is_empty() || choices.len() > 32
                }))
        {
            return Err(invalid("通知时间、字段或过滤规则无效"));
        }
        if let Some(rule) = &table.before_update {
            let target = schema
                .tables
                .iter()
                .find(|t| t.name == rule.into)
                .ok_or_else(|| invalid("写入目标表不存在"))?;
            if rule.fields.is_empty()
                || table.name == target.name
                || rule
                    .setting
                    .as_ref()
                    .is_some_and(|key| key.is_empty() || key.len() > 96)
            {
                return Err(invalid("更新前写入规则无效"));
            }
            for (dest, source) in &rule.fields {
                let from = column(source).ok_or_else(|| invalid("来源字段不存在"))?;
                if !target
                    .columns
                    .iter()
                    .skip(5)
                    .any(|c| c.name == *dest && c.kind == from.kind)
                {
                    return Err(invalid("写入字段不存在或类型不一致"));
                }
            }
            if target
                .columns
                .iter()
                .skip(5)
                .any(|c| c.not_null && c.default.is_none() && !rule.fields.contains_key(&c.name))
            {
                return Err(invalid("缺少目标表必填字段"));
            }
        }
    }
    plugin_migrations::validate(&schema)?;
    Ok(schema)
}

pub(super) fn column_sql(column: &ColumnSpec) -> CoreResult<String> {
    let kind = if column.kind == "JSON" {
        "TEXT"
    } else {
        &column.kind
    };
    let mut sql = format!("{} {kind}", quote(&column.name));
    if column.primary_key {
        sql.push_str(" PRIMARY KEY");
    }
    if column.not_null {
        sql.push_str(" NOT NULL");
    }
    if let Some(default) = &column.default {
        let literal = match super::query::sql_value(default, &column.kind)? {
            rusqlite::types::Value::Null => "NULL".into(),
            rusqlite::types::Value::Integer(value) => value.to_string(),
            rusqlite::types::Value::Real(value) => value.to_string(),
            rusqlite::types::Value::Text(value) => format!("'{}'", value.replace('\'', "''")),
            rusqlite::types::Value::Blob(_) => return Err(invalid("不支持 BLOB 默认值")),
        };
        sql.push_str(" DEFAULT ");
        sql.push_str(&literal);
    }
    Ok(sql)
}
