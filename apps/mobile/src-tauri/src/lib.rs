#![recursion_limit = "512"]

#[cfg(target_os = "android")]
mod android;
#[cfg(target_os = "android")]
#[path = "../../../desktop/src-tauri/src/core/mod.rs"]
#[allow(dead_code)]
mod core;
#[cfg(any(target_os = "android", test))]
mod plugin_entry;
#[cfg(any(target_os = "android", test))]
mod plugin_panes;
#[cfg(target_os = "android")]
#[path = "../../../desktop/src-tauri/src/storage.rs"]
#[allow(dead_code)]
mod storage;
#[cfg(target_os = "android")]
#[path = "../../../desktop/src-tauri/src/vault_boot.rs"]
mod vault_boot;

#[cfg(target_os = "android")]
#[path = "../../../desktop/src-tauri/src/plugin_system/catalog/mod.rs"]
#[allow(dead_code)]
mod catalog_plugin_updates;
#[cfg(target_os = "android")]
mod commands;
#[cfg(target_os = "android")]
#[path = "../../../desktop/src-tauri/src/notification_disturb.rs"]
mod notification_disturb;
#[cfg(target_os = "android")]
#[path = "../../../desktop/src-tauri/src/notification_message.rs"]
mod notification_message;
#[cfg(target_os = "android")]
#[path = "../../../desktop/src-tauri/src/privacy_password.rs"]
mod privacy_password;
#[cfg(target_os = "android")]
mod storage_maintenance;
#[cfg(target_os = "android")]
#[path = "../../../desktop/src-tauri/src/storage_verification_exit.rs"]
mod storage_verification_exit;
#[cfg(target_os = "android")]
use android as state;
#[cfg(target_os = "android")]
use android as vault_window;

#[cfg(target_os = "android")]
#[tauri::mobile_entry_point]
pub fn run() {
    android::run();
}
