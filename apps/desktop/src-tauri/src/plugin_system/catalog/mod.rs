mod market;
mod release;
pub use market::*;

use crate::{
    core::{
        error::{CoreError, CoreResult},
        plugin::{PluginManager, installer::MAX_ARCHIVE_BYTES, publisher},
    },
    state::AppState,
    storage_maintenance::Activity,
};
use reqwest::{Client, Response, Url};
use semver::{Version, VersionReq};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, HashSet},
    io::Write,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, Manager, State};

const STATUS_EVENT: &str = "catalog-plugin-update-status";
const MAX_MANIFEST: u64 = 1024 * 1024;

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Changes {
    added: Vec<String>,
    fixed: Vec<String>,
    other: Vec<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Package {
    id: String,
    name: String,
    version: Version,
    system_version: String,
    #[serde(
        default,
        deserialize_with = "crate::core::plugin::manifest::deserialize_platforms",
        skip_serializing_if = "Option::is_none"
    )]
    platforms: Option<Vec<crate::core::plugin::manifest::Platform>>,
    host_version_range: VersionReq,
    #[serde(skip)]
    minimum_host_version: Option<Version>,
    asset: String,
    size: u64,
    sha256: String,
    changes: Changes,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    changes_en: Option<Changes>,
}

impl Package {
    fn expected(&self) -> crate::core::plugin::manager::ExpectedPackage<'_> {
        crate::core::plugin::manager::ExpectedPackage {
            id: &self.id,
            version: &self.version,
            digest: &self.sha256,
            system: &self.system_version,
            platforms: self.platforms.as_deref(),
        }
    }

    fn updates(&self, current: &Version) -> bool {
        self.version > *current
    }

    fn supports_host(&self, host: &Version) -> bool {
        if !crate::core::plugin::manifest::supports_system(&self.system_version)
            || !crate::core::plugin::manifest::supports_platform(self.platforms.as_deref())
        {
            return false;
        }
        if let Some(minimum) = &self.minimum_host_version {
            return *minimum == Version::new(0, 0, 0)
                || host >= minimum
                || (host.pre.as_str().starts_with("beta.")
                    && Version::new(host.major, host.minor, host.patch) >= *minimum);
        }
        // Stable-only ranges describe the target version's plugin API on the beta channel.
        self.host_version_range.matches(host)
            || (host.pre.as_str().starts_with("beta.")
                && self
                    .host_version_range
                    .comparators
                    .iter()
                    .all(|item| item.pre.is_empty())
                && self
                    .host_version_range
                    .matches(&Version::new(host.major, host.minor, host.patch)))
    }
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Manifest {
    schema_version: u32,
    release_tag: String,
    date: String,
    plugins: Vec<Package>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Candidate {
    #[serde(flatten)]
    package: Package,
    current_version: Version,
    #[serde(skip)]
    url: Url,
    #[serde(skip)]
    source: publisher::Distribution,
}

#[derive(Deserialize)]
pub struct Selection {
    id: String,
    version: Version,
}

#[derive(Deserialize)]
struct Release {
    tag_name: String,
    draft: bool,
    prerelease: bool,
    assets: Vec<Asset>,
}

#[derive(Deserialize)]
struct Asset {
    name: String,
    browser_download_url: Url,
    size: u64,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
enum Stage {
    Queued,
    Downloading,
    Installing,
    Succeeded,
    Skipped,
    Failed,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Item {
    update: Candidate,
    stage: Stage,
    progress: u8,
    error: Option<String>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Batch {
    working: bool,
    items: Vec<Item>,
}

#[derive(Default)]
struct Scan {
    fetched: Option<Instant>,
    candidates: Vec<Candidate>,
}

#[derive(Default)]
pub struct CatalogUpdates {
    market: market::Market,
    scan: tokio::sync::Mutex<Scan>,
    batch: Mutex<Option<Batch>>,
}

fn failure(message: &str) -> CoreError {
    CoreError::new("CATALOG_PLUGIN_UPDATE", message)
}

/// Load a signed test catalog explicitly requested by a debug process.
pub fn install_test_catalog(
    app: &AppHandle,
    db: &crate::core::database::Database,
    plugins: &PluginManager,
) -> CoreResult<()> {
    // Integration-test fixture only. Desktop installers never provision plugin packages.
    if !cfg!(debug_assertions) {
        return Ok(());
    }
    let Some(directory) = std::env::var_os("ISLUNE_PLUGIN_CATALOG_DIR").map(PathBuf::from) else {
        return Ok(());
    };
    let bytes = std::fs::read(directory.join("manifest.json"))?;
    if bytes.len() as u64 > MAX_MANIFEST {
        return Err(failure("目录发布清单超过大小限制"));
    }
    publisher::SOURCE.verify(
        &bytes,
        &std::fs::read_to_string(directory.join("manifest.json.sig"))?,
        db.developer_mode()?,
    )?;
    let value: serde_json::Value = serde_json::from_slice(&bytes)?;
    let catalog = if value["schemaVersion"] == 2 {
        Some(std::fs::read(directory.join(&publisher::SOURCE.catalog))?)
    } else {
        None
    };
    let manifest = release::parse_manifest(value, catalog.as_deref(), None)?;
    let mut pending = Vec::new();
    for package in manifest.plugins {
        if !package.supports_host(&app.package_info().version) {
            continue;
        }
        let record = db.plugin_install_record(&package.id)?;
        if let Some(record) = &record {
            if !record.installed {
                continue;
            }
            let version =
                Version::parse(&record.version).map_err(|_| failure("已安装的插件版本格式无效"))?;
            if !package.updates(&version) {
                continue;
            }
        }
        pending.push(package);
    }
    for package in pending {
        let path = directory.join(&package.asset);
        let result = plugins.install_catalog_package(&path, package.expected(), |_| {});
        if let Err(error) = result {
            log::error!("Could not install test plugin {}: {error}", package.id);
            return Err(error);
        }
    }
    Ok(())
}

fn network(error: reqwest::Error) -> CoreError {
    log::warn!("Plugin download error: {}", error.without_url());
    failure("无法连接目录插件发布页，请稍后重试")
}

fn client() -> CoreResult<Client> {
    {
        #[cfg(target_os = "android")]
        let builder = crate::android::network::client()?;
        #[cfg(not(target_os = "android"))]
        let builder = Client::builder();
        builder
    }
    .user_agent("Islune Plugin System")
    .connect_timeout(Duration::from_secs(10))
    .read_timeout(Duration::from_secs(30))
    .timeout(Duration::from_secs(300))
    .redirect(reqwest::redirect::Policy::custom(|step| {
        if step.previous().len() < 5
            && step.url().scheme() == "https"
            && matches!(
                step.url().host_str(),
                Some(
                    "github.com"
                        | "api.github.com"
                        | "release-assets.githubusercontent.com"
                        | "objects.githubusercontent.com"
                )
            )
        {
            step.follow()
        } else {
            step.error("Untrusted GitHub redirect")
        }
    }))
    .build()
    .map_err(network)
}

async fn request(client: &Client, url: Url) -> CoreResult<Response> {
    client
        .get(url)
        .send()
        .await
        .map_err(network)?
        .error_for_status()
        .map_err(network)
}

async fn read(mut response: Response, max: u64) -> CoreResult<Vec<u8>> {
    if response.content_length().is_some_and(|length| length > max) {
        return Err(failure("目录发布元数据超过大小限制"));
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(network)? {
        if bytes.len() as u64 + chunk.len() as u64 > max {
            return Err(failure("目录发布元数据超过大小限制"));
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

fn validate_manifest(
    manifest: &Manifest,
    tag: &str,
    source: &publisher::Distribution,
) -> CoreResult<()> {
    let expected_tag = format!("plugins-{}", manifest.date);
    if !matches!(manifest.schema_version, 1 | 2)
        || tag != manifest.release_tag
        || tag != expected_tag
        || chrono::NaiveDate::parse_from_str(&manifest.date, "%Y-%m-%d").is_err()
        || manifest.plugins.is_empty()
        || manifest.plugins.len() > 512
    {
        return Err(failure("目录发布清单的格式或批次无效"));
    }
    let mut ids = HashSet::new();
    for package in &manifest.plugins {
        if !source.accepts(&package.id)
            || !ids.insert(&package.id)
            || package.name.trim().is_empty()
            || package.name.len() > 300
            || !package.version.pre.is_empty()
            || !package.version.build.is_empty()
            || package.asset != format!("{}-{}.islune-plugin", package.id, package.version)
            || package.size == 0
            || package.size > MAX_ARCHIVE_BYTES
            || package.sha256.len() != 64
            || !package
                .sha256
                .bytes()
                .all(|byte| byte.is_ascii_hexdigit() && !byte.is_ascii_uppercase())
        {
            return Err(failure("目录插件发布条目格式无效"));
        }
        for notes in std::iter::once(&package.changes).chain(package.changes_en.as_ref()) {
            for lines in [&notes.added, &notes.fixed, &notes.other] {
                if lines.len() > 100
                    || lines.iter().any(|line| {
                        line.trim().is_empty() || line.len() > 4000 || line.contains(['\r', '\n'])
                    })
                {
                    return Err(failure("插件更新日志格式无效"));
                }
            }
        }
    }
    Ok(())
}

fn release_asset<'a>(
    release: &'a Release,
    name: &str,
    source: &publisher::Distribution,
) -> Option<&'a Asset> {
    let asset = release.assets.iter().find(|asset| asset.name == name)?;
    let url = &asset.browser_download_url;
    let expected_path = format!(
        "/{}/releases/download/{}/{name}",
        source.repo, release.tag_name
    );
    (url.scheme() == "https"
        && url.host_str() == Some("github.com")
        && url.path().eq_ignore_ascii_case(&expected_path)
        && url.username().is_empty()
        && url.password().is_none()
        && url.query().is_none()
        && url.fragment().is_none())
    .then_some(asset)
}

async fn remote_manifest(
    client: &Client,
    release: &Release,
    source: &publisher::Distribution,
    database: &crate::core::database::Database,
) -> CoreResult<Manifest> {
    let asset = |name| {
        release_asset(release, name, source)
            .ok_or_else(|| failure("目录插件发布页缺少签名清单或插件表"))
    };
    let data = asset("manifest.json")?;
    let signature = asset("manifest.json.sig")?;
    let bytes = read(
        request(client, data.browser_download_url.clone()).await?,
        MAX_MANIFEST,
    )
    .await?;
    let signature = read(
        request(client, signature.browser_download_url.clone()).await?,
        1024,
    )
    .await?;
    source.verify(
        &bytes,
        std::str::from_utf8(&signature).map_err(|_| failure("发布签名格式无效"))?,
        database.developer_mode()?,
    )?;
    let value: serde_json::Value = serde_json::from_slice(&bytes)?;
    let catalog = if value["schemaVersion"] == 2 {
        Some(
            read(
                request(client, asset(&source.catalog)?.browser_download_url.clone()).await?,
                MAX_MANIFEST,
            )
            .await?,
        )
    } else {
        None
    };
    release::parse_for_source(value, catalog.as_deref(), Some(&release.tag_name), source)
}

async fn latest_release(
    client: &Client,
    source: &publisher::Distribution,
) -> CoreResult<Option<Release>> {
    let response = client
        .get(format!(
            "https://api.github.com/repos/{}/releases/latest",
            source.repo
        ))
        .send()
        .await
        .map_err(network)?;
    if response.status() == reqwest::StatusCode::NOT_FOUND {
        return Ok(None);
    }
    let response = response.error_for_status().map_err(network)?;
    let latest: Release = serde_json::from_slice(&read(response, 16 * MAX_MANIFEST).await?)?;
    Ok((!latest.draft && !latest.prerelease).then_some(latest))
}

#[tauri::command]
pub async fn catalog_plugin_updates_check(
    _activity: Activity,
    state: State<'_, AppState>,
    app: AppHandle,
    manual: bool,
) -> CoreResult<Vec<Candidate>> {
    let mut scan = state.catalog_updates.scan.lock().await;
    let local = state.database.plugin_list()?;
    let sources = state.plugins.update_sources().unwrap_or_else(|error| {
        // A broken optional configuration must not disable the pinned source.
        log::warn!("Ignoring invalid plugin update sources: {}", error.code);
        vec![publisher::SOURCE.clone()]
    });
    let mut local_versions = BTreeMap::new();
    for plugin in local.as_array().into_iter().flatten() {
        let Some(id) = plugin["id"].as_str() else {
            continue;
        };
        for source in &sources {
            if state.plugins.matches_source(id, source)? {
                let version = Version::parse(plugin["version"].as_str().unwrap_or_default())
                    .map_err(|_| failure("插件版本无效"))?;
                local_versions.insert(id.to_string(), (version, source));
                break;
            }
        }
    }
    if local_versions.is_empty() {
        scan.fetched = None;
        scan.candidates.clear();
        return Ok(Vec::new());
    }
    let current = |update: &Candidate| {
        local_versions
            .get(&update.package.id)
            .is_some_and(|(version, source)| {
                *source == &update.source
                    && version == &update.current_version
                    && update.package.updates(version)
            })
    };
    if !manual
        && scan
            .fetched
            .is_some_and(|time| time.elapsed() < Duration::from_secs(600))
    {
        return Ok(scan
            .candidates
            .iter()
            .filter(|candidate| current(candidate))
            .cloned()
            .collect());
    }
    let host = &app.package_info().version;
    let http = client()?;
    let mut updates = Vec::new();
    // Query independent sources concurrently. A failed feed cannot discard another publisher's updates.
    let mut scans = tokio::task::JoinSet::new();
    for source in &sources {
        if !local_versions.values().any(|(_, s)| *s == source) {
            continue;
        }
        let source = source.clone();
        let http = http.clone();
        let database = state.database.clone();
        scans.spawn(async move {
            let Some(release) = latest_release(&http, &source).await? else {
                return Ok(None);
            };
            let manifest = remote_manifest(&http, &release, &source, &database).await?;
            Ok::<_, CoreError>(Some((source, release, manifest)))
        });
    }
    let mut errors = Vec::new();
    while let Some(result) = scans.join_next().await {
        let (source, release, manifest) = match result {
            Ok(Ok(Some(data))) => data,
            Ok(Ok(None)) => continue,
            Ok(Err(error)) => {
                errors.push(error);
                continue;
            }
            Err(_) => {
                errors.push(failure("检查插件更新失败"));
                continue;
            }
        };
        for package in manifest.plugins {
            let Some((old, origin)) = local_versions.get(&package.id) else {
                continue;
            };
            if *origin != &source || !package.updates(old) || !package.supports_host(host) {
                continue;
            }
            let Some(asset) = release_asset(&release, &package.asset, &source)
                .filter(|asset| asset.size == package.size)
            else {
                errors.push(failure("目录发布清单中有缺失或大小不符的安装包"));
                continue;
            };
            updates.push(Candidate {
                package,
                current_version: old.clone(),
                url: asset.browser_download_url.clone(),
                source: source.clone(),
            });
        }
    }
    if updates.is_empty()
        && let Some(error) = errors.pop()
    {
        scan.fetched = None;
        scan.candidates.clear();
        return Err(error);
    }
    for error in errors {
        log::warn!("Plugin source update check failed: {}", error.code);
    }
    updates.sort_by(|left, right| left.package.id.cmp(&right.package.id));
    scan.candidates = updates;
    scan.fetched = Some(Instant::now());
    Ok(scan.candidates.clone())
}

#[tauri::command]
pub fn catalog_plugin_update_status(state: State<'_, AppState>) -> CoreResult<Option<Batch>> {
    Ok(state
        .catalog_updates
        .batch
        .lock()
        .map_err(|_| failure("无法读取插件更新状态"))?
        .clone())
}

fn send(app: &AppHandle, batch: &Batch) {
    let _ = app.emit_to("main", STATUS_EVENT, batch);
}

fn update_item(app: &AppHandle, index: usize, stage: Stage, progress: u8, error: Option<String>) {
    if let Some(state) = app.try_state::<AppState>()
        && let Ok(mut guard) = state.catalog_updates.batch.lock()
        && let Some(batch) = guard.as_mut()
        && let Some(item) = batch.items.get_mut(index)
    {
        item.stage = stage;
        item.progress = progress;
        item.error = error;
        send(app, batch);
    }
}

async fn download(
    http: &Client,
    url: Url,
    root: &Path,
    package: &Package,
    progress: impl Fn(u8),
) -> CoreResult<tempfile::NamedTempFile> {
    let mut response = request(http, url).await?;
    if response
        .content_length()
        .is_some_and(|length| length != package.size)
    {
        return Err(failure("下载文件的大小与发布清单不符"));
    }
    let mut file = tempfile::NamedTempFile::new_in(root)?;
    let mut received = 0u64;
    let mut percent = 0u8;
    while let Some(chunk) = response.chunk().await.map_err(network)? {
        received += chunk.len() as u64;
        if received > package.size {
            return Err(failure("下载文件的大小与发布清单不符"));
        }
        file.write_all(&chunk)?;
        let next = ((100 * received) / package.size) as u8;
        if next != percent {
            percent = next;
            progress(percent);
        }
    }
    if received != package.size {
        return Err(failure("插件下载中断，文件不完整"));
    }
    file.flush()?;
    Ok(file)
}

async fn install_one(
    app: &AppHandle,
    plugins: Arc<PluginManager>,
    root: &Path,
    http: &Client,
    index: usize,
    update: Candidate,
) -> CoreResult<bool> {
    let package = update.package;
    update_item(app, index, Stage::Downloading, 0, None);
    let file = download(http, update.url, root, &package, |percent| {
        update_item(app, index, Stage::Downloading, percent, None)
    })
    .await?;
    update_item(app, index, Stage::Installing, 0, None);
    let app = app.clone();
    crate::commands::blocking(move || {
        plugins.install_release(
            file.path(),
            &update.source,
            package.expected(),
            |progress| update_item(&app, index, Stage::Installing, progress, None),
        )
    })
    .await
}

async fn work(
    app: AppHandle,
    plugins: Arc<PluginManager>,
    root: PathBuf,
    items: Vec<(usize, Candidate)>,
    _activity: Activity,
) {
    let http = client();
    for (index, update) in items {
        let result = match &http {
            Ok(http) => install_one(&app, plugins.clone(), &root, http, index, update).await,
            Err(error) => Err(error.clone()),
        };
        match result {
            Ok(true) => {
                crate::commands::plugins::close_invalid_windows(&app);
                update_item(&app, index, Stage::Succeeded, 100, None)
            }
            Ok(false) => update_item(&app, index, Stage::Skipped, 100, None),
            Err(error) => update_item(&app, index, Stage::Failed, 0, Some(error.message)),
        }
    }
    if let Some(state) = app.try_state::<AppState>()
        && let Ok(mut guard) = state.catalog_updates.batch.lock()
        && let Some(batch) = guard.as_mut()
    {
        batch.working = false;
        send(&app, batch);
    }
    let _ = app.emit("plugins-changed", ());
}

#[tauri::command]
pub async fn catalog_plugin_update_start(
    activity: Activity,
    state: State<'_, AppState>,
    app: AppHandle,
    retry: bool,
    selected: Vec<Selection>,
) -> CoreResult<Batch> {
    let candidates = state.catalog_updates.scan.lock().await.candidates.clone();
    let mut guard = state
        .catalog_updates
        .batch
        .lock()
        .map_err(|_| failure("无法读取插件更新状态"))?;
    if guard.as_ref().is_some_and(|batch| batch.working) {
        return Err(failure("正在更新插件"));
    }
    if !retry
        && (selected.len() != candidates.len()
            || !candidates.iter().all(|candidate| {
                selected.iter().any(|item| {
                    item.id == candidate.package.id && item.version == candidate.package.version
                })
            }))
    {
        return Err(failure("可用更新已变化，请重新检查"));
    }
    let queued = |update| Item {
        update,
        stage: Stage::Queued,
        progress: 0,
        error: None,
    };
    let items: Vec<_> = match (retry, guard.as_ref()) {
        (true, Some(batch)) => batch
            .items
            .iter()
            .map(|item| {
                if item.stage == Stage::Failed {
                    queued(item.update.clone())
                } else {
                    item.clone()
                }
            })
            .collect(),
        (false, _) => candidates.into_iter().map(queued).collect(),
        _ => Vec::new(),
    };
    let tasks: Vec<_> = items
        .iter()
        .enumerate()
        .filter(|(_, item)| item.stage == Stage::Queued)
        .map(|(index, item)| (index, item.update.clone()))
        .collect();
    if tasks.is_empty() {
        return Err(failure("没有可更新的目录插件"));
    }
    let batch = Batch {
        working: true,
        items,
    };
    *guard = Some(batch.clone());
    let root = state.data_dir.join("plugins").join(".staging");
    tauri::async_runtime::spawn(work(app, state.plugins.clone(), root, tasks, activity));
    Ok(batch)
}

#[tauri::command]
pub fn catalog_plugin_update_clear(state: State<'_, AppState>) -> CoreResult<()> {
    let mut guard = state
        .catalog_updates
        .batch
        .lock()
        .map_err(|_| failure("无法读取插件更新状态"))?;
    if guard.as_ref().is_some_and(|batch| {
        batch.working
            || batch
                .items
                .iter()
                .any(|item| item.stage == Stage::Succeeded)
    }) {
        return Err(failure("插件仍在更新或等待重启"));
    }
    *guard = None;
    Ok(())
}

#[tauri::command]
pub async fn catalog_plugin_update_restart(
    app: AppHandle,
    state: State<'_, AppState>,
) -> CoreResult<()> {
    if !state
        .catalog_updates
        .batch
        .lock()
        .map_err(|_| failure("无法读取插件更新状态"))?
        .as_ref()
        .is_some_and(|batch| {
            !batch.working
                && batch
                    .items
                    .iter()
                    .any(|item| item.stage == Stage::Succeeded)
        })
    {
        return Err(failure("没有等待重启的插件更新"));
    }
    #[cfg(target_os = "android")]
    crate::android::restart(&app).await?;
    #[cfg(not(target_os = "android"))]
    app.request_restart();
    Ok(())
}

pub fn block_exit(app: &AppHandle) -> bool {
    let working = app.try_state::<AppState>().is_some_and(|state| {
        state
            .catalog_updates
            .batch
            .lock()
            .ok()
            .is_some_and(|guard| guard.as_ref().is_some_and(|batch| batch.working))
    });
    if working {
        #[cfg(not(target_os = "android"))]
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.show();
            let _ = window.set_focus();
        }
        let _ = app.emit_to("main", "catalog-plugin-update-close-blocked", ());
    }
    working
}
