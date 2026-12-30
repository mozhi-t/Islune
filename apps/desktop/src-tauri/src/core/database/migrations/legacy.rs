//! Bridges for historical layouts which shared core_schema_version=1.
//! New migrations belong after these steps, never in the application startup path.
use super::{CoreError, CoreResult, has_table, inconsistent};
use crate::core::database::settings;
use rusqlite::{Connection, OptionalExtension, params};

// Check the input before a rebuild. Unknown extensions must never be lost
// by a SELECT list that only knows about the shipped columns.
fn check_fields(db: &Connection, table: &str, known: &[&str]) -> CoreResult<()> {
    let mut query = db.prepare("SELECT name FROM pragma_table_xinfo(?1)")?;
    let fields = query
        .query_map([table], |r| r.get::<_, String>(0))?
        .collect::<Result<Vec<_>, _>>()?;
    if fields.len() != known.len() || !fields.iter().all(|s| known.contains(&s.as_str())) {
        return Err(inconsistent());
    }
    Ok(())
}

pub(super) fn normalize_v1(db: &Connection, sql: &str) -> CoreResult<()> {
    if !db.column_exists(None::<&str>, "core_plugins", "settings_json")? {
        db.execute_batch("ALTER TABLE core_plugins ADD COLUMN settings_json TEXT;")?;
    }
    check_fields(
        db,
        "core_plugins",
        &[
            "id",
            "name",
            "version",
            "api_version",
            "db_namespace",
            "manifest",
            "schema_json",
            "schema_version",
            "enabled",
            "installed",
            "official",
            "installed_at",
            "updated_at",
            "settings_json",
        ],
    )?;
    let scoped = db.column_exists(None::<&str>, "core_settings", "scope")?;
    if scoped {
        check_fields(
            db,
            "core_settings",
            &[
                "scope",
                "owner_id",
                "key",
                "section",
                "value",
                "active",
                "updated_at",
            ],
        )?;
    } else {
        check_fields(db, "core_settings", &["key", "value", "updated_at"])?;
    }
    db.execute_batch(sql)?;
    if scoped {
        db.execute_batch(
            "INSERT INTO core_settings
            SELECT scope,owner_id,key,section,value,active,updated_at FROM core_settings_v1;",
        )?;
    } else {
        // The first beta split grouped settings into individual rows. Preserve even
        // non-JSON legacy values rather than failing open or silently deleting them.
        let mut q = db.prepare("SELECT key,value,updated_at FROM core_settings_v1")?;
        let mut rows = q.query([])?;
        while let Some(row) = rows.next()? {
            let (key, raw, time): (String, String, String) =
                (row.get(0)?, row.get(1)?, row.get(2)?);
            if let Ok(value) = serde_json::from_str(&raw) {
                settings::write_app(db, &key, &value, &time)?;
            } else {
                db.execute(
                    "INSERT INTO core_settings(scope,owner_id,key,value,updated_at)
                    VALUES('app','',?1,?2,?3)",
                    params![key, raw, time],
                )?;
            }
        }
        db.execute_batch(
            "INSERT INTO core_settings(scope,owner_id,key,value,active,updated_at)
                SELECT 'plugin',s.plugin_id,s.key,s.value,coalesce(p.installed,0),s.updated_at
                FROM core_plugin_storage s LEFT JOIN core_plugins p ON p.id=s.plugin_id
                WHERE s.kind='settings';
            DELETE FROM core_plugin_storage WHERE kind='settings';",
        )?;
    }
    db.execute_batch("DROP TABLE core_settings_v1;")?;

    let search: Option<String> = db
        .query_row(
            "SELECT value FROM core_meta WHERE key='search_rowid_version'",
            [],
            |r| r.get(0),
        )
        .optional()?;
    match search.as_deref() {
        Some("1") => (),
        None => db.execute_batch(
            "DELETE FROM core_search_keys;
             INSERT INTO core_search_keys(search_rowid,plugin_id,table_name,record_id)
                SELECT max(rowid),plugin_id,table_name,record_id FROM core_search
                GROUP BY plugin_id,table_name,record_id;
             DELETE FROM core_search WHERE rowid NOT IN (SELECT search_rowid FROM core_search_keys);
             INSERT INTO core_meta VALUES('search_rowid_version','1');",
        )?,
        Some(_) => {
            return Err(CoreError::new(
                "UNSUPPORTED_SEARCH_INDEX",
                "搜索索引版本较新，请升级客户端后重试",
            ));
        }
    }
    // Built-in registrations predating packages do not contain an executable.
    // Keep their namespace and data, but never activate them as an installed guest.
    db.execute_batch(
        "UPDATE core_plugins SET installed=0,enabled=0
        WHERE official=1 AND json_type(manifest,'$.entrypoints.wasm') IS NULL;",
    )?;
    Ok(())
}

pub(super) fn archive_blocks(db: &Connection, sql: &str) -> CoreResult<()> {
    if has_table(db, "core_note_block_versions")? {
        check_fields(
            db,
            "core_note_block_versions",
            &["document_id", "block_id", "revision"],
        )?;
    }
    db.execute_batch(sql)?;
    // Earlier versions used ADD COLUMN/CREATE INDEX IF NOT EXISTS. Backfill the
    // exact declared order, defaults and indexes even for offline packages. This
    // only projects the existing schema and never invokes a plugin.
    let plugins = db
        .prepare("SELECT id,db_namespace,schema_json FROM core_plugins")?
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
            ))
        })?
        .collect::<Result<Vec<_>, _>>()?;
    for (id, namespace, encoded) in plugins {
        use crate::core::database::plugin_migrations;
        let schema = plugin_migrations::verify_plugin(db, &id, &namespace, &encoded)?;
        plugin_migrations::install(db, &id, &namespace, &schema, Some(&schema))?;
    }
    Ok(())
}
