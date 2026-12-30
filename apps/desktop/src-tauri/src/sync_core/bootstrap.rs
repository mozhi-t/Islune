use super::{
    BackupRecord, StorageProvider, SyncConfig, SyncCore, backup, backup_prefix, encryption,
    poisoned, vault_prefix, verification::Report,
};
use crate::core::error::{CoreError, CoreResult};
use std::time::{Duration, Instant};

const SNAPSHOT_INTERVAL: u64 = 3 * 24 * 60 * 60;
const SNAPSHOTS_RETAINED: usize = 5;
const RECHECK: Duration = Duration::from_secs(5 * 60);
const SNAPSHOT_SUFFIX: &str = ".snapshot.enc";

pub(super) fn is_snapshot_name(name: &str) -> bool {
    name.strip_suffix(SNAPSHOT_SUFFIX)
        .is_some_and(|slot| slot.len() == 12 && slot.bytes().all(|byte| byte.is_ascii_digit()))
}

fn directory(config: &SyncConfig) -> String {
    format!("{}/snapshots/", vault_prefix(config))
}

async fn snapshots(provider: &dyn StorageProvider, prefix: &str) -> CoreResult<Vec<String>> {
    let mut objects = provider.list(prefix).await?;
    objects.retain(|name| name.strip_prefix(prefix).is_some_and(is_snapshot_name));
    objects.sort_unstable_by(|a, b| b.cmp(a));
    Ok(objects)
}

fn worker_error(error: tokio::task::JoinError) -> CoreError {
    log::error!("Sync archive worker: {error}");
    CoreError::new(
        "SYNC_ARCHIVE_WORKER_FAILED",
        "无法处理同步快照或备份，请重试",
    )
}

impl SyncCore {
    pub(super) async fn run_scheduled_snapshot(&self) -> CoreResult<()> {
        let Ok(_guard) = self.operation_gate.try_lock() else {
            return Ok(());
        };
        let config = self.current_config()?;
        if !config.enabled || !config.primary.available() || self.db.vault.is_none() {
            return Ok(());
        }
        let now = Instant::now();
        {
            let mut runtime = self.runtime.lock().map_err(|_| poisoned())?;
            if runtime.snapshot_check_after.is_some_and(|next| next > now) {
                return Ok(());
            }
            runtime.snapshot_check_after = Some(now + RECHECK);
        }
        let status = self.status()?;
        if status.last_sync_at.is_none() || status.last_sync_issues.is_some() {
            return Ok(());
        }
        let provider = self.primary_provider(&config).await?;
        let next = self
            .maintain_sync_snapshots(provider.as_ref(), &config, chrono::Utc::now().timestamp())
            .await?;
        self.runtime
            .lock()
            .map_err(|_| poisoned())?
            .snapshot_check_after = Some(Instant::now() + next.max(RECHECK));
        Ok(())
    }

    pub(super) async fn maintain_sync_snapshots(
        &self,
        provider: &dyn StorageProvider,
        config: &SyncConfig,
        now: i64,
    ) -> CoreResult<Duration> {
        let prefix = directory(config);
        let mut objects = snapshots(provider, &prefix).await?;
        let next = if let Some(latest) = objects.first() {
            let modified = provider.last_modified(latest).await?.min(now);
            Duration::from_secs((SNAPSHOT_INTERVAL as i64 - (now - modified)).max(0) as u64)
        } else {
            Duration::ZERO
        };
        if !next.is_zero() {
            prune_snapshots(provider, &objects).await?;
            return Ok(next);
        }
        // One immutable object per interval, including when several clients are due at once.
        let slot = now.div_euclid(SNAPSHOT_INTERVAL as i64);
        let object = format!("{prefix}{slot:012}{SNAPSHOT_SUFFIX}");
        if objects.contains(&object) {
            prune_snapshots(provider, &objects).await?;
            return Ok(RECHECK);
        }
        let key = self.vault_key(&config.vault_id)?;
        self.verify_remote_key(provider, config, &key).await?;
        let temporary = tempfile::tempdir_in(self.data_dir.join("sync"))?;
        let path = temporary.path().join("snapshot.db");
        let db = self.db.clone();
        let file = path.clone();
        let name = object.clone();
        let created = tokio::task::spawn_blocking(move || db.create_sync_snapshot(&file, &name))
            .await
            .map_err(worker_error)?;
        if created
            .as_ref()
            .is_err_and(|error| error.code == "SYNC_BASELINE_UNAVAILABLE")
        {
            prune_snapshots(provider, &objects).await?;
            return Ok(RECHECK);
        }
        created?;
        if provider.put_file_if_absent(&object, &path).await? {
            objects.push(object);
            objects.sort_unstable_by(|a, b| b.cmp(a));
            prune_snapshots(provider, &objects).await?;
            return Ok(Duration::from_secs(SNAPSHOT_INTERVAL));
        }
        prune_snapshots(provider, &snapshots(provider, &prefix).await?).await?;
        Ok(RECHECK)
    }

    pub(super) async fn bootstrap_first_sync(
        &self,
        provider: &dyn StorageProvider,
        config: &SyncConfig,
        key: &[u8; 32],
        merge_local: bool,
        progress: &Report<'_>,
    ) -> CoreResult<()> {
        if let Some(method) = self.db.sync_bootstrap_method()? {
            progress(
                if method == "A" {
                    "resumeSnapshot"
                } else {
                    "resumeBackup"
                },
                None,
            );
            return Ok(());
        }
        if self.db.vault.is_some() && self.db.can_bootstrap_sync(merge_local)? {
            progress("trySnapshot", None);
            let namespace = self.join_bootstrap_namespace(provider, config).await;
            if namespace.is_ok() {
                match self
                    .try_sync_snapshots(provider, config, merge_local, progress)
                    .await
                {
                    Ok(true) => return Ok(()),
                    Ok(false) => {}
                    Err(error) => log::warn!("Snapshot lookup failed: {}", error.code),
                }
            }
            progress("tryBackup", None);
            if namespace.is_ok() {
                match self
                    .try_sync_backups(provider, config, key, merge_local, progress)
                    .await
                {
                    Ok(true) => return Ok(()),
                    Ok(false) => {}
                    Err(error) => log::warn!("Backup lookup failed: {}", error.code),
                }
            }
        }
        progress("replayLogs", None);
        Ok(())
    }

    async fn try_sync_snapshots(
        &self,
        provider: &dyn StorageProvider,
        config: &SyncConfig,
        merge_local: bool,
        progress: &Report<'_>,
    ) -> CoreResult<bool> {
        for object in snapshots(provider, &directory(config)).await? {
            let result = async {
                progress("downloadSnapshot", None);
                let temporary = tempfile::tempdir_in(self.data_dir.join("sync"))?;
                let file = temporary.path().join("snapshot.db");
                provider.get_file(&object, &file).await?;
                progress("applySnapshot", None);
                let db = self.db.clone();
                tokio::task::spawn_blocking(move || {
                    let _temporary = temporary;
                    db.import_sync_baseline(&file, Some(&object), merge_local)
                })
                .await
                .map_err(worker_error)?
            }
            .await;
            match result {
                Ok(()) => return Ok(true),
                Err(error) => log::warn!("Sync snapshot unusable: {}", error.code),
            }
        }
        Ok(false)
    }

    async fn try_sync_backups(
        &self,
        provider: &dyn StorageProvider,
        config: &SyncConfig,
        key: &[u8; 32],
        merge_local: bool,
        progress: &Report<'_>,
    ) -> CoreResult<bool> {
        let prefix = backup_prefix(config);
        let objects = provider.list(&prefix).await?;
        let mut candidates = Vec::new();
        for object in objects
            .iter()
            .filter(|name| name.ends_with(".metadata.enc"))
        {
            let result = async {
                let encrypted = provider.get(object, 64 * 1024).await?;
                let record: BackupRecord =
                    serde_json::from_slice(&encryption::open(key, &encrypted, object.as_bytes())?)?;
                let expected =
                    object.trim_end_matches(".metadata.enc").to_owned() + ".islune-backup";
                if record.vault_id == config.vault_id
                    && record.remote_key.as_deref() == Some(&expected)
                {
                    candidates.push((record.created_at, expected));
                }
                Ok::<_, CoreError>(())
            }
            .await;
            if let Err(error) = result {
                log::warn!("Sync backup metadata unreadable: {}", error.code);
            }
        }
        candidates.sort_unstable_by(|a, b| b.cmp(a));
        for (_, object) in candidates {
            let result: CoreResult<()> = async {
                progress("downloadBootstrapBackup", None);
                let temporary = tempfile::tempdir_in(self.data_dir.join("sync"))?;
                let file = temporary.path().join("restore.islune-backup");
                provider.get_file(&object, &file).await?;
                progress("applyBootstrapBackup", None);
                let db = self.db.clone();
                let data_dir = self.data_dir.clone();
                let vault = db
                    .vault
                    .as_ref()
                    .ok_or_else(encryption::authentication_error)?
                    .clone();
                tokio::task::spawn_blocking(move || {
                    let _temporary = temporary;
                    let mut prepared = backup::prepare_restore(&file, &vault)?;
                    db.import_sync_baseline(&prepared.database_path, None, merge_local)?;
                    let _publication = db.lock_attachments()?;
                    if let Err(error) =
                        backup::restore_attachments(&mut prepared, &data_dir, &db, &|_, _| {})
                    {
                        log::warn!(
                            "Remaining backup attachments will use remote catalogs: {}",
                            error.code
                        );
                    }
                    Ok(())
                })
                .await
                .map_err(worker_error)?
            }
            .await;
            match result {
                Ok(()) => return Ok(true),
                Err(error) => log::warn!("Sync backup unusable: {}", error.code),
            }
        }
        Ok(false)
    }
}

async fn prune_snapshots(provider: &dyn StorageProvider, objects: &[String]) -> CoreResult<()> {
    for object in objects.iter().skip(SNAPSHOTS_RETAINED) {
        provider.delete(object).await?;
    }
    Ok(())
}
