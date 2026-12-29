use super::provider::StorageProvider;
use super::{
    super::error::{CoreError, CoreResult},
    RecoveryAvailability, SyncConfig, SyncCore, SyncStatus, busy, encryption, poisoned,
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
        let bytes = bytes
            .ok_or_else(|| CoreError::new("RECOVERY_NOT_CONFIGURED", "此存储桶尚未上传恢复口令"))?;
        return String::from_utf8(bytes).map_err(|_| encryption::authentication_error());
    }
    use std::io::Read;
    let mut value = String::new();
    fs::File::open(root.join("sync/key-envelope.json"))
        .map_err(|_| CoreError::new("RECOVERY_NOT_CONFIGURED", "本地没有恢复口令文件"))?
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
                "存储服务没有正确执行条件创建，未上传恢复口令，请保存独立恢复密钥",
            ));
        }
        Ok(())
    }
    .await;
    let _ = provider.delete(&object).await;
    tested
}

fn identity_mismatch() -> CoreError {
    CoreError::new(
        "RECOVERY_VAULT_MISMATCH",
        "此存储路径已绑定另一个数据库或密钥，未覆盖远端恢复信息；请导入正确恢复密钥或选择不同路径",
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

    pub(super) fn recovery_upload_pending(&self, config: &SyncConfig) -> CoreResult<bool> {
        let path = self.data_dir.join("sync/key-envelope.json");
        if !path.exists() {
            return Ok(false);
        }
        let encoded = fs::read_to_string(path)?;
        let signature = recovery_signature(config, &encoded)?;
        let marker = fs::read(self.data_dir.join("sync/recovery-published.json"))
            .ok()
            .and_then(|bytes| serde_json::from_slice::<serde_json::Value>(&bytes).ok());
        Ok(marker
            .as_ref()
            .and_then(|value| value["signature"].as_str())
            != Some(signature.as_str()))
    }
    pub async fn set_recovery_passphrase(
        &self,
        passphrase: String,
    ) -> CoreResult<RecoveryAvailability> {
        self.set_recovery_passphrase_inner(passphrase, false).await
    }

    #[cfg(not(target_os = "android"))]
    pub(super) async fn set_verified_recovery_passphrase(
        &self,
        passphrase: String,
    ) -> CoreResult<RecoveryAvailability> {
        self.set_recovery_passphrase_inner(passphrase, true).await
    }

    async fn set_recovery_passphrase_inner(
        &self,
        passphrase: String,
        during_verification: bool,
    ) -> CoreResult<RecoveryAvailability> {
        let _guard = self.operation_gate.try_lock().map_err(|_| busy())?;
        let passphrase = Zeroizing::new(passphrase);
        let config = self.current_config()?;
        if during_verification && (!config.primary.verified() || passphrase.chars().count() < 12) {
            return Err(CoreError::new(
                "RECOVERY_PASSPHRASE_NOT_READY",
                "请先验证存储源，并填写至少 12 个字符的恢复口令",
            ));
        }
        let key = self.vault_key(&config.vault_id)?;
        let mut encoded = encryption::export_key(&config.vault_id, &key, Some(&passphrase))?;
        let provider = if config.primary.available() || during_verification {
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
            let (vault, identity) = encryption::recovery_identity(&existing)?;
            if vault != config.vault_id || identity != encryption::key_identity(&key) {
                return Err(identity_mismatch());
            }
            let (_, unwrapped) =
                encryption::import_key(&existing, Some(&passphrase)).map_err(|_| {
                    CoreError::new(
                        "RECOVERY_PASSPHRASE_ALREADY_SET",
                        "云端已设置其他恢复口令，不能覆盖；请使用原口令解锁或保留独立恢复密钥",
                    )
                })?;
            if *unwrapped != *key {
                return Err(identity_mismatch());
            }
            encoded = existing;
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
                message: "尚未设置恢复口令".into(),
            });
        }
        let encoded = fs::read_to_string(path)?;
        let opened;
        let provider = if provider.is_none() && config.primary.available() {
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
        let Some(provider) = provider else {
            return Ok(RecoveryAvailability {
                vault_id: vault,
                available_locally: true,
                available_remotely: false,
                message: "恢复口令已在本机设置；连接对象存储并成功上传后，才能仅凭口令在新设备恢复"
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
                    "恢复口令对象尚不可读取，不能确认云端可恢复，请稍后重试",
                )
            })?;
            let published =
                String::from_utf8(published).map_err(|_| encryption::authentication_error())?;
            self.validate_published_envelope(config, &published, &candidate, &key)?;
            let _ = created;
        }
        write_json_atomic(
            &self.data_dir.join("sync/recovery-published.json"),
            &serde_json::json!({"signature":recovery_signature(config,encoded)?,"verifiedAt":chrono::Utc::now().to_rfc3339()}),
        )?;
        Ok(RecoveryAvailability {
            vault_id: vault,
            available_locally: true,
            available_remotely: true,
            message: "恢复口令已安全上传，可在新设备配置同一存储路径后仅凭口令解锁".into(),
        })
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
                "云端恢复口令与本机待上传口令不同，未覆盖远端；请使用已设置的口令解锁",
            ));
        }
        Ok(())
    }

    pub async fn unlock_with_passphrase(&self, passphrase: String) -> CoreResult<SyncStatus> {
        let _guard = self.operation_gate.try_lock().map_err(|_| busy())?;
        let passphrase = Zeroizing::new(passphrase);
        let config = self.current_config()?;
        let encoded = if !config.primary.available() {
            fs::read_to_string(self.data_dir.join("sync/key-envelope.json")).map_err(|_| {
                CoreError::new(
                    "RECOVERY_NOT_CONFIGURED",
                    "此设备没有本地恢复口令，请先配置原设备使用的对象存储路径",
                )
            })?
        } else {
            let bytes = self
                .primary_provider(&config)
                .await?
                .get_optional(&envelope_object(&config), 8192)
                .await?
                .ok_or_else(|| {
                    CoreError::new(
                        "RECOVERY_NOT_CONFIGURED",
                        "此存储路径尚未上传恢复口令，请使用独立恢复密钥",
                    )
                })?;
            String::from_utf8(bytes).map_err(|_| encryption::authentication_error())?
        };
        let _ = encryption::recovery_identity(&encoded)?;
        let (vault, key) = encryption::import_key(&encoded, Some(&passphrase))?;
        let status = self.install_recovery_key(&vault, &key)?;
        write_json_atomic(
            &self.data_dir.join("sync/key-envelope.json"),
            &serde_json::from_str::<serde_json::Value>(&encoded)?,
        )?;
        Ok(status)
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

fn recovery_signature(config: &SyncConfig, encoded: &str) -> CoreResult<String> {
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
