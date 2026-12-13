use std::{io::Read, time::Duration};

use base64::{Engine, engine::general_purpose::STANDARD};
use chrono::NaiveDate;
use ed25519_dalek::{Signature, VerifyingKey};
use reqwest::{Client, Response};
use semver::Version;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::core::error::CoreResult;

use super::failure;

const REPO: &str = "mozhi-t/Islune";
const RELEASE_PUBLIC_KEY: [u8; 32] = [
    0xd0, 0x78, 0xe7, 0x58, 0xe6, 0x30, 0x64, 0x00, 0xc4, 0x30, 0x61, 0x9c, 0x03, 0xeb, 0xf6, 0x35,
    0xd8, 0x55, 0x03, 0x67, 0x1e, 0x80, 0xd9, 0x0f, 0xd6, 0xe5, 0xd6, 0xac, 0x0a, 0xef, 0x0a, 0x43,
];
pub(super) const MAX_INSTALLER_SIZE: u64 = 2 * 1024 * 1024 * 1024;

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Changes {
    added: Vec<String>,
    fixed: Vec<String>,
    other: Vec<String>,
}

#[derive(Clone, Deserialize, Serialize)]
struct LocalizedChanges {
    #[serde(rename = "zh-CN")]
    zh_cn: Changes,
    #[serde(skip_serializing_if = "Option::is_none")]
    en: Option<Changes>,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum ManifestChanges {
    Localized(LocalizedChanges),
    Legacy(Changes),
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Installer {
    pub name: String,
    pub url: String,
    pub size: u64,
    pub sha256: String,
    signature: String,
    platform: String,
    arch: String,
    kind: String,
    recommended: bool,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Update {
    pub version: Version,
    pub beta: bool,
    release_date: Option<NaiveDate>,
    changes: LocalizedChanges,
    #[serde(skip)]
    pub installer: Installer,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Manifest {
    schema_version: u32,
    #[serde(deserialize_with = "deserialize_manifest_version")]
    version: Version,
    beta: bool,
    release_date: Option<NaiveDate>,
    changes: ManifestChanges,
    installers: Vec<Installer>,
}

fn deserialize_manifest_version<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Version, D::Error> {
    let value = String::deserialize(deserializer)?;
    Version::parse(value.strip_prefix('v').unwrap_or(&value)).map_err(serde::de::Error::custom)
}

#[derive(Deserialize)]
struct Release {
    name: Option<String>,
    tag_name: String,
    draft: bool,
    prerelease: bool,
    assets: Vec<Asset>,
}

#[derive(Deserialize)]
struct Asset {
    name: String,
    browser_download_url: String,
    size: u64,
}

pub(super) fn network(error: reqwest::Error) -> crate::core::error::CoreError {
    log::warn!("Desktop update request failed: {}", error.without_url());
    failure("无法连接 GitHub Releases，请稍后重试")
}

pub(super) fn client() -> CoreResult<Client> {
    Client::builder()
        .user_agent("Islune Desktop Updater")
        .connect_timeout(Duration::from_secs(10))
        .read_timeout(Duration::from_secs(30))
        .timeout(Duration::from_secs(1800))
        .redirect(reqwest::redirect::Policy::custom(|step| {
            if step.previous().len() < 5
                && step.url().scheme() == "https"
                && matches!(
                    step.url().host_str(),
                    Some(
                        "github.com"
                            | "api.github.com"
                            | "release-assets.githubusercontent.com"
                            | "objects.githubusercontent.com"
                            | "github-releases.githubusercontent.com"
                    )
                )
            {
                step.follow()
            } else {
                step.error("unexpected update redirect")
            }
        }))
        .build()
        .map_err(network)
}

async fn limited(mut response: Response, limit: usize) -> CoreResult<Vec<u8>> {
    let mut result = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(network)? {
        if result.len() + chunk.len() > limit {
            return Err(failure("更新清单超过大小限制"));
        }
        result.extend_from_slice(&chunk);
    }
    Ok(result)
}

fn verify(bytes: &[u8], signature: &str) -> CoreResult<()> {
    let signature = STANDARD
        .decode(signature.trim())
        .ok()
        .and_then(|bytes| Signature::from_slice(&bytes).ok())
        .ok_or_else(|| failure("软件更新签名格式无效"))?;
    VerifyingKey::from_bytes(&RELEASE_PUBLIC_KEY)
        .map_err(|_| failure("软件更新公钥无效"))?
        .verify_strict(bytes, &signature)
        .map_err(|_| failure("软件更新签名校验失败"))
}

impl Release {
    fn version(&self) -> Option<Version> {
        if self.name.as_deref()? != self.tag_name {
            return None;
        }
        let parsed = Version::parse(self.tag_name.strip_prefix('v')?).ok()?;
        if self.tag_name != format!("v{parsed}") || !parsed.build.is_empty() {
            return None;
        }
        if parsed.pre.is_empty() {
            // Also read existing numeric tags marked as prereleases.
            return Some(parsed);
        }
        let beta = parsed.pre.as_str().strip_prefix("beta.")?;
        if !self.prerelease
            || beta.is_empty()
            || beta.starts_with('0')
            || !beta.bytes().all(|byte| byte.is_ascii_digit())
        {
            return None;
        }
        Some(parsed)
    }

    fn url(&self, name: &str) -> String {
        format!(
            "https://github.com/{REPO}/releases/download/{}/{name}",
            self.tag_name
        )
    }

    fn asset(&self, name: &str) -> Option<&Asset> {
        self.assets
            .iter()
            .find(|asset| asset.name == name && asset.browser_download_url == self.url(name))
    }

    async fn read_asset(&self, client: &Client, name: &str, limit: usize) -> CoreResult<Vec<u8>> {
        let asset = self
            .asset(name)
            .ok_or_else(|| failure("发布页缺少更新清单或签名"))?;
        if asset.size > limit as u64 {
            return Err(failure("发布清单附件超过大小限制"));
        }
        let response = client
            .get(&asset.browser_download_url)
            .send()
            .await
            .and_then(Response::error_for_status)
            .map_err(network)?;
        let bytes = limited(response, limit).await?;
        if bytes.len() as u64 != asset.size {
            return Err(failure("发布清单附件不完整"));
        }
        Ok(bytes)
    }
}

fn platform() -> (&'static str, &'static str, &'static str, &'static str) {
    let arch = match std::env::consts::ARCH {
        "x86" => "x86",
        "x86_64" => "x64",
        "aarch64" => "arm64",
        _ => "",
    };
    match std::env::consts::OS {
        "windows" => ("windows", arch, "exe", "exe"),
        "linux" => ("linux", arch, "appimage", "AppImage"),
        "macos" => ("macos", arch, "dmg", "dmg"),
        _ => ("", arch, "", ""),
    }
}

pub(super) async fn find(current: &Version, include_beta: bool) -> CoreResult<Option<Update>> {
    let client = client()?;
    let mut newer = Vec::new();
    for page in 1.. {
        let response = client
            .get(format!(
                "https://api.github.com/repos/{REPO}/releases?per_page=100&page={page}"
            ))
            .header("Accept", "application/vnd.github+json")
            .send()
            .await
            .and_then(Response::error_for_status)
            .map_err(network)?;
        let releases: Vec<Release> =
            serde_json::from_slice(&limited(response, 8 * 1024 * 1024).await?)?;
        let end = releases.len() < 100;
        newer.extend(releases.into_iter().filter_map(|release| {
            let version = release.version()?;
            (!release.draft
                && (!release.prerelease || include_beta)
                && version > *current
                && release.asset("manifest.json").is_some())
            .then_some((version, release))
        }));
        if end {
            break;
        }
    }
    newer.sort_unstable_by(|left, right| right.0.cmp(&left.0));
    let (platform, arch, kind, extension) = platform();
    for (version, release) in newer {
        let bytes = release
            .read_asset(&client, "manifest.json", 1024 * 1024)
            .await?;
        let signature = release
            .read_asset(&client, "manifest.json.sig", 256)
            .await?;
        let signature =
            std::str::from_utf8(&signature).map_err(|_| failure("软件更新签名格式无效"))?;
        verify(&bytes, signature)?;
        let manifest: Manifest = serde_json::from_slice(&bytes)?;
        if manifest.version != version || manifest.beta != release.prerelease {
            return Err(failure("更新清单与 GitHub 发布版本不一致"));
        }
        let changes = match (manifest.schema_version, manifest.changes) {
            (1, ManifestChanges::Legacy(zh_cn)) => LocalizedChanges { zh_cn, en: None },
            (2, ManifestChanges::Localized(changes))
                if manifest.release_date.is_some() && changes.en.is_some() =>
            {
                changes
            }
            _ => return Err(failure("软件更新清单的发布日期或语言格式无效")),
        };
        let name = format!(
            "Islune-{}-{platform}-{arch}-setup.{extension}",
            release.tag_name
        );
        let Some(installer) = manifest.installers.into_iter().find(|item| {
            item.recommended && item.platform == platform && item.arch == arch && item.kind == kind
        }) else {
            continue;
        };
        if installer.name != name
            || installer.url != release.url(&name)
            || !(1..=MAX_INSTALLER_SIZE).contains(&installer.size)
            || release.asset(&name).map(|asset| asset.size) != Some(installer.size)
        {
            return Err(failure("更新清单中的安装包信息无效"));
        }
        return Ok(Some(Update {
            version,
            beta: manifest.beta,
            release_date: manifest.release_date,
            changes,
            installer,
        }));
    }
    Ok(None)
}

impl Installer {
    pub fn verify_digest(&self, digest: &[u8]) -> CoreResult<()> {
        if hex::encode(digest) != self.sha256 {
            return Err(failure("安装包 SHA-256 校验失败，请重新下载"));
        }
        verify(digest, &self.signature)
    }

    pub fn verify_file(&self, mut file: std::fs::File) -> CoreResult<()> {
        if file.metadata()?.len() != self.size {
            return Err(failure("安装包大小与更新清单不一致"));
        }
        let mut sha = Sha256::new();
        let mut buffer = [0; 65536];
        loop {
            let count = file.read(&mut buffer)?;
            if count == 0 {
                break;
            }
            sha.update(&buffer[..count]);
        }
        self.verify_digest(&sha.finalize())
    }
}

#[cfg(test)]
mod tests {
    use super::{Release, deserialize_manifest_version};

    fn version(tag: &str, title: &str, prerelease: bool) -> Option<semver::Version> {
        Release {
            name: Some(title.into()),
            tag_name: tag.into(),
            draft: false,
            prerelease,
            assets: Vec::new(),
        }
        .version()
    }

    #[test]
    fn numbered_betas_sort_before_their_stable_release() {
        let previous = version("v1.5.3", "v1.5.3", false).unwrap();
        let beta1 = version("v1.5.4-beta.1", "v1.5.4-beta.1", true).unwrap();
        let beta2 = version("v1.5.4-beta.2", "v1.5.4-beta.2", true).unwrap();
        let beta10 = version("v1.5.4-beta.10", "v1.5.4-beta.10", true).unwrap();
        let stable = version("v1.5.4", "v1.5.4", false).unwrap();
        assert!(previous < beta1 && beta1 < beta2 && beta2 < beta10 && beta10 < stable);
        assert!(version("v1.5.4-beta.1", "v1.5.4 beta1", true).is_none());
        assert!(version("v1.5.4-beta.1", "v1.5.4-beta.2", true).is_none());
        assert!(version("v1.5.4-beta.1", "v1.5.4-beta.1", false).is_none());
        assert!(version("v1.5.4-beta.0", "v1.5.4-beta.0", true).is_none());
        assert!(version("v1.5.4-rc.1", "v1.5.4-rc.1", true).is_none());
        assert!(version("v1.5.4", "v1.5.4", true).is_some());
    }

    #[test]
    fn manifests_accept_tagged_versions_and_older_bare_versions() {
        use serde::de::value::{Error, StrDeserializer};

        let parse = |value| deserialize_manifest_version(StrDeserializer::<Error>::new(value));
        assert_eq!(parse("v1.5.4-beta.1").unwrap().to_string(), "1.5.4-beta.1");
        assert_eq!(parse("v1.5.4").unwrap(), parse("1.5.4").unwrap());
        assert!(parse("v1.5.4 beta1").is_err());
    }
}
