use std::{
    collections::HashSet,
    time::{Duration, Instant},
};

use rusqlite::{
    Connection, OptionalExtension,
    hooks::{AuthAction, Authorization},
    params, params_from_iter,
    types::{Value as SqlValue, ValueRef},
};
use serde_json::{Map, Value, json};
use uuid::Uuid;

use super::{
    ensure_active, now, require_permission,
    schema::{self, TableSpec, quote},
};
use crate::core::error::{CoreError, CoreResult};

pub(crate) struct TableAccess {
    pub physical: String,
    pub spec: TableSpec,
    pub schema_version: i64,
}

pub(crate) fn access(
    connection: &Connection,
    plugin_id: &str,
    logical: &str,
) -> CoreResult<TableAccess> {
    schema::identifier(logical)
        .map_err(|_| CoreError::new("PERMISSION_DENIED", "表名不合法或不属于当前插件"))?;
    let record:Option<(String,String,i64)>=connection.query_row("SELECT physical_name,schema_json,schema_version FROM core_plugin_tables WHERE plugin_id=?1 AND logical_name=?2",params![plugin_id,logical],|row|Ok((row.get(0)?,row.get(1)?,row.get(2)?))).optional()?;
    let (physical, encoded, schema_version) =
        record.ok_or_else(|| CoreError::new("PERMISSION_DENIED", "插件无权访问该数据表"))?;
    Ok(TableAccess {
        physical,
        spec: serde_json::from_str(&encoded)?,
        schema_version,
    })
}

pub(crate) fn sql_value(value: &Value, kind: &str) -> CoreResult<SqlValue> {
    if value.is_null() {
        return Ok(SqlValue::Null);
    }
    match kind {
        "TEXT" => value.as_str().map(|value| SqlValue::Text(value.into())),
        "JSON" => Some(SqlValue::Text(serde_json::to_string(value)?)),
        "INTEGER" => value.as_i64().map(SqlValue::Integer).or_else(|| {
            value
                .as_bool()
                .map(|value| SqlValue::Integer(i64::from(value)))
        }),
        "REAL" => value
            .as_f64()
            .filter(|value| value.is_finite())
            .map(SqlValue::Real),
        _ => None,
    }
    .ok_or_else(|| CoreError::new("INVALID_ARGUMENT", format!("字段值不符合 {kind} 类型")))
}

fn filtered(
    table: &TableAccess,
    payload: &Value,
    include_deleted: bool,
) -> CoreResult<(String, Vec<SqlValue>)> {
    let filter = match payload.get("where") {
        None => Map::new(),
        Some(value) => value
            .as_object()
            .cloned()
            .ok_or_else(|| CoreError::new("INVALID_ARGUMENT", "where 必须是字段和值的对象"))?,
    };
    if filter.len() > 32 {
        return Err(CoreError::new("INVALID_ARGUMENT", "查询条件过多"));
    }
    let mut clauses = Vec::new();
    let mut values = Vec::new();
    if payload["deletedOnly"].as_bool().unwrap_or(false) {
        clauses.push("deleted_at IS NOT NULL".into());
    } else if !include_deleted
        && !payload["includeDeleted"].as_bool().unwrap_or(false)
        && !filter.contains_key("deleted_at")
    {
        clauses.push("deleted_at IS NULL".into());
    }
    for (name, value) in filter {
        let column = table
            .spec
            .columns
            .iter()
            .find(|column| column.name == name)
            .ok_or_else(|| CoreError::new("INVALID_ARGUMENT", "筛选字段不存在"))?;
        if value.is_null() {
            clauses.push(format!("{} IS NULL", quote(&name)));
        } else {
            clauses.push(format!("{}=?", quote(&name)));
            values.push(sql_value(&value, &column.kind)?);
        }
    }
    Ok((
        if clauses.is_empty() {
            String::new()
        } else {
            format!(" WHERE {}", clauses.join(" AND "))
        },
        values,
    ))
}

pub(super) fn guarded<T>(
    connection: &Connection,
    physical: &str,
    f: impl FnOnce() -> CoreResult<T>,
) -> CoreResult<T> {
    let owned = physical.to_string();
    connection.authorizer(Some(
        move |context: rusqlite::hooks::AuthContext<'_>| match context.action {
            AuthAction::Read { table_name, .. }
            | AuthAction::Insert { table_name }
            | AuthAction::Delete { table_name }
            | AuthAction::Update { table_name, .. }
                if table_name == owned =>
            {
                Authorization::Allow
            }
            AuthAction::Select => Authorization::Allow,
            AuthAction::Function { function_name } if function_name == "count" => {
                Authorization::Allow
            }
            _ => Authorization::Deny,
        },
    ))?;
    let started = Instant::now();
    connection.progress_handler(
        1000,
        Some(move || started.elapsed() > Duration::from_secs(2)),
    )?;
    let result = f();
    let progress_clear = connection.progress_handler(0, None::<fn() -> bool>);
    let clear =
        connection.authorizer(None::<fn(rusqlite::hooks::AuthContext<'_>) -> Authorization>);
    progress_clear?;
    clear?;
    result
}

pub(crate) fn row_values(row: &rusqlite::Row<'_>, spec: &TableSpec) -> rusqlite::Result<Value> {
    let mut value = Map::new();
    for (index, column) in spec.columns.iter().enumerate() {
        let cell = match row.get_ref(index)? {
            ValueRef::Null => Value::Null,
            ValueRef::Integer(number) => json!(number),
            ValueRef::Real(number) => json!(number),
            ValueRef::Text(text) => {
                let text = String::from_utf8_lossy(text).into_owned();
                if column.kind == "JSON" {
                    serde_json::from_str(&text).unwrap_or(Value::String(text))
                } else {
                    Value::String(text)
                }
            }
            ValueRef::Blob(bytes) => Value::String(hex::encode(bytes)),
        };
        value.insert(column.name.clone(), cell);
    }
    Ok(Value::Object(value))
}

pub(crate) fn read_rows(
    connection: &Connection,
    table: &TableAccess,
    payload: &Value,
    include_deleted: bool,
    max_limit: usize,
) -> CoreResult<Vec<Value>> {
    let (filter, values) = filtered(table, payload, include_deleted)?;
    let order = payload
        .get("orderBy")
        .map(|value| {
            value
                .as_str()
                .ok_or_else(|| CoreError::new("INVALID_ARGUMENT", "排序字段无效"))
        })
        .transpose()?
        .unwrap_or("updated_at");
    if !table.spec.columns.iter().any(|column| column.name == order) {
        return Err(CoreError::new("INVALID_ARGUMENT", "排序字段不存在"));
    }
    let descending = payload["descending"]
        .as_bool()
        .unwrap_or(payload.get("orderBy").is_none());
    let limit = match payload.get("limit") {
        Some(value) => value
            .as_u64()
            .filter(|value| *value > 0 && *value <= max_limit as u64)
            .ok_or_else(|| {
                CoreError::new("INVALID_ARGUMENT", format!("查询上限须为 1 至 {max_limit}"))
            })? as usize,
        None => max_limit.min(200),
    };
    let offset = match payload.get("offset") {
        Some(value) => value
            .as_u64()
            .filter(|value| *value <= 1_000_000)
            .ok_or_else(|| {
                CoreError::new("INVALID_ARGUMENT", "offset 必须是 0 至 1000000 的整数")
            })?,
        None => 0,
    };
    let direction = if descending { "DESC" } else { "ASC" };
    let ordering = if order == "id" {
        format!("{} {direction}", quote(order))
    } else {
        format!("{} {direction},{} {direction}", quote(order), quote("id"))
    };
    let columns = table
        .spec
        .columns
        .iter()
        .map(|column| quote(&column.name))
        .collect::<Vec<_>>()
        .join(",");
    let sql = format!(
        "SELECT {columns} FROM {}{filter} ORDER BY {ordering} LIMIT {limit} OFFSET {offset}",
        quote(&table.physical),
    );
    guarded(connection, &table.physical, || {
        let mut statement = connection.prepare(&sql)?;
        let rows =
            statement.query_map(params_from_iter(values), |row| row_values(row, &table.spec))?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    })
}

pub(crate) fn select(
    connection: &Connection,
    plugin_id: &str,
    payload: &Value,
    include_deleted: bool,
) -> CoreResult<Value> {
    let logical = payload["table"]
        .as_str()
        .ok_or_else(|| CoreError::new("INVALID_ARGUMENT", "缺少逻辑表名"))?;
    let table = access(connection, plugin_id, logical)?;
    Ok(Value::Array(read_rows(
        connection,
        &table,
        payload,
        include_deleted,
        1000,
    )?))
}

pub(crate) fn count(
    connection: &Connection,
    plugin_id: &str,
    payload: &Value,
) -> CoreResult<Value> {
    let logical = payload["table"]
        .as_str()
        .ok_or_else(|| CoreError::new("INVALID_ARGUMENT", "缺少逻辑表名"))?;
    let table = access(connection, plugin_id, logical)?;
    let (filter, values) = filtered(&table, payload, false)?;
    guarded(connection, &table.physical, || {
        let count: i64 = connection.query_row(
            &format!("SELECT count(*) FROM {}{filter}", quote(&table.physical)),
            params_from_iter(values),
            |row| row.get(0),
        )?;
        Ok(json!({"count":count}))
    })
}

pub(crate) fn validate_values(
    table: &TableAccess,
    values: &Map<String, Value>,
    remote: bool,
) -> CoreResult<()> {
    for (name, value) in values {
        let column = table
            .spec
            .columns
            .iter()
            .find(|column| column.name == *name)
            .ok_or_else(|| CoreError::new("INVALID_ARGUMENT", format!("字段不存在：{name}")))?;
        if !remote
            && matches!(
                name.as_str(),
                "created_at" | "updated_at" | "deleted_at" | "version"
            )
        {
            return Err(CoreError::new(
                "INVALID_ARGUMENT",
                "记录版本和时间由 Core 管理",
            ));
        }
        if column.not_null && value.is_null() {
            return Err(CoreError::new(
                "INVALID_ARGUMENT",
                format!("必填字段不能留空：{name}"),
            ));
        }
        sql_value(value, &column.kind)?;
    }
    Ok(())
}

pub(crate) fn insert_row(
    connection: &Connection,
    table: &TableAccess,
    values: &Map<String, Value>,
    replace: bool,
) -> CoreResult<()> {
    validate_values(table, values, true)?;
    let names = values
        .keys()
        .map(|name| quote(name))
        .collect::<Vec<_>>()
        .join(",");
    let placeholders = std::iter::repeat_n("?", values.len())
        .collect::<Vec<_>>()
        .join(",");
    let arguments = values
        .iter()
        .map(|(name, value)| {
            sql_value(
                value,
                &table
                    .spec
                    .columns
                    .iter()
                    .find(|column| column.name == *name)
                    .unwrap()
                    .kind,
            )
        })
        .collect::<CoreResult<Vec<_>>>()?;
    let suffix = if replace {
        let updates = values
            .keys()
            .filter(|name| name.as_str() != "id")
            .map(|name| format!("{}=excluded.{}", quote(name), quote(name)))
            .collect::<Vec<_>>()
            .join(",");
        format!(" ON CONFLICT(id) DO UPDATE SET {updates}")
    } else {
        String::new()
    };
    guarded(connection, &table.physical, || {
        connection.execute(
            &format!(
                "INSERT INTO {}({names}) VALUES({placeholders}){suffix}",
                quote(&table.physical)
            ),
            params_from_iter(arguments),
        )?;
        Ok(())
    })
}

pub(crate) fn mutate(
    connection: &Connection,
    plugin_id: &str,
    operation: &str,
    payload: Value,
    allow_all: bool,
) -> CoreResult<Value> {
    let logical = payload["table"]
        .as_str()
        .ok_or_else(|| CoreError::new("INVALID_ARGUMENT", "缺少逻辑表名"))?;
    let table = access(connection, plugin_id, logical)?;
    let supplied = payload
        .get("values")
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default();
    validate_values(&table, &supplied, false)?;
    if operation != "insert" && supplied.contains_key("id") {
        return Err(CoreError::new("INVALID_ARGUMENT", "记录 ID 不能更改"));
    }
    let time = now();
    if operation == "insert" {
        let mut values = supplied;
        let id = match values.get("id") {
            None => Uuid::new_v4().to_string(),
            Some(value) => value
                .as_str()
                .filter(|id| !id.is_empty() && id.len() <= 256)
                .ok_or_else(|| CoreError::new("INVALID_ARGUMENT", "记录 ID 无效"))?
                .into(),
        };
        values.insert("id".into(), json!(id));
        values.insert("created_at".into(), json!(time));
        values.insert("updated_at".into(), json!(time));
        values.insert("version".into(), json!(1));
        insert_row(connection, &table, &values, false)?;
        let row = read_rows(
            connection,
            &table,
            &json!({"where":{"id":id},"limit":1}),
            true,
            1,
        )?
        .into_iter()
        .next()
        .ok_or_else(|| CoreError::new("DATABASE_ERROR", "新记录读取失败"))?;
        super::sync::append_change(connection, plugin_id, &table, "insert", &row, 0)?;
        index_record(connection, plugin_id, &table, &row)?;
        return Ok(row);
    }
    if operation != "update" && operation != "delete" && operation != "restore" {
        return Err(CoreError::new("UNKNOWN_OPERATION", "写入操作不受支持"));
    }
    let filter = payload
        .get("where")
        .and_then(Value::as_object)
        .ok_or_else(|| CoreError::new("INVALID_ARGUMENT", "更新和删除必须提供 where 条件"))?;
    if filter.is_empty() && !allow_all {
        return Err(CoreError::new(
            "INVALID_ARGUMENT",
            "禁止无条件更新或删除所有记录",
        ));
    }
    if operation == "update" && supplied.is_empty() {
        return Err(CoreError::new("INVALID_ARGUMENT", "更新内容不能为空"));
    }
    let expected_version = if operation == "update" {
        payload
            .get("expectedVersion")
            .map(|value| {
                value
                    .as_i64()
                    .filter(|version| *version >= 1)
                    .ok_or_else(|| {
                        CoreError::new("INVALID_ARGUMENT", "expectedVersion 必须是正整数")
                    })
            })
            .transpose()?
    } else {
        None
    };
    let mut read = payload.clone();
    read["limit"] = json!(if allow_all { 1_000_000 } else { 1000 });
    if operation == "restore" {
        read["deletedOnly"] = json!(true);
    }
    let records = read_rows(
        connection,
        &table,
        &read,
        false,
        if allow_all { 1_000_000 } else { 1000 },
    )?;
    // dispatch holds an IMMEDIATE transaction. Check every selected row before
    // writing history, sync changes or business data, including multi-row calls.
    if let Some(expected) = expected_version
        && records
            .iter()
            .any(|record| record["version"].as_i64() != Some(expected))
    {
        return Err(CoreError::new(
            "VERSION_CONFLICT",
            "数据已在另一处更新，请另存/重开比较",
        ));
    }
    let mut result = Vec::new();
    for before in records {
        if operation == "update" {
            archive_revision(connection, plugin_id, logical, &before)?;
        }
        let base = before["version"].as_i64().unwrap_or(0);
        let mut after = before.as_object().cloned().unwrap_or_default();
        for (name, value) in &supplied {
            after.insert(name.clone(), value.clone());
        }
        after.insert("updated_at".into(), json!(time));
        after.insert("version".into(), json!(super::next_version(base)?));
        if operation == "delete" {
            after.insert("deleted_at".into(), json!(time));
        }
        if operation == "restore" {
            after.insert("deleted_at".into(), Value::Null);
        }
        insert_row(connection, &table, &after, true)?;
        let row = Value::Object(after);
        super::sync::append_change(
            connection,
            plugin_id,
            &table,
            if operation == "restore" {
                "update"
            } else {
                operation
            },
            &row,
            base,
        )?;
        index_record(connection, plugin_id, &table, &row)?;
        result.push(row);
    }
    match result.len() {
        0 if allow_all => Ok(json!([])),
        0 => Err(CoreError::new("RECORD_NOT_FOUND", "记录不存在或已删除")),
        1 => Ok(result.remove(0)),
        _ => Ok(Value::Array(result)),
    }
}

pub(super) fn archive_revision(
    connection: &Connection,
    plugin_id: &str,
    logical: &str,
    before: &Value,
) -> CoreResult<()> {
    let values = match (plugin_id, logical) {
        ("official.notes", "documents") => {
            json!({"document_id":before["id"],"title":before["title"],"content":before["content"],"plain_text":before["plain_text"],"document_version":before["version"]})
        }
        ("official.whiteboard", "boards") => {
            json!({"board_id":before["id"],"elements":before["elements"],"app_state":before["app_state"],"files":before["files"],"board_version":before["version"]})
        }
        _ => return Ok(()),
    };
    mutate(
        connection,
        plugin_id,
        "insert",
        json!({"table":"revisions","values":values}),
        false,
    )?;
    Ok(())
}

pub(crate) fn index_record(
    connection: &Connection,
    plugin_id: &str,
    table: &TableAccess,
    row: &Value,
) -> CoreResult<()> {
    let id = row["id"].as_str().unwrap_or_default();
    connection.execute(
        "DELETE FROM core_search WHERE plugin_id=?1 AND table_name=?2 AND record_id=?3",
        params![plugin_id, table.spec.name, id],
    )?;
    if !row["deleted_at"].is_null() {
        return Ok(());
    }
    if ![
        "documents",
        "events",
        "tasks",
        "items",
        "services",
        "boards",
    ]
    .contains(&table.spec.name.as_str())
        && !table
            .spec
            .columns
            .iter()
            .any(|column| column.name == "title")
    {
        return Ok(());
    }
    let title = row["title"]
        .as_str()
        .or_else(|| row["name"].as_str())
        .filter(|title| !title.is_empty())
        .unwrap_or("未命名");
    let body = ["plain_text", "description", "content", "notes", "url"]
        .iter()
        .filter_map(|field| row.get(*field))
        .map(|value| {
            value
                .as_str()
                .map(str::to_string)
                .unwrap_or_else(|| value.to_string())
        })
        .collect::<Vec<_>>()
        .join(" ");
    connection.execute(
        "INSERT INTO core_search(plugin_id,table_name,record_id,title,body) VALUES(?1,?2,?3,?4,?5)",
        params![plugin_id, table.spec.name, id, title, body],
    )?;
    Ok(())
}

pub(crate) fn search(connection: &Connection, input: &str) -> CoreResult<Value> {
    let input = input.trim();
    if input.is_empty() {
        return Ok(json!([]));
    }
    if input.len() > 512 {
        return Err(CoreError::new("INVALID_ARGUMENT", "搜索文字过长"));
    }
    let terms = input
        .split_whitespace()
        .take(12)
        .map(|term| format!("\"{}\"*", term.replace('"', "\"\"")))
        .collect::<Vec<_>>()
        .join(" AND ");
    let mut results = Vec::new();
    let mut seen = HashSet::new();
    for (sql, argument) in [
        (
            "SELECT s.plugin_id,s.table_name,s.record_id,s.title,s.body FROM core_search s JOIN core_plugins p ON p.id=s.plugin_id WHERE core_search MATCH ?1 AND p.enabled=1 AND p.installed=1 ORDER BY rank LIMIT 50",
            terms,
        ),
        (
            "SELECT s.plugin_id,s.table_name,s.record_id,s.title,s.body FROM core_search s JOIN core_plugins p ON p.id=s.plugin_id WHERE (s.title LIKE ?1 ESCAPE '\\' OR s.body LIKE ?1 ESCAPE '\\') AND p.enabled=1 AND p.installed=1 LIMIT 50",
            format!(
                "%{}%",
                input
                    .replace('\\', "\\\\")
                    .replace('%', "\\%")
                    .replace('_', "\\_")
            ),
        ),
    ] {
        let mut statement = connection.prepare(sql)?;
        let rows = statement.query_map([argument], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, String>(4)?,
            ))
        })?;
        for row in rows {
            let (plugin, resource, id, title, body) = row?;
            if results.len() < 50 && seen.insert((plugin.clone(), resource.clone(), id.clone())) {
                results.push(json!({"pluginId":plugin,"resourceType":resource,"id":id,"title":title,"excerpt":body.chars().take(180).collect::<String>(),"reference":{"pluginId":plugin,"resourceType":resource,"resourceId":id}}));
            }
        }
    }
    Ok(Value::Array(results))
}

fn resource_access(
    connection: &Connection,
    consumer: &str,
    payload: &Value,
    action: &str,
) -> CoreResult<(String, Value)> {
    let provider = payload["provider"]
        .as_str()
        .ok_or_else(|| CoreError::new("INVALID_ARGUMENT", "缺少资源提供者"))?;
    let resource = payload["resource"]
        .as_str()
        .ok_or_else(|| CoreError::new("INVALID_ARGUMENT", "缺少资源类型"))?;
    ensure_active(connection, provider)?;
    if consumer != provider {
        let broad = if action == "read" {
            "resources.read"
        } else {
            "resources.write"
        };
        if require_permission(connection, consumer, broad).is_err() {
            require_permission(
                connection,
                consumer,
                &format!("resources.{provider}.{resource}.{action}"),
            )?;
        }
    }
    let encoded: String = connection.query_row(
        "SELECT manifest FROM core_plugins WHERE id=?1",
        [provider],
        |row| row.get(0),
    )?;
    let manifest: Value = serde_json::from_str(&encoded)?;
    let contribution = manifest["contributes"]["resources"]
        .as_array()
        .and_then(|resources| {
            resources.iter().find(|definition| {
                definition["type"].as_str() == Some(resource)
                    && definition["actions"].as_array().is_some_and(|actions| {
                        actions.iter().any(|value| value.as_str() == Some(action))
                    })
            })
        })
        .cloned()
        .ok_or_else(|| CoreError::new("RESOURCE_NOT_EXPORTED", "提供者未公开该资源操作"))?;
    Ok((provider.into(), contribution))
}

pub(crate) fn resource_query(
    connection: &Connection,
    consumer: &str,
    payload: &Value,
) -> CoreResult<Value> {
    if payload["action"].as_str().unwrap_or("read") != "read" {
        return Err(CoreError::new("INVALID_ARGUMENT", "资源查询仅支持 read"));
    }
    let (provider, definition) = resource_access(connection, consumer, payload, "read")?;
    let mut request = payload.clone();
    request["table"] = definition["table"].clone();
    let mut result = select(connection, &provider, &request, false)?;
    if let Some(fields) = definition["fields"].as_array()
        && let Some(rows) = result.as_array_mut()
    {
        for row in rows {
            if let Some(object) = row.as_object_mut() {
                object.retain(|key, _| {
                    key == "id" || fields.iter().any(|field| field.as_str() == Some(key))
                });
            }
        }
    }
    Ok(result)
}

pub(crate) fn resource_create(
    connection: &Connection,
    consumer: &str,
    payload: &Value,
) -> CoreResult<Value> {
    let (provider, definition) = resource_access(connection, consumer, payload, "create")?;
    let mut request = payload.clone();
    request["table"] = definition["table"].clone();
    mutate(connection, &provider, "insert", request, false)
}
