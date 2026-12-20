// Only pre-declaration versions receive implicit rules. A new package can opt out.
#[cfg(test)]
pub(super) fn legacy(plugin: &str, table: &str, version: i64) -> Option<super::schema::Retention> {
    let (tombstone, preserve) = match (plugin, table, version) {
        ("official.notes", "documents", 1..=7) => (true, vec![]),
        ("official.fragments", "items", 1..=4) => (false, vec![]),
        ("official.task-list", "tasks", 1..=3) => {
            (true, vec!["series_id".into(), "occurrence_at".into()])
        }
        _ => return None,
    };
    Some(super::schema::Retention {
        days: DEFAULT_DAYS,
        setting: Some("trashRetentionDays".into()),
        tombstone,
        preserve,
    })
}
