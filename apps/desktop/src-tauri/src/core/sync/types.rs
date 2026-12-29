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
    pub endpoint: String,
    pub region: String,
    pub bucket: String,
    pub prefix: String,
    pub path_style: bool,
    #[serde(default)]
    pub storage_source_name: String,
    #[serde(default)]
    pub storage_source_enabled: bool,
    #[serde(default)]
    pub storage_source_verification: StorageSourceHealth,
    pub enabled: bool,
    pub sync_interval_minutes: u32,
    pub local_backup_enabled: bool,
    pub local_backup_interval_hours: u32,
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

impl Default for SyncConfig {
    fn default() -> Self {
        Self {
            vault_id: uuid::Uuid::new_v4().to_string(),
            endpoint: String::new(),
            region: "us-east-1".into(),
            bucket: String::new(),
            prefix: DEFAULT_STORAGE_PREFIX.into(),
            path_style: true,
            storage_source_name: String::new(),
            storage_source_enabled: false,
            storage_source_verification: StorageSourceHealth::default(),
            enabled: false,
            sync_interval_minutes: 5,
            local_backup_enabled: false,
            local_backup_interval_hours: 24,
            cloud_backup_enabled: false,
            cloud_backup_interval_hours: 24,
        }
    }
}

impl SyncConfig {
    pub(super) fn storage_source_verified(&self) -> bool {
        !self.bucket.is_empty()
            && matches!(
                self.storage_source_verification,
                StorageSourceHealth::Healthy
            )
    }

    pub(super) fn storage_source_available(&self) -> bool {
        self.storage_source_enabled && self.storage_source_verified()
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
pub struct SyncStatus {
    pub config: SyncConfig,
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

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupRecord {
    pub id: String,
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
