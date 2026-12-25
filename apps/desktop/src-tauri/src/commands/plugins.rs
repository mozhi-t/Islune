use crate::{
    core::error::{CoreError, CoreResult},
    state::AppState,
};
use serde_json::Value;
use std::path::Path;
use tauri::{AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindowBuilder};

pub const MARKET_WINDOW: &str = "marketplace";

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
    super::blocking(move || Ok(serde_json::to_value(plugins.inspect(Path::new(&path))?)?)).await
}
#[tauri::command]
pub async fn plugin_install(
    _activity: crate::storage_maintenance::Activity,
    app: AppHandle,
    state: State<'_, AppState>,
    path: String,
    permissions: Vec<String>,
    allow_unsigned: bool,
    password: Option<String>,
) -> CoreResult<Value> {
    let plugins = state.plugins.clone();
    let database = state.database.clone();
    let handle = app.clone();
    let result = super::blocking(move || {
        if database.get_setting("ui.pluginPreferences")?["allowThirdParty"] != true {
            return Err(CoreError::new(
                "THIRD_PARTY_DISABLED",
                "本地插件包安装已关闭",
            ));
        }
        crate::privacy_password::authorize_plugin_install(
            &handle,
            &handle.state::<AppState>(),
            password,
        )?;
        Ok(serde_json::to_value(plugins.install(
            Path::new(&path),
            &permissions,
            allow_unsigned,
        )?)?)
    })
    .await?;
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
    use sha2::{Digest, Sha256};
    let label = format!(
        "plugin-{}",
        hex::encode(Sha256::digest(id.as_bytes()))
            .get(..16)
            .unwrap_or("invalid")
    );
    if crate::privacy_password::is_locked(&app) {
        return Err(crate::privacy_password::locked_error());
    }
    if let Some(window) = app.get_webview_window(&label) {
        window.show().map_err(native)?;
        window.set_focus().map_err(native)?;
        return Ok(());
    }
    let token = state.plugins.bind_window(&label, &id)?;
    state
        .plugin_windows
        .lock()
        .map_err(|_| CoreError::new("PLUGIN_ERROR", "插件窗口状态不可用"))?
        .insert(label.clone(), id.clone());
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
    let script = format!(
        "Object.defineProperty(window,'IsluneHost',{{value:Object.freeze({{invoke:async(entrypoint,payload={{}})=>{{const r=await fetch('/__host',{{method:'POST',headers:{{'Content-Type':'application/json'}},body:JSON.stringify({{token:{},entrypoint,payload}})}});const v=await r.json();if(!r.ok)throw new Error(v.message||'插件请求失败');return v;}}}}),writable:false}});",
        serde_json::to_string(&token)?
    );
    let plugin_host = id.clone();
    let handle = app.clone();
    crate::window_privacy::on_main(&app, move || {
        if crate::privacy_password::is_locked(&handle) {
            return Err(
                std::io::Error::new(std::io::ErrorKind::PermissionDenied, "软件已锁定").into(),
            );
        }
        if let Some(window) = handle.get_webview_window(&label) {
            window.show()?;
            return window.set_focus();
        }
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
    .map_err(native)?
    .map_err(native)?;
    Ok(())
}
fn native(error: tauri::Error) -> CoreError {
    log::error!("Plugin window error: {error}");
    CoreError::new("PLUGIN_WINDOW_ERROR", "无法打开插件页面")
}
