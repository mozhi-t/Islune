use crate::{
    core::{
        error::{CoreError, CoreResult},
        plugin::{PluginManager, installer::MAX_ARCHIVE_BYTES, official},
    },
    state::AppState,
    storage_maintenance::Activity,
};
use reqwest::{Client, Response, Url};
use semver::{Version, VersionReq};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    io::Write,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, Manager, State};

const REPO: &str = "mozhi-t/Islune-plugins";
const STATUS_EVENT: &str = "official-plugin-update-status";
const MAX_MANIFEST: u64 = 1024 * 1024;

#[derive(Clone, Debug, Deserialize, Serialize)]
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
    host_version_range: VersionReq,
    asset: String,
    size: u64,
    sha256: String,
    changes: Changes,
}

impl Package {
    fn supports_host(&self, host: &Version) -> bool {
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
    id: u64,
    name: String,
    updated_at: String,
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
    manifests: HashMap<(u64, String, u64, String), Manifest>,
}

#[derive(Default)]
pub struct OfficialUpdates {
    scan: tokio::sync::Mutex<Scan>,
    batch: Mutex<Option<Batch>>,
}

fn failure(message: &str) -> CoreError {
    CoreError::new("OFFICIAL_PLUGIN_UPDATE", message)
}

/// Install the separately signed packages copied into the Windows bundle.
pub fn install_bundled(
    app: &AppHandle,
    data: &Path,
    db: &crate::core::database::Database,
    plugins: &PluginManager,
) -> CoreResult<()> {
    let mut directory = app
        .path()
        .resolve("official-plugins", tauri::path::BaseDirectory::Resource)
        .map_err(|_| failure("无法定位随安装器附带的官方插件"))?;
    if cfg!(debug_assertions)
        && let Some(path) = std::env::var_os("ISLUNE_OFFICIAL_PLUGIN_DIR")
    {
        directory = PathBuf::from(path);
    }
    if !directory.join("manifest.json").is_file() {
        return Ok(());
    }
    let bytes = std::fs::read(directory.join("manifest.json"))?;
    if bytes.len() as u64 > MAX_MANIFEST {
        return Err(failure("内置官方发布清单超过大小限制"));
    }
    official::verify(
        &bytes,
        &std::fs::read_to_string(directory.join("manifest.json.sig"))?,
    )?;
    let manifest: Manifest = serde_json::from_slice(&bytes)?;
    validate_manifest(&manifest, &manifest.release_tag)?;
    let mut pending = Vec::new();
    let mut legacy = false;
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
            if record.packaged
                && (version > package.version
                    || (version == package.version
                        && data
                            .join("plugins")
                            .join(&package.id)
                            .join("manifest.json")
                            .is_file()))
            {
                continue;
            }
            legacy |= !record.packaged;
        }
        pending.push(package);
    }
    if legacy {
        let backup = data
            .join("backups")
            .join("before-official-plugin-packages.db");
        if !backup.is_file() {
            let staged = backup.with_extension("in-progress");
            db.create_backup(&staged)?;
            std::fs::rename(staged, backup)?;
        }
    }
    for package in pending {
        let path = directory.join(&package.asset);
        let result = plugins.install_official_package(
            &path,
            &package.id,
            &package.version.to_string(),
            Some(&package.sha256),
            |_| {},
        );
        if let Err(error) = result {
            log::error!(
                "Could not install bundled official plugin {}: {error}",
                package.id
            );
            return Err(error);
        }
    }
    Ok(())
}

fn network(error: reqwest::Error) -> CoreError {
    log::warn!("Official plugin download error: {}", error.without_url());
    failure("无法连接官方插件发布页，请稍后重试")
}

fn client() -> CoreResult<Client> {
    Client::builder()
        .user_agent("Islune Official Plugin Updater")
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
        return Err(failure("官方发布元数据超过大小限制"));
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(network)? {
        if bytes.len() as u64 + chunk.len() as u64 > max {
            return Err(failure("官方发布元数据超过大小限制"));
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

fn validate_manifest(manifest: &Manifest, tag: &str) -> CoreResult<()> {
    let expected_tag = format!("plugins-{}", manifest.date);
    if manifest.schema_version != 1
        || tag != manifest.release_tag
        || tag != expected_tag
        || chrono::NaiveDate::parse_from_str(&manifest.date, "%Y-%m-%d").is_err()
        || manifest.plugins.is_empty()
        || manifest.plugins.len() > official::IDENTITIES.len()
    {
        return Err(failure("官方发布清单的格式或批次无效"));
    }
    let mut ids = HashSet::new();
    for package in &manifest.plugins {
        if !official::IDENTITIES.iter().any(|(id, _)| *id == package.id)
            || !ids.insert(&package.id)
            || package.name.trim().is_empty()
            || package.name.len() > 300
            || !package.version.pre.is_empty()
            || package.asset != format!("{}-{}.islune-plugin", package.id, package.version)
            || package.size == 0
            || package.size > MAX_ARCHIVE_BYTES
            || package.sha256.len() != 64
            || !package
                .sha256
                .bytes()
                .all(|byte| byte.is_ascii_hexdigit() && !byte.is_ascii_uppercase())
        {
            return Err(failure("官方插件发布条目格式无效"));
        }
        for lines in [
            &package.changes.added,
            &package.changes.fixed,
            &package.changes.other,
        ] {
            if lines.len() > 100
                || lines.iter().any(|line| {
                    line.trim().is_empty() || line.len() > 4000 || line.contains(['\r', '\n'])
                })
            {
                return Err(failure("官方更新日志格式无效"));
            }
        }
    }
    Ok(())
}

fn release_asset<'a>(release: &'a Release, name: &str) -> Option<&'a Asset> {
    let asset = release.assets.iter().find(|asset| asset.name == name)?;
    let url = &asset.browser_download_url;
    let expected_path = format!("/{REPO}/releases/download/{}/{name}", release.tag_name);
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
    cache: &mut Scan,
) -> CoreResult<Option<Manifest>> {
    let Some(data) = release_asset(release, "manifest.json") else {
        return Ok(None);
    };
    let Some(signature) = release_asset(release, "manifest.json.sig") else {
        return Ok(None);
    };
    let key = (
        data.id,
        data.updated_at.clone(),
        signature.id,
        signature.updated_at.clone(),
    );
    if let Some(manifest) = cache.manifests.get(&key) {
        return Ok(Some(manifest.clone()));
    }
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
    official::verify(
        &bytes,
        std::str::from_utf8(&signature).map_err(|_| failure("发布签名格式无效"))?,
    )?;
    let manifest: Manifest = serde_json::from_slice(&bytes)?;
    validate_manifest(&manifest, &release.tag_name)?;
    cache.manifests.insert(key, manifest.clone());
    Ok(Some(manifest))
}

#[tauri::command]
pub async fn official_plugin_updates_check(
    _activity: Activity,
    state: State<'_, AppState>,
    app: AppHandle,
    manual: bool,
) -> CoreResult<Vec<Candidate>> {
    let mut scan = state.official_updates.scan.lock().await;
    let local = state.database.plugin_list()?;
    let local_versions: BTreeMap<_, _> = local
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|plugin| {
            (plugin["official"] == true)
                .then(|| {
                    Some((
                        plugin["id"].as_str()?.to_string(),
                        Version::parse(plugin["version"].as_str()?).ok()?,
                    ))
                })
                .flatten()
        })
        .collect();
    let current = |update: &Candidate| {
        local_versions.get(&update.package.id) == Some(&update.current_version)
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
    let mut updates = BTreeMap::<String, Candidate>::new();
    let mut issue = None;
    for page in 1.. {
        let url = Url::parse(&format!(
            "https://api.github.com/repos/{REPO}/releases?per_page=100&page={page}"
        ))
        .map_err(|_| failure("官方发布地址无效"))?;
        let releases: Vec<Release> =
            serde_json::from_slice(&read(request(&http, url).await?, 16 * MAX_MANIFEST).await?)?;
        for release in &releases {
            if release.draft || release.prerelease {
                continue;
            }
            let manifest = match remote_manifest(&http, release, &mut scan).await {
                Ok(Some(manifest)) => manifest,
                Ok(None) => continue,
                Err(error) => {
                    log::warn!("Skipped official release {}: {}", release.tag_name, error);
                    issue = Some(error);
                    continue;
                }
            };
            for package in manifest.plugins {
                let Some(old) = local_versions.get(&package.id) else {
                    continue;
                };
                if *old >= package.version || !package.supports_host(host) {
                    continue;
                }
                let Some(asset) = release_asset(release, &package.asset)
                    .filter(|asset| asset.size == package.size)
                else {
                    issue = Some(failure("官方发布清单中有缺失或大小不符的安装包"));
                    continue;
                };
                if updates
                    .get(&package.id)
                    .is_none_or(|update| update.package.version < package.version)
                {
                    updates.insert(
                        package.id.clone(),
                        Candidate {
                            package,
                            current_version: old.clone(),
                            url: asset.browser_download_url.clone(),
                        },
                    );
                }
            }
        }
        if releases.len() < 100 {
            break;
        }
    }
    if updates.is_empty()
        && let Some(error) = issue
    {
        return Err(error);
    }
    scan.candidates = updates.into_values().collect();
    scan.fetched = Some(Instant::now());
    Ok(scan.candidates.clone())
}

#[tauri::command]
pub fn official_plugin_update_status(state: State<'_, AppState>) -> CoreResult<Option<Batch>> {
    Ok(state
        .official_updates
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
        && let Ok(mut guard) = state.official_updates.batch.lock()
        && let Some(batch) = guard.as_mut()
        && let Some(item) = batch.items.get_mut(index)
    {
        item.stage = stage;
        item.progress = progress;
        item.error = error;
        send(app, batch);
    }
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
    let mut response = request(http, update.url).await?;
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
            update_item(app, index, Stage::Downloading, percent, None);
        }
    }
    if received != package.size {
        return Err(failure("插件下载中断，文件不完整"));
    }
    file.flush()?;
    update_item(app, index, Stage::Installing, 0, None);
    let app = app.clone();
    crate::commands::blocking(move || {
        plugins.install_official_package(
            file.path(),
            &package.id,
            &package.version.to_string(),
            Some(&package.sha256),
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
            Ok(true) => update_item(&app, index, Stage::Succeeded, 100, None),
            Ok(false) => update_item(&app, index, Stage::Skipped, 100, None),
            Err(error) => update_item(&app, index, Stage::Failed, 0, Some(error.message)),
        }
    }
    if let Some(state) = app.try_state::<AppState>()
        && let Ok(mut guard) = state.official_updates.batch.lock()
        && let Some(batch) = guard.as_mut()
    {
        batch.working = false;
        send(&app, batch);
    }
    let _ = app.emit("plugins-changed", ());
}

#[tauri::command]
pub async fn official_plugin_update_start(
    activity: Activity,
    state: State<'_, AppState>,
    app: AppHandle,
    retry: bool,
    selected: Vec<Selection>,
) -> CoreResult<Batch> {
    let candidates = state.official_updates.scan.lock().await.candidates.clone();
    let mut guard = state
        .official_updates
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
        return Err(failure("没有可更新的官方插件"));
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
pub fn official_plugin_update_clear(state: State<'_, AppState>) -> CoreResult<()> {
    let mut guard = state
        .official_updates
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
pub fn official_plugin_update_restart(
    app: AppHandle,
    state: State<'_, AppState>,
) -> CoreResult<()> {
    if !state
        .official_updates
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
    app.request_restart();
    Ok(())
}

pub fn block_exit(app: &AppHandle) -> bool {
    let working = app.try_state::<AppState>().is_some_and(|state| {
        state
            .official_updates
            .batch
            .lock()
            .ok()
            .is_some_and(|guard| guard.as_ref().is_some_and(|batch| batch.working))
    });
    if working {
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.show();
            let _ = window.set_focus();
        }
        let _ = app.emit_to("main", "official-plugin-update-close-blocked", ());
    }
    working
}
