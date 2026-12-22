use super::manifest::{PluginManifest, invalid};
use crate::core::error::CoreResult;
use serde_json::{Value, json};
use std::collections::HashMap;

#[derive(Default)]
pub struct ContributionRegistry {
    manifests: HashMap<String, PluginManifest>,
}

impl ContributionRegistry {
    pub fn register(&mut self, manifest: PluginManifest) {
        self.manifests.insert(manifest.id.clone(), manifest);
    }
    pub fn unregister(&mut self, id: &str) {
        self.manifests.remove(id);
    }
    pub fn wasm_entry(&self, id: &str, entrypoint: &str) -> Option<(String, bool)> {
        let manifest = self.manifests.get(id)?;
        manifest.permits_entrypoint(entrypoint).then(|| {
            let is_ui = manifest.contributes.as_object().is_some_and(|groups| {
                ["widgets", "settings", "pages"].iter().any(|kind| {
                    groups
                        .get(*kind)
                        .and_then(Value::as_array)
                        .is_some_and(|items| items.iter().any(|i| i["entrypoint"] == entrypoint))
                })
            });
            (manifest.entrypoints.wasm.clone(), is_ui)
        })
    }

    pub fn has_page(&self, path: &str) -> bool {
        self.manifests.iter().any(|(id, m)| {
            m.contributes["pages"].as_array().is_some_and(|pages| {
                pages.iter().any(|entry| {
                    let Some(page) = entry["id"].as_str() else {
                        return false;
                    };
                    path == format!("/plugin/{id}/{page}")
                        || (m.entrypoints.surface.as_deref() == Some("embedded")
                            && path == format!("/{page}"))
                })
            })
        })
    }

    pub fn contributions(&self) -> Value {
        let mut output = serde_json::Map::new();
        for (id, manifest) in &self.manifests {
            if let Some(groups) = manifest.contributes.as_object() {
                for (kind, items) in groups {
                    if let Some(items) = items.as_array() {
                        let target = output.entry(kind.clone()).or_insert_with(|| json!([]));
                        if let Some(array) = target.as_array_mut() {
                            array.extend(items.iter().map(|item| {
                                let mut item = item.clone();
                                item["pluginId"] = json!(id);
                                item
                            }));
                        }
                    }
                }
            }
        }
        Value::Object(output)
    }
    pub fn validate_registration(
        &self,
        plugin: &str,
        kind: &str,
        payload: &Value,
    ) -> CoreResult<Value> {
        let manifest = self
            .manifests
            .get(plugin)
            .ok_or_else(|| invalid("插件未注册"))?;
        let id = payload["id"]
            .as_str()
            .ok_or_else(|| invalid("扩展注册缺少 ID"))?;
        if manifest.contributes[kind]
            .as_array()
            .is_some_and(|items| items.iter().any(|item| item["id"] == id))
        {
            Ok(json!({ "id": id, "registered": true }))
        } else {
            Err(invalid("插件只能注册清单中已声明的扩展项"))
        }
    }
}

pub fn validate_ui(value: &Value) -> CoreResult<()> {
    let mut remaining = 512usize;
    validate_node(value, 0, &mut remaining)
}

fn validate_node(node: &Value, depth: usize, remaining: &mut usize) -> CoreResult<()> {
    if depth > 16 || *remaining == 0 {
        return Err(invalid("插件界面超过层级或节点限制"));
    }
    *remaining -= 1;
    let object = node
        .as_object()
        .ok_or_else(|| invalid("插件界面节点必须是对象"))?;
    if object
        .keys()
        .any(|k| !["type", "id", "props", "children", "action"].contains(&k.as_str()))
    {
        return Err(invalid("插件界面节点包含不支持的属性"));
    }
    let component = node["type"]
        .as_str()
        .ok_or_else(|| invalid("插件界面缺少组件类型"))?;
    let allowed: &[&str] = match component {
        "Text" => &["text", "variant", "muted"],
        "Icon" => &["name", "label"],
        "Button" => &["text", "variant", "disabled"],
        "Badge" => &["text", "tone"],
        "Card" => &["title", "description"],
        "List" => &["emptyText"],
        "Progress" => &["value", "max", "label"],
        "Input" => &[
            "label",
            "value",
            "placeholder",
            "inputType",
            "min",
            "max",
            "step",
        ],
        "Select" => &["label", "value", "options"],
        "Checkbox" => &["label", "checked"],
        "Chart" => &["labels", "values", "chartType"],
        "Layout" => &["direction", "gap", "align"],
        "Field" => &["label", "hint"],
        "Empty" => &["title", "description"],
        "Surface" | "ActionGroup" | "DialogFooter" => &[],
        "ActionButton" => &["text", "label"],
        "Switch" => &["label", "checked", "disabled"],
        "IconButton" => &["text", "label", "variant", "disabled"],
        "Slider" => &["label", "value", "min", "max", "step", "disabled"],
        "Dialog" => &["open", "title", "description", "size"],
        "FloatingMenu" => &["open", "anchorId", "label", "placement", "layout"],
        "FloatingMenuItem" => &["text", "label", "disabled", "checked", "closeOnSelect"],
        "FloatingMenuSeparator" => &[],
        _ => return Err(invalid("插件使用了未允许的界面组件")),
    };
    if let Some(props) = node.get("props") {
        let props = props
            .as_object()
            .ok_or_else(|| invalid("组件属性必须是对象"))?;
        if props.keys().any(|key| !allowed.contains(&key.as_str())) {
            return Err(invalid("组件包含未允许的属性"));
        }
        if component == "Input"
            && ["min", "max", "step"]
                .iter()
                .any(|key| props.contains_key(*key))
            && (props.get("inputType").and_then(Value::as_str) != Some("number")
                || props
                    .get("min")
                    .and_then(Value::as_f64)
                    .zip(props.get("max").and_then(Value::as_f64))
                    .is_some_and(|(min, max)| min > max))
        {
            return Err(invalid("数字输入框的范围无效"));
        }
        for (key, val) in props {
            if serde_json::to_vec(val)?.len() > 8192 || !valid_prop(component, key, val) {
                return Err(invalid("组件属性类型、值或大小无效"));
            }
        }
    }
    if let Some(id) = node.get("id")
        && !id.as_str().is_some_and(|s| s.len() <= 128)
    {
        return Err(invalid("界面 ID 无效"));
    }
    if let Some(action) = node.get("action") {
        let action = action
            .as_object()
            .ok_or_else(|| invalid("组件事件格式无效"))?;
        if action
            .keys()
            .any(|key| !["entrypoint", "payload"].contains(&key.as_str()))
            || !action
                .get("entrypoint")
                .and_then(Value::as_str)
                .is_some_and(|s| {
                    !s.is_empty()
                        && s.len() <= 64
                        && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
                })
        {
            return Err(invalid("组件事件入口无效"));
        }
    }
    if let Some(children) = node.get("children") {
        for child in children
            .as_array()
            .ok_or_else(|| invalid("组件子节点格式无效"))?
        {
            validate_node(child, depth + 1, remaining)?;
        }
    }
    Ok(())
}

fn valid_prop(component: &str, key: &str, value: &Value) -> bool {
    match key {
        "muted" | "disabled" | "checked" | "open" | "closeOnSelect" => value.is_boolean(),
        "placement" => matches!(
            value.as_str(),
            Some(
                "top"
                    | "top-start"
                    | "top-end"
                    | "bottom"
                    | "bottom-start"
                    | "bottom-end"
                    | "left"
                    | "right"
            )
        ),
        "layout" => matches!(value.as_str(), Some("list" | "toolbar")),
        "min" | "max" | "step" if component == "Input" => value
            .as_f64()
            .is_some_and(|v| v.is_finite() && (key != "step" || v > 0.0)),
        "value" | "min" | "max" | "step" if component == "Slider" => {
            (key == "step" && value.as_str() == Some("any"))
                || value
                    .as_f64()
                    .is_some_and(|v| v.is_finite() && (key != "step" || v > 0.0))
        }
        "value" if component == "Progress" => {
            value.as_f64().is_some_and(|v| v.is_finite() && v >= 0.0)
        }
        "max" => value.as_f64().is_some_and(|v| v.is_finite() && v > 0.0),
        "gap" => value.as_u64().is_some_and(|v| v <= 48),
        "values" => value.as_array().is_some_and(|items| {
            items.len() <= 256
                && items
                    .iter()
                    .all(|item| item.as_f64().is_some_and(f64::is_finite))
        }),
        "labels" => value.as_array().is_some_and(|items| {
            items.len() <= 256
                && items
                    .iter()
                    .all(|item| item.as_str().is_some_and(|s| s.len() <= 200))
        }),
        "options" => value.as_array().is_some_and(|items| {
            items.len() <= 100
                && items.iter().all(|item| {
                    item.as_object().is_some_and(|object| {
                        object.len() == 2
                            && object
                                .get("label")
                                .and_then(Value::as_str)
                                .is_some_and(|s| s.len() <= 200)
                            && object
                                .get("value")
                                .and_then(Value::as_str)
                                .is_some_and(|s| s.len() <= 200)
                    })
                })
        }),
        "direction" => matches!(value.as_str(), Some("row" | "column")),
        "align" => matches!(value.as_str(), Some("start" | "center" | "end" | "stretch")),
        "chartType" => matches!(value.as_str(), Some("bar" | "line" | "donut")),
        "inputType" => matches!(value.as_str(), Some("text" | "number" | "search")),
        "size" => matches!(value.as_str(), Some("default" | "compact")),
        "variant" if component == "Text" => matches!(
            value.as_str(),
            Some("body" | "caption" | "heading" | "display")
        ),
        "variant" if component == "Button" || component == "IconButton" => matches!(
            value.as_str(),
            Some("primary" | "secondary" | "default" | "ghost" | "danger")
        ),
        "tone" => matches!(
            value.as_str(),
            Some("neutral" | "blue" | "green" | "orange" | "red")
        ),
        _ => value.as_str().is_some_and(|s| s.len() <= 8192),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn shared_components_accept_structured_props() {
        for node in [
            json!({"type":"Surface","children":[{"type":"Text","props":{"text":"Shared"}}]}),
            json!({"type":"ActionGroup"}),
            json!({"type":"ActionButton","props":{"text":"Save","label":"Save"},"action":{"entrypoint":"save"}}),
            json!({"type":"Switch","props":{"label":"Enabled","checked":true,"disabled":false}}),
            json!({"type":"IconButton","props":{"label":"Save","variant":"primary"},"children":[{"type":"Icon","props":{"name":"check"}}],"action":{"entrypoint":"save"}}),
            json!({"type":"Slider","props":{"label":"Level","value":0,"min":-10,"max":10,"step":0.5}}),
            json!({"type":"Slider","props":{"step":"any"}}),
            json!({"type":"Input","props":{"inputType":"number","value":"25","min":1,"max":240,"step":1}}),
            json!({"type":"Field","props":{"label":"Name","hint":"Required"}}),
            json!({"type":"Empty","props":{"title":"Empty","description":"Add an item"}}),
            json!({"type":"Dialog","props":{"open":true,"title":"Settings","size":"compact"},"children":[{"type":"DialogFooter"}]}),
            json!({"type":"FloatingMenu","props":{"open":true,"anchorId":"tools","label":"Tools","placement":"bottom-end","layout":"list"},"children":[{"type":"FloatingMenuItem","props":{"text":"Save","checked":true,"closeOnSelect":false},"action":{"entrypoint":"save"}},{"type":"FloatingMenuSeparator"}]}),
        ] {
            assert!(validate_ui(&node).is_ok(), "{node}");
        }
    }
    #[test]
    fn shared_components_keep_property_validation() {
        for node in [
            json!({"type":"Switch","props":{"checked":"true"}}),
            json!({"type":"IconButton","props":{"variant":"unknown"}}),
            json!({"type":"Slider","props":{"value":"50"}}),
            json!({"type":"Slider","props":{"step":0}}),
            json!({"type":"Slider","props":{"step":-1}}),
            json!({"type":"Input","props":{"inputType":"number","min":2,"max":1}}),
            json!({"type":"Input","props":{"inputType":"number","step":0}}),
            json!({"type":"Input","props":{"inputType":"text","min":0}}),
            json!({"type":"Dialog","props":{"open":"true"}}),
            json!({"type":"Dialog","props":{"size":"huge"}}),
            json!({"type":"FloatingMenu","props":{"placement":"outside"}}),
            json!({"type":"FloatingMenuItem","props":{"closeOnSelect":"false"}}),
            json!({"type":"Surface","props":{"style":"background:url(evil)"}}),
            json!({"type":"ActionButton","props":{"onClick":"eval()"}}),
        ] {
            assert!(validate_ui(&node).is_err(), "{node}");
        }
    }
    #[test]
    fn ui_cannot_inject_html_or_events() {
        assert!(
            validate_ui(&json!({"type":"Text","props":{"text":"<script>alert(1)</script>"}}))
                .is_ok()
        );
        assert!(validate_ui(&json!({"type":"script"})).is_err());
        assert!(
            validate_ui(&json!({"type":"Text","props":{"dangerouslySetInnerHTML":"evil"}}))
                .is_err()
        );
        assert!(validate_ui(&json!({"type":"Button","props":{"onClick":"eval()"}})).is_err());
        assert!(validate_ui(&json!({"type":"Progress","props":{"value":{}}})).is_err());
        assert!(validate_ui(&json!({"type":"Chart","props":{"values":["NaN"]}})).is_err());
        assert!(
            validate_ui(&json!({"type":"Layout","children":vec![json!({"type":"Text"});513]}))
                .is_err()
        );
    }
}
