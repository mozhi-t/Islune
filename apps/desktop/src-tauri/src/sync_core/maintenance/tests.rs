use super::*;
use crate::core::{credentials::MemorySecretStore, database::Database};
use rusqlite::params;
use std::{fs, sync::Arc};

fn workspace() -> (tempfile::TempDir, Arc<Database>, SyncCore) {
    let directory = tempfile::tempdir().unwrap();
    let db = Arc::new(Database::open(&directory.path().join("user_data/workspace.db")).unwrap());
    db.seed_test_packages().unwrap();
    let service = SyncCore::with_secrets(
        directory.path().to_owned(),
        db.clone(),
        Arc::new(MemorySecretStore::new()),
    )
    .unwrap();
    (directory, db, service)
}

fn blob(root: &Path, bytes: &[u8], old: bool) -> (String, PathBuf) {
    let hash = hex::encode(Sha256::digest(bytes));
    let relative = format!("{}/{}", &hash[..2], hash);
    let path = root.join("attachments").join(&relative);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(&path, bytes).unwrap();
    if old {
        fs::File::options()
            .write(true)
            .open(&path)
            .unwrap()
            .set_modified(SystemTime::now() - Duration::from_secs(8 * 86400))
            .unwrap();
    }
    (relative, path)
}

fn protect(db: &Database, path: &str, deleted: bool) {
    db.connection.lock().unwrap().execute(
        "INSERT INTO core_attachments(id,plugin_id,name,path,mime_type,size,sha256,created_at,deleted_at) VALUES(?1,'org.example.library','file',?2,'text/plain',1,?3,'2020-01-01',?4)",
        params![uuid::Uuid::new_v4().to_string(),path,path.split('/').nth(1).unwrap(),deleted.then_some("2020-01-02")],
    ).unwrap();
}

#[test]
fn attachment_cleanup_preview_and_delete_only_aged_verified_orphans() {
    let (directory, _db, service) = workspace();
    let (_, orphan) = blob(directory.path(), b"orphan", true);
    let (_, recent) = blob(directory.path(), b"recent", false);
    fs::write(directory.path().join("attachments/unknown.txt"), b"retain").unwrap();
    let (_, corrupt) = blob(directory.path(), b"digest name", true);
    fs::write(&corrupt, b"different content").unwrap();
    fs::File::options()
        .write(true)
        .open(&corrupt)
        .unwrap()
        .set_modified(SystemTime::now() - Duration::from_secs(8 * 86400))
        .unwrap();
    let preview = service.cleanup_orphan_attachments(true).unwrap();
    assert_eq!(preview.candidate_files, 1);
    assert_eq!(preview.candidate_bytes, 6);
    assert_eq!(preview.deleted_files, 0);
    assert!(orphan.exists());
    let result = service.cleanup_orphan_attachments(false).unwrap();
    assert_eq!(result.deleted_files, 1);
    assert_eq!(result.deleted_bytes, 6);
    assert!(!orphan.exists());
    assert!(recent.exists() && corrupt.exists());
    assert!(directory.path().join("attachments/unknown.txt").exists());
}

#[test]
fn attachment_cleanup_accepts_note_directories_and_preserves_referenced_images() {
    let (directory, db, service) = workspace();
    let folder = format!("note-{}", uuid::Uuid::new_v4());
    let path_for = |bytes: &[u8]| format!("{folder}/{}.png", hex::encode(Sha256::digest(bytes)));
    let live = path_for(b"live");
    let orphan = path_for(b"orphan");
    let root = directory.path().join("attachments");
    fs::create_dir(root.join(&folder)).unwrap();
    fs::write(root.join(&live), b"live").unwrap();
    fs::write(root.join(&orphan), b"orphan").unwrap();
    fs::File::options()
        .write(true)
        .open(root.join(&orphan))
        .unwrap()
        .set_modified(SystemTime::now() - Duration::from_secs(8 * 86400))
        .unwrap();
    protect(&db, &live, false);
    let report = service.cleanup_orphan_attachments(false).unwrap();
    assert_eq!(report.protected_files, 1);
    assert_eq!(report.deleted_files, 1);
    assert!(root.join(&live).is_file());
    assert!(!root.join(&orphan).exists());
}

#[test]
fn attachment_cleanup_preserves_live_tombstone_and_sync_history_without_hashing_them() {
    let (directory, db, service) = workspace();
    let (active, active_path) = blob(directory.path(), b"active", true);
    let (deleted, deleted_path) = blob(directory.path(), b"deleted", true);
    let (history, history_path) = blob(directory.path(), b"history", true);
    protect(&db, &active, false);
    protect(&db, &deleted, true);
    db.connection
        .lock()
        .unwrap()
        .execute(
            "INSERT INTO core_sync_attachment_state VALUES(?1,'hash','manifest')",
            [&history],
        )
        .unwrap();
    fs::write(&active_path, b"retain damaged content").unwrap();
    let report = service.cleanup_orphan_attachments(false).unwrap();
    assert_eq!(report.protected_files, 3);
    assert_eq!(report.candidate_files, 0);
    assert!(active_path.exists() && deleted_path.exists() && history_path.exists());
}

#[test]
fn attachment_cleanup_preserves_references_only_in_restore_safety_snapshot() {
    let (directory, db, service) = workspace();
    let (path, file) = blob(directory.path(), b"old snapshot", true);
    protect(&db, &path, true);
    db.create_backup(&directory.path().join("user_data/pre-restore-test.db"))
        .unwrap();
    db.connection
        .lock()
        .unwrap()
        .execute("DELETE FROM core_attachments", [])
        .unwrap();
    let result = service.cleanup_orphan_attachments(false).unwrap();
    assert_eq!(result.retained_snapshots, 1);
    assert_eq!(result.protected_files, 1);
    assert!(file.exists());
}

#[test]
fn attachment_cleanup_protects_references_in_migration_snapshots() {
    let (directory, db, service) = workspace();
    let (path, file) = blob(directory.path(), b"migration data", true);
    protect(&db, &path, false);
    db.create_backup(&directory.path().join("user_data/pre-migration-test.db"))
        .unwrap();
    db.lock()
        .unwrap()
        .execute("DELETE FROM core_attachments", [])
        .unwrap();
    let report = service.cleanup_orphan_attachments(false).unwrap();
    assert_eq!(report.retained_snapshots, 1);
    assert_eq!(report.protected_files, 1);
    assert!(file.exists());
}

#[test]
fn attachment_cleanup_validated_local_sqlite_backup_protects_history() {
    let (directory, db, service) = workspace();
    let (path, file) = blob(directory.path(), b"local db backup", true);
    protect(&db, &path, false);
    db.create_backup(&directory.path().join("backups/retained.db"))
        .unwrap();
    db.connection
        .lock()
        .unwrap()
        .execute("DELETE FROM core_attachments", [])
        .unwrap();
    let result = service.cleanup_orphan_attachments(false).unwrap();
    assert_eq!(result.retained_snapshots, 1);
    assert!(file.exists());
}

#[test]
fn attachment_cleanup_corrupt_snapshot_fails_closed_before_any_deletion() {
    let (directory, _db, service) = workspace();
    let (_, file) = blob(directory.path(), b"keep on error", true);
    fs::write(
        directory.path().join("user_data/pre-restore-corrupt.db"),
        b"not sqlite",
    )
    .unwrap();
    assert!(service.cleanup_orphan_attachments(false).is_err());
    assert!(file.exists());
}

#[test]
fn attachment_cleanup_never_opens_outside_registered_backup_path() {
    let (directory, db, service) = workspace();
    let (_, file) = blob(directory.path(), b"keep if outside", true);
    let outside = tempfile::tempdir().unwrap();
    let outside_path = outside.path().join("outside.db");
    fs::write(&outside_path, b"never open").unwrap();
    db.connection
        .lock()
        .unwrap()
        .execute(
            "INSERT INTO core_backup_records(id,path,created_at) VALUES('unsafe',?1,'2020')",
            [outside_path.to_string_lossy()],
        )
        .unwrap();
    assert_eq!(
        service.cleanup_orphan_attachments(false).unwrap_err().code,
        "ATTACHMENT_CLEANUP_UNSAFE"
    );
    assert!(file.exists());
    assert_eq!(fs::read(outside_path).unwrap(), b"never open");
}

#[test]
fn attachment_cleanup_excludes_sync_backup_restore_operations() {
    let (_directory, _db, service) = workspace();
    let _gate = service.operation_gate.try_lock().unwrap();
    assert_eq!(
        service.cleanup_orphan_attachments(false).unwrap_err().code,
        "SYNC_BUSY"
    );
}

#[test]
fn attachment_cleanup_json_record_cannot_escape_backups_directory() {
    let (directory, _db, service) = workspace();
    let (_, file) = blob(directory.path(), b"keep for record", true);
    let record = serde_json::json!({"id":"bad", "path":"../outside.db", "createdAt":"2020", "size":0,"vaultId":"test","remoteKey":null});
    fs::write(
        directory.path().join("backups/records/bad.json"),
        serde_json::to_vec(&record).unwrap(),
    )
    .unwrap();
    assert_eq!(
        service.cleanup_orphan_attachments(false).unwrap_err().code,
        "ATTACHMENT_CLEANUP_UNSAFE"
    );
    assert!(file.exists());
}

#[test]
fn attachment_cleanup_snapshot_with_uncheckpointed_sidecar_fails_closed() {
    let (directory, db, service) = workspace();
    let (_, file) = blob(directory.path(), b"keep for wal", true);
    db.create_backup(&directory.path().join("backups/retained.db"))
        .unwrap();
    fs::write(
        directory.path().join("backups/retained.db-wal"),
        b"unknown pending changes",
    )
    .unwrap();
    assert_eq!(
        service.cleanup_orphan_attachments(false).unwrap_err().code,
        "ATTACHMENT_CLEANUP_UNSAFE"
    );
    assert!(file.exists());
}

#[cfg(any(windows, unix))]
#[test]
fn attachment_cleanup_retains_symlink_shard_and_outside_target() {
    let (directory, _db, service) = workspace();
    let outside = tempfile::tempdir().unwrap();
    let (path, file) = blob(outside.path(), b"outside target", true);
    let shard = path.split('/').next().unwrap();
    #[cfg(windows)]
    link_directory(
        &outside.path().join("attachments").join(shard),
        &directory.path().join("attachments").join(shard),
    );
    #[cfg(unix)]
    std::os::unix::fs::symlink(
        outside.path().join("attachments").join(shard),
        directory.path().join("attachments").join(shard),
    )
    .unwrap();
    let result = service.cleanup_orphan_attachments(false).unwrap();
    assert_eq!(result.deleted_files, 0);
    assert_eq!(result.unsafe_entries, 1);
    assert!(file.exists());
}

#[cfg(windows)]
#[test]
fn attachment_cleanup_rejects_reparse_point_as_data_root() {
    let (directory, _db, mut service) = workspace();
    let (_, file) = blob(directory.path(), b"preserve root", true);
    let alias_container = tempfile::tempdir().unwrap();
    let alias = alias_container.path().join("linked-root");
    link_directory(directory.path(), &alias);
    service.data_dir = alias;
    assert_eq!(
        service.cleanup_orphan_attachments(false).unwrap_err().code,
        "ATTACHMENT_CLEANUP_UNSAFE"
    );
    assert!(file.exists());
}

#[cfg(windows)]
fn link_directory(source: &std::path::Path, target: &std::path::Path) {
    match std::os::windows::fs::symlink_dir(source, target) {
        Ok(()) => {}
        Err(error) if error.raw_os_error() == Some(1314) => {
            let result = std::process::Command::new("cmd")
                .args(["/C", "mklink", "/J"])
                .arg(target)
                .arg(source)
                .output()
                .unwrap();
            assert!(result.status.success(), "junction fixture creation failed");
        }
        Err(error) => panic!("directory link fixture creation failed: {error}"),
    }
}
