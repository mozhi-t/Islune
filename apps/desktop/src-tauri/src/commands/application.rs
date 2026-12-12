use crate::{
    core::error::{CoreError, CoreResult},
    state::AppState,
};
use serde_json::{Value, json};
use std::{
    fs, io,
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
};
use tauri::State;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut};

// The native plugin dispatches to the main loop and waits for its result.
// Always call it from a worker, serializing initial registration and remaps.
static SHORTCUT_UPDATE: Mutex<()> = Mutex::new(());

#[derive(Default)]
pub(crate) struct ShortcutRecording(AtomicBool);

impl ShortcutRecording {
    pub(crate) fn active(&self) -> bool {
        self.0.load(Ordering::Relaxed)
    }

    pub(crate) fn set(&self, active: bool) {
        self.0.store(active, Ordering::Relaxed);
    }
}

#[tauri::command]
pub fn shortcut_recording(state: State<'_, ShortcutRecording>, active: bool) {
    state.set(active);
}

#[tauri::command]
pub async fn attachment_cleanup(
    _activity: crate::storage_maintenance::Activity,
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
    let manager = app.global_shortcut();
    if manager.is_registered(accelerator) {
        return Ok(());
    }
    manager.register(accelerator).map_err(|_| {
        CoreError::new(
            "SHORTCUT_CONFLICT",
            "快速收集快捷键被占用，可在设置中重新绑定",
        )
    })
}

#[tauri::command]
pub async fn shortcut_set(
    _activity: crate::storage_maintenance::Activity,
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    accelerator: Option<String>,
    id: Option<String>,
) -> CoreResult<Value> {
    let id = id.unwrap_or_else(|| "capture".to_owned());
    if accelerator
        .as_ref()
        .is_some_and(|value| value.len() > 100 || !value.starts_with("CommandOrControl+"))
    {
        return Err(CoreError::new("INVALID_SHORTCUT", "快捷键需要包含Ctrl或⌘"));
    }
    if !matches!(
        id.as_str(),
        "search" | "capture" | "home" | "settings" | "close" | "restore" | "notifications"
    ) {
        return Err(CoreError::new("INVALID_SHORTCUT", "未知的快捷键设置项"));
    }
    let database = state.database.clone();
    super::blocking(move || update_shortcut(app, database, &id, accelerator)).await
}

fn update_shortcut(
    app: tauri::AppHandle,
    database: Arc<crate::core::database::Database>,
    id: &str,
    accelerator: Option<String>,
) -> CoreResult<Value> {
    let _guard = SHORTCUT_UPDATE
        .lock()
        .map_err(|_| CoreError::new("SHORTCUT_UNAVAILABLE", "快捷键服务暂不可用"))?;
    let mut current = database.get_setting("ui.shortcuts")?;
    if !current.is_object() {
        current = json!({})
    }
    if id != "capture" {
        if let Some(accelerator) = accelerator {
            if !current["desktop"].is_object() {
                current["desktop"] = json!({});
            }
            current["desktop"][id] = json!(accelerator);
        } else {
            if let Some(legacy) = current.as_object_mut() {
                legacy.remove(id);
            }
            if let Some(desktop) = current["desktop"].as_object_mut() {
                desktop.remove(id);
            }
        }
        database.set_setting("ui.shortcuts", current.clone())?;
        return Ok(current);
    }

    let accelerator =
        accelerator.ok_or_else(|| CoreError::new("INVALID_SHORTCUT", "缺少快速收集快捷键"))?;
    let previous = current["capture"]
        .as_str()
        .unwrap_or("CommandOrControl+Shift+Space")
        .parse::<Shortcut>()
        .ok();
    let next = accelerator
        .parse::<Shortcut>()
        .map_err(|_| CoreError::new("INVALID_SHORTCUT", "此组合键不支持设为全局快捷键"))?;
    let manager = app.global_shortcut();
    let registered = previous == Some(next) && manager.is_registered(next);
    if !registered {
        manager.register(next).map_err(|_| {
            CoreError::new(
                "SHORTCUT_CONFLICT",
                "该快捷键不可用，可能已被系统或其他应用占用",
            )
        })?;
    }
    current["capture"] = json!(accelerator);
    if let Err(error) = database.set_setting("ui.shortcuts", current.clone()) {
        if !registered {
            let _ = manager.unregister(next);
        }
        return Err(error);
    }
    if let Some(previous) = previous.filter(|shortcut| *shortcut != next) {
        let _ = manager.unregister(previous);
    }
    Ok(current)
}
#[tauri::command]
pub async fn open_data_directory(
    _activity: crate::storage_maintenance::Activity,
    state: State<'_, AppState>,
) -> CoreResult<()> {
    let directory = state.data_dir.clone();
    super::blocking(move || open_directory(&directory)).await
}

pub(super) fn open_directory(directory: &Path) -> CoreResult<()> {
    if !directory.is_dir() {
        return Err(CoreError::new(
            "DIRECTORY_UNAVAILABLE",
            "目录不存在或无法访问",
        ));
    }
    open_directory_in_shell(directory).map_err(|error| {
        log::error!("Opening a folder in the system shell failed: {error}");
        CoreError::new("DIRECTORY_OPEN_FAILED", "无法在文件管理器中打开目录")
    })
}

#[cfg(target_os = "windows")]
fn open_directory_in_shell(directory: &Path) -> io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows::{
        System::Launcher,
        Win32::System::Com::{
            COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE, CoInitializeEx, CoUninitialize,
        },
        core::HSTRING,
    };

    let path: Vec<u16> = dunce::simplified(directory)
        .as_os_str()
        .encode_wide()
        .collect();
    // The Windows folder launcher needs an initialized apartment on this worker.
    unsafe {
        CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE)
            .ok()
            .map_err(io::Error::other)?;
    }
    let launched = Launcher::LaunchFolderPathAsync(&HSTRING::from_wide(&path))
        .and_then(|operation| operation.join());
    unsafe { CoUninitialize() };
    if launched.map_err(io::Error::other)? {
        Ok(())
    } else {
        Err(io::Error::other("Windows did not open the folder"))
    }
}

#[cfg(not(target_os = "windows"))]
fn open_directory_in_shell(directory: &Path) -> io::Result<()> {
    #[cfg(target_os = "macos")]
    let mut command = std::process::Command::new("open");
    #[cfg(target_os = "linux")]
    let mut command = std::process::Command::new("xdg-open");
    command.arg(directory).spawn()?;
    Ok(())
}
#[tauri::command]
pub fn external_open(
    _activity: crate::storage_maintenance::Activity,
    url: String,
) -> CoreResult<()> {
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
pub async fn cache_clear(
    _activity: crate::storage_maintenance::Activity,
    state: State<'_, AppState>,
) -> CoreResult<Value> {
    let data = state.data_dir.clone();
    super::blocking(move || {
        let Some(cache) = cache_directory(&data)? else {
            return Ok(json!({"removed":0}));
        };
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

pub(super) fn cache_directory(data: &Path) -> CoreResult<Option<PathBuf>> {
    let base = data.canonicalize()?;
    let cache = base.join("cache");
    let metadata = match fs::symlink_metadata(&cache) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error.into()),
    };
    if metadata.file_type().is_symlink() || !metadata.is_dir() {
        return Err(CoreError::new("INVALID_PATH", "缓存目录无效"));
    }
    let cache = cache.canonicalize()?;
    if !cache.starts_with(&base) || cache == base {
        return Err(CoreError::new("INVALID_PATH", "缓存位置无效"));
    }
    Ok(Some(cache))
}
