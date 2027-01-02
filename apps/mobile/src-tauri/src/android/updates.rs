//! Android reuses the release feed and signing policy. The renderer receives
//! an offer ID, never an install URL, file path, or permission to install APKs.
use super::{AndroidHost, blocking, native, service_unavailable};
use crate::core::error::{CoreError, CoreResult};
use serde::Serialize;
use serde_json::json;
use std::{
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::{AppHandle, State, ipc::Channel};
use tempfile::NamedTempFile;
use tokio::task::AbortHandle;
use uuid::Uuid;

#[path = "../../../../desktop/src-tauri/src/desktop_updates/feed.rs"]
mod feed;

fn failure(message: &str) -> CoreError {
    CoreError::new("MOBILE_UPDATE", message)
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Offer {
    id: Uuid,
    #[serde(flatten)]
    release: feed::Update,
    size: u64,
    name: String,
    ready: bool,
}

struct Pending {
    offer: Offer,
    file: Option<NamedTempFile>,
}

pub(super) struct Updates {
    cache: PathBuf,
    pending: tokio::sync::Mutex<Option<Pending>>,
    transfer: Mutex<Option<(Uuid, AbortHandle)>>,
}

impl Updates {
    pub(super) fn new(cache: &Path) -> Self {
        let cache = cache.join("app-updates");
        // Android can reclaim the process without running the tempfile destructor.
        // Only the previous process's partial downloads live under this prefix.
        if let Ok(entries) = std::fs::read_dir(&cache) {
            for entry in entries.flatten() {
                let name = entry.file_name();
                let name = name.to_string_lossy();
                if name.starts_with("apk-") && name.ends_with(".part") {
                    let _ = std::fs::remove_file(entry.path());
                }
            }
        }
        Self {
            cache,
            pending: tokio::sync::Mutex::default(),
            transfer: Mutex::default(),
        }
    }
}

fn busy() -> CoreError {
    failure("正在处理软件更新，请稍后重试")
}

fn selected(pending: &mut Option<Pending>, id: Uuid) -> CoreResult<&mut Pending> {
    pending
        .as_mut()
        .filter(|data| data.offer.id == id)
        .ok_or_else(|| failure("此版本的更新信息已失效，请重新检查"))
}

#[tauri::command]
pub(super) async fn mobile_update_check(
    app: AppHandle,
    state: State<'_, Updates>,
    include_beta: bool,
) -> CoreResult<Option<Offer>> {
    let mut pending = state.pending.try_lock().map_err(|_| busy())?;
    let Some(release) = feed::find(&app.package_info().version, include_beta).await? else {
        *pending = None;
        return Ok(None);
    };
    let file = pending.take().and_then(|previous| {
        previous.file.filter(|file| {
            previous.offer.release.version == release.version
                && previous.offer.release.installer.sha256 == release.installer.sha256
                && file.path().is_file()
        })
    });
    let offer = Offer {
        ready: file.is_some(),
        id: Uuid::new_v4(),
        size: release.installer.size,
        name: release.installer.name.clone(),
        release,
    };
    *pending = Some(Pending {
        offer: offer.clone(),
        file,
    });
    Ok(Some(offer))
}

#[tauri::command]
pub(super) async fn mobile_update_download(
    state: State<'_, Updates>,
    id: Uuid,
    request: Uuid,
    progress: Channel<u8>,
) -> CoreResult<bool> {
    let mut pending = state.pending.try_lock().map_err(|_| busy())?;
    let data = selected(&mut pending, id)?;
    let installer = data.offer.release.installer.clone();
    let cache = state.cache.clone();
    let job = {
        let mut transfer = state.transfer.lock().map_err(|_| service_unavailable())?;
        let job = tokio::spawn(async move {
            std::fs::create_dir_all(&cache)?;
            let mut file = tempfile::Builder::new()
                .prefix("apk-")
                .suffix(".part")
                .tempfile_in(cache)?;
            installer
                .download(file.as_file_mut(), |percent| {
                    let _ = progress.send(percent);
                })
                .await?;
            Ok::<_, CoreError>(file)
        });
        *transfer = Some((request, job.abort_handle()));
        job
    };
    let result = job.await;
    // A cancellation that races with the final chunk still discards this file.
    if state
        .transfer
        .lock()
        .map_err(|_| service_unavailable())?
        .take()
        .is_none()
    {
        return Ok(false);
    }
    data.file = Some(result.map_err(|_| failure("安装包下载中断"))??);
    Ok(true)
}

#[tauri::command]
pub(super) fn mobile_update_cancel(state: State<'_, Updates>, request: Uuid) -> CoreResult<()> {
    let mut transfer = state.transfer.lock().map_err(|_| service_unavailable())?;
    if let Some((_, handle)) = transfer.take_if(|(id, _)| *id == request) {
        handle.abort();
    }
    Ok(())
}

// Cache storage may be reclaimed between download and opening the document picker.
// Consume the old file on failure so another check cannot offer it for export.
fn verify_cached(
    file: Option<NamedTempFile>,
    installer: &feed::Installer,
) -> CoreResult<NamedTempFile> {
    let expired = || CoreError::new("MOBILE_UPDATE_CACHE", "安装包已失效，请重新下载");
    let file = file.ok_or_else(expired)?;
    installer
        .verify_file(file.reopen().map_err(|_| expired())?)
        .map_err(|_| expired())?;
    Ok(file)
}

#[tauri::command]
pub(super) async fn mobile_update_export(
    state: State<'_, Updates>,
    host: State<'_, AndroidHost>,
    id: Uuid,
) -> CoreResult<bool> {
    let mut pending = state.pending.try_lock().map_err(|_| busy())?;
    let data = selected(&mut pending, id)?;
    let cached = data.file.take();
    let installer = data.offer.release.installer.clone();
    let file = data
        .file
        .insert(blocking(move || verify_cached(cached, &installer)).await?);
    let result = native(
        &host,
        "exportFile",
        json!({
            "path": file.path(),
            "name": data.offer.name,
            "verifiedApk": true,
        }),
    )
    .await?;
    let saved = result["picked"] == true;
    if saved {
        data.file = None;
    }
    Ok(saved)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn missing_and_damaged_apks_require_a_fresh_download() {
        let installer = serde_json::from_value(json!({
            "name": "test.apk", "url": "", "size": 4, "sha256": "", "signature": "",
            "platform": "android", "arch": "x64", "kind": "apk", "recommended": true
        }))
        .unwrap();
        let cache = tempfile::tempdir().unwrap();
        for kind in ["missing", "damaged", "unlinked"] {
            let file = NamedTempFile::new_in(cache.path()).unwrap();
            let path = file.path().to_owned();
            if kind == "unlinked" {
                std::fs::remove_file(&path).unwrap();
            }
            let result = verify_cached((kind != "missing").then_some(file), &installer);
            assert_eq!(result.unwrap_err().code, "MOBILE_UPDATE_CACHE");
            assert!(!path.exists());
        }
    }

    #[test]
    fn restart_discards_interrupted_apks_without_touching_other_cached_files() {
        let root = tempfile::tempdir().unwrap();
        let cache = root.path().join("app-updates");
        std::fs::create_dir(&cache).unwrap();
        for name in ["apk-interrupted.part", "other.part", "apk-keep.txt"] {
            std::fs::write(cache.join(name), b"cache").unwrap();
        }
        let updates = Updates::new(root.path());
        assert!(!cache.join("apk-interrupted.part").exists());
        assert!(cache.join("other.part").exists());
        assert!(cache.join("apk-keep.txt").exists());
        let mut state = updates.pending.try_lock().unwrap();
        assert!(selected(&mut state, Uuid::new_v4()).is_err());
    }
}
