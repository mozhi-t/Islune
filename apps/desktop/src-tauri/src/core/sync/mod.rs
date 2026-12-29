mod attachments;
mod backup;
#[cfg(not(target_os = "android"))]
mod bootstrap;
pub(crate) mod credentials;
pub(crate) mod encryption;
mod engine;
mod maintenance;
mod plugin_data;
pub(crate) use maintenance::remove_deleted_attachment_file;
mod provider;
mod recovery;
#[cfg(test)]
mod tests;
pub mod types;
#[cfg(not(target_os = "android"))]
pub(crate) mod verification;

use super::{
    database::Database,
    error::{CoreError, CoreResult},
};
pub(crate) use backup::{backup_file_name, prepare_restore, restore_new_workspace};
use credentials::SecretStore;
#[cfg(not(target_os = "android"))]
use credentials::SystemSecretStore;
#[cfg(not(target_os = "android"))]
pub use maintenance::AttachmentCleanupReport;
#[cfg(not(target_os = "android"))]
pub(crate) use recovery::load_recovery_envelope;
use rusqlite::{OptionalExtension, params};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};
pub use types::*;
use zeroize::Zeroizing;

#[derive(Default)]
struct RuntimeState {
    phase: String,
    #[cfg(not(target_os = "android"))]
    snapshot_check_after: Option<std::time::Instant>,
    sync: OperationState,
    local_backup: OperationState,
    cloud_backup: OperationState,
}

#[derive(Default)]
struct OperationState {
    error: Option<CoreError>,
    failed_attempts: u32,
    retry_after: Option<std::time::Instant>,
}

impl OperationState {
    fn ready(&self) -> bool {
        self.retry_after
            .is_none_or(|at| at <= std::time::Instant::now())
    }

    fn finish<T>(&mut self, result: &CoreResult<T>) {
        self.error = result.as_ref().err().cloned();
        if result.is_ok() {
            self.failed_attempts = 0;
            self.retry_after = None;
        } else {
            self.failed_attempts = self.failed_attempts.saturating_add(1);
            let seconds = (30u64 << self.failed_attempts.saturating_sub(1).min(6)).min(1800);
            self.retry_after =
                Some(std::time::Instant::now() + std::time::Duration::from_secs(seconds));
        }
    }
}

pub struct SyncService {
    data_dir: PathBuf,
    db: Arc<Database>,
    config: Mutex<SyncConfig>,
    runtime: Mutex<RuntimeState>,
    secrets: Arc<dyn SecretStore>,
    operation_gate: tokio::sync::Mutex<()>,
    key_gate: Mutex<()>,
}

impl SyncService {
    #[cfg(not(target_os = "android"))]
    pub fn new(data_dir: PathBuf, db: Arc<Database>) -> CoreResult<Self> {
        Self::with_secrets(data_dir, db, Arc::new(SystemSecretStore))
    }

    pub(crate) fn with_secrets(
        data_dir: PathBuf,
        db: Arc<Database>,
        secrets: Arc<dyn SecretStore>,
    ) -> CoreResult<Self> {
        fs::create_dir_all(data_dir.join("sync"))?;
        fs::create_dir_all(data_dir.join("backups/records"))?;
        fs::create_dir_all(data_dir.join("attachments"))?;
        let config_path = data_dir.join("sync/config.json");
        let persisted_vault: Option<String> = db
            .connection
            .lock()
            .map_err(|_| poisoned())?
            .query_row(
                "SELECT value FROM core_meta WHERE key='sync_vault_id'",
                [],
                |row| row.get(0),
            )
            .optional()?;
        let bound = db.vault.as_ref().map(|key| key.id.as_str());
        let mut has_valid_config = false;
        let mut fallback = SyncConfig::default();
        if let Some(vault) = persisted_vault
            .as_ref()
            .filter(|value| uuid::Uuid::parse_str(value).is_ok())
        {
            fallback.vault_id = vault.clone();
        }
        if let Some(id) = bound {
            fallback.vault_id = id.into();
        }
        let mut config_error = None;
        let stored = db.get_setting("sync.preferences")?;
        let config = if !stored.is_null() {
            match decode_sync_config(stored).ok().filter(|(config, _)| {
                validate_config(config).is_ok() && bound.is_none_or(|id| id == config.vault_id)
            }) {
                Some((config, migrated)) => {
                    has_valid_config = !migrated;
                    config
                }
                None => {
                    config_error = Some("同步配置损坏，已停用云同步；本地数据可继续使用".into());
                    fallback
                }
            }
        } else if config_path.exists() {
            match fs::read(&config_path)
                .ok()
                .and_then(|bytes| serde_json::from_slice(&bytes).ok())
                .and_then(|value| decode_sync_config(value).ok())
                .filter(|(config, _)| {
                    validate_config(config).is_ok() && bound.is_none_or(|id| id == config.vault_id)
                }) {
                Some((config, _)) => config,
                None => {
                    fs::rename(
                        &config_path,
                        data_dir
                            .join("sync")
                            .join(format!("config-corrupt-{}.json", uuid::Uuid::new_v4())),
                    )?;
                    config_error = Some(
                        "同步配置损坏，已安全停用云同步并保留原配置；本地数据可继续使用".to_owned(),
                    );
                    fallback
                }
            }
        } else {
            fallback
        };
        let service = Self {
            data_dir,
            db,
            config: Mutex::new(config),
            runtime: Mutex::new(RuntimeState {
                phase: if config_error.is_some() {
                    "error"
                } else {
                    "idle"
                }
                .into(),
                sync: OperationState {
                    error: config_error
                        .map(|message| CoreError::new("INVALID_SYNC_CONFIG", message)),
                    ..OperationState::default()
                },
                ..RuntimeState::default()
            }),
            secrets,
            operation_gate: tokio::sync::Mutex::new(()),
            key_gate: Mutex::new(()),
        };
        let config = service.current_config()?;
        if !has_valid_config {
            service.persist_config(&config)?;
        }
        if config_path.is_file() {
            // The database commit makes the previous file obsolete.
            let _ = fs::remove_file(config_path);
        }
        if persisted_vault.as_deref() != Some(&config.vault_id) {
            service.set_meta("sync_vault_id", &config.vault_id)?;
        }
        if let Err(error) = service.reconcile_last_backup_at() {
            log::warn!("Could not reconcile the previous backup timestamp: {error}");
        }
        Ok(service)
    }

    pub fn status(&self) -> CoreResult<SyncStatus> {
        let config = self.current_config()?;
        let runtime = self.runtime.lock().map_err(|_| poisoned())?;
        let connection = self.db.connection.lock().map_err(|_| poisoned())?;
        let device_id: String = connection.query_row(
            "SELECT value FROM core_meta WHERE key='device_id'",
            [],
            |row| row.get(0),
        )?;
        let pending: i64 = connection.query_row(
            "SELECT count(*) FROM core_sync_changes WHERE synced_at IS NULL",
            [],
            |row| row.get(0),
        )?;
        let conflicts: i64 = connection.query_row(
            "SELECT count(*) FROM core_sync_conflicts WHERE resolved_at IS NULL",
            [],
            |row| row.get(0),
        )?;
        let deferred: i64 =
            connection.query_row("SELECT count(*) FROM core_sync_inbox", [], |row| row.get(0))?;
        let last_sync_at = connection
            .query_row(
                "SELECT value FROM core_meta WHERE key='last_sync_at'",
                [],
                |row| row.get(0),
            )
            .optional()?;
        let last_sync_issues = connection
            .query_row(
                "SELECT value FROM core_meta WHERE key='last_sync_issues'",
                [],
                |row| row.get::<_, String>(0),
            )
            .optional()?
            .map(|value| serde_json::from_str(&value))
            .transpose()?;
        let last_backup_at = connection
            .query_row(
                "SELECT value FROM core_meta WHERE key='last_backup_at'",
                [],
                |row| row.get(0),
            )
            .optional()?;
        let last_cloud_backup_at = connection
            .query_row(
                "SELECT value FROM core_meta WHERE key='last_cloud_backup_at'",
                [],
                |row| row.get(0),
            )
            .optional()?;
        Ok(SyncStatus {
            configured: !config.bucket.is_empty(),
            storage_source_health: [&runtime.sync, &runtime.cloud_backup]
                .into_iter()
                .find_map(storage_source_operation_error)
                .map_or_else(
                    || config.storage_source_verification.clone(),
                    storage_source_failure,
                ),
            config,
            device_id,
            phase: runtime.phase.clone(),
            pending_changes: pending as usize,
            conflicts: conflicts as usize,
            deferred_changes: deferred as usize,
            last_sync_at,
            last_sync_issues,
            last_backup_at,
            last_cloud_backup_at,
            local_backup_error: runtime
                .local_backup
                .error
                .as_ref()
                .map(|error| error.message.clone()),
            cloud_backup_error: runtime
                .cloud_backup
                .error
                .as_ref()
                .map(|error| error.message.clone()),
            error: runtime
                .sync
                .error
                .as_ref()
                .map(|error| error.message.clone()),
        })
    }

    pub fn configure(&self, request: ConfigureSync) -> CoreResult<SyncStatus> {
        self.configure_settings(request, false)
    }

    pub(crate) fn configure_settings(
        &self,
        request: ConfigureSync,
        preserve_backup_settings: bool,
    ) -> CoreResult<SyncStatus> {
        let _guard = self.operation_gate.try_lock().map_err(|_| busy())?;
        self.save_configuration(request, preserve_backup_settings)?;
        self.status()
    }

    pub(crate) fn configure_storage_source(
        &self,
        mut request: ConfigureSync,
        preserve_backup_settings: bool,
    ) -> CoreResult<SyncStatus> {
        let _guard = self.operation_gate.try_lock().map_err(|_| busy())?;
        let previous = self.current_config()?;
        request.config.prefix = if !previous.bucket.is_empty()
            && previous.bucket == request.config.bucket
            && previous.endpoint == request.config.endpoint
        {
            previous.prefix
        } else {
            types::DEFAULT_STORAGE_PREFIX.into()
        };
        self.save_configuration(request, preserve_backup_settings)?;
        self.status()
    }

    pub(crate) fn delete_storage_source(&self) -> CoreResult<SyncStatus> {
        let _guard = self.operation_gate.try_lock().map_err(|_| busy())?;
        let config = self.current_config()?;
        if config.bucket.is_empty() {
            return self.status();
        }
        #[cfg(not(target_os = "android"))]
        self.require_no_storage_merge()?;
        let credentials = format!("s3-credentials:{}", config.vault_id);
        let saved_secret = self.secrets.get(&credentials)?.map(Zeroizing::new);
        self.secrets.remove(&credentials)?;
        let defaults = SyncConfig::default();
        let cleared = SyncConfig {
            endpoint: defaults.endpoint,
            region: defaults.region,
            bucket: defaults.bucket,
            prefix: defaults.prefix,
            path_style: defaults.path_style,
            storage_source_name: defaults.storage_source_name,
            storage_source_enabled: false,
            storage_source_verification: StorageSourceHealth::Unverified,
            enabled: false,
            ..config
        };
        if let Err(error) = self.save_configuration(
            ConfigureSync {
                config: cleared,
                access_key: None,
                secret_key: None,
            },
            true,
        ) {
            if let Some(secret) = saved_secret {
                self.secrets.set(&credentials, &secret)?;
            }
            return Err(error);
        }
        self.status()
    }

    #[cfg(test)]
    pub(crate) async fn configure_and_verify(
        &self,
        request: ConfigureSync,
        preserve_backup_settings: bool,
    ) -> CoreResult<SyncStatus> {
        let _guard = self.operation_gate.try_lock().map_err(|_| busy())?;
        self.save_configuration(request, preserve_backup_settings)?;
        let _verification = self.verify_saved_connection().await?;
        self.status()
    }

    fn save_configuration(
        &self,
        mut request: ConfigureSync,
        preserve_backup_settings: bool,
    ) -> CoreResult<()> {
        let old = self.current_config()?;
        if preserve_backup_settings {
            request.config.local_backup_enabled = old.local_backup_enabled;
            request.config.local_backup_interval_hours = old.local_backup_interval_hours;
            request.config.cloud_backup_enabled = old.cloud_backup_enabled;
            request.config.cloud_backup_interval_hours = old.cloud_backup_interval_hours;
        }
        validate_config(&request.config)?;
        if old.vault_id != request.config.vault_id {
            return Err(CoreError::new(
                "VAULT_KEY_REQUIRED",
                "同步配置必须与此设备的数据库匹配",
            ));
        }
        let remote_changed = old.endpoint != request.config.endpoint
            || old.bucket != request.config.bucket
            || old.prefix != request.config.prefix;
        #[cfg(not(target_os = "android"))]
        if remote_changed {
            self.require_no_storage_merge()?;
        }
        let connection_changed = remote_changed
            || old.region != request.config.region
            || old.path_style != request.config.path_style
            || request.access_key.is_some();
        if connection_changed {
            request.config.storage_source_verification = StorageSourceHealth::Unverified;
            request.config.storage_source_enabled = false;
        } else {
            request.config.storage_source_verification = old.storage_source_verification;
            if request.config.storage_source_enabled && !request.config.storage_source_verified() {
                return Err(CoreError::new(
                    "STORAGE_SOURCE_UNVERIFIED",
                    "请先验证存储源，再启用",
                ));
            }
        }
        match (request.access_key, request.secret_key) {
            (Some(access), Some(secret)) => {
                let access = Zeroizing::new(access);
                let secret = Zeroizing::new(secret);
                if access.trim().is_empty() || secret.trim().is_empty() {
                    return Err(CoreError::new(
                        "INVALID_CREDENTIALS",
                        "Access Key 和 Secret Key 不能为空",
                    ));
                }
                let encoded = Zeroizing::new(serde_json::to_string(&StoredCredentials {
                    access_key: access.to_string(),
                    secret_key: secret.to_string(),
                })?);
                self.secrets.set(
                    &format!("s3-credentials:{}", request.config.vault_id),
                    &encoded,
                )?;
            }
            (None, None) => {}
            _ => {
                return Err(CoreError::new(
                    "INVALID_CREDENTIALS",
                    "请同时提供 Access Key 和 Secret Key",
                ));
            }
        }
        if remote_changed {
            let mut connection = self.db.connection.lock().map_err(|_| poisoned())?;
            let tx = connection.transaction()?;
            Database::reset_sync_remote_state(&tx)?;
            tx.execute(
                "DELETE FROM core_meta WHERE key IN ('last_sync_at','sync_inbox_history_repair_v1','sync_storage_seed','sync_storage_namespace')",
                [],
            )?;
            super::database::settings::write_app(
                &tx,
                "sync.preferences",
                &serde_json::to_value(&request.config)?,
                &super::database::now(),
            )?;
            tx.commit()?;
        } else {
            self.persist_config(&request.config)?;
        }
        *self.config.lock().map_err(|_| poisoned())? = request.config;
        self.set_phase("idle", None)?;
        let mut runtime = self.runtime.lock().map_err(|_| poisoned())?;
        #[cfg(not(target_os = "android"))]
        if connection_changed {
            runtime.snapshot_check_after = None;
        }
        runtime.local_backup = OperationState::default();
        runtime.cloud_backup = OperationState::default();
        Ok(())
    }

    pub(crate) async fn update_backup_schedule(
        &self,
        request: BackupScheduleUpdate,
    ) -> CoreResult<SyncStatus> {
        let _guard = self.operation_gate.lock().await;
        let mut config = self.current_config()?;
        if config.vault_id != request.vault_id {
            return Err(CoreError::new(
                "VAULT_KEY_REQUIRED",
                "备份设置必须与此设备的数据库匹配",
            ));
        }
        if matches!(
            request.change,
            BackupScheduleChange::CloudBackupEnabled(_)
                | BackupScheduleChange::CloudBackupIntervalHours(_)
        ) && !config.storage_source_available()
        {
            return Err(CoreError::new(
                "STORAGE_SOURCE_DISABLED",
                "请先验证并启用存储源，再修改云端备份设置",
            ));
        }
        let intervals = 1..=720;
        match request.change {
            BackupScheduleChange::LocalBackupEnabled(value) => config.local_backup_enabled = value,
            BackupScheduleChange::CloudBackupEnabled(value) => config.cloud_backup_enabled = value,
            BackupScheduleChange::LocalBackupIntervalHours(value) if intervals.contains(&value) => {
                config.local_backup_interval_hours = value;
            }
            BackupScheduleChange::CloudBackupIntervalHours(value) if intervals.contains(&value) => {
                config.cloud_backup_interval_hours = value;
            }
            _ => {
                return Err(CoreError::new(
                    "INVALID_BACKUP_INTERVAL",
                    "备份间隔应为 1 到 720 小时",
                ));
            }
        }
        self.persist_config(&config)?;
        *self.config.lock().map_err(|_| poisoned())? = config;
        self.status()
    }

    #[cfg(test)]
    pub async fn test_connection(&self) -> CoreResult<ConnectionTest> {
        let _guard = self.operation_gate.try_lock().map_err(|_| busy())?;
        self.verify_saved_connection().await?
    }

    #[cfg(test)]
    async fn verify_saved_connection(&self) -> CoreResult<CoreResult<ConnectionTest>> {
        let mut config = self.current_config()?;
        let result = self.probe_connection(&config).await;
        let health = result
            .as_ref()
            .map_or_else(storage_source_failure, |_| StorageSourceHealth::Healthy);
        self.record_storage_verification(&mut config, health)?;
        Ok(result)
    }

    #[cfg(any(test, not(target_os = "android")))]
    fn record_storage_verification(
        &self,
        config: &mut SyncConfig,
        health: StorageSourceHealth,
    ) -> CoreResult<()> {
        if config.bucket.is_empty() {
            return Ok(());
        }
        config.storage_source_enabled &= matches!(health, StorageSourceHealth::Healthy);
        config.storage_source_verification = health;
        self.persist_config(config)?;
        *self.config.lock().map_err(|_| poisoned())? = config.clone();
        let mut runtime = self.runtime.lock().map_err(|_| poisoned())?;
        if storage_source_operation_error(&runtime.sync).is_some() {
            runtime.sync = OperationState::default();
            runtime.phase = "idle".into();
        }
        if storage_source_operation_error(&runtime.cloud_backup).is_some() {
            runtime.cloud_backup = OperationState::default();
        }
        Ok(())
    }

    #[cfg(not(target_os = "android"))]
    fn enable_verified_storage_source(&self, config: &mut SyncConfig) -> CoreResult<()> {
        config.storage_source_enabled = true;
        config.enabled = true;
        self.record_storage_verification(config, StorageSourceHealth::Healthy)
    }

    #[cfg(not(target_os = "android"))]
    fn require_no_storage_merge(&self) -> CoreResult<()> {
        if self.db.storage_merge_pending()? {
            Err(CoreError::new(
                "STORAGE_MERGE_PENDING",
                "还有本地数据待合并，请继续当前存储源的首次同步后再更换位置",
            ))
        } else {
            Ok(())
        }
    }

    #[cfg(not(target_os = "android"))]
    fn invalidate_rejected_storage_key<T>(
        &self,
        config: &SyncConfig,
        result: &CoreResult<T>,
    ) -> CoreResult<()> {
        if config.storage_source_verified()
            && let Err(error) = result
            && error.code == "INVALID_KEY_OR_CORRUPT_DATA"
        {
            self.record_storage_verification(&mut config.clone(), storage_source_failure(error))?;
        }
        Ok(())
    }

    #[cfg(any(test, not(target_os = "android")))]
    async fn probe_connection(&self, config: &SyncConfig) -> CoreResult<ConnectionTest> {
        let provider = self.storage_provider(config).await?;
        let object_key = format!(
            "{}/metadata/connection-tests/{}",
            vault_prefix(config),
            uuid::Uuid::new_v4()
        );
        let bytes = uuid::Uuid::new_v4().as_bytes().to_vec();
        provider.put(&object_key, bytes.clone()).await?;
        let tested = async {
            let downloaded = provider.get(&object_key, 1024).await?;
            if downloaded != bytes {
                return Err(CoreError::new(
                    "S3_INTEGRITY_ERROR",
                    "连接测试的数据校验失败",
                ));
            }
            if !provider
                .list(&object_key)
                .await?
                .iter()
                .any(|key| key == &object_key)
            {
                return Err(CoreError::new(
                    "S3_LIST_FAILED",
                    "存储服务未能列举刚上传的测试对象，请重试",
                ));
            }
            Ok(ConnectionTest {
                success: true,
                message: "上传、下载、列举和删除测试通过".into(),
            })
        }
        .await;
        let cleanup = provider.delete(&object_key).await;
        tested.and_then(|result| cleanup.map(|_| result))
    }

    pub async fn backup_now(&self) -> CoreResult<BackupRecord> {
        let _guard = self.operation_gate.try_lock().map_err(|_| busy())?;
        let config = self.current_config()?;
        self.backup_to(&config, true, config.storage_source_available())
            .await
    }

    async fn backup_to(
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
        let provider = self.provider(config).await?;
        self.verify_remote_key(&provider, config, &key).await?;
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
        records.sort_by(|a, b| b.created_at.cmp(&a.created_at));
        Ok(records)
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

    fn reconcile_last_backup_at(&self) -> CoreResult<()> {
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
        let provider = self.provider(&config).await?;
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
            record.path = format!("s3:{remote_key}");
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
            let source = if request.path.starts_with("s3:") {
                report("正在下载备份", 0);
                let remote_key = request.path.trim_start_matches("s3:");
                if !remote_key.starts_with(&backup_prefix(&config)) {
                    return Err(CoreError::new(
                        "INVALID_BACKUP",
                        "远端备份路径与当前数据库不匹配",
                    ));
                }
                self.provider(&config)
                    .await?
                    .get_file(remote_key, remote_temporary.path())
                    .await?;
                remote_temporary.path().to_path_buf()
            } else {
                PathBuf::from(&request.path)
            };
            let key_invalid = || CoreError::new("BACKUP_KEY_INVALID", "备份密钥不正确，请重新输入");
            let material = recovery_key
                .as_ref()
                .map(|input| {
                    let input = input.trim();
                    if input.len() > 8192 {
                        return Err(key_invalid());
                    }
                    if input.starts_with('{') {
                        encryption::import_key(input, None)
                            .map(|(id, key)| (Some(id), key))
                            .map_err(|_| key_invalid())
                    } else {
                        encryption::decode_key(input)
                            .map(|key| (None, key))
                            .map_err(|_| key_invalid())
                    }
                })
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
            backup::restore_attachments(&mut prepared, &self.data_dir, &self.db, report)?;
            let snapshot = local_snapshot.as_deref().unwrap_or(&prepared.database_path);
            report("正在恢复本地数据库", 95);
            {
                let mut active_config = self.config.lock().map_err(|_| poisoned())?;
                self.db.restore_with_safety(
                    snapshot,
                    Some(&safety.created_at),
                    preferences.as_ref(),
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

    pub fn export_recovery_key(&self, passphrase: Option<String>) -> CoreResult<String> {
        let _guard = self.operation_gate.try_lock().map_err(|_| busy())?;
        let config = self.current_config()?;
        let key = self.vault_key(&config.vault_id)?;
        let passphrase = passphrase.map(Zeroizing::new);
        encryption::export_key(
            &config.vault_id,
            &key,
            passphrase.as_deref().map(|value| value.as_str()),
        )
    }

    pub fn import_recovery_key(
        &self,
        recovery_key: String,
        passphrase: Option<String>,
    ) -> CoreResult<SyncStatus> {
        let _guard = self.operation_gate.try_lock().map_err(|_| busy())?;
        let recovery_key = Zeroizing::new(recovery_key);
        let passphrase = passphrase.map(Zeroizing::new);
        let (vault_id, key) = encryption::import_key(
            &recovery_key,
            passphrase.as_deref().map(|value| value.as_str()),
        )?;
        self.install_recovery_key(&vault_id, &key)
    }

    pub async fn run_scheduled(&self) -> CoreResult<()> {
        let sync = self.run_scheduled_sync().await;
        let backups = self.run_scheduled_backups().await;
        #[cfg(not(target_os = "android"))]
        if let Err(error) = self.run_scheduled_snapshot().await {
            log::warn!("Scheduled sync snapshot: {}", error.code);
        }
        sync.and(backups)
    }

    async fn run_scheduled_sync(&self) -> CoreResult<()> {
        if !self.runtime.lock().map_err(|_| poisoned())?.sync.ready() {
            return Ok(());
        }
        let status = self.status()?;
        if status.config.storage_source_available()
            && self.recovery_upload_pending()?
            && let Err(error) = self.publish_pending_recovery().await
        {
            if error.code == "RECOVERY_VAULT_MISMATCH" {
                return Err(error);
            }
            log::warn!("Recovery envelope remains unpublished: {}", error.code);
        }
        if status.config.enabled
            && status.config.storage_source_available()
            && schedule_due(
                status.last_sync_at.as_deref(),
                i64::from(status.config.sync_interval_minutes),
            )
        {
            self.sync_now().await?;
        }
        Ok(())
    }

    async fn run_scheduled_backups(&self) -> CoreResult<()> {
        let _guard = self.operation_gate.try_lock().map_err(|_| busy())?;
        let status = self.status()?;
        let config = &status.config;
        let (local_ready, cloud_ready) = {
            let runtime = self.runtime.lock().map_err(|_| poisoned())?;
            (runtime.local_backup.ready(), runtime.cloud_backup.ready())
        };
        let local = config.local_backup_enabled
            && local_ready
            && schedule_due(
                status.last_backup_at.as_deref(),
                i64::from(config.local_backup_interval_hours) * 60,
            );
        let cloud = config.cloud_backup_enabled
            && config.storage_source_available()
            && cloud_ready
            && schedule_due(
                status.last_cloud_backup_at.as_deref(),
                i64::from(config.cloud_backup_interval_hours) * 60,
            );
        if local || cloud {
            self.backup_to(config, local, cloud).await?;
        }
        Ok(())
    }

    fn current_config(&self) -> CoreResult<SyncConfig> {
        Ok(self.config.lock().map_err(|_| poisoned())?.clone())
    }
    fn set_phase(&self, phase: &str, error: Option<CoreError>) -> CoreResult<()> {
        let mut runtime = self.runtime.lock().map_err(|_| poisoned())?;
        runtime.phase = phase.into();
        runtime.sync.error = error;
        Ok(())
    }
    fn finish<T>(&self, result: &CoreResult<T>) -> CoreResult<()> {
        let mut runtime = self.runtime.lock().map_err(|_| poisoned())?;
        runtime.phase = if result.is_ok() { "idle" } else { "error" }.into();
        runtime.sync.finish(result);
        Ok(())
    }
    fn vault_key(&self, vault_id: &str) -> CoreResult<Zeroizing<[u8; 32]>> {
        if let Some(vault) = &self.db.vault {
            if vault.id != vault_id {
                return Err(encryption::authentication_error());
            }
            return Ok(vault.root.clone());
        }
        #[cfg(not(test))]
        return Err(encryption::authentication_error());
        #[cfg(test)]
        {
            let _guard = self.key_gate.lock().map_err(|_| poisoned())?;
            let name = format!("vault-key:{vault_id}");
            if let Some(encoded) = self.secrets.get(&name)? {
                return encryption::decode_key(&Zeroizing::new(encoded));
            }
            let key = encryption::random_key();
            self.secrets.set(&name, &encryption::encode_key(&key))?;
            Ok(key)
        }
    }
    async fn provider(&self, config: &SyncConfig) -> CoreResult<provider::S3Provider> {
        if !config.bucket.is_empty() && !config.storage_source_available() {
            return Err(CoreError::new(
                "STORAGE_SOURCE_DISABLED",
                "存储源已停用，请在存储源设置中验证并启用",
            ));
        }
        self.storage_provider(config).await
    }

    async fn storage_provider(&self, config: &SyncConfig) -> CoreResult<provider::S3Provider> {
        if config.bucket.is_empty() {
            return Err(CoreError::new("S3_NOT_CONFIGURED", "请先配置对象存储空间"));
        }
        let encoded = Zeroizing::new(
            self.secrets
                .get(&format!("s3-credentials:{}", config.vault_id))?
                .ok_or_else(|| {
                    CoreError::new("CREDENTIALS_REQUIRED", "请填写此设备的对象存储凭据")
                })?,
        );
        let credentials: StoredCredentials = serde_json::from_str(&encoded).map_err(|_| {
            CoreError::new(
                "INVALID_CREDENTIALS",
                "系统保存的存储凭据格式不正确，请重新填写",
            )
        })?;
        provider::S3Provider::new(config, &credentials.access_key, &credentials.secret_key).await
    }
    fn persist_config(&self, config: &SyncConfig) -> CoreResult<()> {
        self.db
            .set_setting("sync.preferences", serde_json::to_value(config)?)
    }
    fn set_meta(&self, key: &str, value: &str) -> CoreResult<()> {
        self.db.connection.lock().map_err(|_| poisoned())?.execute("INSERT INTO core_meta(key,value) VALUES(?1,?2) ON CONFLICT(key) DO UPDATE SET value=excluded.value", params![key,value])?;
        Ok(())
    }
    fn record_sync_completion(&self, issues: Option<&SyncIssueSummary>) -> CoreResult<()> {
        let mut connection = self.db.connection.lock().map_err(|_| poisoned())?;
        let tx = connection.transaction()?;
        tx.execute(
            "INSERT INTO core_meta(key,value) VALUES('last_sync_at',?1) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
            [chrono::Utc::now().to_rfc3339()],
        )?;
        if let Some(issues) = issues {
            tx.execute(
                "INSERT INTO core_meta(key,value) VALUES('last_sync_issues',?1) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                [serde_json::to_string(issues)?],
            )?;
        } else {
            tx.execute("DELETE FROM core_meta WHERE key='last_sync_issues'", [])?;
        }
        tx.commit()?;
        Ok(())
    }
    fn record_backup(&self, record: &BackupRecord) -> CoreResult<()> {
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

fn schedule_due(last_run: Option<&str>, minutes: i64) -> bool {
    last_run
        .and_then(|value| chrono::DateTime::parse_from_rfc3339(value).ok())
        .is_none_or(|time| chrono::Utc::now().signed_duration_since(time).num_minutes() >= minutes)
}

#[derive(serde::Serialize, serde::Deserialize, zeroize::Zeroize, zeroize::ZeroizeOnDrop)]
struct StoredCredentials {
    access_key: String,
    secret_key: String,
}

fn decode_sync_config(mut value: serde_json::Value) -> CoreResult<(SyncConfig, bool)> {
    let mut migrated = false;
    if let Some(config) = value.as_object_mut() {
        if let Some(enabled) = config.remove("backupEnabled") {
            let configured = config
                .get("bucket")
                .and_then(serde_json::Value::as_str)
                .is_some_and(|bucket| !bucket.is_empty());
            config
                .entry("localBackupEnabled")
                .or_insert(enabled.clone());
            config.entry("cloudBackupEnabled").or_insert(if configured {
                enabled
            } else {
                serde_json::Value::Bool(false)
            });
            migrated = true;
        }
        if let Some(interval) = config.remove("backupIntervalHours") {
            config
                .entry("localBackupIntervalHours")
                .or_insert(interval.clone());
            config.entry("cloudBackupIntervalHours").or_insert(interval);
            migrated = true;
        }
    }
    let mut config: SyncConfig = serde_json::from_value(value)?;
    if config.storage_source_enabled && !config.storage_source_verified() {
        config.storage_source_enabled = false;
        migrated = true;
    }
    Ok((config, migrated))
}

fn validate_config(config: &SyncConfig) -> CoreResult<()> {
    if uuid::Uuid::parse_str(&config.vault_id).is_err()
        || config.region.is_empty()
        || config.prefix.len() > 256
        || config
            .prefix
            .split('/')
            .any(|part| part == ".." || part == ".")
        || config.prefix.contains('\\')
        || config.sync_interval_minutes == 0
        || config.local_backup_interval_hours == 0
        || config.cloud_backup_interval_hours == 0
    {
        return Err(CoreError::new(
            "INVALID_SYNC_CONFIG",
            "配置不正确，请检查数据库标识、区域、路径以及同步和备份频率",
        ));
    }
    if !config.endpoint.is_empty()
        && !(config.endpoint.starts_with("https://")
            || config.endpoint.starts_with("http://localhost:")
            || config.endpoint.starts_with("http://127.0.0.1:")
            || config.endpoint.starts_with("http://[::1]:"))
    {
        return Err(CoreError::new(
            "INSECURE_ENDPOINT",
            "远端存储必须使用 HTTPS，本机 MinIO 可使用 HTTP",
        ));
    }
    if config.endpoint.contains('@')
        || config.endpoint.contains('?')
        || config.endpoint.contains('#')
    {
        return Err(CoreError::new(
            "INVALID_ENDPOINT",
            "Endpoint 中不能包含凭据、查询参数或片段",
        ));
    }
    Ok(())
}

fn storage_source_operation_error(operation: &OperationState) -> Option<&CoreError> {
    operation.error.as_ref().filter(|error| {
        error.code.starts_with("S3_")
            || matches!(
                error.code.as_str(),
                "CREDENTIALS_REQUIRED" | "INVALID_CREDENTIALS" | "CREDENTIAL_STORE_UNAVAILABLE"
            )
    })
}

fn storage_source_failure(error: &CoreError) -> StorageSourceHealth {
    let message = error.message.clone();
    match error.code.as_str() {
        "S3_REQUEST_FAILED" => StorageSourceHealth::ConnectionFailed { message },
        _ => StorageSourceHealth::Error { message },
    }
}

fn vault_prefix(config: &SyncConfig) -> String {
    let prefix = config.prefix.trim_matches('/');
    if prefix.is_empty() {
        config.vault_id.clone()
    } else {
        format!("{prefix}/{}", config.vault_id)
    }
}
fn backup_prefix(config: &SyncConfig) -> String {
    format!("{}/backups/", vault_prefix(config))
}
fn poisoned() -> CoreError {
    CoreError::new("SYNC_STATE_ERROR", "同步服务状态异常，请重新启动应用")
}
fn busy() -> CoreError {
    CoreError::new("SYNC_BUSY", "同步或备份正在进行，请稍后重试")
}
pub(crate) fn write_json_atomic(path: &Path, value: &impl serde::Serialize) -> CoreResult<()> {
    let parent = path
        .parent()
        .ok_or_else(|| CoreError::new("INVALID_PATH", "路径不正确"))?;
    fs::create_dir_all(parent)?;
    let mut file = tempfile::NamedTempFile::new_in(parent)?;
    file.write_all(&serde_json::to_vec_pretty(value)?)?;
    file.as_file().sync_all()?;
    super::database::cipher::replace(file, path)
}
