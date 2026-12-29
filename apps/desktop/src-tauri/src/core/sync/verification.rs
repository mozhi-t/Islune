use super::{
    StorageSourceHealth, SyncConfig, SyncReport, SyncService, busy, encryption,
    provider::S3Provider,
    types::{ConfigureSync, DEFAULT_STORAGE_PREFIX},
};
use crate::{
    core::{
        error::{CoreError, CoreResult},
        vault::VaultKey,
    },
    vault_boot::{LocalDataChoice, StorageAdoption, Workspace},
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
    pub(crate) fn from_first_sync(result: SyncReport) -> CoreResult<Self> {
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

impl SyncService {
    pub(crate) async fn begin_storage_verification(
        &self,
        report: &Report<'_>,
    ) -> CoreResult<VerificationOutcome> {
        let _guard = self.operation_gate.try_lock().map_err(|_| busy())?;
        let mut config = self.current_config()?;
        if config.storage_source_verified() {
            return Ok(VerificationOutcome::AlreadyVerified);
        }
        let result = async {
            report("connection", None);
            self.probe_connection(&config).await?;
            let provider = self.storage_provider(&config).await?;
            report("bucket", None);
            let objects = provider.list("").await?;
            if objects.is_empty() {
                config.prefix = DEFAULT_STORAGE_PREFIX.into();
            } else {
                discover_bucket_prefix(&mut config, &objects)?;
            }
            let (remote, registered) = read_bucket(&provider, &config, &objects).await?;
            if config.prefix != self.current_config()?.prefix {
                self.save_configuration(
                    ConfigureSync {
                        config: config.clone(),
                        access_key: None,
                        secret_key: None,
                    },
                    false,
                )?;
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
                        .authenticate_remote_key(&provider, &config, &key)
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
                .initialize_storage(&provider, &config, registered, objects.is_empty(), report)
                .await?;
            VerificationOutcome::from_first_sync(
                self.sync_new_storage_source(&device, report).await?,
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
        provider: &S3Provider,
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
        provider: &S3Provider,
        config: &SyncConfig,
        device: &str,
    ) -> CoreResult<()> {
        read_seed_manifest(provider, config, device).await?;
        Ok(())
    }

    pub(super) async fn publish_storage_seed(
        &self,
        provider: &S3Provider,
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

    pub(crate) async fn verify_storage_recovery_key(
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
        let provider = self.storage_provider(&config).await?;
        report("bucket", None);
        if established_vault(&provider, &config).await?.as_deref() != Some(&vault_id) {
            return Err(foreign_bucket());
        }
        report("key", None);
        let encoded = if use_cloud_passphrase {
            let path = super::recovery::envelope_object(&config);
            let bytes = provider.get_optional(&path, 8192).await?.ok_or_else(|| {
                CoreError::new(
                    "RECOVERY_NOT_CONFIGURED",
                    "该存储桶没有云端恢复口令，请使用恢复密钥",
                )
            })?;
            Zeroizing::new(
                String::from_utf8(bytes).map_err(|_| encryption::authentication_error())?,
            )
        } else {
            input
        };
        if encoded.len() > 8192 {
            return Err(encryption::authentication_error());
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
            .authenticate_remote_key(&provider, &remote, &key.root)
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
        if !changes_root {
            self.record_storage_verification(&mut config, StorageSourceHealth::Healthy)?;
        }
        Ok(VerificationOutcome::ConfirmSync {
            vault_id: key.id,
            changes_root,
            has_local_data: changes_root && self.db.has_local_plugin_data()?,
        })
    }

    pub(crate) async fn prepare_storage_adoption(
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
                "当前数据库已使用此密钥",
            ));
        }
        let active = self
            .db
            .vault
            .as_ref()
            .ok_or_else(encryption::authentication_error)?;
        let key = VaultKey::load(self.secrets.as_ref(), &vault_id)?;
        let provider = self.storage_provider(&config).await?;
        if established_vault(&provider, &config).await?.as_deref() != Some(&vault_id) {
            return Err(foreign_bucket());
        }
        let credentials = Zeroizing::new(
            self.secrets
                .get(&format!("s3-credentials:{}", active.id))?
                .ok_or_else(|| {
                    CoreError::new("CREDENTIALS_REQUIRED", "请填写对象存储服务商凭据")
                })?,
        );
        let mut remote = config;
        remote.vault_id = key.id.clone();
        remote.storage_source_enabled = false;
        remote.storage_source_verification = StorageSourceHealth::Healthy;
        if !self
            .authenticate_remote_key(&provider, &remote, &key.root)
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
        self.secrets
            .set(&format!("s3-credentials:{}", key.id), &credentials)?;
        report("changeRoot", None);
        Workspace {
            root: self.data_dir.clone(),
        }
        .queue_storage_adoption(StorageAdoption::new(
            job_id,
            active.id.clone(),
            remote,
            local_data.unwrap_or_default(),
        ))?;
        Ok(VerificationOutcome::Restarting)
    }

    pub(crate) async fn first_storage_sync(
        &self,
        merge_local: bool,
        report: &Report<'_>,
    ) -> CoreResult<SyncReport> {
        self.receive_first_sync(merge_local, report).await
    }

    pub(super) async fn join_bootstrap_namespace(
        &self,
        provider: &S3Provider,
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
    let prefix = config.prefix.trim_matches('/');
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

async fn established_vault(
    provider: &S3Provider,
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
    provider: &S3Provider,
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
    provider: &S3Provider,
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
        candidate.prefix = value.into();
        if super::validate_config(&candidate).is_ok() && storage_vault(&candidate, objects).is_ok()
        {
            config.prefix = candidate.prefix;
            return Ok(());
        }
    }
    Err(foreign_bucket())
}

fn known_storage_path(path: &str) -> bool {
    path.strip_prefix("metadata/connection-tests/")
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
            prefix: "personal".into(),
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
        assert_eq!(config.prefix, "old/personal");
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
        assert_eq!(config.prefix, "old/personal");
        discover_bucket_prefix(&mut config, &[format!("{vault}/changes/device/log.enc")]).unwrap();
        assert!(config.prefix.is_empty());
    }
}
