//! Local and primary-source backups, listing and guarded restore.
use super::super::{
    BackupRecord, CoreError, CoreResult, RestoreRequest, SnapshotKind, SyncConfig, SyncCore,
    backup, backup_file_name, backup_prefix, busy, encryption, poisoned,
};
use crate::{
    core::database::{DATABASE_DIRECTORY, cipher},
    storage::{metadata, write_json_atomic},
};
use rusqlite::OptionalExtension;
use std::{
    fs,
    path::{Path, PathBuf},
};
use zeroize::Zeroizing;

fn snapshot_kind(id: &str) -> Option<SnapshotKind> {
    let (kind, suffix) = if let Some(suffix) = id.strip_prefix("pre-migration-") {
        (SnapshotKind::Migration, suffix)
    } else {
        (SnapshotKind::Restore, id.strip_prefix("pre-restore-")?)
    };
    let uuid = uuid::Uuid::parse_str(suffix).ok()?;
    (uuid.get_version_num() == 4 && uuid.to_string() == suffix).then_some(kind)
}

impl SyncCore {
    pub async fn backup_now(&self) -> CoreResult<BackupRecord> {
        let _guard = self.operation_gate.try_lock().map_err(|_| busy())?;
        let config = self.current_config()?;
        self.backup_to(&config, true, config.primary.available())
            .await
    }

    pub(in crate::core::sync_core) async fn backup_to(
        &self,
        config: &SyncConfig,
        local: bool,
        cloud: bool,
    ) -> CoreResult<BackupRecord> {
        let local_result = local.then(|| self.save_local_backup());
        if let Some(result) = &local_result {
            self.runtime
                .lock()
                .map_err(|_| poisoned())?
                .local_backup
                .finish(result);
        }
        let cloud_result = if cloud {
            let local_record = local_result
                .as_ref()
                .and_then(|result| result.as_ref().ok());
            let result = self.save_cloud_backup(config, local_record).await;
            self.runtime
                .lock()
                .map_err(|_| poisoned())?
                .cloud_backup
                .finish(&result);
            Some(result)
        } else {
            None
        };
        match (local_result.transpose()?, cloud_result.transpose()?) {
            (Some(mut local), Some(cloud)) => {
                local.remote_key = cloud.remote_key;
                Ok(local)
            }
            (Some(record), None) | (None, Some(record)) => Ok(record),
            (None, None) => unreachable!("a backup destination is required"),
        }
    }

    fn save_local_backup(&self) -> CoreResult<BackupRecord> {
        let record = backup::create(
            &self.db,
            &self.data_dir,
            backup::Destination::Directory(&self.data_dir.join("backups")),
        )?;
        self.record_backup(&record)?;
        self.set_meta("last_backup_at", &record.created_at)?;
        Ok(record)
    }

    async fn save_cloud_backup(
        &self,
        config: &SyncConfig,
        local_record: Option<&BackupRecord>,
    ) -> CoreResult<BackupRecord> {
        let key = self.vault_key(&config.vault_id)?;
        let provider = self.primary_provider(config).await?;
        self.verify_remote_key(provider.as_ref(), config, &key)
            .await?;
        let temporary;
        let mut record = match local_record {
            Some(record) => record.clone(),
            None => {
                temporary = tempfile::tempdir_in(self.data_dir.join("sync"))?;
                backup::create(
                    &self.db,
                    &self.data_dir,
                    backup::Destination::Directory(temporary.path()),
                )?
            }
        };
        let path = PathBuf::from(&record.path);
        let stem = path
            .file_stem()
            .and_then(|value| value.to_str())
            .expect("managed backup file stem");
        let prefix = backup_prefix(config);
        let remote_key = format!("{prefix}{stem}.islune-backup");
        let metadata_key = format!("{prefix}{stem}.metadata.enc");
        provider.put_file(&remote_key, &path).await?;
        record.path.clear();
        record.remote_key = Some(remote_key);
        provider
            .put(
                &metadata_key,
                encryption::seal(&key, &serde_json::to_vec(&record)?, metadata_key.as_bytes())?,
            )
            .await?;
        self.set_meta("last_cloud_backup_at", &record.created_at)?;
        Ok(record)
    }

    pub fn export_backup(&self, destination: String) -> CoreResult<BackupRecord> {
        let _guard = self.operation_gate.try_lock().map_err(|_| busy())?;
        backup::create(
            &self.db,
            &self.data_dir,
            backup::Destination::File(Path::new(&destination)),
        )
    }

    pub fn list_backups(&self) -> CoreResult<Vec<BackupRecord>> {
        let directory = self.data_dir.join("backups");
        let mut records = self.read_backup_records()?;
        records.retain(|record| is_managed_backup(record, &directory));
        let directory = self.data_dir.join(DATABASE_DIRECTORY);
        if metadata(&directory)?.is_some_and(|m| m.is_dir()) {
            for entry in fs::read_dir(&directory)? {
                let path = entry?.path();
                if let Ok(Some(record)) = self.safety_snapshot(&path) {
                    records.push(record);
                }
            }
        }
        records.sort_by(|a, b| b.created_at.cmp(&a.created_at));
        Ok(records)
    }

    /// The caller supplies an opaque snapshot ID, never an arbitrary path or
    /// a backup catalog entry. Serialize with restore, migration and cleanup.
    pub fn delete_local_snapshot(&self, id: &str) -> CoreResult<()> {
        let missing =
            || CoreError::new("SNAPSHOT_UNAVAILABLE", "本机快照不存在或与当前工作区不匹配");
        snapshot_kind(id).ok_or_else(missing)?;
        let _operation = self.operation_gate.try_lock().map_err(|_| busy())?;
        let _connection = self.db.lock()?;
        let path = self
            .data_dir
            .join(DATABASE_DIRECTORY)
            .join(format!("{id}.db"));
        self.safety_snapshot(&path)?.ok_or_else(missing)?;
        fs::remove_file(path)?;
        Ok(())
    }

    // A database-only safety snapshot reuses the live vault's attachments.
    // Keep it local and separate from scheduled full archives and cloud uploads.
    fn safety_snapshot(&self, path: &Path) -> CoreResult<Option<BackupRecord>> {
        let Some(vault) = self.db.vault.as_ref() else {
            return Ok(None);
        };
        let directory = self.data_dir.join(DATABASE_DIRECTORY);
        let Some(id) = path.file_stem().and_then(|s| s.to_str()) else {
            return Ok(None);
        };
        let Some(kind) = snapshot_kind(id) else {
            return Ok(None);
        };
        if path.parent() != Some(&directory)
            || path.extension().is_none_or(|s| s != "db")
            || !metadata(&directory)?.is_some_and(|m| m.is_dir())
        {
            return Ok(None);
        }
        let Some(file) = metadata(path)?.filter(|m| m.is_file()) else {
            return Ok(None);
        };
        let reader = cipher::open_local(
            path,
            rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
            vault,
            true,
        )?;
        drop(reader);
        Ok(Some(BackupRecord {
            snapshot_kind: Some(kind),
            id: id.to_owned(),
            path: path.to_string_lossy().into_owned(),
            size: file.len(),
            created_at: chrono::DateTime::<chrono::Utc>::from(file.modified()?).to_rfc3339(),
            vault_id: vault.id.clone(),
            remote_key: None,
        }))
    }

    fn read_backup_records(&self) -> CoreResult<Vec<BackupRecord>> {
        let mut records = Vec::new();
        for entry in fs::read_dir(self.data_dir.join("backups/records"))? {
            let path = entry?.path();
            if path.extension().and_then(|s| s.to_str()) != Some("json") {
                continue;
            }
            if let Ok(record) = serde_json::from_slice::<BackupRecord>(&fs::read(path)?) {
                records.push(record);
            }
        }
        Ok(records)
    }

    pub(in crate::core::sync_core) fn reconcile_last_backup_at(&self) -> CoreResult<()> {
        let connection = self.db.lock()?;
        let last_backup_at: Option<String> = connection
            .query_row(
                "SELECT value FROM core_meta WHERE key='last_backup_at'",
                [],
                |row| row.get(0),
            )
            .optional()?;
        let Some(last_backup_at) = last_backup_at else {
            return Ok(());
        };
        let directory = self.data_dir.join("backups");
        let records = self.read_backup_records()?;
        if records.iter().any(|record| {
            record.created_at == last_backup_at && !is_managed_backup(record, &directory)
        }) {
            let previous = records
                .iter()
                .filter(|record| {
                    record.created_at <= last_backup_at && is_managed_backup(record, &directory)
                })
                .map(|record| &record.created_at)
                .max();
            if let Some(previous) = previous {
                connection.execute(
                    "UPDATE core_meta SET value=?1 WHERE key='last_backup_at'",
                    [previous],
                )?;
            } else {
                connection.execute("DELETE FROM core_meta WHERE key='last_backup_at'", [])?;
            }
        }
        Ok(())
    }

    pub async fn list_remote_backups(&self) -> CoreResult<Vec<BackupRecord>> {
        let _guard = self.operation_gate.try_lock().map_err(|_| busy())?;
        let config = self.current_config()?;
        let key = self.vault_key(&config.vault_id)?;
        let provider = self.primary_provider(&config).await?;
        let prefix = backup_prefix(&config);
        let objects = provider.list(&prefix).await?;
        let mut backups = Vec::new();
        for object in objects
            .into_iter()
            .filter(|name| name.ends_with(".metadata.enc"))
        {
            let encrypted = provider.get(&object, 64 * 1024).await?;
            let mut record: BackupRecord =
                serde_json::from_slice(&encryption::open(&key, &encrypted, object.as_bytes())?)?;
            if record.vault_id != config.vault_id {
                return Err(encryption::authentication_error());
            }
            let remote_key = record
                .remote_key
                .as_deref()
                .filter(|key| key.starts_with(&prefix))
                .ok_or_else(encryption::authentication_error)?;
            record.path = config.primary.backup_path(remote_key);
            backups.push(record);
        }
        backups.sort_by(|a, b| b.created_at.cmp(&a.created_at));
        Ok(backups)
    }

    pub async fn restore_backup(&self, request: RestoreRequest) -> CoreResult<BackupRecord> {
        self.restore_backup_with_progress(request, None, &|_, _| {})
            .await
            .map_err(|error| {
                if error.code == "BACKUP_KEY_REQUIRED" {
                    encryption::authentication_error()
                } else {
                    error
                }
            })
    }

    pub(crate) async fn restore_backup_with_progress(
        &self,
        request: RestoreRequest,
        recovery_key: Option<Zeroizing<String>>,
        report: &impl Fn(&'static str, u8),
    ) -> CoreResult<BackupRecord> {
        let _guard = self.operation_gate.try_lock().map_err(|_| busy())?;
        self.set_phase("restoring", None)?;
        let result = async {
            let config = self.current_config()?;
            let vault = self
                .db
                .vault
                .as_deref()
                .ok_or_else(encryption::authentication_error)?;
            let remote_temporary = tempfile::NamedTempFile::new()?;
            let source = if let Some(remote_key) = config.primary.backup_key(&request.path)? {
                report("正在下载备份", 0);
                if !remote_key.starts_with(&backup_prefix(&config)) {
                    return Err(CoreError::new(
                        "INVALID_BACKUP",
                        "远端备份路径与当前数据库不匹配",
                    ));
                }
                self.primary_provider(&config)
                    .await?
                    .get_file(remote_key, remote_temporary.path())
                    .await?;
                remote_temporary.path().to_path_buf()
            } else {
                PathBuf::from(&request.path)
            };
            if self.safety_snapshot(&source)?.is_some() {
                report("正在为当前数据创建安全备份", 70);
                let safety = self.save_local_backup()?;
                report("正在校验并恢复本机快照", 80);
                self.db
                    .restore_with_safety(&source, Some(&safety.created_at), None, || Ok(()))?;
                report("恢复完成", 100);
                return Ok(safety);
            }
            let key_invalid =
                || CoreError::new("BACKUP_KEY_INVALID", "根秘钥与此备份不匹配，请重新输入");
            let material = recovery_key
                .as_ref()
                .map(|input| encryption::import_backup_key(input).map_err(|_| key_invalid()))
                .transpose()?;
            let (expected_vault, key) = match &material {
                Some((id, key)) => (id.as_deref(), key),
                None => (Some(vault.id.as_str()), &vault.root),
            };
            let mut prepared =
                backup::prepare_restore_with_key(&source, key, expected_vault, report).map_err(
                    |error| {
                        if material.is_some() && error.code == "BACKUP_KEY_REQUIRED" {
                            key_invalid()
                        } else {
                            error
                        }
                    },
                )?;
            let local_snapshot = prepared.stage_for_vault(vault, report)?;
            let paused = local_snapshot.as_ref().map(|_| SyncConfig {
                enabled: false,
                local_backup_enabled: false,
                cloud_backup_enabled: false,
                ..config
            });
            let preferences = paused.as_ref().map(serde_json::to_value).transpose()?;
            report("正在为当前数据创建安全备份", 70);
            let safety = self.save_local_backup()?;
            let snapshot = local_snapshot.unwrap_or_else(|| prepared.database_path.clone());
            report("正在校验并升级备份中的数据库", 78);
            {
                let mut active_config = self.config.lock().map_err(|_| poisoned())?;
                self.db.restore_with_safety(
                    &snapshot,
                    Some(&safety.created_at),
                    preferences.as_ref(),
                    || {
                        backup::restore_attachments(
                            &mut prepared,
                            &self.data_dir,
                            &self.db,
                            report,
                        )?;
                        report("正在恢复本地数据库", 95);
                        Ok(())
                    },
                )?;
                if let Some(config) = paused {
                    *active_config = config;
                }
            }
            report("恢复完成", 100);
            Ok(safety)
        }
        .await;
        if result.as_ref().is_err_and(|error| {
            matches!(
                error.code.as_str(),
                "BACKUP_KEY_REQUIRED" | "BACKUP_KEY_INVALID"
            )
        }) {
            self.set_phase("idle", None)?;
        } else {
            self.finish(&result)?;
        }
        result
    }

    pub(in crate::core::sync_core) fn record_backup(
        &self,
        record: &BackupRecord,
    ) -> CoreResult<()> {
        write_json_atomic(
            &self
                .data_dir
                .join("backups/records")
                .join(format!("{}.json", record.id)),
            record,
        )
    }
}

fn is_managed_backup(record: &BackupRecord, directory: &Path) -> bool {
    // Older managed archives used an independent UUID as their filename.
    let path = Path::new(&record.path);
    if record.remote_key.is_some() {
        return true;
    }
    if path.parent() != Some(directory)
        || path
            .extension()
            .is_none_or(|extension| extension != "islune-backup")
    {
        return false;
    }
    if path
        .file_stem()
        .and_then(|stem| stem.to_str())
        .is_some_and(|stem| {
            uuid::Uuid::parse_str(stem)
                .is_ok_and(|id| id.get_version_num() == 4 && id.to_string() == stem)
        })
    {
        return true;
    }
    let (Ok(id), Ok(time)) = (
        uuid::Uuid::parse_str(&record.id),
        chrono::DateTime::parse_from_rfc3339(&record.created_at),
    ) else {
        return false;
    };
    path.file_name()
        .is_some_and(|name| name == backup_file_name(id, time.to_utc()).as_str())
}
