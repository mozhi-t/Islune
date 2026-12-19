use super::{note_format, query};
use crate::core::error::{CoreError, CoreResult};
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};

pub(super) fn promote_children(connection: &Connection, folder: &Value) -> CoreResult<()> {
    let parent = connection
        .query_row(
            "SELECT id FROM notes_folders WHERE id=?1 AND id<>?2 AND deleted_at IS NULL",
            params![folder["parent_id"].as_str(), folder["id"].as_str()],
            |row| row.get::<_, String>(0),
        )
        .optional()?;
    for (table, field) in [("folders", "parent_id"), ("documents", "folder_id")] {
        query::mutate(
            connection,
            "official.notes",
            "update",
            json!({"table":table,"where":{field:folder["id"]},"values":{field:parent},"includeDeleted":table=="documents"}),
            true,
        )?;
    }
    Ok(())
}

fn invalid(message: &str) -> CoreError {
    CoreError::new("INVALID_NOTE_MOVE", message)
}
#[derive(Clone)]
struct Sibling {
    id: String,
    kind: String,
    order: i64,
    created: String,
}

/// One transaction owns the move, all sibling positions, history and sync log.
pub(super) fn reorder(connection: &Connection, payload: &Value) -> CoreResult<Value> {
    let kind = payload["kind"]
        .as_str()
        .filter(|kind| matches!(*kind, "folder" | "note"))
        .ok_or_else(|| invalid("移动对象类型无效"))?;
    let id = payload["id"]
        .as_str()
        .filter(|id| !id.is_empty())
        .ok_or_else(|| invalid("缺少移动对象"))?;
    let parent = match payload.get("parentId") {
        None | Some(Value::Null) => None,
        Some(Value::String(value)) => {
            if value.is_empty() {
                None
            } else {
                Some(value.as_str())
            }
        }
        _ => return Err(invalid("目标分组无效")),
    };
    if let Some(parent) = parent
        && !connection.query_row(
            "SELECT EXISTS(SELECT 1 FROM notes_folders WHERE id=?1 AND deleted_at IS NULL)",
            [parent],
            |row| row.get::<_, bool>(0),
        )?
    {
        return Err(invalid("目标分组不存在"));
    }
    let (table, field) = if kind == "folder" {
        ("folders", "parent_id")
    } else {
        ("documents", "folder_id")
    };
    let exists = connection
        .query_row(
            &format!("SELECT id FROM notes_{table} WHERE id=?1 AND deleted_at IS NULL"),
            [id],
            |row| row.get::<_, String>(0),
        )
        .optional()?;
    if exists.is_none() {
        return Err(invalid("移动对象已删除"));
    }
    if kind == "folder" {
        note_format::validate_folder(
            connection,
            id,
            json!({"parent_id":parent}).as_object().unwrap(),
        )?;
    }
    let mut siblings = Vec::new();
    for (table, field, sibling_kind) in [
        ("folders", "parent_id", "folder"),
        ("documents", "folder_id", "note"),
    ] {
        // Root notes live in the synthetic "ungrouped" section, so folder moves
        // at the tree root cannot reorder those notes among root folders.
        if parent.is_none() && sibling_kind != kind {
            continue;
        }
        let mut statement = connection.prepare(&format!("SELECT id,sort_order,created_at FROM notes_{table} WHERE deleted_at IS NULL AND COALESCE({field},'')=COALESCE(?1,'')"))?;
        for row in statement.query_map(params![parent], |row| {
            Ok(Sibling {
                id: row.get(0)?,
                order: row.get(1)?,
                created: row.get(2)?,
                kind: sibling_kind.to_owned(),
            })
        })? {
            let item = row?;
            if item.id != id || item.kind != kind {
                siblings.push(item);
            }
        }
    }
    siblings.sort_by(|a, b| {
        a.order
            .cmp(&b.order)
            .then_with(|| a.kind.cmp(&b.kind))
            .then_with(|| a.created.cmp(&b.created))
            .then_with(|| a.id.cmp(&b.id))
    });
    let index = if payload["before"].is_null() {
        siblings.len()
    } else {
        siblings
            .iter()
            .position(|item| {
                payload["before"]["id"] == item.id && payload["before"]["kind"] == item.kind
            })
            .ok_or_else(|| invalid("目标位置已变化，请重试"))?
    };
    siblings.insert(
        index,
        Sibling {
            id: id.to_owned(),
            kind: kind.to_owned(),
            order: -1,
            created: String::new(),
        },
    );
    for (index, item) in siblings.iter().enumerate() {
        let order = (index as i64 + 1) * 1024;
        let source = item.id == id && item.kind == kind;
        if !source && item.order == order {
            continue;
        }
        let mut values = json!({"sort_order":order});
        if source {
            values[field] = json!(parent);
        }
        query::mutate(
            connection,
            "official.notes",
            "update",
            json!({"table":if item.kind == "folder" {"folders"} else {"documents"},"where":{"id":item.id},"values":values}),
            false,
        )?;
    }
    Ok(json!({"id":id,"table":table,"parentId":parent}))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::core::database::Database;
    #[test]
    fn deleting_a_folder_promotes_children_and_note_trash_expires_after_thirty_days() {
        let directory = tempfile::tempdir().unwrap();
        let db = Database::open(&directory.path().join("db")).unwrap();
        db.seed_official_plugins().unwrap();
        let request = |operation, payload| db.dispatch("official.notes", operation, payload);
        for (id, parent) in [
            ("root", Value::Null),
            ("folder", json!("root")),
            ("child", json!("folder")),
        ] {
            request(
                "insert",
                json!({"table":"folders","values":{"id":id,"name":id,"parent_id":parent}}),
            )
            .unwrap();
        }
        for id in ["active", "trash"] {
            request(
                "insert",
                json!({"table":"documents","values":{"id":id,"title":id,"folder_id":"folder"}}),
            )
            .unwrap();
        }
        request(
            "delete",
            json!({"table":"documents","where":{"id":"trash"}}),
        )
        .unwrap();
        request("delete", json!({"table":"folders","where":{"id":"folder"}})).unwrap();
        assert_eq!(
            request("select", json!({"table":"folders","where":{"id":"child"}})).unwrap()[0]["parent_id"],
            "root"
        );
        let notes = request("select", json!({"table":"documents","includeDeleted":true})).unwrap();
        assert_eq!(notes.as_array().unwrap().len(), 2);
        assert!(
            notes
                .as_array()
                .unwrap()
                .iter()
                .all(|row| row["folder_id"] == "root")
        );
        let deleted = chrono::DateTime::parse_from_rfc3339(
            notes
                .as_array()
                .unwrap()
                .iter()
                .find(|row| row["id"] == "trash")
                .unwrap()["deleted_at"]
                .as_str()
                .unwrap(),
        )
        .unwrap()
        .with_timezone(&chrono::Utc);
        let expiry = deleted + chrono::Duration::days(30);
        assert_eq!(
            db.purge_expired_records(expiry - chrono::Duration::milliseconds(1))
                .unwrap(),
            0
        );
        assert_eq!(db.purge_expired_records(expiry).unwrap(), 1);
        assert_eq!(db.purge_expired_records(expiry).unwrap(), 0);
        assert!(
            request(
                "restore",
                json!({"table":"documents","where":{"id":"trash"}})
            )
            .is_err()
        );
        assert_eq!(
            request("select", json!({"table":"documents","includeDeleted":true})).unwrap()[0]["id"],
            "active"
        );
        assert!(
            db.pending_sync_changes().unwrap().iter().any(
                |change| change.record_id == "trash" && change.payload["purged_at"].is_string()
            )
        );
    }

    #[test]
    fn moving_and_ordering_are_atomic_and_reject_descendant_cycles() {
        let directory = tempfile::tempdir().unwrap();
        let db = Database::open(&directory.path().join("db")).unwrap();
        db.seed_official_plugins().unwrap();
        for (id, parent) in [("a", Value::Null), ("b", json!("a")), ("c", Value::Null)] {
            db.dispatch(
                "official.notes",
                "insert",
                json!({"table":"folders","values":{"id":id,"name":id,"parent_id":parent}}),
            )
            .unwrap();
        }
        db.dispatch(
            "official.notes",
            "insert",
            json!({"table":"documents","values":{"id":"n","title":"note"}}),
        )
        .unwrap();
        db.dispatch(
            "official.notes",
            "notes.reorder",
            json!({"kind":"note","id":"n","parentId":"a","before":{"kind":"folder","id":"b"}}),
        )
        .unwrap();
        let row = db
            .dispatch(
                "official.notes",
                "select",
                json!({"table":"documents","where":{"id":"n"}}),
            )
            .unwrap()[0]
            .clone();
        assert_eq!(row["folder_id"], "a");
        assert_eq!(row["sort_order"], 1024);
        let count = db.pending_sync_changes().unwrap().len();
        assert!(
            db.dispatch(
                "official.notes",
                "notes.reorder",
                json!({"kind":"folder","id":"a","parentId":"b"})
            )
            .is_err()
        );
        assert_eq!(db.pending_sync_changes().unwrap().len(), count);
        assert!(db.dispatch("official.notes","notes.reorder",json!({"kind":"note","id":"n","parentId":"c","before":{"kind":"note","id":"missing"}})).is_err());
        assert_eq!(db.pending_sync_changes().unwrap().len(), count);
    }
}
