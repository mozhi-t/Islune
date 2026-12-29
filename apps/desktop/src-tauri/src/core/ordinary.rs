//! Resolve ordinary files and directories one component at a time inside an open capability.
use super::error::{CoreError, CoreResult};
use cap_std::fs::{Dir, Metadata};
use std::path::Path;

pub(super) fn linked(metadata: &Metadata) -> bool {
    if metadata.file_type().is_symlink() {
        return true;
    }
    #[cfg(windows)]
    {
        use cap_std::fs::MetadataExt;
        // Includes directory junctions and other reparse points, not just symlinks.
        metadata.file_attributes() & 0x400 != 0
    }
    #[cfg(not(windows))]
    false
}

pub(super) fn ordinary_dir(
    parent: &Dir,
    name: &Path,
    unsafe_store: fn() -> CoreError,
) -> CoreResult<Dir> {
    let metadata = parent.symlink_metadata(name)?;
    if linked(&metadata) || !metadata.is_dir() {
        return Err(unsafe_store());
    }
    // Resolve only inside the already opened capability. A renamed directory
    // cannot redirect subsequent file operations outside that capability.
    if parent.canonicalize(name)? != name {
        return Err(unsafe_store());
    }
    #[cfg(windows)]
    let directory = {
        use cap_std::fs::{OpenOptions, OpenOptionsExt};
        let mut options = OpenOptions::new();
        // Open the reparse point itself and deny directory rename/replacement
        // while this handle is alive. No Win32 path is reconstructed for deletion.
        options
            .read(true)
            .custom_flags(0x02000000 | 0x00200000)
            .share_mode(1 | 2);
        let file = parent.open_with(name, &options)?;
        if linked(&file.metadata()?) || !file.metadata()?.is_dir() {
            return Err(unsafe_store());
        }
        Dir::from_std_file(file.into_std())
    };
    #[cfg(not(windows))]
    let directory = parent.open_dir(name)?;
    if linked(&directory.dir_metadata()?) {
        return Err(unsafe_store());
    }
    Ok(directory)
}

pub(super) fn ordinary_file(
    parent: &Dir,
    name: &Path,
    unsafe_store: fn() -> CoreError,
) -> CoreResult<cap_std::fs::File> {
    #[cfg(windows)]
    let file = {
        use cap_std::fs::{OpenOptions, OpenOptionsExt};
        let mut options = OpenOptions::new();
        options.read(true).custom_flags(0x00200000).share_mode(1);
        parent.open_with(name, &options)?
    };
    #[cfg(not(windows))]
    let file = parent.open(name)?;
    if linked(&file.metadata()?) || !file.metadata()?.is_file() {
        return Err(unsafe_store());
    }
    Ok(file)
}

pub(super) fn open_data_dir(data_dir: &Path, unsafe_store: fn() -> CoreError) -> CoreResult<Dir> {
    #[cfg(windows)]
    let root = {
        use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
        // Bind the root itself without following a last-component junction,
        // and hold it against rename just like its child directory handles.
        let handle = std::fs::OpenOptions::new()
            .read(true)
            .custom_flags(0x02000000 | 0x00200000)
            .share_mode(1 | 2)
            .open(data_dir)?;
        let data_metadata = handle.metadata()?;
        if data_metadata.file_attributes() & 0x400 != 0 {
            return Err(unsafe_store());
        }
        if !data_metadata.is_dir() {
            return Err(unsafe_store());
        }
        Dir::from_std_file(handle)
    };
    #[cfg(not(windows))]
    let root = {
        let data_metadata = std::fs::symlink_metadata(data_dir)?;
        if !data_metadata.is_dir() || data_metadata.file_type().is_symlink() {
            return Err(unsafe_store());
        }
        Dir::open_ambient_dir(data_dir, cap_std::ambient_authority())?
    };
    Ok(root)
}
