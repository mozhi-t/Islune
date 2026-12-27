use sha2::{Digest, Sha256};
use uuid::Uuid;

fn hex_name(value: &str, length: usize) -> bool {
    value.len() == length
        && value
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

fn resource_key(resource_id: &str) -> Option<Uuid> {
    Uuid::parse_str(resource_id)
        .ok()
        .filter(|id| id.to_string() == resource_id)
}

pub(super) fn resource_attachment_path(resource_id: &str, hash: &str, extension: &str) -> String {
    let key = if resource_key(resource_id).is_some() {
        resource_id.to_owned()
    } else {
        hex::encode(Sha256::digest(resource_id))
    };
    format!("resource-{key}/{hash}.{extension}")
}

pub(super) fn content_directory(name: &str) -> bool {
    hex_name(name, 2)
        || name
            .strip_prefix("resource-")
            .or_else(|| name.strip_prefix("note-"))
            .is_some_and(|key| hex_name(key, 64) || resource_key(key).is_some())
}

pub(super) fn content_hash<'a>(directory: &str, file: &'a str) -> Option<&'a str> {
    if hex_name(directory, 2) {
        return (hex_name(file, 64) && file.starts_with(directory)).then_some(file);
    }
    if content_directory(directory) {
        let (hash, extension) = file.split_once('.')?;
        if hex_name(hash, 64) && matches!(extension, "png" | "jpg" | "gif" | "webp" | "pdf" | "bin")
        {
            return Some(hash);
        }
    }
    None
}
