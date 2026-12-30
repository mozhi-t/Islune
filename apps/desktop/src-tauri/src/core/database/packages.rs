//! Restore data with the declarations of the packages installed on this device.
//! A backup cannot install executable code or grant additional permissions.
use super::{CoreResult, Database, PackageReceipt, Registration};
use rusqlite::OptionalExtension;
use serde_json::Value;

#[derive(PartialEq)]
pub(super) struct InstalledPackage {
    id: String,
    manifest: Value,
    schema: Value,
    settings: Option<Value>,
    managed: bool,
    enabled: bool,
    installed: bool,
    grants: Vec<String>,
    receipt: Option<PackageReceipt>,
}

impl Database {
    pub(super) fn local_packages(
        connection: &rusqlite::Connection,
    ) -> CoreResult<Vec<InstalledPackage>> {
        let mut query = connection.prepare(
            "SELECT id,manifest,schema_json,settings_json,official,enabled,installed,(SELECT value FROM core_meta WHERE key='plugin.receipt.'||core_plugins.id)
             FROM core_plugins WHERE (installed=1 OR json_type(manifest,'$.entrypoints.wasm')='text')
             AND NOT EXISTS(SELECT 1 FROM core_meta WHERE key='plugin.restore-only.'||core_plugins.id)
             ORDER BY id"
        )?;
        let mut rows = query.query([])?;
        let mut packages = Vec::new();
        while let Some(row) = rows.next()? {
            packages.push(InstalledPackage {
                id: row.get(0)?,
                manifest: serde_json::from_str(&row.get::<_, String>(1)?)?,
                schema: serde_json::from_str(&row.get::<_, String>(2)?)?,
                settings: row
                    .get::<_, Option<String>>(3)?
                    .map(|raw| serde_json::from_str(&raw))
                    .transpose()?,
                managed: row.get(4)?,
                enabled: row.get(5)?,
                installed: row.get(6)?,
                grants: super::permissions_on(connection, &row.get::<_, String>(0)?)?,
                receipt: row
                    .get::<_, Option<String>>(7)?
                    .map(|raw| serde_json::from_str(&raw))
                    .transpose()?,
            });
        }
        Ok(packages)
    }

    pub(super) fn restore_local_packages(&self, packages: &[InstalledPackage]) -> CoreResult<()> {
        // Backup-only packages keep their data but cannot supply executable code or grants.
        self.lock()?.execute_batch(
            "DELETE FROM core_meta WHERE key GLOB 'plugin.receipt.*';
            DELETE FROM core_meta WHERE key GLOB 'plugin.restore-only.*';
            INSERT INTO core_meta(key,value) SELECT 'plugin.restore-only.'||id,'1'
            FROM core_plugins;
            UPDATE core_plugins SET enabled=0,installed=0;
            UPDATE core_plugin_permissions SET granted=0;",
        )?;
        for package in packages {
            // An offline package has no active engine. Defer any migration of restored data until reinstall.
            let offline_schema: Option<String> = if package.installed {
                None
            } else {
                self.lock()?
                    .query_row(
                        "SELECT schema_json FROM core_plugins WHERE id=?1",
                        [&package.id],
                        |row| row.get(0),
                    )
                    .optional()?
            };
            let schema = offline_schema
                .map(|raw| serde_json::from_str::<Value>(&raw))
                .transpose()?;
            self.register_inner(
                &package.manifest,
                schema.as_ref().unwrap_or(&package.schema),
                Some(&package.grants),
                package.settings.as_ref(),
                Registration {
                    managed: package.managed,
                    receipt: package.receipt.as_ref(),
                    restored_state: Some((package.installed, package.enabled)),
                },
            )?;
        }
        Ok(())
    }
}

#[cfg(test)]
#[test]
fn restore_reapplies_package_schema_without_granting_new_permissions() {
    use serde_json::json;
    let dir = tempfile::tempdir().unwrap();
    let db = Database::open(&dir.path().join("workspace.db")).unwrap();
    let backup = dir.path().join("snapshot.db");
    let id = "org.example.lab";
    let mut manifest = json!({"id":id,"name":"Lab","dbNamespace":"lab","version":"1.0.0","entrypoints":{"wasm":"entry.wasm"},"permissions":["storage.own"]});
    let mut schema = json!({"schemaVersion":1,"tables":[{"name":"samples","columns":[]}]});
    db.register_plugin(&manifest, &schema).unwrap();
    db.dispatch(id, "insert", json!({"table":"samples","values":{"id":"a"}}))
        .unwrap();
    db.create_backup(&backup).unwrap();
    manifest["permissions"] = json!(["storage.own", "notifications.send"]);
    schema["schemaVersion"] = json!(2);
    schema["tables"][0]["columns"] = json!([{"name":"weight","type":"INTEGER","default":7}]);
    db.register_plugin(&manifest, &schema).unwrap();
    db.restore_from_backup(&backup).unwrap();
    assert_eq!(
        db.dispatch(id, "select", json!({"table":"samples"}))
            .unwrap()[0]["weight"],
        7
    );
    assert_eq!(db.plugin_permissions(id).unwrap(), vec!["storage.own"]);
}

#[cfg(test)]
#[test]
fn a_backup_cannot_activate_a_package_by_omitting_its_engine() {
    use serde_json::json;
    let dir = tempfile::tempdir().unwrap();
    let source = Database::open(&dir.path().join("source.db")).unwrap();
    let id = "org.example.offline";
    let manifest = json!({"id":id,"name":"Saved","dbNamespace":"saved","version":"1.0.0","permissions":["storage.own"]});
    let schema = json!({"schemaVersion":1,"tables":[{"name":"data","columns":[]}]});
    source.register_plugin(&manifest, &schema).unwrap();
    source
        .dispatch(id, "insert", json!({"table":"data","values":{"id":"keep"}}))
        .unwrap();
    let backup = dir.path().join("old.db");
    source.create_backup(&backup).unwrap();
    let live = Database::open(&dir.path().join("live.db")).unwrap();
    live.restore_from_backup(&backup).unwrap();
    assert!(live.plugin_list().unwrap().as_array().unwrap().is_empty());
    assert!(live.plugin_permissions(id).unwrap().is_empty());
    assert!(
        live.dispatch(id, "select", json!({"table":"data"}))
            .is_err()
    );
    live.register_plugin_with_grants(&manifest, &schema, &["storage.own".into()], None)
        .unwrap();
    assert_eq!(
        live.dispatch(id, "select", json!({"table":"data"}))
            .unwrap()[0]["id"],
        "keep"
    );
}
