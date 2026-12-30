// Compiled only in a disposable checkout of v0.1.1-beta.2. Use its own
// initialization, plugin registrar, setting storage and change journal.
#[cfg(test)]
#[test]
#[ignore]
fn export_beta_workspace_for_migration_test() {
    let root = std::path::PathBuf::from(std::env::var_os("ISLUNE_TEST_BETA_DIR").unwrap());
    let path = root.join("beta.db");
    assert!(!path.exists());
    let db = Database::open(&path).unwrap();
    db.seed_official_plugins().unwrap();
    db.set_setting("migration.sentinel", serde_json::json!({"local":true}))
        .unwrap();
    for (plugin, table, values) in [
        (
            "official.notes",
            "revisions",
            serde_json::json!({
                "id":"old-note", "document_id":"doc", "content":{"type":"doc","content":[]}
            }),
        ),
        (
            "official.task-list",
            "tasks",
            serde_json::json!({
                "id":"old-task","title":"保留的任务","event_id":"event","legacy_event":{"room":"B"}
            }),
        ),
        (
            "official.fragments",
            "items",
            serde_json::json!({
                "id":"old-fragment","content":"https://example.org/"
            }),
        ),
        (
            "official.fragments",
            "items",
            serde_json::json!({
                "id":"old-tagged-fragment","content":"片段","tags":["history/old"]
            }),
        ),
        (
            "official.subscriptions",
            "services",
            serde_json::json!({
                "id":"old-service","name":"Annual","price_minor":12099
            }),
        ),
        (
            "official.whiteboard",
            "boards",
            serde_json::json!({
                "id":"old-board","title":"Sketch","elements":[{"id":"shape"}]
            }),
        ),
    ] {
        db.install_official_plugin(plugin).unwrap();
        db.dispatch(
            plugin,
            "insert",
            serde_json::json!({"table":table,"values":values}),
        )
        .unwrap();
    }
    let changes = db.pending_sync_changes().unwrap();
    assert!(changes.len() >= 6);
    // This beta derives url from the plain text and may discard separate url inputs.
    let original = |id: &str| &changes.iter().find(|c| c.record_id == id).unwrap().payload;
    assert_eq!(original("old-fragment")["url"], "https://example.org/");
    assert_eq!(original("old-tagged-fragment")["tags"][0], "history/old");
    assert_eq!(original("old-service")["auto_renew"], 1);
    assert_eq!(original("old-task")["legacy_event"]["room"], "B");
    std::fs::write(
        root.join("history.json"),
        serde_json::to_vec(&changes).unwrap(),
    )
    .unwrap();
    // Use the release's own SQLCipher export, backup writer and test-only
    // memory credential store. The fixed bytes are only a synthetic fixture.
    use crate::core::sync::{SyncService, credentials::MemorySecretStore};
    use std::sync::Arc;
    let id = uuid::Uuid::new_v4().to_string();
    let vault = Arc::new(
        crate::core::vault::VaultKey::new(id.clone(), zeroize::Zeroizing::new([42; 32])).unwrap(),
    );
    let encrypted_path = root.join("encrypted.db");
    {
        let connection = db.lock().unwrap();
        connection
            .execute(
                "INSERT OR REPLACE INTO core_meta(key,value) VALUES('sync_vault_id',?1)",
                [id],
            )
            .unwrap();
        cipher::export_to(&connection, &encrypted_path, Some(&vault), |_| {}).unwrap();
        connection
            .execute_batch("PRAGMA wal_checkpoint(TRUNCATE);")
            .unwrap();
    }
    let encrypted = Arc::new(Database::open_keyed(&encrypted_path, vault).unwrap());
    let service =
        SyncService::with_secrets(root.clone(), encrypted, Arc::new(MemorySecretStore::new()))
            .unwrap();
    std::fs::write(root.join("attachments/beta.txt"), b"beta attachment").unwrap();
    service
        .export_backup(root.join("beta.islune-backup").to_str().unwrap().to_owned())
        .unwrap();
}
