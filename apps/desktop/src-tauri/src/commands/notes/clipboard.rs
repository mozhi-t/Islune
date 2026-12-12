use std::{
    ffi::OsString,
    os::windows::ffi::OsStringExt,
    path::{Component, PathBuf, Prefix},
    ptr::null_mut,
};

use tauri::Url;
use windows_sys::Win32::{
    System::{
        DataExchange::{CloseClipboard, GetClipboardData, OpenClipboard},
        Ole::CF_HDROP,
    },
    UI::Shell::DragQueryFileW,
};

use crate::core::error::{CoreError, CoreResult};

pub(super) fn local_image_path(source: &str) -> CoreResult<PathBuf> {
    let invalid = || {
        CoreError::new(
            "INVALID_FILE",
            "未在系统剪贴板找到该图片文件，请重新复制图片",
        )
    };
    let url = Url::parse(source).map_err(|_| invalid())?;
    if url.scheme() != "file"
        || url.host().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err(invalid());
    }
    let path = url.to_file_path().map_err(|_| invalid())?;
    if !path.is_absolute()
        || !matches!(path.components().next(), Some(Component::Prefix(prefix)) if matches!(prefix.kind(), Prefix::Disk(_)))
        || path.components().any(|part| match part {
            Component::Normal(name) => name.to_string_lossy().contains(':'),
            Component::ParentDir => true,
            _ => false,
        })
    {
        return Err(invalid());
    }

    // The file URL in clipboard HTML is only a hint. Read a path only when the
    // operating system independently includes it in the clipboard file list.
    if unsafe { OpenClipboard(null_mut()) } == 0 {
        return Err(CoreError::new(
            "CLIPBOARD_BUSY",
            "剪贴板正被占用，请重新粘贴",
        ));
    }
    struct ClipboardGuard;
    impl Drop for ClipboardGuard {
        fn drop(&mut self) {
            unsafe { CloseClipboard() };
        }
    }
    let _clipboard = ClipboardGuard;
    let drop_files = unsafe { GetClipboardData(u32::from(CF_HDROP)) };
    if drop_files.is_null() {
        return Err(invalid());
    }
    let count = unsafe { DragQueryFileW(drop_files, u32::MAX, null_mut(), 0) };
    for index in 0..count {
        let length = unsafe { DragQueryFileW(drop_files, index, null_mut(), 0) };
        let mut name = vec![0; length as usize + 1];
        let written = unsafe { DragQueryFileW(drop_files, index, name.as_mut_ptr(), length + 1) };
        if written == length && PathBuf::from(OsString::from_wide(&name[..length as usize])) == path
        {
            return Ok(path);
        }
    }
    Err(invalid())
}
