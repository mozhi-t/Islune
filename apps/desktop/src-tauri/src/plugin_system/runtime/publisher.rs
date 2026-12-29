use super::manifest::invalid;
use crate::core::error::{CoreError, CoreResult};
use base64::{Engine, engine::general_purpose::STANDARD};
use ed25519_dalek::{Signature, VerifyingKey};

#[derive(Clone, Debug, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Distribution {
    pub key_id: String,
    pub public_key: String,
    pub prefix: String,
    pub repo: String,
    pub catalog: String,
}

// Application policy is pinned at build time. No installed package can change its trust root.
pub static SOURCE: std::sync::LazyLock<Distribution> = std::sync::LazyLock::new(|| {
    serde_json::from_str(include_str!("../../../plugin-distribution.json"))
        .expect("publisher configuration")
});

// Separate from the release configuration consumed by CI. Neither ID can be
// reassigned through trusted-keys.json or an optional update feed.
pub(super) const DEVELOPMENT_KEY_ID: &str = "islune-official-dev-public-key";
pub(super) const DEVELOPMENT_PUBLIC_KEY: &str = "f8c+yYE/LkyXheEURdK5YbogmRk8EF/5r4JAPN4fdHc=";

pub(super) fn pinned_id(id: &str) -> bool {
    id == SOURCE.key_id || id == DEVELOPMENT_KEY_ID
}

pub(super) fn official_receipt(receipt: &crate::core::database::PackageReceipt) -> bool {
    (receipt.signature == format!("verified:{}", SOURCE.key_id)
        && receipt.signer_key.as_ref() == Some(&SOURCE.public_key))
        || (receipt.signature == format!("verified:{DEVELOPMENT_KEY_ID}")
            && receipt.signer_key.as_deref() == Some(DEVELOPMENT_PUBLIC_KEY))
}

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

// Optional feeds are local administrator configuration, never plugin metadata.
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Feed {
    key_id: String,
    prefix: String,
    repo: String,
    catalog: String,
}

impl Feed {
    pub(super) fn resolve(
        self,
        keys: &std::collections::BTreeMap<String, String>,
    ) -> CoreResult<Distribution> {
        let safe = |s: &str| {
            !s.is_empty()
                && s.len() <= 128
                && s != "."
                && s != ".."
                && s.bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
        };
        if pinned_id(&self.key_id)
            || !safe(&self.key_id)
            || !self
                .repo
                .split_once('/')
                .is_some_and(|(owner, repo)| safe(owner) && safe(repo))
            || !safe(&self.catalog)
            || !self.prefix.ends_with('.')
            || self.prefix.len() > 126
            || !self.prefix[..self.prefix.len() - 1]
                .split('.')
                .all(valid_segment)
            || reserved(&self.prefix)
        {
            return Err(invalid("插件更新源配置无效"));
        }
        let key = keys
            .get(&self.key_id)
            .ok_or_else(|| invalid("插件更新源签名者尚未被信任"))?;
        Ok(Distribution {
            key_id: self.key_id,
            prefix: self.prefix,
            repo: self.repo,
            catalog: self.catalog,
            public_key: key.clone(),
        })
    }
}

fn valid_segment(segment: &str) -> bool {
    segment.starts_with(|ch: char| ch.is_ascii_lowercase())
        && segment
            .bytes()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-')
}
impl Distribution {
    pub fn accepts(&self, id: &str) -> bool {
        if self.key_id == SOURCE.key_id {
            return self == &*SOURCE && owns(id);
        }
        !reserved(id)
            && id.len() <= 128
            && id.starts_with(&self.prefix)
            && id.split('.').count() >= 3
            && id.split('.').all(valid_segment)
    }

    pub fn verify(&self, bytes: &[u8], encoded: &str, developer_mode: bool) -> CoreResult<()> {
        let decoded = STANDARD
            .decode(encoded.trim())
            .map_err(|_| signature_error("目录发布签名格式无效"))?;
        let signature =
            Signature::from_slice(&decoded).map_err(|_| signature_error("目录发布签名格式无效"))?;
        // Detached catalog signatures have no key ID. Always check the normal key first.
        let verify = |public_key: &str| -> CoreResult<bool> {
            let key: [u8; 32] = STANDARD
                .decode(public_key.trim())
                .ok()
                .and_then(|bytes| bytes.try_into().ok())
                .ok_or_else(|| invalid("目录插件公钥无效"))?;
            let key = VerifyingKey::from_bytes(&key).map_err(|_| invalid("目录插件公钥无效"))?;
            Ok(key.verify_strict(bytes, &signature).is_ok())
        };
        if verify(&self.public_key)?
            || (developer_mode && self == &*SOURCE && verify(DEVELOPMENT_PUBLIC_KEY)?)
        {
            return Ok(());
        }
        Err(signature_error("目录发布签名校验失败"))
    }
}
