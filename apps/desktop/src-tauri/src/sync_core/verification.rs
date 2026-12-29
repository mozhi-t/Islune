use super::{
    StorageProvider, StorageSourceHealth, SyncConfig, SyncCore, SyncReport, busy, encryption,
    types::{ConfigureSync, DEFAULT_STORAGE_PREFIX},
};
use crate::{
    core::{
        error::{CoreError, CoreResult},
        vault::VaultKey,
    },
    vault_boot::{AdoptionPhase, LocalDataChoice, StorageAdoption, Workspace},
};
use serde::{Deserialize, Serialize};
use uuid::Uuid;
use zeroize::Zeroizing;

pub(crate) type Report<'a> = dyn Fn(&'static str, Option<(usize, usize)>) + Send + Sync + 'a;

#[derive(Debug, Serialize)]
#[serde(
    tag = "state",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(crate) enum VerificationOutcome {
    Ready,
    AlreadyVerified,
    Synced {
        conflicts: usize,
    },
    RecoveryKey {
        vault_id: String,
    },
    ConfirmSync {
        vault_id: String,
        changes_root: bool,
        has_local_data: bool,
    },
    Restarting,
}

impl VerificationOutcome {
    fn from_first_sync(result: SyncReport) -> CoreResult<Self> {
        if let Some(issues) = result.issues {
            return Err(CoreError::new(
                "STORAGE_FIRST_SYNC_INCOMPLETE",
                format!("还有 {} 项未完成。{}", issues.count, issues.first_message),
            ));
        }
        Ok(Self::Synced {
            conflicts: result.conflicts,
        })
    }
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StorageManifest {
    version: u8,
    vault_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    seed: Option<StorageSeed>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StorageSeed {
    owner: String,
    device: Uuid,
    #[serde(default)]
    published: bool,
}

fn initialization_pending() -> CoreError {
    CoreError::new(
        "STORAGE_INITIALIZATION_PENDING",
        "此存储桶的首次同步尚未完成。请在原设备启用该存储源并完成同步后重试。",
    )
}

impl StorageManifest {
    fn require_published(&self) -> CoreResult<()> {
        if self.seed.as_ref().is_some_and(|seed| !seed.published) {
            return Err(initialization_pending());
        }
        Ok(())
    }
}

#[derive(serde::Deserialize)]
#[serde(
    tag = "action",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(crate) enum StorageVerificationRequest {
    Begin,
    RecoveryKey {
        vault_id: String,
        recovery_key: String,
        passphrase: Option<String>,
        use_cloud_passphrase: bool,
    },
    ConfirmSync {
        vault_id: String,
        changes_root: bool,
        local_data: Option<LocalDataChoice>,
    },
    Resume,
    RetryMigration,
    SetPassphrase {
        passphrase: String,
    },
}

#[derive(Serialize)]
pub(crate) struct StorageAdoptionStatus {
    id: Uuid,
    phase: AdoptionPhase,
    message: Option<String>,
    paired: bool,
}

impl SyncCore {
    pub(super) fn workspace(&self) -> Workspace {
        Workspace {
            root: self.data_dir.clone(),
        }
    }

    pub(crate) fn storage_adoption_status(&self) -> CoreResult<Option<StorageAdoptionStatus>> {
        Ok(self
            .workspace()
            .storage_adoption()?
            .map(|task| StorageAdoptionStatus {
                id: task.id,
                phase: task.phase,
                message: task.message,
                paired: task.paired,
            }))
    }

    pub(crate) fn dismiss_storage_adoption(&self, job: Uuid) -> CoreResult<()> {
        self.workspace().dismiss_storage_adoption(job)
    }

    pub(crate) fn retained_databases(&self) -> CoreResult<impl Serialize> {
        self.workspace().retained_databases()
    }

    pub(crate) async fn verify_storage(
        &self,
        job_id: Uuid,
        request: StorageVerificationRequest,
        report: &Report<'_>,
        data_changed: impl FnOnce(),
    ) -> CoreResult<VerificationOutcome> {
        match request {
            StorageVerificationRequest::Begin => {
                let outcome = self.begin_storage_verification(report).await?;
                if matches!(outcome, VerificationOutcome::Synced { .. }) {
                    data_changed();
                }
                Ok(outcome)
            }
            StorageVerificationRequest::RecoveryKey {
                vault_id,
                recovery_key,
                passphrase,
                use_cloud_passphrase,
            } => {
                self.verify_storage_recovery_key(
                    vault_id,
                    recovery_key,
                    passphrase,
                    use_cloud_passphrase,
                    report,
                )
                .await
            }
            StorageVerificationRequest::ConfirmSync {
                vault_id,
                changes_root: true,
                local_data,
            } => {
                self.prepare_storage_adoption(job_id, vault_id, local_data, report)
                    .await
            }
            StorageVerificationRequest::ConfirmSync {
                vault_id,
                changes_root: false,
                ..
            } => {
                if self.current_config()?.vault_id != vault_id {
                    return Err(encryption::authentication_error());
                }
                let result = self.first_storage_sync(false, report).await;
                data_changed();
                VerificationOutcome::from_first_sync(result?)
            }
            StorageVerificationRequest::RetryMigration => {
                let _guard = self.operation_gate.try_lock().map_err(|_| busy())?;
                self.workspace().retry_paired_adoption(job_id)?;
                Ok(VerificationOutcome::Restarting)
            }
            StorageVerificationRequest::Resume => {
                let workspace = self.workspace();
                let task = workspace
                    .storage_adoption()?
                    .filter(|task| task.id == job_id && task.phase == AdoptionPhase::Ready)
                    .ok_or_else(|| {
                        CoreError::new("VAULT_ADOPTION_UNAVAILABLE", "当前没有可继续的迁移任务")
                    })?;
                let result = self
                    .first_storage_sync(task.merges_local_data(), report)
                    .await;
                data_changed();
                let outcome = VerificationOutcome::from_first_sync(result?)?;
                workspace.complete_storage_adoption(task.id)?;
                Ok(outcome)
            }
            StorageVerificationRequest::SetPassphrase { passphrase } => {
                report("passphrase", None);
                self.set_verified_recovery_passphrase(passphrase).await?;
                Ok(VerificationOutcome::Ready)
            }
        }
    }

    pub(super) async fn begin_storage_verification(
        &self,
        report: &Report<'_>,
    ) -> CoreResult<VerificationOutcome> {
        let _guard = self.operation_gate.try_lock().map_err(|_| busy())?;
        let mut config = self.current_config()?;
        self.runtime
            .lock()
            .map_err(|_| super::poisoned())?
            .verified_key_backup_signature = None;
        if config.primary.verified() {
            return Ok(VerificationOutcome::AlreadyVerified);
        }
        let result = async {
            report("connection", None);
            let provider = self.probe_connection(&config).await?;
            report("bucket", None);
            let objects = provider.list("").await?;
            if objects.is_empty() {
                config.primary.prefix = DEFAULT_STORAGE_PREFIX.into();
            } else {
                discover_bucket_prefix(&mut config, &objects)?;
            }
            let (remote, registered) = read_bucket(provider.as_ref(), &config, &objects).await?;
            if config.primary.prefix != self.current_config()?.primary.prefix {
                self.save_configuration(ConfigureSync::settings(config.clone()), false)?;
                config = self.current_config()?;
            }
            let queued_seed = self.db.storage_seed_device()?;
            let initializing = registered
                .as_ref()
                .and_then(|marker| marker.seed.as_ref())
                .is_some_and(|seed| {
                    !seed.published
                        || queued_seed.as_deref() == Some(seed.device.to_string().as_str())
                });
            if let Some(vault_id) = remote.as_ref().filter(|_| !initializing) {
                if vault_id == &config.vault_id {
                    report("key", None);
                    let key = self.vault_key(vault_id)?;
                    if !self
                        .authenticate_remote_key(provider.as_ref(), &config, &key)
                        .await?
                    {
                        return Err(encryption::authentication_error());
                    }
                    report("syncCheck", None);
                    let directory = format!("{}/changes/", super::vault_prefix(&config));
                    let streams = provider.directories(&directory).await?;
                    if let Some(seed) = registered.as_ref().and_then(|marker| marker.seed.as_ref())
                    {
                        let local_stream = format!("{directory}{}/", self.status()?.device_id);
                        self.db.join_storage_namespace(
                            &seed.device.to_string(),
                            streams.contains(&local_stream),
                        )?;
                    }
                    return Ok(VerificationOutcome::ConfirmSync {
                        vault_id: vault_id.clone(),
                        changes_root: false,
                        has_local_data: false,
                    });
                }
                self.require_no_storage_merge()?;
                return Ok(VerificationOutcome::RecoveryKey {
                    vault_id: vault_id.clone(),
                });
            }
            self.require_no_storage_merge()?;
            report("initialize", None);
            let device = self
                .initialize_storage(
                    provider.as_ref(),
                    &config,
                    registered,
                    objects.is_empty(),
                    report,
                )
                .await?;
            VerificationOutcome::from_first_sync(
                self.sync_new_storage_source(provider.as_ref(), &device, report)
                    .await?,
            )
        }
        .await;
        match &result {
            Ok(VerificationOutcome::ConfirmSync {
                changes_root: false,
                ..
            }) => {
                self.record_storage_verification(&mut config, StorageSourceHealth::Healthy)?;
            }
            Err(error) => {
                config = self.current_config()?;
                self.record_storage_verification(&mut config, super::storage_source_failure(error))?
            }
            _ => {}
        }
        result
    }

    async fn initialize_storage(
        &self,
        provider: &dyn StorageProvider,
        config: &SyncConfig,
        registered: Option<StorageManifest>,
        empty: bool,
        report: &Report<'_>,
    ) -> CoreResult<String> {
        let local = self.status()?.device_id;
        let key = self.vault_key(&config.vault_id)?;
        let manifest = match registered {
            Some(manifest) if manifest.vault_id == config.vault_id => manifest,
            Some(_) => return Err(initialization_pending()),
            None if empty => {
                let manifest = StorageManifest {
                    version: 1,
                    vault_id: config.vault_id.clone(),
                    seed: Some(StorageSeed {
                        owner: local.clone(),
                        device: Uuid::new_v4(),
                        published: false,
                    }),
                };
                if !provider
                    .put_if_absent(&marker_path(config), serde_json::to_vec(&manifest)?)
                    .await?
                {
                    return Err(initialization_pending());
                }
                manifest
            }
            None => return Err(foreign_bucket()),
        };
        let seed = manifest.seed.ok_or_else(initialization_pending)?;
        let device = seed.device.to_string();
        let queued = self.db.storage_seed_device()?.as_deref() == Some(device.as_str());
        if !queued && (seed.published || (local != seed.owner && local != device)) {
            return Err(initialization_pending());
        }
        self.verify_remote_key(provider, config, &key).await?;
        report("syncCheck", None);
        let streams = provider
            .directories(&format!("{}/changes/", super::vault_prefix(config)))
            .await?;
        if !queued && local != device && !streams.is_empty() {
            return Err(CoreError::new(
                "STORAGE_BUCKET_CHANGED",
                "存储桶在初始化期间出现了其他同步记录，请重新选择存储桶。",
            ));
        }
        report("seed", None);
        self.db.queue_storage_seed(&device)?;
        Ok(device)
    }

    pub(super) async fn check_storage_seed(
        &self,
        provider: &dyn StorageProvider,
        config: &SyncConfig,
        device: &str,
    ) -> CoreResult<()> {
        read_seed_manifest(provider, config, device).await?;
        Ok(())
    }

    pub(super) async fn publish_storage_seed(
        &self,
        provider: &dyn StorageProvider,
        config: &SyncConfig,
        device: &str,
    ) -> CoreResult<()> {
        let mut manifest = read_seed_manifest(provider, config, device).await?;
        let seed = manifest.seed.as_mut().ok_or_else(foreign_bucket)?;
        if !seed.published {
            seed.published = true;
            provider
                .put(&marker_path(config), serde_json::to_vec(&manifest)?)
                .await?;
        }
        Ok(())
    }

    pub(super) async fn verify_storage_recovery_key(
        &self,
        vault_id: String,
        recovery_key: String,
        passphrase: Option<String>,
        use_cloud_passphrase: bool,
        report: &Report<'_>,
    ) -> CoreResult<VerificationOutcome> {
        let _guard = self.operation_gate.try_lock().map_err(|_| busy())?;
        report("key", None);
        let input = Zeroizing::new(recovery_key);
        let passphrase = passphrase.map(Zeroizing::new);
        let mut config = self.current_config()?;
        let provider = self.open_for_verification(&config).await?;
        report("bucket", None);
        if established_vault(provider.as_ref(), &config)
            .await?
            .as_deref()
            != Some(&vault_id)
        {
            return Err(foreign_bucket());
        }
        report("key", None);
        let encoded = if use_cloud_passphrase {
            let path = super::recovery::envelope_object(&config);
            let bytes = provider.get_optional(&path, 8192).await?.ok_or_else(|| {
                CoreError::new(
                    "RECOVERY_NOT_CONFIGURED",
                    "当前存储源没有根秘钥备份，请输入根秘钥",
                )
            })?;
            Zeroizing::new(
                String::from_utf8(bytes).map_err(|_| encryption::authentication_error())?,
            )
        } else {
            input
        };
        if use_cloud_passphrase {
            encryption::recovery_identity(&encoded)?;
        }
        let (id, root) = encryption::import_key(
            encoded.trim(),
            passphrase.as_ref().map(|value| value.as_str()),
        )?;
        if id != vault_id {
            return Err(encryption::authentication_error());
        }
        let key = VaultKey::new(id, root)?;
        let mut remote = config.clone();
        remote.vault_id = key.id.clone();
        if !self
            .authenticate_remote_key(provider.as_ref(), &remote, &key.root)
            .await?
        {
            return Err(encryption::authentication_error());
        }
        report("syncCheck", None);
        provider
            .directories(&format!("{}/changes/", super::vault_prefix(&remote)))
            .await?;
        report("checkRoot", None);
        let active = self
            .db
            .vault
            .as_ref()
            .ok_or_else(encryption::authentication_error)?;
        let changes_root = active.id != key.id;
        if let Some(saved) = self.secrets.get(&format!("vault-key:{}", key.id))?
            && *encryption::decode_key(&Zeroizing::new(saved))? != *key.root
        {
            return Err(encryption::authentication_error());
        }
        if !changes_root && active.root != key.root {
            return Err(encryption::authentication_error());
        }
        key.save(self.secrets.as_ref())?;
        // Never install another vault's envelope in the current workspace. Only
        // an authenticated cloud copy may be recovered after the user confirms.
        let receipt = (changes_root && use_cloud_passphrase)
            .then(|| super::recovery::recovery_signature(&remote, &encoded))
            .transpose()?;
        self.runtime
            .lock()
            .map_err(|_| super::poisoned())?
            .verified_key_backup_signature = receipt;
        if !changes_root {
            self.record_storage_verification(&mut config, StorageSourceHealth::Healthy)?;
            if use_cloud_passphrase {
                self.remember_cloud_key_backup(&encoded)?;
            }
        }
        Ok(VerificationOutcome::ConfirmSync {
            vault_id: key.id,
            changes_root,
            has_local_data: changes_root && self.db.has_local_plugin_data()?,
        })
    }

    pub(super) async fn prepare_storage_adoption(
        &self,
        job_id: Uuid,
        vault_id: String,
        local_data: Option<LocalDataChoice>,
        report: &Report<'_>,
    ) -> CoreResult<VerificationOutcome> {
        let _guard = self.operation_gate.try_lock().map_err(|_| busy())?;
        self.require_no_storage_merge()?;
        report("checkRoot", None);
        let config = self.current_config()?;
        if config.vault_id == vault_id {
            return Err(CoreError::new(
                "VAULT_ALREADY_ACTIVE",
                "当前数据库已使用此根秘钥",
            ));
        }
        let active = self
            .db
            .vault
            .as_ref()
            .ok_or_else(encryption::authentication_error)?;
        let key = VaultKey::load(self.secrets.as_ref(), &vault_id)?;
        let provider = self.open_for_verification(&config).await?;
        if established_vault(provider.as_ref(), &config)
            .await?
            .as_deref()
            != Some(&vault_id)
        {
            return Err(foreign_bucket());
        }
        let credentials = config
            .primary
            .credentials(self.secrets.as_ref(), &active.id)?;
        let mut remote = config;
        remote.vault_id = key.id.clone();
        remote.primary.enabled = false;
        remote.primary.verification = StorageSourceHealth::Healthy;
        if !self
            .authenticate_remote_key(provider.as_ref(), &remote, &key.root)
            .await?
        {
            return Err(encryption::authentication_error());
        }
        if local_data.is_none() && self.db.has_local_plugin_data()? {
            return Ok(VerificationOutcome::ConfirmSync {
                vault_id,
                changes_root: true,
                has_local_data: true,
            });
        }
        let slot = remote.primary.credential_key(&key.id);
        report("changeRoot", None);
        let mut adoption = StorageAdoption::new(
            job_id,
            active.id.clone(),
            remote,
            local_data.unwrap_or_default(),
        );
        adoption.verified_key_backup_signature = self
            .runtime
            .lock()
            .map_err(|_| super::poisoned())?
            .verified_key_backup_signature
            .clone();
        self.commit_credentials(&slot, Some(&credentials), || {
            self.workspace().queue_storage_adoption(adoption)
        })?;
        Ok(VerificationOutcome::Restarting)
    }

    pub(super) async fn join_bootstrap_namespace(
        &self,
        provider: &dyn StorageProvider,
        config: &SyncConfig,
    ) -> CoreResult<()> {
        let Some(bytes) = provider.get_optional(&marker_path(config), 1024).await? else {
            return Ok(());
        };
        let manifest: StorageManifest =
            serde_json::from_slice(&bytes).map_err(|_| foreign_bucket())?;
        if manifest.version != 1 || manifest.vault_id != config.vault_id {
            return Err(foreign_bucket());
        }
        manifest.require_published()?;
        if let Some(seed) = manifest.seed {
            self.db
                .join_storage_namespace(&seed.device.to_string(), false)?;
        }
        Ok(())
    }
}

fn prefix(config: &SyncConfig) -> String {
    let prefix = config.primary.prefix.trim_matches('/');
    if prefix.is_empty() {
        String::new()
    } else {
        format!("{prefix}/")
    }
}

fn marker_path(config: &SyncConfig) -> String {
    format!("{}metadata/storage-vault.json", prefix(config))
}

fn foreign_bucket() -> CoreError {
    CoreError::new(
        "STORAGE_BUCKET_LAYOUT",
        "存储桶含有其他数据或多个 Islune 目录。请创建空桶，或选择只供 Islune 使用的存储桶",
    )
}

pub(super) async fn established_vault(
    provider: &dyn StorageProvider,
    config: &SyncConfig,
) -> CoreResult<Option<String>> {
    let objects = provider.list("").await?;
    let (vault, manifest) = read_bucket(provider, config, &objects).await?;
    if let Some(manifest) = manifest {
        manifest.require_published()?;
    }
    Ok(vault)
}

async fn read_bucket(
    provider: &dyn StorageProvider,
    config: &SyncConfig,
    objects: &[String],
) -> CoreResult<(Option<String>, Option<StorageManifest>)> {
    let remote = storage_vault(config, objects)?;
    let marker = marker_path(config);
    if !objects.contains(&marker) {
        return Ok((remote, None));
    }
    let manifest: StorageManifest = serde_json::from_slice(&provider.get(&marker, 1024).await?)
        .map_err(|_| foreign_bucket())?;
    if manifest.version != 1
        || Uuid::parse_str(&manifest.vault_id).is_err()
        || remote.as_ref().is_some_and(|id| id != &manifest.vault_id)
    {
        return Err(foreign_bucket());
    }
    Ok((remote, Some(manifest)))
}

async fn read_seed_manifest(
    provider: &dyn StorageProvider,
    config: &SyncConfig,
    device: &str,
) -> CoreResult<StorageManifest> {
    let bytes = provider
        .get_optional(&marker_path(config), 1024)
        .await?
        .ok_or_else(foreign_bucket)?;
    let manifest: StorageManifest = serde_json::from_slice(&bytes).map_err(|_| foreign_bucket())?;
    if manifest.version != 1
        || manifest.vault_id != config.vault_id
        || !manifest
            .seed
            .as_ref()
            .is_some_and(|seed| seed.device.to_string() == device)
    {
        return Err(foreign_bucket());
    }
    Ok(manifest)
}

pub(super) fn discover_bucket_prefix(
    config: &mut SyncConfig,
    objects: &[String],
) -> CoreResult<()> {
    if storage_vault(config, objects).is_ok() {
        return Ok(());
    }
    // Old clients supported custom prefixes; the object paths are authenticated
    // as part of the ciphertext, so existing objects must stay at those paths.
    let first = objects.first().ok_or_else(foreign_bucket)?;
    let mut offset = 0;
    let mut candidates = Vec::new();
    for segment in first.split('/') {
        let path = first.get(offset + segment.len() + 1..).unwrap_or_default();
        if (segment == "metadata" && matches!(path, "storage-vault.json" | "key-envelope.json"))
            || (Uuid::parse_str(segment).is_ok() && known_storage_path(path))
        {
            candidates.push(first[..offset].trim_end_matches('/'));
        }
        offset += segment.len() + 1;
    }
    let mut candidate = config.clone();
    for value in candidates.into_iter().rev() {
        candidate.primary.prefix = value.into();
        if super::validate_config(&candidate).is_ok() && storage_vault(&candidate, objects).is_ok()
        {
            config.primary.prefix = candidate.primary.prefix;
            return Ok(());
        }
    }
    Err(foreign_bucket())
}

fn known_storage_path(path: &str) -> bool {
    super::pairing::object_expiry(path).is_some()
        || path
            .strip_prefix("metadata/connection-tests/")
            .is_some_and(|name| Uuid::parse_str(name).is_ok())
        || (path.starts_with("backups/") && path.ends_with(".islune-backup"))
        || path
            .strip_prefix("snapshots/")
            .is_some_and(super::bootstrap::is_snapshot_name)
        || (path.ends_with(".enc")
            && [
                "metadata/key-checks/",
                "backups/",
                "changes/",
                "attachments/catalogs/",
                "attachments/manifests/",
                "attachments/objects/",
                "attachments/chunks/",
                "plugin-data/catalogs/",
                "plugin-data/chunks/",
            ]
            .iter()
            .any(|start| path.starts_with(start)))
}

fn storage_vault(config: &SyncConfig, objects: &[String]) -> CoreResult<Option<String>> {
    let prefix = prefix(config);
    let mut vault = None;
    for key in objects {
        let Some((id, path)) = key
            .strip_prefix(&prefix)
            .and_then(|path| path.split_once('/'))
        else {
            return Err(foreign_bucket());
        };
        if id == "metadata" && matches!(path, "storage-vault.json" | "key-envelope.json") {
            continue;
        }
        if Uuid::parse_str(id).is_err()
            || !known_storage_path(path)
            || vault.is_some_and(|previous| previous != id)
        {
            return Err(foreign_bucket());
        }
        vault = Some(id);
    }
    Ok(vault.map(str::to_owned))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_accepts_objects_in_one_islune_directory() {
        let config = SyncConfig {
            primary: super::super::StorageSource {
                prefix: "personal".into(),
                ..Default::default()
            },
            ..SyncConfig::default()
        };
        let vault = &config.vault_id;
        assert!(storage_vault(&config, &[]).unwrap().is_none());
        let marker = marker_path(&config);
        let local = format!("personal/{vault}/metadata/key-checks/device.enc");
        assert_eq!(
            storage_vault(&config, &[marker, local.clone()])
                .unwrap()
                .as_deref(),
            Some(vault.as_str())
        );
        assert!(storage_vault(&config, &[local.clone(), "outside/photo.jpg".into()]).is_err());
        assert!(
            storage_vault(
                &config,
                &[
                    local,
                    format!("personal/{}/changes/device/log.enc", Uuid::new_v4())
                ]
            )
            .is_err()
        );
    }

    #[test]
    fn discovers_only_a_single_legacy_prefix_without_redirecting_mixed_buckets() {
        let mut config = SyncConfig::default();
        let vault = config.vault_id.clone();
        let objects = [
            format!("old/personal/{vault}/metadata/key-checks/device.enc"),
            "old/personal/metadata/key-envelope.json".into(),
        ];
        discover_bucket_prefix(&mut config, &objects).unwrap();
        assert_eq!(config.primary.prefix, "old/personal");
        assert!(
            discover_bucket_prefix(
                &mut config,
                &[
                    objects[0].clone(),
                    format!("islune/{vault}/metadata/key-checks/device.enc")
                ],
            )
            .is_err()
        );
        assert_eq!(config.primary.prefix, "old/personal");
        discover_bucket_prefix(&mut config, &[format!("{vault}/changes/device/log.enc")]).unwrap();
        assert!(config.primary.prefix.is_empty());
    }
}
