use super::{
    super::error::{CoreError, CoreResult},
    SyncConfig, SyncService,
    backup::file_hash,
    encryption, poisoned,
    provider::S3Provider,
    vault_prefix,
};
use crate::core::attachment_staging::StagedAttachment;
use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io::Read,
    path::{Component, Path, PathBuf},
};

const CHUNK_SIZE: usize = 4 * 1024 * 1024;

#[derive(Serialize, Deserialize)]
struct AttachmentMetadata {
    id: String,
    plugin_id: String,
    name: String,
    path: String,
    mime_type: Option<String>,
    size: i64,
    sha256: String,
    created_at: String,
    deleted_at: Option<String>,
}

#[derive(Serialize, Deserialize)]
struct AttachmentManifest {
    format: u32,
    id: String,
    path: String,
    sha256: String,
    size: u64,
    chunks: Vec<String>,
    metadata: Vec<AttachmentMetadata>,
}

fn metadata_for(
    connection: &rusqlite::Connection,
    path: &str,
) -> CoreResult<Vec<AttachmentMetadata>> {
    let mut statement=connection.prepare("SELECT id,plugin_id,name,path,mime_type,size,sha256,created_at,deleted_at FROM core_attachments WHERE path=?1 ORDER BY id")?;
    Ok(statement
        .query_map([path], |row| {
            Ok(AttachmentMetadata {
                id: row.get(0)?,
                plugin_id: row.get(1)?,
                name: row.get(2)?,
                path: row.get(3)?,
                mime_type: row.get(4)?,
                size: row.get(5)?,
                sha256: row.get(6)?,
                created_at: row.get(7)?,
                deleted_at: row.get(8)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?)
}

fn metadata_signature(hash: &str, metadata: &[AttachmentMetadata]) -> CoreResult<String> {
    Ok(format!(
        "{hash}:{}",
        hex::encode(Sha256::digest(serde_json::to_vec(metadata)?))
    ))
}

fn safe_path(value: &str) -> CoreResult<PathBuf> {
    let path = Path::new(value);
    if value.is_empty()
        || value.contains('\\')
        || value.contains(':')
        || value.split('/').any(|part| part.is_empty() || part.ends_with(['.', ' ']))
        || path
            .components()
            .any(|c| !matches!(c, Component::Normal(_)))
    {
        return Err(CoreError::new(
            "UNSAFE_ATTACHMENT_PATH",
            "远端附件路径不安全",
        ));
    }
    Ok(path.to_path_buf())
}

fn collect(directory: &Path, root: &Path, files: &mut Vec<PathBuf>) -> CoreResult<()> {
    if !directory.exists() {
        return Ok(());
    }
    for entry in fs::read_dir(directory)? {
        let entry = entry?;
        let kind = entry.file_type()?;
        if kind.is_symlink() {
            return Err(CoreError::new(
                "UNSAFE_ATTACHMENT_PATH",
                "附件目录不能包含符号链接",
            ));
        }
        if kind.is_dir() {
            collect(&entry.path(), root, files)?;
        } else if kind.is_file() {
            files.push(
                entry
                    .path()
                    .strip_prefix(root)
                    .map_err(|_| CoreError::new("INVALID_PATH", "附件路径错误"))?
                    .to_path_buf(),
            );
        }
        if files.len() > 100_000 {
            return Err(CoreError::new(
                "TOO_MANY_ATTACHMENTS",
                "附件数量超过单轮同步限制",
            ));
        }
    }
    Ok(())
}

impl SyncService {
    pub(super) async fn upload_attachments(
        &self,
        provider: &S3Provider,
        config: &SyncConfig,
        key: &[u8; 32],
    ) -> CoreResult<usize> {
        let root = self.data_dir.join("attachments");
        let mut files = Vec::new();
        {
            let _publication = self.db.lock_attachments()?;
            collect(&root, &root, &mut files)?;
        }
        let mut count = 0;
        for relative in files {
            let path = relative.to_string_lossy().replace('\\', "/");
            safe_path(&path)?;
            let source = root.join(&relative);
            let sha256 = file_hash(&source)?;
            let synced_hash: Option<String> = self
                .db
                .connection
                .lock()
                .map_err(|_| poisoned())?
                .query_row(
                    "SELECT sha256 FROM core_sync_attachment_state WHERE path=?1",
                    [&path],
                    |row| row.get(0),
                )
                .optional()?;
            let metadata = {
                let connection = self.db.connection.lock().map_err(|_| poisoned())?;
                metadata_for(&connection, &path)?
            };
            let signature = metadata_signature(&sha256, &metadata)?;
            if synced_hash.as_deref() == Some(&signature) {
                continue;
            }
            let id = uuid::Uuid::new_v4().to_string();
            let prefix = format!("{}/attachments", vault_prefix(config));
            let mut manifest = AttachmentManifest {
                format: 1,
                id: id.clone(),
                path: path.clone(),
                sha256: sha256.clone(),
                size: fs::metadata(&source)?.len(),
                chunks: Vec::new(),
                metadata,
            };
            if manifest.size > 80 * 1024 * 1024 * 1024u64 {
                return Err(CoreError::new(
                    "ATTACHMENT_TOO_LARGE",
                    "单个附件超过 80 GB 限制",
                ));
            }
            let mut input = File::open(&source)?;
            let mut index = 0u32;
            let mut hash = Sha256::new();
            let mut actual_size = 0u64;
            loop {
                let mut bytes = vec![0; CHUNK_SIZE];
                let mut read = 0;
                while read < CHUNK_SIZE {
                    let count = input.read(&mut bytes[read..])?;
                    if count == 0 {
                        break;
                    }
                    read += count;
                }
                if read == 0 {
                    break;
                }
                bytes.truncate(read);
                hash.update(&bytes);
                actual_size += read as u64;
                let object = format!("{prefix}/chunks/{id}/{index:08}.enc");
                provider
                    .put(&object, encryption::seal(key, &bytes, object.as_bytes())?)
                    .await?;
                manifest.chunks.push(object);
                index += 1;
            }
            if actual_size != manifest.size || hex::encode(hash.finalize()) != sha256 {
                return Err(CoreError::new(
                    "ATTACHMENT_CHANGED",
                    "附件在上传期间发生变化，请重试",
                ));
            }
            let object = format!("{prefix}/manifests/{id}.enc");
            provider
                .put(
                    &object,
                    encryption::seal(key, &serde_json::to_vec(&manifest)?, object.as_bytes())?,
                )
                .await?;
            self.db.connection.lock().map_err(|_| poisoned())?.execute("INSERT INTO core_sync_attachment_state(path,sha256,remote_manifest) VALUES(?1,?2,?3) ON CONFLICT(path) DO UPDATE SET sha256=excluded.sha256,remote_manifest=excluded.remote_manifest", params![path,signature,object])?;
            count += 1;
        }
        Ok(count)
    }

    pub(super) async fn download_attachments(
        &self,
        provider: &S3Provider,
        config: &SyncConfig,
        key: &[u8; 32],
    ) -> CoreResult<usize> {
        let prefix = format!("{}/attachments", vault_prefix(config));
        let mut count = 0;
        for object in provider.list(&format!("{prefix}/manifests/")).await? {
            let received: bool = self.db.connection.lock().map_err(|_| poisoned())?
                .query_row("SELECT EXISTS(SELECT 1 FROM core_sync_attachment_receipts WHERE object_key=?1)", [&object], |row| row.get(0))?;
            if received {
                continue;
            }
            let encrypted = provider.get(&object, 16 * 1024 * 1024).await?;
            let manifest: AttachmentManifest =
                serde_json::from_slice(&encryption::open(key, &encrypted, object.as_bytes())?)?;
            if manifest.format != 1
                || uuid::Uuid::parse_str(&manifest.id).is_err()
                || manifest.chunks.len() > 20_480
                || manifest.sha256.len() != 64
                || manifest.size > 80 * 1024 * 1024 * 1024u64
            {
                return Err(encryption::authentication_error());
            }
            let relative = safe_path(&manifest.path)?;
            let destination = self.data_dir.join("attachments").join(&relative);
            let exists = {
                let _publication = self.db.lock_attachments()?;
                let exists = destination.try_exists()?;
                if exists && file_hash(&destination)? != manifest.sha256 {
                    return Err(CoreError::new(
                        "ATTACHMENT_CONFLICT",
                        "发现同路径附件内容冲突，已保留本地文件，请解决附件冲突后重试",
                    ));
                }
                exists
            };
            if !exists {
                let mut temporary = StagedAttachment::new(&self.data_dir, &self.db)?;
                let mut size = 0u64;
                let mut hash = Sha256::new();
                for (index, chunk_key) in manifest.chunks.iter().enumerate() {
                    let expected = format!("{prefix}/chunks/{}/{index:08}.enc", manifest.id);
                    if chunk_key != &expected {
                        return Err(encryption::authentication_error());
                    }
                    let encrypted = provider.get(chunk_key, CHUNK_SIZE + 40).await?;
                    let bytes = encryption::open(key, &encrypted, chunk_key.as_bytes())?;
                    size += bytes.len() as u64;
                    if size > manifest.size {
                        return Err(encryption::authentication_error());
                    }
                    temporary.append(&bytes)?;
                    hash.update(&bytes);
                }
                if size != manifest.size || hex::encode(hash.finalize()) != manifest.sha256 {
                    return Err(encryption::authentication_error());
                }
                let _publication = self.db.lock_attachments()?;
                count += usize::from(temporary.publish(&self.data_dir, &relative, manifest.size, &manifest.sha256)?);
            }
            {
                let mut connection = self.db.connection.lock().map_err(|_| poisoned())?;
                let tx = connection.transaction()?;
                for mut metadata in manifest.metadata {
                    if metadata.plugin_id == "official.ideas" {
                        metadata.plugin_id = "official.fragments".into();
                    }
                    if metadata.path != manifest.path
                        || metadata.sha256 != manifest.sha256
                        || metadata.size != manifest.size as i64
                    {
                        return Err(encryption::authentication_error());
                    }
                    let existing: Option<(String, String)> = tx
                        .query_row(
                            "SELECT path,sha256 FROM core_attachments WHERE id=?1",
                            [&metadata.id],
                            |row| Ok((row.get(0)?, row.get(1)?)),
                        )
                        .optional()?;
                    if existing.is_some_and(|(path, hash)| {
                        path != metadata.path || hash != metadata.sha256
                    }) {
                        return Err(encryption::authentication_error());
                    }
                    tx.execute("INSERT INTO core_attachments(id,plugin_id,name,path,mime_type,size,sha256,created_at,deleted_at) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9) ON CONFLICT(id) DO UPDATE SET deleted_at=COALESCE(core_attachments.deleted_at,excluded.deleted_at)", params![metadata.id,metadata.plugin_id,metadata.name,metadata.path,metadata.mime_type,metadata.size,metadata.sha256,metadata.created_at,metadata.deleted_at])?;
                }
                tx.execute("INSERT OR IGNORE INTO core_sync_attachment_receipts(object_key,received_at) VALUES(?1,?2)", params![object,chrono::Utc::now().to_rfc3339()])?;
                let signature =
                    metadata_signature(&manifest.sha256, &metadata_for(&tx, &manifest.path)?)?;
                tx.execute("INSERT INTO core_sync_attachment_state(path,sha256,remote_manifest) VALUES(?1,?2,?3) ON CONFLICT(path) DO UPDATE SET sha256=excluded.sha256,remote_manifest=excluded.remote_manifest", params![manifest.path,signature,object])?;
                tx.commit()?;
            }
        }
        Ok(count)
    }
}
