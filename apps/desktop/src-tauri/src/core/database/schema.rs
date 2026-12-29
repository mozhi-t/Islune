use std::collections::HashSet;

use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::core::error::{CoreError, CoreResult};

#[derive(Clone, Debug, Deserialize, Serialize)]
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
    if schema.schema_version < 1 || schema.tables.len() > 64 {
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
        if !tables.insert(table.name.clone()) || table.columns.len() > 128 {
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
                super::query::sql_value(default, &column.kind)?;
            }
        }
        table.columns.retain(|column| {
            !matches!(
                column.name.as_str(),
                "id" | "created_at" | "updated_at" | "deleted_at" | "version"
            )
        });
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
    Ok(schema)
}

fn column_sql(column: &ColumnSpec) -> CoreResult<String> {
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

pub fn install_schema(
    connection: &Connection,
    plugin_id: &str,
    namespace: &str,
    schema: &SchemaSpec,
    old: Option<&SchemaSpec>,
) -> CoreResult<()> {
    if let Some(old_schema) = old {
        if schema.schema_version < old_schema.schema_version {
            return Err(invalid("不能降级数据库 Schema"));
        }
        for old_table in &old_schema.tables {
            let new_table = schema
                .tables
                .iter()
                .find(|table| table.name == old_table.name)
                .ok_or_else(|| invalid("迁移不能隐式删除数据表"))?;
            for old_column in &old_table.columns {
                let new_column = new_table
                    .columns
                    .iter()
                    .find(|column| column.name == old_column.name)
                    .ok_or_else(|| invalid("迁移不能隐式删除字段"))?;
                if old_column.kind != new_column.kind
                    || old_column.primary_key != new_column.primary_key
                    || old_column.not_null != new_column.not_null
                {
                    return Err(invalid("已有字段的类型和约束不能原地改变"));
                }
            }
        }
    }
    for table in &schema.tables {
        let physical = format!("{namespace}_{}", table.name);
        identifier(&physical)?;
        let owner: Option<String> = connection
            .query_row(
                "SELECT plugin_id FROM core_plugin_tables WHERE physical_name=?1",
                [&physical],
                |row| row.get(0),
            )
            .optional()?;
        if owner.as_deref().is_some_and(|owner| owner != plugin_id) {
            return Err(CoreError::new(
                "PERMISSION_DENIED",
                "数据表已经属于其他插件",
            ));
        }
        let previous =
            old.and_then(|schema| schema.tables.iter().find(|item| item.name == table.name));
        if let Some(previous) = previous {
            for column in &table.columns {
                if !previous.columns.iter().any(|item| item.name == column.name) {
                    if column.not_null && column.default.is_none() {
                        return Err(invalid("新增必填字段必须提供默认值"));
                    }
                    connection.execute_batch(&format!(
                        "ALTER TABLE {} ADD COLUMN {}",
                        quote(&physical),
                        column_sql(column)?
                    ))?;
                }
            }
        } else {
            let columns = table
                .columns
                .iter()
                .map(column_sql)
                .collect::<CoreResult<Vec<_>>>()?
                .join(",");
            connection.execute_batch(&format!("CREATE TABLE {} ({columns})", quote(&physical)))?;
            connection.execute_batch(&format!(
                "CREATE INDEX {} ON {} (deleted_at,updated_at)",
                quote(&format!("idx_{physical}_updated")),
                quote(&physical)
            ))?;
        }
        for index in &table.indexes {
            let name = format!("idx_{physical}_{}", index.name);
            let owner: Option<String> = connection
                .query_row(
                    "SELECT tbl_name FROM sqlite_master WHERE type='index' AND name=?1",
                    [&name],
                    |row| row.get(0),
                )
                .optional()?;
            if owner.as_ref().is_some_and(|owner| owner != &physical) {
                return Err(invalid("索引名已被其他表使用"));
            }
            let fields = index
                .columns
                .iter()
                .map(|field| quote(field))
                .collect::<Vec<_>>()
                .join(",");
            connection.execute_batch(&format!(
                "CREATE {}INDEX IF NOT EXISTS {} ON {} ({fields})",
                if index.unique == Some(true) {
                    "UNIQUE "
                } else {
                    ""
                },
                quote(&name),
                quote(&physical)
            ))?;
        }
        connection.execute("INSERT INTO core_plugin_tables(physical_name,plugin_id,logical_name,schema_json,schema_version) VALUES(?1,?2,?3,?4,?5) ON CONFLICT(physical_name) DO UPDATE SET schema_json=excluded.schema_json,schema_version=excluded.schema_version", params![physical,plugin_id,table.name,serde_json::to_string(table)?,schema.schema_version])?;
    }
    Ok(())
}

pub fn init_core(connection: &Connection) -> CoreResult<()> {
    let transaction = connection.unchecked_transaction()?;
    transaction.execute_batch(CORE_SCHEMA)?;
    transaction.commit()?;
    Ok(())
}

use rusqlite::OptionalExtension;

const CORE_SCHEMA: &str = r#"
CREATE TABLE IF NOT EXISTS core_meta(key TEXT PRIMARY KEY,value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS core_settings(scope TEXT NOT NULL CHECK(scope IN ('app','plugin')),owner_id TEXT NOT NULL,key TEXT NOT NULL,section TEXT NOT NULL DEFAULT '',value TEXT NOT NULL,active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),updated_at TEXT NOT NULL,PRIMARY KEY(scope,owner_id,section,key));
CREATE TABLE IF NOT EXISTS core_plugin_storage(plugin_id TEXT NOT NULL,kind TEXT NOT NULL,key TEXT NOT NULL,value TEXT NOT NULL,updated_at TEXT NOT NULL,PRIMARY KEY(plugin_id,kind,key));
CREATE TABLE IF NOT EXISTS core_plugin_data(
    plugin_id TEXT PRIMARY KEY, name TEXT NOT NULL, notice INTEGER NOT NULL DEFAULT 0,
    sync TEXT NOT NULL DEFAULT 'local' CHECK(sync IN ('local','pending','enabled','denied','paused')),
    remote INTEGER NOT NULL DEFAULT 0, download_all INTEGER, etag TEXT, preset INTEGER, preset_version TEXT,
    remote_count INTEGER NOT NULL DEFAULT 0, remote_bytes INTEGER NOT NULL DEFAULT 0,
    token TEXT NOT NULL DEFAULT (hex(randomblob(16))), purge_pending INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS core_plugin_data_files(
    plugin_id TEXT NOT NULL REFERENCES core_plugin_data(plugin_id) ON DELETE CASCADE,
    path TEXT NOT NULL, remote TEXT, base TEXT, stamp TEXT, requested INTEGER NOT NULL DEFAULT 0,
    removed INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(plugin_id,path)
);
CREATE INDEX IF NOT EXISTS idx_plugin_data_removed ON core_plugin_data_files(plugin_id) WHERE removed=1;
CREATE INDEX IF NOT EXISTS idx_plugin_data_requested ON core_plugin_data_files(plugin_id) WHERE requested=1;
CREATE TABLE IF NOT EXISTS core_plugin_data_gc(
    plugin_id TEXT NOT NULL REFERENCES core_plugin_data(plugin_id) ON DELETE CASCADE,
    revision TEXT NOT NULL, blocks INTEGER NOT NULL, guard_etag TEXT NOT NULL,
    PRIMARY KEY(plugin_id,revision)
);
CREATE TABLE IF NOT EXISTS core_plugins(id TEXT PRIMARY KEY,name TEXT NOT NULL,version TEXT NOT NULL,api_version TEXT NOT NULL,db_namespace TEXT NOT NULL UNIQUE,manifest TEXT NOT NULL,settings_json TEXT,schema_json TEXT NOT NULL,schema_version INTEGER NOT NULL,enabled INTEGER NOT NULL DEFAULT 1,installed INTEGER NOT NULL DEFAULT 1,official INTEGER NOT NULL DEFAULT 0,installed_at TEXT NOT NULL,updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS core_plugin_tables(physical_name TEXT PRIMARY KEY,plugin_id TEXT NOT NULL REFERENCES core_plugins(id),logical_name TEXT NOT NULL,schema_json TEXT NOT NULL,schema_version INTEGER NOT NULL,UNIQUE(plugin_id,logical_name));
CREATE TABLE IF NOT EXISTS core_plugin_permissions(plugin_id TEXT NOT NULL REFERENCES core_plugins(id),permission TEXT NOT NULL,granted INTEGER NOT NULL DEFAULT 0,updated_at TEXT NOT NULL,PRIMARY KEY(plugin_id,permission));
CREATE TABLE IF NOT EXISTS core_plugin_migrations(plugin_id TEXT NOT NULL REFERENCES core_plugins(id),version INTEGER NOT NULL,checksum TEXT NOT NULL,applied_at TEXT NOT NULL,PRIMARY KEY(plugin_id,version));
CREATE TABLE IF NOT EXISTS core_dashboards(id TEXT PRIMARY KEY,name TEXT NOT NULL,layouts TEXT NOT NULL DEFAULT '{}',created_at TEXT NOT NULL,updated_at TEXT NOT NULL,deleted_at TEXT,version INTEGER NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS core_widget_instances(id TEXT PRIMARY KEY,dashboard_id TEXT NOT NULL REFERENCES core_dashboards(id),plugin_id TEXT NOT NULL,widget_type TEXT NOT NULL,configuration TEXT NOT NULL DEFAULT '{}',layout TEXT NOT NULL DEFAULT '{}',created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS core_resource_links(id TEXT PRIMARY KEY,source_plugin_id TEXT NOT NULL,source_type TEXT NOT NULL,source_id TEXT NOT NULL,target_plugin_id TEXT NOT NULL,target_type TEXT NOT NULL,target_id TEXT NOT NULL,created_at TEXT NOT NULL,deleted_at TEXT);
CREATE TABLE IF NOT EXISTS core_attachments(id TEXT PRIMARY KEY,plugin_id TEXT NOT NULL,name TEXT NOT NULL,path TEXT NOT NULL,mime_type TEXT,size INTEGER NOT NULL,sha256 TEXT NOT NULL,created_at TEXT NOT NULL,deleted_at TEXT);
CREATE TABLE IF NOT EXISTS core_notifications(id TEXT PRIMARY KEY,plugin_id TEXT NOT NULL,title TEXT NOT NULL,body TEXT NOT NULL,resource_ref TEXT,read_at TEXT,created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS core_notification_jobs(id TEXT PRIMARY KEY,plugin_id TEXT NOT NULL,resource_id TEXT NOT NULL,scheduled_at TEXT NOT NULL,payload TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'pending',delivered_at TEXT);
CREATE TABLE IF NOT EXISTS core_sync_devices(id TEXT PRIMARY KEY,name TEXT NOT NULL DEFAULT '',last_seen_at TEXT NOT NULL,retired_at TEXT);
CREATE TABLE IF NOT EXISTS core_sync_changes(id TEXT PRIMARY KEY,operation_id TEXT NOT NULL UNIQUE,device_id TEXT NOT NULL,sequence INTEGER NOT NULL,plugin_id TEXT NOT NULL,table_name TEXT NOT NULL,record_id TEXT NOT NULL,action TEXT NOT NULL,payload TEXT NOT NULL,base_version INTEGER NOT NULL,version INTEGER NOT NULL,parent_revision TEXT,new_revision TEXT NOT NULL,schema_version INTEGER NOT NULL DEFAULT 1,created_at TEXT NOT NULL,synced_at TEXT,UNIQUE(device_id,sequence));
CREATE INDEX IF NOT EXISTS idx_sync_pending ON core_sync_changes(synced_at,device_id,sequence);
CREATE TABLE IF NOT EXISTS core_sync_resolutions(operation_id TEXT PRIMARY KEY,resolved_revisions TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS core_sync_adoption_records(plugin_id TEXT NOT NULL,table_name TEXT NOT NULL,record_id TEXT NOT NULL,payload TEXT NOT NULL,PRIMARY KEY(plugin_id,table_name,record_id));
CREATE TABLE IF NOT EXISTS core_record_heads(table_name TEXT NOT NULL,record_id TEXT NOT NULL,revision TEXT NOT NULL,tombstone INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(table_name,record_id));
CREATE INDEX IF NOT EXISTS idx_sync_head_revision ON core_record_heads(revision);
CREATE TABLE IF NOT EXISTS core_sync_cursors(device_id TEXT PRIMARY KEY,sequence INTEGER NOT NULL DEFAULT 0,updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS core_sync_bootstrap_cursors(device_id TEXT PRIMARY KEY,sequence INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS core_sync_attachment_state(path TEXT PRIMARY KEY,sha256 TEXT NOT NULL,remote_manifest TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS core_sync_attachment_receipts(object_key TEXT PRIMARY KEY,received_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS core_sync_conflicts(id TEXT PRIMARY KEY,operation_id TEXT NOT NULL UNIQUE,plugin_id TEXT NOT NULL,table_name TEXT NOT NULL,record_id TEXT NOT NULL,local_revision TEXT,remote_revision TEXT NOT NULL,payload TEXT NOT NULL,created_at TEXT NOT NULL,resolved_at TEXT,resolution TEXT);
CREATE TABLE IF NOT EXISTS core_sync_inbox(operation_id TEXT PRIMARY KEY,payload TEXT NOT NULL,reason TEXT NOT NULL,received_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_sync_inbox_received ON core_sync_inbox(received_at,operation_id);
CREATE INDEX IF NOT EXISTS idx_sync_revision ON core_sync_changes(new_revision);
CREATE INDEX IF NOT EXISTS idx_sync_attachment_path ON core_attachments(path,deleted_at);
CREATE TABLE IF NOT EXISTS core_sync_inbox_retry(operation_id TEXT PRIMARY KEY REFERENCES core_sync_inbox(operation_id) ON DELETE CASCADE, attempts INTEGER NOT NULL, next_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS core_sync_received(device_id TEXT NOT NULL,sequence INTEGER NOT NULL,operation_id TEXT NOT NULL,PRIMARY KEY(device_id,sequence));
CREATE TABLE IF NOT EXISTS core_sync_history_repair(device_id TEXT NOT NULL,sequence INTEGER NOT NULL,operation_id TEXT,next_at INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(device_id,sequence));
CREATE INDEX IF NOT EXISTS idx_sync_history_repair_due ON core_sync_history_repair(next_at,device_id,sequence);
CREATE TABLE IF NOT EXISTS core_sync_compacted(scope TEXT NOT NULL,device_id TEXT NOT NULL,sequence INTEGER NOT NULL,PRIMARY KEY(scope,device_id));
CREATE INDEX IF NOT EXISTS idx_sync_compacted_device ON core_sync_compacted(device_id,sequence);
CREATE TABLE IF NOT EXISTS core_sync_attachment_catalogs(object_key TEXT PRIMARY KEY,etag TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS core_sync_attachment_legacy(object_key TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS core_sync_attachment_objects(object_key TEXT PRIMARY KEY,path TEXT NOT NULL,manifest TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_sync_attachment_objects_path ON core_sync_attachment_objects(path);
CREATE TABLE IF NOT EXISTS core_sync_attachment_gc(object_key TEXT PRIMARY KEY,chunks TEXT NOT NULL,remove_manifest INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS core_sync_attachment_tombstones(object_key TEXT NOT NULL,id TEXT NOT NULL,deleted_at TEXT NOT NULL,PRIMARY KEY(object_key,id));
CREATE INDEX IF NOT EXISTS idx_sync_attachment_tombstone_id ON core_sync_attachment_tombstones(id);
CREATE TABLE IF NOT EXISTS core_backup_records(id TEXT PRIMARY KEY,path TEXT NOT NULL,provider TEXT NOT NULL DEFAULT 'local',size INTEGER NOT NULL DEFAULT 0,checksum TEXT,created_at TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'complete');
CREATE VIRTUAL TABLE IF NOT EXISTS core_search USING fts5(plugin_id UNINDEXED,table_name UNINDEXED,record_id UNINDEXED,title,body);
CREATE TABLE IF NOT EXISTS core_search_keys(search_rowid INTEGER PRIMARY KEY,plugin_id TEXT NOT NULL,table_name TEXT NOT NULL,record_id TEXT NOT NULL,UNIQUE(plugin_id,table_name,record_id));
INSERT OR IGNORE INTO core_meta(key,value) VALUES('core_schema_version','1');
"#;
