//! Pairing orchestration. Trusted windows receive progress and opaque IDs,
//! never the storage credentials, root, decrypted package or private keys.
use crate::{
    core::{
        error::CoreResult,
        sync_core::pairing::{self, Join, Share, ShareStatus},
    },
    state::AppState,
    storage_maintenance::Activity,
    storage_verification_exit::VerificationExit,
    vault_boot::{FirstRun, LocalDataChoice},
    vault_window,
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{sync::Mutex, time::Duration};
use tauri::{AppHandle, Emitter, Manager, State, WebviewWindow, ipc::Channel};
use tokio::sync::Mutex as AsyncMutex;
use uuid::Uuid;
use zeroize::Zeroizing;

#[derive(Default)]
pub(crate) struct Pairings {
    source: AsyncMutex<Option<Share>>,
    receiver: AsyncMutex<Option<(Uuid, Join)>>,
    incoming: Mutex<Option<(Uuid, Zeroizing<String>)>>,
}

impl Pairings {
    // Exit may race a closed WebView. Give both endpoints a bounded chance to
    // revoke the invitation. The signed TTL and startup sweep cover crashes.
    pub(crate) fn shutdown(&self) {
        let Ok(mut source) = self.source.try_lock() else {
            return;
        };
        let Ok(mut target) = self.receiver.try_lock() else {
            return;
        };
        if source.is_none() && target.is_none() {
            return;
        }
        tauri::async_runtime::block_on(async {
            let _ = tokio::time::timeout(Duration::from_secs(2), async {
                if let Some(share) = source.take() {
                    let _ = share.cancel().await;
                }
                if let Some((_, join)) = target.take() {
                    let _ = join.cancel().await;
                }
            })
            .await;
        });
    }

    pub(crate) fn has_incoming(&self) -> bool {
        self.incoming.lock().is_ok_and(|slot| slot.is_some())
    }
}

fn lifetime(expires: i64) -> Duration {
    Duration::from_secs((expires - chrono::Utc::now().timestamp()).clamp(0, 600) as u64)
}

// Only a signal goes to the visible trusted window. Never broadcast a URL,
// put it into router history, log it, or start networking from an OS event.
pub(crate) fn incoming(app: &AppHandle, raw: &str) {
    if !pairing::looks_like_link(raw) {
        return;
    }
    let Some(state) = app.try_state::<Pairings>() else {
        return;
    };
    let id = Uuid::new_v4();
    if let Ok(mut slot) = state.incoming.lock() {
        *slot = Some((id, Zeroizing::new(raw.to_owned())));
    }
    #[cfg(target_os = "android")]
    let _ = app.emit_to("main", "sync-clone-incoming", ());
    #[cfg(not(target_os = "android"))]
    if let Some(window) = vault_window::visible_window(app) {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
        let _ = window.emit_to(window.label(), "sync-clone-incoming", ());
    }
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_secs(600)).await;
        let state = handle.state::<Pairings>();
        if let Ok(mut slot) = state.incoming.lock()
            && slot.as_ref().is_some_and(|(current, _)| *current == id)
        {
            *slot = None;
        }
    });
}

pub(crate) fn arguments(app: &AppHandle, args: &[String]) {
    if let [_, url] = args {
        incoming(app, url);
    }
}

#[tauri::command]
pub(crate) fn sync_clone_link(state: State<Pairings>) -> CoreResult<Option<String>> {
    let mut slot = state.incoming.lock().map_err(|_| pairing::unavailable())?;
    Ok(slot.take().map(|(_, link)| link.to_string()))
}

// Stop accepting approvals before doing network I/O. Even an offline user
// can leave the dialog. Retries retain only the scoped cleanup handle.
async fn revoke(share: Share) -> CoreResult<()> {
    let (objects, provider) = share.cleanup_handle();
    let expires = share.expires();
    let result = tokio::time::timeout(Duration::from_secs(4), share.cancel()).await;
    if matches!(result, Ok(Ok(()))) {
        return Ok(());
    }
    tauri::async_runtime::spawn(async move {
        for delay in [5, 15, 30, 60, 120, 180] {
            tokio::time::sleep(Duration::from_secs(delay)).await;
            if lifetime(expires).is_zero() || objects.try_remove(provider.as_ref()).await.is_ok() {
                break;
            }
        }
    });
    Err(crate::core::error::CoreError::new(
        "PAIRING_REVOKE_PENDING",
        "本机已停止分享，暂时无法确认远端清理。Islune 会自动重试，已授权的设备仍可能在链接过期前接收配置。",
    ))
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
pub(crate) enum ShareRequest {
    Start,
    Poll { id: Uuid },
    Approve { id: Uuid, code: String },
    Cancel { id: Uuid },
}

#[tauri::command]
pub(crate) async fn sync_clone_share(
    _activity: Activity,
    app: AppHandle,
    workspace: State<'_, AppState>,
    state: State<'_, Pairings>,
    request: ShareRequest,
) -> CoreResult<Value> {
    let mut slot = state.source.lock().await;
    let id = match &request {
        ShareRequest::Start => {
            if let Some(previous) = slot.take() {
                revoke(previous).await?;
            }
            let share = workspace.sync.create_share().await?;
            let id = share.id();
            let result = json!({ "state": "sharing", "id": id, "link": share.link()?, "expiresAt": share.expires() });
            let wait = lifetime(share.expires());
            let (objects, provider) = share.cleanup_handle();
            *slot = Some(share);
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(wait).await;
                let state = app.state::<Pairings>();
                let mut slot = state.source.lock().await;
                if slot.as_ref().is_some_and(|source| source.id() == id) {
                    *slot = None;
                }
                drop(slot);
                let _ = objects.try_remove(provider.as_ref()).await;
            });
            return Ok(result);
        }
        ShareRequest::Poll { id }
        | ShareRequest::Approve { id, .. }
        | ShareRequest::Cancel { id } => *id,
    };
    let source = slot
        .as_mut()
        .filter(|s| s.id() == id)
        .ok_or_else(pairing::unavailable)?;
    let status = match request {
        ShareRequest::Approve { code, .. } => source.approve(&workspace.sync, &code).await,
        ShareRequest::Cancel { .. } => {
            revoke(slot.take().ok_or_else(pairing::unavailable)?).await?;
            return Ok(Value::Null);
        }
        _ => source.poll().await,
    };
    if matches!(status, Ok(ShareStatus::Bound))
        || status
            .as_ref()
            .is_err_and(|e| e.code == "PAIRING_CANCELLED")
    {
        *slot = None;
    }
    Ok(serde_json::to_value(status?)?)
}

#[derive(Deserialize)]
#[serde(
    tag = "action",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub(crate) enum JoinRequest {
    Connect {
        link: String,
    },
    Poll,
    Apply {
        local_data: Option<LocalDataChoice>,
        first_run: Option<FirstRun>,
    },
    Cancel,
}

#[tauri::command]
pub(crate) async fn sync_clone_receive(
    _activity: Activity,
    window: WebviewWindow,
    state: State<'_, Pairings>,
    job_id: Uuid,
    request: JoinRequest,
    progress: Channel<String>,
) -> CoreResult<Value> {
    let app = window.app_handle();
    #[cfg(not(target_os = "android"))]
    let fresh = window.label() == "vault-locked";
    #[cfg(target_os = "android")]
    let fresh = app.try_state::<AppState>().is_none();
    if fresh && !vault_window::can_initialize(app) {
        return Err(vault_window::locked_error());
    }
    let mut slot = state.receiver.lock().await;
    if let JoinRequest::Connect { link } = &request
        && slot.as_ref().is_none_or(|(id, _)| *id != job_id)
    {
        let join = Join::open(link.trim()).await?;
        let wait = lifetime(join.expires());
        *slot = Some((job_id, join));
        let handle = app.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(wait).await;
            let state = handle.state::<Pairings>();
            let mut slot = state.receiver.lock().await;
            if slot.as_ref().is_some_and(|(id, _)| *id == job_id) {
                *slot = None;
            }
        });
    }
    let (_, join) = slot
        .as_mut()
        .filter(|(id, _)| *id == job_id)
        .ok_or_else(pairing::unavailable)?;
    match request {
        JoinRequest::Connect { .. } => {
            join.request().await?;
            Ok(json!({ "state": "waiting", "code": join.code(), "expiresAt": join.expires() }))
        }
        JoinRequest::Poll => {
            Ok(json!({ "state": if join.authorized().await? { "authorized" } else { "waiting" } }))
        }
        JoinRequest::Cancel => {
            let _ = tokio::time::timeout(Duration::from_secs(3), join.cancel()).await;
            *slot = None;
            Ok(Value::Null)
        }
        JoinRequest::Apply {
            local_data,
            first_run,
        } => {
            let report = |step: &'static str, _: Option<(usize, usize)>| {
                let _ = progress.send(step.to_owned());
            };
            let exits = app.state::<VerificationExit>();
            let guard = exits.begin(job_id, false)?;
            let binding = join.verify(&report).await?;
            report("checkRoot", None);
            guard.set_protected(true);
            let result = if fresh {
                report("initialize", None);
                vault_window::initialize_paired(
                    app,
                    &binding,
                    job_id,
                    first_run.ok_or_else(pairing::unavailable)?,
                )
                .await
                .map(|()| true)
            } else {
                report("changeRoot", None);
                binding.bind(&app.state::<AppState>().sync, job_id, local_data)
            };
            if !matches!(result, Ok(true)) {
                guard.set_protected(false);
                result?;
                return Ok(json!({ "state": "choose" }));
            }
            // The durable adoption job is the commit point. A lost receipt must
            // never roll it back or require another approval after restart.
            report("restart", None);
            let _ = tokio::time::timeout(Duration::from_secs(5), join.acknowledge(&binding)).await;
            *slot = None;
            #[cfg(not(target_os = "android"))]
            app.request_restart();
            #[cfg(target_os = "android")]
            crate::android::restart(app).await?;
            Ok(json!({ "state": "restarting" }))
        }
    }
}
