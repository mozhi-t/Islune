//! Restore data with the declarations of the packages installed on this device.
//! A backup cannot install executable code or grant additional permissions.
use super::{CoreResult, Database, PluginRegistration};
use rusqlite::OptionalExtension;
use serde_json::Value;

pub(super) struct InstalledPackage {
    id: String,
    manifest: Value,
    schema: Value,
    settings: Option<Value>,
    managed: bool,
    version: i64,
}

impl Database {
    pub(super) fn installed_packages(&self) -> CoreResult<Vec<InstalledPackage>> {
        let connection = self.lock()?;
        let mut query = connection.prepare(
            "SELECT id,manifest,schema_json,settings_json,official,schema_version
             FROM core_plugins WHERE installed=1 AND json_type(manifest,'$.entrypoints.wasm')='text'"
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
                version: row.get(5)?,
            });
        }
        Ok(packages)
    }

    pub(super) fn apply_package_upgrades(&self, packages: &[InstalledPackage]) -> CoreResult<()> {
        for package in packages {
            let previous: Option<i64> = self
                .lock()?
                .query_row(
                    "SELECT schema_version FROM core_plugins WHERE id=?1 AND installed=1",
                    [&package.id],
                    |row| row.get(0),
                )
                .optional()?;
            if previous.is_some_and(|v| v < package.version) {
                let registration = if package.managed {
                    PluginRegistration::SignedCatalog
                } else {
                    PluginRegistration::ThirdParty
                };
                self.register_inner(
                    &package.manifest,
                    &package.schema,
                    None,
                    package.settings.as_ref(),
                    registration,
                    super::PackageMetadata::default(),
                )?;
            }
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
