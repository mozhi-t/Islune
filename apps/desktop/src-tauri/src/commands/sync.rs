use crate::{
    core::{
        error::CoreResult,
        sync::types::{BackupScheduleUpdate, ConfigureSync, RestoreRequest},
    },
    state::AppState,
};
use serde_json::Value;
use std::sync::atomic::{AtomicU8, Ordering};
use tauri::{Emitter, Manager, State, WebviewWindow};
use uuid::Uuid;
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
#[derive(serde::Deserialize)]
#[serde(
    tag = "action",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(crate) enum StorageVerificationRequest {
    Begin,
    RecoveryKey {
        vault_id: String,
        recovery_key: String,
        passphrase: Option<String>,
        use_cloud_passphrase: bool,
    },
    ConfirmSync {
        vault_id: String,
        changes_root: bool,
        local_data: Option<crate::vault_boot::LocalDataChoice>,
    },
    Resume,
    SetPassphrase {
        passphrase: String,
    },
}

#[tauri::command]
pub(crate) async fn storage_verify(
    _activity: crate::storage_maintenance::Activity,
    state: State<'_, AppState>,
    window: WebviewWindow,
    job_id: Uuid,
    request: StorageVerificationRequest,
) -> CoreResult<Value> {
    use crate::{
        core::sync::verification::VerificationOutcome,
        storage_verification_exit::VerificationExit,
        vault_boot::{AdoptionPhase, Workspace},
    };

    let exit_lock = window.state::<VerificationExit>();
    let exit_request = exit_lock.begin(
        job_id,
        matches!(
            request,
            StorageVerificationRequest::ConfirmSync { .. } | StorageVerificationRequest::Resume
        ),
    )?;
    let workspace = Workspace {
        root: state.data_dir.clone(),
    };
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
    let outcome = match request {
        StorageVerificationRequest::Begin => state.sync.begin_storage_verification(&report).await?,
        StorageVerificationRequest::RecoveryKey {
            vault_id,
            recovery_key,
            passphrase,
            use_cloud_passphrase,
        } => {
            state
                .sync
                .verify_storage_recovery_key(
                    vault_id,
                    recovery_key,
                    passphrase,
                    use_cloud_passphrase,
                    &report,
                )
                .await?
        }
        StorageVerificationRequest::ConfirmSync {
            vault_id,
            changes_root: true,
            local_data,
        } => {
            let outcome = state
                .sync
                .prepare_storage_adoption(job_id, vault_id, local_data, &report)
                .await?;
            if matches!(outcome, VerificationOutcome::Restarting) {
                window.app_handle().request_restart();
            }
            outcome
        }
        StorageVerificationRequest::ConfirmSync {
            vault_id,
            changes_root: false,
            ..
        } => {
            if state.sync.status()?.config.vault_id != vault_id {
                return Err(crate::core::sync::encryption::authentication_error());
            }
            first_storage_sync(&state, &window, false, &report).await?
        }
        StorageVerificationRequest::Resume => {
            let task = workspace
                .storage_adoption()?
                .filter(|task| task.id == job_id && task.phase == AdoptionPhase::Ready)
                .ok_or_else(|| {
                    crate::core::error::CoreError::new(
                        "VAULT_ADOPTION_UNAVAILABLE",
                        "当前没有可继续的迁移任务",
                    )
                })?;
            let outcome =
                first_storage_sync(&state, &window, task.merges_local_data(), &report).await?;
            workspace.complete_storage_adoption(task.id)?;
            outcome
        }
        StorageVerificationRequest::SetPassphrase { passphrase } => {
            report("passphrase", None);
            state
                .sync
                .set_verified_recovery_passphrase(passphrase)
                .await?;
            VerificationOutcome::Ready
        }
    };
    if checking_bucket && matches!(outcome, VerificationOutcome::Synced { .. }) {
        let _ = window.app_handle().emit("data-changed", ());
    }
    exit_request.set_protected(matches!(
        outcome,
        VerificationOutcome::RecoveryKey { .. }
            | VerificationOutcome::ConfirmSync { .. }
            | VerificationOutcome::Restarting
    ));
    Ok(serde_json::to_value(outcome)?)
}

async fn first_storage_sync(
    state: &AppState,
    window: &WebviewWindow,
    merge_local: bool,
    report: &crate::core::sync::verification::Report<'_>,
) -> CoreResult<crate::core::sync::verification::VerificationOutcome> {
    let result = state.sync.first_storage_sync(merge_local, report).await;
    let _ = window.app_handle().emit("data-changed", ());
    crate::core::sync::verification::VerificationOutcome::from_first_sync(result?)
}

#[tauri::command]
pub(crate) fn storage_adoption_status(
    _activity: crate::storage_maintenance::Activity,
    state: State<AppState>,
) -> CoreResult<Value> {
    let workspace = crate::vault_boot::Workspace {
        root: state.data_dir.clone(),
    };
    Ok(match workspace.storage_adoption()? {
        Some(task) => {
            serde_json::json!({ "id": task.id, "phase": task.phase, "message": task.message })
        }
        None => Value::Null,
    })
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
    crate::vault_boot::Workspace {
        root: state.data_dir.clone(),
    }
    .dismiss_storage_adoption(job_id)?;
    exit_request.set_protected(false);
    Ok(())
}

#[tauri::command]
pub(crate) fn retained_databases(
    _activity: crate::storage_maintenance::Activity,
    state: State<AppState>,
) -> CoreResult<Value> {
    let workspace = crate::vault_boot::Workspace {
        root: state.data_dir.clone(),
    };
    Ok(serde_json::to_value(workspace.retained_databases()?)?)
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
) -> CoreResult<String> {
    let sync = state.sync.clone();
    super::blocking(move || sync.export_recovery_key(passphrase)).await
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
) -> CoreResult<Value> {
    Ok(serde_json::to_value(
        state.sync.set_recovery_passphrase(passphrase).await?,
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
