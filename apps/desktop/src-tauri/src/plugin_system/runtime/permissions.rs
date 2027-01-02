use crate::core::{
    database::Database,
    error::{CoreError, CoreResult},
};
use serde_json::Value;

pub const REQUEST_LIMIT: usize = 256 * 1024;

pub fn check_enabled(db: &Database, id: &str) -> CoreResult<()> {
    let connection = db.lock()?;
    crate::core::database::ensure_active(&connection, id)
        .map_err(|_| CoreError::new("PLUGIN_DISABLED", "插件未启用或已卸载"))
}

pub fn require(db: &Database, id: &str, permission: &str) -> CoreResult<()> {
    let connection = db.lock()?;
    crate::core::database::ensure_active(&connection, id)?;
    crate::core::database::require_permission(&connection, id, permission)
}

pub fn authorize(db: &Database, id: &str, operation: &str) -> CoreResult<()> {
    let required = match operation {
        "database.select"
        | "database.count"
        | "database.restore"
        | "database.insert"
        | "database.update"
        | "database.delete"
        | "database.procedure"
        | "database.transaction" => "storage.own",
        "storage.get"
        | "storage.set"
        | "storage.delete"
        | "settings.get"
        | "settings.set"
        | "pluginData.ensure"
        | "pluginData.status"
        | "pluginData.requestSync"
        | "pluginData.disableSync"
        | "pluginData.mkdir"
        | "pluginData.list"
        | "pluginData.read"
        | "pluginData.write"
        | "pluginData.cancelWrite"
        | "pluginData.evict"
        | "pluginData.remove"
        | "pluginData.listRemote"
        | "pluginData.requestDownload" => "storage.own",
        "notifications.send" => "notifications.send",
        "resources.query" => "resources.read",
        "resources.create" => "resources.write",
        "events.publish" => "events.publish",
        "events.subscribe" => "events.subscribe",
        "scheduler.schedule" | "scheduler.cancel" => "scheduler.own",
        "resources.discover" | "widgets.register" | "commands.register" => {
            return check_enabled(db, id);
        }
        _ => {
            return Err(CoreError::new(
                "UNSUPPORTED_OPERATION",
                "插件请求了不支持的 API",
            ));
        }
    };
    require(db, id, required)
}

/// Unattended catalog provisioning has no permission review. Keep it limited to own storage.
pub(super) fn initial_grants(requested: &[String]) -> Vec<String> {
    requested
        .iter()
        .filter(|grant| grant.as_str() == "storage.own")
        .cloned()
        .collect()
}

pub fn validate_grants(requested: &[String], granted: &[String]) -> CoreResult<()> {
    if granted.iter().any(|p| !requested.contains(p)) {
        return Err(CoreError::new(
            "PERMISSION_DENIED",
            "不能授予插件未声明的权限",
        ));
    }
    Ok(())
}

pub fn bounded_json(value: &Value) -> CoreResult<()> {
    if serde_json::to_vec(value)?.len() > REQUEST_LIMIT {
        return Err(CoreError::new("REQUEST_TOO_LARGE", "插件请求超过大小限制"));
    }
    Ok(())
}
