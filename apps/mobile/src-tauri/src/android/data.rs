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
        "ui.mobilePreferences"
            | "ui.mobileNavigation"
            | "ui.mobileGestures"
            | "ui.mobileShortcuts"
            | "ui.pluginPreferences"
            | "ui.mobileStartup"
            | "ui.mobileUpdates"
            | "ui.mobileTour"
            | "ui.mobileOrder"
            | "ui.mobileScreenProtection"
            | "notifications.preferences"
            | "general.preferences"
            | "ui.preferences"
            | "onboarding.completed"
            | "onboarding.step"
            | "ui.developerMode"
            | "ui.developer.previewTransitions"
    ) || key.starts_with("draft.")
        || key
            .strip_prefix("ui.")
            .is_some_and(|k| k.contains('.') && !k.starts_with("developer."))
    {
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
    let db = state.database.clone();
    blocking(move || db.get_setting(&key)).await
}

#[tauri::command]
pub(super) async fn setting_set(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    key: String,
    value: Value,
) -> CoreResult<()> {
    check_setting(&key)?;
    if key == crate::core::database::settings::DEVELOPER_MODE {
        let enabled = value
            .as_bool()
            .ok_or_else(|| CoreError::new("INVALID_ARGUMENT", "开发者模式必须为开关值"))?;
        let plugins = state.plugins.clone();
        blocking(move || plugins.set_developer_mode(enabled)).await?;
        super::plugins::close_invalid_windows(&app);
        let _ = app.emit("plugins-changed", ());
        return Ok(());
    }
    if (key == "onboarding.completed" && value != true)
        || (key == "onboarding.step"
            && !matches!(value.as_str(), Some("storage" | "plugins" | "complete")))
        || matches!(
            key.as_str(),
            "ui.developer.previewTransitions" | "ui.mobileScreenProtection"
        )
        || serde_json::to_vec(&value)?.len() > 2 * 1024 * 1024
    {
        return Err(CoreError::new("INVALID_ARGUMENT", "设置内容无效"));
    }
    let db = state.database.clone();
    let preferences = key == "ui.pluginPreferences";
    blocking(move || db.set_setting(&key, value)).await?;
    if preferences {
        let _ = app.emit("plugin-preferences-changed", ());
    }
    Ok(())
}

#[tauri::command]
pub(super) async fn dashboard_load(state: State<'_, AppState>) -> CoreResult<Value> {
    let db = state.database.clone();
    blocking(move || db.load_dashboard("mobile")).await
}

#[tauri::command]
pub(super) async fn dashboard_save(
    state: State<'_, AppState>,
    layouts: Value,
    discarded_images: Option<Vec<String>>,
) -> CoreResult<Value> {
    let db = state.database.clone();
    let root = state.data_dir.clone();
    blocking(move || {
        db.write_dashboard(
            "mobile",
            layouts,
            Some(&root),
            discarded_images.unwrap_or_default(),
        )
    })
    .await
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
pub(super) async fn mobile_application_settings(host: State<'_, AndroidHost>) -> CoreResult<bool> {
    let result = native(&host, "applicationSettings", json!({})).await?;
    Ok(result["opened"] == true)
}

#[tauri::command]
pub(super) async fn cache_clear(
    _activity: crate::storage_maintenance::Activity,
    state: State<'_, AppState>,
    host: State<'_, AndroidHost>,
) -> CoreResult<Value> {
    let data = state.data_dir.clone();
    native(&host, "clearCache", json!({})).await?;
    blocking(move || crate::commands::cache::clear(&data)).await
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
pub(super) async fn backup_list(
    state: State<'_, AppState>,
    remote: Option<bool>,
) -> CoreResult<Value> {
    let remote = remote.unwrap_or_default();
    let sync = state.sync.clone();
    let records = if remote {
        sync.list_remote_backups().await?
    } else {
        blocking(move || sync.list_backups()).await?
    };
    let items = records
        .into_iter()
        .map(|record| {
            json!({
                "path":format!("{}:{}", if remote {"remote"} else {"local"},record.id),
                "id":record.id,
                "createdAt":record.created_at,
                "size":record.size,
                "snapshotKind":record.snapshot_kind,
            })
        })
        .collect();
    Ok(Value::Array(items))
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
    let directory = tempfile::tempdir_in(state.data_dir.join("backups"))?;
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
    let file = temp_file(&state.data_dir, ".islune-backup")?;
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
    path: Option<String>,
    normal: State<'_, crate::storage_maintenance::Normal>,
) -> CoreResult<()> {
    let _restore = normal
        .0
        .try_write()
        .map_err(|_| CoreError::new("STORAGE_BUSY", "正在处理数据，请稍后重试"))?;
    let local_id = path
        .as_deref()
        .and_then(|path| path.strip_prefix("local:"))
        .map(str::to_owned);
    if let Some(remote) = path
        .as_deref()
        .and_then(|path| path.strip_prefix("remote:"))
    {
        let path = state
            .sync
            .list_remote_backups()
            .await?
            .into_iter()
            .find(|record| record.id == remote)
            .ok_or_else(|| CoreError::new("NO_BACKUP", "云端备份已不可用，请刷新后重试"))?
            .path;
        state.sync.restore_backup(RestoreRequest { path }).await?;
    } else if let Some(id) = backup_id.or(local_id) {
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
        if path.is_some() {
            return Err(CoreError::new("NO_BACKUP", "备份标识无效"));
        }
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
pub(super) async fn mobile_read_key(host: State<'_, AndroidHost>) -> CoreResult<Option<String>> {
    let file = tempfile::NamedTempFile::new()?;
    if !pick_import(&host, &file, 64 * 1024).await? {
        return Ok(None);
    }
    let key = std::fs::read_to_string(file.path())?;
    Ok(Some(key.trim().to_owned()))
}

#[tauri::command]
pub(super) async fn mobile_export_key(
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

#[tauri::command]
pub(super) fn privacy_status(state: State<'_, AppState>) -> CoreResult<Value> {
    Ok(
        json!({"captureSupported":true,"captureProtected":state.database.get_setting("ui.mobileScreenProtection")? == true}),
    )
}

#[tauri::command]
pub(super) async fn privacy_set_capture_protection(
    state: State<'_, AppState>,
    host: State<'_, AndroidHost>,
    enabled: bool,
) -> CoreResult<bool> {
    let before = state.database.get_setting("ui.mobileScreenProtection")? == true;
    native(&host, "screenProtection", json!({"enabled":enabled})).await?;
    if let Err(error) = state
        .database
        .set_setting("ui.mobileScreenProtection", json!(enabled))
    {
        let _ = native(&host, "screenProtection", json!({"enabled":before})).await;
        return Err(error);
    }
    Ok(false)
}
