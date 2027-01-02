use crate::{
    core::error::{CoreError, CoreResult},
    state::AppState,
};
use serde_json::{Value, json};
use tauri::{Emitter, State, WebviewWindow};

fn capture_payload(content: &str) -> CoreResult<Value> {
    let content = content.trim();
    if content.is_empty() || content.len() > 128 * 1024 {
        return Err(CoreError::new(
            "INVALID_CAPTURE",
            "收集内容需要1至131072字节的文本",
        ));
    }
    Ok(json!({"name":"capture","payload":{"text":content}}))
}

fn targets(database: &crate::core::database::Database) -> CoreResult<Vec<Value>> {
    let plugins = database.plugin_list()?;
    Ok(plugins
        .as_array()
        .into_iter()
        .flatten()
        .filter(|p| {
            p["enabled"] == true
                && p["procedures"]
                    .as_array()
                    .is_some_and(|list| list.iter().any(|action| action == "capture"))
                && p["grantedPermissions"]
                    .as_array()
                    .is_some_and(|list| list.iter().any(|grant| grant == "storage.own"))
        })
        .map(|p| json!({"id":p["id"],"name":p["name"]}))
        .collect())
}

#[tauri::command]
pub async fn capture_targets(
    _activity: crate::storage_maintenance::Activity,
    state: State<'_, AppState>,
) -> CoreResult<Vec<Value>> {
    let db = state.database.clone();
    super::blocking(move || targets(&db)).await
}

#[tauri::command]
pub async fn capture_create(
    _activity: crate::storage_maintenance::Activity,
    app: tauri::AppHandle,
    window: WebviewWindow,
    state: State<'_, AppState>,
    target: String,
    content: String,
) -> CoreResult<Value> {
    if !matches!(window.label(), "main" | "capture") {
        return Err(CoreError::new("PERMISSION_DENIED", "此窗口不能收集内容"));
    }
    let payload = capture_payload(&content)?;
    let db = state.database.clone();
    let result = super::blocking(move || {
        if !targets(&db)?.iter().any(|item| item["id"] == target) {
            return Err(CoreError::new("INVALID_CAPTURE", "请选择可用的收集目标"));
        }
        let receipt = db.dispatch(&target, "procedure", payload)?;
        Ok(json!({"id":receipt["id"]}))
    })
    .await?;
    let _ = app.emit("data-changed", ());
    Ok(result)
}

#[cfg(not(target_os = "android"))]
#[tauri::command]
pub async fn application_capture_open(
    _activity: crate::storage_maintenance::Activity,
    app: tauri::AppHandle,
) -> CoreResult<()> {
    crate::show_capture(&app)
        .await
        .map_err(|_| CoreError::new("WINDOW_ERROR", "无法打开快速收集窗口"))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn capture_only_passes_valid_text_to_a_fixed_action() {
        assert_eq!(
            capture_payload(" 内容 ").unwrap(),
            json!({"name":"capture","payload":{"text":"内容"}})
        );
        assert!(capture_payload(" ").is_err());
        assert!(capture_payload(&"中".repeat(50000)).is_err());
    }
}
