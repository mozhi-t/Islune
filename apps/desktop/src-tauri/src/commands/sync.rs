use crate::{
    core::{
        error::CoreResult,
        sync::types::{ConfigureSync, RestoreRequest},
    },
    state::AppState,
};
use serde_json::Value;
use tauri::{Emitter, State};
#[tauri::command]
pub fn sync_status(state: State<AppState>) -> CoreResult<Value> {
    Ok(serde_json::to_value(state.sync.status()?)?)
}
#[tauri::command]
pub async fn sync_configure(
    state: State<'_, AppState>,
    request: ConfigureSync,
) -> CoreResult<Value> {
    let result = state.sync.configure(request)?;
    Ok(serde_json::to_value(result)?)
}
#[tauri::command]
pub async fn sync_test_connection(state: State<'_, AppState>) -> CoreResult<Value> {
    Ok(serde_json::to_value(state.sync.test_connection().await?)?)
}
#[tauri::command]
pub async fn sync_now(app: tauri::AppHandle, state: State<'_, AppState>) -> CoreResult<Value> {
    let value = serde_json::to_value(state.sync.sync_now().await?)?;
    let _ = app.emit("data-changed", ());
    Ok(value)
}
#[tauri::command]
pub async fn backup_now(state: State<'_, AppState>) -> CoreResult<Value> {
    Ok(serde_json::to_value(state.sync.backup_now().await?)?)
}
#[tauri::command]
pub async fn backup_list(state: State<'_, AppState>, remote: Option<bool>) -> CoreResult<Value> {
    if remote.unwrap_or(false) {
        Ok(serde_json::to_value(
            state.sync.list_remote_backups().await?,
        )?)
    } else {
        Ok(serde_json::to_value(state.sync.list_backups()?)?)
    }
}
#[tauri::command]
pub async fn backup_restore(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    path: String,
) -> CoreResult<Value> {
    let value = serde_json::to_value(state.sync.restore_backup(RestoreRequest { path }).await?)?;
    let _ = app.emit("data-changed", ());
    Ok(value)
}
#[tauri::command]
pub async fn backup_export(state: State<'_, AppState>, path: String) -> CoreResult<Value> {
    let sync = state.sync.clone();
    super::blocking(move || Ok(serde_json::to_value(sync.export_backup(path)?)?)).await
}
#[tauri::command]
pub async fn recovery_export(
    state: State<'_, AppState>,
    passphrase: Option<String>,
) -> CoreResult<String> {
    let sync = state.sync.clone();
    super::blocking(move || sync.export_recovery_key(passphrase)).await
}
#[tauri::command]
pub async fn recovery_import(
    state: State<'_, AppState>,
    recovery_key: String,
    passphrase: Option<String>,
) -> CoreResult<Value> {
    let sync = state.sync.clone();
    super::blocking(move || {
        Ok(serde_json::to_value(
            sync.import_recovery_key(recovery_key, passphrase)?,
        )?)
    })
    .await
}
#[tauri::command]
pub async fn recovery_set_passphrase(
    state: State<'_, AppState>,
    passphrase: String,
) -> CoreResult<Value> {
    Ok(serde_json::to_value(
        state.sync.set_recovery_passphrase(passphrase).await?,
    )?)
}
#[tauri::command]
pub async fn recovery_unlock(state: State<'_, AppState>, passphrase: String) -> CoreResult<Value> {
    Ok(serde_json::to_value(
        state.sync.unlock_with_passphrase(passphrase).await?,
    )?)
}
