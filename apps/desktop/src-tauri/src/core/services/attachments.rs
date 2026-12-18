use super::{
    super::{
        attachment_paths::note_attachment_path,
        attachment_staging::StagedAttachment,
        error::{CoreError, CoreResult},
    },
    CoreServices, database, unavailable,
};
use base64::{Engine, engine::general_purpose::STANDARD};
use rusqlite::{OptionalExtension, params};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io::Read,
    path::{Component, Path, PathBuf},
};

const MAX_IMPORT: u64 = 256 * 1024 * 1024;
const MAX_PREVIEW: u64 = 20 * 1024 * 1024;
const NOTES_PLUGIN: &str = "official.notes";

fn safe_stored_path(root: &Path, value: &str) -> CoreResult<PathBuf> {
    let relative = Path::new(value);
    if value.contains('\\')
        || value.contains(':')
        || relative
            .components()
            .any(|c| !matches!(c, Component::Normal(_)))
    {
        return Err(CoreError::new("INVALID_ATTACHMENT", "附件路径不安全"));
    }
    let path = root.join(relative);
    let real_root = root.canonicalize()?;
    let canonical = path.canonicalize()?;
    if !canonical.starts_with(real_root) || !canonical.is_file() {
        return Err(CoreError::new(
            "INVALID_ATTACHMENT",
            "附件文件不在应用存储目录内",
        ));
    }
    Ok(canonical)
}

fn media_type(bytes: &[u8]) -> &'static str {
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        "image/png"
    } else if bytes.starts_with(b"\xff\xd8\xff") {
        "image/jpeg"
    } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        "image/gif"
    } else if bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        "image/webp"
    } else if bytes.starts_with(b"%PDF-") {
        "application/pdf"
    } else {
        "application/octet-stream"
    }
}

// Only the main-window dashboard commands can construct the core owner.
enum Owner<'a> {
    Dashboard,
    Plugin(&'a str),
}

impl Owner<'_> {
    fn id(&self) -> &str {
        match self {
            Self::Dashboard => "core.dashboard",
            Self::Plugin(id) => id,
        }
    }

    fn authorize(&self, connection: &rusqlite::Connection) -> CoreResult<()> {
        if let Self::Plugin(id) = self {
            database::ensure_active(connection, id)?;
            database::require_permission(connection, id, "storage.own")?;
        }
        Ok(())
    }
}

impl CoreServices {
    pub fn import_dashboard_image(&self, bytes: &[u8]) -> CoreResult<Value> {
        if bytes.len() as u64 > MAX_PREVIEW || !media_type(bytes).starts_with("image/") {
            return Err(CoreError::new("INVALID_ATTACHMENT", "请选择有效的图片"));
        }
        self.import_reader(
            Owner::Dashboard,
            None,
            "主页图片",
            &mut std::io::Cursor::new(bytes),
        )
    }

    pub fn read_dashboard_image(&self, id: &str) -> CoreResult<Value> {
        self.read_owned_attachment(Owner::Dashboard, id)
    }

    pub(super) fn create_attachment(&self, plugin_id: &str, payload: &Value) -> CoreResult<Value> {
        let name = payload["name"].as_str().unwrap_or("attachment");
        let data_url = payload["dataUrl"]
            .as_str()
            .ok_or_else(|| CoreError::new("INVALID_ATTACHMENT", "缺少附件 data URL"))?;
        if !data_url.starts_with("data:") || data_url.len() > 28 * 1024 * 1024 {
            return Err(CoreError::new(
                "INVALID_ATTACHMENT",
                "附件 data URL 格式或大小无效",
            ));
        }
        let (header, encoded) = data_url
            .split_once(',')
            .ok_or_else(|| CoreError::new("INVALID_ATTACHMENT", "附件 data URL 格式无效"))?;
        if !header.ends_with(";base64") {
            return Err(CoreError::new(
                "INVALID_ATTACHMENT",
                "附件必须使用 base64 编码",
            ));
        }
        let bytes = STANDARD
            .decode(encoded)
            .map_err(|_| CoreError::new("INVALID_ATTACHMENT", "附件 base64 编码无效"))?;
        if bytes.len() as u64 > MAX_PREVIEW {
            return Err(CoreError::new(
                "ATTACHMENT_TOO_LARGE",
                "data URL 附件最多 20 MiB",
            ));
        }
        if let Some(note_id) = payload["noteId"]
            .as_str()
            .filter(|_| plugin_id == NOTES_PLUGIN)
        {
            self.import_note_attachment_bytes(note_id, name, &bytes)
        } else {
            self.import_attachment_bytes(plugin_id, name, &bytes)
        }
    }
    pub fn import_attachment(
        &self,
        plugin_id: &str,
        path: String,
        note_id: Option<&str>,
    ) -> CoreResult<Value> {
        let source = Path::new(&path);
        let metadata = fs::symlink_metadata(source)?;
        if !metadata.is_file() || metadata.file_type().is_symlink() {
            return Err(CoreError::new("INVALID_ATTACHMENT", "只能导入普通文件"));
        }
        if metadata.len() > MAX_IMPORT {
            return Err(CoreError::new(
                "ATTACHMENT_TOO_LARGE",
                "单个附件最多 256 MiB",
            ));
        }
        let name = source
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("attachment")
            .chars()
            .take(255)
            .collect::<String>();
        let mut input = File::open(source)?;
        self.import_reader(Owner::Plugin(plugin_id), note_id, &name, &mut input)
    }

    /// A plugin host can accept bounded bytes, never a caller-supplied native path.
    pub fn import_attachment_bytes(
        &self,
        plugin_id: &str,
        name: &str,
        bytes: &[u8],
    ) -> CoreResult<Value> {
        self.import_bytes(plugin_id, None, name, bytes)
    }

    pub fn import_note_attachment_bytes(
        &self,
        note_id: &str,
        name: &str,
        bytes: &[u8],
    ) -> CoreResult<Value> {
        self.import_bytes(NOTES_PLUGIN, Some(note_id), name, bytes)
    }

    fn import_bytes(
        &self,
        plugin_id: &str,
        note_id: Option<&str>,
        name: &str,
        bytes: &[u8],
    ) -> CoreResult<Value> {
        if bytes.len() as u64 > MAX_IMPORT {
            return Err(CoreError::new(
                "ATTACHMENT_TOO_LARGE",
                "单个附件最多 256 MiB",
            ));
        }
        self.import_reader(
            Owner::Plugin(plugin_id),
            note_id,
            name,
            &mut std::io::Cursor::new(bytes),
        )
    }

    fn import_reader(
        &self,
        owner: Owner<'_>,
        note_id: Option<&str>,
        name: &str,
        reader: &mut impl Read,
    ) -> CoreResult<Value> {
        let plugin_id = owner.id();
        if note_id.is_some_and(|id| plugin_id != NOTES_PLUGIN || id.is_empty() || id.len() > 256) {
            return Err(CoreError::new("INVALID_ARGUMENT", "笔记附件归属无效"));
        }
        {
            let connection = self.db.connection.lock().map_err(|_| unavailable())?;
            owner.authorize(&connection)?;
        }
        let mut temporary = StagedAttachment::new(&self.data_dir, &self.db)?;
        let mut hash = Sha256::new();
        let mut buffer = vec![0u8; 1024 * 1024];
        let mut prefix = Vec::new();
        let mut size = 0u64;
        loop {
            let count = reader.read(&mut buffer)?;
            if count == 0 {
                break;
            }
            size += count as u64;
            if size > MAX_IMPORT {
                return Err(CoreError::new(
                    "ATTACHMENT_TOO_LARGE",
                    "单个附件最多 256 MiB",
                ));
            }
            if prefix.len() < 32 {
                prefix.extend_from_slice(&buffer[..count.min(32 - prefix.len())]);
            }
            hash.update(&buffer[..count]);
            temporary.append(&buffer[..count])?;
        }
        let digest = hex::encode(hash.finalize());
        let mime = media_type(&prefix);
        let relative = if let Some(note_id) = note_id {
            let extension = match mime {
                "image/png" => "png",
                "image/jpeg" => "jpg",
                "image/gif" => "gif",
                "image/webp" => "webp",
                "application/pdf" => "pdf",
                _ => "bin",
            };
            note_attachment_path(note_id, &digest, extension)
        } else {
            format!("{}/{}", &digest[..2], digest)
        };
        // Final publication and its metadata share the same lock as orphan cleanup.
        let _publication = self.db.lock_attachments()?;
        {
            let connection = self.db.lock()?;
            owner.authorize(&connection)?;
        }
        temporary.publish(&self.data_dir, Path::new(&relative), size, &digest)?;
        let mut connection = self.db.connection.lock().map_err(|_| unavailable())?;
        let tx = connection.transaction()?;
        owner.authorize(&tx)?;
        let id = uuid::Uuid::new_v4().to_string();
        let time = chrono::Utc::now().to_rfc3339();
        let filename = if plugin_id == NOTES_PLUGIN {
            let policy = database::settings::plugin_value(&tx, NOTES_PLUGIN, "attachmentName")?;
            let prefix = match policy.as_str() {
                Some("date") => Some(chrono::Local::now().format("%Y-%m-%d").to_string()),
                Some("title") => note_id.map(|document| {
                    tx.query_row("SELECT title FROM notes_documents WHERE id=?1 AND deleted_at IS NULL", [document], |row| row.get::<_, String>(0)).optional()
                }).transpose()?.flatten(),
                _ => None,
            };
            attachment_display_name(name, prefix.as_deref())
        } else {
            name.to_owned()
        };
        tx.execute("INSERT INTO core_attachments(id,plugin_id,name,path,mime_type,size,sha256,created_at) VALUES(?1,?2,?3,?4,?5,?6,?7,?8)",params![id,plugin_id,filename,relative,mime,size as i64,digest,time])?;
        tx.commit()?;
        Ok(
            json!({"id":id,"name":filename,"mimeType":mime,"size":size,"sha256":digest,"createdAt":time}),
        )
    }

    pub fn read_attachment(&self, plugin_id: &str, id: &str) -> CoreResult<Value> {
        self.read_owned_attachment(Owner::Plugin(plugin_id), id)
    }

    fn read_owned_attachment(&self, owner: Owner<'_>, id: &str) -> CoreResult<Value> {
        let plugin_id = owner.id();
        let _publication = self.db.lock_attachments()?;
        let (name, path, mime, size, hash) = {
            let connection = self.db.connection.lock().map_err(|_| unavailable())?;
            owner.authorize(&connection)?;
            connection.query_row("SELECT name,path,mime_type,size,sha256 FROM core_attachments WHERE id=?1 AND plugin_id=?2 AND deleted_at IS NULL",params![id,plugin_id],|row|Ok((row.get::<_,String>(0)?,row.get::<_,String>(1)?,row.get::<_,Option<String>>(2)?,row.get::<_,i64>(3)?,row.get::<_,String>(4)?))).optional()?.ok_or_else(||CoreError::new("ATTACHMENT_NOT_FOUND", "附件不存在或没有访问权限"))?
        };
        if size < 0 || size as u64 > MAX_PREVIEW {
            return Err(CoreError::new(
                "ATTACHMENT_PREVIEW_TOO_LARGE",
                "超过 20 MiB 的附件不能以 data URL 读取",
            ));
        }
        let stored = safe_stored_path(&self.data_dir.join("attachments"), &path)?;
        let mut input = File::open(stored)?;
        let mut bytes = Vec::new();
        std::io::Read::by_ref(&mut input)
            .take(MAX_PREVIEW + 1)
            .read_to_end(&mut bytes)?;
        if bytes.len() as u64 > MAX_PREVIEW || hex::encode(Sha256::digest(&bytes)) != hash {
            return Err(CoreError::new("ATTACHMENT_INTEGRITY_ERROR", "附件校验失败"));
        }
        let detected = media_type(&bytes);
        let _ = mime;
        Ok(
            json!({"id":id,"name":name,"mimeType":detected,"size":bytes.len(),"dataUrl":format!("data:{detected};base64,{}",STANDARD.encode(bytes))}),
        )
    }

    pub(super) fn delete_attachment(&self, plugin_id: &str, id: &str) -> CoreResult<Value> {
        let _publication = self.db.lock_attachments()?;
        let connection = self.db.connection.lock().map_err(|_| unavailable())?;
        database::ensure_active(&connection, plugin_id)?;
        database::require_permission(&connection, plugin_id, "storage.own")?;
        let path: Option<String> = connection.query_row(
            "UPDATE core_attachments SET deleted_at=?3 WHERE id=?1 AND plugin_id=?2 AND deleted_at IS NULL RETURNING path",
            params![id,plugin_id,chrono::Utc::now().to_rfc3339()], |row| row.get(0),
        ).optional()?;
        let Some(path) = path else {
            return Err(CoreError::new(
                "ATTACHMENT_NOT_FOUND",
                "附件不存在或没有访问权限",
            ));
        };
        if let Err(error) =
            crate::core::sync::remove_deleted_attachment_file(&self.data_dir, &connection, &path)
        {
            log::warn!(
                "Deleted attachment file remains pending reclamation: {}",
                error.code
            );
        }
        Ok(json!({"deleted":true}))
    }
}

#[cfg(test)]
mod cleanup_race_tests {
    use super::*;
    use crate::core::database::Database;
    use std::{
        sync::{Arc, mpsc},
        thread,
        time::Duration,
    };

    struct PausedReader {
        bytes: Option<Vec<u8>>,
        reached_end: mpsc::Sender<()>,
        resume: mpsc::Receiver<()>,
    }
    impl Read for PausedReader {
        fn read(&mut self, buffer: &mut [u8]) -> std::io::Result<usize> {
            if let Some(bytes) = self.bytes.take() {
                buffer[..bytes.len()].copy_from_slice(&bytes);
                return Ok(bytes.len());
            }
            self.reached_end.send(()).unwrap();
            self.resume.recv().unwrap();
            Ok(0)
        }
    }

    #[test]
    fn attachment_cleanup_import_finalization_cannot_publish_without_metadata_lock() {
        let directory = tempfile::tempdir().unwrap();
        let db =
            Arc::new(Database::open(&directory.path().join("user_data/workspace.db")).unwrap());
        db.seed_official_plugins().unwrap();
        let services = CoreServices::new(directory.path().to_owned(), db.clone()).unwrap();
        let bytes = b"concurrent import";
        let hash = hex::encode(Sha256::digest(bytes));
        let destination = directory
            .path()
            .join("attachments")
            .join(&hash[..2])
            .join(&hash);
        let (ready_tx, ready_rx) = mpsc::channel();
        let (resume_tx, resume_rx) = mpsc::channel();
        let (done_tx, done_rx) = mpsc::channel();
        let worker = thread::spawn(move || {
            let mut reader = PausedReader {
                bytes: Some(bytes.to_vec()),
                reached_end: ready_tx,
                resume: resume_rx,
            };
            done_tx
                .send(services.import_reader(
                    Owner::Plugin("official.notes"),
                    None,
                    "file.txt",
                    &mut reader,
                ))
                .unwrap();
        });
        // The initial permissions check and all streaming have finished. This
        // specifically exercises publication, rather than blocking preflight.
        ready_rx.recv_timeout(Duration::from_secs(5)).unwrap();
        let connection = db.connection.lock().unwrap();
        resume_tx.send(()).unwrap();
        assert!(done_rx.recv_timeout(Duration::from_millis(100)).is_err());
        assert!(!destination.exists());
        drop(connection);
        let result = done_rx
            .recv_timeout(Duration::from_secs(5))
            .unwrap()
            .unwrap();
        worker.join().unwrap();
        assert_eq!(fs::read(destination).unwrap(), bytes);
        let stored: String = db
            .connection
            .lock()
            .unwrap()
            .query_row(
                "SELECT path FROM core_attachments WHERE id=?1",
                [result["id"].as_str().unwrap()],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(stored, format!("{}/{}", &hash[..2], hash));
    }
}

fn attachment_display_name(original: &str, prefix: Option<&str>) -> String {
    let Some(prefix) = prefix else { return original.to_owned() };
    let prefix = prefix.chars().map(|ch| if ch.is_control() || "<>:\"/\\|?*".contains(ch) { '_' } else { ch }).take(80).collect::<String>();
    let prefix = prefix.trim().trim_matches('.');
    if prefix.is_empty() {
        return original.to_owned();
    }
    let extension = original.rsplit_once('.').map(|(_, ext)| ext).filter(|ext| !ext.is_empty() && ext.len() <= 20);
    let stem = extension.and_then(|_| original.rsplit_once('.')).map_or(original, |(stem, _)| stem);
    let max_stem = 255usize.saturating_sub(prefix.chars().count() + 1 + extension.map_or(0, |ext| ext.len() + 1));
    let stem = stem.chars().take(max_stem).collect::<String>();
    match extension {
        Some(ext) => format!("{prefix}-{stem}.{ext}"),
        None => format!("{prefix}-{stem}"),
    }
}
