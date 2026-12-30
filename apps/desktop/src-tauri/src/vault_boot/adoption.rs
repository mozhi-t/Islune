use super::*;
use crate::core::{database::settings, sync_core::SyncConfig};
use chrono::{DateTime, Duration, Utc};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum AdoptionPhase {
    Queued,
    Ready,
    Failed,
    Complete,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum LocalDataChoice {
    #[default]
    Merge,
    Discard,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct StorageAdoption {
    pub id: Uuid,
    pub phase: AdoptionPhase,
    pub message: Option<String>,
    source_vault: String,
    config: SyncConfig,
    // Carry only the receipt across restart, never a passphrase or root key.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) verified_key_backup_signature: Option<String>,
    #[serde(default)]
    local_data: LocalDataChoice,
    #[serde(default)]
    pub(crate) paired: bool,
}

impl StorageAdoption {
    pub fn new(
        id: Uuid,
        source_vault: String,
        config: SyncConfig,
        local_data: LocalDataChoice,
    ) -> Self {
        Self {
            id,
            source_vault,
            config,
            local_data,
            paired: false,
            verified_key_backup_signature: None,
            phase: AdoptionPhase::Queued,
            message: None,
        }
    }

    pub(crate) fn targets(&self, current: &SyncConfig) -> bool {
        let expected = &self.config.primary;
        self.config.vault_id == current.vault_id
            && expected.id == current.primary.id
            && expected.prefix == current.primary.prefix
            && expected.provider == current.primary.provider
    }

    pub fn merges_local_data(&self) -> bool {
        self.local_data == LocalDataChoice::Merge
    }
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RetainedDatabase {
    id: Uuid,
    created_at: DateTime<Utc>,
    expires_at: DateTime<Utc>,
}

impl Workspace {
    fn adoption_path(&self) -> PathBuf {
        self.root.join("sync/storage-adoption.json")
    }

    fn retained_dir(&self) -> PathBuf {
        self.root.join("retained-databases")
    }

    pub(crate) fn storage_adoption(&self) -> CoreResult<Option<StorageAdoption>> {
        let path = self.adoption_path();
        if metadata(&path)?.is_none() {
            return Ok(None);
        }
        Ok(Some(serde_json::from_slice(&fs::read(path)?)?))
    }

    pub(crate) fn queue_storage_adoption(&self, job: StorageAdoption) -> CoreResult<()> {
        if self.storage_adoption()?.is_some() {
            return Err(CoreError::new(
                "VAULT_ADOPTION_PENDING",
                "已有数据库迁移任务，请先完成或关闭该任务",
            ));
        }
        write_json_atomic(&self.adoption_path(), &job)
    }

    pub(crate) fn complete_storage_adoption(&self, id: Uuid) -> CoreResult<()> {
        if let Some(mut job) = self.storage_adoption()?.filter(|job| job.id == id) {
            job.phase = AdoptionPhase::Complete;
            write_json_atomic(&self.adoption_path(), &job)?;
        }
        Ok(())
    }

    pub(crate) fn retry_paired_adoption(&self, id: Uuid) -> CoreResult<()> {
        let mut job = self
            .storage_adoption()?
            .filter(|job| job.id == id && job.paired && job.phase == AdoptionPhase::Failed)
            .ok_or_else(|| {
                CoreError::new("VAULT_ADOPTION_UNAVAILABLE", "当前没有可重试的克隆迁移任务")
            })?;
        job.phase = AdoptionPhase::Queued;
        job.message = None;
        write_json_atomic(&self.adoption_path(), &job)
    }

    pub(crate) fn dismiss_storage_adoption(&self, id: Uuid) -> CoreResult<()> {
        if self
            .storage_adoption()?
            .is_some_and(|job| job.id == id && job.phase != AdoptionPhase::Queued)
        {
            fs::remove_file(self.adoption_path())?;
        }
        Ok(())
    }

    pub(super) fn apply_queued_storage_adoption(&self, store: &dyn SecretStore) -> CoreResult<()> {
        let Some(mut job) = self
            .storage_adoption()?
            .filter(|job| job.phase == AdoptionPhase::Queued)
        else {
            return Ok(());
        };
        let active = workspace_database_path(&self.root);
        let target = match VaultKey::load(store, &job.config.vault_id) {
            Ok(key) => key,
            Err(error) => return self.record_adoption_failure(store, &active, &mut job, error),
        };
        // A restart between publishing the new file and writing the binding must complete
        // the binding change before the new database is opened by application services.
        let target_is_live =
            cipher::open_local(&active, OpenFlags::SQLITE_OPEN_READ_ONLY, &target, true).is_ok();
        if !target_is_live {
            let result = self.migrate_storage_database(&active, &job, &target, store);
            if let Err(error) = result {
                return self.record_adoption_failure(store, &active, &mut job, error);
            }
        }
        if job.local_data == LocalDataChoice::Discard {
            for name in ["attachments", "plugin-data"] {
                let source = self.root.join(name);
                let archived = self.retained_dir().join(format!("{}.{name}", job.id));
                if metadata(&archived)?.is_none() && metadata(&source)?.is_some() {
                    fs::rename(source, archived)?;
                }
            }
        }
        self.save_binding(&target.id, None)?;
        let envelope = self.root.join("sync/key-envelope.json");
        if metadata(&envelope)?.is_some() {
            fs::rename(
                envelope,
                self.retained_dir().join(format!("{}.envelope", job.id)),
            )?;
        }
        job.phase = AdoptionPhase::Ready;
        write_json_atomic(&self.adoption_path(), &job)
    }

    fn record_adoption_failure(
        &self,
        store: &dyn SecretStore,
        active: &Path,
        job: &mut StorageAdoption,
        error: CoreError,
    ) -> CoreResult<()> {
        let (current, encrypted) = self.local_key_and_format(store)?;
        cipher::open_local(
            active,
            OpenFlags::SQLITE_OPEN_READ_ONLY,
            &current,
            encrypted,
        )?;
        job.phase = AdoptionPhase::Failed;
        job.message = Some(error.message);
        write_json_atomic(&self.adoption_path(), job)
    }

    fn migrate_storage_database(
        &self,
        active: &Path,
        job: &StorageAdoption,
        target: &VaultKey,
        store: &dyn SecretStore,
    ) -> CoreResult<()> {
        let (current, encrypted) = self.local_key_and_format(store)?;
        if current.id != job.source_vault || current.id == target.id {
            return Err(encryption::authentication_error());
        }
        attachment_staging::resume_publications(&self.root, &current.staging)?;
        let source = cipher::open_local(
            active,
            OpenFlags::SQLITE_OPEN_READ_WRITE,
            &current,
            encrypted,
        )?;
        let (busy, _, _): (i64, i64, i64) =
            source.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |row| {
                Ok((row.get(0)?, row.get(1)?, row.get(2)?))
            })?;
        let journal: String =
            source.query_row("PRAGMA journal_mode=DELETE", [], |row| row.get(0))?;
        if busy != 0 || journal != "delete" {
            return Err(CoreError::new(
                "DATABASE_BUSY",
                "旧数据库仍在使用，无法开始迁移",
            ));
        }

        let stage = tempfile::NamedTempFile::new_in(
            active
                .parent()
                .ok_or_else(encryption::authentication_error)?,
        )?;
        cipher::export_to(&source, stage.path(), Some(target), |_| {})?;
        {
            let mut staged = Database::migrate_staged_connection(cipher::open_keyed(
                stage.path(),
                OpenFlags::SQLITE_OPEN_READ_WRITE,
                target,
            )?)?;
            let transaction = staged.transaction()?;
            transaction.execute(
                "UPDATE core_meta SET value=?1 WHERE key='sync_vault_id'",
                [&target.id],
            )?;
            Database::stage_storage_adoption(
                &transaction,
                job.local_data == LocalDataChoice::Merge,
            )?;
            settings::write_app(
                &transaction,
                "sync.preferences",
                &serde_json::to_value(&job.config)?,
                &crate::core::database::now(),
            )?;
            transaction.commit()?;
            cipher::check_vault(&staged, target)?;
            cipher::validate_encrypted(&staged)?;
        }
        stage.as_file().sync_all()?;
        source.close().map_err(|(_, error)| error)?;

        let retained = self.retained_dir();
        metadata(&retained)?;
        fs::create_dir_all(&retained)?;
        let archived = retained.join(format!("{}.db", job.id));
        if metadata(&archived)?.is_none() {
            let mut archive = tempfile::NamedTempFile::new_in(&retained)?;
            std::io::copy(&mut File::open(active)?, archive.as_file_mut())?;
            archive.as_file().sync_all()?;
            cipher::publish(archive, &archived, false)?;
        }
        let archive = cipher::open_local(
            &archived,
            OpenFlags::SQLITE_OPEN_READ_ONLY,
            &current,
            encrypted,
        )?;
        cipher::validate_local(&archive, encrypted)?;
        drop(archive);
        let created_at = Utc::now();
        write_json_atomic(
            &retained.join(format!("{}.json", job.id)),
            &RetainedDatabase {
                id: job.id,
                created_at,
                expires_at: created_at + Duration::days(7),
            },
        )?;
        cipher::replace(stage, active)
    }

    pub(crate) fn retained_databases(&self) -> CoreResult<Vec<RetainedDatabase>> {
        let root = self.retained_dir();
        if metadata(&root)?.is_none() {
            return Ok(Vec::new());
        }
        let mut databases = Vec::new();
        for entry in fs::read_dir(&root)? {
            let entry = entry?;
            let path = entry.path();
            let Some(id) = path
                .file_stem()
                .and_then(|name| name.to_str())
                .and_then(|name| Uuid::parse_str(name).ok())
            else {
                continue;
            };
            if path.extension().and_then(|suffix| suffix.to_str()) != Some("json")
                || !entry.file_type()?.is_file()
            {
                continue;
            }
            let bytes = match fs::read(&path) {
                Ok(bytes) => bytes,
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
                Err(error) => return Err(error.into()),
            };
            let record: RetainedDatabase = serde_json::from_slice(&bytes)?;
            if record.id != id {
                continue;
            }
            let database = root.join(format!("{id}.db"));
            if record.expires_at <= Utc::now() {
                for name in ["attachments", "plugin-data"] {
                    let directory = root.join(format!("{id}.{name}"));
                    if metadata(&directory)?.is_some_and(|item| item.is_dir()) {
                        fs::remove_dir_all(directory)?;
                    }
                }
                for target in [database, root.join(format!("{id}.envelope")), path] {
                    if metadata(&target)?.is_some_and(|item| item.is_file()) {
                        match fs::remove_file(&target) {
                            Ok(()) => {}
                            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                            Err(error) => return Err(error.into()),
                        }
                    }
                }
            } else if metadata(&database)?.is_some_and(|item| item.is_file()) {
                databases.push(record);
            }
        }
        databases.sort_by_key(|record| record.expires_at);
        Ok(databases)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::core::credentials::MemorySecretStore;
    use crate::core::sync_core::{ProviderConfig, S3Config, StorageSource, StorageSourceHealth};

    #[test]
    fn adoption_copies_records_to_the_new_key_and_retires_the_old_database() {
        let directory = tempfile::tempdir().unwrap();
        let workspace = Workspace {
            root: directory.path().to_path_buf(),
        };
        let store = MemorySecretStore::new();
        let source = workspace.unlock(&store, Unlock::Initialize).unwrap();
        source.seed_test_packages().unwrap();
        let layout = serde_json::json!({"desktop": [{"id":"local-widget","x":1}]});
        source.save_dashboard("default", layout.clone()).unwrap();
        source
            .dispatch(
                "org.example.library",
                "insert",
                serde_json::json!({
                    "table": "documents", "values": {"id": "local-note", "title": "之前的本地数据"}
                }),
            )
            .unwrap();
        let old_key = VaultKey::load(&store, &source.vault.as_ref().unwrap().id).unwrap();
        drop(source);
        let target = VaultKey::new(Uuid::new_v4().to_string(), encryption::random_key()).unwrap();
        target.save(&store).unwrap();
        let id = Uuid::new_v4();
        workspace
            .queue_storage_adoption(StorageAdoption::new(
                id,
                old_key.id.clone(),
                SyncConfig {
                    vault_id: target.id.clone(),
                    primary: StorageSource {
                        provider: ProviderConfig::S3(S3Config {
                            bucket: "existing".into(),
                            ..Default::default()
                        }),
                        verification: StorageSourceHealth::Healthy,
                        ..Default::default()
                    },
                    ..SyncConfig::default()
                },
                LocalDataChoice::Merge,
            ))
            .unwrap();
        let migrated = workspace.unlock(&store, Unlock::Retry).unwrap();
        assert_eq!(migrated.vault.as_ref().unwrap().id, target.id);
        migrated.merge_storage_adoption().unwrap();
        assert_eq!(migrated.load_dashboard("default").unwrap(), layout);
        let dashboard = migrated
            .pending_sync_changes()
            .unwrap()
            .into_iter()
            .find(|change| change.plugin_id == "core.dashboard")
            .unwrap();
        assert_eq!(dashboard.version, 1);
        assert!(dashboard.parent_revision.is_none());
        let documents = migrated
            .dispatch(
                "org.example.library",
                "select",
                serde_json::json!({"table": "documents"}),
            )
            .unwrap();
        assert_eq!(documents[0]["title"], "之前的本地数据");
        assert_eq!(
            migrated.get_setting("sync.preferences").unwrap()["vaultId"],
            target.id
        );
        assert_eq!(
            workspace.storage_adoption().unwrap().unwrap().phase,
            AdoptionPhase::Ready
        );
        let path = workspace.retained_dir().join(format!("{id}.db"));
        assert!(
            cipher::open_local(&path, OpenFlags::SQLITE_OPEN_READ_ONLY, &old_key, true).is_ok()
        );
        assert!(
            cipher::open_local(
                &workspace_database_path(&workspace.root),
                OpenFlags::SQLITE_OPEN_READ_ONLY,
                &old_key,
                true
            )
            .is_err()
        );
        let mut entry = workspace.retained_databases().unwrap().pop().unwrap();
        assert_eq!(entry.id, id);
        assert_eq!(entry.expires_at - entry.created_at, Duration::days(7));
        entry.expires_at = Utc::now() - Duration::seconds(1);
        write_json_atomic(&workspace.retained_dir().join(format!("{id}.json")), &entry).unwrap();
        assert!(workspace.retained_databases().unwrap().is_empty());
        assert!(!path.exists());
        assert_eq!(migrated.vault.as_ref().unwrap().id, target.id);
    }

    #[test]
    fn discarding_plugin_data_keeps_it_out_of_the_active_database_and_attachment_directory() {
        let directory = tempfile::tempdir().unwrap();
        let workspace = Workspace {
            root: directory.path().to_path_buf(),
        };
        let store = MemorySecretStore::new();
        let source = workspace.unlock(&store, Unlock::Initialize).unwrap();
        source.seed_test_packages().unwrap();
        source
            .save_dashboard(
                "default",
                serde_json::json!({"lg":[{"id":"retained-widget"}]}),
            )
            .unwrap();
        source
            .dispatch(
                "org.example.library",
                "insert",
                serde_json::json!({
                    "table": "documents", "values": {"id": "local-note", "title": "local only"}
                }),
            )
            .unwrap();
        let attachments = workspace.root.join("attachments");
        fs::create_dir_all(&attachments).unwrap();
        fs::write(attachments.join("local.txt"), b"local attachment").unwrap();
        let folder = workspace.root.join("plugin-data/org.example.library");
        fs::create_dir_all(&folder).unwrap();
        fs::write(folder.join("private.dat"), b"private").unwrap();
        let old_key = source.vault.as_ref().unwrap().clone();
        drop(source);
        let target = VaultKey::new(Uuid::new_v4().to_string(), encryption::random_key()).unwrap();
        target.save(&store).unwrap();
        let id = Uuid::new_v4();
        workspace
            .queue_storage_adoption(StorageAdoption::new(
                id,
                old_key.id.clone(),
                SyncConfig {
                    vault_id: target.id.clone(),
                    primary: StorageSource {
                        provider: ProviderConfig::S3(S3Config {
                            bucket: "existing".into(),
                            ..Default::default()
                        }),
                        verification: StorageSourceHealth::Healthy,
                        ..Default::default()
                    },
                    ..SyncConfig::default()
                },
                LocalDataChoice::Discard,
            ))
            .unwrap();

        let adopted = workspace.unlock(&store, Unlock::Retry).unwrap();
        assert_eq!(adopted.vault.as_ref().unwrap().id, target.id);
        assert_eq!(
            adopted.load_dashboard("default").unwrap(),
            serde_json::json!({})
        );
        assert!(!adopted.has_local_plugin_data().unwrap());
        assert!(!adopted.storage_merge_pending().unwrap());
        assert!(adopted.pending_sync_changes().unwrap().is_empty());
        assert!(!attachments.join("local.txt").exists());
        let archived = workspace.retained_dir();
        assert!(!folder.exists());
        assert!(
            archived
                .join(format!("{id}.plugin-data/org.example.library/private.dat"))
                .is_file()
        );
        assert!(
            archived
                .join(format!("{id}.attachments/local.txt"))
                .is_file()
        );
        let database = cipher::open_local(
            &archived.join(format!("{id}.db")),
            OpenFlags::SQLITE_OPEN_READ_ONLY,
            &old_key,
            true,
        )
        .unwrap();
        let title: String = database
            .query_row(
                "SELECT title FROM library_documents WHERE id='local-note'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(title, "local only");
    }
}
