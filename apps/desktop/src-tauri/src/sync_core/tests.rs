use super::*;
use crate::core::credentials::MemorySecretStore;
use serde_json::json;
use sha2::{Digest, Sha256};
use std::path::Path;
use std::{future::Future, sync::Arc};

impl SyncConfig {
    fn s3(&self) -> &S3Config {
        let ProviderConfig::S3(config) = &self.primary.provider;
        config
    }

    fn s3_mut(&mut self) -> &mut S3Config {
        let ProviderConfig::S3(config) = &mut self.primary.provider;
        config
    }
}

#[cfg(not(target_os = "android"))]
mod key_protection;
mod network;
#[cfg(not(target_os = "android"))]
mod pairing;
mod plugin_data;
mod sources;

fn runtime<F: Future>(future: F) -> F::Output {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap()
        .block_on(future)
}

fn workspace() -> (tempfile::TempDir, Arc<Database>, SyncCore) {
    let directory = tempfile::tempdir().unwrap();
    let db = Arc::new(Database::open(&directory.path().join("user_data/workspace.db")).unwrap());
    db.seed_test_packages().unwrap();
    let service = SyncCore::with_secrets(
        directory.path().to_path_buf(),
        db.clone(),
        Arc::new(MemorySecretStore::new()),
    )
    .unwrap();
    (directory, db, service)
}

fn keyed_workspace(
    key: Arc<crate::core::vault::VaultKey>,
) -> (tempfile::TempDir, Arc<Database>, SyncCore) {
    let directory = tempfile::tempdir().unwrap();
    let db = Arc::new(
        Database::initialize_keyed(&directory.path().join("user_data/workspace.db"), key).unwrap(),
    );
    db.seed_test_packages().unwrap();
    let service = SyncCore::with_secrets(
        directory.path().to_path_buf(),
        db.clone(),
        Arc::new(MemorySecretStore::new()),
    )
    .unwrap();
    (directory, db, service)
}

fn create_note(db: &Database, title: &str) {
    db.dispatch("org.example.library", "insert", json!({"table":"documents", "values":{"id":"n1","title":title,"content":{"type":"doc","content":[]}}})).unwrap();
}

#[test]
fn legacy_backup_preferences_keep_their_destinations_and_interval() {
    let (directory, db, service) = workspace();
    for (bucket, enabled) in [("", true), ("existing", true), ("existing", false)] {
        let mut config = serde_json::to_value(service.current_config().unwrap()).unwrap();
        let fields = config.as_object_mut().unwrap();
        for key in [
            "localBackupEnabled",
            "cloudBackupEnabled",
            "localBackupIntervalHours",
            "cloudBackupIntervalHours",
        ] {
            fields.remove(key);
        }
        fields.insert("bucket".into(), json!(bucket));
        fields.insert("backupEnabled".into(), json!(enabled));
        fields.insert("backupIntervalHours".into(), json!(36));
        fields.remove("storageSourceName");
        fields.remove("storageSourceEnabled");
        fields.remove("storageSourceVerification");
        if enabled && !bucket.is_empty() {
            fields.insert("storageSourceEnabled".into(), json!(true));
        }
        db.set_setting("sync.preferences", config).unwrap();
        let reopened = SyncCore::with_secrets(
            directory.path().to_path_buf(),
            db.clone(),
            service.secrets.clone(),
        )
        .unwrap();
        let config = reopened.current_config().unwrap();
        assert_eq!(config.local_backup_enabled, enabled);
        assert_eq!(config.cloud_backup_enabled, enabled && !bucket.is_empty());
        assert_eq!(config.local_backup_interval_hours, 36);
        assert_eq!(config.cloud_backup_interval_hours, 36);
        assert!(!config.primary.enabled);
        assert!(matches!(
            config.primary.verification,
            StorageSourceHealth::Unverified
        ));
        let persisted = db.get_setting("sync.preferences").unwrap();
        assert_eq!(persisted, serde_json::to_value(config).unwrap());
    }
}

#[cfg(not(target_os = "android"))]
#[test]
fn verified_storage_is_only_invalidated_when_the_remote_key_is_rejected() {
    let (_directory, _db, service) = workspace();
    let mut config = service.current_config().unwrap();
    config.s3_mut().bucket = "verified-bucket".into();
    config.primary.enabled = true;
    service
        .record_storage_verification(&mut config, StorageSourceHealth::Healthy)
        .unwrap();
    let network_failure = Err::<(), _>(CoreError::new("S3_REQUEST_FAILED", "offline"));
    service
        .invalidate_rejected_storage_key(&config, &network_failure)
        .unwrap();
    assert!(service.current_config().unwrap().primary.available());
    let key_failure = Err::<(), _>(encryption::authentication_error());
    service
        .invalidate_rejected_storage_key(&config, &key_failure)
        .unwrap();
    let config = service.current_config().unwrap();
    assert!(matches!(
        config.primary.verification,
        StorageSourceHealth::Error { .. }
    ));
    assert!(!config.primary.enabled);
}

#[test]
fn storage_source_saves_use_the_default_prefix_and_preserve_existing_locations() {
    let (_directory, _db, service) = workspace();
    let mut config = service.current_config().unwrap();
    config.s3_mut().bucket = "new-bucket".into();
    config.primary.prefix = "ignored".into();
    let save = |config| {
        service
            .configure_storage_source(
                ConfigureSync {
                    config,
                    access_key: None,
                    secret_key: None,
                },
                true,
            )
            .unwrap()
            .config
    };
    assert_eq!(save(config.clone()).primary.prefix, "islune");

    config.primary.prefix = "old/location".into();
    service
        .configure(ConfigureSync {
            config: config.clone(),
            access_key: None,
            secret_key: None,
        })
        .unwrap();
    config.primary.prefix = "ignored-again".into();
    assert_eq!(save(config.clone()).primary.prefix, "old/location");
    config.s3_mut().bucket = "another-bucket".into();
    assert_eq!(save(config).primary.prefix, "islune");
}

#[test]
fn deleting_a_storage_source_removes_its_credentials_and_keeps_local_data() {
    let (directory, db, service) = workspace();
    create_note(&db, "keep this note");
    let mut config = service.current_config().unwrap();
    let vault = config.vault_id.clone();
    config.s3_mut().bucket = "configured".into();
    config.primary.name = "configured source".into();
    config.local_backup_enabled = true;
    config.sync_interval_minutes = 17;
    service
        .configure_storage_source(
            ConfigureSync {
                config,
                access_key: Some("test-access".into()),
                secret_key: Some("test-secret".into()),
            },
            false,
        )
        .unwrap();
    let mut config = service.current_config().unwrap();
    service
        .record_storage_verification(&mut config, StorageSourceHealth::Healthy)
        .unwrap();
    let mut config = service.current_config().unwrap();
    config.primary.enabled = true;
    config.enabled = true;
    service
        .configure_storage_source(
            ConfigureSync {
                config,
                access_key: None,
                secret_key: None,
            },
            true,
        )
        .unwrap();
    let key = service.export_recovery_key(None).unwrap();
    let pending = db.pending_sync_changes().unwrap();

    let removed = service.delete_storage_source().unwrap();
    assert!(!removed.configured && !removed.config.enabled);
    assert!(!removed.config.primary.enabled);
    assert!(removed.config.local_backup_enabled);
    assert_eq!(removed.config.sync_interval_minutes, 17);
    assert_eq!(removed.config.vault_id, vault);
    assert!(
        service
            .secrets
            .get(&format!("s3-credentials:{vault}"))
            .unwrap()
            .is_none()
    );
    assert_eq!(service.export_recovery_key(None).unwrap(), key);
    assert_eq!(db.pending_sync_changes().unwrap(), pending);
    assert_eq!(note_record(&db, "n1")["title"], "keep this note");
    let reopened =
        SyncCore::with_secrets(directory.path().to_path_buf(), db, service.secrets.clone())
            .unwrap();
    assert!(!reopened.status().unwrap().configured);
}

#[cfg(not(target_os = "android"))]
#[test]
#[ignore = "Requires the isolated loopback MinIO test server and ISLUNE_TEST_S3_* variables"]
fn minio_verification_and_startup_recover_an_existing_legacy_prefix() {
    use super::verification::VerificationOutcome;
    runtime(async {
        let key = Arc::new(
            crate::core::vault::VaultKey::new(
                uuid::Uuid::new_v4().to_string(),
                encryption::random_key(),
            )
            .unwrap(),
        );
        let (directory, _, owner) = keyed_workspace(key.clone());
        let mut config = minio_config(&owner);
        config.s3_mut().bucket = format!("legacy-{}", uuid::Uuid::new_v4().simple());
        config.primary.prefix = "old/personal".into();
        let request = minio_request(config.clone());
        provider::create_test_bucket(&request).await.unwrap();
        owner.configure(request).unwrap();
        owner.test_connection().await.unwrap();
        let mut enabled = owner.current_config().unwrap();
        enabled.primary.enabled = true;
        owner
            .configure(ConfigureSync {
                config: enabled,
                access_key: None,
                secret_key: None,
            })
            .unwrap();
        owner.sync_now().await.unwrap();
        owner
            .set_verified_recovery_passphrase("legacy test recovery phrase".into())
            .await
            .unwrap();

        let (_joining_dir, _, joining) = workspace();
        config.vault_id = joining.current_config().unwrap().vault_id;
        let mut recovery = minio_request(config.clone());
        recovery.config.primary.prefix = "islune".into();
        let envelope = load_recovery_envelope(directory.path(), Some(&mut recovery))
            .await
            .unwrap();
        assert_eq!(recovery.config.primary.prefix, "old/personal");
        let (id, _) =
            encryption::import_key(&envelope, Some("legacy test recovery phrase")).unwrap();
        assert_eq!(id, key.id);

        joining
            .configure_storage_source(minio_request(config), true)
            .unwrap();
        assert_eq!(joining.current_config().unwrap().primary.prefix, "islune");
        assert!(matches!(
            joining.begin_storage_verification(&|_, _| {}).await.unwrap(),
            VerificationOutcome::RecoveryKey { vault_id } if vault_id == key.id
        ));
        assert_eq!(
            joining.current_config().unwrap().primary.prefix,
            "old/personal"
        );
    });
}

#[cfg(not(target_os = "android"))]
#[test]
#[ignore = "Requires the isolated loopback MinIO test server and ISLUNE_TEST_S3_* variables"]
fn minio_switching_the_same_vault_to_an_empty_bucket_backfills_saved_data() {
    use super::verification::VerificationOutcome;
    use crate::core::{services::CoreServices, vault::VaultKey};

    runtime(async {
        let key = Arc::new(
            VaultKey::new(uuid::Uuid::new_v4().to_string(), encryption::random_key()).unwrap(),
        );
        let (directory, db, owner) = keyed_workspace(key.clone());
        let (_peer_directory, peer_db, peer) = keyed_workspace(key.clone());
        let old = configure_minio(&owner, minio_config(&owner)).await;
        configure_minio(&peer, old.clone()).await;
        create_note(&db, "old bucket revision");
        for index in 0..34 {
            db.dispatch("org.example.library", "update", json!({
                "table":"documents", "where":{"id":"n1"}, "values":{"title":format!("revision {index}")}
            })).unwrap();
        }
        let layout = json!({"lg":[{"instanceId":"moved-widget","x":1}]});
        db.save_dashboard("default", layout.clone()).unwrap();
        let services = CoreServices::new(directory.path().to_path_buf(), db.clone()).unwrap();
        plugin_data::enroll(&services, &db, "org.example.library", Some(true));
        services
            .request(
                "org.example.library",
                "pluginData.write",
                json!({"path":"portable.bin","base64":"AAH/"}),
            )
            .unwrap();
        let attachment = services
            .import_attachment_bytes("org.example.library", "old-attachment.txt", b"old content")
            .unwrap();
        owner.sync_now().await.unwrap();
        peer.sync_now().await.unwrap();
        assert!(db.pending_sync_changes().unwrap().is_empty());
        let compacted: bool = db
            .connection
            .lock()
            .unwrap()
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM core_sync_changes WHERE payload='null')",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert!(compacted);

        let old_device = owner.status().unwrap().device_id;
        let peer_old_device = peer.status().unwrap().device_id;
        db.dispatch("org.example.library", "update", json!({
            "table":"documents", "where":{"id":"n1"}, "values":{"title":"unsent edit from old bucket"}
        })).unwrap();
        let before = note_record(&db, "n1");
        let mut target = old;
        target.s3_mut().bucket = format!("switch-{}", uuid::Uuid::new_v4().simple());
        let request = minio_request(target.clone());
        provider::create_test_bucket(&request).await.unwrap();
        let configure = |service: &SyncCore, config: SyncConfig| {
            service
                .configure_storage_source(
                    ConfigureSync {
                        config,
                        access_key: None,
                        secret_key: None,
                    },
                    true,
                )
                .unwrap()
        };
        let saved = configure(&owner, target.clone());
        assert!(saved.last_sync_at.is_none());
        assert!(!saved.config.primary.enabled);
        let attachment_path: String = db
            .connection
            .lock()
            .unwrap()
            .query_row(
                "SELECT path FROM core_attachments WHERE id=?1",
                [attachment["id"].as_str().unwrap()],
                |row| row.get(0),
            )
            .unwrap();
        let attachment_path = directory.path().join("attachments").join(attachment_path);
        fs::write(&attachment_path, b"bad").unwrap();
        let seed_changes = std::sync::Mutex::new(None);
        let report = |step: &'static str, count: Option<(usize, usize)>| {
            assert!(!owner.status().unwrap().config.primary.enabled);
            if step == "uploadLocal" && count.is_some_and(|(done, _)| done == 0) {
                *seed_changes.lock().unwrap() = Some(db.pending_sync_changes().unwrap());
            }
        };
        let failure = owner.begin_storage_verification(&report).await.unwrap_err();
        assert_eq!(failure.code, "STORAGE_FIRST_SYNC_INCOMPLETE");
        assert!(!owner.status().unwrap().config.primary.available());
        let seeded_device = owner.status().unwrap().device_id;
        assert_ne!(old_device, seeded_device);
        assert_eq!(note_record(&db, "n1"), before);
        let pending = seed_changes.into_inner().unwrap().unwrap();
        assert!(
            pending
                .iter()
                .any(|change| change.plugin_id == "core.dashboard")
        );
        for (index, change) in pending.iter().enumerate() {
            assert_eq!(change.device_id, seeded_device);
            assert_eq!(change.sequence, index as i64 + 1);
            assert!(change.parent_revision.is_none());
        }
        configure(&peer, target.clone());
        let error = peer
            .begin_storage_verification(&|_, _| {})
            .await
            .unwrap_err();
        assert_eq!(error.code, "STORAGE_INITIALIZATION_PENDING");
        fs::write(&attachment_path, b"old content").unwrap();
        assert!(matches!(
            owner.begin_storage_verification(&|_, _| {}).await.unwrap(),
            VerificationOutcome::Synced { conflicts: 0 }
        ));
        let active = owner.status().unwrap();
        assert_eq!(active.device_id, seeded_device);
        assert!(active.config.primary.available() && active.config.enabled);
        assert_eq!(active.pending_changes, 0);
        assert!(db.storage_seed_device().unwrap().is_none());

        assert!(matches!(
            peer.begin_storage_verification(&|_, _| {}).await.unwrap(),
            VerificationOutcome::ConfirmSync {
                changes_root: false,
                ..
            }
        ));
        assert_ne!(peer.status().unwrap().device_id, peer_old_device);
        assert!(!peer.status().unwrap().config.primary.enabled);
        assert_eq!(
            peer.first_storage_sync(false, &|_, _| {})
                .await
                .unwrap()
                .conflicts,
            0
        );
        assert_eq!(note_record(&peer_db, "n1"), before);
        assert!(peer.status().unwrap().config.primary.enabled);
        assert!(peer.status().unwrap().config.enabled);
        assert_eq!(peer_db.load_dashboard("default").unwrap(), layout);

        let (new_directory, clean_db, clean) = keyed_workspace(key);
        clean
            .configure_storage_source(minio_request(target), true)
            .unwrap();
        clean.begin_storage_verification(&|_, _| {}).await.unwrap();
        let received = clean.first_storage_sync(false, &|_, _| {}).await.unwrap();
        assert_eq!(received.conflicts, 0);
        assert_eq!(received.attachments_downloaded, 1);
        assert_eq!(received.plugin_files_downloaded, 1);
        assert_eq!(
            fs::read(
                new_directory
                    .path()
                    .join("plugin-data/org.example.library/portable.bin")
            )
            .unwrap(),
            [0, 1, 255]
        );
        assert_eq!(note_record(&clean_db, "n1"), before);
        assert_eq!(clean_db.load_dashboard("default").unwrap(), layout);
        assert!(clean_db.pending_sync_changes().unwrap().is_empty());

        db.dispatch("org.example.library", "update", json!({
            "table":"documents", "where":{"id":"n1"}, "values":{"title":"first edit after backfill"}
        })).unwrap();
        let next = db.pending_sync_changes().unwrap();
        assert_eq!(next[0].device_id, seeded_device);
        assert_eq!(next[0].sequence, pending.len() as i64 + 1);
        owner.sync_now().await.unwrap();
        assert_eq!(
            clean
                .first_storage_sync(false, &|_, _| {})
                .await
                .unwrap()
                .conflicts,
            0
        );
        assert_eq!(
            note_record(&clean_db, "n1")["title"],
            "first edit after backfill"
        );
    });
}

#[cfg(not(target_os = "android"))]
#[test]
#[ignore = "Requires the isolated loopback MinIO test server and ISLUNE_TEST_S3_* variables"]
fn minio_verification_merges_local_data_into_existing_vault_with_fresh_sequences() {
    use super::verification::VerificationOutcome;
    use crate::vault_boot::{AdoptionPhase, LocalDataChoice, Unlock, Workspace};

    runtime(async {
        let owner_dir = tempfile::tempdir().unwrap();
        let owner_workspace = Workspace {
            root: owner_dir.path().to_path_buf(),
        };
        let owner_secrets = Arc::new(MemorySecretStore::new());
        let owner_db = Arc::new(
            owner_workspace
                .unlock(owner_secrets.as_ref(), Unlock::Initialize)
                .unwrap(),
        );
        owner_db.seed_test_packages().unwrap();
        let owner =
            SyncCore::with_secrets(owner_workspace.root, owner_db.clone(), owner_secrets).unwrap();
        let offline = owner
            .set_recovery_passphrase("verification test passphrase".into())
            .await
            .unwrap();
        assert!(offline.available_locally && !offline.available_remotely);
        let mut config = minio_config(&owner);
        config.s3_mut().bucket = format!("verify-{}", uuid::Uuid::new_v4().simple());
        let request = minio_request(config.clone());
        provider::create_test_bucket(&request).await.unwrap();
        owner.configure(request).unwrap();
        let provider = owner.open_for_verification(&config).await.unwrap();
        let progress = std::sync::Mutex::new(Vec::new());
        let report = |step, count| progress.lock().unwrap().push((step, count));
        let mut changed = false;
        let result = owner
            .verify_storage(
                uuid::Uuid::new_v4(),
                StorageVerificationRequest::Begin,
                &report,
                || changed = true,
            )
            .await
            .unwrap();
        assert!(changed);
        assert!(matches!(
            result,
            VerificationOutcome::Synced { conflicts: 0 }
        ));
        assert!(
            progress
                .lock()
                .unwrap()
                .iter()
                .any(|(step, _)| *step == "initialize")
        );
        assert!(owner.status().unwrap().key_protection.backed_up);
        assert!(
            owner
                .set_verified_recovery_passphrase("verification test passphrase".into())
                .await
                .unwrap()
                .available_remotely
        );
        config = owner.current_config().unwrap();
        assert_eq!(config.primary.prefix, "islune");
        config.primary.enabled = true;
        owner
            .configure(ConfigureSync {
                config: config.clone(),
                access_key: None,
                secret_key: None,
            })
            .unwrap();
        create_note(&owner_db, "cloud note");
        let insert_identical = |db: &Database| {
            db.dispatch("org.example.library", "insert", json!({
                "table": "documents", "values": {"id": "identical", "title": "same note", "content": {"type": "doc", "content": []}}
            })).unwrap();
        };
        insert_identical(&owner_db);
        let cloud_layout = json!({"desktop": [{"id": "cloud-widget", "x": 0}]});
        owner_db
            .save_dashboard("default", cloud_layout.clone())
            .unwrap();
        owner.sync_now().await.unwrap();

        let joining_dir = tempfile::tempdir().unwrap();
        let joining_workspace = Workspace {
            root: joining_dir.path().to_path_buf(),
        };
        let joining_secrets = Arc::new(MemorySecretStore::new());
        let local = Arc::new(
            joining_workspace
                .unlock(joining_secrets.as_ref(), Unlock::Initialize)
                .unwrap(),
        );
        local.seed_test_packages().unwrap();
        create_note(&local, "local edit of the cloud note");
        insert_identical(&local);
        let local_layout = json!({"desktop": [{"id": "local-widget", "x": 0}]});
        local
            .save_dashboard("default", local_layout.clone())
            .unwrap();
        local
            .dispatch(
                "org.example.library",
                "insert",
                json!({"table":"documents","values":{"id":"local-note","title":"local note"}}),
            )
            .unwrap();
        let old_device = local.pending_sync_changes().unwrap()[0].device_id.clone();
        let previous_ids = local
            .pending_sync_changes()
            .unwrap()
            .into_iter()
            .map(|change| change.operation_id)
            .collect::<Vec<_>>();
        local.mark_sync_uploaded(&previous_ids).unwrap();
        let joining = SyncCore::with_secrets(
            joining_workspace.root.clone(),
            local,
            joining_secrets.clone(),
        )
        .unwrap();
        let remote_id = config.vault_id.clone();
        config.vault_id = joining.current_config().unwrap().vault_id;
        joining.configure(minio_request(config)).unwrap();
        assert!(
            matches!(joining.begin_storage_verification(&report).await.unwrap(), VerificationOutcome::RecoveryKey { vault_id } if vault_id == remote_id)
        );
        assert!(
            joining
                .verify_storage_recovery_key(
                    remote_id.clone(),
                    "bad-key".into(),
                    None,
                    false,
                    &report
                )
                .await
                .is_err()
        );
        let root_text = owner.export_root_key().unwrap();
        assert!(matches!(
            joining
                .verify_storage_recovery_key(remote_id.clone(), root_text, None, false, &report)
                .await
                .unwrap(),
            VerificationOutcome::ConfirmSync {
                changes_root: true,
                ..
            }
        ));
        assert!(matches!(
            joining
                .verify_storage_recovery_key(
                    remote_id.clone(),
                    String::new(),
                    Some("verification test passphrase".into()),
                    true,
                    &report
                )
                .await
                .unwrap(),
            VerificationOutcome::ConfirmSync {
                changes_root: true,
                has_local_data: true,
                ..
            }
        ));
        let job_id = uuid::Uuid::new_v4();
        assert!(matches!(
            joining
                .prepare_storage_adoption(job_id, remote_id.clone(), None, &report)
                .await
                .unwrap(),
            VerificationOutcome::ConfirmSync {
                has_local_data: true,
                ..
            }
        ));
        assert!(matches!(
            joining
                .prepare_storage_adoption(
                    job_id,
                    remote_id.clone(),
                    Some(LocalDataChoice::Merge),
                    &report
                )
                .await
                .unwrap(),
            VerificationOutcome::Restarting
        ));
        drop(joining);

        let new_db = Arc::new(
            joining_workspace
                .unlock(joining_secrets.as_ref(), Unlock::Retry)
                .unwrap(),
        );
        assert_eq!(
            joining_workspace.storage_adoption().unwrap().unwrap().phase,
            AdoptionPhase::Ready
        );
        let joined = SyncCore::with_secrets(
            joining_workspace.root.clone(),
            new_db.clone(),
            joining_secrets,
        )
        .unwrap();
        let result = joined.first_storage_sync(true, &report).await.unwrap();
        let protection = joined.status().unwrap().key_protection;
        assert!(protection.passphrase_set && protection.backed_up);
        assert!(joined.current_config().unwrap().primary.enabled);
        assert!(joined.current_config().unwrap().enabled);
        assert!(result.downloaded > 0);
        assert!(result.uploaded > 0);
        assert_eq!(result.conflicts, 2);
        assert!(result.issues.is_none());
        assert_ne!(joined.status().unwrap().device_id, old_device);
        assert_eq!(note_record(&new_db, "n1")["title"], "cloud note");
        assert_eq!(note_record(&new_db, "local-note")["title"], "local note");
        assert_eq!(new_db.pending_sync_changes().unwrap().len(), 0);
        let local_prefix = format!(
            "{}/changes/{}/",
            vault_prefix(&joined.current_config().unwrap()),
            joined.status().unwrap().device_id
        );
        assert!(
            provider
                .list(&local_prefix)
                .await
                .unwrap()
                .iter()
                .any(|object| object.starts_with(&format!("{local_prefix}{:020}-", 1)))
        );
        let conflict_list = new_db.sync_conflicts().unwrap();
        let conflicts = conflict_list.as_array().unwrap();
        let conflict = conflicts
            .iter()
            .find(|row| row["pluginId"] == "org.example.library")
            .unwrap();
        let dashboard_conflict = conflicts
            .iter()
            .find(|row| row["pluginId"] == "core.dashboard")
            .unwrap();
        assert_eq!(new_db.load_dashboard("default").unwrap(), cloud_layout);
        assert_eq!(dashboard_conflict["local"]["layouts"], cloud_layout);
        assert_eq!(dashboard_conflict["remote"]["layouts"], local_layout);
        assert_eq!(conflict["local"]["title"], "cloud note");
        assert_eq!(conflict["remote"]["title"], "local edit of the cloud note");
        assert_eq!(conflict["adoptionLocal"], true);
        owner.sync_now().await.unwrap();
        assert_eq!(note_record(&owner_db, "local-note")["title"], "local note");
        assert_eq!(note_record(&owner_db, "n1")["title"], "cloud note");
        new_db
            .resolve_sync_conflict(conflict["id"].as_str().unwrap(), true)
            .unwrap();
        new_db
            .resolve_sync_conflict(dashboard_conflict["id"].as_str().unwrap(), true)
            .unwrap();
        let result = joined.first_storage_sync(true, &report).await.unwrap();
        assert!(result.issues.is_none());
        assert_eq!(result.conflicts, 0);
        owner.sync_now().await.unwrap();
        assert_eq!(
            note_record(&owner_db, "n1")["title"],
            "local edit of the cloud note"
        );
        assert_eq!(owner_db.load_dashboard("default").unwrap(), local_layout);
        let revised_layout = json!({"desktop": [{"id": "local-widget", "x": 3}]});
        new_db
            .save_dashboard("default", revised_layout.clone())
            .unwrap();
        joined.first_storage_sync(true, &report).await.unwrap();
        owner.sync_now().await.unwrap();
        assert_eq!(owner_db.load_dashboard("default").unwrap(), revised_layout);
        assert!(
            progress
                .lock()
                .unwrap()
                .iter()
                .any(|(step, count)| *step == "uploadLocal"
                    && count.is_some_and(|(processed, total)| processed > 0 && processed == total))
        );
        assert!(matches!(
            joined.begin_storage_verification(&report).await.unwrap(),
            VerificationOutcome::AlreadyVerified
        ));
        let mut joined_config = joined.current_config().unwrap();
        joined
            .record_storage_verification(&mut joined_config, StorageSourceHealth::Unverified)
            .unwrap();
        assert!(matches!(
            joined.begin_storage_verification(&report).await.unwrap(),
            VerificationOutcome::ConfirmSync {
                changes_root: false,
                has_local_data: false,
                ..
            }
        ));
        provider
            .put("unrelated/photo.jpg", b"unrelated".to_vec())
            .await
            .unwrap();
        joined
            .record_storage_verification(&mut joined_config, StorageSourceHealth::Unverified)
            .unwrap();
        assert_eq!(
            joined
                .begin_storage_verification(&report)
                .await
                .unwrap_err()
                .code,
            "STORAGE_BUCKET_LAYOUT"
        );
    });
}

#[test]
#[ignore = "Requires the isolated loopback MinIO test server and ISLUNE_TEST_S3_* variables"]
fn minio_storage_source_verification_and_pause_survive_restart() {
    runtime(async {
        let key = crate::core::vault::VaultKey::new(
            uuid::Uuid::new_v4().to_string(),
            encryption::random_key(),
        )
        .unwrap();
        let (directory, db, service) = keyed_workspace(Arc::new(key));
        let mut config = minio_config(&service);
        config.primary.name = "Personal backups".into();
        config.enabled = true;
        config.cloud_backup_enabled = true;
        config.primary.enabled = true;
        let current = service.configure(minio_request(config)).unwrap();
        assert!(!current.config.primary.enabled);
        assert!(matches!(
            current.storage_source_health,
            StorageSourceHealth::Unverified
        ));
        let mut premature = current.config;
        premature.primary.enabled = true;
        premature.primary.verification = StorageSourceHealth::Healthy;
        assert_eq!(
            service
                .configure(ConfigureSync {
                    config: premature,
                    access_key: None,
                    secret_key: None,
                })
                .unwrap_err()
                .code,
            "STORAGE_SOURCE_UNVERIFIED"
        );

        assert!(service.test_connection().await.unwrap().success);
        let verified = service.status().unwrap();
        assert!(matches!(
            verified.storage_source_health,
            StorageSourceHealth::Healthy
        ));
        assert!(!verified.config.primary.enabled);
        let mut enabled = verified.config;
        enabled.primary.enabled = true;
        assert!(
            service
                .configure(ConfigureSync {
                    config: enabled,
                    access_key: None,
                    secret_key: None,
                })
                .unwrap()
                .config
                .primary
                .available()
        );

        let mut paused = service.current_config().unwrap();
        paused.primary.enabled = false;
        service
            .configure_settings(
                ConfigureSync {
                    config: paused,
                    access_key: None,
                    secret_key: None,
                },
                true,
            )
            .unwrap();
        let reopened =
            SyncCore::with_secrets(directory.path().to_path_buf(), db, service.secrets.clone())
                .unwrap();
        let status = reopened.status().unwrap();
        assert!(status.configured);
        assert!(!status.config.primary.enabled);
        assert!(status.config.enabled && status.config.cloud_backup_enabled);
        assert_eq!(status.config.primary.name, "Personal backups");
        assert!(matches!(
            status.storage_source_health,
            StorageSourceHealth::Healthy
        ));
        reopened.run_scheduled().await.unwrap();
        assert!(reopened.status().unwrap().last_sync_at.is_none());
        assert_eq!(
            reopened.sync_now().await.unwrap_err().code,
            "STORAGE_SOURCE_DISABLED"
        );
        assert_eq!(
            reopened.list_remote_backups().await.unwrap_err().code,
            "STORAGE_SOURCE_DISABLED"
        );
        assert!(reopened.backup_now().await.unwrap().remote_key.is_none());

        let mut invalid = status.config;
        invalid.primary.enabled = true;
        let failed = reopened
            .configure_and_verify(
                ConfigureSync {
                    config: invalid,
                    access_key: Some("invalid-local-test-access".into()),
                    secret_key: Some("invalid-local-test-secret".into()),
                },
                true,
            )
            .await
            .unwrap();
        assert!(failed.configured);
        assert!(!failed.config.primary.enabled);
        assert!(matches!(
            failed.storage_source_health,
            StorageSourceHealth::ConnectionFailed { .. }
        ));
    });
}

#[test]
fn backup_auto_save_and_manual_sync_save_preserve_each_others_settings() {
    let (_directory, db, service) = workspace();
    let mut sync_draft = service.current_config().unwrap();
    let vault_id = sync_draft.vault_id.clone();
    sync_draft.s3_mut().endpoint = "https://saved.example.com".into();
    sync_draft.sync_interval_minutes = 30;
    let saved = runtime(service.update_backup_schedule(BackupScheduleUpdate {
        vault_id: vault_id.clone(),
        change: BackupScheduleChange::LocalBackupEnabled(true),
    }))
    .unwrap();
    assert!(saved.config.s3().endpoint.is_empty());
    assert_eq!(saved.config.sync_interval_minutes, 5);
    assert!(saved.config.local_backup_enabled);

    let saved = runtime(service.update_backup_schedule(BackupScheduleUpdate {
        vault_id: vault_id.clone(),
        change: BackupScheduleChange::LocalBackupIntervalHours(12),
    }))
    .unwrap();
    assert_eq!(saved.config.local_backup_interval_hours, 12);
    assert_eq!(saved.config.cloud_backup_interval_hours, 24);

    let invalid = runtime(service.update_backup_schedule(BackupScheduleUpdate {
        vault_id,
        change: BackupScheduleChange::LocalBackupIntervalHours(0),
    }))
    .unwrap_err();
    assert_eq!(invalid.code, "INVALID_BACKUP_INTERVAL");

    let saved = service
        .configure_settings(
            ConfigureSync {
                config: sync_draft,
                access_key: None,
                secret_key: None,
            },
            true,
        )
        .unwrap()
        .config;
    assert_eq!(saved.s3().endpoint, "https://saved.example.com");
    assert_eq!(saved.sync_interval_minutes, 30);
    assert!(saved.local_backup_enabled);
    assert_eq!(saved.local_backup_interval_hours, 12);
    assert_eq!(
        db.get_setting("sync.preferences").unwrap(),
        serde_json::to_value(saved).unwrap()
    );
}

#[test]
fn cloud_backup_schedule_requires_a_verified_and_enabled_storage_source() {
    let (_directory, _db, service) = workspace();
    let mut config = service.current_config().unwrap();
    let vault_id = config.vault_id.clone();
    let update = |change| {
        runtime(service.update_backup_schedule(BackupScheduleUpdate {
            vault_id: vault_id.clone(),
            change,
        }))
    };

    assert_eq!(
        update(BackupScheduleChange::CloudBackupEnabled(true))
            .unwrap_err()
            .code,
        "STORAGE_SOURCE_DISABLED"
    );

    config.s3_mut().endpoint = "https://saved.example.com".into();
    config.s3_mut().bucket = "cloud-backups".into();
    service
        .record_storage_verification(&mut config, StorageSourceHealth::Unverified)
        .unwrap();
    assert_eq!(
        update(BackupScheduleChange::CloudBackupIntervalHours(48))
            .unwrap_err()
            .code,
        "STORAGE_SOURCE_DISABLED"
    );

    service
        .record_storage_verification(&mut config, StorageSourceHealth::Healthy)
        .unwrap();
    assert_eq!(
        update(BackupScheduleChange::CloudBackupEnabled(true))
            .unwrap_err()
            .code,
        "STORAGE_SOURCE_DISABLED"
    );

    config.primary.enabled = true;
    service
        .record_storage_verification(&mut config, StorageSourceHealth::Healthy)
        .unwrap();
    assert!(
        update(BackupScheduleChange::CloudBackupEnabled(true))
            .unwrap()
            .config
            .cloud_backup_enabled
    );
    assert_eq!(
        update(BackupScheduleChange::CloudBackupIntervalHours(48))
            .unwrap()
            .config
            .cloud_backup_interval_hours,
        48
    );
}

#[test]
fn local_schedule_completes_when_sync_and_cloud_backup_fail() {
    let key = crate::core::vault::VaultKey::new(
        uuid::Uuid::new_v4().to_string(),
        encryption::random_key(),
    )
    .unwrap();
    let (directory, db, service) = keyed_workspace(Arc::new(key));
    runtime(async {
        service.run_scheduled().await.unwrap();
        assert!(service.list_backups().unwrap().is_empty());

        // Model an enabled source whose credentials were removed from the system keyring.
        let mut config = service.current_config().unwrap();
        config.s3_mut().endpoint = "http://127.0.0.1:9000".into();
        config.s3_mut().bucket = "unconfigured-credentials".into();
        config.primary.verification = StorageSourceHealth::Healthy;
        config.primary.enabled = true;
        config.enabled = true;
        config.local_backup_enabled = true;
        config.cloud_backup_enabled = true;
        service.persist_config(&config).unwrap();
        let service =
            SyncCore::with_secrets(directory.path().to_path_buf(), db, service.secrets.clone())
                .unwrap();
        let error = service.run_scheduled().await.unwrap_err();
        assert_eq!(error.code, "CREDENTIALS_REQUIRED");

        let status = service.status().unwrap();
        let backups = service.list_backups().unwrap();
        assert_eq!(backups.len(), 1);
        let record = &backups[0];
        assert_eq!(
            Path::new(&record.path).parent(),
            Some(directory.path().join("backups").as_path())
        );
        assert!(Path::new(&record.path).is_file());
        let time = chrono::DateTime::parse_from_rfc3339(&record.created_at).unwrap();
        let id = uuid::Uuid::parse_str(&record.id).unwrap();
        assert_eq!(
            Path::new(&record.path).file_name().unwrap(),
            backup_file_name(id, time.to_utc()).as_str()
        );
        assert_eq!(status.last_backup_at.as_ref(), Some(&record.created_at));
        assert!(status.last_cloud_backup_at.is_none());
        assert!(status.cloud_backup_error.is_some());
        assert!(status.local_backup_error.is_none());
    });
}

#[test]
fn foreign_backup_requires_its_key_and_restores_data_under_the_current_vault() {
    use crate::core::vault::VaultKey;

    let source_key =
        VaultKey::new(uuid::Uuid::new_v4().to_string(), encryption::random_key()).unwrap();
    let target_key =
        VaultKey::new(uuid::Uuid::new_v4().to_string(), encryption::random_key()).unwrap();
    let (source_dir, source_db, source) = keyed_workspace(Arc::new(source_key));
    let (target_dir, target_db, target) = keyed_workspace(Arc::new(target_key));
    create_note(&source_db, "foreign note");
    create_note(&target_db, "local note");
    fs::write(
        source_dir.path().join("attachments/source.txt"),
        b"foreign attachment",
    )
    .unwrap();
    let recovery = source.export_root_key().unwrap();
    let current_recovery = target.export_recovery_key(None).unwrap();
    let backup = source
        .export_backup(
            source_dir
                .path()
                .join("foreign.islune-backup")
                .to_string_lossy()
                .into_owned(),
        )
        .unwrap();

    let mut config = target.current_config().unwrap();
    config.enabled = true;
    config.local_backup_enabled = true;
    config.cloud_backup_enabled = true;
    target.persist_config(&config).unwrap();
    *target.config.lock().unwrap() = config;
    let request = RestoreRequest { path: backup.path };
    let title = || {
        target_db
            .lock()
            .unwrap()
            .query_row(
                "SELECT title FROM library_documents WHERE id='n1'",
                [],
                |row| row.get::<_, String>(0),
            )
            .unwrap()
    };
    for (key, code) in [
        (None, "BACKUP_KEY_REQUIRED"),
        (
            Some(Zeroizing::new(current_recovery.clone())),
            "BACKUP_KEY_INVALID",
        ),
    ] {
        let failure =
            runtime(target.restore_backup_with_progress(request.clone(), key, &|_, _| {}))
                .unwrap_err();
        assert_eq!(failure.code, code);
        assert_eq!(title(), "local note");
        assert!(target.list_backups().unwrap().is_empty());
    }

    let progress = std::cell::RefCell::new(Vec::new());
    let safety = runtime(target.restore_backup_with_progress(
        request,
        Some(Zeroizing::new(recovery)),
        &|step, percent| progress.borrow_mut().push((step, percent)),
    ))
    .unwrap();
    let progress = progress.into_inner();
    assert_eq!(progress.last(), Some(&("恢复完成", 100)));
    assert!(progress.windows(2).all(|pair| pair[0].1 <= pair[1].1));
    assert!(
        progress
            .iter()
            .any(|(_, percent)| *percent > 10 && *percent < 60)
    );
    assert_eq!(target.export_recovery_key(None).unwrap(), current_recovery);
    assert_eq!(title(), "foreign note");
    assert_eq!(
        fs::read(target_dir.path().join("attachments/source.txt")).unwrap(),
        b"foreign attachment"
    );
    assert!(Path::new(&safety.path).exists());
    let config = target.current_config().unwrap();
    assert!(!config.enabled && !config.local_backup_enabled && !config.cloud_backup_enabled);
    assert_eq!(
        target_db.get_setting("sync.preferences").unwrap(),
        serde_json::to_value(config).unwrap()
    );
}

#[test]
fn local_backup_restores_database_and_attachment_and_rotates_device() {
    use rusqlite::limits::Limit;

    let key = crate::core::vault::VaultKey::new(
        uuid::Uuid::new_v4().to_string(),
        encryption::random_key(),
    )
    .unwrap();
    let (directory, db, service) = keyed_workspace(Arc::new(key));
    create_note(&db, "before backup");
    fs::write(
        directory.path().join("attachments/example.txt"),
        b"attachment content",
    )
    .unwrap();
    let device_before = service.status().unwrap().device_id;
    let backup = service
        .export_backup(
            directory
                .path()
                .join("saved.islune-backup")
                .to_string_lossy()
                .into(),
        )
        .unwrap();
    assert!(Path::new(&backup.path).is_file());
    assert!(service.list_backups().unwrap().is_empty());
    assert_eq!(service.status().unwrap().last_backup_at, None);
    db.dispatch(
        "org.example.library",
        "update",
        json!({"table":"documents","where":{"id":"n1"},"values":{"title":"after backup"}}),
    )
    .unwrap();
    fs::remove_file(directory.path().join("attachments/example.txt")).unwrap();
    {
        let connection = db.lock().unwrap();
        connection
            .execute_batch(
                "PRAGMA journal_mode=DELETE; PRAGMA foreign_keys=OFF; PRAGMA trusted_schema=ON;
                 PRAGMA synchronous=FULL; PRAGMA temp_store=FILE; PRAGMA cache_size=-1024;
                 PRAGMA wal_autocheckpoint=1; PRAGMA busy_timeout=20;",
            )
            .unwrap();
        connection
            .set_limit(Limit::SQLITE_LIMIT_LENGTH, 2 * 1024 * 1024)
            .unwrap();
        connection
            .set_limit(Limit::SQLITE_LIMIT_SQL_LENGTH, 128 * 1024)
            .unwrap();
    }
    let safety = runtime(service.restore_backup(RestoreRequest { path: backup.path })).unwrap();
    {
        let connection = db.lock().unwrap();
        let journal_mode: String = connection
            .pragma_query_value(None, "journal_mode", |row| row.get(0))
            .unwrap();
        assert_eq!(journal_mode, "wal");
        for (name, expected) in [
            ("foreign_keys", 1),
            ("trusted_schema", 0),
            ("synchronous", 1),
            ("temp_store", 2),
            ("cache_size", -32768),
            ("wal_autocheckpoint", 4096),
            ("busy_timeout", 5000),
        ] {
            let actual: i32 = connection
                .pragma_query_value(None, name, |row| row.get(0))
                .unwrap();
            assert_eq!(actual, expected, "{name} after restore");
        }
        assert_eq!(
            connection.limit(Limit::SQLITE_LIMIT_LENGTH).unwrap(),
            8 * 1024 * 1024
        );
        assert_eq!(
            connection.limit(Limit::SQLITE_LIMIT_SQL_LENGTH).unwrap(),
            256 * 1024
        );
    }
    assert!(std::path::Path::new(&safety.path).exists());
    assert_ne!(service.status().unwrap().device_id, device_before);
    assert_eq!(
        db.dispatch(
            "org.example.library",
            "select",
            json!({"table":"documents"})
        )
        .unwrap()[0]["title"],
        "before backup"
    );
    assert_eq!(
        fs::read(directory.path().join("attachments/example.txt")).unwrap(),
        b"attachment content"
    );
    let history = service.list_backups().unwrap();
    assert_eq!(history.len(), 2);
    assert!(
        history
            .iter()
            .any(|r| r.snapshot_kind.is_none() && r.id == safety.id)
    );
    assert!(
        history
            .iter()
            .any(|r| r.snapshot_kind == Some(SnapshotKind::Restore))
    );
}

#[test]
fn legacy_exports_are_hidden_and_do_not_count_as_the_last_managed_backup() {
    let key = crate::core::vault::VaultKey::new(
        uuid::Uuid::new_v4().to_string(),
        encryption::random_key(),
    )
    .unwrap();
    let (directory, db, service) = keyed_workspace(Arc::new(key));
    let reopen = || {
        SyncCore::with_secrets(
            directory.path().to_path_buf(),
            db.clone(),
            Arc::new(MemorySecretStore::new()),
        )
        .unwrap()
    };
    let mut exported = service
        .export_backup(
            directory
                .path()
                .join("backups/hand-picked.islune-backup")
                .to_string_lossy()
                .into_owned(),
        )
        .unwrap();
    service.record_backup(&exported).unwrap();
    service
        .set_meta("last_backup_at", &exported.created_at)
        .unwrap();
    let service = reopen();
    assert!(service.list_backups().unwrap().is_empty());
    assert_eq!(service.status().unwrap().last_backup_at, None);

    let managed = runtime(service.backup_now()).unwrap();
    exported.created_at = (chrono::DateTime::parse_from_rfc3339(&managed.created_at).unwrap()
        + chrono::Duration::seconds(1))
    .to_rfc3339();
    service.record_backup(&exported).unwrap();
    service
        .set_meta("last_backup_at", &exported.created_at)
        .unwrap();
    let reopened = reopen();

    let history = reopened.list_backups().unwrap();
    assert_eq!(history.len(), 1);
    assert_eq!(history[0].id, managed.id);
    assert_eq!(
        reopened.status().unwrap().last_backup_at,
        Some(managed.created_at)
    );
    assert!(Path::new(&exported.path).is_file());
}

#[test]
fn backup_authentication_failure_never_changes_live_records() {
    let id = uuid::Uuid::new_v4().to_string();
    let key = crate::core::vault::VaultKey::new(id.clone(), encryption::random_key()).unwrap();
    let (directory, db, service) = keyed_workspace(Arc::new(key));
    create_note(&db, "keep me");
    let record = service
        .export_backup(
            directory
                .path()
                .join("saved.islune-backup")
                .to_string_lossy()
                .into(),
        )
        .unwrap();
    let wrong_key = crate::core::vault::VaultKey::new(id, encryption::random_key()).unwrap();
    assert!(backup::prepare_restore(Path::new(&record.path), &wrong_key).is_err());
    let mut corrupt = fs::read(&record.path).unwrap();
    let index = corrupt.len() - 1;
    corrupt[index] ^= 1;
    let corrupt_path = directory.path().join("corrupt.islune-backup");
    fs::write(&corrupt_path, corrupt).unwrap();
    assert!(
        runtime(service.restore_backup(RestoreRequest {
            path: corrupt_path.to_string_lossy().into()
        }))
        .is_err()
    );
    assert_eq!(
        db.dispatch(
            "org.example.library",
            "select",
            json!({"table":"documents"})
        )
        .unwrap()[0]["title"],
        "keep me"
    );
}

#[test]
fn credentials_are_kept_out_of_configuration_and_database() {
    let (directory, db, service) = workspace();
    let config = service.status().unwrap().config;
    service
        .configure(ConfigureSync {
            config,
            access_key: Some("ACCESS_EXAMPLE".into()),
            secret_key: Some("SECRET_NEVER_PERSIST_PLAIN".into()),
        })
        .unwrap();
    let config_bytes = db.get_setting("sync.preferences").unwrap().to_string();
    assert!(!config_bytes.contains("ACCESS_EXAMPLE"));
    assert!(!config_bytes.contains("SECRET_NEVER_PERSIST_PLAIN"));
    let snapshot = directory.path().join("test.db");
    db.create_backup(&snapshot).unwrap();
    let bytes = fs::read(snapshot).unwrap();
    assert!(
        !bytes
            .windows(26)
            .any(|window| window == b"SECRET_NEVER_PERSIST_PLAIN")
    );
}

#[test]
fn encrypted_two_device_changes_are_idempotent_and_preserve_conflicts() {
    let (_one, a, _service_a) = workspace();
    let (_two, b, service_b) = workspace();
    create_note(&a, "initial");
    let change = a
        .pending_sync_changes()
        .unwrap()
        .into_iter()
        .find(|op| op.record_id == "n1")
        .unwrap();
    let key = encryption::random_key();
    let encrypted = encryption::seal(
        &key,
        &serde_json::to_vec(&change).unwrap(),
        b"change-object",
    )
    .unwrap();
    let received: SyncChange =
        serde_json::from_slice(&encryption::open(&key, &encrypted, b"change-object").unwrap())
            .unwrap();
    assert_eq!(
        b.apply_remote_change(&received).unwrap(),
        RemoteApplyOutcome::Applied
    );
    assert_eq!(
        b.apply_remote_change(&received).unwrap(),
        RemoteApplyOutcome::Duplicate
    );
    a.dispatch(
        "org.example.library",
        "update",
        json!({"table":"documents","where":{"id":"n1"},"values":{"title":"device A"}}),
    )
    .unwrap();
    b.dispatch(
        "org.example.library",
        "update",
        json!({"table":"documents","where":{"id":"n1"},"values":{"title":"device B"}}),
    )
    .unwrap();
    let remote = a
        .pending_sync_changes()
        .unwrap()
        .into_iter()
        .filter(|op| op.record_id == "n1")
        .max_by_key(|op| op.sequence)
        .unwrap();
    assert_eq!(
        b.apply_remote_change(&remote).unwrap(),
        RemoteApplyOutcome::Conflict
    );
    assert_eq!(
        b.apply_remote_change(&remote).unwrap(),
        RemoteApplyOutcome::Duplicate
    );
    assert_eq!(
        b.dispatch(
            "org.example.library",
            "select",
            json!({"table":"documents"})
        )
        .unwrap()[0]["title"],
        "device B"
    );
    let count: i64 = b
        .connection
        .lock()
        .unwrap()
        .query_row(
            "SELECT count(*) FROM core_sync_conflicts WHERE resolved_at IS NULL",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(count, 1);
    let conflicts = service_b.conflicts().unwrap();
    assert_eq!(conflicts[0]["remote"]["title"], "device A");
    let id = conflicts[0]["id"].as_str().unwrap();
    let resolved = service_b.resolve_conflict(id, true).unwrap();
    assert_eq!(resolved["title"], "device A");
    assert_eq!(service_b.status().unwrap().conflicts, 0);
    assert_eq!(
        service_b.resolve_conflict(id, false).unwrap_err().code,
        "CONFLICT_NOT_FOUND"
    );
}

#[test]
fn recovery_key_moves_between_devices_without_s3_credentials() {
    let (_one, _a, service_a) = workspace();
    let (_two, _b, service_b) = workspace();
    let recovery = service_a
        .export_recovery_key(Some("long personal recovery password".into()))
        .unwrap();
    assert!(
        service_b
            .import_recovery_key(recovery.clone(), Some("wrong password".into()))
            .is_err()
    );
    let restored = service_b
        .import_recovery_key(recovery, Some("long personal recovery password".into()))
        .unwrap();
    assert_eq!(
        restored.config.vault_id,
        service_a.status().unwrap().config.vault_id
    );
    assert!(!restored.config.enabled);
    assert_eq!(
        runtime(service_b.test_connection()).unwrap_err().code,
        "S3_NOT_CONFIGURED"
    );
}

#[test]
fn insecure_remote_and_path_traversal_configuration_is_rejected() {
    let (_directory, _db, service) = workspace();
    let mut config = service.status().unwrap().config;
    config.s3_mut().endpoint = "http://remote.example.com".into();
    assert_eq!(
        service
            .configure(ConfigureSync {
                config: config.clone(),
                access_key: None,
                secret_key: None
            })
            .unwrap_err()
            .code,
        "INSECURE_ENDPOINT"
    );
    config.s3_mut().endpoint = "http://127.0.0.1:9000".into();
    config.primary.prefix = "../outside".into();
    assert!(
        service
            .configure(ConfigureSync {
                config,
                access_key: None,
                secret_key: None
            })
            .is_err()
    );
}

#[test]
fn passphrase_setup_is_truthful_offline_and_unlocks_without_key_export() {
    let (directory, db, service) = workspace();
    let expected = service.export_recovery_key(None).unwrap();
    let availability =
        runtime(service.set_recovery_passphrase("independent personal recovery passphrase".into()))
            .unwrap();
    assert!(availability.available_locally);
    assert!(!availability.available_remotely);
    let fresh = SyncCore::with_secrets(
        directory.path().to_path_buf(),
        db,
        Arc::new(MemorySecretStore::new()),
    )
    .unwrap();
    assert!(runtime(fresh.unlock_with_passphrase("wrong passphrase".into())).is_err());
    runtime(fresh.unlock_with_passphrase("independent personal recovery passphrase".into()))
        .unwrap();
    assert_eq!(fresh.export_recovery_key(None).unwrap(), expected);
}

#[test]
fn corrupt_sync_configuration_disables_cloud_without_blocking_local_data() {
    let (directory, db, service) = workspace();
    create_note(&db, "local data survives");
    let vault = service.status().unwrap().config.vault_id;
    let exported = service.export_recovery_key(None).unwrap();
    fs::write(
        directory.path().join("sync/config.json"),
        b"corrupt configuration",
    )
    .unwrap();
    let recovered = SyncCore::with_secrets(
        directory.path().to_path_buf(),
        db.clone(),
        service.secrets.clone(),
    )
    .unwrap();
    assert_eq!(recovered.status().unwrap().config.vault_id, vault);
    assert!(!recovered.status().unwrap().config.enabled);
    assert_eq!(recovered.export_recovery_key(None).unwrap(), exported);
    assert_eq!(
        db.dispatch(
            "org.example.library",
            "select",
            json!({"table":"documents"})
        )
        .unwrap()[0]["title"],
        "local data survives"
    );
}

#[cfg(not(target_os = "android"))]
#[test]
#[ignore = "Requires local MinIO and ISLUNE_TEST_S3_ENDPOINT/BUCKET/ACCESS_KEY/SECRET_KEY environment variables"]
fn minio_two_device_encrypted_sync_and_remote_backup_restore() {
    runtime(async {
        use crate::core::vault::VaultKey;
        let key =
            VaultKey::new(uuid::Uuid::new_v4().to_string(), encryption::random_key()).unwrap();
        let (_one, a, service_a) = keyed_workspace(Arc::new(key));
        let mut config = service_a.status().unwrap().config;
        config.s3_mut().endpoint =
            std::env::var("ISLUNE_TEST_S3_ENDPOINT").expect("MinIO endpoint");
        config.s3_mut().bucket = std::env::var("ISLUNE_TEST_S3_BUCKET").expect("MinIO bucket");
        config.primary.prefix = format!("islune-tests/{}", uuid::Uuid::new_v4());
        config.enabled = true;
        config.local_backup_enabled = true;
        config.cloud_backup_enabled = true;
        configure_minio(&service_a, config.clone()).await;
        let availability = service_a
            .set_recovery_passphrase("cloud independent recovery phrase".into())
            .await
            .unwrap();
        assert!(availability.available_remotely);
        let recovery = service_a.export_recovery_key(None).unwrap();
        let (id, root) = encryption::import_key(&recovery, None).unwrap();
        let (_two, b, service_b) = keyed_workspace(Arc::new(VaultKey::new(id, root).unwrap()));
        configure_minio(&service_b, config).await;
        create_note(&a, "from device A");
        service_a.sync_now().await.unwrap();
        service_b.sync_now().await.unwrap();
        assert_eq!(
            b.dispatch(
                "org.example.library",
                "select",
                json!({"table":"documents"})
            )
            .unwrap()[0]["title"],
            "from device A"
        );
        // This third device receives no exported recovery key file.
        let mut config_c = ConfigureSync {
            config: service_a.status().unwrap().config,
            access_key: Some(std::env::var("ISLUNE_TEST_S3_ACCESS_KEY").unwrap()),
            secret_key: Some(std::env::var("ISLUNE_TEST_S3_SECRET_KEY").unwrap()),
        };
        let envelope = load_recovery_envelope(_one.path(), Some(&mut config_c))
            .await
            .unwrap();
        let (id, root) =
            encryption::import_key(&envelope, Some("cloud independent recovery phrase")).unwrap();
        let (_three, c, service_c) = keyed_workspace(Arc::new(VaultKey::new(id, root).unwrap()));
        configure_minio(&service_c, config_c.config).await;
        service_c.sync_now().await.unwrap();
        assert_eq!(
            c.dispatch(
                "org.example.library",
                "select",
                json!({"table":"documents"})
            )
            .unwrap()[0]["title"],
            "from device A"
        );
        let record = service_a.backup_now().await.unwrap();
        let listed = service_b.list_remote_backups().await.unwrap();
        let remote = listed.iter().find(|backup| backup.id == record.id).unwrap();
        assert_eq!(remote.remote_key, record.remote_key);
        assert_eq!(
            Path::new(&record.path).file_name().unwrap(),
            remote.path.rsplit('/').next().unwrap()
        );
        a.dispatch(
            "org.example.library",
            "update",
            json!({"table":"documents","where":{"id":"n1"},"values":{"title":"later cloud revision after snapshot"}}),
        )
        .unwrap();
        service_a.sync_now().await.unwrap();
        b.dispatch(
            "org.example.library",
            "update",
            json!({"table":"documents","where":{"id":"n1"},"values":{"title":"local edit preserved in safety backup"}}),
        )
        .unwrap();
        let safety = service_b
            .restore_backup(RestoreRequest {
                path: remote.path.clone(),
            })
            .await
            .unwrap();
        assert!(std::path::Path::new(&safety.path).is_file());
        assert_eq!(note_record(&b, "n1")["title"], "from device A");
        service_b.sync_now().await.unwrap();
        assert_eq!(
            note_record(&b, "n1")["title"],
            "later cloud revision after snapshot"
        );
    });
}

#[test]
#[ignore = "Requires local MinIO and ISLUNE_TEST_S3_ENDPOINT/BUCKET/ACCESS_KEY/SECRET_KEY environment variables"]
fn minio_scheduled_backup_destinations_follow_independent_intervals() {
    let key = crate::core::vault::VaultKey::new(
        uuid::Uuid::new_v4().to_string(),
        encryption::random_key(),
    )
    .unwrap();
    let (_directory, _, service) = keyed_workspace(Arc::new(key));
    let mut config = minio_config(&service);
    config.enabled = false;
    config.local_backup_enabled = false;
    config.cloud_backup_enabled = true;
    config.local_backup_interval_hours = 1;
    config.cloud_backup_interval_hours = 8;
    runtime(async {
        configure_minio(&service, config.clone()).await;
        service.run_scheduled().await.unwrap();
        assert!(service.list_backups().unwrap().is_empty());
        let cloud = service.list_remote_backups().await.unwrap();
        assert_eq!(cloud.len(), 1);
        assert!(
            cloud[0]
                .path
                .starts_with(&format!("s3:{}", backup_prefix(&config)))
        );
        assert!(cloud[0].path.ends_with("Z.islune-backup"));
        assert!(service.status().unwrap().last_backup_at.is_none());

        config.local_backup_enabled = true;
        configure_minio(&service, config).await;
        service.run_scheduled().await.unwrap();
        assert_eq!(service.list_backups().unwrap().len(), 1);
        assert_eq!(service.list_remote_backups().await.unwrap().len(), 1);

        let hours_ago = |hours| (chrono::Utc::now() - chrono::Duration::hours(hours)).to_rfc3339();
        service.set_meta("last_backup_at", &hours_ago(2)).unwrap();
        service
            .set_meta("last_cloud_backup_at", &hours_ago(2))
            .unwrap();
        service.run_scheduled().await.unwrap();
        assert_eq!(service.list_backups().unwrap().len(), 2);
        assert_eq!(service.list_remote_backups().await.unwrap().len(), 1);

        service.set_meta("last_backup_at", &hours_ago(2)).unwrap();
        service
            .set_meta("last_cloud_backup_at", &hours_ago(9))
            .unwrap();
        service.run_scheduled().await.unwrap();
        let local = service.list_backups().unwrap();
        let cloud = service.list_remote_backups().await.unwrap();
        assert_eq!(local.len(), 3);
        assert_eq!(cloud.len(), 2);
        let shared = cloud
            .iter()
            .find(|remote| remote.id == local[0].id)
            .unwrap();
        assert_eq!(shared.created_at, local[0].created_at);
    });
}

type MinioDevice = (tempfile::TempDir, Arc<Database>, SyncCore);

fn minio_config(service: &SyncCore) -> SyncConfig {
    let mut config = service.status().unwrap().config;
    config.s3_mut().endpoint = std::env::var("ISLUNE_TEST_S3_ENDPOINT").expect("MinIO endpoint");
    assert!(
        config.s3().endpoint.starts_with("http://127.0.0.1:")
            || config.s3().endpoint.starts_with("http://localhost:")
            || config.s3().endpoint.starts_with("http://[::1]:"),
        "These fault-injection tests only target an isolated loopback MinIO instance"
    );
    config.s3_mut().bucket = std::env::var("ISLUNE_TEST_S3_BUCKET").expect("MinIO bucket");
    config.primary.prefix = format!("islune-tests/{}", uuid::Uuid::new_v4());
    config.enabled = true;
    config.local_backup_enabled = true;
    config.cloud_backup_enabled = true;
    config
}

fn minio_request(config: SyncConfig) -> ConfigureSync {
    ConfigureSync {
        config,
        access_key: Some(std::env::var("ISLUNE_TEST_S3_ACCESS_KEY").expect("MinIO access key")),
        secret_key: Some(std::env::var("ISLUNE_TEST_S3_SECRET_KEY").expect("MinIO secret key")),
    }
}

async fn configure_minio(service: &SyncCore, config: SyncConfig) -> SyncConfig {
    let mut config = service
        .configure_and_verify(minio_request(config), false)
        .await
        .unwrap()
        .config;
    config.primary.enabled = true;
    service
        .configure(ConfigureSync {
            config,
            access_key: None,
            secret_key: None,
        })
        .unwrap()
        .config
}

async fn minio_pair() -> (MinioDevice, MinioDevice, SyncConfig) {
    let first = workspace();
    let second = workspace();
    let config = configure_minio(&first.2, minio_config(&first.2)).await;
    second
        .2
        .import_recovery_key(first.2.export_recovery_key(None).unwrap(), None)
        .unwrap();
    configure_minio(&second.2, config.clone()).await;
    (first, second, config)
}

fn note_record(db: &Database, id: &str) -> serde_json::Value {
    db.dispatch(
        "org.example.library",
        "select",
        json!({"table":"documents","where":{"id":id},"includeDeleted":true}),
    )
    .unwrap()[0]
        .clone()
}

fn record_conflict(db: &Database, id: &str) -> serde_json::Value {
    db.sync_conflicts()
        .unwrap()
        .as_array()
        .unwrap()
        .iter()
        .find(|value| value["recordId"] == id)
        .unwrap_or_else(|| panic!("Expected an unresolved conflict for record {id}"))
        .clone()
}

fn sync_log_count(db: &Database) -> i64 {
    db.connection
        .lock()
        .unwrap()
        .query_row("SELECT count(*) FROM core_sync_changes", [], |row| {
            row.get(0)
        })
        .unwrap()
}

#[test]
#[ignore = "Requires the isolated loopback MinIO test server and ISLUNE_TEST_S3_* variables"]
fn minio_offline_conflicts_deletion_and_replay_are_lossless() {
    runtime(async {
        let ((_one, a, service_a), (_two, b, service_b), _config) = minio_pair().await;
        create_note(&a, "shared initial revision");
        service_a.sync_now().await.unwrap();
        service_b.sync_now().await.unwrap();

        // Both commits descend from the same received revision while neither sees the other.
        for (db, title) in [(&a, "offline edit A"), (&b, "offline edit B")] {
            db.dispatch(
                "org.example.library",
                "update",
                json!({"table":"documents","where":{"id":"n1"},"values":{"title":title}}),
            )
            .unwrap();
        }
        b.dispatch(
            "org.example.library",
            "insert",
            json!({"table":"documents","values":{"id":"from-b","title":"independent B note"}}),
        )
        .unwrap();
        service_a.sync_now().await.unwrap();
        service_b.sync_now().await.unwrap();
        service_a.sync_now().await.unwrap();
        assert_eq!(note_record(&a, "from-b")["title"], "independent B note");
        assert_eq!(note_record(&a, "n1")["title"], "offline edit A");
        assert_eq!(note_record(&b, "n1")["title"], "offline edit B");
        assert_eq!(
            record_conflict(&a, "n1")["remote"]["title"],
            "offline edit B"
        );
        let conflict_b = record_conflict(&b, "n1");
        assert_eq!(conflict_b["remote"]["title"], "offline edit A");

        b.resolve_sync_conflict(conflict_b["id"].as_str().unwrap(), true)
            .unwrap();
        service_b.sync_now().await.unwrap();
        service_a.sync_now().await.unwrap();
        service_b.sync_now().await.unwrap();
        assert_eq!(note_record(&a, "n1")["title"], "offline edit A");
        assert_eq!(note_record(&b, "n1")["title"], "offline edit A");
        assert!(a.sync_conflicts().unwrap().as_array().unwrap().is_empty());
        assert!(b.sync_conflicts().unwrap().as_array().unwrap().is_empty());

        // Replay the immutable objects as after a crash before cursor checkpointing.
        let row_before = note_record(&b, "n1");
        let logs_before = sync_log_count(&b);
        b.connection
            .lock()
            .unwrap()
            .execute("DELETE FROM core_sync_cursors", [])
            .unwrap();
        let replay = service_b.sync_now().await.unwrap();
        assert!(replay.downloaded > 0);
        assert!(replay.duplicates > 0);
        assert_eq!(note_record(&b, "n1"), row_before);
        assert_eq!(sync_log_count(&b), logs_before);
        let repeated = service_b.sync_now().await.unwrap();
        assert_eq!(repeated.uploaded, 0);
        assert_eq!(repeated.downloaded, 0);
        assert_eq!(service_b.status().unwrap().pending_changes, 0);

        a.dispatch(
            "org.example.library",
            "insert",
            json!({"table":"documents","values":{"id":"delete-race","title":"before deletion"}}),
        )
        .unwrap();
        service_a.sync_now().await.unwrap();
        service_b.sync_now().await.unwrap();
        a.dispatch(
            "org.example.library",
            "delete",
            json!({"table":"documents","where":{"id":"delete-race"}}),
        )
        .unwrap();
        b.dispatch(
            "org.example.library",
            "update",
            json!({"table":"documents","where":{"id":"delete-race"},"values":{"title":"concurrent edit after offline delete"}}),
        )
        .unwrap();
        service_a.sync_now().await.unwrap();
        service_b.sync_now().await.unwrap();
        service_a.sync_now().await.unwrap();
        assert!(note_record(&a, "delete-race")["deleted_at"].is_string());
        assert!(note_record(&b, "delete-race")["deleted_at"].is_null());
        assert_eq!(
            record_conflict(&a, "delete-race")["remote"]["title"],
            "concurrent edit after offline delete"
        );
        let deletion = record_conflict(&b, "delete-race");
        assert!(deletion["remote"]["deleted_at"].is_string());
        b.resolve_sync_conflict(deletion["id"].as_str().unwrap(), true)
            .unwrap();
        service_b.sync_now().await.unwrap();
        service_a.sync_now().await.unwrap();
        for db in [&a, &b] {
            assert!(note_record(db, "delete-race")["deleted_at"].is_string());
            assert!(
                db.dispatch(
                    "org.example.library",
                    "select",
                    json!({"table":"documents","where":{"id":"delete-race"}}),
                )
                .unwrap()
                .as_array()
                .unwrap()
                .is_empty()
            );
            assert!(db.sync_conflicts().unwrap().as_array().unwrap().is_empty());
        }
    });
}

#[test]
#[ignore = "Requires the isolated loopback MinIO test server and ISLUNE_TEST_S3_* variables"]
fn minio_real_attachments_tampering_and_wrong_key_preserve_data() {
    use crate::core::services::CoreServices;
    use base64::{Engine, engine::general_purpose::STANDARD};

    runtime(async {
        let ((one, a, service_a), (two, b, service_b), config) = minio_pair().await;
        let services_a = CoreServices::new(one.path().to_path_buf(), a.clone()).unwrap();
        let services_b = CoreServices::new(two.path().to_path_buf(), b.clone()).unwrap();
        // Cross the 4 MiB chunk boundary through the public Core attachment service.
        let bytes: Vec<u8> = (0..4 * 1024 * 1024 + 37).map(|i| (i % 251) as u8).collect();
        let digest = hex::encode(Sha256::digest(&bytes));
        let attachment = services_a
            .import_attachment_bytes("org.example.library", "跨设备附件.bin", &bytes)
            .unwrap();
        let attachment_id = attachment["id"].as_str().unwrap();
        assert_eq!(attachment["sha256"], digest);
        assert_eq!(service_a.sync_now().await.unwrap().attachments_uploaded, 1);
        assert_eq!(
            service_b.sync_now().await.unwrap().attachments_downloaded,
            1
        );
        let received = services_b
            .read_attachment("org.example.library", attachment_id)
            .unwrap();
        let received_bytes = STANDARD
            .decode(
                received["dataUrl"]
                    .as_str()
                    .unwrap()
                    .split_once(',')
                    .unwrap()
                    .1,
            )
            .unwrap();
        assert_eq!(received_bytes, bytes);
        assert_eq!(hex::encode(Sha256::digest(&received_bytes)), digest);

        let duplicate = services_a
            .import_attachment_bytes("org.example.library", "同内容不同引用.bin", &bytes)
            .unwrap();
        assert_ne!(duplicate["id"], attachment["id"]);
        service_a.sync_now().await.unwrap();
        assert_eq!(
            service_b.sync_now().await.unwrap().attachments_downloaded,
            0
        );
        services_b
            .read_attachment("org.example.library", duplicate["id"].as_str().unwrap())
            .unwrap();
        let distinct_blobs: i64 = b
            .connection
            .lock()
            .unwrap()
            .query_row(
                "SELECT count(DISTINCT path) FROM core_attachments",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(distinct_blobs, 1);
        let reverse = services_b
            .import_attachment_bytes(
                "org.example.library",
                "from-b.txt",
                b"real attachment from device B",
            )
            .unwrap();
        service_b.sync_now().await.unwrap();
        service_a.sync_now().await.unwrap();
        let returned = services_a
            .read_attachment("org.example.library", reverse["id"].as_str().unwrap())
            .unwrap();
        assert_eq!(
            STANDARD
                .decode(
                    returned["dataUrl"]
                        .as_str()
                        .unwrap()
                        .split_once(',')
                        .unwrap()
                        .1
                )
                .unwrap(),
            b"real attachment from device B"
        );

        let provider = service_a.primary_provider(&config).await.unwrap();
        let key = service_a.vault_key(&config.vault_id).unwrap();
        let prefix = vault_prefix(&config);
        let relative_path = format!("{}/{}", &digest[..2], digest);
        let mut damaged_chunks = std::collections::BTreeMap::new();
        for object in provider
            .list(&format!("{prefix}/attachments/objects/"))
            .await
            .unwrap()
        {
            let ciphertext = provider.get(&object, 16 * 1024 * 1024).await.unwrap();
            let manifest: serde_json::Value = serde_json::from_slice(
                &encryption::open(&key, &ciphertext, object.as_bytes()).unwrap(),
            )
            .unwrap();
            if manifest["path"] != relative_path {
                continue;
            }
            for chunk in manifest["chunks"].as_array().unwrap() {
                let chunk_key = chunk.as_str().unwrap().to_owned();
                let original = provider
                    .get(&chunk_key, 4 * 1024 * 1024 + 40)
                    .await
                    .unwrap();
                let mut corrupt = original.clone();
                corrupt[24] ^= 1;
                provider.put(&chunk_key, corrupt).await.unwrap();
                damaged_chunks.insert(chunk_key, original);
            }
        }
        assert!(damaged_chunks.len() >= 2);
        // Force a manifest replay while a valid local blob already exists: remote bytes must
        // never replace that verified file, even when their authentication would fail.
        b.connection
            .lock()
            .unwrap()
            .execute_batch("DELETE FROM core_sync_attachment_catalogs; DELETE FROM core_sync_attachment_objects;")
            .unwrap();
        service_b.sync_now().await.unwrap();
        let existing_path = two.path().join("attachments").join(&relative_path);
        assert_eq!(fs::read(&existing_path).unwrap(), bytes);

        // A clean receiver must reject the corrupt ciphertext before committing a blob or ID.
        let (three, c, service_c) = workspace();
        service_c
            .import_recovery_key(service_a.export_recovery_key(None).unwrap(), None)
            .unwrap();
        configure_minio(&service_c, config.clone()).await;
        let report = service_c.sync_now().await.unwrap();
        assert_eq!(
            report.issues.unwrap().first_code,
            "INVALID_KEY_OR_CORRUPT_DATA"
        );
        assert!(
            !three
                .path()
                .join("attachments")
                .join(&relative_path)
                .exists()
        );
        let committed: i64 = c
            .connection
            .lock()
            .unwrap()
            .query_row(
                "SELECT count(*) FROM core_attachments WHERE id=?1",
                [attachment_id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(committed, 0);
        // Retry after repairing only the test objects; partial downloads must not block recovery.
        for (object, original) in damaged_chunks {
            provider.put(&object, original).await.unwrap();
        }
        service_c.sync_now().await.unwrap();
        let services_c = CoreServices::new(three.path().to_path_buf(), c.clone()).unwrap();
        services_c
            .read_attachment("org.example.library", attachment_id)
            .unwrap();

        // A syntactically valid key for the same Vault ID is still rejected before any upload.
        let (four, d, service_d) = workspace();
        let wrong_key = encryption::random_key();
        let wrong_export = encryption::export_key(&config.vault_id, &wrong_key, None).unwrap();
        service_d.import_recovery_key(wrong_export, None).unwrap();
        configure_minio(&service_d, config.clone()).await;
        create_note(&d, "must stay queued on the wrong-key device");
        CoreServices::new(four.path().to_path_buf(), d.clone())
            .unwrap()
            .import_attachment_bytes(
                "org.example.library",
                "wrong-key-local.txt",
                b"must never upload",
            )
            .unwrap();
        let queued = d.pending_sync_changes().unwrap().len();
        let before = provider.list(&format!("{prefix}/")).await.unwrap();
        let error = service_d.sync_now().await.unwrap_err();
        assert_eq!(error.code, "INVALID_KEY_OR_CORRUPT_DATA");
        assert_eq!(provider.list(&format!("{prefix}/")).await.unwrap(), before);
        assert_eq!(d.pending_sync_changes().unwrap().len(), queued);
        assert_eq!(
            note_record(&d, "n1")["title"],
            "must stay queued on the wrong-key device"
        );
        assert_eq!(fs::read(existing_path).unwrap(), bytes);
    });
}

#[test]
#[ignore = "Requires the isolated loopback MinIO test server and ISLUNE_TEST_S3_* variables"]
fn minio_archived_changes_reconstruct_a_fresh_device() {
    runtime(async {
        let ((_, a, sender), (_, b, receiver), config) = minio_pair().await;
        create_note(&a, "original");
        a.dispatch(
            "org.example.library",
            "update",
            json!({"table":"documents","where":{"id":"n1"},"values":{"title":"latest"}}),
        )
        .unwrap();
        for i in 0..40 {
            a.dispatch("org.example.library", "insert", json!({"table":"documents","values":{"id":format!("archived-{i}"),"title":format!("Note {i}"),"content":{"type":"doc","content":[]}}})).unwrap();
        }
        let pending = a.pending_sync_changes().unwrap().len();
        assert!(pending >= 32);
        sender.sync_now().await.unwrap();
        let provider = sender.primary_provider(&config).await.unwrap();
        let directory = format!(
            "{}/changes/{}/",
            vault_prefix(&config),
            sender.status().unwrap().device_id
        );
        let objects = provider.list(&directory).await.unwrap();
        assert_eq!(objects.len(), pending - 31);
        assert!(
            objects
                .iter()
                .any(|object| object.ends_with("00000000000000000032.pack.enc"))
        );
        let trimmed: i64 = a
            .connection
            .lock()
            .unwrap()
            .query_row(
                "SELECT count(*) FROM core_sync_changes WHERE payload='null'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert!(trimmed > 0);

        receiver.sync_now().await.unwrap();
        assert_eq!(note_record(&b, "n1")["title"], "latest");
        assert_eq!(note_record(&b, "archived-39")["title"], "Note 39");
        assert_eq!(receiver.sync_now().await.unwrap().downloaded, 0);
    });
}

#[cfg(not(target_os = "android"))]
#[test]
#[ignore = "Requires the isolated loopback MinIO test server and ISLUNE_TEST_S3_* variables"]
fn minio_new_device_uses_snapshot_then_backup_then_history() {
    use crate::core::services::CoreServices;

    runtime(async {
        let key = Arc::new(
            crate::core::vault::VaultKey::new(
                uuid::Uuid::new_v4().to_string(),
                encryption::random_key(),
            )
            .unwrap(),
        );
        let (owner_dir, owner_db, owner) = keyed_workspace(key.clone());
        let mut config = minio_config(&owner);
        config.s3_mut().bucket = format!("bootstrap-{}", uuid::Uuid::new_v4().simple());
        let request = minio_request(config.clone());
        provider::create_test_bucket(&request).await.unwrap();
        owner.configure(request).unwrap();
        owner.begin_storage_verification(&|_, _| {}).await.unwrap();
        let config = owner.current_config().unwrap();
        let provider = owner.primary_provider(&config).await.unwrap();
        let prefix = format!("{}/snapshots/", vault_prefix(&config));
        create_note(&owner_db, "before snapshot");
        let services = CoreServices::new(owner_dir.path().to_path_buf(), owner_db.clone()).unwrap();
        let attachment = services
            .import_attachment_bytes("org.example.library", "bootstrap.txt", b"snapshot fixture")
            .unwrap();
        let attachment_id = attachment["id"].as_str().unwrap();
        owner_db
            .set_setting("ui.snapshot_test", json!("private"))
            .unwrap();
        owner.sync_now().await.unwrap();
        owner.run_scheduled_snapshot().await.unwrap();
        let objects = provider.list(&prefix).await.unwrap();
        assert_eq!(objects.len(), 1);
        owner.run_scheduled_snapshot().await.unwrap();
        assert_eq!(provider.list(&prefix).await.unwrap(), objects);
        owner.backup_now().await.unwrap();
        owner_db
            .dispatch(
                "org.example.library",
                "update",
                json!({
                    "table":"documents","where":{"id":"n1"},"values":{"title":"after baseline"}
                }),
            )
            .unwrap();
        let tail = owner_db.pending_sync_changes().unwrap().len();
        owner.sync_now().await.unwrap();

        for (expected, attempt) in [
            ("A", "trySnapshot"),
            ("B", "tryBackup"),
            ("C", "replayLogs"),
        ] {
            let (joining_dir, joining_db, joining) = keyed_workspace(key.clone());
            configure_minio(&joining, config.clone()).await;
            let progress = std::sync::Mutex::new(Vec::new());
            let report = joining
                .first_storage_sync(false, &|step, _| progress.lock().unwrap().push(step))
                .await
                .unwrap();
            assert!(report.issues.is_none(), "{:?}", report.issues);
            assert_eq!(note_record(&joining_db, "n1")["title"], "after baseline");
            assert_eq!(
                joining_db.get_setting("ui.snapshot_test").unwrap(),
                json!(null)
            );
            assert_ne!(
                joining.status().unwrap().device_id,
                owner.status().unwrap().device_id
            );
            assert_eq!(joining.status().unwrap().pending_changes, 0);
            let services =
                CoreServices::new(joining_dir.path().to_path_buf(), joining_db.clone()).unwrap();
            assert!(
                services
                    .read_attachment("org.example.library", attachment_id)
                    .is_ok()
            );
            let progress = progress.into_inner().unwrap();
            assert!(progress.contains(&attempt), "{progress:?}");
            match expected {
                "A" => {
                    assert_eq!(
                        joining_db.sync_bootstrap_method().unwrap().as_deref(),
                        Some("A")
                    );
                    assert_eq!(report.downloaded, tail);
                    assert_eq!(report.attachments_downloaded, 1);
                    assert!(!progress.contains(&"tryBackup"), "{progress:?}");
                    // A corrupt snapshot leads to B without replacing the device database.
                    provider.put(&objects[0], vec![0; 8192]).await.unwrap();
                }
                "B" => {
                    assert_eq!(
                        joining_db.sync_bootstrap_method().unwrap().as_deref(),
                        Some("B")
                    );
                    assert_eq!(report.downloaded, tail);
                    assert_eq!(report.attachments_downloaded, 0);
                    assert!(!progress.contains(&"replayLogs"), "{progress:?}");
                    for object in provider.list(&super::backup_prefix(&config)).await.unwrap() {
                        provider.delete(&object).await.unwrap();
                    }
                    provider.delete(&objects[0]).await.unwrap();
                }
                _ => {
                    assert_eq!(joining_db.sync_bootstrap_method().unwrap(), None);
                    assert!(report.downloaded > tail);
                }
            }
        }

        let now = chrono::Utc::now().timestamp() + 60;
        for period in 0..7 {
            owner
                .maintain_sync_snapshots(provider.as_ref(), &config, now + period * 3 * 86_400)
                .await
                .unwrap();
        }
        let retained = provider.list(&prefix).await.unwrap();
        assert_eq!(retained.len(), 5);
        let first_retained = (now + 2 * 3 * 86_400).div_euclid(3 * 86_400);
        assert_eq!(
            retained[0],
            format!("{prefix}{first_retained:012}.snapshot.enc")
        );
    });
}

#[test]
#[ignore = "Requires the isolated loopback MinIO test server and ISLUNE_TEST_S3_* variables"]
fn minio_corrupt_change_does_not_block_the_next_record() {
    runtime(async {
        let ((_, a, sender), (_, b, receiver), config) = minio_pair().await;
        create_note(&a, "damaged object");
        a.dispatch("org.example.library", "insert", json!({"table":"documents","values":{"id":"independent","title":"independent record","content":{"type":"doc","content":[]}}})).unwrap();
        let first = a.pending_sync_changes().unwrap().remove(0);
        sender.sync_now().await.unwrap();
        let provider = sender.primary_provider(&config).await.unwrap();
        let object = format!(
            "{}/changes/{}/{:020}-{}.enc",
            vault_prefix(&config),
            first.device_id,
            first.sequence,
            first.operation_id
        );
        let original = provider.get(&object, 1024 * 1024).await.unwrap();
        provider.put(&object, vec![0; 96]).await.unwrap();
        let report = receiver.sync_now().await.unwrap();
        assert_eq!(
            report.issues.unwrap().first_code,
            "INVALID_KEY_OR_CORRUPT_DATA"
        );
        assert_eq!(
            note_record(&b, "independent")["title"],
            "independent record"
        );

        provider.put(&object, original).await.unwrap();
        receiver.sync_now().await.unwrap();
        assert_eq!(note_record(&b, "n1")["title"], "damaged object");
        assert_eq!(receiver.sync_now().await.unwrap().downloaded, 0);
    });
}

#[test]
#[ignore = "Requires the isolated loopback MinIO test server and ISLUNE_TEST_S3_* variables"]
fn minio_repeated_attachment_conflict_records_partial_sync_completion() {
    use crate::core::services::CoreServices;
    runtime(async {
        let ((one, a, sender), (two, b, receiver), _) = minio_pair().await;
        let services = CoreServices::new(one.path().to_owned(), a.clone()).unwrap();
        let contents = b"original attachment contents";
        let attachment = services
            .import_attachment_bytes("org.example.library", "shared.bin", contents)
            .unwrap();
        sender.sync_now().await.unwrap();
        receiver.sync_now().await.unwrap();
        let hash = attachment["sha256"].as_str().unwrap();
        let path = two.path().join("attachments").join(&hash[..2]).join(hash);
        let conflicting = b"different local contents";
        fs::write(&path, conflicting).unwrap();
        b.connection.lock().unwrap().execute_batch(
            "DELETE FROM core_sync_attachment_catalogs; DELETE FROM core_sync_attachment_objects;",
        ).unwrap();

        // Additional data should still arrive while the attachment awaits a fix.
        create_note(&a, "synced despite the conflict");
        sender.sync_now().await.unwrap();
        let mut previous = receiver.status().unwrap().last_sync_at;
        for _ in 0..2 {
            let report = receiver.sync_now().await.unwrap();
            let issues = report.issues.unwrap();
            assert_eq!(issues.count, 1);
            assert_eq!(issues.first_code, "ATTACHMENT_CONFLICT");
            let status = receiver.status().unwrap();
            assert_eq!(status.phase, "idle");
            assert!(status.error.is_none());
            assert_ne!(status.last_sync_at, previous);
            assert_eq!(
                status.last_sync_issues.unwrap().first_code,
                "ATTACHMENT_CONFLICT"
            );
            assert_eq!(
                note_record(&b, "n1")["title"],
                "synced despite the conflict"
            );
            assert_eq!(fs::read(&path).unwrap(), conflicting);
            previous = status.last_sync_at;
        }

        let reopened =
            SyncCore::with_secrets(two.path().to_owned(), b, receiver.secrets.clone()).unwrap();
        assert_eq!(
            reopened.status().unwrap().last_sync_issues.unwrap().count,
            1
        );
        fs::write(&path, contents).unwrap();
        assert!(reopened.sync_now().await.unwrap().issues.is_none());
        assert!(reopened.status().unwrap().last_sync_issues.is_none());
    });
}

#[test]
#[ignore = "Requires the isolated loopback MinIO test server and ISLUNE_TEST_S3_* variables"]
fn minio_deleted_attachment_reclaims_only_the_last_owner_bytes() {
    use crate::core::services::CoreServices;
    runtime(async {
        let ((one, a, sender), (two, b, receiver), config) = minio_pair().await;
        let services_a = CoreServices::new(one.path().to_path_buf(), a.clone()).unwrap();
        let services_b = CoreServices::new(two.path().to_path_buf(), b.clone()).unwrap();
        let first = services_a
            .import_attachment_bytes("org.example.library", "first.bin", b"shared")
            .unwrap();
        let second = services_a
            .import_attachment_bytes("org.example.library", "second.bin", b"shared")
            .unwrap();
        let first_id = first["id"].as_str().unwrap();
        let second_id = second["id"].as_str().unwrap();
        let hash = first["sha256"].as_str().unwrap();
        let path = format!("attachments/{}/{}", &hash[..2], hash);
        let provider = sender.primary_provider(&config).await.unwrap();
        let chunks = format!("{}/attachments/chunks/", vault_prefix(&config));

        sender.sync_now().await.unwrap();
        receiver.sync_now().await.unwrap();
        services_b
            .request(
                "org.example.library",
                "attachments.delete",
                json!({"id":first_id}),
            )
            .unwrap();
        receiver.sync_now().await.unwrap();
        sender.sync_now().await.unwrap();
        assert!(one.path().join(&path).is_file());
        assert!(!provider.list(&chunks).await.unwrap().is_empty());
        services_a
            .read_attachment("org.example.library", second_id)
            .unwrap();

        services_a
            .request(
                "org.example.library",
                "attachments.delete",
                json!({"id":second_id}),
            )
            .unwrap();
        assert!(!one.path().join(&path).exists());
        sender.sync_now().await.unwrap();
        receiver.sync_now().await.unwrap();
        assert!(!two.path().join(&path).exists());
        assert!(provider.list(&chunks).await.unwrap().is_empty());

        let (three, c, fresh) = workspace();
        fresh
            .import_recovery_key(sender.export_recovery_key(None).unwrap(), None)
            .unwrap();
        configure_minio(&fresh, config).await;
        assert_eq!(fresh.sync_now().await.unwrap().attachments_downloaded, 0);
        assert!(!three.path().join(&path).exists());
        let services_c = CoreServices::new(three.path().to_path_buf(), c).unwrap();
        assert!(
            services_c
                .read_attachment("org.example.library", first_id)
                .is_err()
        );
        assert!(
            services_c
                .read_attachment("org.example.library", second_id)
                .is_err()
        );
    });
}

#[test]
fn sync_inbox_parks_incompatible_entries_and_backs_off_other_retries() {
    let (_, db, _) = workspace();
    db.connection
        .lock()
        .unwrap()
        .execute_batch(
            "INSERT INTO core_sync_inbox VALUES
           ('expired','{}','plugin_unavailable','2000-01-01T00:00:00.000Z'),
           ('fresh','{}','schema_version_mismatch','2099-01-01T00:00:00.000Z'),
           ('parent','{}','missing_parent_revision','2000-01-01T00:00:00.000Z');
         INSERT INTO core_sync_inbox_retry VALUES ('expired',1,1);",
        )
        .unwrap();
    assert_eq!(
        db.due_sync_inbox()
            .unwrap()
            .iter()
            .map(|row| row.0.as_str())
            .collect::<Vec<_>>(),
        ["parent", "fresh"]
    );
    db.delay_sync_inbox("fresh", 0).unwrap();
    assert_eq!(db.due_sync_inbox().unwrap()[0].0, "parent");
    let retries: i64 = db
        .connection
        .lock()
        .unwrap()
        .query_row("SELECT count(*) FROM core_sync_inbox_retry", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(retries, 2);
    let retained: i64 = db
        .connection
        .lock()
        .unwrap()
        .query_row(
            "SELECT count(*) FROM core_sync_inbox WHERE operation_id='expired'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(retained, 1);
}

#[test]
#[ignore = "Requires the isolated loopback MinIO test server and ISLUNE_TEST_S3_* variables"]
fn minio_reinstall_recovers_parked_inbox_and_prior_expiry_from_both_log_formats() {
    runtime(async {
        let ((_, a, sender), (_, b, receiver), _) = minio_pair().await;
        b.remove_plugin("org.example.library", false).unwrap();
        for i in 0..40 {
            a.dispatch("org.example.library", "insert", json!({"table":"documents","values":{"id":format!("paused-{i}"),"title":format!("Note {i}"),"content":{"type":"doc","content":[]}}})).unwrap();
        }
        let changes = a.pending_sync_changes().unwrap();
        let operation = |id: &str| {
            &changes
                .iter()
                .find(|change| change.record_id == id && change.table_name == "library_documents")
                .unwrap()
                .operation_id
        };
        sender.sync_now().await.unwrap();
        assert!(receiver.sync_now().await.unwrap().deferred >= 40);
        let device = sender.status().unwrap().device_id;
        let cursor = || -> i64 {
            b.connection
                .lock()
                .unwrap()
                .query_row(
                    "SELECT sequence FROM core_sync_cursors WHERE device_id=?1",
                    [&device],
                    |row| row.get(0),
                )
                .unwrap()
        };
        let prior = cursor();
        assert!(prior >= 40);
        b.connection.lock().unwrap().execute(
            "UPDATE core_sync_inbox SET received_at='2000-01-01T00:00:00.000Z' WHERE operation_id=?1",
            [operation("paused-1")],
        ).unwrap();
        assert_eq!(receiver.sync_now().await.unwrap().applied, 0);
        assert_eq!(cursor(), prior);
        {
            let connection = b.connection.lock().unwrap();
            assert!(
                connection
                    .query_row(
                        "SELECT EXISTS(SELECT 1 FROM core_sync_inbox WHERE operation_id=?1)",
                        [operation("paused-1")],
                        |row| row.get::<_, bool>(0)
                    )
                    .unwrap()
            );
            // Simulate previous releases discarding two entries after acknowledging them.
            connection
                .execute(
                    "DELETE FROM core_sync_inbox WHERE operation_id IN (?1,?2)",
                    [operation("paused-0"), operation("paused-39")],
                )
                .unwrap();
            connection
                .execute(
                    "DELETE FROM core_meta WHERE key='sync_inbox_history_repair_v1'",
                    [],
                )
                .unwrap();
        }
        b.seed_test_packages().unwrap();
        let report = receiver.sync_now().await.unwrap();
        assert!(report.issues.is_none());
        assert_eq!(report.downloaded, 2);
        assert_eq!(cursor(), prior);
        for i in [0, 1, 39] {
            assert_eq!(
                note_record(&b, &format!("paused-{i}"))["title"],
                format!("Note {i}")
            );
        }
        assert_eq!(receiver.status().unwrap().deferred_changes, 0);
        assert_eq!(receiver.sync_now().await.unwrap().downloaded, 0);
    });
}

#[test]
#[ignore = "Requires the isolated loopback MinIO test server and ISLUNE_TEST_S3_* variables"]
fn minio_legacy_attachment_migrates_and_later_reclaims_its_chunks() {
    use crate::core::services::CoreServices;
    runtime(async {
        let ((_, _, sender), (directory, db, receiver), config) = minio_pair().await;
        let provider = sender.primary_provider(&config).await.unwrap();
        let key = sender.vault_key(&config.vault_id).unwrap();
        let prefix = format!("{}/attachments", vault_prefix(&config));
        let upload = uuid::Uuid::new_v4();
        let owner = uuid::Uuid::new_v4().to_string();
        let bytes = b"legacy attachment";
        let hash = hex::encode(Sha256::digest(bytes));
        let path = format!("{}/{}", &hash[..2], hash);
        let manifest = format!("{prefix}/manifests/{upload}.enc");
        let chunk = format!("{prefix}/chunks/{upload}/00000000.enc");
        provider
            .put(
                &chunk,
                encryption::seal(&key, bytes, chunk.as_bytes()).unwrap(),
            )
            .await
            .unwrap();
        let contents = serde_json::to_vec(&json!({
            "format":1,"id":upload,"path":path,"sha256":hash,"size":bytes.len(),"chunks":[chunk],
            "metadata":[{"id":owner,"plugin_id":"org.example.library","name":"legacy.bin","path":path,
                "mime_type":null,"size":bytes.len(),"sha256":hash,"created_at":"2026-01-01T00:00:00Z","deleted_at":null}]
        })).unwrap();
        provider
            .put(
                &manifest,
                encryption::seal(&key, &contents, manifest.as_bytes()).unwrap(),
            )
            .await
            .unwrap();

        assert_eq!(receiver.sync_now().await.unwrap().attachments_downloaded, 1);
        let services = CoreServices::new(directory.path().to_owned(), db).unwrap();
        assert!(
            services
                .read_attachment("org.example.library", &owner)
                .is_ok()
        );
        services
            .request(
                "org.example.library",
                "attachments.delete",
                json!({"id":owner}),
            )
            .unwrap();
        receiver.sync_now().await.unwrap();
        assert!(provider.get_optional(&chunk, 1024).await.unwrap().is_none());
        assert!(
            provider
                .get_optional(&manifest, 4096)
                .await
                .unwrap()
                .is_some()
        );
        assert_eq!(sender.sync_now().await.unwrap().attachments_downloaded, 0);
    });
}

#[test]
fn local_migration_snapshots_are_restorable_but_external_raw_databases_are_not() {
    let key = crate::core::vault::VaultKey::new(
        uuid::Uuid::new_v4().to_string(),
        encryption::random_key(),
    )
    .unwrap();
    let (directory, db, service) = keyed_workspace(Arc::new(key));
    let file = format!("pre-migration-{}.db", uuid::Uuid::new_v4());
    let path = directory.path().join("user_data").join(&file);
    let outside = directory.path().join(&file);
    db.set_setting("sentinel", serde_json::json!("before"))
        .unwrap();
    db.create_backup(&path).unwrap();
    std::fs::copy(&path, &outside).unwrap();
    db.set_setting("sentinel", serde_json::json!("after"))
        .unwrap();
    let history = service.list_backups().unwrap();
    assert_eq!(history.len(), 1);
    assert_eq!(Path::new(&history[0].path), path);
    assert_eq!(history[0].snapshot_kind, Some(SnapshotKind::Migration));
    let encoded = serde_json::to_value(&history[0]).unwrap();
    assert_eq!(encoded["snapshotKind"], "migration");
    // An imported registry entry cannot claim to be a host-owned snapshot.
    assert!(
        serde_json::from_value::<BackupRecord>(encoded)
            .unwrap()
            .snapshot_kind
            .is_none()
    );
    for id in [
        "workspace",
        "pre-restore-bad",
        &format!("../{}", history[0].id),
        &history[0].path,
    ] {
        assert!(service.delete_local_snapshot(id).is_err());
    }
    {
        let _busy = service.operation_gate.try_lock().unwrap();
        assert!(service.delete_local_snapshot(&history[0].id).is_err());
    }
    assert!(path.is_file() && outside.is_file());
    runtime(async {
        assert!(
            service
                .restore_backup(RestoreRequest {
                    path: outside.to_string_lossy().into_owned()
                })
                .await
                .is_err()
        );
        assert_eq!(db.get_setting("sentinel").unwrap(), "after");
        let safety = service
            .restore_backup(RestoreRequest {
                path: history[0].path.clone(),
            })
            .await
            .unwrap();
        assert!(Path::new(&safety.path).is_file());
        assert_eq!(db.get_setting("sentinel").unwrap(), "before");
        let restored = service
            .list_backups()
            .unwrap()
            .into_iter()
            .find(|record| record.snapshot_kind == Some(SnapshotKind::Restore))
            .unwrap();
        assert!(service.delete_local_snapshot(&safety.id).is_err());
        service.delete_local_snapshot(&history[0].id).unwrap();
        assert!(service.delete_local_snapshot(&history[0].id).is_err());
        assert!(!path.exists() && outside.is_file() && Path::new(&safety.path).is_file());
        assert!(Path::new(&restored.path).is_file());
        service
            .restore_backup(RestoreRequest {
                path: restored.path.clone(),
            })
            .await
            .unwrap();
        assert_eq!(db.get_setting("sentinel").unwrap(), "after");
        service.delete_local_snapshot(&restored.id).unwrap();
        assert!(!Path::new(&restored.path).exists());
    });
}

#[test]
fn local_snapshot_deletion_refuses_another_vault_and_future_versions() {
    let workspace = || {
        keyed_workspace(Arc::new(
            crate::core::vault::VaultKey::new(
                uuid::Uuid::new_v4().to_string(),
                encryption::random_key(),
            )
            .unwrap(),
        ))
    };
    let (dir, db, service) = workspace();
    let (_other, foreign, _) = workspace();
    for (kind, source) in [("pre-restore", &foreign), ("pre-migration", &db)] {
        let id = format!("{kind}-{}", uuid::Uuid::new_v4());
        let snapshot = dir.path().join("user_data").join(format!("{id}.db"));
        source.create_backup(&snapshot).unwrap();
        if kind == "pre-migration" {
            let c = crate::core::database::cipher::open_keyed(
                &snapshot,
                rusqlite::OpenFlags::SQLITE_OPEN_READ_WRITE,
                db.vault.as_deref().unwrap(),
            )
            .unwrap();
            c.execute(
                "UPDATE core_meta SET value='99999' WHERE key='core_schema_version'",
                [],
            )
            .unwrap();
        }
        assert!(service.list_backups().unwrap().is_empty());
        assert!(service.delete_local_snapshot(&id).is_err());
        assert!(snapshot.is_file());
    }
}

fn mixed_version_directory() -> (
    &'static str,
    serde_json::Value,
    serde_json::Value,
    serde_json::Value,
) {
    let id = "org.example.directory";
    let metadata = json!({"id":id,"name":"Directory","version":"1.0.0","dbNamespace":"directory","permissions":["storage.own"]});
    let v1 = json!({"schemaVersion":1,"tables":[{"name":"users","columns":[{"name":"number","type":"TEXT"}]}]});
    let v3 = json!({"schemaVersion":3,"syncFrom":1,"tables":[{"name":"people","columns":[{"name":"score","type":"INTEGER"}]}],"migrations":[
        {"to":2,"steps":[{"op":"renameTable","from":"users","to":"people"},{"op":"renameColumn","table":"people","from":"number","to":"score"}]},
        {"to":3,"steps":[{"op":"set","table":"people","column":"score","value":{"kind":"column","column":"score","cast":"INTEGER"}}]}
    ]});
    (id, metadata, v1, v3)
}

#[test]
#[ignore = "Requires the isolated loopback MinIO test server and ISLUNE_TEST_S3_* variables"]
fn minio_mixed_schema_devices_resume_without_reuploading_migrations() {
    runtime(async {
        let ((_old_root, old, sender), (_new_root, current, receiver), _config) =
            minio_pair().await;
        let (id, metadata, v1, v3) = mixed_version_directory();
        old.register_plugin(&metadata, &v1).unwrap();
        current.register_plugin(&metadata, &v3).unwrap();
        old.dispatch(
            id,
            "insert",
            json!({"table":"users","values":{"id":"a","number":"41"}}),
        )
        .unwrap();
        sender.sync_now().await.unwrap();
        receiver.sync_now().await.unwrap();
        let score = |db: &Database| {
            db.dispatch(id, "select", json!({"table":"people"}))
                .unwrap()[0]["score"]
                .clone()
        };
        assert_eq!(score(&current), 41);
        current.dispatch(id,"update",json!({"table":"people","where":{"id":"a"},"expectedVersion":1,"values":{"score":42}})).unwrap();
        create_note(&current, "unrelated record");
        receiver.sync_now().await.unwrap();
        assert!(sender.sync_now().await.unwrap().deferred >= 1);
        assert_eq!(note_record(&old, "n1")["title"], "unrelated record");
        assert_eq!(
            old.dispatch(id, "select", json!({"table":"users"}))
                .unwrap()[0]["number"],
            "41"
        );
        old.lock()
            .unwrap()
            .execute(
                "UPDATE core_sync_inbox SET received_at='2000-01-01T00:00:00Z'",
                [],
            )
            .unwrap();
        old.register_plugin(&metadata, &v3).unwrap();
        assert!(old.pending_sync_changes().unwrap().is_empty());
        sender.sync_now().await.unwrap();
        assert_eq!(score(&old), 42);
        assert!(old.sync_conflicts().unwrap().as_array().unwrap().is_empty());
        assert!(
            !old.lock()
                .unwrap()
                .prepare("SELECT 1 FROM core_sync_inbox")
                .unwrap()
                .exists([])
                .unwrap()
        );
        old.dispatch(
            id,
            "update",
            json!({"table":"people","where":{"id":"a"},"expectedVersion":2,"values":{"score":43}}),
        )
        .unwrap();
        sender.sync_now().await.unwrap();
        receiver.sync_now().await.unwrap();
        assert_eq!(score(&current), 43);
        assert_eq!(receiver.sync_now().await.unwrap().applied, 0);
    });
}

#[cfg(not(target_os = "android"))]
#[test]
#[ignore = "Requires the isolated loopback MinIO test server and ISLUNE_TEST_S3_* variables"]
fn minio_storage_merge_uploads_other_records_while_waiting_for_a_newer_package() {
    runtime(async {
        let ((_old_root, old, joining), (_current_root, current, cloud), _) = minio_pair().await;
        let (id, metadata, v1, v3) = mixed_version_directory();
        old.register_plugin(&metadata, &v1).unwrap();
        current.register_plugin(&metadata, &v3).unwrap();
        old.dispatch(
            id,
            "insert",
            json!({"table":"users","values":{"id":"same","number":"41"}}),
        )
        .unwrap();
        create_note(&old, "ready");
        Database::stage_storage_adoption(&old.lock().unwrap(), true).unwrap();
        current
            .dispatch(
                id,
                "insert",
                json!({"table":"people","values":{"id":"same","score":9}}),
            )
            .unwrap();
        cloud.sync_now().await.unwrap();
        let partial = joining.sync_now().await.unwrap();
        assert_eq!(
            partial.issues.unwrap().first_code,
            "STORAGE_MERGE_REMOTE_PENDING"
        );
        assert_eq!(partial.uploaded, 1);
        assert!(old.storage_merge_pending().unwrap());
        assert_eq!(joining.sync_now().await.unwrap().uploaded, 0);
        cloud.sync_now().await.unwrap();
        assert_eq!(note_record(&current, "n1")["title"], "ready");

        old.register_plugin(&metadata, &v3).unwrap();
        let merged = joining.sync_now().await.unwrap();
        assert!(merged.issues.is_none());
        assert_eq!(merged.conflicts, 1);
        assert!(!old.storage_merge_pending().unwrap());
        let conflict = record_conflict(&old, "same");
        assert_eq!(conflict["adoptionLocal"], true);
        old.resolve_sync_conflict(conflict["id"].as_str().unwrap(), true)
            .unwrap();
        assert_eq!(joining.sync_now().await.unwrap().uploaded, 1);
        cloud.sync_now().await.unwrap();
        let row = current
            .dispatch(
                id,
                "select",
                json!({"table":"people","where":{"id":"same"}}),
            )
            .unwrap();
        assert_eq!(row[0]["score"], 41);
        assert_eq!(cloud.sync_now().await.unwrap().applied, 0);
        assert_eq!(current.sync_conflicts().unwrap(), json!([]));
    });
}
