//! On-demand discovery uses the same signed source and bounded download as updates.
//! The market window can select an entry, never supply a download URL or file path.
use super::*;
use crate::core::database::Database;
use tempfile::NamedTempFile;

#[derive(Default)]
pub(super) struct Market {
    listings: Mutex<Vec<(Package, Url)>>,
    inspected: Mutex<Option<(String, NamedTempFile)>>,
}

pub(super) fn listings(
    manifest: Manifest,
    release: &Release,
    host: &Version,
) -> Vec<(Package, Url)> {
    manifest
        .plugins
        .into_iter()
        .filter(|package| package.supports_host(host))
        .filter_map(|package| {
            let asset = release_asset(release, &package.asset, &publisher::SOURCE)
                .filter(|asset| asset.size == package.size)?;
            Some((package, asset.browser_download_url.clone()))
        })
        .collect()
}

#[tauri::command]
pub async fn plugin_catalog_restore(
    _activity: crate::storage_maintenance::Activity,
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    password: Option<String>,
) -> CoreResult<()> {
    crate::privacy_password::authorize_plugin_install(&app, &state, password)?;
    let plugins = state.plugins.clone();
    crate::commands::blocking(move || plugins.restore_catalog(&id)).await?;
    crate::commands::plugins::close_invalid_windows(&app);
    let _ = app.emit("plugins-changed", ());
    Ok(())
}

#[tauri::command]
pub async fn plugin_catalog_browse(
    _activity: Activity,
    app: AppHandle,
    state: State<'_, AppState>,
) -> CoreResult<Vec<Package>> {
    let http = client()?;
    let entries = if let Some(release) = latest_release(&http, &publisher::SOURCE).await? {
        let manifest =
            remote_manifest(&http, &release, &publisher::SOURCE, &state.database).await?;
        listings(manifest, &release, &app.package_info().version)
    } else {
        Vec::new()
    };
    let items = entries.iter().map(|(package, _)| package.clone()).collect();
    *state
        .catalog_updates
        .market
        .listings
        .lock()
        .map_err(|_| failure("目录不可用"))? = entries;
    Ok(items)
}

fn listing(state: &AppState, id: &str, sha256: &str) -> CoreResult<(Package, Url)> {
    state
        .catalog_updates
        .market
        .listings
        .lock()
        .map_err(|_| failure("目录不可用"))?
        .iter()
        .find(|(p, _)| p.id == id && p.sha256 == sha256)
        .cloned()
        .ok_or_else(|| failure("插件目录已变化，请重新获取"))
}

fn require_setup(database: &Database) -> CoreResult<()> {
    if database.get_setting("onboarding.completed")? != false
        || database.get_setting("onboarding.step")? != "plugins"
    {
        return Err(CoreError::new(
            "PERMISSION_DENIED",
            "当前不在首次插件设置中，请使用插件市场",
        ));
    }
    Ok(())
}

#[tauri::command]
pub async fn onboarding_catalog(
    activity: Activity,
    app: AppHandle,
    state: State<'_, AppState>,
) -> CoreResult<serde_json::Value> {
    require_setup(&state.database)?;
    let db = state.database.clone();
    let remote = crate::commands::blocking(move || db.synced_plugin_ids()).await?;
    let catalog = tokio::time::timeout(
        Duration::from_secs(15),
        plugin_catalog_browse(activity, app, state),
    )
    .await
    .unwrap_or_else(|_| Err(failure("获取插件目录超时，请检查网络连接")));
    // Keep the local list visible even when the official catalog is offline.
    Ok(serde_json::json!({
        "remote": remote,
        "error": catalog.as_ref().err().map(|error| &error.message),
        "offers": catalog.as_ref().ok(),
    }))
}

#[tauri::command]
pub async fn onboarding_inspect_plugin(
    activity: Activity,
    state: State<'_, AppState>,
    id: String,
    sha256: String,
) -> CoreResult<serde_json::Value> {
    require_setup(&state.database)?;
    plugin_catalog_inspect(activity, state, id, sha256).await
}

fn take_inspected(state: &AppState, sha256: &str) -> CoreResult<NamedTempFile> {
    state
        .catalog_updates
        .market
        .inspected
        .lock()
        .map_err(|_| failure("无法读取暂存插件"))?
        .take_if(|(hash, _)| hash == sha256)
        .map(|(_, file)| file)
        .ok_or_else(|| failure("安装确认已失效，请重新检查插件"))
}

#[tauri::command]
pub async fn onboarding_install_plugin(
    _activity: Activity,
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    sha256: String,
    permissions: Vec<String>,
    password: Option<String>,
) -> CoreResult<()> {
    require_setup(&state.database)?;
    crate::privacy_password::authorize_plugin_install(&app, &state, password)?;
    let (package, _) = listing(&state, &id, &sha256)?;
    let file = take_inspected(&state, &sha256)?;
    let plugins = state.plugins.clone();
    let database = state.database.clone();
    crate::commands::blocking(move || {
        install_onboarding_package(&database, &plugins, file.path(), &package, &permissions)
    })
    .await?;
    let _ = app.emit("plugins-changed", ());
    Ok(())
}

pub(crate) fn install_onboarding_package(
    database: &Database,
    plugins: &PluginManager,
    file: &Path,
    package: &Package,
    permissions: &[String],
) -> CoreResult<()> {
    // Recheck the setup stage, signed listing and user selection at commit time.
    require_setup(database)?;
    plugins.install_reviewed_catalog(file, package.expected(), permissions)?;
    Ok(())
}

#[tauri::command]
pub async fn plugin_catalog_inspect(
    _activity: Activity,
    state: State<'_, AppState>,
    id: String,
    sha256: String,
) -> CoreResult<serde_json::Value> {
    let market = &state.catalog_updates.market;
    let (package, url) = listing(&state, &id, &sha256)?;
    let root = state.data_dir.join("plugins/.staging");
    let file = download(&client()?, url, &root, &package, |_| {}).await?;
    let plugins = state.plugins.clone();
    let (file, value) = crate::commands::blocking(move || {
        let inspection = plugins.inspect(file.path())?;
        if !inspection.managed || !package.expected().matches(&inspection) {
            return Err(failure("插件安装包与签名目录不符"));
        }
        Ok((file, serde_json::to_value(inspection)?))
    })
    .await?;
    *market
        .inspected
        .lock()
        .map_err(|_| failure("无法暂存插件"))? = Some((sha256, file));
    Ok(value)
}

#[tauri::command]
pub async fn plugin_catalog_install(
    _activity: Activity,
    app: AppHandle,
    state: State<'_, AppState>,
    sha256: String,
    permissions: Vec<String>,
    password: Option<String>,
) -> CoreResult<()> {
    crate::privacy_password::authorize_plugin_install(&app, &state, password)?;
    let file = take_inspected(&state, &sha256)?;
    let plugins = state.plugins.clone();
    crate::commands::blocking(move || {
        plugins.install_reviewed(file.path(), &permissions, false, Some(&sha256))
    })
    .await?;
    crate::commands::plugins::close_invalid_windows(&app);
    let _ = app.emit("plugins-changed", ());
    Ok(())
}
