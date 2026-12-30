#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[allow(dead_code)]
#[path = "../../../installed-storage.rs"]
mod installed_storage;
#[cfg(any(target_os = "linux", test))]
mod linux_launcher;
#[cfg(not(windows))]
#[path = "unix.rs"]
mod platform;
#[cfg(windows)]
#[path = "windows.rs"]
mod platform;
#[path = "../../window.rs"]
mod window;

use std::{
    fs, io,
    path::{Component, Path, PathBuf},
    sync::{
        Mutex,
        atomic::{AtomicBool, Ordering},
    },
};

use installed_storage::{DATA_LOCATION_FILE, data_location};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use tauri_plugin_dialog::DialogExt;

enum Mode {
    Install {
        source: PathBuf,
        directory: Option<PathBuf>,
    },
    Upgrade {
        source: PathBuf,
        directory: PathBuf,
    },
    Uninstall {
        directory: PathBuf,
    },
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum OperationKind {
    Install,
    Upgrade,
    Uninstall,
}

impl OperationKind {
    fn label(self) -> &'static str {
        match self {
            Self::Install => "安装",
            Self::Upgrade => "升级",
            Self::Uninstall => "卸载",
        }
    }
}

impl Mode {
    fn deploy(source: PathBuf, preferred: Option<PathBuf>) -> io::Result<Self> {
        Ok(
            match platform::existing_installation(preferred.as_deref())? {
                Some(directory) => Self::Upgrade { source, directory },
                None => Self::Install {
                    source,
                    directory: preferred,
                },
            },
        )
    }

    fn kind(&self) -> OperationKind {
        match self {
            Self::Install { .. } => OperationKind::Install,
            Self::Upgrade { .. } => OperationKind::Upgrade,
            Self::Uninstall { .. } => OperationKind::Uninstall,
        }
    }
}

struct Setup {
    mode: Mode,
    busy: AtomicBool,
    installed: Mutex<Option<PathBuf>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SetupInfo {
    mode: &'static str,
    version: String,
    install_directory: PathBuf,
    data_directory: PathBuf,
    fixed_install_directory: bool,
    fixed_data_directory: bool,
    separator: char,
}

#[derive(Clone, Serialize)]
struct Progress {
    value: u8,
    detail: &'static str,
}

fn fail(message: impl Into<String>) -> io::Error {
    io::Error::other(message.into())
}

fn report(app: &AppHandle, value: u8, detail: &'static str) {
    let _ = app.emit("setup-progress", Progress { value, detail });
}

#[tauri::command]
fn setup_info(app: AppHandle, state: State<'_, Setup>) -> Result<SetupInfo, String> {
    let (mode, install_directory, fixed_install_directory) = match &state.mode {
        Mode::Install { directory, .. } => (
            "install",
            directory
                .clone()
                .unwrap_or_else(platform::default_directory),
            false,
        ),
        Mode::Upgrade { directory, .. } => ("upgrade", directory.clone(), true),
        Mode::Uninstall { directory } => ("uninstall", directory.clone(), true),
    };
    let (data_directory, fixed_data_directory) = if mode == "uninstall" {
        (install_directory.join("data"), true)
    } else {
        let (path, migrated) =
            chosen_data(&install_directory).map_err(|error| error.to_string())?;
        (path, fixed_install_directory || migrated)
    };
    Ok(SetupInfo {
        mode,
        version: app.package_info().version.to_string(),
        install_directory,
        data_directory,
        fixed_install_directory,
        fixed_data_directory,
        separator: std::path::MAIN_SEPARATOR,
    })
}

#[tauri::command]
async fn pick_directory(
    window: WebviewWindow,
    setup: State<'_, Setup>,
    path: String,
    data: bool,
) -> Result<Option<PathBuf>, String> {
    if setup.mode.kind() != OperationKind::Install {
        return Err("当前流程沿用原有目录".into());
    }
    let title = if data {
        "选择存放数据的父目录"
    } else {
        "选择程序安装目录"
    };
    let mut picker = window.dialog().file().set_parent(&window).set_title(title);
    if let Some(parent) = Path::new(&path)
        .ancestors()
        .find(|p| p.is_absolute() && p.is_dir())
    {
        picker = picker.set_directory(parent);
    }
    let (send, receive) = std::sync::mpsc::channel();
    picker.pick_folder(move |selection| {
        let _ = send.send(selection);
    });
    tauri::async_runtime::spawn_blocking(move || {
        receive
            .recv()
            .ok()
            .flatten()
            .map(|selection| selection.into_path().map_err(|error| error.to_string()))
            .transpose()
    })
    .await
    .map_err(|error| error.to_string())?
}

fn checked_path(path: &str) -> io::Result<PathBuf> {
    let path = Path::new(path.trim());
    if !path.is_absolute() || path.parent().is_none() {
        return Err(fail("请选择本地磁盘上的绝对目录"));
    }
    #[cfg(windows)]
    if !matches!(path.components().next(), Some(Component::Prefix(prefix)) if matches!(prefix.kind(), std::path::Prefix::Disk(_)))
    {
        return Err(fail("请选择本地磁盘上的绝对目录"));
    }
    let mut normalized = PathBuf::new();
    for component in path.components() {
        if let Component::Normal(name) = component {
            let name = name.to_string_lossy();
            #[cfg(windows)]
            if name.ends_with(['.', ' '])
                || name.contains([':', '*', '?', '<', '>', '|', '"'])
                || reserved_windows_name(&name)
            {
                return Err(fail("目录名含有 Windows 保留字符或名称"));
            }
            if name.contains(['\n', '\r', '\0']) {
                return Err(fail("目录名含有无效字符"));
            }
        }
        if component == Component::ParentDir {
            return Err(fail("目录路径不能包含上级目录跳转"));
        }
        normalized.push(component);
    }
    for ancestor in normalized.ancestors() {
        match fs::symlink_metadata(ancestor) {
            Ok(metadata) => {
                #[cfg(windows)]
                {
                    use std::os::windows::fs::MetadataExt;
                    if metadata.file_attributes() & 0x400 != 0 {
                        return Err(fail(format!("请选择普通目录：{}", ancestor.display())));
                    }
                }
                if !metadata.is_dir() || metadata.file_type().is_symlink() {
                    return Err(fail(format!("请选择普通目录：{}", ancestor.display())));
                }
            }
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(error) => return Err(error),
        }
    }
    Ok(normalized)
}

#[cfg(windows)]
fn reserved_windows_name(name: &str) -> bool {
    let stem = name
        .split('.')
        .next()
        .unwrap_or_default()
        .to_ascii_uppercase();
    matches!(
        stem.as_str(),
        "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
    ) || ["COM", "LPT"].iter().any(|prefix| {
        stem.strip_prefix(prefix).is_some_and(|suffix| {
            matches!(
                suffix,
                "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
            )
        })
    })
}

fn path_key(path: &Path) -> String {
    let value = path
        .to_string_lossy()
        .replace(std::path::MAIN_SEPARATOR, "/");
    if cfg!(any(windows, target_os = "macos")) {
        value.to_lowercase()
    } else {
        value
    }
}

fn relative_data_depth(install: &Path, data: &Path) -> io::Result<()> {
    let install_key = path_key(install);
    let data_key = path_key(data);
    if data_key == install_key || install_key.starts_with(&format!("{data_key}/")) {
        return Err(fail("请选择独立的数据目录，或使用安装目录下的子目录"));
    }
    if let Some(sub) = data_key.strip_prefix(&format!("{install_key}/"))
        && let Some(first) = sub.split('/').next()
        && platform::managed_names()
            .iter()
            .any(|name| first.eq_ignore_ascii_case(name))
    {
        return Err(fail("该目录由程序文件占用，请选择其他数据目录"));
    }
    Ok(())
}

fn prepare_data(data: &Path) -> io::Result<()> {
    // The database setup checks that these directories are empty before creating a workspace.
    for sub in ["user_data", "attachments", "plugins", "sync", "backups"] {
        fs::create_dir_all(data.join(sub))
            .map_err(|error| fail(format!("无法创建数据目录 {}。{error}", data.display())))?;
    }
    // Existing directories can be read-only, even when create_dir_all succeeds.
    tempfile::NamedTempFile::new_in(data)
        .map_err(|error| fail(format!("数据目录不可写 {}。{error}", data.display())))?;
    Ok(())
}

fn validate_install(install: &Path, data: &Path) -> io::Result<()> {
    relative_data_depth(install, data)?;
    let previous_data = data_location(install)?;
    if install.is_dir()
        && previous_data.is_none()
        && !platform::program(install).exists()
        && fs::read_dir(install)?.next().is_some()
        && !install.join("data/user_data").is_dir()
    {
        return Err(fail(
            "安装目录已有其他文件，请选择空目录或已有的 Islune 安装目录",
        ));
    }
    fs::create_dir_all(install)?;
    tempfile::NamedTempFile::new_in(install)
        .map_err(|error| fail(format!("安装目录不可写 {}。{error}", install.display())))?;
    Ok(())
}

fn remember_data(install: &Path, data: &Path) -> io::Result<()> {
    use std::io::Write;
    let mut record = tempfile::NamedTempFile::new_in(install)?;
    let path = data
        .to_str()
        .ok_or_else(|| fail("数据目录的名称无法保存"))?;
    record.write_all(path.as_bytes())?;
    record.as_file().sync_all()?;
    record
        .persist(install.join(DATA_LOCATION_FILE))
        .map_err(|error| error.error)?;
    Ok(())
}

#[derive(serde::Deserialize)]
struct StorageRecord {
    active: Option<PathBuf>,
    job: Option<serde_json::Value>,
}

fn storage_control(install: &Path) -> io::Result<PathBuf> {
    let program = platform::program(install);
    #[cfg(target_os = "macos")]
    let program = program.join("Contents/MacOS/islune");
    installed_storage::control_directory(&program)
}

fn storage_record(control: &Path) -> io::Result<Option<StorageRecord>> {
    match fs::File::open(control.join("storage.json")) {
        Ok(file) => serde_json::from_reader(file)
            .map(Some)
            .map_err(io::Error::from),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

fn chosen_data(install: &Path) -> io::Result<(PathBuf, bool)> {
    if let Some(active) =
        storage_record(&storage_control(install)?)?.and_then(|record| record.active)
    {
        return Ok((active, true));
    }
    Ok((
        data_location(install)?.unwrap_or_else(|| install.join("data")),
        false,
    ))
}

fn lock_workspace(control: &Path) -> io::Result<fs::File> {
    fs::create_dir_all(control)?;
    let lock = fs::OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(control.join("workspace.lock"))?;
    lock.try_lock()
        .map_err(|_| fail("请先从系统托盘或应用菜单完全退出 Islune，再重试"))?;
    Ok(lock)
}

fn install(
    app: &AppHandle,
    source: &Path,
    install_path: &str,
    data_path: &str,
) -> io::Result<PathBuf> {
    report(app, 4, "正在检查安装目录");
    let install = checked_path(install_path)?;
    let data = checked_path(data_path)?;
    if platform::existing_installation(Some(&install))?.is_some() {
        return Err(fail("已检测到 Islune，请重新打开安装包进入升级流程"));
    }
    if platform::program(&install).exists() {
        return Err(fail("该目录已有 Islune 程序文件，请选择其他目录"));
    }
    let control = storage_control(&install)?;
    let _workspace = lock_workspace(&control)?;
    if let Some(record) = storage_record(&control)? {
        if record.job.is_some() {
            return Err(fail("请先在 Islune 中完成正在进行的数据维护"));
        }
        if let Some(active) = record.active
            && path_key(&active) != path_key(&data)
        {
            return Err(fail(format!(
                "此安装已有数据目录 {}，请使用该目录。安装后可在 Islune 设置中迁移数据。",
                active.display()
            )));
        }
    }
    validate_install(&install, &data)?;
    report(app, 10, "正在准备程序数据目录");
    prepare_data(&data)?;
    platform::install(app, source, &install, OperationKind::Install)?;
    report(app, 96, "正在保存数据目录设置");
    remember_data(&install, &data)?;
    #[cfg(not(windows))]
    platform::remember_installation(&install)?;
    Ok(platform::program(&install))
}

fn upgrade(
    app: &AppHandle,
    source: &Path,
    existing: &Path,
    install_path: &str,
    data_path: &str,
) -> io::Result<PathBuf> {
    report(app, 4, "正在核对原有程序和数据目录");
    let install = checked_path(install_path)?;
    if path_key(&install) != path_key(existing)
        || !platform::existing_installation(Some(existing))?
            .is_some_and(|detected| path_key(&detected) == path_key(&install))
    {
        return Err(fail("现有程序目录已变化，请重新打开安装包"));
    }
    let control = storage_control(existing)?;
    let _workspace = lock_workspace(&control)?;
    if storage_record(&control)?
        .and_then(|record| record.job)
        .is_some()
    {
        return Err(fail("请先在 Islune 中完成正在进行的数据维护"));
    }
    let (data, _) = chosen_data(existing)?;
    if path_key(&data) != path_key(Path::new(data_path)) {
        return Err(fail("现有数据目录已变化，请重新打开安装包"));
    }
    let data = checked_path(data.to_str().ok_or_else(|| fail("数据目录的名称无效"))?)?;
    relative_data_depth(&install, &data)?;
    platform::install(app, source, existing, OperationKind::Upgrade)?;
    report(app, 96, "正在确认升级后的程序文件");
    Ok(platform::program(existing))
}

struct Operation<'a>(&'a AtomicBool);

impl Drop for Operation<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}

#[tauri::command]
async fn run_setup(app: AppHandle, install_path: String, data_path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let setup = app.state::<Setup>();
        if setup.busy.swap(true, Ordering::AcqRel) {
            return Err(format!("{}正在进行", setup.mode.kind().label()));
        }
        let _operation = Operation(&setup.busy);
        let result = (|| -> io::Result<()> {
            let lock_path = app
                .path()
                .app_local_data_dir()
                .map_err(|error| fail(error.to_string()))?;
            fs::create_dir_all(&lock_path)?;
            let lock = fs::OpenOptions::new()
                .read(true)
                .write(true)
                .create(true)
                .truncate(false)
                .open(lock_path.join("setup.lock"))?;
            lock.try_lock()
                .map_err(|_| fail("另一个 Islune 安装、升级或卸载程序正在运行"))?;
            let program = match &setup.mode {
                Mode::Install { source, .. } => {
                    Some(install(&app, source, &install_path, &data_path)?)
                }
                Mode::Upgrade { source, directory } => {
                    Some(upgrade(&app, source, directory, &install_path, &data_path)?)
                }
                Mode::Uninstall { directory } => {
                    let _workspace = lock_workspace(&storage_control(directory)?)?;
                    platform::uninstall(&app, directory)?;
                    None
                }
            };
            *setup
                .installed
                .lock()
                .map_err(|_| fail("无法记录操作结果"))? = program;
            Ok(())
        })();
        result.map_err(|error| error.to_string())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
fn finish_setup(app: AppHandle, state: State<'_, Setup>, launch: bool) -> Result<(), String> {
    if state.busy.load(Ordering::Acquire) {
        return Err(format!("{}正在进行", state.mode.kind().label()));
    }
    if launch {
        let installed = state.installed.lock().map_err(|error| error.to_string())?;
        let program = installed.as_ref().ok_or("Islune 尚未就绪")?;
        platform::launch(program).map_err(|error| error.to_string())?;
    }
    app.exit(0);
    Ok(())
}

fn main() {
    let mode = platform::mode().unwrap_or_else(|error| {
        eprintln!("{error}");
        std::process::exit(2);
    });
    let title = format!("{} Islune", mode.kind().label());
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(Setup {
            mode,
            busy: AtomicBool::new(false),
            installed: Mutex::new(None),
        })
        .invoke_handler(tauri::generate_handler![
            setup_info,
            pick_directory,
            run_setup,
            finish_setup
        ])
        .setup(move |app| {
            WebviewWindowBuilder::new(app, "setup", WebviewUrl::App("index.html".into()))
                .title(title)
                .inner_size(window::WIDTH, window::HEIGHT)
                .center()
                .resizable(false)
                .maximizable(false)
                .build()?;
            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event
                && window.state::<Setup>().busy.load(Ordering::Acquire)
            {
                api.prevent_close();
            }
        })
        .run(tauri::generate_context!())
        .expect("unable to start the Islune setup window");
}
