//! A single authoritative source and optional, inert secondary destinations.
//! Source IDs stay with the endpoint when roles change. There is no automatic
//! failover: device cursors and published revisions belong to the primary.
use super::{
    CoreError, CoreResult, SecretStore, StorageSourceHealth, SyncConfig,
    provider::{ProviderConfig, StorageProvider, decode_provider},
    types::DEFAULT_STORAGE_PREFIX,
};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use uuid::Uuid;
use zeroize::Zeroizing;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StorageSource {
    // The original single source uses the legacy keyring slot for its vault.
    #[serde(
        rename = "storageSourceId",
        default,
        skip_serializing_if = "Uuid::is_nil"
    )]
    pub id: Uuid,
    #[serde(rename = "storageSourceName", default)]
    pub name: String,
    #[serde(rename = "storageSourceEnabled", default)]
    pub enabled: bool,
    #[serde(rename = "storageSourceVerification", default)]
    pub verification: StorageSourceHealth,
    pub prefix: String,
    #[serde(flatten, deserialize_with = "decode_provider")]
    pub provider: ProviderConfig,
}

impl Default for StorageSource {
    fn default() -> Self {
        Self {
            id: Uuid::nil(),
            name: String::new(),
            enabled: false,
            verification: StorageSourceHealth::Unverified,
            prefix: DEFAULT_STORAGE_PREFIX.into(),
            provider: ProviderConfig::default(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SecondaryPurpose {
    Standby,
    DisasterRecovery,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SecondarySource {
    pub source: StorageSource,
    pub purpose: SecondaryPurpose,
}

impl StorageSource {
    pub fn new(provider: ProviderConfig) -> Self {
        Self {
            id: Uuid::new_v4(),
            provider,
            ..Self::default()
        }
    }

    pub fn configured(&self) -> bool {
        self.provider.configured()
    }

    pub fn verified(&self) -> bool {
        self.configured() && matches!(self.verification, StorageSourceHealth::Healthy)
    }

    pub fn available(&self) -> bool {
        self.enabled && self.verified()
    }

    pub(super) fn same_location(&self, other: &Self) -> bool {
        self.id == other.id && self.provider.same_location(&other.provider)
    }

    pub(super) fn credential_key(&self, vault: &str) -> String {
        let slot = format!("{}-credentials:{vault}", self.provider.scheme());
        if self.id.is_nil() {
            slot
        } else {
            format!("{slot}:{}", self.id)
        }
    }

    pub(super) fn credentials(
        &self,
        store: &dyn SecretStore,
        vault: &str,
    ) -> CoreResult<Zeroizing<String>> {
        store
            .get(&self.credential_key(vault))?
            .map(Zeroizing::new)
            .ok_or_else(|| CoreError::new("CREDENTIALS_REQUIRED", "请填写此设备的存储源凭据"))
    }

    pub(super) async fn connect(
        &self,
        store: &dyn SecretStore,
        vault: &str,
    ) -> CoreResult<Box<dyn StorageProvider>> {
        self.provider.require_configured()?;
        let credentials = self.credentials(store, vault)?;
        self.provider.connect(&credentials).await
    }

    // Keep the original "scheme:key" form for existing single-source clients.
    // A previously listed backup must not resolve against a different primary.
    pub(super) fn backup_path(&self, key: &str) -> String {
        if self.id.is_nil() {
            format!("{}:{key}", self.provider.scheme())
        } else {
            format!("source:{}:{key}", self.id)
        }
    }

    pub(super) fn backup_key<'a>(&self, path: &'a str) -> CoreResult<Option<&'a str>> {
        let mismatch = || CoreError::new("INVALID_BACKUP", "远端备份与当前存储源不匹配");
        if let Some(qualified) = path.strip_prefix("source:") {
            let (id, key) = qualified.split_once(':').ok_or_else(mismatch)?;
            if self.id.is_nil() || Uuid::parse_str(id).ok() != Some(self.id) {
                return Err(mismatch());
            }
            return Ok(Some(key));
        }
        let key = path
            .strip_prefix(self.provider.scheme())
            .and_then(|rest| rest.strip_prefix(':'));
        if key.is_some() && !self.id.is_nil() {
            return Err(mismatch());
        }
        Ok(key)
    }

    fn validate(&self) -> CoreResult<()> {
        self.provider.validate()?;
        if self.prefix.len() > 256
            || self.prefix.contains('\\')
            || self
                .prefix
                .split('/')
                .any(|part| part == ".." || part == ".")
        {
            return Err(CoreError::new("INVALID_SYNC_CONFIG", "请检查存储源的路径"));
        }
        Ok(())
    }
}

impl SyncConfig {
    pub(super) fn validate_sources(&self) -> CoreResult<()> {
        self.primary.validate()?;
        let mut ids = HashSet::from([self.primary.id]);
        for secondary in &self.secondary_sources {
            if !ids.insert(secondary.source.id) || !secondary.source.configured() {
                return Err(CoreError::new(
                    "INVALID_SYNC_CONFIG",
                    "存储源标识重复或未配置",
                ));
            }
            secondary.source.validate()?;
        }
        Ok(())
    }

    /// Change the role in a configuration draft only. Saving the draft goes
    /// through the normal namespace reset and verification gates.
    pub fn select_primary(&mut self, id: Uuid) -> CoreResult<()> {
        self.validate_sources()?;
        if self.primary.id == id && self.primary.configured() {
            return Ok(());
        }
        let index = self
            .secondary_sources
            .iter()
            .position(|item| item.source.id == id)
            .ok_or_else(|| CoreError::new("STORAGE_SOURCE_NOT_FOUND", "未找到指定的存储源"))?;
        let mut selected = self.secondary_sources.remove(index).source;
        selected.enabled = false;
        selected.verification = StorageSourceHealth::Unverified;
        let mut old = std::mem::replace(&mut self.primary, selected);
        if old.configured() {
            old.enabled = false;
            self.secondary_sources.push(SecondarySource {
                source: old,
                purpose: SecondaryPurpose::Standby,
            });
        }
        Ok(())
    }
}

#[cfg(not(target_os = "android"))]
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RemoteRecovery {
    #[serde(flatten, deserialize_with = "decode_provider")]
    provider: ProviderConfig,
    access_key: String,
    secret_key: String,
}

#[cfg(not(target_os = "android"))]
impl From<RemoteRecovery> for super::ConfigureSync {
    fn from(value: RemoteRecovery) -> Self {
        Self {
            config: SyncConfig {
                primary: StorageSource {
                    provider: value.provider,
                    ..Default::default()
                },
                ..Default::default()
            },
            access_key: Some(value.access_key),
            secret_key: Some(value.secret_key),
        }
    }
}
