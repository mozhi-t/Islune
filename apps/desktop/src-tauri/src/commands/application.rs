use crate::{
    core::error::{CoreError, CoreResult},
    state::AppState,
};
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};
use tauri::State;
use tauri_plugin_global_shortcut::GlobalShortcutExt;

// The native plugin dispatches to the main loop and waits for its result.
// Always call it from a worker, serializing initial registration and remaps.
static SHORTCUT_UPDATE: Mutex<()> = Mutex::new(());

#[tauri::command]
pub async fn attachment_cleanup(
    state: State<'_, AppState>,
    dry_run: Option<bool>,
) -> CoreResult<Value> {
    let sync = state.sync.clone();
    super::blocking(move || {
        Ok(serde_json::to_value(
            sync.cleanup_orphan_attachments(dry_run.unwrap_or(true))?,
        )?)
    })
    .await
}

pub(crate) fn initialize_shortcut(
    app: tauri::AppHandle,
    database: Arc<crate::core::database::Database>,
) -> CoreResult<()> {
    let _guard = SHORTCUT_UPDATE
        .lock()
        .map_err(|_| CoreError::new("SHORTCUT_UNAVAILABLE", "快捷键服务暂不可用"))?;
    let current = database.get_setting("ui.shortcuts")?;
    let accelerator = current["capture"]
        .as_str()
        .unwrap_or("CommandOrControl+Shift+Space");
    app.global_shortcut().register(accelerator).map_err(|_| {
        CoreError::new(
            "SHORTCUT_CONFLICT",
            "快速收集快捷键被占用，可在设置中重新绑定",
        )
    })
}

#[tauri::command]
pub async fn shortcut_set(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    accelerator: String,
) -> CoreResult<()> {
    if accelerator.len() > 100 || !accelerator.starts_with("CommandOrControl+") {
        return Err(CoreError::new("INVALID_SHORTCUT", "快捷键需要包含Ctrl或⌘"));
    }
    let database = state.database.clone();
    super::blocking(move || update_shortcut(app, database, accelerator)).await
}

fn update_shortcut(
    app: tauri::AppHandle,
    database: Arc<crate::core::database::Database>,
    accelerator: String,
) -> CoreResult<()> {
    let _guard = SHORTCUT_UPDATE
        .lock()
        .map_err(|_| CoreError::new("SHORTCUT_UNAVAILABLE", "快捷键服务暂不可用"))?;
    let mut current = database.get_setting("ui.shortcuts")?;
    if !current.is_object() {
        current = json!({})
    }
    let old = current["capture"]
        .as_str()
        .unwrap_or("CommandOrControl+Shift+Space")
        .to_owned();
    if old == accelerator && app.global_shortcut().is_registered(accelerator.as_str()) {
        return Ok(());
    }
    app.global_shortcut()
        .register(accelerator.as_str())
        .map_err(|_| {
            CoreError::new(
                "SHORTCUT_CONFLICT",
                "该快捷键不可用，可能已被系统或其他应用占用",
            )
        })?;
    current["capture"] = json!(accelerator);
    if let Err(error) = database.set_setting("ui.shortcuts", current) {
        let _ = app.global_shortcut().unregister(accelerator.as_str());
        return Err(error);
    }
    if old != accelerator {
        let _ = app.global_shortcut().unregister(old.as_str());
    }
    Ok(())
}
#[tauri::command]
pub fn open_data_directory(state: State<AppState>) -> CoreResult<()> {
    open_directory(&state.data_dir)
}

pub(super) fn open_directory(directory: &std::path::Path) -> CoreResult<()> {
    #[cfg(target_os = "windows")]
    let mut command = std::process::Command::new("explorer.exe");
    #[cfg(target_os = "macos")]
    let mut command = std::process::Command::new("open");
    #[cfg(target_os = "linux")]
    let mut command = std::process::Command::new("xdg-open");
    command.arg(directory).spawn()?;
    Ok(())
}
#[tauri::command]
pub fn external_open(url: String) -> CoreResult<()> {
    let parsed =
        tauri::Url::parse(&url).map_err(|_| CoreError::new("INVALID_URL", "链接格式无效"))?;
    if url.len() > 4096
        || !matches!(parsed.scheme(), "https" | "http")
        || parsed.host_str().is_none()
        || !parsed.username().is_empty()
        || parsed.password().is_some()
    {
        return Err(CoreError::new(
            "INVALID_URL",
            "只支持普通 HTTP 和 HTTPS 网页链接",
        ));
    }
    #[cfg(target_os = "windows")]
    let mut command = std::process::Command::new("explorer.exe");
    #[cfg(target_os = "macos")]
    let mut command = std::process::Command::new("open");
    #[cfg(target_os = "linux")]
    let mut command = std::process::Command::new("xdg-open");
    command.arg(parsed.as_str()).spawn()?;
    Ok(())
}
#[tauri::command]
pub async fn cache_clear(state: State<'_, AppState>) -> CoreResult<Value> {
    let data = state.data_dir.clone();
    super::blocking(move || {
        let base = data.canonicalize()?;
        let cache = base.join("cache");
        if !cache.exists() {
            return Ok(json!({"removed":0}));
        }
        if std::fs::symlink_metadata(&cache)?.file_type().is_symlink() {
            return Err(CoreError::new("INVALID_PATH", "缓存目录不能为符号链接"));
        }
        let cache = cache.canonicalize()?;
        if !cache.starts_with(&base) || cache == base {
            return Err(CoreError::new("INVALID_PATH", "缓存位置无效"));
        }
        let mut removed = 0;
        for item in std::fs::read_dir(&cache)? {
            let path = item?.path();
            let metadata = std::fs::symlink_metadata(&path)?;
            if metadata.file_type().is_symlink() {
                continue;
            }
            let checked = path.canonicalize()?;
            if !checked.starts_with(&cache) || checked == cache {
                continue;
            }
            if metadata.is_dir() {
                std::fs::remove_dir_all(&checked)?
            } else {
                std::fs::remove_file(&checked)?
            }
            removed += 1;
        }
        Ok(json!({"removed":removed}))
    })
    .await
}
