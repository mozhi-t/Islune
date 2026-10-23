use crate::{
    core::error::{CoreError, CoreResult},
    state::AppState,
};
use serde_json::Value;
use std::path::Path;
use tauri::{Manager, State, WebviewUrl, WebviewWindowBuilder};

#[tauri::command]
pub fn plugin_list(state: State<AppState>) -> CoreResult<Value> {
    state.plugins.list()
}
#[tauri::command]
pub async fn plugin_inspect(state: State<'_, AppState>, path: String) -> CoreResult<Value> {
    let plugins = state.plugins.clone();
    super::blocking(move || Ok(serde_json::to_value(plugins.inspect(Path::new(&path))?)?)).await
}
#[tauri::command]
pub async fn plugin_install(
    state: State<'_, AppState>,
    path: String,
    permissions: Vec<String>,
    allow_unsigned: bool,
) -> CoreResult<Value> {
    let plugins = state.plugins.clone();
    super::blocking(move || {
        Ok(serde_json::to_value(plugins.install(
            Path::new(&path),
            &permissions,
            allow_unsigned,
        )?)?)
    })
    .await
}
#[tauri::command]
pub fn plugin_enable(state: State<AppState>, id: String, enabled: bool) -> CoreResult<()> {
    state.plugins.set_enabled(&id, enabled)
}
#[tauri::command]
pub fn plugin_permissions(
    state: State<AppState>,
    id: String,
    permissions: Vec<String>,
) -> CoreResult<()> {
    state.plugins.set_permissions(&id, &permissions)
}
#[tauri::command]
pub fn plugin_uninstall(state: State<AppState>, id: String, purge: bool) -> CoreResult<()> {
    state.plugins.uninstall(&id, purge)
}
#[tauri::command]
pub async fn plugin_invoke(
    state: State<'_, AppState>,
    id: String,
    entrypoint: String,
    payload: Value,
) -> CoreResult<Value> {
    let plugins = state.plugins.clone();
    super::blocking(move || plugins.invoke(&id, &entrypoint, payload)).await
}
#[tauri::command]
pub fn plugin_contributions(state: State<AppState>) -> CoreResult<Value> {
    state.plugins.contributions()
}
#[tauri::command]
pub async fn plugin_open_page(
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
    WebviewWindowBuilder::new(&app, &label, WebviewUrl::CustomProtocol(url))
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
        .on_permission_request(|_, _| tauri::webview::PermissionResponse::Deny)
        .build()
        .map_err(native)?;
    Ok(())
}
fn native(error: tauri::Error) -> CoreError {
    log::error!("Plugin window error: {error}");
    CoreError::new("PLUGIN_WINDOW_ERROR", "无法打开插件页面")
}
