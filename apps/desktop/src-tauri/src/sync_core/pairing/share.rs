use super::{
    CoreError, CoreResult, Duration, Objects, Offer, StorageProvider, SyncCore, TTL, Ticket,
    binding::Package,
    cancelled, encryption, invalid, now,
    transport::MAX_OFFER,
    wire::{CANCEL, Channel, Ephemeral, REPLY_SIZE, REQUEST},
};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::sync::Arc;
use uuid::Uuid;
use zeroize::Zeroizing;

#[derive(Serialize, PartialEq, Eq, Debug)]
#[serde(tag = "state", rename_all = "camelCase")]
pub(crate) enum ShareStatus {
    Waiting,
    Approval { code: String },
    Delivering,
    Bound,
}

pub(crate) struct Share {
    ticket: Ticket,
    provider: Arc<dyn StorageProvider>,
    objects: Arc<Objects>,
    identity: [u8; 32],
    ephemeral: Option<Ephemeral>,
    selected: Option<Channel>,
    // Preserve exactly one recipient across ambiguous network failures.
    sealed_grant: Option<Vec<u8>>,
}

impl SyncCore {
    pub(crate) async fn create_share(&self) -> CoreResult<Share> {
        // Publish unsynced edits through the ordinary incremental channel.
        // A paused source must stay paused, even while sharing settings.
        let status = self.status()?;
        if status.config.enabled && status.config.primary.available() && status.pending_changes > 0
        {
            self.require_no_storage_merge()?;
            if self.sync_now().await?.issues.is_some() {
                return Err(CoreError::new(
                    "PAIRING_SYNC_FAILED",
                    "本机有改动未能同步，请检查同步状态后重试分享。",
                ));
            }
        }
        let _guard = self
            .operation_gate
            .try_lock()
            .map_err(|_| super::super::busy())?;
        let config = self.current_config()?;
        if !config.primary.verified() {
            return Err(CoreError::new(
                "PAIRING_NOT_CONFIGURED",
                "请先配置并验证存储源，再分享同步设置。",
            ));
        }
        self.require_no_storage_merge()?;
        let provider: Arc<dyn StorageProvider> = self.open_for_verification(&config).await?.into();
        let key = self.vault_key(&config.vault_id)?;
        if !Self::check_remote_key(provider.as_ref(), &config, &key).await? {
            return Err(encryption::authentication_error());
        }
        let identity = self.pairing_identity(&config)?;
        let id = Uuid::new_v4();
        let expires = now() + TTL;
        let objects = Arc::new(Objects::new(&config, expires, id));
        let (read, reply) = provider
            .pairing_urls(
                &objects.offer,
                &objects.request,
                REPLY_SIZE,
                Duration::from_secs(TTL as u64),
            )
            .await?;
        let ticket = Ticket {
            id,
            expires,
            capability: encryption::random_key(),
            read_url: Zeroizing::new(read),
        };
        ticket.validate_pair(&reply)?;
        ticket.link()?;
        let ephemeral = Ephemeral::generate()?;
        let offer = Offer::Waiting {
            source: ephemeral.public,
            reply,
        }
        .encode(&ticket.capability)?;
        provider.put(&objects.offer, offer).await?;
        Ok(Share {
            ticket,
            provider,
            objects,
            identity,
            ephemeral: Some(ephemeral),
            selected: None,
            sealed_grant: None,
        })
    }

    fn pairing_identity(&self, config: &super::SyncConfig) -> CoreResult<[u8; 32]> {
        let credentials = config
            .primary
            .credentials(self.secrets.as_ref(), &config.vault_id)?;
        Ok(Sha256::new()
            .chain_update(config.vault_id.as_bytes())
            .chain_update(serde_json::to_vec(&config.primary)?)
            .chain_update(credentials.as_bytes())
            .chain_update(self.vault_key(&config.vault_id)?.as_ref())
            .finalize()
            .into())
    }
}

impl Share {
    pub(crate) fn id(&self) -> Uuid {
        self.ticket.id
    }
    pub(crate) fn expires(&self) -> i64 {
        self.ticket.expires
    }
    pub(crate) fn link(&self) -> CoreResult<String> {
        self.ticket.link()
    }

    pub(crate) fn cleanup_handle(&self) -> (Arc<Objects>, Arc<dyn StorageProvider>) {
        (self.objects.clone(), self.provider.clone())
    }

    async fn request(&mut self) -> CoreResult<()> {
        let Some(bytes) = self
            .provider
            .get_optional(&self.objects.request, REPLY_SIZE)
            .await?
        else {
            return Ok(());
        };
        if let Ok(peer) = encryption::open(&self.ticket.capability, &bytes, CANCEL) {
            if self
                .selected
                .as_ref()
                .is_none_or(|c| c.target.as_slice() == peer)
            {
                self.cancel().await?;
                return Err(cancelled());
            }
            return Ok(());
        }
        if self.selected.is_some() {
            return Ok(());
        }
        let peer = encryption::open(&self.ticket.capability, &bytes, REQUEST)
            .map_err(|_| invalid())?
            .try_into()
            .map_err(|_| invalid())?;
        let secret = self.ephemeral.take().ok_or_else(invalid)?;
        self.selected =
            Some(secret.agree(peer, true, &self.ticket.capability, &self.ticket.read_url)?);
        Ok(())
    }

    pub(crate) async fn poll(&mut self) -> CoreResult<ShareStatus> {
        self.ticket.check_time()?;
        if self.sealed_grant.is_some() {
            let bytes = self.provider.get(&self.objects.offer, MAX_OFFER).await?;
            match Offer::decode(&self.ticket.capability, &bytes)? {
                Offer::Used { proof }
                    if self.selected.as_ref().is_some_and(|c| c.accepts(&proof)) =>
                {
                    return Ok(ShareStatus::Bound);
                }
                Offer::Granted { target, .. }
                    if self.selected.as_ref().is_some_and(|c| c.target == target) =>
                {
                    self.request().await?;
                    return Ok(ShareStatus::Delivering);
                }
                Offer::Waiting { .. } => {} // A failed PUT may be retried for this peer only.
                Offer::Cancelled => return Err(cancelled()),
                _ => return Err(invalid()),
            }
        }
        self.request().await?;
        self.ticket.check_time()?;
        Ok(match &self.selected {
            Some(channel) => ShareStatus::Approval {
                code: channel.code.clone(),
            },
            None => ShareStatus::Waiting,
        })
    }

    pub(crate) async fn approve(&mut self, core: &SyncCore, code: &str) -> CoreResult<ShareStatus> {
        if self.poll().await?
            != (ShareStatus::Approval {
                code: code.to_owned(),
            })
        {
            return Err(CoreError::new(
                "PAIRING_CODE_CHANGED",
                "配对请求已变化，请重新核对两台设备上的数字。",
            ));
        }
        let _guard = core
            .operation_gate
            .try_lock()
            .map_err(|_| super::super::busy())?;
        let config = core.current_config()?;
        if core.pairing_identity(&config)? != self.identity || !config.primary.verified() {
            return Err(CoreError::new(
                "PAIRING_CHANGED",
                "存储源配置已变化，请取消分享并重新生成链接。",
            ));
        }
        let channel = self.selected.as_ref().ok_or_else(invalid)?;
        if self.sealed_grant.is_none() {
            let package = Package::export(core, &config)?;
            let grant = channel.grant(&package)?.encode(&self.ticket.capability)?;
            if grant.len() > MAX_OFFER {
                return Err(CoreError::new(
                    "PAIRING_TOO_LARGE",
                    "存储源配置超出换机包大小限制。",
                ));
            }
            self.sealed_grant = Some(grant);
        }
        self.ticket.check_time()?;
        self.provider
            .put(
                &self.objects.offer,
                self.sealed_grant.clone().ok_or_else(invalid)?,
            )
            .await?;
        Ok(ShareStatus::Delivering)
    }

    pub(crate) async fn cancel(&self) -> CoreResult<()> {
        if self.expires() <= now() {
            self.objects.try_remove(self.provider.as_ref()).await?;
        } else {
            self.objects
                .close(self.provider.as_ref(), &self.ticket, Offer::Cancelled)
                .await?;
        }
        Ok(())
    }
}
