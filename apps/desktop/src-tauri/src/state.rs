use crate::core::{
    database::Database, plugin::PluginManager, services::CoreServices, sync::SyncService,
};
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{Arc, Mutex},
};

pub struct AppState {
    pub database: Arc<Database>,
    pub plugins: Arc<PluginManager>,
    pub official_updates: crate::official_plugin_updates::OfficialUpdates,
    pub(super) bundled_plugin_error: Option<crate::core::error::CoreError>,
    pub sync: Arc<SyncService>,
    pub services: Arc<CoreServices>,
    pub data_dir: PathBuf,
    pub plugin_windows: Mutex<HashMap<String, String>>,
    pub(super) privacy_password: crate::privacy_password::PrivacyPassword,
}
