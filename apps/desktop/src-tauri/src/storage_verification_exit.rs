use std::sync::Mutex;

use tauri::{AppHandle, Emitter, Manager};
#[cfg(not(target_os = "android"))]
use tauri_plugin_dialog::{DialogExt, MessageDialogKind};
use uuid::Uuid;

use crate::core::error::{CoreError, CoreResult};

const WARNING: &str = "验证流程尚未结束。强制退出会中断迁移或首次同步，部分数据可能尚未上传或下载。请留在 Islune，等待当前步骤完成。";

#[derive(Default)]
pub(super) struct VerificationExit(Mutex<Option<Job>>);

struct Job {
    id: Uuid,
    protected: bool,
    running: bool,
}

pub(super) struct Request<'a> {
    state: &'a VerificationExit,
    id: Uuid,
}

impl VerificationExit {
    pub fn begin(&self, id: Uuid, protected: bool) -> CoreResult<Request<'_>> {
        let mut current = self.0.lock().unwrap();
        let job = current.get_or_insert(Job {
            id,
            protected,
            running: false,
        });
        if job.id != id || job.running {
            return Err(CoreError::new(
                "STORAGE_VERIFICATION_BUSY",
                "存储源验证正在进行",
            ));
        }
        job.protected |= protected;
        job.running = true;
        Ok(Request { state: self, id })
    }

    pub fn protect_startup(&self, id: Uuid) {
        self.0.lock().unwrap().get_or_insert(Job {
            id,
            protected: true,
            running: false,
        });
    }

    fn protected(&self) -> bool {
        self.0
            .lock()
            .unwrap()
            .as_ref()
            .is_some_and(|job| job.protected)
    }
}

impl Request<'_> {
    pub fn set_protected(&self, protected: bool) {
        if let Some(job) = self
            .state
            .0
            .lock()
            .unwrap()
            .as_mut()
            .filter(|job| job.id == self.id)
        {
            job.protected = protected;
        }
    }
}

impl Drop for Request<'_> {
    fn drop(&mut self) {
        let mut current = self.state.0.lock().unwrap();
        if let Some(job) = current.as_mut().filter(|job| job.id == self.id) {
            job.running = false;
            if !job.protected {
                *current = None;
            }
        }
    }
}

pub(super) fn block_exit(app: &AppHandle) -> bool {
    if !app
        .try_state::<VerificationExit>()
        .is_some_and(|state| state.protected())
    {
        return false;
    }
    if let Some(window) = app.get_webview_window("main") {
        #[cfg(not(target_os = "android"))]
        let _ = window.show();
        #[cfg(not(target_os = "android"))]
        let _ = window.set_focus();
        let _ = window.emit("storage-verification-exit-blocked", WARNING);
    }
    #[cfg(not(target_os = "android"))]
    if app.get_webview_window("main").is_none() {
        app.dialog()
            .message(WARNING)
            .title("暂时无法退出 Islune")
            .kind(MessageDialogKind::Warning)
            .show(|_| {});
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn verification_exit_protection_survives_user_steps_but_not_completion() {
        let state = VerificationExit::default();
        let id = Uuid::new_v4();
        let probe = state.begin(id, false).unwrap();
        assert!(!state.protected());
        probe.set_protected(true);
        drop(probe);
        assert!(state.protected());
        assert!(state.begin(Uuid::new_v4(), false).is_err());
        let sync = state.begin(id, true).unwrap();
        assert!(state.begin(id, false).is_err());
        sync.set_protected(false);
        drop(sync);
        assert!(!state.protected());
        assert!(state.begin(Uuid::new_v4(), false).is_ok());
    }
}
