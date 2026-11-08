mod commands;
pub mod core;
mod plugin_webview;
mod state;
mod storage;
mod window_placement;

use core::{
    database::{Database, workspace_database_path},
    plugin::PluginManager,
    services::CoreServices,
    sync::SyncService,
};
use serde_json::json;
use state::AppState;
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
    time::Duration,
};
use tauri::{Emitter, Manager};
use tauri_plugin_global_shortcut::ShortcutState;
use tauri_plugin_log::{Target, TargetKind};
use tauri_plugin_notification::NotificationExt;

#[tauri::command]
fn application_exit(app: tauri::AppHandle) {
    app.exit(0)
}

pub fn run() {
    let mut context = tauri::generate_context!();
    let isolated_storage = storage::configure(&mut context);
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.show();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(storage::plugin(isolated_storage))
        .plugin(window_placement::state_plugin())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, _, event| {
                    if event.state == ShortcutState::Pressed {
                        let app = app.clone();
                        tauri::async_runtime::spawn(async move {
                            if let Err(error) = show_capture(&app) {
                                log::warn!("Quick capture unavailable: {error}");
                            }
                        });
                    }
                })
                .build(),
        )
        .register_asynchronous_uri_scheme_protocol(
            "islune-plugin",
            |context, request, responder| {
                let app = context.app_handle().clone();
                let label = context.webview_label().to_owned();
                if request.body().len() > 1024 * 1024 {
                    responder.respond(plugin_webview::rejected());
                    return;
                }
                let Some(permit) = plugin_webview::reserve(&label) else {
                    responder.respond(plugin_webview::rejected());
                    return;
                };
                std::thread::spawn(move || {
                    let _permit = permit;
                    responder.respond(plugin_webview::handle(&app, &label, request))
                });
            },
        )
        .setup(|app| {
            let logger = tauri_plugin_log::Builder::new().level(log::LevelFilter::Info);
            if let Err(error) = app.handle().plugin(logger.build()) {
                app.handle().plugin(
                    tauri_plugin_log::Builder::new()
                        .level(log::LevelFilter::Info)
                        .targets([Target::new(TargetKind::Stdout)])
                        .build(),
                )?;
                log::warn!("File logging unavailable, using stdout: {error}");
            }
            window_placement::restore_main_window(app.handle());
            let data_dir = app.path().app_data_dir()?;
            let database = Arc::new(Database::open(&workspace_database_path(&data_dir))?);
            database.seed_official_plugins()?;
            let services = Arc::new(CoreServices::new(data_dir.clone(), database.clone())?);
            let plugins = Arc::new(PluginManager::new(
                data_dir.join("plugins"),
                database.clone(),
            )?);
            let dispatcher = services.clone();
            plugins.set_service_dispatcher(Arc::new(move |caller, operation, payload| {
                if operation == "attachments.import" {
                    return Err(core::error::CoreError::new(
                        "PERMISSION_DENIED",
                        "插件不能指定任意本机文件路径",
                    ));
                }
                dispatcher.request(caller, operation, payload)
            }))?;
            let sync = Arc::new(SyncService::new(data_dir.clone(), database.clone())?);
            app.manage(AppState {
                database,
                plugins: plugins.clone(),
                services: services.clone(),
                sync: sync.clone(),
                data_dir,
                plugin_windows: Mutex::new(HashMap::new()),
            });
            let shortcut_app = app.handle().clone();
            let shortcut_database = app.state::<AppState>().database.clone();
            tauri::async_runtime::spawn_blocking(move || {
                if let Err(error) =
                    commands::application::initialize_shortcut(shortcut_app, shortcut_database)
                {
                    log::warn!("Global shortcut unavailable: {}", error.code);
                }
            });
            setup_tray(app)?;
            let handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                loop {
                    let state = handle.state::<AppState>();
                    let trash_database = state.database.clone();
                    match tauri::async_runtime::spawn_blocking(move || {
                        trash_database.purge_expired_fragments(chrono::Utc::now())
                    })
                    .await
                    {
                        Ok(Ok(count)) if count > 0 => {
                            let _ = handle.emit("data-changed", ());
                        }
                        Ok(Ok(_)) => {}
                        Ok(Err(error)) => {
                            log::warn!("Fragment trash cleanup failed: {}", error.code)
                        }
                        Err(error) => log::warn!("Fragment trash cleanup worker failed: {error}"),
                    }
                    match services.purge_expired_tasks(chrono::Utc::now()) {
                        Ok(count) if count > 0 => {
                            let _ = handle.emit("data-changed", ());
                        }
                        Err(error) => log::warn!("Task trash cleanup failed: {}", error.code),
                        _ => {}
                    }
                    let notes_database = state.database.clone();
                    match tauri::async_runtime::spawn_blocking(move || {
                        notes_database.purge_expired_notes(chrono::Utc::now())
                    })
                    .await
                    {
                        Ok(Ok(count)) if count > 0 => {
                            let _ = handle.emit("data-changed", ());
                        }
                        Ok(Ok(_)) => {}
                        Ok(Err(error)) => log::warn!("Note trash cleanup failed: {}", error.code),
                        Err(error) => log::warn!("Note trash cleanup worker failed: {error}"),
                    }
                    match services.due_plugin_jobs() {
                        Ok(jobs) => {
                            for job in jobs {
                                let id = job["id"].as_str().unwrap_or_default();
                                let plugin = job["pluginId"].as_str().unwrap_or_default();
                                let entrypoint =
                                    job["entrypoint"].as_str().unwrap_or("handle_event");
                                let result =
                                    plugins.invoke(plugin, entrypoint, job["payload"].clone());
                                if let Err(ref error) = result {
                                    log::warn!("Scheduled plugin job failed: {}", error.code);
                                }
                                let _ = services.mark_plugin_job(id, result.is_ok());
                                if result.is_ok() {
                                    let _ = handle.emit("data-changed", ());
                                }
                            }
                        }
                        Err(error) => log::warn!("Plugin scheduler failed: {}", error.code),
                    }
                    let preferences = state
                        .database
                        .get_setting("notifications.preferences")
                        .unwrap_or(json!({}));
                    match services.due_notifications() {
                        Ok(notifications) => {
                            for notification in notifications {
                                let id = notification["id"].as_str().unwrap_or_default();
                                if preferences["enabled"] == false
                                    || preferences["doNotDisturb"] == true
                                {
                                    let _ = services.mark_notification_delivered(id);
                                    continue;
                                }
                                let result = handle
                                    .notification()
                                    .builder()
                                    .title(notification["title"].as_str().unwrap_or("星序提醒"))
                                    .body(notification["body"].as_str().unwrap_or_default())
                                    .show();
                                let _ = handle.emit("notification-presented", &notification);
                                let _ = handle.emit("data-changed", ());
                                if result.is_ok() {
                                    let _ = services.mark_notification_delivered(id);
                                } else {
                                    let _ = services.mark_notification_failed(id);
                                }
                            }
                        }
                        Err(error) => log::warn!("Notification scheduler failed: {}", error.code),
                    }
                    tokio::time::sleep(Duration::from_secs(15)).await;
                }
            });
            let handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                loop {
                    if let Err(error) = sync.run_scheduled().await {
                        if error.code != "SYNC_BUSY" {
                            log::warn!("Background sync: {}", error.code);
                        }
                    } else {
                        let _ = handle.emit("data-changed", ());
                    }
                    tokio::time::sleep(Duration::from_secs(30)).await;
                }
            });
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() == "capture"
                && let tauri::WindowEvent::CloseRequested { api, .. } = event
            {
                api.prevent_close();
                let _ = window.hide();
            }
            if window.label() == "main"
                && let tauri::WindowEvent::CloseRequested { api, .. } = event
            {
                let state = window.state::<AppState>();
                let prefs = state
                    .database
                    .get_setting("general.preferences")
                    .unwrap_or(json!({}));
                api.prevent_close();
                if prefs["closeToTray"] != false {
                    let _ = window.hide();
                } else {
                    let _ = window.emit("request-exit", ());
                }
            }
            if let tauri::WindowEvent::Destroyed = event
                && window.label().starts_with("plugin-")
            {
                let state = window.state::<AppState>();
                let _ = state.plugins.unbind_window(window.label());
                if let Ok(mut bindings) = state.plugin_windows.lock() {
                    bindings.remove(window.label());
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::capture::capture_create,
            commands::capture::application_capture_open,
            commands::notes::note_import,
            commands::notes::note_import_clipboard_image,
            application_exit,
            commands::application::shortcut_set,
            commands::application::attachment_cleanup,
            commands::application::open_data_directory,
            commands::application::cache_clear,
            commands::application::external_open,
            commands::data::database_request,
            commands::data::setting_get,
            commands::data::setting_set,
            commands::data::dashboard_load,
            commands::data::dashboard_save,
            commands::data::search_resources,
            commands::data::search_all,
            commands::data::resource_request,
            commands::data::service_request,
            commands::data::attachment_import,
            commands::data::attachment_read,
            commands::data::file_export,
            commands::data::note_export,
            commands::data::file_import,
            commands::data::notification_list,
            commands::data::notification_read,
            commands::data::data_info,
            commands::data::data_integrity,
            commands::data::sync_conflicts,
            commands::data::sync_resolve_conflict,
            commands::plugins::plugin_list,
            commands::plugins::plugin_inspect,
            commands::plugins::plugin_install,
            commands::plugins::plugin_enable,
            commands::plugins::plugin_permissions,
            commands::plugins::plugin_uninstall,
            commands::plugins::plugin_invoke,
            commands::plugins::plugin_contributions,
            commands::plugins::plugin_open_page,
            commands::sync::sync_status,
            commands::sync::sync_configure,
            commands::sync::sync_test_connection,
            commands::sync::sync_now,
            commands::sync::backup_now,
            commands::sync::backup_list,
            commands::sync::backup_restore,
            commands::sync::backup_export,
            commands::sync::recovery_export,
            commands::sync::recovery_import,
            commands::sync::recovery_set_passphrase,
            commands::sync::recovery_unlock
        ])
        .run(context)
        .expect("Islune could not start");
}

fn setup_tray(app: &tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    use tauri::menu::{Menu, MenuItem};
    let show = MenuItem::with_id(app, "show", "显示星序", true, None::<&str>)?;
    let capture = MenuItem::with_id(app, "capture", "快速收集", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "退出星序", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show, &capture, &quit])?;
    let mut tray = tauri::tray::TrayIconBuilder::new()
        .menu(&menu)
        .tooltip("Islune - 星序")
        .on_menu_event(|app, event| match event.id.as_ref() {
            "show" => {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.show();
                    let _ = window.set_focus();
                    if event.id.as_ref() == "capture" {
                        let _ = window.emit("quick-capture", ());
                    }
                }
            }
            "capture" => {
                let app = app.clone();
                tauri::async_runtime::spawn(async move {
                    if let Err(error) = show_capture(&app) {
                        log::warn!("Quick capture unavailable: {error}");
                    }
                });
            }
            "quit" => {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.emit("request-exit", ());
                } else {
                    app.exit(0)
                }
            }
            _ => {}
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    Ok(())
}

fn show_capture(app: &tauri::AppHandle) -> Result<(), tauri::Error> {
    if let Some(window) = app.get_webview_window("capture") {
        window.show()?;
        window.set_focus()?;
        window.emit("quick-capture", ())?;
        return Ok(());
    }
    tauri::WebviewWindowBuilder::new(app, "capture", tauri::WebviewUrl::App("index.html".into()))
        .title("快速收集 · 星序")
        .inner_size(600., 430.)
        .min_inner_size(480., 350.)
        .always_on_top(true)
        .center()
        .initialization_script("window.__ISLUNE_CAPTURE__=true;")
        .build()?;
    Ok(())
}
