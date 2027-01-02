use crate::core::error::{CoreError, CoreResult};
use serde_json::{Value, json};
use std::{
    fs, io,
    path::{Path, PathBuf},
};

pub(crate) fn clear(data: &Path) -> CoreResult<Value> {
    let Some(cache) = directory(data)? else {
        return Ok(json!({"removed":0}));
    };
    let mut removed = 0;
    for item in std::fs::read_dir(&cache)? {
        let path = item?.path();
        let metadata = std::fs::symlink_metadata(&path)?;
        if metadata.file_type().is_symlink() {
            continue;
        }
        let checked = path.canonicalize()?;
        if !checked.starts_with(&cache) || checked == cache {
            continue;
        }
        if metadata.is_dir() {
            std::fs::remove_dir_all(&checked)?
        } else {
            std::fs::remove_file(&checked)?
        }
        removed += 1;
    }
    Ok(json!({"removed":removed}))
}

pub(super) fn directory(data: &Path) -> CoreResult<Option<PathBuf>> {
    let base = data.canonicalize()?;
    let cache = base.join("cache");
    let metadata = match fs::symlink_metadata(&cache) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error.into()),
    };
    if metadata.file_type().is_symlink() || !metadata.is_dir() {
        return Err(CoreError::new("INVALID_PATH", "缓存目录无效"));
    }
    let cache = cache.canonicalize()?;
    if !cache.starts_with(&base) || cache == base {
        return Err(CoreError::new("INVALID_PATH", "缓存位置无效"));
    }
    Ok(Some(cache))
}
