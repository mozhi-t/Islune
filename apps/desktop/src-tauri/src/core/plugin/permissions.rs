use crate::core::{
    database::Database,
    error::{CoreError, CoreResult},
};
use serde_json::Value;

pub const REQUEST_LIMIT: usize = 256 * 1024;

pub fn check_enabled(db: &Database, id: &str) -> CoreResult<()> {
    let plugins = db.plugin_list()?;
    let enabled = plugins
        .as_array()
        .and_then(|items| items.iter().find(|p| p["id"] == id))
        .is_some_and(|p| {
            p["enabled"].as_bool().unwrap_or(false) && p["installed"].as_bool().unwrap_or(true)
        });
    if !enabled {
        return Err(CoreError::new("PLUGIN_DISABLED", "插件未启用或已卸载"));
    }
    Ok(())
}

pub fn authorize(db: &Database, id: &str, operation: &str) -> CoreResult<()> {
    check_enabled(db, id)?;
    let required = match operation {
        "database.select"
        | "database.count"
        | "database.restore"
        | "database.insert"
        | "database.update"
        | "database.delete"
        | "database.procedure"
        | "database.transaction" => "storage.own",
        "storage.get" | "storage.set" | "storage.delete" | "settings.get" | "settings.set" => {
            "storage.own"
        }
        "notifications.send" => "notifications.send",
        "resources.query" => "resources.read",
        "resources.create" => "resources.write",
        "events.publish" => "events.publish",
        "events.subscribe" => "events.subscribe",
        "scheduler.schedule" | "scheduler.cancel" => "scheduler.own",
        "widgets.register" | "commands.register" => return Ok(()),
        _ => {
            return Err(CoreError::new(
                "UNSUPPORTED_OPERATION",
                "插件请求了不支持的 API",
            ));
        }
    };
    if !db.plugin_permissions(id)?.iter().any(|p| p == required) {
        return Err(CoreError::new(
            "PERMISSION_DENIED",
            format!("插件缺少权限：{required}"),
        ));
    }
    Ok(())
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
