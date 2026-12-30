use super::*;
use uuid::Uuid;

fn request(config: SyncConfig) -> ConfigureSync {
    ConfigureSync {
        config,
        access_key: None,
        secret_key: None,
    }
}

fn with_credentials(config: SyncConfig, access: &str) -> ConfigureSync {
    ConfigureSync {
        config,
        access_key: Some(access.into()),
        secret_key: Some("test-secret".into()),
    }
}

fn secondary(bucket: &str) -> SecondarySource {
    let source = StorageSource::new(ProviderConfig::S3(S3Config {
        bucket: bucket.into(),
        ..Default::default()
    }));
    SecondarySource {
        source,
        purpose: SecondaryPurpose::DisasterRecovery,
    }
}

#[test]
fn legacy_and_tagged_requests_share_the_same_endpoint_and_keyring_slot() {
    let (dir, db, core) = workspace();
    let mut config = core.current_config().unwrap();
    config.s3_mut().bucket = "legacy".into();
    config.primary.prefix = "old/path".into();
    config.primary.enabled = true;
    config.primary.verification = StorageSourceHealth::Healthy;
    let mut legacy = serde_json::to_value(&config).unwrap();
    assert_eq!(legacy["provider"], "s3");
    assert_eq!(legacy["bucket"], "legacy");
    assert_eq!(legacy["storageSourceEnabled"], true);
    legacy.as_object_mut().unwrap().remove("provider");
    db.set_setting("sync.preferences", legacy.clone()).unwrap();
    let reopened = SyncCore::with_secrets(dir.path().into(), db, core.secrets.clone()).unwrap();
    let status = reopened.status().unwrap();
    assert!(status.configured && status.config.primary.available());
    assert_eq!(status.config.primary.prefix, "old/path");
    assert_eq!(
        status.config.primary.credential_key(&config.vault_id),
        format!("s3-credentials:{}", config.vault_id)
    );
    let decoded: ConfigureSync = serde_json::from_value(json!({"config":legacy})).unwrap();
    assert_eq!(decoded.config.primary.provider, config.primary.provider);
    let mut unsupported = legacy;
    unsupported["provider"] = json!("webdav");
    assert!(serde_json::from_value::<SyncConfig>(unsupported).is_err());
}

#[cfg(not(target_os = "android"))]
#[test]
fn recovering_a_primary_preserves_the_workspace_and_other_sources() {
    let (_dir, db, core) = workspace();
    let mut config = core.current_config().unwrap();
    config.primary = secondary("existing").source;
    config.primary.name = "my source".into();
    config.local_backup_enabled = true;
    config.local_backup_interval_hours = 36;
    config.secondary_sources.push(secondary("spare"));
    let saved = core.configure(request(config)).unwrap().config;
    let remote: RemoteRecovery = serde_json::from_value(json!({
        "endpoint": "", "region": "us-east-1", "bucket": "existing", "pathStyle": true,
        "accessKey": "test-access", "secretKey": "test-secret"
    }))
    .unwrap();
    let mut recovered = ConfigureSync::from(remote);
    recovered.config.primary.prefix = "discovered/prefix".into();
    core.bind_recovered_source(recovered).unwrap();
    let bound = core.current_config().unwrap();
    assert_eq!(bound.vault_id, saved.vault_id);
    assert_eq!(bound.primary.id, saved.primary.id);
    assert_eq!(bound.primary.name, "my source");
    assert_eq!(bound.primary.prefix, "discovered/prefix");
    assert!(!bound.primary.available());
    assert!(bound.local_backup_enabled);
    assert_eq!(bound.local_backup_interval_hours, 36);
    assert_eq!(
        bound.secondary_sources[0].source.id,
        saved.secondary_sources[0].source.id
    );
    let slot = bound.primary.credential_key(&bound.vault_id);
    assert!(core.secrets.get(&slot).unwrap().is_some());
    let stored = db.get_setting("sync.preferences").unwrap().to_string();
    assert!(!stored.contains("test-access") && !stored.contains("test-secret"));
}

#[test]
fn publication_markers_remain_compatible_and_follow_only_the_selected_source() {
    let (dir, _db, core) = workspace();
    let mut config = core.current_config().unwrap();
    config.s3_mut().bucket = "legacy".into();
    let s3 = config.s3();
    let envelope = json!({"format": 1});
    let old = json!({
        "endpoint": s3.endpoint, "region": s3.region, "bucket": s3.bucket,
        "prefix": config.primary.prefix, "pathStyle": s3.path_style,
        "vaultId": config.vault_id, "envelope": envelope
    });
    let signature = hex::encode(Sha256::digest(serde_json::to_vec(&old).unwrap()));
    fs::write(
        dir.path().join("sync/key-envelope.json"),
        envelope.to_string(),
    )
    .unwrap();
    fs::write(
        dir.path().join("sync/recovery-published.json"),
        json!({"signature": signature}).to_string(),
    )
    .unwrap();
    assert!(!core.recovery_upload_pending(&config).unwrap());
    config.secondary_sources.push(secondary("spare"));
    assert!(!core.recovery_upload_pending(&config).unwrap());
    config.primary.id = Uuid::new_v4();
    assert!(core.recovery_upload_pending(&config).unwrap());
}

#[test]
fn opening_an_unsupported_provider_is_local_only_and_preserves_the_stored_settings() {
    let (dir, db, core) = workspace();
    let mut settings = serde_json::to_value(core.current_config().unwrap()).unwrap();
    settings["provider"] = json!("future");
    settings["bucket"] = json!("do-not-use");
    settings["storageSourceEnabled"] = json!(true);
    settings["storageSourceVerification"] = json!({"state":"healthy"});
    db.set_setting("sync.preferences", settings.clone())
        .unwrap();
    let reopened =
        SyncCore::with_secrets(dir.path().into(), db.clone(), core.secrets.clone()).unwrap();
    let status = reopened.status().unwrap();
    assert!(status.error.is_some());
    assert!(!status.configured && !status.config.primary.available());
    assert_eq!(db.get_setting("sync.preferences").unwrap(), settings);
    runtime(reopened.run_scheduled()).unwrap();
}

#[test]
fn remote_backup_paths_cannot_follow_a_primary_switch() {
    let original = StorageSource::default();
    let next = secondary("next").source;
    let other = secondary("other").source;
    let key = "old/location/vault/backups/a.islune-backup";
    let path = original.backup_path(key);
    assert_eq!(path, format!("s3:{key}"));
    assert_eq!(original.backup_key(&path).unwrap(), Some(key));
    assert_eq!(next.backup_key(&path).unwrap_err().code, "INVALID_BACKUP");
    let scoped = next.backup_path(key);
    assert_eq!(next.backup_key(&scoped).unwrap(), Some(key));
    assert!(other.backup_key(&scoped).is_err());
    assert!(original.backup_key(&scoped).is_err());
    assert!(next.backup_key("C:/local.islune-backup").unwrap().is_none());
}

#[test]
fn selection_rejects_unknown_or_duplicate_ids_and_invalid_secondary_paths() {
    let (_dir, _db, core) = workspace();
    let mut config = core.current_config().unwrap();
    config.s3_mut().bucket = "current".into();
    config.secondary_sources.push(secondary("other"));
    assert_eq!(
        config.select_primary(Uuid::new_v4()).unwrap_err().code,
        "STORAGE_SOURCE_NOT_FOUND"
    );
    assert_eq!(config.s3().bucket, "current");
    let mut duplicate = config.clone();
    duplicate.secondary_sources[0].source.id = config.primary.id;
    assert_eq!(
        core.configure(request(duplicate)).unwrap_err().code,
        "INVALID_SYNC_CONFIG"
    );
    config.secondary_sources[0].source.prefix = "../unsafe".into();
    assert_eq!(
        core.configure(request(config)).unwrap_err().code,
        "INVALID_SYNC_CONFIG"
    );
    assert!(!core.status().unwrap().configured);
}

#[test]
fn promotion_resets_the_remote_namespace_and_keeps_credentials_separate() {
    let (dir, db, core) = workspace();
    create_note(&db, "local");
    let pending = db.pending_sync_changes().unwrap();
    let mut config = core.current_config().unwrap();
    config.s3_mut().bucket = "original".into();
    let first_key = config.primary.credential_key(&config.vault_id);
    let mut config = core
        .configure(with_credentials(config, "first"))
        .unwrap()
        .config;
    config.primary.enabled = true;
    core.record_storage_verification(&mut config, StorageSourceHealth::Healthy)
        .unwrap();
    core.set_meta("last_sync_at", "previous sync").unwrap();
    core.set_meta("last_cloud_backup_at", "previous backup")
        .unwrap();
    db.lock()
        .unwrap()
        .execute(
            "INSERT INTO core_sync_cursors VALUES('peer', 42, 'then')",
            [],
        )
        .unwrap();
    let cursors = || {
        db.lock()
            .unwrap()
            .query_row("SELECT COUNT(*) FROM core_sync_cursors", [], |r| {
                r.get::<_, i64>(0)
            })
            .unwrap()
    };

    // Adding a secondary never changes the active namespace or verification.
    // The source ID must isolate the state even if both entries point at
    // exactly the same bucket and prefix (for example, different accounts).
    let other = secondary("original");
    assert_eq!(other.source.provider, config.primary.provider);
    assert_eq!(other.source.prefix, config.primary.prefix);
    let id = other.source.id;
    let second_key = other.source.credential_key(&config.vault_id);
    assert_ne!(first_key, second_key);
    config.secondary_sources.push(other);
    let mut config = core.configure(request(config)).unwrap().config;
    assert!(config.primary.available());
    assert_eq!(cursors(), 1);
    config.select_primary(config.primary.id).unwrap();
    assert!(config.primary.available());
    assert_eq!(config.secondary_sources.len(), 1);
    config.select_primary(id).unwrap();
    let promoted = core.configure(with_credentials(config, "second")).unwrap();
    assert_eq!(promoted.config.primary.id, id);
    assert_eq!(promoted.config.s3().bucket, "original");
    assert!(!promoted.config.primary.enabled && !promoted.config.primary.verified());
    assert!(promoted.last_sync_at.is_none() && promoted.last_cloud_backup_at.is_none());
    assert_eq!(cursors(), 0);
    assert_eq!(db.pending_sync_changes().unwrap(), pending);
    assert_eq!(
        runtime(core.sync_now()).unwrap_err().code,
        "STORAGE_SOURCE_DISABLED"
    );

    let reopened = SyncCore::with_secrets(dir.path().into(), db, core.secrets.clone()).unwrap();
    let mut edited = reopened.current_config().unwrap();
    assert_eq!(edited.primary.id, id);
    assert_eq!(edited.secondary_sources.len(), 1);
    // A single-source client cannot drop a secondary or redirect its credential slot.
    edited.secondary_sources.clear();
    edited.primary.id = Uuid::nil();
    edited.primary.name = "renamed".into();
    let edited = reopened
        .configure_storage_source(request(edited), true)
        .unwrap()
        .config;
    assert_eq!(edited.primary.id, id);
    assert_eq!(edited.secondary_sources.len(), 1);
    let removed = reopened.delete_storage_source().unwrap();
    assert!(!removed.configured);
    assert_eq!(removed.config.secondary_sources.len(), 1);
    assert!(reopened.secrets.get(&second_key).unwrap().is_none());
    assert!(
        reopened
            .secrets
            .get(&first_key)
            .unwrap()
            .unwrap()
            .contains("first")
    );
    assert_eq!(
        runtime(reopened.sync_now()).unwrap_err().code,
        "S3_NOT_CONFIGURED"
    );

    // A removed primary is not implicitly replaced. An explicit selection
    // can recover the original slot, but does not bypass verification.
    let mut draft = removed.config;
    draft.select_primary(Uuid::nil()).unwrap();
    let selected = reopened.configure(request(draft)).unwrap().config;
    assert!(selected.secondary_sources.is_empty());
    assert_eq!(
        selected.primary.credential_key(&selected.vault_id),
        first_key
    );
    assert!(selected.primary.configured() && !selected.primary.verified());
}

#[test]
fn a_failed_preference_write_rolls_back_credentials_and_remote_state() {
    let (_dir, db, core) = workspace();
    let mut config = core.current_config().unwrap();
    config.s3_mut().bucket = "working".into();
    let mut config = core
        .configure(with_credentials(config, "old"))
        .unwrap()
        .config;
    let key = config.primary.credential_key(&config.vault_id);
    let before = core.secrets.get(&key).unwrap();
    core.set_meta("last_sync_at", "keep").unwrap();
    db.lock()
        .unwrap()
        .execute_batch(
            "CREATE TEMP TRIGGER fail_preferences BEFORE INSERT ON core_settings
         WHEN NEW.section='sync.preferences' BEGIN SELECT RAISE(ABORT,'simulated failure'); END;",
        )
        .unwrap();
    config.s3_mut().bucket = "changed".into();
    assert!(
        core.configure(with_credentials(config, "replacement"))
            .is_err()
    );
    assert_eq!(core.secrets.get(&key).unwrap(), before);
    assert_eq!(core.status().unwrap().last_sync_at.as_deref(), Some("keep"));
    assert_eq!(core.status().unwrap().config.s3().bucket, "working");
    assert!(core.delete_storage_source().is_err());
    assert_eq!(core.secrets.get(&key).unwrap(), before);
    assert_eq!(
        db.get_setting("sync.preferences").unwrap()["bucket"],
        "working"
    );
}

#[test]
#[ignore = "Requires isolated loopback MinIO"]
fn minio_only_the_selected_source_receives_sync_and_backups() {
    runtime(async {
        let vault =
            crate::core::vault::VaultKey::new(Uuid::new_v4().to_string(), encryption::random_key())
                .unwrap();
        let (_dir, db, core) = keyed_workspace(Arc::new(vault));
        let mut config = minio_config(&core);
        let old_prefix = config.primary.prefix.clone();
        let mut next = StorageSource::new(config.primary.provider.clone());
        next.prefix = format!("islune-tests/{}", Uuid::new_v4());
        let id = next.id;
        config.secondary_sources.push(SecondarySource {
            source: next,
            purpose: SecondaryPurpose::Standby,
        });
        let mut first = configure_minio(&core, config).await;
        let observer = core.primary_provider(&first).await.unwrap();
        core.backup_now().await.unwrap();
        let previous = core.list_remote_backups().await.unwrap().remove(0);
        let original = observer.list(&old_prefix).await.unwrap();
        assert!(!original.is_empty());
        first.select_primary(id).unwrap();
        let promoted = core.configure(request(first)).unwrap().config;
        // The previous source's working credentials are not a fallback.
        assert_eq!(
            core.test_connection().await.unwrap_err().code,
            "CREDENTIALS_REQUIRED"
        );
        let second = configure_minio(&core, promoted).await;
        assert_eq!(
            core.restore_backup(RestoreRequest {
                path: previous.path
            })
            .await
            .unwrap_err()
            .code,
            "INVALID_BACKUP"
        );
        create_note(&db, "primary only");
        // A failed upload to the old source can leave staged bytes behind.
        let stale = core.data_dir.join("sync/outbox").join(&second.vault_id);
        fs::create_dir_all(&stale).unwrap();
        let pending = db.pending_sync_changes().unwrap();
        let op = pending
            .iter()
            .find(|change| change.record_id == "n1")
            .unwrap();
        fs::write(
            stale.join(format!("{}.enc", op.operation_id)),
            b"old source",
        )
        .unwrap();
        let report = core.sync_now().await.unwrap();
        assert!(report.issues.is_none() && report.uploaded > 0);
        let backup = core.backup_now().await.unwrap();
        assert!(
            backup
                .remote_key
                .unwrap()
                .starts_with(&backup_prefix(&second))
        );
        assert!(
            !observer
                .list(&format!("{}/changes/", vault_prefix(&second)))
                .await
                .unwrap()
                .is_empty()
        );
        assert_eq!(observer.list(&old_prefix).await.unwrap(), original);
        let mut backups = core.list_remote_backups().await.unwrap();
        assert_eq!(backups.len(), 1);
        core.restore_backup(RestoreRequest {
            path: backups.remove(0).path,
        })
        .await
        .unwrap();
        assert_eq!(note_record(&db, "n1")["title"], "primary only");
    });
}
