//! Configuration and verification gates shared by interactive and scheduled jobs.
#[cfg(test)]
use super::ConnectionTest;
use super::{
    BackupScheduleChange, BackupScheduleUpdate, ConfigureSync, CoreError, CoreResult, Database,
    OperationState, StorageProvider, StorageSource, StorageSourceHealth, SyncConfig, SyncCore,
    SyncStatus, busy, poisoned, types,
};
#[cfg(any(test, not(target_os = "android")))]
use super::{storage_source_failure, storage_source_operation_error, vault_prefix};
use crate::core::database;
use zeroize::Zeroizing;

impl SyncCore {
    pub fn configure(&self, request: ConfigureSync) -> CoreResult<SyncStatus> {
        self.configure_settings(request, false)
    }

    pub(super) fn configure_settings(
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
        // The single-source settings form only edits the current primary.
        request.config.cloud_key_backup_enabled = previous.cloud_key_backup_enabled;
        request.config.primary.id = previous.primary.id;
        request.config.secondary_sources = previous.secondary_sources;
        request.config.primary.prefix = if previous.primary.configured()
            && previous.primary.same_location(&request.config.primary)
        {
            previous.primary.prefix
        } else {
            types::DEFAULT_STORAGE_PREFIX.into()
        };
        self.save_configuration(request, preserve_backup_settings)?;
        self.status()
    }

    // The unlock form provides only an endpoint and credentials. The vault
    // and schedules belong to the opened workspace. Keep the prefix that
    // was actually discovered while reading its remote recovery envelope.
    #[cfg(not(target_os = "android"))]
    pub(crate) fn bind_recovered_source(&self, mut request: ConfigureSync) -> CoreResult<()> {
        let _guard = self.operation_gate.try_lock().map_err(|_| busy())?;
        let mut config = self.current_config()?;
        if !config
            .primary
            .provider
            .same_location(&request.config.primary.provider)
        {
            config.primary.name.clear();
        }
        config.primary.provider = request.config.primary.provider;
        config.primary.prefix = request.config.primary.prefix;
        config.primary.enabled = false;
        config.enabled = false;
        request.config = config;
        self.save_configuration(request, false)
    }

    pub(crate) fn delete_storage_source(&self) -> CoreResult<SyncStatus> {
        let _guard = self.operation_gate.try_lock().map_err(|_| busy())?;
        let config = self.current_config()?;
        if !config.primary.configured() {
            return self.status();
        }
        #[cfg(not(target_os = "android"))]
        self.require_no_storage_merge()?;
        let slot = config.primary.credential_key(&config.vault_id);
        let cleared = SyncConfig {
            primary: StorageSource {
                id: config.primary.id,
                ..Default::default()
            },
            enabled: false,
            ..config
        };
        self.commit_credentials(&slot, None, || {
            self.save_configuration(ConfigureSync::settings(cleared), true)
        })?;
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

    pub(super) fn save_configuration(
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
        let remote_changed = !old.primary.same_location(&request.config.primary)
            || old.primary.prefix != request.config.primary.prefix;
        #[cfg(not(target_os = "android"))]
        if remote_changed {
            self.require_no_storage_merge()?;
        }
        let credentials = request.take_credentials()?;
        let connection_changed = remote_changed
            || old.primary.provider != request.config.primary.provider
            || credentials.is_some();
        if connection_changed {
            request.config.primary.verification = StorageSourceHealth::Unverified;
            request.config.primary.enabled = false;
        } else {
            request.config.primary.verification = old.primary.verification;
            if request.config.primary.enabled && !request.config.primary.verified() {
                return Err(CoreError::new(
                    "STORAGE_SOURCE_UNVERIFIED",
                    "请先验证存储源，再启用",
                ));
            }
        }
        let persist = || self.persist_configuration(&request.config, remote_changed);
        if let Some(encoded) = credentials {
            let slot = request
                .config
                .primary
                .credential_key(&request.config.vault_id);
            self.commit_credentials(&slot, Some(&encoded), persist)?;
        } else {
            persist()?;
        }
        *self.config.lock().map_err(|_| poisoned())? = request.config;
        self.set_phase("idle", None)?;
        let mut runtime = self.runtime.lock().map_err(|_| poisoned())?;
        if connection_changed {
            runtime.sync = OperationState::default();
            #[cfg(not(target_os = "android"))]
            {
                runtime.snapshot_check_after = None;
            }
        }
        runtime.local_backup = OperationState::default();
        runtime.cloud_backup = OperationState::default();
        Ok(())
    }

    // The OS keyring is outside SQLite. Roll its slot back if the configuration
    // transaction or the durable vault-adoption job could not be committed.
    pub(super) fn commit_credentials(
        &self,
        slot: &str,
        next: Option<&str>,
        commit: impl FnOnce() -> CoreResult<()>,
    ) -> CoreResult<()> {
        let replace = |value: Option<&str>| match value {
            Some(secret) => self.secrets.set(slot, secret),
            None => self.secrets.remove(slot),
        };
        let previous = self.secrets.get(slot)?.map(Zeroizing::new);
        replace(next)?;
        if let Err(error) = commit() {
            replace(previous.as_deref().map(String::as_str))?;
            return Err(error);
        }
        Ok(())
    }

    pub(super) fn persist_configuration(
        &self,
        config: &SyncConfig,
        remote_changed: bool,
    ) -> CoreResult<()> {
        if remote_changed {
            let mut connection = self.db.connection.lock().map_err(|_| poisoned())?;
            let tx = connection.transaction()?;
            Database::reset_sync_remote_state(&tx)?;
            tx.execute(
                "DELETE FROM core_meta WHERE key IN ('last_sync_at','sync_inbox_history_repair_v1','sync_storage_seed','sync_storage_namespace')",
                [],
            )?;
            database::settings::write_app(
                &tx,
                "sync.preferences",
                &serde_json::to_value(config)?,
                &database::now(),
            )?;
            tx.commit()?;
        } else {
            self.persist_config(config)?;
        }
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
        ) && !config.primary.available()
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
        let result = self
            .probe_connection(&config)
            .await
            .map(|_| ConnectionTest {
                success: true,
                message: "上传、下载、列举和删除测试通过".into(),
            });
        let health = result
            .as_ref()
            .map_or_else(storage_source_failure, |_| StorageSourceHealth::Healthy);
        self.record_storage_verification(&mut config, health)?;
        Ok(result)
    }

    #[cfg(any(test, not(target_os = "android")))]
    pub(super) fn record_storage_verification(
        &self,
        config: &mut SyncConfig,
        health: StorageSourceHealth,
    ) -> CoreResult<()> {
        if !config.primary.configured() {
            return Ok(());
        }
        config.primary.enabled &= matches!(health, StorageSourceHealth::Healthy);
        config.primary.verification = health;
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
    pub(super) fn enable_verified_storage_source(&self, config: &mut SyncConfig) -> CoreResult<()> {
        config.primary.enabled = true;
        config.enabled = true;
        self.record_storage_verification(config, StorageSourceHealth::Healthy)
    }

    #[cfg(not(target_os = "android"))]
    pub(super) fn require_no_storage_merge(&self) -> CoreResult<()> {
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
    pub(super) fn invalidate_rejected_storage_key<T>(
        &self,
        config: &SyncConfig,
        result: &CoreResult<T>,
    ) -> CoreResult<()> {
        if config.primary.verified()
            && let Err(error) = result
            && error.code == "INVALID_KEY_OR_CORRUPT_DATA"
        {
            self.record_storage_verification(&mut config.clone(), storage_source_failure(error))?;
        }
        Ok(())
    }

    #[cfg(any(test, not(target_os = "android")))]
    pub(super) async fn probe_connection(
        &self,
        config: &SyncConfig,
    ) -> CoreResult<Box<dyn StorageProvider>> {
        let provider = self.open_for_verification(config).await?;
        let object_key = format!(
            "{}/metadata/connection-tests/{}",
            vault_prefix(config),
            uuid::Uuid::new_v4()
        );
        config
            .primary
            .provider
            .probe(provider.as_ref(), &object_key)
            .await?;
        Ok(provider)
    }

    pub(super) async fn primary_provider(
        &self,
        config: &SyncConfig,
    ) -> CoreResult<Box<dyn StorageProvider>> {
        if config.primary.configured() && !config.primary.available() {
            return Err(CoreError::new(
                "STORAGE_SOURCE_DISABLED",
                "存储源已停用，请在存储源设置中验证并启用",
            ));
        }
        self.open_for_verification(config).await
    }

    // Verification, enrollment and passphrase setup can open a paused
    // primary. Normal synchronization must go through primary_provider() above.
    pub(super) async fn open_for_verification(
        &self,
        config: &SyncConfig,
    ) -> CoreResult<Box<dyn StorageProvider>> {
        config
            .primary
            .connect(self.secrets.as_ref(), &config.vault_id)
            .await
    }

    pub(super) fn persist_config(&self, config: &SyncConfig) -> CoreResult<()> {
        self.db
            .set_setting("sync.preferences", serde_json::to_value(config)?)
    }
}

pub(super) fn decode_sync_config(mut value: serde_json::Value) -> CoreResult<(SyncConfig, bool)> {
    let mut migrated = false;
    let mut legacy_cloud_schedule = false;
    if let Some(config) = value.as_object_mut() {
        if let Some(enabled) = config.remove("backupEnabled") {
            legacy_cloud_schedule = !config.contains_key("cloudBackupEnabled");
            config
                .entry("localBackupEnabled")
                .or_insert(enabled.clone());
            config.entry("cloudBackupEnabled").or_insert(enabled);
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
    if legacy_cloud_schedule && !config.primary.configured() {
        config.cloud_backup_enabled = false;
    }
    if config.primary.enabled && !config.primary.verified() {
        config.primary.enabled = false;
        migrated = true;
    }
    Ok((config, migrated))
}

pub(super) fn validate_config(config: &SyncConfig) -> CoreResult<()> {
    if uuid::Uuid::parse_str(&config.vault_id).is_err()
        || config.sync_interval_minutes == 0
        || config.local_backup_interval_hours == 0
        || config.cloud_backup_interval_hours == 0
    {
        return Err(CoreError::new(
            "INVALID_SYNC_CONFIG",
            "配置不正确，请检查数据库标识、区域、路径以及同步和备份频率",
        ));
    }
    config.validate_sources()
}
