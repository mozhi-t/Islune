//! Canonical fragment documents and rebuildable tag projections.
use super::query;
use crate::core::error::{CoreError, CoreResult};
use rusqlite::{Connection, params};
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};
use std::collections::BTreeSet;

pub const PLUGIN: &str = "official.fragments";

fn invalid(message: &str) -> CoreError {
    CoreError::new("INVALID_FRAGMENT", message)
}
pub fn tag_paths(text: &str) -> Vec<String> {
    let chars: Vec<char> = text.chars().collect();
    let mut result = Vec::new();
    for (i, c) in chars.iter().enumerate() {
        if *c != '#'
            || (i > 0
                && !chars[i - 1].is_whitespace()
                && !"，。！？、；：()（）[]【】".contains(chars[i - 1]))
        {
            continue;
        }
        let path: String = chars[i + 1..]
            .iter()
            .take_while(|c| c.is_alphanumeric() || matches!(c, '_' | '-' | '/'))
            .collect();
        if !path.is_empty() && path.split('/').all(|s| !s.is_empty()) {
            result.push(path);
        }
    }
    result
}
fn text_nodes(text: &str) -> Vec<Value> {
    // Match only complete tokens. Keeping unknown text intact makes legacy conversion lossless.
    let paths = tag_paths(text);
    let mut nodes = Vec::new();
    let mut rest = text;
    for path in paths {
        let token = format!("#{path}");
        if let Some(pos) = rest.find(&token) {
            if pos > 0 {
                nodes.push(json!({"type":"text","text":&rest[..pos]}));
            }
            nodes.push(json!({"type":"fragmentTag","attrs":{"path":path}}));
            rest = &rest[pos + token.len()..];
        }
    }
    if !rest.is_empty() {
        nodes.push(json!({"type":"text","text":rest}));
    }
    nodes
}
pub fn legacy(text: &str, tags: &Value) -> Value {
    let mut blocks: Vec<Value> = text
        .split('\n')
        .map(|line| json!({"type":"paragraph","content":text_nodes(line)}))
        .collect();
    let present: BTreeSet<String> = tag_paths(text).into_iter().collect();
    let extras: Vec<Value> = tags
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .map(|tag| tag.trim_start_matches('#').trim())
        .filter(|tag| !tag.is_empty() && !present.contains(*tag))
        .flat_map(|path| {
            [
                json!({"type":"fragmentTag","attrs":{"path":path}}),
                json!({"type":"text","text":" "}),
            ]
        })
        .collect();
    if !extras.is_empty() {
        blocks.push(json!({"type":"paragraph","content":extras}));
    }
    json!({"format":"islune.fragment","version":1,"doc":{"type":"doc","content":blocks}})
}
pub fn prepare(values: &mut Map<String, Value>, before: Option<&Value>) -> CoreResult<()> {
    let document = values
        .get("document")
        .filter(|v| !v.is_null())
        .cloned()
        .or_else(|| {
            if values.contains_key("content") {
                None
            } else {
                before
                    .and_then(|r| r.get("document"))
                    .filter(|v| !v.is_null())
                    .cloned()
            }
        })
        .unwrap_or_else(|| {
            legacy(
                values
                    .get("content")
                    .or_else(|| before.and_then(|r| r.get("content")))
                    .and_then(Value::as_str)
                    .unwrap_or(""),
                values
                    .get("tags")
                    .or_else(|| before.and_then(|r| r.get("tags")))
                    .unwrap_or(&Value::Null),
            )
        });
    if document["format"] != "islune.fragment"
        || document["version"] != 1
        || document["doc"]["type"] != "doc"
    {
        return Err(invalid("不支持的碎片笔记格式，原始内容已保留"));
    }
    let mut tags = BTreeSet::new();
    let mut remaining = 20000usize;
    fn visit(
        node: &Value,
        depth: usize,
        remaining: &mut usize,
        tags: &mut BTreeSet<String>,
    ) -> CoreResult<String> {
        if depth > 32 || *remaining == 0 {
            return Err(invalid("笔记内容过大或层级过深"));
        }
        *remaining -= 1;
        let kind = node["type"]
            .as_str()
            .ok_or_else(|| invalid("正文节点无效"))?;
        if kind == "text" {
            for mark in node["marks"].as_array().into_iter().flatten() {
                let name = mark["type"].as_str().unwrap_or("");
                if !matches!(name, "bold" | "italic" | "underline" | "strike" | "link") {
                    return Err(invalid("不支持的文字格式"));
                }
                if name == "link" && !safe_link(mark["attrs"]["href"].as_str().unwrap_or("")) {
                    return Err(invalid("链接地址无效"));
                }
            }
            return node["text"]
                .as_str()
                .map(str::to_owned)
                .ok_or_else(|| invalid("文字内容无效"));
        }
        if kind == "fragmentTag" {
            let path = node["attrs"]["path"]
                .as_str()
                .filter(|s| {
                    !s.trim().is_empty() && s.len() <= 1024 && s.split('/').all(|s| !s.is_empty())
                })
                .ok_or_else(|| invalid("标签路径无效"))?;
            tags.insert(path.to_owned());
            return Ok(format!("#{path}"));
        }
        if kind == "hardBreak" {
            return Ok("\n".into());
        }
        if !matches!(
            kind,
            "doc" | "paragraph" | "bulletList" | "orderedList" | "listItem" | "blockquote"
        ) {
            return Err(invalid("不支持的段落格式"));
        }
        let children = node["content"].as_array();
        let mut parts = Vec::new();
        for child in children.into_iter().flatten() {
            parts.push(visit(child, depth + 1, remaining, tags)?);
        }
        Ok(parts.join(
            if matches!(
                kind,
                "doc" | "bulletList" | "orderedList" | "listItem" | "blockquote"
            ) {
                "\n"
            } else {
                ""
            },
        ))
    }
    let plain = visit(&document["doc"], 0, &mut remaining, &mut tags)?;
    values.insert("document".into(), document);
    values.insert(
        "title".into(),
        json!(
            plain
                .lines()
                .find(|s| !s.trim().is_empty())
                .unwrap_or("图片笔记")
                .chars()
                .take(100)
                .collect::<String>()
        ),
    );
    values.insert(
        "url".into(),
        json!(
            if plain.starts_with("https://") || plain.starts_with("http://") {
                plain.as_str()
            } else {
                ""
            }
        ),
    );
    values.insert("content".into(), json!(plain));
    values.insert("tags".into(), json!(tags));
    Ok(())
}
fn safe_link(link: &str) -> bool {
    link.starts_with("https://") || link.starts_with("http://") || link.starts_with("mailto:")
}
fn key(text: &str) -> String {
    hex::encode(Sha256::digest(text.as_bytes()))
}
pub fn index(connection: &Connection, row: &Value) -> CoreResult<()> {
    let id = row["id"].as_str().ok_or_else(|| invalid("记录缺少 ID"))?;
    if row.get("purged_at").is_some_and(|value| !value.is_null()) {
        if row["deleted_at"].is_null() {
            return Err(invalid("永久删除标记必须属于回收站记录"));
        }
        connection.execute("DELETE FROM fragments_item_tags WHERE item_id=?1", [id])?;
        connection.execute("DELETE FROM fragments_items WHERE id=?1", [id])?;
        return Ok(());
    }
    let mut canonical = row
        .as_object()
        .cloned()
        .ok_or_else(|| invalid("记录无效"))?;
    let table = query::access(connection, PLUGIN, "items")?;
    if table.schema_version <= 4 || row["document"].is_null() {
        prepare(&mut canonical, None)?;
    }
    let exists: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM fragments_items WHERE id=?1)",
        [id],
        |r| r.get(0),
    )?;
    if exists && (table.schema_version <= 4 || row["document"].is_null()) {
        query::insert_row(connection, &table, &canonical, true)?;
    }
    connection.execute("DELETE FROM fragments_item_tags WHERE item_id=?1", [id])?;
    if !exists || !row["deleted_at"].is_null() {
        return Ok(());
    }
    let time = super::now();
    for path in canonical["tags"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
    {
        let segments: Vec<&str> = path.split('/').collect();
        let mut parent: Option<String> = None;
        for (i, name) in segments.iter().enumerate() {
            let full = segments[..=i].join("/");
            let tag_id = key(&full);
            connection.execute("INSERT INTO fragments_tags(id,name,path,parent_id,created_at,updated_at,version) VALUES(?1,?2,?3,?4,?5,?5,1) ON CONFLICT(id) DO UPDATE SET name=excluded.name,path=excluded.path,parent_id=excluded.parent_id",params![tag_id,name,full,parent,time])?;
            parent = Some(tag_id);
        }
        connection.execute("INSERT INTO fragments_item_tags(id,item_id,tag_id,created_at,updated_at,version) VALUES(?1,?2,?3,?4,?4,1)",params![key(&format!("{id}\0{path}")),id,key(path),time])?;
    }
    Ok(())
}
pub fn rebuild(connection: &Connection) -> CoreResult<()> {
    let table = query::access(connection, PLUGIN, "items")?;
    let mut rows = query::read_rows(connection, &table, &json!({"limit":1000000}), true, 1000000)?;
    for row in &mut rows {
        if row["document"].is_null() {
            let mut query=connection.prepare("SELECT t.name FROM fragments_item_tags it JOIN fragments_tags t ON t.id=it.tag_id WHERE it.item_id=?1")?;
            let previous = query
                .query_map([row["id"].as_str().unwrap()], |r| r.get::<_, String>(0))?
                .collect::<Result<Vec<_>, _>>()?;
            let mut tags = row["tags"].as_array().cloned().unwrap_or_default();
            for name in previous {
                if !tags.contains(&json!(name)) {
                    tags.push(json!(name));
                }
            }
            row["tags"] = json!(tags);
        }
    }
    connection.execute_batch("DELETE FROM fragments_item_tags; DELETE FROM fragments_tags; CREATE INDEX IF NOT EXISTS idx_fragments_feed ON fragments_items(deleted_at,created_at DESC,id DESC); CREATE UNIQUE INDEX IF NOT EXISTS idx_fragments_tag_path ON fragments_tags(path) WHERE path<>''; CREATE UNIQUE INDEX IF NOT EXISTS idx_fragments_item_tag ON fragments_item_tags(item_id,tag_id);")?;
    for mut row in rows {
        if table.schema_version > 4 {
            let values = row.as_object_mut().ok_or_else(|| invalid("记录无效"))?;
            prepare(values, None)?;
            query::insert_row(connection, &table, values, true)?;
        }
        query::index_record(connection, PLUGIN, &table, &row)?;
    }
    Ok(())
}
pub fn list(connection: &Connection, payload: &Value) -> CoreResult<Value> {
    let limit = match payload.get("limit") {
        None => 50,
        Some(v) => v
            .as_i64()
            .filter(|v| (1..=100).contains(v))
            .ok_or_else(|| invalid("分页数量需为1至100"))?,
    };
    let trash = payload["deletedOnly"].as_bool().unwrap_or(false);
    let tag = payload["tagPath"].as_str().unwrap_or("");
    let cursor = payload.get("cursor").filter(|v| !v.is_null());
    let (at, id) = if let Some(c) = cursor {
        (
            c["createdAt"]
                .as_str()
                .ok_or_else(|| invalid("分页游标无效"))?,
            c["id"].as_str().ok_or_else(|| invalid("分页游标无效"))?,
        )
    } else {
        ("", "")
    };
    let (comparison, direction) = if !trash && payload["sort"] == "oldest" { (">", "ASC") } else { ("<", "DESC") };
    let sql = format!(
        "SELECT i.id FROM fragments_items i WHERE i.purged_at IS NULL AND i.deleted_at IS {} NULL AND (?1='' OR EXISTS(SELECT 1 FROM fragments_item_tags it JOIN fragments_tags t ON t.id=it.tag_id WHERE it.item_id=i.id AND (t.path=?1 OR substr(t.path,1,length(?1)+1)=?1||'/'))) AND (?2='' OR (i.created_at,i.id){comparison}(?2,?3)) ORDER BY i.created_at {direction},i.id {direction} LIMIT ?4",
        if trash { "NOT" } else { "" }
    );
    let mut statement = connection.prepare(&sql)?;
    let ids = statement
        .query_map(params![tag, at, id, limit + 1], |r| r.get::<_, String>(0))?
        .collect::<Result<Vec<_>, _>>()?;
    let table = query::access(connection, PLUGIN, "items")?;
    let mut items = Vec::new();
    for id in ids.iter().take(limit as usize) {
        items.extend(query::read_rows(
            connection,
            &table,
            &json!({"where":{"id":id},"limit":1}),
            true,
            1,
        )?);
    }
    let next = if ids.len() > limit as usize {
        items
            .last()
            .map(|r| json!({"createdAt":r["created_at"],"id":r["id"]}))
    } else {
        None
    };
    Ok(json!({"items":items,"nextCursor":next,"trashRetentionDays":super::trash::days(connection, PLUGIN)?}))
}
pub fn tree(connection: &Connection) -> CoreResult<Value> {
    let mut statement = connection.prepare("SELECT t.id,t.name,t.path,t.parent_id,count(DISTINCT i.id) FROM fragments_tags t JOIN fragments_tags child ON child.path=t.path OR substr(child.path,1,length(t.path)+1)=t.path||'/' JOIN fragments_item_tags it ON it.tag_id=child.id JOIN fragments_items i ON i.id=it.item_id AND i.deleted_at IS NULL GROUP BY t.id ORDER BY t.path COLLATE NOCASE,t.path")?;
    let rows=statement.query_map([],|r|Ok(json!({"id":r.get::<_,String>(0)?,"name":r.get::<_,String>(1)?,"path":r.get::<_,String>(2)?,"parentId":r.get::<_,Option<String>>(3)?,"count":r.get::<_,i64>(4)?})))?.collect::<Result<Vec<_>,_>>()?;
    Ok(json!(rows))
}

/// Normalize identities only after the caller/envelope has been authenticated.
pub fn canonical_change(
    change: &crate::core::sync::types::SyncChange,
) -> crate::core::sync::types::SyncChange {
    let mut result = change.clone();
    if result.plugin_id == "official.ideas" {
        result.plugin_id = PLUGIN.into();
    }
    if result.plugin_id == PLUGIN && result.table_name.starts_with("ideas_") {
        result.table_name = result.table_name.replacen("ideas_", "fragments_", 1);
    }
    result
}
pub fn canonical_refs(value: &mut Value) {
    match value {
        Value::Object(object) => {
            for (k, v) in object.iter_mut() {
                if matches!(
                    k.as_str(),
                    "pluginId" | "provider" | "plugin_id" | "target_plugin_id" | "source_plugin_id"
                ) && v == "official.ideas"
                {
                    *v = json!(PLUGIN);
                } else if matches!(
                    k.as_str(),
                    "widgetId" | "widgetType" | "widget_type" | "type"
                ) {
                    if let Some(s) = v.as_str() {
                        let target = match s {
                            "quick-idea" | "ideas.quick" => Some("quick-fragment"),
                            "recent-ideas" | "ideas.recent" => Some("recent-fragments"),
                            "inbox-count" | "ideas.inbox" => Some("note-count"),
                            "random-idea" | "ideas.random" => Some("random-fragment"),
                            _ => None,
                        };
                        if let Some(target) = target {
                            *v = json!(target);
                        }
                    }
                } else if matches!(k.as_str(), "path" | "url" | "href" | "link") {
                    if let Some(s) = v.as_str() {
                        if s == "/ideas" || s.starts_with("/ideas?") {
                            *v = json!(s.replacen("/ideas", "/fragments", 1));
                        } else if s.starts_with("islune-resource://official.ideas/") {
                            *v = json!(s.replacen("official.ideas", PLUGIN, 1));
                        }
                    }
                } else {
                    canonical_refs(v);
                }
            }
        }
        Value::Array(array) => {
            for v in array {
                canonical_refs(v);
            }
        }
        _ => {}
    }
}
pub fn migrate_identity(connection: &Connection) -> CoreResult<()> {
    let old: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM core_plugins WHERE id='official.ideas')",
        [],
        |r| r.get(0),
    )?;
    if !old {
        return Ok(());
    }
    let new: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM core_plugins WHERE id=?1)",
        [PLUGIN],
        |r| r.get(0),
    )?;
    connection.execute_batch("PRAGMA defer_foreign_keys=ON;")?;
    if new {
        remove_empty_placeholder(connection)?;
    }
    for logical in ["items", "tags", "item_tags"] {
        let old = format!("ideas_{logical}");
        let new = format!("fragments_{logical}");
        connection.execute_batch(&format!("ALTER TABLE \"{old}\" RENAME TO \"{new}\""))?;
        connection.execute(
            "UPDATE core_plugin_tables SET physical_name=?1 WHERE physical_name=?2",
            params![new, old],
        )?;
        connection.execute(
            "UPDATE core_record_heads SET table_name=?1 WHERE table_name=?2",
            params![new, old],
        )?;
        connection.execute(
            "UPDATE core_sync_conflicts SET table_name=?1 WHERE table_name=?2",
            params![new, old],
        )?;
        connection.execute(
            "UPDATE core_search_keys SET table_name=?1 WHERE table_name=?2",
            params![new, old],
        )?;
    }
    for table in [
        "core_plugin_tables",
        "core_plugin_permissions",
        "core_plugin_migrations",
        "core_plugin_storage",
        "core_widget_instances",
        "core_attachments",
        "core_notifications",
        "core_notification_jobs",
        "core_sync_conflicts",
        "core_search_keys",
    ] {
        connection.execute(
            &format!("UPDATE {table} SET plugin_id=?1 WHERE plugin_id='official.ideas'"),
            [PLUGIN],
        )?;
    }
    connection.execute(
        "UPDATE core_settings SET owner_id=?1 WHERE scope='plugin' AND owner_id=?2",
        [PLUGIN, "official.ideas"],
    )?;
    connection.execute(
        "UPDATE core_plugins SET id=?1,db_namespace='fragments' WHERE id='official.ideas'",
        [PLUGIN],
    )?;
    connection.execute(
        "DELETE FROM core_search WHERE plugin_id='official.ideas'",
        [],
    )?;
    for (table, column) in [
        ("core_resource_links", "source_plugin_id"),
        ("core_resource_links", "target_plugin_id"),
        ("notes_links", "target_plugin_id"),
        ("whiteboard_resources", "plugin_id"),
    ] {
        let exists: bool = connection.query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?1)",
            [table],
            |r| r.get(0),
        )?;
        if exists {
            connection.execute(
                &format!("UPDATE {table} SET {column}=?1 WHERE {column}='official.ideas'"),
                [PLUGIN],
            )?;
        }
    }
    for (old, new) in [
        ("quick-idea", "quick-fragment"),
        ("recent-ideas", "recent-fragments"),
        ("inbox-count", "note-count"),
        ("random-idea", "random-fragment"),
    ] {
        connection.execute(
            "UPDATE core_widget_instances SET widget_type=?1 WHERE plugin_id=?2 AND widget_type=?3",
            params![new, PLUGIN, old],
        )?;
    }
    // Only known structured references are rewritten. Sync envelopes remain immutable.
    for (table, column) in [
        ("core_dashboards", "layouts"),
        ("core_settings", "value"),
        ("core_widget_instances", "configuration"),
        ("core_notifications", "resource_ref"),
        ("core_notification_jobs", "payload"),
        ("notes_documents", "content"),
        ("notes_revisions", "content"),
        ("whiteboard_boards", "elements"),
        ("whiteboard_revisions", "elements"),
    ] {
        let exists: bool = connection.query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?1)",
            [table],
            |r| r.get(0),
        )?;
        if !exists {
            continue;
        }
        let mut statement = connection.prepare(&format!(
            "SELECT rowid,{column} FROM {table} WHERE {column} IS NOT NULL"
        ))?;
        let values = statement
            .query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))?
            .collect::<Result<Vec<_>, _>>()?;
        for (id, text) in values {
            if let Ok(mut value) = serde_json::from_str::<Value>(&text) {
                canonical_refs(&mut value);
                connection.execute(
                    &format!("UPDATE {table} SET {column}=?1 WHERE rowid=?2"),
                    params![serde_json::to_string(&value)?, id],
                )?;
            }
        }
    }
    Ok(())
}

/// An earlier rename-only build could seed an empty new identity beside the
/// legacy one. Consolidate only that placeholder, inside the caller's IMMEDIATE
/// transaction. Tombstones, sync history and private storage count as user data.
fn remove_empty_placeholder(connection: &Connection) -> CoreResult<()> {
    fn conflict() -> CoreError {
        CoreError::new(
            "PLUGIN_IDENTITY_CONFLICT",
            "新旧碎片笔记均有数据或历史，已保留两份数据，无法自动合并",
        )
    }
    let (namespace, version, official): (String, i64, bool) = connection.query_row(
        "SELECT db_namespace,schema_version,official FROM core_plugins WHERE id=?1",
        [PLUGIN],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
    )?;
    if namespace != "fragments" || !matches!(version, 1..=4) || !official {
        return Err(conflict());
    }
    let mut statement = connection
        .prepare("SELECT physical_name,logical_name FROM core_plugin_tables WHERE plugin_id=?1")?;
    let tables = statement
        .query_map([PLUGIN], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })?
        .collect::<Result<Vec<_>, _>>()?;
    if tables.len() != 3 {
        return Err(conflict());
    }
    for (physical, logical) in &tables {
        if !matches!(logical.as_str(), "items" | "tags" | "item_tags")
            || physical != &format!("fragments_{logical}")
        {
            return Err(conflict());
        }
        let count: i64 =
            connection.query_row(&format!("SELECT count(*) FROM \"{physical}\""), [], |row| {
                row.get(0)
            })?;
        if count != 0 {
            return Err(conflict());
        }
    }
    for table in [
        "core_sync_changes",
        "core_sync_conflicts",
        "core_plugin_storage",
        "core_search_keys",
    ] {
        let used: bool = connection.query_row(
            &format!("SELECT EXISTS(SELECT 1 FROM {table} WHERE plugin_id=?1)"),
            [PLUGIN],
            |row| row.get(0),
        )?;
        if used {
            return Err(conflict());
        }
    }
    let has_heads:bool=connection.query_row("SELECT EXISTS(SELECT 1 FROM core_record_heads WHERE table_name IN ('fragments_items','fragments_tags','fragments_item_tags'))",[],|row|row.get(0))?;
    let has_inbox: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM core_sync_inbox WHERE json_extract(payload,'$.plugin_id')=?1)",
        [PLUGIN],
        |row| row.get(0),
    )?;
    if has_heads || has_inbox {
        return Err(conflict());
    }
    // Preserve explicit denials from either identity; never broaden old grants
    // using the defaults of the newly seeded placeholder.
    connection.execute("UPDATE core_plugin_permissions SET granted=0 WHERE plugin_id='official.ideas' AND permission IN (SELECT permission FROM core_plugin_permissions WHERE plugin_id=?1 AND granted=0)",[PLUGIN])?;
    connection.execute("UPDATE core_plugins SET enabled=0 WHERE id='official.ideas' AND EXISTS(SELECT 1 FROM core_plugins WHERE id=?1 AND enabled=0)",[PLUGIN])?;
    for (physical, _) in &tables {
        connection.execute_batch(&format!("DROP TABLE \"{physical}\""))?;
    }
    for table in [
        "core_plugin_tables",
        "core_plugin_permissions",
        "core_plugin_migrations",
    ] {
        connection.execute(&format!("DELETE FROM {table} WHERE plugin_id=?1"), [PLUGIN])?;
    }
    connection.execute("DELETE FROM core_plugins WHERE id=?1", [PLUGIN])?;
    connection.execute(
        "DELETE FROM core_meta WHERE key='fragments_projection_v1'",
        [],
    )?;
    Ok(())
}
