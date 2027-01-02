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
    managed: bool,
    digest: String,
}

pub(super) use crate::plugin_panes::Pane;
use crate::plugin_panes::{present, replacement};

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub(super) enum Target {
    Page {
        page_id: String,
        route: Option<String>,
        settings: Option<Value>,
    },
    Widget {
        widget_id: String,
        instance_id: String,
        settings: serde_json::Map<String, Value>,
        configure: bool,
    },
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
    active: bool,
    #[serde(default)]
    clip_top: f64,
    #[serde(default)]
    clip_bottom: f64,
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
pub(super) async fn plugin_cached_list(
    _activity: crate::storage_maintenance::Activity,
    state: State<'_, AppState>,
) -> CoreResult<Vec<Value>> {
    let plugins = state.plugins.clone();
    blocking(move || {
        let mut entries = plugins.catalog_entries()?;
        entries.retain(|entry| entry["installed"] == false);
        Ok(entries)
    })
    .await
}

#[tauri::command]
pub(super) async fn plugin_data_folders(state: State<'_, AppState>) -> CoreResult<Value> {
    let db = state.database.clone();
    blocking(move || db.plugin_data_folders()).await
}

#[tauri::command]
pub(super) async fn plugin_data_decide(
    state: State<'_, AppState>,
    id: String,
    token: String,
    decision: crate::core::plugin_data::Decision,
) -> CoreResult<()> {
    let db = state.database.clone();
    let folder = id.clone();
    blocking(move || db.decide_plugin_data(&id, &token, decision)).await?;
    if matches!(decision, crate::core::plugin_data::Decision::DownloadAll) {
        state.sync.download_plugin_folder(&folder).await?;
    }
    Ok(())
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
    blocking(move || {
        if entrypoint == "host.request" {
            plugins.invoke_surface(&id, &entrypoint, payload)
        } else {
            plugins.invoke(&id, &entrypoint, payload)
        }
    })
    .await
}

#[tauri::command]
pub(super) async fn plugin_inspect(
    state: State<'_, AppState>,
    host: State<'_, AndroidHost>,
) -> CoreResult<Option<Value>> {
    let file = temp_file(&state.data_dir, ".islune-plugin")?;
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
        .map_err(|_| service_unavailable())? = Some(StagedPlugin {
        id,
        file,
        managed: result.managed,
        digest: result.sha256,
    });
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
    password: Option<String>,
) -> CoreResult<Value> {
    crate::privacy_password::authorize_plugin_install(&app, &state, password)?;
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
    let db = state.database.clone();
    let result = blocking(move || {
        if !staged.managed && db.get_setting("ui.pluginPreferences")?["allowThirdParty"] != true {
            return Err(CoreError::new("THIRD_PARTY_DISABLED", "请先开启第三方插件"));
        }
        Ok(serde_json::to_value(plugins.install_reviewed(
            staged.file.path(),
            &permissions,
            allow_unsigned,
            Some(&staged.digest),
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
    purge: Option<bool>,
) -> CoreResult<()> {
    let plugins = state.plugins.clone();
    let current = id.clone();
    blocking(move || plugins.uninstall(&current, purge.unwrap_or(false))).await?;
    close_matching(&state, &host, |pane| pane.plugin_id == id).await?;
    let _ = app.emit("plugins-changed", ());
    Ok(())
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

pub(crate) fn close_invalid_windows(app: &tauri::AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let state = app.state::<AppState>();
        let _ = close_matching(&state, &app.state::<AndroidHost>(), |pane| {
            crate::privacy_password::is_locked(&app)
                || !state.plugins.has_binding(&pane.label, &pane.plugin_id)
        })
        .await;
    });
}

async fn close_matching(
    state: &AppState,
    host: &AndroidHost,
    matches: impl Fn(&Pane) -> bool,
) -> CoreResult<()> {
    let mut views = state.panes.lock().await;
    while let Some(index) = views.iter().position(&matches) {
        close_pane(state, host, views.remove(index)).await?;
    }
    Ok(())
}

async fn close_pane(state: &AppState, host: &AndroidHost, pane: Pane) -> CoreResult<()> {
    state
        .documents
        .lock()
        .map_err(|_| service_unavailable())?
        .retain(|_, doc| doc.session != pane.id);
    state.plugins.unbind_window(&pane.label)?;
    native(host, "hidePlugin", json!({ "id": pane.id })).await?;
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
        if crate::privacy_password::is_locked(&app) {
            return Ok(());
        }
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
        // Embedded pages run in a separate WebView. Only the bound session
        // may address the capability broker in the trusted host.
        if let (Some(session), Some(message)) =
            (payload["session"].as_str(), payload.get("surface"))
        {
            let app = app.clone();
            let message = message.clone();
            let session = session.to_owned();
            tauri::async_runtime::spawn(async move {
                let state = app.state::<AppState>();
                let guard = state.panes.lock().await;
                if let Some(pane) = guard
                    .iter()
                    .find(|pane| pane.id == session && pane.embedded)
                    && state.plugins.has_binding(&pane.label, &pane.plugin_id)
                    && !crate::privacy_password::is_locked(&app)
                {
                    let _ = app.emit_to(
                        "main",
                        "mobile-surface",
                        json!({"session":session,"message":message}),
                    );
                }
            });
            return Ok(());
        }
        let Ok(Message { session, request }) = serde_json::from_value(payload) else {
            return Ok(());
        };
        let app = app.clone();
        let permit = slots.clone().try_acquire_owned();
        tauri::async_runtime::spawn(async move {
            let is_notification = request.entrypoint == "notifications.send";
            let mut response = json!({ "session": session, "id": request.id });
            let result = if let Ok(_permit) = permit {
                let state = app.state::<AppState>();
                let binding = state
                    .panes
                    .lock()
                    .await
                    .iter()
                    .find(|pane| pane.id == session && pane.active && !pane.embedded)
                    .map(|pane| (pane.label.clone(), pane.token.clone()));
                let Some((label, token)) = binding else {
                    return;
                };
                let plugins = state.plugins.clone();
                if is_notification {
                    match plugins.bound_identity(&label, &token) {
                        Ok(id) => super::jobs::send_bound(&app, id, request.payload).await,
                        Err(error) => Err(error),
                    }
                } else {
                    blocking(move || {
                        plugins.invoke_bound(&label, &token, &request.entrypoint, request.payload)
                    })
                    .await
                }
            } else {
                Err(CoreError::new("RATE_LIMITED", "插件请求过于频繁"))
            };
            match result {
                Ok(result) => {
                    response["value"] = result;
                    if !is_notification {
                        let _ = app.emit("data-changed", ());
                    }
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
    target: Target,
    session: String,
    bounds: Bounds,
) -> CoreResult<()> {
    let mut views = state.panes.lock().await;
    if uuid::Uuid::parse_str(&session).is_err() || views.iter().any(|pane| pane.id == session) {
        return Err(CoreError::new("INVALID_ARGUMENT", "插件页面会话无效"));
    }
    let contributions = state.plugins.contributions()?;
    let (group, contribution_id) = match &target {
        Target::Page { page_id, .. } => ("pages", page_id),
        Target::Widget { widget_id, .. } => ("widgets", widget_id),
    };
    let contribution = contributions[group]
        .as_array()
        .and_then(|list| {
            list.iter()
                .find(|item| item["id"] == *contribution_id && item["pluginId"] == id)
        })
        .ok_or_else(|| CoreError::new("PLUGIN_NOT_FOUND", "插件页面或组件已停用或不存在"))?;
    let installed = state.plugins.list()?;
    let plugin = installed
        .as_array()
        .and_then(|plugins| plugins.iter().find(|plugin| plugin["id"] == id))
        .ok_or_else(|| CoreError::new("PLUGIN_NOT_FOUND", "插件尚未安装"))?;
    let embedded = plugin["entrypoints"]["surface"] == "embedded";
    if embedded {
        state.database.require_surface(&id)?;
    }
    let is_widget = matches!(target, Target::Widget { .. });
    let page = if is_widget {
        &Value::Null
    } else {
        contribution
    };
    let entry = crate::plugin_entry::resolve(page, &plugin["entrypoints"])
        .ok_or_else(|| CoreError::new("PLUGIN_UI_UNAVAILABLE", "插件没有独立页面"))?;
    let (route, settings, widget, configure) = match target {
        Target::Page {
            page_id,
            route,
            settings,
        } => (
            route.unwrap_or_else(|| format!("/{page_id}")),
            settings,
            String::new(),
            false,
        ),
        Target::Widget {
            widget_id,
            instance_id,
            settings,
            configure,
        } => {
            if !embedded || instance_id.is_empty() || instance_id.len() > 256 {
                return Err(CoreError::new("INVALID_ARGUMENT", "无效的插件组件"));
            }
            let widget = json!({
                "instanceId": instance_id,
                "widgetId": widget_id,
                "pluginId": id,
                "settings": settings,
            })
            .to_string();
            if widget.len() > 65536 {
                return Err(CoreError::new("INVALID_ARGUMENT", "组件设置过大"));
            }
            if views.iter().filter(|pane| pane.widget).count() >= 12 {
                return Err(CoreError::new("PLUGIN_UI_LIMIT", "同时显示的交互组件过多"));
            }
            ("/".to_owned(), None, widget, configure)
        }
    };
    if route.len() > 2048 || !route.starts_with('/') || route.starts_with("//") {
        return Err(CoreError::new("INVALID_ARGUMENT", "无效的插件路由"));
    }
    state.plugins.ui_asset(&id, entry.package_path)?;
    let root = state
        .data_dir
        .join("plugins")
        .join(&id)
        .join("ui")
        .canonicalize()?;
    let digest = hex::encode(Sha256::digest(id.as_bytes()));
    let label = format!("plugin-{session}");
    if !is_widget && let Some(index) = replacement(&views, &id) {
        close_pane(&state, &host, views.remove(index)).await?;
    }
    let token = state.plugins.bind_window(&label, &id)?;
    let result = match native(&host, "showPlugin", json!({
        "id": session, "origin": format!("https://plugin-{}.islune.invalid", &digest[..32]),
        "root": root, "entry": entry.web_path, "embedded":embedded, "route":route,
        "widget":widget, "configureWidget":configure,
        "settings":settings.map(|v|v.to_string()).unwrap_or_default(), "bounds": bounds, "channel": &state.plugin_channel
    })).await {
        Ok(response) if response["needsWebViewUpdate"] == true => Err(CoreError::new(
            "WEBVIEW_UPDATE_REQUIRED",
            "当前系统 WebView 不支持插件页面。请更新 Android System WebView 后重试。",
        )),
        result => result,
    };
    if let Err(error) = result {
        state.plugins.unbind_window(&label)?;
        return Err(error);
    }
    views.push(Pane {
        active: bounds.active || is_widget,
        widget: is_widget,
        id: session,
        plugin_id: id,
        label,
        token,
        embedded,
    });
    let last = views.len() - 1;
    present(&mut views, last, bounds.active);
    Ok(())
}

#[tauri::command]
pub(super) async fn mobile_surface_send(
    state: State<'_, AppState>,
    host: State<'_, AndroidHost>,
    session: String,
    message: Value,
) -> CoreResult<bool> {
    let embedded = state
        .panes
        .lock()
        .await
        .iter()
        .find(|pane| pane.id == session && state.plugins.has_binding(&pane.label, &pane.plugin_id))
        .map(|pane| pane.embedded);
    match embedded {
        Some(true) => {
            native(
                &host,
                "pluginReply",
                json!({"session":session,"surface":message}),
            )
            .await?;
        }
        Some(false)
            if matches!(
                message["type"].as_str(),
                Some("islune-plugin-theme" | "islune-mobile-back")
            ) =>
        {
            // Only the host may send these events. A standalone plugin still
            // uses the restricted invoke_bound bridge for all its requests.
            let reply = native(
                &host,
                "pluginReply",
                json!({"session":session,"standalone":message}),
            );
            if let Ok(result) =
                tokio::time::timeout(std::time::Duration::from_millis(750), reply).await
            {
                return Ok(result?["handled"] == true);
            }
        }
        _ => {}
    }
    Ok(false)
}

#[tauri::command]
pub(super) async fn plugin_position(
    state: State<'_, AppState>,
    host: State<'_, AndroidHost>,
    session: String,
    bounds: Bounds,
) -> CoreResult<()> {
    let mut views = state.panes.lock().await;
    if let Some(index) = views.iter().position(|pane| pane.id == session) {
        native(
            &host,
            "positionPlugin",
            json!({ "id": session, "bounds": bounds }),
        )
        .await?;
        present(&mut views, index, bounds.active);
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
        if let Some(link) = event["invitation"].as_str() {
            crate::commands::pairing::incoming(&app, link);
        } else if event["refreshReminders"] == true {
            if let Some(state) = app.try_state::<AppState>() {
                state.reminder_refresh.notify_one();
            }
        } else if let Some(text) = event["sharedText"].as_str() {
            let _ = app.emit_to(
                "main",
                "mobile-share",
                json!({
                    "text": text,
                    "tooLarge": event["tooLarge"] == true,
                    "overflow": event["overflow"] == true,
                }),
            );
        } else if event["inbox"] == true {
            let _ = app.emit_to("main", "mobile-inbox", ());
        } else if event["input"] == true {
            if let Some(state) = app.try_state::<AppState>() {
                crate::privacy_password::privacy_password_activity(state);
            }
        } else if let Some(visible) = event["keyboardVisible"].as_bool() {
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
pub(super) async fn mobile_finish(
    app: tauri::AppHandle,
    host: State<'_, AndroidHost>,
) -> CoreResult<()> {
    if crate::storage_verification_exit::block_exit(&app)
        || crate::catalog_plugin_updates::block_exit(&app)
    {
        return Ok(());
    }
    native(&host, "finishTask", json!({})).await?;
    Ok(())
}
