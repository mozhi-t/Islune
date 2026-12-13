use super::manifest::invalid;
use crate::core::error::{CoreError, CoreResult};
use base64::{Engine, engine::general_purpose::STANDARD};
use ed25519_dalek::{Signature, VerifyingKey};

pub const KEY_ID: &str = "islune-official-public-key";
pub const PUBLIC_KEY: &str = "SLKPp+/J5PgWZpTbtDlROSAsbKKFAgXEd2n4G9dkA7w=";

pub const IDENTITIES: &[(&str, &str)] = &[
    ("official.notes", "notes"),
    ("official.task-list", "task_list"),
    ("official.fragments", "fragments"),
    ("official.subscriptions", "subs"),
    ("official.whiteboard", "whiteboard"),
];

pub fn matches(id: &str, namespace: &str) -> bool {
    IDENTITIES.contains(&(id, namespace))
}

pub(super) fn signature_error(message: &str) -> CoreError {
    CoreError::new("OFFICIAL_PLUGIN_SIGNATURE", message)
}

pub fn verify(bytes: &[u8], encoded: &str) -> CoreResult<()> {
    let key: [u8; 32] = STANDARD
        .decode(PUBLIC_KEY.trim())
        .ok()
        .and_then(|bytes| bytes.try_into().ok())
        .ok_or_else(|| invalid("官方插件公钥无效"))?;
    let key = VerifyingKey::from_bytes(&key).map_err(|_| invalid("官方插件公钥无效"))?;
    let decoded = STANDARD
        .decode(encoded.trim())
        .map_err(|_| signature_error("官方发布签名格式无效"))?;
    let signature =
        Signature::from_slice(&decoded).map_err(|_| signature_error("官方发布签名格式无效"))?;
    key.verify_strict(bytes, &signature)
        .map_err(|_| signature_error("官方发布签名校验失败"))
}
