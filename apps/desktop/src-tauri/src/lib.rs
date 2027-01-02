mod commands;
pub mod core;
mod desktop_notifications;
mod desktop_preferences;
mod desktop_updates;
mod frontend_assets;
#[path = "../../installed-storage.rs"]
mod installed_storage;
mod notification_disturb;
mod notification_message;
mod plugin_system;
use plugin_system::{catalog as catalog_plugin_updates, surface as plugin_webview};
mod privacy_password;
mod state;
mod storage;
mod storage_maintenance;
mod storage_verification_exit;
mod vault_boot;
mod vault_window;
mod window_placement;
mod window_privacy;

use commands::application::ShortcutRecording;
use core::{
    database::Database, plugin::PluginManager, services::CoreServices, sync_core::SyncCore,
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

#[tauri::command]
async fn application_exit(
    app: tauri::AppHandle,
    skip_update: Option<bool>,
) -> core::error::CoreResult<()> {
    if block_application_exit(&app) {
        return Ok(());
    }
    if !skip_update.unwrap_or_default() && desktop_updates::on_exit(&app).await? {
        return Ok(());
    }
    app.exit(0);
    Ok(())
}

fn request_native_exit(app: &tauri::AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        if let Err(error) = application_exit(app.clone(), None).await {
            log::warn!("Could not prepare the desktop update before closing: {error}");
            let _ = application_exit(app, Some(true)).await;
        }
    });
}

fn block_application_exit(app: &tauri::AppHandle) -> bool {
    catalog_plugin_updates::block_exit(app)
        || storage_verification_exit::block_exit(app)
        || storage_maintenance::block_normal_exit(app)
}

#[cfg(windows)]
#[unsafe(no_mangle)]
pub extern "C" fn islune_desktop_run() {
    run();
}

pub fn run() {
    storage_maintenance::supervise_if_requested();
    let mut context = frontend_assets::context();
    for window in &mut context.config_mut().app.windows {
        window.create = false;
    }
    if let Err(error) = storage::configure(&mut context) {
        storage_maintenance::show_startup_error(&format!("无法读取安装数据目录。{error}"));
        return;
    }
    let control = match storage_maintenance::Control::resolve() {
        Ok(control) => control,
        Err(error) => {
            storage_maintenance::show_startup_error(&error.message);
            return;
        }
    };
    if !storage_maintenance::configure_or_maintain(&mut context, &control) {
        return;
    }
    let builder = tauri::Builder::default()
        .manage(commands::pairing::Pairings::default())
        .plugin(tauri_plugin_single_instance::init(|app, args, _| {
            commands::pairing::arguments(app, &args);
            if let Some(window) = vault_window::visible_window(app) {
                let _ = window.show();
                let _ = window.set_focus();
            }
        }))
        .plugin(
            tauri::plugin::Builder::<_, ()>::new("islune-workspace-lifetime")
                .setup(move |app, _| {
                    app.manage(control.enter()?);
                    app.manage(control.privacy()?);
                    app.manage(control.rendering());
                    app.manage(desktop_updates::DesktopUpdates::new(
                        control.desktop_updates(),
                        app.package_info().version.clone(),
                    ));
                    Ok(())
                })
                .build(),
        )
        .plugin(tauri_plugin_dialog::init());
    #[cfg(not(windows))]
    let builder = builder.plugin(tauri_plugin_notification::init());
    builder
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            None,
        ))
        .plugin(storage::plugin())
        .plugin(window_placement::state_plugin())
        .manage(window_placement::MainPosition::default())
        .manage(storage_verification_exit::VerificationExit::default())
        .manage(ShortcutRecording::default())
        .manage(desktop_notifications::Popups::default())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, _, event| {
                    if event.state == ShortcutState::Pressed {
                        let app = app.clone();
                        tauri::async_runtime::spawn(async move {
                            if let Err(error) = handle_capture_shortcut(&app).await {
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
                if !vault_window::ready(&app) || privacy_password::is_locked(&app) {
                    responder.respond(plugin_webview::locked());
                    return;
                }
                let Ok(activity) = app.state::<storage_maintenance::Normal>().activity() else {
                    responder.respond(plugin_webview::locked());
                    return;
                };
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
                    let _activity = activity;
                    responder.respond(plugin_webview::handle(&app, &label, request))
                });
            },
        )
        .register_asynchronous_uri_scheme_protocol(
            "islune-surface",
            |context, request, responder| {
                let app = context.app_handle().clone();
                if context.webview_label() != "main"
                    || !vault_window::ready(&app)
                    || privacy_password::is_locked(&app)
                {
                    responder.respond(plugin_webview::locked());
                    return;
                }
                let Ok(activity) = app.state::<storage_maintenance::Normal>().activity() else {
                    responder.respond(plugin_webview::locked());
                    return;
                };
                tauri::async_runtime::spawn_blocking(move || {
                    let _activity = activity;
                    responder.respond(plugin_webview::embedded_surface(&app, request));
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
            let workspace = vault_boot::Workspace {
                root: app.path().app_data_dir()?,
            };
            if let Err(error) = desktop_preferences::migrate_autostart_name(app.handle()) {
                log::warn!("Could not migrate the previous Islune login item: {error}");
            }
            app.manage(vault_window::Controller::new(workspace));
            if app
                .state::<vault_window::Controller>()
                .may_accept_startup_link()
            {
                let args = std::env::args_os()
                    .map(|s| s.into_string().unwrap_or_default())
                    .collect::<Vec<_>>();
                commands::pairing::arguments(app.handle(), &args);
            }
            setup_tray(app.handle())?;
            vault_window::begin(app.handle());
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() == "main"
                && matches!(
                    event,
                    tauri::WindowEvent::Focused(false) | tauri::WindowEvent::Destroyed
                )
            {
                window.state::<ShortcutRecording>().set(false);
            }
            if let tauri::WindowEvent::CloseRequested { api, .. } = event
                && (catalog_plugin_updates::block_exit(window.app_handle())
                    || storage_maintenance::block_normal_exit(window.app_handle())
                    || (matches!(window.label(), "main" | "vault-locked")
                        && storage_verification_exit::block_exit(window.app_handle())))
            {
                api.prevent_close();
                return;
            }
            if window.label() == "capture"
                && let tauri::WindowEvent::CloseRequested { api, .. } = event
            {
                api.prevent_close();
                let _ = window.hide();
            }
            if window.label() == "main"
                && let tauri::WindowEvent::CloseRequested { api, .. } = event
            {
                if !vault_window::ready(window.app_handle()) {
                    api.prevent_close();
                    request_native_exit(window.app_handle());
                    return;
                }
                api.prevent_close();
                desktop_preferences::request_close(window);
            }
            if window.label() == "main"
                && let tauri::WindowEvent::Moved(position) = event
            {
                window_placement::record_position(window, *position);
            }
            if let tauri::WindowEvent::Destroyed = event
                && window.label().starts_with("plugin-")
            {
                let Some(state) = window.try_state::<AppState>() else {
                    return;
                };
                let _ = state.plugins.unbind_window(window.label());
                if let Ok(mut bindings) = state.plugin_windows.lock() {
                    bindings.remove(window.label());
                }
            }
        })
        .invoke_handler({
            let handler: fn(tauri::ipc::Invoke<tauri::Wry>) -> bool = tauri::generate_handler![
                commands::capture::capture_create,
                commands::capture::capture_targets,
                commands::capture::application_capture_open,
                commands::documents::markdown_import,
                commands::documents::attachment_import_clipboard_image,
                application_exit,
                desktop_updates::desktop_update_status,
                desktop_updates::desktop_update_check,
                desktop_updates::desktop_update_preferences,
                desktop_updates::desktop_update_download,
                desktop_updates::desktop_update_install,
                desktop_updates::desktop_update_acknowledge,
                desktop_preferences::application_resolve_close,
                desktop_preferences::general_preference_set,
                desktop_preferences::rendering_status,
                desktop_preferences::rendering_preference_set,
                storage_maintenance::storage_prepare,
                storage_maintenance::storage_choose_destination,
                storage_maintenance::storage_begin,
                storage_maintenance::database_encryption_prepare,
                storage_maintenance::database_encryption_acknowledge,
                storage_maintenance::database_encryption_cancel,
                window_privacy::privacy_status,
                window_privacy::privacy_set_capture_protection,
                privacy_password::privacy_password_status,
                privacy_password::privacy_password_set,
                privacy_password::privacy_password_disable,
                privacy_password::privacy_password_configure,
                privacy_password::privacy_password_lock,
                privacy_password::privacy_password_unlock,
                privacy_password::privacy_password_activity,
                commands::application::shortcut_set,
                commands::application::shortcut_recording,
                commands::application::attachment_cleanup,
                commands::application::open_data_directory,
                commands::application::cache_clear,
                commands::developer_avatar::developer_avatar,
                commands::application::external_open,
                commands::data::database_request,
                commands::data::setting_get,
                commands::data::setting_set,
                commands::data::dashboard_load,
                commands::data::dashboard_image,
                commands::data::dashboard_save,
                commands::data::search_resources,
                commands::data::search_all,
                commands::data::resource_request,
                commands::data::service_request,
                commands::data::attachment_import,
                commands::data::attachment_read,
                commands::data::file_export,
                commands::data::markdown_export,
                commands::data::file_import,
                commands::data::notification_list,
                desktop_notifications::notification_send,
                desktop_notifications::notification_snapshot,
                commands::data::notification_read,
                commands::data::notification_delete,
                desktop_notifications::notification_popup_snapshot,
                desktop_notifications::notification_popup_action,
                notification_disturb::notification_settings_get,
                notification_disturb::notification_settings_update,
                commands::data::data_info,
                commands::data::data_storage_analysis,
                commands::data::data_integrity,
                commands::sync::sync_conflicts,
                commands::sync::sync_resolve_conflict,
                commands::plugins::plugin_list,
                commands::plugins::plugin_data_folders,
                commands::plugins::plugin_data_decide,
                commands::plugins::plugin_market_open,
                commands::plugins::plugin_market_catalog,
                catalog_plugin_updates::plugin_catalog_restore,
                catalog_plugin_updates::plugin_catalog_browse,
                catalog_plugin_updates::onboarding_catalog,
                catalog_plugin_updates::onboarding_inspect_plugin,
                catalog_plugin_updates::onboarding_install_plugin,
                catalog_plugin_updates::plugin_catalog_inspect,
                catalog_plugin_updates::plugin_catalog_install,
                commands::plugins::plugin_open_market_directory,
                commands::plugins::plugin_updates,
                commands::plugins::plugin_procedure,
                commands::plugins::plugin_settings_get,
                commands::plugins::plugin_setting_set,
                commands::plugins::plugin_settings_save,
                commands::plugins::plugin_inspect,
                commands::plugins::plugin_install,
                commands::plugins::plugin_enable,
                commands::plugins::plugin_permissions,
                commands::plugins::plugin_uninstall,
                commands::plugins::plugin_invoke,
                commands::plugins::plugin_contributions,
                commands::plugins::plugin_open_page,
                catalog_plugin_updates::catalog_plugin_updates_check,
                catalog_plugin_updates::catalog_plugin_update_status,
                catalog_plugin_updates::catalog_plugin_update_start,
                catalog_plugin_updates::catalog_plugin_update_clear,
                catalog_plugin_updates::catalog_plugin_update_restart,
                commands::sync::sync_status,
                commands::sync::sync_configure,
                commands::sync::storage_source_delete,
                commands::sync::storage_verify,
                commands::pairing::sync_clone_link,
                commands::pairing::sync_clone_receive,
                commands::pairing::sync_clone_share,
                commands::sync::storage_adoption_status,
                commands::sync::storage_adoption_dismiss,
                commands::sync::retained_databases,
                commands::sync::sync_now,
                commands::sync::backup_configure,
                commands::sync::backup_now,
                commands::sync::backup_list,
                commands::sync::backup_delete_snapshot,
                commands::sync::backup_restore,
                commands::sync::backup_export,
                commands::sync::recovery_export,
                commands::sync::recovery_import,
                commands::sync::recovery_set_passphrase,
                commands::sync::recovery_verify_passphrase,
                commands::sync::recovery_update_passphrase,
                commands::sync::recovery_set_cloud_backup,
                commands::sync::recovery_unlock,
                vault_window::vault_status,
                vault_window::vault_retry,
                vault_window::vault_initialize,
                vault_window::vault_recover,
                vault_window::startup_load,
            ];
            move |invoke| {
                if !vault_window::allows(&invoke) {
                    invoke.resolver.reject(vault_window::locked_error());
                    return true;
                }
                let command = invoke.message.command();
                if command != vault_window::STARTUP_LOAD
                    && !privacy_password::allows(invoke.message.webview_ref().app_handle(), command)
                {
                    invoke.resolver.reject(privacy_password::locked_error());
                    return true;
                }
                if (command.starts_with("storage_")
                    || command.starts_with("plugin_data_")
                    || command.starts_with("desktop_update_")
                    || (command.starts_with("privacy_") && command != "privacy_password_activity")
                    || command.starts_with("database_encryption_"))
                    && invoke.message.webview_ref().label() != "main"
                {
                    invoke.resolver.reject(vault_window::locked_error());
                    return true;
                }
                handler(invoke)
            }
        })
        .build(context)
        .expect("Islune could not start")
        .run(|app, event| {
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Opened { urls } = &event {
                for url in urls {
                    commands::pairing::incoming(app, url.as_str());
                }
            }
            if matches!(event, tauri::RunEvent::Exit) {
                app.state::<commands::pairing::Pairings>().shutdown();
            }
            if let tauri::RunEvent::ExitRequested { api, code, .. } = event {
                if storage_maintenance::block_normal_exit(app)
                    || (code != Some(tauri::RESTART_EXIT_CODE)
                        && (catalog_plugin_updates::block_exit(app)
                            || storage_verification_exit::block_exit(app)))
                {
                    api.prevent_exit();
                    desktop_updates::cancel_launch(app);
                } else {
                    window_placement::save_main_position(app);
                }
            }
        });
}

fn setup_tray(app: &tauri::AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    use tauri::menu::{Menu, MenuItem};
    let show = MenuItem::with_id(app, "show", "显示 Islune", true, None::<&str>)?;
    let capture = MenuItem::with_id(app, "capture", "快速收集", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "退出 Islune", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show, &capture, &quit])?;
    let mut tray = tauri::tray::TrayIconBuilder::new()
        .menu(&menu)
        .tooltip("Islune")
        .on_menu_event(|app, event| match event.id.as_ref() {
            "show" => {
                if let Some(window) = vault_window::visible_window(app) {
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
                    if let Err(error) = show_capture(&app).await {
                        log::warn!("Quick capture unavailable: {error}");
                    }
                });
            }
            "quit" => {
                if block_application_exit(app) {
                    return;
                }
                if !vault_window::ready(app) || privacy_password::is_locked(app) {
                    request_native_exit(app);
                } else if let Some(window) = vault_window::visible_window(app) {
                    let _ = window.emit("request-exit", ());
                } else {
                    request_native_exit(app);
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

async fn show_capture(app: &tauri::AppHandle) -> Result<(), tauri::Error> {
    let handle = app.clone();
    window_privacy::on_main(app, move || open_capture_window(&handle)).await?
}

async fn handle_capture_shortcut(app: &tauri::AppHandle) -> Result<(), tauri::Error> {
    let handle = app.clone();
    window_privacy::on_main(app, move || {
        if handle.state::<ShortcutRecording>().active()
            && let Some(window) = handle.get_webview_window("main")
            && window.is_focused()?
        {
            return handle.emit_to("main", "record-global-shortcut", ());
        }
        open_capture_window(&handle)
    })
    .await?
}

fn open_capture_window(app: &tauri::AppHandle) -> Result<(), tauri::Error> {
    if !vault_window::ready(app) {
        return Ok(());
    }
    if privacy_password::is_locked(app) {
        if let Some(window) = app.get_webview_window("main") {
            window.show()?;
            window.set_focus()?;
        }
        return Ok(());
    }
    let Ok(_activity) = app.state::<storage_maintenance::Normal>().activity() else {
        return Ok(());
    };
    if let Some(window) = app.get_webview_window("capture") {
        window.show()?;
        window.set_focus()?;
        window.emit("quick-capture", ())?;
        return Ok(());
    }
    let builder = tauri::WebviewWindowBuilder::new(
        app,
        "capture",
        tauri::WebviewUrl::App("index.html".into()),
    )
    .title("快速收集 · Islune")
    .inner_size(600., 430.)
    .min_inner_size(480., 350.)
    .always_on_top(true)
    .center()
    .initialization_script("window.__ISLUNE_CAPTURE__=true;");
    window_privacy::build(app, builder, true)?;
    Ok(())
}

fn build_state(
    app: &tauri::AppHandle,
    data_dir: std::path::PathBuf,
    database: Database,
) -> core::error::CoreResult<AppState> {
    let database = Arc::new(database);
    let main = app.clone();
    database.plugin_data.on_change(move || {
        let _ = main.emit_to("main", "plugin-data-changed", ());
    });
    let services = Arc::new(CoreServices::new(data_dir.clone(), database.clone())?);
    let plugins = Arc::new(PluginManager::new(
        data_dir.join("plugins"),
        database.clone(),
    )?);
    let plugin_startup_error =
        catalog_plugin_updates::install_test_catalog(app, &database, &plugins)
            .err()
            .map(|error| {
                log::warn!("Could not load test catalog ({}): {error}", error.code);
                error
            });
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
    let sync = Arc::new(SyncCore::new(data_dir.clone(), database.clone())?);
    let privacy_password = privacy_password::PrivacyPassword::load(&database)?;
    Ok(AppState {
        database,
        plugins,
        catalog_updates: catalog_plugin_updates::CatalogUpdates::default(),
        plugin_startup_error,
        services,
        sync,
        data_dir,
        plugin_windows: Mutex::new(HashMap::new()),
        privacy_password,
    })
}

fn start_workers(app: &tauri::AppHandle) {
    desktop_updates::start(app.clone());
    desktop_notifications::monitor_visible_popups(app);
    privacy_password::start_worker(app);
    let state = app.state::<AppState>();
    let plugins = state.plugins.clone();
    let services = state.services.clone();
    let sync = state.sync.clone();
    let shortcut_app = app.clone();
    let shortcut_database = app.state::<AppState>().database.clone();
    let update_database = state.database.clone();
    let update_plugins = plugins.clone();
    let update_app = app.clone();
    tauri::async_runtime::spawn(async move {
        let mut previous = json!({});
        loop {
            let Ok(activity) = update_app.state::<storage_maintenance::Normal>().activity() else {
                tokio::time::sleep(Duration::from_secs(5)).await;
                continue;
            };
            let database = update_database.clone();
            let plugins = update_plugins.clone();
            match commands::blocking(move || {
                let preferences = database.get_setting("ui.pluginPreferences")?;
                if preferences["autoCheckUpdates"] == false
                    || preferences["allowThirdParty"] != true
                {
                    return Ok(json!({}));
                }
                plugins.available_updates()
            })
            .await
            {
                Ok(updates) if previous != updates => {
                    previous = updates;
                    let _ = update_app.emit("plugin-updates-changed", ());
                }
                Ok(_) => {}
                Err(error) => log::warn!("Plugin update check: {}", error.code),
            }
            drop(activity);
            tokio::time::sleep(Duration::from_secs(5 * 60)).await;
        }
    });
    tauri::async_runtime::spawn_blocking(move || {
        let Ok(_activity) = shortcut_app
            .state::<storage_maintenance::Normal>()
            .activity()
        else {
            return;
        };
        if let Err(error) =
            commands::application::initialize_shortcut(shortcut_app, shortcut_database)
        {
            log::warn!("Global shortcut unavailable: {}", error.code);
        }
    });

    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        loop {
            let Ok(activity) = handle.state::<storage_maintenance::Normal>().activity() else {
                tokio::time::sleep(Duration::from_secs(5)).await;
                continue;
            };
            let state = handle.state::<AppState>();
            let trash_database = state.database.clone();
            match tauri::async_runtime::spawn_blocking(move || {
                trash_database.purge_expired_records(chrono::Utc::now())
            })
            .await
            {
                Ok(Ok(count)) if count > 0 => {
                    let _ = handle.emit("data-changed", ());
                }
                Ok(Ok(_)) => {}
                Ok(Err(error)) => {
                    log::warn!("Plugin trash cleanup failed: {}", error.code)
                }
                Err(error) => log::warn!("Plugin trash cleanup worker failed: {error}"),
            }
            match services.due_plugin_jobs() {
                Ok(jobs) => {
                    for job in jobs {
                        let id = job["id"].as_str().unwrap_or_default();
                        let plugin = job["pluginId"].as_str().unwrap_or_default();
                        let entrypoint = job["entrypoint"].as_str().unwrap_or("handle_event");
                        let result = plugins.invoke(plugin, entrypoint, job["payload"].clone());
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
            desktop_notifications::deliver_due(&handle, &state).await;
            drop(activity);
            tokio::time::sleep(Duration::from_secs(15)).await;
        }
    });
    let handle = app.clone();
    let cleanup_workspace = vault_boot::Workspace {
        root: state.data_dir.clone(),
    };
    tauri::async_runtime::spawn(async move {
        let mut next_retention_check = std::time::Instant::now();
        let mut next_sync_notice = std::time::Instant::now();
        loop {
            let Ok(activity) = handle.state::<storage_maintenance::Normal>().activity() else {
                tokio::time::sleep(Duration::from_secs(5)).await;
                continue;
            };
            if std::time::Instant::now() >= next_retention_check {
                if let Err(error) = handle.state::<AppState>().services.unread_count() {
                    log::warn!("Notification cleanup failed: {}", error.code);
                }
                if let Err(error) = cleanup_workspace.retained_databases() {
                    log::warn!("Retained database cleanup: {}", error.code);
                }
                let cleanup = sync.clone();
                tauri::async_runtime::spawn(async move {
                    if let Err(error) = cleanup.cleanup_expired_pairings().await {
                        log::warn!("Pairing cleanup deferred: {}", error.code);
                    }
                });
                next_retention_check = std::time::Instant::now() + Duration::from_secs(3600);
            }
            if let Err(error) = sync.run_scheduled().await {
                if error.code != "SYNC_BUSY" {
                    log::warn!("Background sync: {}", error.code);
                    if std::time::Instant::now() >= next_sync_notice {
                        next_sync_notice = std::time::Instant::now() + Duration::from_secs(3600);
                        desktop_notifications::notify(&handle,json!({"title":"自动同步或备份失败","body":error.message,"action":"sync","kind":"error","priority":8})).await;
                    }
                    let _ = handle.emit("data-changed", ());
                }
            } else {
                let _ = handle.emit("data-changed", ());
            }
            drop(activity);
            tokio::time::sleep(Duration::from_secs(30)).await;
        }
    });
}
