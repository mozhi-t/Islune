use super::{
    manifest::{PluginManifest, invalid, safe_relative_path},
    publisher,
};
use crate::core::{
    database::cipher,
    error::{CoreError, CoreResult},
};
use base64::{Engine, engine::general_purpose::STANDARD};
use ed25519_dalek::{Signature, VerifyingKey};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, HashSet},
    fs::{self, File},
    io::{Read, Write},
    path::Path,
};

pub const MAX_ARCHIVE_BYTES: u64 = 64 * 1024 * 1024;
pub const MAX_EXPANDED_BYTES: u64 = 128 * 1024 * 1024;
const MAX_FILE_BYTES: u64 = 64 * 1024 * 1024;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PackageInspection {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub previous_permissions: Option<Vec<String>>,
    pub manifest: PluginManifest,
    pub sha256: String,
    pub signature: String,
    #[serde(skip)]
    pub(crate) signer_key: Option<String>,
    pub managed: bool,
    pub files: usize,
    pub expanded_bytes: u64,
    pub warnings: Vec<String>,
}

#[derive(Debug)]
pub struct PreparedPackage {
    pub inspection: PackageInspection,
    pub(crate) receipt: crate::core::database::PackageReceipt,
    pub schema: Value,
    pub settings: Option<Value>,
    pub staging: tempfile::TempDir,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct PackageSignature {
    algorithm: String,
    key_id: String,
    files: BTreeMap<String, String>,
    signature: String,
}

pub fn prepare(
    path: &Path,
    staging_root: &Path,
    trusted_keys: &BTreeMap<String, String>,
    developer_mode: bool,
) -> CoreResult<PreparedPackage> {
    let metadata = fs::metadata(path)?;
    if metadata.len() > MAX_ARCHIVE_BYTES {
        return Err(invalid("插件安装包超过 64 MiB 限制"));
    }
    let bytes = fs::read(path)?;
    let checksum = hex::encode(Sha256::digest(&bytes));
    prepare_bytes(&bytes, checksum, staging_root, trusted_keys, developer_mode)
}

pub(super) fn catalog_manifest(path: &Path) -> CoreResult<PluginManifest> {
    let file = File::open(path)?;
    if file.metadata()?.len() > MAX_ARCHIVE_BYTES {
        return Err(invalid("插件安装包超过 64 MiB 限制"));
    }
    let mut zip =
        zip::ZipArchive::new(file).map_err(|_| invalid("文件不是有效的插件 ZIP 安装包"))?;
    if zip.len() > 4096 {
        return Err(invalid("插件文件数量无效"));
    }
    let manifest = zip
        .by_name("manifest.json")
        .map_err(|_| invalid("插件包缺少清单"))?;
    let mut bytes = Vec::new();
    manifest.take(256 * 1024 + 1).read_to_end(&mut bytes)?;
    PluginManifest::parse(&bytes)
}

fn prepare_bytes(
    bytes: &[u8],
    checksum: String,
    staging_root: &Path,
    trusted_keys: &BTreeMap<String, String>,
    developer_mode: bool,
) -> CoreResult<PreparedPackage> {
    fs::create_dir_all(staging_root)?;
    let staging = tempfile::Builder::new()
        .prefix("plugin-")
        .tempdir_in(staging_root)?;
    let mut zip = zip::ZipArchive::new(std::io::Cursor::new(bytes))
        .map_err(|_| invalid("文件不是有效的插件 ZIP 安装包"))?;
    if zip.len() > 4096 || zip.is_empty() {
        return Err(invalid("插件文件数量无效"));
    }
    let mut names = HashSet::new();
    let mut checksums = BTreeMap::new();
    let mut expanded = 0u64;
    for index in 0..zip.len() {
        let mut item = zip
            .by_index(index)
            .map_err(|_| invalid("插件压缩文件损坏或已加密"))?;
        let raw = item.name().to_string();
        let name = raw.trim_end_matches('/');
        safe_relative_path(name)?;
        if item.unix_mode().is_some_and(|m| {
            m & 0o170000 != 0 && m & 0o170000 != 0o100000 && m & 0o170000 != 0o040000
        }) {
            return Err(invalid("插件包不可包含符号链接或特殊文件"));
        }
        if !names.insert(name.to_lowercase()) {
            return Err(invalid("插件包含重名文件或大小写冲突"));
        }
        if item.size() > MAX_FILE_BYTES {
            return Err(invalid("插件单文件超过大小限制"));
        }
        expanded = expanded
            .checked_add(item.size())
            .ok_or_else(|| invalid("插件大小溢出"))?;
        if expanded > MAX_EXPANDED_BYTES {
            return Err(invalid("插件解压后超过 128 MiB 限制"));
        }
        let destination = staging.path().join(name);
        if item.is_dir() {
            fs::create_dir_all(&destination)?;
            continue;
        }
        if let Some(parent) = destination.parent() {
            fs::create_dir_all(parent)?;
        }
        let mut data = Vec::with_capacity((item.size().min(MAX_FILE_BYTES)) as usize);
        (&mut item)
            .take(MAX_FILE_BYTES + 1)
            .read_to_end(&mut data)
            .map_err(|_| invalid("插件文件解压或完整性校验失败"))?;
        if data.len() as u64 != item.size() {
            return Err(invalid("插件文件大小不匹配"));
        }
        checksums.insert(name.to_string(), hex::encode(Sha256::digest(&data)));
        write_staged_file(&destination, &data)?;
    }
    inspect_staging(
        staging,
        checksums,
        expanded,
        checksum,
        trusted_keys,
        developer_mode,
    )
}

// Copy only the files covered by the original installation receipt.
pub(super) fn prepare_cached(
    directory: &Path,
    receipt: &crate::core::database::PackageReceipt,
    staging_root: &Path,
    trusted_keys: &BTreeMap<String, String>,
    developer_mode: bool,
) -> CoreResult<PreparedPackage> {
    let root = directory.canonicalize()?;
    if fs::symlink_metadata(directory)?.file_type().is_symlink() {
        return Err(invalid("插件缓存目录不能为符号链接"));
    }
    let read_file = |name: &str, limit: u64| -> CoreResult<Vec<u8>> {
        safe_relative_path(name)?;
        let path = root.join(name).canonicalize()?;
        if !path.starts_with(&root) || !path.is_file() {
            return Err(invalid("缓存文件不在插件目录内"));
        }
        let mut bytes = Vec::new();
        File::open(path)?.take(limit + 1).read_to_end(&mut bytes)?;
        if bytes.len() as u64 > limit {
            return Err(invalid("插件缓存文件过大"));
        }
        Ok(bytes)
    };
    let files = &receipt.files;
    if files.len() > 4096 || files.is_empty() {
        return Err(invalid("插件文件数量无效"));
    }
    let staging = tempfile::Builder::new()
        .prefix("restore-")
        .tempdir_in(staging_root)?;
    let mut total = 0u64;
    let mut names = HashSet::new();
    let mut checksums = BTreeMap::new();
    for (name, expected) in files {
        if !names.insert(name.to_lowercase()) {
            return Err(invalid("插件缓存文件重名"));
        }
        let data = read_file(name, MAX_FILE_BYTES.min(MAX_EXPANDED_BYTES - total))?;
        total += data.len() as u64;
        let digest = hex::encode(Sha256::digest(&data));
        if &digest != expected {
            return Err(invalid("离线插件文件与安装记录不符"));
        }
        let path = staging.path().join(name);
        fs::create_dir_all(path.parent().unwrap())?;
        write_staged_file(&path, &data)?;
        checksums.insert(name.clone(), digest);
    }
    // An unsigned package can only be recovered against a receipt recorded at explicit install.
    let digest = hex::encode(Sha256::digest(serde_json::to_vec(&checksums)?));
    inspect_staging(
        staging,
        checksums,
        total,
        digest,
        trusted_keys,
        developer_mode,
    )
}

fn inspect_staging(
    staging: tempfile::TempDir,
    checksums: BTreeMap<String, String>,
    expanded: u64,
    checksum: String,
    trusted_keys: &BTreeMap<String, String>,
    developer_mode: bool,
) -> CoreResult<PreparedPackage> {
    let manifest = PluginManifest::parse(&fs::read(staging.path().join("manifest.json"))?)?;
    if !super::manifest::supports_platform(manifest.platforms.as_deref()) {
        return Err(invalid("此插件尚不支持当前设备"));
    }
    let wasm = fs::read(staging.path().join(&manifest.entrypoints.wasm))?;
    if !wasm.starts_with(b"\0asm\x01\0\0\0") {
        return Err(invalid("插件逻辑入口不是有效的 WebAssembly 模块"));
    }
    if [&manifest.entrypoints.ui, &manifest.entrypoints.mobile_ui]
        .into_iter()
        .flatten()
        .any(|ui| !staging.path().join(ui).is_file())
    {
        return Err(invalid("插件页面入口文件不存在"));
    }
    if let Some(groups) = manifest.contributes.as_object() {
        for item in groups.values().filter_map(Value::as_array).flatten() {
            if ["path", "mobilePath"]
                .iter()
                .filter_map(|key| item[*key].as_str())
                .any(|path| !staging.path().join(path).is_file())
            {
                return Err(invalid("插件扩展入口文件不存在"));
            }
        }
    }
    let reserved_identity = publisher::owns(&manifest.id);
    let settings_path = staging.path().join("settings.json");
    let settings = if settings_path.exists() {
        let metadata = fs::metadata(&settings_path)?;
        if !metadata.is_file() || metadata.len() > 128 * 1024 {
            return Err(invalid("插件设置声明无效"));
        }
        Some(crate::core::database::settings::declaration(
            &fs::read(&settings_path)?,
            &manifest.entrypoints.actions,
        )?)
    } else {
        None
    };
    let schema_path = staging.path().join("database/schema.json");
    let schema = if schema_path.is_file() {
        if fs::metadata(&schema_path)?.len() > 256 * 1024 {
            return Err(invalid("插件数据库声明过大"));
        }
        serde_json::from_slice(&fs::read(schema_path)?)?
    } else {
        json!({"schemaVersion":1,"tables":[]})
    };
    let layout = crate::core::database::schema::normalize_schema(&schema)?;
    if !layout.migrations.is_empty() && manifest.system_version == "1.0" {
        return Err(invalid("数据库迁移需要插件系统 1.1 或更高版本"));
    }
    if manifest.system_version != "1.0"
        && layout.procedures.contains_key("upgradeRecord")
        && layout.migrations.is_empty()
    {
        return Err(invalid("upgradeRecord 需要声明 migrations"));
    }
    if (!layout.tables.is_empty()
        || !layout.migrations.is_empty()
        || layout.exports().next().is_some())
        && !manifest.permissions.iter().any(|p| p == "storage.own")
    {
        return Err(invalid("数据库声明需要 storage.own 权限"));
    }
    let signature_path = staging.path().join("signature.json");
    let mut warnings = vec![];
    let (signature, signer_key) = if signature_path.is_file() {
        let signature_error = |message| {
            if reserved_identity {
                publisher::signature_error(message)
            } else {
                invalid(message)
            }
        };
        let signed: PackageSignature = serde_json::from_slice(&fs::read(signature_path)?)?;
        if reserved_identity && !publisher::pinned_id(&signed.key_id) {
            return Err(publisher::signature_error(
                "目录插件必须使用目录发布密钥签名",
            ));
        }
        if signed.algorithm != "Ed25519" {
            return Err(signature_error("不支持此插件签名算法"));
        }
        if signed.files.len() + 1 != checksums.len()
            || signed.files.contains_key("signature.json")
            || signed
                .files
                .iter()
                .any(|(name, digest)| checksums.get(name) != Some(digest))
        {
            return Err(signature_error("插件签名文件清单不匹配"));
        }
        let encoded = if signed.key_id == publisher::SOURCE.key_id {
            publisher::SOURCE.public_key.trim()
        } else if signed.key_id == publisher::DEVELOPMENT_KEY_ID {
            if !reserved_identity {
                return Err(invalid("开发签名仅适用于官方插件"));
            }
            if !developer_mode {
                return Err(signature_error("此插件使用开发签名，请先开启开发者模式"));
            }
            publisher::DEVELOPMENT_PUBLIC_KEY
        } else {
            trusted_keys
                .get(&signed.key_id)
                .map(String::as_str)
                .ok_or_else(|| CoreError::new("UNTRUSTED_SIGNER", "插件签名者尚未被信任"))?
        };
        let key_bytes: [u8; 32] = STANDARD
            .decode(encoded)
            .map_err(|_| invalid("签名公钥格式无效"))?
            .try_into()
            .map_err(|_| invalid("签名公钥长度无效"))?;
        let key = VerifyingKey::from_bytes(&key_bytes).map_err(|_| invalid("签名公钥无效"))?;
        let signature = Signature::from_slice(
            &STANDARD
                .decode(&signed.signature)
                .map_err(|_| signature_error("插件签名格式无效"))?,
        )
        .map_err(|_| signature_error("插件签名长度无效"))?;
        key.verify_strict(&serde_json::to_vec(&signed.files)?, &signature)
            .map_err(|_| signature_error("插件签名验证失败，文件可能被篡改"))?;
        (
            format!("verified:{}", signed.key_id),
            Some(encoded.to_owned()),
        )
    } else {
        warnings.push("此插件未签名；仅安装您信任来源的插件".into());
        ("unsigned".into(), None)
    };
    let managed = reserved_identity && signer_key.is_some();
    if publisher::reserved(&manifest.id) && !managed {
        return Err(publisher::signature_error(
            "目录插件必须使用目录发布密钥签名",
        ));
    }
    let file_count = checksums.len() - usize::from(checksums.contains_key("signature.json"));
    Ok(PreparedPackage {
        receipt: crate::core::database::PackageReceipt {
            signature: signature.clone(),
            signer_key: signer_key.clone(),
            files: checksums,
        },
        inspection: PackageInspection {
            previous_permissions: None,
            manifest,
            sha256: checksum,
            signature,
            managed,
            signer_key,
            files: file_count,
            expanded_bytes: expanded,
            warnings,
        },
        schema,
        settings,
        staging,
    })
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallJournal {
    pub id: String,
    pub version: String,
    pub old_exists: bool,
    pub rollback_name: String,
    pub operation: String,
}

fn write_staged_file(path: &Path, bytes: &[u8]) -> CoreResult<()> {
    let mut file = File::create(path)?;
    file.write_all(bytes)?;
    file.sync_all()?;
    cipher::sync_parent(path)
}

// Recovery reads only complete .json files. Never truncate a pending operation,
// even if another process manages to start an install for the same package.
pub fn write_journal(path: &Path, journal: &InstallJournal) -> CoreResult<()> {
    let directory = path.parent().ok_or_else(|| invalid("插件恢复目录无效"))?;
    let mut file = tempfile::NamedTempFile::new_in(directory)?;
    file.write_all(&serde_json::to_vec(journal)?)?;
    file.as_file().sync_all()?;
    cipher::publish(file, path, false)
}

pub fn remove_journal(path: &Path) -> CoreResult<()> {
    fs::remove_file(path)?;
    cipher::sync_parent(path)
}

// Commit directory changes before the corresponding SQLite commit, and finish
// rollback moves before dropping the recovery record.
pub fn move_entry(source: &Path, destination: &Path) -> CoreResult<()> {
    #[cfg(windows)]
    cipher::move_file(source, destination, false)?;
    #[cfg(not(windows))]
    fs::rename(source, destination)?;
    cipher::sync_parent(destination)?;
    cipher::sync_parent(source)
}

pub fn safe_remove_directory(root: &Path, target: &Path) -> CoreResult<()> {
    if !target.exists() {
        return Ok(());
    }
    // The manager builds paths from a canonical root. Never delete through
    // a redirected cache or rollback path, even if it points to another plugin.
    if target == root || !target.starts_with(root) || target.canonicalize()? != target {
        return Err(invalid("插件清理路径超出安装目录"));
    }
    fs::remove_dir_all(target)?;
    cipher::sync_parent(target)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Cursor, Write};
    fn archive(name: &str, symlink: bool) -> Vec<u8> {
        let mut writer = zip::ZipWriter::new(Cursor::new(Vec::new()));
        let options = zip::write::SimpleFileOptions::default();
        if symlink {
            writer.add_symlink(name, "../outside", options).unwrap();
        } else {
            writer.start_file(name, options).unwrap();
            writer.write_all(b"evil").unwrap();
        }
        writer.finish().unwrap().into_inner()
    }
    #[test]
    fn zip_slip_symlinks_and_windows_streams_are_rejected() {
        let temp = tempfile::tempdir().unwrap();
        for (name, symlink) in [
            ("../escape", false),
            ("C:/escape", false),
            ("ui\\escape", false),
            ("safe:stream", false),
            ("symlink", true),
        ] {
            assert!(
                prepare_bytes(
                    &archive(name, symlink),
                    "hash".into(),
                    temp.path(),
                    &BTreeMap::new(),
                    false,
                )
                .is_err(),
                "{name}"
            );
        }
        assert!(!temp.path().parent().unwrap().join("escape").exists());
    }
    #[test]
    fn rejects_case_collisions() {
        let mut writer = zip::ZipWriter::new(Cursor::new(Vec::new()));
        writer
            .start_file("manifest.json", zip::write::SimpleFileOptions::default())
            .unwrap();
        writer.write_all(b"{}").unwrap();
        writer
            .start_file("MANIFEST.JSON", zip::write::SimpleFileOptions::default())
            .unwrap();
        writer.write_all(b"{}").unwrap();
        let bytes = writer.finish().unwrap().into_inner();
        let temp = tempfile::tempdir().unwrap();
        assert!(
            prepare_bytes(&bytes, "hash".into(), temp.path(), &BTreeMap::new(), false).is_err()
        );
    }

    #[test]
    fn signatures_require_a_trusted_key_and_cover_every_file() {
        use ed25519_dalek::{Signer, SigningKey};
        let key = SigningKey::from_bytes(&[7u8; 32]);
        let manifest=serde_json::to_vec(&json!({"id":"com.example.signed","name":"Signed","version":"1.0.0","apiVersion":"1.x","systemVersion":"1.0","dbNamespace":"signed","entrypoints":{"wasm":"engine.wasm"},"permissions":[],"contributes":{}})).unwrap();
        let wasm = b"\0asm\x01\0\0\0".to_vec();
        let mut files = BTreeMap::new();
        files.insert(
            "manifest.json".to_string(),
            hex::encode(Sha256::digest(&manifest)),
        );
        files.insert(
            "engine.wasm".to_string(),
            hex::encode(Sha256::digest(&wasm)),
        );
        let signature = key.sign(&serde_json::to_vec(&files).unwrap());
        let signed = json!({"algorithm":"Ed25519","keyId":"example","files":files,"signature":STANDARD.encode(signature.to_bytes())});
        let package = |tamper: bool| {
            let mut writer = zip::ZipWriter::new(Cursor::new(Vec::new()));
            let options = zip::write::SimpleFileOptions::default();
            for (name, bytes) in [
                ("manifest.json", manifest.clone()),
                ("engine.wasm", wasm.clone()),
                ("signature.json", serde_json::to_vec(&signed).unwrap()),
            ] {
                writer.start_file(name, options).unwrap();
                writer.write_all(&bytes).unwrap();
            }
            if tamper {
                writer.start_file("extra.txt", options).unwrap();
                writer.write_all(b"unsigned extra").unwrap();
            }
            writer.finish().unwrap().into_inner()
        };
        let temp = tempfile::tempdir().unwrap();
        assert_eq!(
            prepare_bytes(
                &package(false),
                "hash".into(),
                temp.path(),
                &BTreeMap::new(),
                false,
            )
            .unwrap_err()
            .code,
            "UNTRUSTED_SIGNER"
        );
        let trust = BTreeMap::from([(
            "example".into(),
            STANDARD.encode(key.verifying_key().to_bytes()),
        )]);
        assert_eq!(
            prepare_bytes(&package(false), "hash".into(), temp.path(), &trust, false)
                .unwrap()
                .inspection
                .signature,
            "verified:example"
        );
        assert!(prepare_bytes(&package(true), "hash".into(), temp.path(), &trust, false).is_err());
        let original =
            prepare_bytes(&package(false), "hash".into(), temp.path(), &trust, false).unwrap();
        let cached = original.staging.path();
        fs::write(cached.join("extra.js"), "unexpected").unwrap();
        let restored =
            prepare_cached(cached, &original.receipt, temp.path(), &trust, false).unwrap();
        assert_eq!(restored.inspection.signature, "verified:example");
        assert!(!restored.staging.path().join("extra.js").exists());
        fs::write(cached.join("engine.wasm"), b"\0asm\x01\0\0\0altered").unwrap();
        assert!(prepare_cached(cached, &original.receipt, temp.path(), &trust, false).is_err());
    }
}
