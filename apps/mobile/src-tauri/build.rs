fn main() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("android") {
        tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
            tauri_build::AppManifest::new().commands(&[
                "mobile_vault_open",
                "setting_get",
                "setting_set",
                "dashboard_load",
                "dashboard_save",
                "data_info",
                "data_integrity",
                "cache_clear",
                "attachment_cleanup",
                "backup_export",
                "backup_pick",
                "backup_restore",
                "backup_cancel",
                "recovery_export",
                "plugin_list",
                "plugin_contributions",
                "plugin_invoke",
                "plugin_inspect",
                "plugin_cancel_install",
                "plugin_install",
                "plugin_enable",
                "plugin_permissions",
                "plugin_uninstall",
                "plugin_open",
                "plugin_position",
                "plugin_close",
                "mobile_back_listener",
                "mobile_finish",
            ]),
        ))
        .expect("Android Tauri build configuration failed");
    }
}
