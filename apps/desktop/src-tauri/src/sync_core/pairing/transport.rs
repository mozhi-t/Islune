//! Recipient-side capabilities. The WebView never fetches a URL, follows a
//! redirect or supplies arbitrary headers. Only the signed offer and reply for
//! this invitation are reachable before the source approves the device.
use super::{
    CoreError, CoreResult, TTL, encryption, expired, invalid, now,
    wire::{Offer, REPLY_SIZE, Secret},
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use flate2::{
    Compression,
    read::{DeflateDecoder, DeflateEncoder},
};
use reqwest::{Client, StatusCode, Url};
use std::{io::Read, time::Duration};
use uuid::Uuid;
use zeroize::Zeroizing;

pub(crate) const PREFIX: &str = "islune://sync/clone/v1/";
const MAX_LINK: usize = 2048;
pub(super) const MAX_OFFER: usize = 32 * 1024;
const URL_LIMIT: u64 = 8192;

fn network() -> CoreError {
    CoreError::new(
        "PAIRING_NETWORK",
        "暂时无法连接存储源，请检查网络后重试本次配对。",
    )
}

fn response_error(status: StatusCode, expires: i64) -> CoreError {
    if now() >= expires {
        return expired();
    }
    match status {
        StatusCode::NOT_FOUND | StatusCode::GONE => super::cancelled(),
        StatusCode::FORBIDDEN | StatusCode::UNAUTHORIZED => CoreError::new(
            "PAIRING_FORBIDDEN",
            "存储源拒绝了临时请求。请检查设备时间、签名有效期和存储源权限。",
        ),
        _ => network(),
    }
}

pub(crate) fn looks_like_link(link: &str) -> bool {
    link.len() <= MAX_LINK
        && link.strip_prefix(PREFIX).is_some_and(|payload| {
            !payload.is_empty()
                && payload
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
        })
}

pub(super) struct Ticket {
    pub id: Uuid,
    pub expires: i64,
    pub capability: Secret,
    pub read_url: Zeroizing<String>,
}

impl Ticket {
    pub(super) fn check_time(&self) -> CoreResult<()> {
        let remaining = self.expires.saturating_sub(now());
        if remaining <= 0 {
            return Err(expired());
        }
        if remaining > TTL + 60 {
            return Err(invalid());
        }
        Ok(())
    }

    fn url(&self, raw: &str, part: &str) -> CoreResult<Url> {
        let url = Url::parse(raw).map_err(|_| invalid())?;
        let local = matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
        let suffix = format!("/metadata/pairing/{}-{}/{part}", self.expires, self.id);
        if raw.len() > URL_LIMIT as usize
            || url.username() != ""
            || url.password().is_some()
            || url.fragment().is_some()
            || !url.has_host()
            || !url.path().ends_with(&suffix)
            || !(url.scheme() == "https" || (url.scheme() == "http" && local))
            || url.query().is_none()
        {
            return Err(invalid());
        }
        Ok(url)
    }

    pub(super) fn validate_pair(&self, reply: &str) -> CoreResult<()> {
        let read = self.url(&self.read_url, "offer")?;
        let write = self.url(reply, "request")?;
        if read.origin() != write.origin()
            || read.path().strip_suffix("offer") != write.path().strip_suffix("request")
        {
            return Err(invalid());
        }
        Ok(())
    }

    // The capability is a bearer invitation, NOT a key to the grant. The URL
    // contains only a scoped GET, never the transferred root or S3 secret.
    pub(super) fn link(&self) -> CoreResult<String> {
        let mut header = Zeroizing::new(Vec::new());
        header.extend(self.id.as_bytes());
        header.extend(self.expires.to_be_bytes());
        let mut compressed = Zeroizing::new(Vec::new());
        DeflateEncoder::new(self.read_url.as_bytes(), Compression::fast())
            .read_to_end(&mut compressed)
            .map_err(|_| invalid())?;
        let encrypted = encryption::seal(&self.capability, &compressed, &header)?;
        header.extend_from_slice(self.capability.as_ref());
        header.extend(encrypted);
        let link = format!("{PREFIX}{}", URL_SAFE_NO_PAD.encode(&*header));
        if !looks_like_link(&link) {
            return Err(CoreError::new(
                "PAIRING_URL_TOO_LONG",
                "临时链接过长，请缩短存储源地址或同步路径。",
            ));
        }
        Ok(link)
    }

    pub(super) fn parse(link: &str) -> CoreResult<Self> {
        if !looks_like_link(link) {
            return Err(invalid());
        }
        let raw = Zeroizing::new(
            URL_SAFE_NO_PAD
                .decode(&link[PREFIX.len()..])
                .map_err(|_| invalid())?,
        );
        if raw.len() < 16 + 8 + 32 + 40 {
            return Err(invalid());
        }
        let id = Uuid::from_slice(&raw[..16]).map_err(|_| invalid())?;
        let expires = i64::from_be_bytes(raw[16..24].try_into().map_err(|_| invalid())?);
        let capability = Zeroizing::new(raw[24..56].try_into().map_err(|_| invalid())?);
        let compressed = Zeroizing::new(
            encryption::open(&capability, &raw[56..], &raw[..24]).map_err(|_| invalid())?,
        );
        let mut read_url = Zeroizing::new(String::new());
        DeflateDecoder::new(compressed.as_slice())
            .take(URL_LIMIT + 1)
            .read_to_string(&mut read_url)
            .map_err(|_| invalid())?;
        let ticket = Self {
            id,
            expires,
            capability,
            read_url,
        };
        ticket.check_time()?;
        ticket.url(&ticket.read_url, "offer")?;
        Ok(ticket)
    }

    pub(super) fn client() -> CoreResult<Client> {
        {
            #[cfg(target_os = "android")]
            let builder = crate::android::network::client()?;
            #[cfg(not(target_os = "android"))]
            let builder = Client::builder();
            builder
        }
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(5))
        .timeout(Duration::from_secs(12))
        .build()
        .map_err(|_| network())
    }

    pub(super) async fn read(&self, client: &Client) -> CoreResult<Offer> {
        self.check_time()?;
        let mut response = client
            .get(self.url(&self.read_url, "offer")?)
            .header("cache-control", "no-cache, no-store")
            .send()
            .await
            .map_err(|_| network())?;
        if !response.status().is_success() {
            return Err(response_error(response.status(), self.expires));
        }
        if response
            .content_length()
            .is_some_and(|size| size > MAX_OFFER as u64)
        {
            return Err(invalid());
        }
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(|_| network())? {
            if bytes.len() + chunk.len() > MAX_OFFER {
                return Err(invalid());
            }
            bytes.extend_from_slice(&chunk);
        }
        self.check_time()?;
        Offer::decode(&self.capability, &bytes)
    }

    pub(super) async fn write(
        &self,
        client: &Client,
        reply: &str,
        bytes: Vec<u8>,
    ) -> CoreResult<()> {
        self.check_time()?;
        self.validate_pair(reply)?;
        if bytes.len() != REPLY_SIZE {
            return Err(invalid());
        }
        let response = client
            .put(self.url(reply, "request")?)
            .body(bytes)
            .send()
            .await
            .map_err(|_| network())?;
        if !response.status().is_success() {
            return Err(response_error(response.status(), self.expires));
        }
        self.check_time()
    }
}
