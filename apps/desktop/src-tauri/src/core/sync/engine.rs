use super::{
    super::error::{CoreError, CoreResult},
    RemoteApplyOutcome, SyncChange, SyncReport, SyncService, busy, encryption, poisoned,
    vault_prefix,
};
use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};
use std::{collections::BTreeMap, fs};

#[derive(Serialize, Deserialize)]
struct ChangeEnvelope {
    format: u32,
    vault_id: String,
    change: SyncChange,
}

impl SyncService {
    pub async fn sync_now(&self) -> CoreResult<SyncReport> {
        let _guard = self.operation_gate.try_lock().map_err(|_| busy())?;
        self.set_phase("syncing", None)?;
        let result = self.sync_inner().await;
        self.finish(&result)?;
        result
    }

    async fn sync_inner(&self) -> CoreResult<SyncReport> {
        let config = self.current_config()?;
        if self.recovery_upload_pending()?
            && let Err(error) = self.publish_pending_recovery_inner().await
        {
            if error.code == "RECOVERY_VAULT_MISMATCH" {
                return Err(error);
            }
            log::warn!("Recovery envelope remains unpublished: {}", error.code);
        }
        let key = self.vault_key(&config.vault_id)?;
        let provider = self.provider(&config).await?;
        self.verify_remote_key(&provider, &config, &key).await?;
        let prefix = vault_prefix(&config);
        let mut report = SyncReport {
            attachments_uploaded: self.upload_attachments(&provider, &config, &key).await?,
            ..SyncReport::default()
        };
        fs::create_dir_all(self.data_dir.join("sync/outbox"))?;
        for change in self.db.pending_sync_changes()? {
            validate_change(&change)?;
            let object = format!(
                "{prefix}/changes/{}/{:020}-{}.enc",
                change.device_id, change.sequence, change.operation_id
            );
            let staged = self
                .data_dir
                .join("sync/outbox")
                .join(format!("{}.enc", change.operation_id));
            if !staged.exists() {
                let envelope = ChangeEnvelope {
                    format: 1,
                    vault_id: config.vault_id.clone(),
                    change: change.clone(),
                };
                let ciphertext =
                    encryption::seal(&key, &serde_json::to_vec(&envelope)?, object.as_bytes())?;
                let mut temporary =
                    tempfile::NamedTempFile::new_in(self.data_dir.join("sync/outbox"))?;
                std::io::Write::write_all(&mut temporary, &ciphertext)?;
                temporary.as_file().sync_all()?;
                temporary
                    .persist_noclobber(&staged)
                    .map_err(|e| CoreError::from(e.error))?;
            }
            let ciphertext = fs::read(&staged)?;
            // Validate cached ciphertext: changing Vault/key must never publish bytes from another Vault.
            encryption::open(&key, &ciphertext, object.as_bytes())?;
            provider.put(&object, ciphertext).await?;
            self.db.mark_sync_uploaded(&[change.operation_id])?;
            let _ = fs::remove_file(staged);
            report.uploaded += 1;
        }
        report.attachments_downloaded = self.download_attachments(&provider, &config, &key).await?;
        let changes_prefix = format!("{prefix}/changes/");
        let mut devices: BTreeMap<String, Vec<(i64, String, String)>> = BTreeMap::new();
        for object in provider.list(&changes_prefix).await? {
            let Some(relative) = object.strip_prefix(&changes_prefix) else {
                continue;
            };
            let Some((device, file)) = relative.split_once('/') else {
                continue;
            };
            let Some(file) = file.strip_suffix(".enc") else {
                continue;
            };
            let Some((sequence, operation)) = file.split_once('-') else {
                continue;
            };
            let Ok(sequence) = sequence.parse::<i64>() else {
                continue;
            };
            if sequence <= 0
                || uuid::Uuid::parse_str(device).is_err()
                || uuid::Uuid::parse_str(operation).is_err()
            {
                continue;
            }
            let operation = operation.to_owned();
            devices
                .entry(device.to_owned())
                .or_default()
                .push((sequence, object, operation));
        }
        for (device, mut objects) in devices {
            objects.sort_by_key(|value| value.0);
            if objects.windows(2).any(|values| values[0].0 == values[1].0) {
                return Err(CoreError::new(
                    "DEVICE_SEQUENCE_COLLISION",
                    "发现重复设备序号，请停止使用克隆的数据目录并重新绑定设备",
                ));
            }
            let mut cursor: i64 = self
                .db
                .connection
                .lock()
                .map_err(|_| poisoned())?
                .query_row(
                    "SELECT sequence FROM core_sync_cursors WHERE device_id=?1",
                    [&device],
                    |row| row.get(0),
                )
                .optional()?
                .unwrap_or(0);
            for (sequence, object, operation) in objects {
                if sequence <= cursor {
                    continue;
                }
                if sequence != cursor + 1 {
                    break;
                } // An eventually consistent listing may omit a committed object.
                let encrypted = provider.get(&object, 16 * 1024 * 1024).await?;
                let envelope: ChangeEnvelope = serde_json::from_slice(&encryption::open(
                    &key,
                    &encrypted,
                    object.as_bytes(),
                )?)?;
                if envelope.format != 1
                    || envelope.vault_id != config.vault_id
                    || envelope.change.device_id != device
                    || envelope.change.sequence != sequence
                    || envelope.change.operation_id != operation
                {
                    return Err(encryption::authentication_error());
                }
                validate_change(&envelope.change)?;
                match self.db.apply_remote_change(&envelope.change)? {
                    RemoteApplyOutcome::Applied => report.applied += 1,
                    RemoteApplyOutcome::Duplicate => report.duplicates += 1,
                    RemoteApplyOutcome::Conflict => report.conflicts += 1,
                    RemoteApplyOutcome::Deferred => report.deferred += 1,
                }
                // Application is idempotent, so a crash before this cursor update replays safely.
                self.db.connection.lock().map_err(|_| poisoned())?.execute("INSERT INTO core_sync_cursors(device_id,sequence,updated_at) VALUES(?1,?2,?3) ON CONFLICT(device_id) DO UPDATE SET sequence=excluded.sequence,updated_at=excluded.updated_at", params![device,sequence,chrono::Utc::now().to_rfc3339()])?;
                cursor = sequence;
                report.downloaded += 1;
            }
        }
        self.replay_inbox(&mut report)?;
        self.set_meta("last_sync_at", &chrono::Utc::now().to_rfc3339())?;
        Ok(report)
    }

    fn replay_inbox(&self, report: &mut SyncReport) -> CoreResult<()> {
        let changes = {
            let connection = self.db.connection.lock().map_err(|_| poisoned())?;
            let mut query = connection
                .prepare("SELECT payload FROM core_sync_inbox ORDER BY received_at LIMIT 1000")?;
            query
                .query_map([], |row| row.get::<_, String>(0))?
                .collect::<Result<Vec<_>, _>>()?
        };
        for payload in changes {
            let change: SyncChange = serde_json::from_str(&payload)?;
            match self.db.apply_remote_change(&change)? {
                RemoteApplyOutcome::Applied => report.applied += 1,
                RemoteApplyOutcome::Conflict => report.conflicts += 1,
                _ => {}
            }
        }
        Ok(())
    }

    pub(super) async fn verify_remote_key(
        &self,
        provider: &super::provider::S3Provider,
        config: &super::SyncConfig,
        key: &[u8; 32],
    ) -> CoreResult<()> {
        let prefix = super::vault_prefix(config);
        let checks = provider
            .list(&format!("{prefix}/metadata/key-checks/"))
            .await?;
        let expected = format!("islune-vault-v1:{}", config.vault_id);
        if let Some(object) = checks.first() {
            let bytes = provider.get(object, 4096).await?;
            if encryption::open(key, &bytes, object.as_bytes())? != expected.as_bytes() {
                return Err(encryption::authentication_error());
            }
            return Ok(());
        }
        // Older vaults may predate key-check objects. Authenticate existing content before
        // uploading anything, so a new device with the wrong key cannot introduce mixed-key logs.
        for location in ["changes/", "attachments/manifests/", "backups/"] {
            if let Some(object) = provider
                .list(&format!("{prefix}/{location}"))
                .await?
                .into_iter()
                .find(|name| name.ends_with(".enc"))
            {
                let bytes = provider.get(&object, 16 * 1024 * 1024).await?;
                encryption::open(key, &bytes, object.as_bytes())?;
                break;
            }
        }
        let device = self.status()?.device_id;
        let object = format!("{prefix}/metadata/key-checks/{device}.enc");
        provider
            .put(
                &object,
                encryption::seal(key, expected.as_bytes(), object.as_bytes())?,
            )
            .await?;
        Ok(())
    }
}

fn validate_change(change: &SyncChange) -> CoreResult<()> {
    if uuid::Uuid::parse_str(&change.operation_id).is_err()
        || uuid::Uuid::parse_str(&change.device_id).is_err()
        || change.sequence <= 0
        || change.new_revision != change.operation_id
        || change.plugin_id.len() > 128
        || change.table_name.len() > 128
        || change.record_id.len() > 512
        || !["insert", "update", "delete"].contains(&change.action.as_str())
        || change.schema_version < 1
    {
        return Err(CoreError::new(
            "INVALID_SYNC_CHANGE",
            "远端变更格式不正确，已停止应用此变更",
        ));
    }
    Ok(())
}
