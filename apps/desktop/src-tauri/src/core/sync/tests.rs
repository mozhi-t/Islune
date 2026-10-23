use super::credentials::MemorySecretStore;
use super::*;
use serde_json::json;
use std::{future::Future, sync::Arc};

fn runtime<F: Future>(future: F) -> F::Output {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap()
        .block_on(future)
}

fn workspace() -> (tempfile::TempDir, Arc<Database>, SyncService) {
    let directory = tempfile::tempdir().unwrap();
    let db = Arc::new(Database::open(&directory.path().join("data/workspace.db")).unwrap());
    db.seed_official_plugins().unwrap();
    let service = SyncService::with_secrets(
        directory.path().to_path_buf(),
        db.clone(),
        Arc::new(MemorySecretStore::new()),
    )
    .unwrap();
    (directory, db, service)
}

fn create_note(db: &Database, title: &str) {
    db.dispatch("official.notes", "insert", json!({"table":"documents", "values":{"id":"n1","title":title,"content":{"type":"doc","content":[]}}})).unwrap();
}

#[test]
fn local_backup_restores_database_and_attachment_and_rotates_device() {
    let (directory, db, service) = workspace();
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
    db.dispatch(
        "official.notes",
        "update",
        json!({"table":"documents","where":{"id":"n1"},"values":{"title":"after backup"}}),
    )
    .unwrap();
    fs::remove_file(directory.path().join("attachments/example.txt")).unwrap();
    let safety = runtime(service.restore_backup(RestoreRequest { path: backup.path })).unwrap();
    assert!(std::path::Path::new(&safety.path).exists());
    assert_ne!(service.status().unwrap().device_id, device_before);
    assert_eq!(
        db.dispatch("official.notes", "select", json!({"table":"documents"}))
            .unwrap()[0]["title"],
        "before backup"
    );
    assert_eq!(
        fs::read(directory.path().join("attachments/example.txt")).unwrap(),
        b"attachment content"
    );
    assert!(service.list_backups().unwrap().len() >= 2);
}

#[test]
fn backup_authentication_failure_never_changes_live_records() {
    let (directory, db, service) = workspace();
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
    let wrong_key = encryption::random_key();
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
        db.dispatch("official.notes", "select", json!({"table":"documents"}))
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
    let config_bytes = fs::read_to_string(directory.path().join("sync/config.json")).unwrap();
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
    let (_two, b, _service_b) = workspace();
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
        "official.notes",
        "update",
        json!({"table":"documents","where":{"id":"n1"},"values":{"title":"device A"}}),
    )
    .unwrap();
    b.dispatch(
        "official.notes",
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
        b.dispatch("official.notes", "select", json!({"table":"documents"}))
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
    config.endpoint = "http://remote.example.com".into();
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
    config.endpoint = "http://127.0.0.1:9000".into();
    config.prefix = "../outside".into();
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
    let fresh = SyncService::with_secrets(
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
    let recovered = SyncService::with_secrets(
        directory.path().to_path_buf(),
        db.clone(),
        service.secrets.clone(),
    )
    .unwrap();
    assert_eq!(recovered.status().unwrap().config.vault_id, vault);
    assert!(!recovered.status().unwrap().config.enabled);
    assert_eq!(recovered.export_recovery_key(None).unwrap(), exported);
    assert_eq!(
        db.dispatch("official.notes", "select", json!({"table":"documents"}))
            .unwrap()[0]["title"],
        "local data survives"
    );
}

#[test]
#[ignore = "Requires local MinIO and ISLUNE_TEST_S3_ENDPOINT/BUCKET/ACCESS_KEY/SECRET_KEY environment variables"]
fn minio_two_device_encrypted_sync_and_remote_backup_restore() {
    runtime(async {
        let (_one, a, service_a) = workspace();
        let (_two, b, service_b) = workspace();
        let mut config = service_a.status().unwrap().config;
        config.endpoint = std::env::var("ISLUNE_TEST_S3_ENDPOINT").expect("MinIO endpoint");
        config.bucket = std::env::var("ISLUNE_TEST_S3_BUCKET").expect("MinIO bucket");
        config.prefix = format!("islune-tests/{}", uuid::Uuid::new_v4());
        config.enabled = true;
        config.backup_enabled = true;
        let access = std::env::var("ISLUNE_TEST_S3_ACCESS_KEY").expect("MinIO access key");
        let secret = std::env::var("ISLUNE_TEST_S3_SECRET_KEY").expect("MinIO secret key");
        service_a
            .configure(ConfigureSync {
                config: config.clone(),
                access_key: Some(access.clone()),
                secret_key: Some(secret.clone()),
            })
            .unwrap();
        service_a.test_connection().await.unwrap();
        let availability = service_a
            .set_recovery_passphrase("cloud independent recovery phrase".into())
            .await
            .unwrap();
        assert!(availability.available_remotely);
        let recovery = service_a.export_recovery_key(None).unwrap();
        service_b.import_recovery_key(recovery, None).unwrap();
        service_b
            .configure(ConfigureSync {
                config,
                access_key: Some(access),
                secret_key: Some(secret),
            })
            .unwrap();
        create_note(&a, "from device A");
        service_a.sync_now().await.unwrap();
        service_b.sync_now().await.unwrap();
        assert_eq!(
            b.dispatch("official.notes", "select", json!({"table":"documents"}))
                .unwrap()[0]["title"],
            "from device A"
        );
        // This third device receives no exported recovery key file.
        let (_three, c, service_c) = workspace();
        let mut config_c = service_c.status().unwrap().config;
        let config_a = service_a.status().unwrap().config;
        config_c.endpoint = config_a.endpoint;
        config_c.region = config_a.region;
        config_c.bucket = config_a.bucket;
        config_c.prefix = config_a.prefix;
        service_c
            .configure(ConfigureSync {
                config: config_c,
                access_key: Some(std::env::var("ISLUNE_TEST_S3_ACCESS_KEY").unwrap()),
                secret_key: Some(std::env::var("ISLUNE_TEST_S3_SECRET_KEY").unwrap()),
            })
            .unwrap();
        service_c
            .unlock_with_passphrase("cloud independent recovery phrase".into())
            .await
            .unwrap();
        service_c.sync_now().await.unwrap();
        assert_eq!(
            c.dispatch("official.notes", "select", json!({"table":"documents"}))
                .unwrap()[0]["title"],
            "from device A"
        );
        let record = service_a.backup_now().await.unwrap();
        assert!(record.remote_key.is_some());
        assert!(!service_b.list_remote_backups().await.unwrap().is_empty());
        service_b
            .restore_backup(RestoreRequest {
                path: format!("s3:{}", record.remote_key.unwrap()),
            })
            .await
            .unwrap();
    });
}
