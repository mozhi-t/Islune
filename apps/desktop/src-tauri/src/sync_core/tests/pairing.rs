use super::super::pairing::{Join, ShareStatus};
use super::*;
use crate::vault_boot::{AdoptionPhase, LocalDataChoice, Unlock, Workspace};
use uuid::Uuid;

fn local() -> (tempfile::TempDir, Workspace, Arc<MemorySecretStore>) {
    let dir = tempfile::tempdir().unwrap();
    let workspace = Workspace {
        root: dir.path().to_path_buf(),
    };
    (dir, workspace, Arc::new(MemorySecretStore::new()))
}

fn open(workspace: &Workspace, store: Arc<MemorySecretStore>, unlock: Unlock<'_>) -> SyncCore {
    let db = Arc::new(workspace.unlock(store.as_ref(), unlock).unwrap());
    db.seed_test_packages().unwrap();
    SyncCore::with_secrets(workspace.root.clone(), db, store).unwrap()
}

async fn source() -> (tempfile::TempDir, SyncCore) {
    let (dir, workspace, store) = local();
    let owner = open(&workspace, store, Unlock::Initialize);
    let mut config = minio_config(&owner);
    config.s3_mut().bucket = format!("pair-{}", Uuid::new_v4().simple());
    config.primary.name = "Private bucket".into();
    let request = minio_request(config);
    provider::create_test_bucket(&request).await.unwrap();
    owner.configure(request).unwrap();
    owner.begin_storage_verification(&|_, _| {}).await.unwrap();
    create_note(&owner.db, "only via the existing sync stream");
    owner.sync_now().await.unwrap();
    (dir, owner)
}

async fn resume(peer: &SyncCore, id: Uuid) {
    let status = peer.workspace().storage_adoption().unwrap().unwrap();
    assert!(status.paired && status.id == id && status.phase == AdoptionPhase::Ready);
    let result = peer
        .verify_storage(id, StorageVerificationRequest::Resume, &|_, _| {}, || {})
        .await
        .unwrap();
    assert!(matches!(result, VerificationOutcome::Synced { .. }));
    let config = peer.current_config().unwrap();
    assert!(config.enabled && config.primary.available());
    assert_eq!(
        note_record(&peer.db, "n1")["title"],
        "only via the existing sync stream"
    );
    peer.dismiss_storage_adoption(id).unwrap();
    assert!(peer.workspace().storage_adoption().unwrap().is_none());
}

#[test]
#[ignore = "Requires isolated loopback MinIO"]
fn minio_pairing_authorizes_one_device_and_bootstraps_a_fresh_workspace() {
    runtime(async {
        let (_dir, owner) = source().await;
        let owner_status = owner.status().unwrap();
        let provider = owner.primary_provider(&owner_status.config).await.unwrap();
        let baseline = provider.list("").await.unwrap();
        let mut share = owner.create_share().await.unwrap();
        let link = share.link().unwrap();
        assert!(link.starts_with("islune://sync/clone/v1/"));
        assert!(!link.contains(owner_status.config.s3().bucket.as_str()));
        assert!(!link.contains("X-Amz-"));
        assert_eq!(share.poll().await.unwrap(), ShareStatus::Waiting);
        let mut peer = Join::open(&link).await.unwrap();
        let mut other = Join::open(&link).await.unwrap();
        peer.request().await.unwrap();
        assert_eq!(
            share.poll().await.unwrap(),
            ShareStatus::Approval {
                code: peer.code().into()
            }
        );
        assert!(!peer.authorized().await.unwrap());
        assert!(peer.verify(&|_, _| {}).await.is_err());
        // A later user of the link cannot substitute their public key after
        // the source has displayed the first request's code.
        other.request().await.unwrap();
        assert!(share.approve(&owner, "incorrect").await.is_err());
        assert_eq!(
            share.approve(&owner, peer.code()).await.unwrap(),
            ShareStatus::Delivering
        );
        assert_eq!(other.authorized().await.unwrap_err().code, "PAIRING_USED");
        assert!(peer.authorized().await.unwrap());
        let objects = provider.list("").await.unwrap();
        assert_eq!(objects.len(), baseline.len() + 2);
        for key in objects.iter().filter(|key| !baseline.contains(key)) {
            assert!(key.contains("/metadata/pairing/"));
            let bytes = provider.get(key, 32768).await.unwrap();
            let raw = String::from_utf8_lossy(&bytes);
            for secret in [
                "only via the existing sync stream",
                &std::env::var("ISLUNE_TEST_S3_SECRET_KEY").unwrap(),
                &owner.export_root_key().unwrap(),
            ] {
                assert!(!raw.contains(secret));
            }
        }
        let (target_dir, target, store) = local();
        let job = Uuid::new_v4();
        let verified = peer.verify(&|_, _| {}).await.unwrap();
        let first_run = serde_json::from_value(serde_json::json!({
            "theme":"system", "closeMode":"ask", "reduceMotion":false
        }))
        .unwrap();
        verified
            .initialize(&target, store.clone(), job, first_run)
            .unwrap();
        let pending =
            std::fs::read_to_string(target_dir.path().join("sync/storage-adoption.json")).unwrap();
        assert!(!pending.contains(&std::env::var("ISLUNE_TEST_S3_SECRET_KEY").unwrap()));
        assert!(!pending.contains(&link));
        peer.acknowledge(&verified).await.unwrap();
        assert_eq!(share.poll().await.unwrap(), ShareStatus::Bound);
        assert_eq!(Join::open(&link).await.err().unwrap().code, "PAIRING_USED");
        assert_eq!(
            peer.verify(&|_, _| {}).await.err().unwrap().code,
            "PAIRING_USED"
        );
        let joined = open(&target, store, Unlock::Retry);
        assert_eq!(
            joined.db.get_setting("onboarding.completed").unwrap(),
            false
        );
        assert_eq!(joined.db.get_setting("onboarding.step").unwrap(), "storage");
        let config = joined.current_config().unwrap();
        assert_eq!(config.vault_id, owner_status.config.vault_id);
        assert_eq!(
            config.primary.provider,
            owner_status.config.primary.provider
        );
        assert_eq!(config.primary.prefix, owner_status.config.primary.prefix);
        assert!(!config.cloud_backup_enabled && !config.local_backup_enabled);
        assert_ne!(owner_status.device_id, joined.status().unwrap().device_id);
        assert_eq!(
            owner.export_root_key().unwrap(),
            joined.export_root_key().unwrap()
        );
        let original = joined.current_config().unwrap();
        joined
            .config
            .lock()
            .unwrap()
            .primary
            .prefix
            .push_str("-changed");
        let wrong_source = joined
            .verify_storage(job, StorageVerificationRequest::Resume, &|_, _| {}, || {})
            .await
            .err()
            .unwrap();
        assert_eq!(wrong_source.code, "PAIRING_CHANGED");
        assert!(!joined.current_config().unwrap().enabled);
        *joined.config.lock().unwrap() = original;
        resume(&joined, job).await;
        assert_eq!(
            joined.db.synced_plugin_ids().unwrap(),
            ["org.example.library"]
        );
        assert_eq!(joined.db.get_setting("onboarding.step").unwrap(), "storage");
        owner.sync_now().await.unwrap();
        let (objects, endpoint) = share.cleanup_handle();
        objects.try_remove(endpoint.as_ref()).await.unwrap();
        assert!(
            provider
                .list("")
                .await
                .unwrap()
                .iter()
                .all(|key| !key.contains("/metadata/pairing/"))
        );
    });
}

#[test]
#[ignore = "Requires isolated loopback MinIO"]
fn minio_pairing_revocation_errors_and_retries_never_replace_local_data() {
    runtime(async {
        let (_dir, owner) = source().await;
        let mut cancelled = owner.create_share().await.unwrap();
        let link = cancelled.link().unwrap();
        let mut peer = Join::open(&link).await.unwrap();
        peer.request().await.unwrap();
        peer.cancel().await.unwrap();
        assert_eq!(
            cancelled.poll().await.unwrap_err().code,
            "PAIRING_CANCELLED"
        );
        assert_eq!(
            Join::open(&link).await.err().unwrap().code,
            "PAIRING_CANCELLED"
        );

        let mut share = owner.create_share().await.unwrap();
        let mut peer = Join::open(&share.link().unwrap()).await.unwrap();
        peer.request().await.unwrap();
        share.poll().await.unwrap();
        share.approve(&owner, peer.code()).await.unwrap();
        let config = owner.current_config().unwrap();
        let provider = owner.primary_provider(&config).await.unwrap();
        let prefix = format!("{}/metadata/key-checks/", vault_prefix(&config));
        let check = provider.list(&prefix).await.unwrap().remove(0);
        let original = provider.get(&check, 4096).await.unwrap();
        provider.put(&check, vec![0; 96]).await.unwrap();
        assert_eq!(
            peer.verify(&|_, _| {}).await.err().unwrap().code,
            "INVALID_KEY_OR_CORRUPT_DATA"
        );
        provider.put(&check, original).await.unwrap();
        assert!(peer.verify(&|_, _| {}).await.is_ok());
        share.cancel().await.unwrap();
        assert_eq!(
            peer.verify(&|_, _| {}).await.err().unwrap().code,
            "PAIRING_CANCELLED"
        );
        let dir = format!("{}/metadata/pairing/", vault_prefix(&config));
        let stale = format!(
            "{dir}{}-{}/offer",
            chrono::Utc::now().timestamp() - 120,
            Uuid::new_v4()
        );
        provider.put(&stale, vec![1]).await.unwrap();
        owner.cleanup_expired_pairings().await.unwrap();
        assert!(provider.get_optional(&stale, 1).await.unwrap().is_none());
        assert_eq!(provider.list(&dir).await.unwrap().len(), 2);
    });
}

#[test]
#[ignore = "Requires isolated loopback MinIO"]
fn minio_pairing_migrates_only_after_the_local_choice_and_retains_both_originals() {
    runtime(async {
        let (_dir, owner) = source().await;
        for choice in [LocalDataChoice::Merge, LocalDataChoice::Discard] {
            let mut share = owner.create_share().await.unwrap();
            let mut peer = Join::open(&share.link().unwrap()).await.unwrap();
            peer.request().await.unwrap();
            share.poll().await.unwrap();
            share.approve(&owner, peer.code()).await.unwrap();
            let verified = peer.verify(&|_, _| {}).await.unwrap();
            let (_tmp, target, store) = local();
            let existing = open(&target, store.clone(), Unlock::Initialize);
            let id = Uuid::new_v4().to_string();
            existing
                .db
                .dispatch(
                    "org.example.library",
                    "insert",
                    json!({"table":"documents","values":{"id":id,"title":"private local note"}}),
                )
                .unwrap();
            let before = existing.export_root_key().unwrap();
            let job = Uuid::new_v4();
            assert!(!verified.bind(&existing, job, None).unwrap());
            assert_eq!(existing.export_root_key().unwrap(), before);
            assert!(target.storage_adoption().unwrap().is_none());
            assert!(!existing.current_config().unwrap().primary.configured());
            assert!(verified.bind(&existing, job, Some(choice)).unwrap());
            assert_eq!(existing.export_root_key().unwrap(), before);
            peer.acknowledge(&verified).await.unwrap();
            drop(existing);
            if choice == LocalDataChoice::Discard {
                // Simulate a temporarily unavailable destination key at restart.
                let slot = format!("vault-key:{}", owner.current_config().unwrap().vault_id);
                let key = store.get(&slot).unwrap().unwrap();
                store.remove(&slot).unwrap();
                let original = open(&target, store.clone(), Unlock::Retry);
                assert_eq!(
                    target.storage_adoption().unwrap().unwrap().phase,
                    AdoptionPhase::Failed
                );
                assert_eq!(original.export_root_key().unwrap(), before);
                assert!(target.retained_databases().unwrap().is_empty());
                store.set(&slot, &key).unwrap();
                let retry = original
                    .verify_storage(
                        job,
                        StorageVerificationRequest::RetryMigration,
                        &|_, _| {},
                        || {},
                    )
                    .await
                    .unwrap();
                assert!(matches!(retry, VerificationOutcome::Restarting));
            }
            let joined = open(&target, store, Unlock::Retry);
            assert_eq!(target.retained_databases().unwrap().len(), 1);
            resume(&joined, job).await;
            let notes = joined
                .db
                .dispatch(
                    "org.example.library",
                    "select",
                    json!({"table":"documents","where":{"id":id}}),
                )
                .unwrap();
            assert_eq!(
                !notes.as_array().unwrap().is_empty(),
                choice == LocalDataChoice::Merge
            );
            owner.sync_now().await.unwrap();
        }
    });
}

#[test]
#[ignore = "Requires isolated loopback MinIO"]
fn minio_pairing_flushes_enabled_changes_and_refuses_a_changed_source() {
    runtime(async {
        let (_dir, owner) = source().await;
        let save = |config| {
            owner
                .configure(ConfigureSync {
                    config,
                    access_key: None,
                    secret_key: None,
                })
                .unwrap()
        };
        let mut config = owner.current_config().unwrap();
        config.enabled = false;
        save(config.clone());
        owner.db.dispatch("org.example.library","insert",json!({"table":"documents","values":{"id":"before-share","title":"not yet uploaded"}})).unwrap();
        let pending = owner.status().unwrap().pending_changes;
        assert!(pending > 0);
        let paused = owner.create_share().await.unwrap();
        assert_eq!(owner.status().unwrap().pending_changes, pending);
        paused.cancel().await.unwrap();
        config.enabled = true;
        save(config.clone());
        let mut share = owner.create_share().await.unwrap();
        assert_eq!(owner.status().unwrap().pending_changes, 0);
        let mut peer = Join::open(&share.link().unwrap()).await.unwrap();
        peer.request().await.unwrap();
        share.poll().await.unwrap();
        config.primary.name = "New name".into();
        save(config);
        assert_eq!(
            share.approve(&owner, peer.code()).await.unwrap_err().code,
            "PAIRING_CHANGED"
        );
        assert!(!peer.authorized().await.unwrap());
        share.cancel().await.unwrap();
    });
}
