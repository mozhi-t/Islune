//! Consistent snapshots and staged restore share the same codec and validation path.
use super::{Database, cipher, now, settings};
use crate::core::error::{CoreError, CoreResult};
use rusqlite::{
    Connection, OpenFlags, OptionalExtension, TransactionBehavior, backup::Backup, params,
};
use serde_json::{Value, json};
use std::{path::Path, time::Duration};
use uuid::Uuid;

impl Database {
    pub fn create_backup(&self, path: &Path) -> CoreResult<()> {
        if let Some(parent) = path
            .parent()
            .filter(|parent| !parent.as_os_str().is_empty())
        {
            std::fs::create_dir_all(parent)?;
        }
        let connection = self.lock()?;
        if connection
            .path()
            .is_some_and(|source| same_file(Path::new(source), path))
        {
            return Err(CoreError::new(
                "INVALID_ARGUMENT",
                "备份位置不能是当前数据库",
            ));
        }
        if let Some(vault) = self.vault.as_ref().filter(|_| self.encrypted) {
            let source = connection
                .path()
                .filter(|name| !name.is_empty())
                .ok_or_else(|| CoreError::new("DATABASE_UNAVAILABLE", "无法定位数据库"))?
                .to_owned();
            drop(connection);
            let reader =
                cipher::open_keyed(Path::new(&source), OpenFlags::SQLITE_OPEN_READ_ONLY, vault)?;
            reader.busy_timeout(Duration::from_secs(5))?;
            reader.execute_batch("BEGIN; SELECT count(*) FROM sqlite_schema;")?;
            return self.write_snapshot(&reader, path);
        }
        self.write_snapshot(&connection, path)
    }

    pub(super) fn write_snapshot(&self, source: &Connection, path: &Path) -> CoreResult<()> {
        self.write_snapshot_from(source, path, self.encrypted)
    }

    fn write_snapshot_from(
        &self,
        source: &Connection,
        path: &Path,
        source_encrypted: bool,
    ) -> CoreResult<()> {
        let parent = path
            .parent()
            .filter(|path| !path.as_os_str().is_empty())
            .unwrap_or(Path::new("."));
        let temporary = tempfile::NamedTempFile::new_in(parent)?;
        if let Some(vault) = self.vault.as_ref().filter(|_| !source_encrypted) {
            cipher::export_to(source, temporary.path(), Some(vault), |_| {})?;
        } else {
            let mut target = match &self.vault {
                Some(vault) => {
                    cipher::open_keyed(temporary.path(), OpenFlags::SQLITE_OPEN_READ_WRITE, vault)?
                }
                None => Connection::open(temporary.path())?,
            };
            target.execute_batch("PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL;")?;
            {
                let backup = Backup::new(source, &mut target)?;
                backup.run_to_completion(128, Duration::from_millis(2), None)?;
            }
            // sqlite3_backup copies the source header, including WAL mode. Keep
            // snapshots self-contained even when later opened read-only.
            target.execute_batch("PRAGMA journal_mode=DELETE;")?;
            target.close().map_err(|(_, error)| error)?;
        }
        if let Some(vault) = &self.vault {
            let reopened =
                cipher::open_keyed(temporary.path(), OpenFlags::SQLITE_OPEN_READ_ONLY, vault)?;
            cipher::check_vault(&reopened, vault)?;
            cipher::validate_encrypted(&reopened)?;
        } else {
            cipher::validate(&Connection::open_with_flags(
                temporary.path(),
                OpenFlags::SQLITE_OPEN_READ_ONLY,
            )?)?;
        }
        temporary.as_file().sync_all()?;
        cipher::publish(temporary, path, false)?;
        Ok(())
    }

    #[cfg(test)]
    pub fn restore_from_backup(&self, path: &Path) -> CoreResult<()> {
        self.restore_with_safety(path, None, None, || Ok(()))
    }

    pub(crate) fn restore_with_safety(
        &self,
        path: &Path,
        safety_created_at: Option<&str>,
        preferences_override: Option<&Value>,
        publish_attachments: impl FnOnce() -> CoreResult<()>,
    ) -> CoreResult<()> {
        let source = match &self.vault {
            Some(vault) => cipher::open_keyed(path, OpenFlags::SQLITE_OPEN_READ_ONLY, vault)?,
            None => Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?,
        };
        Self::validate_restore_source(&source)?;
        let packages = Self::local_packages(&*self.lock()?)?;
        if let Some(vault) = &self.vault {
            cipher::check_vault(&source, vault)?;
        }
        let directory = tempfile::tempdir_in(path.parent().unwrap_or(Path::new(".")))?;
        let staged_path = directory.path().join("restore.db");
        self.write_snapshot_from(&source, &staged_path, true)?;
        let staged = Self::open_staged(&staged_path, self.vault.clone())?;
        let _engines = super::procedures::Pool::for_restore(self, &staged)?;
        // A package migration can create ordinary business records. Assign a
        // fresh stream first so they cannot reuse the source device's sequence.
        Self::reset_restore_state(&mut *staged.lock()?, safety_created_at)?;
        staged.restore_local_packages(&packages)?;
        super::migrations::check_integrity(&*staged.lock()?)?;
        super::plugin_migrations::verify_registry(&*staged.lock()?)?;
        // Attachment readers and writers acquire this mutex before the DB lock.
        let _publication = self.lock_attachments()?;
        let mut connection = self.lock()?;
        if connection
            .path()
            .is_some_and(|active| same_file(Path::new(active), path))
        {
            return Err(CoreError::new(
                "INVALID_ARGUMENT",
                "恢复来源不能是当前数据库",
            ));
        }
        if Self::local_packages(&connection)? != packages {
            return Err(CoreError::new(
                "PLUGIN_CHANGED",
                "恢复期间本机插件发生变化，请重试",
            ));
        }
        // Include writes committed between packaging the archive and replacing the live data.
        if let Some(active) = connection.path().filter(|path| !path.is_empty()) {
            let safety_path =
                Path::new(active).with_file_name(format!("pre-restore-{}.db", Uuid::new_v4()));
            self.write_snapshot(&connection, &safety_path)?;
            log::info!("Pre-restore safety snapshot: {}", safety_path.display());
        }
        let sync_preferences = match preferences_override {
            Some(value) => value.clone(),
            None => settings::read_app(&connection, "sync.preferences")?,
        };
        // A backup must not opt this installation into development signing or previews.
        let developer_mode = settings::read_app(&connection, settings::DEVELOPER_MODE)? == true;
        let preview = settings::read_app(&connection, settings::DEVELOPER_PREVIEW)? == true;
        let restore_local_settings = |target: &Connection| -> CoreResult<()> {
            let time = now();
            settings::write_app(target, "sync.preferences", &sync_preferences, &time)?;
            settings::write_app(
                target,
                settings::DEVELOPER_MODE,
                &json!(developer_mode),
                &time,
            )?;
            settings::write_app(target, settings::DEVELOPER_PREVIEW, &json!(preview), &time)
        };
        {
            let mut staged = staged.lock()?;
            {
                let tx = staged.transaction_with_behavior(TransactionBehavior::Immediate)?;
                restore_local_settings(&tx)?;
                let privacy_password: Option<String> = connection
                    .query_row(
                        "SELECT value FROM core_meta WHERE key=?1",
                        [super::PRIVACY_PASSWORD_KEY],
                        |row| row.get(0),
                    )
                    .optional()?;
                tx.execute(
                    "DELETE FROM core_meta WHERE key=?1",
                    [super::PRIVACY_PASSWORD_KEY],
                )?;
                if let Some(value) = privacy_password {
                    tx.execute(
                        "INSERT INTO core_meta(key,value) VALUES(?1,?2)",
                        params![super::PRIVACY_PASSWORD_KEY, value],
                    )?;
                }
                tx.commit()?;
            }
            let temporary = if self.vault.is_some() && !self.encrypted {
                let path = directory.path().join("restore-plain.db");
                std::fs::File::create(&path)?;
                cipher::export_to(&staged, &path, None, |_| {})?;
                let plain = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
                cipher::validate(&plain)?;
                Some(plain)
            } else {
                None
            };
            // All version, package, local setting and codec checks have passed.
            // The publisher never replaces a different file at the same path.
            publish_attachments()?;
            connection.execute_batch("PRAGMA synchronous=FULL;")?;
            let backup = Backup::new(temporary.as_ref().unwrap_or(&staged), &mut connection)?;
            backup.run_to_completion(128, Duration::from_millis(2), None)?;
        }
        Self::configure(&connection, self.encrypted)?;
        Ok(())
    }

    pub(crate) fn validate_restore_source(source: &Connection) -> CoreResult<()> {
        source.execute_batch("PRAGMA trusted_schema=OFF; PRAGMA temp_store=MEMORY;")?;
        super::migrations::version(source)?;
        super::migrations::check_integrity(source)?;
        let unsafe_objects: i64 = source.query_row(
            "SELECT count(*) FROM sqlite_schema WHERE type IN ('trigger','view')",
            [],
            |row| row.get(0),
        )?;
        if unsafe_objects > 0 {
            return Err(CoreError::new(
                "INVALID_BACKUP",
                "备份包含未经允许的数据库对象",
            ));
        }
        super::plugin_migrations::verify_registry(source)
    }

    fn reset_restore_state(
        connection: &mut Connection,
        safety_created_at: Option<&str>,
    ) -> CoreResult<()> {
        let transaction = connection.transaction()?;
        transaction.execute("INSERT INTO core_meta(key,value) VALUES('device_id',?1) ON CONFLICT(key) DO UPDATE SET value=excluded.value",[Uuid::new_v4().to_string()])?;
        transaction.execute("INSERT INTO core_meta(key,value) VALUES('sync_sequence','0') ON CONFLICT(key) DO UPDATE SET value='0'",[])?;
        // Keep the snapshot's unuploaded operations with their original identity.
        // Later writes use the fresh identity, while these fill missing ancestors.
        Self::reset_sync_remote_state(&transaction)?;
        // Backup contents never grant a different device permission to publish files.
        transaction.execute("DELETE FROM core_plugin_data", [])?;
        if let Some(created_at) = safety_created_at {
            transaction.execute("INSERT INTO core_meta(key,value) VALUES('last_backup_at',?1) ON CONFLICT(key) DO UPDATE SET value=excluded.value", [created_at])?;
        }
        transaction.commit()?;
        Ok(())
    }

    pub(crate) fn reset_restored_workspace(&self) -> CoreResult<()> {
        self.restore_local_packages(&[])?;
        let mut connection = self.lock()?;
        Self::reset_restore_state(&mut connection, None)?;
        connection.execute(
            "DELETE FROM core_meta WHERE key=?1",
            [super::PRIVACY_PASSWORD_KEY],
        )?;
        Ok(())
    }
}

fn same_file(first: &Path, second: &Path) -> bool {
    match (first.canonicalize(), second.canonicalize()) {
        (Ok(first), Ok(second)) => first == second,
        _ => first == second,
    }
}
