use super::note_history::archive as legacy_archive;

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

pub(super) fn restore_note_content(
    connection: &Connection,
    payload: Value,
    source: &str,
) -> CoreResult<Value> {
    apply_mutation(
        connection,
        "official.notes",
        "update",
        payload,
        false,
        Some(source),
    )
}

fn legacy_insert(
    connection: &Connection,
    plugin_id: &str,
    table: &TableAccess,
    id: &str,
    values: &mut Map<String, Value>,
) -> CoreResult<bool> {
    let logical = table.spec.name.as_str();

    let mut record_history = false;

    if table.spec.on_write.is_none() && plugin_id == "official.notes" && logical == "documents" {
        values.entry("content").or_insert(json!({}));
        record_history = table.records_history(connection, plugin_id, None, values)?;
        super::note_format::prepare(connection, id, None, values, record_history)?;
    }

    if table.spec.on_write.is_none() && plugin_id == "official.notes" && logical == "folders" {
        super::note_format::validate_folder(connection, id, values)?;
    }

    if table.spec.on_write.is_none()
        && plugin_id == super::fragments::PLUGIN
        && logical == "items"
        && (table.schema_version <= 4
            || !["document", "title", "content", "tags", "url"]
                .iter()
                .all(|k| values.contains_key(*k)))
    {
        super::fragments::prepare(values, None)?;
    }
    Ok(record_history)
}

fn legacy_update(
    connection: &Connection,
    plugin_id: &str,
    table: &TableAccess,
    operation: &str,
    before: &Value,
    supplied: &mut Map<String, Value>,
) -> CoreResult<bool> {
    let logical = table.spec.name.as_str();

    if table.spec.on_write.is_none()
        && operation == "delete"
        && plugin_id == "official.notes"
        && logical == "folders"
    {
        super::note_tree::promote_children(connection, before)?;
    }

    let mut record_history = false;

    if table.spec.on_write.is_none() && operation == "update" && plugin_id == "official.notes" {
        let id = before["id"].as_str().unwrap();
        if logical == "documents" {
            record_history =
                table.records_history(connection, plugin_id, Some(before), supplied)?;
            super::note_format::prepare(connection, id, Some(before), supplied, record_history)?;
        } else if logical == "folders" {
            super::note_format::validate_folder(connection, id, supplied)?;
        }
    }

    if table.spec.on_write.is_none()
        && operation == "update"
        && plugin_id == super::fragments::PLUGIN
        && logical == "items"
        && (table.schema_version <= 4
            || !["document", "title", "content", "tags", "url"]
                .iter()
                .all(|k| supplied.contains_key(*k)))
    {
        super::fragments::prepare(supplied, Some(before))?;
    }

    Ok(record_history)
}
fn legacy_restore(
    plugin_id: &str,
    table: &TableAccess,
    after: &mut Map<String, Value>,
    time: &str,
) {
    let logical = table.spec.name.as_str();

    if table.spec.on_write.is_none()
        && plugin_id == super::task_list::PLUGIN
        && logical == "tasks"
        && table.schema_version >= 3
        && after.get("completed").and_then(Value::as_i64) == Some(1)
    {
        after.insert("completed_cleanup_at".into(), json!(time));
    }
}
fn legacy_index(
    connection: &Connection,
    plugin_id: &str,
    table: &TableAccess,
    row: &Value,
) -> CoreResult<Option<Value>> {
    if table.spec.on_index.is_none()
        && plugin_id == super::fragments::PLUGIN
        && table.spec.name == "items"
    {
        super::fragments::index(connection, row)?;
        if table.schema_version >= 5 {
            return Ok(None);
        }
        let mut values = row.as_object().cloned().unwrap_or_default();
        super::fragments::prepare(&mut values, None)?;
        Ok(Some(Value::Object(values)))
    } else {
        Ok(None)
    }
}
