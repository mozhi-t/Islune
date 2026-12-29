use super::*;

#[test]
fn cloud_key_switch_defaults_on_and_survives_restart_and_stale_source_forms() {
    let (directory, db, service) = workspace();
    let before = service.current_config().unwrap();
    assert!(before.cloud_key_backup_enabled);
    let mut legacy = serde_json::to_value(&before).unwrap();
    legacy
        .as_object_mut()
        .unwrap()
        .remove("cloudKeyBackupEnabled");
    let (legacy, _) = decode_sync_config(legacy).unwrap();
    assert!(legacy.cloud_key_backup_enabled);
    assert!(runtime(service.set_cloud_key_backup("other", false)).is_err());
    assert!(service.status().unwrap().config.cloud_key_backup_enabled);
    let disabled = runtime(service.set_cloud_key_backup(&before.vault_id, false)).unwrap();
    assert!(!disabled.config.cloud_key_backup_enabled);
    assert!(!disabled.key_protection.passphrase_set && !disabled.key_protection.backed_up);
    service
        .configure_storage_source(ConfigureSync::settings(legacy), true)
        .unwrap();
    let fresh =
        SyncCore::with_secrets(directory.path().to_owned(), db, service.secrets.clone()).unwrap();
    assert!(!fresh.current_config().unwrap().cloud_key_backup_enabled);
    let restored = runtime(fresh.set_cloud_key_backup(&before.vault_id, true)).unwrap();
    assert!(restored.config.cloud_key_backup_enabled);
    assert!(!restored.config.cloud_backup_enabled);
    assert!(!restored.key_protection.backed_up);
}

#[test]
fn invalid_passphrases_never_write_or_replace_an_envelope() {
    let (directory, _db, service) = workspace();
    let path = directory.path().join("sync/key-envelope.json");
    for value in ["", "short", "            ", "十一二三四五六七八九十"] {
        let result = runtime(service.set_recovery_passphrase(value.to_owned()));
        assert_eq!(result.unwrap_err().code, "WEAK_RECOVERY_PASSPHRASE");
        assert!(!path.exists());
    }
    let password = "十二个字符以上的测试保护口令";
    let result = runtime(service.set_recovery_passphrase(password.into())).unwrap();
    assert!(result.available_locally && !result.available_remotely);
    let local = fs::read_to_string(&path).unwrap();
    let status = service.status().unwrap();
    assert!(status.key_protection.passphrase_set && !status.key_protection.backed_up);
    let json = serde_json::to_string(&status).unwrap();
    assert!(!json.contains(password) && !json.contains("key_id") && !json.contains("salt"));
    assert!(encryption::recovery_identity(&local).is_ok());
    assert!(encryption::import_key(&local, None).is_err());
    assert!(runtime(service.set_recovery_passphrase(String::new())).is_err());
    assert!(fs::read_to_string(&path).unwrap() == local);
    fs::write(&path, service.export_recovery_key(None).unwrap()).unwrap();
    assert!(!service.status().unwrap().key_protection.passphrase_set);
    assert!(runtime(service.publish_pending_recovery()).is_err());
}

#[test]
#[ignore = "Requires isolated local MinIO"]
fn minio_root_key_backup_switch_controls_manual_scheduled_and_verification_writes() {
    runtime(async {
        let vault = crate::core::vault::VaultKey::new(
            uuid::Uuid::new_v4().to_string(),
            encryption::random_key(),
        )
        .unwrap();
        let (directory, db, service) = keyed_workspace(Arc::new(vault));
        let config = configure_minio(&service, minio_config(&service)).await;
        let provider = service.primary_provider(&config).await.unwrap();
        let object = recovery::envelope_object(&config);
        let password = "sample protection phrase";
        let disabled = service
            .set_cloud_key_backup(&config.vault_id, false)
            .await
            .unwrap();
        assert!(disabled.config.cloud_backup_enabled);
        let local = service
            .set_verified_recovery_passphrase(password.into())
            .await
            .unwrap();
        assert!(local.available_locally && !local.available_remotely);
        assert!(
            !service
                .publish_pending_recovery()
                .await
                .unwrap()
                .available_remotely
        );
        service.sync_now().await.unwrap();
        service.run_scheduled().await.unwrap();
        assert!(service.status().unwrap().last_cloud_backup_at.is_some());
        assert!(
            provider
                .get_optional(&object, 8192)
                .await
                .unwrap()
                .is_none()
        );
        let enabled = service
            .set_cloud_key_backup(&config.vault_id, true)
            .await
            .unwrap();
        assert!(enabled.key_protection.backed_up && enabled.key_protection.passphrase_set);
        let encrypted = provider.get(&object, 8192).await.unwrap();
        let json = std::str::from_utf8(&encrypted).unwrap();
        assert!(!json.contains(password) && !json.contains("ISLUNE-RK1-"));
        assert!(encryption::recovery_identity(json).is_ok());
        let (id, key) = encryption::import_key(json, Some(password)).unwrap();
        assert_eq!(id, config.vault_id);
        assert!(*key == *service.vault_key(&id).unwrap());
        assert!(encryption::import_key(json, Some("another phrase")).is_err());
        assert!(
            service
                .set_recovery_passphrase("another phrase".into())
                .await
                .is_err()
        );
        let fresh =
            SyncCore::with_secrets(directory.path().to_owned(), db, service.secrets.clone())
                .unwrap();
        assert!(fresh.status().unwrap().key_protection.backed_up);
        fresh.set_cloud_key_backup(&id, false).await.unwrap();
        let verified = fresh.verify_passphrase(&id, password.into()).await.unwrap();
        fresh
            .update_passphrase(verified.verification_id, change("new local passphrase"))
            .await
            .unwrap();
        fresh.sync_now().await.unwrap();
        fresh.run_scheduled().await.unwrap();
        assert!(!fresh.status().unwrap().key_protection.backed_up);
        assert_eq!(
            fresh
                .set_cloud_key_backup(&id, true)
                .await
                .unwrap_err()
                .code,
            "RECOVERY_PASSPHRASE_ALREADY_SET"
        );
        assert!(provider.get(&object, 8192).await.unwrap() == encrypted);
        let unlocked = fresh.unlock_with_passphrase(password.into()).await.unwrap();
        assert!(unlocked.key_protection.backed_up);
        let cleared = fresh.delete_storage_source().unwrap();
        assert!(cleared.key_protection.passphrase_set && !cleared.key_protection.backed_up);
    });
}

fn change(value: &str) -> PassphraseChange {
    PassphraseChange::Change {
        passphrase: value.into(),
    }
}

#[test]
fn changing_or_removing_local_protection_requires_fresh_verification_and_keeps_the_root() {
    runtime(async {
        let (directory, db, service) = workspace();
        let id = service.current_config().unwrap().vault_id;
        let root = service.export_root_key().unwrap();
        let old = "first protection phrase";
        let new = "new protection phrase";
        let path = directory.path().join("sync/key-envelope.json");
        assert!(
            service
                .set_vault_passphrase("another-vault", old.into())
                .await
                .is_err()
        );
        service.set_vault_passphrase(&id, old.into()).await.unwrap();
        let original = fs::read(&path).unwrap();
        assert!(service.set_recovery_passphrase(new.into()).await.is_err());
        assert!(service.verify_passphrase(&id, new.into()).await.is_err());
        assert!(
            service
                .verify_passphrase("another-vault", old.into())
                .await
                .is_err()
        );
        assert!(
            service
                .update_passphrase(uuid::Uuid::new_v4(), PassphraseChange::Delete)
                .await
                .is_err()
        );
        let verified = service.verify_passphrase(&id, old.into()).await.unwrap();
        let ticket = verified.verification_id;
        assert_eq!(
            serde_json::to_value(&verified).unwrap(),
            json!({"verificationId":ticket, "scope":"local"})
        );
        assert!(
            !serde_json::to_string(&service.status().unwrap())
                .unwrap()
                .contains(&ticket.to_string())
        );
        assert!(
            service
                .update_passphrase(ticket, change("short"))
                .await
                .is_err()
        );
        assert!(
            service
                .update_passphrase(ticket, PassphraseChange::Delete)
                .await
                .is_err()
        );
        let stale = service.verify_passphrase(&id, old.into()).await.unwrap();
        service.set_cloud_key_backup(&id, false).await.unwrap();
        assert!(
            service
                .update_passphrase(stale.verification_id, PassphraseChange::Delete)
                .await
                .is_err()
        );
        assert!(fs::read(&path).unwrap() == original);
        let verified = service.verify_passphrase(&id, old.into()).await.unwrap();
        service
            .update_passphrase(verified.verification_id, change(new))
            .await
            .unwrap();
        assert!(
            service
                .update_passphrase(verified.verification_id, PassphraseChange::Delete)
                .await
                .is_err()
        );
        assert!(service.unlock_with_passphrase(old.into()).await.is_err());
        service.unlock_with_passphrase(new.into()).await.unwrap();
        assert!(root == service.export_root_key().unwrap());
        let verified = service.verify_passphrase(&id, new.into()).await.unwrap();
        let fresh =
            SyncCore::with_secrets(directory.path().to_owned(), db, service.secrets.clone())
                .unwrap();
        assert!(
            fresh
                .update_passphrase(verified.verification_id, PassphraseChange::Delete)
                .await
                .is_err()
        );
        let verified = fresh.verify_passphrase(&id, new.into()).await.unwrap();
        fresh
            .update_passphrase(verified.verification_id, PassphraseChange::Delete)
            .await
            .unwrap();
        assert!(!path.exists());
        assert!(!fresh.status().unwrap().key_protection.passphrase_set);
        assert!(fresh.unlock_with_passphrase(new.into()).await.is_err());
        assert!(fresh.export_root_key().unwrap() == root);
        fresh.set_vault_passphrase(&id, old.into()).await.unwrap();
        assert!(fresh.verify_passphrase(&id, old.into()).await.is_ok());
    });
}

#[test]
#[ignore = "Requires isolated local MinIO"]
fn minio_passphrase_change_and_removal_reject_stale_devices_and_keep_the_root() {
    runtime(async {
        let ((dir, _, owner), (_other, _, peer), config) = minio_pair().await;
        let id = &config.vault_id;
        let provider = owner.primary_provider(&config).await.unwrap();
        let path = recovery::envelope_object(&config);
        let root = owner.export_root_key().unwrap();
        let old = "first shared passphrase";
        let new = "second shared passphrase";
        owner.set_recovery_passphrase(old.into()).await.unwrap();
        peer.unlock_with_passphrase(old.into()).await.unwrap();
        let stale = peer.verify_passphrase(id, old.into()).await.unwrap();
        let verified = owner.verify_passphrase(id, old.into()).await.unwrap();
        assert_eq!(serde_json::to_value(&verified).unwrap()["scope"], "cloud");
        owner
            .update_passphrase(verified.verification_id, change(new))
            .await
            .unwrap();
        let updated = provider.get(&path, 8192).await.unwrap();
        assert!(owner.status().unwrap().key_protection.backed_up);
        assert_eq!(
            peer.update_passphrase(stale.verification_id, PassphraseChange::Delete)
                .await
                .unwrap_err()
                .code,
            "RECOVERY_BACKUP_CHANGED"
        );
        assert!(peer.verify_passphrase(id, old.into()).await.is_err());
        assert!(peer.unlock_with_passphrase(old.into()).await.is_err());
        assert!(provider.get(&path, 8192).await.unwrap() == updated);
        peer.unlock_with_passphrase(new.into()).await.unwrap();
        let verified = owner.verify_passphrase(id, new.into()).await.unwrap();
        owner
            .update_passphrase(verified.verification_id, PassphraseChange::Delete)
            .await
            .unwrap();
        assert!(!dir.path().join("sync/key-envelope.json").exists());
        assert!(!dir.path().join("sync/recovery-published.json").exists());
        let marker = provider.get(&path, 8192).await.unwrap();
        let value: serde_json::Value = serde_json::from_slice(&marker).unwrap();
        assert_eq!(value["format"], encryption::REMOVED_RECOVERY_FORMAT);
        assert!(value.get("key").is_none() && value.get("salt").is_none());
        assert_eq!(
            peer.unlock_with_passphrase(new.into())
                .await
                .unwrap_err()
                .code,
            "RECOVERY_NOT_CONFIGURED"
        );
        assert!(peer.publish_pending_recovery().await.is_err());
        assert!(provider.get(&path, 8192).await.unwrap() == marker);
        assert!(owner.export_root_key().unwrap() == root);
        assert!(peer.export_root_key().unwrap() == root);
        let restored = owner
            .set_recovery_passphrase("third shared passphrase".into())
            .await
            .unwrap();
        assert!(restored.available_remotely);
        peer.unlock_with_passphrase("third shared passphrase".into())
            .await
            .unwrap();
        assert!(peer.export_root_key().unwrap() == root);
    });
}
