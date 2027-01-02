//! The document provider is the only way to exchange files with other apps.
//! A plugin only sees a single-use handle, never a content URI or private path.
use super::mobile_markdown;
use super::{AndroidHost, AppState, blocking, native, service_unavailable};
use crate::{
    commands::data,
    core::{
        error::{CoreError, CoreResult},
        plugin::permissions,
    },
    storage_maintenance::Activity,
};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    path::PathBuf,
    time::{Duration, Instant},
};
use tauri::State;
use tempfile::TempDir;

const MIB: u64 = 1024 * 1024;

pub(super) type Documents = HashMap<String, Document>;
pub(super) struct Document {
    _dir: TempDir,
    file: PathBuf,
    plugin: String,
    pub(super) session: String,
    created: Instant,
    output: bool,
}

fn filename(name: &str) -> &str {
    name.rsplit(['/', '\\'])
        .next()
        .filter(|s| {
            !s.trim().is_empty()
                && !matches!(*s, "." | "..")
                && s.len() <= 240
                && !s.contains(char::is_control)
        })
        .unwrap_or("document.txt")
}
fn invalid() -> CoreError {
    CoreError::new("INVALID_PATH", "文件选择已失效，请重新选择")
}

async fn take(state: &AppState, id: &str, token: &str, output: bool) -> CoreResult<Document> {
    permissions::require(&state.database, id, "files.select")?;
    let doc = state
        .documents
        .lock()
        .map_err(|_| service_unavailable())?
        .remove(token)
        .ok_or_else(invalid)?;
    if doc.output != output
        || doc.plugin != id
        || doc.created.elapsed() > Duration::from_secs(300)
        || !state
            .panes
            .lock()
            .await
            .iter()
            .any(|pane| pane.id == doc.session && pane.plugin_id == id)
    {
        return Err(invalid());
    }
    Ok(doc)
}

#[tauri::command]
pub(super) async fn mobile_document(
    state: State<'_, AppState>,
    host: State<'_, AndroidHost>,
    plugin_id: String,
    session: String,
    name: Option<String>,
    multiple: Option<bool>,
    images: Option<bool>,
) -> CoreResult<Value> {
    permissions::require(&state.database, &plugin_id, "files.select")?;
    let bound = |pane: &super::plugins::Pane| pane.id == session && pane.plugin_id == plugin_id;
    if !state.panes.lock().await.iter().any(bound) {
        return Err(invalid());
    }
    let output = name.is_some();
    let picking_many = !output && multiple.unwrap_or(false);
    let mut staged = Vec::new();
    let temporary = || {
        tempfile::Builder::new()
            .prefix("plugin-document-")
            .tempdir()
    };
    if let Some(name) = name {
        let dir = temporary()?;
        let path = dir.path().join(filename(&name));
        staged.push((dir, path));
    } else {
        let directories = (0..if picking_many { 8 } else { 1 })
            .map(|_| temporary())
            .collect::<Result<Vec<_>, _>>()?;
        let paths = directories
            .iter()
            .map(|dir| dir.path().join("picked"))
            .collect::<Vec<_>>();
        let result = native(
            &host,
            "importFile",
            json!({
                "paths":paths,"images":images.unwrap_or(false),"limit":256*MIB
            }),
        )
        .await?;
        if result["picked"] != true {
            return Ok(Value::Null);
        }
        let names = result["names"].as_array().ok_or_else(invalid)?;
        if names.is_empty() || names.len() > paths.len() {
            return Err(invalid());
        }
        for ((dir, path), name) in directories.into_iter().zip(paths).zip(names) {
            let selected = dir
                .path()
                .join(filename(name.as_str().unwrap_or("document.txt")));
            std::fs::rename(path, &selected)?;
            staged.push((dir, selected));
        }
    }
    // The chooser can remain open while a permission is revoked or a pane
    // closes. Recheck the binding before publishing any handles.
    let panes = state.panes.lock().await;
    if !panes.iter().any(bound) {
        return Err(invalid());
    }
    permissions::require(&state.database, &plugin_id, "files.select")?;
    let mut files = state.documents.lock().map_err(|_| service_unavailable())?;
    files.retain(|_, doc| doc.created.elapsed() < Duration::from_secs(300));
    if files.len() + staged.len() > 32
        || files.values().filter(|doc| doc.session == session).count() + staged.len() > 8
    {
        return Err(CoreError::new(
            "LIMIT_EXCEEDED",
            "请先完成已选文件的导入或导出",
        ));
    }
    let mut handles = Vec::new();
    for (dir, file) in staged {
        let token = uuid::Uuid::new_v4();
        let handle = format!(
            "document:{token}/{}",
            file.file_name().unwrap_or_default().to_string_lossy()
        );
        files.insert(
            handle.clone(),
            Document {
                _dir: dir,
                file,
                plugin: plugin_id.clone(),
                session: session.clone(),
                created: Instant::now(),
                output,
            },
        );
        handles.push(handle);
    }
    Ok(if picking_many {
        json!(handles)
    } else {
        json!(handles.first())
    })
}

#[tauri::command]
pub(super) async fn file_import(
    _activity: Activity,
    state: State<'_, AppState>,
    plugin_id: String,
    path: String,
) -> CoreResult<Value> {
    let doc = take(&state, &plugin_id, &path, false).await?;
    blocking(move || {
        let _dir = doc._dir;
        data::file_import_impl(doc.file.to_string_lossy().into_owned())
    })
    .await
}

#[tauri::command]
pub(super) async fn attachment_import(
    _activity: Activity,
    state: State<'_, AppState>,
    plugin_id: String,
    path: String,
    resource_id: Option<String>,
) -> CoreResult<Value> {
    let doc = take(&state, &plugin_id, &path, false).await?;
    let services = state.services.clone();
    blocking(move || {
        let _dir = doc._dir;
        services.import_attachment(
            &plugin_id,
            doc.file.to_string_lossy().into_owned(),
            resource_id.as_deref(),
        )
    })
    .await
}

#[tauri::command]
pub(super) async fn attachment_import_clipboard_image(
    _activity: Activity,
    state: State<'_, AppState>,
    host: State<'_, AndroidHost>,
    plugin_id: String,
    resource_id: String,
) -> CoreResult<Value> {
    permissions::require(&state.database, &plugin_id, "clipboard.image")?;
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("clipboard");
    let result = native(&host, "clipboardImage", json!({"path":path,"limit":20*MIB})).await?;
    let Some(name) = result["name"].as_str() else {
        return Err(CoreError::new("INVALID_FILE", "请先复制图片本身"));
    };
    let file = dir.path().join(filename(name));
    std::fs::rename(path, &file)?;
    let services = state.services.clone();
    blocking(move || {
        let _dir = dir;
        services.import_attachment(
            &plugin_id,
            file.to_string_lossy().into_owned(),
            Some(&resource_id),
        )
    })
    .await
}

#[tauri::command]
pub(super) async fn markdown_import(
    _activity: Activity,
    state: State<'_, AppState>,
    plugin_id: String,
    path: String,
) -> CoreResult<Value> {
    let doc = take(&state, &plugin_id, &path, false).await?;
    let services = state.services.clone();
    blocking(move || {
        let _dir = doc._dir;
        let extension = doc
            .file
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or_default();
        if !matches!(
            extension.to_ascii_lowercase().as_str(),
            "md" | "markdown" | "txt"
        ) {
            return Err(CoreError::new("INVALID_FILE", "仅支持 Markdown 或文本文件"));
        }
        if doc.file.metadata()?.len() > mobile_markdown::FILE_LIMIT as u64 {
            return Err(CoreError::new("LIMIT_EXCEEDED", "文档超过 32 MiB"));
        }
        let raw = std::fs::read_to_string(&doc.file)?;
        let resource = uuid::Uuid::new_v4().to_string();
        let name = doc.file.file_name().unwrap_or_default().to_string_lossy();
        mobile_markdown::import(&name, &raw, &resource, |name, bytes| {
            let attachment =
                services.import_resource_attachment_bytes(&plugin_id, &resource, name, bytes)?;
            Ok(attachment["id"].as_str().ok_or_else(invalid)?.to_owned())
        })
    })
    .await
}

async fn export(
    host: &AndroidHost,
    doc: Document,
    content: Option<String>,
    base64: Option<String>,
) -> CoreResult<()> {
    let file = doc.file.clone();
    blocking(move || data::file_export_impl(file.to_string_lossy().into_owned(), content, base64))
        .await?;
    let result = native(
        host,
        "exportFile",
        json!({"path":doc.file,"name":doc.file.file_name().unwrap_or_default().to_string_lossy()}),
    )
    .await?;
    if result["picked"] != true {
        return Err(CoreError::new("CANCELLED", "已取消导出"));
    }
    Ok(())
}

#[tauri::command]
pub(super) async fn file_export(
    _activity: Activity,
    state: State<'_, AppState>,
    host: State<'_, AndroidHost>,
    plugin_id: String,
    path: String,
    content: Option<String>,
    base64: Option<String>,
) -> CoreResult<()> {
    let doc = take(&state, &plugin_id, &path, true).await?;
    export(&host, doc, content, base64).await
}

#[tauri::command]
pub(super) async fn markdown_export(
    _activity: Activity,
    state: State<'_, AppState>,
    host: State<'_, AndroidHost>,
    plugin_id: String,
    path: String,
    content: String,
    attachment_ids: Vec<String>,
) -> CoreResult<()> {
    let doc = take(&state, &plugin_id, &path, true).await?;
    let services = state.services.clone();
    let markdown = blocking(move || {
        mobile_markdown::export(&content, &attachment_ids, |id| {
            let mut attachment = services.read_attachment(&plugin_id, id)?;
            match attachment["dataUrl"].take() {
                Value::String(url) => Ok(url),
                _ => Err(invalid()),
            }
        })
    })
    .await?;
    export(&host, doc, Some(markdown), None).await
}

#[tauri::command]
pub(super) async fn external_open(
    state: State<'_, AppState>,
    host: State<'_, AndroidHost>,
    plugin_id: Option<String>,
    url: String,
) -> CoreResult<()> {
    if let Some(id) = plugin_id {
        permissions::require(&state.database, &id, "links.open")?;
    }
    let parsed = tauri::Url::parse(&url).map_err(|_| invalid())?;
    if !matches!(parsed.scheme(), "http" | "https")
        || parsed.host_str().is_none()
        || !parsed.username().is_empty()
        || parsed.password().is_some()
        || url.len() > 4096
    {
        return Err(CoreError::new("INVALID_URL", "仅支持网页链接"));
    }
    native(&host, "openUrl", json!({"url":parsed.as_str()})).await?;
    Ok(())
}
