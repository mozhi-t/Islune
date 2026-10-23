use crate::{
    core::error::{CoreError, CoreResult},
    state::AppState,
};
use serde_json::{Value, json};
use tauri::State;
use tauri_plugin_global_shortcut::GlobalShortcutExt;

#[tauri::command]
pub fn shortcut_set(
    app: tauri::AppHandle,
    state: State<AppState>,
    accelerator: String,
) -> CoreResult<()> {
    if accelerator.len() > 100 || !accelerator.starts_with("CommandOrControl+") {
        return Err(CoreError::new("INVALID_SHORTCUT", "快捷键需要包含Ctrl或⌘"));
    }
    let mut current = state.database.get_setting("ui.shortcuts")?;
    if !current.is_object() {
        current = json!({})
    }
    let old = current["capture"]
        .as_str()
        .unwrap_or("CommandOrControl+Shift+Space")
        .to_owned();
    if old == accelerator {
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
    if let Err(error) = state.database.set_setting("ui.shortcuts", current) {
        let _ = app.global_shortcut().unregister(accelerator.as_str());
        return Err(error);
    }
    let _ = app.global_shortcut().unregister(old.as_str());
    Ok(())
}
#[tauri::command]
pub fn open_data_directory(state: State<AppState>) -> CoreResult<()> {
    #[cfg(target_os = "windows")]
    let mut command = std::process::Command::new("explorer.exe");
    #[cfg(target_os = "macos")]
    let mut command = std::process::Command::new("open");
    #[cfg(target_os = "linux")]
    let mut command = std::process::Command::new("xdg-open");
    command.arg(&state.data_dir).spawn()?;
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
        std::fs::create_dir_all(cache.join("imports"))?;
        Ok(json!({"removed":removed}))
    })
    .await
}
