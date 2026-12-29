pub(crate) mod cipher;
mod packages;
pub(crate) mod procedures;
pub(crate) mod query;
pub(crate) mod records;
pub(crate) mod schema;
pub(crate) mod settings;
mod sync;
mod transaction;
pub(crate) mod trash;

#[cfg(test)]
mod package_schema_tests;
#[cfg(test)]
mod performance;
#[cfg(test)]
mod test_packages;
#[cfg(test)]
mod tests;

use std::{
    path::{Path, PathBuf},
    sync::{Arc, Mutex, MutexGuard},
    time::Duration,
};

use chrono::Utc;
use rusqlite::{Connection, OpenFlags, OptionalExtension, TransactionBehavior, params};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use uuid::Uuid;

use crate::core::{
    error::{CoreError, CoreResult},
    vault::VaultKey,
};

pub(crate) const DATABASE_DIRECTORY: &str = "user_data";
pub(crate) const DATABASE_FILENAME: &str = "workspace.db";
pub(crate) const PRIVACY_PASSWORD_KEY: &str = "local_privacy_password";

pub(crate) fn workspace_database_path(root: &Path) -> PathBuf {
    root.join(DATABASE_DIRECTORY).join(DATABASE_FILENAME)
}

pub struct Database {
    pub(crate) connection: Mutex<Connection>,
    pub(crate) vault: Option<Arc<VaultKey>>,
    pub(crate) encrypted: bool,
    attachment_publication: Mutex<()>,
    pub(crate) plugin_data: super::plugin_data::PluginData,
}

#[derive(serde::Deserialize, serde::Serialize, Debug, PartialEq)]
pub(crate) struct PackageReceipt {
    pub signature: String,
    pub signer_key: Option<String>,
    pub files: std::collections::BTreeMap<String, String>,
}

pub(crate) struct Registration<'a> {
    pub managed: bool,
    pub receipt: Option<&'a PackageReceipt>,
    pub restored_state: Option<(bool, bool)>,
}

pub(crate) struct PluginInstallRecord {
    pub namespace: String,
    pub version: String,
    pub installed: bool,
    pub managed: bool,
}

pub(crate) fn now() -> String {
    Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

pub(crate) fn lock_error() -> CoreError {
    CoreError::new("DATABASE_UNAVAILABLE", "数据库暂时不可用")
}

pub(super) fn next_version(version: i64) -> CoreResult<i64> {
    version
        .checked_add(1)
        .filter(|version| *version > 0)
        .ok_or_else(|| CoreError::new("INVALID_RECORD_VERSION", "记录版本无效或已经超出范围"))
}

impl Database {
    #[cfg(test)]
    pub fn open(path: &Path) -> CoreResult<Self> {
        if let Some(parent) = path
            .parent()
            .filter(|parent| !parent.as_os_str().is_empty())
        {
            std::fs::create_dir_all(parent)?;
        }
        let connection = Connection::open(path)?;
        Self::configure(&connection, false)?;
        Self::initialize_schema(&connection)?;
        Ok(Self {
            connection: Mutex::new(connection),
            vault: None,
            encrypted: false,
            attachment_publication: Mutex::new(()),
            plugin_data: Default::default(),
        })
    }

    pub(crate) fn open_keyed(path: &Path, vault: Arc<VaultKey>) -> CoreResult<Self> {
        Self::open_bound(path, vault, true)
    }

    pub(crate) fn open_bound(
        path: &Path,
        vault: Arc<VaultKey>,
        encrypted: bool,
    ) -> CoreResult<Self> {
        let connection =
            cipher::open_local(path, OpenFlags::SQLITE_OPEN_READ_WRITE, &vault, encrypted)?;
        Self::configure(&connection, encrypted)?;
        Self::initialize_schema(&connection)?;
        Ok(Self {
            connection: Mutex::new(connection),
            vault: Some(vault),
            encrypted,
            attachment_publication: Mutex::new(()),
            plugin_data: Default::default(),
        })
    }

    pub(crate) fn initialize_keyed(path: &Path, vault: Arc<VaultKey>) -> CoreResult<Self> {
        let parent = path
            .parent()
            .ok_or_else(|| CoreError::new("INVALID_PATH", "数据库路径无效"))?;
        std::fs::create_dir_all(parent)?;
        let temporary = tempfile::NamedTempFile::new_in(parent)?;
        let connection =
            cipher::open_keyed(temporary.path(), OpenFlags::SQLITE_OPEN_READ_WRITE, &vault)?;
        connection.execute_batch("PRAGMA synchronous=FULL; PRAGMA journal_mode=DELETE;")?;
        Self::initialize_schema(&connection)?;
        connection.execute(
            "INSERT INTO core_meta(key,value) VALUES('sync_vault_id',?1)",
            [&vault.id],
        )?;
        cipher::validate_encrypted(&connection)?;
        connection.close().map_err(|(_, error)| error)?;
        temporary.as_file().sync_all()?;
        cipher::publish(temporary, path, false)?;
        Self::open_keyed(path, vault)
    }

    fn initialize_schema(connection: &Connection) -> CoreResult<()> {
        schema::init_core(connection)?;
        connection.execute(
            "INSERT OR IGNORE INTO core_meta(key,value) VALUES('device_id',?1)",
            [Uuid::new_v4().to_string()],
        )?;
        connection.execute(
            "INSERT OR IGNORE INTO core_meta(key,value) VALUES('sync_sequence','0')",
            [],
        )?;
        let time = now();
        connection.execute("INSERT OR IGNORE INTO core_dashboards(id,name,layouts,created_at,updated_at) VALUES('default','主页','{}',?1,?1)", [&time])?;
        Ok(())
    }

    fn configure(connection: &Connection, encrypted: bool) -> CoreResult<()> {
        connection.busy_timeout(Duration::from_secs(5))?;
        connection.execute_batch("PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA trusted_schema=OFF; PRAGMA synchronous=NORMAL; PRAGMA temp_store=MEMORY;")?;
        connection.set_limit(
            rusqlite::limits::Limit::SQLITE_LIMIT_LENGTH,
            8 * 1024 * 1024,
        )?;
        connection.set_limit(rusqlite::limits::Limit::SQLITE_LIMIT_SQL_LENGTH, 256 * 1024)?;
        if encrypted {
            // Keep hot decrypted pages available and checkpoint less frequently during edits.
            connection
                .execute_batch("PRAGMA cache_size=-32768; PRAGMA wal_autocheckpoint=4096;")?;
        }
        Ok(())
    }

    pub(crate) fn lock(&self) -> CoreResult<MutexGuard<'_, Connection>> {
        self.connection.lock().map_err(|_| lock_error())
    }

    pub(crate) fn lock_attachments(&self) -> CoreResult<MutexGuard<'_, ()>> {
        self.attachment_publication.lock().map_err(|_| lock_error())
    }

    #[cfg(test)]
    pub fn register_plugin(&self, manifest: &Value, schema: &Value) -> CoreResult<()> {
        self.register_inner(
            manifest,
            schema,
            None,
            None,
            Registration {
                managed: false,
                receipt: None,
                restored_state: None,
            },
        )
    }

    #[cfg(test)]
    pub fn register_plugin_with_grants(
        &self,
        manifest: &Value,
        schema: &Value,
        permissions: &[String],
        settings: Option<&Value>,
    ) -> CoreResult<()> {
        self.register_inner(
            manifest,
            schema,
            Some(permissions),
            settings,
            Registration {
                managed: false,
                receipt: None,
                restored_state: None,
            },
        )
    }

    #[cfg(test)]
    pub(crate) fn register_catalog_package(
        &self,
        manifest: &Value,
        schema: &Value,
        permissions: &[String],
        settings: Option<&Value>,
    ) -> CoreResult<()> {
        self.register_inner(
            manifest,
            schema,
            Some(permissions),
            settings,
            Registration {
                managed: true,
                receipt: None,
                restored_state: None,
            },
        )
    }
    pub(crate) fn package_receipt(&self, id: &str) -> CoreResult<Option<PackageReceipt>> {
        let raw: Option<String> = self
            .lock()?
            .query_row(
                "SELECT value FROM core_meta WHERE key=?1",
                [format!("plugin.receipt.{id}")],
                |row| row.get(0),
            )
            .optional()?;
        raw.map(|value| serde_json::from_str(&value).map_err(Into::into))
            .transpose()
    }

    pub(crate) fn plugin_install_record(
        &self,
        id: &str,
    ) -> CoreResult<Option<PluginInstallRecord>> {
        Ok(self
            .lock()?
            .query_row(
                "SELECT version, installed, official, db_namespace FROM core_plugins WHERE id=?1",
                [id],
                |row| {
                    Ok(PluginInstallRecord {
                        version: row.get(0)?,
                        installed: row.get(1)?,
                        managed: row.get(2)?,
                        namespace: row.get(3)?,
                    })
                },
            )
            .optional()?)
    }

    pub(crate) fn register_inner(
        &self,
        manifest: &Value,
        raw_schema: &Value,
        grants: Option<&[String]>,
        package_settings: Option<&Value>,
        registration: Registration<'_>,
    ) -> CoreResult<()> {
        let Registration {
            managed,
            receipt,
            restored_state,
        } = registration;
        let id = manifest["id"]
            .as_str()
            .ok_or_else(|| schema::invalid("插件缺少 ID"))?;
        if id.len() > 128
            || id.is_empty()
            || !id.bytes().all(|c| {
                c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, b'.' | b'-' | b'_')
            })
        {
            return Err(schema::invalid("插件 ID 无效"));
        }
        let namespace = manifest["dbNamespace"]
            .as_str()
            .ok_or_else(|| schema::invalid("插件缺少数据库命名空间"))?;
        schema::identifier(namespace)?;
        if ["core", "sqlite", "main", "temp"].contains(&namespace) {
            return Err(schema::invalid("数据库命名空间被保留"));
        }
        if managed != crate::core::plugin::publisher::owns(id)
            || (!managed && crate::core::plugin::publisher::reserved(id))
        {
            return Err(CoreError::new(
                "PERMISSION_DENIED",
                "插件身份与发布者签名不符",
            ));
        }
        let name = manifest["name"]
            .as_str()
            .filter(|value| !value.trim().is_empty() && value.len() <= 256)
            .ok_or_else(|| schema::invalid("插件名称无效"))?;
        let version = manifest["version"]
            .as_str()
            .filter(|value| !value.is_empty() && value.len() <= 64)
            .ok_or_else(|| schema::invalid("插件版本无效"))?;
        let api = manifest["apiVersion"].as_str().unwrap_or("1.x");
        if !(api == "1" || api.starts_with("1.")) {
            return Err(CoreError::new("INCOMPATIBLE_API", "插件 API 版本不兼容"));
        }
        let requested = declared_permissions(manifest)?;
        if grants.is_some_and(|permissions| {
            permissions
                .iter()
                .any(|permission| !requested.contains(permission))
        }) {
            return Err(CoreError::new(
                "PERMISSION_DENIED",
                "不能授予插件未声明的权限",
            ));
        }
        let schema = schema::normalize_schema(raw_schema)?;
        let encoded = serde_json::to_string(&schema)?;
        let checksum = hex::encode(Sha256::digest(encoded.as_bytes()));
        let mut connection = self.lock()?;
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let existing: Option<(String, String, i64)> = transaction
            .query_row(
                "SELECT db_namespace,schema_json,installed FROM core_plugins WHERE id=?1",
                [id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .optional()?;
        if existing
            .as_ref()
            .is_some_and(|(previous, _, _)| previous != namespace)
        {
            return Err(schema::invalid("已注册插件不能改变数据库命名空间"));
        }
        let collision: Option<String> = transaction
            .query_row(
                "SELECT id FROM core_plugins WHERE db_namespace=?1 AND id<>?2",
                params![namespace, id],
                |row| row.get(0),
            )
            .optional()?;
        if collision.is_some() {
            return Err(schema::invalid("数据库命名空间已被其他插件使用"));
        }
        let previous = existing
            .as_ref()
            .map(|(_, encoded, _)| serde_json::from_str::<schema::SchemaSpec>(encoded))
            .transpose()?;
        if let Some(previous) = &previous
            && previous.schema_version == schema.schema_version
            && serde_json::to_string(previous)? != encoded
        {
            return Err(schema::invalid("修改 Schema 必须增加 schemaVersion"));
        }
        let time = now();
        // Reinstalling reactivates a plugin. Upgrades preserve its enabled state.
        transaction.execute(
            "INSERT INTO core_plugins(id,name,version,api_version,db_namespace,manifest,schema_json,schema_version,official,installed_at,updated_at)
             VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?10)
             ON CONFLICT(id) DO UPDATE SET name=excluded.name,version=excluded.version,
                 api_version=excluded.api_version,manifest=excluded.manifest,official=excluded.official,
                 schema_json=excluded.schema_json,schema_version=excluded.schema_version,
                 enabled=CASE WHEN core_plugins.installed=0 THEN 1 ELSE core_plugins.enabled END,
                 installed=1,updated_at=excluded.updated_at",
             params![id,name,version,api,namespace,serde_json::to_string(manifest)?,encoded,schema.schema_version,
                     managed,time],
        )?;
        // Registering a local package (including an offline installation)
        // supersedes the placeholder restored from a different device.
        transaction.execute(
            "DELETE FROM core_meta WHERE key='plugin.restore-only.'||?1",
            [id],
        )?;
        if let Some((installed, enabled)) = restored_state {
            transaction.execute(
                "UPDATE core_plugins SET installed=?2, enabled=?3 WHERE id=?1",
                params![id, installed, enabled],
            )?;
        }
        if let Some(receipt) = receipt {
            transaction.execute(
                "INSERT OR REPLACE INTO core_meta(key,value) VALUES(?1,?2)",
                params![
                    format!("plugin.receipt.{id}"),
                    serde_json::to_string(receipt)?
                ],
            )?;
        }
        schema::install_schema(&transaction, id, namespace, &schema, previous.as_ref())?;
        if let Some(old) = &previous {
            for table in &schema.tables {
                if old
                    .tables
                    .iter()
                    .any(|t| t.name == table.name && t.search != table.search)
                {
                    query::reindex(&transaction, id, &table.name)?;
                }
            }
        }
        let encoded_settings = package_settings.map(serde_json::to_string).transpose()?;
        transaction.execute(
            "UPDATE core_plugins SET settings_json=?2 WHERE id=?1",
            params![id, encoded_settings],
        )?;
        settings::reconcile(
            &transaction,
            id,
            package_settings.unwrap_or(&settings::empty()),
            package_settings.is_some(),
        )?;
        transaction.execute("INSERT OR IGNORE INTO core_plugin_migrations(plugin_id,version,checksum,applied_at) VALUES(?1,?2,?3,?4)",params![id,schema.schema_version,checksum,time])?;
        transaction.execute("UPDATE core_plugin_permissions SET granted=0,updated_at=?2 WHERE plugin_id=?1 AND permission NOT IN (SELECT value FROM json_each(?3))",params![id,time,serde_json::to_string(&requested)?])?;
        for permission in &requested {
            let granted = grants
                .map(|permissions| permissions.contains(permission))
                .unwrap_or(existing.is_none());
            transaction.execute("INSERT OR IGNORE INTO core_plugin_permissions(plugin_id,permission,granted,updated_at) VALUES(?1,?2,?3,?4)",params![id,permission,granted,time])?;
        }
        if let Some(grants) = grants {
            set_grants(&transaction, id, grants, &time)?;
        }
        if !requested.iter().any(|p| p == "storage.own")
            || grants.is_some_and(|permissions| !permissions.iter().any(|p| p == "storage.own"))
        {
            self.plugin_data.revoke(&transaction, id)?;
        }
        if restored_state.is_some_and(|(installed, _)| !installed) {
            transaction.commit()?;
            return Ok(());
        }
        if schema.exports().next().is_some() {
            if !requested.iter().any(|p| p == "storage.own") {
                return Err(schema::invalid("插件事务需要声明 storage.own"));
            }
            procedures::prepare(&transaction, id, &schema)?;
            if schema.migrate.is_some() {
                procedures::migrate(
                    &transaction,
                    id,
                    previous
                        .as_ref()
                        .map(|v| v.schema_version)
                        .filter(|v| *v < schema.schema_version),
                )?;
            }
        }
        if existing
            .as_ref()
            .is_none_or(|(_, _, installed)| *installed == 0)
            || previous
                .as_ref()
                .is_some_and(|old| old.schema_version != schema.schema_version)
        {
            sync::wake_plugin_inbox(&transaction, Some(id))?;
        }
        transaction.commit()?;
        Ok(())
    }

    // Preserve catalog metadata for packages the user can re-enable, even when
    // uninstalled. Do not advertise IDs without an installation record.
    pub(crate) fn distribution_catalog(&self) -> CoreResult<Vec<Value>> {
        let connection = self.lock()?;
        let mut statement = connection.prepare(
            "SELECT manifest,official,installed FROM core_plugins ORDER BY installed_at,id",
        )?;
        let rows = statement.query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, bool>(1)?,
                row.get::<_, bool>(2)?,
            ))
        })?;
        rows.map(|row| {
            let (raw, managed, installed) = row?;
            let mut manifest: Value = serde_json::from_str(&raw)?;
            manifest["managed"] = json!(managed);
            manifest["installed"] = json!(installed);
            Ok(manifest)
        })
        .collect()
    }

    pub fn require_surface(&self, id: &str) -> CoreResult<()> {
        let db = self.lock()?;
        let allowed:bool=db.prepare_cached("SELECT EXISTS(SELECT 1 FROM core_plugins WHERE id=?1 AND installed=1 AND enabled=1 AND json_extract(manifest,'$.entrypoints.surface')='embedded')")?.query_row([id],|row|row.get(0))?;
        if !allowed {
            return Err(CoreError::new(
                "PERMISSION_DENIED",
                "插件未启用或未声明嵌入界面",
            ));
        }
        Ok(())
    }

    pub fn plugin_list(&self) -> CoreResult<Value> {
        let connection = self.lock()?;
        let mut statement = connection.prepare("SELECT id,manifest,enabled,schema_version,official,settings_json,schema_json FROM core_plugins WHERE installed=1 ORDER BY installed_at,id")?;
        let rows = statement.query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, bool>(2)?,
                row.get::<_, i64>(3)?,
                row.get::<_, bool>(4)?,
                row.get::<_, Option<String>>(5)?,
                row.get::<_, String>(6)?,
            ))
        })?;
        let mut result = Vec::new();
        for row in rows {
            let (id, manifest, enabled, schema_version, managed, settings_json, schema_json) = row?;
            let schema: schema::SchemaSpec = serde_json::from_str(&schema_json)?;
            let mut value: Value = serde_json::from_str(&manifest)?;
            value["manifest"] = value.clone();
            value["settings"] = match settings_json {
                Some(raw) => serde_json::from_str(&raw)?,
                None => settings::empty(),
            };
            value["enabled"] = json!(enabled);
            value["installed"] = json!(true);
            value["managed"] = json!(managed);
            value["procedures"] = json!(schema.procedures.keys().collect::<Vec<_>>());
            value["schemaVersion"] = json!(schema_version);
            value["grantedPermissions"] = json!(permissions_on(&connection, &id)?);
            result.push(value);
        }
        Ok(Value::Array(result))
    }

    pub fn set_plugin_enabled(&self, id: &str, enabled: bool) -> CoreResult<()> {
        let mut guard = self.lock()?;
        let tx = guard.transaction()?;
        self.update_plugin_enabled(&tx, id, enabled)?;
        tx.commit()?;
        Ok(())
    }

    fn update_plugin_enabled(
        &self,
        connection: &Connection,
        id: &str,
        enabled: bool,
    ) -> CoreResult<()> {
        if connection.execute(
            "UPDATE core_plugins SET enabled=?2,updated_at=?3 WHERE id=?1 AND installed=1",
            params![id, enabled, now()],
        )? == 0
        {
            return Err(CoreError::new("PLUGIN_NOT_FOUND", "插件尚未安装"));
        }
        if enabled {
            procedures::migrate(connection, id, None)?;
            sync::wake_plugin_inbox(connection, Some(id))?;
        } else {
            self.plugin_data.cancel_writes(id);
            connection.execute(
                "UPDATE core_plugin_data SET token=hex(randomblob(16)) WHERE plugin_id=?1",
                [id],
            )?;
        }
        Ok(())
    }

    #[cfg(not(target_os = "android"))]
    pub(crate) fn enabled_plugins_signed_by(&self, key_id: &str) -> CoreResult<Vec<String>> {
        let connection = self.lock()?;
        let mut query = connection.prepare(
            "SELECT p.id FROM core_plugins p
             WHERE p.official=1 AND p.installed=1 AND p.enabled=1
               AND (SELECT json_extract(value,'$.signature') FROM core_meta
                    WHERE key='plugin.receipt.'||p.id)=?1",
        )?;
        Ok(query
            .query_map([format!("verified:{key_id}")], |row| row.get(0))?
            .collect::<Result<_, _>>()?)
    }

    #[cfg(not(target_os = "android"))]
    pub(crate) fn disable_developer_mode(&self, plugins: &[String]) -> CoreResult<()> {
        let mut connection = self.lock()?;
        let tx = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        for id in plugins {
            self.update_plugin_enabled(&tx, id, false)?;
        }
        settings::write_app(&tx, settings::DEVELOPER_MODE, &Value::Bool(false), &now())?;
        tx.commit()?;
        Ok(())
    }

    pub fn plugin_permissions(&self, id: &str) -> CoreResult<Vec<String>> {
        permissions_on(&*self.lock()?, id)
    }

    pub fn set_plugin_permissions(&self, id: &str, permissions: &[String]) -> CoreResult<()> {
        let mut connection = self.lock()?;
        let transaction = connection.transaction()?;
        let manifest: String = transaction
            .query_row(
                "SELECT manifest FROM core_plugins WHERE id=?1 AND installed=1",
                [id],
                |row| row.get(0),
            )
            .optional()?
            .ok_or_else(|| CoreError::new("PLUGIN_NOT_FOUND", "插件尚未安装"))?;
        let requested = declared_permissions(&serde_json::from_str(&manifest)?)?;
        if permissions
            .iter()
            .any(|permission| !requested.contains(permission))
        {
            return Err(CoreError::new("PERMISSION_DENIED", "不能授予未声明的权限"));
        }
        set_grants(&transaction, id, permissions, &now())?;
        if !permissions.iter().any(|p| p == "storage.own") {
            self.plugin_data.revoke(&transaction, id)?;
        }
        procedures::migrate(&transaction, id, None)?;
        sync::wake_plugin_inbox(&transaction, Some(id))?;
        transaction.commit()?;
        Ok(())
    }

    pub fn remove_plugin(&self, id: &str, purge: bool) -> CoreResult<()> {
        let mut connection = self.lock()?;
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        settings::definition(&transaction, id)?;
        if purge {
            records::purge_plugin_data(&transaction, id)?;
            // A local directory may have survived a database restore that
            // deliberately discarded device-specific permissions and caches.
            if super::plugin_data::files::validate_id(id).is_ok() {
                transaction.execute(
                    "INSERT OR IGNORE INTO core_plugin_data(plugin_id,name)
                     SELECT id,name FROM core_plugins WHERE id=?1",
                    [id],
                )?;
            }
            transaction.execute(
                "DELETE FROM core_plugin_data_files WHERE plugin_id=?1",
                [id],
            )?;
        }
        transaction.execute(
            "UPDATE core_plugin_data SET purge_pending=?2,notice=0,token=hex(randomblob(16)),
             sync=CASE WHEN sync IN ('enabled','pending') OR ?2 THEN 'paused' ELSE sync END WHERE plugin_id=?1",
            params![id,purge],
        )?;
        settings::remove(&transaction, id, purge)?;
        transaction.execute(
            "UPDATE core_plugins SET installed=0,enabled=0,updated_at=?2 WHERE id=?1",
            params![id, now()],
        )?;
        transaction.commit()?;
        self.plugin_data.cancel_writes(id);
        Ok(())
    }

    pub(crate) fn developer_mode(&self) -> CoreResult<bool> {
        Ok(!cfg!(target_os = "android") && self.get_setting(settings::DEVELOPER_MODE)? == true)
    }

    pub fn get_setting(&self, key: &str) -> CoreResult<Value> {
        validate_key(key)?;
        settings::read_app(&*self.lock()?, key)
    }

    pub(crate) fn update_notification_preferences(
        &self,
        update: impl FnOnce(Value) -> CoreResult<Value>,
    ) -> CoreResult<Value> {
        let key = "notifications.preferences";
        let mut connection = self.lock()?;
        let tx = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let preferences = update(settings::read_app(&tx, key)?)?;
        if serde_json::to_vec(&preferences)?.len() > 1024 * 1024 {
            return Err(CoreError::new("PAYLOAD_TOO_LARGE", "设置内容超过大小限制"));
        }
        settings::write_app(&tx, key, &preferences, &now())?;
        tx.commit()?;
        Ok(preferences)
    }

    pub(crate) fn set_general_preference(&self, field: &str, value: Value) -> CoreResult<Value> {
        let key = "general.preferences";
        let mut connection = self.lock()?;
        let tx = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let mut group = match settings::read_app(&tx, key)? {
            Value::Object(group) => group,
            _ => Default::default(),
        };
        group.insert(field.into(), value);
        let result = Value::Object(group);
        settings::write_app(&tx, key, &result, &now())?;
        tx.commit()?;
        Ok(result)
    }

    pub fn plugin_setting_options(
        &self,
        id: &str,
        change: Option<(String, Value)>,
    ) -> CoreResult<Value> {
        if let Some(change) = change {
            return self.save_plugin_settings(id, serde_json::Map::from_iter([change]));
        }
        settings::plugin_settings(&*self.lock()?, id, None)
    }

    pub fn save_plugin_settings(
        &self,
        id: &str,
        changes: serde_json::Map<String, Value>,
    ) -> CoreResult<Value> {
        let mut connection = self.lock()?;
        let tx = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let result = settings::plugin_settings(&tx, id, Some(&changes))?;
        tx.commit()?;
        Ok(result)
    }

    pub fn set_setting(&self, key: &str, value: Value) -> CoreResult<()> {
        validate_key(key)?;
        let lowered = key.to_ascii_lowercase();
        if [
            "secret_key",
            "access_key",
            "recovery_password",
            "vault_key",
            "credentials",
        ]
        .iter()
        .any(|part| lowered.contains(part))
        {
            return Err(CoreError::new(
                "SECURE_STORAGE_REQUIRED",
                "凭据必须保存到系统安全存储",
            ));
        }
        let encoded = serde_json::to_string(&value)?;
        if encoded.len() > 1024 * 1024 {
            return Err(CoreError::new("PAYLOAD_TOO_LARGE", "设置内容超过大小限制"));
        }
        let mut connection = self.lock()?;
        let tx = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        if key == settings::DEVELOPER_PREVIEW
            && settings::read_app(&tx, settings::DEVELOPER_MODE)? != true
        {
            return Err(CoreError::new("PERMISSION_DENIED", "请先开启开发者模式"));
        }
        settings::write_app(&tx, key, &value, &now())?;
        tx.commit()?;
        Ok(())
    }

    pub fn dispatch(&self, plugin_id: &str, operation: &str, payload: Value) -> CoreResult<Value> {
        if serde_json::to_vec(&payload)?.len() > 1024 * 1024 {
            return Err(CoreError::new("PAYLOAD_TOO_LARGE", "请求内容超过大小限制"));
        }
        let mut connection = self.lock()?;
        ensure_active(&connection, plugin_id)?;
        if operation == "resources.discover" {
            return query::discover_resources(&connection, plugin_id, &payload);
        }
        if operation == "resources.query" {
            return query::resource_query(&connection, plugin_id, &payload);
        }
        if operation == "resources.create" {
            let transaction =
                connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
            let result = query::resource_create(&transaction, plugin_id, &payload)?;
            transaction.commit()?;
            return Ok(result);
        }
        require_permission(&connection, plugin_id, "storage.own")?;
        match operation {
            "procedure" => {
                let action = payload["name"]
                    .as_str()
                    .ok_or_else(|| schema::invalid("缺少操作名称"))?;
                let tx = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
                let schema: String = tx.query_row(
                    "SELECT schema_json FROM core_plugins WHERE id=?1",
                    [plugin_id],
                    |row| row.get(0),
                )?;
                let schema: schema::SchemaSpec = serde_json::from_str(&schema)?;
                let entry = schema
                    .procedures
                    .get(action)
                    .ok_or_else(|| CoreError::new("ENTRYPOINT_DENIED", "插件没有声明该事务"))?;
                let result = procedures::invoke(
                    &tx,
                    plugin_id,
                    entry,
                    json!({"action":action,"payload":payload["payload"]}),
                    payload["readOnly"] == true,
                )?;
                tx.commit()?;
                Ok(result)
            }
            "transaction" => transaction::execute(&mut connection, plugin_id, payload),
            "select" => query::select(&connection, plugin_id, &payload, false),
            "count" => query::count(&connection, plugin_id, &payload),
            "insert" | "update" | "delete" | "restore" => {
                let transaction =
                    connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
                let result = query::mutate(&transaction, plugin_id, operation, payload, false)?;
                transaction.commit()?;
                Ok(result)
            }
            "storage.get" | "storage.set" | "storage.delete" => {
                plugin_kv(&connection, plugin_id, operation, &payload)
            }
            "settings.get" | "settings.set" => {
                settings::sdk(&connection, plugin_id, operation, &payload)
            }
            _ => Err(CoreError::new("UNKNOWN_OPERATION", "数据库操作不受支持")),
        }
    }

    pub fn search(&self, query: &str) -> CoreResult<Value> {
        query::search(&*self.lock()?, query)
    }
}

pub(crate) fn ensure_active(connection: &Connection, id: &str) -> CoreResult<()> {
    let active: Option<(bool, bool)> = connection
        .query_row(
            "SELECT installed,enabled FROM core_plugins WHERE id=?1",
            [id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?;
    match active {
        Some((true, true)) => Ok(()),
        Some((true, false)) => Err(CoreError::new("PLUGIN_DISABLED", "插件已禁用")),
        _ => Err(CoreError::new("PLUGIN_NOT_FOUND", "插件尚未安装")),
    }
}

pub(crate) fn require_permission(
    connection: &Connection,
    id: &str,
    permission: &str,
) -> CoreResult<()> {
    let granted = connection
        .query_row(
            "SELECT granted FROM core_plugin_permissions WHERE plugin_id=?1 AND permission=?2",
            params![id, permission],
            |row| row.get::<_, bool>(0),
        )
        .optional()?;
    if granted.unwrap_or(false) {
        Ok(())
    } else {
        Err(CoreError::new(
            "PERMISSION_DENIED",
            format!("插件未获授权：{permission}"),
        ))
    }
}

fn permissions_on(connection: &Connection, id: &str) -> CoreResult<Vec<String>> {
    let mut statement=connection.prepare("SELECT permission FROM core_plugin_permissions WHERE plugin_id=?1 AND granted=1 ORDER BY permission")?;
    Ok(statement
        .query_map([id], |row| row.get(0))?
        .collect::<Result<Vec<_>, _>>()?)
}

fn set_grants(
    connection: &Connection,
    id: &str,
    permissions: &[String],
    time: &str,
) -> CoreResult<()> {
    connection.execute(
        "UPDATE core_plugin_permissions SET granted=0,updated_at=?2 WHERE plugin_id=?1",
        params![id, time],
    )?;
    for permission in permissions {
        connection.execute(
            "UPDATE core_plugin_permissions SET granted=1 WHERE plugin_id=?1 AND permission=?2",
            params![id, permission],
        )?;
    }
    Ok(())
}

fn declared_permissions(manifest: &Value) -> CoreResult<Vec<String>> {
    let values = manifest
        .get("permissions")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    if values.len() > 64 {
        return Err(schema::invalid("插件权限过多"));
    }
    values
        .into_iter()
        .map(|value| {
            value
                .as_str()
                .filter(|value| !value.is_empty() && value.len() <= 128)
                .map(str::to_string)
                .ok_or_else(|| schema::invalid("插件权限格式无效"))
        })
        .collect()
}

fn validate_key(key: &str) -> CoreResult<()> {
    if key.is_empty() || key.len() > 256 || key.chars().any(char::is_control) {
        Err(CoreError::new("INVALID_ARGUMENT", "设置键名无效"))
    } else {
        Ok(())
    }
}

fn plugin_kv(
    connection: &Connection,
    id: &str,
    operation: &str,
    payload: &Value,
) -> CoreResult<Value> {
    let key = payload["key"]
        .as_str()
        .ok_or_else(|| CoreError::new("INVALID_ARGUMENT", "缺少存储键名"))?;
    validate_key(key)?;
    let kind = "storage";
    match operation.split('.').nth(1).unwrap_or_default() {
        "get" => {
            let encoded:Option<String>=connection.query_row("SELECT value FROM core_plugin_storage WHERE plugin_id=?1 AND kind=?2 AND key=?3",params![id,kind,key],|row|row.get(0)).optional()?;
            encoded
                .map(|value| serde_json::from_str(&value).map_err(Into::into))
                .unwrap_or(Ok(Value::Null))
        }
        "set" => {
            let value = payload.get("value").cloned().unwrap_or(Value::Null);
            let encoded = serde_json::to_string(&value)?;
            if encoded.len() > 256 * 1024 {
                return Err(CoreError::new(
                    "PAYLOAD_TOO_LARGE",
                    "插件存储值超过大小限制",
                ));
            }
            connection.execute("INSERT INTO core_plugin_storage(plugin_id,kind,key,value,updated_at) VALUES(?1,?2,?3,?4,?5) ON CONFLICT(plugin_id,kind,key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at",params![id,kind,key,encoded,now()])?;
            Ok(value)
        }
        "delete" => {
            connection.execute(
                "DELETE FROM core_plugin_storage WHERE plugin_id=?1 AND kind=?2 AND key=?3",
                params![id, kind, key],
            )?;
            Ok(json!({"deleted":true}))
        }
        _ => Err(CoreError::new("UNKNOWN_OPERATION", "存储操作不受支持")),
    }
}
