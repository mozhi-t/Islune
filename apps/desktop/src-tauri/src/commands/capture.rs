use crate::{
    core::error::{CoreError, CoreResult},
    state::AppState,
};
use serde_json::{Value, json};
use tauri::{Emitter, State, WebviewWindow};

fn capture_payload(target: &str, content: &str) -> CoreResult<(&'static str, Value)> {
    let content = content.trim();
    if content.is_empty() || content.len() > 128 * 1024 {
        return Err(CoreError::new(
            "INVALID_CAPTURE",
            "收集内容需要1至131072字节的文本",
        ));
    }
    let title = content
        .lines()
        .next()
        .unwrap_or(content)
        .chars()
        .take(100)
        .collect::<String>();
    let (plugin, table, values) = match target {
        "fragments" => (
            "official.fragments",
            "items",
            json!({"title":title,"content":content,"url":if content.starts_with("https://")||content.starts_with("http://"){content}else{""},"status":"inbox"}),
        ),
        "tasks" => ("official.task-list", "tasks", json!({"title":content})),
        "notes" => (
            "official.notes",
            "documents",
            json!({"title":title,"content":{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":content}]}]},"plain_text":content}),
        ),
        _ => {
            return Err(CoreError::new(
                "INVALID_CAPTURE",
                "请选择笔记、任务或碎片笔记",
            ));
        }
    };
    Ok((plugin, json!({"table":table,"values":values})))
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
    let (plugin, payload) = capture_payload(&target, &content)?;
    let db = state.database.clone();
    let result = super::blocking(move || db.dispatch(plugin, "insert", payload)).await?;
    let _ = app.emit("data-changed", ());
    Ok(result)
}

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
    fn creates_only_the_requested_official_record() {
        let (plugin, payload) = capture_payload("notes", "\n标题\n内容  ").unwrap();
        assert_eq!(plugin, "official.notes");
        assert_eq!(payload["table"], "documents");
        assert_eq!(payload["values"]["title"], "标题");
        assert_eq!(payload["values"]["plain_text"], "标题\n内容");
        assert!(payload["values"]["id"].is_null());
        assert!(payload["where"].is_null());
        assert_eq!(
            capture_payload("tasks", "待办").unwrap().1["table"],
            "tasks"
        );
        assert_eq!(
            capture_payload("fragments", "灵感").unwrap().1["values"]["status"],
            "inbox"
        );
    }
    #[test]
    fn rejects_arbitrary_plugin_ids_and_oversized_input() {
        for target in ["official.notes", "subscriptions", "core", "../notes"] {
            assert!(capture_payload(target, "内容").is_err());
        }
        assert!(capture_payload("fragments", " \n ").is_err());
        assert!(capture_payload("fragments", &"中".repeat(50000)).is_err());
    }
}
