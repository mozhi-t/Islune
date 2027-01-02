use super::{Changes, MAX_MANIFEST, Manifest, Package, failure, validate_manifest};
use crate::core::error::CoreResult;
use semver::{Version, VersionReq};
use serde::Deserialize;
use sha2::{Digest, Sha256};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Catalog {
    schema_version: u32,
    release_tag: String,
    plugins: Vec<CatalogEntry>,
}

#[derive(Deserialize, Eq, PartialEq)]
#[serde(rename_all = "camelCase")]
struct CatalogEntry {
    id: String,
    name: String,
    name_en: String,
    version: Version,
    // Early v2 releases predate the plugin system declaration. Recognize them
    // for diagnostics, but never guess a version or offer their packages.
    system_version: Option<String>,
    #[serde(
        default,
        deserialize_with = "crate::core::plugin::manifest::deserialize_platforms"
    )]
    platforms: Option<Vec<crate::core::plugin::manifest::Platform>>,
    description: String,
    minimum_host_version: Version,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ReleaseManifest {
    schema_version: u32,
    version: String,
    beta: bool,
    release_date: String,
    #[serde(rename = "officialCatalogSha256")]
    catalog_sha256: String,
    plugins: Vec<Archive>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Archive {
    #[serde(flatten)]
    entry: CatalogEntry,
    asset: String,
    size: u64,
    sha256: String,
    changes: Option<LocalizedChanges>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct LocalizedChanges {
    #[serde(rename = "zh-CN")]
    zh_cn: Changes,
    en: Changes,
}

pub(super) fn parse_manifest(
    value: serde_json::Value,
    catalog: Option<&[u8]>,
    tag: Option<&str>,
) -> CoreResult<Manifest> {
    parse_for_source(value, catalog, tag, &crate::core::plugin::publisher::SOURCE)
}
pub(super) fn parse_for_source(
    value: serde_json::Value,
    catalog: Option<&[u8]>,
    tag: Option<&str>,
    source: &crate::core::plugin::publisher::Distribution,
) -> CoreResult<Manifest> {
    let manifest = match value["schemaVersion"].as_u64() {
        Some(1) => serde_json::from_value(value)?,
        Some(2) => with_catalog(serde_json::from_value(value)?, catalog)?,
        _ => return Err(failure("目录发布清单版本不受支持")),
    };
    validate_manifest(&manifest, tag.unwrap_or(&manifest.release_tag), source)?;
    Ok(manifest)
}

fn with_catalog(manifest: ReleaseManifest, catalog: Option<&[u8]>) -> CoreResult<Manifest> {
    let bytes = catalog.ok_or_else(|| failure("该发布缺少目录插件表"))?;
    if bytes.len() as u64 > MAX_MANIFEST
        || manifest.catalog_sha256 != hex::encode(Sha256::digest(bytes))
    {
        return Err(failure("目录插件表未通过签名清单的 SHA-256 校验"));
    }
    let catalog: Catalog = serde_json::from_slice(bytes)?;
    if catalog.schema_version != 1
        || catalog.release_tag != manifest.version
        || manifest.beta
        || catalog.plugins.is_empty()
        || manifest.plugins.len() != catalog.plugins.len()
    {
        return Err(failure("目录插件表和发布清单不属于同一批次"));
    }

    let mut packages = Vec::with_capacity(manifest.plugins.len());
    for item in manifest.plugins {
        let entry = item.entry;
        if !catalog.plugins.iter().any(|plugin| plugin == &entry)
            || !entry.minimum_host_version.pre.is_empty()
            || !entry.minimum_host_version.build.is_empty()
            || entry.name_en.trim().is_empty()
            || entry.name_en.len() > 300
            || entry.description.trim().is_empty()
            || entry.description.len() > 4000
        {
            return Err(failure("目录插件表与发布清单的插件信息不一致"));
        }
        let (changes, changes_en) = item
            .changes
            .map(|notes| (notes.zh_cn, Some(notes.en)))
            .unwrap_or_default();
        packages.push(Package {
            id: entry.id,
            name: entry.name,
            version: entry.version,
            platforms: entry.platforms,
            system_version: entry.system_version.ok_or_else(|| {
                failure("当前发布的插件未声明插件系统版本，暂时无法安装。请等待兼容版本发布。")
            })?,
            host_version_range: VersionReq::STAR,
            minimum_host_version: Some(entry.minimum_host_version),
            asset: item.asset,
            size: item.size,
            sha256: item.sha256,
            changes,
            changes_en,
        });
    }
    Ok(Manifest {
        schema_version: manifest.schema_version,
        release_tag: manifest.version,
        date: manifest.release_date,
        plugins: packages,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};

    fn batch() -> (Value, Vec<u8>) {
        let entries: Vec<_> = ["alpha", "beta", "gamma"]
            .iter()
            .enumerate()
            .map(|(index, slug)| {
                let id = format!("{}{slug}", crate::core::plugin::publisher::SOURCE.prefix);
                json!({
                    "id": id, "name": "插件", "nameEn": "Plugin", "description": "描述",
                    "version": "1.0.1", "systemVersion": "1.0",
                    "minimumHostVersion": if index == 0 { "0.0.0" } else { "0.1.1" },
                })
            })
            .collect();
        let archives: Vec<_> = entries
            .iter()
            .cloned()
            .map(|mut entry| {
                entry["asset"] = json!(format!(
                    "{}-1.0.1.islune-plugin",
                    entry["id"].as_str().unwrap()
                ));
                entry["size"] = json!(42);
                entry["sha256"] = json!("a".repeat(64));
                entry["changes"] = json!({"zh-CN": {"added": ["新增"], "fixed": [], "other": []},
                           "en": {"added": ["Added"], "fixed": [], "other": []}});
                entry
            })
            .collect();
        let catalog = serde_json::to_vec(&json!({
            "schemaVersion": 1, "releaseTag": "plugins-2026-12-13", "plugins": entries,
        }))
        .unwrap();
        let manifest = json!({
            "schemaVersion": 2, "version": "plugins-2026-12-13", "beta": false,
            "releaseDate": "2026-12-13", "officialCatalogSha256": hex::encode(Sha256::digest(&catalog)),
            "plugins": archives,
        });
        (manifest, catalog)
    }

    #[test]
    fn signed_catalog_metadata_controls_minimum_host_version() {
        let (manifest, catalog) = batch();
        let validated =
            parse_manifest(manifest, Some(&catalog), Some("plugins-2026-12-13")).unwrap();
        assert_eq!(validated.plugins.len(), 3);
        let unrestricted = &validated.plugins[0];
        assert!(unrestricted.supports_host(&Version::parse("0.0.0-beta.1").unwrap()));
        let bounded = &validated.plugins[1];
        assert!(!bounded.supports_host(&Version::new(0, 1, 0)));
        assert!(bounded.supports_host(&Version::parse("0.1.1-beta.1").unwrap()));
        assert!(bounded.supports_host(&Version::new(0, 1, 1)));
        assert_eq!(bounded.changes_en.as_ref().unwrap().added, ["Added"]);
    }

    #[test]
    fn signed_catalog_platforms_must_match_and_filter_each_device() {
        let (mut manifest, catalog) = batch();
        let mut catalog: Value = serde_json::from_slice(&catalog).unwrap();
        let parse = |mut manifest: Value, catalog: &Value| {
            let bytes = serde_json::to_vec(catalog).unwrap();
            manifest["officialCatalogSha256"] = json!(hex::encode(Sha256::digest(&bytes)));
            parse_manifest(manifest, Some(&bytes), None)
        };
        manifest["plugins"][0]["platforms"] = json!(["desktop"]);
        assert!(parse(manifest.clone(), &catalog).is_err());
        for doc in [&mut manifest, &mut catalog] {
            doc["plugins"][0]["platforms"] = json!(["desktop"]);
            doc["plugins"][1]["platforms"] = json!(["mobile"]);
        }
        let packages = parse(manifest.clone(), &catalog).unwrap().plugins;
        let host = Version::new(1, 0, 0);
        assert_eq!(
            packages[0].supports_host(&host),
            !cfg!(target_os = "android")
        );
        assert_eq!(
            packages[1].supports_host(&host),
            cfg!(target_os = "android")
        );
        assert!(packages[2].supports_host(&host));
        for invalid in [
            Value::Null,
            json!([]),
            json!(["mobile", "mobile"]),
            json!(["tablet"]),
        ] {
            for doc in [&mut manifest, &mut catalog] {
                doc["plugins"][0]["platforms"] = invalid.clone();
            }
            assert!(parse(manifest.clone(), &catalog).is_err());
        }
    }

    #[test]
    fn releases_without_system_versions_are_identified_but_never_offered() {
        let (mut manifest, catalog) = batch();
        let mut catalog: Value = serde_json::from_slice(&catalog).unwrap();
        for document in [&mut manifest, &mut catalog] {
            for item in document["plugins"].as_array_mut().unwrap() {
                item.as_object_mut().unwrap().remove("systemVersion");
            }
        }
        let bytes = serde_json::to_vec(&catalog).unwrap();
        manifest["officialCatalogSha256"] = json!(hex::encode(Sha256::digest(&bytes)));
        let result = parse_manifest(manifest, Some(&bytes), None);
        assert!(result.is_err_and(|error| error.message.contains("未声明插件系统版本")));
    }

    #[test]
    fn only_newer_compatible_versions_are_updates() {
        let (manifest, catalog) = batch();
        let release = parse_manifest(manifest, Some(&catalog), None).unwrap();
        let mut package = release.plugins[0].clone();
        assert!(!package.updates(&package.version));
        assert!(!package.updates(&Version::new(1, 0, 2)));
        assert!(package.updates(&Version::new(1, 0, 0)));
        package.system_version = "99.0".into();
        assert!(!package.supports_host(&Version::new(1, 0, 0)));
    }

    #[test]
    fn market_can_list_uninstalled_packages_and_rejects_wrong_assets_and_incompatible_hosts() {
        use super::super::{Asset, Release, market::listings};
        let (manifest, catalog) = batch();
        let parsed = parse_manifest(manifest, Some(&catalog), None).unwrap();
        let tag = parsed.release_tag.clone();
        let repo = &crate::core::plugin::publisher::SOURCE.repo;
        let assets = parsed
            .plugins
            .iter()
            .map(|p| Asset {
                name: p.asset.clone(),
                size: p.size,
                browser_download_url: format!(
                    "https://github.com/{repo}/releases/download/{tag}/{}",
                    p.asset
                )
                .parse()
                .unwrap(),
            })
            .collect();
        let mut release = Release {
            tag_name: tag,
            draft: false,
            prerelease: false,
            assets,
        };
        release.assets[2].size += 1;
        let entries = listings(parsed, &release, &Version::new(0, 1, 0));
        assert_eq!(entries.len(), 1);
        assert!(entries[0].0.id.ends_with("alpha"));
    }
    #[test]
    fn mismatched_catalog_or_archive_metadata_is_rejected() {
        let (mut manifest, mut catalog) = batch();
        catalog.push(b' ');
        assert!(parse_manifest(manifest.clone(), Some(&catalog), None).is_err());
        manifest["officialCatalogSha256"] = json!(hex::encode(Sha256::digest(&catalog)));
        manifest["plugins"][0]["version"] = json!("1.0.2");
        assert!(parse_manifest(manifest, Some(&catalog), None).is_err());
    }
}
