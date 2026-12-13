use std::{
    env, fs, io,
    os::windows::{io::AsRawHandle, process::CommandExt},
    path::{Path, PathBuf},
    process::Command,
    thread,
    time::Duration,
};

use tauri::AppHandle;
use windows_sys::Win32::{
    Storage::FileSystem::{GetDriveTypeW, GetLogicalDrives},
    System::{
        Registry::{
            HKEY, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, RRF_RT_REG_SZ, RRF_SUBKEY_WOW6432KEY,
            RRF_SUBKEY_WOW6464KEY, RegGetValueW,
        },
        Threading::{GetProcessIoCounters, IO_COUNTERS},
        WindowsProgramming::DRIVE_FIXED,
    },
};

use crate::{Mode, OperationKind, fail, report};

const UNINSTALL_ROOT: &str = r"Software\Microsoft\Windows\CurrentVersion\Uninstall";
const INSTALL_NAMES: [&str; 2] = ["Islune", crate::installed_storage::LEGACY_PRODUCT_NAME];

pub fn mode() -> io::Result<Mode> {
    let mut args = env::args_os().skip(1);
    let action = args.next().unwrap_or_default();
    let argument = args.next().map(PathBuf::from);
    match action.to_str() {
        Some("--install") => Mode::deploy(
            argument
                .filter(|source| source.is_absolute() && source.is_file())
                .ok_or_else(|| fail("无法找到 Islune 安装包"))?,
            args.next().map(PathBuf::from).filter(|directory| {
                directory.is_absolute()
                    && (crate::path_key(directory) != crate::path_key(&user_directory())
                        || program(directory).is_file()
                        || directory.join(crate::DATA_LOCATION_FILE).is_file()
                        || directory.join("data/user_data").is_dir())
            }),
        ),
        Some("--uninstall") => Ok(Mode::Uninstall {
            directory: argument
                .filter(|directory| directory.is_absolute())
                .ok_or_else(|| fail("无法找到 Islune 安装目录"))?,
        }),
        #[cfg(debug_assertions)]
        Some("") => Ok(Mode::Install {
            source: PathBuf::new(),
            directory: None,
        }),
        _ => Err(fail("请从 Islune 安装包启动")),
    }
}

pub fn existing_installation(preferred: Option<&Path>) -> io::Result<Option<PathBuf>> {
    let registrations = [HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE]
        .into_iter()
        .flat_map(|root| {
            [0, RRF_SUBKEY_WOW6464KEY, RRF_SUBKEY_WOW6432KEY].map(|view| (root, view))
        });
    let registered = INSTALL_NAMES
        .into_iter()
        .flat_map(|name| {
            registrations
                .clone()
                .map(move |(root, view)| (root, view, name))
        })
        .filter_map(|(root, view, name)| registered_directory(root, view, name))
        .find(|path| path.is_absolute() && program(path).is_file());
    if registered.is_some() {
        return Ok(registered);
    }
    Ok(preferred
        .map(Path::to_path_buf)
        .into_iter()
        .chain([default_directory(), user_directory()])
        .find(|path| {
            path.is_absolute()
                && program(path).is_file()
                && (path.join("uninstall.exe").is_file()
                    || path.join(crate::DATA_LOCATION_FILE).is_file())
        }))
}

fn registered_directory(root: HKEY, view: u32, product: &str) -> Option<PathBuf> {
    let subkey: Vec<_> = format!(r"{UNINSTALL_ROOT}\{product}")
        .encode_utf16()
        .chain([0])
        .collect();
    let value: Vec<_> = "InstallLocation".encode_utf16().chain([0]).collect();
    let mut buffer = vec![0_u16; 32_768];
    let mut bytes = (buffer.len() * 2) as u32;
    let result = unsafe {
        RegGetValueW(
            root,
            subkey.as_ptr(),
            value.as_ptr(),
            RRF_RT_REG_SZ | view,
            std::ptr::null_mut(),
            buffer.as_mut_ptr().cast(),
            &mut bytes,
        )
    };
    if result != 0 {
        return None;
    }
    let end = buffer.iter().position(|&unit| unit == 0)?;
    let path = String::from_utf16(&buffer[..end]).ok()?;
    Some(PathBuf::from(path.trim_matches('"')))
}

pub fn default_directory() -> PathBuf {
    let system_drive = env::var("SystemDrive").unwrap_or_else(|_| "C:".into());
    let drives = unsafe { GetLogicalDrives() };
    for letter in b'D'..=b'Z' {
        if drives & (1 << (letter - b'A')) == 0 {
            continue;
        }
        let root = format!("{}:\\", char::from(letter));
        if root.starts_with(&system_drive.to_ascii_uppercase()) {
            continue;
        }
        let wide: Vec<_> = root.encode_utf16().chain([0]).collect();
        if unsafe { GetDriveTypeW(wide.as_ptr()) } == DRIVE_FIXED {
            return PathBuf::from(root).join("Program Files").join("Islune");
        }
    }
    user_directory()
}

fn user_directory() -> PathBuf {
    env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(env::temp_dir)
        .join("Programs")
        .join("Islune")
}

pub fn managed_names() -> &'static [&'static str] {
    &[
        "islune.exe",
        "islune_core.dll",
        "sqlcipher.dll",
        "libcrypto-3.dll",
        "libcrypto-3-x64.dll",
        "libcrypto-3-arm64.dll",
        "uninstall.exe",
        "islune-setup.exe",
        "app",
        "licenses",
        "official-plugins",
        crate::DATA_LOCATION_FILE,
    ]
}

pub fn program(install: &Path) -> PathBuf {
    install.join("islune.exe")
}

fn check_stopped(install: &Path) -> io::Result<()> {
    let executable = program(install);
    if executable.exists() {
        fs::OpenOptions::new()
            .write(true)
            .open(executable)
            .map_err(|error| fail(format!("请先从系统托盘退出 Islune，再重试。{error}")))?;
    }
    Ok(())
}

fn run_engine(
    app: &AppHandle,
    mut command: Command,
    progress_file: &Path,
    operation: OperationKind,
) -> io::Result<()> {
    let mut process = command
        .env("ISLUNE_SETUP_PROGRESS", progress_file)
        .spawn()?;
    let mut last = 0;
    let mut extract_start = None;
    loop {
        let status = process.try_wait()?;
        if let Ok(progress) = fs::read_to_string(progress_file) {
            let mut mark = 0;
            let mut payload_kib = None;
            // Ignore any incomplete line being written by the child installer.
            for line in progress
                .split_inclusive('\n')
                .filter(|line| line.ends_with('\n'))
            {
                let line = line.trim();
                if let Some(size) = line.strip_prefix("extract ") {
                    payload_kib = size.parse::<u64>().ok().filter(|size| *size > 0);
                } else if let Ok(value) = line.parse::<u8>() {
                    mark = mark.max(value);
                }
            }
            if mark == 30
                && let Some(payload_kib) = payload_kib
            {
                let mut counters = IO_COUNTERS::default();
                // The running child's handle remains valid through the end of this loop.
                if unsafe { GetProcessIoCounters(process.as_raw_handle(), &mut counters) } != 0 {
                    let written = counters.WriteTransferCount;
                    let start = *extract_start.get_or_insert(written);
                    // Solid NSIS writes each payload byte to its decompression cache and to disk.
                    let estimated_bytes = payload_kib.saturating_mul(2 * 1024);
                    let completed = written.saturating_sub(start).min(estimated_bytes);
                    mark += (completed.saturating_mul(61) / estimated_bytes) as u8;
                }
            }
            if mark > last {
                last = mark;
                let detail = match (operation, mark) {
                    (OperationKind::Uninstall, 92..) => "正在确认已移除的文件",
                    (OperationKind::Uninstall, _) => "正在移除程序文件和快捷方式",
                    (OperationKind::Upgrade, 92..) => "已替换程序文件",
                    (OperationKind::Install, 92..) => "已写入程序文件和快捷方式",
                    _ => "正在解压程序文件",
                };
                report(app, mark, detail);
            }
        }
        if let Some(status) = status {
            return if status.success() {
                Ok(())
            } else {
                let operation = operation.label();
                Err(fail(format!(
                    "{operation}程序返回错误 {}。请确认 Islune 已退出，目录可写后重试。",
                    status.code().unwrap_or(-1)
                )))
            };
        }
        thread::sleep(Duration::from_millis(35));
    }
}

pub fn install(
    app: &AppHandle,
    source: &Path,
    install: &Path,
    operation: OperationKind,
) -> io::Result<()> {
    check_stopped(install)?;
    let temporary = tempfile::tempdir()?;
    let mut command = Command::new(source);
    // NSIS requires /D= as the final argument, with the entire path left unquoted.
    command.arg("/S");
    if operation == OperationKind::Upgrade {
        command.arg("/UPDATE");
    }
    command.raw_arg(format!("/D={}", install.display()));
    report(app, 16, "正在启动文件解压");
    run_engine(app, command, &temporary.path().join("progress"), operation)?;
    if !program(install).is_file() || !install.join("uninstall.exe").is_file() {
        return Err(fail(format!(
            "{}完成后未找到预期的程序文件",
            operation.label()
        )));
    }
    Ok(())
}

pub fn uninstall(app: &AppHandle, install: &Path) -> io::Result<()> {
    check_stopped(install)?;
    let temporary = tempfile::tempdir()?;
    let uninstaller = temporary.path().join("uninstall.exe");
    fs::copy(install.join("uninstall.exe"), &uninstaller)?;
    let current = env::current_exe()?;
    // NSIS would otherwise spawn a detached copy and return before removing the app.
    let mut command = Command::new(uninstaller);
    command.current_dir(current.parent().ok_or_else(|| fail("无法定位卸载程序"))?);
    command
        .arg("/S")
        .raw_arg(format!("_?={}", install.display()));
    report(app, 12, "正在准备卸载");
    run_engine(
        app,
        command,
        &temporary.path().join("progress"),
        OperationKind::Uninstall,
    )?;
    if program(install).exists() || install.join("uninstall.exe").exists() {
        return Err(fail("部分程序文件仍在使用。请完全退出 Islune 后重试。"));
    }
    Ok(())
}

pub fn launch(program: &Path) -> io::Result<()> {
    let directory = program
        .parent()
        .ok_or_else(|| fail("无法找到程序安装目录"))?;
    Command::new(program).current_dir(directory).spawn()?;
    Ok(())
}
