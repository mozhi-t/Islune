use std::{
    ffi::OsString,
    fs,
    io::{self, Write},
    path::{Path, PathBuf},
};

use tauri::{
    Context, Manager, Runtime, plugin::TauriPlugin, utils::config::AppDirectoriesOverride,
};

use crate::core::{
    database::cipher,
    error::{CoreError, CoreResult},
};

// Shared by desktop preferences, vault boot and Sync Core.
pub(crate) fn write_json_atomic(path: &Path, value: &impl serde::Serialize) -> CoreResult<()> {
    let parent = path
        .parent()
        .ok_or_else(|| CoreError::new("INVALID_PATH", "路径不正确"))?;
    fs::create_dir_all(parent)?;
    let mut file = tempfile::NamedTempFile::new_in(parent)?;
    file.write_all(&serde_json::to_vec_pretty(value)?)?;
    file.as_file().sync_all()?;
    cipher::replace(file, path)
}

fn debug_override(candidate: Option<OsString>, debug: bool) -> Option<PathBuf> {
    candidate
        .map(PathBuf::from)
        .filter(|path| debug && path.is_absolute())
}

fn project_root() -> &'static Path {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .ancestors()
        .nth(3)
        .expect("desktop crate must be below the project root")
}

#[cfg(not(target_os = "android"))]
pub(super) fn configure<R: Runtime>(context: &mut Context<R>) -> io::Result<()> {
    if let Some(data_dir) = debug_root() {
        override_root(context, data_dir);
        return Ok(());
    }
    let program = crate::installed_storage::program_identity()?;
    if let Some(install) = crate::installed_storage::install_directory(&program)
        && let Some(data_dir) = crate::installed_storage::data_location(install)?
    {
        override_root(context, data_dir);
        return Ok(());
    }
    #[cfg(not(windows))]
    if !std::env::current_exe()?.with_file_name("data").is_dir() {
        // A distribution may be mounted read-only or installed in a system-owned directory.
        context.config_mut().app.app_directories_override = None;
    }
    Ok(())
}

pub(super) fn debug_root() -> Option<PathBuf> {
    cfg!(debug_assertions).then(|| {
        debug_override(std::env::var_os("ISLUNE_DATA_DIR"), true)
            .unwrap_or_else(|| project_root().join("data"))
    })
}

pub(super) fn override_root<R: Runtime>(context: &mut Context<R>, data_dir: PathBuf) {
    context.config_mut().app.app_directories_override =
        Some(AppDirectoriesOverride::Root(data_dir));
}

pub(super) fn plugin<R: Runtime>() -> TauriPlugin<R> {
    // Prepare the directory before the window-state plugin and WebView2 open it.
    tauri::plugin::Builder::new("islune-storage")
        .setup(|app, _| {
            let data_dir = app.path().app_data_dir()?;
            fs::create_dir_all(data_dir)?;
            Ok(())
        })
        .build()
}

pub(super) fn metadata(path: &Path) -> io::Result<Option<fs::Metadata>> {
    let metadata = match fs::symlink_metadata(path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error),
    };
    if is_link(&metadata) {
        return Err(io::Error::other("数据目录包含链接或重解析点"));
    }
    Ok(Some(metadata))
}

pub(crate) fn is_link(metadata: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
        if metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return true;
        }
    }
    metadata.file_type().is_symlink()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn override_requires_an_absolute_debug_path() {
        let absolute = std::env::temp_dir().join("islune-storage-test");
        assert_eq!(
            debug_override(Some(absolute.clone().into_os_string()), true),
            Some(absolute.clone())
        );
        assert!(debug_override(Some(absolute.into_os_string()), false).is_none());
        assert!(debug_override(Some("relative-data".into()), true).is_none());
    }
}
