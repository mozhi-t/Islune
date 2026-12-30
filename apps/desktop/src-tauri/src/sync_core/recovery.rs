#[cfg(not(target_os = "android"))]
pub(super) mod passphrase;

use super::provider::StorageProvider;
use super::{
    super::error::{CoreError, CoreResult},
    KeyProtectionStatus, RecoveryAvailability, SyncConfig, SyncCore, SyncStatus, busy, encryption,
    poisoned,
};
use crate::storage::write_json_atomic;
use sha2::{Digest, Sha256};
use std::fs;
use zeroize::Zeroizing;

#[cfg(not(target_os = "android"))]
pub(crate) async fn load_recovery_envelope(
    root: &std::path::Path,
    request: Option<&mut super::ConfigureSync>,
) -> CoreResult<String> {
    if let Some(request) = request {
        super::validate_config(&request.config)?;
        let provider = request.recovery_provider().await?;
        let bytes = provider
            .get_optional(&envelope_object(&request.config), 8192)
            .await?;
        let bytes = match bytes {
            Some(bytes) => Some(bytes),
            None => {
                let objects = provider.list("").await?;
                let old_prefix = request.config.primary.prefix.clone();
                super::verification::discover_bucket_prefix(&mut request.config, &objects)?;
                if old_prefix == request.config.primary.prefix {
                    None
                } else {
                    provider
                        .get_optional(&envelope_object(&request.config), 8192)
                        .await?
                }
            }
        };
        let bytes = bytes.ok_or_else(|| {
            CoreError::new(
                "RECOVERY_NOT_CONFIGURED",
                "当前存储源没有根秘钥备份，请使用根秘钥",
            )
        })?;
        return String::from_utf8(bytes).map_err(|_| encryption::authentication_error());
    }
    read_local_envelope(root)
}

fn read_local_envelope(root: &std::path::Path) -> CoreResult<String> {
    use std::io::Read;
    let mut value = String::new();
    fs::File::open(root.join("sync/key-envelope.json"))
        .map_err(|_| {
            CoreError::new(
                "RECOVERY_NOT_CONFIGURED",
                "本机尚未设置保护口令，请使用根秘钥",
            )
        })?
        .take(8193)
        .read_to_string(&mut value)?;
    if value.len() > 8192 {
        return Err(encryption::authentication_error());
    }
    Ok(value)
}

pub(super) fn envelope_object(config: &SyncConfig) -> String {
    let prefix = config.primary.prefix.trim_matches('/');
    if prefix.is_empty() {
        "metadata/key-envelope.json".into()
    } else {
        format!("{prefix}/metadata/key-envelope.json")
    }
}

async fn verify_conditional_create(provider: &dyn StorageProvider, prefix: &str) -> CoreResult<()> {
    let object = format!(
        "{prefix}/metadata/conditional-probe/{}",
        uuid::Uuid::new_v4()
    );
    let original = uuid::Uuid::new_v4().as_bytes().to_vec();
    provider.put(&object, original.clone()).await?;
    let tested = async {
        if provider
            .put_if_absent(&object, b"must not overwrite".to_vec())
            .await?
            || provider.get(&object, 1024).await? != original
        {
            return Err(CoreError::new(
                "CONDITIONAL_CREATE_UNAVAILABLE",
                "存储源不支持安全创建备份，未上传根秘钥。请自行保存根秘钥",
            ));
        }
        Ok(())
    }
    .await;
    let _ = provider.delete(&object).await;
    tested
}

fn verify_envelope(
    config: &SyncConfig,
    encoded: &str,
    key: &[u8; 32],
    passphrase: &str,
) -> CoreResult<()> {
    let (vault, identity) = encryption::recovery_identity(encoded)?;
    if vault != config.vault_id || identity != encryption::key_identity(key) {
        return Err(identity_mismatch());
    }
    let (_, recovered) = encryption::import_key(encoded, Some(passphrase)).map_err(|_| {
        CoreError::new(
            "INVALID_PROTECTION_PASSPHRASE",
            "当前保护口令不正确，请重新输入",
        )
    })?;
    if *recovered != *key {
        return Err(identity_mismatch());
    }
    Ok(())
}

fn removed_backup(config: &SyncConfig, encoded: &str, key: &[u8; 32]) -> CoreResult<bool> {
    let value: serde_json::Value =
        serde_json::from_str(encoded).map_err(|_| encryption::authentication_error())?;
    if value["format"] != encryption::REMOVED_RECOVERY_FORMAT {
        return Ok(false);
    }
    if value["vault_id"] != config.vault_id || value["key_id"] != encryption::key_identity(key) {
        return Err(identity_mismatch());
    }
    Ok(true)
}

fn changed_backup() -> CoreError {
    CoreError::new(
        "RECOVERY_BACKUP_CHANGED",
        "云端秘钥备份已变化，未覆盖备份。请重新验证当前保护口令",
    )
}

// Test the provider's conditional replacement on a disposable object first.
// Some S3-compatible services accept If-Match but ignore the condition.
async fn verify_conditional_replace(
    provider: &dyn StorageProvider,
    prefix: &str,
) -> CoreResult<()> {
    let probe = format!(
        "{prefix}/metadata/conditional-probe/{}",
        uuid::Uuid::new_v4()
    );
    let first = provider
        .put_if_version(&probe, None, b"first".to_vec())
        .await?
        .ok_or_else(changed_backup)?;
    let tested = async {
        provider.put(&probe, b"second".to_vec()).await?;
        if provider
            .put_if_version(&probe, Some(&first), b"stale".to_vec())
            .await?
            .is_some()
            || provider.get(&probe, 1024).await? != b"second"
        {
            return Err(CoreError::new(
                "CONDITIONAL_REPLACE_UNAVAILABLE",
                "存储源不支持安全修改，已保留原保护口令",
            ));
        }
        Ok(())
    }
    .await;
    let _ = provider.delete(&probe).await;
    tested
}

async fn replace_backup(
    provider: &dyn StorageProvider,
    config: &SyncConfig,
    expected: &str,
    replacement: &str,
) -> CoreResult<()> {
    let path = envelope_object(config);
    let (version, current) = provider
        .get_if_changed(&path, None, 8192)
        .await?
        .ok_or_else(changed_backup)?;
    let current = std::str::from_utf8(&current).map_err(|_| encryption::authentication_error())?;
    if recovery_signature(config, current)? != expected {
        return Err(changed_backup());
    }
    verify_conditional_replace(provider, config.primary.prefix.trim_matches('/')).await?;
    provider
        .put_if_version(&path, Some(&version), replacement.as_bytes().to_vec())
        .await?
        .ok_or_else(changed_backup)?;
    if provider.get(&path, 8192).await? != replacement.as_bytes() {
        return Err(changed_backup());
    }
    Ok(())
}

fn identity_mismatch() -> CoreError {
    CoreError::new(
        "RECOVERY_VAULT_MISMATCH",
        "此存储路径已绑定其他数据库或根秘钥，未覆盖云端备份。请使用对应的根秘钥或选择其他路径",
    )
}

impl SyncCore {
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

    #[cfg(any(test, not(target_os = "android")))]
    pub(crate) fn export_root_key(&self) -> CoreResult<String> {
        let json = Zeroizing::new(self.export_recovery_key(None)?);
        encryption::display_root_key(&json)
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

    fn recovery_published(&self, config: &SyncConfig, encoded: &str) -> CoreResult<bool> {
        let signature = recovery_signature(config, encoded)?;
        let marker = fs::read(self.data_dir.join("sync/recovery-published.json"))
            .ok()
            .and_then(|bytes| serde_json::from_slice::<serde_json::Value>(&bytes).ok());
        Ok(marker
            .as_ref()
            .and_then(|value| value["signature"].as_str())
            == Some(signature.as_str()))
    }

    pub(super) fn key_protection_status(&self, config: &SyncConfig) -> KeyProtectionStatus {
        // Status must stay local and must never create a key or return an envelope.
        let local = read_local_envelope(&self.data_dir).ok().filter(|encoded| {
            encryption::recovery_identity(encoded).is_ok_and(|(vault, identity)| {
                vault == config.vault_id
                    && self.db.vault.as_ref().is_none_or(|active| {
                        active.id == vault && encryption::key_identity(&active.root) == identity
                    })
            })
        });
        KeyProtectionStatus {
            passphrase_set: local.is_some(),
            backed_up: config.primary.configured()
                && local.as_ref().is_some_and(|encoded| {
                    self.recovery_published(config, encoded).unwrap_or(false)
                }),
        }
    }

    pub(super) fn recovery_upload_pending(&self, config: &SyncConfig) -> CoreResult<bool> {
        let path = self.data_dir.join("sync/key-envelope.json");
        if !config.cloud_key_backup_enabled || !path.exists() {
            return Ok(false);
        }
        Ok(!self.recovery_published(config, &read_local_envelope(&self.data_dir)?)?)
    }

    #[cfg(not(target_os = "android"))]
    pub(crate) async fn set_cloud_key_backup(
        &self,
        vault_id: &str,
        enabled: bool,
    ) -> CoreResult<SyncStatus> {
        let _guard = self.operation_gate.lock().await;
        let mut config = self.current_config()?;
        if config.vault_id != vault_id {
            return Err(CoreError::new(
                "VAULT_KEY_REQUIRED",
                "当前数据库已切换，请重新设置云端秘钥备份",
            ));
        }
        config.cloud_key_backup_enabled = enabled;
        self.persist_config(&config)?;
        *self.config.lock().map_err(|_| poisoned())? = config.clone();
        if enabled && config.primary.available() {
            self.publish_pending_recovery_inner(&config, None).await?;
        }
        self.status()
    }

    pub async fn set_recovery_passphrase(
        &self,
        passphrase: String,
    ) -> CoreResult<RecoveryAvailability> {
        self.set_recovery_passphrase_inner(passphrase, false, None)
            .await
    }

    #[cfg(not(target_os = "android"))]
    pub(super) async fn set_verified_recovery_passphrase(
        &self,
        passphrase: String,
    ) -> CoreResult<RecoveryAvailability> {
        self.set_recovery_passphrase_inner(passphrase, true, None)
            .await
    }

    #[cfg(not(target_os = "android"))]
    pub(crate) async fn set_vault_passphrase(
        &self,
        vault_id: &str,
        passphrase: String,
    ) -> CoreResult<RecoveryAvailability> {
        self.set_recovery_passphrase_inner(passphrase, false, Some(vault_id))
            .await
    }

    async fn set_recovery_passphrase_inner(
        &self,
        passphrase: String,
        during_verification: bool,
        expected_vault: Option<&str>,
    ) -> CoreResult<RecoveryAvailability> {
        let _guard = self.operation_gate.try_lock().map_err(|_| busy())?;
        let passphrase = Zeroizing::new(passphrase);
        let config = self.current_config()?;
        if expected_vault.is_some_and(|id| id != config.vault_id) {
            return Err(identity_mismatch());
        }
        if during_verification && !config.primary.verified() {
            return Err(CoreError::new(
                "RECOVERY_PASSPHRASE_NOT_READY",
                "请先验证存储源，再设置保护口令",
            ));
        }
        let key = self.vault_key(&config.vault_id)?;
        // Initial setup and storage verification must not double as an unauthenticated change.
        let mut encoded = if self.data_dir.join("sync/key-envelope.json").try_exists()? {
            let local = read_local_envelope(&self.data_dir)?;
            verify_envelope(&config, &local, &key, &passphrase).map_err(|_| {
                CoreError::new(
                    "RECOVERY_PASSPHRASE_ALREADY_SET",
                    "已设置保护口令。请前往「隐私与数据安全」验证当前口令后再修改",
                )
            })?;
            local
        } else {
            encryption::export_key(&config.vault_id, &key, Some(&passphrase))?
        };
        let provider = if config.cloud_key_backup_enabled
            && (config.primary.available() || during_verification)
        {
            Some(self.open_for_verification(&config).await?)
        } else {
            None
        };
        if let Some(provider) = &provider
            && let Some(existing) = provider
                .get_optional(&envelope_object(&config), 8192)
                .await?
        {
            let existing =
                String::from_utf8(existing).map_err(|_| encryption::authentication_error())?;
            if removed_backup(&config, &existing, &key)? {
                // Only an explicit setup can replace a removal marker. Background sync cannot.
                replace_backup(
                    provider.as_ref(),
                    &config,
                    &recovery_signature(&config, &existing)?,
                    &encoded,
                )
                .await?;
            } else {
                verify_envelope(&config, &existing, &key, &passphrase).map_err(|error| {
                    if error.code == "INVALID_PROTECTION_PASSPHRASE" {
                        CoreError::new(
                            "RECOVERY_PASSPHRASE_ALREADY_SET",
                            "云端备份已使用其他保护口令，未覆盖备份。请填写原保护口令",
                        )
                    } else {
                        error
                    }
                })?;
                encoded = existing;
            }
        }
        let value: serde_json::Value = serde_json::from_str(&encoded)?;
        write_json_atomic(&self.data_dir.join("sync/key-envelope.json"), &value)?;
        self.publish_recovery_inner(&config, &encoded, provider.as_deref())
            .await
    }

    pub async fn publish_pending_recovery(&self) -> CoreResult<RecoveryAvailability> {
        let _guard = self.operation_gate.try_lock().map_err(|_| busy())?;
        let config = self.current_config()?;
        self.publish_pending_recovery_inner(&config, None).await
    }

    pub(super) async fn publish_pending_recovery_inner(
        &self,
        config: &SyncConfig,
        provider: Option<&dyn StorageProvider>,
    ) -> CoreResult<RecoveryAvailability> {
        let path = self.data_dir.join("sync/key-envelope.json");
        if !path.exists() {
            return Ok(RecoveryAvailability {
                vault_id: config.vault_id.clone(),
                available_locally: false,
                available_remotely: false,
                message: "尚未设置保护口令".into(),
            });
        }
        let encoded = read_local_envelope(&self.data_dir)?;
        let opened;
        let provider = if config.cloud_key_backup_enabled
            && provider.is_none()
            && config.primary.available()
        {
            opened = self.primary_provider(config).await?;
            Some(opened.as_ref())
        } else {
            provider
        };
        self.publish_recovery_inner(config, &encoded, provider)
            .await
    }

    async fn publish_recovery_inner(
        &self,
        config: &SyncConfig,
        encoded: &str,
        provider: Option<&dyn StorageProvider>,
    ) -> CoreResult<RecoveryAvailability> {
        let (vault, identity) = encryption::recovery_identity(encoded)?;
        let key = self.vault_key(&config.vault_id)?;
        if vault != config.vault_id || identity != encryption::key_identity(&key) {
            return Err(identity_mismatch());
        }
        let Some(provider) = provider.filter(|_| config.cloud_key_backup_enabled) else {
            return Ok(RecoveryAvailability {
                vault_id: vault,
                available_locally: true,
                available_remotely: false,
                message: if config.cloud_key_backup_enabled {
                    "已在本机设置保护口令，启用存储源后会自动备份根秘钥"
                } else {
                    "已在本机设置保护口令，云端秘钥备份已关闭"
                }
                .into(),
            });
        };
        let object = envelope_object(config);
        let candidate: serde_json::Value = serde_json::from_str(encoded)?;
        if let Some(existing) = provider.get_optional(&object, 8192).await? {
            let existing =
                String::from_utf8(existing).map_err(|_| encryption::authentication_error())?;
            self.validate_published_envelope(config, &existing, &candidate, &key)?;
        } else {
            verify_conditional_create(provider, config.primary.prefix.trim_matches('/')).await?;
            let created = provider
                .put_if_absent(&object, serde_json::to_vec(&candidate)?)
                .await?;
            // Always read back. A concurrent different initializer must never be reported as success.
            let published = provider.get_optional(&object, 8192).await?.ok_or_else(|| {
                CoreError::new(
                    "RECOVERY_UPLOAD_UNVERIFIED",
                    "暂时无法读取根秘钥备份，请稍后重试",
                )
            })?;
            let published =
                String::from_utf8(published).map_err(|_| encryption::authentication_error())?;
            self.validate_published_envelope(config, &published, &candidate, &key)?;
            let _ = created;
        }
        self.mark_recovery_published(config, encoded)?;
        Ok(RecoveryAvailability {
            vault_id: vault,
            available_locally: true,
            available_remotely: true,
            message: "根秘钥已加密备份至当前存储源，可在其他设备使用保护口令获取".into(),
        })
    }

    pub(crate) fn remember_cloud_key_backup(&self, encoded: &str) -> CoreResult<()> {
        let config = self.current_config()?;
        let (vault, identity) = encryption::recovery_identity(encoded)?;
        let key = self.vault_key(&config.vault_id)?;
        if vault != config.vault_id || identity != encryption::key_identity(&key) {
            return Err(identity_mismatch());
        }
        write_json_atomic(
            &self.data_dir.join("sync/key-envelope.json"),
            &serde_json::from_str::<serde_json::Value>(encoded)?,
        )?;
        self.mark_recovery_published(&config, encoded)
    }

    #[cfg(not(target_os = "android"))]
    pub(super) async fn finish_first_key_backup(
        &self,
        config: &SyncConfig,
        provider: &dyn StorageProvider,
    ) -> CoreResult<()> {
        if self.recovery_upload_pending(config)? {
            self.publish_pending_recovery_inner(config, Some(provider))
                .await?;
        } else if !self.data_dir.join("sync/key-envelope.json").exists()
            && let Some(receipt) = self
                .workspace()
                .storage_adoption()?
                .filter(|job| job.phase == crate::vault_boot::AdoptionPhase::Ready)
                .and_then(|job| job.verified_key_backup_signature)
            && let Some(bytes) = provider
                .get_optional(&envelope_object(config), 8192)
                .await?
        {
            let encoded =
                String::from_utf8(bytes).map_err(|_| encryption::authentication_error())?;
            if recovery_signature(config, &encoded)? == receipt {
                self.remember_cloud_key_backup(&encoded)?;
            }
        }
        Ok(())
    }

    fn mark_recovery_published(&self, config: &SyncConfig, encoded: &str) -> CoreResult<()> {
        write_json_atomic(
            &self.data_dir.join("sync/recovery-published.json"),
            &serde_json::json!({
                "signature": recovery_signature(config, encoded)?,
                "verifiedAt": chrono::Utc::now().to_rfc3339(),
            }),
        )
    }

    fn validate_published_envelope(
        &self,
        config: &SyncConfig,
        existing: &str,
        candidate: &serde_json::Value,
        key: &[u8; 32],
    ) -> CoreResult<()> {
        let (vault, identity) = encryption::recovery_identity(existing)?;
        if vault != config.vault_id || identity != encryption::key_identity(key) {
            return Err(identity_mismatch());
        }
        let existing: serde_json::Value = serde_json::from_str(existing)?;
        if &existing != candidate {
            return Err(CoreError::new(
                "RECOVERY_PASSPHRASE_ALREADY_SET",
                "云端和本机的根秘钥备份不同，未覆盖云端备份。请重新输入云端备份的保护口令",
            ));
        }
        Ok(())
    }

    pub async fn unlock_with_passphrase(&self, passphrase: String) -> CoreResult<SyncStatus> {
        let _guard = self.operation_gate.try_lock().map_err(|_| busy())?;
        let passphrase = Zeroizing::new(passphrase);
        let config = self.current_config()?;
        let encoded = if !config.primary.available() {
            read_local_envelope(&self.data_dir)?
        } else {
            let bytes = self
                .primary_provider(&config)
                .await?
                .get_optional(&envelope_object(&config), 8192)
                .await?
                .ok_or_else(|| {
                    CoreError::new(
                        "RECOVERY_NOT_CONFIGURED",
                        "当前存储源没有根秘钥备份，请使用根秘钥",
                    )
                })?;
            String::from_utf8(bytes).map_err(|_| encryption::authentication_error())?
        };
        let _ = encryption::recovery_identity(&encoded)?;
        let (vault, key) = encryption::import_key(&encoded, Some(&passphrase))?;
        self.install_recovery_key(&vault, &key)?;
        if config.primary.available() {
            self.remember_cloud_key_backup(&encoded)?;
        }
        self.status()
    }

    pub(super) fn install_recovery_key(
        &self,
        vault_id: &str,
        key: &[u8; 32],
    ) -> CoreResult<SyncStatus> {
        let _guard = self.key_gate.lock().map_err(|_| poisoned())?;
        if let Some(active) = &self.db.vault {
            if active.id != vault_id || &*active.root != key {
                return Err(identity_mismatch());
            }
            active.save(self.secrets.as_ref())?;
            return self.status();
        }
        #[cfg(not(test))]
        return Err(identity_mismatch());
        #[cfg(test)]
        {
            let mut config = self.current_config()?;
            if let Some(previous) = self.secrets.get(&format!("vault-key:{vault_id}"))? {
                let previous = encryption::decode_key(&Zeroizing::new(previous))?;
                if *previous != *key {
                    // Preserve an earlier local key instead of silently destroying access to old exports.
                    self.secrets.set(
                        &format!(
                            "vault-key-history:{vault_id}:{}",
                            encryption::key_identity(&previous)
                        ),
                        &encryption::encode_key(&previous),
                    )?;
                }
            }
            self.secrets.set(
                &format!("vault-key:{vault_id}"),
                &encryption::encode_key(key),
            )?;
            if config.vault_id != vault_id {
                if let Some(credentials) = self
                    .secrets
                    .get(&config.primary.credential_key(&config.vault_id))?
                {
                    self.secrets.set(
                        &config.primary.credential_key(vault_id),
                        &Zeroizing::new(credentials),
                    )?;
                }
                let previous_envelope = self.data_dir.join("sync/key-envelope.json");
                if previous_envelope.exists() {
                    fs::rename(
                        &previous_envelope,
                        self.data_dir.join("sync").join(format!(
                            "previous-key-envelope-{}.json",
                            uuid::Uuid::new_v4()
                        )),
                    )?;
                }
                config.vault_id = vault_id.into();
                config.enabled = false;
                config.local_backup_enabled = false;
                config.cloud_backup_enabled = false;
                self.db
                    .connection
                    .lock()
                    .map_err(|_| poisoned())?
                    .execute_batch(
                        "DELETE FROM core_sync_cursors;
                     DELETE FROM core_plugin_data;
                     DELETE FROM core_meta WHERE key='last_cloud_backup_at';",
                    )?;
            }
            self.persist_config(&config)?;
            self.set_meta("sync_vault_id", vault_id)?;
            *self.config.lock().map_err(|_| poisoned())? = config;
            self.status()
        }
    }
}

pub(super) fn recovery_signature(config: &SyncConfig, encoded: &str) -> CoreResult<String> {
    let canonical: serde_json::Value = serde_json::from_str(encoded)?;
    let mut location = config.primary.provider.recovery_location()?;
    location["prefix"] = serde_json::json!(config.primary.prefix);
    location["vaultId"] = serde_json::json!(config.vault_id);
    location["envelope"] = canonical;
    if !config.primary.id.is_nil() {
        location["storageSourceId"] = serde_json::json!(config.primary.id);
    }
    Ok(hex::encode(Sha256::digest(serde_json::to_vec(&location)?)))
}
