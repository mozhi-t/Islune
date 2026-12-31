use std::{
    fs::{self, File},
    path::{Path, PathBuf},
    sync::Arc,
};

use rusqlite::OpenFlags;
use serde::{Deserialize, Serialize};
use uuid::Uuid;
use zeroize::Zeroizing;

#[cfg(not(target_os = "android"))]
#[path = "vault_boot/adoption.rs"]
mod adoption;
#[cfg(not(target_os = "android"))]
pub(crate) use adoption::{AdoptionPhase, LocalDataChoice, StorageAdoption};
#[cfg(not(target_os = "android"))]
#[path = "vault_boot/onboarding.rs"]
mod onboarding;
#[cfg(not(target_os = "android"))]
pub(crate) use onboarding::FirstRun;

use crate::{
    core::{
        attachment_staging,
        credentials::SecretStore,
        database::{DATABASE_DIRECTORY, Database, cipher, workspace_database_path},
        error::{CoreError, CoreResult},
        sync_core::{self, encryption},
        vault::VaultKey,
    },
    storage::{metadata, write_json_atomic},
};

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
enum Pending {
    Create,
    Recover,
    RecoverBackup,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Binding {
    version: u32,
    vault_id: String,
    #[serde(default)]
    pending: Option<Pending>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    plaintext_proof: Option<String>,
}

impl Binding {
    fn encrypted(&self) -> bool {
        self.plaintext_proof.is_none()
    }

    fn plaintext_aad(&self) -> String {
        format!("islune/local-plaintext/v1/{}", self.vault_id)
    }

    fn authenticate(&self, key: &VaultKey) -> CoreResult<()> {
        if self.vault_id != key.id {
            return Err(encryption::authentication_error());
        }
        if let Some(proof) = &self.plaintext_proof {
            let bytes = hex::decode(proof).map_err(|_| encryption::authentication_error())?;
            let data = encryption::open(&key.root, &bytes, self.plaintext_aad().as_bytes())?;
            if !data.is_empty() {
                return Err(encryption::authentication_error());
            }
        }
        Ok(())
    }
}

pub(crate) struct Workspace {
    pub root: PathBuf,
}

pub(crate) enum Unlock<'a> {
    Retry,
    Initialize,
    Recovery {
        key: VaultKey,
        backup: Option<&'a Path>,
    },
}

impl Workspace {
    #[cfg(not(target_os = "android"))]
    pub(crate) fn has_boot_files(&self) -> bool {
        self.binding_path().exists() || workspace_database_path(&self.root).exists()
    }

    fn binding_path(&self) -> PathBuf {
        self.root.join("vault.json")
    }

    fn binding(&self) -> CoreResult<Option<Binding>> {
        let path = self.binding_path();
        if metadata(&path)?.is_none() {
            return Ok(None);
        }
        let binding: Binding = serde_json::from_slice(&fs::read(path)?)
            .map_err(|_| CoreError::new("VAULT_BINDING_INVALID", "数据库标识无法识别"))?;
        if binding.version != 1 || Uuid::parse_str(&binding.vault_id).is_err() {
            return Err(CoreError::new(
                "VAULT_BINDING_INVALID",
                "数据库标识无法识别",
            ));
        }
        Ok(Some(binding))
    }

    fn save_binding(&self, id: &str, pending: Option<Pending>) -> CoreResult<()> {
        write_json_atomic(
            &self.binding_path(),
            &Binding {
                version: 1,
                vault_id: id.into(),
                pending,
                plaintext_proof: None,
            },
        )
    }

    #[cfg(not(target_os = "android"))]
    fn existing_binding(&self) -> CoreResult<Binding> {
        self.binding()?
            .filter(|binding| binding.pending.is_none())
            .ok_or_else(|| {
                CoreError::new(
                    "VAULT_BINDING_INVALID",
                    "无法确认当前数据库标识，请先完成数据库恢复",
                )
            })
    }

    #[cfg(not(target_os = "android"))]
    pub(crate) fn local_key_and_format(
        &self,
        store: &dyn SecretStore,
    ) -> CoreResult<(VaultKey, bool)> {
        let binding = self.existing_binding()?;
        let key = VaultKey::load(store, &binding.vault_id)?;
        binding.authenticate(&key)?;
        Ok((key, binding.encrypted()))
    }

    #[cfg(not(target_os = "android"))]
    pub(crate) fn save_local_format(&self, key: &VaultKey, encrypted: bool) -> CoreResult<()> {
        let mut binding = self.existing_binding()?;
        binding.authenticate(key)?;
        if binding.encrypted() != encrypted {
            binding.plaintext_proof = if encrypted {
                None
            } else {
                Some(hex::encode(encryption::seal(
                    &key.root,
                    &[],
                    binding.plaintext_aad().as_bytes(),
                )?))
            };
            write_json_atomic(&self.binding_path(), &binding)?;
        }
        Ok(())
    }

    #[cfg(not(target_os = "android"))]
    pub(crate) fn prepare_reset(&self, stage: &Path, store: &dyn SecretStore) -> CoreResult<()> {
        let (key, _) = self.local_key_and_format(store)?;
        let key = Arc::new(key);
        let staged = Workspace {
            root: stage.to_path_buf(),
        };
        let db = Database::initialize_keyed(&workspace_database_path(stage), key.clone())?;
        db.lock()?
            .execute_batch("PRAGMA wal_checkpoint(TRUNCATE);")?;
        drop(db);
        staged.save_binding(&key.id, None)
    }

    pub(crate) fn lock(&self) -> CoreResult<File> {
        if !metadata(&self.root)?.is_some_and(|kind| kind.is_dir()) {
            return Err(CoreError::new("STORAGE_ERROR", "数据库数据目录不可用"));
        }
        let lock_path = self.root.join(".vault.lock");
        metadata(&lock_path)?;
        let lock = File::options()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(&lock_path)?;
        lock.try_lock()
            .map_err(|_| CoreError::new("VAULT_BUSY", "数据库正在被另一个进程使用"))?;
        Ok(lock)
    }

    pub fn unlock(&self, store: &dyn SecretStore, action: Unlock<'_>) -> CoreResult<Database> {
        let _lock = self.lock()?;
        #[cfg(not(target_os = "android"))]
        self.apply_queued_storage_adoption(store)?;
        let active = workspace_database_path(&self.root);
        let binding = self.binding()?;
        metadata(&self.root.join(DATABASE_DIRECTORY))?;
        let has_sidecars = has_sidecars(&active)?;
        if let Some(kind) = metadata(&active)? {
            if !kind.is_file() {
                return Err(CoreError::new("DATABASE_UNAVAILABLE", "数据库路径不是文件"));
            }
            return self.open_existing(store, &active, binding.as_ref(), action);
        }

        let pending = binding.as_ref().and_then(|binding| binding.pending);
        if has_sidecars || (binding.is_some() && pending.is_none()) {
            return Err(CoreError::new(
                "VAULT_DATABASE_MISSING",
                "数据库缺失，请找回数据库文件",
            ));
        }
        if binding.is_none() {
            self.require_empty_data()?;
        }
        self.create_database(store, &active, binding.as_ref(), action)
    }

    fn open_existing(
        &self,
        store: &dyn SecretStore,
        path: &Path,
        binding: Option<&Binding>,
        action: Unlock<'_>,
    ) -> CoreResult<Database> {
        let encrypted = binding.is_none_or(Binding::encrypted);
        let key = match action {
            Unlock::Retry => {
                let binding = binding.ok_or_else(|| {
                    CoreError::new("VAULT_KEY_REQUIRED", "请使用根秘钥或保护口令解锁数据库")
                })?;
                VaultKey::load(store, &binding.vault_id)?
            }
            Unlock::Recovery { key, backup: None }
                if binding.is_none_or(|binding| key.id == binding.vault_id) =>
            {
                let _previous = store
                    .get(&format!("vault-key:{}", key.id))?
                    .map(Zeroizing::new);
                if let Some(binding) = binding {
                    binding.authenticate(&key)?;
                }
                cipher::open_local(path, OpenFlags::SQLITE_OPEN_READ_ONLY, &key, encrypted)?;
                key.save(store)?;
                key
            }
            Unlock::Recovery {
                backup: Some(_), ..
            } => {
                return Err(CoreError::new(
                    "INVALID_ARGUMENT",
                    "现有数据库解锁后可在设置中恢复备份",
                ));
            }
            _ => return Err(encryption::authentication_error()),
        };
        if let Some(binding) = binding {
            binding.authenticate(&key)?;
        }
        let key = Arc::new(key);
        let db = Database::open_bound(path, key.clone(), encrypted)?;
        attachment_staging::resume_publications(&self.root, &key.staging)?;
        if binding.is_none_or(|binding| binding.pending.is_some()) {
            self.save_binding(&key.id, None)?;
        }
        Ok(db)
    }

    fn create_database(
        &self,
        store: &dyn SecretStore,
        path: &Path,
        binding: Option<&Binding>,
        action: Unlock<'_>,
    ) -> CoreResult<Database> {
        let pending = binding.and_then(|binding| binding.pending);
        let (key, mode, backup) = match action {
            Unlock::Retry => {
                if pending == Some(Pending::RecoverBackup) {
                    return Err(backup_required());
                }
                if pending == Some(Pending::Recover) {
                    return Err(CoreError::new("VAULT_KEY_REQUIRED", "请继续恢复数据库"));
                }
                let _probe = store.get("vault-bootstrap-probe")?.map(Zeroizing::new);
                return Err(CoreError::new("VAULT_NEW", "请创建或恢复数据库"));
            }
            Unlock::Initialize if binding.is_none() || pending == Some(Pending::Create) => {
                let id = binding
                    .map(|binding| binding.vault_id.clone())
                    .unwrap_or_else(|| Uuid::new_v4().to_string());
                let existing = store.get(&format!("vault-key:{id}"))?.map(Zeroizing::new);
                let root = match existing {
                    Some(encoded) => encryption::decode_key(&encoded)?,
                    None => encryption::random_key(),
                };
                (VaultKey::new(id, root)?, Pending::Create, None)
            }
            Unlock::Initialize => return Err(encryption::authentication_error()),
            Unlock::Recovery { key, backup } => {
                if binding.is_some_and(|binding| binding.vault_id != key.id) {
                    return Err(encryption::authentication_error());
                }
                if pending == Some(Pending::RecoverBackup) && backup.is_none() {
                    return Err(backup_required());
                }
                let _previous = store
                    .get(&format!("vault-key:{}", key.id))?
                    .map(Zeroizing::new);
                let mode = if backup.is_some() {
                    Pending::RecoverBackup
                } else {
                    Pending::Recover
                };
                (key, mode, backup)
            }
        };

        let key = Arc::new(key);
        let prepared = backup
            .map(|source| sync_core::prepare_restore(source, &key))
            .transpose()?;
        self.save_binding(&key.id, Some(mode))?;
        key.save(store)?;
        attachment_staging::resume_publications(&self.root, &key.staging)?;
        let db = if let Some(prepared) = prepared {
            sync_core::restore_new_workspace(&self.root, path, prepared, key.clone())?
        } else {
            Database::initialize_keyed(path, key.clone())?
        };
        self.save_binding(&key.id, None)?;
        Ok(db)
    }

    fn require_empty_data(&self) -> CoreResult<()> {
        for name in [
            DATABASE_DIRECTORY,
            "attachments",
            "plugin-data",
            "plugins",
            "sync",
            "backups",
            ".vault-staging",
        ] {
            let directory = self.root.join(name);
            if metadata(&directory)?.is_some()
                && fs::read_dir(directory)?.next().transpose()?.is_some()
            {
                return Err(CoreError::new(
                    "VAULT_DIRECTORY_OCCUPIED",
                    "数据目录已有文件，无法创建数据库",
                ));
            }
        }
        Ok(())
    }
}

fn backup_required() -> CoreError {
    CoreError::new("VAULT_BACKUP_REQUIRED", "请选择要继续恢复的备份文件")
}

fn has_sidecars(path: &Path) -> CoreResult<bool> {
    let mut found = false;
    for suffix in ["-wal", "-shm", "-journal"] {
        let mut name = path.as_os_str().to_os_string();
        name.push(suffix);
        if let Some(sidecar) = metadata(Path::new(&name))? {
            if !sidecar.is_file() {
                return Err(CoreError::new(
                    "DATABASE_UNAVAILABLE",
                    "数据库日志路径不是文件",
                ));
            }
            found = true;
        }
    }
    Ok(found)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::core::credentials::MemorySecretStore;
    use rusqlite::Connection;

    fn fixture() -> (tempfile::TempDir, Workspace, MemorySecretStore) {
        let root = tempfile::tempdir().unwrap();
        let workspace = Workspace {
            root: root.path().to_owned(),
        };
        (root, workspace, MemorySecretStore::new())
    }

    #[test]
    fn checks_every_database_sidecar_before_opening() {
        let (_root, workspace, _) = fixture();
        let path = workspace_database_path(&workspace.root);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path.with_extension("db-wal"), []).unwrap();
        fs::create_dir(path.with_extension("db-shm")).unwrap();
        assert_eq!(
            has_sidecars(&path).unwrap_err().code,
            "DATABASE_UNAVAILABLE"
        );
    }

    struct UnavailableStore;

    impl SecretStore for UnavailableStore {
        fn get(&self, _: &str) -> CoreResult<Option<String>> {
            Err(CoreError::new("CREDENTIAL_STORE_UNAVAILABLE", "test"))
        }

        fn set(&self, _: &str, _: &str) -> CoreResult<()> {
            panic!("unavailable store must stop initialization before writing")
        }

        fn remove(&self, _: &str) -> CoreResult<()> {
            Err(CoreError::new("CREDENTIAL_STORE_UNAVAILABLE", "test"))
        }
    }

    #[test]
    fn unavailable_keyring_and_interrupted_backup_recovery_never_create_a_blank_database() {
        let (_root, workspace, store) = fixture();
        let path = workspace_database_path(&workspace.root);
        let error = workspace
            .unlock(&UnavailableStore, Unlock::Retry)
            .err()
            .unwrap();
        assert_eq!(error.code, "CREDENTIAL_STORE_UNAVAILABLE");
        assert!(
            workspace
                .unlock(&UnavailableStore, Unlock::Initialize)
                .is_err()
        );
        let backup = workspace.root.join("broken.islune-backup");
        fs::write(&backup, b"invalid archive").unwrap();
        let id = Uuid::new_v4().to_string();
        let root = encryption::random_key();
        let key = VaultKey::new(id.clone(), root.clone()).unwrap();
        assert!(
            workspace
                .unlock(
                    &store,
                    Unlock::Recovery {
                        key,
                        backup: Some(&backup)
                    }
                )
                .is_err()
        );
        assert!(!workspace.binding_path().exists());
        workspace
            .save_binding(&id, Some(Pending::RecoverBackup))
            .unwrap();
        assert!(workspace.unlock(&store, Unlock::Retry).is_err());
        let key = VaultKey::new(id, root).unwrap();
        assert_eq!(
            workspace
                .unlock(&store, Unlock::Recovery { key, backup: None })
                .err()
                .unwrap()
                .code,
            "VAULT_BACKUP_REQUIRED"
        );
        assert!(!path.exists());
    }

    #[test]
    fn a_bound_workspace_cannot_be_created_again_when_its_key_or_database_is_missing() {
        let (_root, workspace, store) = fixture();
        let path = workspace_database_path(&workspace.root);
        assert!(workspace.unlock(&store, Unlock::Retry).is_err());
        assert!(!path.exists());
        let db = workspace.unlock(&store, Unlock::Initialize).unwrap();
        let key = db.vault.as_ref().unwrap().clone();
        let sentinel = b"unique live WAL test sentinel";
        db.lock()
            .unwrap()
            .execute(
                "INSERT INTO core_settings(scope,owner_id,key,value,updated_at) VALUES ('app','','sentinel',?1,'now')",
                [std::str::from_utf8(sentinel).unwrap()],
            )
            .unwrap();
        let wal = fs::read(path.with_extension("db-wal")).unwrap();
        assert!(!wal.windows(sentinel.len()).any(|window| window == sentinel));
        assert!(
            Connection::open_with_flags(&path, OpenFlags::SQLITE_OPEN_READ_ONLY)
                .unwrap()
                .query_row("SELECT count(*) FROM core_settings", [], |row| row
                    .get::<_, i64>(0))
                .is_err()
        );
        drop(db);
        let credential = format!("vault-key:{}", key.id);
        store.0.lock().unwrap().remove(&credential);
        assert_eq!(
            workspace.unlock(&store, Unlock::Retry).err().unwrap().code,
            "VAULT_KEY_REQUIRED"
        );
        assert!(workspace.unlock(&store, Unlock::Initialize).is_err());
        assert!(!cipher::is_plaintext(&path).unwrap());
        let wrong = VaultKey::new(key.id.clone(), encryption::random_key()).unwrap();
        assert!(
            workspace
                .unlock(
                    &store,
                    Unlock::Recovery {
                        key: wrong,
                        backup: None
                    }
                )
                .is_err()
        );
        assert!(store.get(&credential).unwrap().is_none());
        let recovery = VaultKey::new(key.id.clone(), key.root.clone()).unwrap();
        assert!(
            workspace
                .unlock(
                    &store,
                    Unlock::Recovery {
                        key: recovery,
                        backup: None
                    }
                )
                .is_ok()
        );
        fs::remove_file(&path).unwrap();
        assert_eq!(
            workspace.unlock(&store, Unlock::Retry).err().unwrap().code,
            "VAULT_DATABASE_MISSING"
        );
        assert!(!path.exists());
    }

    #[test]
    fn refuses_to_initialize_or_convert_an_existing_unbound_database() {
        let (_root, workspace, store) = fixture();
        let path = workspace_database_path(&workspace.root);
        let plain = Database::open(&path).unwrap();
        plain
            .set_setting("sentinel", serde_json::json!("preserve"))
            .unwrap();
        drop(plain);
        let original = fs::read(&path).unwrap();

        assert!(workspace.unlock(&store, Unlock::Retry).is_err());
        assert!(workspace.unlock(&store, Unlock::Initialize).is_err());
        let key = VaultKey::new(Uuid::new_v4().to_string(), encryption::random_key()).unwrap();
        assert!(
            workspace
                .unlock(&store, Unlock::Recovery { key, backup: None })
                .is_err()
        );
        assert_eq!(fs::read(&path).unwrap(), original);
        assert!(!workspace.binding_path().exists());
        assert!(store.0.lock().unwrap().is_empty());
    }

    #[cfg(windows)]
    #[test]
    #[ignore = "Requires a writable Windows Credential Manager for the current user"]
    fn windows_keyring_reopens_in_fresh_process() {
        use crate::core::credentials::SystemSecretStore;
        const FIXTURE: &str = "ISLUNE_TEST_KEYRING_WORKSPACE";
        if let Some(root) = std::env::var_os(FIXTURE) {
            let workspace = Workspace { root: root.into() };
            let db = workspace.unlock(&SystemSecretStore, Unlock::Retry).unwrap();
            assert_eq!(
                db.get_setting("test-keyring").unwrap(),
                serde_json::json!("reopened")
            );
            return;
        }
        struct Credential(String);
        impl Drop for Credential {
            fn drop(&mut self) {
                if let Ok(entry) = keyring::Entry::new("Islune", &self.0) {
                    let _ = entry.delete_credential();
                }
            }
        }
        let (_root, workspace, _) = fixture();
        let id = Uuid::new_v4().to_string();
        let _credential = Credential(format!("vault-key:{id}"));
        workspace.save_binding(&id, Some(Pending::Create)).unwrap();
        let db = workspace
            .unlock(&SystemSecretStore, Unlock::Initialize)
            .unwrap();
        db.set_setting("test-keyring", serde_json::json!("reopened"))
            .unwrap();
        drop(db);
        let status = std::process::Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "vault_boot::tests::windows_keyring_reopens_in_fresh_process",
                "--ignored",
            ])
            .env(FIXTURE, &workspace.root)
            .status()
            .unwrap();
        assert!(status.success());
    }
}
