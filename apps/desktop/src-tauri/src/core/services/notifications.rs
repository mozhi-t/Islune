use super::{
    super::error::{CoreError, CoreResult},
    CoreServices,
    database::{self, query},
    unavailable,
};
use chrono::{DateTime, Duration, NaiveDate, NaiveDateTime, TimeZone, Utc};
use rusqlite::params;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

struct Candidate {
    id: String,
    plugin: String,
    resource_id: String,
    scheduled_at: String,
    payload: Value,
}

impl CoreServices {
    /// Persists the notification center entry before handing off native delivery.
    /// A crash can repeat native delivery, but never duplicates center entries.
    pub fn due_notifications(&self) -> CoreResult<Vec<Value>> {
        self.materialize_tasks()?;
        self.rebuild_reminder_jobs()?;
        let mut connection = self.db.connection.lock().map_err(|_| unavailable())?;
        let tx = connection.transaction()?;
        let jobs = {
            let mut statement=tx.prepare("SELECT j.id,j.plugin_id,j.scheduled_at,j.payload FROM core_notification_jobs j JOIN core_plugins p ON p.id=j.plugin_id JOIN core_plugin_permissions g ON g.plugin_id=p.id AND g.permission='notifications.send' AND g.granted=1 WHERE j.status='pending' AND j.scheduled_at<=?1 AND p.enabled=1 AND p.installed=1 ORDER BY j.scheduled_at LIMIT 50")?;
            statement
                .query_map([Utc::now().to_rfc3339()], |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                        row.get::<_, String>(3)?,
                    ))
                })?
                .collect::<Result<Vec<_>, _>>()?
        };
        let mut notifications = Vec::new();
        for (id, plugin, scheduled, encoded) in jobs {
            let payload: Value = serde_json::from_str(&encoded)?;
            let title = payload["title"].as_str().unwrap_or("Islune 提醒");
            let body = payload["body"].as_str().unwrap_or_default();
            let reference = serde_json::to_string(&payload["resourceRef"])?;
            tx.execute("INSERT OR IGNORE INTO core_notifications(id,plugin_id,title,body,resource_ref,created_at) VALUES(?1,?2,?3,?4,?5,?6)",params![id,plugin,title,body,reference,Utc::now().to_rfc3339()])?;
            tx.execute("UPDATE core_notification_jobs SET status='delivering' WHERE id=?1 AND status='pending'",[&id])?;
            notifications.push(json!({"id":id,"pluginId":plugin,"title":title,"body":body,"resourceRef":payload["resourceRef"],"scheduledAt":scheduled,"persistentInApp":payload["persistentInApp"].as_bool().unwrap_or(plugin=="official.task-list")}));
        }
        tx.commit()?;
        Ok(notifications)
    }

    pub fn mark_notification_delivered(&self, id: &str) -> CoreResult<()> {
        self.db
            .connection
            .lock()
            .map_err(|_| unavailable())?
            .execute(
                "UPDATE core_notification_jobs SET status='delivered',delivered_at=?2 WHERE id=?1",
                params![id, Utc::now().to_rfc3339()],
            )?;
        Ok(())
    }

    pub fn mark_notification_failed(&self, id: &str) -> CoreResult<()> {
        self.db.connection.lock().map_err(|_|unavailable())?.execute("UPDATE core_notification_jobs SET status='pending' WHERE id=?1 AND status='delivering'",[id])?;
        Ok(())
    }

    pub(super) fn list_notifications(&self, unread_only: bool) -> CoreResult<Value> {
        let connection = self.db.connection.lock().map_err(|_| unavailable())?;
        let mut statement=connection.prepare("SELECT n.id,n.plugin_id,n.title,n.body,n.resource_ref,n.read_at,n.created_at,COALESCE(j.payload,'{}') FROM core_notifications n LEFT JOIN core_notification_jobs j ON j.id=n.id WHERE (?1=0 OR n.read_at IS NULL) ORDER BY n.created_at DESC LIMIT 500")?;
        let values = statement
            .query_map([unread_only], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, Option<String>>(4)?,
                    row.get::<_, Option<String>>(5)?,
                    row.get::<_, String>(6)?,
                    row.get::<_, String>(7)?,
                ))
            })?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(Value::Array(values.into_iter().map(|(id,plugin,title,body,reference,read,created,payload)|json!({"id":id,"pluginId":plugin,"title":title,"body":body,"resourceRef":reference.and_then(|s|serde_json::from_str::<Value>(&s).ok()),"read":read.is_some(),"readAt":read,"createdAt":created,"persistentInApp":serde_json::from_str::<Value>(&payload).ok().and_then(|p|p["persistentInApp"].as_bool()).unwrap_or(plugin=="official.task-list")})).collect()))
    }

    pub(super) fn mark_notification_read(&self, id: Option<&str>) -> CoreResult<Value> {
        let connection = self.db.connection.lock().map_err(|_| unavailable())?;
        let updated = if let Some(id) = id {
            connection.execute(
                "UPDATE core_notifications SET read_at=?2 WHERE id=?1 AND read_at IS NULL",
                params![id, Utc::now().to_rfc3339()],
            )?
        } else {
            connection.execute(
                "UPDATE core_notifications SET read_at=?1 WHERE read_at IS NULL",
                [Utc::now().to_rfc3339()],
            )?
        };
        Ok(json!({"updated":updated}))
    }

    pub(super) fn delete_notification(&self, id: &str) -> CoreResult<Value> {
        let connection = self.db.connection.lock().map_err(|_| unavailable())?;
        let deleted = connection.execute("DELETE FROM core_notifications WHERE id=?1", [id])?;
        Ok(json!({"deleted":deleted}))
    }

    fn owned_rows(&self, plugin: &str, logical: &str) -> CoreResult<Vec<Value>> {
        let connection = self.db.connection.lock().map_err(|_| unavailable())?;
        if database::ensure_active(&connection, plugin).is_err()
            || database::require_permission(&connection, plugin, "notifications.send").is_err()
        {
            return Ok(Vec::new());
        }
        let table = query::access(&connection, plugin, logical)?;
        query::read_rows(&connection, &table, &json!({"limit":100000}), false, 100000)
    }

    fn rebuild_reminder_jobs(&self) -> CoreResult<()> {
        let timezone = self
            .db
            .get_setting("general.preferences")?
            .get("timezone")
            .and_then(Value::as_str)
            .unwrap_or("Asia/Shanghai")
            .parse::<chrono_tz::Tz>()
            .unwrap_or(chrono_tz::Asia::Shanghai);
        let mut candidates = Vec::new();
        let now = Utc::now();
        let events = self.owned_rows("official.task-list", "events")?;
        let tasks = self.owned_rows("official.task-list", "tasks")?;
        let reminders = self.owned_rows("official.task-list", "reminders")?;
        let explicit = reminders
            .iter()
            .filter(|row| row["status"] == "pending")
            .filter_map(|row| {
                Some((
                    row["resource_type"].as_str()?.to_owned(),
                    row["resource_id"].as_str()?.to_owned(),
                ))
            })
            .collect::<std::collections::HashSet<_>>();
        for event in &events {
            if event["status"] == "migrated"
                || event["status"] == "cancelled"
                || event["status"] == "canceled"
                || event["reminder_minutes"].as_i64().unwrap_or(15) < 0
                || explicit.contains(&(
                    "events".into(),
                    event["id"].as_str().unwrap_or_default().into(),
                ))
            {
                continue;
            }
            let zone = event["timezone"]
                .as_str()
                .and_then(|s| s.parse::<chrono_tz::Tz>().ok())
                .unwrap_or(timezone);
            if let Some(start) =
                parse_datetime(event["start_at"].as_str().unwrap_or_default(), zone)
            {
                let minutes = event["reminder_minutes"]
                    .as_i64()
                    .unwrap_or(15)
                    .clamp(0, 525600);
                for occurrence in occurrence_times(event, start, zone, minutes, now)? {
                    add_candidate(
                        &mut candidates,
                        "official.task-list",
                        "events",
                        event,
                        occurrence - Duration::minutes(minutes),
                        (
                            "日程即将开始",
                            event["title"].as_str().unwrap_or("未命名日程"),
                        ),
                        now,
                    );
                }
            }
        }
        for task in &tasks {
            if task["completed"].as_i64().unwrap_or(0) != 0
                || task["notify_enabled"].as_i64().unwrap_or(0) == 0
                || !task["purged_at"].is_null()
            {
                continue;
            }
            let zone = task["timezone"]
                .as_str()
                .and_then(|s| s.parse::<chrono_tz::Tz>().ok())
                .unwrap_or(timezone);
            if let Some(due) = parse_datetime(task["due_at"].as_str().unwrap_or_default(), zone) {
                for minutes in task["reminder_offsets"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(Value::as_i64)
                {
                    add_candidate(
                        &mut candidates,
                        "official.task-list",
                        "tasks",
                        task,
                        due - Duration::minutes(minutes),
                        (
                            "任务即将到期",
                            task["title"].as_str().unwrap_or("未命名任务"),
                        ),
                        now,
                    );
                }
            }
        }
        for reminder in &reminders {
            if reminder["status"] != "pending" {
                continue;
            }
            let resource = reminder["resource_type"].as_str().unwrap_or_default();
            if resource == "tasks" {
                continue;
            }
            let source_id = reminder["resource_id"].as_str().unwrap_or_default();
            let source = match resource {
                "events" => events.iter().find(|row| row["id"] == source_id),
                "tasks" => tasks.iter().find(|row| row["id"] == source_id),
                _ => None,
            };
            let Some(source) = source else {
                continue;
            };
            if source["status"] == "migrated"
                || source["completed"].as_i64().unwrap_or(0) != 0
                || source["status"] == "cancelled"
                || source["status"] == "canceled"
                || source["reminder_minutes"].as_i64().unwrap_or(15) < 0
            {
                continue;
            }
            let zone = source["timezone"]
                .as_str()
                .and_then(|s| s.parse::<chrono_tz::Tz>().ok())
                .unwrap_or(timezone);
            let minutes = reminder["minutes_before"]
                .as_i64()
                .unwrap_or(15)
                .clamp(0, 525600);
            let base = if resource == "events" {
                source["start_at"].as_str()
            } else {
                source["due_at"].as_str()
            };
            if let Some(base) = base.and_then(|s| parse_datetime(s, zone)) {
                let times = occurrence_times(source, base, zone, minutes, now)?;
                for occurrence in times {
                    let at = if source["recurrence"]["rrule"]
                        .as_str()
                        .unwrap_or_default()
                        .is_empty()
                    {
                        parse_datetime(reminder["remind_at"].as_str().unwrap_or_default(), zone)
                            .unwrap_or(occurrence - Duration::minutes(minutes))
                    } else {
                        occurrence - Duration::minutes(minutes)
                    };
                    add_candidate(
                        &mut candidates,
                        "official.task-list",
                        resource,
                        source,
                        at,
                        (
                            if resource == "tasks" {
                                "任务即将到期"
                            } else {
                                "日程即将开始"
                            },
                            source["title"].as_str().unwrap_or("日程提醒"),
                        ),
                        now,
                    );
                }
            }
        }
        for service in self.owned_rows("official.subscriptions", "services")? {
            if !["active", "trial"].contains(&service["status"].as_str().unwrap_or("active")) {
                continue;
            }
            let date = service["next_billing_date"]
                .as_str()
                .and_then(|s| NaiveDate::parse_from_str(s, "%Y-%m-%d").ok());
            if let Some(date) = date
                && let Some(at) = timezone
                    .from_local_datetime(&date.and_hms_opt(9, 0, 0).unwrap())
                    .earliest()
            {
                let days = service["reminder_days"].as_i64().unwrap_or(3).clamp(0, 365);
                add_candidate(
                    &mut candidates,
                    "official.subscriptions",
                    "services",
                    &service,
                    at.with_timezone(&Utc) - Duration::days(days),
                    (
                        "订阅即将扣费",
                        service["name"].as_str().unwrap_or("未命名订阅"),
                    ),
                    now,
                );
            }
        }
        let mut connection = self.db.connection.lock().map_err(|_| unavailable())?;
        let tx = connection.transaction()?;
        tx.execute("UPDATE core_notification_jobs SET status='cancelled' WHERE status='pending' AND id NOT LIKE 'manual:%' AND plugin_id IN ('official.task-list','official.subscriptions')",[])?;
        for candidate in candidates {
            // A rename changes derived job hashes. Honor already-delivered legacy jobs.
            let delivered: bool = tx.query_row("SELECT EXISTS(SELECT 1 FROM core_notification_jobs WHERE plugin_id=?1 AND resource_id=?2 AND scheduled_at=?3 AND status IN ('delivered','delivering'))",params![candidate.plugin,candidate.resource_id,candidate.scheduled_at],|r|r.get(0))?;
            if delivered {
                continue;
            }
            tx.execute("INSERT INTO core_notification_jobs(id,plugin_id,resource_id,scheduled_at,payload,status) VALUES(?1,?2,?3,?4,?5,'pending') ON CONFLICT(id) DO UPDATE SET scheduled_at=excluded.scheduled_at,payload=excluded.payload,status=CASE WHEN core_notification_jobs.status='cancelled' THEN 'pending' ELSE core_notification_jobs.status END",params![candidate.id,candidate.plugin,candidate.resource_id,candidate.scheduled_at,serde_json::to_string(&candidate.payload)?])?;
        }
        tx.commit()?;
        Ok(())
    }
}

fn occurrence_times(
    row: &Value,
    start: DateTime<Utc>,
    zone: chrono_tz::Tz,
    lead_minutes: i64,
    now: DateTime<Utc>,
) -> CoreResult<Vec<DateTime<Utc>>> {
    let Some(set) = recurrence_set(row, start, zone)? else {
        return Ok(vec![start]);
    };
    let after = (now - Duration::hours(24) + Duration::minutes(lead_minutes))
        .with_timezone(&rrule::Tz::UTC);
    let before =
        (now + Duration::days(3) + Duration::minutes(lead_minutes)).with_timezone(&rrule::Tz::UTC);
    let result = set.after(after).before(before).all(10000);
    if result.limited {
        return Err(CoreError::new(
            "RECURRENCE_LIMIT",
            "重复规则超出安全展开上限，请简化规则",
        ));
    }
    Ok(result
        .dates
        .into_iter()
        .map(|time| time.with_timezone(&Utc))
        .filter(|time| *time >= start)
        .collect())
}

pub(super) fn recurrence_set(
    row: &Value,
    start: DateTime<Utc>,
    zone: chrono_tz::Tz,
) -> CoreResult<Option<rrule::RRuleSet>> {
    let rule = row["recurrence"]["rrule"]
        .as_str()
        .unwrap_or_default()
        .trim()
        .trim_start_matches("RRULE:");
    if rule.is_empty() {
        return Ok(None);
    }
    if rule.len() > 512
        || rule.contains(['\r', '\n'])
        || !["DAILY", "WEEKLY", "MONTHLY", "YEARLY"]
            .iter()
            .any(|frequency| {
                rule.split(';')
                    .any(|part| part == format!("FREQ={frequency}"))
            })
    {
        return Err(CoreError::new(
            "INVALID_RECURRENCE",
            "提醒仅支持有效的日、周、月、年重复规则",
        ));
    }
    let anchor = row["recurrence"]["anchor"]
        .as_str()
        .and_then(|value| parse_datetime(value, zone))
        .unwrap_or(start);
    let local = anchor.with_timezone(&zone);
    let mut definition = format!(
        "DTSTART;TZID={}:{}\nRRULE:{rule}",
        zone.name(),
        local.format("%Y%m%dT%H%M%S")
    );
    if let Some(exceptions) = row["recurrence"]["exceptions"].as_array() {
        let dates = exceptions
            .iter()
            .filter_map(Value::as_str)
            .filter_map(|value| parse_datetime(value, zone))
            .map(|time| time.format("%Y%m%dT%H%M%SZ").to_string())
            .collect::<Vec<_>>();
        if !dates.is_empty() {
            definition.push_str(&format!("\nEXDATE:{}", dates.join(",")));
        }
    }
    let set: rrule::RRuleSet = definition.parse().map_err(|_| {
        CoreError::new("INVALID_RECURRENCE", "重复规则无法用于提醒，请检查重复设置")
    })?;
    Ok(Some(set))
}

pub(super) fn parse_datetime(value: &str, zone: chrono_tz::Tz) -> Option<DateTime<Utc>> {
    if let Ok(time) = DateTime::parse_from_rfc3339(value) {
        return Some(time.with_timezone(&Utc));
    }
    for format in ["%Y-%m-%dT%H:%M:%S%.f", "%Y-%m-%dT%H:%M", "%Y-%m-%d %H:%M"] {
        if let Ok(local) = NaiveDateTime::parse_from_str(value, format) {
            return zone
                .from_local_datetime(&local)
                .earliest()
                .map(|time| time.with_timezone(&Utc));
        }
    }
    NaiveDate::parse_from_str(value, "%Y-%m-%d")
        .ok()
        .and_then(|date| {
            zone.from_local_datetime(&date.and_hms_opt(9, 0, 0)?)
                .earliest()
        })
        .map(|time| time.with_timezone(&Utc))
}

fn add_candidate(
    candidates: &mut Vec<Candidate>,
    plugin: &str,
    resource: &str,
    row: &Value,
    at: DateTime<Utc>,
    message: (&str, &str),
    now: DateTime<Utc>,
) {
    if at < now - Duration::hours(24) || at > now + Duration::days(400) {
        return;
    }
    let Some(id) = row["id"].as_str() else {
        return;
    };
    let identity = format!("{plugin}:{resource}:{id}:{}", at.timestamp());
    candidates.push(Candidate{id:hex::encode(Sha256::digest(identity.as_bytes())),plugin:plugin.into(),resource_id:id.into(),scheduled_at:at.to_rfc3339(),payload:json!({"title":message.0,"body":message.1,"resourceRef":{"pluginId":plugin,"resourceType":resource,"resourceId":id},"persistentInApp":plugin=="official.task-list"})});
}
