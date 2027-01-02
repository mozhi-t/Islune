//! A single Android document grant does not cover sibling image files.
//! Store referenced pictures inline when exporting and unpack them on import.

use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use std::collections::HashMap;

use crate::core::error::{CoreError, CoreResult};

#[path = "../../../../desktop/src-tauri/src/commands/documents/markdown.rs"]
mod markdown;

pub(super) const FILE_LIMIT: usize = 32 * 1024 * 1024;
const TEXT_LIMIT: usize = 256 * 1024;
const IMAGE_LIMIT: usize = 20 * 1024 * 1024;
const MAX_IMAGES: usize = 100;
const ATTACHMENT: &str = "islune://attachment/";

fn document_too_large() -> CoreError {
    CoreError::new("LIMIT_EXCEEDED", "含图片的文档超过 32 MiB")
}

fn invalid_image() -> CoreError {
    CoreError::new("INVALID_FILE", "内嵌图片仅支持 PNG、JPEG、GIF 和 WebP")
}

fn image_data(url: &str) -> CoreResult<(&str, &str)> {
    let (mime, encoded) = url
        .strip_prefix("data:image/")
        .and_then(|rest| rest.split_once(";base64,"))
        .ok_or_else(invalid_image)?;
    if !matches!(mime, "png" | "jpeg" | "gif" | "webp") {
        return Err(invalid_image());
    }
    if encoded.len() > IMAGE_LIMIT.div_ceil(3) * 4 {
        return Err(CoreError::new("LIMIT_EXCEEDED", "单张图片超过 20 MiB"));
    }
    Ok((mime, encoded))
}

pub(super) fn export(
    source: &str,
    ids: &[String],
    mut read: impl FnMut(&str) -> CoreResult<String>,
) -> CoreResult<String> {
    if ids.len() > MAX_IMAGES || source.len() > TEXT_LIMIT {
        return Err(CoreError::new("LIMIT_EXCEEDED", "文档导出内容过大"));
    }
    let mut output = String::with_capacity(source.len());
    let mut cursor = 0;
    let mut urls = HashMap::new();
    for image in markdown::images(source)? {
        let Some(id) = image.destination.strip_prefix(ATTACHMENT) else {
            continue;
        };
        if !ids.iter().any(|allowed| allowed == id) {
            continue;
        }
        // Only rewrite an actual image node. Literal URLs, code samples and
        // similarly prefixed attachment IDs must stay byte-for-byte intact.
        let url = match urls.entry(id.to_owned()) {
            std::collections::hash_map::Entry::Occupied(entry) => entry.into_mut(),
            std::collections::hash_map::Entry::Vacant(entry) => {
                let url = read(id)?;
                image_data(&url)?;
                entry.insert(url)
            }
        };
        output.push_str(&source[cursor..image.range.start]);
        if output.len() + url.len() > FILE_LIMIT {
            return Err(document_too_large());
        }
        output.push_str(&image.with_destination(url));
        cursor = image.range.end;
    }
    output.push_str(&source[cursor..]);
    if output.len() > FILE_LIMIT {
        return Err(document_too_large());
    }
    Ok(output)
}

pub(super) fn import(
    name: &str,
    source: &str,
    resource: &str,
    mut store: impl FnMut(&str, &[u8]) -> CoreResult<String>,
) -> CoreResult<Value> {
    if source.len() > FILE_LIMIT {
        return Err(document_too_large());
    }
    let content = markdown::normalize_legacy_assets(source.trim_start_matches('\u{feff}'));
    let mut external = 0;
    let mut relative = 0;
    let mut files = Vec::new();
    let mut indices = HashMap::new();
    let mut replacements = Vec::new();
    let mut text_bytes = content.len();
    for mut image in markdown::images(&content)? {
        let href = image.destination.as_str();
        if href.starts_with("data:") {
            let index = if let Some(index) = indices.get(href) {
                *index
            } else {
                if files.len() >= MAX_IMAGES {
                    return Err(CoreError::new("LIMIT_EXCEEDED", "最多导入 100 张不同图片"));
                }
                let (mime, encoded) = image_data(href)?;
                let bytes = STANDARD.decode(encoded).map_err(|_| invalid_image())?;
                if bytes.len() > IMAGE_LIMIT {
                    return Err(CoreError::new("LIMIT_EXCEEDED", "单张图片超过 20 MiB"));
                }
                if !markdown::supported_image(&bytes) {
                    return Err(invalid_image());
                }
                let index = files.len();
                files.push((format!("image-{}.{mime}", index + 1), bytes));
                indices.insert(std::mem::take(&mut image.destination), index);
                index
            };
            // Core attachment IDs are UUIDs. Validate the final text budget
            // and *all* pictures before publishing the first attachment.
            text_bytes = text_bytes - image.range.len()
                + image.replacement(&uuid::Uuid::nil().to_string()).len();
            image.destination = String::new();
            replacements.push((image, index));
        } else if href.starts_with("https://") || href.starts_with("http://") {
            external += 1;
        } else if !href.starts_with(ATTACHMENT) {
            relative += 1;
        }
    }
    if text_bytes > TEXT_LIMIT {
        return Err(CoreError::new(
            "LIMIT_EXCEEDED",
            "Markdown 正文超过 256 KiB",
        ));
    }
    drop(indices);
    let mut ids = Vec::with_capacity(files.len());
    for (file, bytes) in files {
        ids.push(store(&file, &bytes)?);
    }
    let mut body = String::with_capacity(text_bytes);
    let mut cursor = 0;
    for (image, index) in replacements {
        body.push_str(&content[cursor..image.range.start]);
        body.push_str(&image.replacement(&ids[index]));
        cursor = image.range.end;
    }
    body.push_str(&content[cursor..]);
    let mut warnings = Vec::new();
    if external > 0 {
        warnings.push(format!("已保留 {external} 个外部图片链接，未自动下载。"));
    }
    if relative > 0 {
        warnings.push(format!(
            "已保留 {relative} 个本地图片引用，请单独添加对应图片。"
        ));
    }
    Ok(json!({
        "name": name,
        "content": body,
        "resourceId": resource,
        "attachmentIds": ids,
        "importedImages": ids.len(),
        "externalImages": external,
        "warnings": warnings,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    const PNG: &[u8] = b"\x89PNG\r\n\x1a\npicture";
    const ID: &str = "9d5549c6-26fc-4083-94e4-c55493d76a3b";

    fn picture() -> String {
        format!("data:image/png;base64,{}", STANDARD.encode(PNG))
    }

    #[test]
    fn repeated_pictures_round_trip_without_changing_code_links_or_other_ids() {
        let source = r#"# 笔记
![首图](islune://attachment/abc "图注")
![复用](islune://attachment/abc)
![其他](islune://attachment/abcd)
[链接](islune://attachment/abc)
`![行内代码](islune://attachment/abc)`
```md
![示例](islune://attachment/abc)
```
"#;
        let mut reads = 0;
        let exported = export(source, &["abc".into()], |id| {
            assert_eq!(id, "abc");
            reads += 1;
            Ok(picture())
        })
        .unwrap();
        assert_eq!(reads, 1);
        assert_eq!(
            exported,
            source.replacen("islune://attachment/abc", &picture(), 2)
        );
        let mut writes = 0;
        let result = import("笔记.md", &exported, "note", |name, data| {
            assert_eq!(name, "image-1.png");
            assert_eq!(data, PNG);
            writes += 1;
            Ok(ID.to_string())
        })
        .unwrap();
        assert_eq!(writes, 1);
        assert_eq!(result["attachmentIds"], json!([ID]));
        assert_eq!(
            result["content"],
            source.replacen("islune://attachment/abc", &format!("{ATTACHMENT}{ID}"), 2)
        );
    }

    #[test]
    fn relative_and_web_images_keep_their_original_targets_with_separate_warnings() {
        let source = "![本地](a.png)\n![网页](https://example.org/a.png)\n中文";
        let imported = import("note.md", &format!("\u{feff}{source}"), "note", |_, _| {
            panic!("single-file import cannot read a sibling file or fetch a URL")
        })
        .unwrap();
        assert_eq!(imported["content"], source);
        assert_eq!(imported["warnings"].as_array().unwrap().len(), 2);
        assert_eq!(imported["externalImages"], 1);
        assert_eq!(imported["importedImages"], 0);
    }

    #[test]
    fn invalid_pictures_and_oversized_bodies_fail_before_any_attachment_is_written() {
        for (extra, code) in [
            (
                "![坏图](data:image/png;base64,YWJj)".to_owned(),
                "INVALID_FILE",
            ),
            (
                "![坏图](data:image/png;base64,??)".to_owned(),
                "INVALID_FILE",
            ),
            (
                "![坏图](data:image/svg+xml;base64,YWJj)".to_owned(),
                "INVALID_FILE",
            ),
            ("x".repeat(TEXT_LIMIT), "LIMIT_EXCEEDED"),
        ] {
            let source = format!("![有效图片]({})\n\n{extra}", picture());
            let error = import("note.md", &source, "note", |_, _| {
                panic!("validate every picture and the body before publishing")
            })
            .unwrap_err();
            assert_eq!(error.code, code);
        }
    }
}
