use std::{
    io,
    path::{Path, PathBuf},
    sync::atomic::{AtomicBool, Ordering},
};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, WebviewWindow, WebviewWindowBuilder};

use crate::{
    core::{
        error::{CoreError, CoreResult},
        sync::write_json_atomic,
    },
    state::AppState,
    storage,
    storage_maintenance::{Activity, preview_enabled},
};

#[derive(Default, Deserialize, Serialize)]
struct Preferences {
    capture_protected: bool,
}

pub(super) struct Privacy {
    path: PathBuf,
    enabled: AtomicBool,
}

impl Privacy {
    pub fn load(control: &Path) -> CoreResult<Self> {
        let path = control.join("privacy.json");
        let saved = if storage::metadata(&path)?.is_some() {
            serde_json::from_reader(std::fs::File::open(&path)?)
                .map_err(|_| CoreError::new("PRIVACY_SETTINGS_INVALID", "无法读取防截屏设置"))?
        } else {
            Preferences::default()
        };
        Ok(Self {
            path,
            enabled: AtomicBool::new(saved.capture_protected),
        })
    }

    pub fn enabled(&self) -> bool {
        supported() && self.enabled.load(Ordering::Acquire)
    }

    fn set(&self, app: &AppHandle, enabled: bool) -> CoreResult<()> {
        if !supported() {
            return Err(CoreError::new(
                "CAPTURE_PROTECTION_UNAVAILABLE",
                "防截屏模式需要 Windows 10 2004 或更新版本",
            ));
        }
        let previous = self.enabled();
        if previous == enabled {
            return Ok(());
        }
        let mut updated = Vec::new();
        let result = (|| {
            for window in app.webview_windows().into_values() {
                set_affinity(&window, enabled).map_err(|error| {
                    log::warn!(
                        "Cannot apply capture protection to {}: {error}",
                        window.label()
                    );
                    CoreError::new("CAPTURE_PROTECTION_FAILED", "无法为所有窗口应用防截屏模式")
                })?;
                updated.push(window);
            }
            write_json_atomic(
                &self.path,
                &Preferences {
                    capture_protected: enabled,
                },
            )
        })();
        if result.is_ok() {
            self.enabled.store(enabled, Ordering::Release);
        } else {
            for window in updated {
                if let Err(error) = set_affinity(&window, previous) {
                    log::warn!(
                        "Cannot restore capture protection to {}: {error}",
                        window.label()
                    );
                    let _ = window.destroy();
                }
            }
        }
        result
    }
}

pub(super) fn build(
    app: &AppHandle,
    builder: WebviewWindowBuilder<'_, tauri::Wry, AppHandle>,
    visible: bool,
) -> tauri::Result<WebviewWindow> {
    #[cfg(windows)]
    let builder = if let Some(args) = app
        .state::<crate::desktop_preferences::Rendering>()
        .browser_arguments()
    {
        builder.additional_browser_args(args)
    } else {
        builder
    };
    let window = builder.visible(false).build()?;
    let result = (|| {
        if app.state::<Privacy>().enabled() {
            set_affinity(&window, true)?;
        }
        if visible {
            window.show()?;
            window.set_focus()?;
        }
        Ok(())
    })();
    if let Err(error) = result {
        let _ = window.destroy();
        return Err(error);
    }
    Ok(window)
}

pub(super) async fn on_main<T: Send + 'static>(
    app: &AppHandle,
    action: impl FnOnce() -> T + Send + 'static,
) -> tauri::Result<T> {
    let (send, receive) = tokio::sync::oneshot::channel();
    app.run_on_main_thread(move || {
        let _ = send.send(action());
    })?;
    receive
        .await
        .map_err(|_| io::Error::other("Window operation was interrupted").into())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct PrivacyStatus {
    capture_supported: bool,
    capture_protected: bool,
    database_encrypted: bool,
}

#[tauri::command]
pub(super) fn privacy_status(
    _activity: Activity,
    privacy: tauri::State<Privacy>,
    state: tauri::State<AppState>,
) -> PrivacyStatus {
    PrivacyStatus {
        capture_supported: supported(),
        capture_protected: privacy.enabled(),
        database_encrypted: state.database.encrypted,
    }
}

#[tauri::command]
pub(super) async fn privacy_set_capture_protection(
    _activity: Activity,
    app: AppHandle,
    state: tauri::State<'_, AppState>,
    enabled: bool,
) -> CoreResult<bool> {
    let database = state.database.clone();
    if crate::commands::blocking(move || preview_enabled(&database)).await? {
        return Ok(true);
    }
    let handle = app.clone();
    on_main(&app, move || {
        handle.state::<Privacy>().set(&handle, enabled)
    })
    .await
    .map_err(|_| CoreError::new("WINDOW_UNAVAILABLE", "无法更新窗口防截屏模式"))??;
    Ok(false)
}

#[cfg(windows)]
fn set_affinity(window: &WebviewWindow, enabled: bool) -> tauri::Result<()> {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        SetWindowDisplayAffinity, WDA_EXCLUDEFROMCAPTURE, WDA_NONE,
    };
    let affinity = if enabled {
        WDA_EXCLUDEFROMCAPTURE
    } else {
        WDA_NONE
    };
    if unsafe { SetWindowDisplayAffinity(window.hwnd()?.0, affinity) } == 0 {
        return Err(io::Error::last_os_error().into());
    }
    Ok(())
}

#[cfg(not(windows))]
fn set_affinity(_: &WebviewWindow, _: bool) -> tauri::Result<()> {
    Err(io::Error::new(
        io::ErrorKind::Unsupported,
        "Capture exclusion requires Windows",
    )
    .into())
}

#[cfg(windows)]
fn supported() -> bool {
    use std::sync::OnceLock;

    #[repr(C)]
    struct WindowsVersion {
        size: u32,
        major: u32,
        minor: u32,
        build: u32,
        platform: u32,
        service_pack: [u16; 128],
    }
    #[link(name = "ntdll")]
    unsafe extern "system" {
        fn RtlGetVersion(version: *mut WindowsVersion) -> i32;
    }

    static SUPPORTED: OnceLock<bool> = OnceLock::new();
    *SUPPORTED.get_or_init(|| {
        let mut version = WindowsVersion {
            size: size_of::<WindowsVersion>() as u32,
            major: 0,
            minor: 0,
            build: 0,
            platform: 0,
            service_pack: [0; 128],
        };
        (unsafe { RtlGetVersion(&mut version) }) == 0
            && (version.major > 10 || (version.major == 10 && version.build >= 19041))
    })
}

#[cfg(not(windows))]
fn supported() -> bool {
    false
}
