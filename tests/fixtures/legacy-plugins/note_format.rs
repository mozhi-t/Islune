//! Islune's persisted block format. Revision numbers are assigned only in the
//! enclosing database transaction, never by editor transactions or draft writes.
use std::collections::{HashMap, HashSet};

use rusqlite::{Connection, params};
use serde_json::{Map, Value, json};

use super::query;
use crate::core::error::{CoreError, CoreResult};

fn invalid(message: &str) -> CoreError {
    CoreError::new("INVALID_NOTE_FORMAT", message)
}

fn legacy_block(node: &Value, document: &str, path: &str) -> Value {
    let mut attrs = node["attrs"].as_object().cloned().unwrap_or_default();
    let id = attrs
        .remove("blockId")
        .and_then(|v| v.as_str().map(str::to_owned))
        .unwrap_or_else(|| {
            let hash = format!("{document}:{path}")
                .bytes()
                .fold(0xcbf29ce484222325u64, |hash, byte| {
                    (hash ^ u64::from(byte)).wrapping_mul(0x100000001b3)
                });
            format!("legacy-{hash:016x}")
        });
    let revision = attrs.remove("revision").unwrap_or(json!(1));
    let mut children = Vec::new();
    let mut inlines = Vec::new();
    for (i, child) in node["content"].as_array().into_iter().flatten().enumerate() {
        if child["type"] == "text" {
            inlines.push(json!({"text":child["text"],"marks":child.get("marks").cloned().unwrap_or(json!([]))}));
        } else if child["type"] == "hardBreak" {
            inlines.push(json!({"type":"hardBreak"}));
        } else {
            children.push(legacy_block(child, document, &format!("{path}.{i}")));
        }
    }
    json!({"id":id,"revision":revision,"type":node["type"],"attrs":attrs,"inlines":inlines,"children":children})
}

pub(super) fn normalize(value: &Value, document: &str) -> CoreResult<Value> {
    let result = if value["format"] == "islune.note" {
        value.clone()
    } else if value["type"] == "doc"
        || value.as_object().is_some_and(Map::is_empty)
        || value.is_null()
    {
        let blocks: Vec<_> = value["content"]
            .as_array()
            .into_iter()
            .flatten()
            .enumerate()
            .map(|(i, node)| legacy_block(node, document, &i.to_string()))
            .collect();
        json!({"format":"islune.note","blocks":blocks})
    } else {
        return Err(invalid("不支持的笔记格式，原始数据已保留"));
    };
    let mut ids = HashSet::new();
    let mut remaining = 50000;
    fn validate(
        blocks: &Value,
        depth: usize,
        ids: &mut HashSet<String>,
        remaining: &mut usize,
    ) -> CoreResult<()> {
        if depth > 48 {
            return Err(invalid("笔记层级过深"));
        }
        for block in blocks.as_array().ok_or_else(|| invalid("笔记块列表无效"))? {
            if *remaining == 0 {
                return Err(invalid("笔记块数量过多"));
            }
            *remaining -= 1;
            let id = block["id"]
                .as_str()
                .filter(|id| !id.is_empty() && id.len() <= 256)
                .ok_or_else(|| invalid("段落标识无效"))?;
            if !ids.insert(id.to_owned()) {
                return Err(invalid("段落标识重复"));
            }
            if !matches!(
                block["type"].as_str(),
                Some(
                    "paragraph"
                        | "heading"
                        | "bulletList"
                        | "orderedList"
                        | "listItem"
                        | "taskList"
                        | "taskItem"
                        | "blockquote"
                        | "codeBlock"
                        | "horizontalRule"
                        | "image"
                        | "table"
                        | "tableRow"
                        | "tableCell"
                        | "tableHeader"
                )
            ) {
                return Err(invalid("包含不支持的段落类型，原始数据已保留"));
            }
            if !block["attrs"].is_object() || !block["inlines"].is_array() {
                return Err(invalid("段落属性或文字无效"));
            }
            validate(&block["children"], depth + 1, ids, remaining)?;
        }
        Ok(())
    }
    validate(&result["blocks"], 0, &mut ids, &mut remaining)?;
    Ok(result)
}

fn flatten(blocks: &Value, target: &mut HashMap<String, Value>) {
    for block in blocks.as_array().into_iter().flatten() {
        target.insert(block["id"].as_str().unwrap().to_owned(), block.clone());
        flatten(&block["children"], target);
    }
}

fn semantic(block: &Value) -> Value {
    let mut value = block.clone();
    if let Some(object) = value.as_object_mut() {
        object.remove("revision");
        if let Some(attrs) = object.get_mut("attrs").and_then(Value::as_object_mut) {
            attrs.remove("bookmarked");
            attrs.retain(|key, value| {
                !value.is_null()
                    && !(matches!(key.as_str(), "start" | "colspan" | "rowspan") && value == 1)
                    && !(key == "checked" && value == false)
            });
        }
        // Child identity/order is structural; editing a descendant's text does
        // not increment every ancestor's revision.
        object.insert(
            "children".into(),
            json!(
                block["children"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .map(|v| v["id"].clone())
                    .collect::<Vec<_>>()
            ),
        );
    }
    value
}

fn archive(
    connection: &Connection,
    document: &str,
    block: &Value,
    operation: &str,
) -> CoreResult<()> {
    query::mutate(
        connection,
        "official.notes",
        "insert",
        json!({"table":"block_revisions","values":{
            "document_id":document,"block_id":block["id"],"revision":block["revision"],"snapshot":block,"operation":operation
        }}),
        false,
    )?;
    Ok(())
}

fn remember_revision(
    connection: &Connection,
    document: &str,
    block: &str,
    revision: i64,
) -> CoreResult<()> {
    connection.execute(
        "INSERT INTO core_plugin_storage(plugin_id,kind,key,value,updated_at)
         VALUES('official.notes','block-version:'||?1,?2,?3,?4)
         ON CONFLICT(plugin_id,kind,key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at
         WHERE CAST(value AS INTEGER) < ?3",
        rusqlite::params![document, block, revision, super::now()],
    )?;
    Ok(())
}

fn plain(blocks: &Value, lines: &mut Vec<String>) {
    for block in blocks.as_array().into_iter().flatten() {
        let text = block["inlines"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|run| {
                if run["type"] == "hardBreak" {
                    "\n"
                } else {
                    run["text"].as_str().unwrap_or("")
                }
            })
            .collect::<String>();
        if !text.is_empty() {
            lines.push(text);
        }
        plain(&block["children"], lines);
    }
}

pub(super) fn prepare(
    connection: &Connection,
    document: &str,
    before: Option<&Value>,
    values: &mut Map<String, Value>,
    history: bool,
) -> CoreResult<()> {
    if let Some(locked) = values.get("locked")
        && !matches!(locked.as_i64(), Some(0 | 1))
    {
        return Err(invalid("锁定状态无效"));
    }
    if let Some(before) = before
        && before["locked"] == 1
        && ["title", "content", "plain_text", "tags", "import_markdown"]
            .iter()
            .any(|key| values.get(*key).is_some_and(|value| value != &before[*key]))
    {
        return Err(CoreError::new("NOTE_LOCKED", "笔记已锁定，请先解锁再修改"));
    }
    let Some(content) = values.get("content") else {
        return Ok(());
    };
    let mut next = normalize(content, document)?;
    let mut previous = HashMap::new();
    if let Some(before) = before {
        flatten(
            &normalize(&before["content"], document)?["blocks"],
            &mut previous,
        );
    }
    let mut latest = HashMap::<String, i64>::new();
    let mut statement = connection.prepare("SELECT block_id,MAX(revision) FROM (SELECT block_id,revision FROM notes_block_revisions WHERE document_id=?1 AND deleted_at IS NULL UNION ALL SELECT key,CAST(value AS INTEGER) FROM core_plugin_storage WHERE plugin_id='official.notes' AND kind='block-version:'||?1) GROUP BY block_id")?;
    for row in statement.query_map([document], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
    })? {
        let (id, revision) = row?;
        latest.insert(id, revision);
    }
    // A legacy document establishes a real, recoverable baseline before edits.
    for (id, old) in &previous {
        let revision = old["revision"].as_i64().unwrap_or(1).max(1);
        if history && !latest.contains_key(id) {
            let mut baseline = old.clone();
            baseline["revision"] = json!(revision);
            archive(connection, document, &baseline, "create")?;
        }
        latest
            .entry(id.clone())
            .and_modify(|current| *current = (*current).max(revision))
            .or_insert(revision);
    }
    let mut present = HashSet::new();
    fn assign(
        connection: &Connection,
        document: &str,
        blocks: &mut Value,
        previous: &HashMap<String, Value>,
        latest: &HashMap<String, i64>,
        present: &mut HashSet<String>,
        history: bool,
    ) -> CoreResult<()> {
        for block in blocks.as_array_mut().unwrap() {
            let id = block["id"].as_str().unwrap().to_owned();
            present.insert(id.clone());
            let changed = previous
                .get(&id)
                .is_none_or(|old| semantic(old) != semantic(block));
            let base = latest.get(&id).copied().unwrap_or(0);
            let revision = if changed {
                super::next_version(base)?
            } else {
                base.max(1)
            };
            block["revision"] = json!(revision);
            assign(
                connection,
                document,
                &mut block["children"],
                previous,
                latest,
                present,
                history,
            )?;
            if changed {
                remember_revision(connection, document, &id, revision)?;
                if history {
                    archive(
                        connection,
                        document,
                        block,
                        if base == 0 { "create" } else { "update" },
                    )?;
                }
            }
        }
        Ok(())
    }
    assign(
        connection,
        document,
        &mut next["blocks"],
        &previous,
        &latest,
        &mut present,
        history,
    )?;
    for (id, old) in &previous {
        if !present.contains(id) {
            let mut deleted = old.clone();
            let revision = super::next_version(latest[id])?;
            deleted["revision"] = json!(revision);
            remember_revision(connection, document, id, revision)?;
            if history {
                archive(connection, document, &deleted, "delete")?;
            }
        }
    }
    let mut lines = Vec::new();
    plain(&next["blocks"], &mut lines);
    values.insert("plain_text".into(), json!(lines.join("\n")));
    values.insert("content".into(), next);
    Ok(())
}

pub(super) fn validate_folder(
    connection: &Connection,
    id: &str,
    values: &Map<String, Value>,
) -> CoreResult<()> {
    let Some(parent) = values.get("parent_id") else {
        return Ok(());
    };
    let mut parent = parent.as_str().unwrap_or("").to_owned();
    let mut seen = HashSet::new();
    while !parent.is_empty() {
        if parent == id || !seen.insert(parent.clone()) {
            return Err(invalid("分组不能移动到自身或其子分组中"));
        }
        parent = connection.query_row("SELECT COALESCE(parent_id,'') FROM notes_folders WHERE id=?1 AND deleted_at IS NULL", params![parent], |row| row.get(0))
            .map_err(|_| invalid("父分组不存在"))?;
    }
    Ok(())
}
