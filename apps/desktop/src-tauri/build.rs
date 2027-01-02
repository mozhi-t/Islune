fn main() {
    stage_openssl_debug_symbols().expect("could not stage the OpenSSL PDB for MSVC");
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "capture_create",
            "capture_targets",
            "plugin_procedure",
            "application_capture_open",
            "markdown_import",
            "attachment_import_clipboard_image",
            "application_exit",
            "desktop_update_status",
            "desktop_update_check",
            "desktop_update_preferences",
            "desktop_update_download",
            "desktop_update_install",
            "desktop_update_acknowledge",
            "application_resolve_close",
            "general_preference_set",
            "rendering_status",
            "rendering_preference_set",
            "storage_prepare",
            "storage_choose_destination",
            "storage_begin",
            "database_encryption_prepare",
            "database_encryption_acknowledge",
            "database_encryption_cancel",
            "privacy_status",
            "privacy_set_capture_protection",
            "privacy_password_status",
            "privacy_password_set",
            "privacy_password_disable",
            "privacy_password_configure",
            "privacy_password_lock",
            "privacy_password_unlock",
            "privacy_password_activity",
            "storage_maintenance_ready",
            "storage_maintenance_status",
            "storage_maintenance_frame",
            "storage_maintenance_retry",
            "storage_maintenance_finish",
            "vault_status",
            "vault_retry",
            "vault_initialize",
            "vault_recover",
            "startup_load",
            "service_request",
            "plugin_permissions",
            "sync_conflicts",
            "sync_resolve_conflict",
            "recovery_set_passphrase",
            "recovery_verify_passphrase",
            "recovery_update_passphrase",
            "recovery_set_cloud_backup",
            "recovery_unlock",
            "markdown_export",
            "shortcut_set",
            "shortcut_recording",
            "attachment_cleanup",
            "open_data_directory",
            "cache_clear",
            "developer_avatar",
            "external_open",
            "database_request",
            "setting_get",
            "setting_set",
            "plugin_list",
            "plugin_data_folders",
            "plugin_data_decide",
            "plugin_market_open",
            "plugin_market_catalog",
            "plugin_catalog_restore",
            "plugin_catalog_browse",
            "onboarding_catalog",
            "onboarding_inspect_plugin",
            "onboarding_install_plugin",
            "plugin_catalog_inspect",
            "plugin_catalog_install",
            "plugin_open_market_directory",
            "plugin_updates",
            "plugin_settings_get",
            "plugin_setting_set",
            "plugin_settings_save",
            "plugin_inspect",
            "plugin_install",
            "plugin_enable",
            "plugin_uninstall",
            "plugin_invoke",
            "plugin_contributions",
            "plugin_open_page",
            "catalog_plugin_updates_check",
            "catalog_plugin_update_status",
            "catalog_plugin_update_start",
            "catalog_plugin_update_clear",
            "catalog_plugin_update_restart",
            "dashboard_load",
            "dashboard_image",
            "dashboard_save",
            "search_resources",
            "search_all",
            "resource_request",
            "attachment_import",
            "attachment_read",
            "file_export",
            "file_import",
            "notification_list",
            "notification_send",
            "notification_snapshot",
            "notification_read",
            "notification_delete",
            "notification_popup_snapshot",
            "notification_popup_action",
            "notification_settings_get",
            "notification_settings_update",
            "data_info",
            "data_storage_analysis",
            "data_integrity",
            "sync_status",
            "sync_configure",
            "storage_source_delete",
            "storage_verify",
            "sync_clone_link",
            "sync_clone_receive",
            "sync_clone_share",
            "storage_adoption_status",
            "storage_adoption_dismiss",
            "retained_databases",
            "sync_now",
            "backup_configure",
            "backup_now",
            "backup_list",
            "backup_delete_snapshot",
            "backup_restore",
            "backup_export",
            "recovery_export",
            "recovery_import",
        ]),
    ))
    .expect("Tauri build configuration failed");
}

fn stage_openssl_debug_symbols() -> std::io::Result<()> {
    use std::{env, fs, io, path::PathBuf};

    if !env::var_os("CARGO_CFG_TARGET_ENV").is_some_and(|value| value == "msvc")
        || !env::var_os("DEP_OPENSSL_VENDORED").is_some_and(|value| value == "1")
    {
        return Ok(());
    }
    // openssl-sys installs the vendor PDB beside libcrypto. Rust packs libcrypto's
    // objects into an rlib, and MSVC looks for the PDB beside that rlib in deps/.
    let Some(include) = env::var_os("DEP_OPENSSL_INCLUDE").map(PathBuf::from) else {
        return Ok(());
    };
    let source = include.with_file_name("lib").join("ossl_static.pdb");
    let bytes = match fs::read(&source) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error),
    };
    println!("cargo:rerun-if-changed={}", source.display());
    let out = PathBuf::from(env::var_os("OUT_DIR").expect("Cargo sets OUT_DIR"));
    let profile = out.ancestors().nth(3).expect("Cargo build output layout");
    let destination = profile.join("deps").join("ossl_static.pdb");
    if fs::read(&destination).ok().as_deref() != Some(bytes.as_slice()) {
        fs::write(destination, bytes)?;
    }
    Ok(())
}
