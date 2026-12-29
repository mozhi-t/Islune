use crate::core::{
    error::{CoreError, CoreResult},
    ordinary::{self, linked},
    plugin::manifest::{safe_relative_path, valid_id},
};
use cap_std::fs::{Dir, File, Metadata, OpenOptions};
use std::{
    io::{ErrorKind, Write},
    path::Path,
};
use uuid::Uuid;

pub(crate) const MAX_SIZE: u64 = 64 * 1024 * 1024 * 1024;
pub(crate) const MAX_ENTRIES: usize = 100_000;

pub(super) fn unsafe_path() -> CoreError {
    CoreError::new(
        "INVALID_PLUGIN_DATA_PATH",
        "插件数据路径无效，不能使用链接、别名或特殊文件",
    )
}

pub(crate) fn validate(path: &str) -> CoreResult<()> {
    safe_relative_path(path).map_err(|_| unsafe_path())?;
    for part in path.split('/') {
        let stem = part
            .split('.')
            .next()
            .unwrap_or_default()
            .trim_end()
            .to_ascii_uppercase();
        if matches!(
            stem.as_str(),
            "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
        ) || stem
            .strip_prefix("COM")
            .or_else(|| stem.strip_prefix("LPT"))
            .is_some_and(|n| {
                matches!(
                    n,
                    "0" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
                )
            })
        {
            return Err(unsafe_path());
        }
    }
    Ok(())
}

pub(crate) fn validate_id(id: &str) -> CoreResult<()> {
    if !valid_id(id) || id.starts_with("app.islune.") {
        return Err(unsafe_path());
    }
    validate(id)
}

fn metadata(dir: &Dir, name: &str) -> CoreResult<Option<Metadata>> {
    let meta = match dir.symlink_metadata(name) {
        Ok(meta) => meta,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e.into()),
    };
    if linked(&meta)
        || (!meta.is_file() && !meta.is_dir())
        || dir.canonicalize(name)? != Path::new(name)
    {
        return Err(unsafe_path());
    }
    Ok(Some(meta))
}

fn child(dir: &Dir, name: &str, create: bool) -> CoreResult<Option<Dir>> {
    let existing = metadata(dir, name)?;
    // Descendants of a directory replaced by a regular file no longer exist.
    if !create && existing.as_ref().is_some_and(|meta| meta.is_file()) {
        return Ok(None);
    }
    if existing.is_none() {
        if !create {
            return Ok(None);
        }
        match dir.create_dir(name) {
            Err(e) if e.kind() != ErrorKind::AlreadyExists => return Err(e.into()),
            _ => {}
        }
    }
    ordinary::ordinary_dir(dir, Path::new(name), unsafe_path).map(Some)
}

pub(crate) fn root(data: &Path) -> CoreResult<Dir> {
    let dir = ordinary::open_data_dir(data, unsafe_path)?;
    child(&dir, "plugin-data", true)?.ok_or_else(unsafe_path)
}

pub(super) fn clean_staging(data: &Path) -> CoreResult<()> {
    let Some(dir) = child(&root(data)?, ".staging", false)? else {
        return Ok(());
    };
    for entry in dir.entries()? {
        let name = entry?.file_name();
        if let Some(name) = name.to_str()
            && Uuid::parse_str(name).is_ok_and(|id| id.to_string() == name)
            && metadata(&dir, name)?.is_some_and(|meta| meta.is_file())
        {
            dir.remove_file(name)?;
        }
    }
    Ok(())
}

pub(crate) fn folder(data: &Path, id: &str, create: bool) -> CoreResult<Option<Dir>> {
    validate_id(id)?;
    child(&root(data)?, id, create)
}

pub(crate) fn directory(dir: &Dir, path: &str, create: bool) -> CoreResult<Option<Dir>> {
    let mut current = dir.try_clone()?;
    if !path.is_empty() {
        validate(path)?;
        for name in path.split('/') {
            let Some(next) = child(&current, name, create)? else {
                return Ok(None);
            };
            current = next;
        }
    }
    Ok(Some(current))
}

fn parent<'a>(dir: &Dir, path: &'a str, create: bool) -> CoreResult<Option<(Dir, &'a str)>> {
    validate(path)?;
    let (sub, name) = path.rsplit_once('/').unwrap_or(("", path));
    Ok(directory(dir, sub, create)?.map(|p| (p, name)))
}

#[cfg(windows)]
fn windows_info(
    file: &File,
) -> CoreResult<windows_sys::Win32::Storage::FileSystem::BY_HANDLE_FILE_INFORMATION> {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::{
        BY_HANDLE_FILE_INFORMATION, GetFileInformationByHandle,
    };
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    // SAFETY: file owns this handle for the entire call, and info is writable.
    if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0 {
        return Err(std::io::Error::last_os_error().into());
    }
    Ok(info)
}

fn single_link(file: &File) -> CoreResult<bool> {
    #[cfg(windows)]
    {
        Ok(windows_info(file)?.nNumberOfLinks == 1)
    }
    #[cfg(unix)]
    {
        use cap_std::fs::MetadataExt;
        Ok(file.metadata()?.nlink() == 1)
    }
}

// Only a local optimization. A different remote revision always triggers a
// fresh content comparison before it can replace a materialized file.
pub(crate) fn stamp(item: Option<&Entry>) -> CoreResult<Option<String>> {
    let file = match item {
        None => return Ok(None),
        Some(Entry::Directory) => return Ok(Some("directory".to_string())),
        Some(Entry::File(file)) => file,
    };
    #[cfg(windows)]
    {
        use std::os::windows::io::AsRawHandle;
        use windows_sys::Win32::Storage::FileSystem::{
            FILE_BASIC_INFO, FileBasicInfo, GetFileInformationByHandleEx,
        };
        let info = windows_info(file)?;
        let mut times = FILE_BASIC_INFO::default();
        // SAFETY: the handle stays open, the class matches the output
        // structure, and the supplied buffer is exactly its size.
        if unsafe {
            GetFileInformationByHandleEx(
                file.as_raw_handle(),
                FileBasicInfo,
                (&raw mut times).cast(),
                size_of::<FILE_BASIC_INFO>() as u32,
            )
        } == 0
        {
            return Err(std::io::Error::last_os_error().into());
        }
        Ok(Some(format!(
            "{}:{}:{}:{}:{}:{}:{}:{}",
            info.dwVolumeSerialNumber,
            info.nFileIndexHigh,
            info.nFileIndexLow,
            info.nFileSizeHigh,
            info.nFileSizeLow,
            times.CreationTime,
            times.LastWriteTime,
            times.ChangeTime
        )))
    }
    #[cfg(unix)]
    {
        use cap_std::fs::MetadataExt;
        let meta = file.metadata()?;
        Ok(Some(format!(
            "{}:{}:{}:{}:{}:{}:{}",
            meta.dev(),
            meta.ino(),
            meta.len(),
            meta.mtime(),
            meta.mtime_nsec(),
            meta.ctime(),
            meta.ctime_nsec()
        )))
    }
}

fn open_regular(dir: &Dir, name: &str) -> CoreResult<File> {
    let file = ordinary::ordinary_file(dir, Path::new(name), unsafe_path)?;
    if !single_link(&file)? {
        return Err(unsafe_path());
    }
    Ok(file)
}

pub(crate) enum Entry {
    Directory,
    File(File),
}

pub(crate) fn open(dir: &Dir, path: &str) -> CoreResult<Option<Entry>> {
    let Some((parent, name)) = parent(dir, path, false)? else {
        return Ok(None);
    };
    let Some(meta) = metadata(&parent, name)? else {
        return Ok(None);
    };
    if meta.is_dir() {
        return Ok(Some(Entry::Directory));
    }
    Ok(Some(Entry::File(open_regular(&parent, name)?)))
}

pub(crate) fn remove(dir: &Dir, path: &str) -> CoreResult<()> {
    let (parent, name) = parent(dir, path, false)?.ok_or_else(super::missing)?;
    let meta = metadata(&parent, name)?.ok_or_else(super::missing)?;
    if meta.is_dir() {
        parent.remove_dir(name)?;
    } else {
        drop(open_regular(&parent, name)?);
        parent.remove_file(name)?;
    }
    Ok(())
}

// The caller has verified the unchanged local file against the last sync.
// Keep it available for rollback until the replacement directory exists.
pub(crate) fn replace_file_with_directory(data: &Path, dir: &Dir, path: &str) -> CoreResult<()> {
    let (parent, name) = parent(dir, path, false)?.ok_or_else(super::missing)?;
    drop(open_regular(&parent, name)?);
    let staging = child(&root(data)?, ".staging", true)?.ok_or_else(unsafe_path)?;
    let temporary = Uuid::new_v4().to_string();
    parent.rename(name, &staging, &temporary)?;
    if let Err(error) = parent.create_dir(name) {
        if metadata(&parent, name)?.is_none() {
            staging.rename(&temporary, &parent, name)?;
        }
        return Err(error.into());
    }
    staging.remove_file(&temporary)?;
    Ok(())
}

pub(crate) fn entries(dir: &Dir, prefix: &str) -> CoreResult<Vec<super::Listing>> {
    let mut entries = Vec::new();
    for entry in dir.entries()? {
        if entries.len() >= MAX_ENTRIES {
            return Err(super::limit());
        }
        let name = entry?
            .file_name()
            .into_string()
            .map_err(|_| unsafe_path())?;
        let path = if prefix.is_empty() {
            name.clone()
        } else {
            format!("{prefix}/{name}")
        };
        validate(&path)?;
        let meta = metadata(dir, &name)?.ok_or_else(super::missing)?;
        if meta.is_file() {
            drop(open_regular(dir, &name)?);
        }
        entries.push(super::Listing {
            path,
            directory: meta.is_dir(),
            size: if meta.is_dir() { 0 } else { meta.len() },
        });
    }
    entries.sort_unstable_by(|a, b| a.path.cmp(&b.path));
    Ok(entries)
}

// Stage outside every plugin's capability. A partial upload is never visible
// to the plugin, the directory scanner, or a different plugin.
pub(crate) struct Staged {
    parent: Dir,
    name: String,
    file: Option<File>,
    pub(crate) size: u64,
}

impl Staged {
    pub(crate) fn new(data: &Path) -> CoreResult<Self> {
        let parent = child(&root(data)?, ".staging", true)?.ok_or_else(unsafe_path)?;
        let name = Uuid::new_v4().to_string();
        let file = parent.open_with(&name, OpenOptions::new().write(true).create_new(true))?;
        Ok(Self {
            parent,
            name,
            file: Some(file),
            size: 0,
        })
    }

    pub(crate) fn append(&mut self, bytes: &[u8]) -> CoreResult<()> {
        let size = self.size + bytes.len() as u64;
        if size > MAX_SIZE {
            return Err(super::limit());
        }
        self.file
            .as_mut()
            .ok_or_else(unsafe_path)?
            .write_all(bytes)?;
        self.size = size;
        Ok(())
    }

    pub(crate) fn publish(mut self, dir: &Dir, path: &str) -> CoreResult<()> {
        let (target, name) = parent(dir, path, true)?.ok_or_else(unsafe_path)?;
        if metadata(&target, name)?.is_some() {
            drop(open_regular(&target, name)?);
        }
        let file = self.file.take().ok_or_else(unsafe_path)?;
        file.sync_all()?;
        drop(file);
        self.parent.rename(&self.name, &target, name)?;
        Ok(())
    }
}

impl Drop for Staged {
    fn drop(&mut self) {
        drop(self.file.take());
        let _ = self.parent.remove_file(&self.name);
    }
}
