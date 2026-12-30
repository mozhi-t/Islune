use super::super::error::{CoreError, CoreResult};
use argon2::{Algorithm, Argon2, Params, Version};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use chacha20poly1305::{
    KeyInit, XChaCha20Poly1305, XNonce,
    aead::{Aead, Payload},
};
use data_encoding::BASE32_NOPAD;
use rand::{RngCore, rngs::OsRng};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use zeroize::Zeroizing;

pub(crate) fn random_key() -> Zeroizing<[u8; 32]> {
    let mut key = Zeroizing::new([0; 32]);
    OsRng.fill_bytes(key.as_mut());
    key
}

pub(crate) fn seal(key: &[u8; 32], plaintext: &[u8], aad: &[u8]) -> CoreResult<Vec<u8>> {
    let cipher = XChaCha20Poly1305::new(key.into());
    let mut nonce = [0u8; 24];
    OsRng.fill_bytes(&mut nonce);
    let ciphertext = cipher
        .encrypt(
            XNonce::from_slice(&nonce),
            Payload {
                msg: plaintext,
                aad,
            },
        )
        .map_err(|_| CoreError::new("ENCRYPTION_FAILED", "数据加密失败"))?;
    let mut output = Vec::with_capacity(24 + ciphertext.len());
    output.extend_from_slice(&nonce);
    output.extend(ciphertext);
    Ok(output)
}

pub(crate) fn open(key: &[u8; 32], ciphertext: &[u8], aad: &[u8]) -> CoreResult<Vec<u8>> {
    if ciphertext.len() < 40 {
        return Err(authentication_error());
    }
    XChaCha20Poly1305::new(key.into())
        .decrypt(
            XNonce::from_slice(&ciphertext[..24]),
            Payload {
                msg: &ciphertext[24..],
                aad,
            },
        )
        .map_err(|_| authentication_error())
}

pub(crate) fn authentication_error() -> CoreError {
    CoreError::new(
        "INVALID_KEY_OR_CORRUPT_DATA",
        "根秘钥或保护口令不匹配，或加密数据已损坏。现有数据未被替换",
    )
}

pub(crate) fn encode_key(key: &[u8; 32]) -> String {
    URL_SAFE_NO_PAD.encode(key)
}

pub(crate) fn decode_key(value: &str) -> CoreResult<Zeroizing<[u8; 32]>> {
    let decoded = Zeroizing::new(
        URL_SAFE_NO_PAD
            .decode(value)
            .map_err(|_| authentication_error())?,
    );
    let key: [u8; 32] = decoded
        .as_slice()
        .try_into()
        .map_err(|_| authentication_error())?;
    Ok(Zeroizing::new(key))
}

#[derive(Serialize, Deserialize)]
struct RecoveryEnvelope {
    format: String,
    vault_id: String,
    protected: bool,
    salt: Option<String>,
    key: String,
    #[serde(default)]
    key_id: String,
}

fn derive_key(passphrase: &str, salt: &[u8]) -> CoreResult<Zeroizing<[u8; 32]>> {
    let mut key = Zeroizing::new([0; 32]);
    let params = Params::new(19_456, 2, 1, Some(32)).map_err(|_| authentication_error())?;
    Argon2::new(Algorithm::Argon2id, Version::V0x13, params)
        .hash_password_into(passphrase.as_bytes(), salt, key.as_mut())
        .map_err(|_| authentication_error())?;
    Ok(key)
}

pub(crate) fn export_key(
    vault_id: &str,
    key: &[u8; 32],
    passphrase: Option<&str>,
) -> CoreResult<String> {
    let envelope = if let Some(password) = passphrase {
        if password.trim().is_empty() || password.chars().count() < 12 {
            return Err(CoreError::new(
                "WEAK_RECOVERY_PASSPHRASE",
                "保护口令至少需要 12 个字符，不能全为空白",
            ));
        }
        let mut salt = [0u8; 16];
        OsRng.fill_bytes(&mut salt);
        let wrapping_key = derive_key(password, &salt)?;
        RecoveryEnvelope {
            format: "islune-recovery-v1".into(),
            vault_id: vault_id.into(),
            protected: true,
            salt: Some(URL_SAFE_NO_PAD.encode(salt)),
            key: URL_SAFE_NO_PAD.encode(seal(&wrapping_key, key, vault_id.as_bytes())?),
            key_id: key_identity(key),
        }
    } else {
        RecoveryEnvelope {
            format: "islune-recovery-v1".into(),
            vault_id: vault_id.into(),
            protected: false,
            salt: None,
            key: encode_key(key),
            key_id: key_identity(key),
        }
    };
    Ok(serde_json::to_string(&envelope)?)
}

// RK1 is the display form of an unprotected v1 envelope. The UUID and
// root are the only independent fields. key_id is derived from the root.
// The final eight bytes detect copying mistakes, not proof of ownership.
const ROOT_KEY_PREFIX: &str = "ISLUNE-RK1-";
const ROOT_KEY_BYTES: usize = 16 + 32;
const CHECK_BYTES: usize = 8;

#[cfg(any(test, not(target_os = "android")))]
pub(crate) fn display_root_key(json: &str) -> CoreResult<String> {
    let (vault, key) = import_key(json, None)?;
    let vault = uuid::Uuid::parse_str(&vault).map_err(|_| authentication_error())?;
    let mut bytes = Zeroizing::new([0u8; ROOT_KEY_BYTES + CHECK_BYTES]);
    bytes[..16].copy_from_slice(vault.as_bytes());
    bytes[16..ROOT_KEY_BYTES].copy_from_slice(key.as_ref());
    let checksum = Sha256::digest(&bytes[..ROOT_KEY_BYTES]);
    bytes[ROOT_KEY_BYTES..].copy_from_slice(&checksum[..CHECK_BYTES]);
    let symbols = Zeroizing::new(BASE32_NOPAD.encode(bytes.as_ref()));
    let mut display = String::from(ROOT_KEY_PREFIX);
    for (i, ch) in symbols.chars().enumerate() {
        if i > 0 && i % 5 == 0 {
            display.push('-');
        }
        display.push(ch);
    }
    Ok(display)
}

fn parse_root_key(value: &str) -> CoreResult<(String, Zeroizing<[u8; 32]>)> {
    let invalid = || {
        CoreError::new(
            "INVALID_ROOT_KEY",
            "根秘钥格式或校验码不正确，请重新复制完整的 ISLUNE-RK1 字符串",
        )
    };
    let text = Zeroizing::new(value.to_ascii_uppercase());
    let symbols = Zeroizing::new(
        text.strip_prefix(ROOT_KEY_PREFIX)
            .ok_or_else(invalid)?
            .bytes()
            .filter(|c| *c != b'-' && !c.is_ascii_whitespace())
            .collect::<Vec<_>>(),
    );
    if symbols.len() != BASE32_NOPAD.encode_len(ROOT_KEY_BYTES + CHECK_BYTES) {
        return Err(invalid());
    }
    let bytes = Zeroizing::new(BASE32_NOPAD.decode(&symbols).map_err(|_| invalid())?);
    let (payload, check) = bytes.split_at(ROOT_KEY_BYTES);
    if check != &Sha256::digest(payload)[..CHECK_BYTES] {
        return Err(invalid());
    }
    let vault = uuid::Uuid::from_slice(&payload[..16]).map_err(|_| invalid())?;
    let mut key = Zeroizing::new([0u8; 32]);
    key.copy_from_slice(&payload[16..]);
    Ok((vault.to_string(), key))
}

pub(crate) fn import_key(
    value: &str,
    passphrase: Option<&str>,
) -> CoreResult<(String, Zeroizing<[u8; 32]>)> {
    if value.len() > 8192 {
        return Err(authentication_error());
    }
    let value = value.trim();
    if !value.starts_with('{') {
        return parse_root_key(value);
    }
    let envelope: RecoveryEnvelope =
        serde_json::from_str(value).map_err(|_| authentication_error())?;
    if envelope.format != "islune-recovery-v1" || uuid::Uuid::parse_str(&envelope.vault_id).is_err()
    {
        return Err(authentication_error());
    }
    let key = if envelope.protected {
        let salt = URL_SAFE_NO_PAD
            .decode(envelope.salt.as_deref().unwrap_or_default())
            .map_err(|_| authentication_error())?;
        if salt.len() != 16 {
            return Err(authentication_error());
        }
        let key = derive_key(passphrase.ok_or_else(authentication_error)?, &salt)?;
        let ciphertext = URL_SAFE_NO_PAD
            .decode(&envelope.key)
            .map_err(|_| authentication_error())?;
        let bytes = Zeroizing::new(open(&key, &ciphertext, envelope.vault_id.as_bytes())?);
        Zeroizing::new(
            bytes
                .as_slice()
                .try_into()
                .map_err(|_| authentication_error())?,
        )
    } else {
        decode_key(&envelope.key)?
    };
    if !envelope.key_id.is_empty() && envelope.key_id != key_identity(&key) {
        return Err(authentication_error());
    }
    Ok((envelope.vault_id, key))
}

/// Only old backup prompts accepted a bare Base64URL key without a vault ID.
pub(crate) fn import_backup_key(value: &str) -> CoreResult<(Option<String>, Zeroizing<[u8; 32]>)> {
    if value.len() > 8192 {
        return Err(authentication_error());
    }
    let value = value.trim();
    if value.starts_with('{')
        || value
            .as_bytes()
            .get(..ROOT_KEY_PREFIX.len())
            .is_some_and(|prefix| prefix.eq_ignore_ascii_case(ROOT_KEY_PREFIX.as_bytes()))
    {
        import_key(value, None).map(|(id, key)| (Some(id), key))
    } else {
        decode_key(value).map(|key| (None, key))
    }
}

pub(crate) fn key_identity(key: &[u8; 32]) -> String {
    hex::encode(Sha256::digest(key))
}

pub(super) const REMOVED_RECOVERY_FORMAT: &str = "islune-recovery-removed-v1";

pub(crate) fn recovery_identity(value: &str) -> CoreResult<(String, String)> {
    if value.len() > 8192 {
        return Err(authentication_error());
    }
    let envelope: RecoveryEnvelope = serde_json::from_str(value).map_err(|_| {
        if serde_json::from_str::<serde_json::Value>(value)
            .is_ok_and(|v| v["format"] == REMOVED_RECOVERY_FORMAT)
        {
            CoreError::new(
                "RECOVERY_NOT_CONFIGURED",
                "此存储源的保护口令已删除，请使用根秘钥",
            )
        } else {
            authentication_error()
        }
    })?;
    if envelope.format != "islune-recovery-v1"
        || !envelope.protected
        || uuid::Uuid::parse_str(&envelope.vault_id).is_err()
        || envelope.key_id.len() != 64
        || !envelope.key_id.bytes().all(|byte| byte.is_ascii_hexdigit())
        || !URL_SAFE_NO_PAD
            .decode(envelope.salt.as_deref().unwrap_or_default())
            .is_ok_and(|salt| salt.len() == 16)
        // Nonce, wrapped root and authentication tag.
        || !URL_SAFE_NO_PAD.decode(&envelope.key).is_ok_and(|key| key.len() == 24 + 32 + 16)
    {
        return Err(authentication_error());
    }
    Ok((envelope.vault_id, envelope.key_id))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn encryption_rejects_wrong_key_tampering_and_object_swap() {
        let key = random_key();
        let wrong = random_key();
        let encrypted = seal(&key, b"private note", b"vault:object-a").unwrap();
        assert_eq!(
            open(&key, &encrypted, b"vault:object-a").unwrap(),
            b"private note"
        );
        assert!(open(&wrong, &encrypted, b"vault:object-a").is_err());
        assert!(open(&key, &encrypted, b"vault:object-b").is_err());
        let mut corrupt = encrypted;
        corrupt[26] ^= 1;
        assert!(open(&key, &corrupt, b"vault:object-a").is_err());
    }
    #[test]
    fn root_key_text_roundtrips_all_v1_fields_and_tolerates_wrapped_paste() {
        // Public test vector (bytes 0..31), independently encoded with Python's
        // uuid, hashlib and base64.b32encode to pin the format across releases.
        let key = Zeroizing::new(std::array::from_fn(|index| index as u8));
        let vault = "00112233-4455-4677-8899-aabbccddeeff".to_string();
        let json = export_key(&vault, &key, None).unwrap();
        let text = display_root_key(&json).unwrap();
        assert_eq!(
            text,
            concat!(
                "ISLUNE-RK1-AAISE-M2EKV-DHPCE-ZVK54-ZXPO7-4AACA-QDAQC-QMBYI-BEFAW-",
                "DANBY-HRAEI-SCMKB-KFQXD-AMRUG-Y4DUP-B7OBL-ZRKYM-RAEKQ"
            )
        );
        let groups: Vec<_> = text
            .strip_prefix("ISLUNE-RK1-")
            .unwrap()
            .split('-')
            .collect();
        assert_eq!(groups.len(), 18);
        assert!(groups.iter().all(|s| s.len() == 5));
        let wrapped = format!("  islune-rk1-{}\n", groups.join("-\r\n ").to_lowercase());
        for value in [&json, &text, &wrapped] {
            let (id, root) = import_key(value, None).unwrap();
            assert_eq!(id, vault);
            assert!(*root == *key);
            assert!(export_key(&id, &root, None).unwrap() == json);
            assert!(recovery_identity(value).is_err());
        }
    }

    #[test]
    fn legacy_backup_keys_remain_scoped_to_the_backup_reader() {
        let vault = uuid::Uuid::new_v4().to_string();
        let key = random_key();
        let json = export_key(&vault, &key, None).unwrap();
        for value in [&json, &display_root_key(&json).unwrap().to_lowercase()] {
            let (id, root) = import_backup_key(value).unwrap();
            assert_eq!(id.as_deref(), Some(vault.as_str()));
            assert!(*root == *key);
        }
        let bare = encode_key(&key);
        assert!(import_key(&bare, None).is_err());
        let (id, root) = import_backup_key(&bare).unwrap();
        assert!(id.is_none());
        assert!(*root == *key);
        let mut forged: serde_json::Value = serde_json::from_str(&json).unwrap();
        forged["protected"] = true.into();
        forged["salt"] = URL_SAFE_NO_PAD.encode([0u8; 16]).into();
        assert!(recovery_identity(&forged.to_string()).is_err());
    }

    #[test]
    fn root_key_rejects_altered_truncated_unknown_and_protected_inputs() {
        let vault = uuid::Uuid::new_v4().to_string();
        let key = random_key();
        let text = display_root_key(&export_key(&vault, &key, None).unwrap()).unwrap();
        let mut altered = text.clone();
        let pos = ROOT_KEY_PREFIX.len();
        altered.replace_range(
            pos..pos + 1,
            if text.as_bytes()[pos] == b'A' {
                "B"
            } else {
                "A"
            },
        );
        for invalid in [
            altered,
            text[..text.len() - 1].to_string(),
            text.replace("RK1-", "RK2-"),
            format!("{text}A"),
            "ISLUNE-RK1-XXXXX".to_owned(),
            "A".repeat(8193),
        ] {
            assert!(import_key(&invalid, None).is_err());
        }
        let protected = export_key(&vault, &key, Some("test passphrase")).unwrap();
        assert!(display_root_key(&protected).is_err());
        assert!(recovery_identity(&protected).is_ok());
    }

    #[test]
    fn recovery_passphrase_roundtrip_and_wrong_passphrase() {
        let key = random_key();
        let vault = uuid::Uuid::new_v4().to_string();
        let exported = export_key(&vault, &key, Some("correct horse battery staple")).unwrap();
        let (restored_vault, restored) =
            import_key(&exported, Some("correct horse battery staple")).unwrap();
        assert_eq!(vault, restored_vault);
        assert_eq!(*key, *restored);
        assert!(import_key(&exported, Some("wrong password")).is_err());
    }
}
