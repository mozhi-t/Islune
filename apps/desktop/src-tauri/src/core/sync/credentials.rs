#[cfg(not(target_os = "android"))]
use super::super::error::CoreError;
use super::super::error::CoreResult;

pub(crate) trait SecretStore: Send + Sync {
    fn get(&self, name: &str) -> CoreResult<Option<String>>;
    fn set(&self, name: &str, value: &str) -> CoreResult<()>;
    fn remove(&self, name: &str) -> CoreResult<()>;
}

#[cfg(not(target_os = "android"))]
pub(crate) struct SystemSecretStore;

#[cfg(not(target_os = "android"))]
impl SecretStore for SystemSecretStore {
    fn get(&self, name: &str) -> CoreResult<Option<String>> {
        let entry = keyring::Entry::new("Islune", name).map_err(|_| credential_error())?;
        match entry.get_password() {
            Ok(value) => Ok(Some(value)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(_) => Err(credential_error()),
        }
    }

    fn set(&self, name: &str, value: &str) -> CoreResult<()> {
        keyring::Entry::new("Islune", name)
            .map_err(|_| credential_error())?
            .set_password(value)
            .map_err(|_| credential_error())
    }

    fn remove(&self, name: &str) -> CoreResult<()> {
        let entry = keyring::Entry::new("Islune", name).map_err(|_| credential_error())?;
        match entry.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(_) => Err(credential_error()),
        }
    }
}

#[cfg(not(target_os = "android"))]
fn credential_error() -> CoreError {
    CoreError::new(
        "CREDENTIAL_STORE_UNAVAILABLE",
        "无法访问系统安全凭据存储，请检查系统凭据服务后重试",
    )
}

#[cfg(test)]
pub(crate) struct MemorySecretStore(
    pub std::sync::Mutex<std::collections::HashMap<String, String>>,
);

#[cfg(test)]
impl MemorySecretStore {
    pub fn new() -> Self {
        Self(std::sync::Mutex::new(Default::default()))
    }
}

#[cfg(test)]
impl SecretStore for MemorySecretStore {
    fn get(&self, name: &str) -> CoreResult<Option<String>> {
        Ok(self.0.lock().unwrap().get(name).cloned())
    }
    fn set(&self, name: &str, value: &str) -> CoreResult<()> {
        self.0.lock().unwrap().insert(name.into(), value.into());
        Ok(())
    }

    fn remove(&self, name: &str) -> CoreResult<()> {
        self.0.lock().unwrap().remove(name);
        Ok(())
    }
}
