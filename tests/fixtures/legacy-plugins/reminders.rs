impl CoreServices {
    #[cfg(test)]
    fn fixture_notifications(
        &self,
        candidates: &mut Vec<Candidate>,
        timezone: chrono_tz::Tz,
        now: DateTime<Utc>,
    ) -> CoreResult<()> {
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
                        candidates,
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
                        candidates,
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
                        candidates,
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
        Ok(())
    }
    #[cfg(test)]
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
}
#[cfg(test)]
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
