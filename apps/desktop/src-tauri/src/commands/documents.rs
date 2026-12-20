#[cfg(windows)]
mod clipboard;
mod markdown;

use std::{
    collections::HashMap,
    io::Read,
    path::{Component, Path, PathBuf},
};

use cap_std::{ambient_authority, fs::Dir};
use percent_encoding::percent_decode_str;
use serde_json::{Value, json};
use tauri::State;

use crate::{
    core::error::{CoreError, CoreResult},
    state::AppState,
};

const MAX_MARKDOWN_BYTES: u64 = 256 * 1024;
const MAX_IMAGE_BYTES: u64 = 20 * 1024 * 1024;
const MAX_TOTAL_IMAGE_BYTES: u64 = 64 * 1024 * 1024;
const MAX_IMAGE_FILES: usize = 100;

#[tauri::command]
pub async fn markdown_import(
    _activity: crate::storage_maintenance::Activity,
    state: State<'_, AppState>,
    plugin_id: String,
    path: String,
) -> CoreResult<Value> {
    crate::core::plugin::permissions::require(&state.database, &plugin_id, "files.select")?;
    let services = state.services.clone();
    super::blocking(move || {
        let resource_id = uuid::Uuid::new_v4().to_string();
        let mut imported = import_markdown_with(Path::new(&path), |name, bytes| {
            let attachment =
                services.import_resource_attachment_bytes(&plugin_id, &resource_id, name, bytes)?;
            attachment["id"]
                .as_str()
                .map(str::to_owned)
                .ok_or_else(|| CoreError::new("ATTACHMENT_ERROR", "附件保存失败"))
        })?;
        imported["resourceId"] = json!(resource_id);
        Ok(imported)
    })
    .await
}

#[tauri::command]
pub async fn attachment_import_clipboard_image(
    _activity: crate::storage_maintenance::Activity,
    state: State<'_, AppState>,
    plugin_id: String,
    source: String,
    resource_id: String,
) -> CoreResult<Value> {
    crate::core::plugin::permissions::require(&state.database, &plugin_id, "clipboard.image")?;
    #[cfg(windows)]
    {
        let services = state.services.clone();
        super::blocking(move || {
            let path = clipboard::local_image_path(&source)?;
            let file = std::fs::File::open(&path)?;
            let metadata = file.metadata()?;
            if !metadata.is_file() || metadata.len() > MAX_IMAGE_BYTES {
                return Err(CoreError::new(
                    "INVALID_FILE",
                    "请选择不超过 20 MiB 的图片文件",
                ));
            }
            let mut bytes = Vec::new();
            file.take(MAX_IMAGE_BYTES + 1).read_to_end(&mut bytes)?;
            if bytes.len() as u64 > MAX_IMAGE_BYTES || !supported_image(&bytes) {
                return Err(CoreError::new(
                    "INVALID_FILE",
                    "剪贴板中的图片格式或大小不受支持",
                ));
            }
            let name = path.file_name().unwrap_or_default().to_string_lossy();
            services.import_resource_attachment_bytes(&plugin_id, &resource_id, &name, &bytes)
        })
        .await
    }
    #[cfg(not(windows))]
    {
        let _ = (state, source, resource_id);
        Err(CoreError::new("INVALID_FILE", "请复制图片本身后重新粘贴"))
    }
}

struct PreparedImage {
    name: String,
    bytes: Vec<u8>,
}

/// The only ambient filesystem authority granted here is the user-selected
/// Markdown file's parent. All subsequent opens are relative to that open Dir,
/// so swapping a child for a symlink cannot grant access outside the directory.
fn import_markdown_with(
    path: &Path,
    mut import: impl FnMut(&str, &[u8]) -> CoreResult<String>,
) -> CoreResult<Value> {
    if !path.is_absolute()
        || path
            .components()
            .any(|component| matches!(component, Component::ParentDir))
    {
        return Err(CoreError::new(
            "INVALID_PATH",
            "请选择 Markdown 文件的绝对路径",
        ));
    }
    let extension = path
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if !matches!(extension.as_str(), "md" | "markdown" | "txt") {
        return Err(CoreError::new("INVALID_FILE", "仅支持 Markdown 或文本文件"));
    }
    let parent = path
        .parent()
        .ok_or_else(|| CoreError::new("INVALID_PATH", "Markdown 文件目录无效"))?;
    let file_name = path
        .file_name()
        .ok_or_else(|| CoreError::new("INVALID_PATH", "Markdown 文件名无效"))?;
    let directory = Dir::open_ambient_dir(parent, ambient_authority())?;
    let bytes = read_bounded(&directory, Path::new(file_name), MAX_MARKDOWN_BYTES)?;
    let raw = String::from_utf8(bytes)
        .map_err(|_| CoreError::new("INVALID_FILE", "Markdown 文件必须使用 UTF-8 编码"))?;
    let mut content = markdown::normalize_legacy_assets(raw.trim_start_matches('\u{feff}'));
    let images = markdown::images(&content)?;
    let mut prepared: Vec<PreparedImage> = Vec::new();
    let mut unique = HashMap::<PathBuf, usize>::new();
    let mut replacements = Vec::new();
    let mut total = 0u64;
    let mut external_images = 0usize;
    for image in images {
        let destination = image.destination.as_str();
        if is_external(destination) {
            external_images += 1;
            continue;
        }
        if destination.starts_with("islune://attachment/") {
            continue;
        }
        let relative = relative_image_path(destination)?;
        let canonical = directory.canonicalize(&relative).map_err(|error| {
            CoreError::new("INVALID_PATH", format!("无法读取同目录图片：{error}"))
        })?;
        let index = if let Some(index) = unique.get(&canonical) {
            *index
        } else {
            if prepared.len() >= MAX_IMAGE_FILES {
                return Err(CoreError::new(
                    "LIMIT_EXCEEDED",
                    "每次最多导入 100 个不同图片文件",
                ));
            }
            let remaining = MAX_TOTAL_IMAGE_BYTES - total;
            if remaining == 0 {
                return Err(CoreError::new("LIMIT_EXCEEDED", "图片总大小最多 64 MiB"));
            }
            let bytes = read_bounded(&directory, &canonical, MAX_IMAGE_BYTES.min(remaining))?;
            total += bytes.len() as u64;
            if total > MAX_TOTAL_IMAGE_BYTES {
                return Err(CoreError::new("LIMIT_EXCEEDED", "图片总大小最多 64 MiB"));
            }
            if !supported_image(&bytes) {
                return Err(CoreError::new(
                    "INVALID_FILE",
                    "Markdown 图片仅支持 PNG、JPEG、GIF 和 WebP",
                ));
            }
            let name = relative
                .file_name()
                .and_then(|value| value.to_str())
                .unwrap_or("image")
                .to_owned();
            let index = prepared.len();
            prepared.push(PreparedImage { name, bytes });
            unique.insert(canonical, index);
            index
        };
        replacements.push((image, index));
    }
    // Validate and read every source before creating any Core attachments.
    let mut ids = Vec::new();
    for file in prepared {
        let id = import(&file.name, &file.bytes)?;
        if id.is_empty()
            || id.len() > 256
            || !id
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.'))
        {
            return Err(CoreError::new(
                "ATTACHMENT_ERROR",
                "Core 返回的附件 ID 无效",
            ));
        }
        ids.push(id);
    }
    for (image, index) in replacements.into_iter().rev() {
        content.replace_range(image.range.clone(), &image.replacement(&ids[index]));
    }
    let warnings = if external_images > 0 {
        vec![format!(
            "已保留 {external_images} 个外部图片链接，未自动下载。"
        )]
    } else {
        vec![]
    };
    Ok(
        json!({"name":file_name.to_string_lossy(),"content":content,"attachmentIds":ids,"importedImages":ids.len(),"externalImages":external_images,"warnings":warnings}),
    )
}

fn is_external(destination: &str) -> bool {
    let lowered = destination.to_ascii_lowercase();
    lowered.starts_with("https://")
        || lowered.starts_with("http://")
        || destination.starts_with("//")
}

fn relative_image_path(destination: &str) -> CoreResult<PathBuf> {
    let decoded = percent_decode_str(destination)
        .decode_utf8()
        .map_err(|_| CoreError::new("INVALID_PATH", "图片路径不是有效 UTF-8"))?;
    if decoded.is_empty()
        || decoded.len() > 4096
        || decoded
            .chars()
            .any(|character| matches!(character, '\\' | ':') || character.is_control())
    {
        return Err(CoreError::new(
            "INVALID_PATH",
            "图片只能引用当前目录或子目录中的相对路径",
        ));
    }
    let path = Path::new(decoded.as_ref());
    if path.is_absolute()
        || path
            .components()
            .any(|component| !matches!(component, Component::Normal(_) | Component::CurDir))
    {
        return Err(CoreError::new(
            "INVALID_PATH",
            "禁止读取 Markdown 所在目录之外的图片",
        ));
    }
    for component in path.components() {
        if let Component::Normal(name) = component {
            let name = name
                .to_str()
                .ok_or_else(|| CoreError::new("INVALID_PATH", "图片路径编码无效"))?;
            let device = name.split('.').next().unwrap_or("").to_ascii_uppercase();
            if name.ends_with('.')
                || name.ends_with(' ')
                || matches!(device.as_str(), "CON" | "PRN" | "AUX" | "NUL")
                || ((device.starts_with("COM") || device.starts_with("LPT"))
                    && device.len() == 4
                    && matches!(device.as_bytes()[3], b'1'..=b'9'))
            {
                return Err(CoreError::new(
                    "INVALID_PATH",
                    "图片路径包含不安全的设备名称或目录片段",
                ));
            }
        }
    }
    Ok(path.to_path_buf())
}

fn read_bounded(directory: &Dir, relative: &Path, maximum: u64) -> CoreResult<Vec<u8>> {
    let before = directory.metadata(relative).map_err(|error| {
        CoreError::new(
            "INVALID_PATH",
            format!("文件不在所选目录内或无法访问：{error}"),
        )
    })?;
    if !before.is_file() {
        return Err(CoreError::new("INVALID_FILE", "只允许读取普通文件"));
    }
    if before.len() > maximum {
        return Err(CoreError::new(
            "LIMIT_EXCEEDED",
            format!("文件超过 {} KiB 大小限制", maximum / 1024),
        ));
    }
    let mut file = directory.open(relative).map_err(|error| {
        CoreError::new(
            "INVALID_PATH",
            format!("文件不在所选目录内或无法访问：{error}"),
        )
    })?;
    let metadata = file.metadata()?;
    if !metadata.is_file() {
        return Err(CoreError::new("INVALID_FILE", "只允许读取普通文件"));
    }
    if metadata.len() > maximum {
        return Err(CoreError::new(
            "LIMIT_EXCEEDED",
            format!("文件超过 {} KiB 大小限制", maximum / 1024),
        ));
    }
    let mut bytes = Vec::new();
    (&mut file).take(maximum + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > maximum {
        return Err(CoreError::new(
            "LIMIT_EXCEEDED",
            "文件在读取期间超过大小限制",
        ));
    }
    Ok(bytes)
}

fn supported_image(bytes: &[u8]) -> bool {
    bytes.starts_with(b"\x89PNG\r\n\x1a\n")
        || bytes.starts_with(b"\xff\xd8\xff")
        || bytes.starts_with(b"GIF87a")
        || bytes.starts_with(b"GIF89a")
        || (bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP")
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use tempfile::TempDir;

    const PNG: &[u8] = b"\x89PNG\r\n\x1a\nimage bytes";

    #[test]
    fn imports_exported_assets_with_unicode_spaces_and_encoded_paths_once() {
        let temp = TempDir::new().unwrap();
        let folder = temp.path().join("中文 空格.assets");
        fs::create_dir(&folder).unwrap();
        let hash = "a".repeat(64);
        fs::write(folder.join(format!("{hash}.png")), PNG).unwrap();
        let markdown = format!(
            "![第一张](<./中文 空格.assets/{hash}.png> \"图片说明\")\n![第二张](./%E4%B8%AD%E6%96%87%20%E7%A9%BA%E6%A0%BC.assets/{hash}.png)\n![旧导出](./中文 空格.assets/{hash}.png)\n"
        );
        let path = temp.path().join("笔记.md");
        fs::write(&path, markdown).unwrap();
        let mut calls = 0;
        let result = import_markdown_with(&path, |_, bytes| {
            assert_eq!(bytes, PNG);
            calls += 1;
            Ok("attachment-1".into())
        })
        .unwrap();
        assert_eq!(calls, 1);
        assert_eq!(result["importedImages"], 1);
        assert_eq!(
            result["content"]
                .as_str()
                .unwrap()
                .matches("islune://attachment/attachment-1")
                .count(),
            3
        );
        assert!(result["content"].as_str().unwrap().contains("图片说明"));
    }

    #[test]
    fn preserves_external_images_and_code_examples_without_reading_them() {
        let temp = TempDir::new().unwrap();
        let path = temp.path().join("note.md");
        let source = "![remote](https://example.test/p.png)\n\n`![code](../secret.png)`\n\n```md\n![example](file:///secret.png)\n```";
        fs::write(&path, source).unwrap();
        let result =
            import_markdown_with(&path, |_, _| panic!("no local image should be read")).unwrap();
        assert_eq!(result["content"], source);
        assert_eq!(result["externalImages"], 1);
    }

    #[test]
    fn rejects_parent_absolute_file_uri_windows_and_encoded_escape_paths() {
        for source in [
            "../secret.png",
            "%2e%2e/secret.png",
            "/secret.png",
            "C:/secret.png",
            "file:///secret.png",
            "assets/%2e%2e/%2e%2e/secret.png",
            "assets%5csecret.png",
            "%2fsecret.png",
            "x.png:private",
            "NUL.png",
            "COM1",
            "..%20/secret.png",
            "x.png%00",
        ] {
            assert_eq!(
                relative_image_path(source).unwrap_err().code,
                "INVALID_PATH",
                "{source}"
            );
        }
    }

    #[test]
    fn unsafe_or_oversized_input_creates_no_partial_attachments() {
        let temp = TempDir::new().unwrap();
        fs::write(temp.path().join("ok.png"), PNG).unwrap();
        let path = temp.path().join("note.md");
        fs::write(&path, "![ok](ok.png)\n![bad](../secret.png)").unwrap();
        let mut calls = 0;
        assert!(
            import_markdown_with(&path, |_, _| {
                calls += 1;
                Ok("id".into())
            })
            .is_err()
        );
        assert_eq!(calls, 0);
        let large = fs::File::create(temp.path().join("large.png")).unwrap();
        large.set_len(MAX_IMAGE_BYTES + 1).unwrap();
        fs::write(&path, "![big](large.png)").unwrap();
        assert_eq!(
            import_markdown_with(&path, |_, _| panic!("must not import"))
                .unwrap_err()
                .code,
            "LIMIT_EXCEEDED"
        );
        fs::File::create(&path)
            .unwrap()
            .set_len(MAX_MARKDOWN_BYTES + 1)
            .unwrap();
        assert_eq!(
            import_markdown_with(&path, |_, _| panic!(
                "must reject oversized Markdown before importing"
            ))
            .unwrap_err()
            .code,
            "LIMIT_EXCEEDED"
        );
    }

    #[test]
    fn enforces_distinct_file_count_before_creating_attachments() {
        let temp = TempDir::new().unwrap();
        let mut source = String::new();
        for index in 0..=MAX_IMAGE_FILES {
            fs::write(temp.path().join(format!("{index}.png")), PNG).unwrap();
            source.push_str(&format!("![p]({index}.png)\n"));
        }
        let path = temp.path().join("note.md");
        fs::write(&path, source).unwrap();
        assert_eq!(
            import_markdown_with(&path, |_, _| panic!("must not partially import"))
                .unwrap_err()
                .code,
            "LIMIT_EXCEEDED"
        );
    }

    #[cfg(unix)]
    #[test]
    fn directory_capability_rejects_symlinks_pointing_outside_the_markdown_parent() {
        let temp = TempDir::new().unwrap();
        let outside = TempDir::new().unwrap();
        fs::write(outside.path().join("secret.png"), PNG).unwrap();
        std::os::unix::fs::symlink(outside.path(), temp.path().join("linked")).unwrap();
        let path = temp.path().join("note.md");
        fs::write(&path, "![bad](linked/secret.png)").unwrap();
        assert!(
            import_markdown_with(&path, |_, _| panic!("outside file must not be imported"))
                .is_err()
        );
    }

    #[cfg(windows)]
    #[test]
    fn directory_capability_rejects_windows_junction_escape() {
        let temp = TempDir::new().unwrap();
        let outside = TempDir::new().unwrap();
        fs::write(outside.path().join("secret.png"), PNG).unwrap();
        let result = std::process::Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .arg(temp.path().join("linked"))
            .arg(outside.path())
            .output()
            .unwrap();
        assert!(result.status.success(), "junction fixture creation failed");
        let path = temp.path().join("note.md");
        fs::write(&path, "![bad](linked/secret.png)").unwrap();
        assert!(
            import_markdown_with(&path, |_, _| panic!("outside file must not be imported"))
                .is_err()
        );
    }
}
