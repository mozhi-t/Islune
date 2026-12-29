//! Authenticate a change separately from initial setup. The WebView discards the
//! old passphrase immediately. Only one short-lived, single-use approval exists.
use super::{
    CoreError, CoreResult, SyncConfig, SyncCore, busy, changed_backup, encryption, envelope_object,
    identity_mismatch, poisoned, read_local_envelope, recovery_signature, removed_backup,
    replace_backup, verify_envelope, write_json_atomic,
};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    time::{Duration, Instant},
};
use uuid::Uuid;
use zeroize::Zeroizing;

#[derive(Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
enum Scope {
    Local,
    Pending,
    Cloud,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PassphraseVerification {
    pub(crate) verification_id: Uuid,
    scope: Scope,
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
pub(crate) enum PassphraseChange {
    Change { passphrase: String },
    Delete,
}

pub(in crate::core::sync_core) struct Authorization {
    id: Uuid,
    expires: Instant,
    local_signature: String,
    remote_signature: Option<String>,
    cloud_enabled: bool,
    scope: Scope,
}

fn expired() -> CoreError {
    CoreError::new(
        "PASSPHRASE_VERIFICATION_REQUIRED",
        "验证已失效，请重新验证当前保护口令",
    )
}

fn cloud_active(config: &SyncConfig) -> bool {
    config.cloud_key_backup_enabled && config.primary.available()
}

impl SyncCore {
    pub(crate) async fn verify_passphrase(
        &self,
        vault_id: &str,
        passphrase: String,
    ) -> CoreResult<PassphraseVerification> {
        let passphrase = Zeroizing::new(passphrase);
        let _guard = self.operation_gate.try_lock().map_err(|_| busy())?;
        self.runtime
            .lock()
            .map_err(|_| poisoned())?
            .passphrase_authorization = None;
        let config = self.current_config()?;
        if config.vault_id != vault_id {
            return Err(identity_mismatch());
        }
        let key = self.vault_key(vault_id)?;
        let local = read_local_envelope(&self.data_dir)?;
        let (id, fingerprint) = encryption::recovery_identity(&local)?;
        if id != vault_id || fingerprint != encryption::key_identity(&key) {
            return Err(identity_mismatch());
        }
        let local_signature = recovery_signature(&config, &local)?;
        let mut remote_signature = None;
        let mut scope = Scope::Local;
        let mut current = local;
        if cloud_active(&config) {
            scope = Scope::Pending;
            let provider = self.primary_provider(&config).await?;
            if let Some(bytes) = provider
                .get_optional(&envelope_object(&config), 8192)
                .await?
            {
                let remote =
                    String::from_utf8(bytes).map_err(|_| encryption::authentication_error())?;
                remote_signature = Some(recovery_signature(&config, &remote)?);
                if !removed_backup(&config, &remote, &key)? {
                    // A different device may have rotated the protection since our last receipt.
                    // Only the current cloud passphrase can authorize a cloud change.
                    scope = Scope::Cloud;
                    current = remote;
                }
            }
        }
        verify_envelope(&config, &current, &key, &passphrase)?;
        let verification_id = Uuid::new_v4();
        self.runtime
            .lock()
            .map_err(|_| poisoned())?
            .passphrase_authorization = Some(Authorization {
            id: verification_id,
            expires: Instant::now() + Duration::from_secs(300),
            local_signature,
            remote_signature,
            cloud_enabled: config.cloud_key_backup_enabled,
            scope,
        });
        Ok(PassphraseVerification {
            verification_id,
            scope,
        })
    }

    pub(crate) async fn update_passphrase(
        &self,
        verification_id: Uuid,
        change: PassphraseChange,
    ) -> CoreResult<()> {
        let new_passphrase = match change {
            PassphraseChange::Change { passphrase } => Some(Zeroizing::new(passphrase)),
            PassphraseChange::Delete => None,
        };
        let _guard = self.operation_gate.try_lock().map_err(|_| busy())?;
        let approval = self
            .runtime
            .lock()
            .map_err(|_| poisoned())?
            .passphrase_authorization
            .take()
            .filter(|auth| auth.id == verification_id && auth.expires > Instant::now())
            .ok_or_else(expired)?;
        let config = self.current_config()?;
        let local = read_local_envelope(&self.data_dir)?;
        if recovery_signature(&config, &local)? != approval.local_signature
            || config.cloud_key_backup_enabled != approval.cloud_enabled
            || cloud_active(&config) != (approval.scope != Scope::Local)
        {
            return Err(expired());
        }
        let key = self.vault_key(&config.vault_id)?;
        let updated = new_passphrase
            .as_ref()
            .map(|password| encryption::export_key(&config.vault_id, &key, Some(password)))
            .transpose()?;

        if cloud_active(&config) {
            let provider = self.primary_provider(&config).await?;
            match (approval.remote_signature.as_deref(), updated.as_deref()) {
                (Some(expected), Some(value)) => {
                    replace_backup(provider.as_ref(), &config, expected, value).await?;
                }
                (Some(expected), None) if approval.scope == Scope::Cloud => {
                    // Replacing with a keyless marker prevents a stale offline device from
                    // recreating the deleted backup with a conditional create.
                    let removed = serde_json::json!({
                        "format": encryption::REMOVED_RECOVERY_FORMAT,
                        "vault_id": config.vault_id,
                        "key_id": encryption::key_identity(&key),
                        "revision": Uuid::new_v4(),
                    });
                    replace_backup(provider.as_ref(), &config, expected, &removed.to_string())
                        .await?;
                }
                (None, Some(value)) => {
                    self.publish_recovery_inner(&config, value, Some(provider.as_ref()))
                        .await?;
                }
                (_, None) => {
                    // An initially missing (or already removed) backup must still be absent.
                    let current = provider
                        .get_optional(&envelope_object(&config), 8192)
                        .await?
                        .map(|bytes| {
                            let value = std::str::from_utf8(&bytes)
                                .map_err(|_| encryption::authentication_error())?;
                            recovery_signature(&config, value)
                        })
                        .transpose()?;
                    if current != approval.remote_signature {
                        return Err(changed_backup());
                    }
                }
            }
        }

        let path = self.data_dir.join("sync/key-envelope.json");
        if let Some(updated) = updated {
            let value: serde_json::Value = serde_json::from_str(&updated)?;
            write_json_atomic(&path, &value)?;
            if cloud_active(&config) {
                self.mark_recovery_published(&config, &updated)?;
            }
        } else {
            fs::remove_file(path)?;
            // A receipt alone contains no usable key and cannot enable recovery.
            let _ = fs::remove_file(self.data_dir.join("sync/recovery-published.json"));
        }
        Ok(())
    }
}
