mod attachments;
mod calendar; // Legacy calendar.schedule adapter.
mod notification_history;
mod notifications;
mod plugin_jobs;
mod resources;
pub(crate) mod storage_analysis;
pub(crate) mod task_list;
#[cfg(test)]
mod task_list_tests;

use super::{
    database::{self, Database},
    error::{CoreError, CoreResult},
};
use serde_json::{Value, json};
use std::{fs, path::PathBuf, sync::Arc};

pub struct CoreServices {
    data_dir: PathBuf,
    db: Arc<Database>,
}

impl CoreServices {
    pub fn new(data_dir: PathBuf, db: Arc<Database>) -> CoreResult<Self> {
        fs::create_dir_all(data_dir.join("attachments"))?;
        db.connection.lock().map_err(|_| unavailable())?.execute(
            "UPDATE core_notification_jobs SET status='pending' WHERE status='delivering'",
            [],
        )?;
        db.connection.lock().map_err(|_| unavailable())?.execute(
            "UPDATE core_notification_jobs SET payload='{}' WHERE status='delivered' AND payload!='{}'", [],
        )?;
        let service = Self { data_dir, db };
        if let Err(error) = service.recover_downloads() {
            log::warn!("Notification history unavailable: {}", error.code);
        }
        service.initialize_plugin_jobs()?;
        Ok(service)
    }

    /// The IPC host must bind `caller` to the originating plugin/main window.
    /// `attachments.import` is a main-window-only operation; never forward it from WASM.
    pub fn request(&self, caller: &str, operation: &str, payload: Value) -> CoreResult<Value> {
        let limit = if operation == "attachments.create" {
            28 * 1024 * 1024
        } else {
            1024 * 1024
        };
        if serde_json::to_vec(&payload)?.len() > limit {
            return Err(CoreError::new(
                "PAYLOAD_TOO_LARGE",
                "请求内容超过允许的大小限制",
            ));
        }
        let caller = if caller == "official.calendar" {
            "official.task-list"
        } else {
            caller
        };
        if operation.starts_with("taskList.") {
            return self.task_list_request(caller, operation, payload);
        }
        match operation {
            "resources.query" => self.db.dispatch(caller, "resources.query", payload),
            "resources.create" => self.db.dispatch(caller, "resources.create", payload),
            "resources.convert" => self.convert_idea(caller, payload),
            "calendar.complete" => self
                .task_list_request(caller, "taskList.complete", payload)
                .map(|task| json!({"task":task,"nextTask":null})),
            "calendar.schedule" => self.schedule_calendar_task(caller, &payload),
            "attachments.import" => {
                self.import_attachment(caller, required(&payload, "path")?.to_owned(), None)
            }
            "attachments.read" => self.read_attachment(caller, required(&payload, "id")?),
            "attachments.create" => self.create_attachment(caller, &payload),
            "attachments.delete" => self.delete_attachment(caller, required(&payload, "id")?),
            "notifications.list" => self.list_notifications(
                payload
                    .get("unreadOnly")
                    .and_then(Value::as_bool)
                    .unwrap_or(false),
            ),
            "notifications.send" => self.enqueue_notification(caller, &payload),
            "scheduler.schedule" => self.schedule_plugin_job(caller, &payload),
            "scheduler.cancel" => self.cancel_plugin_job(caller, &payload),
            "events.subscribe" => self.subscribe_event(caller, &payload),
            "events.publish" => self.publish_event(caller, &payload),
            "notifications.read" => self.mark_notification_read(Some(required(&payload, "id")?)),
            "notifications.readAll" => self.mark_notification_read(None),
            "notifications.delete" => self.delete_notification(required(&payload, "id")?),
            "data.info" => self.data_info(),
            "data.integrity" => self.integrity_check(),
            _ => Err(CoreError::new("UNKNOWN_OPERATION", "Core 服务不支持此操作")),
        }
    }

    pub fn data_info(&self) -> CoreResult<Value> {
        let connection = self.db.connection.lock().map_err(|_| unavailable())?;
        let path = connection.path().map(str::to_owned);
        let attachments: (i64, i64) = connection.query_row(
            "SELECT count(*),COALESCE(sum(size),0) FROM core_attachments WHERE deleted_at IS NULL",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?;
        let plugins: i64 = connection.query_row(
            "SELECT count(*) FROM core_plugins WHERE installed=1",
            [],
            |row| row.get(0),
        )?;
        Ok(
            json!({"databasePath":path,"databaseSize":path.as_ref().and_then(|p|fs::metadata(p).ok()).map(|m|m.len()).unwrap_or(0),"dataDirectory":self.data_dir,"attachmentCount":attachments.0,"attachmentBytes":attachments.1,"pluginCount":plugins}),
        )
    }

    pub fn integrity_check(&self) -> CoreResult<Value> {
        let connection = self.db.connection.lock().map_err(|_| unavailable())?;
        let mut statement = connection.prepare("PRAGMA integrity_check")?;
        let messages = statement
            .query_map([], |row| row.get::<_, String>(0))?
            .collect::<Result<Vec<_>, _>>()?;
        let foreign_keys: i64 =
            connection.query_row("SELECT count(*) FROM pragma_foreign_key_check", [], |row| {
                row.get(0)
            })?;
        Ok(
            json!({"ok":messages==["ok"]&&foreign_keys==0,"messages":messages,"foreignKeyViolations":foreign_keys,"checkedAt":chrono::Utc::now().to_rfc3339()}),
        )
    }
}

fn required<'a>(payload: &'a Value, key: &str) -> CoreResult<&'a str> {
    payload
        .get(key)
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty() && s.len() <= 8192)
        .ok_or_else(|| CoreError::new("INVALID_ARGUMENT", format!("缺少有效的 {key}")))
}
fn unavailable() -> CoreError {
    CoreError::new("SERVICE_UNAVAILABLE", "Core 服务暂时不可用")
}

#[cfg(test)]
mod tests;
