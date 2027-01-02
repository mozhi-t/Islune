use crate::core::error::{CoreError, CoreResult};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashSet;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Entrypoints {
    pub wasm: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub surface: Option<String>,
    pub ui: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mobile_ui: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub actions: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginManifest {
    pub id: String,
    pub name: String,
    pub version: String,
    pub api_version: String,
    pub system_version: String,
    #[serde(
        default,
        deserialize_with = "deserialize_platforms",
        skip_serializing_if = "Option::is_none"
    )]
    pub platforms: Option<Vec<Platform>>,
    pub db_namespace: String,
    pub entrypoints: Entrypoints,
    pub permissions: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub plugin_data: Option<PluginDataPreset>,
    #[serde(default)]
    pub contributes: Value,
    pub description: Option<String>,
    pub author: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PluginDataPreset {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub download_all: Option<bool>,
}

pub fn invalid(message: impl Into<String>) -> CoreError {
    CoreError::new("INVALID_PLUGIN", message)
}

pub fn safe_relative_path(name: &str) -> CoreResult<()> {
    if name.is_empty() || name.len() > 240 || name.contains(['\\', ':', '\0']) {
        return Err(invalid("插件包含不安全的文件路径"));
    }
    for segment in name.split('/') {
        if segment.is_empty() || segment == "." || segment == ".." || segment.ends_with(['.', ' '])
        {
            return Err(invalid("插件文件路径不可包含绝对路径、空段或父级路径"));
        }
        let stem = segment
            .split('.')
            .next()
            .unwrap_or_default()
            .to_ascii_uppercase();
        if [
            "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7",
            "COM8", "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
        ]
        .contains(&stem.as_str())
            || segment
                .chars()
                .any(|c| c.is_control() || ['<', '>', '"', '|', '?', '*'].contains(&c))
        {
            return Err(invalid("插件文件路径包含系统保留名称"));
        }
    }
    Ok(())
}

static MANIFEST_SCHEMA: std::sync::LazyLock<Value> = std::sync::LazyLock::new(|| {
    serde_json::from_str(include_str!(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../../packages/plugin-protocol/schemas/manifest.schema.json"
    )))
    .expect("bundled manifest schema")
});
static SCHEMA: std::sync::LazyLock<jsonschema::Validator> = std::sync::LazyLock::new(|| {
    jsonschema::validator_for(&MANIFEST_SCHEMA).expect("valid manifest schema")
});

pub(crate) fn supports_system(version: &str) -> bool {
    MANIFEST_SCHEMA["properties"]["systemVersion"]["enum"]
        .as_array()
        .is_some_and(|versions| versions.iter().any(|v| v == version))
}

pub(crate) fn valid_id(id: &str) -> bool {
    static VALIDATOR: std::sync::LazyLock<jsonschema::Validator> = std::sync::LazyLock::new(|| {
        jsonschema::validator_for(&MANIFEST_SCHEMA["properties"]["id"])
            .expect("valid plugin id schema")
    });
    VALIDATOR.is_valid(&Value::String(id.into()))
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Platform {
    Desktop,
    Mobile,
}

// A missing field means both devices. An explicit null, empty array or duplicate
// is invalid in the package, its catalog listing and its signed release manifest.
pub fn deserialize_platforms<'de, D>(deserializer: D) -> Result<Option<Vec<Platform>>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let targets = Vec::<Platform>::deserialize(deserializer)?;
    match targets.as_slice() {
        [_] | [Platform::Desktop, Platform::Mobile] | [Platform::Mobile, Platform::Desktop] => {
            Ok(Some(targets))
        }
        _ => Err(serde::de::Error::custom("请选择一个或两个不同的支持平台")),
    }
}

pub fn supports_platform(platforms: Option<&[Platform]>) -> bool {
    let current = if cfg!(target_os = "android") {
        Platform::Mobile
    } else {
        Platform::Desktop
    };
    platforms.is_none_or(|supported| supported.contains(&current))
}

impl PluginManifest {
    pub fn parse(bytes: &[u8]) -> CoreResult<Self> {
        if bytes.len() > 256 * 1024 {
            return Err(invalid("插件清单超过大小限制"));
        }
        let value: Value = serde_json::from_slice(bytes)?;
        let validator = &*SCHEMA;
        if !validator.is_valid(&value) {
            let errors = validator
                .iter_errors(&value)
                .take(3)
                .map(|e| e.to_string())
                .collect::<Vec<_>>();
            return Err(invalid(format!("插件清单格式错误：{}", errors.join("; "))));
        }
        let manifest: Self = serde_json::from_value(value)?;
        if manifest.permissions.iter().collect::<HashSet<_>>().len() != manifest.permissions.len() {
            return Err(invalid("插件权限不可重复声明"));
        }
        semver::Version::parse(&manifest.version)
            .map_err(|_| invalid("插件版本不符合语义化版本格式"))?;
        safe_relative_path(&manifest.entrypoints.wasm)?;
        if manifest.entrypoints.surface.is_some() && manifest.entrypoints.ui.is_none() {
            return Err(invalid("嵌入界面需要声明系统版本和 UI 入口"));
        }
        if let Some(path) = &manifest.entrypoints.mobile_ui {
            safe_relative_path(path)?;
            if manifest.entrypoints.ui.is_none() {
                return Err(invalid("移动页面需要默认 UI 入口"));
            }
        }
        if let Some(path) = &manifest.entrypoints.ui {
            safe_relative_path(path)?;
            if manifest.entrypoints.surface.is_some()
                && (!path.ends_with(".html")
                    || !path
                        .strip_suffix(".html")
                        .unwrap_or_default()
                        .split('/')
                        .all(|part| {
                            !part.is_empty()
                                && part.bytes().all(|ch| {
                                    ch.is_ascii_alphanumeric() || matches!(ch, b'_' | b'-')
                                })
                        }))
            {
                return Err(invalid("Embedded surfaces require an HTML entry under ui/"));
            }
            if !path.starts_with("ui/") {
                return Err(invalid("插件页面入口必须位于 ui/ 目录内"));
            }
        }
        if manifest.id.starts_with("app.islune.") || manifest.db_namespace.starts_with("core") {
            return Err(invalid("第三方插件不可使用保留或核心命名空间"));
        }
        let mut ids = HashSet::new();
        if let Some(groups) = manifest.contributes.as_object() {
            for items in groups.values().filter_map(Value::as_array) {
                for contribution in items {
                    let id = contribution["id"]
                        .as_str()
                        .ok_or_else(|| invalid("扩展项缺少 ID"))?;
                    if !ids.insert(id) {
                        return Err(invalid("插件扩展项 ID 必须唯一"));
                    }
                    if let Some(path) = contribution["mobilePath"].as_str() {
                        safe_relative_path(path)?;
                        if manifest.entrypoints.ui.is_none() {
                            return Err(invalid("移动页面需要默认 UI 入口"));
                        }
                    }
                    if let Some(path) = contribution.get("path").and_then(Value::as_str) {
                        safe_relative_path(path)?;
                    }
                }
            }
            if let Some(resources) = groups.get("resources").and_then(Value::as_array) {
                for resource in resources {
                    let append = resource["actions"]
                        .as_array()
                        .is_some_and(|actions| actions.iter().any(|action| action == "append"));
                    if append != resource.get("appendFields").is_some() {
                        return Err(invalid("资源追加动作和追加字段必须一起声明"));
                    }
                }
            }
            if let Some(sidebar) = groups.get("sidebar").and_then(Value::as_array) {
                for item in sidebar {
                    let target = item["pageId"]
                        .as_str()
                        .ok_or_else(|| invalid("侧边栏入口缺少 pageId"))?;
                    let found = groups
                        .get("pages")
                        .and_then(Value::as_array)
                        .is_some_and(|pages| pages.iter().any(|p| p["id"] == target));
                    if !found {
                        return Err(invalid("侧边栏引用了未声明的页面"));
                    }
                }
            }
        }
        Ok(manifest)
    }

    pub fn permits_entrypoint(&self, name: &str) -> bool {
        matches!(name, "activate" | "deactivate" | "handle_event")
            || self.entrypoints.actions.iter().any(|action| action == name)
            || self.contributes.as_object().is_some_and(|groups| {
                groups
                    .values()
                    .filter_map(Value::as_array)
                    .flatten()
                    .any(|c| c["entrypoint"] == name)
            })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rejects_escape_and_windows_aliases() {
        for path in [
            "../outside",
            "/root",
            "C:/root",
            "a\\b",
            "CON.json",
            "ui/../x",
            "ui/a.",
            "x//y",
            "a:stream",
        ] {
            assert!(safe_relative_path(path).is_err(), "{path}");
        }
        assert!(safe_relative_path("ui/assets/main.js").is_ok());
    }
    #[test]
    fn mobile_pages_require_safe_fallback_and_mobile_entrypoints() {
        let mut manifest = serde_json::json!({
            "id":"org.example.journal","name":"Journal","version":"1.0.0","apiVersion":"1.x","systemVersion":"1.0",
            "dbNamespace":"journal","entrypoints":{"wasm":"engine.wasm","ui":"ui/index.html","mobileUi":"ui/mobile.html"},
            "contributes":{"pages":[{"id":"reports","name":"Reports","mobilePath":"ui/reports/index.html"}]},
            "permissions":["storage.own"],"platforms":["mobile"]
        });
        let parse = |value: &Value| PluginManifest::parse(&serde_json::to_vec(value).unwrap());
        let valid = parse(&manifest).unwrap();
        assert_eq!(
            valid.entrypoints.mobile_ui.as_deref(),
            Some("ui/mobile.html")
        );
        assert_eq!(
            supports_platform(valid.platforms.as_deref()),
            cfg!(target_os = "android")
        );
        assert!(supports_platform(None));
        for invalid in [
            "https://example.org/mobile.html",
            "ui/../x.html",
            "mobile.html",
            "ui/x.js",
            "ui/nul.html",
        ] {
            manifest["entrypoints"]["mobileUi"] = invalid.into();
            assert!(parse(&manifest).is_err(), "{invalid}");
        }
        manifest["entrypoints"]
            .as_object_mut()
            .unwrap()
            .remove("mobileUi");
        manifest["contributes"]["pages"][0]["mobilePath"] = "ui/../outside.html".into();
        assert!(parse(&manifest).is_err());
        manifest["contributes"]["pages"][0]["mobilePath"] = "ui/pages/reports.html".into();
        assert!(parse(&manifest).is_ok());
        manifest["entrypoints"]
            .as_object_mut()
            .unwrap()
            .remove("ui");
        assert!(parse(&manifest).is_err());
    }

    #[test]
    fn append_requires_an_explicit_field_list() {
        let mut manifest = serde_json::json!({
            "id":"org.example.journal","name":"Journal","version":"1.0.0","apiVersion":"1.x","systemVersion":"1.0",
            "dbNamespace":"journal","entrypoints":{"wasm":"engine.wasm"},"permissions":["storage.own"],
            "contributes":{"resources":[{"id":"journal","name":"Journal","type":"logs","table":"logs","actions":["append"]}]}
        });
        let parse = |v: &Value| PluginManifest::parse(&serde_json::to_vec(v).unwrap());
        assert!(parse(&manifest).is_err());
        manifest["contributes"]["resources"][0]["appendFields"] = serde_json::json!(["entries"]);
        assert!(parse(&manifest).is_ok());
        manifest["contributes"]["resources"][0]["actions"] = serde_json::json!(["create"]);
        assert!(parse(&manifest).is_err());
    }

    #[test]
    fn rejects_undeclared_fields_and_permissions() {
        let mut value = serde_json::json!({"id":"com.example.focus","name":"Focus","version":"1.0.0","apiVersion":"1.x","systemVersion":"1.0","dbNamespace":"focus","entrypoints":{"wasm":"engine.wasm"},"permissions":["storage.own"],"contributes":{}});
        assert!(PluginManifest::parse(&serde_json::to_vec(&value).unwrap()).is_ok());
        value["permissions"] = serde_json::json!(["filesystem.all"]);
        assert!(PluginManifest::parse(&serde_json::to_vec(&value).unwrap()).is_err());
        value["permissions"] = serde_json::json!([]);
        value["official"] = Value::Bool(true);
        assert!(PluginManifest::parse(&serde_json::to_vec(&value).unwrap()).is_err());
    }
}
