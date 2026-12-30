use hkdf::Hkdf;
use sha2::Sha256;
use uuid::Uuid;
use zeroize::Zeroizing;

use super::{
    credentials::SecretStore,
    error::{CoreError, CoreResult},
    sync_core::encryption,
};

pub(crate) struct VaultKey {
    pub id: String,
    pub root: Zeroizing<[u8; 32]>,
    pub database: Zeroizing<[u8; 32]>,
    pub staging: Zeroizing<[u8; 32]>,
}

impl VaultKey {
    pub fn new(id: String, root: Zeroizing<[u8; 32]>) -> CoreResult<Self> {
        let uuid = Uuid::parse_str(&id).map_err(|_| encryption::authentication_error())?;
        let kdf = Hkdf::<Sha256>::new(Some(uuid.as_bytes()), root.as_ref());
        let mut database = Zeroizing::new([0; 32]);
        let mut staging = Zeroizing::new([0; 32]);
        kdf.expand(b"islune/sqlcipher/v1", database.as_mut())
            .map_err(|_| encryption::authentication_error())?;
        kdf.expand(b"islune/staging/v1", staging.as_mut())
            .map_err(|_| encryption::authentication_error())?;
        Ok(Self {
            id,
            root,
            database,
            staging,
        })
    }

    pub fn load(store: &dyn SecretStore, id: &str) -> CoreResult<Self> {
        let name = format!("vault-key:{id}");
        let encoded = Zeroizing::new(store.get(&name)?.ok_or_else(|| {
            CoreError::new(
                "VAULT_KEY_REQUIRED",
                "系统安全凭据存储中缺少此数据库的根秘钥",
            )
        })?);
        Self::new(id.into(), encryption::decode_key(&encoded)?)
    }

    pub fn save(&self, store: &dyn SecretStore) -> CoreResult<()> {
        let name = format!("vault-key:{}", self.id);
        store.set(&name, &Zeroizing::new(encryption::encode_key(&self.root)))?;
        let stored = Self::load(store, &self.id)?;
        if stored.root != self.root {
            return Err(CoreError::new(
                "CREDENTIAL_STORE_UNAVAILABLE",
                "无法验证系统安全凭据",
            ));
        }
        Ok(())
    }
}
