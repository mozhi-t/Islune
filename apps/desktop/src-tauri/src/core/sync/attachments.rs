use super::{
    super::error::{CoreError, CoreResult},
    SyncConfig, SyncReport, SyncService,
    backup::file_hash,
    encryption,
    engine::SyncFailures,
    poisoned,
    provider::S3Provider,
    vault_prefix,
};
use crate::core::attachment_staging::StagedAttachment;
use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs::{self, File},
    io::Read,
    path::{Component, Path, PathBuf},
};

const CHUNK_SIZE: usize = 4 * 1024 * 1024;

#[derive(Clone, PartialEq, Serialize, Deserialize)]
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

#[derive(Clone, PartialEq, Serialize, Deserialize)]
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
        || value
            .split('/')
            .any(|part| part.is_empty() || part.ends_with(['.', ' ']))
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

fn collect(
    directory: &Path,
    root: &Path,
    files: &mut Vec<PathBuf>,
    failures: &mut SyncFailures,
) -> CoreResult<()> {
    if crate::storage::metadata(directory)?.is_none() {
        return Ok(());
    }
    for entry in fs::read_dir(directory)? {
        let entry = entry?;
        let kind = entry.file_type()?;
        if kind.is_symlink() {
            failures.remember(CoreError::new(
                "UNSAFE_ATTACHMENT_PATH",
                "附件目录不能包含符号链接",
            ));
            continue;
        }
        if kind.is_dir() {
            if let Err(error) = collect(&entry.path(), root, files, failures) {
                failures.remember(error);
            }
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

const MANIFEST_LIMIT: usize = 16 * 1024 * 1024;

type Catalog = BTreeMap<String, String>;

struct AttachmentPublisher<'a> {
    prefix: &'a str,
    catalog: String,
    objects: String,
}

fn valid_object(prefix: &str, object: &str) -> bool {
    object
        .strip_prefix(prefix)
        .and_then(|s| s.strip_suffix(".enc"))
        .is_some_and(|id| uuid::Uuid::parse_str(id).is_ok())
}

fn validate_manifest(prefix: &str, object: &str, manifest: &AttachmentManifest) -> CoreResult<()> {
    safe_path(&manifest.path)?;
    let id_matches = object
        .rsplit('/')
        .next()
        .and_then(|s| s.strip_suffix(".enc"))
        == Some(&manifest.id);
    let tombstone = manifest.format == 2;
    let expected_chunks = manifest.size.div_ceil(CHUNK_SIZE as u64) as usize;
    if !id_matches
        || !matches!(manifest.format, 1 | 2)
        || manifest.sha256.len() != 64
        || manifest.size > 80 * 1024 * 1024 * 1024u64
        || manifest.chunks.len() != if tombstone { 0 } else { expected_chunks }
        || (tombstone
            && (manifest.metadata.is_empty()
                || manifest
                    .metadata
                    .iter()
                    .any(|owner| owner.deleted_at.is_none())))
        || manifest
            .chunks
            .iter()
            .enumerate()
            .any(|(i, chunk)| chunk != &format!("{prefix}/chunks/{}/{i:08}.enc", manifest.id))
        || manifest.metadata.iter().any(|owner| {
            owner.path != manifest.path
                || owner.sha256 != manifest.sha256
                || owner.size != manifest.size as i64
                || owner.id.is_empty()
        })
    {
        return Err(encryption::authentication_error());
    }
    Ok(())
}

async fn read_manifest(
    provider: &S3Provider,
    prefix: &str,
    key: &[u8; 32],
    object: &str,
) -> CoreResult<AttachmentManifest> {
    let encrypted = provider.get(object, MANIFEST_LIMIT).await?;
    let mut manifest: AttachmentManifest =
        serde_json::from_slice(&encryption::open(key, &encrypted, object.as_bytes())?)?;
    validate_manifest(prefix, object, &manifest)?;
    for owner in &mut manifest.metadata {
        owner.plugin_id =
            crate::core::database::legacy_storage::resource_provider(&owner.plugin_id).to_owned();
    }
    Ok(manifest)
}

fn merge_metadata(tx: &rusqlite::Connection, metadata: &AttachmentMetadata) -> CoreResult<()> {
    let existing: Option<(String, String, String)> = tx
        .query_row(
            "SELECT path,sha256,plugin_id FROM core_attachments WHERE id=?1",
            [&metadata.id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()?;
    if existing.is_some_and(|(path, hash, plugin)| {
        path != metadata.path
            || hash != metadata.sha256
            || (plugin != metadata.plugin_id
                && crate::core::database::legacy_storage::resource_provider(&plugin)
                    != metadata.plugin_id)
    }) {
        return Err(encryption::authentication_error());
    }
    tx.execute("INSERT INTO core_attachments(id,plugin_id,name,path,mime_type,size,sha256,created_at,deleted_at) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9) ON CONFLICT(id) DO UPDATE SET deleted_at=COALESCE(core_attachments.deleted_at,excluded.deleted_at)", params![metadata.id,metadata.plugin_id,metadata.name,metadata.path,metadata.mime_type,metadata.size,metadata.sha256,metadata.created_at,metadata.deleted_at])?;
    Ok(())
}

fn store_manifest(
    tx: &rusqlite::Connection,
    object: &str,
    manifest: &AttachmentManifest,
) -> CoreResult<()> {
    tx.execute(
        "INSERT INTO core_sync_attachment_objects(object_key,path,manifest) VALUES(?1,?2,?3)
         ON CONFLICT(object_key) DO UPDATE SET manifest=excluded.manifest",
        params![object, manifest.path, serde_json::to_string(manifest)?],
    )?;
    Ok(())
}

fn record_tombstones(
    tx: &rusqlite::Connection,
    object: &str,
    manifest: &AttachmentManifest,
) -> CoreResult<()> {
    for owner in &manifest.metadata {
        if let Some(deleted) = &owner.deleted_at {
            merge_metadata(tx, owner)?;
            tx.execute(
                "INSERT OR IGNORE INTO core_sync_attachment_tombstones(object_key,id,deleted_at) VALUES(?1,?2,?3)",
                params![object,owner.id,deleted],
            )?;
        }
    }
    Ok(())
}

async fn write_encrypted<T: Serialize>(
    provider: &S3Provider,
    key: &[u8; 32],
    object: &str,
    value: &T,
) -> CoreResult<()> {
    let bytes = encryption::seal(key, &serde_json::to_vec(value)?, object.as_bytes())?;
    if bytes.len() > MANIFEST_LIMIT {
        return Err(CoreError::new(
            "OBJECT_TOO_LARGE",
            "附件目录或清单超出大小限制",
        ));
    }
    provider.put(object, bytes).await
}

fn decode_catalog(key: &[u8; 32], object: &str, bytes: &[u8]) -> CoreResult<Catalog> {
    Ok(serde_json::from_slice(&encryption::open(
        key,
        bytes,
        object.as_bytes(),
    )?)?)
}

impl SyncService {
    pub(super) async fn sync_attachments(
        &self,
        provider: &S3Provider,
        config: &SyncConfig,
        key: &[u8; 32],
        report: &mut SyncReport,
        failures: &mut SyncFailures,
    ) -> CoreResult<()> {
        let prefix = format!("{}/attachments", vault_prefix(config));
        if let Err(error) = self
            .download_attachments(provider, key, &prefix, report, failures)
            .await
        {
            failures.remember(error);
        }
        self.upload_attachments(provider, config, key, report, failures)
            .await
    }

    pub(super) async fn upload_attachments(
        &self,
        provider: &S3Provider,
        config: &SyncConfig,
        key: &[u8; 32],
        report: &mut SyncReport,
        failures: &mut SyncFailures,
    ) -> CoreResult<()> {
        let prefix = format!("{}/attachments", vault_prefix(config));
        let device = self.status()?.device_id;
        let publisher = AttachmentPublisher {
            prefix: &prefix,
            catalog: format!("{prefix}/catalogs/{device}.enc"),
            objects: format!("{prefix}/objects/{device}/"),
        };
        let mut catalog = None;
        let root = self.data_dir.join("attachments");
        let mut files = Vec::new();
        {
            let _publication = self.db.lock_attachments()?;
            if let Err(error) = collect(&root, &root, &mut files, failures) {
                failures.remember(error);
            }
        }
        let mut paths: BTreeSet<_> = files
            .into_iter()
            .map(|p| p.to_string_lossy().replace('\\', "/"))
            .collect();
        {
            let _publication = self.db.lock_attachments()?;
            let connection = self.db.connection.lock().map_err(|_| poisoned())?;
            let mut query = connection.prepare("SELECT DISTINCT path FROM core_attachments a WHERE a.deleted_at IS NOT NULL AND NOT EXISTS (SELECT 1 FROM core_attachments b WHERE b.path=a.path AND b.deleted_at IS NULL)")?;
            for path in query.query_map([], |row| row.get::<_, String>(0))? {
                let path = path?;
                if paths.contains(&path)
                    && let Err(error) =
                        super::remove_deleted_attachment_file(&self.data_dir, &connection, &path)
                {
                    failures.remember(error);
                }
                paths.insert(path);
            }
        }

        for path in paths {
            let (manifest, signature) = match self.prepare_attachment(&prefix, &path) {
                Ok(Some(candidate)) => candidate,
                Ok(None) => continue,
                Err(error) => {
                    failures.remember(error);
                    continue;
                }
            };
            if catalog.is_none() {
                catalog = Some(load_catalog(provider, key, &publisher.catalog).await?);
            }
            let result = self
                .publish_attachment(
                    provider,
                    key,
                    &publisher,
                    catalog.as_mut().expect("publisher catalog loaded"),
                    manifest,
                    &signature,
                )
                .await;
            match result {
                Ok(()) => report.attachments_uploaded += 1,
                Err(error) => {
                    failures.remember(error);
                    // The previous write may have committed before a failed response.
                    catalog = None;
                }
            }
        }
        let pending_cleanup: bool = self.db.connection.lock().map_err(|_| poisoned())?.query_row(
            "SELECT EXISTS(SELECT 1 FROM core_sync_attachment_gc WHERE remove_manifest=1 AND object_key>=?1 AND object_key<?2)",
            params![publisher.objects,format!("{}~", publisher.objects)], |row| row.get(0),
        )?;
        if pending_cleanup {
            let catalog = match catalog {
                Some(catalog) => catalog,
                None => load_catalog(provider, key, &publisher.catalog).await?,
            };
            self.collect_superseded_uploads(provider, &publisher.objects, &catalog, failures)
                .await?;
        }
        self.reclaim_deleted_attachments(provider, &prefix, failures)
            .await?;
        Ok(())
    }

    fn prepare_attachment(
        &self,
        prefix: &str,
        path: &str,
    ) -> CoreResult<Option<(AttachmentManifest, String)>> {
        let source = self.data_dir.join("attachments").join(safe_path(path)?);
        let (metadata, synced) = {
            let connection = self.db.connection.lock().map_err(|_| poisoned())?;
            let signature = connection
                .query_row(
                    "SELECT sha256 FROM core_sync_attachment_state WHERE path=?1",
                    [path],
                    |row| row.get::<_, String>(0),
                )
                .optional()?;
            (metadata_for(&connection, path)?, signature)
        };
        let deleted =
            !metadata.is_empty() && metadata.iter().all(|owner| owner.deleted_at.is_some());
        let (hash, size) = if deleted {
            (metadata[0].sha256.clone(), metadata[0].size as u64)
        } else if let Some(owner) = metadata.first() {
            (owner.sha256.clone(), owner.size as u64)
        } else {
            (file_hash(&source)?, fs::metadata(&source)?.len())
        };
        let signature = metadata_signature(&hash, &metadata)?;
        if synced.as_deref() == Some(&signature) {
            return Ok(None);
        }
        if size > 80 * 1024 * 1024 * 1024u64 {
            return Err(CoreError::new(
                "ATTACHMENT_TOO_LARGE",
                "单个附件超过 80 GB 限制",
            ));
        }
        let id = uuid::Uuid::new_v4().to_string();
        let chunks = if deleted {
            Vec::new()
        } else {
            (0..size.div_ceil(CHUNK_SIZE as u64))
                .map(|index| format!("{prefix}/chunks/{id}/{index:08}.enc"))
                .collect()
        };
        let manifest = AttachmentManifest {
            format: if deleted { 2 } else { 1 },
            id,
            path: path.into(),
            sha256: hash,
            size,
            chunks,
            metadata,
        };
        Ok(Some((manifest, signature)))
    }

    async fn publish_attachment(
        &self,
        provider: &S3Provider,
        key: &[u8; 32],
        publisher: &AttachmentPublisher<'_>,
        catalog: &mut Catalog,
        manifest: AttachmentManifest,
        signature: &str,
    ) -> CoreResult<()> {
        let path = &manifest.path;
        let object = format!("{}{}.enc", publisher.objects, manifest.id);
        validate_manifest(publisher.prefix, &object, &manifest)?;
        let previous = if let Some(prior) = catalog.get(path) {
            if !valid_object(&publisher.objects, prior) {
                return Err(encryption::authentication_error());
            }
            let old = read_manifest(provider, publisher.prefix, key, prior).await?;
            if old.path != *path
                || old.sha256 != manifest.sha256
                || old.metadata.iter().any(|owner| {
                    !manifest.metadata.iter().any(|new| {
                        new.id == owner.id
                            && (owner.deleted_at.is_none() || new.deleted_at.is_some())
                    })
                })
            {
                return Err(CoreError::new(
                    "ATTACHMENT_CONFLICT",
                    "附件的新清单缺少已有内容或所有者",
                ));
            }
            Some((prior.clone(), old.chunks))
        } else {
            None
        };
        // The candidate is recorded before writing chunks. The published catalog decides
        // which of the old/new objects can be reclaimed after a crash.
        {
            let connection = self.db.connection.lock().map_err(|_| poisoned())?;
            for (entry, chunks) in std::iter::once((&object, &manifest.chunks))
                .chain(previous.iter().map(|(entry, chunks)| (entry, chunks)))
            {
                connection.execute("INSERT OR REPLACE INTO core_sync_attachment_gc(object_key,chunks,remove_manifest) VALUES(?1,?2,1)", params![entry,serde_json::to_string(chunks)?])?;
            }
        }
        if manifest.format == 1 {
            let source = self.data_dir.join("attachments").join(safe_path(path)?);
            self.upload_chunks(provider, key, &source, &manifest)
                .await?;
        }
        write_encrypted(provider, key, &object, &manifest).await?;
        if read_manifest(provider, publisher.prefix, key, &object).await? != manifest {
            return Err(encryption::authentication_error());
        }
        let mut next = catalog.clone();
        next.insert(path.to_owned(), object.clone());
        write_encrypted(provider, key, &publisher.catalog, &next).await?;
        let stored = provider.get(&publisher.catalog, MANIFEST_LIMIT).await?;
        if decode_catalog(key, &publisher.catalog, &stored)? != next {
            return Err(encryption::authentication_error());
        }
        *catalog = next;
        let mut connection = self.db.connection.lock().map_err(|_| poisoned())?;
        let tx = connection.transaction()?;
        store_manifest(&tx, &object, &manifest)?;
        record_tombstones(&tx, &object, &manifest)?;
        tx.execute("INSERT INTO core_sync_attachment_state(path,sha256,remote_manifest) VALUES(?1,?2,?3) ON CONFLICT(path) DO UPDATE SET sha256=excluded.sha256,remote_manifest=excluded.remote_manifest", params![path,signature,object])?;
        tx.commit()?;
        Ok(())
    }

    async fn upload_chunks(
        &self,
        provider: &S3Provider,
        key: &[u8; 32],
        source: &Path,
        manifest: &AttachmentManifest,
    ) -> CoreResult<()> {
        use std::io::ErrorKind;
        let mut input = File::open(source)?;
        let mut hash = Sha256::new();
        let mut remaining = manifest.size;
        for object in &manifest.chunks {
            let mut bytes = vec![0; remaining.min(CHUNK_SIZE as u64) as usize];
            if let Err(error) = input.read_exact(&mut bytes) {
                if error.kind() == ErrorKind::UnexpectedEof {
                    return Err(changed_attachment());
                }
                return Err(error.into());
            }
            hash.update(&bytes);
            remaining -= bytes.len() as u64;
            provider
                .put(object, encryption::seal(key, &bytes, object.as_bytes())?)
                .await?;
        }
        if input.read(&mut [0])? != 0 || hex::encode(hash.finalize()) != manifest.sha256 {
            return Err(changed_attachment());
        }
        Ok(())
    }

    pub(super) async fn download_attachments(
        &self,
        provider: &S3Provider,
        key: &[u8; 32],
        prefix: &str,
        report: &mut SyncReport,
        failures: &mut SyncFailures,
    ) -> CoreResult<()> {
        let catalogs_prefix = format!("{prefix}/catalogs/");
        let legacy_prefix = format!("{prefix}/manifests/");
        let legacy_marker = format!("sync_attachment_legacy:{prefix}");
        let legacy_imported = self
            .db
            .connection
            .lock()
            .map_err(|_| poisoned())?
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM core_meta WHERE key=?1)",
                [&legacy_marker],
                |row| row.get::<_, bool>(0),
            )?;
        let mut batches = Vec::new();
        if !legacy_imported {
            match provider.list(&legacy_prefix).await {
                Ok(objects) => {
                    let mut connection = self.db.connection.lock().map_err(|_| poisoned())?;
                    let tx = connection.transaction()?;
                    for object in objects
                        .into_iter()
                        .filter(|object| valid_object(&legacy_prefix, object))
                    {
                        tx.execute("INSERT OR IGNORE INTO core_sync_attachment_legacy(object_key) VALUES(?1)", [&object])?;
                    }
                    tx.execute(
                        "INSERT INTO core_meta(key,value) VALUES(?1,'1')",
                        [&legacy_marker],
                    )?;
                    tx.execute("DELETE FROM core_sync_attachment_receipts", [])?;
                    tx.commit()?;
                }
                Err(error) => failures.remember(error),
            }
        }
        {
            let connection = self.db.connection.lock().map_err(|_| poisoned())?;
            let mut query = connection.prepare(
                "SELECT object_key FROM core_sync_attachment_legacy ORDER BY object_key",
            )?;
            let entries = query
                .query_map([], |row| Ok((row.get::<_, String>(0)?, None)))?
                .collect::<Result<Vec<_>, _>>()?;
            batches.push((None, entries));
        }
        match provider.list(&catalogs_prefix).await {
            Ok(catalogs) => {
                for object in catalogs {
                    if !valid_object(&catalogs_prefix, &object) {
                        continue;
                    }
                    let previous = self
                        .db
                        .connection
                        .lock()
                        .map_err(|_| poisoned())?
                        .query_row(
                            "SELECT etag FROM core_sync_attachment_catalogs WHERE object_key=?1",
                            [&object],
                            |row| row.get::<_, String>(0),
                        )
                        .optional()?;
                    let result = async {
                        let Some((etag, bytes)) = provider
                            .get_if_changed(&object, previous, MANIFEST_LIMIT)
                            .await?
                        else {
                            return Ok(None);
                        };
                        let catalog = decode_catalog(key, &object, &bytes)?;
                        let device = object
                            .strip_prefix(&catalogs_prefix)
                            .unwrap()
                            .strip_suffix(".enc")
                            .unwrap();
                        let publisher = format!("{prefix}/objects/{device}/");
                        let mut entries = Vec::with_capacity(catalog.len());
                        for (path, manifest) in catalog {
                            if !valid_object(&publisher, &manifest) {
                                return Err(encryption::authentication_error());
                            }
                            entries.push((manifest, Some(path)));
                        }
                        Ok(Some(((object, etag, publisher), entries)))
                    }
                    .await;
                    match result {
                        Ok(Some((catalog, entries))) => batches.push((Some(catalog), entries)),
                        Ok(None) => {}
                        Err(error) => failures.remember(error),
                    }
                }
            }
            Err(error) => failures.remember(error),
        }

        // Collect and apply authenticated tombstones from every changed catalog before
        // requesting chunks. A fresh device can then skip bytes already reclaimed.
        let mut prepared = Vec::new();
        for (catalog, entries) in batches {
            let mut complete = true;
            let mut pending = Vec::new();
            let mut current = BTreeSet::new();
            for (object, path) in entries {
                current.insert(object.clone());
                let received = self.db.connection.lock().map_err(|_| poisoned())?.query_row(
                    "SELECT EXISTS(SELECT 1 FROM core_sync_attachment_objects WHERE object_key=?1)", [&object], |row| row.get::<_, bool>(0),
                )?;
                if received {
                    continue;
                }
                let result = async {
                    let manifest = read_manifest(provider, prefix, key, &object).await?;
                    if path
                        .as_ref()
                        .is_some_and(|expected| expected != &manifest.path)
                    {
                        return Err(encryption::authentication_error());
                    }
                    let mut connection = self.db.connection.lock().map_err(|_| poisoned())?;
                    let tx = connection.transaction()?;
                    record_tombstones(&tx, &object, &manifest)?;
                    tx.commit()?;
                    Ok(manifest)
                }
                .await;
                match result {
                    Ok(manifest) => pending.push((object, manifest)),
                    Err(error) => {
                        complete = false;
                        failures.remember(error);
                    }
                }
            }
            prepared.push((catalog, complete, pending, current));
        }
        for (catalog, mut complete, pending, current) in prepared {
            for (object, manifest) in pending {
                match self
                    .receive_attachment(provider, key, &object, &manifest)
                    .await
                {
                    Ok(downloaded) => report.attachments_downloaded += usize::from(downloaded),
                    Err(error) => {
                        complete = false;
                        failures.remember(error);
                    }
                }
            }
            if !complete {
                continue;
            }
            if let Some((object, etag, publisher)) = catalog {
                let mut connection = self.db.connection.lock().map_err(|_| poisoned())?;
                let tx = connection.transaction()?;
                let retired = {
                    let mut query = tx.prepare("SELECT object_key FROM core_sync_attachment_objects WHERE object_key>=?1 AND object_key<?2")?;
                    query
                        .query_map(params![publisher, format!("{publisher}~")], |row| {
                            row.get::<_, String>(0)
                        })?
                        .collect::<Result<Vec<_>, _>>()?
                };
                for object in retired {
                    if !current.contains(&object) {
                        tx.execute(
                            "DELETE FROM core_sync_attachment_objects WHERE object_key=?1",
                            [&object],
                        )?;
                        tx.execute(
                            "DELETE FROM core_sync_attachment_tombstones WHERE object_key=?1",
                            [&object],
                        )?;
                    }
                }
                tx.execute("INSERT OR REPLACE INTO core_sync_attachment_catalogs(object_key,etag) VALUES(?1,?2)",params![object,etag])?;
                tx.commit()?;
            }
        }
        Ok(())
    }

    async fn receive_attachment(
        &self,
        provider: &S3Provider,
        key: &[u8; 32],
        object: &str,
        manifest: &AttachmentManifest,
    ) -> CoreResult<bool> {
        let relative = safe_path(&manifest.path)?;
        let destination = self.data_dir.join("attachments").join(&relative);
        let variants = {
            let connection = self.db.connection.lock().map_err(|_| poisoned())?;
            metadata_for(&connection, &manifest.path)?
        };
        let needs_file = manifest.metadata.is_empty()
            || manifest.metadata.iter().any(|owner| {
                owner.deleted_at.is_none()
                    && !variants
                        .iter()
                        .any(|local| local.id == owner.id && local.deleted_at.is_some())
            });
        let mut staging = None;
        if needs_file {
            let exists = {
                let _publication = self.db.lock_attachments()?;
                let exists = destination.try_exists()?;
                if exists && file_hash(&destination)? != manifest.sha256 {
                    return Err(CoreError::new(
                        "ATTACHMENT_CONFLICT",
                        "发现同路径附件内容冲突，已保留本地文件",
                    ));
                }
                exists
            };
            if !exists {
                let mut temporary = StagedAttachment::new(&self.data_dir, &self.db)?;
                let mut size = 0u64;
                let mut hash = Sha256::new();
                for chunk in &manifest.chunks {
                    let encrypted = provider.get(chunk, CHUNK_SIZE + 40).await?;
                    let bytes = encryption::open(key, &encrypted, chunk.as_bytes())?;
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
                staging = Some(temporary);
            }
        }
        let _publication = self.db.lock_attachments()?;
        let mut connection = self.db.connection.lock().map_err(|_| poisoned())?;
        let tx = connection.transaction()?;
        for owner in &manifest.metadata {
            merge_metadata(&tx, owner)?;
        }
        let metadata = metadata_for(&tx, &manifest.path)?;
        let downloaded = match staging {
            Some(file)
                if metadata.is_empty()
                    || metadata.iter().any(|owner| owner.deleted_at.is_none()) =>
            {
                file.publish(&self.data_dir, &relative, manifest.size, &manifest.sha256)?
            }
            _ => false,
        };
        store_manifest(&tx, object, manifest)?;
        tx.execute(
            "DELETE FROM core_sync_attachment_legacy WHERE object_key=?1",
            [object],
        )?;
        // A partial incoming owner list must not acknowledge an unpublished local deletion.
        let signature = metadata_signature(&manifest.sha256, &metadata)?;
        if signature == metadata_signature(&manifest.sha256, &manifest.metadata)? {
            tx.execute("INSERT INTO core_sync_attachment_state(path,sha256,remote_manifest) VALUES(?1,?2,?3) ON CONFLICT(path) DO UPDATE SET sha256=excluded.sha256,remote_manifest=excluded.remote_manifest", params![manifest.path,signature,object])?;
        }
        tx.commit()?;
        Ok(downloaded)
    }

    async fn collect_superseded_uploads(
        &self,
        provider: &S3Provider,
        publisher: &str,
        catalog: &Catalog,
        failures: &mut SyncFailures,
    ) -> CoreResult<()> {
        let pending = {
            let connection = self.db.connection.lock().map_err(|_| poisoned())?;
            let mut query = connection.prepare("SELECT object_key,chunks FROM core_sync_attachment_gc WHERE remove_manifest=1 AND object_key>=?1 AND object_key<?2 ORDER BY object_key LIMIT 64")?;
            query
                .query_map(params![publisher, format!("{publisher}~")], |row| {
                    Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
                })?
                .collect::<Result<Vec<_>, _>>()?
        };
        let current: BTreeSet<_> = catalog.values().collect();
        for (object, chunks) in pending {
            let result = async {
                if !current.contains(&object) {
                    provider.delete(&object).await?;
                    for chunk in serde_json::from_str::<Vec<String>>(&chunks)? {
                        provider.delete(&chunk).await?;
                    }
                }
                self.db.connection.lock().map_err(|_| poisoned())?.execute(
                    "DELETE FROM core_sync_attachment_gc WHERE object_key=?1",
                    [&object],
                )?;
                Ok(())
            }
            .await;
            if let Err(error) = result {
                failures.remember(error);
            }
        }
        Ok(())
    }

    async fn reclaim_deleted_attachments(
        &self,
        provider: &S3Provider,
        prefix: &str,
        failures: &mut SyncFailures,
    ) -> CoreResult<()> {
        let candidates = {
            let connection = self.db.connection.lock().map_err(|_| poisoned())?;
            let mut query = connection.prepare(
                "SELECT o.object_key,o.manifest,g.chunks FROM core_sync_attachment_objects o
                 LEFT JOIN core_sync_attachment_gc g ON g.object_key=o.object_key AND g.remove_manifest=0
                 WHERE o.object_key>=?1 AND o.object_key<?2 AND (g.object_key IS NOT NULL OR (
                     EXISTS (SELECT 1 FROM core_attachments a WHERE a.path=o.path AND a.deleted_at IS NOT NULL)
                     AND json_extract(o.manifest,'$.format')=1 AND json_array_length(o.manifest,'$.metadata')>0
                     AND NOT EXISTS (SELECT 1 FROM json_each(o.manifest,'$.metadata') m
                       WHERE NOT EXISTS (SELECT 1 FROM core_sync_attachment_tombstones t WHERE t.id=json_extract(m.value,'$.id')))))
                 ORDER BY (g.object_key IS NULL),o.object_key LIMIT 64",
            )?;
            query
                .query_map(
                    params![format!("{prefix}/"), format!("{prefix}/~")],
                    |row| {
                        Ok((
                            row.get::<_, String>(0)?,
                            row.get::<_, String>(1)?,
                            row.get::<_, Option<String>>(2)?,
                        ))
                    },
                )?
                .collect::<Result<Vec<_>, _>>()?
        };
        for (object, encoded, queued) in candidates {
            let result = async {
                let mut manifest: AttachmentManifest = serde_json::from_str(&encoded)?;
                let chunks = if let Some(queued) = queued {
                    serde_json::from_str(&queued)?
                } else {
                    validate_manifest(prefix, &object, &manifest)?;
                    let mut connection = self.db.connection.lock().map_err(|_| poisoned())?;
                    let tx = connection.transaction()?;
                    for owner in &mut manifest.metadata {
                        owner.deleted_at = Some(tx.query_row(
                            "SELECT deleted_at FROM core_sync_attachment_tombstones WHERE id=?1 LIMIT 1", [&owner.id], |row| row.get(0),
                        )?);
                    }
                    manifest.format = 2;
                    let chunks = std::mem::take(&mut manifest.chunks);
                    tx.execute("INSERT OR IGNORE INTO core_sync_attachment_gc(object_key,chunks,remove_manifest) VALUES(?1,?2,0)", params![object,serde_json::to_string(&chunks)?])?;
                    store_manifest(&tx, &object, &manifest)?;
                    tx.commit()?;
                    chunks
                };
                // Manifests remain immutable. Every owner has a published tombstone,
                // so a new receiver skips these chunks after authenticating metadata.
                for chunk in chunks {
                    provider.delete(&chunk).await?;
                }
                let connection = self.db.connection.lock().map_err(|_| poisoned())?;
                connection.execute("DELETE FROM core_sync_attachment_gc WHERE object_key=?1 AND remove_manifest=0", [&object])?;
                Ok(())
            }.await;
            if let Err(error) = result {
                failures.remember(error);
            }
        }
        Ok(())
    }
}

async fn load_catalog(provider: &S3Provider, key: &[u8; 32], object: &str) -> CoreResult<Catalog> {
    match provider.get_optional(object, MANIFEST_LIMIT).await? {
        Some(bytes) => decode_catalog(key, object, &bytes),
        None => Ok(Catalog::new()),
    }
}

fn changed_attachment() -> CoreError {
    CoreError::new("ATTACHMENT_CHANGED", "附件在上传期间发生变化，请重试")
}
