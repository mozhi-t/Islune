use super::{AndroidHost, AppState, Normal, blocking, native};
use crate::{
    core::{error::CoreResult, plugin::permissions},
    notification_disturb::{PREFERENCES, muted_at},
    notification_message::Message,
    privacy_password,
};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Listener, Manager, State};

#[tauri::command]
pub(super) async fn mobile_notifications(
    host: State<'_, AndroidHost>,
    request: bool,
    exact: Option<bool>,
) -> CoreResult<Value> {
    native(
        &host,
        "notificationPermission",
        json!({"request":request,"exact":exact.unwrap_or(false)}),
    )
    .await
}

#[tauri::command]
pub(super) async fn notification_send(
    app: AppHandle,
    plugin_id: Option<String>,
    message: Message,
) -> CoreResult<bool> {
    send_from_ui(&app, plugin_id, message, true).await
}

pub(super) async fn send_bound(
    app: &AppHandle,
    plugin_id: String,
    payload: Value,
) -> CoreResult<Value> {
    permissions::bounded_json(&payload)?;
    let message = serde_json::from_value(payload)?;
    send_from_ui(app, Some(plugin_id), message, false)
        .await
        .map(Value::Bool)
}

async fn send_from_ui(
    app: &AppHandle,
    plugin_id: Option<String>,
    message: Message,
    trusted_surface: bool,
) -> CoreResult<bool> {
    message.wait_for_delivery(plugin_id.is_some()).await?;
    let _permit = app.state::<Normal>().activity()?;
    let state = app.state::<AppState>();
    let mut local_only = false;
    if let Some(id) = &plugin_id {
        // Only the trusted shell can present an unprivileged temporary toast.
        // Focus is checked on the Android UI thread at the point of delivery.
        if trusted_surface && message.temporary {
            permissions::check_enabled(&state.database, id)?;
            local_only = permissions::require(&state.database, id, "notifications.send").is_err();
        } else {
            permissions::require(&state.database, id, "notifications.send")?;
        }
    }
    let mut notice = message.into_notice(plugin_id);
    if notice["temporary"] != true {
        let service = state.services.clone();
        let entry = notice.clone();
        blocking(move || service.save_notification(&entry)).await?;
        let _ = app.emit("notifications-changed", ());
    }
    if privacy_password::is_locked(app)
        || muted_at(
            &state.database.get_setting(PREFERENCES)?,
            &chrono::Local::now(),
        )
    {
        return Ok(false);
    }
    notice["localOnly"] = Value::Bool(local_only);
    let result = native(&app.state::<AndroidHost>(), "postNotification", notice).await?;
    Ok(result["inApp"] == true)
}

async fn deliver(app: &AppHandle, state: &AppState) -> CoreResult<()> {
    let prefs = state.database.get_setting(PREFERENCES)?;
    let muted = muted_at(&prefs, &chrono::Local::now());
    let service = state.services.clone();
    let notices = blocking(move || service.due_notifications()).await?;
    if !notices.is_empty() {
        let _ = app.emit("notifications-changed", ());
    }
    for notice in notices {
        let Some(id) = notice["id"].as_str() else {
            continue;
        };
        if !muted {
            let message = if privacy_password::is_locked(app) {
                json!({"id":id,"title":"Islune","body":"解锁后查看提醒"})
            } else {
                notice.clone()
            };
            match native(&app.state::<AndroidHost>(), "postNotification", &message).await {
                Ok(value) if value["inApp"] == true => {
                    let _ = app.emit("mobile-reminder", message);
                }
                Err(_) => {
                    state.services.mark_notification_failed(id)?;
                    continue;
                }
                _ => {}
            }
        }
        state.services.mark_notification_delivered(id)?;
    }
    let services = state.services.clone();
    let times = blocking(move || {
        let mut times = Vec::new();
        if prefs["enabled"] != false {
            for (id, at) in services.pending_notification_times()? {
                if !muted_at(&prefs, &at.with_timezone(&chrono::Local)) {
                    times.push((
                        at.timestamp_millis(),
                        hex::encode(Sha256::digest(id.as_bytes())),
                    ));
                }
            }
            times.sort_unstable();
        }
        Ok(times)
    })
    .await?;
    native(
        &app.state::<AndroidHost>(),
        "scheduleNotifications",
        json!({"times":times}),
    )
    .await?;
    Ok(())
}

fn maintain(app: &AppHandle) -> CoreResult<()> {
    let state = app.state::<AppState>();
    let mut changed = state.database.purge_expired_records(chrono::Utc::now())? > 0;
    for job in state.services.due_plugin_jobs()? {
        let Some(id) = job["id"].as_str() else {
            continue;
        };
        let result = state.plugins.invoke(
            job["pluginId"].as_str().unwrap_or_default(),
            job["entrypoint"].as_str().unwrap_or("handle_event"),
            job["payload"].clone(),
        );
        state.services.mark_plugin_job(id, result.is_ok())?;
        changed |= result.is_ok();
    }
    if changed {
        let _ = app.emit("data-changed", ());
    }
    Ok(())
}

pub(super) fn start(app: &AppHandle) {
    let refresh = app.state::<AppState>().reminder_refresh.clone();
    for name in [
        "plugins-changed",
        "notification-settings-changed",
        "data-changed",
        "mobile-inbox",
    ] {
        let notification = refresh.clone();
        app.listen(name, move |_| notification.notify_one());
    }
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        let mut maintained = None;
        loop {
            if let Ok(_permit) = handle.state::<Normal>().activity() {
                if maintained.is_none_or(|time: std::time::Instant| {
                    time.elapsed() >= Duration::from_secs(15)
                }) {
                    maintained = Some(std::time::Instant::now());
                    let app = handle.clone();
                    if let Err(error) = blocking(move || maintain(&app)).await {
                        log::warn!("Scheduled job: {}", error.code);
                    }
                }
                if let Err(error) = deliver(&handle, &handle.state::<AppState>()).await {
                    log::warn!("Reminder: {}", error.code);
                }
            }
            if tokio::time::timeout(Duration::from_secs(15), refresh.notified())
                .await
                .is_ok()
            {
                // Coalesce a burst of writes without postponing the next reminder indefinitely.
                tokio::time::sleep(Duration::from_millis(180)).await;
            }
        }
    });
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let mut last_cleanup = None;
        loop {
            if let Ok(_permit) = app.state::<Normal>().activity() {
                let state = app.state::<AppState>();
                let sync = &state.sync;
                if last_cleanup
                    .is_none_or(|t: std::time::Instant| t.elapsed() >= Duration::from_secs(3600))
                {
                    let _ = state.services.unread_count();
                    let _ = sync.retained_databases();
                    let _ = sync.cleanup_expired_pairings().await;
                    last_cleanup = Some(std::time::Instant::now());
                }
                if matches!(sync.storage_adoption_status(), Ok(None)) {
                    let before = sync.status().ok().and_then(|s| s.last_sync_at);
                    if let Err(error) = sync.run_scheduled().await
                        && error.code != "SYNC_BUSY"
                    {
                        log::warn!("Background sync: {}", error.code);
                    }
                    if sync.status().ok().and_then(|s| s.last_sync_at) != before {
                        let _ = app.emit("data-changed", ());
                    }
                }
            }
            tokio::time::sleep(Duration::from_secs(30)).await;
        }
    });
}
