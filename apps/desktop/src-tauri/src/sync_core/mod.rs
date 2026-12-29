//! Islune Sync Core. One instance owns the sync, verification, backup and
//! recovery lifecycle for a workspace. Host code only drives these operations.
mod attachments;
mod backup;
#[cfg(not(target_os = "android"))]
mod bootstrap;
mod configuration;
pub(crate) mod encryption;
mod engine;
mod maintenance;
#[cfg(not(target_os = "android"))]
pub(crate) mod pairing;
mod plugin_data;
mod provider;
mod recovery;
mod schedule;
mod sources;
#[cfg(test)]
mod tests;
mod types;
#[cfg(not(target_os = "android"))]
mod verification;
#[cfg(not(target_os = "android"))]
pub(crate) use verification::{StorageVerificationRequest, VerificationOutcome};

use super::credentials::SecretStore;
#[cfg(not(target_os = "android"))]
use super::credentials::SystemSecretStore;
use super::{
    database::Database,
    error::{CoreError, CoreResult},
};
pub(crate) use backup::{backup_file_name, prepare_restore, restore_new_workspace};
use configuration::{decode_sync_config, validate_config};
#[cfg(not(target_os = "android"))]
pub use maintenance::AttachmentCleanupReport;
pub(crate) use maintenance::remove_deleted_attachment_file;
pub use provider::StorageProvider;
#[cfg(any(test, not(target_os = "android")))]
pub use provider::{ProviderConfig, S3Config};
#[cfg(not(target_os = "android"))]
pub(crate) use recovery::load_recovery_envelope;
#[cfg(not(target_os = "android"))]
pub(crate) use recovery::passphrase::{PassphraseChange, PassphraseVerification};
use rusqlite::{OptionalExtension, params};
#[cfg(not(target_os = "android"))]
pub(crate) use sources::RemoteRecovery;
#[cfg(any(test, not(target_os = "android")))]
pub use sources::SecondaryPurpose;
pub use sources::{SecondarySource, StorageSource};
use std::{
    fs,
    path::PathBuf,
    sync::{Arc, Mutex},
};
pub use types::*;
use zeroize::Zeroizing;

#[derive(Default)]
struct RuntimeState {
    phase: String,
    #[cfg(not(target_os = "android"))]
    snapshot_check_after: Option<std::time::Instant>,
    #[cfg(not(target_os = "android"))]
    verified_key_backup_signature: Option<String>,
    #[cfg(not(target_os = "android"))]
    passphrase_authorization: Option<recovery::passphrase::Authorization>,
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

pub struct SyncCore {
    data_dir: PathBuf,
    db: Arc<Database>,
    config: Mutex<SyncConfig>,
    runtime: Mutex<RuntimeState>,
    secrets: Arc<dyn SecretStore>,
    operation_gate: tokio::sync::Mutex<()>,
    key_gate: Mutex<()>,
}

impl SyncCore {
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
        // Unknown future providers must survive opening this workspace on an older client.
        let mut write_preferences = stored.is_null();
        let config = if !stored.is_null() {
            match decode_sync_config(stored).ok().filter(|(config, _)| {
                validate_config(config).is_ok() && bound.is_none_or(|id| id == config.vault_id)
            }) {
                Some((config, migrated)) => {
                    write_preferences = migrated;
                    config
                }
                None => {
                    config_error =
                        Some("同步配置损坏或不受支持，已停用云同步。本地数据可继续使用".into());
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
        if write_preferences {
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

    pub fn conflicts(&self) -> CoreResult<serde_json::Value> {
        self.db.sync_conflicts()
    }

    pub fn resolve_conflict(&self, id: &str, use_remote: bool) -> CoreResult<serde_json::Value> {
        self.db.resolve_sync_conflict(id, use_remote)
    }

    pub fn status(&self) -> CoreResult<SyncStatus> {
        let config = self.current_config()?;
        let key_protection = self.key_protection_status(&config);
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
            key_protection,
            configured: config.primary.configured(),
            storage_source_health: [&runtime.sync, &runtime.cloud_backup]
                .into_iter()
                .find_map(storage_source_operation_error)
                .map_or_else(
                    || config.primary.verification.clone(),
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
}

fn storage_source_operation_error(operation: &OperationState) -> Option<&CoreError> {
    operation
        .error
        .as_ref()
        .filter(|error| provider::is_storage_error(error))
}

fn storage_source_failure(error: &CoreError) -> StorageSourceHealth {
    let message = error.message.clone();
    if provider::is_request_failure(error) {
        StorageSourceHealth::ConnectionFailed { message }
    } else {
        StorageSourceHealth::Error { message }
    }
}

fn vault_prefix(config: &SyncConfig) -> String {
    let prefix = config.primary.prefix.trim_matches('/');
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
