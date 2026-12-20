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

impl TableAccess {
    // Evaluate the package's rule once, before any snapshots are written.
    pub(super) fn records_history(
        &self,
        connection: &Connection,
        plugin: &str,
        before: Option<&Value>,
        values: &Map<String, Value>,
    ) -> CoreResult<bool> {
        let Some(rule) = &self.spec.history else {
            // Packages predating declarative history used a global setting only.
            return Ok(
                super::settings::plugin_value(connection, plugin, "historyEnabled")? == true,
            );
        };
        let enabled = &rule.enabled_column;
        Ok(before.is_none_or(|row| row[enabled.as_str()] != 0)
            && values.get(enabled).is_none_or(|value| value != 0)
            && super::settings::plugin_value(connection, plugin, &rule.setting)? == true)
    }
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
    let mut spec: TableSpec = serde_json::from_str(&encoded)?;
    if spec.retention.is_none() && spec.columns.iter().any(|c| c.name == "purged_at") {
        spec.retention = super::trash::legacy(plugin_id, logical, schema_version);
    }
    Ok(TableAccess {
        physical,
        spec,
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
    if table.spec.retention.is_some() && !include_deleted {
        clauses.push("purged_at IS NULL".into());
    }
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
            AuthAction::Function {
                function_name: "count",
            } => Authorization::Allow,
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
    read_page(
        connection,
        table,
        payload,
        include_deleted,
        max_limit,
        false,
    )
}

fn read_page(
    connection: &Connection,
    table: &TableAccess,
    payload: &Value,
    include_deleted: bool,
    max_limit: usize,
    project: bool,
) -> CoreResult<Vec<Value>> {
    let (mut filter, mut values) = filtered(table, payload, include_deleted)?;
    let invalid = || CoreError::new("INVALID_ARGUMENT", "查询字段、条件或分页游标无效");
    let field = |name: &str| {
        table
            .spec
            .columns
            .iter()
            .find(|column| column.name == name)
            .ok_or_else(invalid)
    };
    let mut order = match payload.get("orderBy") {
        None => vec!["updated_at"],
        Some(Value::String(name)) => vec![name.as_str()],
        Some(Value::Array(fields)) if project && (2..=5).contains(&fields.len()) => fields
            .iter()
            .map(|v| v.as_str().ok_or_else(invalid))
            .collect::<CoreResult<Vec<_>>>()?,
        _ => return Err(invalid()),
    };
    if order.last() != Some(&"id") {
        order.push("id");
    }
    let mut seen = HashSet::new();
    for name in &order {
        field(name)?;
        if !seen.insert(name) {
            return Err(invalid());
        }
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
    let ordering = order
        .iter()
        .map(|name| format!("{} {direction}", quote(name)))
        .collect::<Vec<_>>()
        .join(",");
    let mut add_condition = |condition: String| {
        filter.push_str(if filter.is_empty() {
            " WHERE "
        } else {
            " AND "
        });
        filter.push_str(&condition);
    };
    if project && let Some(ids) = payload.get("ids") {
        let ids = ids
            .as_array()
            .filter(|ids| (1..=1000).contains(&ids.len()))
            .ok_or_else(invalid)?;
        add_condition(format!("id IN ({})", vec!["?"; ids.len()].join(",")));
        for id in ids {
            values.push(SqlValue::Text(id.as_str().ok_or_else(invalid)?.to_owned()));
        }
    }
    if project && let Some(conditions) = payload.get("conditions") {
        for condition in conditions
            .as_array()
            .filter(|items| items.len() <= 32)
            .ok_or_else(invalid)?
        {
            let column = field(condition["field"].as_str().ok_or_else(invalid)?)?;
            let op = match condition["op"].as_str() {
                Some("lt") => "<",
                Some("lte") => "<=",
                Some("gt") => ">",
                Some("gte") => ">=",
                Some("ne") => "<>",
                _ => return Err(invalid()),
            };
            if condition["value"].is_null() {
                return Err(invalid());
            }
            add_condition(format!("{} {op} ?", quote(&column.name)));
            values.push(sql_value(&condition["value"], &column.kind)?);
        }
    }
    if project && let Some(cursor) = payload.get("after") {
        if offset != 0 {
            return Err(invalid());
        }
        let cmp = if descending { "<" } else { ">" };
        let keys = order
            .iter()
            .map(|name| quote(name))
            .collect::<Vec<_>>()
            .join(",");
        add_condition(format!(
            "({keys}) {cmp} ({})",
            vec!["?"; order.len()].join(",")
        ));
        for (i, name) in order[..order.len() - 1].iter().enumerate() {
            let column = field(name)?;
            let value = if order.len() == 2 {
                &cursor["value"]
            } else {
                &cursor["value"][i]
            };
            if !column.not_null || value.is_null() {
                return Err(invalid());
            }
            values.push(sql_value(value, &column.kind)?);
        }
        values.push(SqlValue::Text(
            cursor["id"].as_str().ok_or_else(invalid)?.to_owned(),
        ));
    }
    let mut subset;
    let spec = if project && let Some(fields) = payload.get("fields") {
        let fields = fields
            .as_array()
            .filter(|v| !v.is_empty())
            .ok_or_else(invalid)?;
        subset = table.spec.clone();
        subset
            .columns
            .retain(|c| fields.iter().any(|field| field == &c.name));
        if subset.columns.len() != fields.len() {
            return Err(invalid());
        }
        &subset
    } else {
        &table.spec
    };
    let columns = spec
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
        let rows = statement.query_map(params_from_iter(values), |row| row_values(row, spec))?;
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
    Ok(Value::Array(read_page(
        connection,
        &table,
        payload,
        include_deleted,
        1000,
        true,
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
        if table
            .spec
            .history
            .as_ref()
            .is_some_and(|rule| rule.enabled_column == *name)
            && !matches!(value.as_i64(), Some(0 | 1))
        {
            return Err(CoreError::new(
                "INVALID_ARGUMENT",
                "历史记录开关只接受 0 或 1",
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
    let mut canonical = Value::Object(values.clone());
    super::fragments::canonical_refs(&mut canonical);
    let values = canonical.as_object().unwrap();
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
    mutate_with_history(connection, plugin_id, operation, payload, allow_all, None)
}

pub(super) fn restore_note_content(
    connection: &Connection,
    payload: Value,
    source: &str,
) -> CoreResult<Value> {
    mutate_with_history(
        connection,
        "official.notes",
        "update",
        payload,
        false,
        Some(source),
    )
}

fn mutate_with_history(
    connection: &Connection,
    plugin_id: &str,
    operation: &str,
    payload: Value,
    allow_all: bool,
    history_source: Option<&str>,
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
    if plugin_id == super::fragments::PLUGIN && matches!(logical, "tags" | "item_tags") {
        return Err(CoreError::new(
            "PERMISSION_DENIED",
            "标签索引由正文自动维护",
        ));
    }
    if table.spec.retention.is_some()
        && (supplied.contains_key("purged_at") || supplied.contains_key("trash_expires_at"))
    {
        return Err(CoreError::new(
            "PERMISSION_DENIED",
            "永久删除标记由Core维护",
        ));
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
        let mut record_history = false;
        if plugin_id == "official.notes" && logical == "documents" {
            values.entry("content").or_insert(json!({}));
            record_history = table.records_history(connection, plugin_id, None, &values)?;
            super::note_format::prepare(connection, &id, None, &mut values, record_history)?;
        }
        if plugin_id == "official.notes" && logical == "folders" {
            super::note_format::validate_folder(connection, &id, &values)?;
        }
        if plugin_id == super::fragments::PLUGIN
            && logical == "items"
            && (table.schema_version <= 4
                || !["document", "title", "content", "tags", "url"]
                    .iter()
                    .all(|k| values.contains_key(*k)))
        {
            super::fragments::prepare(&mut values, None)?;
        }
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
        if record_history {
            super::note_history::archive(connection, None, &row, "create", None)?;
        }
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
    let expected_version = if matches!(operation, "update" | "delete" | "restore") {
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
    if operation == "restore"
        && table.spec.retention.is_some()
        && records
            .iter()
            .any(|row| row.get("purged_at").is_some_and(|value| !value.is_null()))
    {
        return Err(CoreError::new(
            "RECORD_NOT_FOUND",
            "笔记已被永久删除，无法还原",
        ));
    }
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
    let retention = table.spec.retention.as_ref();
    let has_expiry = retention.is_some()
        && table
            .spec
            .columns
            .iter()
            .any(|column| column.name == "trash_expires_at");
    if operation == "restore"
        && let Some(rule) = retention
        && records.iter().any(|row| {
            row["deleted_at"].as_str().is_some_and(|deleted| {
                rule.expires(deleted, row["trash_expires_at"].as_str())
                    .is_some_and(|at| at <= chrono::Utc::now())
            })
        })
    {
        return Err(CoreError::new("RECORD_NOT_FOUND", "记录已超过回收站保留期限"));
    }
    let expiry = if operation == "delete"
        && let Some(rule) = retention
    {
        rule.stamp(connection, plugin_id, &time)?
    } else {
        None
    };
    let mut result = Vec::new();
    for before in records {
        if operation == "delete" && plugin_id == "official.notes" && logical == "folders" {
            super::note_tree::promote_children(connection, &before)?;
        }
        let mut supplied = supplied.clone();
        let mut record_history = false;
        if operation == "update" && plugin_id == "official.notes" {
            let id = before["id"].as_str().unwrap();
            if logical == "documents" {
                record_history =
                    table.records_history(connection, plugin_id, Some(&before), &supplied)?;
                super::note_format::prepare(
                    connection,
                    id,
                    Some(&before),
                    &mut supplied,
                    record_history,
                )?;
            } else if logical == "folders" {
                super::note_format::validate_folder(connection, id, &supplied)?;
            }
        }
        if operation == "update" && !(plugin_id == "official.notes" && logical == "documents") {
            project_before_update(connection, plugin_id, &table, &before)?;
        }
        if operation == "update"
            && plugin_id == super::fragments::PLUGIN
            && logical == "items"
            && (table.schema_version <= 4
                || !["document", "title", "content", "tags", "url"]
                    .iter()
                    .all(|k| supplied.contains_key(*k)))
        {
            super::fragments::prepare(&mut supplied, Some(&before))?;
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
            if has_expiry {
                after.insert("trash_expires_at".into(), json!(expiry));
            }
        }
        if operation == "restore" {
            after.insert("deleted_at".into(), Value::Null);
            if has_expiry {
                after.insert("trash_expires_at".into(), Value::Null);
            }
            if plugin_id == super::task_list::PLUGIN && logical == "tasks"
                && table.schema_version >= 3 && after.get("completed").and_then(Value::as_i64) == Some(1)
            {
                after.insert("completed_cleanup_at".into(), json!(time));
            }
        }
        insert_row(connection, &table, &after, true)?;
        let row = Value::Object(after);
        if record_history {
            super::note_history::archive(
                connection,
                Some(&before),
                &row,
                if history_source.is_some() {
                    "restore"
                } else {
                    "edit"
                },
                history_source,
            )?;
        }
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

pub(super) fn project_before_update(
    connection: &Connection,
    plugin_id: &str,
    table: &TableAccess,
    before: &Value,
) -> CoreResult<()> {
    if let Some(rule) = &table.spec.before_update {
        if let Some(key) = &rule.setting
            && super::settings::plugin_value(connection, plugin_id, key)? == false
        {
            return Ok(());
        }
        let values: Map<String, Value> = rule
            .fields
            .iter()
            .map(|(dest, source)| (dest.clone(), before[source].clone()))
            .collect();
        // Only INSERT is allowed, so projections cannot recursively trigger themselves.
        mutate(
            connection,
            plugin_id,
            "insert",
            json!({"table":rule.into,"values":values}),
            false,
        )?;
        return Ok(());
    }
    // Compatibility for packages published before projections were available.
    let values = match (plugin_id, table.spec.name.as_str()) {
        ("official.whiteboard", "boards") if table.schema_version == 1 => {
            if super::settings::plugin_value(connection, plugin_id, "historyEnabled")? == false {
                return Ok(());
            }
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

pub(super) fn reindex(connection: &Connection, plugin_id: &str, name: &str) -> CoreResult<()> {
    let table = access(connection, plugin_id, name)?;
    let columns = table
        .spec
        .columns
        .iter()
        .map(|c| quote(&c.name))
        .collect::<Vec<_>>()
        .join(",");
    let mut stmt = connection.prepare(&format!(
        "SELECT {columns} FROM {} WHERE deleted_at IS NULL",
        quote(&table.physical)
    ))?;
    for row in stmt.query_map([], |row| row_values(row, &table.spec))? {
        index_search(connection, plugin_id, &table, &row?)?;
    }
    Ok(())
}

pub(crate) fn index_record(
    connection: &Connection,
    plugin_id: &str,
    table: &TableAccess,
    row: &Value,
) -> CoreResult<()> {
    let canonical;
    if table
        .spec
        .retention
        .as_ref()
        .is_some_and(|policy| !policy.tombstone)
        && !row["purged_at"].is_null()
        && plugin_id != super::fragments::PLUGIN
    {
        if row["deleted_at"].is_null() {
            return Err(CoreError::new(
                "INVALID_ARGUMENT",
                "清理标记只能用于已删除的记录",
            ));
        }
        guarded(connection, &table.physical, || {
            connection.execute(
                &format!("DELETE FROM {} WHERE id=?1", quote(&table.physical)),
                [&row["id"].as_str().unwrap_or_default()],
            )?;
            Ok(())
        })?;
    }
    let row = if plugin_id == super::fragments::PLUGIN && table.spec.name == "items" {
        super::fragments::index(connection, row)?;
        if table.schema_version >= 5 {
            return index_search(connection, plugin_id, table, row);
        }
        let mut values = row.as_object().cloned().unwrap_or_default();
        super::fragments::prepare(&mut values, None)?;
        canonical = Value::Object(values);
        &canonical
    } else {
        row
    };

    index_search(connection, plugin_id, table, row)
}

fn index_search(
    connection: &Connection,
    plugin_id: &str,
    table: &TableAccess,
    row: &Value,
) -> CoreResult<()> {
    let id = row["id"].as_str().unwrap_or_default();
    let search_rowid: Option<i64> = connection
        .query_row(
            "SELECT search_rowid FROM core_search_keys WHERE plugin_id=?1 AND table_name=?2 AND record_id=?3",
            params![plugin_id, table.spec.name, id],
            |row| row.get(0),
        )
        .optional()?;
    if let Some(search_rowid) = search_rowid {
        // rowid is the FTS lookup key. The identity predicates additionally protect another
        // record if a damaged imported mapping ever points at its row.
        connection.execute(
            "DELETE FROM core_search WHERE rowid=?1 AND plugin_id=?2 AND table_name=?3 AND record_id=?4",
            params![search_rowid, plugin_id, table.spec.name, id],
        )?;
    }
    if !row["deleted_at"].is_null() {
        return Ok(());
    }
    let (title, fields): (Option<&str>, Vec<&str>) = if let Some(search) = &table.spec.search {
        if search.title.is_empty() {
            return Ok(());
        }
        (
            row[&search.title].as_str(),
            search.fields.iter().map(String::as_str).collect(),
        )
    } else {
        // Legacy packages did not declare searchable fields.
        if (plugin_id == "official.notes"
            && matches!(table.spec.name.as_str(), "revisions" | "block_revisions"))
            || (!matches!(
                table.spec.name.as_str(),
                "documents" | "events" | "tasks" | "items" | "services" | "boards"
            ) && !table
                .spec
                .columns
                .iter()
                .any(|column| column.name == "title"))
        {
            return Ok(());
        }
        (
            row["title"].as_str().or_else(|| row["name"].as_str()),
            vec!["plain_text", "description", "content", "notes", "url"],
        )
    };
    let title = title.filter(|title| !title.is_empty()).unwrap_or("未命名");
    let body = fields
        .into_iter()
        .filter_map(|field| row.get(field))
        .map(|value| {
            value
                .as_str()
                .map(str::to_string)
                .unwrap_or_else(|| value.to_string())
        })
        .collect::<Vec<_>>()
        .join(" ");
    let search_rowid = match search_rowid {
        Some(search_rowid) => search_rowid,
        None => {
            connection.execute(
                "INSERT INTO core_search_keys(plugin_id,table_name,record_id) VALUES(?1,?2,?3)",
                params![plugin_id, table.spec.name, id],
            )?;
            connection.last_insert_rowid()
        }
    };
    connection.execute(
        "INSERT INTO core_search(rowid,plugin_id,table_name,record_id,title,body) VALUES(?1,?2,?3,?4,?5,?6)",
        params![search_rowid, plugin_id, table.spec.name, id, title, body],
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

pub(super) fn resource_access(
    connection: &Connection,
    consumer: &str,
    payload: &Value,
    action: &str,
) -> CoreResult<(String, Value)> {
    let provider = payload["provider"]
        .as_str()
        .ok_or_else(|| CoreError::new("INVALID_ARGUMENT", "缺少资源提供者"))?;
    let provider = if provider == "official.ideas" {
        super::fragments::PLUGIN
    } else {
        provider
    };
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

#[cfg(test)]
mod search_index_tests {
    use crate::core::database::{Database, schema};
    use serde_json::{Value, json};
    use std::path::Path;

    fn seeded(path: &Path) -> Database {
        let database = Database::open(path).unwrap();
        database.seed_official_plugins().unwrap();
        database
    }

    fn insert_note(database: &Database, id: &str, title: &str) -> Value {
        database.dispatch(
            "official.notes", "insert",
            json!({"table":"documents","values":{"id":id,"title":title,"plain_text":"迁移前正文"}}),
        ).unwrap()
    }

    fn document_index_rows(database: &Database, id: &str) -> Vec<(i64, String)> {
        let connection = database.connection.lock().unwrap();
        let mut statement = connection.prepare(
            "SELECT rowid,title FROM core_search WHERE plugin_id='official.notes' AND table_name='documents' AND record_id=?1 ORDER BY rowid"
        ).unwrap();
        statement
            .query_map([id], |row| Ok((row.get(0)?, row.get(1)?)))
            .unwrap()
            .collect::<rusqlite::Result<Vec<_>>>()
            .unwrap()
    }

    fn document_search_matches(database: &Database, term: &str, id: &str) -> usize {
        database
            .search(term)
            .unwrap()
            .as_array()
            .unwrap()
            .iter()
            .filter(|row| row["resourceType"] == "documents" && row["id"] == id)
            .count()
    }

    fn legacy_fixture(path: &Path) -> Database {
        let database = seeded(path);
        insert_note(&database, "legacy-note", "迁移前旧标题");
        {
            let connection = database.connection.lock().unwrap();
            // Reproduce the original on-disk schema: FTS exists, but there is no rowid map.
            // Also include a duplicate legacy FTS row to exercise deterministic migration.
            connection.execute_batch(
                "DROP TABLE core_search_keys;
                 DELETE FROM core_meta WHERE key='search_rowid_version';
                 INSERT INTO core_search(plugin_id,table_name,record_id,title,body)
                 SELECT plugin_id,table_name,record_id,title,body FROM core_search WHERE record_id='legacy-note';"
            ).unwrap();
        }
        database
    }

    #[test]
    fn legacy_fts_rowid_migration_deduplicates_and_preserves_update_delete_restore() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("legacy.db");
        let legacy = legacy_fixture(&path);
        assert_eq!(document_index_rows(&legacy, "legacy-note").len(), 2);
        drop(legacy);
        let database = Database::open(&path).unwrap();
        let initial = document_index_rows(&database, "legacy-note");
        assert_eq!(initial.len(), 1);
        assert_eq!(
            document_search_matches(&database, "旧标题", "legacy-note"),
            1
        );
        database.dispatch(
            "official.notes", "update",
            json!({"table":"documents","where":{"id":"legacy-note"},"values":{"title":"迁移后新标题"}}),
        ).unwrap();
        let updated = document_index_rows(&database, "legacy-note");
        assert_eq!(updated, vec![(initial[0].0, "迁移后新标题".into())]);
        assert_eq!(
            document_search_matches(&database, "旧标题", "legacy-note"),
            0
        );
        assert_eq!(
            document_search_matches(&database, "新标题", "legacy-note"),
            1
        );
        database
            .dispatch(
                "official.notes",
                "delete",
                json!({"table":"documents","where":{"id":"legacy-note"}}),
            )
            .unwrap();
        assert!(document_index_rows(&database, "legacy-note").is_empty());
        assert_eq!(
            document_search_matches(&database, "新标题", "legacy-note"),
            0
        );
        database
            .dispatch(
                "official.notes",
                "restore",
                json!({"table":"documents","where":{"id":"legacy-note"}}),
            )
            .unwrap();
        assert_eq!(document_index_rows(&database, "legacy-note"), updated);
        drop(database);
        let reopened = Database::open(&path).unwrap();
        assert_eq!(document_index_rows(&reopened, "legacy-note"), updated);
        assert_eq!(
            document_search_matches(&reopened, "新标题", "legacy-note"),
            1
        );
    }

    #[test]
    fn fts_rowid_and_business_changes_roll_back_together_on_commit_failure() {
        let directory = tempfile::tempdir().unwrap();
        let database = seeded(&directory.path().join("rollback.db"));
        database
            .dispatch(
                "official.notes",
                "settings.set",
                json!({"key":"historyEnabled","value":true}),
            )
            .unwrap();
        let before = insert_note(&database, "rollback-note", "应当保留的标题");
        let index_before = document_index_rows(&database, "rollback-note");
        let pending_before = database.pending_sync_changes().unwrap().len();
        {
            database
                .connection
                .lock()
                .unwrap()
                .commit_hook(Some(|| true))
                .unwrap();
        }
        let failure = database.dispatch(
            "official.notes", "update",
            json!({"table":"documents","where":{"id":"rollback-note"},"values":{"title":"必须回滚的新标题"}}),
        );
        database
            .connection
            .lock()
            .unwrap()
            .commit_hook(None::<fn() -> bool>)
            .unwrap();
        assert!(failure.is_err());
        let actual = database
            .dispatch(
                "official.notes",
                "select",
                json!({"table":"documents","where":{"id":"rollback-note"}}),
            )
            .unwrap();
        assert_eq!(actual[0], before);
        assert_eq!(
            document_index_rows(&database, "rollback-note"),
            index_before
        );
        assert_eq!(
            document_search_matches(&database, "应当保留", "rollback-note"),
            1
        );
        assert_eq!(
            document_search_matches(&database, "必须回滚", "rollback-note"),
            0
        );
        assert_eq!(
            database.pending_sync_changes().unwrap().len(),
            pending_before
        );
        assert_eq!(
            database
                .dispatch("official.notes", "count", json!({"table":"revisions"}))
                .unwrap()["count"],
            1 // the creation baseline predates the failed transaction
        );
        let key_count: i64 = database
            .connection
            .lock()
            .unwrap()
            .query_row("SELECT count(*) FROM core_search_keys", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(key_count, 1);
    }

    #[test]
    fn legacy_backup_restore_rebuilds_fts_rowid_mapping() {
        let directory = tempfile::tempdir().unwrap();
        let source = legacy_fixture(&directory.path().join("legacy-source.db"));
        let snapshot = directory.path().join("legacy-snapshot.db");
        source.create_backup(&snapshot).unwrap();
        let database = seeded(&directory.path().join("current.db"));
        insert_note(&database, "before-restore", "恢复前数据");
        database.restore_from_backup(&snapshot).unwrap();
        assert!(document_index_rows(&database, "before-restore").is_empty());
        assert_eq!(document_index_rows(&database, "legacy-note").len(), 1);
        database.dispatch(
            "official.notes", "update",
            json!({"table":"documents","where":{"id":"legacy-note"},"values":{"title":"旧备份恢复后更新"}}),
        ).unwrap();
        assert_eq!(document_index_rows(&database, "legacy-note").len(), 1);
        assert_eq!(
            document_search_matches(&database, "恢复后", "legacy-note"),
            1
        );
        database
            .dispatch(
                "official.notes",
                "delete",
                json!({"table":"documents","where":{"id":"legacy-note"}}),
            )
            .unwrap();
        assert!(document_index_rows(&database, "legacy-note").is_empty());
        assert_eq!(
            document_search_matches(&database, "恢复后", "legacy-note"),
            0
        );
    }

    #[test]
    fn fts_mapping_migration_failure_leaves_legacy_index_intact_for_retry() {
        let directory = tempfile::tempdir().unwrap();
        let database = legacy_fixture(&directory.path().join("migration-failure.db"));
        let connection = database.connection.lock().unwrap();
        connection.commit_hook(Some(|| true)).unwrap();
        let failure = schema::init_core(&connection);
        connection.commit_hook(None::<fn() -> bool>).unwrap();
        assert!(failure.is_err());
        let fts_rows: i64 = connection
            .query_row("SELECT count(*) FROM core_search", [], |row| row.get(0))
            .unwrap();
        let marker_count: i64 = connection
            .query_row(
                "SELECT count(*) FROM core_meta WHERE key='search_rowid_version'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(fts_rows, 2);
        assert_eq!(marker_count, 0);
        schema::init_core(&connection).unwrap();
        let migrated_rows: i64 = connection
            .query_row("SELECT count(*) FROM core_search", [], |row| row.get(0))
            .unwrap();
        let key_count: i64 = connection
            .query_row("SELECT count(*) FROM core_search_keys", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(migrated_rows, 1);
        assert_eq!(key_count, 1);
    }
}
