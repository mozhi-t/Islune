use std::{io, sync::Mutex, time::Duration};

use chrono::{DateTime, Local, TimeZone};
use serde::Serialize;
use serde_json::{Value, json};
use tauri::{
    AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, State, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder,
};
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
const CARD_HEIGHT: f64 = 116.0;
const GAP: f64 = 8.0;
const PADDING: f64 = 12.0;
const MARGIN: f64 = 8.0;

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
            task_id: (reference["pluginId"] == "official.task-list")
                .then(|| reference["resourceId"].as_str().map(str::to_owned))
                .flatten(),
        }
    }
}

#[derive(Default)]
pub(crate) struct Popups(Mutex<Vec<PopupItem>>);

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
        let item = PopupItem::from(&notice);
        let id = item.id.clone();
        let presented = if privacy_password::is_locked(app) {
            false
        } else {
            match state.database.get_setting(PREFERENCES) {
                Ok(preferences) => match delivery(&preferences, &Local::now()) {
                    Delivery::Muted => true,
                    Delivery::System => app
                        .notification()
                        .builder()
                        .title(&item.title)
                        .body(&item.body)
                        .show()
                        .map_err(|error| log::warn!("System notification failed: {error}"))
                        .is_ok(),
                    Delivery::Application => present(app, item).await.unwrap_or_else(|error| {
                        log::warn!("Application notification failed: {error}");
                        false
                    }),
                },
                Err(error) => {
                    log::warn!("Notification preferences unavailable: {}", error.code);
                    false
                }
            }
        };
        let result = if presented {
            state.services.mark_notification_delivered(&id)
        } else {
            state.services.mark_notification_failed(&id)
        };
        if let Err(error) = result {
            log::warn!("Notification status update failed: {}", error.code);
        }
    }
    let _ = app.emit("data-changed", ());
}

async fn present(app: &AppHandle, item: PopupItem) -> tauri::Result<bool> {
    let handle = app.clone();
    let expire = (!item.persistent).then(|| item.id.clone());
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
        if items.iter().any(|visible| visible.id == item.id) {
            return Ok(true);
        }
        let count = (items.len() + 1).min(MAX_VISIBLE);
        position(&handle, &window, count)?;
        if items.len() == MAX_VISIBLE {
            items.remove(0);
        }
        items.push(item);
        drop(items);
        let _ = handle.emit_to(WINDOW, CHANGED, ());
        Ok(true)
    })
    .await??;
    if presented && let Some(id) = expire {
        let handle = app.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_secs(7)).await;
            let app = handle.clone();
            let _ = window_privacy::on_main(&handle, move || remove(&app, &id)).await;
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

fn position(app: &AppHandle, window: &WebviewWindow, count: usize) -> tauri::Result<()> {
    if count == 0 {
        return window.hide();
    }
    let monitor = app.primary_monitor()?.ok_or_else(popup_unavailable)?;
    let area = monitor.work_area();
    let scale = monitor.scale_factor();
    let px = |logical: f64| (logical * scale).round() as u32;
    let width = px(WIDTH).min(area.size.width);
    let height = px(PADDING * 2.0 + CARD_HEIGHT * count as f64 + GAP * (count - 1) as f64)
        .min(area.size.height);
    let offset = |available: u32, extent: u32| available.saturating_sub(extent + px(MARGIN)) as i32;
    window.set_size(PhysicalSize::new(width, height))?;
    window.set_position(PhysicalPosition::new(
        area.position.x + offset(area.size.width, width),
        area.position.y + offset(area.size.height, height),
    ))?;
    window.show()
}

fn remove(app: &AppHandle, id: &str) -> tauri::Result<()> {
    let state = app.state::<Popups>();
    let mut items = state.0.lock().map_err(|_| popup_unavailable())?;
    let count = items.len();
    items.retain(|item| item.id != id);
    let remaining = items.len();
    drop(items);
    if remaining != count {
        if let Some(window) = app.get_webview_window(WINDOW) {
            position(app, &window, remaining)?;
        }
        app.emit_to(WINDOW, CHANGED, ())?;
    }
    Ok(())
}

fn popup_unavailable() -> io::Error {
    io::Error::other("Desktop notification window unavailable")
}

pub(crate) fn clear(app: &AppHandle) {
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
            let _ = handle.emit("data-changed", ());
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
