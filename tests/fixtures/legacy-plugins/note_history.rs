//! Content history shares the document transaction, backup and sync log. Legacy
//! before-images remain readable; new events also retain their exact after-image.
use std::collections::HashMap;

use chrono::DateTime;
use rusqlite::{Connection, params};
use serde_json::{Value, json};

use super::{note_format, query};
use crate::core::error::{CoreError, CoreResult};

fn argument(message: &str) -> CoreError {
    CoreError::new("INVALID_ARGUMENT", message)
}
fn required<'a>(payload: &'a Value, key: &str) -> CoreResult<&'a str> {
    payload[key]
        .as_str()
        .filter(|v| !v.is_empty() && v.len() <= 256)
        .ok_or_else(|| argument("历史记录参数无效"))
}
fn document(connection: &Connection, id: &str) -> CoreResult<Value> {
    query::select(
        connection,
        "official.notes",
        &json!({"table":"documents","where":{"id":id},"limit":1}),
        false,
    )?
    .as_array()
    .and_then(|rows| rows.first())
    .cloned()
    .ok_or_else(|| CoreError::new("RECORD_NOT_FOUND", "笔记不存在或已移入回收站"))
}
fn canonical(value: &Value) -> Value {
    let mut value = value.clone();
    fn clean(blocks: &mut Value) {
        for block in blocks.as_array_mut().into_iter().flatten() {
            block.as_object_mut().unwrap().remove("revision");
            if let Some(attrs) = block["attrs"].as_object_mut() {
                attrs.remove("bookmarked");
                attrs.retain(|key, value| {
                    !value.is_null() && !(key == "textAlign" && value == "left")
                });
            }
            clean(&mut block["children"]);
        }
    }
    clean(&mut value["blocks"]);
    value
}
fn summary(before: &Value, after: &Value) -> Value {
    fn flatten(blocks: &Value, parent: &str, map: &mut HashMap<String, (Value, String, usize)>) {
        for (index, block) in blocks.as_array().into_iter().flatten().enumerate() {
            let id = block["id"].as_str().unwrap();
            let mut own = block.clone();
            own.as_object_mut().unwrap().remove("children");
            map.insert(id.into(), (own, parent.into(), index));
            flatten(&block["children"], id, map);
        }
    }
    let mut old = HashMap::new();
    let mut new = HashMap::new();
    flatten(&canonical(before)["blocks"], "", &mut old);
    flatten(&canonical(after)["blocks"], "", &mut new);
    let added = new.keys().filter(|id| !old.contains_key(*id)).count();
    let deleted = old.keys().filter(|id| !new.contains_key(*id)).count();
    let modified = new
        .iter()
        .filter(|(id, (value, _, _))| {
            old.get(*id)
                .is_some_and(|(previous, _, _)| previous != value)
        })
        .count();
    fn ranks(
        map: &HashMap<String, (Value, String, usize)>,
        other: &HashMap<String, (Value, String, usize)>,
    ) -> HashMap<String, usize> {
        let mut siblings: HashMap<&str, Vec<(&String, usize)>> = HashMap::new();
        for (id, (_, parent, index)) in map {
            if other.get(id).is_some_and(|(_, p, _)| p == parent) {
                siblings.entry(parent).or_default().push((id, *index));
            }
        }
        let mut ranks = HashMap::new();
        for group in siblings.values_mut() {
            group.sort_by_key(|(_, index)| *index);
            for (rank, (id, _)) in group.iter().enumerate() {
                ranks.insert((*id).clone(), rank);
            }
        }
        ranks
    }
    let old_ranks = ranks(&old, &new);
    let new_ranks = ranks(&new, &old);
    let moved = new
        .iter()
        .filter(|(id, (_, parent, _))| {
            old.get(*id).is_some_and(|(_, previous, _)| {
                previous != parent || old_ranks.get(*id) != new_ranks.get(*id)
            })
        })
        .count();
    json!({"added":added,"deleted":deleted,"modified":modified,"moved":moved})
}

pub(super) fn archive(
    connection: &Connection,
    before: Option<&Value>,
    after: &Value,
    operation: &str,
    source: Option<&str>,
) -> CoreResult<()> {
    let id = after["id"].as_str().unwrap();
    let empty = json!({"format":"islune.note","blocks":[]});
    let mut previous = before
        .map(|row| note_format::normalize(&row["content"], id))
        .transpose()?
        .unwrap_or(empty);
    let current = note_format::normalize(&after["content"], id)?;
    if operation == "baseline" {
        previous = current.clone();
    }
    let operation = if operation == "edit" && canonical(&previous) == canonical(&current) {
        "metadata"
    } else {
        operation
    };
    // A legacy before-image alone is not selectable as an after-image. Capture
    // its current body once before the first modern content event, so upgrading
    // keeps the immediately preceding state independently restorable.
    if let Some(before) = before
        && operation != "metadata"
        && !connection.query_row("SELECT EXISTS(SELECT 1 FROM notes_revisions WHERE document_id=?1 AND deleted_at IS NULL AND result_content IS NOT NULL AND operation!='metadata')",[id],|row| row.get::<_,bool>(0))? {
        archive(connection,None,before,"baseline",None)?;
    }
    // Keep pre-existing whole-document history semantics for old consumers.
    let values = json!({"document_id":id,"title":before.unwrap_or(after)["title"],"content":previous,
        "plain_text":before.unwrap_or(after)["plain_text"],"document_version":after["version"],
        "result_content":current,"operation":operation,"source_revision_id":source,"summary":summary(&previous,&current)});
    query::mutate(
        connection,
        "official.notes",
        "insert",
        json!({"table":"revisions","values":values}),
        false,
    )?;
    Ok(())
}

fn date(payload: &Value, key: &str) -> CoreResult<Option<String>> {
    payload
        .get(key)
        .filter(|v| !v.is_null())
        .map(|v| {
            let value = v.as_str().ok_or_else(|| argument("时间范围无效"))?;
            DateTime::parse_from_rfc3339(value)
                .map(|d| {
                    d.to_utc()
                        .to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
                })
                .map_err(|_| argument("时间范围无效"))
        })
        .transpose()
}

pub(super) fn list(connection: &Connection, payload: &Value) -> CoreResult<Value> {
    let id = required(payload, "documentId")?;
    document(connection, id)?;
    let from = date(payload, "from")?;
    let to = date(payload, "to")?;
    if from
        .as_ref()
        .zip(to.as_ref())
        .is_some_and(|(from, to)| from > to)
    {
        return Err(argument("开始时间不能晚于结束时间"));
    }
    let cursor = payload.get("cursor").filter(|v| !v.is_null());
    let (cursor_time, cursor_id, cursor_version) = if let Some(cursor) = cursor {
        (
            date(cursor, "time")?.ok_or_else(|| argument("历史游标无效"))?,
            required(cursor, "id")?.to_owned(),
            cursor["version"]
                .as_i64()
                .filter(|v| *v >= 1)
                .ok_or_else(|| argument("历史游标版本无效"))?,
        )
    } else {
        (String::new(), String::new(), 0)
    };
    let limit = payload
        .get("limit")
        .map(|v| {
            v.as_i64()
                .filter(|v| (1..=200).contains(v))
                .ok_or_else(|| argument("历史分页大小无效"))
        })
        .transpose()?
        .unwrap_or(100);
    let mut statement = connection.prepare("SELECT id,created_at,operation,document_version,summary FROM notes_revisions WHERE document_id=?1 AND deleted_at IS NULL AND operation!='metadata' AND (?2 IS NULL OR created_at>=?2) AND (?3 IS NULL OR created_at<=?3) AND (?4='' OR created_at<?4 OR (created_at=?4 AND (document_version<?6 OR (document_version=?6 AND id<?5)))) ORDER BY created_at DESC,document_version DESC,id DESC LIMIT ?7")?;
    let mut rows = statement.query_map(params![id,from,to,cursor_time,cursor_id,cursor_version,limit+1], |row| {
        Ok(json!({"id":row.get::<_,String>(0)?,"created_at":row.get::<_,String>(1)?,"operation":row.get::<_,String>(2)?,"document_version":row.get::<_,i64>(3)?,"summary":serde_json::from_str::<Value>(&row.get::<_,String>(4)?).unwrap_or(json!({}))}))
    })?.collect::<Result<Vec<_>,_>>()?;
    let more = rows.len() > limit as usize;
    rows.truncate(limit as usize);
    let next = if more {
        rows.last()
            .map(|r| json!({"time":r["created_at"],"id":r["id"],"version":r["document_version"]}))
    } else {
        None
    };
    Ok(json!({"items":rows,"cursor":next}))
}

pub(super) fn detail(connection: &Connection, payload: &Value) -> CoreResult<Value> {
    let id = required(payload, "documentId")?;
    document(connection, id)?;
    let revision = required(payload, "revisionId")?;
    query::select(
        connection,
        "official.notes",
        &json!({"table":"revisions","where":{"id":revision,"document_id":id},"limit":1}),
        false,
    )?
    .as_array()
    .and_then(|rows| rows.first())
    .cloned()
    .ok_or_else(|| CoreError::new("RECORD_NOT_FOUND", "历史记录不存在"))
}

pub(super) fn restore(connection: &Connection, payload: &Value) -> CoreResult<Value> {
    let id = required(payload, "documentId")?;
    let expected = payload["expectedVersion"]
        .as_i64()
        .filter(|v| *v >= 1)
        .ok_or_else(|| argument("还原必须提供当前保存版本"))?;
    let current = document(connection, id)?;
    if current["locked"] == 1 {
        return Err(CoreError::new(
            "NOTE_LOCKED",
            "笔记已锁定，请返回笔记解锁后再还原",
        ));
    }
    let revision = detail(connection, payload)?;
    let mut content = note_format::normalize(
        if revision["result_content"].is_null() {
            &revision["content"]
        } else {
            &revision["result_content"]
        },
        id,
    )?;
    // Bookmarks are navigation metadata, never a reason to rewind a paragraph.
    fn bookmarks(blocks: &Value, output: &mut HashMap<String, Value>) {
        for block in blocks.as_array().into_iter().flatten() {
            output.insert(
                block["id"].as_str().unwrap().into(),
                block["attrs"]["bookmarked"].clone(),
            );
            bookmarks(&block["children"], output);
        }
    }
    fn keep_bookmarks(blocks: &mut Value, current: &HashMap<String, Value>) {
        for block in blocks.as_array_mut().into_iter().flatten() {
            block["attrs"]["bookmarked"] = current
                .get(block["id"].as_str().unwrap())
                .cloned()
                .filter(|v| !v.is_null())
                .unwrap_or(json!(false));
            keep_bookmarks(&mut block["children"], current);
        }
    }
    let mut marks = HashMap::new();
    bookmarks(
        &note_format::normalize(&current["content"], id)?["blocks"],
        &mut marks,
    );
    keep_bookmarks(&mut content["blocks"], &marks);
    query::restore_note_content(
        connection,
        json!({"table":"documents","where":{"id":id},"values":{"content":content,"import_markdown":""},"expectedVersion":expected}),
        required(payload, "revisionId")?,
    )
}

pub(super) fn inventory(connection: &Connection, payload: &Value) -> CoreResult<Value> {
    let search = payload["search"].as_str().unwrap_or_default().trim();
    if search.len() > 512 {
        return Err(argument("搜索内容过长"));
    }
    let offset = payload["offset"]
        .as_i64()
        .unwrap_or(0)
        .clamp(0, i64::MAX - 51);
    let mut statement = connection.prepare(
        "WITH visible AS (
            SELECT document_id,created_at FROM notes_revisions WHERE deleted_at IS NULL AND operation!='metadata'
            UNION ALL
            SELECT document_id,created_at FROM notes_block_revisions WHERE deleted_at IS NULL
        ), grouped AS (
            SELECT document_id,count(*) AS snapshots,max(created_at) AS last_snapshot FROM visible GROUP BY document_id
        ), titles AS (
            SELECT g.*, COALESCE(NULLIF(n.title,''), (
                SELECT NULLIF(r.title,'') FROM notes_revisions r
                WHERE r.document_id=g.document_id AND r.deleted_at IS NULL ORDER BY r.created_at DESC,r.id DESC LIMIT 1
            ), '未命名笔记') AS title
            FROM grouped g LEFT JOIN notes_documents n ON n.id=g.document_id
        )
        SELECT document_id,title,snapshots,last_snapshot FROM titles WHERE instr(lower(title),lower(?1))>0 OR ?1=''
        ORDER BY last_snapshot DESC,document_id LIMIT 51 OFFSET ?2"
    )?;
    let mut items = statement
        .query_map(rusqlite::params![search, offset], |row| {
            Ok(
                json!({"id":row.get::<_, String>(0)?,"title":row.get::<_, String>(1)?,
            "count":row.get::<_, i64>(2)?,"lastSnapshot":row.get::<_, String>(3)?}),
            )
        })?
        .collect::<Result<Vec<_>, _>>()?;
    let has_more = items.len() > 50;
    items.truncate(50);
    Ok(json!({"items":items,"hasMore":has_more}))
}

pub(super) fn clear_snapshots(connection: &Connection, payload: &Value) -> CoreResult<Value> {
    let ids = payload["documentIds"]
        .as_array()
        .filter(|ids| !ids.is_empty() && ids.len() <= 2500)
        .ok_or_else(|| argument("请选择 1 至 2500 篇笔记"))?;
    let ids = ids
        .iter()
        .map(|id| {
            id.as_str()
                .filter(|id| !id.is_empty() && id.len() <= 256)
                .ok_or_else(|| argument("笔记 ID 无效"))
        })
        .collect::<CoreResult<std::collections::BTreeSet<_>>>()?;
    let time = super::now();
    let mut count = 0usize;
    for logical in ["revisions", "block_revisions"] {
        let table = query::access(connection, "official.notes", logical)?;
        for id in &ids {
            if logical == "block_revisions" {
                connection.execute(
                    "INSERT INTO core_plugin_storage(plugin_id,kind,key,value,updated_at)
                     SELECT 'official.notes','block-version:'||document_id,block_id,max(revision),?2 FROM notes_block_revisions
                     WHERE document_id=?1 AND deleted_at IS NULL GROUP BY document_id,block_id
                     ON CONFLICT(plugin_id,kind,key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at
                     WHERE CAST(value AS INTEGER)<CAST(excluded.value AS INTEGER)", params![id,time],
                )?;
            }
            loop {
                let rows = query::read_rows(
                    connection,
                    &table,
                    &json!({"where":{"document_id":id},"limit":100}),
                    false,
                    100,
                )?;
                if rows.is_empty() {
                    break;
                }
                for row in rows {
                    super::records::purge_row(connection, "official.notes", &table, &row, &time)?;
                    count += 1;
                }
            }
        }
    }
    Ok(json!({"deleted":count}))
}
