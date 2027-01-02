use std::ops::Range;

use pulldown_cmark::{Event, Parser, Tag, TagEnd};

use crate::core::error::{CoreError, CoreResult};

const MAX_IMAGE_REFERENCES: usize = 500;

pub(super) fn supported_image(bytes: &[u8]) -> bool {
    bytes.starts_with(b"\x89PNG\r\n\x1a\n")
        || bytes.starts_with(b"\xff\xd8\xff")
        || bytes.starts_with(b"GIF87a")
        || bytes.starts_with(b"GIF89a")
        || (bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP")
}

#[derive(Debug)]
pub(super) struct ImageReference {
    pub range: Range<usize>,
    pub destination: String,
    pub alt: String,
    pub title: String,
}

impl ImageReference {
    pub fn replacement(&self, id: &str) -> String {
        self.with_destination(&format!("islune://attachment/{id}"))
    }

    pub fn with_destination(&self, destination: &str) -> String {
        let alt = escape(&self.alt, false);
        let title = if self.title.is_empty() {
            String::new()
        } else {
            format!(" \"{}\"", escape(&self.title, true))
        };
        format!("![{alt}]({destination}{title})")
    }
}

fn escape(value: &str, quoted: bool) -> String {
    let mut result = String::new();
    for character in value.chars() {
        if character.is_control() {
            result.push(' ');
            continue;
        }
        if character == '\\'
            || (!quoted && matches!(character, '[' | ']'))
            || (quoted && character == '"')
        {
            result.push('\\');
        }
        result.push(character);
    }
    result
}

/// Images are identified by the CommonMark parser, not by matching image-looking
/// text. Fenced/indented code, inline code and raw HTML are never imported.
pub(super) fn images(source: &str) -> CoreResult<Vec<ImageReference>> {
    let mut result = Vec::new();
    let mut current: Option<ImageReference> = None;
    let mut depth = 0usize;
    let mut destination_bytes = 0usize;
    for (event, range) in Parser::new(source).into_offset_iter() {
        match event {
            Event::Start(Tag::Image {
                dest_url, title, ..
            }) => {
                if current.is_none() {
                    // One reference definition can be expanded hundreds of times.
                    destination_bytes = destination_bytes.saturating_add(dest_url.len());
                    if destination_bytes > 32 * 1024 * 1024 {
                        return Err(CoreError::new(
                            "LIMIT_EXCEEDED",
                            "图片引用总长度超过 32 MiB",
                        ));
                    }
                    current = Some(ImageReference {
                        range,
                        destination: dest_url.into_string(),
                        alt: String::new(),
                        title: title.into_string(),
                    });
                }
                depth += 1;
            }
            Event::End(TagEnd::Image) => {
                depth = depth.saturating_sub(1);
                if depth == 0
                    && let Some(image) = current.take()
                {
                    result.push(image);
                    if result.len() > MAX_IMAGE_REFERENCES {
                        return Err(CoreError::new(
                            "LIMIT_EXCEEDED",
                            "Markdown 最多包含 500 个图片引用",
                        ));
                    }
                }
            }
            Event::Text(text) | Event::Code(text) => {
                if let Some(image) = current.as_mut() {
                    image.alt.push_str(&text);
                }
            }
            Event::SoftBreak | Event::HardBreak => {
                if let Some(image) = current.as_mut() {
                    image.alt.push(' ');
                }
            }
            _ => {}
        }
    }
    Ok(result)
}

/// Old Islune exports did not URL-encode spaces in `<title>.assets/hash.ext`.
/// Repair only that narrow exported shape, outside all parser-identified code,
/// HTML and already valid images. General malformed Markdown is left untouched.
pub(super) fn normalize_legacy_assets(source: &str) -> String {
    let protected: Vec<_> = Parser::new(source)
        .into_offset_iter()
        .filter_map(|(event, range)| match event {
            Event::Start(Tag::CodeBlock(_) | Tag::Image { .. })
            | Event::Code(_)
            | Event::Html(_)
            | Event::InlineHtml(_) => Some(range),
            _ => None,
        })
        .collect();
    let mut replacements = Vec::new();
    for (start, _) in source.match_indices("![") {
        if protected.iter().any(|range| range.contains(&start)) {
            continue;
        }
        if source[..start]
            .bytes()
            .rev()
            .take_while(|byte| *byte == b'\\')
            .count()
            % 2
            == 1
        {
            continue;
        }
        let Some(alt_end) = closing(source, start + 2, b'[', b']') else {
            continue;
        };
        if source.as_bytes().get(alt_end + 1) != Some(&b'(') {
            continue;
        }
        let body_start = alt_end + 2;
        let Some(end) = closing(source, body_start, b'(', b')') else {
            continue;
        };
        let body = &source[body_start..end];
        let Some(marker) = body.rfind(".assets/") else {
            continue;
        };
        let hash_start = marker + ".assets/".len();
        let Some(hash) = body.get(hash_start..hash_start + 64) else {
            continue;
        };
        if !hash.bytes().all(|byte| byte.is_ascii_hexdigit())
            || body.as_bytes().get(hash_start + 64) != Some(&b'.')
        {
            continue;
        }
        let extension_start = hash_start + 65;
        let extension_len = body[extension_start..]
            .bytes()
            .take_while(u8::is_ascii_alphanumeric)
            .count();
        let destination_end = extension_start + extension_len;
        if !matches!(
            body.get(extension_start..destination_end),
            Some("png" | "jpg" | "jpeg" | "gif" | "webp" | "bin")
        ) {
            continue;
        }
        let destination = body[..destination_end].trim();
        let tail = &body[destination_end..];
        if !destination.starts_with("./")
            || !destination.chars().any(char::is_whitespace)
            || destination
                .chars()
                .any(|character| matches!(character, '<' | '>' | '\n' | '\r'))
        {
            continue;
        }
        if !tail.trim().is_empty()
            && !tail.trim().starts_with('"')
            && !tail.trim().starts_with('\'')
        {
            continue;
        }
        replacements.push((
            body_start..body_start + destination_end,
            format!("<{destination}>"),
        ));
    }
    replacements.sort_by_key(|(range, _)| range.start);
    let mut previous_end = 0;
    replacements.retain(|(range, _)| {
        if range.start < previous_end {
            return false;
        }
        previous_end = range.end;
        true
    });
    let mut result = source.to_owned();
    for (range, replacement) in replacements.into_iter().rev() {
        result.replace_range(range, &replacement);
    }
    result
}

fn closing(source: &str, start: usize, open: u8, close: u8) -> Option<usize> {
    let bytes = source.as_bytes();
    let mut depth = 1usize;
    let mut escaped = false;
    for (index, byte) in bytes.iter().enumerate().skip(start) {
        if escaped {
            escaped = false;
            continue;
        }
        if *byte == b'\\' {
            escaped = true;
            continue;
        }
        if *byte == open {
            depth += 1;
        }
        if *byte == close {
            depth -= 1;
            if depth == 0 {
                return Some(index);
            }
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_inline_angle_percent_encoded_and_reference_images() {
        let source = "![中文](<./笔记.assets/图片 一.png> \"说明\")\n![encoded](./笔记.assets/图片%20二.png)\n![ref][picture]\n\n[picture]: ./图片.png\n";
        let parsed = images(source).unwrap();
        assert_eq!(parsed.len(), 3);
        assert_eq!(parsed[0].destination, "./笔记.assets/图片 一.png");
        assert_eq!(parsed[0].title, "说明");
        assert_eq!(parsed[1].destination, "./笔记.assets/图片%20二.png");
        assert_eq!(&source[parsed[2].range.clone()], "![ref][picture]");
    }

    #[test]
    fn does_not_import_image_examples_in_any_code_form_or_html() {
        let source = "`![inline](secret.png)`\n\n```md\n![fenced](secret.png)\n```\n\n    ![indented](secret.png)\n\n<img src=\"secret.png\">\n\n![real](safe.png)";
        let parsed = images(source).unwrap();
        assert_eq!(parsed.len(), 1);
        assert_eq!(parsed[0].destination, "safe.png");
    }

    #[test]
    fn repairs_legacy_exported_spaces_but_leaves_code_and_other_text_exact() {
        let hash = "a".repeat(64);
        let old = format!("![图片](./中文 空格.assets/{hash}.png)");
        let source = format!("{old}\n\n```md\n{old}\n```\n\n`{old}`");
        let normalized = normalize_legacy_assets(&source);
        assert!(normalized.starts_with(&format!("![图片](<./中文 空格.assets/{hash}.png>)")));
        assert!(normalized.ends_with(&format!("`{old}`")));
        assert!(normalized.contains(&format!("```md\n{old}\n```")));
        assert_eq!(images(&normalized).unwrap().len(), 1);
        assert_eq!(
            normalize_legacy_assets("![text](./unrelated folder/picture.png)"),
            "![text](./unrelated folder/picture.png)"
        );
    }
}
