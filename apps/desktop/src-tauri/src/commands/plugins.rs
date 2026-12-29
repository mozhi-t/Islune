use crate::{
    core::error::{CoreError, CoreResult},
    state::AppState,
};
use serde_json::Value;
use std::path::Path;
use tauri::{AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindowBuilder};

// A destroyed webview can report its close event after the replacement has opened.
// Use one label per session and only retire windows whose binding was revoked.
pub(crate) fn close_invalid_windows(app: &AppHandle) {
    let state = app.state::<AppState>();
    let Ok(mut windows) = state.plugin_windows.lock() else {
        return;
    };
    let stale: Vec<_> = windows
        .iter()
        .filter(|(label, id)| !state.plugins.has_binding(label, id))
        .map(|(label, _)| label.clone())
        .collect();
    for label in &stale {
        windows.remove(label);
    }
    drop(windows);
    for label in stale {
        if let Some(window) = app.get_webview_window(&label)
            && let Err(error) = window.destroy()
        {
            log::warn!("Could not close plugin window: {error}");
        }
    }
}

pub const MARKET_WINDOW: &str = "marketplace";

#[tauri::command]
pub async fn plugin_data_folders(
    _activity: crate::storage_maintenance::Activity,
    state: State<'_, AppState>,
) -> CoreResult<Value> {
    let db = state.database.clone();
    super::blocking(move || db.plugin_data_folders()).await
}

#[tauri::command]
pub async fn plugin_data_decide(
    _activity: crate::storage_maintenance::Activity,
    state: State<'_, AppState>,
    id: String,
    token: String,
    decision: crate::core::plugin_data::Decision,
) -> CoreResult<()> {
    let db = state.database.clone();
    let folder = id.clone();
    super::blocking(move || db.decide_plugin_data(&folder, &token, decision)).await?;
    if matches!(decision, crate::core::plugin_data::Decision::DownloadAll) {
        state.sync.download_plugin_folder(&id).await?;
    }
    Ok(())
}

#[tauri::command]
pub fn plugin_list(
    _activity: crate::storage_maintenance::Activity,
    state: State<AppState>,
) -> CoreResult<Value> {
    state.plugins.list()
}
#[tauri::command]
pub async fn plugin_market_open(
    _activity: crate::storage_maintenance::Activity,
    app: AppHandle,
) -> CoreResult<()> {
    let handle = app.clone();
    let (send, receive) = tokio::sync::oneshot::channel();
    app.run_on_main_thread(move || {
        if crate::privacy_password::is_locked(&handle) {
            let _ = send.send(Err(crate::privacy_password::locked_error()));
            return;
        }
        let result = if let Some(window) = handle.get_webview_window(MARKET_WINDOW) {
            window.show().and_then(|()| window.set_focus())
        } else {
            let builder = WebviewWindowBuilder::new(
                &handle,
                MARKET_WINDOW,
                WebviewUrl::App("index.html".into()),
            )
            .title("插件市场 · Islune")
            .inner_size(900., 680.)
            .min_inner_size(520., 480.)
            .center();
            crate::window_privacy::build(&handle, builder, true).map(|_| ())
        };
        let _ = send.send(result.map_err(native));
    })
    .map_err(native)?;
    receive
        .await
        .map_err(|_| CoreError::new("PLUGIN_WINDOW_ERROR", "无法打开插件市场"))?
}
#[tauri::command]
pub async fn plugin_market_catalog(
    _activity: crate::storage_maintenance::Activity,
    state: State<'_, AppState>,
) -> CoreResult<Value> {
    let plugins = state.plugins.clone();
    super::blocking(move || plugins.market_catalog()).await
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
    super::blocking(move || plugins.restore_catalog(&id)).await?;
    close_invalid_windows(&app);
    let _ = app.emit("plugins-changed", ());
    Ok(())
}
#[tauri::command]
pub async fn plugin_updates(
    _activity: crate::storage_maintenance::Activity,
    state: State<'_, AppState>,
) -> CoreResult<Value> {
    let plugins = state.plugins.clone();
    super::blocking(move || plugins.available_updates()).await
}
#[tauri::command]
pub async fn plugin_procedure(
    _activity: crate::storage_maintenance::Activity,
    window: tauri::WebviewWindow,
    state: State<'_, AppState>,
    id: String,
    name: String,
    payload: Value,
    read_only: Option<bool>,
) -> CoreResult<Value> {
    if window.label() != "main" {
        return Err(CoreError::new(
            "PERMISSION_DENIED",
            "仅主界面可以代为调用插件事务",
        ));
    }
    let database = state.database.clone();
    super::blocking(move || {
        database.dispatch(
            &id,
            "procedure",
            serde_json::json!({"name":name,"payload":payload,"readOnly":read_only}),
        )
    })
    .await
}

#[tauri::command]
pub async fn plugin_settings_get(
    _activity: crate::storage_maintenance::Activity,
    state: State<'_, AppState>,
    id: String,
) -> CoreResult<Value> {
    let database = state.database.clone();
    super::blocking(move || database.plugin_setting_options(&id, None)).await
}
#[tauri::command]
pub async fn plugin_setting_set(
    _activity: crate::storage_maintenance::Activity,
    state: State<'_, AppState>,
    id: String,
    key: String,
    value: Value,
) -> CoreResult<Value> {
    let database = state.database.clone();
    super::blocking(move || database.plugin_setting_options(&id, Some((key, value)))).await
}
#[tauri::command]
pub async fn plugin_settings_save(
    _activity: crate::storage_maintenance::Activity,
    state: State<'_, AppState>,
    id: String,
    changes: serde_json::Map<String, Value>,
) -> CoreResult<Value> {
    let database = state.database.clone();
    super::blocking(move || database.save_plugin_settings(&id, changes)).await
}
#[tauri::command]
pub async fn plugin_open_market_directory(
    _activity: crate::storage_maintenance::Activity,
    state: State<'_, AppState>,
) -> CoreResult<()> {
    let directory = state.data_dir.join("plugins").join("market");
    super::blocking(move || {
        std::fs::create_dir_all(&directory)?;
        crate::commands::application::open_directory(&directory)
    })
    .await
}
#[tauri::command]
pub async fn plugin_inspect(
    _activity: crate::storage_maintenance::Activity,
    state: State<'_, AppState>,
    path: String,
) -> CoreResult<Value> {
    let plugins = state.plugins.clone();
    let db = state.database.clone();
    super::blocking(move || {
        let result = plugins.inspect(Path::new(&path))?;
        let id = &result.manifest.id;
        let mut value = serde_json::to_value(&result)?;
        if db.package_receipt(id)?.is_some() {
            value["previousPermissions"] = serde_json::to_value(db.plugin_permissions(id)?)?;
        }
        Ok(value)
    })
    .await
}
#[tauri::command]
pub async fn plugin_install(
    _activity: crate::storage_maintenance::Activity,
    app: AppHandle,
    path: String,
    permissions: Vec<String>,
    allow_unsigned: bool,
    sha256: Option<String>,
    password: Option<String>,
) -> CoreResult<Value> {
    let handle = app.clone();
    let result = super::blocking(move || {
        let state = handle.state::<AppState>();
        let database = &state.database;
        let plugins = &state.plugins;
        if database.get_setting("ui.pluginPreferences")?["allowThirdParty"] != true {
            return Err(CoreError::new(
                "THIRD_PARTY_DISABLED",
                "本地插件包安装已关闭",
            ));
        }
        crate::privacy_password::authorize_plugin_install(&handle, &state, password)?;
        Ok(serde_json::to_value(plugins.install_reviewed(
            Path::new(&path),
            &permissions,
            allow_unsigned,
            sha256.as_deref(),
        )?)?)
    })
    .await?;
    close_invalid_windows(&app);
    let _ = app.emit("plugins-changed", ());
    Ok(result)
}
#[tauri::command]
pub fn plugin_enable(
    _activity: crate::storage_maintenance::Activity,
    app: AppHandle,
    state: State<AppState>,
    id: String,
    enabled: bool,
) -> CoreResult<()> {
    state.plugins.set_enabled(&id, enabled)?;
    close_invalid_windows(&app);
    let _ = app.emit("plugins-changed", ());
    Ok(())
}
#[tauri::command]
pub fn plugin_permissions(
    _activity: crate::storage_maintenance::Activity,
    app: AppHandle,
    state: State<AppState>,
    id: String,
    permissions: Vec<String>,
) -> CoreResult<()> {
    state.plugins.set_permissions(&id, &permissions)?;
    close_invalid_windows(&app);
    let _ = app.emit("plugins-changed", ());
    Ok(())
}
#[tauri::command]
pub async fn plugin_uninstall(
    _activity: crate::storage_maintenance::Activity,
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    purge: bool,
) -> CoreResult<()> {
    let plugins = state.plugins.clone();
    super::blocking(move || plugins.uninstall(&id, purge)).await?;
    close_invalid_windows(&app);
    let _ = app.emit("plugins-changed", ());
    Ok(())
}
#[tauri::command]
pub async fn plugin_invoke(
    _activity: crate::storage_maintenance::Activity,
    state: State<'_, AppState>,
    id: String,
    entrypoint: String,
    payload: Value,
) -> CoreResult<Value> {
    let plugins = state.plugins.clone();
    super::blocking(move || plugins.invoke_surface(&id, &entrypoint, payload)).await
}
#[tauri::command]
pub fn plugin_contributions(
    _activity: crate::storage_maintenance::Activity,
    state: State<AppState>,
) -> CoreResult<Value> {
    state.plugins.contributions()
}
#[tauri::command]
pub async fn plugin_open_page(
    _activity: crate::storage_maintenance::Activity,
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    id: String,
) -> CoreResult<()> {
    close_invalid_windows(&app);
    let label = format!("plugin-{}", uuid::Uuid::new_v4().simple());
    if crate::privacy_password::is_locked(&app) {
        return Err(crate::privacy_password::locked_error());
    }
    let list = state.database.plugin_list()?;
    let ui = list
        .as_array()
        .and_then(|items| items.iter().find(|p| p["id"] == id))
        .and_then(|p| p["manifest"]["entrypoints"]["ui"].as_str())
        .ok_or_else(|| CoreError::new("PLUGIN_UI_UNAVAILABLE", "此插件未提供独立页面"))?;
    state.plugins.ui_asset(&id, ui)?;
    let url = tauri::Url::parse(&format!(
        "islune-plugin://{id}/{}",
        ui.trim_start_matches("ui/")
    ))
    .map_err(|_| CoreError::new("INVALID_PLUGIN", "插件地址无效"))?;
    let token = state.plugins.bind_window(&label, &id)?;
    let session = label.clone();
    let script = format!(
        "Object.defineProperty(window,'IsluneHost',{{value:Object.freeze({{invoke:async(entrypoint,payload={{}})=>{{const r=await fetch('/__host',{{method:'POST',headers:{{'Content-Type':'application/json'}},body:JSON.stringify({{token:{},entrypoint,payload}})}});const v=await r.json();if(!r.ok)throw new Error(v.message||'插件请求失败');return v;}}}}),writable:false}});",
        serde_json::to_string(&token)?
    );
    let plugin_host = id.clone();
    let handle = app.clone();
    let result = crate::window_privacy::on_main(&app, move || {
        if crate::privacy_password::is_locked(&handle) {
            return Err(
                std::io::Error::new(std::io::ErrorKind::PermissionDenied, "软件已锁定").into(),
            );
        }
        let state = handle.state::<AppState>();
        let existing = state.plugin_windows.lock().ok().and_then(|windows| {
            windows
                .iter()
                .find(|(key, owner)| **owner == id && state.plugins.has_binding(key, &id))
                .map(|(key, _)| key.clone())
        });
        if let Some(key) = existing
            && let Some(window) = handle.get_webview_window(&key)
        {
            state.plugins.unbind_window(&label).ok();
            window.show()?;
            return window.set_focus();
        }
        if !state.plugins.has_binding(&label, &id) {
            return Err(std::io::Error::other("插件会话已失效").into());
        }
        state
            .plugin_windows
            .lock()
            .map_err(|_| std::io::Error::other("插件窗口状态不可用"))?
            .insert(label.clone(), id.clone());
        let builder = WebviewWindowBuilder::new(&handle, &label, WebviewUrl::CustomProtocol(url))
            .title(format!("Islune · {id}"))
            .inner_size(1050., 740.)
            .initialization_script(&script)
            .on_navigation(move |url| {
                url.scheme() == "islune-plugin" && url.host_str() == Some(plugin_host.as_str())
                    || url.scheme() == "http"
                        && url.host_str() == Some(format!("islune-plugin.{plugin_host}").as_str())
            })
            .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny)
            .on_download(|_, _| false)
            .on_permission_request(|_, _| tauri::webview::PermissionResponse::Deny);
        crate::window_privacy::build(&handle, builder, true).map(|_| ())
    })
    .await
    .and_then(|result| result)
    .map_err(native);
    if result.is_err() {
        let _ = state.plugins.unbind_window(&session);
    }
    close_invalid_windows(&app);
    result
}
fn native(error: tauri::Error) -> CoreError {
    log::error!("Plugin window error: {error}");
    CoreError::new("PLUGIN_WINDOW_ERROR", "无法打开插件页面")
}
