use crate::storage::write_json_atomic;
mod feed;

use std::{
    fs::{self, File},
    io::{self, Write},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{Arc, Mutex},
};

use semver::Version;
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter, Manager, State};

use crate::core::error::{CoreError, CoreResult};

use self::feed::Update;
use crate::desktop_notifications::notify;
use serde_json::json;

const EVENT: &str = "desktop-update-status";
const RECEIPT: &str = "installation.json";
const PREFERENCES: &str = "preferences.json";

pub(super) fn failure(message: &str) -> CoreError {
    CoreError::new("DESKTOP_UPDATE", message)
}

#[derive(Clone, Copy, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
enum Source {
    #[default]
    Github,
}

#[derive(Clone, Copy, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
enum Channel {
    #[default]
    Stable,
    Beta,
}

#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub(super) struct Preferences {
    check_source: Source,
    download_source: Source,
    channel: Channel,
    auto_download: bool,
    install_on_exit: bool,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Receipt {
    from: Version,
    target: Version,
    installer: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Status {
    current_version: Version,
    preferences: Preferences,
    update: Option<Update>,
    checking: bool,
    checked: bool,
    progress: Option<u8>,
    ready: bool,
    error: Option<String>,
    installed_from: Option<Version>,
}

pub(super) struct DesktopUpdates {
    root: PathBuf,
    status: Mutex<Status>,
    operation: Arc<tokio::sync::Mutex<()>>,
    launcher: Mutex<Option<Child>>,
}

fn read_json<T: DeserializeOwned>(path: &Path) -> CoreResult<Option<T>> {
    match fs::read(path) {
        Ok(bytes) => Ok(Some(serde_json::from_slice(&bytes)?)),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error.into()),
    }
}

impl DesktopUpdates {
    pub(super) fn new(root: PathBuf, current_version: Version) -> Self {
        let preferences = read_json(&root.join(PREFERENCES))
            .unwrap_or_else(|error| {
                log::warn!("Could not read desktop update preferences: {error}");
                None
            })
            .unwrap_or_default();
        let installed_from = read_json::<Receipt>(&root.join(RECEIPT))
            .unwrap_or_else(|error| {
                log::warn!("Could not read desktop update receipt: {error}");
                None
            })
            .filter(|receipt| receipt.target > receipt.from && current_version >= receipt.target)
            .map(|receipt| receipt.from);
        Self {
            root,
            status: Mutex::new(Status {
                current_version,
                preferences,
                installed_from,
                update: None,
                checking: false,
                checked: false,
                progress: None,
                ready: false,
                error: None,
            }),
            operation: Default::default(),
            launcher: Default::default(),
        }
    }

    fn snapshot(&self) -> Status {
        self.status.lock().expect("desktop update status").clone()
    }

    fn publish(&self, app: &AppHandle, change: impl FnOnce(&mut Status)) {
        let snapshot = {
            let mut status = self.status.lock().expect("desktop update status");
            change(&mut status);
            status.clone()
        };
        let _ = app.emit_to("main", EVENT, snapshot);
    }

    async fn scan(&self, app: &AppHandle) -> CoreResult<Option<Version>> {
        let permit = self
            .operation
            .clone()
            .try_lock_owned()
            .map_err(|_| failure("软件更新操作正在进行"))?;
        self.publish(app, |status| {
            status.checking = true;
            status.error = None;
        });
        let current = self.snapshot();
        let result = match current.preferences.check_source {
            Source::Github => {
                feed::find(
                    &current.current_version,
                    matches!(current.preferences.channel, Channel::Beta),
                )
                .await
            }
        };
        self.publish(app, |status| {
            status.checking = false;
            status.checked = result.is_ok();
            match &result {
                Ok(update) => {
                    status.ready &=
                        update
                            .as_ref()
                            .zip(current.update.as_ref())
                            .is_some_and(|(new, old)| {
                                new.version == old.version
                                    && new.installer.sha256 == old.installer.sha256
                            });
                    status.update = update.clone();
                }
                Err(error) => status.error = Some(error.message.clone()),
            }
        });
        let version = result?.map(|update| update.version);
        if current.preferences.auto_download && version.is_some() {
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                // Keep the same operation locked while the automatic download runs.
                let _permit = permit;
                if let Err(error) = app.state::<DesktopUpdates>().prepare(&app).await {
                    log::info!("Desktop update automatic download: {error}");
                }
            });
        }
        Ok(version)
    }

    async fn prepare(&self, app: &AppHandle) -> CoreResult<()> {
        let current = self.snapshot();
        let update = current.update.ok_or_else(|| failure("请先检查软件更新"))?;
        if current.ready {
            return Ok(());
        }
        self.publish(app, |status| {
            status.error = None;
            status.progress = Some(0);
        });
        let id = format!("update:{}", update.version);
        notify(app,json!({"id":id,"type":1,"version":update.version,"title":"正在下载更新包","body":format!("Islune v{}",update.version)})).await;
        let result = match current.preferences.download_source {
            Source::Github => self.download(app, &update).await,
        };
        self.publish(app, |status| {
            status.progress = None;
            status.ready = result.is_ok();
            status.error = result.as_ref().err().map(|error| error.message.clone());
        });
        let notice = match &result {
            Ok(()) => {
                json!({"id":id,"title":"安装包已下载","body":format!("Islune v{} 已通过校验，可以继续升级。",update.version),"action":"update","version":update.version,"kind":"success"})
            }
            Err(error) => {
                json!({"id":id,"title":"更新包下载失败","body":error.message,"action":"update","version":update.version,"kind":"error","priority":8})
            }
        };
        notify(app, notice).await;
        result
    }

    async fn download(&self, app: &AppHandle, update: &Update) -> CoreResult<()> {
        let package = &update.installer;
        fs::create_dir_all(&self.root)?;
        let destination = self.root.join(&package.name);
        if destination.is_file() {
            let path = destination.clone();
            let installer = package.clone();
            let valid = tauri::async_runtime::spawn_blocking(move || {
                File::open(path)
                    .ok()
                    .is_some_and(|file| installer.verify_file(file).is_ok())
            })
            .await
            .map_err(|_| failure("安装包校验中断"))?;
            if valid {
                return Ok(());
            }
            fs::remove_file(&destination)?;
        }
        let mut response = feed::client()?
            .get(&package.url)
            .send()
            .await
            .and_then(reqwest::Response::error_for_status)
            .map_err(feed::network)?;
        if response
            .content_length()
            .is_some_and(|size| size != package.size)
        {
            return Err(failure("安装包大小与更新清单不一致"));
        }
        let mut file = tempfile::NamedTempFile::new_in(&self.root)?;
        let mut sha = Sha256::new();
        let mut received = 0;
        let mut progress = 0;
        while let Some(chunk) = response.chunk().await.map_err(feed::network)? {
            received += chunk.len() as u64;
            if received > package.size {
                return Err(failure("安装包大小与更新清单不一致"));
            }
            sha.update(&chunk);
            file.write_all(&chunk)?;
            let next = (received * 100 / package.size).min(99) as u8;
            if progress != next {
                progress = next;
                self.publish(app, |status| status.progress = Some(progress));
            }
        }
        if received != package.size {
            return Err(failure("安装包下载不完整"));
        }
        package.verify_digest(&sha.finalize())?;
        #[cfg(target_os = "linux")]
        {
            use std::os::unix::fs::PermissionsExt;
            file.as_file()
                .set_permissions(fs::Permissions::from_mode(0o700))?;
        }
        file.as_file().sync_all()?;
        file.persist(&destination).map_err(|error| error.error)?;
        Ok(())
    }

    async fn install(&self, app: &AppHandle) -> CoreResult<()> {
        if self
            .launcher
            .lock()
            .expect("desktop installer launcher")
            .is_some()
        {
            return Ok(());
        }
        let current = self.snapshot();
        let update = current
            .update
            .filter(|_| current.ready)
            .ok_or_else(|| failure("请先下载并校验安装包"))?;
        let destination = self.root.join(&update.installer.name);
        let installer = update.installer.clone();
        let path = destination.clone();
        let verified =
            tauri::async_runtime::spawn_blocking(move || installer.verify_file(File::open(path)?))
                .await
                .map_err(|_| failure("安装包校验中断"))?;
        if let Err(error) = verified {
            self.publish(app, |status| status.ready = false);
            return Err(error);
        }
        if crate::block_application_exit(app) {
            return Err(failure("应用正在处理其他操作，请稍后再升级"));
        }
        write_json_atomic(
            &self.root.join(RECEIPT),
            &Receipt {
                from: current.current_version,
                target: update.version,
                installer: update.installer.name,
            },
        )?;
        let launcher = launch_after_exit(&destination).map_err(|error| {
            log::warn!("Could not schedule desktop installer launch: {error}");
            failure("无法启动安装包，请稍后重试")
        })?;
        *self.launcher.lock().expect("desktop installer launcher") = Some(launcher);
        app.exit(0);
        Ok(())
    }
}

fn launch_after_exit(path: &Path) -> io::Result<Child> {
    let pid = std::process::id().to_string();
    #[cfg(windows)]
    let mut command = {
        use std::os::windows::process::CommandExt;
        let powershell = std::env::var_os("SystemRoot")
            .map(PathBuf::from)
            .ok_or_else(|| io::Error::other("SystemRoot is unavailable"))?
            .join("System32/WindowsPowerShell/v1.0/powershell.exe");
        let mut command = Command::new(powershell);
        command.creation_flags(0x08000000);
        command
            .args(["-NoLogo", "-NoProfile", "-NonInteractive", "-Command"])
            .arg("$id = [int]$env:ISLUNE_UPDATE_PARENT; if (Get-Process -Id $id -ErrorAction SilentlyContinue) { Wait-Process -Id $id -Timeout 120 -ErrorAction SilentlyContinue }; if (-not (Get-Process -Id $id -ErrorAction SilentlyContinue)) { Start-Process -FilePath $env:ISLUNE_UPDATE_PACKAGE }")
            .env("ISLUNE_UPDATE_PARENT", pid)
            .env("ISLUNE_UPDATE_PACKAGE", path);
        command
    };
    #[cfg(unix)]
    let mut command = {
        let mut command = Command::new("/bin/sh");
        let launch = if cfg!(target_os = "macos") {
            "exec /usr/bin/open \"$2\""
        } else {
            "APPIMAGE_EXTRACT_AND_RUN=1 exec \"$2\""
        };
        command.args(["-c", &format!(
            "i=0; while kill -0 \"$1\" 2>/dev/null; do [ \"$i\" -lt 120 ] || exit 1; i=$((i + 1)); sleep 1; done; {launch}"
        ), "islune-update", &pid]).arg(path);
        command
    };
    #[cfg(target_os = "linux")]
    crate::installed_storage::clear_appimage_mount(&mut command);
    let directory = path
        .parent()
        .ok_or_else(|| io::Error::other("installer directory is unavailable"))?;
    command
        .current_dir(directory)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
}

pub(super) fn cancel_launch(app: &AppHandle) {
    let state = app.state::<DesktopUpdates>();
    if let Some(mut launcher) = state
        .launcher
        .lock()
        .expect("desktop installer launcher")
        .take()
    {
        let _ = launcher.kill();
        let _ = launcher.wait();
        state.publish(app, |status| {
            status.error = Some("应用暂时无法退出，请稍后再升级".into());
        });
    }
}

pub(super) fn start(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let updates = app.state::<DesktopUpdates>();
        match updates.scan(&app).await {
            Err(error) => {
                log::info!("Desktop update startup check: {error}");
                notify(&app,json!({"title":"自动检查更新失败","body":error.message,"action":"check","kind":"error","priority":7})).await;
            }
            Ok(Some(version)) if !updates.snapshot().preferences.auto_download => {
                notify(&app,json!({"id":format!("update:{version}"),"title":"发现新版本","body":format!("Islune v{version} 已可下载。"),"action":"update","version":version})).await;
            }
            _ => {}
        }
    });
}

pub(super) async fn on_exit(app: &AppHandle) -> CoreResult<bool> {
    let state = app.state::<DesktopUpdates>();
    let current = state.snapshot();
    if !current.preferences.install_on_exit {
        return Ok(false);
    }
    let _permit = state.operation.lock().await;
    let current = state.snapshot();
    if !current.preferences.install_on_exit || current.update.is_none() {
        return Ok(false);
    }
    async {
        state.prepare(app).await?;
        state.install(app).await
    }
    .await
    .map_err(|error| CoreError::new("DESKTOP_UPDATE_EXIT", error.message))?;
    Ok(true)
}

#[tauri::command]
pub(super) fn desktop_update_status(state: State<'_, DesktopUpdates>) -> Status {
    state.snapshot()
}

#[tauri::command]
pub(super) async fn desktop_update_check(
    app: AppHandle,
    state: State<'_, DesktopUpdates>,
) -> CoreResult<Option<Version>> {
    state.scan(&app).await
}

#[tauri::command]
pub(super) async fn desktop_update_preferences(
    app: AppHandle,
    state: State<'_, DesktopUpdates>,
    preferences: Preferences,
) -> CoreResult<()> {
    {
        let _permit = state
            .operation
            .try_lock()
            .map_err(|_| failure("软件更新操作正在进行"))?;
        write_json_atomic(&state.root.join(PREFERENCES), &preferences)?;
        let drop_beta = matches!(preferences.channel, Channel::Stable);
        state.publish(&app, |status| {
            status.preferences = preferences;
            if drop_beta && status.update.as_ref().is_some_and(|update| update.beta) {
                status.update = None;
                status.checked = false;
                status.ready = false;
            }
        });
    }
    Ok(())
}

#[tauri::command]
pub(super) async fn desktop_update_download(
    app: AppHandle,
    state: State<'_, DesktopUpdates>,
) -> CoreResult<()> {
    // The startup check may already be preparing this package.
    let _permit = state.operation.lock().await;
    state.prepare(&app).await
}

#[tauri::command]
pub(super) async fn desktop_update_install(
    app: AppHandle,
    state: State<'_, DesktopUpdates>,
) -> CoreResult<()> {
    let _permit = state
        .operation
        .try_lock()
        .map_err(|_| failure("软件更新操作正在进行"))?;
    state.install(&app).await
}

#[tauri::command]
pub(super) async fn desktop_update_acknowledge(
    app: AppHandle,
    state: State<'_, DesktopUpdates>,
) -> CoreResult<()> {
    let _permit = state.operation.lock().await;
    let current = state.snapshot();
    if current.installed_from.is_none() {
        return Ok(());
    }
    let receipt_path = state.root.join(RECEIPT);
    if let Some(receipt) = read_json::<Receipt>(&receipt_path)?
        .filter(|receipt| receipt.target <= current.current_version)
    {
        if receipt.installer.starts_with("Islune-v")
            && Path::new(&receipt.installer)
                .file_name()
                .and_then(|name| name.to_str())
                == Some(receipt.installer.as_str())
        {
            let _ = fs::remove_file(state.root.join(receipt.installer));
        }
        fs::remove_file(receipt_path)?;
    }
    state.publish(&app, |status| status.installed_from = None);
    Ok(())
}
