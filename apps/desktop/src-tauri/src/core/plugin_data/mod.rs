//! Plugin-owned files. Guest calls never carry an owner, an absolute path or
//! a consent decision. Only the main application can resolve a pending request.
mod decisions;
pub(crate) mod files;
pub(crate) use decisions::Decision;
#[cfg(test)]
mod tests;

use super::{
    database::{self, Database},
    error::{CoreError, CoreResult},
    plugin::permissions,
};
use base64::{Engine, engine::general_purpose::STANDARD};
use cap_std::fs::Dir;
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    io::{Read, Seek, SeekFrom},
    path::Path,
    sync::{Mutex, OnceLock},
    time::{Duration, Instant},
};
use uuid::Uuid;

const CHUNK: usize = 64 * 1024;

#[derive(Default)]
pub(crate) struct PluginData {
    changed: OnceLock<Box<dyn Fn() + Send + Sync>>,
    writes: Mutex<HashMap<String, WriteSession>>,
}

struct WriteSession {
    owner: String,
    path: String,
    touched: Instant,
    staged: files::Staged,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Listing {
    pub(crate) path: String,
    pub(crate) directory: bool,
    pub(crate) size: u64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct List {
    #[serde(default)]
    path: String,
    #[serde(default)]
    offset: usize,
    limit: Option<usize>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ReadChunk {
    path: String,
    #[serde(default)]
    offset: u64,
    length: Option<usize>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct WriteChunk {
    path: String,
    base64: String,
    write_id: Option<String>,
    #[serde(default)]
    more: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PathInput {
    path: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CancelWrite {
    write_id: String,
}

pub(crate) fn initialize(data: &Path) -> CoreResult<()> {
    files::clean_staging(data)
}

impl Database {
    // The existing installation journal retries this after a crash. Only a
    // committed uninstall with the user's purge flag can remove a local tree.
    pub(crate) fn finish_plugin_data_purge(&self, data: &Path, id: &str) -> CoreResult<()> {
        let connection = self.lock()?;
        let purge: bool = connection.query_row(
            "SELECT EXISTS(SELECT 1 FROM core_plugin_data d JOIN core_plugins p ON d.plugin_id=p.id
             WHERE d.plugin_id=?1 AND d.purge_pending=1 AND p.installed=0)",
            [id],
            |r| r.get(0),
        )?;
        if purge {
            if let Some(directory) = files::folder(data, id, false)? {
                directory.remove_open_dir_all()?;
            }
            connection.execute("DELETE FROM core_plugin_data WHERE plugin_id=?1", [id])?;
        }
        Ok(())
    }
}

pub(crate) fn missing() -> CoreError {
    CoreError::new("PLUGIN_DATA_NOT_FOUND", "插件数据文件或文件夹不存在")
}

pub(crate) fn limit() -> CoreError {
    CoreError::new(
        "PLUGIN_DATA_LIMIT",
        "插件数据超出大小或数量限制，请分批处理",
    )
}

fn invalid() -> CoreError {
    CoreError::new("INVALID_ARGUMENT", "插件文件请求参数无效")
}

fn active(connection: &Connection, id: &str) -> CoreResult<()> {
    database::ensure_active(connection, id)?;
    database::require_permission(connection, id, "storage.own")
}

pub(crate) fn may_receive(connection: &Connection, id: &str) -> CoreResult<bool> {
    // A new device can receive data before the package is installed. A disabled
    // package, a revoked grant or an explicit uninstall must still be respected.
    let known: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM core_plugins WHERE id=?1 AND
          (installed=1 OR NOT EXISTS(SELECT 1 FROM core_meta WHERE key='plugin.restore-only.'||?1)))",
        [id],
        |r| r.get(0),
    )?;
    Ok(!known || active(connection, id).is_ok())
}

fn status(connection: &Connection, id: &str, exists: bool, created: bool) -> CoreResult<Value> {
    let (sync, remote, mode) = connection
        .query_row(
            "SELECT sync,remote,download_all FROM core_plugin_data WHERE plugin_id=?1",
            [id],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, bool>(1)?,
                    r.get::<_, Option<bool>>(2)?,
                ))
            },
        )
        .optional()?
        .unwrap_or_else(|| ("local".into(), false, None));
    Ok(
        json!({"exists":exists, "created":created, "sync":sync, "remote":remote, "downloadAll":mode}),
    )
}

impl PluginData {
    pub(crate) fn revoke(&self, db: &Connection, id: &str) -> CoreResult<()> {
        self.cancel_writes(id);
        db.execute(
            "UPDATE core_plugin_data SET token=hex(randomblob(16)),
             sync=CASE WHEN sync IN ('enabled','pending') THEN 'paused' ELSE sync END
             WHERE plugin_id=?1",
            [id],
        )?;
        Ok(())
    }

    pub(crate) fn cancel_writes(&self, id: &str) {
        if let Ok(mut writes) = self.writes.lock() {
            writes.retain(|_, session| session.owner != id);
        }
    }

    pub(crate) fn on_change(&self, notify: impl Fn() + Send + Sync + 'static) {
        let _ = self.changed.set(Box::new(notify));
    }

    pub(crate) fn notify(&self) {
        if let Some(notify) = self.changed.get() {
            notify();
        }
    }

    pub(crate) fn request(
        &self,
        db: &Database,
        data: &Path,
        id: &str,
        op: &str,
        payload: Value,
    ) -> CoreResult<Value> {
        permissions::bounded_json(&payload)?;
        // Serialize each short publication with permission/lifecycle changes.
        // No dialog or network operation ever waits with this lock held.
        let connection = db.lock()?;
        active(&connection, id)?;
        if matches!(
            op,
            "pluginData.status"
                | "pluginData.ensure"
                | "pluginData.requestSync"
                | "pluginData.disableSync"
        ) && !payload.as_object().is_some_and(|args| args.is_empty())
        {
            return Err(invalid());
        }
        let dir = files::folder(data, id, false)?;
        match op {
            "pluginData.status" => return status(&connection, id, dir.is_some(), false),
            "pluginData.ensure" => {
                let created = dir.is_none();
                if created {
                    files::folder(data, id, true)?;
                }
                let changed = connection.execute(
                    "INSERT INTO core_plugin_data(plugin_id,name,notice) SELECT id,name,?2 FROM core_plugins WHERE id=?1
                     ON CONFLICT(plugin_id) DO UPDATE SET notice=1, name=excluded.name WHERE excluded.notice=1",
                    params![id,created],
                )?;
                if changed != 0 {
                    self.notify();
                }
                return status(&connection, id, true, created);
            }
            "pluginData.disableSync" => {
                if connection.execute(
                    "UPDATE core_plugin_data SET sync='paused',token=hex(randomblob(16))
                     WHERE plugin_id=?1 AND sync NOT IN ('denied','paused') AND (sync!='local' OR remote=1)",
                    [id],
                )? != 0
                {
                    self.notify();
                }
                return status(&connection, id, dir.is_some(), false);
            }
            _ => {}
        }
        let dir = dir.ok_or_else(missing)?;
        match op {
            "pluginData.requestSync" => {
                if connection.execute(
                    "INSERT INTO core_plugin_data(plugin_id,name,sync)
                     SELECT id,name,'pending' FROM core_plugins WHERE id=?1
                     ON CONFLICT(plugin_id) DO UPDATE SET sync='pending',token=hex(randomblob(16))
                     WHERE sync='local'",
                    [id],
                )? != 0
                {
                    self.notify();
                }
                status(&connection, id, true, false)
            }
            "pluginData.list" | "pluginData.listRemote" => {
                let input: List = serde_json::from_value(payload)?;
                let limit = input.limit.unwrap_or(100);
                if !(1..=200).contains(&limit) {
                    return Err(invalid());
                }
                let mut items = if op == "pluginData.list" {
                    let directory =
                        files::directory(&dir, &input.path, false)?.ok_or_else(missing)?;
                    files::entries(&directory, &input.path)?
                        .into_iter()
                        .skip(input.offset)
                        .take(limit + 1)
                        .collect()
                } else {
                    remote_entries(&connection, id, &input, limit)?
                };
                let next = (items.len() > limit).then(|| input.offset + limit);
                items.truncate(limit);
                Ok(json!({"entries":items,"nextOffset":next}))
            }
            "pluginData.mkdir" => {
                let input: PathInput = serde_json::from_value(payload)?;
                files::validate(&input.path)?;
                files::directory(&dir, &input.path, true)?;
                clear_removal(&connection, id, &input.path)?;
                Ok(Value::Null)
            }
            "pluginData.read" => read(&dir, serde_json::from_value(payload)?),
            "pluginData.write" => {
                let input: WriteChunk = serde_json::from_value(payload)?;
                let result = self.write(data, &dir, id, &input)?;
                if !input.more {
                    clear_removal(&connection, id, &input.path)?;
                }
                Ok(result)
            }
            "pluginData.cancelWrite" => {
                let CancelWrite { write_id } = serde_json::from_value(payload)?;
                let mut writes = self.writes.lock().map_err(|_| database::lock_error())?;
                if writes
                    .get(&write_id)
                    .is_some_and(|session| session.owner == id)
                {
                    writes.remove(&write_id);
                }
                Ok(Value::Null)
            }
            "pluginData.evict" => {
                let input: PathInput = serde_json::from_value(payload)?;
                evict(&connection, &dir, id, &input.path)?;
                Ok(Value::Null)
            }
            "pluginData.remove" => {
                let input: PathInput = serde_json::from_value(payload)?;
                files::remove(&dir, &input.path)?;
                // Only an explicit deletion of a materialized file can create
                // a tombstone. Missing files and evicted data are never deletes.
                connection.execute(
                    "UPDATE core_plugin_data_files SET requested=0,removed=1,stamp=NULL
                     WHERE plugin_id=?1 AND path=?2 AND base IS NOT NULL
                       AND EXISTS(SELECT 1 FROM core_plugin_data WHERE plugin_id=?1 AND sync='enabled')",
                    params![id,input.path],
                )?;
                Ok(Value::Null)
            }
            "pluginData.requestDownload" => {
                let input: PathInput = serde_json::from_value(payload)?;
                files::validate(&input.path)?;
                if connection.execute(
                    "UPDATE core_plugin_data_files SET requested=1,removed=0 WHERE plugin_id=?1 AND path=?2
                       AND json_extract(remote,'$.kind')='file' AND EXISTS(
                        SELECT 1 FROM core_plugin_data WHERE plugin_id=?1 AND sync NOT IN ('denied','paused')
                        AND remote=1 AND download_all IS NOT NULL)",
                    params![id,input.path],
                )? == 0 { return Err(missing()); }
                Ok(Value::Null)
            }
            _ => Err(invalid()),
        }
    }

    fn write(&self, data: &Path, dir: &Dir, id: &str, input: &WriteChunk) -> CoreResult<Value> {
        files::validate(&input.path)?;
        if input.base64.len() > CHUNK.div_ceil(3) * 4 {
            return Err(limit());
        }
        let bytes = STANDARD.decode(&input.base64).map_err(|_| invalid())?;
        if bytes.len() > CHUNK {
            return Err(limit());
        }
        let mut writes = self.writes.lock().map_err(|_| database::lock_error())?;
        writes.retain(|_, w| w.touched.elapsed() < Duration::from_secs(300));
        let (key, mut session) = match &input.write_id {
            Some(key) => {
                if !writes
                    .get(key)
                    .is_some_and(|w| w.owner == id && w.path == input.path)
                {
                    return Err(invalid());
                }
                (key.clone(), writes.remove(key).ok_or_else(invalid)?)
            }
            None => {
                if input.more
                    && (writes.len() >= 64
                        || writes.values().filter(|w| w.owner == id).count() >= 4)
                {
                    return Err(limit());
                }
                (
                    Uuid::new_v4().to_string(),
                    WriteSession {
                        owner: id.into(),
                        path: input.path.clone(),
                        touched: Instant::now(),
                        staged: files::Staged::new(data)?,
                    },
                )
            }
        };
        session.staged.append(&bytes)?;
        let size = session.staged.size;
        if input.more {
            session.touched = Instant::now();
            writes.insert(key.clone(), session);
            Ok(json!({"writeId":key,"size":size}))
        } else {
            session.staged.publish(dir, &input.path)?;
            Ok(json!({"writeId":null,"size":size}))
        }
    }
}

fn read(dir: &Dir, input: ReadChunk) -> CoreResult<Value> {
    let length = input.length.unwrap_or(CHUNK);
    if !(1..=CHUNK).contains(&length) {
        return Err(limit());
    }
    let Some(files::Entry::File(mut file)) = files::open(dir, &input.path)? else {
        return Err(missing());
    };
    let size = file.metadata()?.len();
    if input.offset > size {
        return Err(invalid());
    }
    file.seek(SeekFrom::Start(input.offset))?;
    let mut bytes = vec![0u8; length.min((size - input.offset).min(CHUNK as u64) as usize)];
    file.read_exact(&mut bytes)?;
    Ok(
        json!({"base64":STANDARD.encode(&bytes),"size":size,"eof":input.offset+bytes.len() as u64==size}),
    )
}

// Cache eviction never publishes a tombstone. Require the exact file identity
// last synced so newly written or locally edited files cannot be discarded.
fn evict(db: &Connection, dir: &Dir, id: &str, path: &str) -> CoreResult<()> {
    let item = files::open(dir, path)?;
    if !matches!(item, Some(files::Entry::File(_))) {
        return Err(missing());
    }
    let stamp = files::stamp(item.as_ref())?;
    let safe: bool = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM core_plugin_data_files f JOIN core_plugin_data d USING(plugin_id)
         WHERE f.plugin_id=?1 AND path=?2 AND stamp=?3 AND removed=0
           AND d.remote=1 AND d.download_all=0 AND d.sync NOT IN ('denied','paused')
           AND json_extract(f.remote,'$.kind')='file' AND base=json_extract(f.remote,'$.sha256'))",
        params![id, path, stamp], |r| r.get(0),
    )?;
    if !safe {
        return Err(CoreError::new(
            "PLUGIN_DATA_NOT_CACHED",
            "只能在按需下载模式下释放已同步且未修改的本机副本",
        ));
    }
    drop(item);
    files::remove(dir, path)?;
    db.execute(
        "UPDATE core_plugin_data_files SET stamp=NULL,requested=0 WHERE plugin_id=?1 AND path=?2",
        params![id, path],
    )?;
    Ok(())
}

fn clear_removal(connection: &Connection, id: &str, path: &str) -> CoreResult<()> {
    connection.execute(
        "UPDATE core_plugin_data_files SET removed=0,stamp=NULL WHERE plugin_id=?1 AND path=?2",
        params![id, path],
    )?;
    if path.contains('/') {
        // A nested write can implicitly recreate a previously removed parent.
        connection.execute(
            "UPDATE core_plugin_data_files SET removed=0,stamp=NULL
             WHERE plugin_id=?1 AND removed=1 AND instr(?2,path||'/')=1",
            params![id, path],
        )?;
    }
    Ok(())
}

fn remote_entries(
    connection: &Connection,
    id: &str,
    input: &List,
    limit: usize,
) -> CoreResult<Vec<Listing>> {
    let prefix = if input.path.is_empty() {
        String::new()
    } else {
        files::validate(&input.path)?;
        format!("{}/", input.path)
    };
    Ok(connection.prepare(
        "SELECT path,json_extract(f.remote,'$.kind')='directory',json_extract(f.remote,'$.size')
         FROM core_plugin_data_files f JOIN core_plugin_data USING(plugin_id)
         WHERE plugin_id=?1 AND substr(path,1,length(?2))=?2 AND instr(substr(path,length(?2)+1),'/')=0
         AND core_plugin_data.sync NOT IN ('denied','paused') AND download_all IS NOT NULL
         AND json_extract(f.remote,'$.kind')<>'deleted'
         ORDER BY path LIMIT ?3 OFFSET ?4"
    )?.query_map(params![id,prefix,(limit+1) as i64,i64::try_from(input.offset).map_err(|_| invalid())?], |row| Ok(Listing {
        path:row.get(0)?, directory:row.get(1)?,size:row.get::<_,i64>(2)? as u64,
    }))?.collect::<Result<Vec<_>,_>>()?)
}
