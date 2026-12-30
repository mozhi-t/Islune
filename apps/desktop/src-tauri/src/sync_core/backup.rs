mod operations;

use super::{
    super::{
        attachment_staging::StagedAttachment,
        database::{Database, cipher},
        error::{CoreError, CoreResult},
        vault::VaultKey,
    },
    encryption,
    types::BackupRecord,
};
use chrono::{DateTime, Utc};
use rusqlite::OpenFlags;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io::{self, Read, Seek, SeekFrom, Write},
    path::{Component, Path, PathBuf},
    sync::Arc,
};
use zeroize::Zeroizing;

const MAGIC: &[u8; 8] = b"ISLUNEB1";
const CHUNK: usize = 1024 * 1024;
const MAX_MANIFEST: usize = 16 * 1024 * 1024;

#[derive(Serialize, Deserialize)]
struct Entry {
    path: String,
    size: u64,
    sha256: String,
}

#[derive(Serialize, Deserialize)]
struct Manifest {
    format: u32,
    id: String,
    vault_id: String,
    created_at: String,
    files: Vec<Entry>,
}

pub(crate) struct PreparedRestore {
    _directory: tempfile::TempDir,
    pub database_path: PathBuf,
    vault_id: String,
    archive: File,
    entries: Vec<(Entry, u64)>,
    archive_id: String,
    key: Zeroizing<[u8; 32]>,
}

pub(crate) fn file_hash(path: &Path) -> CoreResult<String> {
    let mut file = File::open(path)?;
    let mut hash = Sha256::new();
    let mut bytes = vec![0; CHUNK];
    loop {
        let count = file.read(&mut bytes)?;
        if count == 0 {
            break;
        }
        hash.update(&bytes[..count]);
    }
    Ok(hex::encode(hash.finalize()))
}

fn safe_relative(value: &str) -> CoreResult<PathBuf> {
    let path = Path::new(value);
    if value.contains('\\')
        || value.contains(':')
        || value.is_empty()
        || value
            .split('/')
            .any(|part| part.is_empty() || part.ends_with(['.', ' ']))
        || path
            .components()
            .any(|c| !matches!(c, Component::Normal(_)))
    {
        return Err(CoreError::new(
            "UNSAFE_BACKUP_PATH",
            "备份包含不安全的文件路径",
        ));
    }
    Ok(path.to_path_buf())
}

fn collect_files(directory: &Path, root: &Path, files: &mut Vec<PathBuf>) -> CoreResult<()> {
    if !directory.exists() {
        return Ok(());
    }
    for entry in fs::read_dir(directory)? {
        let entry = entry?;
        let kind = entry.file_type()?;
        if kind.is_symlink() {
            return Err(CoreError::new(
                "UNSAFE_ATTACHMENT",
                "附件目录包含符号链接，请移除链接后重试备份",
            ));
        }
        if kind.is_dir() {
            collect_files(&entry.path(), root, files)?;
        } else if kind.is_file() {
            files.push(
                entry
                    .path()
                    .strip_prefix(root)
                    .map_err(|_| CoreError::new("INVALID_PATH", "附件路径不正确"))?
                    .to_path_buf(),
            );
            if files.len() > 100_000 {
                return Err(CoreError::new(
                    "TOO_MANY_ATTACHMENTS",
                    "单次备份最多支持十万个附件",
                ));
            }
        }
    }
    Ok(())
}

fn destination_error(error: io::Error) -> CoreError {
    if error.kind() == io::ErrorKind::PermissionDenied {
        log::error!("Opening the backup destination for writing failed: {error}");
        return CoreError::new("BACKUP_PERMISSION_DENIED", "应用无法写入所选备份目录");
    }
    error.into()
}

pub(super) enum Destination<'a> {
    File(&'a Path),
    Directory(&'a Path),
}

pub(crate) fn backup_file_name(id: uuid::Uuid, time: DateTime<Utc>) -> String {
    format!(
        "Islune-{}-{}.islune-backup",
        &id.simple().to_string()[..12],
        time.format("%Y%m%d-%H%M%SZ")
    )
}

pub(super) fn create(
    db: &Database,
    data_dir: &Path,
    destination: Destination<'_>,
) -> CoreResult<BackupRecord> {
    let vault = db
        .vault
        .as_deref()
        .ok_or_else(encryption::authentication_error)?;
    let vault_id = vault.id.as_str();
    let key = &vault.root;
    let id = uuid::Uuid::new_v4();
    let time = Utc::now();
    let owned_destination;
    let destination = match destination {
        Destination::File(path) => path,
        Destination::Directory(directory) => {
            owned_destination = directory.join(backup_file_name(id, time));
            &owned_destination
        }
    };
    if destination.exists() {
        return Err(CoreError::new(
            "BACKUP_EXISTS",
            "目标备份文件已存在，请选择其他名称",
        ));
    }
    let working = tempfile::tempdir()?;
    let snapshot = working.path().join("workspace.db");
    let mut attachment_paths = Vec::new();
    {
        let _publication = db.lock_attachments()?;
        db.create_backup(&snapshot)?;
        collect_files(
            &data_dir.join("attachments"),
            data_dir,
            &mut attachment_paths,
        )?;
    }
    attachment_paths.sort();
    let mut sources = vec![("workspace.db".to_owned(), snapshot)];
    for path in attachment_paths {
        let relative = path.to_string_lossy().replace('\\', "/");
        safe_relative(&relative)?;
        sources.push((relative, data_dir.join(path)));
    }
    let id = id.to_string();
    let created_at = time.to_rfc3339();
    let mut manifest = Manifest {
        format: 2,
        id: id.clone(),
        vault_id: vault_id.into(),
        created_at: created_at.clone(),
        files: Vec::new(),
    };
    for (relative, source) in &sources {
        manifest.files.push(Entry {
            path: relative.clone(),
            size: fs::metadata(source)?.len(),
            sha256: file_hash(source)?,
        });
    }
    let manifest_bytes = serde_json::to_vec(&manifest)?;
    if manifest_bytes.len() > MAX_MANIFEST {
        return Err(CoreError::new("BACKUP_TOO_LARGE", "备份清单过大"));
    }
    let encrypted_manifest = encryption::seal(key, &manifest_bytes, b"islune-backup-manifest-v1")?;
    if let Some(parent) = destination.parent() {
        fs::create_dir_all(parent).map_err(destination_error)?;
    }
    let mut temporary =
        tempfile::NamedTempFile::new_in(destination.parent().unwrap_or_else(|| Path::new(".")))
            .map_err(destination_error)?;
    temporary.write_all(MAGIC)?;
    temporary.write_all(&(encrypted_manifest.len() as u32).to_le_bytes())?;
    temporary.write_all(&encrypted_manifest)?;
    for ((_, source), entry) in sources.iter().zip(&manifest.files) {
        let mut file = File::open(source)?;
        let mut remaining = entry.size;
        let mut index = 0u64;
        let mut hash = Sha256::new();
        while remaining > 0 {
            let count = remaining.min(CHUNK as u64) as usize;
            let mut bytes = vec![0u8; count];
            file.read_exact(&mut bytes)?;
            hash.update(&bytes);
            let aad = format!("{}:{}:{}:{}", vault_id, id, entry.path, index);
            let encrypted = encryption::seal(key, &bytes, aad.as_bytes())?;
            temporary.write_all(&(encrypted.len() as u32).to_le_bytes())?;
            temporary.write_all(&encrypted)?;
            remaining -= count as u64;
            index += 1;
        }
        let mut extra = [0];
        if file.read(&mut extra)? != 0 || hex::encode(hash.finalize()) != entry.sha256 {
            return Err(CoreError::new(
                "ATTACHMENT_CHANGED",
                "备份期间附件发生变化，请重试",
            ));
        }
    }
    temporary.as_file().sync_all()?;
    cipher::publish(temporary, destination, false)?;
    Ok(BackupRecord {
        snapshot_kind: None,
        id,
        path: destination.to_string_lossy().into_owned(),
        created_at,
        size: fs::metadata(destination)?.len(),
        vault_id: vault_id.into(),
        remote_key: None,
    })
}

pub(crate) fn prepare_restore(source: &Path, vault: &VaultKey) -> CoreResult<PreparedRestore> {
    prepare_restore_with_key(source, &vault.root, Some(&vault.id), &|_, _| {}).map_err(|error| {
        if error.code == "BACKUP_KEY_REQUIRED" {
            encryption::authentication_error()
        } else {
            error
        }
    })
}

pub(super) fn prepare_restore_with_key(
    source: &Path,
    key: &[u8; 32],
    expected_vault: Option<&str>,
    report: &impl Fn(&'static str, u8),
) -> CoreResult<PreparedRestore> {
    report("正在读取备份", 5);
    let key_required = || CoreError::new("BACKUP_KEY_REQUIRED", "请输入用于加密此备份的根秘钥");
    let mut file = File::open(source)?;
    let archive_size = file.metadata()?.len();
    let mut magic = [0u8; 8];
    file.read_exact(&mut magic)?;
    if &magic != MAGIC {
        return Err(CoreError::new(
            "INVALID_BACKUP",
            "所选文件不是 Islune 备份文件",
        ));
    }
    let mut length = [0; 4];
    file.read_exact(&mut length)?;
    let length = u32::from_le_bytes(length) as usize;
    if !(40..=MAX_MANIFEST + 40).contains(&length) {
        return Err(encryption::authentication_error());
    }
    let mut encrypted = vec![0; length];
    file.read_exact(&mut encrypted)?;
    // Authenticate first, then inspect only the version. A future manifest
    // may no longer have any of the v2 fields used to restore files.
    #[derive(Deserialize)]
    struct ArchiveVersion {
        format: u64,
    }
    let plaintext = Zeroizing::new(
        encryption::open(key, &encrypted, b"islune-backup-manifest-v1")
            .map_err(|_| key_required())?,
    );
    let version: ArchiveVersion = serde_json::from_slice(&plaintext)?;
    if version.format != 2 {
        return Err(CoreError::new(
            "UNSUPPORTED_BACKUP_FORMAT",
            if version.format > 2 {
                format!(
                    "备份格式版本 {} 高于当前支持的版本 2，请升级客户端后再恢复",
                    version.format
                )
            } else {
                "此旧备份格式不受支持，请先使用支持它的客户端重新导出加密备份".into()
            },
        ));
    }
    let manifest: Manifest = serde_json::from_slice(&plaintext)?;
    drop(plaintext);
    if expected_vault.is_some_and(|id| id != manifest.vault_id) {
        return Err(key_required());
    }
    if manifest.files.len() > 100_001 || uuid::Uuid::parse_str(&manifest.id).is_err() {
        return Err(encryption::authentication_error());
    }

    let vault = VaultKey::new(manifest.vault_id.clone(), Zeroizing::new(*key))?;
    let directory = tempfile::tempdir()?;
    let database_path = directory.path().join("workspace.db");
    let mut entries = Vec::with_capacity(manifest.files.len());
    let mut paths = std::collections::HashSet::new();
    let mut total = 0u64;
    let mut checked = file.stream_position()?;
    report("正在验证备份数据", 8);
    for entry in manifest.files {
        safe_relative(&entry.path)?;
        let database = entry.path == "workspace.db";
        if !database && !entry.path.starts_with("attachments/") {
            return Err(CoreError::new("INVALID_BACKUP", "备份包含未知文件类型"));
        }
        if !paths.insert(entry.path.to_lowercase()) {
            return Err(CoreError::new("INVALID_BACKUP", "备份中存在重复文件路径"));
        }
        total = total.saturating_add(entry.size);
        if total > 80 * 1024 * 1024 * 1024 {
            return Err(CoreError::new(
                "BACKUP_TOO_LARGE",
                "解压后的备份超出大小限制",
            ));
        }
        let mut output = if database {
            Some(File::create_new(&database_path)?)
        } else {
            None
        };
        let offset = file.stream_position()?;
        let mut hash = Sha256::new();
        for index in 0..entry.size.div_ceil(CHUNK as u64) {
            let bytes = read_chunk(&mut file, key, &vault.id, &manifest.id, &entry, index)?;
            checked += bytes.len() as u64 + 44;
            report("正在验证备份数据", fraction(checked, archive_size, 8, 45));
            hash.update(&*bytes);
            if let Some(output) = &mut output {
                // The authenticated archive contains a SQLCipher snapshot.
                if index == 0 && bytes.starts_with(cipher::SQLITE_HEADER) {
                    return Err(CoreError::new("INVALID_BACKUP", "备份数据库未加密"));
                }
                output.write_all(&bytes)?;
            }
        }
        if hex::encode(hash.finalize()) != entry.sha256 {
            return Err(encryption::authentication_error());
        }
        entries.push((entry, offset));
    }
    if file.read(&mut [0])? != 0 {
        return Err(CoreError::new("INVALID_BACKUP", "备份尾部存在额外数据"));
    }
    if !paths.contains("workspace.db") {
        return Err(CoreError::new("INVALID_BACKUP", "备份缺少数据库文件"));
    }
    report("正在校验备份数据库", 55);
    let connection = cipher::open_keyed(&database_path, OpenFlags::SQLITE_OPEN_READ_ONLY, &vault)?;
    cipher::check_vault(&connection, &vault)?;
    cipher::validate_page_authentication(&connection)?;
    Database::validate_restore_source(&connection)?;
    Ok(PreparedRestore {
        database_path,
        vault_id: manifest.vault_id,
        archive: file,
        entries,
        archive_id: manifest.id,
        key: vault.root,
        _directory: directory,
    })
}

fn fraction(done: u64, total: u64, start: u8, span: u8) -> u8 {
    start + ((u128::from(done.min(total)) * u128::from(span)) / u128::from(total.max(1))) as u8
}

impl PreparedRestore {
    pub(super) fn stage_for_vault(
        &self,
        vault: &VaultKey,
        report: &impl Fn(&'static str, u8),
    ) -> CoreResult<Option<PathBuf>> {
        if self.vault_id == vault.id && self.key == vault.root {
            return Ok(None);
        }
        let original = VaultKey::new(self.vault_id.clone(), self.key.clone())?;
        let source = cipher::open_local(
            &self.database_path,
            OpenFlags::SQLITE_OPEN_READ_WRITE,
            &original,
            true,
        )?;
        let path = self._directory.path().join("local-vault.db");
        File::create_new(&path)?;
        report("正在为本地数据库准备备份数据", 58);
        cipher::export_to(&source, &path, Some(vault), |value| {
            report(
                "正在为本地数据库准备备份数据",
                fraction(value.into(), 100, 58, 10),
            )
        })?;
        let local = cipher::open_keyed(&path, OpenFlags::SQLITE_OPEN_READ_WRITE, vault)?;
        local.execute(
            "UPDATE core_meta SET value=?1 WHERE key='sync_vault_id'",
            [&vault.id],
        )?;
        cipher::check_vault(&local, vault)?;
        cipher::validate_encrypted(&local)?;
        Ok(Some(path))
    }
}

fn read_chunk(
    file: &mut File,
    key: &[u8; 32],
    vault: &str,
    archive: &str,
    entry: &Entry,
    index: u64,
) -> CoreResult<Zeroizing<Vec<u8>>> {
    let mut length = [0; 4];
    file.read_exact(&mut length)?;
    let count = u32::from_le_bytes(length) as usize;
    let expected = (entry.size - index * CHUNK as u64).min(CHUNK as u64) as usize;
    if count != expected + 40 {
        return Err(encryption::authentication_error());
    }
    let mut encrypted = vec![0; count];
    file.read_exact(&mut encrypted)?;
    let aad = format!("{vault}:{archive}:{}:{index}", entry.path);
    Ok(Zeroizing::new(encryption::open(
        key,
        &encrypted,
        aad.as_bytes(),
    )?))
}

// Caller holds the publication mutex through the final database swap.
pub(super) fn restore_attachments(
    prepared: &mut PreparedRestore,
    data_dir: &Path,
    db: &Database,
    report: &impl Fn(&'static str, u8),
) -> CoreResult<()> {
    let total = prepared
        .entries
        .iter()
        .filter(|(entry, _)| entry.path.starts_with("attachments/"))
        .map(|(entry, _)| entry.size)
        .sum();
    let mut written = 0;
    report("正在恢复附件", 82);
    for (entry, offset) in &prepared.entries {
        let Some(relative) = entry.path.strip_prefix("attachments/") else {
            continue;
        };
        let relative = safe_relative(relative)?;
        let mut staged = StagedAttachment::new(data_dir, db)?;
        prepared.archive.seek(SeekFrom::Start(*offset))?;
        for index in 0..entry.size.div_ceil(CHUNK as u64) {
            let bytes = read_chunk(
                &mut prepared.archive,
                &prepared.key,
                &prepared.vault_id,
                &prepared.archive_id,
                entry,
                index,
            )?;
            staged.append(&bytes)?;
            written += bytes.len() as u64;
            report("正在恢复附件", fraction(written, total, 82, 10));
        }
        staged.publish(data_dir, &relative, entry.size, &entry.sha256)?;
    }
    Ok(())
}

pub(crate) fn restore_new_workspace(
    data_dir: &Path,
    target: &Path,
    mut prepared: PreparedRestore,
    vault: Arc<VaultKey>,
) -> CoreResult<Database> {
    let stage = Database::open_staged(&prepared.database_path, Some(vault.clone()))?;
    stage.reset_restored_workspace()?;
    let _publication = stage.lock_attachments()?;
    restore_attachments(&mut prepared, data_dir, &stage, &|_, _| {})?;
    stage.create_backup(target)?;
    Database::open_keyed(target, vault)
}

#[cfg(test)]
#[test]
fn encrypted_backup_restores_into_new_and_existing_databases() {
    let directory = tempfile::tempdir().unwrap();
    let id = uuid::Uuid::new_v4().to_string();
    let key = Arc::new(VaultKey::new(id, encryption::random_key()).unwrap());
    let encrypted =
        Database::initialize_keyed(&directory.path().join("encrypted.db"), key.clone()).unwrap();
    encrypted.seed_test_packages().unwrap();
    let photos = "org.example.photos";
    let manifest = serde_json::json!({
        "id":photos, "name":"Photos", "version":"1.0.0","apiVersion":"1.x",
        "dbNamespace":"photos","entrypoints":{"wasm":"engine.wasm"},"permissions":["storage.own"]
    });
    let schema = serde_json::json!({"schemaVersion":1,"tables":[]});
    encrypted.register_plugin(&manifest, &schema).unwrap();
    encrypted
        .lock()
        .unwrap()
        .execute(
            "INSERT INTO core_plugin_data(plugin_id,name,sync) VALUES(?1,'Photos','enabled')",
            [photos],
        )
        .unwrap();
    let own = directory.path().join("plugin-data").join(photos);
    std::fs::create_dir_all(&own).unwrap();
    std::fs::write(own.join("private"), b"device-only").unwrap();
    encrypted
        .set_setting("sentinel", serde_json::json!("vault-round-trip"))
        .unwrap();
    let archive = directory.path().join("encrypted.islune-backup");
    create(&encrypted, directory.path(), Destination::File(&archive)).unwrap();

    let prepared = prepare_restore(&archive, &key).unwrap();
    assert!(!cipher::is_plaintext(&prepared.database_path).unwrap());
    let new_root = directory.path().join("restore");
    let target = new_root.join("workspace.db");
    let restored = restore_new_workspace(&new_root, &target, prepared, key.clone()).unwrap();
    assert!(
        !new_root
            .join("plugin-data")
            .join(photos)
            .join("private")
            .exists()
    );
    assert_eq!(
        restored.plugin_data_folders().unwrap(),
        serde_json::json!([])
    );
    assert!(crate::core::plugin_data::may_receive(&restored.lock().unwrap(), photos).unwrap());
    assert!(crate::core::database::ensure_active(&restored.lock().unwrap(), photos).is_err());
    restored.register_plugin(&manifest, &schema).unwrap();
    restored.remove_plugin(photos, false).unwrap();
    assert!(!crate::core::plugin_data::may_receive(&restored.lock().unwrap(), photos).unwrap());
    assert_eq!(
        restored.get_setting("sentinel").unwrap(),
        serde_json::json!("vault-round-trip")
    );

    encrypted
        .set_setting("sentinel", serde_json::json!("changed"))
        .unwrap();
    let prepared = prepare_restore(&archive, &key).unwrap();
    encrypted
        .restore_from_backup(&prepared.database_path)
        .unwrap();
    assert_eq!(
        encrypted.get_setting("sentinel").unwrap(),
        serde_json::json!("vault-round-trip")
    );
}

#[cfg(test)]
#[test]
fn rejects_plaintext_and_future_archives_before_interpreting_their_files() {
    let directory = tempfile::tempdir().unwrap();
    let key = VaultKey::new(uuid::Uuid::new_v4().to_string(), encryption::random_key()).unwrap();
    let manifest = Manifest {
        format: 1,
        id: uuid::Uuid::new_v4().to_string(),
        vault_id: key.id.clone(),
        created_at: chrono::Utc::now().to_rfc3339(),
        files: vec![],
    };
    for (manifest, hint) in [
        (serde_json::to_value(manifest).unwrap(), "重新导出"),
        (
            serde_json::json!({"format": 42, "layout": "unknown"}),
            "升级客户端",
        ),
    ] {
        let sealed = encryption::seal(
            &key.root,
            &serde_json::to_vec(&manifest).unwrap(),
            b"islune-backup-manifest-v1",
        )
        .unwrap();
        let archive = directory.path().join("unsupported.islune-backup");
        let mut file = File::create(&archive).unwrap();
        file.write_all(MAGIC).unwrap();
        file.write_all(&(sealed.len() as u32).to_le_bytes())
            .unwrap();
        file.write_all(&sealed).unwrap();
        drop(file);
        let error = prepare_restore(&archive, &key).err().unwrap();
        assert_eq!(error.code, "UNSUPPORTED_BACKUP_FORMAT");
        assert!(error.message.contains(hint));
    }
}
