use super::StorageProvider;
use super::{
    super::error::{CoreError, CoreResult},
    RemoteApplyOutcome, SyncChange, SyncCore, SyncIssueSummary, SyncReport, busy, encryption,
    poisoned, vault_prefix,
};
use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
};

struct ChangeSource<'a> {
    provider: &'a dyn StorageProvider,
    vault_id: &'a str,
    key: &'a [u8; 32],
}

#[derive(PartialEq, Eq)]
enum RemoteKeyEvidence {
    None,
    KeyCheck,
    ExistingCiphertext,
}

#[derive(Serialize, Deserialize)]
struct ChangeEnvelope {
    format: u32,
    vault_id: String,
    change: SyncChange,
}

#[cfg(not(target_os = "android"))]
#[derive(Clone, Copy)]
enum FirstSync<'a> {
    Receive,
    Merge,
    Seed {
        device: &'a str,
        provider: &'a dyn StorageProvider,
    },
}

impl SyncCore {
    pub async fn sync_now(&self) -> CoreResult<SyncReport> {
        let _guard = self.operation_gate.try_lock().map_err(|_| busy())?;
        self.set_phase("syncing", None)?;
        let result = self.sync_inner().await;
        self.finish(&result)?;
        result
    }

    async fn sync_inner(&self) -> CoreResult<SyncReport> {
        let config = self.current_config()?;
        #[cfg(not(target_os = "android"))]
        if config.primary.available() && self.db.storage_merge_pending()? {
            return self
                .receive_first_sync_inner(FirstSync::Merge, &|_, _| {})
                .await;
        }
        let key = self.vault_key(&config.vault_id)?;
        let provider = self.primary_provider(&config).await?;
        if self.recovery_upload_pending(&config)?
            && let Err(error) = self
                .publish_pending_recovery_inner(&config, Some(provider.as_ref()))
                .await
        {
            if error.code == "RECOVERY_VAULT_MISMATCH" {
                return Err(error);
            }
            log::warn!("Recovery envelope remains unpublished: {}", error.code);
        }
        #[cfg(not(target_os = "android"))]
        let seed_device = self.db.storage_seed_device()?;
        #[cfg(not(target_os = "android"))]
        if let Some(device) = &seed_device {
            self.check_storage_seed(provider.as_ref(), &config, device)
                .await?;
        }
        self.verify_remote_key(provider.as_ref(), &config, &key)
            .await?;
        self.db.prepare_sync_history_repair()?;
        let prefix = vault_prefix(&config);
        let mut report = SyncReport::default();
        let mut failures = SyncFailures::default();
        if let Err(error) = self
            .sync_plugin_data(
                provider.as_ref(),
                &config,
                &key,
                true,
                &mut report,
                &mut failures,
            )
            .await
        {
            failures.remember(error);
        }
        if let Err(error) = self
            .sync_attachments(provider.as_ref(), &config, &key, &mut report, &mut failures)
            .await
        {
            failures.remember(error);
        }
        let changes_prefix = format!("{prefix}/changes/");
        #[cfg(not(target_os = "android"))]
        if let Some(device) = &seed_device {
            loop {
                let uploaded = report.uploaded;
                let batch = self
                    .upload_pending_changes(
                        provider.as_ref(),
                        &config,
                        &key,
                        &mut report,
                        &mut failures,
                        || {},
                    )
                    .await?;
                if batch == 0 {
                    if failures.0.is_none()
                        && let Err(error) = self
                            .publish_storage_seed(provider.as_ref(), &config, device)
                            .await
                            .and_then(|()| self.db.finish_storage_seed(device))
                    {
                        failures.remember(error);
                    }
                    break;
                }
                if report.uploaded - uploaded < batch {
                    break;
                }
            }
        } else {
            self.upload_pending_changes(
                provider.as_ref(),
                &config,
                &key,
                &mut report,
                &mut failures,
                || {},
            )
            .await?;
        }
        #[cfg(target_os = "android")]
        self.upload_pending_changes(
            provider.as_ref(),
            &config,
            &key,
            &mut report,
            &mut failures,
            || {},
        )
        .await?;
        let remote = ChangeSource {
            provider: provider.as_ref(),
            vault_id: &config.vault_id,
            key: &key,
        };
        for directory in provider.directories(&changes_prefix).await? {
            let Some(device) = directory
                .strip_prefix(&changes_prefix)
                .and_then(|s| s.strip_suffix('/'))
            else {
                continue;
            };
            if uuid::Uuid::parse_str(device).is_err() {
                continue;
            }
            let result = self
                .download_changes(&remote, &directory, device, &mut report, &mut failures)
                .await;
            match result {
                Ok(cursor) => {
                    if let Err(error) = self
                        .compact_changes(&remote, &directory, device, cursor)
                        .await
                    {
                        failures.remember(error);
                    }
                }
                Err(error) => failures.remember(error),
            }
        }
        self.repair_sync_history(&remote, &changes_prefix, &mut report, &mut failures)
            .await?;
        self.replay_inbox(&mut report, &mut failures)?;
        report.issues = failures.0;
        self.record_sync_completion(report.issues.as_ref())?;
        Ok(report)
    }

    // Ciphertext is authenticated against the remote object key. Never
    // reuse a staged upload when the primary changes to a different source.
    fn outbox(&self, config: &super::SyncConfig) -> std::path::PathBuf {
        let vault = self.data_dir.join("sync/outbox").join(&config.vault_id);
        if config.primary.id.is_nil() {
            vault
        } else {
            vault.join(config.primary.id.to_string())
        }
    }

    async fn upload_pending_changes(
        &self,
        provider: &dyn StorageProvider,
        config: &super::SyncConfig,
        key: &[u8; 32],
        report: &mut SyncReport,
        failures: &mut SyncFailures,
        mut progress: impl FnMut() + Send,
    ) -> CoreResult<usize> {
        let changes_prefix = format!("{}/changes/", vault_prefix(config));
        let mut blocked = BTreeSet::new();
        let mut checked_packs = BTreeMap::new();
        let pending = self.db.pending_sync_changes()?;
        let count = pending.len();
        for change in pending {
            if blocked.contains(&change.device_id) {
                continue;
            }
            let result = async {
                validate_change(&change)?;
                let directory = format!("{changes_prefix}{}/", change.device_id);
                let end = pack_end(change.sequence);
                let object = pack_key(&directory, end);
                if !checked_packs.contains_key(&object) {
                    let entries = read_pack(provider, key, &object, &change.device_id, end).await?;
                    checked_packs.insert(object.clone(), entries);
                }
                if let Some(Some(entries)) = checked_packs.get(&object) {
                    if entries
                        .iter()
                        .find(|entry| entry.sequence == change.sequence)
                        != Some(&change)
                    {
                        return Err(sequence_collision());
                    }
                    self.db
                        .mark_sync_uploaded(std::slice::from_ref(&change.operation_id))?;
                    let _ = fs::remove_file(
                        self.outbox(config)
                            .join(format!("{}.enc", change.operation_id)),
                    );
                    return Ok(());
                }
                self.upload_change(provider, config, key, &changes_prefix, &change)
                    .await
            }
            .await;
            progress();
            match result {
                Ok(()) => report.uploaded += 1,
                Err(error) => {
                    if super::provider::is_request_failure(&error) {
                        blocked.insert(change.device_id);
                    }
                    failures.remember(error);
                }
            }
        }
        Ok(count)
    }

    async fn upload_change(
        &self,
        provider: &dyn StorageProvider,
        config: &super::SyncConfig,
        key: &[u8; 32],
        prefix: &str,
        change: &SyncChange,
    ) -> CoreResult<()> {
        let outbox = self.outbox(config);
        fs::create_dir_all(&outbox)?;
        let object = format!(
            "{prefix}{}/{:020}-{}.enc",
            change.device_id, change.sequence, change.operation_id
        );
        let staged = outbox.join(format!("{}.enc", change.operation_id));
        if !staged.exists() {
            let envelope = ChangeEnvelope {
                format: 1,
                vault_id: config.vault_id.clone(),
                change: change.clone(),
            };
            let ciphertext =
                encryption::seal(key, &serde_json::to_vec(&envelope)?, object.as_bytes())?;
            let mut temporary = tempfile::NamedTempFile::new_in(&outbox)?;
            std::io::Write::write_all(&mut temporary, &ciphertext)?;
            temporary.as_file().sync_all()?;
            temporary
                .persist_noclobber(&staged)
                .map_err(|e| CoreError::from(e.error))?;
        }
        let ciphertext = fs::read(&staged)?;
        // Validate cached ciphertext: changing Vault/key must never publish bytes from another Vault.
        encryption::open(key, &ciphertext, object.as_bytes())?;
        provider.put(&object, ciphertext).await?;
        self.db
            .mark_sync_uploaded(std::slice::from_ref(&change.operation_id))?;
        let _ = fs::remove_file(staged);

        Ok(())
    }

    async fn download_changes(
        &self,
        remote: &ChangeSource<'_>,
        directory: &str,
        device: &str,
        report: &mut SyncReport,
        failures: &mut SyncFailures,
    ) -> CoreResult<i64> {
        let initial = self.download_cursor(device)?;
        let objects = remote
            .provider
            .list_after(directory, &format!("{directory}{initial:020}-"))
            .await?;
        self.apply_download_plan(
            remote,
            directory,
            device,
            initial,
            &objects,
            report,
            failures,
            &mut |_| {},
        )
        .await
    }

    fn download_cursor(&self, device: &str) -> CoreResult<i64> {
        let initial: i64 = self
            .db
            .connection
            .lock()
            .map_err(|_| poisoned())?
            .query_row(
                "SELECT sequence FROM core_sync_cursors WHERE device_id=?1",
                [device],
                |row| row.get(0),
            )
            .optional()?
            .unwrap_or(0);
        Ok(initial)
    }

    #[allow(clippy::too_many_arguments)]
    async fn apply_download_plan(
        &self,
        remote: &ChangeSource<'_>,
        directory: &str,
        device: &str,
        initial: i64,
        objects: &[String],
        report: &mut SyncReport,
        failures: &mut SyncFailures,
        progress: &mut (impl FnMut(usize) + Send),
    ) -> CoreResult<i64> {
        let ChangeSource { provider, key, .. } = *remote;
        let initial_issues = failures.0.as_ref().map_or(0, |issues| issues.count);
        let mut segments = BTreeMap::<i64, Segment>::new();
        for object in objects {
            if let Some((sequence, operation)) = change_identity(directory, object) {
                if sequence >= initial {
                    let segment = segments.entry(pack_end(sequence)).or_default();
                    segment
                        .loose
                        .entry(sequence)
                        .or_default()
                        .push((object, operation));
                } else {
                    progress(1);
                }
            } else if let Some(end) = object
                .strip_prefix(directory)
                .and_then(|s| s.strip_suffix(".pack.enc"))
                .and_then(|s| s.parse::<i64>().ok())
                .filter(|end| *end > initial && *end % PACK_SIZE == 0)
            {
                let segment = segments.entry(end).or_default();
                segment.archive = Some(object);
            } else {
                progress(1);
            }
        }
        for (end, mut segment) in segments {
            if let Some(object) = segment.archive {
                let mut covered = 1;
                match read_pack(provider, key, object, device, end).await {
                    Ok(Some(entries)) => {
                        for entry in entries {
                            let files = segment.loose.remove(&entry.sequence);
                            covered += files.as_ref().map_or(0, Vec::len);
                            if files.is_some_and(|files| {
                                files
                                    .iter()
                                    .any(|(_, operation)| *operation != entry.operation_id)
                            }) {
                                failures.remember(sequence_collision());
                            } else if let Err(error) = self.receive_change(&entry, initial, report)
                            {
                                failures.remember(error);
                            }
                        }
                    }
                    Ok(None) => failures.remember(missing_pack()),
                    Err(error) => failures.remember(error),
                }
                progress(covered);
            }
            for (sequence, files) in segment.loose {
                if files.len() != 1 {
                    progress(files.len());
                    failures.remember(sequence_collision());
                    continue;
                }
                let (object, operation) = files[0];
                let result = async {
                    let seen = self.already_received(device, sequence, operation)?;
                    if sequence <= initial {
                        return Ok(());
                    }
                    if seen {
                        if self.record_received(device, sequence, operation)? {
                            report.downloaded += 1;
                            report.duplicates += 1;
                        }
                        return Ok(());
                    }
                    let change = read_change(remote, object, device, sequence, operation).await?;
                    self.receive_change(&change, initial, report)
                }
                .await;
                if let Err(error) = result {
                    failures.remember(error);
                }
                progress(1);
            }
        }
        let mut cursor = initial;
        let mut connection = self.db.connection.lock().map_err(|_| poisoned())?;
        let tx = connection.transaction()?;
        {
            let mut query = tx.prepare("SELECT sequence FROM core_sync_received WHERE device_id=?1 AND sequence>?2 ORDER BY sequence")?;
            for sequence in query.query_map(params![device, initial], |row| row.get::<_, i64>(0))? {
                let sequence = sequence?;
                if Some(sequence) != cursor.checked_add(1) {
                    if failures.0.as_ref().map_or(0, |issues| issues.count) == initial_issues {
                        failures.remember(CoreError::new(
                            "SYNC_SEQUENCE_GAP",
                            format!(
                                "远端同步日志缺少序号 {}–{}，后续变更已保留",
                                cursor + 1,
                                sequence - 1
                            ),
                        ));
                    }
                    break;
                }
                cursor = sequence;
            }
        }
        if cursor > initial {
            tx.execute("INSERT INTO core_sync_cursors(device_id,sequence,updated_at) VALUES(?1,?2,?3) ON CONFLICT(device_id) DO UPDATE SET sequence=excluded.sequence,updated_at=excluded.updated_at", params![device,cursor,chrono::Utc::now().to_rfc3339()])?;
            tx.execute(
                "DELETE FROM core_sync_received WHERE device_id=?1 AND sequence<=?2",
                params![device, cursor],
            )?;
        }
        tx.commit()?;
        Ok(cursor)
    }

    #[cfg(not(target_os = "android"))]
    pub(super) async fn first_storage_sync(
        &self,
        merge_local: bool,
        progress: &super::verification::Report<'_>,
    ) -> CoreResult<SyncReport> {
        let _guard = self.operation_gate.lock().await;
        // The job and credentials are committed separately from SQLite. Never
        // resume a pairing against a different primary after an interruption.
        if let Some(job) = self.workspace().storage_adoption()?
            && job.paired
            && !job.targets(&self.current_config()?)
        {
            return Err(CoreError::new(
                "PAIRING_CHANGED",
                "当前存储源与克隆配置不一致，请关闭此任务并重新配对。",
            ));
        }
        let mode = if merge_local {
            FirstSync::Merge
        } else {
            FirstSync::Receive
        };
        self.run_first_storage_sync(mode, progress).await
    }

    #[cfg(not(target_os = "android"))]
    pub(super) async fn sync_new_storage_source(
        &self,
        provider: &dyn StorageProvider,
        device: &str,
        progress: &super::verification::Report<'_>,
    ) -> CoreResult<SyncReport> {
        // Verification already owns the operation gate.
        self.run_first_storage_sync(FirstSync::Seed { device, provider }, progress)
            .await
    }

    #[cfg(not(target_os = "android"))]
    async fn run_first_storage_sync(
        &self,
        mode: FirstSync<'_>,
        progress: &super::verification::Report<'_>,
    ) -> CoreResult<SyncReport> {
        self.set_phase("syncing", None)?;
        let result = self
            .receive_first_sync_inner(mode, progress)
            .await
            .and_then(|report| {
                if report.issues.is_none() {
                    self.enable_verified_storage_source(&mut self.current_config()?)?;
                    if let FirstSync::Seed { device, .. } = mode
                        && let Err(error) = self.db.finish_storage_seed(device)
                    {
                        log::warn!("Storage seed cleanup deferred: {}", error.code);
                    }
                }
                Ok(report)
            });
        self.finish(&result)?;
        result
    }

    #[cfg(not(target_os = "android"))]
    async fn receive_first_sync_inner(
        &self,
        mode: FirstSync<'_>,
        progress: &super::verification::Report<'_>,
    ) -> CoreResult<SyncReport> {
        progress("syncPlan", None);
        let config = self.current_config()?;
        let opened;
        let provider = if let FirstSync::Seed { device, provider } = mode {
            self.check_storage_seed(provider, &config, device).await?;
            provider
        } else {
            if !config.primary.verified() {
                return Err(CoreError::new(
                    "STORAGE_SOURCE_UNVERIFIED",
                    "请先完成存储源验证",
                ));
            }
            opened = self.open_for_verification(&config).await?;
            opened.as_ref()
        };
        let key = self.vault_key(&config.vault_id)?;
        let verified = match self.authenticate_remote_key(provider, &config, &key).await {
            Ok(true) => Ok(()),
            Ok(false) => Err(encryption::authentication_error()),
            Err(error) => Err(error),
        };
        self.invalidate_rejected_storage_key(&config, &verified)?;
        verified?;
        if !matches!(mode, FirstSync::Seed { .. }) {
            self.bootstrap_first_sync(
                provider,
                &config,
                &key,
                matches!(mode, FirstSync::Merge),
                progress,
            )
            .await?;
        }
        let prefix = vault_prefix(&config);
        let changes = format!("{prefix}/changes/");
        let mut work = Vec::new();
        let mut total = 0;
        for directory in provider.directories(&changes).await? {
            let Some(device) = directory
                .strip_prefix(&changes)
                .and_then(|value| value.strip_suffix('/'))
            else {
                continue;
            };
            if uuid::Uuid::parse_str(device).is_err() {
                continue;
            }
            let initial = self.download_cursor(device)?;
            let objects = provider
                .list_after(&directory, &format!("{directory}{initial:020}-"))
                .await?;
            total += objects.len();
            work.push((device.to_owned(), directory, initial, objects));
        }
        let mut report = SyncReport::default();
        let mut failures = SyncFailures::default();
        let mut attachment_failures = SyncFailures::default();
        progress("syncAttachments", None);
        if let Err(error) = self
            .sync_plugin_data(
                provider,
                &config,
                &key,
                !matches!(mode, FirstSync::Receive),
                &mut report,
                &mut attachment_failures,
            )
            .await
        {
            attachment_failures.remember(error);
        }
        if let Err(error) = self
            .download_attachments(
                provider,
                &key,
                &format!("{prefix}/attachments"),
                &mut report,
                &mut attachment_failures,
            )
            .await
        {
            attachment_failures.remember(error);
        }
        let remote = ChangeSource {
            provider,
            vault_id: &config.vault_id,
            key: &key,
        };
        let mut processed = 0;
        progress("firstSync", Some((processed, total)));
        for (device, directory, initial, objects) in work {
            self.apply_download_plan(
                &remote,
                &directory,
                &device,
                initial,
                &objects,
                &mut report,
                &mut failures,
                &mut |count| {
                    processed += count;
                    progress("firstSync", Some((processed, total)));
                },
            )
            .await?;
        }
        self.replay_inbox(&mut report, &mut failures)?;
        let mut pending_merge = 0;
        if !matches!(mode, FirstSync::Receive) && failures.0.is_none() {
            if matches!(mode, FirstSync::Merge) {
                progress("mergeLocal", None);
                pending_merge = self.db.merge_storage_adoption()?;
            }
            if attachment_failures.0.is_none() {
                progress("uploadAttachments", None);
                if let Err(error) = self
                    .upload_attachments(
                        provider,
                        &config,
                        &key,
                        &mut report,
                        &mut attachment_failures,
                    )
                    .await
                {
                    attachment_failures.remember(error);
                }
            }
            let total = self.status()?.pending_changes;
            let mut processed = 0;
            if total > 0 {
                progress("uploadLocal", Some((processed, total)));
            }
            while processed < total && failures.0.is_none() {
                let count = self
                    .upload_pending_changes(
                        provider,
                        &config,
                        &key,
                        &mut report,
                        &mut failures,
                        || {
                            processed += 1;
                            progress("uploadLocal", Some((processed.min(total), total)));
                        },
                    )
                    .await?;
                if count == 0 {
                    break;
                }
            }
        }
        report.conflicts = self.status()?.conflicts;
        if pending_merge != 0 {
            report.deferred += pending_merge;
            failures.remember(CoreError::new(
                "STORAGE_MERGE_REMOTE_PENDING",
                format!("已保留 {pending_merge} 条待合并的本地记录。请检查相关插件、授权和冲突后重试，其他记录已继续同步"),
            ));
        }
        failures.combine(attachment_failures);
        if failures.0.is_none()
            && let FirstSync::Seed { device, .. } = mode
        {
            self.publish_storage_seed(provider, &config, device).await?;
        }
        if failures.0.is_none()
            && let Err(error) = self.finish_first_key_backup(&config, provider).await
        {
            // Key backup is optional. A failed upload can be retried by the scheduler.
            log::warn!("First sync key backup: {}", error.code);
        }
        report.issues = failures.0;
        self.record_sync_completion(report.issues.as_ref())?;
        Ok(report)
    }

    fn already_received(&self, device: &str, sequence: i64, operation: &str) -> CoreResult<bool> {
        let existing: Option<String> = self
            .db
            .connection
            .lock()
            .map_err(|_| poisoned())?
            .query_row(
                "SELECT operation_id FROM core_sync_received WHERE device_id=?1 AND sequence=?2
             UNION ALL SELECT operation_id FROM core_sync_changes WHERE device_id=?1 AND sequence=?2
             UNION ALL SELECT operation_id FROM core_sync_inbox WHERE
               json_extract(CASE WHEN json_valid(payload) THEN payload END,'$.device_id')=?1 AND
               json_extract(CASE WHEN json_valid(payload) THEN payload END,'$.sequence')=?2
             LIMIT 1",
                params![device, sequence],
                |row| row.get(0),
            )
            .optional()?;
        match existing {
            Some(id) if id != operation => Err(sequence_collision()),
            Some(_) => Ok(true),
            None => Ok(false),
        }
    }

    fn receive_change(
        &self,
        change: &SyncChange,
        cursor: i64,
        report: &mut SyncReport,
    ) -> CoreResult<()> {
        let seen =
            self.already_received(&change.device_id, change.sequence, &change.operation_id)?;
        if change.sequence <= cursor {
            return Ok(());
        }
        if !seen {
            match self.db.apply_remote_change(change)? {
                RemoteApplyOutcome::Applied => report.applied += 1,
                RemoteApplyOutcome::Duplicate => report.duplicates += 1,
                RemoteApplyOutcome::Conflict => report.conflicts += 1,
                RemoteApplyOutcome::Deferred => report.deferred += 1,
            }
        }
        if self.record_received(&change.device_id, change.sequence, &change.operation_id)? {
            report.downloaded += 1;
            report.duplicates += usize::from(seen);
        }
        Ok(())
    }

    fn record_received(&self, device: &str, sequence: i64, operation: &str) -> CoreResult<bool> {
        Ok(self.db.connection.lock().map_err(|_| poisoned())?.execute(
            "INSERT OR IGNORE INTO core_sync_received(device_id,sequence,operation_id) VALUES(?1,?2,?3)",
            params![device,sequence,operation],
        )? > 0)
    }

    async fn compact_changes(
        &self,
        remote: &ChangeSource<'_>,
        directory: &str,
        device: &str,
        cursor: i64,
    ) -> CoreResult<()> {
        let ChangeSource { provider, key, .. } = *remote;
        let last: i64 = self
            .db
            .connection
            .lock()
            .map_err(|_| poisoned())?
            .query_row(
                "SELECT max(
                    coalesce((SELECT sequence FROM core_sync_compacted WHERE scope=?1 AND device_id=?2),0),
                    coalesce((SELECT sequence / ?3 * ?3 FROM core_sync_bootstrap_cursors WHERE device_id=?2),0)
                )",
                params![directory, device, PACK_SIZE],
                |row| row.get(0),
            )?;
        let Some(end) = last.checked_add(PACK_SIZE).filter(|end| *end <= cursor) else {
            return Ok(());
        };
        let object = pack_key(directory, end);
        let original = provider
            .list_range(
                directory,
                &format!("{directory}{last:020}."),
                (PACK_SIZE * 2 + 1) as i32,
            )
            .await?;
        let mut loose = BTreeMap::new();
        for entry in &original {
            if let Some((sequence, operation)) = change_identity(directory, entry)
                && (last + 1..=end).contains(&sequence)
                && loose
                    .insert(sequence, (entry.as_str(), operation))
                    .is_some()
            {
                return Err(sequence_collision());
            }
        }
        let archive = if let Some(pack) = read_pack(provider, key, &object, device, end).await? {
            pack
        } else {
            if loose.len() != PACK_SIZE as usize {
                return Ok(());
            }
            let mut changes = Vec::with_capacity(PACK_SIZE as usize);
            for (sequence, (entry, operation)) in &loose {
                changes.push(read_change(remote, entry, device, *sequence, operation).await?);
            }
            let pack = ChangePack { format: 1, changes };
            use std::io::Write;
            let mut encoder =
                flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
            let bytes = serde_json::to_vec(&pack)?;
            // A large dashboard can exceed the pack reader's decompression budget.
            // Leave the individually readable changes intact in that case.
            if bytes.len() > MAX_PACK_BYTES {
                return Ok(());
            }
            encoder.write_all(&bytes)?;
            provider
                .put(
                    &object,
                    encryption::seal(key, &encoder.finish()?, object.as_bytes())?,
                )
                .await?;
            let checked = read_pack(provider, key, &object, device, end)
                .await?
                .ok_or_else(missing_pack)?;
            if checked != pack.changes {
                return Err(sequence_collision());
            }
            checked
        };
        for change in archive {
            if let Some((entry, operation)) = loose.get(&change.sequence) {
                if *operation != change.operation_id {
                    return Err(sequence_collision());
                }
                provider.delete(entry).await?;
            }
        }
        let mut connection = self.db.connection.lock().map_err(|_| poisoned())?;
        let tx = connection.transaction()?;
        tx.execute(
            "INSERT INTO core_sync_compacted(scope,device_id,sequence) VALUES(?1,?2,?3)
             ON CONFLICT(scope,device_id) DO UPDATE SET sequence=excluded.sequence",
            params![directory, device, end],
        )?;
        // Keep current heads, operation identities and revision edges for offline conflicts.
        tx.execute(
            "UPDATE core_sync_changes SET payload='null' WHERE device_id=?1 AND sequence BETWEEN ?2 AND ?3
             AND synced_at IS NOT NULL AND payload<>'null'
             AND NOT EXISTS (SELECT 1 FROM core_record_heads h WHERE h.revision=core_sync_changes.new_revision)",
            params![device,last+1,end],
        )?;
        tx.commit()?;
        Ok(())
    }

    fn replay_inbox(&self, report: &mut SyncReport, failures: &mut SyncFailures) -> CoreResult<()> {
        for (operation, payload, attempts) in self.db.due_sync_inbox()? {
            let result = serde_json::from_str(&payload)
                .map_err(CoreError::from)
                .and_then(|change| self.db.apply_remote_change(&change));
            match result {
                Ok(RemoteApplyOutcome::Applied) => report.applied += 1,
                Ok(RemoteApplyOutcome::Conflict) => report.conflicts += 1,
                Ok(RemoteApplyOutcome::Duplicate) => {}
                Ok(RemoteApplyOutcome::Deferred) => {
                    self.db.delay_sync_inbox(&operation, attempts)?
                }
                Err(error) => {
                    failures.remember(error);
                    self.db.delay_sync_inbox(&operation, attempts)?;
                }
            }
        }
        Ok(())
    }

    async fn repair_sync_history(
        &self,
        remote: &ChangeSource<'_>,
        prefix: &str,
        report: &mut SyncReport,
        failures: &mut SyncFailures,
    ) -> CoreResult<()> {
        let mut cached_pack = None;
        for (device, sequence, expected_operation) in self.db.pending_sync_history_repairs()? {
            let result = async {
                let directory = format!("{prefix}{device}/");
                let end = pack_end(sequence);
                let object = pack_key(&directory, end);
                if cached_pack
                    .as_ref()
                    .is_none_or(|(cached, _)| cached != &object)
                {
                    let pack = read_pack(remote.provider, remote.key, &object, &device, end).await;
                    cached_pack = Some((object, pack));
                }
                let (_, pack) = cached_pack.as_ref().expect("history archive checked");
                let change = if let Some(pack) = pack.as_ref().map_err(Clone::clone)? {
                    pack.iter()
                        .find(|change| change.sequence == sequence)
                        .ok_or_else(missing_pack)?
                        .clone()
                } else {
                    let slot = format!("{directory}{sequence:020}-");
                    let entries = remote.provider.list_range(&slot, "", 2).await?;
                    let entry = match entries.as_slice() {
                        [] => {
                            return Err(CoreError::new(
                                "SYNC_HISTORY_NOT_FOUND",
                                "暂时无法读取待补取的历史变更，请重试",
                            ));
                        }
                        [entry] => entry,
                        _ => return Err(sequence_collision()),
                    };
                    let (_, operation) = change_identity(&directory, entry)
                        .ok_or_else(encryption::authentication_error)?;
                    read_change(remote, entry, &device, sequence, operation).await?
                };
                if expected_operation
                    .as_ref()
                    .is_some_and(|id| id != &change.operation_id)
                {
                    return Err(sequence_collision());
                }
                match self.db.apply_remote_change(&change)? {
                    RemoteApplyOutcome::Applied => report.applied += 1,
                    RemoteApplyOutcome::Duplicate => report.duplicates += 1,
                    RemoteApplyOutcome::Conflict => report.conflicts += 1,
                    RemoteApplyOutcome::Deferred => report.deferred += 1,
                }
                report.downloaded += 1;
                Ok(())
            }
            .await;
            self.db
                .finish_sync_history_repair(&device, sequence, result.is_ok())?;
            if let Err(error) = result {
                failures.remember(error);
            }
        }
        Ok(())
    }

    pub(super) async fn verify_remote_key(
        &self,
        provider: &dyn StorageProvider,
        config: &super::SyncConfig,
        key: &[u8; 32],
    ) -> CoreResult<()> {
        let evidence = Self::remote_key_evidence(provider, config, key).await;
        #[cfg(not(target_os = "android"))]
        self.invalidate_rejected_storage_key(config, &evidence)?;
        if evidence? == RemoteKeyEvidence::KeyCheck {
            return Ok(());
        }
        let prefix = super::vault_prefix(config);
        let expected = format!("islune-vault-v1:{}", config.vault_id);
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

    #[cfg(not(target_os = "android"))]
    pub(super) async fn authenticate_remote_key(
        &self,
        provider: &dyn StorageProvider,
        config: &super::SyncConfig,
        key: &[u8; 32],
    ) -> CoreResult<bool> {
        Self::check_remote_key(provider, config, key).await
    }

    // The first-launch pairing window has no database or SyncCore instance yet.
    #[cfg(not(target_os = "android"))]
    pub(super) async fn check_remote_key(
        provider: &dyn StorageProvider,
        config: &super::SyncConfig,
        key: &[u8; 32],
    ) -> CoreResult<bool> {
        Ok(Self::remote_key_evidence(provider, config, key).await? != RemoteKeyEvidence::None)
    }

    async fn remote_key_evidence(
        provider: &dyn StorageProvider,
        config: &super::SyncConfig,
        key: &[u8; 32],
    ) -> CoreResult<RemoteKeyEvidence> {
        let prefix = super::vault_prefix(config);
        let checks = provider
            .list_range(&format!("{prefix}/metadata/key-checks/"), "", 1)
            .await?;
        let expected = format!("islune-vault-v1:{}", config.vault_id);
        if let Some(object) = checks.first() {
            let bytes = provider.get(object, 4096).await?;
            if encryption::open(key, &bytes, object.as_bytes())? != expected.as_bytes() {
                return Err(encryption::authentication_error());
            }
            return Ok(RemoteKeyEvidence::KeyCheck);
        }
        // Older vaults may predate key-check objects. Authenticate existing content before
        // uploading anything, so a new device with the wrong key cannot introduce mixed-key logs.
        for location in [
            "plugin-data/catalogs/",
            "attachments/catalogs/",
            "changes/",
            "attachments/manifests/",
            "backups/",
        ] {
            if let Some(object) = provider
                .list(&format!("{prefix}/{location}"))
                .await?
                .into_iter()
                .find(|name| name.ends_with(".enc"))
            {
                let bytes = provider.get(&object, MAX_PACK_BYTES).await?;
                encryption::open(key, &bytes, object.as_bytes())?;
                return Ok(RemoteKeyEvidence::ExistingCiphertext);
            }
        }
        Ok(RemoteKeyEvidence::None)
    }
}

#[derive(Default)]
struct Segment<'a> {
    archive: Option<&'a str>,
    loose: BTreeMap<i64, Vec<(&'a str, &'a str)>>,
}

#[derive(Default)]
pub(super) struct SyncFailures(Option<SyncIssueSummary>);

impl SyncFailures {
    pub(super) fn into_result(self) -> CoreResult<()> {
        match self.0 {
            Some(summary) => Err(CoreError::new(&summary.first_code, summary.first_message)),
            None => Ok(()),
        }
    }

    #[cfg(not(target_os = "android"))]
    fn combine(&mut self, other: Self) {
        if let Some(other) = other.0 {
            match &mut self.0 {
                Some(summary) => summary.count += other.count,
                None => self.0 = Some(other),
            }
        }
    }

    pub(super) fn remember(&mut self, error: CoreError) {
        log::warn!("Sync item failed: {}", error.code);
        match &mut self.0 {
            Some(summary) => summary.count += 1,
            None => {
                self.0 = Some(SyncIssueSummary {
                    count: 1,
                    first_code: error.code,
                    first_message: error.message,
                })
            }
        }
    }
}

const PACK_SIZE: i64 = 32;
const MAX_PACK_BYTES: usize = (2 * 1024 * 1024) * PACK_SIZE as usize + 65_536;

#[derive(Serialize, Deserialize)]
struct ChangePack {
    format: u32,
    changes: Vec<SyncChange>,
}

fn pack_end(sequence: i64) -> i64 {
    ((sequence - 1) / PACK_SIZE + 1).saturating_mul(PACK_SIZE)
}

fn pack_key(directory: &str, end: i64) -> String {
    format!("{directory}{end:020}.pack.enc")
}

fn change_identity<'a>(directory: &str, object: &'a str) -> Option<(i64, &'a str)> {
    let (ordinal, operation) = object
        .strip_prefix(directory)?
        .strip_suffix(".enc")?
        .split_once('-')?;
    let sequence = ordinal.parse().ok()?;
    (sequence > 0 && ordinal.len() == 20 && uuid::Uuid::parse_str(operation).is_ok())
        .then_some((sequence, operation))
}

fn sequence_collision() -> CoreError {
    CoreError::new(
        "DEVICE_SEQUENCE_COLLISION",
        "发现重复设备序号，请停止使用克隆的数据目录并重新绑定设备",
    )
}

fn missing_pack() -> CoreError {
    CoreError::new("SYNC_ARCHIVE_NOT_FOUND", "暂时无法读取远端同步归档，请重试")
}

async fn read_change(
    remote: &ChangeSource<'_>,
    object: &str,
    device: &str,
    sequence: i64,
    operation: &str,
) -> CoreResult<SyncChange> {
    let encrypted = remote.provider.get(object, 16 * 1024 * 1024).await?;
    let envelope: ChangeEnvelope = serde_json::from_slice(&encryption::open(
        remote.key,
        &encrypted,
        object.as_bytes(),
    )?)?;
    let change = envelope.change;
    if envelope.format != 1
        || envelope.vault_id != remote.vault_id
        || change.device_id != device
        || change.sequence != sequence
        || change.operation_id != operation
    {
        return Err(encryption::authentication_error());
    }
    validate_change(&change)?;
    Ok(change)
}

async fn read_pack(
    provider: &dyn StorageProvider,
    key: &[u8; 32],
    object: &str,
    device: &str,
    end: i64,
) -> CoreResult<Option<Vec<SyncChange>>> {
    use std::io::Read;
    let Some(encrypted) = provider.get_optional(object, MAX_PACK_BYTES).await? else {
        return Ok(None);
    };
    let compressed = encryption::open(key, &encrypted, object.as_bytes())?;
    let mut decoded = Vec::new();
    flate2::read::GzDecoder::new(compressed.as_slice())
        .take(MAX_PACK_BYTES as u64 + 1)
        .read_to_end(&mut decoded)?;
    if decoded.len() > MAX_PACK_BYTES {
        return Err(encryption::authentication_error());
    }
    let pack: ChangePack = serde_json::from_slice(&decoded)?;
    if pack.format != 1 || pack.changes.len() != PACK_SIZE as usize {
        return Err(encryption::authentication_error());
    }
    for (sequence, change) in (end - PACK_SIZE + 1..=end).zip(&pack.changes) {
        validate_change(change)?;
        if change.device_id != device || change.sequence != sequence {
            return Err(encryption::authentication_error());
        }
    }
    Ok(Some(pack.changes))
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
