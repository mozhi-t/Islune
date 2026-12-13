use std::{io, sync::Mutex, time::Duration};

use chrono::{DateTime, Local, TimeZone};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::{
    AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, State, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder,
};
#[cfg(not(windows))]
use tauri_plugin_notification::NotificationExt;

use crate::{
    commands::blocking,
    core::error::{CoreError, CoreResult},
    notification_disturb::{PREFERENCES, disturb_at},
    privacy_password,
    state::AppState,
    storage_maintenance::Activity,
    window_privacy,
};

pub(crate) const WINDOW: &str = "notification-popup";
const CHANGED: &str = "notification-popup-changed";
const MAX_VISIBLE: usize = 3;
const WIDTH: f64 = 388.0;
// Keep these in sync with .notification-popup-card in desktop-shell.css.
const CARD_HEIGHT: f64 = 112.0;
const ACTION_HEIGHT: f64 = 32.0;
const GAP: f64 = 8.0;
const PADDING: f64 = 8.0;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Delivery {
    Muted,
    Application,
    System,
}

fn delivery<T: TimeZone>(preferences: &Value, now: &DateTime<T>) -> Delivery {
    if preferences["enabled"] == false
        || disturb_at(preferences, now).active()
        || preferences["pauseUntil"]
            .as_i64()
            .is_some_and(|until| until > now.timestamp_millis())
    {
        Delivery::Muted
    } else if preferences["channel"] == "application" {
        Delivery::Application
    } else {
        Delivery::System
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct PopupItem {
    id: String,
    title: String,
    body: String,
    persistent: bool,
    #[serde(skip)]
    generation: uuid::Uuid,
    task_id: Option<String>,
}

impl From<&Value> for PopupItem {
    fn from(notice: &Value) -> Self {
        let reference = &notice["resourceRef"];
        Self {
            id: notice["id"].as_str().unwrap_or_default().into(),
            title: notice["title"].as_str().unwrap_or("Islune 提醒").into(),
            body: notice["body"].as_str().unwrap_or_default().into(),
            persistent: notice["persistentInApp"] == true,
            generation: uuid::Uuid::new_v4(),
            task_id: (reference["pluginId"] == "official.task-list")
                .then(|| reference["resourceId"].as_str().map(str::to_owned))
                .flatten(),
        }
    }
}

#[derive(Default)]
pub(crate) struct Popups(Mutex<Vec<PopupItem>>, Mutex<Vec<Value>>);

fn changed(app: &AppHandle) {
    let _ = app.emit_to("main", "notifications-changed", ());
}

// Queue foreground notices until the main UI has mounted, including early startup errors.
#[tauri::command]
pub(crate) async fn notification_snapshot(
    _activity: Activity,
    app: AppHandle,
    state: State<'_, AppState>,
) -> CoreResult<Value> {
    let services = state.services.clone();
    let unread = blocking(move || services.unread_count()).await?;
    let muted =
        delivery(&state.database.get_setting(PREFERENCES)?, &Local::now()) == Delivery::Muted;
    let popups = app.state::<Popups>();
    let mut pending = popups.1.lock().map_err(|_| popup_unavailable())?;
    if muted || privacy_password::is_locked(&app) {
        pending.clear();
    }
    Ok(json!({"unread":unread,"muted":muted,"pending":std::mem::take(&mut *pending)}))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Message {
    title: String,
    body: String,
    temporary: bool,
    kind: Option<String>,
    priority: Option<u8>,
    delay: Option<u64>,
}

#[tauri::command]
pub(crate) async fn notification_send(
    app: AppHandle,
    plugin_id: Option<String>,
    message: Message,
) -> CoreResult<bool> {
    if let Some(id) = &plugin_id {
        crate::commands::data::trusted_official(id)?;
    }
    send_from_ui(&app, "main", plugin_id, message).await
}

pub(crate) async fn send_from_ui(
    app: &AppHandle,
    label: &str,
    plugin_id: Option<String>,
    message: Message,
) -> CoreResult<bool> {
    let delay = message.delay.unwrap_or_default();
    if message.title.trim().is_empty()
        || message.title.len() > 1024
        || message.body.len() > 8192
        || (plugin_id.is_some() && delay > 0)
        || delay > 86400
        || message.priority.is_some_and(|p| p > 9)
    {
        return Err(CoreError::new(
            "INVALID_NOTIFICATION",
            "请检查通知标题、正文、优先级和延迟时间",
        ));
    }
    if delay > 0 {
        tokio::time::sleep(Duration::from_secs(delay)).await;
    }
    let _activity = app
        .state::<crate::storage_maintenance::Normal>()
        .activity()?;
    let state = app.state::<AppState>();
    if let Some(id) = &plugin_id {
        let require_permission = !message.temporary || label != "main" || !focused(app, label);
        let connection = state
            .database
            .connection
            .lock()
            .map_err(|_| popup_unavailable())?;
        crate::core::database::ensure_active(&connection, id)?;
        if require_permission {
            crate::core::database::require_permission(&connection, id, "notifications.send")?;
        }
    }
    let notice = json!({"id":uuid::Uuid::new_v4(), "title":message.title,"body":message.body,
        "pluginId":plugin_id, "kind":message.kind, "priority":message.priority, "temporary":message.temporary});
    dispatch(app, &state, notice, Some(label)).await
}

pub(crate) async fn notify(app: &AppHandle, mut notice: Value) {
    let Ok(_activity) = app.state::<crate::storage_maintenance::Normal>().activity() else {
        return;
    };
    if notice["id"].is_null() {
        notice["id"] = json!(uuid::Uuid::new_v4());
    }
    if let Err(error) = dispatch(app, &app.state::<AppState>(), notice, None).await {
        log::warn!("Host notification failed: {}", error.code);
    }
}

// A true result asks the calling UI to present its own toast, preserving local callbacks.
async fn dispatch(
    app: &AppHandle,
    state: &AppState,
    notice: Value,
    from_ui: Option<&str>,
) -> CoreResult<bool> {
    if notice["temporary"] != true {
        let services = state.services.clone();
        let entry = notice.clone();
        blocking(move || services.save_notification(&entry)).await?;
        changed(app);
    }
    route(app, state, &notice, from_ui).await
}

fn focused(app: &AppHandle, label: &str) -> bool {
    app.get_webview_window(label).is_some_and(|window| {
        window.is_visible().unwrap_or(false)
            && window.is_focused().unwrap_or(false)
            && !window.is_minimized().unwrap_or(true)
    })
}

async fn route(
    app: &AppHandle,
    state: &AppState,
    notice: &Value,
    from_ui: Option<&str>,
) -> CoreResult<bool> {
    if privacy_password::is_locked(app) {
        return Ok(false);
    }
    let preferences = state.database.get_setting(PREFERENCES)?;
    let channel = delivery(&preferences, &Local::now());
    if channel == Delivery::Muted {
        return Ok(false);
    }
    if focused(app, from_ui.unwrap_or("main")) {
        if from_ui.is_some() {
            return Ok(true);
        }
        app.state::<Popups>()
            .1
            .lock()
            .map_err(|_| popup_unavailable())?
            .push(notice.clone());
        changed(app);
        return Ok(false);
    }
    let item = PopupItem::from(notice);
    let presented = match channel {
        Delivery::Muted => true,
        Delivery::System => {
            let handle = app.clone();
            tauri::async_runtime::spawn_blocking(move || {
                system_notification(&handle, &item)
                    .map_err(|error| log::warn!("System notification failed: {error}"))
                    .is_ok()
            })
            .await
            .unwrap_or(false)
        }
        Delivery::Application => present(app, item).await.unwrap_or_else(|error| {
            log::warn!("Application notification failed: {error}");
            false
        }),
    };
    if !presented {
        return Err(CoreError::new(
            "NOTIFICATION_UNAVAILABLE",
            "无法显示桌面提醒",
        ));
    }
    Ok(false)
}

// The generic Tauri plugin omits the app ID in target/debug and target/release.
// Use our bundle identity for both installed and unpackaged Windows builds.
#[cfg(windows)]
fn system_notification(
    app: &AppHandle,
    item: &PopupItem,
) -> Result<(), Box<dyn std::error::Error>> {
    use tauri_winrt_notification::Toast;

    let id = &app.config().identifier;
    let name = &app.package_info().name;
    let directory = app.path().local_data_dir()?.join(id);
    let icon = directory.join("notification-icon.png");
    const PNG: &[u8] = include_bytes!("../icons/128x128.png");
    if std::fs::read(&icon).as_deref().ok() != Some(PNG) {
        std::fs::create_dir_all(&directory)?;
        std::fs::write(&icon, PNG)?;
    }
    let key =
        windows_registry::CURRENT_USER.create(format!(r"Software\Classes\AppUserModelId\{id}"))?;
    key.set_string("DisplayName", name)?;
    key.set_string("IconUri", icon.to_string_lossy())?;
    // Windows uses the registered IconUri in the header. Keep the toast body text-only.
    Toast::new(id).title(&item.title).text1(&item.body).show()?;
    Ok(())
}

#[cfg(not(windows))]
fn system_notification(app: &AppHandle, item: &PopupItem) -> tauri_plugin_notification::Result<()> {
    app.notification()
        .builder()
        .title(&item.title)
        .body(&item.body)
        .show()
}

pub(crate) async fn dismiss(app: &AppHandle, ids: std::collections::HashSet<String>) {
    let handle = app.clone();
    let _ = window_privacy::on_main(app, move || {
        if let Ok(mut pending) = handle.state::<Popups>().1.lock() {
            pending.retain(|item| !item["id"].as_str().is_some_and(|id| ids.contains(id)));
        }
        remove_matching(&handle, |id| ids.contains(id))
    })
    .await;
}

pub(crate) async fn deliver_due(app: &AppHandle, state: &AppState) {
    if privacy_password::is_locked(app) {
        return;
    }
    let notices = match state.services.due_notifications() {
        Ok(notices) => notices,
        Err(error) => {
            log::warn!("Notification scheduler failed: {}", error.code);
            return;
        }
    };
    if notices.is_empty() {
        return;
    }
    for notice in notices {
        let id = notice["id"].as_str().unwrap_or_default();
        let presented =
            !privacy_password::is_locked(app) && route(app, state, &notice, None).await.is_ok();
        let result = if presented {
            state.services.mark_notification_delivered(id)
        } else {
            state.services.mark_notification_failed(id)
        };
        if let Err(error) = result {
            log::warn!("Notification status update failed: {}", error.code);
        }
    }
    changed(app);
}

async fn present(app: &AppHandle, item: PopupItem) -> tauri::Result<bool> {
    let handle = app.clone();
    let expire = (!item.persistent).then(|| (item.id.clone(), item.generation));
    let presented = window_privacy::on_main(app, move || -> tauri::Result<bool> {
        if privacy_password::is_locked(&handle) {
            return Ok(false);
        }
        // A pause or channel change may have been saved while this window operation was queued.
        let preferences = handle
            .state::<AppState>()
            .database
            .get_setting(PREFERENCES)
            .map_err(|error| io::Error::other(error.message))?;
        match delivery(&preferences, &Local::now()) {
            Delivery::Muted => return Ok(true),
            Delivery::System => return Ok(false),
            Delivery::Application => {}
        }
        let window = popup_window(&handle)?;
        let state = handle.state::<Popups>();
        let mut items = state.0.lock().map_err(|_| popup_unavailable())?;
        items.retain(|visible| visible.id != item.id);
        let height = popup_height(items.iter().chain(std::iter::once(&item)));
        position(&handle, &window, height)?;
        if items.len() == MAX_VISIBLE {
            items.remove(0);
        }
        items.push(item);
        drop(items);
        let _ = handle.emit_to(WINDOW, CHANGED, ());
        Ok(true)
    })
    .await??;
    if presented && let Some((id, generation)) = expire {
        let handle = app.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_secs(7)).await;
            let app = handle.clone();
            let _ = window_privacy::on_main(&handle, move || {
                let current = app
                    .state::<Popups>()
                    .0
                    .lock()
                    .is_ok_and(|items| items.iter().any(|item| item.generation == generation));
                if current {
                    let _ = remove(&app, &id);
                }
            })
            .await;
        });
    }
    Ok(presented)
}

fn popup_window(app: &AppHandle) -> tauri::Result<WebviewWindow> {
    if let Some(window) = app.get_webview_window(WINDOW) {
        return Ok(window);
    }
    window_privacy::build(
        app,
        WebviewWindowBuilder::new(app, WINDOW, WebviewUrl::App("index.html".into()))
            .title("Islune 提醒")
            .inner_size(WIDTH, CARD_HEIGHT + PADDING * 2.0)
            .decorations(false)
            .transparent(true)
            .shadow(false)
            .resizable(false)
            .skip_taskbar(true)
            .always_on_top(true)
            .focusable(false)
            .focused(false),
        false,
    )
}

fn popup_height<'a>(items: impl DoubleEndedIterator<Item = &'a PopupItem>) -> f64 {
    let mut height = 0.0;
    for item in items.rev().take(MAX_VISIBLE) {
        height += if height == 0.0 { PADDING * 2.0 } else { GAP };
        height += CARD_HEIGHT;
        if item.task_id.is_some() {
            height += ACTION_HEIGHT;
        }
    }
    height
}

fn position(app: &AppHandle, window: &WebviewWindow, height: f64) -> tauri::Result<()> {
    if height == 0.0 {
        return window.hide();
    }
    let monitor = app.primary_monitor()?.ok_or_else(popup_unavailable)?;
    let area = monitor.work_area();
    let scale = monitor.scale_factor();
    let px = |logical: f64| (logical * scale).round() as u32;
    let width = px(WIDTH).min(area.size.width);
    let height = px(height).min(area.size.height);
    let offset = |available: u32, extent: u32| available.saturating_sub(extent) as i32;
    window.set_size(PhysicalSize::new(width, height))?;
    window.set_position(PhysicalPosition::new(
        area.position.x + offset(area.size.width, width),
        area.position.y + offset(area.size.height, height),
    ))?;
    window.show()
}

fn remove(app: &AppHandle, id: &str) -> tauri::Result<()> {
    remove_matching(app, |current| current == id)
}

fn remove_matching(app: &AppHandle, matches: impl Fn(&str) -> bool) -> tauri::Result<()> {
    let state = app.state::<Popups>();
    let mut items = state.0.lock().map_err(|_| popup_unavailable())?;
    let count = items.len();
    items.retain(|item| !matches(&item.id));
    let remaining = items.len();
    let height = popup_height(items.iter());
    drop(items);
    if remaining != count {
        if let Some(window) = app.get_webview_window(WINDOW) {
            position(app, &window, height)?;
        }
        app.emit_to(WINDOW, CHANGED, ())?;
    }
    Ok(())
}

fn popup_unavailable() -> io::Error {
    io::Error::other("Desktop notification window unavailable")
}

pub(crate) fn clear(app: &AppHandle) {
    if let Ok(mut pending) = app.state::<Popups>().1.lock() {
        pending.clear();
    }
    if let Ok(mut items) = app.state::<Popups>().0.lock() {
        items.clear();
    }
    if let Some(window) = app.get_webview_window(WINDOW) {
        let _ = window.hide();
        let _ = app.emit_to(WINDOW, CHANGED, ());
    }
}

pub(crate) async fn preferences_changed(app: &AppHandle) {
    let handle = app.clone();
    let _ = window_privacy::on_main(app, move || {
        let preferences = handle.state::<AppState>().database.get_setting(PREFERENCES);
        if preferences.is_ok_and(|p| delivery(&p, &Local::now()) != Delivery::Application) {
            clear(&handle);
            changed(&handle);
        }
    })
    .await;
}

pub(crate) fn monitor_visible_popups(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::time::sleep(Duration::from_secs(1)).await;
            if !app
                .state::<Popups>()
                .0
                .lock()
                .is_ok_and(|items| !items.is_empty())
            {
                continue;
            }
            if let Ok(_activity) = app.state::<crate::storage_maintenance::Normal>().activity() {
                preferences_changed(&app).await;
            }
        }
    });
}

#[tauri::command]
pub(crate) async fn notification_popup_snapshot(
    _activity: Activity,
    app: AppHandle,
    state: State<'_, AppState>,
) -> CoreResult<Value> {
    let database = state.database.clone();
    let appearance = blocking(move || database.get_setting("ui.preferences")).await?;
    let state = app.state::<Popups>();
    let items = state
        .0
        .lock()
        .map_err(|_| CoreError::new("NOTIFICATION_UNAVAILABLE", "无法显示桌面提醒"))?;
    Ok(json!({
        "items": &*items,
        "theme": appearance["theme"].as_str(),
        "accentColor": appearance["accentColor"].as_str(),
        "reduceMotion": appearance["reduceMotion"] == true,
    }))
}

#[tauri::command]
pub(crate) async fn notification_popup_action(
    _activity: Activity,
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    open: bool,
) -> CoreResult<()> {
    let item = app
        .state::<Popups>()
        .0
        .lock()
        .ok()
        .and_then(|items| items.iter().find(|item| item.id == id).cloned());
    let Some(item) = item else { return Ok(()) };
    if open || item.persistent {
        let services = state.services.clone();
        blocking(move || services.request("core", "notifications.read", json!({ "id": id })))
            .await?;
    }
    let handle = app.clone();
    window_privacy::on_main(&app, move || {
        if privacy_password::is_locked(&handle) {
            return Ok(());
        }
        if open
            && let Some(task_id) = item.task_id
            && let Some(main) = handle.get_webview_window("main")
        {
            main.unminimize()?;
            main.show()?;
            main.set_focus()?;
            handle.emit_to("main", "notification-open-task", task_id)?;
        }
        remove(&handle, &item.id)?;
        if open || item.persistent {
            changed(&handle);
        }
        Ok::<(), tauri::Error>(())
    })
    .await
    .and_then(|result| result)
    .map_err(|_| CoreError::new("NOTIFICATION_UNAVAILABLE", "无法更新桌面提醒"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn popup_stack_only_reserves_action_space_for_visible_tasks() {
        let basic = PopupItem::from(&json!({}));
        let task = PopupItem::from(
            &json!({"resourceRef":{"pluginId":"official.task-list","resourceId":"a"}}),
        );
        assert_eq!(popup_height(std::iter::empty()), 0.0);
        assert_eq!(popup_height([&basic].into_iter()), 128.0);
        assert_eq!(popup_height([&basic, &task].into_iter()), 280.0);
        assert_eq!(
            popup_height([&task, &basic, &basic, &basic].into_iter()),
            368.0
        );
    }

    #[test]
    fn routes_by_channel_and_resumes_when_a_timed_pause_expires() {
        let at = |millis| chrono::Utc.timestamp_millis_opt(millis).unwrap();
        assert_eq!(delivery(&json!({}), &at(1000)), Delivery::System);
        let preferences = json!({ "channel": "application", "pauseUntil": 2000 });
        assert_eq!(delivery(&preferences, &at(1999)), Delivery::Muted);
        assert_eq!(delivery(&preferences, &at(2000)), Delivery::Application);
        assert_eq!(
            delivery(
                &json!({ "channel": "windows", "pauseUntil": 2000 }),
                &at(1999)
            ),
            Delivery::Muted
        );
        for preferences in [json!({ "enabled": false }), json!({ "doNotDisturb": true })] {
            assert_eq!(delivery(&preferences, &at(2000)), Delivery::Muted);
        }
    }
}
