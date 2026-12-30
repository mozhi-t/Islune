//! The schema version and the work it describes commit in the same SQLite transaction.
//! On interruption SQLite recovers the journal/WAL before the next version check.
mod legacy;
#[cfg(test)]
mod tests;

use std::{path::Path, sync::LazyLock};

use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use sha2::{Digest, Sha256};
use uuid::Uuid;

use super::{CoreError, CoreResult, Database, cipher, now};

struct Migration {
    sql: &'static str,
    apply: fn(&Connection, &str) -> CoreResult<()>,
}

impl Migration {
    const fn sql(sql: &'static str) -> Self {
        Self {
            sql,
            apply: |db, sql| Ok(db.execute_batch(sql)?),
        }
    }

    fn checksum(&self) -> String {
        hex::encode(Sha256::digest(self.sql.replace("\r\n", "\n")))
    }
}

// Append only. Keep a released script byte-stable. Its position is its version.
const STEPS: &[Migration] = &[
    Migration::sql(include_str!("001.sql")),
    Migration {
        sql: include_str!("002.sql"),
        apply: legacy::normalize_v1,
    },
    Migration {
        sql: include_str!("003.sql"),
        apply: legacy::archive_blocks,
    },
];
const CURRENT: usize = STEPS.len();

fn inconsistent() -> CoreError {
    CoreError::new(
        "DATABASE_SCHEMA_INVALID",
        "数据库版本、迁移记录或表结构不一致，已停止写入。请保留原数据库和备份，核对客户端版本",
    )
}

fn has_table(db: &Connection, name: &str) -> CoreResult<bool> {
    Ok(db.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?1)",
        [name],
        |r| r.get(0),
    )?)
}

/// Check before WAL activation, seeding, conversion, restore or importing a baseline.
/// user_version is an unrelated header field preserved by the codec exporter.
pub(super) fn version(db: &Connection) -> CoreResult<usize> {
    if !has_table(db, "core_meta")? {
        return Err(inconsistent());
    }
    let raw: Option<String> = db
        .query_row(
            "SELECT value FROM core_meta WHERE key='core_schema_version'",
            [],
            |r| r.get(0),
        )
        .optional()?;
    let raw = raw.ok_or_else(inconsistent)?;
    let v: usize = raw.parse().map_err(|_| inconsistent())?;
    if v == 0 || raw != v.to_string() {
        return Err(inconsistent());
    }
    if v > CURRENT {
        return Err(CoreError::new(
            "DATABASE_TOO_NEW",
            format!(
                "数据库版本 {v} 高于当前客户端支持的版本 {CURRENT}，请升级客户端后再打开或恢复"
            ),
        ));
    }
    let identity: Option<(String, String)> = db
        .query_row(
            "SELECT a.value,b.value FROM core_meta a JOIN core_meta b
         WHERE a.key='device_id' AND b.key='sync_sequence'",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    let (device, sequence) = identity.ok_or_else(inconsistent)?;
    let sequence: i64 = sequence.parse().map_err(|_| inconsistent())?;
    if device.trim().is_empty() || device.len() > 128 || sequence < 0 {
        return Err(inconsistent());
    }
    if v == 1 {
        if has_table(db, "core_migrations")? {
            return Err(inconsistent());
        }
    } else {
        let mut query = db
            .prepare("SELECT version,checksum FROM core_migrations ORDER BY version")
            .map_err(|_| inconsistent())?;
        let mut rows = query.query([])?;
        for (i, step) in STEPS[..v].iter().enumerate() {
            let row = rows.next()?.ok_or_else(inconsistent)?;
            if row.get::<_, i64>(0)? != (i + 1) as i64
                || row.get::<_, String>(1)? != step.checksum()
            {
                return Err(inconsistent());
            }
        }
        if rows.next()?.is_some() {
            return Err(inconsistent());
        }
    }
    if v == CURRENT {
        verify_layout(db)?;
    }
    Ok(v)
}

fn migrate(db: &Connection, from: usize, to: usize) -> CoreResult<()> {
    if from <= 1 {
        db.execute_batch(
            "CREATE TABLE core_migrations(
            version INTEGER PRIMARY KEY,checksum TEXT NOT NULL,applied_at TEXT NOT NULL
        );",
        )?;
        if from == 1 {
            db.execute(
                "INSERT INTO core_migrations VALUES(1,?1,?2)",
                params![STEPS[0].checksum(), now()],
            )?;
        }
    }
    for (index, step) in STEPS.iter().enumerate().take(to).skip(from) {
        let next = index + 1;
        (step.apply)(db, step.sql)?;
        db.execute(
            "INSERT INTO core_migrations VALUES(?1,?2,?3)",
            params![next as i64, step.checksum(), now()],
        )?;
        if db.execute(
            "UPDATE core_meta SET value=?1 WHERE key='core_schema_version'",
            [next.to_string()],
        )? != 1
        {
            return Err(inconsistent());
        }
    }
    Ok(())
}

// SQLite retains the separator before the column list. The old sync service
// wrote "name (...)" while the baseline wrote "name(...)". Leave the column
// list (including literal defaults and CHECK expressions) and indexes intact.
fn layout_sql(sql: &str) -> String {
    let mut sql = sql.replace("\r\n", "\n");
    if sql.starts_with("CREATE TABLE ")
        && let Some(open) = sql.find('(')
    {
        let end = sql[..open].trim_ascii_end().len();
        sql.replace_range(end..open, "");
    }
    sql
}

// Compare the actual Core tables AND indexes with an empty install made from the
// same immutable scripts. Never use schema text from the workspace as executable SQL.
fn layout(db: &Connection) -> CoreResult<Vec<(String, String)>> {
    let mut q = db.prepare(
        "SELECT name,sql FROM sqlite_schema WHERE sql IS NOT NULL AND
         (tbl_name GLOB 'core_*' OR type IN ('trigger','view')) ORDER BY name",
    )?;
    Ok(
        q.query_map([], |r| Ok((r.get(0)?, layout_sql(&r.get::<_, String>(1)?))))?
            .collect::<Result<_, _>>()?,
    )
}

fn verify_layout(db: &Connection) -> CoreResult<()> {
    static EXPECTED: LazyLock<CoreResult<Vec<(String, String)>>> = LazyLock::new(|| {
        let reference = Connection::open_in_memory()?;
        reference.execute_batch("PRAGMA foreign_keys=OFF; PRAGMA trusted_schema=OFF;")?;
        migrate(&reference, 0, CURRENT)?;
        layout(&reference)
    });
    let expected = EXPECTED.as_ref().map_err(Clone::clone)?;
    let actual = layout(db)?;
    if &actual != expected {
        for entry in expected {
            if !actual.contains(entry) {
                log::error!("Missing or inconsistent Core object: {}", entry.0);
            }
        }
        return Err(inconsistent());
    }
    Ok(())
}

pub(super) fn check_integrity(db: &Connection) -> CoreResult<()> {
    if db.prepare("PRAGMA foreign_key_check")?.exists([])? {
        return Err(inconsistent());
    }
    cipher::validate(db)
}

impl Database {
    pub(super) fn initialize_schema(&self, allow_new: bool, staged: bool) -> CoreResult<()> {
        let mut db = self.lock()?;
        db.busy_timeout(std::time::Duration::from_secs(5))?;
        db.execute_batch("PRAGMA trusted_schema=OFF; PRAGMA temp_store=MEMORY;")?;
        let empty = allow_new
            && !db
                .prepare("SELECT 1 FROM sqlite_schema LIMIT 1")?
                .exists([])?;
        let from = if empty { 0 } else { version(&db)? };
        if from == CURRENT {
            return Ok(());
        }
        if db
            .prepare("SELECT 1 FROM sqlite_schema WHERE type IN ('view','trigger') LIMIT 1")?
            .exists([])?
        {
            return Err(inconsistent());
        }
        // No caller can use this connection until configure() re-enables foreign keys.
        // Parent table rebuilds must not cascade into plugin ownership or grants.
        db.execute_batch("PRAGMA foreign_keys=OFF;")?;
        self.migration_transaction(&mut db, !empty && !staged, |tx| {
            migrate(tx, from, CURRENT)?;
            if empty {
                tx.execute("INSERT INTO core_meta VALUES('device_id',?1),('sync_sequence','0')",
                    [Uuid::new_v4().to_string()])?;
                if let Some(vault) = &self.vault {
                    tx.execute("INSERT INTO core_meta VALUES('sync_vault_id',?1)", [&vault.id])?;
                }
                tx.execute("INSERT INTO core_dashboards(id,name,layouts,created_at,updated_at) VALUES('default','主页','{}',?1,?1)", [now()])?;
            }
            version(tx)?;
            super::plugin_migrations::verify_registry(tx)?;
            Ok(())
        })
    }

    // The vault switcher owns a temporary, already keyed database. Keep its
    // rollback journal in DELETE mode until the verified file has been published.
    pub(crate) fn migrate_staged_connection(connection: Connection) -> CoreResult<Connection> {
        let db = Self::unconfigured(connection, None, true);
        db.initialize_schema(false, true)?;
        let connection = db
            .connection
            .into_inner()
            .map_err(|_| super::lock_error())?;
        super::plugin_migrations::verify_registry(&connection)?;
        connection.execute_batch("PRAGMA foreign_keys=ON;")?;
        Ok(connection)
    }

    /// Hold the application's writer mutex across the verified snapshot and BEGIN.
    /// Detect external commits across that gap too. A failed backup never starts DDL.
    pub(super) fn migration_transaction<T>(
        &self,
        db: &mut Connection,
        snapshot: bool,
        body: impl FnOnce(&Connection) -> CoreResult<T>,
    ) -> CoreResult<T> {
        let data_version =
            |c: &Connection| c.pragma_query_value(None, "data_version", |r| r.get::<_, i64>(0));
        let before = data_version(db)?;
        if snapshot {
            let active = db
                .path()
                .filter(|p| !p.is_empty())
                .ok_or_else(super::lock_error)?;
            let path =
                Path::new(active).with_file_name(format!("pre-migration-{}.db", Uuid::new_v4()));
            self.write_snapshot(db, &path).map_err(|err| {
                log::error!("Pre-migration backup failed: {}", err.code);
                CoreError::new(
                    "MIGRATION_BACKUP_FAILED",
                    "无法创建或验证升级前的安全备份，数据库未更改。请检查磁盘空间和文件权限后重试",
                )
            })?;
            log::info!("Pre-migration safety snapshot: {}", path.display());
        }
        let previous: i64 = db.pragma_query_value(None, "synchronous", |r| r.get(0))?;
        db.execute_batch("PRAGMA synchronous=FULL;")?;
        let result = (|| {
            let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            if before != data_version(&tx)? {
                return Err(CoreError::new(
                    "DATABASE_CHANGED",
                    "备份期间数据库发生变化，请重试升级",
                ));
            }
            let result = body(&tx)?;
            check_integrity(&tx)?;
            tx.commit()?;
            Ok(result)
        })();
        // A failure to relax durability after COMMIT must never roll back the package files.
        if let Err(err) = db.pragma_update(None, "synchronous", previous) {
            log::warn!("Keeping FULL durability after migration: {err}");
        }
        result
    }
}
