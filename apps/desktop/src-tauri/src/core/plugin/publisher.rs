use super::manifest::invalid;
use crate::core::error::{CoreError, CoreResult};
use base64::{Engine, engine::general_purpose::STANDARD};
use ed25519_dalek::{Signature, VerifyingKey};

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Distribution {
    pub key_id: String,
    pub public_key: String,
    pub prefix: String,
    pub repo: String,
    pub directory: String,
    pub catalog: String,
}

// Application policy is pinned at build time. No installed package can change its trust root.
pub static SOURCE: std::sync::LazyLock<Distribution> = std::sync::LazyLock::new(|| {
    serde_json::from_str(include_str!("../../../plugin-distribution.json"))
        .expect("publisher configuration")
});
pub fn reserved(id: &str) -> bool {
    id.starts_with(&SOURCE.prefix)
}
// Distribution policy authenticates the publisher, never individual products.
pub fn owns(id: &str) -> bool {
    id.len() <= 128
        && id.strip_prefix(&SOURCE.prefix).is_some_and(|slug| {
            slug.starts_with(|ch: char| ch.is_ascii_lowercase())
                && slug
                    .bytes()
                    .all(|ch| ch.is_ascii_lowercase() || ch.is_ascii_digit() || ch == b'-')
        })
}

pub(super) fn signature_error(message: &str) -> CoreError {
    CoreError::new("CATALOG_PLUGIN_SIGNATURE", message)
}

pub fn verify(bytes: &[u8], encoded: &str) -> CoreResult<()> {
    let key: [u8; 32] = STANDARD
        .decode(SOURCE.public_key.trim())
        .ok()
        .and_then(|bytes| bytes.try_into().ok())
        .ok_or_else(|| invalid("目录插件公钥无效"))?;
    let key = VerifyingKey::from_bytes(&key).map_err(|_| invalid("目录插件公钥无效"))?;
    let decoded = STANDARD
        .decode(encoded.trim())
        .map_err(|_| signature_error("目录发布签名格式无效"))?;
    let signature =
        Signature::from_slice(&decoded).map_err(|_| signature_error("目录发布签名格式无效"))?;
    key.verify_strict(bytes, &signature)
        .map_err(|_| signature_error("目录发布签名校验失败"))
}
