use super::super::error::{CoreError, CoreResult};
use argon2::{Algorithm, Argon2, Params, Version};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use chacha20poly1305::{
    KeyInit, XChaCha20Poly1305, XNonce,
    aead::{Aead, Payload},
};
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
        "恢复密钥不匹配或加密数据已损坏，现有数据未被替换",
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
    let envelope = if let Some(password) = passphrase.filter(|p| !p.is_empty()) {
        if password.chars().count() < 12 {
            return Err(CoreError::new(
                "WEAK_RECOVERY_PASSPHRASE",
                "恢复口令至少需要 12 个字符",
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

pub(crate) fn import_key(
    value: &str,
    passphrase: Option<&str>,
) -> CoreResult<(String, Zeroizing<[u8; 32]>)> {
    if value.len() > 8192 {
        return Err(authentication_error());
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

pub(crate) fn key_identity(key: &[u8; 32]) -> String {
    hex::encode(Sha256::digest(key))
}

pub(crate) fn recovery_identity(value: &str) -> CoreResult<(String, String)> {
    if value.len() > 8192 {
        return Err(authentication_error());
    }
    let envelope: RecoveryEnvelope =
        serde_json::from_str(value).map_err(|_| authentication_error())?;
    if envelope.format != "islune-recovery-v1"
        || !envelope.protected
        || uuid::Uuid::parse_str(&envelope.vault_id).is_err()
        || envelope.key_id.len() != 64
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
