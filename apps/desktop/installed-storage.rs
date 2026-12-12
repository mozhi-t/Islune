use sha2::{Digest, Sha256};
use std::{
    fs, io,
    path::{Path, PathBuf},
};

pub const DATA_LOCATION_FILE: &str = ".islune-data-location";
#[allow(dead_code)]
pub const LEGACY_PRODUCT_NAME: &str = "Islune - 星序";
#[cfg(target_os = "macos")]
pub const MACOS_BUNDLE: &str = "Islune.app";
#[cfg(target_os = "macos")]
pub const LEGACY_MACOS_BUNDLE: &str = "Islune - 星序.app";

pub fn data_location(install: &Path) -> io::Result<Option<PathBuf>> {
    let file = install.join(DATA_LOCATION_FILE);
    let value = match fs::read_to_string(file) {
        Ok(value) => value,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error),
    };
    let path = PathBuf::from(value);
    if path.is_absolute() {
        Ok(Some(path))
    } else {
        Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "安装器的数据目录记录无效",
        ))
    }
}

pub fn program_identity() -> io::Result<PathBuf> {
    let executable = std::env::current_exe()?;
    // An AppImage mounts the actual executable at a different path on each launch.
    #[cfg(target_os = "linux")]
    if let Some(path) = std::env::var_os("APPIMAGE").map(PathBuf::from)
        && let Some(mount) = std::env::var_os("APPDIR").map(PathBuf::from)
        && mount.is_absolute()
        && executable.starts_with(mount)
        && path.is_absolute()
        && path.is_file()
    {
        return Ok(path);
    }
    Ok(executable)
}

#[cfg(target_os = "linux")]
pub fn clear_appimage_mount(command: &mut std::process::Command) {
    use std::env;

    for key in ["APPIMAGE", "APPDIR", "ARGV0", "OWD"] {
        command.env_remove(key);
    }
    let Some(mount) = env::var_os("APPDIR").map(PathBuf::from) else {
        return;
    };
    // A child cannot use this AppImage's libraries after it unmounts.
    for key in [
        "PATH",
        "LD_LIBRARY_PATH",
        "XDG_DATA_DIRS",
        "GSETTINGS_SCHEMA_DIR",
        "GI_TYPELIB_PATH",
        "GIO_MODULE_DIR",
        "GTK_DATA_PREFIX",
        "GTK_EXE_PREFIX",
        "GTK_PATH",
        "GTK_IM_MODULE_FILE",
        "GDK_PIXBUF_MODULE_FILE",
        "WEBKIT_EXEC_PATH",
        "WEBKIT_INJECTED_BUNDLE_PATH",
    ] {
        if let Some(value) = env::var_os(key) {
            let paths: Vec<_> = env::split_paths(&value)
                .filter(|path| !path.starts_with(&mount))
                .collect();
            if paths.is_empty() {
                command.env_remove(key);
            } else if let Ok(paths) = env::join_paths(paths) {
                command.env(key, paths);
            }
        }
    }
}

#[allow(dead_code)]
pub fn install_directory(program: &Path) -> Option<&Path> {
    #[cfg(target_os = "macos")]
    return program
        .ancestors()
        .nth(3)
        .filter(|bundle| {
            bundle
                .extension()
                .is_some_and(|extension| extension == "app")
        })
        .and_then(Path::parent);
    #[cfg(not(target_os = "macos"))]
    return program.parent();
}

pub fn control_directory(program: &Path) -> io::Result<PathBuf> {
    #[cfg(target_os = "macos")]
    let legacy_program = legacy_macos_identity(program);
    #[cfg(target_os = "macos")]
    let program = legacy_program.as_deref().unwrap_or(program);
    let fingerprint = hex::encode(Sha256::digest(program.as_os_str().as_encoded_bytes()));
    #[cfg(windows)]
    let base = std::env::var_os("LOCALAPPDATA").map(PathBuf::from);
    #[cfg(target_os = "macos")]
    let base = std::env::var_os("HOME")
        .map(|home| PathBuf::from(home).join("Library/Application Support"));
    #[cfg(target_os = "linux")]
    let base = std::env::var_os("XDG_DATA_HOME")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|home| PathBuf::from(home).join(".local/share")));
    Ok(base
        .ok_or_else(|| io::Error::other("无法定位程序控制目录"))?
        .join("io.github.mozhi-t.islune")
        .join("desktop-storage")
        .join(fingerprint))
}

#[cfg(target_os = "macos")]
fn legacy_macos_identity(program: &Path) -> Option<PathBuf> {
    // The installed bundle can be renamed while its workspace and preferences keep the same key.
    let bundle = program.ancestors().nth(3)?;
    if bundle.file_name()? != MACOS_BUNDLE {
        return None;
    }
    let relative = program.strip_prefix(bundle).ok()?;
    Some(bundle.with_file_name(LEGACY_MACOS_BUNDLE).join(relative))
}
