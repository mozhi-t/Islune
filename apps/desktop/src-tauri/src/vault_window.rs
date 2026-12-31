use std::{
    fs::File,
    io::Read,
    path::{Path, PathBuf},
    sync::{
        Mutex,
        atomic::{AtomicBool, Ordering},
    },
};

use serde::Serialize;
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder, ipc::Invoke};
use tauri_plugin_dialog::DialogExt;
use zeroize::Zeroizing;

use crate::{
    core::{
        credentials::SystemSecretStore,
        error::{CoreError, CoreResult},
        sync_core::{ConfigureSync, RemoteRecovery, encryption, load_recovery_envelope},
        vault::VaultKey,
    },
    state::AppState,
    vault_boot::{AdoptionPhase, FirstRun, Unlock, Workspace},
};

const LOCKED: &str = "vault-locked";
pub(crate) const STARTUP_LOAD: &str = "startup_load";
const LOCKED_COMMANDS: &[&str] = &[
    "vault_status",
    "vault_retry",
    "vault_initialize",
    "vault_recover",
    "sync_clone_link",
    "sync_clone_receive",
    "application_exit",
];

#[derive(Clone, Serialize)]
pub(crate) struct VaultStatus {
    #[serde(rename = "hasCloneLink")]
    has_clone_link: bool,
    phase: &'static str,
    code: String,
    message: String,
}

pub(crate) struct Controller {
    workspace: Workspace,
    busy: tokio::sync::Mutex<()>,
    ready: AtomicBool,
    status: Mutex<VaultStatus>,
}

impl Controller {
    pub fn new(workspace: Workspace) -> Self {
        Self {
            workspace,
            busy: tokio::sync::Mutex::new(()),
            ready: AtomicBool::new(false),
            status: Mutex::new(VaultStatus {
                has_clone_link: false,
                phase: "starting",
                code: String::new(),
                message: "正在检查数据库".into(),
            }),
        }
    }

    pub(crate) fn may_accept_startup_link(&self) -> bool {
        self.workspace
            .storage_adoption()
            .is_ok_and(|job| job.is_none())
    }

    fn set_status(&self, phase: &'static str, code: &str, message: &str) {
        if let Ok(mut status) = self.status.lock() {
            *status = VaultStatus {
                has_clone_link: false,
                phase,
                code: code.into(),
                message: message.into(),
            };
        }
    }
}

pub(crate) fn locked_error() -> CoreError {
    CoreError::new("VAULT_LOCKED", "数据库已锁定")
}

pub(crate) fn ready(app: &AppHandle) -> bool {
    app.try_state::<Controller>()
        .is_some_and(|controller| controller.ready.load(Ordering::Acquire))
}

pub(crate) fn can_initialize(app: &AppHandle) -> bool {
    let controller = app.state::<Controller>();
    !ready(app)
        && controller
            .status
            .lock()
            .is_ok_and(|s| s.phase == "locked" && s.code == "VAULT_NEW")
}

pub(crate) async fn initialize_paired(
    app: &AppHandle,
    verified: &crate::core::sync_core::pairing::Verified,
    job: uuid::Uuid,
    first_run: FirstRun,
) -> CoreResult<()> {
    let controller = app.state::<Controller>();
    let _busy = controller
        .busy
        .try_lock()
        .map_err(|_| CoreError::new("VAULT_BUSY", "数据库操作正在进行"))?;
    if !can_initialize(app) {
        return Err(locked_error());
    }
    verified.initialize(
        &controller.workspace,
        std::sync::Arc::new(SystemSecretStore),
        job,
        first_run,
    )?;
    controller.set_status("starting", "", "正在重新启动并进行首次同步");
    Ok(())
}

pub(crate) fn visible_window(app: &AppHandle) -> Option<WebviewWindow> {
    if ready(app) {
        app.get_webview_window("main")
    } else {
        app.get_webview_window(LOCKED)
            .or_else(|| app.get_webview_window("main"))
    }
}

pub(crate) fn allows(invoke: &Invoke<tauri::Wry>) -> bool {
    let webview = invoke.message.webview();
    let command = invoke.message.command();
    if command == STARTUP_LOAD {
        return webview.label() == "main";
    }
    if matches!(command, "sync_clone_receive" | "sync_clone_link") {
        return if ready(webview.app_handle()) {
            webview.label() == "main"
        } else {
            webview.label() == LOCKED && can_initialize(webview.app_handle())
        };
    }
    if command == "sync_clone_share" {
        return webview.label() == "main" && ready(webview.app_handle());
    }
    if ready(webview.app_handle()) {
        if webview.label() == crate::desktop_notifications::WINDOW {
            return matches!(
                command,
                "notification_popup_snapshot" | "notification_popup_action"
            );
        }
        if webview.label() == crate::commands::plugins::MARKET_WINDOW {
            return matches!(
                command,
                "plugin_list"
                    | "plugin_market_catalog"
                    | "plugin_catalog_restore"
                    | "plugin_catalog_browse"
                    | "plugin_catalog_inspect"
                    | "plugin_catalog_install"
                    | "plugin_open_market_directory"
                    | "plugin_inspect"
                    | "plugin_install"
                    | "plugin_enable"
                    | "privacy_password_activity"
            );
        }
        matches!(webview.label(), "main" | "capture")
            && (!LOCKED_COMMANDS.contains(&command) || command == "application_exit")
    } else {
        (webview.label() == LOCKED && LOCKED_COMMANDS.contains(&command))
            || (webview.label() == "main" && command == "application_exit")
    }
}

fn show_locked(app: &AppHandle) {
    if ready(app) || app.get_webview_window(LOCKED).is_some() {
        return;
    }
    let fresh = can_initialize(app);
    let builder = WebviewWindowBuilder::new(app, LOCKED, WebviewUrl::App("index.html".into()))
        .title(if fresh {
            "Islune"
        } else {
            "Islune · 数据库"
        })
        .inner_size(if fresh { 1080. } else { 600. }, 660.)
        .min_inner_size(
            if fresh { 780. } else { 420. },
            if fresh { 600. } else { 420. },
        )
        .center()
        .initialization_script("window.__ISLUNE_VAULT_LOCKED__ = true;");
    match crate::window_privacy::build(app, builder, true) {
        Ok(_) => {
            if let Some(startup) = app.get_webview_window("main") {
                let _ = startup.destroy();
            }
        }
        Err(error) => log::error!("Unable to create vault window: {error}"),
    }
}

pub(crate) fn begin(app: &AppHandle) {
    let controller = app.state::<Controller>();
    // Let unlock determine VAULT_NEW before showing any splash on a new device.
    if controller.workspace.has_boot_files()
        && controller
            .workspace
            .storage_adoption()
            .is_ok_and(|job| job.is_none())
    {
        match main_builder(app)
            .map(|builder| builder.initialization_script("window.__ISLUNE_STARTUP__ = true;"))
            .and_then(|builder| {
                crate::window_privacy::build(app, builder, true).map_err(window_error)
            }) {
            Ok(_) => return,
            Err(error) => log::warn!("Unable to show startup animation: {}", error.message),
        }
    }
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        let _ = attempt(&handle, Action::Retry).await;
    });
}

#[tauri::command]
pub(crate) async fn startup_load(app: AppHandle) -> CoreResult<Option<CoreError>> {
    let controller = app.state::<Controller>();
    let _busy = controller.busy.lock().await;
    if !ready(&app) {
        attempt_locked(&app, Action::Retry).await?;
    }
    Ok(app.state::<AppState>().plugin_startup_error.clone())
}

enum Action {
    Retry,
    Initialize {
        first_run: FirstRun,
        add_source: bool,
    },
    Recover {
        key: VaultKey,
        backup: Option<PathBuf>,
        remote: Option<Box<(ConfigureSync, Zeroizing<String>)>>,
    },
}

async fn attempt(app: &AppHandle, action: Action) -> CoreResult<()> {
    let controller = app.state::<Controller>();
    let _busy = controller
        .busy
        .try_lock()
        .map_err(|_| CoreError::new("VAULT_BUSY", "数据库操作正在进行"))?;
    attempt_locked(app, action).await
}

async fn attempt_locked(app: &AppHandle, action: Action) -> CoreResult<()> {
    let controller = app.state::<Controller>();
    if ready(app) {
        return Err(locked_error());
    }
    controller.set_status("starting", "", "正在打开数据库");
    let exit_lock = app.state::<crate::storage_verification_exit::VerificationExit>();
    let adoption_id = controller
        .workspace
        .storage_adoption()
        .ok()
        .flatten()
        .filter(|job| matches!(job.phase, AdoptionPhase::Queued | AdoptionPhase::Ready))
        .map(|job| job.id);
    if let Some(id) = adoption_id {
        exit_lock.protect_startup(id);
    }
    let worker = app.clone();
    let result = crate::commands::blocking(move || {
        if worker.try_state::<AppState>().is_some() {
            return if matches!(action, Action::Retry) {
                Ok(None)
            } else {
                Err(CoreError::new(
                    "WINDOW_UNAVAILABLE",
                    "数据库已验证，请重试打开主窗口",
                ))
            };
        }
        let controller = worker.state::<Controller>();
        let mut setup = None;
        let (unlock, remote) = match action {
            Action::Retry => (Unlock::Retry, None),
            Action::Initialize {
                first_run,
                add_source,
            } => {
                setup = Some((first_run, add_source));
                (Unlock::Initialize, None)
            }
            Action::Recover {
                key,
                ref backup,
                remote,
            } => (
                Unlock::Recovery {
                    key,
                    backup: backup.as_deref(),
                },
                remote,
            ),
        };
        let db = controller.workspace.unlock(&SystemSecretStore, unlock)?;
        if let Some((first_run, add_source)) = setup {
            first_run.start(&db, if add_source { "add" } else { "plugins" })?;
        }
        let state = crate::build_state(&worker, controller.workspace.root.clone(), db)?;
        if let Some(remote) = remote {
            let (request, envelope) = *remote;
            state.sync.bind_recovered_source(request)?;
            state.sync.remember_cloud_key_backup(&envelope)?;
        }
        Ok(Some(state))
    })
    .await;
    let result = match result {
        Ok(state) => activate(app, state).await,
        Err(error) => Err(error),
    };
    if let Err(error) = &result {
        if let Some(id) = adoption_id
            && let Ok(request) = exit_lock.begin(id, false)
        {
            request.set_protected(false);
        }
        controller.set_status("locked", &error.code, &error.message);
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || show_locked(&handle));
    }
    result
}

async fn activate(app: &AppHandle, state: Option<AppState>) -> CoreResult<()> {
    let (send, receive) = tokio::sync::oneshot::channel();
    let handle = app.clone();
    app.run_on_main_thread(move || {
        let _ = send.send(open_main(&handle, state));
    })
    .map_err(|_| CoreError::new("WINDOW_UNAVAILABLE", "无法打开主窗口"))?;
    receive
        .await
        .map_err(|_| CoreError::new("WINDOW_UNAVAILABLE", "无法打开主窗口"))?
}

fn window_error(error: tauri::Error) -> CoreError {
    log::error!("Unable to create the main window: {error}");
    CoreError::new("WINDOW_UNAVAILABLE", "无法创建主窗口")
}

fn main_builder(handle: &AppHandle) -> CoreResult<WebviewWindowBuilder<'_, tauri::Wry, AppHandle>> {
    let config = handle
        .config()
        .app
        .windows
        .iter()
        .find(|window| window.label == "main");
    let config = config.ok_or_else(|| CoreError::new("WINDOW_UNAVAILABLE", "找不到主窗口配置"))?;
    WebviewWindowBuilder::from_config(handle, config).map_err(window_error)
}

fn open_main(handle: &AppHandle, state: Option<AppState>) -> CoreResult<()> {
    if let Some(state) = state {
        handle.manage(state);
    }
    let controller = handle.state::<Controller>();
    let preferences =
        crate::desktop_preferences::WindowPreferences::read(&handle.state::<AppState>().database);
    let resume_adoption = controller
        .workspace
        .storage_adoption()
        .ok()
        .flatten()
        .is_some();
    controller.ready.store(true, Ordering::Release);
    let window = handle.get_webview_window("main").map_or_else(
        || {
            main_builder(handle).and_then(|builder| {
                let builder = builder
                    .focused(false)
                    .always_on_top(preferences.always_on_top)
                    .initialization_script("window.__ISLUNE_STARTUP_READY__ = true;");
                let builder = if resume_adoption {
                    builder.initialization_script("window.__ISLUNE_STORAGE_ADOPTION__ = true;")
                } else {
                    builder
                };
                crate::window_privacy::build(handle, builder, false).map_err(window_error)
            })
        },
        Ok,
    );
    let window = match window {
        Ok(window) => window,
        Err(error) => {
            controller.ready.store(false, Ordering::Release);
            if let Some(partial) = handle.get_webview_window("main") {
                let _ = partial.destroy();
            }
            return Err(error);
        }
    };
    if let Err(error) = window.set_always_on_top(preferences.always_on_top) {
        log::warn!("Unable to restore always-on-top: {error}");
    }
    crate::window_placement::restore_main_window(&window, &preferences);
    if let Err(error) = window.show() {
        controller.ready.store(false, Ordering::Release);
        let _ = window.destroy();
        log::error!("Unable to show the main window: {error}");
        return Err(CoreError::new("WINDOW_UNAVAILABLE", "无法打开主窗口"));
    }
    let _ = window.set_focus();
    crate::start_workers(handle);
    if let Some(locked) = handle.get_webview_window(LOCKED) {
        let _ = locked.destroy();
    }
    Ok(())
}

#[tauri::command]
pub(crate) fn vault_status(
    controller: tauri::State<Controller>,
    pairings: tauri::State<crate::commands::pairing::Pairings>,
) -> CoreResult<VaultStatus> {
    controller
        .status
        .lock()
        .map(|status| {
            let mut status = status.clone();
            status.has_clone_link = status.code == "VAULT_NEW" && pairings.has_incoming();
            status
        })
        .map_err(|_| locked_error())
}

#[tauri::command]
pub(crate) async fn vault_retry(app: AppHandle) -> CoreResult<()> {
    attempt(&app, Action::Retry).await
}

#[tauri::command]
pub(crate) async fn vault_initialize(
    app: AppHandle,
    first_run: FirstRun,
    add_source: bool,
) -> CoreResult<()> {
    attempt(
        &app,
        Action::Initialize {
            first_run,
            add_source,
        },
    )
    .await
}

async fn pick(app: &AppHandle, name: &str, extensions: &[&str]) -> CoreResult<PathBuf> {
    let (send, receive) = tokio::sync::oneshot::channel();
    let mut dialog = app.dialog().file().add_filter(name, extensions);
    if let Some(window) = app.get_webview_window(LOCKED) {
        dialog = dialog.set_parent(&window);
    }
    dialog.pick_file(move |file| {
        let _ = send.send(file);
    });
    receive
        .await
        .ok()
        .flatten()
        .and_then(|file| file.into_path().ok())
        .ok_or_else(|| CoreError::new("RECOVERY_CANCELLED", "已取消选择"))
}

fn read_key_file(path: &Path) -> CoreResult<Zeroizing<String>> {
    let mut value = Zeroizing::new(String::new());
    File::open(path)?.take(8193).read_to_string(&mut value)?;
    if value.len() > 8192 {
        return Err(encryption::authentication_error());
    }
    Ok(value)
}

#[tauri::command]
pub(crate) async fn vault_recover(
    app: AppHandle,
    from_file: bool,
    root_key: Option<String>,
    with_backup: bool,
    passphrase: Option<String>,
    remote: Option<RemoteRecovery>,
) -> CoreResult<()> {
    let controller = app.state::<Controller>();
    let _busy = controller
        .busy
        .try_lock()
        .map_err(|_| CoreError::new("VAULT_BUSY", "数据库操作正在进行"))?;
    if ready(&app)
        || (from_file && remote.is_some())
        || (root_key.is_some() && (from_file || remote.is_some()))
    {
        return Err(locked_error());
    }
    let passphrase = passphrase.map(Zeroizing::new);
    let mut remote = remote.map(ConfigureSync::from);
    let envelope = if let Some(value) = root_key {
        Zeroizing::new(value)
    } else if from_file {
        let path = pick(&app, "Islune 根秘钥", &["json", "txt", "islune-recovery"]).await?;
        crate::commands::blocking(move || read_key_file(&path)).await?
    } else {
        let encoded = Zeroizing::new(
            load_recovery_envelope(&controller.workspace.root, remote.as_mut()).await?,
        );
        encryption::recovery_identity(&encoded)?;
        encoded
    };
    let (id, root, envelope) = crate::commands::blocking(move || {
        let (id, root) =
            encryption::import_key(&envelope, passphrase.as_deref().map(String::as_str))?;
        Ok((id, root, envelope))
    })
    .await?;
    let key = VaultKey::new(id, root)?;
    let backup = if with_backup {
        Some(pick(&app, "Islune 备份", &["islune-backup", "enc"]).await?)
    } else {
        None
    };
    attempt_locked(
        &app,
        Action::Recover {
            key,
            backup,
            remote: remote.map(|request| Box::new((request, envelope))),
        },
    )
    .await
}

#[cfg(test)]
#[test]
fn lock_window_permissions_match_the_rust_allowlist() {
    let capability: serde_json::Value =
        serde_json::from_str(include_str!("../capabilities/vault-locked.json")).unwrap();
    assert_eq!(capability["windows"], serde_json::json!([LOCKED]));
    assert_eq!(
        capability["permissions"],
        serde_json::json!(
            LOCKED_COMMANDS
                .iter()
                .map(|command| format!("allow-{}", command.replace('_', "-")))
                .collect::<Vec<_>>()
        )
    );
    let config: serde_json::Value =
        serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
    assert_eq!(
        config["app"]["security"]["capabilities"],
        serde_json::json!([
            "main",
            "capture",
            LOCKED,
            "marketplace",
            "storage-maintenance",
            "notification-popup"
        ])
    );
    let windows_config: serde_json::Value =
        serde_json::from_str(include_str!("../tauri.windows.conf.json")).unwrap();
    assert_eq!(config["app"]["windows"][0]["create"], false);
    assert_eq!(windows_config["app"]["windows"][0]["create"], false);
    for (label, source) in [
        ("main", include_str!("../capabilities/main.json")),
        ("capture", include_str!("../capabilities/capture.json")),
        (
            "marketplace",
            include_str!("../capabilities/marketplace.json"),
        ),
        (
            "storage-maintenance",
            include_str!("../capabilities/storage-maintenance.json"),
        ),
        (
            "notification-popup",
            include_str!("../capabilities/notification-popup.json"),
        ),
    ] {
        let capability: serde_json::Value = serde_json::from_str(source).unwrap();
        assert_eq!(capability["windows"], serde_json::json!([label]));
        assert!(capability.get("webviews").is_none());
        assert_eq!(
            capability["permissions"]
                .as_array()
                .unwrap()
                .contains(&serde_json::json!("allow-startup-load")),
            label == "main"
        );
    }
}
