use super::{
    super::error::{CoreError, CoreResult},
    CoreServices,
    database::{self, query},
    required, unavailable,
};
use chrono::{Duration, Utc};

use serde_json::{Value, json};

impl CoreServices {
    pub(super) fn schedule_calendar_task(
        &self,
        caller: &str,
        payload: &Value,
    ) -> CoreResult<Value> {
        if caller != "official.task-list" {
            return Err(CoreError::new(
                "PERMISSION_DENIED",
                "只有日历插件可以安排自己的任务",
            ));
        }
        let task_id = required(payload, "taskId")?;
        let start = chrono::DateTime::parse_from_rfc3339(required(payload, "startAt")?)
            .map_err(|_| CoreError::new("INVALID_ARGUMENT", "startAt 必须为带时区的 ISO 时间"))?
            .with_timezone(&Utc);
        let end = chrono::DateTime::parse_from_rfc3339(required(payload, "endAt")?)
            .map_err(|_| CoreError::new("INVALID_ARGUMENT", "endAt 必须为带时区的 ISO 时间"))?
            .with_timezone(&Utc);
        if end <= start {
            return Err(CoreError::new(
                "INVALID_ARGUMENT",
                "结束时间必须晚于开始时间",
            ));
        }
        let timezone = required(payload, "timezone")?;
        timezone
            .parse::<chrono_tz::Tz>()
            .map_err(|_| CoreError::new("INVALID_ARGUMENT", "timezone 必须为有效 IANA 时区"))?;
        let mut connection = self.db.connection.lock().map_err(|_| unavailable())?;
        let tx = connection.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        database::ensure_active(&tx, caller)?;
        database::require_permission(&tx, caller, "storage.own")?;
        let rows = query::select(
            &tx,
            caller,
            &json!({"table":"tasks","where":{"id":task_id},"limit":1}),
            false,
        )?;
        let original = rows
            .as_array()
            .and_then(|rows| rows.first())
            .ok_or_else(|| CoreError::new("RESOURCE_NOT_FOUND", "任务不存在或已删除"))?;
        let existing = if let Some(id) = original["event_id"].as_str().filter(|id| !id.is_empty()) {
            query::select(
                &tx,
                caller,
                &json!({"table":"events","where":{"id":id},"limit":1}),
                false,
            )?
            .as_array()
            .and_then(|rows| rows.first())
            .cloned()
        } else {
            None
        };
        let event = if let Some(existing) = existing {
            query::mutate(
                &tx,
                caller,
                "update",
                json!({"table":"events","where":{"id":existing["id"]},"values":{"start_at":start.to_rfc3339(),"end_at":end.to_rfc3339(),"timezone":timezone}}),
                false,
            )?
        } else {
            // The task already owns the reminder; a new calendar representation
            // must not introduce a second notification for the same deadline.
            query::mutate(
                &tx,
                caller,
                "insert",
                json!({"table":"events","values":{"title":original["title"],"description":original["description"],"start_at":start.to_rfc3339(),"end_at":end.to_rfc3339(),"timezone":timezone,"reminder_minutes":-1}}),
                false,
            )?
        };
        let event_id = event["id"]
            .as_str()
            .ok_or_else(|| CoreError::new("INVALID_RESOURCE", "安排的日程缺少 ID"))?;
        let task = query::mutate(
            &tx,
            caller,
            "update",
            json!({"table":"tasks","where":{"id":task_id},"values":{"event_id":event_id,"due_at":start.to_rfc3339(),"due_date":start.with_timezone(&timezone.parse::<chrono_tz::Tz>().unwrap()).format("%Y-%m-%d").to_string(),"due_time":start.with_timezone(&timezone.parse::<chrono_tz::Tz>().unwrap()).format("%H:%M").to_string(),"timezone":timezone,"notify_enabled":i64::from(original["reminder_minutes"].as_i64().unwrap_or(-1)>=0),"reminder_offsets":[original["reminder_minutes"].as_i64().unwrap_or(0).max(0)]}}),
            false,
        )?;
        for (resource_type, resource_id) in [("tasks", task_id), ("events", event_id)] {
            let reminders = query::select(
                &tx,
                caller,
                &json!({"table":"reminders","where":{"resource_type":resource_type,"resource_id":resource_id},"limit":1000}),
                false,
            )?;
            for reminder in reminders.as_array().into_iter().flatten() {
                let minutes = reminder["minutes_before"]
                    .as_i64()
                    .unwrap_or(15)
                    .clamp(0, 525600);
                query::mutate(
                    &tx,
                    caller,
                    "update",
                    json!({"table":"reminders","where":{"id":reminder["id"]},"values":{"remind_at":(start-Duration::minutes(minutes)).to_rfc3339(),"status":"pending"}}),
                    false,
                )?;
            }
        }
        tx.commit()?;
        Ok(json!({"event":event,"task":task}))
    }
}
