use super::{
    BTreeMap, Catalog, Connection, CoreResult, Database, Kind, OptionalExtension, Version, changed,
    params, plugin_data,
};

pub(super) struct Preset {
    pub(super) name: String,
    pub(super) version: String,
    pub(super) download_all: Option<bool>,
}

pub(super) fn preset(db: &Connection, id: &str) -> CoreResult<Option<Preset>> {
    Ok(db
        .query_row(
            "SELECT name,version,json_extract(manifest,'$.pluginData.downloadAll') FROM core_plugins
         WHERE id=?1 AND enabled=1 AND installed=1",
            [id],
            |r| Ok(Preset { name:r.get(0)?,version:r.get(1)?,download_all:r.get(2)? }),
        )
        .optional()?)
}

pub(super) fn allowed(db: &Connection, id: &str) -> CoreResult<bool> {
    let stopped:bool = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM core_plugin_data WHERE plugin_id=?1 AND sync IN ('denied','paused'))",
        [id], |row| row.get(0),
    )?;
    Ok(!stopped && plugin_data::may_receive(db, id)?)
}

pub(super) fn load_files(db: &Connection, id: &str) -> CoreResult<BTreeMap<String, Version>> {
    let mut files = BTreeMap::new();
    let mut statement = db.prepare(
        "SELECT path,remote FROM core_plugin_data_files WHERE plugin_id=?1 AND remote IS NOT NULL",
    )?;
    let mut rows = statement.query([id])?;
    while let Some(row) = rows.next()? {
        files.insert(
            row.get(0)?,
            serde_json::from_str(&row.get::<_, String>(1)?)?,
        );
    }
    Ok(files)
}

pub(super) fn cache_catalog(
    db: &Database,
    catalog: &Catalog,
    etag: &str,
    sender: bool,
) -> CoreResult<()> {
    let id = &catalog.plugin_id;
    let (count, bytes) = catalog
        .files
        .values()
        .filter(|v| v.kind == Kind::File)
        .fold((0_i64, 0_i64), |(count, bytes), file| {
            (count + 1, bytes + file.size as i64)
        });
    let mut connection = db.lock()?;
    let tx = connection.transaction()?;
    if !allowed(&tx, id)? {
        return Err(changed());
    }
    let policy = if sender {
        Some(true)
    } else {
        preset(&tx, id)?
            .and_then(|p| p.download_all)
            .or(catalog.download_all)
    };
    let first: bool = tx.query_row(
        "SELECT NOT EXISTS(SELECT 1 FROM core_plugin_data WHERE plugin_id=?1 AND remote=1)",
        [id],
        |r| r.get(0),
    )?;
    tx.execute(
        "INSERT INTO core_plugin_data(plugin_id,name,remote,download_all,etag,preset,remote_count,remote_bytes,preset_version)
         VALUES(?1,?2,1,?3,?4,?5,?6,?7,?8)
         ON CONFLICT(plugin_id) DO UPDATE SET remote=1,name=excluded.name,etag=excluded.etag,
         preset=excluded.preset,preset_version=excluded.preset_version,
         remote_count=excluded.remote_count, remote_bytes=excluded.remote_bytes,
         download_all=coalesce(core_plugin_data.download_all,excluded.download_all)",
        params![id,catalog.name,policy,etag,catalog.download_all,count,bytes,catalog.plugin_version],
    )?;
    {
        let mut save = tx.prepare(
            "INSERT INTO core_plugin_data_files(plugin_id,path,remote) VALUES(?1,?2,?3)
             ON CONFLICT(plugin_id,path) DO UPDATE SET remote=excluded.remote
             WHERE remote IS NOT excluded.remote",
        )?;
        for (path, version) in &catalog.files {
            save.execute(params![id, path, serde_json::to_string(version)?])?;
        }
    }
    tx.commit()?;
    drop(connection);
    if first || !sender {
        db.plugin_data.notify();
    }
    Ok(())
}

pub(super) fn acknowledge(
    db: &Connection,
    id: &str,
    path: &str,
    version: &Version,
    stamp: Option<&str>,
) -> CoreResult<()> {
    db.execute(
        "UPDATE core_plugin_data_files SET base=?3,stamp=?4,requested=0,
         removed=CASE WHEN ?3='deleted' THEN 0 ELSE removed END WHERE plugin_id=?1 AND path=?2",
        params![id, path, version.fingerprint(), stamp],
    )?;
    Ok(())
}
