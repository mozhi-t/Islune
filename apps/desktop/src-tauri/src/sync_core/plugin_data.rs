//! Authenticated, per-plugin catalogs are independent of database snapshots
//! and attachment backups. Only explicit plugin deletions publish tombstones.
use super::{
    StorageProvider, SyncConfig, SyncCore, SyncReport, encryption, engine::SyncFailures,
    vault_prefix,
};
use crate::core::{
    database::Database,
    error::{CoreError, CoreResult},
    plugin_data::{
        self,
        files::{self, Entry, Staged},
    },
};
use cap_std::fs::Dir;
use rusqlite::{Connection, OptionalExtension, params};
mod catalog;
mod gc;
mod state;
use catalog::*;
use sha2::{Digest, Sha256};
use state::*;
use std::{
    collections::{BTreeMap, BTreeSet},
    io::Read,
};
use uuid::Uuid;

fn changed() -> CoreError {
    CoreError::new(
        "PLUGIN_DATA_CHANGED",
        "插件文件或授权已更改，下次同步将重新比对",
    )
}

fn conflict() -> CoreError {
    CoreError::new(
        "PLUGIN_DATA_CONFLICT",
        "插件中有同名文件在两端分别修改，已保留本地和云端版本",
    )
}

#[derive(Default)]
struct FileState {
    base: Option<String>,
    stamp: Option<String>,
    requested: bool,
    removed: bool,
}

struct Publication {
    path: String,
    stamp: Option<String>,
}

#[derive(Debug, PartialEq)]
enum Action {
    Keep,
    Accept,
    Send,
    Receive,
    Conflict,
}

impl FileState {
    fn plan(&self, local: &str, remote: Option<&str>, upload: bool, all: bool) -> Action {
        let base = self.base.as_deref();
        if remote == Some(local) {
            return if self.requested
                || self.removed
                || local != DELETED
                || (base.is_some() && base != remote)
            {
                Action::Accept
            } else {
                Action::Keep
            };
        }
        let receive = all || self.requested;
        if local == DELETED {
            if self.removed {
                return if !upload {
                    Action::Keep
                } else if remote == base {
                    Action::Send
                } else {
                    Action::Conflict
                };
            }
            return if receive && remote.is_some() {
                Action::Receive
            } else {
                Action::Keep
            };
        }
        if remote.is_none() || remote == base || (remote == Some(DELETED) && base.is_none()) {
            return if upload { Action::Send } else { Action::Keep };
        }
        if base == Some(local) {
            return if receive {
                Action::Receive
            } else {
                Action::Keep
            };
        }
        if receive || upload {
            Action::Conflict
        } else {
            Action::Keep
        }
    }
}

struct Folder<'a> {
    service: &'a SyncCore,
    provider: &'a dyn StorageProvider,
    key: &'a [u8; 32],
    id: &'a str,
    token: String,
    etag: Option<&'a str>,
    chunks: String,
    dir: Dir,
    upload: bool,
    all: bool,
}

fn scan(dir: &Dir, prefix: &str, paths: &mut BTreeSet<String>) -> CoreResult<()> {
    for item in files::entries(dir, prefix)? {
        if paths.len() >= files::MAX_ENTRIES {
            return Err(plugin_data::limit());
        }
        paths.insert(item.path.clone());
        if item.directory {
            let name = item
                .path
                .rsplit('/')
                .next()
                .ok_or_else(plugin_data::missing)?;
            let sub = files::directory(dir, name, false)?.ok_or_else(plugin_data::missing)?;
            scan(&sub, &item.path, paths)?;
        }
    }
    Ok(())
}

impl Folder<'_> {
    fn check(&self, db: &Connection) -> CoreResult<()> {
        let same: bool = db
            .prepare_cached(
                "SELECT EXISTS(SELECT 1 FROM core_plugin_data d
             LEFT JOIN core_plugins p ON p.id=d.plugin_id
             LEFT JOIN core_plugin_permissions a ON a.plugin_id=p.id AND a.permission='storage.own'
             WHERE d.plugin_id=?1 AND d.token=?2 AND d.sync NOT IN ('denied','paused')
             AND (?3=0 OR d.sync='enabled')
             AND ((p.installed=1 AND p.enabled=1 AND a.granted=1) OR
                  (?3=0 AND (p.id IS NULL OR (p.installed=0 AND EXISTS(
                    SELECT 1 FROM core_meta WHERE key='plugin.restore-only.'||p.id))))))",
            )?
            .query_row(params![self.id, self.token, self.upload], |r| r.get(0))?;
        if !same {
            return Err(changed());
        }
        Ok(())
    }

    fn object(&self, revision: Uuid, block: u64) -> String {
        format!("{}/{revision}/{block:08}.enc", self.chunks)
    }

    async fn send_file(&self, path: &str, version: &Version) -> CoreResult<()> {
        let Some(Entry::File(mut file)) = files::open(&self.dir, path)? else {
            return Err(changed());
        };
        let mut digest = Sha256::new();
        let mut remaining = version.size;
        for block in 0..version.size.div_ceil(CHUNK as u64) {
            self.check(&*self.service.db.lock()?)?;
            let mut bytes = vec![0; remaining.min(CHUNK as u64) as usize];
            file.read_exact(&mut bytes)?;
            digest.update(&bytes);
            remaining -= bytes.len() as u64;
            let object = self.object(version.revision, block);
            self.track_chunks(version.revision, block + 1)?;
            self.provider
                .put(
                    &object,
                    encryption::seal(self.key, &bytes, object.as_bytes())?,
                )
                .await?;
        }
        if file.read(&mut [0])? != 0 || hex::encode(digest.finalize()) != version.sha256 {
            return Err(changed());
        }
        Ok(())
    }

    async fn receive(
        &self,
        path: &str,
        version: &Version,
        before: Option<String>,
    ) -> CoreResult<()> {
        let mut staged = None;
        if version.kind == Kind::File {
            let mut file = Staged::new(&self.service.data_dir)?;
            let mut digest = Sha256::new();
            for block in 0..version.size.div_ceil(CHUNK as u64) {
                self.check(&*self.service.db.lock()?)?;
                let object = self.object(version.revision, block);
                let sealed = self.provider.get(&object, CHUNK + 40).await?;
                let bytes = encryption::open(self.key, &sealed, object.as_bytes())?;
                if bytes.len() as u64 != (version.size - file.size).min(CHUNK as u64) {
                    return Err(encryption::authentication_error());
                }
                file.append(&bytes)?;
                digest.update(&bytes);
            }
            if file.size != version.size || hex::encode(digest.finalize()) != version.sha256 {
                return Err(encryption::authentication_error());
            }
            staged = Some(file);
        }
        // Re-check both the grant and the destination after all network I/O.
        let db = self.service.db.lock()?;
        self.check(&db)?;
        if files::stamp(files::open(&self.dir, path)?.as_ref())? != before {
            return Err(changed());
        }
        match version.kind {
            Kind::File if before.as_deref() == Some(DIRECTORY) => {
                let file = staged.ok_or_else(changed)?;
                // Never recursively remove a directory containing a local-only child.
                files::remove(&self.dir, path).map_err(|_| conflict())?;
                if let Err(error) = file.publish(&self.dir, path) {
                    files::directory(&self.dir, path, true)?;
                    return Err(error);
                }
            }
            Kind::File => staged.ok_or_else(changed)?.publish(&self.dir, path)?,
            Kind::Directory if before.is_some() => {
                files::replace_file_with_directory(&self.service.data_dir, &self.dir, path)?;
            }
            Kind::Directory => {
                files::directory(&self.dir, path, true)?;
            }
            Kind::Deleted => files::remove(&self.dir, path)?,
        }
        let stamp = files::stamp(files::open(&self.dir, path)?.as_ref())?;
        acknowledge(&db, self.id, path, version, stamp.as_deref())
    }

    fn work(&self) -> CoreResult<BTreeMap<String, FileState>> {
        let mut states = {
            let db = self.service.db.lock()?;
            self.check(&db)?;
            db.prepare(
                "SELECT path,base,requested,removed,stamp FROM core_plugin_data_files
                WHERE plugin_id=?1 AND (?2 OR requested=1 OR removed=1 OR (?3 AND base IS NOT NULL))",
            )?
            .query_map(params![self.id, self.all, self.upload], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    FileState {
                        base: r.get(1)?,
                        requested: r.get(2)?,
                        removed: r.get(3)?,
                        stamp: r.get(4)?,
                    },
                ))
            })?
            .collect::<Result<BTreeMap<_, _>, _>>()?
        };
        if self.upload {
            let mut paths = BTreeSet::new();
            scan(&self.dir, "", &mut paths)?;
            for path in paths {
                states.entry(path).or_default();
            }
        }
        Ok(states)
    }

    async fn reconcile(
        &self,
        catalog: &mut Catalog,
        report: &mut SyncReport,
        failures: &mut SyncFailures,
    ) -> CoreResult<Vec<Publication>> {
        let mut changes = Vec::new();
        let mut work = self.work()?.into_iter().collect::<Vec<_>>();
        // When a directory is deleted all its children must leave first.
        work.sort_by_key(|(path, _)| {
            if catalog
                .files
                .get(path)
                .is_some_and(|v| v.kind == Kind::Deleted)
            {
                std::cmp::Reverse(path.len())
            } else {
                std::cmp::Reverse(0)
            }
        });
        for (path, state) in work {
            // A revoked permission invalidates the whole folder, not just one file.
            self.check(&*self.service.db.lock()?)?;
            let result: CoreResult<()> = async {
                let item = files::open(&self.dir, &path)?;
                let stamp = files::stamp(item.as_ref())?;
                let remote = catalog.files.get(&path);
                // An unchanged local identity and a matching last-synced digest
                // let large files skip all content reads on idle rounds.
                if !state.requested
                    && !state.removed
                    && stamp.is_some()
                    && stamp == state.stamp
                    && state.base.as_deref() == remote.map(Version::fingerprint)
                {
                    return Ok(());
                }
                let local = Version::from_local(item).await?;
                let action = state.plan(
                    local.fingerprint(),
                    remote.map(Version::fingerprint),
                    self.upload,
                    self.all,
                );
                match action {
                    Action::Keep => {}
                    Action::Accept => {
                        let db = self.service.db.lock()?;
                        self.check(&db)?;
                        acknowledge(
                            &db,
                            self.id,
                            &path,
                            remote.ok_or_else(changed)?,
                            stamp.as_deref(),
                        )?;
                    }
                    Action::Conflict => return Err(conflict()),
                    Action::Receive => {
                        let version = remote.ok_or_else(changed)?;
                        self.receive(&path, version, stamp).await?;
                        if version.kind == Kind::File {
                            report.plugin_files_downloaded += 1;
                        }
                    }
                    Action::Send => {
                        if local.kind == Kind::File {
                            self.send_file(&path, &local).await?;
                        }
                        if let Some(previous) = remote {
                            self.track_chunks(
                                previous.revision,
                                previous.size.div_ceil(CHUNK as u64),
                            )?;
                        }
                        catalog.files.insert(path.clone(), local);
                        changes.push(Publication { path, stamp });
                    }
                }
                Ok(())
            }
            .await;
            if let Err(e) = result {
                failures.remember(e);
            }
        }
        Ok(changes)
    }
}

struct Remote<'a> {
    service: &'a SyncCore,
    provider: &'a dyn StorageProvider,
    key: &'a [u8; 32],
    prefix: String,
    upload: bool,
}

impl Remote<'_> {
    async fn sync_folder(
        &self,
        name: &str,
        known: Option<&str>,
        present: bool,
        report: &mut SyncReport,
        failures: &mut SyncFailures,
    ) -> CoreResult<()> {
        let db = &self.service.db;
        let object = format!("{}/catalogs/{name}", self.prefix);
        let cached = if let Some(id) = known {
            let conn = db.lock()?;
            if !allowed(&conn, id)? {
                return Ok(());
            }
            conn.query_row(
                "SELECT etag FROM core_plugin_data WHERE plugin_id=?1",
                [id],
                |r| r.get::<_, Option<String>>(0),
            )?
        } else {
            None
        };
        let (mut catalog, etag) = if present {
            match self
                .provider
                .get_if_changed(&object, cached.clone(), CATALOG_LIMIT)
                .await?
            {
                Some((tag, bytes)) => {
                    let catalog: Catalog = serde_json::from_slice(&encryption::open(
                        self.key,
                        &bytes,
                        object.as_bytes(),
                    )?)?;
                    catalog.validate(name)?;
                    {
                        let conn = db.lock()?;
                        if !allowed(&conn, &catalog.plugin_id)? {
                            return Ok(());
                        }
                        files::folder(&self.service.data_dir, &catalog.plugin_id, true)?;
                    }
                    cache_catalog(db, &catalog, &tag, false)?;
                    (catalog, Some(tag))
                }
                None => {
                    let id = known.ok_or_else(changed)?;
                    let conn = db.lock()?;
                    let (display, policy, plugin_version, idle) = conn.query_row(
                        "SELECT name,preset,preset_version, download_all IS NOT 1 AND (?3=0 OR sync!='enabled')
                         AND NOT EXISTS(SELECT 1 FROM core_plugin_data_files WHERE plugin_id=?1 AND requested=1)
                         FROM core_plugin_data WHERE plugin_id=?1 AND etag=?2",
                        params![id, cached, self.upload],
                        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get::<_,bool>(3)?)),
                    )?;
                    if idle {
                        if allowed(&conn, id)? {
                            files::folder(&self.service.data_dir, id, true)?;
                        }
                        return Ok(());
                    }
                    let catalog = Catalog {
                        version: 1,
                        plugin_id: id.into(),
                        plugin_version,
                        name: display,
                        download_all: policy,
                        files: load_files(&conn, id)?,
                    };
                    catalog.validate(name)?;
                    (catalog, cached)
                }
            }
        } else {
            if cached.is_some() {
                return Err(changed());
            }
            let id = known.ok_or_else(changed)?;
            let info = preset(&*db.lock()?, id)?.ok_or_else(changed)?;
            (
                Catalog {
                    version: 1,
                    plugin_id: id.into(),
                    name: info.name,
                    plugin_version: info.version,
                    download_all: info.download_all,
                    files: BTreeMap::new(),
                },
                None,
            )
        };
        let id = catalog.plugin_id.clone();
        let (upload, mode, token, dir) = {
            let conn = db.lock()?;
            if !allowed(&conn, &id)? {
                return Ok(());
            }
            let (enabled, mode, token) = conn.query_row(
                "SELECT sync='enabled',download_all,token FROM core_plugin_data WHERE plugin_id=?1",
                [&id],
                |r| {
                    Ok((
                        r.get::<_, bool>(0)?,
                        r.get::<_, Option<bool>>(1)?,
                        r.get::<_, String>(2)?,
                    ))
                },
            )?;
            let dir = files::folder(&self.service.data_dir, &id, present)?
                .ok_or_else(plugin_data::missing)?;
            (enabled && self.upload, mode, token, dir)
        };
        if (present && mode.is_none()) || (!present && !upload) {
            return Ok(());
        }
        let folder = Folder {
            service: self.service,
            provider: self.provider,
            key: self.key,
            etag: etag.as_deref(),
            chunks: format!(
                "{}/chunks/{}",
                self.prefix,
                hex::encode(Sha256::digest(&id))
            ),
            id: &id,
            token,
            dir,
            upload,
            all: mode.unwrap_or(true),
        };
        let changes = folder.reconcile(&mut catalog, report, failures).await?;
        let preset_changed = upload
            && present
            && catalog.update_preset(preset(&*db.lock()?, &id)?.ok_or_else(changed)?)?;
        let published = if upload && (!changes.is_empty() || !present || preset_changed) {
            for item in &changes {
                if files::stamp(files::open(&folder.dir, &item.path)?.as_ref())? != item.stamp {
                    return Err(changed());
                }
            }
            folder.check(&*db.lock()?)?;
            catalog.validate(name)?;
            let bytes =
                encryption::seal(self.key, &serde_json::to_vec(&catalog)?, object.as_bytes())?;
            if bytes.len() > CATALOG_LIMIT {
                return Err(plugin_data::limit());
            }
            let next = self
                .provider
                .put_if_version(&object, etag.as_deref(), bytes)
                .await?
                .ok_or_else(|| {
                    CoreError::new(
                        "PLUGIN_DATA_CHANGED",
                        "其他设备刚刚更新了插件文件，下次同步将重新比对",
                    )
                })?;
            folder.check(&*db.lock()?)?;
            cache_catalog(db, &catalog, &next, true)?;
            let mut conn = db.lock()?;
            let tx = conn.transaction()?;
            for Publication { path, stamp } in &changes {
                let version = &catalog.files[path];
                acknowledge(&tx, &id, path, version, stamp.as_deref())?;
                if version.kind == Kind::File {
                    tx.execute(
                        "DELETE FROM core_plugin_data_gc WHERE plugin_id=?1 AND revision=?2",
                        params![id, version.revision.to_string()],
                    )?;
                    report.plugin_files_uploaded += 1;
                }
            }
            tx.commit()?;
            Some(next)
        } else {
            None
        };
        if upload && let Some(current) = published.as_deref().or(etag.as_deref()) {
            folder.reclaim(&catalog, current).await?;
        }
        Ok(())
    }
}

impl SyncCore {
    // A first-sync prompt can outlive the sync that discovered this folder.
    // Wait for the current round without holding any database or UI lock.
    #[cfg(not(target_os = "android"))]
    pub(crate) async fn download_plugin_folder(&self, id: &str) -> CoreResult<()> {
        let _guard = self.operation_gate.lock().await;
        let config = self.current_config()?;
        if !config.primary.available() {
            return Ok(());
        }
        let provider = self.primary_provider(&config).await?;
        let key = self.vault_key(&config.vault_id)?;
        let mut failures = SyncFailures::default();
        Remote {
            service: self,
            provider: provider.as_ref(),
            key: &key,
            prefix: format!("{}/plugin-data", vault_prefix(&config)),
            upload: false,
        }
        .sync_folder(
            &catalog_name(id),
            Some(id),
            true,
            &mut SyncReport::default(),
            &mut failures,
        )
        .await?;
        failures.into_result()
    }

    pub(super) async fn sync_plugin_data(
        &self,
        provider: &dyn StorageProvider,
        config: &SyncConfig,
        key: &[u8; 32],
        upload: bool,
        report: &mut SyncReport,
        failures: &mut SyncFailures,
    ) -> CoreResult<()> {
        let remote = Remote {
            service: self,
            provider,
            key,
            prefix: format!("{}/plugin-data", vault_prefix(config)),
            upload,
        };
        let prefix = format!("{}/catalogs/", remote.prefix);
        let mut known = self
            .db
            .lock()?
            .prepare("SELECT plugin_id FROM core_plugin_data WHERE remote=1 OR sync IN ('enabled','denied','paused')")?
            .query_map([], |r| r.get::<_, String>(0))?
            .map(|id| id.map(|id| (catalog_name(&id), id)))
            .collect::<Result<BTreeMap<_, _>, _>>()?;
        for object in provider.list(&prefix).await? {
            let Some(name) = object.strip_prefix(&prefix) else {
                continue;
            };
            if name.len() != 68
                || !name.ends_with(".enc")
                || !name.as_bytes()[..64].iter().all(u8::is_ascii_hexdigit)
            {
                failures.remember(encryption::authentication_error());
                continue;
            }
            if let Err(error) = remote
                .sync_folder(name, known.remove(name).as_deref(), true, report, failures)
                .await
            {
                failures.remember(error);
            }
        }
        if upload {
            for (name, id) in known {
                if let Err(error) = remote
                    .sync_folder(&name, Some(&id), false, report, failures)
                    .await
                {
                    failures.remember(error);
                }
            }
        }
        Ok(())
    }
}
