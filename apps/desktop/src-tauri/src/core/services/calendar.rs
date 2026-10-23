use super::{
    super::error::{CoreError, CoreResult},
    CoreServices,
    database::{self, query},
    notifications::{parse_datetime, recurrence_set},
    required, unavailable,
};
use chrono::{Duration, Utc};
use rusqlite::{OptionalExtension, params};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

impl CoreServices {
    pub(super) fn schedule_calendar_task(
        &self,
        caller: &str,
        payload: &Value,
    ) -> CoreResult<Value> {
        if caller != "official.calendar" {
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
            json!({"table":"tasks","where":{"id":task_id},"values":{"event_id":event_id,"due_at":start.to_rfc3339()}}),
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

    pub(super) fn complete_calendar_task(
        &self,
        caller: &str,
        payload: &Value,
    ) -> CoreResult<Value> {
        if caller != "official.calendar" {
            return Err(CoreError::new(
                "PERMISSION_DENIED",
                "只有日历插件可以完成自己的任务",
            ));
        }
        let id = required(payload, "id")?;
        let completed = payload["completed"]
            .as_bool()
            .ok_or_else(|| CoreError::new("INVALID_ARGUMENT", "completed 必须为布尔值"))?;
        let zone = self.db.get_setting("general.preferences")?["timezone"]
            .as_str()
            .and_then(|value| value.parse::<chrono_tz::Tz>().ok())
            .unwrap_or(chrono_tz::Asia::Shanghai);
        let mut connection = self.db.connection.lock().map_err(|_| unavailable())?;
        let tx = connection.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        database::ensure_active(&tx, caller)?;
        database::require_permission(&tx, caller, "storage.own")?;
        let rows = query::select(
            &tx,
            caller,
            &json!({"table":"tasks","where":{"id":id},"limit":1}),
            false,
        )?;
        let original = rows
            .as_array()
            .and_then(|rows| rows.first())
            .cloned()
            .ok_or_else(|| CoreError::new("RESOURCE_NOT_FOUND", "任务不存在或已删除"))?;
        if (original["completed"].as_i64().unwrap_or(0) != 0) == completed {
            return Ok(json!({"task":original,"nextTask":null}));
        }
        let completed_at = if completed {
            json!(Utc::now().to_rfc3339())
        } else {
            Value::Null
        };
        let task = query::mutate(
            &tx,
            caller,
            "update",
            json!({"table":"tasks","where":{"id":id},"values":{"completed":i64::from(completed),"completed_at":completed_at}}),
            false,
        )?;
        let existing:Option<String>=tx.query_row("SELECT target_id FROM core_resource_links WHERE source_plugin_id=?1 AND source_type='tasks' AND source_id=?2 AND target_plugin_id=?1 AND target_type='tasks' AND deleted_at IS NULL LIMIT 1",params![caller,id],|row|row.get(0)).optional()?;
        let mut next_task = None;
        if completed && existing.is_none() {
            if let Some(due) = original["due_at"]
                .as_str()
                .and_then(|value| parse_datetime(value, zone))
            {
                if let Some(set) = recurrence_set(&original, due, zone)? {
                    if let Some(next) = set
                        .after(due.with_timezone(&rrule::Tz::UTC))
                        .all(1)
                        .dates
                        .into_iter()
                        .next()
                    {
                        let next = next.with_timezone(&Utc);
                        let mut recurrence = original["recurrence"].clone();
                        if !recurrence["anchor"].is_string() {
                            recurrence["anchor"] = json!(due.to_rfc3339());
                        }
                        let derived_id = format!(
                            "recurrence-{}",
                            hex::encode(Sha256::digest(
                                format!("{id}:{}", next.to_rfc3339()).as_bytes()
                            ))
                        );
                        let existing_rows = query::select(
                            &tx,
                            caller,
                            &json!({"table":"tasks","where":{"id":derived_id},"limit":1}),
                            false,
                        )?;
                        let created = if let Some(existing) =
                            existing_rows.as_array().and_then(|rows| rows.first())
                        {
                            existing.clone()
                        } else {
                            query::mutate(
                                &tx,
                                caller,
                                "insert",
                                json!({"table":"tasks","values":{"id":derived_id,"title":original["title"],"description":original["description"],"due_at":next.to_rfc3339(),"priority":original["priority"],"project_id":original["project_id"],"parent_id":original["parent_id"],"tags":original["tags"],"reminder_minutes":original["reminder_minutes"].as_i64().unwrap_or(15),"recurrence":recurrence}}),
                                false,
                            )?
                        };
                        let next_id = created["id"]
                            .as_str()
                            .ok_or_else(|| CoreError::new("INVALID_RESOURCE", "新任务缺少 ID"))?;
                        tx.execute("INSERT INTO core_resource_links(id,source_plugin_id,source_type,source_id,target_plugin_id,target_type,target_id,created_at) VALUES(?1,?2,'tasks',?3,?2,'tasks',?4,?5)",params![uuid::Uuid::new_v4().to_string(),caller,id,next_id,Utc::now().to_rfc3339()])?;
                        let minutes = original["reminder_minutes"].as_i64().unwrap_or(15);
                        if minutes >= 0 {
                            query::mutate(
                                &tx,
                                caller,
                                "insert",
                                json!({"table":"reminders","values":{"resource_type":"tasks","resource_id":next_id,"remind_at":(next-Duration::minutes(minutes.clamp(0,525600))).to_rfc3339(),"minutes_before":minutes,"status":"pending"}}),
                                false,
                            )?;
                        }
                        next_task = Some(created);
                    }
                }
            }
        }
        tx.commit()?;
        Ok(json!({"task":task,"nextTask":next_task}))
    }
}
