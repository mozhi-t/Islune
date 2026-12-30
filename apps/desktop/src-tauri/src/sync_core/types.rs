use super::{SecondarySource, StorageSource};
use serde::{Deserialize, Serialize};

pub(crate) const DEFAULT_STORAGE_PREFIX: &str = "islune";

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SyncChange {
    pub operation_id: String,
    pub device_id: String,
    pub sequence: i64,
    pub plugin_id: String,
    pub table_name: String,
    pub record_id: String,
    pub action: String,
    pub payload: serde_json::Value,
    pub base_version: i64,
    pub version: i64,
    pub parent_revision: Option<String>,
    pub new_revision: String,
    pub created_at: String,
    pub schema_version: i64,
    #[serde(default)]
    pub resolved_revisions: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum RemoteApplyOutcome {
    Applied,
    Duplicate,
    Conflict,
    Deferred,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncConfig {
    pub vault_id: String,
    // Flatten only at the wire boundary to retain the existing settings IPC.
    #[serde(flatten)]
    pub primary: StorageSource,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub secondary_sources: Vec<SecondarySource>,
    pub enabled: bool,
    pub sync_interval_minutes: u32,
    pub local_backup_enabled: bool,
    pub local_backup_interval_hours: u32,
    #[serde(default = "default_cloud_key_backup")]
    pub cloud_key_backup_enabled: bool,
    pub cloud_backup_enabled: bool,
    pub cloud_backup_interval_hours: u32,
}

#[derive(Debug, Default, Clone, Serialize, Deserialize)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum StorageSourceHealth {
    #[default]
    Unverified,
    Healthy,
    ConnectionFailed {
        message: String,
    },
    Error {
        message: String,
    },
}

// Existing installations already publish a protected envelope when configured.
fn default_cloud_key_backup() -> bool {
    true
}

impl Default for SyncConfig {
    fn default() -> Self {
        Self {
            vault_id: uuid::Uuid::new_v4().to_string(),
            primary: StorageSource::default(),
            secondary_sources: Vec::new(),
            enabled: false,
            sync_interval_minutes: 5,
            local_backup_enabled: false,
            local_backup_interval_hours: 24,
            cloud_key_backup_enabled: default_cloud_key_backup(),
            cloud_backup_enabled: false,
            cloud_backup_interval_hours: 24,
        }
    }
}

// Deliberately no Debug implementation: requests may contain credentials.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfigureSync {
    pub config: SyncConfig,
    pub access_key: Option<String>,
    pub secret_key: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BackupScheduleUpdate {
    pub vault_id: String,
    pub change: BackupScheduleChange,
}

#[derive(Deserialize)]
#[serde(tag = "setting", content = "value", rename_all = "camelCase")]
pub(crate) enum BackupScheduleChange {
    LocalBackupEnabled(bool),
    LocalBackupIntervalHours(u32),
    CloudBackupEnabled(bool),
    CloudBackupIntervalHours(u32),
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KeyProtectionStatus {
    pub passphrase_set: bool,
    pub backed_up: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncStatus {
    pub config: SyncConfig,
    pub key_protection: KeyProtectionStatus,
    pub configured: bool,
    pub storage_source_health: StorageSourceHealth,
    pub device_id: String,
    pub phase: String,
    pub pending_changes: usize,
    pub conflicts: usize,
    pub deferred_changes: usize,
    pub last_sync_at: Option<String>,
    #[serde(default)]
    pub last_sync_issues: Option<SyncIssueSummary>,
    pub last_backup_at: Option<String>,
    pub last_cloud_backup_at: Option<String>,
    pub local_backup_error: Option<String>,
    pub cloud_backup_error: Option<String>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionTest {
    pub success: bool,
    pub message: String,
}

#[derive(Debug, Default, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncReport {
    pub uploaded: usize,
    pub downloaded: usize,
    pub applied: usize,
    pub duplicates: usize,
    pub conflicts: usize,
    pub deferred: usize,
    pub attachments_uploaded: usize,
    pub attachments_downloaded: usize,
    #[serde(default)]
    pub plugin_files_uploaded: usize,
    #[serde(default)]
    pub plugin_files_downloaded: usize,
    #[serde(default)]
    pub issues: Option<SyncIssueSummary>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncIssueSummary {
    pub count: usize,
    pub first_code: String,
    pub first_message: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum SnapshotKind {
    Migration,
    Restore,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupRecord {
    pub id: String,
    // Only the local vault scanner can designate a private database snapshot.
    #[serde(skip_deserializing, skip_serializing_if = "Option::is_none")]
    pub snapshot_kind: Option<SnapshotKind>,
    pub path: String,
    pub created_at: String,
    pub size: u64,
    pub vault_id: String,
    pub remote_key: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreRequest {
    pub path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecoveryAvailability {
    pub vault_id: String,
    pub available_locally: bool,
    pub available_remotely: bool,
    pub message: String,
}
