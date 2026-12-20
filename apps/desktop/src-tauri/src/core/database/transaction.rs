use super::{CoreError, CoreResult, query};
use rusqlite::{Connection, TransactionBehavior};
use serde::Deserialize;
use serde_json::{Value, json};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Batch {
    operations: Vec<Step>,
}

#[derive(Deserialize)]
#[serde(
    tag = "operation",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Step {
    CreateResource {
        provider: String,
        resource: String,
        values: serde_json::Map<String, Value>,
        link_from: Option<Source>,
    },
    AppendResource {
        provider: String,
        resource: String,
        id: String,
        field: String,
        value: Value,
        expected_version: Option<i64>,
        link_from: Option<Source>,
    },
    Insert {
        table: String,
        values: serde_json::Map<String, Value>,
    },
    Update {
        table: String,
        id: String,
        values: serde_json::Map<String, Value>,
        expected_version: Option<i64>,
    },
    Delete {
        table: String,
        id: String,
        expected_version: Option<i64>,
    },
    Restore {
        table: String,
        id: String,
        expected_version: Option<i64>,
    },
    Check {
        table: String,
        id: String,
        expected_version: i64,
    },
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Source {
    resource: String,
    id: String,
}

fn resource_write(
    tx: &Connection,
    caller: &str,
    action: &str,
    data: Value,
    source: Option<Source>,
) -> CoreResult<Value> {
    super::require_permission(tx, caller, "resources.write")?;
    let (provider, definition) = query::resource_access(tx, caller, &data, action)?;
    super::require_permission(tx, &provider, "storage.own")?;
    let row = if action == "create" {
        query::mutate(
            tx,
            &provider,
            "insert",
            json!({
                "table":definition["table"], "values":data["values"]
            }),
            false,
        )?
    } else {
        let field = data["field"]
            .as_str()
            .ok_or_else(|| CoreError::new("INVALID_ARGUMENT", "缺少追加字段"))?;
        let table = definition["table"]
            .as_str()
            .ok_or_else(|| CoreError::new("INVALID_RESOURCE", "缺少资源表"))?;
        if !definition["appendFields"]
            .as_array()
            .is_some_and(|fields| fields.contains(&data["field"]))
            || !query::access(tx, &provider, table)?
                .spec
                .columns
                .iter()
                .any(|c| c.name == field && c.kind == "JSON")
        {
            return Err(CoreError::new(
                "RESOURCE_NOT_EXPORTED",
                "该字段未开放列表追加",
            ));
        }
        let mut request = json!({"table":table,"where":{"id":data["id"]}});
        let mut rows = query::select(tx, &provider, &request, false)?;
        let row = rows
            .as_array_mut()
            .and_then(|rows| rows.first_mut())
            .ok_or_else(|| CoreError::new("RECORD_NOT_FOUND", "目标资源不存在"))?;
        let items = row
            .get_mut(field)
            .and_then(Value::as_array_mut)
            .ok_or_else(|| CoreError::new("INVALID_RESOURCE", "目标字段不是列表"))?;
        items.push(data["value"].clone());
        request["values"] = json!({(field):items});
        if !data["expectedVersion"].is_null() {
            request["expectedVersion"] = data["expectedVersion"].clone();
        }
        query::mutate(tx, &provider, "update", request, false)?
    };
    if let Some(source) = source {
        let rows = query::resource_query(
            tx,
            caller,
            &json!({
                "provider":caller,"resource":source.resource,"where":{"id":source.id},"limit":1
            }),
        )?;
        if rows[0]["id"] != source.id {
            return Err(CoreError::new("RECORD_NOT_FOUND", "来源资源不存在"));
        }
        tx.execute(
            "INSERT INTO core_resource_links(id,source_plugin_id,source_type,source_id,target_plugin_id,target_type,target_id,created_at)
             VALUES(?1,?2,?3,?4,?5,?6,?7,?8)",
            rusqlite::params![uuid::Uuid::new_v4().to_string(),caller,source.resource,source.id,
                provider,data["resource"].as_str(),row["id"].as_str(),super::now()],
        )?;
    }
    Ok(row)
}

// Identity comes from the bound caller. Never recursively dispatch commands or run
// guest code inside the database lock. Return only bounded write receipts.
pub(super) fn execute(
    connection: &mut Connection,
    plugin: &str,
    payload: Value,
) -> CoreResult<Value> {
    let batch: Batch = serde_json::from_value(payload)
        .map_err(|_| CoreError::new("INVALID_ARGUMENT", "事务操作无效"))?;
    if !(1..=128).contains(&batch.operations.len()) {
        return Err(CoreError::new(
            "LIMIT_EXCEEDED",
            "每个事务需包含 1 到 128 个操作",
        ));
    }
    let tx = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let mut receipts = Vec::new();
    for step in batch.operations {
        let by_id = |table: String, id: String, version: Option<i64>| {
            let mut data = json!({"table":table,"where":{"id":id}});
            if let Some(v) = version {
                data["expectedVersion"] = json!(v);
            }
            data
        };
        let row = match step {
            Step::CreateResource {
                provider,
                resource,
                values,
                link_from,
            } => resource_write(
                &tx,
                plugin,
                "create",
                json!({"provider":provider,"resource":resource,"values":values}),
                link_from,
            )?,
            Step::AppendResource {
                provider,
                resource,
                id,
                field,
                value,
                expected_version,
                link_from,
            } => resource_write(
                &tx,
                plugin,
                "append",
                json!({"provider":provider,"resource":resource,"id":id,"field":field,"value":value,"expectedVersion":expected_version}),
                link_from,
            )?,
            Step::Check {
                table,
                id,
                expected_version,
            } => {
                let rows = query::select(&tx, plugin, &by_id(table, id, None), false)?;
                if rows[0]["version"].as_i64() != Some(expected_version) {
                    return Err(CoreError::new("VERSION_CONFLICT", "记录版本已变更"));
                }
                rows[0].clone()
            }
            Step::Insert { table, values } => query::mutate(
                &tx,
                plugin,
                "insert",
                json!({"table":table,"values":values}),
                false,
            )?,
            Step::Update {
                table,
                id,
                values,
                expected_version,
            } => {
                let mut data = by_id(table, id, expected_version);
                data["values"] = Value::Object(values);
                query::mutate(&tx, plugin, "update", data, false)?
            }
            Step::Delete {
                table,
                id,
                expected_version,
            } => query::mutate(
                &tx,
                plugin,
                "delete",
                by_id(table, id, expected_version),
                false,
            )?,
            Step::Restore {
                table,
                id,
                expected_version,
            } => query::mutate(
                &tx,
                plugin,
                "restore",
                by_id(table, id, expected_version),
                false,
            )?,
        };
        receipts.push(json!({"id":row["id"],"version":row["version"]}));
    }
    // Keep room for the bridge envelope; a failed response must not hide a commit.
    if serde_json::to_vec(&receipts)?.len() > 128 * 1024 {
        return Err(CoreError::new("RESPONSE_TOO_LARGE", "事务结果超出限制"));
    }
    tx.commit()?;
    Ok(Value::Array(receipts))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::core::database::Database;

    #[test]
    fn third_party_transactions_are_atomic_and_scoped() {
        let dir = tempfile::tempdir().unwrap();
        let db = Database::open(&dir.path().join("test.db")).unwrap();
        let id = "org.example.warehouse";
        let schema = json!({"schemaVersion":1,"tables":[
            {"name":"bins","columns":[{"name":"title","type":"TEXT"}]},
            {"name":"ledger","columns":[{"name":"delta","type":"INTEGER"}]}]});
        let manifest = json!({"id":id,"name":"Warehouse","version":"1.0.0","dbNamespace":"warehouse","permissions":["storage.own"]});
        db.register_plugin(&manifest, &schema).unwrap();
        let run =
            |operations: Value| db.dispatch(id, "transaction", json!({"operations":operations}));
        let bin = json!({"operation":"insert","table":"bins","values":{"id":"a","title":"Widget"}});
        let entry = json!({"operation":"insert","table":"ledger","values":{"id":"b","delta":5}});
        let check = json!({"operation":"check","table":"bins","id":"a","expectedVersion":2});
        for bad in [
            check.clone(),
            json!({"operation":"delete","table":"core_plugins","id":"a"}),
            json!({"operation":"transaction"}),
            json!({"operation":"insert","pluginId":"other","table":"bins","values":{}}),
        ] {
            assert!(run(json!([bin, entry, bad])).is_err());
            assert!(db.pending_sync_changes().unwrap().is_empty());
            assert_eq!(db.search("Widget").unwrap(), json!([]));
        }
        assert_eq!(run(json!([bin, entry])).unwrap()[1]["id"], "b");
        let update = json!({"operation":"update","table":"bins","id":"a","values":{"title":"Parts"},"expectedVersion":1});
        assert!(run(json!([update,check,{"operation":"delete","table":"ledger","id":"b","expectedVersion":9}])).is_err());
        assert_eq!(db.pending_sync_changes().unwrap().len(), 2);
        assert_eq!(run(json!([update,check,{"operation":"delete","table":"ledger","id":"b","expectedVersion":1},{"operation":"restore","table":"ledger","id":"b","expectedVersion":2}])).unwrap()[3]["version"],3);
        assert!(run(json!([])).is_err());
        assert!(run(json!(vec![check; 129])).is_err());
        db.register_plugin_with_grants(&manifest, &schema, &[], None)
            .unwrap();
        assert!(run(json!([bin])).is_err());
    }
}
