use sha2::{Digest, Sha256};
use uuid::Uuid;

fn hex_name(value: &str, length: usize) -> bool {
    value.len() == length
        && value
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

fn note_key(note_id: &str) -> Option<Uuid> {
    Uuid::parse_str(note_id)
        .ok()
        .filter(|id| id.to_string() == note_id)
}

pub(super) fn note_attachment_path(note_id: &str, hash: &str, extension: &str) -> String {
    let key = if note_key(note_id).is_some() {
        note_id.to_owned()
    } else {
        hex::encode(Sha256::digest(note_id))
    };
    format!("note-{key}/{hash}.{extension}")
}

pub(super) fn content_directory(name: &str) -> bool {
    hex_name(name, 2)
        || name
            .strip_prefix("note-")
            .is_some_and(|key| hex_name(key, 64) || note_key(key).is_some())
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
