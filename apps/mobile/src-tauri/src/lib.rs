#[cfg(target_os = "android")]
mod android;
#[cfg(target_os = "android")]
#[path = "../../../desktop/src-tauri/src/core/mod.rs"]
#[allow(dead_code)]
mod core;
#[cfg(target_os = "android")]
#[path = "../../../desktop/src-tauri/src/storage.rs"]
#[allow(dead_code)]
mod storage;
#[cfg(target_os = "android")]
#[path = "../../../desktop/src-tauri/src/vault_boot.rs"]
mod vault_boot;

#[cfg(target_os = "android")]
#[tauri::mobile_entry_point]
pub fn run() {
    android::run();
}
