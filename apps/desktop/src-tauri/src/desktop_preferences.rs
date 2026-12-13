use std::{fs::File, path::PathBuf, sync::Mutex};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::{AppHandle, Emitter, Manager, State, WebviewWindow};

use crate::{
    commands::blocking,
    core::{
        database::Database,
        error::{CoreError, CoreResult},
        sync::write_json_atomic,
    },
    state::AppState,
    storage,
    storage_maintenance::{self, Activity},
    window_privacy,
};

const GENERAL: &str = "general.preferences";

pub(super) fn migrate_autostart_name(app: &AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    use crate::installed_storage::{
        DATA_LOCATION_FILE, LEGACY_PRODUCT_NAME, install_directory, program_identity,
    };
    use tauri_plugin_autostart::ManagerExt;

    let program = program_identity()?;
    if cfg!(debug_assertions)
        || !install_directory(&program).is_some_and(|path| path.join(DATA_LOCATION_FILE).is_file())
    {
        return Ok(());
    }

    let previous = auto_launch::AutoLaunchBuilder::new()
        .set_app_name(LEGACY_PRODUCT_NAME)
        .set_app_path(&program.to_string_lossy())
        .build()?;
    if !previous.is_enabled()? {
        return Ok(());
    }

    let current = app.autolaunch();
    let was_enabled = current.is_enabled()?;
    if !was_enabled {
        current.enable()?;
    }
    if let Err(error) = previous.disable() {
        if !was_enabled {
            let _ = current.disable();
        }
        return Err(error.into());
    }
    Ok(())
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum CloseMode {
    Ask,
    Exit,
    Tray,
}

pub(super) struct WindowPreferences {
    pub remember_position: bool,
    pub remember_size: bool,
    pub always_on_top: bool,
}

impl WindowPreferences {
    pub fn read(database: &Database) -> Self {
        let value = database.get_setting(GENERAL).unwrap_or_else(|error| {
            log::warn!("Could not read window preferences: {error}");
            Value::Null
        });
        Self {
            remember_position: value["rememberWindowPosition"].as_bool() == Some(true),
            remember_size: value["rememberWindowSize"].as_bool() != Some(false),
            always_on_top: value["alwaysOnTop"].as_bool() == Some(true),
        }
    }
}

fn close_mode(preferences: &Value) -> CloseMode {
    match preferences["closeMode"].as_str() {
        Some("ask") => CloseMode::Ask,
        Some("exit") => CloseMode::Exit,
        Some("tray") => CloseMode::Tray,
        _ => match preferences["closeToTray"].as_bool() {
            Some(true) => CloseMode::Tray,
            Some(false) => CloseMode::Exit,
            None => CloseMode::Ask,
        },
    }
}

pub(super) fn request_close(window: &tauri::Window) {
    let app = window.app_handle();
    let Some(state) = app.try_state::<AppState>() else {
        return;
    };
    let preferences = state.database.get_setting(GENERAL).unwrap_or(Value::Null);
    match close_mode(&preferences) {
        CloseMode::Ask => {
            let _ = window.emit("request-close-choice", ());
        }
        CloseMode::Tray => {
            let _ = window.hide();
        }
        CloseMode::Exit if crate::privacy_password::is_locked(app) => {
            crate::request_native_exit(app)
        }
        CloseMode::Exit => {
            let _ = window.emit("request-exit", ());
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum CloseAction {
    Exit,
    Tray,
}

#[tauri::command]
pub(super) async fn application_resolve_close(
    _activity: Activity,
    app: AppHandle,
    window: WebviewWindow,
    state: State<'_, AppState>,
    action: CloseAction,
    remember: bool,
    skip_update: Option<bool>,
) -> CoreResult<()> {
    if crate::storage_verification_exit::block_exit(&app) {
        return Ok(());
    }
    if storage_maintenance::block_normal_exit(&app) {
        return Err(CoreError::new("STORAGE_BUSY", "请等待数据维护完成"));
    }
    if remember {
        let mode = match action {
            CloseAction::Exit => CloseMode::Exit,
            CloseAction::Tray => CloseMode::Tray,
        };
        let database = state.database.clone();
        blocking(move || database.set_general_preference("closeMode", json!(mode))).await?;
    }
    match action {
        CloseAction::Exit => crate::application_exit(app, skip_update).await?,
        CloseAction::Tray => window.hide().map_err(window_error)?,
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(tag = "key", content = "value", rename_all = "camelCase")]
pub(super) enum GeneralPreference {
    CloseMode(CloseMode),
    StartupPage(String),
    RememberWindowPosition(bool),
    RememberWindowSize(bool),
    AlwaysOnTop(bool),
    PreloadPlugins(bool),
    RetainPluginPages(bool),
}

#[tauri::command]
pub(super) async fn general_preference_set(
    _activity: Activity,
    app: AppHandle,
    window: WebviewWindow,
    state: State<'_, AppState>,
    preference: GeneralPreference,
) -> CoreResult<Value> {
    let database = state.database.clone();
    let (field, value) = match preference {
        GeneralPreference::CloseMode(mode) => ("closeMode", json!(mode)),
        GeneralPreference::StartupPage(page) => {
            if !matches!(
                page.as_str(),
                "last"
                    | "/"
                    | "/notes"
                    | "/task-list"
                    | "/fragments"
                    | "/subscriptions"
                    | "/whiteboard"
                    | "/settings"
            ) {
                return Err(CoreError::new("INVALID_ARGUMENT", "启动页不可用"));
            }
            ("startupPage", json!(page))
        }
        GeneralPreference::RememberWindowPosition(enabled) => {
            ("rememberWindowPosition", json!(enabled))
        }
        GeneralPreference::RememberWindowSize(enabled) => ("rememberWindowSize", json!(enabled)),
        GeneralPreference::PreloadPlugins(enabled) => ("preloadPlugins", json!(enabled)),
        GeneralPreference::RetainPluginPages(enabled) => ("retainPluginPages", json!(enabled)),
        GeneralPreference::AlwaysOnTop(enabled) => {
            return window_privacy::on_main(&app, move || {
                let previous = window.is_always_on_top().map_err(window_error)?;
                window.set_always_on_top(enabled).map_err(window_error)?;
                let result = database.set_general_preference("alwaysOnTop", json!(enabled));
                if result.is_err()
                    && let Err(error) = window.set_always_on_top(previous)
                {
                    log::warn!("Could not restore window stacking: {error}");
                }
                result
            })
            .await
            .map_err(window_error)?;
        }
    };
    blocking(move || database.set_general_preference(field, value)).await
}

fn window_error(error: tauri::Error) -> CoreError {
    log::warn!("Desktop window operation failed: {error}");
    CoreError::new("WINDOW_UNAVAILABLE", "无法应用窗口设置，请重试")
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct RenderingStatus {
    supported: bool,
    enabled: bool,
    active: bool,
}

pub(super) struct Rendering {
    path: PathBuf,
    active: bool,
    desired: Mutex<bool>,
}

impl Rendering {
    pub fn load(path: PathBuf) -> Self {
        // WebView2 fixes its browser arguments on creation, even on the vault unlock screen.
        let active = match storage::metadata(&path) {
            Ok(None) => true,
            Ok(Some(_)) => File::open(&path)
                .map_err(CoreError::from)
                .and_then(|file| serde_json::from_reader(file).map_err(CoreError::from))
                .unwrap_or_else(|error| {
                    log::warn!("Could not read rendering preference: {error}");
                    true
                }),
            Err(error) => {
                log::warn!("Could not open rendering preference: {error}");
                true
            }
        };
        Self {
            path,
            active,
            desired: Mutex::new(active),
        }
    }

    #[cfg(windows)]
    pub fn browser_arguments(&self) -> Option<&'static str> {
        // Keep Wry's normal WebView2 feature flags when replacing its argument string.
        (!self.active).then_some(
            "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --disable-gpu",
        )
    }

    fn status(&self, enabled: bool) -> RenderingStatus {
        RenderingStatus {
            supported: cfg!(windows),
            enabled,
            active: self.active,
        }
    }

    fn set(&self, enabled: bool) -> CoreResult<RenderingStatus> {
        let mut desired = self.desired.lock().map_err(|_| unavailable_rendering())?;
        if *desired != enabled {
            write_json_atomic(&self.path, &enabled)?;
            *desired = enabled;
        }
        Ok(self.status(*desired))
    }
}

#[tauri::command]
pub(super) fn rendering_status(
    _activity: Activity,
    state: State<'_, Rendering>,
) -> CoreResult<RenderingStatus> {
    let desired = state.desired.lock().map_err(|_| unavailable_rendering())?;
    Ok(state.status(*desired))
}

#[tauri::command]
pub(super) async fn rendering_preference_set(
    _activity: Activity,
    app: AppHandle,
    enabled: bool,
) -> CoreResult<RenderingStatus> {
    if !cfg!(windows) {
        return Err(unavailable_rendering());
    }
    blocking(move || app.state::<Rendering>().set(enabled)).await
}

fn unavailable_rendering() -> CoreError {
    CoreError::new("RENDERING_UNAVAILABLE", "当前无法更改 GPU 硬件加速设置")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn close_asks_by_default_and_preserves_an_explicit_legacy_choice() {
        assert_eq!(close_mode(&json!({})), CloseMode::Ask);
        assert_eq!(close_mode(&json!({"closeToTray": true})), CloseMode::Tray);
        assert_eq!(close_mode(&json!({"closeToTray": false})), CloseMode::Exit);
        assert_eq!(
            close_mode(&json!({"closeToTray": true, "closeMode": "ask"})),
            CloseMode::Ask
        );
    }

    #[test]
    fn changing_rendering_preferences_only_changes_the_next_process() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("rendering.json");
        let running = Rendering::load(path.clone());
        let saved = running.set(false).unwrap();
        assert!(!saved.enabled);
        assert!(saved.active);
        let restarted = Rendering::load(path);
        assert!(!restarted.active);
        #[cfg(windows)]
        assert!(
            restarted
                .browser_arguments()
                .unwrap()
                .contains("--disable-gpu")
        );
    }

    #[test]
    fn remembering_a_close_choice_preserves_other_startup_settings() {
        let database = Database::open(std::path::Path::new(":memory:")).unwrap();
        database
            .set_setting(GENERAL, json!({"startupPage": "/notes"}))
            .unwrap();
        database
            .set_general_preference("closeMode", json!(CloseMode::Tray))
            .unwrap();
        assert_eq!(
            database.get_setting(GENERAL).unwrap(),
            json!({"startupPage": "/notes", "closeMode": "tray"})
        );
    }
}
