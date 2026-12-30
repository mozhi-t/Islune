mod data;
mod plugins;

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
    vault_boot::{Unlock, Workspace},
};
use serde_json::{Value, json};
use std::{
    path::PathBuf,
    sync::{Arc, Mutex},
};
use tauri::{Manager, State, Wry, plugin::PluginHandle};
use tempfile::NamedTempFile;
use zeroize::Zeroizing;

struct AndroidHost(PluginHandle<Wry>);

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

struct AppState {
    root: PathBuf,
    db: Arc<Database>,
    plugins: Arc<PluginManager>,
    services: Arc<CoreServices>,
    sync: Arc<SyncCore>,
    staged_plugin: Mutex<Option<plugins::StagedPlugin>>,
    staged_backup: Mutex<Option<NamedTempFile>>,
    pane: tokio::sync::Mutex<Option<plugins::Pane>>,
    plugin_channel: tauri::ipc::Channel<Value>,
}

async fn blocking<T: Send + 'static>(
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
    db.plugin_data.on_change(move || {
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
        db,
        plugins,
        services,
        root,
        staged_plugin: Mutex::default(),
        staged_backup: Mutex::default(),
        pane: tokio::sync::Mutex::default(),
    })
}

#[tauri::command]
async fn mobile_vault_open(
    app: tauri::AppHandle,
    vault: State<'_, Vault>,
    host: State<'_, AndroidHost>,
    action: String,
    recovery_key: Option<String>,
    passphrase: Option<String>,
) -> CoreResult<bool> {
    let _guard = vault.gate.lock().await;
    if app.try_state::<AppState>().is_some() {
        return Ok(true);
    }
    if !matches!(action.as_str(), "retry" | "initialize" | "restore") {
        return Err(CoreError::new("INVALID_ARGUMENT", "数据库操作无效"));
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
        build_state(root, db, secrets)
    })
    .await?;
    app.manage(state);
    Ok(true)
}

pub(super) fn run() {
    tauri::Builder::default()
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
            app.manage(Vault {
                root,
                gate: tokio::sync::Mutex::default(),
            });
            Ok(())
        })
        .invoke_handler({
            let handler: fn(tauri::ipc::Invoke<Wry>) -> bool = tauri::generate_handler![
                mobile_vault_open,
                data::setting_get,
                data::setting_set,
                data::dashboard_load,
                data::dashboard_save,
                data::data_info,
                data::data_integrity,
                data::cache_clear,
                data::attachment_cleanup,
                data::backup_list,
                data::backup_delete_snapshot,
                data::backup_export,
                data::backup_pick,
                data::backup_restore,
                data::backup_cancel,
                data::recovery_export,
                plugins::plugin_list,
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
                handler(invoke)
            }
        })
        .run(tauri::generate_context!())
        .expect("Islune Android could not start");
}
