//! Neither desktop certificate discovery nor a separate JVM verifier is needed.
//! Android's default TrustManager is the source of public CA certificates.
use super::{AndroidHost, native};
use crate::core::error::{CoreError, CoreResult};
use aws_smithy_http_client::tls::{TlsContext, TrustStore};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::json;
use std::sync::OnceLock;

static ROOTS: OnceLock<Vec<String>> = OnceLock::new();
fn unavailable() -> CoreError {
    CoreError::new(
        "TLS_UNAVAILABLE",
        "无法读取系统证书，请检查系统设置后重新启动应用",
    )
}

pub(super) async fn initialize(host: &AndroidHost) -> CoreResult<()> {
    if ROOTS.get().is_some() {
        return Ok(());
    }
    let result = native(host, "systemTrustAnchors", json!({})).await?;
    let certificates: Vec<String> = serde_json::from_value(result["certificates"].clone())?;
    if certificates.is_empty() {
        return Err(unavailable());
    }
    let _ = ROOTS.set(certificates);
    Ok(())
}

pub(crate) fn client() -> CoreResult<reqwest::ClientBuilder> {
    let certificates = ROOTS
        .get()
        .ok_or_else(unavailable)?
        .iter()
        .map(|encoded| {
            let der = STANDARD.decode(encoded).map_err(|_| unavailable())?;
            reqwest::Certificate::from_der(&der).map_err(|_| unavailable())
        })
        .collect::<CoreResult<Vec<_>>>()?;
    Ok(reqwest::Client::builder().tls_certs_only(certificates))
}

pub(crate) fn tls() -> CoreResult<TlsContext> {
    let mut trust = TrustStore::empty();
    for certificate in ROOTS.get().ok_or_else(unavailable)? {
        trust.add_pem_certificate(format!(
            "-----BEGIN CERTIFICATE-----\n{certificate}\n-----END CERTIFICATE-----\n"
        ));
    }
    TlsContext::builder()
        .with_trust_store(trust)
        .build()
        .map_err(|_| unavailable())
}
