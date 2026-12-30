//! Plugin-defined procedures run synchronously inside the caller's existing transaction.
//! Each depth has a separate guest instance. No database handle crosses the WASM boundary.
use super::{CoreError, CoreResult, Database, lock_error, now, query, records, schema, settings};
use crate::core::plugin::{manifest::safe_relative_path, runtime::ExtismHost};
use rusqlite::{Connection, params};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{Arc, LazyLock, Mutex, Weak},
    time::SystemTime,
};

scoped_tls::scoped_thread_local!(static CONNECTION: Connection);
scoped_tls::scoped_thread_local!(static READ_ONLY: bool);
pub(super) fn invoke(
    c: &Connection,
    id: &str,
    name: &str,
    input: Value,
    read_only: bool,
) -> CoreResult<Value> {
    READ_ONLY.set(&read_only, || run(c, id, name, input))
}
scoped_tls::scoped_thread_local!(static DEPTH: usize);

type Engines = HashMap<(String, usize), (SystemTime, u64, ExtismHost)>;
static POOLS: LazyLock<Mutex<HashMap<String, Weak<Pool>>>> = LazyLock::new(Default::default);
pub(crate) struct Pool {
    root: PathBuf,
    engines: Mutex<Engines>,
}
impl Pool {
    pub(crate) fn clear(&self) -> CoreResult<()> {
        self.engines.lock().map_err(|_| lock_error())?.clear();
        Ok(())
    }
    pub(super) fn for_restore(live: &Database, staged: &Database) -> CoreResult<Option<Arc<Self>>> {
        let path = live.lock()?.path().ok_or_else(lock_error)?.to_owned();
        let pool = POOLS
            .lock()
            .map_err(|_| lock_error())?
            .get(&path)
            .and_then(Weak::upgrade);
        pool.map(|pool| Self::bind(staged, pool.root.clone()))
            .transpose()
    }

    pub(crate) fn invalidate(&self, id: &str) -> CoreResult<()> {
        self.engines
            .lock()
            .map_err(|_| lock_error())?
            .retain(|(owner, _), _| owner != id);
        Ok(())
    }
    pub(crate) fn bind(db: &Database, root: PathBuf) -> CoreResult<Arc<Self>> {
        let path = db.lock()?.path().ok_or_else(lock_error)?.to_owned();
        let pool = Arc::new(Self {
            root,
            engines: Mutex::default(),
        });
        let mut pools = POOLS.lock().map_err(|_| lock_error())?;
        pools.retain(|_, x| x.strong_count() > 0);
        pools.insert(path, Arc::downgrade(&pool));
        Ok(pool)
    }
}

fn invalid(s: &str) -> CoreError {
    CoreError::new("INVALID_PROCEDURE", s)
}

pub(crate) fn run(c: &Connection, id: &str, name: &str, payload: Value) -> CoreResult<Value> {
    if c.is_autocommit() {
        return Err(invalid("插件事务需要数据库事务上下文"));
    }
    super::ensure_active(c, id)?;
    super::require_permission(c, id, "storage.own")?;
    let depth = if DEPTH.is_set() {
        DEPTH.with(|n| n + 1)
    } else {
        0
    };
    if depth > 2 {
        return Err(invalid("事务回调不可递归调用"));
    }
    let (pool, key, stamp, size, mut guest) = engine(c, id, depth)?;
    let result = CONNECTION.set(c, || {
        DEPTH.set(&depth, || guest.run_transaction(name, &payload))
    });
    if result.is_ok() {
        cache(&pool, key, stamp, size, guest)?;
    }
    result
}

fn cache(
    pool: &Pool,
    key: (String, usize),
    stamp: SystemTime,
    size: u64,
    guest: ExtismHost,
) -> CoreResult<()> {
    let mut cache = pool.engines.lock().map_err(|_| lock_error())?;
    if cache.len() >= 12 {
        cache.clear()
    }
    cache.insert(key, (stamp, size, guest));
    Ok(())
}

pub(super) fn prepare(c: &Connection, id: &str, spec: &schema::SchemaSpec) -> CoreResult<()> {
    if spec.exports().next().is_none() {
        return Ok(());
    }
    let (pool, key, stamp, size, guest) = engine(c, id, 0)?;
    if spec.exports().any(|name| !guest.has_function(name)) {
        return Err(invalid("事务所需的 WASM 导出不存在"));
    }
    cache(&pool, key, stamp, size, guest)
}
type EngineLease = (Arc<Pool>, (String, usize), SystemTime, u64, ExtismHost);
fn engine(c: &Connection, id: &str, depth: usize) -> CoreResult<EngineLease> {
    let pool = POOLS
        .lock()
        .map_err(|_| lock_error())?
        .get(c.path().unwrap_or_default())
        .and_then(Weak::upgrade)
        .ok_or_else(|| invalid("此工作区尚未加载插件引擎"))?;
    let file: String = c.query_row(
        "SELECT json_extract(manifest,'$.entrypoints.wasm') FROM core_plugins WHERE id=?1",
        [id],
        |r| r.get(0),
    )?;
    safe_relative_path(id)?;
    safe_relative_path(&file)?;
    if id.contains('/') || id.starts_with('.') {
        return Err(invalid("无效的插件路径"));
    }
    let root = pool.root.join(id);
    let path = root.join(file).canonicalize().map_err(|error| {
        if error.kind() == std::io::ErrorKind::NotFound {
            CoreError::new("PLUGIN_UNAVAILABLE", "缺少本机插件文件，请重新安装插件")
        } else {
            error.into()
        }
    })?;
    if root.canonicalize()?.parent() != Some(pool.root.as_path())
        || !path.starts_with(root.canonicalize()?)
    {
        return Err(invalid("插件文件超出目录"));
    }
    let meta = path.metadata()?;
    let stamp = meta.modified()?;
    let key = (id.to_owned(), depth);
    let cached = pool.engines.lock().map_err(|_| lock_error())?.remove(&key);
    let guest = match cached {
        Some((time, size, guest)) if time == stamp && size == meta.len() => guest,
        _ => ExtismHost::transaction_engine(std::fs::read(&path)?, id.to_owned())?,
    };
    Ok((pool, key, stamp, meta.len(), guest))
}

pub(crate) fn dispatch(id: &str, raw: &str) -> CoreResult<String> {
    if !CONNECTION.is_set() {
        return Err(invalid("事务已结束"));
    }
    let request: Value = serde_json::from_str(raw)?;
    let result = CONNECTION.with(|c| request_in(c, id, &request))?;
    let encoded = serde_json::to_string(
        &json!({"apiVersion":"1.x","requestId":request["requestId"],"ok":true,"data":result}),
    )?;
    if encoded.len() > 8 * 1024 * 1024 {
        return Err(invalid("请缩小事务查询范围"));
    }
    Ok(encoded)
}
fn request_in(c: &Connection, id: &str, req: &Value) -> CoreResult<Value> {
    if READ_ONLY.is_set()
        && READ_ONLY.with(|flag| *flag)
        && !matches!(
            req["operation"].as_str(),
            Some(
                "database.select"
                    | "database.count"
                    | "settings.get"
                    | "time.occurrences"
                    | "hash"
                    | "local.read"
            )
        )
    {
        return Err(invalid("只读调用不能修改数据"));
    }
    let p = &req["payload"];
    let field = |k: &str| {
        p[k].as_str()
            .filter(|s| !s.is_empty() && s.len() <= 256)
            .ok_or_else(|| invalid("缺少事务参数"))
    };
    match req["operation"].as_str().unwrap_or_default() {
        "database.select" => query::select(c, id, p, false),
        "database.count" => query::count(c, id, p),
        "database.write" => {
            let mut receipts = Vec::new();
            let steps = p
                .as_array()
                .filter(|s| !s.is_empty() && s.len() <= 1024)
                .ok_or_else(|| invalid("事务批次过大"))?;
            for step in steps {
                let op = step["operation"].as_str().unwrap_or_default();
                let table = step["table"].as_str().ok_or_else(|| invalid("缺少表名"))?;
                let mut payload = json!({"table":table});
                if op != "insert" {
                    let key = step["id"]
                        .as_str()
                        .filter(|key| !key.is_empty())
                        .ok_or_else(|| invalid("缺少记录标识"))?;
                    payload["where"] = json!({"id":key});
                }
                for k in ["values", "expectedVersion", "context", "includeDeleted"] {
                    if let Some(value) = step.get(k) {
                        payload[k] = value.clone()
                    }
                }
                let row = match op {
                    "insert" | "update" | "delete" | "restore" => {
                        query::mutate(c, id, op, payload, false)?
                    }
                    "purge" => {
                        let access = query::access(c, id, table)?;
                        let row = query::select(c, id, &payload, true)?;
                        let first = row[0].as_object().ok_or_else(|| invalid("记录不存在"))?;
                        records::purge_row(c, id, &access, &Value::Object(first.clone()), &now())?
                    }
                    _ => return Err(invalid("不支持的事务写入")),
                };
                receipts.push(json!({"id":row["id"],"version":row["version"]}));
            }
            Ok(Value::Array(receipts))
        }
        "settings.get" => settings::plugin_value(c, id, field("key")?),
        "time.occurrences" => crate::core::services::notifications::occurrences(p),
        "hash" => {
            use sha2::{Digest, Sha256};
            Ok(json!(hex::encode(Sha256::digest(
                p["value"]
                    .as_str()
                    .filter(|s| s.len() <= 8192)
                    .ok_or_else(|| invalid("散列输入过大"))?
                    .as_bytes()
            ))))
        }
        "id.new" => Ok(json!(uuid::Uuid::new_v4().to_string())),
        "local.read" | "local.merge" => {
            let kind = format!("local:{}", field("bucket")?);
            if req["operation"] == "local.merge" {
                let entries = p["entries"]
                    .as_object()
                    .filter(|o| o.len() <= 50000)
                    .ok_or_else(|| invalid("无效的键值表"))?;
                let mut put=c.prepare_cached("INSERT INTO core_plugin_storage(plugin_id,kind,key,value,updated_at) VALUES(?1,?2,?3,?4,?5) ON CONFLICT(plugin_id,kind,key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at")?;
                let at = now();
                for (key, value) in entries {
                    if key.len() > 512 {
                        return Err(invalid("键名太长"));
                    }
                    put.execute(params![id, kind, key, value.to_string(), at])?;
                }
                Ok(Value::Null)
            } else {
                let mut q=c.prepare("SELECT key,value FROM core_plugin_storage WHERE plugin_id=?1 AND kind=?2 LIMIT 50001")?;
                let mut rows = q.query(params![id, kind])?;
                let mut entries = json!({});
                while let Some(row) = rows.next()? {
                    let key: String = row.get(0)?;
                    entries[key] = serde_json::from_str(&row.get::<_, String>(1)?)?;
                }
                Ok(entries)
            }
        }
        "derived.replace" | "derived.upsert" => {
            let table = query::access(c, id, field("table")?)?;
            if table.spec.derived != Some(true) {
                return Err(invalid("该表未声明为派生数据"));
            }
            if req["operation"] == "derived.replace" {
                let column = field("field")?;
                if !table.spec.columns.iter().any(|col| col.name == column) {
                    return Err(invalid("字段不存在"));
                }
                c.execute(
                    &format!(
                        "DELETE FROM {} WHERE {}=?1",
                        schema::quote(&table.physical),
                        schema::quote(column)
                    ),
                    [field("key")?],
                )?;
            }
            let at = now();
            for row in p["rows"]
                .as_array()
                .ok_or_else(|| invalid("缺少派生数据"))?
            {
                if row["id"]
                    .as_str()
                    .is_none_or(|s| s.is_empty() || s.len() > 256)
                {
                    return Err(invalid("派生数据缺少标识"));
                }
                let mut data = row.clone();
                data["created_at"] = json!(at);
                data["updated_at"] = json!(at);
                data["version"] = json!(1);
                query::insert_row(
                    c,
                    &table,
                    data.as_object().ok_or_else(|| invalid("无效记录"))?,
                    true,
                )?;
            }
            Ok(Value::Null)
        }
        _ => Err(invalid("事务只允许使用当前插件的数据接口")),
    }
}

/// Defer execution until the user has enabled the plugin and granted storage.
pub(super) fn migrate(c: &Connection, id: &str, previous: Option<i64>) -> CoreResult<()> {
    if let Some(version) = previous {
        c.execute("INSERT OR IGNORE INTO core_plugin_storage(plugin_id,kind,key,value,updated_at) VALUES(?1,'migration','from',?2,?3)",params![id,version.to_string(),now()])?;
    }
    use rusqlite::OptionalExtension;
    let pending:Option<(String,String)>=c.query_row(
        "SELECT s.value,p.schema_json FROM core_plugin_storage s
         JOIN core_plugins p ON p.id=s.plugin_id
         JOIN core_plugin_permissions g ON g.plugin_id=p.id AND g.permission='storage.own' AND g.granted=1
         WHERE s.plugin_id=?1 AND s.kind='migration' AND s.key='from' AND p.installed=1 AND p.enabled=1",
        [id],|r|Ok((r.get(0)?,r.get(1)?))).optional()?;
    if let Some((from, raw)) = pending {
        let spec: schema::SchemaSpec = serde_json::from_str(&raw)?;
        let version = spec.schema_version;
        let from = from
            .parse::<i64>()
            .ok()
            .filter(|v| (1..version).contains(v))
            .ok_or_else(|| invalid("待迁移的插件版本无效"))?;
        if super::plugin_migrations::hooks::needs_projection(&spec) {
            super::plugin_migrations::hooks::rebuild(c, id, from, &spec)?;
        }
        if let Some(entry) = spec.migrate {
            let zone = settings::read_app(c, "general.preferences")?
                .get("timezone")
                .cloned();
            run(
                c,
                id,
                &entry,
                json!({"previousVersion":from,"version":version,"timezone":zone,"now":now()}),
            )?;
        }
        c.execute("DELETE FROM core_plugin_storage WHERE plugin_id=?1 AND kind='migration' AND key='from'",[id])?;
    }
    Ok(())
}

pub(crate) fn metadata(
    c: &Connection,
    id: &str,
    action: &str,
    payload: Value,
) -> CoreResult<Value> {
    use rusqlite::OptionalExtension;
    let schema: Option<String> = c
        .query_row(
            "SELECT schema_json FROM core_plugins WHERE id=?1",
            [id],
            |r| r.get(0),
        )
        .optional()?;
    if let Some(raw) = schema
        && let Some(name) = serde_json::from_str::<schema::SchemaSpec>(&raw)?
            .procedures
            .get(action)
    {
        return invoke(
            c,
            id,
            name,
            json!({"action":action,"payload":payload}),
            true,
        );
    }
    Ok(Value::Null)
}
