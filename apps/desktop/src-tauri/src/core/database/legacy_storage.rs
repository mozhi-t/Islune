//! Compatibility with data saved before plugin-local storage existed.
use super::{CoreResult, now};
pub(super) fn upgrade(transaction: &rusqlite::Connection) -> CoreResult<()> {
    if transaction.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='core_note_block_versions')",
        [], |row| row.get::<_, bool>(0),
    )? {
        transaction.execute(
            "INSERT INTO core_plugin_storage(plugin_id,kind,key,value,updated_at)
             SELECT 'official.notes','block-version:'||document_id,block_id,revision,?1
             FROM core_note_block_versions WHERE true
             ON CONFLICT(plugin_id,kind,key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at
             WHERE CAST(value AS INTEGER)<CAST(excluded.value AS INTEGER)",
            [now()],
        )?;
        transaction.execute_batch("DROP TABLE core_note_block_versions")?;
    }

    transaction.execute_batch("INSERT OR IGNORE INTO core_plugin_storage(plugin_id,kind,key,value,updated_at)
 SELECT plugin_id,'local:versions:'||substr(kind,15),key,value,updated_at FROM core_plugin_storage
 WHERE plugin_id='official.notes' AND kind LIKE 'block-version:%';
 INSERT OR IGNORE INTO core_plugin_storage(plugin_id,kind,key,value,updated_at)
 SELECT 'official.notes','local:visits','entries',value,updated_at FROM core_settings
 WHERE scope='app' AND key='ui.recentNotes' AND EXISTS(SELECT 1 FROM core_plugins WHERE id='official.notes');
 DELETE FROM core_settings WHERE scope='app' AND key='ui.recentNotes' AND EXISTS(SELECT 1 FROM core_plugin_storage WHERE plugin_id='official.notes' AND kind='local:visits');")?;
    Ok(())
}

use super::Database;
#[cfg(test)]
use super::{query, settings, trash};
use crate::core::sync::types::SyncChange;
use uuid::Uuid;
pub(crate) mod fragments;
pub(crate) mod task_list;

/// Only old workspace identities are translated. The current package owns its schema and data.
pub(super) fn snapshot_before_rename(
    db: &Database,
    connection: &rusqlite::Connection,
    id: &str,
) -> CoreResult<()> {
    if id == task_list::PLUGIN {
        let legacy: bool = connection.query_row(
            "SELECT EXISTS(SELECT 1 FROM core_plugins WHERE id='official.calendar')",
            [],
            |r| r.get(0),
        )?;
        if legacy && let Some(path) = connection.path().filter(|p| !p.is_empty()) {
            let snapshot = std::path::Path::new(path)
                .with_file_name(format!("pre-task-list-{}.db", Uuid::new_v4()));
            db.write_snapshot(connection, &snapshot)?;
        }
    }

    Ok(())
}

pub(super) fn migrate_identity(transaction: &rusqlite::Connection, id: &str) -> CoreResult<()> {
    if id == fragments::PLUGIN {
        fragments::migrate_identity(transaction)?;
    }
    if id == task_list::PLUGIN {
        task_list::migrate_identity(transaction)?;
    }

    Ok(())
}

pub(super) fn canonical_change(change: &SyncChange) -> SyncChange {
    task_list::canonical_change(&fragments::canonical_change(change))
}

pub(super) fn resource_provider(provider: &str) -> &str {
    if provider == "official.ideas" {
        fragments::PLUGIN
    } else {
        provider
    }
}
pub(super) fn previous_permission(permission: &str) -> Option<String> {
    permission
        .strip_prefix("resources.official.fragments.")
        .map(|tail| format!("resources.official.ideas.{tail}"))
}
