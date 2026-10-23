use super::{
    super::{
        database::Database,
        error::{CoreError, CoreResult},
    },
    encryption,
    types::BackupRecord,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io::{Read, Write},
    path::{Component, Path, PathBuf},
};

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
    pub attachments_path: PathBuf,
    pub vault_id: String,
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

pub(crate) fn create(
    db: &Database,
    data_dir: &Path,
    destination: &Path,
    vault_id: &str,
    key: &[u8; 32],
) -> CoreResult<BackupRecord> {
    if destination.exists() {
        return Err(CoreError::new(
            "BACKUP_EXISTS",
            "目标备份文件已存在，请选择其他名称",
        ));
    }
    let working = tempfile::tempdir()?;
    let snapshot = working.path().join("workspace.db");
    db.create_backup(&snapshot)?;
    let mut attachment_paths = Vec::new();
    collect_files(
        &data_dir.join("attachments"),
        data_dir,
        &mut attachment_paths,
    )?;
    attachment_paths.sort();
    let mut sources = vec![("workspace.db".to_owned(), snapshot)];
    for path in attachment_paths {
        let relative = path.to_string_lossy().replace('\\', "/");
        safe_relative(&relative)?;
        sources.push((relative, data_dir.join(path)));
    }
    let id = uuid::Uuid::new_v4().to_string();
    let created_at = chrono::Utc::now().to_rfc3339();
    let mut manifest = Manifest {
        format: 1,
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
        fs::create_dir_all(parent)?;
    }
    let mut temporary =
        tempfile::NamedTempFile::new_in(destination.parent().unwrap_or_else(|| Path::new(".")))?;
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
    temporary
        .persist_noclobber(destination)
        .map_err(|e| CoreError::from(e.error))?;
    Ok(BackupRecord {
        id,
        path: destination.to_string_lossy().into_owned(),
        created_at,
        size: fs::metadata(destination)?.len(),
        vault_id: vault_id.into(),
        remote_key: None,
    })
}

pub(crate) fn prepare_restore(source: &Path, key: &[u8; 32]) -> CoreResult<PreparedRestore> {
    let mut file = File::open(source)?;
    let mut magic = [0u8; 8];
    file.read_exact(&mut magic)?;
    if &magic != MAGIC {
        return Err(CoreError::new("INVALID_BACKUP", "所选文件不是星序备份文件"));
    }
    let mut length = [0; 4];
    file.read_exact(&mut length)?;
    let length = u32::from_le_bytes(length) as usize;
    if !(40..=MAX_MANIFEST + 40).contains(&length) {
        return Err(encryption::authentication_error());
    }
    let mut encrypted = vec![0; length];
    file.read_exact(&mut encrypted)?;
    let manifest: Manifest = serde_json::from_slice(&encryption::open(
        key,
        &encrypted,
        b"islune-backup-manifest-v1",
    )?)?;
    if manifest.format != 1
        || manifest.files.len() > 100_001
        || uuid::Uuid::parse_str(&manifest.vault_id).is_err()
    {
        return Err(encryption::authentication_error());
    }
    let directory = tempfile::tempdir()?;
    let mut paths = std::collections::HashSet::new();
    let mut total = 0u64;
    for entry in &manifest.files {
        let relative = safe_relative(&entry.path)?;
        if entry.path != "workspace.db" && !entry.path.starts_with("attachments/") {
            return Err(CoreError::new("INVALID_BACKUP", "备份包含未知文件类型"));
        }
        // Case-insensitive duplicates are unsafe when restoring a cross-platform backup to Windows.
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
        let output = directory.path().join(relative);
        if let Some(parent) = output.parent() {
            fs::create_dir_all(parent)?;
        }
        let mut destination = File::create(output)?;
        let mut remaining = entry.size;
        let mut index = 0u64;
        let mut hash = Sha256::new();
        while remaining > 0 {
            let mut length = [0; 4];
            file.read_exact(&mut length)?;
            let count = u32::from_le_bytes(length) as usize;
            let expected = remaining.min(CHUNK as u64) as usize;
            if count != expected + 40 {
                return Err(encryption::authentication_error());
            }
            let mut encrypted = vec![0; count];
            file.read_exact(&mut encrypted)?;
            let aad = format!(
                "{}:{}:{}:{}",
                manifest.vault_id, manifest.id, entry.path, index
            );
            let bytes = encryption::open(key, &encrypted, aad.as_bytes())?;
            destination.write_all(&bytes)?;
            hash.update(&bytes);
            remaining -= expected as u64;
            index += 1;
        }
        destination.sync_all()?;
        if hex::encode(hash.finalize()) != entry.sha256 {
            return Err(encryption::authentication_error());
        }
    }
    let mut trailing = [0];
    if file.read(&mut trailing)? != 0 {
        return Err(CoreError::new("INVALID_BACKUP", "备份尾部存在额外数据"));
    }
    let database_path = directory.path().join("workspace.db");
    if !database_path.is_file() {
        return Err(CoreError::new("INVALID_BACKUP", "备份缺少数据库文件"));
    }
    let connection = rusqlite::Connection::open_with_flags(
        &database_path,
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
    )?;
    let integrity: String = connection.query_row("PRAGMA integrity_check", [], |row| row.get(0))?;
    if integrity != "ok" {
        return Err(CoreError::new("INVALID_BACKUP", "备份数据库完整性检查失败"));
    }
    let core_tables: i64 = connection.query_row(
        "SELECT count(*) FROM sqlite_master WHERE type='table' AND name='core_meta'",
        [],
        |row| row.get(0),
    )?;
    if core_tables != 1 {
        return Err(CoreError::new(
            "INVALID_BACKUP",
            "备份数据库与星序格式不兼容",
        ));
    }
    drop(connection);
    Ok(PreparedRestore {
        database_path,
        attachments_path: directory.path().join("attachments"),
        vault_id: manifest.vault_id,
        _directory: directory,
    })
}

pub(crate) fn restore_attachments(prepared: &PreparedRestore, data_dir: &Path) -> CoreResult<()> {
    let mut paths = Vec::new();
    collect_files(
        &prepared.attachments_path,
        &prepared.attachments_path,
        &mut paths,
    )?;
    for path in paths {
        let source = prepared.attachments_path.join(&path);
        let destination = data_dir.join("attachments").join(path);
        if destination.exists() {
            if file_hash(&source)? != file_hash(&destination)? {
                return Err(CoreError::new(
                    "ATTACHMENT_CONFLICT",
                    "恢复附件与本地同名文件内容不同，恢复已停止",
                ));
            }
            continue;
        }
        if let Some(parent) = destination.parent() {
            fs::create_dir_all(parent)?;
        }
        let mut temporary = tempfile::NamedTempFile::new_in(destination.parent().unwrap())?;
        std::io::copy(&mut File::open(source)?, &mut temporary)?;
        temporary.as_file().sync_all()?;
        temporary
            .persist_noclobber(destination)
            .map_err(|e| CoreError::from(e.error))?;
    }
    Ok(())
}
