use super::{
    installer::{self, InstallJournal, PackageInspection},
    manifest::{Platform, PluginManifest, invalid, safe_relative_path},
    permissions, publisher,
    registry::{ContributionRegistry, validate_ui},
    runtime::{ExtismHost, HostBridge, ServiceDispatcher},
};
use crate::core::{
    database::Database,
    error::{CoreError, CoreResult},
};
use serde_json::Value;
use std::{
    collections::{BTreeMap, HashMap},
    fs,
    path::{Path, PathBuf},
    sync::{Arc, Mutex, RwLock},
    time::{Duration, Instant},
};

#[derive(Clone, Copy, PartialEq, Eq)]
enum InstallIntent {
    Explicit,
    Background,
    Restore,
}

enum InstallPlan {
    Skip,
    New,
    Existing,
}

struct WindowBinding {
    plugin_id: String,
    token: String,
    period: Instant,
    requests: u32,
}

/// The signed release metadata checked by onboarding, market review and updates.
#[derive(Clone, Copy)]
pub(crate) struct ExpectedPackage<'a> {
    pub id: &'a str,
    pub version: &'a semver::Version,
    pub digest: &'a str,
    pub system: &'a str,
    pub platforms: Option<&'a [Platform]>,
}

impl ExpectedPackage<'_> {
    pub(crate) fn matches(&self, inspection: &PackageInspection) -> bool {
        let manifest = &inspection.manifest;
        // Both declared targets, in either order, mean the same as no restriction.
        let supported = |targets: Option<&[Platform]>, device| {
            targets.is_none_or(|list| list.contains(&device))
        };
        manifest.id == self.id
            && manifest.version == self.version.to_string()
            && manifest.system_version == self.system
            && inspection.sha256 == self.digest
            && [Platform::Desktop, Platform::Mobile]
                .into_iter()
                .all(|device| {
                    supported(self.platforms, device)
                        == supported(manifest.platforms.as_deref(), device)
                })
    }
}

pub struct PluginManager {
    _procedures: Arc<crate::core::database::procedures::Pool>,
    root: PathBuf,
    database: Arc<Database>,
    bridge: Arc<HostBridge>,
    instances: Mutex<HashMap<String, ExtismHost>>,
    bindings: Mutex<HashMap<String, WindowBinding>>,
    lifecycle: Mutex<()>,
    trusted_keys: RwLock<BTreeMap<String, String>>,
    errors: Mutex<HashMap<String, CoreError>>,
    pub(super) search_gate: Mutex<()>,
}

fn lock_error<T>(_: std::sync::PoisonError<T>) -> CoreError {
    CoreError::new("PLUGIN_ERROR", "插件管理器不可用，请重新启动应用")
}

fn user_signer_allowed(id: &str, key: &str) -> bool {
    !publisher::pinned_id(id) && key.trim() != publisher::DEVELOPMENT_PUBLIC_KEY
}

impl PluginManager {
    pub fn new(root: PathBuf, database: Arc<Database>) -> CoreResult<Self> {
        fs::create_dir_all(&root)?;
        let root = root.canonicalize()?;
        for folder in [".staging", ".rollback", ".journal", ".offline"] {
            let directory = root.join(folder);
            fs::create_dir_all(&directory)?;
            if directory.canonicalize()? != directory {
                return Err(invalid("插件管理目录不能重定向"));
            }
        }
        let mut trusted_keys: BTreeMap<String, String> = if root.join("trusted-keys.json").is_file()
        {
            serde_json::from_slice(&fs::read(root.join("trusted-keys.json"))?)?
        } else {
            BTreeMap::new()
        };
        // Apply the same restrictions to local overrides as to newly trusted keys.
        trusted_keys.retain(|id, key| user_signer_allowed(id, key));
        let manager = Self {
            _procedures: crate::core::database::procedures::Pool::bind(&database, root.clone())?,
            root,
            database: database.clone(),
            bridge: Arc::new(HostBridge {
                database,
                registry: Arc::new(Mutex::new(ContributionRegistry::default())),
                service: RwLock::new(None),
            }),
            instances: Mutex::new(HashMap::new()),
            bindings: Mutex::new(HashMap::new()),
            lifecycle: Mutex::new(()),
            trusted_keys: RwLock::new(trusted_keys),
            errors: Mutex::new(HashMap::new()),
            search_gate: Mutex::new(()),
        };
        manager.recover_installations()?;
        manager.quarantine_missing_packages()?;
        manager.refresh_registry()?;
        Ok(manager)
    }

    pub fn set_service_dispatcher(&self, handler: ServiceDispatcher) -> CoreResult<()> {
        *self.bridge.service.write().map_err(lock_error)? = Some(handler);
        Ok(())
    }

    pub fn trust_signer(&self, key_id: String, base64_public_key: String) -> CoreResult<()> {
        if key_id.is_empty()
            || key_id.len() > 128
            || !user_signer_allowed(&key_id, &base64_public_key)
        {
            return Err(invalid("签名者 ID 或公钥无效"));
        }
        use base64::Engine;
        let bytes: [u8; 32] = base64::engine::general_purpose::STANDARD
            .decode(&base64_public_key)
            .map_err(|_| invalid("公钥格式无效"))?
            .try_into()
            .map_err(|_| invalid("公钥长度无效"))?;
        ed25519_dalek::VerifyingKey::from_bytes(&bytes).map_err(|_| invalid("公钥无效"))?;
        let mut keys = self.trusted_keys.write().map_err(lock_error)?;
        let mut next = keys.clone();
        next.insert(key_id, base64_public_key);
        let tmp = self.root.join("trusted-keys.json.new");
        fs::write(&tmp, serde_json::to_vec(&next)?)?;
        // Persist only after successful validation; rename never exposes partial JSON.
        if self.root.join("trusted-keys.json").exists() {
            fs::remove_file(self.root.join("trusted-keys.json"))?;
        }
        fs::rename(tmp, self.root.join("trusted-keys.json"))?;
        *keys = next;
        Ok(())
    }

    fn prepare(&self, package_path: &Path) -> CoreResult<installer::PreparedPackage> {
        installer::prepare(
            package_path,
            &self.root.join(".staging"),
            &*self.trusted_keys.read().map_err(lock_error)?,
            self.database.developer_mode()?,
        )
    }

    pub fn inspect(&self, package_path: &Path) -> CoreResult<PackageInspection> {
        let mut result = self.prepare(package_path)?.inspection;
        let id = &result.manifest.id;
        // Keep a saved empty grant list distinct from a package never installed on this device.
        if self.database.package_receipt(id)?.is_some() {
            result.previous_permissions = Some(self.database.plugin_permissions(id)?);
        }
        Ok(result)
    }

    pub(crate) fn update_sources(&self) -> CoreResult<Vec<publisher::Distribution>> {
        let mut sources = vec![publisher::SOURCE.clone()];
        let path = self.root.join("update-sources.json");
        if self.database.get_setting("ui.pluginPreferences")?["allowThirdParty"] != true
            || !path.is_file()
        {
            return Ok(sources);
        }
        if fs::metadata(&path)?.len() > 65536 {
            return Err(invalid("插件更新源配置过大"));
        }
        let feeds: Vec<publisher::Feed> = serde_json::from_slice(&fs::read(path)?)?;
        if feeds.len() > 16 {
            return Err(invalid("插件更新源数量过多"));
        }
        let keys = self.trusted_keys.read().map_err(lock_error)?;
        for feed in feeds {
            let source = feed.resolve(&keys)?;
            if sources.iter().any(|s| {
                s.prefix.starts_with(&source.prefix) || source.prefix.starts_with(&s.prefix)
            }) {
                return Err(invalid("插件更新源命名空间重复"));
            }
            sources.push(source);
        }
        Ok(sources)
    }

    pub(crate) fn matches_source(
        &self,
        id: &str,
        source: &publisher::Distribution,
    ) -> CoreResult<bool> {
        if !source.accepts(id) {
            return Ok(false);
        }
        if publisher::owns(id) {
            return Ok(true);
        }
        Ok(self.database.package_receipt(id)?.is_some_and(|receipt| {
            receipt.signature == format!("verified:{}", source.key_id)
                && receipt.signer_key.as_ref() == Some(&source.public_key)
        }))
    }

    pub fn market_catalog(&self) -> CoreResult<Value> {
        let preferences = self.database.get_setting("ui.pluginPreferences")?;
        let allow_third_party = preferences["allowThirdParty"] == true;
        let directory = self.root.join("market");
        let mut third_party = BTreeMap::new();
        if allow_third_party {
            fs::create_dir_all(&directory)?;
            if fs::symlink_metadata(&directory)?.file_type().is_symlink() {
                return Err(invalid("插件市场目录不能为符号链接"));
            }
            for entry in fs::read_dir(&directory)? {
                let entry = entry?;
                let path = entry.path();
                if !entry.file_type()?.is_file()
                    || !matches!(
                        path.extension().and_then(|value| value.to_str()),
                        Some("islune-plugin")
                    )
                {
                    continue;
                }
                let Ok(manifest) = installer::catalog_manifest(&path) else {
                    continue;
                };
                if !super::manifest::supports_platform(manifest.platforms.as_deref()) {
                    continue;
                }
                // Untrusted metadata may be previewed, but a reserved identity must
                // authenticate before it is shown as an available local package.
                if publisher::reserved(&manifest.id)
                    && !self.inspect(&path).is_ok_and(|entry| entry.managed)
                {
                    continue;
                }
                let version = semver::Version::parse(&manifest.version)
                    .map_err(|_| invalid("插件版本无效"))?;
                let id = manifest.id.clone();
                let package = serde_json::json!({"manifest": manifest, "path": path});
                let latest = third_party
                    .entry(id)
                    .or_insert_with(|| (version.clone(), package.clone()));
                if version > latest.0 {
                    *latest = (version, package);
                }
            }
        }
        Ok(serde_json::json!({
            "allowThirdParty": allow_third_party,
            "catalog": self.catalog_entries()?,
            "thirdParty": third_party.into_values().map(|(_, package)| package).collect::<Vec<_>>(),
        }))
    }

    /// Android uses the system picker, so it only needs the local receipts and
    /// must not scan or disclose the desktop market directory.
    pub(crate) fn catalog_entries(&self) -> CoreResult<Vec<Value>> {
        let mut listed = self.database.distribution_catalog()?;
        listed.retain(|entry| {
            entry["installed"] == true
                || entry["id"].as_str().is_some_and(|id| {
                    self.root
                        .join(".offline")
                        .join(id)
                        .join("manifest.json")
                        .is_file()
                })
        });
        Ok(listed)
    }

    pub fn available_updates(&self) -> CoreResult<Value> {
        let catalog = self.market_catalog()?;
        let installed = self.database.plugin_list()?;
        let mut updates = serde_json::Map::new();
        for package in catalog["thirdParty"].as_array().into_iter().flatten() {
            let manifest = &package["manifest"];
            let Some(installed_plugin) =
                installed.as_array().into_iter().flatten().find(|plugin| {
                    plugin["id"] == manifest["id"]
                        && plugin["dbNamespace"] == manifest["dbNamespace"]
                })
            else {
                continue;
            };
            if let (Some(id), Some(version), Some(current)) = (
                manifest["id"].as_str(),
                manifest["version"]
                    .as_str()
                    .and_then(|value| semver::Version::parse(value).ok()),
                installed_plugin["version"]
                    .as_str()
                    .and_then(|value| semver::Version::parse(value).ok()),
            ) && version > current
            {
                updates.insert(
                    id.into(),
                    serde_json::json!({"version": version.to_string(), "path": package["path"]}),
                );
            }
        }
        Ok(Value::Object(updates))
    }

    #[cfg(any(test, target_os = "android"))]
    pub fn install(
        &self,
        package_path: &Path,
        granted_permissions: &[String],
        allow_unsigned: bool,
    ) -> CoreResult<PluginManifest> {
        self.install_reviewed(package_path, granted_permissions, allow_unsigned, None)
    }

    pub(crate) fn install_reviewed(
        &self,
        package_path: &Path,
        granted_permissions: &[String],
        allow_unsigned: bool,
        expected_digest: Option<&str>,
    ) -> CoreResult<PluginManifest> {
        let _guard = self.lifecycle.lock().map_err(lock_error)?;
        self.recover_installations()?;
        let package = self.prepare(package_path)?;
        if expected_digest.is_some_and(|digest| digest != package.inspection.sha256) {
            return Err(invalid("插件包已变化，请重新检查后安装"));
        }
        if package.inspection.signature == "unsigned" && !allow_unsigned {
            return Err(CoreError::new(
                "UNSIGNED_PLUGIN",
                "请确认未签名插件的来源后再安装",
            ));
        }
        self.commit_reviewed(&package, granted_permissions)
    }

    pub(crate) fn install_reviewed_catalog(
        &self,
        package_path: &Path,
        expected: ExpectedPackage<'_>,
        grants: &[String],
    ) -> CoreResult<PluginManifest> {
        let _guard = self.lifecycle.lock().map_err(lock_error)?;
        self.recover_installations()?;
        let package = self.prepare(package_path)?;
        if !package.inspection.managed || !expected.matches(&package.inspection) {
            return Err(invalid("插件安装包与签名目录不符"));
        }
        self.commit_reviewed(&package, grants)
    }

    fn commit_reviewed(
        &self,
        package: &installer::PreparedPackage,
        grants: &[String],
    ) -> CoreResult<PluginManifest> {
        permissions::validate_grants(&package.inspection.manifest.permissions, grants)?;
        self.check_install(&package.inspection, InstallIntent::Explicit)?;
        self.commit_package(package, grants, |_| {})
    }

    pub(crate) fn install_catalog_package(
        &self,
        package_path: &Path,
        expected: ExpectedPackage<'_>,
        progress: impl Fn(u8),
    ) -> CoreResult<bool> {
        self.install_release(package_path, &publisher::SOURCE, expected, progress)
    }

    pub(crate) fn install_release(
        &self,
        package_path: &Path,
        source: &publisher::Distribution,
        expected: ExpectedPackage<'_>,
        progress: impl Fn(u8),
    ) -> CoreResult<bool> {
        let _guard = self.lifecycle.lock().map_err(lock_error)?;
        self.recover_installations()?;
        if !self.matches_source(expected.id, source)?
            || (source != &*publisher::SOURCE && !self.update_sources()?.contains(source))
        {
            return Err(invalid("插件更新源未获得授权"));
        }
        progress(10);
        let package = self.prepare(package_path)?;
        let signer_matches = if source == &*publisher::SOURCE {
            package.inspection.managed
        } else {
            package.inspection.signature == format!("verified:{}", source.key_id)
                && package.inspection.signer_key.as_ref() == Some(&source.public_key)
        };
        if !signer_matches || !expected.matches(&package.inspection) {
            return Err(invalid("插件安装包与目录发布清单不符"));
        }
        self.install_with_saved_permissions(&package, InstallIntent::Background, progress)
    }

    fn install_with_saved_permissions(
        &self,
        package: &installer::PreparedPackage,
        intent: InstallIntent,
        progress: impl Fn(u8),
    ) -> CoreResult<bool> {
        let manifest = &package.inspection.manifest;
        let mut grants = match self.check_install(&package.inspection, intent)? {
            InstallPlan::Skip => return Ok(false),
            InstallPlan::Existing => self.database.plugin_permissions(&manifest.id)?,
            InstallPlan::New => permissions::initial_grants(&manifest.permissions),
        };
        grants.retain(|grant| manifest.permissions.contains(grant));
        self.commit_package(package, &grants, progress)?;
        Ok(true)
    }

    fn check_install(
        &self,
        package: &PackageInspection,
        intent: InstallIntent,
    ) -> CoreResult<InstallPlan> {
        let manifest = &package.manifest;
        let Some(old) = self.database.plugin_install_record(&manifest.id)? else {
            if intent == InstallIntent::Restore {
                return Err(invalid("插件没有可恢复的安装记录"));
            }
            return Ok(InstallPlan::New);
        };
        if old.managed != package.managed {
            return Err(invalid("更新包来源与已安装插件不符"));
        }
        if let Some(receipt) = self.database.package_receipt(&manifest.id)?
            && (receipt.signature != package.signature || receipt.signer_key != package.signer_key)
            && (receipt.signature != "unsigned" || intent != InstallIntent::Explicit)
            // Only a newly verified official package may switch between our two pinned keys.
            && !(package.managed && publisher::official_receipt(&receipt))
        {
            return Err(invalid("更新包与原安装包的签名者不一致"));
        }
        if !old.installed && intent == InstallIntent::Background {
            return Ok(InstallPlan::Skip);
        }
        if intent == InstallIntent::Restore && (old.installed || old.version != manifest.version) {
            return Err(invalid("恢复包与已卸载插件版本不符"));
        }
        let next =
            semver::Version::parse(&manifest.version).map_err(|_| invalid("插件版本无效"))?;
        if old.namespace != manifest.db_namespace {
            return Err(invalid("升级不可更改数据库命名空间"));
        }
        let previous =
            semver::Version::parse(&old.version).map_err(|_| invalid("已安装版本无效"))?;
        // Built-ins predating signed packages had an unrelated version sequence.
        // The publisher, namespace and independent data version are still checked.
        let adopt_builtin =
            old.legacy_builtin && package.managed && intent == InstallIntent::Explicit;
        if (next < previous && !adopt_builtin) || (old.installed && next == previous) {
            return if intent == InstallIntent::Background {
                Ok(InstallPlan::Skip)
            } else {
                Err(invalid("更新必须使用高于已安装版本的版本号"))
            };
        }
        Ok(InstallPlan::Existing)
    }

    fn commit_package(
        &self,
        package: &installer::PreparedPackage,
        granted_permissions: &[String],
        progress: impl Fn(u8),
    ) -> CoreResult<PluginManifest> {
        let manifest = &package.inspection.manifest;
        let manifest_json: Value =
            serde_json::from_slice(&fs::read(package.staging.path().join("manifest.json"))?)?;
        progress(45);
        let instance = ExtismHost::load(
            fs::read(package.staging.path().join(&manifest.entrypoints.wasm))?,
            manifest.id.clone(),
            self.bridge.clone(),
        )?;
        progress(75);
        let destination = self.root.join(&manifest.id);
        let rollback_name = format!("{}-{}", manifest.id, uuid::Uuid::new_v4());
        let rollback = self.root.join(".rollback").join(&rollback_name);
        let journal_path = self
            .root
            .join(".journal")
            .join(format!("{}.json", manifest.id));
        let journal = InstallJournal {
            id: manifest.id.clone(),
            version: manifest.version.clone(),
            old_exists: destination.exists(),
            rollback_name,
            operation: "install".into(),
        };
        self.deactivate(&manifest.id)?;
        installer::write_journal(&journal_path, &journal)?;
        if journal.old_exists {
            installer::move_entry(&destination, &rollback)?;
        }
        if let Err(error) = installer::move_entry(package.staging.path(), &destination) {
            // The rename may have succeeded before the directory flush failed.
            self.recover_installations()?;
            return Err(error);
        }
        self._procedures.invalidate(&manifest.id)?;
        let registration = self.database.register_inner(
            &manifest_json,
            &package.schema,
            Some(granted_permissions),
            package.settings.as_ref(),
            crate::core::database::Registration {
                managed: package.inspection.managed,
                receipt: Some(&package.receipt),
                restored_state: None,
            },
        );
        if let Err(error) = registration {
            installer::safe_remove_directory(&self.root, &destination)?;
            if journal.old_exists {
                installer::move_entry(&rollback, &destination)?;
            }
            // A failing migration may already have loaded the staged engine.
            // Never reuse it against the restored package and rolled-back schema.
            self._procedures.invalidate(&manifest.id)?;
            installer::remove_journal(&journal_path)?;
            return Err(error);
        }
        self.instances
            .lock()
            .map_err(lock_error)?
            .insert(manifest.id.clone(), instance);
        self.clear_bindings_and_errors(&manifest.id)?;
        self.refresh_registry()?;
        // The database commit is authoritative. Cleanup can be retried during startup.
        if let Err(error) = self
            .finish_files(&journal, &rollback)
            .and_then(|()| installer::remove_journal(&journal_path))
        {
            log::warn!("Plugin install cleanup deferred: {error}");
        }
        // A device may have synced records before the package was installed.
        // Materialize those records on all install paths, including local
        // Android packages. Failed retries cannot undo a committed install.
        if let Err(error) = self.database.replay_pending_plugin(Some(&manifest.id)) {
            log::warn!(
                "Deferred plugin records will retry during sync: {}",
                error.code
            );
        }
        progress(100);
        Ok(manifest.clone())
    }

    pub fn list(&self) -> CoreResult<Value> {
        let mut plugins = self.database.plugin_list()?;
        let errors = self.errors.lock().map_err(lock_error)?;
        if let Some(items) = plugins.as_array_mut() {
            for item in items {
                if let Some(error) = item["id"].as_str().and_then(|id| errors.get(id)) {
                    item["runtimeError"] = serde_json::to_value(error)?;
                }
            }
        }
        Ok(plugins)
    }

    fn deactivate(&self, id: &str) -> CoreResult<()> {
        if let Some(instance) = self.instances.lock().map_err(lock_error)?.get_mut(id)
            && let Err(error) = instance.deactivate()
        {
            log::warn!("Plugin {id} deactivate failed: {error}");
        }
        Ok(())
    }

    fn release_runtime(&self, id: &str) -> CoreResult<()> {
        self._procedures.invalidate(id)?;
        self.instances.lock().map_err(lock_error)?.remove(id);
        self.clear_bindings_and_errors(id)
    }

    fn clear_bindings_and_errors(&self, id: &str) -> CoreResult<()> {
        self.bindings
            .lock()
            .map_err(lock_error)?
            .retain(|_, b| b.plugin_id != id);
        self.errors.lock().map_err(lock_error)?.remove(id);
        Ok(())
    }

    fn development_signed(&self, id: &str) -> CoreResult<bool> {
        Ok(publisher::owns(id)
            && self.database.package_receipt(id)?.is_some_and(|receipt| {
                receipt.signature == format!("verified:{}", publisher::DEVELOPMENT_KEY_ID)
            }))
    }

    pub(crate) fn set_developer_mode(&self, enabled: bool) -> CoreResult<()> {
        // Serialize a trust change with installs, offline restores and plugin activation.
        let _guard = self.lifecycle.lock().map_err(lock_error)?;
        if enabled {
            return self.database.set_setting(
                crate::core::database::settings::DEVELOPER_MODE,
                Value::Bool(true),
            );
        }
        let plugins = self
            .database
            .enabled_plugins_signed_by(publisher::DEVELOPMENT_KEY_ID)?;
        for id in &plugins {
            self.deactivate(id)?;
        }
        self.database.disable_developer_mode(&plugins)?;
        for id in &plugins {
            self.release_runtime(id)?;
        }
        if !plugins.is_empty() {
            self.refresh_registry()?;
        }
        Ok(())
    }

    pub fn set_enabled(&self, id: &str, enabled: bool) -> CoreResult<()> {
        let _guard = self.lifecycle.lock().map_err(lock_error)?;
        if enabled && self.development_signed(id)? && !self.database.developer_mode()? {
            return Err(publisher::signature_error(
                "此插件使用开发签名，请先开启开发者模式",
            ));
        }
        if !enabled {
            self.deactivate(id)?;
        }
        self.database.set_plugin_enabled(id, enabled)?;
        if !enabled {
            self.release_runtime(id)?;
        }
        self.refresh_registry()
    }

    pub fn set_permissions(&self, id: &str, grants: &[String]) -> CoreResult<()> {
        let _guard = self.lifecycle.lock().map_err(lock_error)?;
        let installed = self.database.plugin_list()?;
        let plugin = installed
            .as_array()
            .and_then(|items| items.iter().find(|plugin| plugin["id"] == id))
            .ok_or_else(|| CoreError::new("PLUGIN_NOT_FOUND", "插件尚未安装"))?;
        let requested = plugin["permissions"]
            .as_array()
            .map(|items| {
                items
                    .iter()
                    .filter_map(Value::as_str)
                    .map(str::to_string)
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default();
        permissions::validate_grants(&requested, grants)?;
        self.database.set_plugin_permissions(id, grants)?;
        self.instances.lock().map_err(lock_error)?.remove(id);
        Ok(())
    }

    pub fn uninstall(&self, id: &str, purge: bool) -> CoreResult<()> {
        let _guard = self.lifecycle.lock().map_err(lock_error)?;
        self.recover_installations()?;
        safe_relative_path(id)?;
        if id.contains('/') || id.starts_with('.') {
            return Err(invalid("插件 ID 无效"));
        }
        let record = self
            .database
            .plugin_install_record(id)?
            .filter(|record| record.installed)
            .ok_or_else(|| CoreError::new("PLUGIN_NOT_FOUND", "插件尚未安装"))?;
        self.deactivate(id)?;
        let destination = self.root.join(id);
        let has_files = destination.exists();
        let rollback_name = format!("{}-{}", id, uuid::Uuid::new_v4());
        let rollback = self.root.join(".rollback").join(&rollback_name);
        let journal_path = self.root.join(".journal").join(format!("{id}.json"));
        let cache = has_files && self.database.package_receipt(id)?.is_some();
        let journal = InstallJournal {
            id: id.into(),
            version: record.version,
            old_exists: has_files,
            rollback_name,
            operation: if cache {
                "uninstall-cache"
            } else {
                "uninstall"
            }
            .into(),
        };
        installer::write_journal(&journal_path, &journal)?;
        if has_files {
            installer::move_entry(&destination, &rollback)?;
        }
        if let Err(error) = self.database.remove_plugin(id, purge) {
            if has_files {
                installer::move_entry(&rollback, &destination)?;
            }
            installer::remove_journal(&journal_path)?;
            return Err(error);
        }
        self.release_runtime(id)?;
        self.refresh_registry()?;
        if let Err(error) = self
            .finish_files(&journal, &rollback)
            .and_then(|()| installer::remove_journal(&journal_path))
        {
            log::warn!("Plugin uninstall cleanup deferred: {error}");
        }
        Ok(())
    }

    fn finish_files(&self, journal: &InstallJournal, rollback: &Path) -> CoreResult<()> {
        if matches!(journal.operation.as_str(), "uninstall" | "uninstall-cache") {
            let data = self.root.parent().ok_or_else(|| invalid("插件目录无效"))?;
            self.database.finish_plugin_data_purge(data, &journal.id)?;
        }
        let cached = self.root.join(".offline").join(&journal.id);
        if journal.operation == "uninstall-cache" {
            if rollback.exists() {
                installer::safe_remove_directory(&self.root, &cached)?;
                installer::move_entry(rollback, &cached)?;
            }
        } else {
            installer::safe_remove_directory(&self.root, rollback)?;
            installer::safe_remove_directory(&self.root, &cached)?;
        }
        Ok(())
    }

    pub fn restore_catalog(&self, id: &str) -> CoreResult<()> {
        let _guard = self.lifecycle.lock().map_err(lock_error)?;
        self.recover_installations()?;
        let record = self
            .database
            .plugin_install_record(id)?
            .filter(|r| !r.installed)
            .ok_or_else(|| CoreError::new("PLUGIN_NOT_FOUND", "未找到已卸载的目录插件"))?;
        if !record.managed
            && self.database.get_setting("ui.pluginPreferences")?["allowThirdParty"] != true
        {
            return Err(CoreError::new(
                "THIRD_PARTY_DISABLED",
                "本地插件包安装已关闭",
            ));
        }
        let receipt = self
            .database
            .package_receipt(id)?
            .ok_or_else(|| invalid("离线插件缺少安装凭据"))?;
        let package = installer::prepare_cached(
            &self.root.join(".offline").join(id),
            &receipt,
            &self.root.join(".staging"),
            &*self.trusted_keys.read().map_err(lock_error)?,
            self.database.developer_mode()?,
        )?;
        if package.inspection.manifest.id != id {
            return Err(invalid("恢复包与目录发布者身份不匹配"));
        }
        self.install_with_saved_permissions(&package, InstallIntent::Restore, |_| {})?;
        Ok(())
    }

    pub fn invoke(&self, id: &str, entrypoint: &str, payload: Value) -> CoreResult<Value> {
        let _guard = self.lifecycle.lock().map_err(lock_error)?;
        self.recover_installations()?;
        permissions::check_enabled(&self.database, id)?;
        let (wasm, is_ui) = self
            .bridge
            .registry
            .lock()
            .map_err(lock_error)?
            .wasm_entry(id, entrypoint)
            .ok_or_else(|| CoreError::new("ENTRYPOINT_DENIED", "插件入口未在清单中声明"))?;
        let mut instances = self.instances.lock().map_err(lock_error)?;
        if !instances.contains_key(id) {
            instances.insert(
                id.into(),
                ExtismHost::load(
                    fs::read(self.root.join(id).join(&wasm))?,
                    id.into(),
                    self.bridge.clone(),
                )?,
            );
        }
        let result = instances
            .get_mut(id)
            .ok_or_else(|| invalid("插件未加载"))?
            .call(entrypoint, &payload);
        match result {
            Ok(value) => {
                if is_ui {
                    validate_ui(&value)?;
                }
                self.errors.lock().map_err(lock_error)?.remove(id);
                Ok(value)
            }
            Err(error) => {
                self.errors
                    .lock()
                    .map_err(lock_error)?
                    .insert(id.into(), error.clone());
                instances.remove(id);
                Err(error)
            }
        }
    }

    pub fn has_page(&self, path: &str) -> CoreResult<bool> {
        Ok(self
            .bridge
            .registry
            .lock()
            .map_err(lock_error)?
            .has_page(path))
    }

    pub fn contributions(&self) -> CoreResult<Value> {
        Ok(self
            .bridge
            .registry
            .lock()
            .map_err(lock_error)?
            .contributions())
    }

    pub(crate) fn has_binding(&self, label: &str, id: &str) -> bool {
        self.bindings
            .lock()
            .is_ok_and(|bindings| bindings.get(label).is_some_and(|b| b.plugin_id == id))
    }

    pub fn bind_window(&self, label: &str, id: &str) -> CoreResult<String> {
        let _guard = self.lifecycle.lock().map_err(lock_error)?;
        permissions::check_enabled(&self.database, id)?;
        self.read_manifest(id)?;
        if !label.starts_with("plugin-") || label.len() > 128 {
            return Err(invalid("插件窗口标识无效"));
        }
        let token = uuid::Uuid::new_v4().to_string();
        self.bindings.lock().map_err(lock_error)?.insert(
            label.into(),
            WindowBinding {
                plugin_id: id.into(),
                token: token.clone(),
                period: Instant::now(),
                requests: 0,
            },
        );
        Ok(token)
    }

    pub fn unbind_window(&self, label: &str) -> CoreResult<()> {
        self.bindings.lock().map_err(lock_error)?.remove(label);
        Ok(())
    }

    pub fn invoke_bound(
        &self,
        label: &str,
        token: &str,
        entrypoint: &str,
        payload: Value,
    ) -> CoreResult<Value> {
        permissions::bounded_json(&payload)?;
        let id = self.bound_identity(label, token)?;
        self.invoke_surface(&id, entrypoint, payload)
    }

    pub(crate) fn invoke_surface(
        &self,
        id: &str,
        entrypoint: &str,
        payload: Value,
    ) -> CoreResult<Value> {
        permissions::bounded_json(&payload)?;
        // Dotted names cannot collide with a guest export. Use exactly the same
        // permission and payload checks as WASM, with the window's bound identity.
        if entrypoint == "host.request" {
            let operation = payload["operation"].as_str().unwrap_or_default();
            if !matches!(
                operation.split_once('.'),
                Some((
                    "database"
                        | "storage"
                        | "settings"
                        | "resources"
                        | "events"
                        | "scheduler"
                        | "pluginData",
                    _
                ))
            ) {
                return Err(CoreError::new(
                    "UNSUPPORTED_OPERATION",
                    "此接口不支持窗口调用",
                ));
            }
            let result = self
                .bridge
                .dispatch(id, &serde_json::to_string(&payload)?)?;
            return Ok(serde_json::from_str(&result)?);
        }
        self.invoke(id, entrypoint, payload)
    }

    pub(crate) fn bound_identity(&self, label: &str, token: &str) -> CoreResult<String> {
        let id = {
            let mut bindings = self.bindings.lock().map_err(lock_error)?;
            let binding = bindings
                .get_mut(label)
                .ok_or_else(|| CoreError::new("UNAUTHENTICATED", "插件窗口未认证"))?;
            if binding.token != token {
                return Err(CoreError::new("UNAUTHENTICATED", "插件窗口凭据无效"));
            }
            if binding.period.elapsed() > Duration::from_secs(1) {
                binding.period = Instant::now();
                binding.requests = 0;
            }
            binding.requests += 1;
            if binding.requests > 30 {
                return Err(CoreError::new("RATE_LIMITED", "插件窗口请求过于频繁"));
            }
            binding.plugin_id.clone()
        };
        Ok(id)
    }

    pub fn ui_asset(&self, id: &str, relative: &str) -> CoreResult<PathBuf> {
        permissions::check_enabled(&self.database, id)?;
        self.read_manifest(id)?;
        safe_relative_path(relative)?;
        if !relative.starts_with("ui/") {
            return Err(CoreError::new(
                "PERMISSION_DENIED",
                "只允许访问插件 UI 目录",
            ));
        }
        let base = self.root.join(id).join("ui").canonicalize()?;
        let asset = self.root.join(id).join(relative).canonicalize()?;
        if !asset.starts_with(base) || !asset.is_file() {
            return Err(CoreError::new("PERMISSION_DENIED", "插件资源路径无效"));
        }
        Ok(asset)
    }

    fn read_manifest(&self, id: &str) -> CoreResult<PluginManifest> {
        safe_relative_path(id)?;
        if id.contains('/') || id.starts_with('.') {
            return Err(invalid("插件 ID 无效"));
        }
        PluginManifest::parse(&fs::read(self.root.join(id).join("manifest.json"))?)
    }

    pub(crate) fn reload_after_restore(&self) -> CoreResult<()> {
        let _guard = self.lifecycle.lock().map_err(lock_error)?;
        self._procedures.clear()?;
        self.bindings.lock().map_err(lock_error)?.clear();
        self.instances.lock().map_err(lock_error)?.clear();
        self.errors.lock().map_err(lock_error)?.clear();
        self.quarantine_missing_packages()?;
        self.refresh_registry()
    }

    // Run only after crash recovery has reconciled an interrupted file swap.
    // Without the installed engine an old registry must not accept sync writes
    // or be allowed to run maintenance. Preserve data, grants and signer receipt.
    fn quarantine_missing_packages(&self) -> CoreResult<()> {
        if let Some(plugins) = self.database.plugin_list()?.as_array() {
            for plugin in plugins {
                let Some(id) = plugin["id"].as_str() else {
                    continue;
                };
                if !plugin["entrypoints"]["wasm"].is_string() {
                    continue;
                }
                let valid = self.read_manifest(id).is_ok_and(|manifest| {
                    manifest.id == id
                        && plugin["version"] == manifest.version
                        && plugin["dbNamespace"] == manifest.db_namespace
                        && plugin["entrypoints"]["wasm"] == manifest.entrypoints.wasm
                        && self
                            .root
                            .join(id)
                            .join(&manifest.entrypoints.wasm)
                            .is_file()
                });
                if !valid {
                    log::warn!("Plugin {id} is missing or inconsistent. Keeping its data offline.");
                    self.database.remove_plugin(id, false)?;
                }
            }
        }
        Ok(())
    }

    fn refresh_registry(&self) -> CoreResult<()> {
        let mut registry = self.bridge.registry.lock().map_err(lock_error)?;
        *registry = ContributionRegistry::default();
        if let Some(plugins) = self.database.plugin_list()?.as_array() {
            for plugin in plugins {
                if plugin["enabled"] == true
                    && let Some(id) = plugin["id"].as_str()
                    && self.root.join(id).join("manifest.json").is_file()
                {
                    match self.read_manifest(id) {
                        Ok(manifest) => registry.register(manifest),
                        Err(error) => log::warn!("Skipped plugin {id}: {error}"),
                    }
                }
            }
        }
        Ok(())
    }

    fn recover_installations(&self) -> CoreResult<()> {
        let mut entries = fs::read_dir(self.root.join(".journal"))?.peekable();
        if entries.peek().is_none() {
            return Ok(());
        }
        let plugins = self.database.plugin_list()?;
        for file in entries {
            let path = file?.path();
            if path.extension().and_then(|s| s.to_str()) != Some("json") {
                continue;
            }
            let journal: InstallJournal = match serde_json::from_slice(&fs::read(&path)?) {
                Ok(journal) => journal,
                Err(error) if error.is_eof() => {
                    // Earlier clients wrote JSON in place before moving any files.
                    // Preserve a torn write without inferring a rollback path from it.
                    // Startup independently checks each package against the database.
                    let saved = path.with_extension(format!("{}.incomplete", uuid::Uuid::new_v4()));
                    installer::move_entry(&path, &saved)?;
                    log::warn!("Preserved an incomplete plugin installation journal");
                    continue;
                }
                Err(error) => return Err(error.into()),
            };
            safe_relative_path(&journal.id)?;
            safe_relative_path(&journal.rollback_name)?;
            if journal.id.contains('/')
                || journal.rollback_name.contains('/')
                || journal.id.starts_with('.')
                || journal.rollback_name.starts_with('.')
            {
                return Err(invalid("插件恢复记录路径无效"));
            }
            let current = self.root.join(&journal.id);
            let old = self.root.join(".rollback").join(&journal.rollback_name);
            let database_plugin = plugins
                .as_array()
                .and_then(|items| items.iter().find(|p| p["id"] == journal.id));
            let installed =
                database_plugin.is_some_and(|p| p["installed"].as_bool().unwrap_or(true));
            let committed = if matches!(journal.operation.as_str(), "uninstall" | "uninstall-cache")
            {
                !installed
            } else {
                installed && database_plugin.is_some_and(|p| p["version"] == journal.version)
            };
            if committed {
                self.finish_files(&journal, &old)?;
            } else if old.exists() {
                installer::safe_remove_directory(&self.root, &current)?;
                installer::move_entry(&old, &current)?;
            } else if !journal.old_exists {
                installer::safe_remove_directory(&self.root, &current)?;
            }
            installer::remove_journal(&path)?;
        }
        Ok(())
    }
}
