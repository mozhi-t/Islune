//! Cross-platform commands. Path-taking desktop commands are never registered
//! on Android. Documents are exchanged through the Android system picker.
pub(crate) use crate::android::{blocking, plugins};
#[path = "../../../desktop/src-tauri/src/commands/cache.rs"]
pub(crate) mod cache;
#[path = "../../../desktop/src-tauri/src/commands/capture.rs"]
pub(crate) mod capture;
#[path = "../../../desktop/src-tauri/src/commands/data.rs"]
#[allow(dead_code)]
pub(crate) mod data;
#[path = "../../../desktop/src-tauri/src/commands/developer_avatar.rs"]
pub(crate) mod developer_avatar;
#[path = "../../../desktop/src-tauri/src/commands/pairing.rs"]
#[allow(dead_code)]
pub(crate) mod pairing;
#[path = "../../../desktop/src-tauri/src/commands/sync.rs"]
#[allow(dead_code)]
pub(crate) mod sync;
