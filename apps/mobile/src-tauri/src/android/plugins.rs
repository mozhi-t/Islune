use super::{AndroidHost, AppState, blocking, native, pick_import, service_unavailable, temp_file};
use crate::core::{
    error::{CoreError, CoreResult},
    plugin::installer::MAX_ARCHIVE_BYTES,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::sync::Arc;
use tauri::{Emitter, Manager, State, ipc::Channel};
use tempfile::NamedTempFile;

pub(super) struct StagedPlugin {
    id: String,
    file: NamedTempFile,
}

pub(super) struct Pane {
    id: String,
    plugin_id: String,
    label: String,
    token: String,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Bounds {
    left: f64,
    top: f64,
    width: f64,
    height: f64,
    scale: f64,
    shown: bool,
    #[serde(default)]
    dock: Option<DockBounds>,
    #[serde(default)]
    visible: bool,
    #[serde(default)]
    direction: i8,
    #[serde(default)]
    vertical: bool,
    #[serde(default)]
    reduced: bool,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct DockBounds {
    left: f64,
    top: f64,
    width: f64,
    height: f64,
    bottom_inset: f64,
}

#[tauri::command]
pub(super) async fn plugin_list(state: State<'_, AppState>) -> CoreResult<Value> {
    let plugins = state.plugins.clone();
    blocking(move || plugins.list()).await
}

#[tauri::command]
pub(super) async fn plugin_data_folders(state: State<'_, AppState>) -> CoreResult<Value> {
    let db = state.db.clone();
    blocking(move || db.plugin_data_folders()).await
}

#[tauri::command]
pub(super) async fn plugin_data_decide(
    state: State<'_, AppState>,
    id: String,
    token: String,
    decision: crate::core::plugin_data::Decision,
) -> CoreResult<()> {
    let db = state.db.clone();
    blocking(move || db.decide_plugin_data(&id, &token, decision)).await
}

#[tauri::command]
pub(super) async fn plugin_contributions(state: State<'_, AppState>) -> CoreResult<Value> {
    let plugins = state.plugins.clone();
    blocking(move || plugins.contributions()).await
}

#[tauri::command]
pub(super) async fn plugin_invoke(
    state: State<'_, AppState>,
    id: String,
    entrypoint: String,
    payload: Value,
) -> CoreResult<Value> {
    let plugins = state.plugins.clone();
    blocking(move || plugins.invoke(&id, &entrypoint, payload)).await
}

#[tauri::command]
pub(super) async fn plugin_inspect(
    state: State<'_, AppState>,
    host: State<'_, AndroidHost>,
) -> CoreResult<Option<Value>> {
    let file = temp_file(&state.root, ".islune-plugin")?;
    if !pick_import(&host, &file, MAX_ARCHIVE_BYTES).await? {
        return Ok(None);
    }
    let plugins = state.plugins.clone();
    let path = file.path().to_path_buf();
    let result = blocking(move || plugins.inspect(&path)).await?;
    let id = uuid::Uuid::new_v4().to_string();
    let output = json!({ "id": id, "inspection": result });
    *state
        .staged_plugin
        .lock()
        .map_err(|_| service_unavailable())? = Some(StagedPlugin { id, file });
    Ok(Some(output))
}

#[tauri::command]
pub(super) fn plugin_cancel_install(state: State<'_, AppState>, id: String) -> CoreResult<()> {
    let mut staged = state
        .staged_plugin
        .lock()
        .map_err(|_| service_unavailable())?;
    if staged.as_ref().is_some_and(|file| file.id == id) {
        staged.take();
    }
    Ok(())
}

#[tauri::command]
pub(super) async fn plugin_install(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    id: String,
    permissions: Vec<String>,
    allow_unsigned: bool,
) -> CoreResult<Value> {
    let staged = {
        let mut slot = state
            .staged_plugin
            .lock()
            .map_err(|_| service_unavailable())?;
        if slot.as_ref().is_none_or(|file| file.id != id) {
            return Err(CoreError::new("NO_PLUGIN_PACKAGE", "请重新选择插件包"));
        }
        slot.take().ok_or_else(service_unavailable)?
    };
    let plugins = state.plugins.clone();
    let db = state.db.clone();
    let result = blocking(move || {
        if db.get_setting("ui.pluginPreferences")?["allowThirdParty"] != true {
            return Err(CoreError::new("THIRD_PARTY_DISABLED", "请先开启第三方插件"));
        }
        Ok(serde_json::to_value(plugins.install(
            staged.file.path(),
            &permissions,
            allow_unsigned,
        )?)?)
    })
    .await?;
    let _ = app.emit("plugins-changed", ());
    Ok(result)
}

#[tauri::command]
pub(super) async fn plugin_enable(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    host: State<'_, AndroidHost>,
    id: String,
    enabled: bool,
) -> CoreResult<()> {
    let plugins = state.plugins.clone();
    let current = id.clone();
    blocking(move || plugins.set_enabled(&current, enabled)).await?;
    if !enabled {
        close_matching(&state, &host, |pane| pane.plugin_id == id).await?;
    }
    let _ = app.emit("plugins-changed", ());
    Ok(())
}

#[tauri::command]
pub(super) async fn plugin_permissions(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    host: State<'_, AndroidHost>,
    id: String,
    permissions: Vec<String>,
) -> CoreResult<()> {
    let plugins = state.plugins.clone();
    let current = id.clone();
    blocking(move || plugins.set_permissions(&current, &permissions)).await?;
    close_matching(&state, &host, |pane| pane.plugin_id == id).await?;
    let _ = app.emit("plugins-changed", ());
    Ok(())
}

#[tauri::command]
pub(super) async fn plugin_uninstall(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    host: State<'_, AndroidHost>,
    id: String,
) -> CoreResult<()> {
    let plugins = state.plugins.clone();
    let current = id.clone();
    blocking(move || plugins.uninstall(&current, false)).await?;
    close_matching(&state, &host, |pane| pane.plugin_id == id).await?;
    let _ = app.emit("plugins-changed", ());
    Ok(())
}

async fn close_matching(
    state: &AppState,
    host: &AndroidHost,
    matches: impl FnOnce(&Pane) -> bool,
) -> CoreResult<()> {
    let mut view = state.pane.lock().await;
    if view.as_ref().is_some_and(matches)
        && let Some(pane) = view.take()
    {
        state.plugins.unbind_window(&pane.label)?;
        native(host, "hidePlugin", json!({ "id": pane.id })).await?;
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    id: u32,
    entrypoint: String,
    #[serde(default)]
    payload: Value,
}

#[derive(Deserialize)]
struct Message {
    session: String,
    request: Request,
}

pub(super) fn bridge(app: tauri::AppHandle) -> Channel<Value> {
    let slots = Arc::new(tokio::sync::Semaphore::new(4));
    Channel::new(move |body| {
        let Ok(payload) = body.deserialize::<Value>() else {
            return Ok(());
        };
        if let (Some(session), Some(status @ ("ready" | "error"))) =
            (payload["session"].as_str(), payload["load"].as_str())
        {
            let _ = app.emit(
                "mobile-plugin-load",
                json!({ "session": session, "status": status }),
            );
            return Ok(());
        }
        let Ok(Message { session, request }) = serde_json::from_value(payload) else {
            return Ok(());
        };
        let app = app.clone();
        let permit = slots.clone().try_acquire_owned();
        tauri::async_runtime::spawn(async move {
            let mut response = json!({ "session": session, "id": request.id });
            let result = if let Ok(_permit) = permit {
                let state = app.state::<AppState>();
                let binding = state
                    .pane
                    .lock()
                    .await
                    .as_ref()
                    .filter(|pane| pane.id == session)
                    .map(|pane| (pane.label.clone(), pane.token.clone()));
                let Some((label, token)) = binding else {
                    return;
                };
                let plugins = state.plugins.clone();
                blocking(move || {
                    plugins.invoke_bound(&label, &token, &request.entrypoint, request.payload)
                })
                .await
            } else {
                Err(CoreError::new("RATE_LIMITED", "插件请求过于频繁"))
            };
            match result {
                Ok(result) => {
                    response["value"] = result;
                    let _ = app.emit("data-changed", ());
                }
                Err(error) => response["error"] = json!(error),
            }
            let _ = native(&app.state::<AndroidHost>(), "pluginReply", response).await;
        });
        Ok(())
    })
}

#[tauri::command]
pub(super) async fn plugin_open(
    state: State<'_, AppState>,
    host: State<'_, AndroidHost>,
    id: String,
    page_id: String,
    session: String,
    bounds: Bounds,
) -> CoreResult<()> {
    if uuid::Uuid::parse_str(&session).is_err() {
        return Err(CoreError::new("INVALID_ARGUMENT", "插件页面会话无效"));
    }
    let mut view = state.pane.lock().await;
    if let Some(old) = view.take() {
        state.plugins.unbind_window(&old.label)?;
        native(&host, "hidePlugin", json!({ "id": old.id })).await?;
    }
    let pages = state.plugins.contributions()?;
    let page = pages["pages"]
        .as_array()
        .and_then(|pages| {
            pages
                .iter()
                .find(|page| page["id"] == page_id && page["pluginId"] == id)
        })
        .ok_or_else(|| CoreError::new("PLUGIN_NOT_FOUND", "插件页面已停用或不存在"))?;
    let installed = state.plugins.list()?;
    let plugin = installed
        .as_array()
        .and_then(|plugins| plugins.iter().find(|plugin| plugin["id"] == id))
        .ok_or_else(|| CoreError::new("PLUGIN_NOT_FOUND", "插件尚未安装"))?;
    let entry = page["path"]
        .as_str()
        .filter(|path| path.starts_with("ui/"))
        .or_else(|| plugin["entrypoints"]["ui"].as_str())
        .ok_or_else(|| CoreError::new("PLUGIN_UI_UNAVAILABLE", "插件没有独立页面"))?;
    state.plugins.ui_asset(&id, entry)?;
    let root = state
        .root
        .join("plugins")
        .join(&id)
        .join("ui")
        .canonicalize()?;
    let digest = hex::encode(Sha256::digest(id.as_bytes()));
    let label = format!("plugin-{session}");
    let token = state.plugins.bind_window(&label, &id)?;
    let result = native(&host, "showPlugin", json!({
        "id": session, "origin": format!("https://plugin-{}.islune.invalid", &digest[..32]),
        "root": root, "entry": entry.trim_start_matches("ui/"), "bounds": bounds, "channel": &state.plugin_channel
    })).await;
    if let Err(error) = result {
        state.plugins.unbind_window(&label)?;
        return Err(error);
    }
    *view = Some(Pane {
        id: session,
        plugin_id: id,
        label,
        token,
    });
    Ok(())
}

#[tauri::command]
pub(super) async fn plugin_position(
    state: State<'_, AppState>,
    host: State<'_, AndroidHost>,
    session: String,
    bounds: Bounds,
) -> CoreResult<()> {
    let view = state.pane.lock().await;
    if view.as_ref().is_some_and(|pane| pane.id == session) {
        native(
            &host,
            "positionPlugin",
            json!({ "id": session, "bounds": bounds }),
        )
        .await?;
    }
    Ok(())
}

#[tauri::command]
pub(super) async fn plugin_close(
    state: State<'_, AppState>,
    host: State<'_, AndroidHost>,
    session: String,
) -> CoreResult<()> {
    close_matching(&state, &host, |pane| pane.id == session).await
}

#[tauri::command]
pub(super) async fn mobile_back_listener(
    app: tauri::AppHandle,
    host: State<'_, AndroidHost>,
) -> CoreResult<()> {
    let channel: Channel<Value> = Channel::new(move |body| {
        let Ok(event) = body.deserialize::<Value>() else {
            return Ok(());
        };
        if let Some(visible) = event["keyboardVisible"].as_bool() {
            let _ = app.emit("mobile-keyboard", visible);
        } else {
            let _ = app.emit("mobile-back", ());
        }
        Ok(())
    });
    native(&host, "listenBack", json!({ "channel": channel })).await?;
    Ok(())
}

#[tauri::command]
pub(super) async fn mobile_finish(host: State<'_, AndroidHost>) -> CoreResult<()> {
    native(&host, "finishTask", json!({})).await?;
    Ok(())
}
