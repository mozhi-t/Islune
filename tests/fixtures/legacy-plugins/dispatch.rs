fn legacy_dispatch(
    connection: &mut Connection,
    plugin_id: &str,
    operation: &str,
    payload: &Value,
) -> CoreResult<Option<Value>> {
    if plugin_id == "official.notes" {
        match operation {
            "notes.historyInventory" => {
                settings::definition(connection, plugin_id)?;
                return note_history::inventory(connection, payload).map(Some);
            }
            "notes.historyClear" => {
                let tx = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
                settings::definition(&tx, plugin_id)?;
                let result = note_history::clear_snapshots(&tx, payload)?;
                tx.commit()?;
                return Ok(Some(result));
            }
            _ => {}
        }
    }
    if !operation.starts_with("notes.") && !operation.starts_with("fragments.") {
        return Ok(None);
    }
    ensure_active(connection, plugin_id)?;
    require_permission(connection, plugin_id, "storage.own")?;
    if plugin_id == "official.notes" {
        match operation {
            "notes.history" => return note_history::list(connection, payload).map(Some),
            "notes.historyDetail" => return note_history::detail(connection, payload).map(Some),
            "notes.restoreHistory" => {
                let transaction =
                    connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
                let result = note_history::restore(&transaction, payload)?;
                transaction.commit()?;
                return Ok(Some(result));
            }
            _ => {}
        }
    }
    if operation == "notes.reorder" && plugin_id == "official.notes" {
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let result = note_tree::reorder(&transaction, payload)?;
        transaction.commit()?;
        return Ok(Some(result));
    }
    if plugin_id == fragments::PLUGIN {
        match operation {
            "fragments.list" => return fragments::list(connection, payload).map(Some),
            "fragments.tagTree" => return fragments::tree(connection).map(Some),
            _ => {}
        }
    }
    Ok(None)
}

fn legacy_registration(
    transaction: &Connection,
    id: &str,
    schema: &schema::SchemaSpec,
) -> CoreResult<()> {
    if id == fragments::PLUGIN && schema.exports().next().is_none() {
        let initialized: bool = transaction.query_row(
            "SELECT EXISTS(SELECT 1 FROM core_meta WHERE key='fragments_projection_v1')",
            [],
            |r| r.get(0),
        )?;
        if !initialized {
            fragments::rebuild(transaction)?;
            transaction.execute(
                "INSERT INTO core_meta(key,value) VALUES('fragments_projection_v1','1')",
                [],
            )?;
        }
    }

    if id == task_list::PLUGIN && schema.exports().next().is_none() {
        task_list::migrate_data(transaction)?;
    }
    Ok(())
}

fn legacy_merge(
    transaction: &Connection,
    plugin_id: &str,
    table: &query::TableAccess,
    local: &Value,
    selected: &Value,
) -> CoreResult<()> {
    if table.spec.on_write.is_none()
        && plugin_id == "official.notes"
        && table.spec.name == "documents"
    {
        let values = selected
            .as_object()
            .ok_or_else(|| CoreError::new("INVALID_DATA", "冲突内容无效"))?;
        if table.records_history(transaction, plugin_id, Some(local), values)? {
            note_history::archive(transaction, Some(local), selected, "merge", None)?;
        }
    }
    Ok(())
}
