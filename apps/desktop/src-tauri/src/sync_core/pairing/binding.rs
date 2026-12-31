use super::super::{
    ProviderConfig, SecretStore, StorageSource, StorageSourceHealth, busy, validate_config,
    verification::{Report, established_vault},
};
use super::{
    CoreError, CoreResult, Duration, Objects, Offer, StorageProvider, SyncConfig, SyncCore, Ticket,
    cancelled, encryption, invalid, used, vault_prefix,
    wire::{CANCEL, Channel, Ephemeral, REPLY_SIZE, REQUEST},
};
use crate::{
    core::vault::VaultKey,
    vault_boot::{AdoptionPhase, FirstRun, LocalDataChoice, StorageAdoption, Unlock, Workspace},
};
use reqwest::{Client, Url};
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use uuid::Uuid;
use zeroize::{Zeroize, Zeroizing};

/// Intentionally not SyncConfig. A secondary source, device ID, timers,
/// passphrase, plugin data, local paths and change cursors must never travel.
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Package {
    provider: ProviderConfig,
    prefix: String,
    name: String,
    vault: String,
    root: String,
    credentials: String,
}

impl Drop for Package {
    fn drop(&mut self) {
        self.root.zeroize();
        self.credentials.zeroize();
    }
}

impl Package {
    pub(super) fn export(core: &SyncCore, config: &SyncConfig) -> CoreResult<Zeroizing<Vec<u8>>> {
        let credentials = config
            .primary
            .credentials(core.secrets.as_ref(), &config.vault_id)?;
        let root = core.vault_key(&config.vault_id)?;
        let payload = Self {
            provider: config.primary.provider.clone(),
            prefix: config.primary.prefix.clone(),
            name: config.primary.name.clone(),
            vault: config.vault_id.clone(),
            root: encryption::encode_key(&root),
            credentials: credentials.to_string(),
        };
        Ok(Zeroizing::new(serde_json::to_vec(&payload)?))
    }
}

pub(crate) struct Join {
    ticket: Ticket,
    client: Client,
    channel: Channel,
    reply: Zeroizing<String>,
    sent: bool,
}

impl Join {
    pub(crate) async fn open(link: &str) -> CoreResult<Self> {
        let ticket = Ticket::parse(link)?;
        let client = Ticket::client()?;
        match ticket.read(&client).await? {
            Offer::Waiting { source, reply } => {
                ticket.validate_pair(&reply)?;
                let channel = Ephemeral::generate()?.agree(
                    source,
                    false,
                    &ticket.capability,
                    &ticket.read_url,
                )?;
                Ok(Self {
                    ticket,
                    client,
                    channel,
                    reply: Zeroizing::new(reply),
                    sent: false,
                })
            }
            Offer::Cancelled => Err(cancelled()),
            _ => Err(used()),
        }
    }

    pub(crate) fn expires(&self) -> i64 {
        self.ticket.expires
    }
    pub(crate) fn code(&self) -> &str {
        &self.channel.code
    }

    async fn post(&self, purpose: &[u8]) -> CoreResult<()> {
        let bytes = encryption::seal(&self.ticket.capability, &self.channel.target, purpose)?;
        self.ticket.write(&self.client, &self.reply, bytes).await
    }

    pub(crate) async fn cancel(&self) -> CoreResult<()> {
        self.post(CANCEL).await
    }

    /// Keep the original ephemeral key on a timeout. A successful server-side
    /// PUT whose response was lost must never select a new device on retry.
    pub(crate) async fn request(&mut self) -> CoreResult<()> {
        if !self.sent {
            self.post(REQUEST).await?;
            self.sent = true;
        }
        Ok(())
    }

    async fn fetch(&self) -> CoreResult<Option<Package>> {
        match self.ticket.read(&self.client).await? {
            Offer::Waiting { .. } => Ok(None),
            Offer::Granted { target, data } => {
                let payload = self.channel.open(target, &data)?;
                serde_json::from_slice(&payload)
                    .map(Some)
                    .map_err(|_| invalid())
            }
            Offer::Used { .. } => Err(used()),
            Offer::Cancelled => Err(cancelled()),
        }
    }

    pub(crate) async fn authorized(&self) -> CoreResult<bool> {
        Ok(self.fetch().await?.is_some())
    }

    pub(crate) async fn verify(&self, report: &Report<'_>) -> CoreResult<Verified> {
        report("connection", None);
        let mut package = self
            .fetch()
            .await?
            .ok_or_else(|| CoreError::new("PAIRING_PENDING", "请先在源设备核对数字并允许连接。"))?;
        let mut source = StorageSource::new(package.provider.clone());
        source.prefix = package.prefix.clone();
        source.name = package.name.clone();
        let config = SyncConfig {
            primary: source,
            vault_id: package.vault.clone(),
            ..SyncConfig::default()
        };
        validate_config(&config)?;
        let credentials = Zeroizing::new(std::mem::take(&mut package.credentials));
        let provider = config.primary.provider.connect(&credentials).await?;
        let objects = Objects::new(&config, self.ticket.expires, self.ticket.id);
        // Reconstruct the scoped URL locally before issuing authenticated calls.
        // A hand-crafted link cannot redirect storage checks to another host.
        let (expected, _) = provider
            .pairing_urls(
                &objects.offer,
                &objects.request,
                REPLY_SIZE,
                Duration::from_secs(60),
            )
            .await?;
        let url = Url::parse(&self.ticket.read_url).map_err(|_| invalid())?;
        let expected = Url::parse(&expected).map_err(|_| invalid())?;
        if expected.origin() != url.origin() || expected.path() != url.path() {
            return Err(invalid());
        }
        report("bucket", None);
        if established_vault(provider.as_ref(), &config)
            .await?
            .as_deref()
            != Some(config.vault_id.as_str())
        {
            return Err(CoreError::new(
                "PAIRING_VAULT_CHANGED",
                "源设备的同步目录已变化，请检查存储源后重新分享。",
            ));
        }
        report("key", None);
        let key = VaultKey::new(
            config.vault_id.clone(),
            encryption::decode_key(&package.root)?,
        )?;
        if !SyncCore::check_remote_key(provider.as_ref(), &config, &key.root).await? {
            return Err(encryption::authentication_error());
        }
        let probe = format!(
            "{}/metadata/connection-tests/{}",
            vault_prefix(&config),
            Uuid::new_v4()
        );
        config
            .primary
            .provider
            .probe(provider.as_ref(), &probe)
            .await?;
        self.ticket.check_time()?;
        // A revocation during a slow verification must not commit locally.
        let current = self.fetch().await?.ok_or_else(cancelled)?;
        if current.vault != config.vault_id
            || current.root != package.root
            || current.credentials != *credentials
            || current.prefix != config.primary.prefix
            || current.provider != config.primary.provider
        {
            return Err(invalid());
        }
        Ok(Verified {
            provider,
            objects,
            key,
            source: config.primary,
            credentials,
        })
    }

    pub(crate) async fn acknowledge(&self, binding: &Verified) -> CoreResult<()> {
        binding
            .objects
            .close(
                binding.provider.as_ref(),
                &self.ticket,
                self.channel.receipt()?,
            )
            .await
    }
}

pub(crate) struct Verified {
    provider: Box<dyn StorageProvider>,
    objects: Objects,
    key: VaultKey,
    source: StorageSource,
    credentials: Zeroizing<String>,
}

impl Verified {
    fn check_saved_key(&self, secrets: &dyn SecretStore) -> CoreResult<bool> {
        let Some(saved) = secrets.get(&format!("vault-key:{}", self.key.id))? else {
            return Ok(false);
        };
        if encryption::decode_key(&Zeroizing::new(saved))? != self.key.root {
            return Err(encryption::authentication_error());
        }
        Ok(true)
    }

    pub(crate) fn initialize(
        &self,
        workspace: &Workspace,
        secrets: Arc<dyn SecretStore>,
        job: Uuid,
        first_run: FirstRun,
    ) -> CoreResult<()> {
        self.check_saved_key(secrets.as_ref())?;
        let key = VaultKey::new(self.key.id.clone(), self.key.root.clone())?;
        let db = workspace.unlock(secrets.as_ref(), Unlock::Recovery { key, backup: None })?;
        let core = SyncCore::with_secrets(workspace.root.clone(), Arc::new(db), secrets)?;
        first_run.start(&core.db, "storage")?;
        self.schedule(&core, job, None)?;
        Ok(())
    }

    pub(crate) fn bind(
        &self,
        core: &SyncCore,
        job: Uuid,
        choice: Option<LocalDataChoice>,
    ) -> CoreResult<bool> {
        let _guard = core.operation_gate.try_lock().map_err(|_| busy())?;
        self.schedule(core, job, choice)
    }

    fn schedule(
        &self,
        core: &SyncCore,
        job: Uuid,
        choice: Option<LocalDataChoice>,
    ) -> CoreResult<bool> {
        core.require_no_storage_merge()?;
        let current = core.current_config()?;
        let changes_root = current.vault_id != self.key.id;
        let saved = self.check_saved_key(core.secrets.as_ref())?;
        if !changes_root && core.vault_key(&current.vault_id)? != self.key.root {
            return Err(encryption::authentication_error());
        }
        if changes_root && choice.is_none() && core.db.has_local_plugin_data()? {
            return Ok(false);
        }
        let mut config = SyncConfig {
            vault_id: self.key.id.clone(),
            primary: self.source.clone(),
            enabled: false,
            ..current.clone()
        };
        if !changes_root {
            // Keep the local identity and keyring slot when refreshing a source.
            // Do not reset cursors or detach earlier backups in the same namespace.
            config.primary.id = current.primary.id;
        }
        let moved = !current.primary.same_location(&config.primary)
            || current.primary.prefix != config.primary.prefix;
        config.primary.verification = StorageSourceHealth::Healthy;
        validate_config(&config)?;
        let slot = config.primary.credential_key(&config.vault_id);
        let mut adoption = StorageAdoption::new(
            job,
            current.vault_id,
            config.clone(),
            if changes_root {
                choice.unwrap_or_default()
            } else {
                LocalDataChoice::Discard
            },
        );
        adoption.paired = true;
        if !changes_root {
            // A fresh database already has the desired key. Resume the existing
            // first-sync job directly, without a redundant local export.
            adoption.phase = AdoptionPhase::Ready;
        }
        let workspace = core.workspace();
        let result = core.commit_credentials(&slot, Some(&self.credentials), || {
            if !saved {
                self.key.save(core.secrets.as_ref())?;
            }
            workspace.queue_storage_adoption(adoption)?;
            if !changes_root && let Err(error) = core.persist_configuration(&config, moved) {
                workspace.dismiss_storage_adoption(job)?;
                return Err(error);
            }
            Ok(())
        });
        if result.is_err() && !saved && changes_root {
            let _ = core.secrets.remove(&format!("vault-key:{}", self.key.id));
        }
        result?;
        if !changes_root {
            *core.config.lock().map_err(|_| super::super::poisoned())? = config;
        }
        Ok(true)
    }
}
