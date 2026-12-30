use super::{AndroidHost, AppState, blocking, native, pick_import, service_unavailable, temp_file};
use crate::core::{
    error::{CoreError, CoreResult},
    sync_core::{RestoreRequest, backup_file_name},
};
use serde_json::{Value, json};
use tauri::{Emitter, State};

pub(super) const BACKUP_LIMIT: u64 = i64::MAX as u64;

fn check_setting(key: &str) -> CoreResult<()> {
    if matches!(
        key,
        "ui.mobilePreferences" | "ui.mobileNavigation" | "ui.pluginPreferences"
    ) {
        Ok(())
    } else {
        Err(CoreError::new(
            "PERMISSION_DENIED",
            "此设置不能由移动界面访问",
        ))
    }
}

#[tauri::command]
pub(super) async fn setting_get(state: State<'_, AppState>, key: String) -> CoreResult<Value> {
    check_setting(&key)?;
    let db = state.db.clone();
    blocking(move || db.get_setting(&key)).await
}

#[tauri::command]
pub(super) async fn setting_set(
    state: State<'_, AppState>,
    key: String,
    value: Value,
) -> CoreResult<()> {
    check_setting(&key)?;
    let db = state.db.clone();
    blocking(move || db.set_setting(&key, value)).await
}

#[tauri::command]
pub(super) async fn dashboard_load(state: State<'_, AppState>) -> CoreResult<Value> {
    let db = state.db.clone();
    blocking(move || db.load_dashboard("mobile")).await
}

#[tauri::command]
pub(super) async fn dashboard_save(
    state: State<'_, AppState>,
    layouts: Value,
) -> CoreResult<Value> {
    let db = state.db.clone();
    let root = state.root.clone();
    blocking(move || db.write_dashboard("mobile", layouts, Some(&root), Vec::new())).await
}

#[tauri::command]
pub(super) async fn data_info(state: State<'_, AppState>) -> CoreResult<Value> {
    let services = state.services.clone();
    blocking(move || services.data_info()).await
}

#[tauri::command]
pub(super) async fn data_integrity(state: State<'_, AppState>) -> CoreResult<Value> {
    let services = state.services.clone();
    blocking(move || services.request("core", "data.integrity", json!({}))).await
}

#[tauri::command]
pub(super) async fn cache_clear(host: State<'_, AndroidHost>) -> CoreResult<Value> {
    native(&host, "clearCache", json!({})).await
}

#[tauri::command]
pub(super) async fn attachment_cleanup(
    state: State<'_, AppState>,
    dry_run: bool,
) -> CoreResult<Value> {
    let sync = state.sync.clone();
    blocking(move || {
        Ok(serde_json::to_value(
            sync.cleanup_orphan_attachments(dry_run)?,
        )?)
    })
    .await
}

// Android may restore a private backup by its opaque ID. Keep internal
// paths in the host and use the same vault-scoped list as desktop.
#[tauri::command]
pub(super) async fn backup_list(state: State<'_, AppState>) -> CoreResult<Value> {
    let sync = state.sync.clone();
    blocking(move || {
        let items = sync
            .list_backups()?
            .into_iter()
            .map(|record| {
                json!({
                    "id":record.id,
                    "createdAt":record.created_at,
                    "size":record.size,
                    "snapshotKind":record.snapshot_kind,
                })
            })
            .collect();
        Ok(Value::Array(items))
    })
    .await
}

#[tauri::command]
pub(super) async fn backup_delete_snapshot(
    state: State<'_, AppState>,
    backup_id: String,
) -> CoreResult<()> {
    let sync = state.sync.clone();
    blocking(move || sync.delete_local_snapshot(&backup_id)).await
}

#[tauri::command]
pub(super) async fn backup_export(
    state: State<'_, AppState>,
    host: State<'_, AndroidHost>,
) -> CoreResult<bool> {
    let directory = tempfile::tempdir_in(state.root.join("backups"))?;
    let name = backup_file_name(uuid::Uuid::new_v4(), chrono::Utc::now());
    let path = directory.path().join(&name);
    let destination = path.to_string_lossy().into_owned();
    let sync = state.sync.clone();
    blocking(move || sync.export_backup(destination)).await?;
    let result = native(&host, "exportFile", json!({ "path": path, "name": name })).await?;
    Ok(result["picked"] == true)
}

#[tauri::command]
pub(super) async fn backup_pick(
    state: State<'_, AppState>,
    host: State<'_, AndroidHost>,
) -> CoreResult<bool> {
    let file = temp_file(&state.root, ".islune-backup")?;
    if !pick_import(&host, &file, BACKUP_LIMIT).await? {
        return Ok(false);
    }
    *state
        .staged_backup
        .lock()
        .map_err(|_| service_unavailable())? = Some(file);
    Ok(true)
}

#[tauri::command]
pub(super) fn backup_cancel(state: State<'_, AppState>) -> CoreResult<()> {
    state
        .staged_backup
        .lock()
        .map_err(|_| service_unavailable())?
        .take();
    Ok(())
}

#[tauri::command]
pub(super) async fn backup_restore(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    backup_id: Option<String>,
) -> CoreResult<()> {
    if let Some(id) = backup_id {
        let sync = state.sync.clone();
        let path = blocking(move || {
            sync.list_backups()?
                .into_iter()
                .find(|record| record.id == id)
                .map(|record| record.path)
                .ok_or_else(|| CoreError::new("NO_BACKUP", "本机备份已不可用，请刷新后重试"))
        })
        .await?;
        state.sync.restore_backup(RestoreRequest { path }).await?;
    } else {
        let file = state
            .staged_backup
            .lock()
            .map_err(|_| service_unavailable())?
            .take()
            .ok_or_else(|| CoreError::new("NO_BACKUP", "请先选择备份文件"))?;
        state
            .sync
            .restore_backup(RestoreRequest {
                path: file.path().to_string_lossy().into_owned(),
            })
            .await?;
    }
    state.plugins.reload_after_restore()?;
    let _ = app.emit("plugins-changed", ());
    let _ = app.emit("data-changed", ());
    let _ = app.emit("backup-restored", ());
    Ok(())
}

#[tauri::command]
pub(super) async fn recovery_export(
    state: State<'_, AppState>,
    host: State<'_, AndroidHost>,
    passphrase: Option<String>,
) -> CoreResult<bool> {
    let passphrase = passphrase.filter(|value| !value.is_empty());
    let sync = state.sync.clone();
    let key = blocking(move || {
        Ok(zeroize::Zeroizing::new(
            sync.export_recovery_key(passphrase)?,
        ))
    })
    .await?;
    let result = native(
        &host,
        "exportFile",
        json!({ "value": key.as_str(), "name": "Islune-recovery.islune-key" }),
    )
    .await?;
    Ok(result["picked"] == true)
}
