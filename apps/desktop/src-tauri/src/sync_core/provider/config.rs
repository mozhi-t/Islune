use super::super::{ConfigureSync, SyncConfig};
use super::{CoreError, CoreResult, S3Config, StorageProvider, s3::S3Provider};
use serde::{Deserialize, Deserializer, Serialize};
use zeroize::Zeroizing;

/// Only endpoint arguments go here. Secrets never travel with preferences.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "provider", rename_all = "lowercase")]
pub enum ProviderConfig {
    S3(S3Config),
}

impl Default for ProviderConfig {
    fn default() -> Self {
        Self::S3(S3Config::default())
    }
}

// Older IPC requests, preferences and pending adoptions have no provider tag.
// An explicit unknown tag must never silently send credentials to S3.
pub(in crate::core::sync_core) fn decode_provider<'de, D: Deserializer<'de>>(
    deserializer: D,
) -> Result<ProviderConfig, D::Error> {
    let mut fields = serde_json::Map::deserialize(deserializer)?;
    fields.entry("provider").or_insert_with(|| "s3".into());
    serde_json::from_value(fields.into()).map_err(serde::de::Error::custom)
}

#[derive(Serialize, Deserialize, zeroize::Zeroize, zeroize::ZeroizeOnDrop)]
struct S3Credentials {
    access_key: String,
    secret_key: String,
}

impl ConfigureSync {
    pub fn settings(config: SyncConfig) -> Self {
        Self {
            config,
            access_key: None,
            secret_key: None,
        }
    }

    pub(in crate::core::sync_core) fn take_credentials(
        &mut self,
    ) -> CoreResult<Option<Zeroizing<String>>> {
        self.config
            .primary
            .provider
            .encode_credentials(self.access_key.take(), self.secret_key.take())
    }

    // Unlock runs before the workspace (and therefore its saved preferences)
    // exists. Use the supplied credentials without writing to the keyring.
    #[cfg(not(target_os = "android"))]
    pub(in crate::core::sync_core) async fn recovery_provider(
        &self,
    ) -> CoreResult<Box<dyn StorageProvider>> {
        let endpoint = &self.config.primary.provider;
        let credentials = endpoint
            .encode_credentials(self.access_key.clone(), self.secret_key.clone())?
            .ok_or_else(|| CoreError::new("CREDENTIALS_REQUIRED", "请填写存储源凭据"))?;
        endpoint.connect(&credentials).await
    }
}

impl ProviderConfig {
    pub(in crate::core::sync_core) fn scheme(&self) -> &'static str {
        match self {
            Self::S3(_) => "s3",
        }
    }

    pub fn configured(&self) -> bool {
        match self {
            Self::S3(config) => !config.bucket.is_empty(),
        }
    }

    pub(in crate::core::sync_core) fn validate(&self) -> CoreResult<()> {
        match self {
            Self::S3(config) => config.validate(),
        }
    }

    /// Changing addressing options requires verification, but only a different
    /// object namespace invalidates the sync cursors.
    pub(in crate::core::sync_core) fn same_location(&self, other: &Self) -> bool {
        match (self, other) {
            (Self::S3(a), Self::S3(b)) => a.endpoint == b.endpoint && a.bucket == b.bucket,
        }
    }

    pub(in crate::core::sync_core) fn require_configured(&self) -> CoreResult<()> {
        if !self.configured() {
            return Err(CoreError::new("S3_NOT_CONFIGURED", "请先配置对象存储空间"));
        }
        self.validate()
    }

    fn encode_credentials(
        &self,
        access_key: Option<String>,
        secret_key: Option<String>,
    ) -> CoreResult<Option<Zeroizing<String>>> {
        match self {
            Self::S3(_) => match (access_key, secret_key) {
                (None, None) => Ok(None),
                (Some(access_key), Some(secret_key)) => {
                    let credentials = S3Credentials {
                        access_key,
                        secret_key,
                    };
                    if credentials.access_key.trim().is_empty()
                        || credentials.secret_key.trim().is_empty()
                    {
                        return Err(CoreError::new(
                            "INVALID_CREDENTIALS",
                            "Access Key 和 Secret Key 不能为空",
                        ));
                    }
                    Ok(Some(Zeroizing::new(serde_json::to_string(&credentials)?)))
                }
                _ => Err(CoreError::new(
                    "INVALID_CREDENTIALS",
                    "请同时提供 Access Key 和 Secret Key",
                )),
            },
        }
    }

    pub(in crate::core::sync_core) async fn connect(
        &self,
        encoded: &str,
    ) -> CoreResult<Box<dyn StorageProvider>> {
        self.require_configured()?;
        match self {
            Self::S3(config) => {
                let credentials: S3Credentials = serde_json::from_str(encoded).map_err(|_| {
                    CoreError::new(
                        "INVALID_CREDENTIALS",
                        "系统保存的存储凭据格式不正确，请重新填写",
                    )
                })?;
                Ok(Box::new(
                    S3Provider::new(config, &credentials.access_key, &credentials.secret_key)
                        .await?,
                ))
            }
        }
    }

    #[cfg(any(test, not(target_os = "android")))]
    pub(in crate::core::sync_core) async fn probe(
        &self,
        provider: &dyn StorageProvider,
        object_key: &str,
    ) -> CoreResult<()> {
        let (integrity_error, list_error) = match self {
            // Preserve historical error codes for clients of the S3 endpoint.
            Self::S3(_) => ("S3_INTEGRITY_ERROR", "S3_LIST_FAILED"),
        };
        let bytes = uuid::Uuid::new_v4().as_bytes().to_vec();
        provider.put(object_key, bytes.clone()).await?;
        let tested = async {
            let downloaded = provider.get(object_key, 1024).await?;
            if downloaded != bytes {
                return Err(CoreError::new(integrity_error, "连接测试的数据校验失败"));
            }
            if !provider
                .list(object_key)
                .await?
                .iter()
                .any(|key| key == object_key)
            {
                return Err(CoreError::new(
                    list_error,
                    "存储服务未能列举刚上传的测试对象，请重试",
                ));
            }
            Ok(())
        }
        .await;
        let cleanup = provider.delete(object_key).await;
        tested?;
        cleanup
    }

    // Match the identity used by previously published recovery envelopes.
    pub(in crate::core::sync_core) fn recovery_location(&self) -> CoreResult<serde_json::Value> {
        match self {
            Self::S3(config) => Ok(serde_json::to_value(config)?),
        }
    }
}

pub(in crate::core::sync_core) fn is_request_failure(error: &CoreError) -> bool {
    error.code == "S3_REQUEST_FAILED"
}

pub(in crate::core::sync_core) fn is_storage_error(error: &CoreError) -> bool {
    error.code.starts_with("S3_")
        || matches!(
            error.code.as_str(),
            "CREDENTIALS_REQUIRED" | "INVALID_CREDENTIALS" | "CREDENTIAL_STORE_UNAVAILABLE"
        )
}
