#[cfg(not(target_os = "android"))]
use crate::core::sync_core::RestoreRequest;
use crate::{
    core::{
        error::CoreResult,
        sync_core::{
            BackupScheduleUpdate, ConfigureSync, PassphraseChange, PassphraseVerification,
            StorageVerificationRequest, VerificationOutcome,
        },
    },
    state::AppState,
};
use serde_json::Value;
#[cfg(not(target_os = "android"))]
use std::sync::atomic::{AtomicU8, Ordering};
use tauri::{Emitter, Manager, State, WebviewWindow};
use uuid::Uuid;
#[cfg(not(target_os = "android"))]
use zeroize::Zeroizing;
#[tauri::command]
pub fn sync_status(
    _activity: crate::storage_maintenance::Activity,
    state: State<AppState>,
) -> CoreResult<Value> {
    Ok(serde_json::to_value(state.sync.status()?)?)
}
#[tauri::command]
pub async fn sync_configure(
    _activity: crate::storage_maintenance::Activity,
    state: State<'_, AppState>,
    request: ConfigureSync,
    preserve_backup_settings: Option<bool>,
) -> CoreResult<Value> {
    let result = state
        .sync
        .configure_storage_source(request, preserve_backup_settings.unwrap_or(false))?;
    Ok(serde_json::to_value(result)?)
}
#[tauri::command]
pub fn storage_source_delete(
    _activity: crate::storage_maintenance::Activity,
    state: State<AppState>,
) -> CoreResult<Value> {
    Ok(serde_json::to_value(state.sync.delete_storage_source()?)?)
}
#[tauri::command]
pub async fn backup_configure(
    _activity: crate::storage_maintenance::Activity,
    state: State<'_, AppState>,
    request: BackupScheduleUpdate,
) -> CoreResult<Value> {
    let result = state.sync.update_backup_schedule(request).await?;
    Ok(serde_json::to_value(result)?)
}
#[tauri::command]
pub async fn sync_conflicts(
    _activity: crate::storage_maintenance::Activity,
    state: State<'_, AppState>,
) -> CoreResult<Value> {
    let sync = state.sync.clone();
    super::blocking(move || sync.conflicts()).await
}
#[tauri::command]
pub async fn sync_resolve_conflict(
    _activity: crate::storage_maintenance::Activity,
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    id: String,
    use_remote: bool,
) -> CoreResult<Value> {
    let sync = state.sync.clone();
    let result = super::blocking(move || sync.resolve_conflict(&id, use_remote)).await;
    if result.is_ok() {
        let _ = app.emit("data-changed", ());
    }
    result
}

#[tauri::command]
pub(crate) async fn storage_verify(
    _activity: crate::storage_maintenance::Activity,
    state: State<'_, AppState>,
    window: WebviewWindow,
    job_id: Uuid,
    request: StorageVerificationRequest,
) -> CoreResult<Value> {
    use crate::storage_verification_exit::VerificationExit;

    let exit_lock = window.state::<VerificationExit>();
    let exit_request = exit_lock.begin(
        job_id,
        matches!(
            request,
            StorageVerificationRequest::ConfirmSync { .. } | StorageVerificationRequest::Resume
        ),
    )?;
    let checking_bucket = matches!(request, StorageVerificationRequest::Begin);
    let report = |step: &'static str, progress: Option<(usize, usize)>| {
        if checking_bucket && matches!(step, "initialize" | "key") {
            exit_request.set_protected(true);
        }
        let _ = window.emit(
            "storage-verification-progress",
            serde_json::json!({
                "id": job_id, "step": step, "count": progress,
            }),
        );
    };
    let outcome = state
        .sync
        .verify_storage(job_id, request, &report, || {
            let _ = window.app_handle().emit("data-changed", ());
        })
        .await?;
    if matches!(outcome, VerificationOutcome::Restarting) {
        #[cfg(not(target_os = "android"))]
        window.app_handle().request_restart();
        #[cfg(target_os = "android")]
        crate::android::restart(window.app_handle()).await?;
    }
    exit_request.set_protected(matches!(
        outcome,
        VerificationOutcome::RecoveryKey { .. }
            | VerificationOutcome::ConfirmSync { .. }
            | VerificationOutcome::Restarting
    ));
    Ok(serde_json::to_value(outcome)?)
}

#[tauri::command]
pub(crate) fn storage_adoption_status(
    _activity: crate::storage_maintenance::Activity,
    state: State<AppState>,
) -> CoreResult<Value> {
    Ok(serde_json::to_value(state.sync.storage_adoption_status()?)?)
}

#[tauri::command]
pub(crate) fn storage_adoption_dismiss(
    _activity: crate::storage_maintenance::Activity,
    app: tauri::AppHandle,
    state: State<AppState>,
    job_id: Uuid,
) -> CoreResult<()> {
    let exit_lock = app.state::<crate::storage_verification_exit::VerificationExit>();
    let exit_request = exit_lock.begin(job_id, false)?;
    state.sync.dismiss_storage_adoption(job_id)?;
    exit_request.set_protected(false);
    Ok(())
}

#[tauri::command]
pub(crate) fn retained_databases(
    _activity: crate::storage_maintenance::Activity,
    state: State<AppState>,
) -> CoreResult<Value> {
    Ok(serde_json::to_value(state.sync.retained_databases()?)?)
}
#[tauri::command]
pub async fn sync_now(
    _activity: crate::storage_maintenance::Activity,
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> CoreResult<Value> {
    let result = state.sync.sync_now().await;
    if !result
        .as_ref()
        .is_err_and(|error| error.code == "SYNC_BUSY")
    {
        let _ = app.emit("data-changed", ());
    }
    Ok(serde_json::to_value(result?)?)
}
#[tauri::command]
pub async fn backup_now(
    _activity: crate::storage_maintenance::Activity,
    state: State<'_, AppState>,
) -> CoreResult<Value> {
    Ok(serde_json::to_value(state.sync.backup_now().await?)?)
}
#[cfg(not(target_os = "android"))]
#[tauri::command]
pub async fn backup_list(
    _activity: crate::storage_maintenance::Activity,
    state: State<'_, AppState>,
    remote: Option<bool>,
) -> CoreResult<Value> {
    if remote.unwrap_or(false) {
        Ok(serde_json::to_value(
            state.sync.list_remote_backups().await?,
        )?)
    } else {
        Ok(serde_json::to_value(state.sync.list_backups()?)?)
    }
}
#[cfg(not(target_os = "android"))]
#[tauri::command]
pub async fn backup_delete_snapshot(
    _activity: crate::storage_maintenance::Activity,
    state: State<'_, AppState>,
    backup_id: String,
) -> CoreResult<()> {
    let sync = state.sync.clone();
    super::blocking(move || sync.delete_local_snapshot(&backup_id)).await
}

#[cfg(not(target_os = "android"))]
#[tauri::command]
pub async fn backup_restore(
    _activity: crate::storage_maintenance::Activity,
    window: WebviewWindow,
    state: State<'_, AppState>,
    path: String,
    progress_id: Option<Uuid>,
    recovery_key: Option<String>,
) -> CoreResult<Value> {
    let request = RestoreRequest { path };
    let record = if progress_id.is_some() || recovery_key.is_some() {
        let last = AtomicU8::new(u8::MAX);
        let report = |step, percent| {
            if let Some(id) = progress_id
                && last.swap(percent, Ordering::Relaxed) != percent
            {
                let _ = window.emit(
                    "backup-restore-progress",
                    serde_json::json!({ "id": id, "step": step, "percent": percent }),
                );
            }
        };
        state
            .sync
            .restore_backup_with_progress(request, recovery_key.map(Zeroizing::new), &report)
            .await?
    } else {
        state.sync.restore_backup(request).await?
    };
    let value = serde_json::to_value(record)?;
    state.plugins.reload_after_restore()?;
    super::plugins::close_invalid_windows(window.app_handle());
    let _ = window.app_handle().emit("plugins-changed", ());
    let _ = window.app_handle().emit("data-changed", ());
    Ok(value)
}
#[cfg(not(target_os = "android"))]
#[tauri::command]
pub async fn backup_export(
    _activity: crate::storage_maintenance::Activity,
    state: State<'_, AppState>,
    path: String,
) -> CoreResult<Value> {
    let sync = state.sync.clone();
    super::blocking(move || Ok(serde_json::to_value(sync.export_backup(path)?)?)).await
}
#[tauri::command]
pub async fn recovery_export(
    _activity: crate::storage_maintenance::Activity,
    state: State<'_, AppState>,
    passphrase: Option<String>,
    as_json: Option<bool>,
) -> CoreResult<String> {
    let sync = state.sync.clone();
    super::blocking(move || {
        if as_json.unwrap_or_default() || passphrase.is_some() {
            sync.export_recovery_key(passphrase)
        } else {
            sync.export_root_key()
        }
    })
    .await
}
#[tauri::command]
pub async fn recovery_import(
    _activity: crate::storage_maintenance::Activity,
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
    _activity: crate::storage_maintenance::Activity,
    state: State<'_, AppState>,
    passphrase: String,
    vault_id: Option<String>,
) -> CoreResult<Value> {
    let result = match vault_id {
        Some(id) => state.sync.set_vault_passphrase(&id, passphrase).await?,
        None => state.sync.set_recovery_passphrase(passphrase).await?,
    };
    Ok(serde_json::to_value(result)?)
}
#[tauri::command]
pub async fn recovery_verify_passphrase(
    _activity: crate::storage_maintenance::Activity,
    state: State<'_, AppState>,
    vault_id: String,
    passphrase: String,
) -> CoreResult<PassphraseVerification> {
    state.sync.verify_passphrase(&vault_id, passphrase).await
}
#[tauri::command]
pub async fn recovery_update_passphrase(
    _activity: crate::storage_maintenance::Activity,
    state: State<'_, AppState>,
    verification_id: Uuid,
    change: PassphraseChange,
) -> CoreResult<()> {
    state.sync.update_passphrase(verification_id, change).await
}
#[tauri::command]
pub async fn recovery_set_cloud_backup(
    _activity: crate::storage_maintenance::Activity,
    state: State<'_, AppState>,
    vault_id: String,
    enabled: bool,
) -> CoreResult<Value> {
    Ok(serde_json::to_value(
        state.sync.set_cloud_key_backup(&vault_id, enabled).await?,
    )?)
}
#[tauri::command]
pub async fn recovery_unlock(
    _activity: crate::storage_maintenance::Activity,
    state: State<'_, AppState>,
    passphrase: String,
) -> CoreResult<Value> {
    Ok(serde_json::to_value(
        state.sync.unlock_with_passphrase(passphrase).await?,
    )?)
}
