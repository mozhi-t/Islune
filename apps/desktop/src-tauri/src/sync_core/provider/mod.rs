//! Storage endpoints operate on opaque keys and bytes. Only this module knows
//! how to construct a client or interpret provider-specific configuration.
mod s3;

use super::{CoreError, CoreResult};
use async_trait::async_trait;
use std::path::Path;

pub use s3::S3Config;

mod config;
pub use config::ProviderConfig;
pub(super) use config::{decode_provider, is_request_failure, is_storage_error};

/// One opened source. Keys are relative to its root. Implementations must
/// enforce size limits while streaming and must never emulate conditional
/// writes with a read followed by an unconditional overwrite.
#[async_trait]
pub trait StorageProvider: Send + Sync {
    /// Short-lived access to one readable invitation and one fixed-size reply.
    /// Never hand out a list capability or a credential to an unpaired client.
    #[cfg(not(target_os = "android"))]
    async fn pairing_urls(
        &self,
        _offer: &str,
        _reply: &str,
        _size: usize,
        _ttl: std::time::Duration,
    ) -> CoreResult<(String, String)> {
        Err(CoreError::new(
            "PAIRING_UNSUPPORTED",
            "此存储源尚不支持克隆同步配置",
        ))
    }

    async fn put(&self, key: &str, bytes: Vec<u8>) -> CoreResult<()>;
    async fn get(&self, key: &str, max_size: usize) -> CoreResult<Vec<u8>>;
    /// Only a missing key is None. Permission and connection errors propagate.
    async fn get_optional(&self, key: &str, max_size: usize) -> CoreResult<Option<Vec<u8>>>;
    async fn delete(&self, key: &str) -> CoreResult<()>;

    /// None means the supplied opaque version is still current.
    async fn get_if_changed(
        &self,
        key: &str,
        version: Option<String>,
        max_size: usize,
    ) -> CoreResult<Option<(String, Vec<u8>)>>;
    /// Create when expected is None, otherwise replace exactly that version.
    /// Return the new version on success or None on a concurrent write.
    async fn put_if_version(
        &self,
        key: &str,
        expected: Option<&str>,
        bytes: Vec<u8>,
    ) -> CoreResult<Option<String>>;
    async fn put_if_absent(&self, key: &str, bytes: Vec<u8>) -> CoreResult<bool>;

    /// Full listings include every page. Resume keys are exclusive and use
    /// lexicographical order, including for bounded history repair.
    async fn list(&self, prefix: &str) -> CoreResult<Vec<String>>;
    async fn list_after(&self, prefix: &str, start: &str) -> CoreResult<Vec<String>>;
    async fn list_range(&self, prefix: &str, start: &str, limit: i32) -> CoreResult<Vec<String>>;
    async fn directories(&self, prefix: &str) -> CoreResult<Vec<String>>;

    async fn put_file(&self, key: &str, path: &Path) -> CoreResult<()>;
    async fn get_file(&self, key: &str, path: &Path) -> CoreResult<()>;
    #[cfg(not(target_os = "android"))]
    async fn put_file_if_absent(&self, key: &str, path: &Path) -> CoreResult<bool>;
    #[cfg(not(target_os = "android"))]
    async fn last_modified(&self, key: &str) -> CoreResult<i64>;
}

#[cfg(test)]
pub(super) async fn create_test_bucket(request: &super::ConfigureSync) -> CoreResult<()> {
    let ProviderConfig::S3(config) = &request.config.primary.provider;
    s3::S3Provider::new(
        config,
        request.access_key.as_deref().unwrap(),
        request.secret_key.as_deref().unwrap(),
    )
    .await?
    .create_test_bucket()
    .await
}
