//! Commit package identity, permissions and the host-validated schema together.
//! Installation, offline reactivation and staged restore all use this path.
use super::{
    CoreError, CoreResult, Database, PackageReceipt, PluginInstallRecord, Registration,
    declared_permissions, now, plugin_migrations, procedures, schema, set_grants, settings, sync,
};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde_json::Value;
use sha2::{Digest, Sha256};

const INSERT_MIGRATION: &str =
    "INSERT INTO core_plugin_migrations(plugin_id,version,checksum,applied_at) VALUES(?1,?2,?3,?4)";

fn plugin_identity(manifest: &Value, managed: bool) -> CoreResult<(&str, &str)> {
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
    Ok((id, namespace))
}

// Validate ownership and the entire migration prefix before creating a snapshot
// or touching the registry. A changed package may unblock deferred sync entries
// even if its database schema is unchanged.
fn previous_schema(
    connection: &Connection,
    id: &str,
    namespace: &str,
    version: &str,
    schema: &schema::SchemaSpec,
) -> CoreResult<(Option<schema::SchemaSpec>, bool)> {
    let existing: Option<(String, String, i64, String)> = connection
        .query_row(
            "SELECT db_namespace,schema_json,installed,version FROM core_plugins WHERE id=?1",
            [id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .optional()?;
    if existing
        .as_ref()
        .is_some_and(|(previous, _, _, _)| previous != namespace)
    {
        return Err(schema::invalid("已注册插件不能改变数据库命名空间"));
    }
    let collision: Option<String> = connection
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
        .map(|(_, raw, _, _)| plugin_migrations::verify_plugin(connection, id, namespace, raw))
        .transpose()?;
    if let Some(old) = &previous {
        plugin_migrations::validate_upgrade(old, schema)?;
    }
    let changed = existing
        .as_ref()
        .is_none_or(|(_, _, installed, old_version)| *installed == 0 || old_version != version);
    Ok((previous, changed))
}

impl Database {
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
                "SELECT version, installed, official, db_namespace,
                 official=1 AND installed=0 AND json_type(manifest,'$.entrypoints.wasm') IS NULL
                 FROM core_plugins WHERE id=?1",
                [id],
                |row| {
                    Ok(PluginInstallRecord {
                        version: row.get(0)?,
                        installed: row.get(1)?,
                        managed: row.get(2)?,
                        namespace: row.get(3)?,
                        legacy_builtin: row.get(4)?,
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
        let (id, namespace) = plugin_identity(manifest, managed)?;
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
        let (previous, changed) = previous_schema(&connection, id, namespace, version, &schema)?;
        let upgrade = previous
            .as_ref()
            .is_some_and(|old| old.schema_version < schema.schema_version);
        let register = |transaction: &Connection| -> CoreResult<()> {
            let time = now();
            // Reinstalling reactivates a plugin. Upgrades preserve its enabled state.
            transaction.execute(
                "INSERT INTO core_plugins(
                    id,name,version,api_version,db_namespace,manifest,schema_json,schema_version,
                    official,installed_at,updated_at
                 ) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?10)
                 ON CONFLICT(id) DO UPDATE SET name=excluded.name,version=excluded.version,
                    api_version=excluded.api_version,manifest=excluded.manifest,official=excluded.official,
                    schema_json=CASE WHEN core_plugins.schema_version=excluded.schema_version
                        THEN core_plugins.schema_json ELSE excluded.schema_json END,
                    schema_version=excluded.schema_version,
                    enabled=CASE WHEN core_plugins.installed=0 THEN 1 ELSE core_plugins.enabled END,
                    installed=1,updated_at=excluded.updated_at",
                params![
                    id, name, version, api, namespace, serde_json::to_string(manifest)?,
                    encoded, schema.schema_version, managed, time,
                ],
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
            if upgrade || previous.is_none() {
                plugin_migrations::install(transaction, id, namespace, &schema, previous.as_ref())?;
                if let Some(old) = &previous {
                    for migration in schema
                        .migrations
                        .iter()
                        .filter(|m| m.to > old.schema_version && m.to < schema.schema_version)
                    {
                        let digest = hex::encode(Sha256::digest(serde_json::to_vec(migration)?));
                        transaction
                            .execute(INSERT_MIGRATION, params![id, migration.to, digest, time])?;
                    }
                }
                transaction.execute(
                    INSERT_MIGRATION,
                    params![id, schema.schema_version, checksum, time],
                )?;
            }
            let encoded_settings = package_settings.map(serde_json::to_string).transpose()?;
            transaction.execute(
                "UPDATE core_plugins SET settings_json=?2 WHERE id=?1",
                params![id, encoded_settings],
            )?;
            settings::reconcile(
                transaction,
                id,
                package_settings.unwrap_or(&settings::empty()),
                package_settings.is_some(),
            )?;
            transaction.execute(
                "UPDATE core_plugin_permissions SET granted=0, updated_at=?2
                 WHERE plugin_id=?1 AND permission NOT IN (SELECT value FROM json_each(?3))",
                params![id, time, serde_json::to_string(&requested)?],
            )?;
            for permission in &requested {
                let granted = grants
                    .map(|permissions| permissions.contains(permission))
                    .unwrap_or(previous.is_none());
                transaction.execute(
                    "INSERT OR IGNORE INTO core_plugin_permissions(plugin_id,permission,granted,updated_at)
                     VALUES(?1,?2,?3,?4)",
                    params![id,permission,granted,time],
                )?;
            }
            if let Some(grants) = grants {
                set_grants(transaction, id, grants, &time)?;
            }
            if !requested.iter().any(|p| p == "storage.own")
                || grants.is_some_and(|permissions| !permissions.iter().any(|p| p == "storage.own"))
            {
                self.plugin_data.revoke(transaction, id)?;
            }
            if restored_state.is_some_and(|(installed, _)| !installed) {
                return Ok(());
            }
            if schema.exports().next().is_some() {
                if !requested.iter().any(|p| p == "storage.own") {
                    return Err(schema::invalid("插件事务需要声明 storage.own"));
                }
                procedures::prepare(transaction, id, &schema)?;
                if schema.migrate.is_some() || plugin_migrations::hooks::needs_projection(&schema) {
                    procedures::migrate(
                        transaction,
                        id,
                        previous
                            .as_ref()
                            .map(|v| v.schema_version)
                            .filter(|v| *v < schema.schema_version),
                    )?;
                }
            }
            if changed || upgrade {
                sync::wake_plugin_inbox(transaction, Some(id))?;
            }
            Ok(())
        };
        self.plugin_transaction(
            &mut connection,
            id,
            upgrade,
            restored_state.is_none(),
            register,
        )
    }

    pub(super) fn plugin_transaction(
        &self,
        connection: &mut Connection,
        id: &str,
        upgrading: bool,
        live: bool,
        run: impl FnOnce(&Connection) -> CoreResult<()>,
    ) -> CoreResult<()> {
        let pending = connection
            .prepare(
                "SELECT 1 FROM core_plugin_storage
             WHERE plugin_id=?1 AND kind='migration' AND key='from'",
            )?
            .exists([id])?;
        if upgrading || pending {
            self.migration_transaction(connection, live, run)
        } else {
            let tx = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
            run(&tx)?;
            tx.commit()?;
            Ok(())
        }
    }
}
