use std::collections::HashSet;

use chrono::{DateTime, Datelike, Days, Duration, Local, NaiveDateTime, NaiveTime, TimeZone};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::{AppHandle, State};

use crate::{
    commands::blocking,
    core::error::{CoreError, CoreResult},
    state::AppState,
    storage_maintenance::Activity,
};

pub(crate) const PREFERENCES: &str = "notifications.preferences";
const SUPPRESSED_UNTIL: &str = "disturbSuppressedUntil";

#[derive(Deserialize)]
struct Schedule {
    id: String,
    name: String,
    start: String,
    end: String,
    days: Vec<u32>,
    enabled: bool,
}

impl Schedule {
    fn times(&self) -> Option<(NaiveTime, NaiveTime)> {
        Some((
            NaiveTime::parse_from_str(&self.start, "%H:%M").ok()?,
            NaiveTime::parse_from_str(&self.end, "%H:%M").ok()?,
        ))
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Disturb {
    Off,
    Manual,
    Automatic,
    Suppressed,
}

impl Disturb {
    pub(crate) fn active(self) -> bool {
        matches!(self, Self::Manual | Self::Automatic)
    }
}

fn boundary<T: TimeZone>(zone: &T, time: NaiveDateTime, start: bool) -> Option<i64> {
    // A clock-forward gap advances an event to the first valid minute. During a
    // repeated hour, cover both instances of the requested local time.
    for offset in 0..=180 {
        let local = time.checked_add_signed(Duration::minutes(offset))?;
        let candidate = zone.from_local_datetime(&local);
        if let Some(instant) = if start {
            candidate.earliest()
        } else {
            candidate.latest()
        } {
            return Some(instant.timestamp_millis());
        }
    }
    None
}

fn occurrences<T: TimeZone>(
    preferences: &Value,
    now: &DateTime<T>,
    future_days: u64,
) -> Vec<(i64, i64)> {
    if preferences["automaticDoNotDisturb"] != true {
        return Vec::new();
    }
    let zone = now.timezone();
    let Some(first_day) = now.date_naive().checked_sub_days(Days::new(1)) else {
        return Vec::new();
    };
    let mut ranges = Vec::new();
    for schedule in preferences["disturbSchedules"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|row| serde_json::from_value::<Schedule>(row.clone()).ok())
        .filter(|schedule| schedule.enabled)
    {
        let Some((start, end)) = schedule.times() else {
            continue;
        };
        for date in
            (0..=future_days + 1).filter_map(|days| first_day.checked_add_days(Days::new(days)))
        {
            if !schedule
                .days
                .contains(&date.weekday().num_days_from_sunday())
            {
                continue;
            }
            let end_date = if end <= start {
                date.succ_opt()
            } else {
                Some(date)
            };
            if let Some((from, to)) = boundary(&zone, date.and_time(start), true)
                .zip(end_date.and_then(|date| boundary(&zone, date.and_time(end), false)))
                && from < to
            {
                ranges.push((from, to));
            }
        }
    }
    ranges
}

pub(crate) fn muted_at<T: TimeZone>(preferences: &Value, now: &DateTime<T>) -> bool {
    preferences["enabled"] == false
        || disturb_at(preferences, now).active()
        || preferences["pauseUntil"]
            .as_i64()
            .is_some_and(|until| until > now.timestamp_millis())
}

pub(crate) fn disturb_at<T: TimeZone>(preferences: &Value, now: &DateTime<T>) -> Disturb {
    if preferences["doNotDisturb"] == true {
        return Disturb::Manual;
    }
    let instant = now.timestamp_millis();
    if !occurrences(preferences, now, 0)
        .iter()
        .any(|&(from, to)| from <= instant && instant < to)
    {
        return Disturb::Off;
    }
    if preferences[SUPPRESSED_UNTIL]
        .as_i64()
        .is_some_and(|end| end > instant)
    {
        Disturb::Suppressed
    } else {
        Disturb::Automatic
    }
}

fn current_window_end<T: TimeZone>(preferences: &Value, now: &DateTime<T>) -> Option<i64> {
    // Scan two full weekly cycles so a short local gap skipped by a clock
    // change still has its next weekly occurrence represented.
    let mut ranges = occurrences(preferences, now, 16);
    ranges.sort_unstable();
    let instant = now.timestamp_millis();
    let mut end = instant;
    for (from, to) in ranges {
        if from > end {
            break;
        }
        end = end.max(to);
    }
    if end == instant {
        None
    } else if end - instant > Duration::days(15).num_milliseconds() {
        // Every minute is covered by the recurring schedule.
        Some(i64::MAX)
    } else {
        Some(end)
    }
}

fn invalid(message: &str) -> CoreError {
    CoreError::new("INVALID_NOTIFICATION_SETTINGS", message)
}

fn validate_schedules(value: &Value) -> CoreResult<()> {
    let schedules: Vec<Schedule> =
        serde_json::from_value(value.clone()).map_err(|_| invalid("勿扰时段格式无效"))?;
    let mut ids = HashSet::new();
    for schedule in schedules {
        if schedule.id.trim().is_empty()
            || !ids.insert(schedule.id.clone())
            || schedule.name.trim().is_empty()
            || schedule.name.chars().count() > 80
            || schedule.times().is_none()
            || schedule.days.is_empty()
            || schedule.days.iter().any(|day| *day > 6)
        {
            return Err(invalid("请填写时段名称和起止时间，并至少选择一个重复星期"));
        }
    }
    Ok(())
}

fn update<T: TimeZone>(current: Value, patch: Value, now: &DateTime<T>) -> CoreResult<Value> {
    let patch = patch
        .as_object()
        .ok_or_else(|| invalid("通知设置格式无效"))?;
    for (key, value) in patch {
        match key.as_str() {
            "enabled" | "doNotDisturb" | "automaticDoNotDisturb" if value.is_boolean() => {}
            "channel" if value == "windows" || value == "application" => {}
            "pauseUntil"
                if value.is_null()
                    || value
                        .as_i64()
                        .is_some_and(|end| end > now.timestamp_millis()) => {}
            "disturbSchedules" => validate_schedules(value)?,
            _ => return Err(invalid("通知设置项无效")),
        }
    }

    let was_suppressed = disturb_at(&current, now) == Disturb::Suppressed;
    let mut preferences = current.as_object().cloned().unwrap_or_default();
    preferences.extend(patch.clone());
    let mut preferences = Value::Object(preferences);
    let schedules_changed =
        patch.contains_key("disturbSchedules") || patch.contains_key("automaticDoNotDisturb");
    let manual = patch.get("doNotDisturb").and_then(Value::as_bool);
    if manual.is_some() || schedules_changed {
        let suppress = manual == Some(false) || (manual.is_none() && was_suppressed);
        let until = suppress
            .then(|| current_window_end(&preferences, now))
            .flatten();
        preferences[SUPPRESSED_UNTIL] = json!(until);
    }
    if patch.contains_key("pauseUntil") && disturb_at(&preferences, now).active() {
        return Err(CoreError::new(
            "DO_NOT_DISTURB_ACTIVE",
            "勿扰期间无法调整临时静音",
        ));
    }
    Ok(preferences)
}

fn snapshot(preferences: Value) -> Value {
    let disturb = disturb_at(&preferences, &Local::now());
    json!({ "preferences": preferences, "disturb": disturb })
}

#[tauri::command]
pub(crate) async fn notification_settings_get(
    _activity: Activity,
    state: State<'_, AppState>,
) -> CoreResult<Value> {
    let database = state.database.clone();
    blocking(move || database.get_setting(PREFERENCES).map(snapshot)).await
}

#[tauri::command]
pub(crate) async fn notification_settings_update(
    _activity: Activity,
    app: AppHandle,
    state: State<'_, AppState>,
    patch: Value,
) -> CoreResult<Value> {
    let database = state.database.clone();
    let preferences = blocking(move || {
        database.update_notification_preferences(|current| update(current, patch, &Local::now()))
    })
    .await?;
    #[cfg(not(target_os = "android"))]
    crate::desktop_notifications::preferences_changed(&app).await;
    #[cfg(target_os = "android")]
    let _ = tauri::Emitter::emit(&app, "notification-settings-changed", ());
    Ok(snapshot(preferences))
}

#[cfg(test)]
mod tests {
    use chrono::Utc;

    use super::*;

    fn at(day: u32, hour: u32, minute: u32) -> DateTime<Utc> {
        Utc.with_ymd_and_hms(2026, 11, day, hour, minute, 0)
            .unwrap()
    }

    fn overnight() -> Value {
        json!({
            "automaticDoNotDisturb": true,
            "disturbSchedules": [
                { "id": "night", "name": "夜间", "start": "22:00", "end": "02:00", "days": [1], "enabled": true },
                { "id": "overlap", "name": "凌晨", "start": "01:00", "end": "04:00", "days": [2], "enabled": true }
            ]
        })
    }

    #[test]
    fn overnight_and_overlapping_windows_follow_start_days_and_exclude_the_end() {
        let preferences = overnight();
        assert_eq!(disturb_at(&preferences, &at(30, 21, 59)), Disturb::Off);
        assert_eq!(disturb_at(&preferences, &at(30, 22, 0)), Disturb::Automatic);
        let tuesday = |hour, minute| at(30, hour, minute) + Duration::days(1);
        assert_eq!(
            disturb_at(&preferences, &tuesday(0, 15)),
            Disturb::Automatic
        );
        assert_eq!(disturb_at(&preferences, &tuesday(2, 0)), Disturb::Automatic);
        assert_eq!(disturb_at(&preferences, &tuesday(4, 0)), Disturb::Off);
        assert_eq!(
            current_window_end(&preferences, &at(30, 23, 40)),
            Some(tuesday(4, 0).timestamp_millis())
        );
    }

    #[test]
    fn manual_off_skips_the_current_union_and_editing_recomputes_it() {
        let now = at(30, 23, 0);
        let current = update(overnight(), json!({ "doNotDisturb": true }), &now).unwrap();
        assert_eq!(
            disturb_at(&current, &(now + Duration::hours(8))),
            Disturb::Manual
        );
        let current = update(current, json!({ "doNotDisturb": false }), &now).unwrap();
        assert_eq!(
            disturb_at(&current, &(now + Duration::hours(4))),
            Disturb::Suppressed
        );
        assert_eq!(
            disturb_at(&current, &(now + Duration::weeks(1))),
            Disturb::Automatic
        );
        let mut schedules = current["disturbSchedules"].clone();
        schedules[1]["enabled"] = json!(false);
        let current = update(current, json!({ "disturbSchedules": schedules }), &now).unwrap();
        assert_eq!(
            disturb_at(&current, &(now + Duration::hours(2))),
            Disturb::Suppressed
        );
        assert_eq!(
            disturb_at(&current, &(now + Duration::hours(3))),
            Disturb::Off
        );
        let current = update(current, json!({ "automaticDoNotDisturb": false }), &now).unwrap();
        assert_eq!(disturb_at(&current, &now), Disturb::Off);
        let current = update(current, json!({ "automaticDoNotDisturb": true }), &now).unwrap();
        assert_eq!(disturb_at(&current, &now), Disturb::Automatic);
    }

    #[test]
    fn editing_recalculates_immediately_and_does_not_change_a_running_pause() {
        let before = at(30, 21, 0);
        let until = (before + Duration::hours(4)).timestamp_millis();
        let preferences = update(overnight(), json!({ "pauseUntil": until }), &before).unwrap();
        let now = at(30, 22, 30);
        assert_eq!(disturb_at(&preferences, &now), Disturb::Automatic);
        assert!(update(preferences.clone(), json!({ "pauseUntil": null }), &now).is_err());
        assert!(
            update(
                preferences.clone(),
                json!({ "pauseUntil": until + 1000 }),
                &now
            )
            .is_err()
        );
        let current = update(preferences, json!({ "disturbSchedules": [] }), &now).unwrap();
        assert_eq!(disturb_at(&current, &now), Disturb::Off);
        assert_eq!(current["pauseUntil"], until);
    }

    #[test]
    fn continuous_schedule_can_be_skipped_until_the_schedule_changes() {
        let now = at(30, 13, 0);
        let preferences = json!({
            "automaticDoNotDisturb": true,
            "disturbSchedules": [
                { "id": "every-day", "name": "全天", "start": "08:00", "end": "08:00", "days": [0, 1, 2, 3, 4, 5, 6], "enabled": true }
            ]
        });
        let current = update(preferences, json!({ "doNotDisturb": false }), &now).unwrap();
        assert_eq!(
            disturb_at(&current, &(now + Duration::weeks(10))),
            Disturb::Suppressed
        );
    }
}
