use super::{CoreResult, SyncCore, busy, poisoned};

impl SyncCore {
    pub async fn run_scheduled(&self) -> CoreResult<()> {
        let sync = self.run_scheduled_sync().await;
        let backups = self.run_scheduled_backups().await;
        #[cfg(not(target_os = "android"))]
        if let Err(error) = self.run_scheduled_snapshot().await {
            log::warn!("Scheduled sync snapshot: {}", error.code);
        }
        sync.and(backups)
    }

    async fn run_scheduled_sync(&self) -> CoreResult<()> {
        if !self.runtime.lock().map_err(|_| poisoned())?.sync.ready() {
            return Ok(());
        }
        let status = self.status()?;
        if status.config.primary.available()
            && self.recovery_upload_pending(&status.config)?
            && let Err(error) = self.publish_pending_recovery().await
        {
            if error.code == "RECOVERY_VAULT_MISMATCH" {
                return Err(error);
            }
            log::warn!("Recovery envelope remains unpublished: {}", error.code);
        }
        if status.config.enabled
            && status.config.primary.available()
            && schedule_due(
                status.last_sync_at.as_deref(),
                i64::from(status.config.sync_interval_minutes),
            )
        {
            self.sync_now().await?;
        }
        Ok(())
    }

    async fn run_scheduled_backups(&self) -> CoreResult<()> {
        let _guard = self.operation_gate.try_lock().map_err(|_| busy())?;
        let status = self.status()?;
        let config = &status.config;
        let (local_ready, cloud_ready) = {
            let runtime = self.runtime.lock().map_err(|_| poisoned())?;
            (runtime.local_backup.ready(), runtime.cloud_backup.ready())
        };
        let local = config.local_backup_enabled
            && local_ready
            && schedule_due(
                status.last_backup_at.as_deref(),
                i64::from(config.local_backup_interval_hours) * 60,
            );
        let cloud = config.cloud_backup_enabled
            && config.primary.available()
            && cloud_ready
            && schedule_due(
                status.last_cloud_backup_at.as_deref(),
                i64::from(config.cloud_backup_interval_hours) * 60,
            );
        if local || cloud {
            self.backup_to(config, local, cloud).await?;
        }
        Ok(())
    }
}

fn schedule_due(last_run: Option<&str>, minutes: i64) -> bool {
    last_run
        .and_then(|value| chrono::DateTime::parse_from_rfc3339(value).ok())
        .is_none_or(|time| chrono::Utc::now().signed_duration_since(time).num_minutes() >= minutes)
}
