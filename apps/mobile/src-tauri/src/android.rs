mod data;
mod jobs;
mod mobile_markdown;
pub(crate) mod network;
pub(crate) mod plugins;
mod transfers;
mod updates;
use crate::{
    catalog_plugin_updates as catalog,
    commands::{capture, data as shared, pairing, sync},
    privacy_password as privacy,
    storage_maintenance::Normal,
    storage_verification_exit::VerificationExit,
};

use crate::{
    core::{
        credentials::SecretStore,
        database::Database,
        error::{CoreError, CoreResult},
        plugin::PluginManager,
        services::CoreServices,
        sync_core::{SyncCore, encryption},
        vault::VaultKey,
    },
    vault_boot::{AdoptionPhase, Unlock, Workspace},
};
use serde_json::{Value, json};
use std::{
    path::PathBuf,
    sync::{Arc, Mutex},
};
use tauri::{Manager, State, Wry, plugin::PluginHandle};
use tempfile::NamedTempFile;
use zeroize::Zeroizing;

pub(crate) struct AndroidHost(PluginHandle<Wry>);

struct AndroidSecrets(tauri::AppHandle);

impl SecretStore for AndroidSecrets {
    fn get(&self, name: &str) -> CoreResult<Option<String>> {
        self.0
            .state::<AndroidHost>()
            .0
            .run_mobile_plugin::<Value>("readSecret", json!({ "name": name }))
            .map(|value| value["value"].as_str().map(str::to_owned))
            .map_err(|_| credential_error())
    }

    fn set(&self, name: &str, value: &str) -> CoreResult<()> {
        self.0
            .state::<AndroidHost>()
            .0
            .run_mobile_plugin::<Value>("writeSecret", json!({ "name": name, "value": value }))
            .map(|_| ())
            .map_err(|_| credential_error())
    }

    fn remove(&self, name: &str) -> CoreResult<()> {
        self.0
            .state::<AndroidHost>()
            .0
            .run_mobile_plugin::<Value>("removeSecret", json!({ "name": name }))
            .map(|_| ())
            .map_err(|_| credential_error())
    }
}

fn credential_error() -> CoreError {
    CoreError::new(
        "CREDENTIAL_STORE_UNAVAILABLE",
        "无法使用 Android 安全凭据存储",
    )
}

struct Vault {
    root: PathBuf,
    gate: tokio::sync::Mutex<()>,
}

pub(crate) struct AppState {
    pub(crate) data_dir: PathBuf,
    pub(crate) database: Arc<Database>,
    pub(crate) plugins: Arc<PluginManager>,
    pub(crate) services: Arc<CoreServices>,
    pub(crate) sync: Arc<SyncCore>,
    pub(crate) privacy_password: privacy::PrivacyPassword,
    pub(crate) catalog_updates: catalog::CatalogUpdates,
    staged_plugin: Mutex<Option<plugins::StagedPlugin>>,
    staged_backup: Mutex<Option<NamedTempFile>>,
    documents: Mutex<transfers::Documents>,
    reminder_refresh: Arc<tokio::sync::Notify>,
    panes: tokio::sync::Mutex<Vec<plugins::Pane>>,
    plugin_channel: tauri::ipc::Channel<Value>,
}

pub(crate) async fn blocking<T: Send + 'static>(
    task: impl FnOnce() -> CoreResult<T> + Send + 'static,
) -> CoreResult<T> {
    tauri::async_runtime::spawn_blocking(task)
        .await
        .map_err(|_| CoreError::new("SERVICE_UNAVAILABLE", "后台操作未能完成，请重试"))?
}

fn service_unavailable() -> CoreError {
    CoreError::new("SERVICE_UNAVAILABLE", "服务暂时不可用，请重试")
}

fn native_error(error: tauri::plugin::mobile::PluginInvokeError) -> CoreError {
    log::warn!("Android host operation failed: {error}");
    CoreError::new("ANDROID_HOST_ERROR", "Android 系统操作未完成")
}

async fn native(
    host: &AndroidHost,
    command: &str,
    payload: impl serde::Serialize,
) -> CoreResult<Value> {
    host.0
        .run_mobile_plugin_async(command, payload)
        .await
        .map_err(native_error)
}

fn temp_file(root: &std::path::Path, suffix: &str) -> CoreResult<NamedTempFile> {
    let staging = root.join("transfers");
    std::fs::create_dir_all(&staging)?;
    Ok(tempfile::Builder::new()
        .suffix(suffix)
        .tempfile_in(staging)?)
}

async fn pick_import(host: &AndroidHost, file: &NamedTempFile, limit: u64) -> CoreResult<bool> {
    let result = native(
        host,
        "importFile",
        json!({ "path": file.path(), "limit": limit }),
    )
    .await?;
    Ok(result["picked"] == true)
}

fn build_state(root: PathBuf, db: Database, secrets: Arc<AndroidSecrets>) -> CoreResult<AppState> {
    let db = Arc::new(db);
    let main = secrets.0.clone();
    let reminder_refresh = Arc::new(tokio::sync::Notify::new());
    let changes = reminder_refresh.clone();
    db.plugin_data.on_change(move || {
        changes.notify_one();
        use tauri::Emitter;
        let _ = main.emit_to("main", "plugin-data-changed", ());
    });
    let services = Arc::new(CoreServices::new(root.clone(), db.clone())?);
    let plugins = Arc::new(PluginManager::new(root.join("plugins"), db.clone())?);
    let dispatcher = services.clone();
    plugins.set_service_dispatcher(Arc::new(move |caller, operation, payload| {
        if operation == "attachments.import" {
            return Err(CoreError::new(
                "PERMISSION_DENIED",
                "插件不能指定本机文件路径",
            ));
        }
        dispatcher.request(caller, operation, payload)
    }))?;
    Ok(AppState {
        plugin_channel: plugins::bridge(secrets.0.clone()),
        sync: Arc::new(SyncCore::with_secrets(root.clone(), db.clone(), secrets)?),
        privacy_password: privacy::PrivacyPassword::load(&db)?,
        catalog_updates: Default::default(),
        database: db,
        plugins,
        services,
        data_dir: root,
        staged_plugin: Mutex::default(),
        staged_backup: Mutex::default(),
        documents: Mutex::default(),
        reminder_refresh,
        panes: tokio::sync::Mutex::default(),
    })
}

#[tauri::command]
async fn mobile_app_info(app: tauri::AppHandle, host: State<'_, AndroidHost>) -> CoreResult<Value> {
    native(
        &host,
        "appInfo",
        json!({ "releaseId": app.config().identifier }),
    )
    .await
}

#[tauri::command]
async fn mobile_system_bars(
    host: State<'_, AndroidHost>,
    dark: Option<bool>,
    follow_system: Option<bool>,
) -> CoreResult<Value> {
    native(
        &host,
        "systemBars",
        json!({ "dark": dark, "followSystem": follow_system }),
    )
    .await
}

#[tauri::command]
async fn mobile_vault_open(
    app: tauri::AppHandle,
    host: State<'_, AndroidHost>,
    action: String,
    recovery_key: Option<String>,
    passphrase: Option<String>,
    first_run: Option<crate::vault_boot::FirstRun>,
    add_source: Option<bool>,
) -> CoreResult<bool> {
    let vault = app.state::<Vault>();
    let _guard = vault.gate.lock().await;
    if app.try_state::<AppState>().is_some() {
        return Ok(true);
    }
    if !matches!(action.as_str(), "retry" | "initialize" | "restore") {
        return Err(CoreError::new("INVALID_ARGUMENT", "数据库操作无效"));
    }
    if let Some(job) = (Workspace {
        root: vault.root.clone(),
    })
    .storage_adoption()?
    .filter(|job| matches!(job.phase, AdoptionPhase::Queued | AdoptionPhase::Ready))
    {
        app.state::<VerificationExit>().protect_startup(job.id);
    }
    // A missing trust store must not prevent opening an offline vault.
    if let Err(error) = network::initialize(&host).await {
        log::warn!("Unable to read Android system trust store: {}", error.code);
    }
    let backup = if action == "restore" {
        let file = temp_file(&vault.root, ".islune-backup")?;
        if !pick_import(&host, &file, data::BACKUP_LIMIT).await? {
            return Ok(false);
        }
        Some(file)
    } else {
        None
    };
    let root = vault.root.clone();
    let secrets = Arc::new(AndroidSecrets(app.clone()));
    let state = blocking(move || {
        let workspace = Workspace { root: root.clone() };
        let mode = match action.as_str() {
            "initialize" => Unlock::Initialize,
            "restore" => {
                let encoded = Zeroizing::new(recovery_key.unwrap_or_default());
                let passphrase = passphrase.map(Zeroizing::new);
                let (id, key) = encryption::import_key(
                    encoded.trim(),
                    passphrase.as_ref().map(|value| value.as_str()),
                )?;
                Unlock::Recovery {
                    key: VaultKey::new(id, key)?,
                    backup: backup.as_ref().map(|file| file.path()),
                }
            }
            _ => Unlock::Retry,
        };
        let db = workspace.unlock(secrets.as_ref(), mode)?;
        if action == "initialize"
            && let Some(setup) = first_run
        {
            setup.start(
                &db,
                if add_source.unwrap_or_default() {
                    "add"
                } else {
                    "plugins"
                },
            )?;
        }
        build_state(root, db, secrets)
    })
    .await?;
    let secure = state.database.get_setting("ui.mobileScreenProtection")? == true;
    native(&host, "screenProtection", json!({"enabled":secure})).await?;
    app.manage(state);
    privacy::start_worker(&app);
    jobs::start(&app);
    Ok(true)
}

pub(crate) fn can_initialize(app: &tauri::AppHandle) -> bool {
    app.try_state::<AppState>().is_none()
        && app.try_state::<Vault>().is_some_and(|vault| {
            !Workspace {
                root: vault.root.clone(),
            }
            .has_boot_files()
        })
}

pub(crate) fn locked_error() -> CoreError {
    CoreError::new("VAULT_LOCKED", "请先打开本地数据库")
}

pub(crate) async fn initialize_paired(
    app: &tauri::AppHandle,
    binding: &crate::core::sync_core::pairing::Verified,
    job: uuid::Uuid,
    setup: crate::vault_boot::FirstRun,
) -> CoreResult<()> {
    let vault = app.state::<Vault>();
    let _guard = vault.gate.lock().await;
    if !can_initialize(app) {
        return Err(locked_error());
    }
    binding.initialize(
        &Workspace {
            root: vault.root.clone(),
        },
        Arc::new(AndroidSecrets(app.clone())),
        job,
        setup,
    )
}

pub(crate) async fn restart(app: &tauri::AppHandle) -> CoreResult<()> {
    native(&app.state::<AndroidHost>(), "restartApp", json!({})).await?;
    Ok(())
}

pub(crate) async fn dismiss_notifications(
    app: &tauri::AppHandle,
    ids: std::collections::HashSet<String>,
) {
    let _ = native(
        &app.state::<AndroidHost>(),
        "dismissNotifications",
        json!({"ids":ids}),
    )
    .await;
}

pub(super) fn run() {
    tauri::Builder::default()
        .manage(Normal::default())
        .manage(VerificationExit::default())
        .manage(pairing::Pairings::default())
        .plugin(
            tauri_plugin_log::Builder::new()
                .level(log::LevelFilter::Warn)
                .targets([tauri_plugin_log::Target::new(
                    tauri_plugin_log::TargetKind::Stdout,
                )])
                .build(),
        )
        .plugin(
            tauri::plugin::Builder::<Wry, ()>::new("islune-android")
                .setup(|app, api| {
                    let host = api
                        .register_android_plugin("io.github.mozhit.islune.mobile", "AndroidHost")?;
                    app.manage(AndroidHost(host));
                    Ok(())
                })
                .build(),
        )
        .setup(|app| {
            let root = app.path().app_data_dir()?.join("islune");
            let cache = app.path().app_cache_dir()?.join("islune-work");
            std::fs::create_dir_all(&cache)?;
            std::fs::create_dir_all(&root)?;
            let _ = tempfile::env::override_temp_dir(&cache);
            app.manage(updates::Updates::new(&cache));
            if let Err(error) = crate::core::plugin::runtime::configure_engine_cache(&cache) {
                log::warn!("Plugin cache unavailable: {error}");
            }
            app.manage(Vault {
                root,
                gate: tokio::sync::Mutex::default(),
            });
            Ok(())
        })
        .invoke_handler({
            let handler: fn(tauri::ipc::Invoke<Wry>) -> bool = tauri::generate_handler![
                mobile_app_info,
                mobile_system_bars,
                mobile_vault_open,
                updates::mobile_update_check,
                updates::mobile_update_download,
                updates::mobile_update_cancel,
                updates::mobile_update_export,
                data::mobile_read_key,
                shared::dashboard_image,
                shared::database_request,
                shared::service_request,
                shared::resource_request,
                shared::attachment_read,
                transfers::mobile_document,
                transfers::attachment_import,
                transfers::attachment_import_clipboard_image,
                transfers::markdown_import,
                transfers::markdown_export,
                transfers::file_import,
                transfers::file_export,
                transfers::external_open,
                crate::commands::developer_avatar::developer_avatar,
                capture::capture_targets,
                capture::capture_create,
                shared::search_all,
                shared::search_resources,
                shared::data_storage_analysis,
                shared::notification_list,
                shared::notification_read,
                shared::notification_delete,
                sync::sync_status,
                sync::sync_configure,
                sync::sync_conflicts,
                sync::sync_resolve_conflict,
                sync::sync_now,
                sync::storage_source_delete,
                sync::storage_verify,
                sync::storage_adoption_status,
                sync::storage_adoption_dismiss,
                sync::retained_databases,
                sync::backup_configure,
                sync::backup_now,
                sync::recovery_import,
                sync::recovery_set_passphrase,
                sync::recovery_verify_passphrase,
                sync::recovery_update_passphrase,
                sync::recovery_set_cloud_backup,
                sync::recovery_unlock,
                pairing::sync_clone_share,
                pairing::sync_clone_receive,
                pairing::sync_clone_link,
                privacy::privacy_password_status,
                privacy::privacy_password_set,
                privacy::privacy_password_configure,
                privacy::privacy_password_lock,
                privacy::privacy_password_unlock,
                privacy::privacy_password_activity,
                privacy::privacy_password_disable,
                catalog::onboarding_catalog,
                catalog::onboarding_inspect_plugin,
                catalog::onboarding_install_plugin,
                catalog::plugin_catalog_browse,
                catalog::plugin_catalog_inspect,
                catalog::plugin_catalog_install,
                catalog::plugin_catalog_restore,
                plugins::plugin_cached_list,
                catalog::catalog_plugin_updates_check,
                catalog::catalog_plugin_update_start,
                catalog::catalog_plugin_update_status,
                catalog::catalog_plugin_update_clear,
                catalog::catalog_plugin_update_restart,
                data::setting_get,
                data::setting_set,
                data::dashboard_load,
                data::dashboard_save,
                data::data_info,
                data::data_integrity,
                data::cache_clear,
                data::mobile_application_settings,
                data::attachment_cleanup,
                data::backup_list,
                data::backup_delete_snapshot,
                data::backup_export,
                data::backup_pick,
                data::backup_restore,
                data::backup_cancel,
                data::mobile_export_key,
                sync::recovery_export,
                plugins::plugin_list,
                plugins::plugin_settings_get,
                plugins::plugin_setting_set,
                plugins::plugin_settings_save,
                plugins::plugin_procedure,
                crate::notification_disturb::notification_settings_get,
                crate::notification_disturb::notification_settings_update,
                jobs::mobile_notifications,
                jobs::notification_send,
                data::privacy_status,
                data::privacy_set_capture_protection,
                plugins::plugin_data_folders,
                plugins::plugin_data_decide,
                plugins::plugin_contributions,
                plugins::plugin_invoke,
                plugins::plugin_inspect,
                plugins::plugin_cancel_install,
                plugins::plugin_install,
                plugins::plugin_enable,
                plugins::plugin_permissions,
                plugins::plugin_uninstall,
                plugins::plugin_open,
                plugins::plugin_position,
                plugins::mobile_surface_send,
                plugins::plugin_close,
                plugins::mobile_back_listener,
                plugins::mobile_finish,
            ];
            move |invoke: tauri::ipc::Invoke<Wry>| {
                if invoke.message.webview().label() != "main" {
                    invoke.resolver.reject(CoreError::new(
                        "PERMISSION_DENIED",
                        "此界面不能调用 Android 宿主",
                    ));
                    return true;
                }
                let cmd = invoke.message.command();
                if !matches!(
                    cmd,
                    "mobile_back_listener"
                        | "mobile_finish"
                        | "mobile_system_bars"
                        | "mobile_vault_open"
                        | "plugin_close"
                ) && !privacy::allows(invoke.message.webview_ref().app_handle(), cmd)
                {
                    invoke.resolver.reject(privacy::locked_error());
                    return true;
                }
                handler(invoke)
            }
        })
        .run(tauri::generate_context!())
        .expect("Islune Android could not start");
}
