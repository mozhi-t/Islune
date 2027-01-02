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
            tx.execute("UPDATE core_notification_jobs SET status='delivering' WHERE id=?1 AND status='pending'",[&id])?;
            notifications.push(json!({"id":id,"pluginId":plugin,"title":title,"body":body,"resourceRef":payload["resourceRef"],"scheduledAt":scheduled,"temporary":payload["temporary"]==true,"priority":payload["priority"],"persistentInApp":payload["persistentInApp"].as_bool().unwrap_or(false)}));
        }
        if notifications.iter().any(|n| n["temporary"] != true) {
            self.record_notifications(&tx, &notifications, false)?;
        }
        tx.commit()?;
        Ok(notifications)
    }

    /// Read the queue rebuilt by due_notifications, excluding denied, removed and
    /// disabled plugins. The Android alarm receiver never needs a record payload.
    #[cfg(any(test, target_os = "android"))]
    pub fn pending_notification_times(&self) -> CoreResult<Vec<(String, DateTime<Utc>)>> {
        let connection = self.db.connection.lock().map_err(|_| unavailable())?;
        let mut statement = connection.prepare(
            "SELECT j.id,j.scheduled_at FROM core_notification_jobs j
             JOIN core_plugins p ON p.id=j.plugin_id
             JOIN core_plugin_permissions g ON g.plugin_id=p.id
              AND g.permission='notifications.send' AND g.granted=1
             WHERE j.status='pending' AND p.enabled=1 AND p.installed=1
             ORDER BY j.scheduled_at, j.id LIMIT 512",
        )?;
        let mut times = Vec::new();
        let mut rows = statement.query([])?;
        while let Some(row) = rows.next()? {
            if let Ok(at) = DateTime::parse_from_rfc3339(&row.get::<_, String>(1)?) {
                times.push((row.get(0)?, at.to_utc()));
            }
        }
        Ok(times)
    }

    pub fn mark_notification_delivered(&self, id: &str) -> CoreResult<()> {
        self.db
            .connection
            .lock()
            .map_err(|_| unavailable())?
            .execute(
                "UPDATE core_notification_jobs SET status='delivered',delivered_at=?2,payload='{}' WHERE id=?1",
                params![id, Utc::now().to_rfc3339()],
            )?;
        Ok(())
    }

    pub fn mark_notification_failed(&self, id: &str) -> CoreResult<()> {
        self.db.connection.lock().map_err(|_|unavailable())?.execute("UPDATE core_notification_jobs SET status='pending' WHERE id=?1 AND status='delivering'",[id])?;
        Ok(())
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
        let mut connection = self.db.connection.lock().map_err(|_| unavailable())?;
        let tx = connection.transaction()?;
        collect_maintenance(&tx, &mut candidates, now, timezone)?;
        collect_notifications(&tx, &mut candidates, timezone, now)?;
        tx.execute("UPDATE core_notification_jobs SET status='cancelled' WHERE status='pending' AND id NOT LIKE 'manual:%'",[])?;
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
    candidates.push(Candidate{id:hex::encode(Sha256::digest(identity.as_bytes())),plugin:plugin.into(),resource_id:id.into(),scheduled_at:at.to_rfc3339(),payload:json!({"title":message.0,"body":message.1,"resourceRef":{"pluginId":plugin,"resourceType":resource,"resourceId":id},"persistentInApp":false})});
}

fn collect_notifications(
    tx: &rusqlite::Transaction<'_>,
    candidates: &mut Vec<Candidate>,
    timezone: chrono_tz::Tz,
    now: DateTime<Utc>,
) -> CoreResult<()> {
    // Read only declared fields from the namespace that owns this rule. Require both
    // grants on every pass, including after a permission change or a restore.
    let mut tables = tx.prepare(
        "SELECT t.plugin_id,t.logical_name FROM core_plugin_tables t
         JOIN core_plugins p ON p.id=t.plugin_id
         WHERE p.enabled=1 AND p.installed=1 AND json_type(t.schema_json,'$.notification')='object'
         AND (SELECT count(*) FROM core_plugin_permissions g WHERE g.plugin_id=p.id
           AND g.permission IN ('storage.own','notifications.send') AND g.granted=1)=2",
    )?;
    let mut cursor = tables.query([])?;
    while let Some(record) = cursor.next()? {
        let plugin: String = record.get(0)?;
        let name: String = record.get(1)?;
        let mut table = query::access(tx, &plugin, &name)?;
        let Some(rule) = table.spec.notification.take() else {
            continue;
        };
        table.spec.columns.retain(|c| {
            c.name == "id"
                || c.name == rule.at
                || c.name == rule.body
                || rule.advance.as_ref() == Some(&c.name)
                || rule.filter.contains_key(&c.name)
        });
        let fields = table
            .spec
            .columns
            .iter()
            .map(|c| database::schema::quote(&c.name))
            .collect::<Vec<_>>()
            .join(",");
        let mut stmt = tx.prepare(&format!(
            "SELECT {fields} FROM {} WHERE deleted_at IS NULL",
            database::schema::quote(&table.physical)
        ))?;
        let rows = stmt.query_map([], |row| query::row_values(row, &table.spec))?;
        for row in rows {
            let row = row?;
            if !rule
                .filter
                .iter()
                .all(|(key, allowed)| allowed.contains(&row[key]))
            {
                continue;
            }
            let Some(raw) = row[&rule.at].as_str() else {
                continue;
            };
            let at = if raw.len() == 10 {
                parse_datetime(
                    &format!("{}T{}", raw, rule.local_time.as_deref().unwrap_or("00:00")),
                    timezone,
                )
            } else {
                parse_datetime(raw, timezone)
            };
            let minutes = rule
                .advance
                .as_ref()
                .and_then(|field| row[field].as_i64())
                .unwrap_or(0)
                .saturating_mul(rule.unit_minutes.unwrap_or(1))
                .clamp(0, 525600);
            if let Some(time) = at.and_then(|t| t.checked_sub_signed(Duration::minutes(minutes))) {
                let body = row[&rule.body].as_str().unwrap_or_default();
                if body.len() <= 8192 {
                    add_candidate(
                        candidates,
                        &plugin,
                        &name,
                        &row,
                        time,
                        (&rule.title, body),
                        now,
                    );
                }
            }
        }
    }
    Ok(())
}
fn collect_maintenance(
    tx: &rusqlite::Transaction<'_>,
    candidates: &mut Vec<Candidate>,
    now: DateTime<Utc>,
    timezone: chrono_tz::Tz,
) -> CoreResult<()> {
    let mut stmt=tx.prepare("SELECT p.id,json_extract(p.schema_json,'$.maintenance') FROM core_plugins p
         JOIN core_plugin_permissions g ON g.plugin_id=p.id AND g.permission='storage.own' AND g.granted=1
         WHERE p.enabled=1 AND p.installed=1 AND json_type(p.schema_json,'$.maintenance')='text'")?;
    let plugins = stmt
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })?
        .collect::<Result<Vec<_>, _>>()?;
    drop(stmt);
    for (id, entry) in plugins {
        let notify = database::require_permission(tx, &id, "notifications.send").is_ok();
        tx.execute_batch("SAVEPOINT plugin_maintenance")?;
        let result = database::procedures::run(
            tx,
            &id,
            &entry,
            json!({"now":now.to_rfc3339(),"timezone":timezone.name(),"notifications":notify}),
        );
        let data = match result {
            Ok(value) => value,
            Err(error) => {
                tx.execute_batch("ROLLBACK TO plugin_maintenance; RELEASE plugin_maintenance")?;
                log::warn!("Plugin maintenance failed for {id}: {}", error.code);
                continue;
            }
        };
        tx.execute_batch("RELEASE plugin_maintenance")?;
        if !notify {
            continue;
        }
        for item in data["notifications"]
            .as_array()
            .into_iter()
            .flatten()
            .take(4096)
        {
            let (Some(resource), Some(at), Some(title), Some(body), Some(record)) = (
                item["resource"].as_str(),
                item["at"].as_str(),
                item["title"].as_str(),
                item["body"].as_str(),
                item["id"].as_str(),
            ) else {
                continue;
            };
            let Ok(at) = DateTime::parse_from_rfc3339(at) else {
                continue;
            };
            if title.len() > 512 || body.len() > 4096 || record.len() > 256 || resource.len() > 128
            {
                continue;
            }
            let before = candidates.len();
            add_candidate(
                candidates,
                &id,
                resource,
                &json!({"id":record}),
                at.to_utc(),
                (title, body),
                now,
            );
            if let Some(candidate) = candidates.get_mut(before) {
                candidate.payload["persistentInApp"] = json!(item["persistent"] == true);
            }
        }
    }
    Ok(())
}

pub(crate) fn occurrences(p: &Value) -> CoreResult<Value> {
    let zone = p["timezone"]
        .as_str()
        .unwrap_or("UTC")
        .parse::<chrono_tz::Tz>()
        .map_err(|_| CoreError::new("INVALID_ARGUMENT", "时区无效"))?;
    let parse = |k: &str| p[k].as_str().and_then(|s| parse_datetime(s, zone));
    let anchor = parse("start").ok_or_else(|| CoreError::new("INVALID_ARGUMENT", "时间无效"))?;
    let mut times = vec![anchor];
    if let Some(set) = recurrence_set(p, anchor, zone)? {
        let from = parse("after").unwrap_or(anchor - Duration::seconds(1));
        let until = if let Some(days) = p["days"].as_i64() {
            let date =
                Utc::now().with_timezone(&zone).date_naive() + Duration::days(days.clamp(0, 3660));
            zone.from_local_datetime(&date.and_hms_opt(23, 59, 59).unwrap())
                .earliest()
                .ok_or_else(|| CoreError::new("INVALID_ARGUMENT", "日期无效"))?
                .to_utc()
                .max(anchor)
        } else {
            parse("until").unwrap_or(anchor)
        };
        let result = set
            .after((from + Duration::seconds(1)).with_timezone(&rrule::Tz::UTC))
            .before(until.with_timezone(&rrule::Tz::UTC))
            .all(p["limit"].as_u64().unwrap_or(256).clamp(1, 1000) as u16);
        times = result.dates.iter().map(|x| x.with_timezone(&Utc)).collect();
    }
    Ok(json!(times.into_iter().map(|at|{
        let local=at.with_timezone(&zone);
        json!({"at":at.to_rfc3339(),"date":local.format("%Y-%m-%d").to_string(),"time":local.format("%H:%M").to_string()})
    }).collect::<Vec<_>>()))
}
