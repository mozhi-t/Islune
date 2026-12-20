use chrono::{DateTime, Duration, SecondsFormat, Utc};
use rusqlite::Connection;

use crate::core::error::CoreResult;

pub const DEFAULT_DAYS: i64 = 30;

#[cfg(test)]
pub fn days(connection: &Connection, plugin: &str) -> CoreResult<i64> {
    Ok(
        super::settings::plugin_value(connection, plugin, "trashRetentionDays")?
            .as_f64()
            .map(|number| number as i64)
            .filter(|days| (1..=365).contains(days))
            .unwrap_or(DEFAULT_DAYS),
    )
}

pub fn expiry(deleted: &str, stored: Option<&str>) -> Option<DateTime<Utc>> {
    let deleted = DateTime::parse_from_rfc3339(deleted).ok()?.to_utc();
    match stored {
        Some(value) => DateTime::parse_from_rfc3339(value)
            .ok()
            .map(|date| date.to_utc()),
        None => deleted.checked_add_signed(Duration::days(DEFAULT_DAYS)),
    }
}

impl super::schema::Retention {
    pub fn stamp(
        &self,
        connection: &Connection,
        plugin: &str,
        deleted: &str,
    ) -> CoreResult<Option<String>> {
        let days = match &self.setting {
            Some(key) => super::settings::plugin_value(connection, plugin, key)?
                .as_f64()
                .map(|n| n as i64)
                .filter(|v| (1..=3650).contains(v))
                .unwrap_or(self.days),
            None => self.days,
        };
        Ok(DateTime::parse_from_rfc3339(deleted)
            .ok()
            .and_then(|date| date.to_utc().checked_add_signed(Duration::days(days)))
            .map(|date| date.to_rfc3339_opts(SecondsFormat::Millis, true)))
    }
    pub fn expires(&self, deleted: &str, stored: Option<&str>) -> Option<DateTime<Utc>> {
        if stored.is_some() {
            return expiry(deleted, stored);
        }
        DateTime::parse_from_rfc3339(deleted)
            .ok()?
            .to_utc()
            .checked_add_signed(Duration::days(self.days))
    }
}

#[cfg(test)]
include!("../../../../../../tests/fixtures/legacy-plugins/retention.rs");
