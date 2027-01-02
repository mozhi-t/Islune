//! Shared command admission during Android backup restoration.
use crate::core::{
    database::Database,
    error::{CoreError, CoreResult},
};
use std::sync::Arc;
use tauri::{Manager, Wry, ipc};
use tokio::sync::{OwnedRwLockReadGuard, RwLock};

#[derive(Default)]
pub(crate) struct Normal(pub Arc<RwLock<()>>);

pub(crate) struct Activity {
    _permit: OwnedRwLockReadGuard<()>,
}

impl Normal {
    pub(crate) fn activity(&self) -> CoreResult<Activity> {
        self.0
            .clone()
            .try_read_owned()
            .map(|permit| Activity { _permit: permit })
            .map_err(|_| CoreError::new("STORAGE_BUSY", "正在恢复数据，请稍后重试"))
    }
}

impl ipc::CommandArg<'_, Wry> for Activity {
    fn from_command(command: ipc::CommandItem<'_, Wry>) -> Result<Self, ipc::InvokeError> {
        command
            .message
            .webview_ref()
            .state::<Normal>()
            .activity()
            .map_err(Into::into)
    }
}

pub(crate) fn preview_enabled(database: &Database) -> CoreResult<bool> {
    // Never shorten the privacy lockout on a phone.
    let _ = database;
    Ok(false)
}
