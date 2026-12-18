use crate::{
    core::{
        error::{CoreError, CoreResult},
        services::storage_analysis::StorageAnalysis,
    },
    state::AppState,
};
use base64::Engine;
use serde_json::{Value, json};
use std::{fs, path::PathBuf};
use tauri::{Emitter, State};

pub(crate) fn trusted_official(id: &str) -> CoreResult<()> {
    if !matches!(
        id,
        "official.notes"
            | "official.task-list"
            | "official.fragments"
            | "official.subscriptions"
            | "official.whiteboard"
    ) {
        return Err(CoreError::new(
            "PERMISSION_DENIED",
            "此接口只允许可信官方界面调用",
        ));
    }
    Ok(())
}
#[tauri::command]
pub async fn database_request(
    _activity: crate::storage_maintenance::Activity,
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    state: State<'_, AppState>,
    plugin_id: String,
    operation: String,
    payload: Value,
) -> CoreResult<Value> {
    if window.label() != "main" {
        return Err(CoreError::new(
            "PERMISSION_DENIED",
            "只有主界面可以调用数据库接口",
        ));
    }
    let plugin_id = if plugin_id == "official.calendar" {
        "official.task-list".to_owned()
    } else {
        plugin_id
    };
    trusted_official(&plugin_id)?;
    if serde_json::to_vec(&payload)?.len() > 8 * 1024 * 1024 {
        return Err(CoreError::new("LIMIT_EXCEEDED", "请求过大"));
    }
    let database = state.database.clone();
    let writing = !matches!(
        operation.as_str(),
        "select" | "count" | "fragments.list" | "fragments.tagTree" | "notes.historyInventory"
    );
    let result = tauri::async_runtime::spawn_blocking(move || {
        if operation == "purge" {
            let table = payload["table"]
                .as_str()
                .ok_or_else(|| CoreError::new("INVALID_ARGUMENT", "缺少表名"))?;
            let id = payload["where"]["id"]
                .as_str()
                .ok_or_else(|| CoreError::new("INVALID_ARGUMENT", "缺少记录ID"))?;
            database.purge_record(&plugin_id, table, id)
        } else {
            database.dispatch(&plugin_id, &operation, payload)
        }
    })
    .await
    .map_err(|_| CoreError::new("DATABASE_ERROR", "数据库工作线程不可用"))?;
    if writing && result.is_ok() {
        let _ = app.emit("data-changed", ());
    }
    result
}
#[tauri::command]
pub async fn setting_get(
    _activity: crate::storage_maintenance::Activity,
    state: State<'_, AppState>,
    key: String,
) -> CoreResult<Value> {
    let db = state.database.clone();
    super::blocking(move || db.get_setting(&key)).await
}
#[tauri::command]
pub async fn setting_set(
    _activity: crate::storage_maintenance::Activity,
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    key: String,
    value: Value,
) -> CoreResult<()> {
    if !key.starts_with("ui.")
        && !key.starts_with("draft.")
        && !key.starts_with("onboarding.")
        && !key.starts_with("notifications.")
        && !key.starts_with("general.")
    {
        return Err(CoreError::new(
            "PERMISSION_DENIED",
            "设置键不允许由界面写入",
        ));
    }
    if serde_json::to_vec(&value)?.len() > 2 * 1024 * 1024 {
        return Err(CoreError::new("LIMIT_EXCEEDED", "设置内容过大"));
    }
    let db = state.database.clone();
    let plugin_preferences = key == "ui.pluginPreferences";
    let notification_preferences = key == "notifications.preferences";
    super::blocking(move || db.set_setting(&key, value)).await?;
    if plugin_preferences {
        let _ = app.emit("plugin-preferences-changed", ());
    }
    if notification_preferences {
        crate::desktop_notifications::preferences_changed(&app).await;
    }
    Ok(())
}
#[tauri::command]
pub async fn dashboard_image(
    _activity: crate::storage_maintenance::Activity,
    state: State<'_, AppState>,
    id: Option<String>,
    encoded: Option<String>,
) -> CoreResult<Value> {
    let services = state.services.clone();
    super::blocking(move || match (id, encoded) {
        (Some(id), None) => services.read_dashboard_image(&id),
        (None, Some(encoded)) => {
            let bytes = base64::engine::general_purpose::STANDARD
                .decode(encoded)
                .map_err(|_| CoreError::new("INVALID_ATTACHMENT", "图片数据无效"))?;
            services.import_dashboard_image(&bytes)
        }
        _ => Err(CoreError::new("INVALID_ARGUMENT", "图片请求无效")),
    })
    .await
}
#[tauri::command]
pub async fn dashboard_load(
    _activity: crate::storage_maintenance::Activity,
    state: State<'_, AppState>,
) -> CoreResult<Value> {
    let db = state.database.clone();
    super::blocking(move || db.load_dashboard("default")).await
}
#[tauri::command]
pub async fn dashboard_save(
    _activity: crate::storage_maintenance::Activity,
    state: State<'_, AppState>,
    layouts: Value,
    discarded_images: Option<Vec<String>>,
) -> CoreResult<Value> {
    let db = state.database.clone();
    let root = state.data_dir.clone();
    super::blocking(move || {
        db.write_dashboard(
            "default",
            layouts,
            Some(&root),
            discarded_images.unwrap_or_default(),
        )
    })
    .await
}
#[tauri::command]
pub async fn search_resources(
    _activity: crate::storage_maintenance::Activity,
    state: State<'_, AppState>,
    query: String,
) -> CoreResult<Value> {
    let db = state.database.clone();
    super::blocking(move || db.search(&query)).await
}
#[tauri::command]
pub async fn search_all(
    _activity: crate::storage_maintenance::Activity,
    state: State<'_, AppState>,
    query: String,
) -> CoreResult<Value> {
    let query = query.trim().to_owned();
    if query.len() > 512 {
        return Err(CoreError::new("INVALID_ARGUMENT", "搜索文字过长"));
    }
    if query.is_empty() {
        return Ok(json!({"results":[],"failures":[]}));
    }
    let database = state.database.clone();
    let plugins = state.plugins.clone();
    super::blocking(move || {
        let mut results: Vec<Value> = database
            .search(&query)?
            .as_array()
            .into_iter()
            .flatten()
            .filter(|hit| {
                hit["pluginId"]
                    .as_str()
                    .is_some_and(|id| id.starts_with("official."))
            })
            .cloned()
            .collect();
        let third_party = crate::core::plugin::search::search(&plugins, &query)?;
        results.extend(
            third_party["results"]
                .as_array()
                .into_iter()
                .flatten()
                .cloned(),
        );
        Ok(json!({"results":results,"failures":third_party["failures"]}))
    })
    .await
}
#[tauri::command]
pub async fn resource_request(
    _activity: crate::storage_maintenance::Activity,
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    caller: String,
    operation: String,
    payload: Value,
) -> CoreResult<Value> {
    trusted_official(&caller)?;
    if !operation.starts_with("resources.") {
        return Err(CoreError::new("PERMISSION_DENIED", "资源操作无效"));
    }
    let services = state.services.clone();
    let writing = operation != "resources.query";
    let result = super::blocking(move || services.request(&caller, &operation, payload)).await;
    if writing && result.is_ok() {
        let _ = app.emit("data-changed", ());
    }
    result
}
#[tauri::command]
pub async fn service_request(
    _activity: crate::storage_maintenance::Activity,
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    plugin_id: String,
    operation: String,
    payload: Value,
) -> CoreResult<Value> {
    let plugin_id = if plugin_id == "official.calendar" {
        "official.task-list".to_owned()
    } else {
        plugin_id
    };
    trusted_official(&plugin_id)?;
    if !operation.starts_with("taskList.")
        && !matches!(
            operation.as_str(),
            "attachments.create"
                | "attachments.read"
                | "attachments.delete"
                | "resources.query"
                | "resources.create"
                | "resources.convert"
                | "calendar.complete"
                | "calendar.schedule"
        )
    {
        return Err(CoreError::new("PERMISSION_DENIED", "服务操作不允许"));
    }
    let services = state.services.clone();
    let writing = !matches!(
        operation.as_str(),
        "attachments.read" | "resources.query" | "taskList.list" | "taskList.completedCount"
    );
    let result = super::blocking(move || services.request(&plugin_id, &operation, payload)).await;
    if writing && result.is_ok() {
        let _ = app.emit("data-changed", ());
    }
    result
}
#[tauri::command]
pub async fn attachment_import(
    _activity: crate::storage_maintenance::Activity,
    state: State<'_, AppState>,
    path: String,
    plugin_id: Option<String>,
    note_id: Option<String>,
) -> CoreResult<Value> {
    let plugin_id = plugin_id.unwrap_or_else(|| "official.notes".into());
    let plugin_id = if plugin_id == "official.calendar" {
        "official.task-list".to_owned()
    } else {
        plugin_id
    };
    trusted_official(&plugin_id)?;
    let services = state.services.clone();
    super::blocking(move || services.import_attachment(&plugin_id, path, note_id.as_deref())).await
}
#[tauri::command]
pub async fn attachment_read(
    _activity: crate::storage_maintenance::Activity,
    state: State<'_, AppState>,
    id: String,
    plugin_id: Option<String>,
) -> CoreResult<Value> {
    let plugin_id = plugin_id.unwrap_or_else(|| "official.notes".into());
    let plugin_id = if plugin_id == "official.calendar" {
        "official.task-list".to_owned()
    } else {
        plugin_id
    };
    trusted_official(&plugin_id)?;
    let services = state.services.clone();
    super::blocking(move || services.read_attachment(&plugin_id, &id)).await
}
fn safe_file(path: &str) -> CoreResult<PathBuf> {
    let path = PathBuf::from(path);
    if !path.is_absolute()
        || path.file_name().is_none()
        || path
            .components()
            .any(|c| matches!(c, std::path::Component::ParentDir))
    {
        return Err(CoreError::new("INVALID_PATH", "请选择有效的绝对文件路径"));
    }
    if path.exists() && fs::symlink_metadata(&path)?.file_type().is_symlink() {
        return Err(CoreError::new("INVALID_PATH", "不支持符号链接"));
    }
    Ok(path)
}
fn file_import_impl(path: String) -> CoreResult<Value> {
    let path = safe_file(&path)?;
    if !path.is_file() || fs::metadata(&path)?.len() > 20 * 1024 * 1024 {
        return Err(CoreError::new("LIMIT_EXCEEDED", "只支持20MB以内的文本文件"));
    }
    let extension = path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if !["md", "markdown", "txt", "json", "excalidraw", "svg"].contains(&extension.as_str()) {
        return Err(CoreError::new("INVALID_FILE", "不支持的导入格式"));
    }
    Ok(
        json!({"name":path.file_name().and_then(|s|s.to_str()).unwrap_or("导入文件"),"content":fs::read_to_string(&path)?}),
    )
}
fn file_export_impl(
    path: String,
    content: Option<String>,
    base64: Option<String>,
) -> CoreResult<()> {
    let path = safe_file(&path)?;
    let data = if let Some(encoded) = base64 {
        base64::engine::general_purpose::STANDARD
            .decode(encoded)
            .map_err(|_| CoreError::new("INVALID_DATA", "导出数据无效"))?
    } else {
        content.unwrap_or_default().into_bytes()
    };
    if data.len() > 100 * 1024 * 1024 {
        return Err(CoreError::new("LIMIT_EXCEEDED", "导出文件过大"));
    }
    let parent = path
        .parent()
        .ok_or_else(|| CoreError::new("INVALID_PATH", "文件位置无效"))?;
    let mut temp = tempfile::NamedTempFile::new_in(parent)?;
    use std::io::Write;
    temp.write_all(&data)?;
    temp.as_file().sync_all()?;
    temp.persist(&path)
        .map_err(|e| CoreError::new("STORAGE_ERROR", format!("无法保存文件：{}", e.error)))?;
    Ok(())
}
#[tauri::command]
pub async fn file_import(
    _activity: crate::storage_maintenance::Activity,
    path: String,
) -> CoreResult<Value> {
    super::blocking(move || file_import_impl(path)).await
}
#[tauri::command]
pub async fn file_export(
    _activity: crate::storage_maintenance::Activity,
    path: String,
    content: Option<String>,
    base64: Option<String>,
) -> CoreResult<()> {
    super::blocking(move || file_export_impl(path, content, base64)).await
}
#[tauri::command]
pub async fn note_export(
    _activity: crate::storage_maintenance::Activity,
    state: State<'_, AppState>,
    path: String,
    content: String,
    attachment_ids: Vec<String>,
) -> CoreResult<()> {
    if attachment_ids.len() > 1000 || content.len() > 20 * 1024 * 1024 {
        return Err(CoreError::new("LIMIT_EXCEEDED", "笔记导出内容过大"));
    }
    let services = state.services.clone();
    super::blocking(move || {
        let target = safe_file(&path)?;
        if target.extension().and_then(|s| s.to_str()) != Some("md") {
            return Err(CoreError::new("INVALID_PATH", "笔记需要保存为.md文件"));
        }
        let folder_name = format!(
            "{}.assets",
            target
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("note")
        );
        let folder = target
            .parent()
            .ok_or_else(|| CoreError::new("INVALID_PATH", "无效导出目录"))?
            .join(&folder_name);
        if folder.exists() && fs::symlink_metadata(&folder)?.file_type().is_symlink() {
            return Err(CoreError::new("INVALID_PATH", "附件目录不允许为符号链接"));
        }
        let mut markdown = content;
        for id in attachment_ids {
            let data = services.read_attachment("official.notes", &id)?;
            let url = data["dataUrl"]
                .as_str()
                .ok_or_else(|| CoreError::new("ATTACHMENT_ERROR", "附件内容不可用"))?;
            let (header, encoded) = url
                .split_once(',')
                .ok_or_else(|| CoreError::new("ATTACHMENT_ERROR", "附件数据无效"))?;
            let extension = if header.contains("image/png") {
                "png"
            } else if header.contains("image/jpeg") {
                "jpg"
            } else if header.contains("image/webp") {
                "webp"
            } else if header.contains("image/gif") {
                "gif"
            } else {
                "bin"
            };
            use sha2::{Digest, Sha256};
            let file_name = format!(
                "{}.{}",
                hex::encode(Sha256::digest(id.as_bytes())),
                extension
            );
            fs::create_dir_all(&folder)?;
            file_export_impl(
                folder.join(&file_name).to_string_lossy().into_owned(),
                None,
                Some(encoded.into()),
            )?;
            markdown = markdown.replace(
                &format!("islune://attachment/{id}"),
                &format!(
                    "./{}/{file_name}",
                    percent_encoding::utf8_percent_encode(
                        &folder_name,
                        percent_encoding::NON_ALPHANUMERIC
                    )
                ),
            );
        }
        file_export_impl(path, Some(markdown), None)
    })
    .await
}
#[tauri::command]
pub async fn notification_list(
    _activity: crate::storage_maintenance::Activity,
    state: State<'_, AppState>,
) -> CoreResult<Value> {
    let services = state.services.clone();
    super::blocking(move || services.request("core", "notifications.list", json!({}))).await
}
#[tauri::command]
pub async fn notification_read(
    _activity: crate::storage_maintenance::Activity,
    state: State<'_, AppState>,
    id: Option<String>,
) -> CoreResult<Value> {
    let services = state.services.clone();
    super::blocking(move || {
        services.request(
            "core",
            if id.is_some() {
                "notifications.read"
            } else {
                "notifications.readAll"
            },
            json!({"id":id}),
        )
    })
    .await
}
#[tauri::command]
pub async fn notification_delete(
    app: tauri::AppHandle,
    _activity: crate::storage_maintenance::Activity,
    state: State<'_, AppState>,
    id: Option<String>,
    ids: Option<Vec<String>>,
) -> CoreResult<Value> {
    let ids: std::collections::HashSet<String> =
        id.into_iter().chain(ids.unwrap_or_default()).collect();
    if ids.is_empty() {
        return Err(CoreError::new("INVALID_NOTIFICATION", "请选择要删除的通知"));
    }
    let services = state.services.clone();
    let (result, ids) = super::blocking(move || {
        let result = services.delete_notifications(&ids)?;
        Ok((result, ids))
    })
    .await?;
    crate::desktop_notifications::dismiss(&app, ids).await;
    Ok(result)
}
#[tauri::command]
pub async fn data_info(
    _activity: crate::storage_maintenance::Activity,
    state: State<'_, AppState>,
) -> CoreResult<Value> {
    let services = state.services.clone();
    super::blocking(move || services.request("core", "data.info", json!({}))).await
}
#[tauri::command]
pub async fn data_storage_analysis(
    _activity: crate::storage_maintenance::Activity,
    state: State<'_, AppState>,
) -> CoreResult<StorageAnalysis> {
    let services = state.services.clone();
    super::blocking(move || services.storage_analysis()).await
}
#[tauri::command]
pub async fn data_integrity(
    _activity: crate::storage_maintenance::Activity,
    state: State<'_, AppState>,
) -> CoreResult<Value> {
    let services = state.services.clone();
    super::blocking(move || services.request("core", "data.integrity", json!({}))).await
}
#[tauri::command]
pub async fn sync_conflicts(
    _activity: crate::storage_maintenance::Activity,
    state: State<'_, AppState>,
) -> CoreResult<Value> {
    let db = state.database.clone();
    super::blocking(move || db.sync_conflicts()).await
}
#[tauri::command]
pub async fn sync_resolve_conflict(
    _activity: crate::storage_maintenance::Activity,
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    id: String,
    use_remote: bool,
) -> CoreResult<Value> {
    let db = state.database.clone();
    let result = super::blocking(move || db.resolve_sync_conflict(&id, use_remote)).await;
    if result.is_ok() {
        let _ = app.emit("data-changed", ());
    }
    result
}
