//! Interactive pairing is separate from ordinary synchronization. A provider
//! supplies two short-lived capabilities. Neither the choice of S3 vendor nor a
//! link alone grants access to a database. No session state is written to disk.
mod binding;
mod share;
mod transport;
mod wire;

use super::{
    CoreError, CoreResult, StorageProvider, SyncConfig, SyncCore, encryption, vault_prefix,
};
use std::time::Duration;
use uuid::Uuid;

pub(crate) use binding::{Join, Verified};
pub(crate) use share::{Share, ShareStatus};
use transport::Ticket;
pub(crate) use transport::looks_like_link;
use wire::Offer;

const TTL: i64 = 600;
const DIRECTORY: &str = "metadata/pairing/";

fn now() -> i64 {
    chrono::Utc::now().timestamp()
}

fn invalid() -> CoreError {
    CoreError::new(
        "PAIRING_INVALID",
        "同步链接或配对信息无效，请从源设备复制完整链接或重新扫码。",
    )
}
fn expired() -> CoreError {
    CoreError::new("PAIRING_EXPIRED", "同步链接已过期，请在源设备重新生成。")
}
fn used() -> CoreError {
    CoreError::new(
        "PAIRING_USED",
        "此同步链接已授权给一台设备，请在源设备重新生成。",
    )
}
fn cancelled() -> CoreError {
    CoreError::new(
        "PAIRING_CANCELLED",
        "分享已取消或已被替换，请向源设备获取新链接。",
    )
}
pub(crate) fn unavailable() -> CoreError {
    CoreError::new("PAIRING_UNAVAILABLE", "配对已结束，请重新打开同步链接。")
}

pub(super) fn object_expiry(path: &str) -> Option<i64> {
    let (session, object) = path.strip_prefix(DIRECTORY)?.split_once('/')?;
    let (expiry, id) = session.split_once('-')?;
    if !matches!(object, "offer" | "request")
        || expiry.len() != 10
        || !expiry.bytes().all(|b| b.is_ascii_digit())
        || Uuid::parse_str(id).ok()?.to_string() != id
    {
        return None;
    }
    expiry.parse().ok()
}

pub(crate) struct Objects {
    offer: String,
    request: String,
}

impl Objects {
    fn new(config: &SyncConfig, expires: i64, id: Uuid) -> Self {
        let dir = format!("{}/{DIRECTORY}{expires}-{id}", vault_prefix(config));
        Self {
            offer: format!("{dir}/offer"),
            request: format!("{dir}/request"),
        }
    }

    async fn close(
        &self,
        provider: &dyn StorageProvider,
        ticket: &Ticket,
        status: Offer,
    ) -> CoreResult<()> {
        // Replace the grant immediately. Only a short-lived, non-secret terminal
        // status remains so later scans can distinguish used and revoked links.
        let bytes = status.encode(&ticket.capability)?;
        let result = provider.put(&self.offer, bytes).await;
        if result.is_err() {
            provider.delete(&self.offer).await?;
        }
        let _ = provider.delete(&self.request).await;
        Ok(())
    }

    pub(crate) async fn try_remove(&self, provider: &dyn StorageProvider) -> CoreResult<()> {
        let offer = provider.delete(&self.offer).await;
        let request = provider.delete(&self.request).await;
        offer.and(request)
    }
}

impl SyncCore {
    /// Sweep leftovers after a crash, power loss, or a transient delete failure.
    /// Only exact, expired names under this vault can be deleted.
    pub(crate) async fn cleanup_expired_pairings(&self) -> CoreResult<()> {
        let config = self.current_config()?;
        if !config.enabled || !config.primary.available() {
            return Ok(());
        }
        let provider = self.primary_provider(&config).await?;
        let prefix = format!("{}/", vault_prefix(&config));
        let dir = format!("{prefix}{DIRECTORY}");
        let cutoff = now() - 60;
        for key in provider.list_range(&dir, "", 128).await? {
            if key
                .strip_prefix(&prefix)
                .and_then(object_expiry)
                .is_some_and(|expiry| expiry < cutoff)
            {
                provider.delete(&key).await?;
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests;
