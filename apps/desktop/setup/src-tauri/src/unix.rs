use std::{
    env, fs,
    io::{self, Write},
    path::{Path, PathBuf},
    process::Command,
};

use tauri::{AppHandle, Manager};

use crate::{Mode, OperationKind, fail, report};

#[cfg(target_os = "macos")]
use crate::installed_storage::{LEGACY_MACOS_BUNDLE, MACOS_BUNDLE as PROGRAM};
#[cfg(target_os = "linux")]
const PROGRAM: &str = "Islune.AppImage";
#[cfg(target_os = "macos")]
const UNINSTALLER: &str = "卸载 Islune.app";
#[cfg(target_os = "linux")]
const UNINSTALLER: &str = "islune-uninstall.AppImage";

pub fn mode() -> io::Result<Mode> {
    let executable = crate::installed_storage::program_identity()?;
    #[cfg(target_os = "macos")]
    let source = executable
        .ancestors()
        .nth(3)
        .ok_or_else(|| fail("无法找到安装器应用包"))?
        .to_path_buf();
    #[cfg(target_os = "linux")]
    let source = executable;
    if source.file_name().is_some_and(|name| name == UNINSTALLER) {
        let directory = source
            .parent()
            .ok_or_else(|| fail("无法找到 Islune 安装目录"))?
            .to_path_buf();
        Ok(Mode::Uninstall { directory })
    } else {
        Mode::deploy(source, None)
    }
}

fn installation_record() -> io::Result<PathBuf> {
    #[cfg(target_os = "macos")]
    let base = env::var_os("HOME")
        .map(|home| PathBuf::from(home).join("Library/Application Support"))
        .ok_or_else(|| fail("无法定位安装记录目录"))?;
    #[cfg(target_os = "linux")]
    let base = desktop_data_dir()?;
    Ok(base.join("io.github.mozhi-t.islune.setup/installation-directory"))
}

pub fn remember_installation(install: &Path) -> io::Result<()> {
    let destination = installation_record()?;
    let parent = destination.parent().unwrap();
    fs::create_dir_all(parent)?;
    let mut record = tempfile::NamedTempFile::new_in(parent)?;
    record.write_all(install.as_os_str().as_encoded_bytes())?;
    record.as_file().sync_all()?;
    record.persist(destination).map_err(|error| error.error)?;
    Ok(())
}

pub fn existing_installation(preferred: Option<&Path>) -> io::Result<Option<PathBuf>> {
    fn is_installed(directory: &Path) -> bool {
        if !directory.is_absolute() || !directory.join(crate::DATA_LOCATION_FILE).is_file() {
            return false;
        }
        #[cfg(target_os = "macos")]
        if directory.join(LEGACY_MACOS_BUNDLE).is_dir() {
            return true;
        }
        program(directory).exists()
    }
    let remembered = match fs::read_to_string(installation_record()?) {
        Ok(value) => Some(PathBuf::from(value)),
        Err(error) if error.kind() == io::ErrorKind::NotFound => None,
        Err(error) => return Err(error),
    };
    if let Some(directory) = remembered
        .into_iter()
        .chain(preferred.map(Path::to_path_buf))
        .chain([default_directory()])
        .find(|directory| is_installed(directory))
    {
        return Ok(Some(directory));
    }
    let mut matches = legacy_installations()?
        .into_iter()
        .filter(|path| is_installed(path))
        .collect::<Vec<_>>();
    matches.sort();
    matches.dedup();
    match matches.len() {
        0 => Ok(None),
        1 => Ok(matches.pop()),
        _ => Err(fail("检测到多个 Islune 安装目录，无法确认要升级的位置")),
    }
}

#[cfg(target_os = "macos")]
fn legacy_installations() -> io::Result<Vec<PathBuf>> {
    use std::{ffi::OsStr, os::unix::ffi::OsStrExt};
    let output = Command::new("/usr/bin/mdfind")
        .args([
            "-0",
            "kMDItemCFBundleIdentifier == 'io.github.mozhi-t.islune'",
        ])
        .output()?;
    Ok(output
        .stdout
        .split(|&byte| byte == 0)
        .map(|bytes| Path::new(OsStr::from_bytes(bytes)))
        .filter(|app| {
            app.file_name()
                .is_some_and(|name| name == PROGRAM || name == LEGACY_MACOS_BUNDLE)
        })
        .filter_map(Path::parent)
        .map(Path::to_path_buf)
        .collect())
}

#[cfg(target_os = "linux")]
fn legacy_installations() -> io::Result<Vec<PathBuf>> {
    let directory = desktop_data_dir()?.join("applications");
    let entries = match fs::read_dir(directory) {
        Ok(entries) => entries,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(error),
    };
    let mut directories = Vec::new();
    for entry in entries {
        let entry = entry?;
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if !name.starts_with("io.github.mozhi-t.islune-")
            || name.starts_with("io.github.mozhi-t.islune-uninstall-")
            || !name.ends_with(".desktop")
            || !entry.file_type()?.is_file()
        {
            continue;
        }
        let contents = fs::read_to_string(entry.path())?;
        directories.extend(
            contents
                .lines()
                .find_map(|line| line.strip_prefix("Icon="))
                .map(Path::new)
                .filter(|icon| icon.file_name().is_some_and(|name| name == "islune.png"))
                .and_then(Path::parent)
                .map(Path::to_path_buf),
        );
    }
    Ok(directories)
}

pub fn default_directory() -> PathBuf {
    let home = env::var_os("HOME")
        .map(PathBuf::from)
        .unwrap_or_else(env::temp_dir);
    #[cfg(target_os = "macos")]
    return home.join("Applications/Islune");
    #[cfg(target_os = "linux")]
    return home.join(".local/opt/Islune");
}

pub fn managed_names() -> &'static [&'static str] {
    &[
        PROGRAM,
        #[cfg(target_os = "macos")]
        LEGACY_MACOS_BUNDLE,
        UNINSTALLER,
        "islune.png",
        crate::DATA_LOCATION_FILE,
    ]
}

pub fn program(install: &Path) -> PathBuf {
    install.join(PROGRAM)
}

// Keep the previous application and uninstaller available until both replacements are ready.
fn publish(install: &Path, staging: &Path, operation: OperationKind) -> io::Result<()> {
    let backup = tempfile::tempdir_in(install)?;
    let mut replaced = Vec::new();
    let mut saved = Vec::new();
    let previous_programs = [
        PROGRAM,
        UNINSTALLER,
        #[cfg(target_os = "macos")]
        LEGACY_MACOS_BUNDLE,
    ];
    let result = (|| {
        for name in previous_programs {
            let target = install.join(name);
            match fs::symlink_metadata(&target) {
                Ok(metadata) if metadata.file_type().is_symlink() => {
                    return Err(fail(format!("程序文件是链接：{}", target.display())));
                }
                Ok(_) => {
                    fs::rename(&target, backup.path().join(name))?;
                    saved.push(name);
                }
                Err(error) if error.kind() == io::ErrorKind::NotFound => {}
                Err(error) => return Err(error),
            }
        }
        for name in [PROGRAM, UNINSTALLER] {
            fs::rename(staging.join(name), install.join(name))?;
            replaced.push(name);
        }
        Ok(())
    })();
    if let Err(error) = result {
        let rollback = (|| -> io::Result<()> {
            for name in replaced {
                fs::rename(install.join(name), staging.join(name))?;
            }
            for name in saved {
                fs::rename(backup.path().join(name), install.join(name))?;
            }
            Ok(())
        })();
        if let Err(rollback_error) = rollback {
            let retained = backup.keep();
            return Err(fail(format!(
                "{}未完成：{error}。旧文件保留在 {}：{rollback_error}",
                operation.label(),
                retained.display()
            )));
        }
        return Err(error);
    }
    Ok(())
}

pub fn install(
    app: &AppHandle,
    _source: &Path,
    install: &Path,
    operation: OperationKind,
) -> io::Result<()> {
    let staging = tempfile::tempdir_in(install)?;
    let resources = app
        .path()
        .resource_dir()
        .map_err(|error| fail(error.to_string()))?;
    report(app, 18, "正在提取程序文件");
    #[cfg(target_os = "macos")]
    {
        extract_bundle(
            app,
            &resources.join("program.zip"),
            staging.path(),
            18,
            54,
            "正在解压程序文件",
        )?;
        report(app, 72, "正在写入卸载程序");
        extract_bundle(
            app,
            &resources.join("uninstaller.zip"),
            staging.path(),
            72,
            15,
            "正在写入卸载程序",
        )?;
    }
    #[cfg(target_os = "linux")]
    {
        use std::os::unix::fs::PermissionsExt;
        let target = staging.path().join(PROGRAM);
        copy_payload(
            app,
            &resources.join(format!("{PROGRAM}.gz")),
            &target,
            18,
            58,
            "正在提取程序文件",
        )?;
        fs::set_permissions(target, fs::Permissions::from_mode(0o755))?;
        let target = staging.path().join(UNINSTALLER);
        copy_payload(
            app,
            &resources.join(format!("{UNINSTALLER}.gz")),
            &target,
            76,
            11,
            "正在写入卸载程序",
        )?;
        fs::set_permissions(target, fs::Permissions::from_mode(0o755))?;
    }
    report(app, 88, "正在替换程序文件");
    publish(install, staging.path(), operation)?;
    #[cfg(target_os = "linux")]
    register_launchers(install)?;
    Ok(())
}

#[cfg(target_os = "macos")]
fn extract_bundle(
    app: &AppHandle,
    source: &Path,
    target: &Path,
    start: u8,
    span: u8,
    detail: &'static str,
) -> io::Result<()> {
    let mut archive = zip::ZipArchive::new(fs::File::open(source)?).map_err(io::Error::from)?;
    let mut total: u64 = 0;
    for index in 0..archive.len() {
        let entry = archive.by_index_raw(index).map_err(io::Error::from)?;
        if !entry.name().starts_with("__MACOSX/") && entry.is_file() && !entry.is_symlink() {
            total = total.saturating_add(entry.size());
        }
    }
    drop(archive);
    let baseline = extracted_bytes(target);
    let mut child = Command::new("/usr/bin/ditto")
        .args(["-x", "-k"])
        .arg(source)
        .arg(target)
        .spawn()?;
    let mut last = start;
    loop {
        if let Some(status) = child.try_wait()? {
            if !status.success() {
                return Err(fail(format!("无法解压 {}", source.display())));
            }
            report(app, start + span, detail);
            return Ok(());
        }
        if total > 0 {
            let bytes = extracted_bytes(target).saturating_sub(baseline).min(total);
            let increment = bytes.saturating_mul(u64::from(span)) / total;
            let value = start + (increment as u8).min(span - 1);
            if value > last {
                report(app, value, detail);
                last = value;
            }
        }
        std::thread::sleep(std::time::Duration::from_millis(80));
    }
}

#[cfg(target_os = "macos")]
fn extracted_bytes(folder: &Path) -> u64 {
    fs::read_dir(folder)
        .into_iter()
        .flatten()
        .filter_map(Result::ok)
        .map(|entry| match fs::symlink_metadata(entry.path()) {
            Ok(metadata) if metadata.is_dir() => extracted_bytes(&entry.path()),
            Ok(metadata) if metadata.is_file() => metadata.len(),
            _ => 0,
        })
        .sum()
}

#[cfg(target_os = "linux")]
fn copy_payload(
    app: &AppHandle,
    source: &Path,
    target: &Path,
    start: u8,
    span: u8,
    detail: &'static str,
) -> io::Result<()> {
    use std::io::{BufReader, Read, Seek, Write};
    let file = fs::File::open(source)?;
    let length = file.metadata()?.len().max(1);
    let mut input = flate2::bufread::GzDecoder::new(BufReader::new(file));
    let mut output = fs::File::create(target)?;
    let mut buffer = vec![0; 256 * 1024];
    let mut last = start;
    report(app, start, detail);
    loop {
        let count = input.read(&mut buffer)?;
        if count == 0 {
            break;
        }
        output.write_all(&buffer[..count])?;
        let consumed = input.get_mut().stream_position()?;
        let value = start + ((consumed * u64::from(span)) / length).min(u64::from(span)) as u8;
        if value > last {
            report(app, value, detail);
            last = value;
        }
    }
    output.sync_all()
}

pub fn uninstall(app: &AppHandle, path: &Path) -> io::Result<()> {
    let install = crate::checked_path(path.to_str().ok_or_else(|| fail("安装路径无效"))?)?;
    if !install.join(crate::DATA_LOCATION_FILE).is_file() {
        return Err(fail("请从 Islune 的安装目录运行卸载程序"));
    }
    report(app, 15, "正在检查程序文件");
    let program = program(&install);
    remove_program(&program)?;
    #[cfg(target_os = "macos")]
    remove_program(&install.join(LEGACY_MACOS_BUNDLE))?;
    report(app, 72, "正在清理卸载入口");
    #[cfg(target_os = "linux")]
    remove_launchers(&install)?;
    remove_program(&install.join(UNINSTALLER))?;
    report(app, 96, "程序数据已保留");
    Ok(())
}

fn remove_program(path: &Path) -> io::Result<()> {
    match fs::symlink_metadata(path) {
        #[cfg(target_os = "macos")]
        Ok(metadata) if metadata.is_dir() => fs::remove_dir_all(path),
        Ok(_) => fs::remove_file(path),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(error),
    }
}

#[cfg(target_os = "linux")]
fn desktop_data_dir() -> io::Result<PathBuf> {
    env::var_os("XDG_DATA_HOME")
        .map(PathBuf::from)
        .or_else(|| env::var_os("HOME").map(|home| PathBuf::from(home).join(".local/share")))
        .filter(|path| path.is_absolute())
        .ok_or_else(|| fail("无法找到桌面应用目录"))
}

#[cfg(target_os = "linux")]
fn desktop_entries(install: &Path) -> io::Result<[(PathBuf, String); 2]> {
    let applications = desktop_data_dir()?.join("applications");
    let icon = install.join("islune.png");
    let suffix = install
        .as_os_str()
        .as_encoded_bytes()
        .iter()
        .fold(0xcbf29ce484222325_u64, |hash, byte| {
            (hash ^ u64::from(*byte)).wrapping_mul(0x100000001b3)
        });
    Ok([
        ("Islune", PROGRAM, "islune"),
        ("卸载 Islune", UNINSTALLER, "islune-uninstall"),
    ].map(|(label, binary, id)| {
        let path = install.join(binary);
        // Exec quoting is decoded twice by desktop-entry implementations.
        let exec = path.to_string_lossy().chars().fold(String::new(), |mut exec, character| {
            match character {
                '\\' => exec.push_str("\\\\\\\\"),
                '"' | '`' | '$' => { exec.push_str("\\\\"); exec.push(character); }
                '%' => exec.push_str("%%"),
                _ => exec.push(character),
            }
            exec
        });
        (
            applications.join(format!("io.github.mozhi-t.{id}-{suffix:x}.desktop")),
            format!("[Desktop Entry]\nType=Application\nName={label}\nExec=\"{exec}\"\nIcon={}\nTerminal=false\nCategories=Utility;\n", icon.display()),
        )
    }))
}

#[cfg(target_os = "linux")]
fn register_launchers(install: &Path) -> io::Result<()> {
    fs::write(
        install.join("islune.png"),
        include_bytes!("../../../src-tauri/icons/128x128.png"),
    )?;
    for (path, contents) in desktop_entries(install)? {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)?;
        }
        fs::write(path, contents)?;
    }
    Ok(())
}

#[cfg(target_os = "linux")]
fn remove_launchers(install: &Path) -> io::Result<()> {
    for (path, _) in desktop_entries(install)? {
        remove_program(&path)?;
    }
    remove_program(&install.join("islune.png"))
}

pub fn launch(program: &Path) -> io::Result<()> {
    #[cfg(target_os = "macos")]
    let mut child = Command::new("/usr/bin/open");
    #[cfg(target_os = "macos")]
    child.arg(program);
    #[cfg(target_os = "linux")]
    let mut child = Command::new(program);
    let directory = program
        .parent()
        .ok_or_else(|| fail("无法找到程序安装目录"))?;
    child.current_dir(directory);
    #[cfg(target_os = "linux")]
    crate::installed_storage::clear_appimage_mount(&mut child);
    child.spawn()?;
    Ok(())
}
