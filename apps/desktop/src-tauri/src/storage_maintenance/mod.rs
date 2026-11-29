mod dev_session;
mod files;
mod platform;

use std::{
    fs::{self, File, OpenOptions},
    io::{self, BufRead, BufReader, Read, Write},
    path::PathBuf,
    process::{Child, Command, Stdio},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter, Manager, RunEvent, WebviewWindow, WindowEvent, Wry, ipc};
use tauri_plugin_dialog::DialogExt;
use tokio::sync::{OwnedRwLockReadGuard, RwLock};
use uuid::Uuid;

use crate::{
    core::{database::Database, error::CoreResult, sync::credentials::SystemSecretStore},
    state::AppState,
    storage,
    window_privacy::{self, Privacy},
};
use files::{Job, Kind, Record, problem};

pub(super) use dev_session::supervise_if_requested;

const WINDOW: &str = "storage-maintenance";
const HANDOFF: &str = "--storage-maintenance";
const EXIT_WARNING: &str = "storage-exit-warning";
const WARNING_STEPS: &str = "数据准备中";
const RESTART_DELAY: Duration = Duration::from_secs(15);
const RESTART_PRESENTATION_TIMEOUT: Duration = Duration::from_secs(5);
const CONFIRM_DELAY: Duration = Duration::from_secs(5);
const HANDOFF_TIMEOUT: Duration = Duration::from_secs(20);
const MAX_FRAME_BYTES: usize = 24 * 1024 * 1024;
const PREVIEW_SETTING: &str = "ui.developer.previewTransitions";

pub(super) fn preview_enabled(database: &Database) -> CoreResult<bool> {
    Ok(database.get_setting(PREVIEW_SETTING)?.as_bool() == Some(true))
}

#[derive(Clone)]
pub(super) struct Control(PathBuf);

impl Control {
    pub fn resolve() -> CoreResult<Self> {
        let executable = std::env::current_exe()?;
        let baseline = storage::debug_root().unwrap_or(executable);
        let fingerprint = hex::encode(Sha256::digest(baseline.as_os_str().as_encoded_bytes()));
        #[cfg(windows)]
        let base = std::env::var_os("LOCALAPPDATA").map(PathBuf::from);
        #[cfg(target_os = "macos")]
        let base = std::env::var_os("HOME")
            .map(|home| PathBuf::from(home).join("Library/Application Support"));
        #[cfg(all(not(windows), not(target_os = "macos")))]
        let base = std::env::var_os("XDG_DATA_HOME")
            .map(PathBuf::from)
            .or_else(|| {
                std::env::var_os("HOME").map(|home| PathBuf::from(home).join(".local/share"))
            });
        let path = base
            .ok_or_else(|| problem("无法定位程序控制目录"))?
            .join("io.github.mozhi-t.islune")
            .join("desktop-storage")
            .join(fingerprint);
        fs::create_dir_all(&path)?;
        Ok(Self(files::active_directory(&path)?))
    }

    fn lock(&self, name: &str) -> io::Result<File> {
        let path = self.0.join(name);
        storage::metadata(&path)?;
        let file = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(path)?;
        file.try_lock().map_err(io::Error::from)?;
        Ok(file)
    }

    pub fn privacy(&self) -> CoreResult<Privacy> {
        Privacy::load(&self.0)
    }

    pub fn rendering(&self) -> crate::desktop_preferences::Rendering {
        crate::desktop_preferences::Rendering::load(self.0.join("rendering.json"))
    }

    pub fn enter(&self) -> CoreResult<Normal> {
        let lifetime = self.lock("workspace.lock")?;
        if Record::load(&self.0)?.job.is_some() {
            return Err(problem("数据维护正在进行"));
        }
        Ok(Normal::new(self.clone(), lifetime))
    }
}

pub(super) fn configure_or_maintain(context: &mut tauri::Context<Wry>, control: &Control) -> bool {
    let handoff = std::env::args_os()
        .nth(1)
        .is_some_and(|argument| argument == HANDOFF);
    match Record::load(&control.0) {
        Ok(record) => {
            if let Some(job) = record.job {
                let input = if handoff {
                    let Some(input) = read_handoff(job.id) else {
                        return false;
                    };
                    Some(input)
                } else {
                    // A regular launch must not take over a handoff while its main app is still live.
                    if control.lock("workspace.lock").is_err() {
                        return false;
                    }
                    None
                };
                run_maintenance(control.clone(), job, input);
                return false;
            }
            if handoff {
                return false;
            }
            if let Some(path) = record.active {
                match files::active_directory(&path) {
                    Ok(path) => storage::override_root(context, path),
                    Err(error) => {
                        platform::startup_error(&format!(
                            "无法打开当前数据目录 {}。{}",
                            path.display(),
                            error.message
                        ));
                        return false;
                    }
                }
            }
            true
        }
        Err(error) => {
            platform::startup_error(&error.message);
            false
        }
    }
}

pub(super) fn show_startup_error(error: &str) {
    platform::startup_error(error);
}

struct Intent {
    token: Uuid,
    kind: Kind,
    started: Instant,
    target: Option<PathBuf>,
    preview: bool,
    final_warning: bool,
}

#[derive(Serialize)]
pub struct PreparedStorageOperation {
    token: Uuid,
    preview: bool,
}

pub(super) struct Normal {
    control: Control,
    intent: Mutex<Option<Intent>>,
    active: Mutex<Option<Kind>>,
    gate: Arc<RwLock<()>>,
    internal_exit: AtomicBool,
    _lifetime: File,
}

impl Normal {
    fn new(control: Control, lifetime: File) -> Self {
        Self {
            control,
            intent: Mutex::default(),
            active: Mutex::default(),
            gate: Arc::new(RwLock::new(())),
            internal_exit: AtomicBool::new(false),
            _lifetime: lifetime,
        }
    }

    pub fn activity(&self) -> CoreResult<Activity> {
        let permit = self.gate.clone().try_read_owned().map_err(|_| busy())?;
        if self.active.lock().unwrap().is_some() {
            return Err(busy());
        }
        Ok(Activity { _permit: permit })
    }
}

pub struct Activity {
    _permit: OwnedRwLockReadGuard<()>,
}

impl ipc::CommandArg<'_, Wry> for Activity {
    fn from_command(command: ipc::CommandItem<'_, Wry>) -> Result<Self, ipc::InvokeError> {
        command
            .message
            .webview_ref()
            .state::<Normal>()
            .activity()
            .map_err(Into::into)
    }
}

fn busy() -> crate::core::error::CoreError {
    problem("正在维护本地数据，请等待程序完成")
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Warning {
    kind: Kind,
    step: &'static str,
}

pub(super) fn block_normal_exit(app: &AppHandle) -> bool {
    let Some(state) = app.try_state::<Normal>() else {
        return false;
    };
    if state.internal_exit.load(Ordering::Acquire) {
        return false;
    }
    let Some(kind) = *state.active.lock().unwrap() else {
        return false;
    };
    warn_window(
        app,
        "main",
        Warning {
            kind,
            step: WARNING_STEPS,
        },
    );
    true
}

fn warn_window(app: &AppHandle, label: &str, warning: Warning) {
    if let Some(window) = app.get_webview_window(label) {
        let _ = window.show();
        let _ = window.set_focus();
        let _ = app.emit_to(label, EXIT_WARNING, warning);
    }
}

#[tauri::command]
pub async fn storage_prepare(
    window: WebviewWindow,
    kind: Kind,
) -> CoreResult<PreparedStorageOperation> {
    if kind.database_encrypted().is_some() {
        return Err(problem("请从隐私与数据安全设置发起数据库转换"));
    }
    prepare_intent(&window, kind).await
}

#[tauri::command]
pub async fn database_encryption_prepare(
    window: WebviewWindow,
    enabled: bool,
) -> CoreResult<PreparedStorageOperation> {
    let kind = if enabled {
        Kind::EncryptDatabase
    } else {
        Kind::DecryptDatabase
    };
    prepare_intent(&window, kind).await
}

async fn prepare_intent(
    window: &WebviewWindow,
    kind: Kind,
) -> CoreResult<PreparedStorageOperation> {
    let state = window.state::<Normal>();
    let _activity = state.activity()?;
    let database = window.state::<AppState>().database.clone();
    let preview = crate::commands::blocking(move || {
        let preview = preview_enabled(&database)?;
        if !preview && kind.database_encrypted() == Some(database.encrypted) {
            return Err(problem("本地数据库已经使用所选格式"));
        }
        Ok(preview)
    })
    .await?;
    let token = Uuid::new_v4();
    *state.intent.lock().unwrap() = Some(Intent {
        token,
        kind,
        started: Instant::now(),
        target: None,
        preview,
        final_warning: false,
    });
    Ok(PreparedStorageOperation { token, preview })
}

#[tauri::command]
pub fn database_encryption_acknowledge(
    window: WebviewWindow,
    token: Uuid,
) -> CoreResult<PreparedStorageOperation> {
    let state = window.state::<Normal>();
    let _activity = state.activity()?;
    let mut slot = state.intent.lock().unwrap();
    let intent = slot
        .as_mut()
        .filter(|intent| {
            intent.token == token && intent.kind == Kind::DecryptDatabase && !intent.final_warning
        })
        .ok_or_else(|| problem("请重新打开解密确认框"))?;
    if intent.started.elapsed() < CONFIRM_DELAY {
        return Err(problem("请等待确认倒计时结束"));
    }
    intent.final_warning = true;
    intent.started = Instant::now();
    intent.token = Uuid::new_v4();
    Ok(PreparedStorageOperation {
        token: intent.token,
        preview: intent.preview,
    })
}

#[tauri::command]
pub fn database_encryption_cancel(window: WebviewWindow, token: Uuid) {
    let state = window.state::<Normal>();
    let mut slot = state.intent.lock().unwrap();
    if slot
        .as_ref()
        .is_some_and(|intent| intent.token == token && intent.kind.database_encrypted().is_some())
    {
        *slot = None;
    }
}

#[tauri::command]
pub async fn storage_choose_destination(
    window: WebviewWindow,
    token: Uuid,
) -> CoreResult<Option<String>> {
    let state = window.state::<Normal>();
    let _activity = state.activity()?;
    let source = window.state::<AppState>().data_dir.clone();
    {
        let mut intent = state.intent.lock().unwrap();
        let intent = intent
            .as_mut()
            .filter(|intent| intent.token == token && intent.kind == Kind::Move)
            .ok_or_else(|| problem("请重新打开更改目录确认框"))?;
        intent.target = None;
    }
    let (send, receive) = tokio::sync::oneshot::channel();
    let dialog = window.dialog().file().set_title("选择空的数据存储目录");
    #[cfg(any(windows, target_os = "macos"))]
    let dialog = dialog.set_parent(&window);
    dialog.pick_folder(move |path| {
        let _ = send.send(path);
    });
    let Some(path) = receive.await.map_err(|_| problem("目录选择器已关闭"))? else {
        return Ok(None);
    };
    let path = path.into_path().map_err(|_| problem("请选择本机文件夹"))?;
    let control = state.control.0.clone();
    let path =
        crate::commands::blocking(move || files::validate_target(&source, &path, &control)).await?;
    let mut intent = state.intent.lock().unwrap();
    let intent = intent
        .as_mut()
        .filter(|intent| intent.token == token)
        .ok_or_else(|| problem("请重新打开更改目录确认框"))?;
    intent.target = Some(path.clone());
    Ok(Some(path.to_string_lossy().into_owned()))
}

#[tauri::command]
pub async fn storage_begin(
    window: WebviewWindow,
    token: Uuid,
    reduce_motion: bool,
    preview: bool,
) -> CoreResult<ipc::Response> {
    let state = window.state::<Normal>();
    let (kind, target) = {
        let mut slot = state.intent.lock().unwrap();
        let intent = slot
            .as_ref()
            .filter(|intent| intent.token == token)
            .ok_or_else(|| problem("请重新打开确认框"))?;
        if intent.kind != Kind::EncryptDatabase && intent.started.elapsed() < CONFIRM_DELAY {
            return Err(problem("请阅读提示并等待确认倒计时结束"));
        }
        if intent.kind == Kind::DecryptDatabase && !intent.final_warning {
            return Err(problem("请完成两次解密确认"));
        }
        if preview != intent.preview {
            return Err(problem("操作模式已变更，请重新打开确认框"));
        }
        if intent.kind == Kind::Move && intent.target.is_none() {
            return Err(problem("请选择迁移目标目录"));
        }
        let mut active = state.active.lock().unwrap();
        if active.is_some() {
            return Err(busy());
        }
        let operation = (intent.kind, intent.target.clone());
        if !preview {
            *active = Some(intent.kind);
        }
        if preview || intent.kind.database_encrypted().is_some() {
            *slot = None;
        }
        operation
    };
    if preview {
        let frame =
            platform::window_state(&window, reduce_motion, !window.state::<Privacy>().enabled())
                .await
                .frame;
        return Ok(ipc::Response::new(frame));
    }
    let database = window.state::<AppState>().database.clone();
    let source = window.state::<AppState>().data_dir.clone();
    let control = state.control.clone();
    let result = async {
        let _drained = state.gate.write().await;
        let window_state =
            platform::window_state(&window, reduce_motion, !window.state::<Privacy>().enabled())
                .await;
        crate::commands::blocking(move || {
            if preview_enabled(&database)? {
                return Err(problem("已开启设置动效预演，请重新打开确认框"));
            }
            let job = Job::new(kind, &source, target.as_deref(), &control.0)?;
            database
                .lock()?
                .execute_batch("PRAGMA wal_checkpoint(TRUNCATE);")?;
            let mut record = Record::load(&control.0)?;
            if record.job.is_some() {
                return Err(busy());
            }
            record.job = Some(job.clone());
            record.save(&control.0)?;
            if let Err(error) = launch_helper(job.id, window_state) {
                record.job = None;
                record.save(&control.0)?;
                return Err(error);
            }
            Ok(())
        })
        .await
    }
    .await;
    match result {
        Ok(()) => {
            state.internal_exit.store(true, Ordering::Release);
            window.app_handle().exit(dev_session::handoff_exit_code());
            Ok(ipc::Response::new(Vec::new()))
        }
        Err(error) => {
            *state.active.lock().unwrap() = None;
            Err(error)
        }
    }
}

#[derive(Default, Serialize, Deserialize)]
struct Handoff {
    width: u32,
    height: u32,
    x: i32,
    y: i32,
    positioned: bool,
    reduce_motion: bool,
    browser_pid: u32,
    #[serde(skip)]
    frame: Vec<u8>,
}

fn launch_helper(id: Uuid, input: Handoff) -> CoreResult<()> {
    let mut child = Command::new(std::env::current_exe()?)
        .arg(HANDOFF)
        .arg(id.to_string())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .map_err(|_| problem("无法启动数据维护窗口，请重试"))?;
    let result = handshake(&mut child, input);
    if result.is_err() {
        let _ = child.kill();
        let _ = child.wait();
    }
    result
}

fn handshake(child: &mut Child, input: Handoff) -> CoreResult<()> {
    let mut stdout = child
        .stdout
        .take()
        .ok_or_else(|| problem("无法连接数据维护窗口"))?;
    let mut stdin = child
        .stdin
        .take()
        .ok_or_else(|| problem("无法连接数据维护窗口"))?;
    let (send, receive) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let result = (|| -> io::Result<bool> {
            serde_json::to_writer(&mut stdin, &input)?;
            stdin.write_all(b"\n")?;
            stdin.write_all(&input.frame)?;
            drop(stdin);
            let mut ready = [0];
            stdout.read_exact(&mut ready)?;
            Ok(ready == [1])
        })();
        let _ = send.send(result);
    });
    if matches!(receive.recv_timeout(HANDOFF_TIMEOUT), Ok(Ok(true))) {
        return Ok(());
    }
    Err(problem("数据维护窗口未能打开，请重试"))
}

fn read_handoff(id: Uuid) -> Option<Handoff> {
    if std::env::args().nth(2)?.parse::<Uuid>().ok()? != id {
        return None;
    }
    let mut pipe = BufReader::new(std::io::stdin().take(MAX_FRAME_BYTES as u64 + 1024));
    let mut header = String::new();
    pipe.read_line(&mut header).ok()?;
    let mut input: Handoff = serde_json::from_str(&header).ok()?;
    pipe.read_to_end(&mut input.frame).ok()?;
    if input.frame.len() > MAX_FRAME_BYTES {
        input.frame.clear();
    }
    Some(input)
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Status {
    kind: Kind,
    step: &'static str,
    percent: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    database_step: Option<usize>,
    phase: &'static str,
    error: Option<String>,
    seconds: Option<u64>,
    reduce_motion: bool,
}

struct Worker {
    control: Control,
    job: Job,
    status: Mutex<Status>,
    deadline: Mutex<Option<Instant>>,
    frame: Mutex<Vec<u8>>,
    ready: AtomicBool,
    acknowledge_parent: bool,
    finish: Mutex<Option<bool>>,
    browser: Mutex<Option<platform::BrowserProcess>>,
    _owner: File,
}

impl Worker {
    fn protect_exit(&self) -> bool {
        self.finish.lock().unwrap().is_none()
            && matches!(self.status.lock().unwrap().phase, "working" | "retry")
    }

    fn warn(&self, app: &AppHandle) {
        let step = self.status.lock().unwrap().step;
        warn_window(
            app,
            WINDOW,
            Warning {
                kind: self.job.kind,
                step,
            },
        );
    }
}

fn run_maintenance(control: Control, job: Job, input: Option<Handoff>) {
    let Ok(owner) = control.lock("maintenance.lock") else {
        return;
    };
    let from_parent = input.is_some();
    let dev_session = match dev_session::Maintenance::begin() {
        Ok(session) => session,
        Err(error) => {
            if !from_parent {
                platform::startup_error(&format!("无法接入星序开发进程。{error}"));
            }
            return;
        }
    };
    let mut input = input.unwrap_or_default();
    let profile = control.0.join("maintenance-webview");
    let privacy = match control.privacy() {
        Ok(privacy) => privacy,
        Err(error) => {
            if !from_parent {
                platform::startup_error(&error.message);
            }
            return;
        }
    };
    let rendering = control.rendering();
    let worker = Worker {
        control,
        job: job.clone(),
        status: Mutex::new(Status {
            kind: job.kind,
            step: if job.kind.database_encrypted().is_some() {
                files::DB_PREPARE
            } else {
                WARNING_STEPS
            },
            percent: job.kind.database_encrypted().map(|_| 0),
            database_step: job.kind.database_encrypted().map(|_| 0),
            phase: "working",
            error: None,
            seconds: None,
            reduce_motion: input.reduce_motion,
        }),
        deadline: Mutex::default(),
        frame: Mutex::new(std::mem::take(&mut input.frame)),
        ready: AtomicBool::new(false),
        acknowledge_parent: from_parent,
        finish: Mutex::default(),
        browser: Mutex::new(platform::BrowserProcess::open(input.browser_pid)),
        _owner: owner,
    };
    let Ok(app) = tauri::Builder::default()
        .manage(worker)
        .manage(privacy)
        .manage(rendering)
        .setup(move |app| {
            let builder = tauri::WebviewWindowBuilder::new(
                app.handle(),
                WINDOW,
                tauri::WebviewUrl::App("index.html".into()),
            )
            .title("星序 · 数据维护")
            .min_inner_size(420., 360.)
            .inner_size(920., 660.)
            .decorations(false)
            .center()
            .data_directory(profile);
            let window = window_privacy::build(app.handle(), builder, !from_parent)?;
            if input.positioned {
                window.set_size(tauri::PhysicalSize::new(input.width, input.height))?;
                window.set_position(tauri::PhysicalPosition::new(input.x, input.y))?;
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                let state = window.state::<Worker>();
                if state.protect_exit() {
                    api.prevent_close();
                    state.warn(window.app_handle());
                } else {
                    api.prevent_close();
                    let _ = finish(window.app_handle(), false);
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            storage_maintenance_ready,
            storage_maintenance_status,
            storage_maintenance_frame,
            storage_maintenance_retry,
            storage_maintenance_finish
        ])
        .build(tauri::generate_context!())
    else {
        if !from_parent {
            platform::startup_error("无法打开数据维护窗口，请重新启动星序");
        }
        return;
    };
    let restart = Arc::new(AtomicBool::new(false));
    let restart_on_exit = restart.clone();
    app.run_return(move |app, event| {
        if let RunEvent::ExitRequested { api, .. } = event {
            let state = app.state::<Worker>();
            if state.protect_exit() {
                api.prevent_exit();
                state.warn(app);
            } else if let Some(restart) = *state.finish.lock().unwrap() {
                restart_on_exit.store(restart, Ordering::Release);
            }
        }
    });
    let restart = restart.load(Ordering::Acquire);
    if let Some(session) = dev_session {
        if let Err(error) = session.finish(restart) {
            platform::startup_error(&format!("无法通知开发进程应用已完成维护。{error}"));
            std::process::exit(1);
        }
        // A development launch may enter maintenance directly when recovering an interrupted job.
        std::process::exit(if restart {
            dev_session::handoff_exit_code()
        } else {
            0
        });
    }
    if restart {
        let result = std::env::current_exe().and_then(|exe| {
            Command::new(exe)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
        });
        if result.is_err() {
            platform::startup_error("星序未能重新启动，请手动打开软件");
        }
    }
}

#[tauri::command]
fn storage_maintenance_ready(window: WebviewWindow) -> CoreResult<()> {
    let state = window.state::<Worker>();
    if state.ready.swap(true, Ordering::AcqRel) {
        return Ok(());
    }
    window.show().map_err(|_| problem("无法显示数据维护窗口"))?;
    let _ = window.set_focus();
    if state.acknowledge_parent {
        let mut output = io::stdout().lock();
        output
            .write_all(&[1])
            .and_then(|()| output.flush())
            .map_err(|_| problem("无法向原程序确认数据维护窗口已打开"))?;
    }
    run_worker(window.app_handle().clone());
    Ok(())
}

#[tauri::command]
fn storage_maintenance_status(
    app: AppHandle,
    state: tauri::State<Worker>,
    completion_visible: Option<bool>,
) -> Status {
    if completion_visible == Some(true) {
        start_restart_countdown(&app);
    }
    let mut status = state.status.lock().unwrap().clone();
    status.seconds = state.deadline.lock().unwrap().as_ref().map(|deadline| {
        deadline
            .saturating_duration_since(Instant::now())
            .as_millis()
            .div_ceil(1000) as u64
    });
    status
}

#[tauri::command]
fn storage_maintenance_frame(state: tauri::State<Worker>) -> ipc::Response {
    ipc::Response::new(std::mem::take(&mut *state.frame.lock().unwrap()))
}

#[tauri::command]
fn storage_maintenance_retry(app: AppHandle, state: tauri::State<Worker>) -> CoreResult<()> {
    {
        let mut status = state.status.lock().unwrap();
        if status.phase != "retry" {
            return Err(busy());
        }
        status.phase = "working";
        status.error = None;
    }
    run_worker(app);
    Ok(())
}

#[tauri::command]
fn storage_maintenance_finish(app: AppHandle, restart: bool) -> CoreResult<()> {
    finish(&app, restart)
}

fn finish(app: &AppHandle, restart: bool) -> CoreResult<()> {
    let state = app.state::<Worker>();
    if !matches!(state.status.lock().unwrap().phase, "done" | "failed") {
        state.warn(app);
        return Err(busy());
    }
    {
        let mut finish = state.finish.lock().unwrap();
        if finish.is_some() {
            return Ok(());
        }
        *finish = Some(restart);
    }
    app.exit(0);
    Ok(())
}

fn start_restart_countdown(app: &AppHandle) {
    let state = app.state::<Worker>();
    if state.status.lock().unwrap().phase != "done" {
        return;
    }
    let deadline = {
        let mut scheduled = state.deadline.lock().unwrap();
        if scheduled.is_some() {
            return;
        }
        let deadline = Instant::now() + RESTART_DELAY;
        *scheduled = Some(deadline);
        deadline
    };
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep_until(deadline.into()).await;
        let _ = finish(&app, true);
    });
}

fn run_worker(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let blocking_handle = app.clone();
        let result = crate::commands::blocking(move || process_job(&blocking_handle)).await;
        let state = app.state::<Worker>();
        let error = match result {
            Ok(failure) => failure,
            Err(error) => Some((error.message, false)),
        };
        if let Some((message, rolled_back)) = error {
            let mut status = state.status.lock().unwrap();
            status.error = Some(message);
            status.phase = if rolled_back { "failed" } else { "retry" };
            return;
        }
        {
            let mut status = state.status.lock().unwrap();
            status.percent = Some(100);
            status.phase = "done";
        }
        tokio::time::sleep(RESTART_PRESENTATION_TIMEOUT).await;
        start_restart_countdown(&app);
    });
}

fn process_job(app: &AppHandle) -> CoreResult<Option<(String, bool)>> {
    let state = app.state::<Worker>();
    let deadline = Instant::now() + HANDOFF_TIMEOUT;
    let _lock = loop {
        match state.control.lock("workspace.lock") {
            Ok(lock) => break lock,
            Err(error)
                if error.kind() == io::ErrorKind::WouldBlock && Instant::now() < deadline =>
            {
                std::thread::sleep(Duration::from_millis(75));
            }
            Err(_) => return Err(problem("原程序尚未释放数据目录，请重试")),
        }
    };
    {
        let mut browser = state.browser.lock().unwrap();
        if let Some(process) = browser.as_ref() {
            process.wait()?;
        }
        *browser = None;
    }
    let current = Record::load(&state.control.0)?
        .job
        .filter(|job| job.id == state.job.id)
        .ok_or_else(|| problem("当前操作记录已失效"))?;
    let report = |step, percent| {
        let mut status = state.status.lock().unwrap();
        status.step = step;
        if current.kind.database_encrypted().is_some() {
            status.database_step = [
                files::DB_PREPARE,
                current.kind.database_conversion_step(),
                files::DB_VERIFY,
                files::DB_APPLY,
            ]
            .iter()
            .position(|label| *label == step);
            status.percent = percent;
        } else if percent > status.percent {
            status.percent = percent;
        }
    };
    if let Err(error) = current
        .clone()
        .execute(&state.control.0, &SystemSecretStore, report)
    {
        return Ok(Some(match current.rollback(&state.control.0) {
            Ok(rolled_back) => (error.message, rolled_back),
            Err(rollback) => (
                format!("{}。恢复时遇到问题：{}", error.message, rollback.message),
                false,
            ),
        }));
    }
    Ok(None)
}
