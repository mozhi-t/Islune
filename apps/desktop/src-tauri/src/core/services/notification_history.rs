use super::{CoreServices, unavailable};
use crate::core::{error::CoreResult, sync_core::encryption};
use crate::storage::write_json_atomic;
use base64::{Engine, engine::general_purpose::STANDARD};
use chrono::{DateTime, Duration, Utc};
use rusqlite::Connection;
use serde_json::{Value, json};
use std::{collections::HashSet, fs, io, path::PathBuf};

const CONTEXT: &[u8] = b"islune/local-notifications/v1";

impl CoreServices {
    // The database connection guard serializes all read/modify/write operations, including
    // scheduler retries. Only the delivery queue and deduplication keys belong in SQLite.
    fn history_path(&self) -> PathBuf {
        let local = self.data_dir.join("local");
        match &self.db.vault {
            Some(key) => local.join(&key.id).join("notifications.json"),
            None => local.join("notifications.json"),
        }
    }

    fn load_history(&self) -> CoreResult<(Vec<Value>, bool)> {
        let bytes = match fs::read(self.history_path()) {
            Ok(bytes) => bytes,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok((vec![], false)),
            Err(error) => return Err(error.into()),
        };
        let stored: Value = serde_json::from_slice(&bytes)?;
        if let Value::Array(entries) = stored {
            return Ok((entries, false));
        }
        // Older vaults stored a sealed array. Only replace it after successful authentication.
        let key = self
            .db
            .vault
            .as_ref()
            .ok_or_else(encryption::authentication_error)?;
        let sealed = STANDARD
            .decode(stored["sealed"].as_str().unwrap_or_default())
            .map_err(|_| encryption::authentication_error())?;
        let plaintext = encryption::open(&key.staging, &sealed, CONTEXT)?;
        Ok((serde_json::from_slice(&plaintext)?, true))
    }

    fn history(
        &self,
        connection: &Connection,
        change: impl FnOnce(&mut Vec<Value>) -> bool,
    ) -> CoreResult<Vec<Value>> {
        let (mut entries, was_sealed) = self.load_history()?;
        // Import the old center once. A crash after publish can safely replay this step.
        let mut legacy = false;
        {
            let mut query = connection.prepare("SELECT id,plugin_id,title,body,resource_ref,read_at,created_at FROM core_notifications")?;
            let mut rows = query.query([])?;
            while let Some(row) = rows.next()? {
                legacy = true;
                let reference = row
                    .get::<_, Option<String>>(4)?
                    .and_then(|s| serde_json::from_str::<Value>(&s).ok());
                let mut entry = json!({"id":row.get::<_,String>(0)?, "pluginId":row.get::<_,String>(1)?,
                    "title":row.get::<_,String>(2)?, "body":row.get::<_,String>(3)?, "resourceRef":reference,
                    "readAt":row.get::<_,Option<String>>(5)?, "createdAt":row.get::<_,String>(6)?});
                normalize(&mut entry);
                if !entries.iter().any(|n| n["id"] == entry["id"]) {
                    entries.push(entry);
                }
            }
        }
        let mut changed = change(&mut entries);
        // Remove the device identifier from older local files on first access.
        for entry in &mut entries {
            if let Some(fields) = entry.as_object_mut() {
                changed |= fields.remove("deviceId").is_some();
            }
        }
        let before = entries.len();
        let cutoff = Utc::now() - Duration::days(15);
        entries.retain(|n| {
            n["createdAt"]
                .as_str()
                .and_then(|s| DateTime::parse_from_rfc3339(s).ok())
                .is_some_and(|time| time >= cutoff)
        });
        if was_sealed || legacy || changed || before != entries.len() {
            write_json_atomic(&self.history_path(), &entries)?;
        }
        if legacy {
            connection.execute("DELETE FROM core_notifications", [])?;
        }
        Ok(entries)
    }

    pub(super) fn record_notifications(
        &self,
        connection: &Connection,
        notices: &[Value],
        replace: bool,
    ) -> CoreResult<()> {
        self.history(connection, |entries| {
            let mut changed = false;
            for notice in notices.iter().filter(|n| n["temporary"] != true) {
                let mut entry = notice.clone();
                normalize(&mut entry);
                if let Some(old) = entries.iter_mut().find(|n| n["id"] == entry["id"]) {
                    if !replace {
                        continue;
                    }
                    *old = entry;
                } else {
                    entries.push(entry);
                }
                changed = true;
            }
            changed
        })?;
        Ok(())
    }

    pub(crate) fn save_notification(&self, notice: &Value) -> CoreResult<()> {
        let connection = self.db.connection.lock().map_err(|_| unavailable())?;
        self.record_notifications(&connection, std::slice::from_ref(notice), true)
    }

    pub(crate) fn unread_count(&self) -> CoreResult<usize> {
        let connection = self.db.connection.lock().map_err(|_| unavailable())?;
        Ok(self
            .history(&connection, |_| false)?
            .iter()
            .filter(|n| n["read"] != true)
            .count())
    }

    pub(super) fn recover_downloads(&self) -> CoreResult<()> {
        let connection = self.db.connection.lock().map_err(|_| unavailable())?;
        self.history(&connection, |entries| {
            let mut changed = false;
            for entry in entries
                .iter_mut()
                .filter(|n| n["type"] == 1 && n["source"] == "Islune")
            {
                entry["title"] = json!("更新包下载已中断");
                entry["action"] = json!("update");
                entry["type"] = json!(2);
                entry["priority"] = json!(5);
                changed = true;
            }
            changed
        })?;
        Ok(())
    }

    pub(super) fn list_notifications(&self, unread_only: bool) -> CoreResult<Value> {
        let connection = self.db.connection.lock().map_err(|_| unavailable())?;
        let mut entries = self.history(&connection, |_| false)?;
        drop(connection);
        if unread_only {
            entries.retain(|n| n["read"] != true);
        }
        let rank = |n: &Value| match n["priority"].as_u64() {
            Some(0) => 10,
            other => other.unwrap_or(5),
        };
        entries.reverse();
        entries.sort_by(|a, b| {
            rank(b)
                .cmp(&rank(a))
                .then_with(|| b["createdAt"].as_str().cmp(&a["createdAt"].as_str()))
        });
        Ok(Value::Array(entries))
    }

    pub(super) fn mark_notification_read(&self, id: Option<&str>) -> CoreResult<Value> {
        let connection = self.db.connection.lock().map_err(|_| unavailable())?;
        let mut updated = 0;
        self.history(&connection, |entries| {
            for entry in entries {
                if entry["read"] != true && id.is_none_or(|id| entry["id"] == id) {
                    entry["readAt"] = json!(Utc::now());
                    entry["read"] = json!(true);
                    updated += 1;
                }
            }
            updated > 0
        })?;
        Ok(json!({"updated":updated}))
    }

    pub(super) fn delete_notification(&self, id: &str) -> CoreResult<Value> {
        self.delete_notifications(&HashSet::from([id.to_owned()]))
    }

    pub(crate) fn delete_notifications(&self, ids: &HashSet<String>) -> CoreResult<Value> {
        let connection = self.db.connection.lock().map_err(|_| unavailable())?;
        let mut deleted = 0;
        self.history(&connection, |entries| {
            let before = entries.len();
            entries.retain(|entry| !entry["id"].as_str().is_some_and(|id| ids.contains(id)));
            deleted = before - entries.len();
            deleted > 0
        })?;
        connection.execute(
            "UPDATE core_notification_jobs SET status='delivered',payload='{}'
             WHERE status IN ('pending','delivering') AND id IN (SELECT value FROM json_each(?1))",
            [serde_json::to_string(ids)?],
        )?;
        Ok(json!({"deleted":deleted}))
    }
}

fn normalize(entry: &mut Value) {
    entry["source"] = json!(entry["pluginId"].as_str().unwrap_or("Islune"));
    entry["read"] = json!(!entry["readAt"].is_null());
    if entry["createdAt"].is_null() {
        entry["createdAt"] = json!(Utc::now());
    }
    entry["type"] = json!(if entry["type"] == 1 {
        1
    } else if entry["resourceRef"].is_object() || entry["action"].is_string() {
        2
    } else {
        0
    });
    entry["priority"] = json!(
        entry["priority"]
            .as_u64()
            .filter(|p| *p <= 9)
            .unwrap_or(if entry["type"] == 1 { 0 } else { 5 })
    );
}
