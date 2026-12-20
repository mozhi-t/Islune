use std::collections::HashSet;
use std::sync::LazyLock;

use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Map, Value, json};

use super::{now, validate_key};
use crate::core::error::{CoreError, CoreResult};

const GROUPS: &[&str] = &[
    "ui.preferences",
    "ui.shortcuts",
    "ui.pluginPreferences",
    "general.preferences",
    "notifications.preferences",
    "sync.preferences",
];

static SCHEMA: LazyLock<jsonschema::Validator> = LazyLock::new(|| {
    let spec = serde_json::from_str(include_str!(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../../packages/plugin-protocol/schemas/settings.schema.json"
    )))
    .expect("bundled settings schema is JSON");
    jsonschema::validator_for(&spec).expect("bundled settings schema is valid")
});

fn invalid(message: impl Into<String>) -> CoreError {
    CoreError::new("INVALID_ARGUMENT", message)
}

pub fn declaration(bytes: &[u8], official: bool, actions: &[String]) -> CoreResult<Value> {
    if bytes.len() > 128 * 1024 {
        return Err(invalid("插件设置声明超过大小限制"));
    }
    let document: Value = serde_json::from_slice(bytes)?;
    if let Err(error) = SCHEMA.validate(&document) {
        return Err(invalid(format!("插件设置声明无效：{error}")));
    }
    let mut groups = HashSet::new();
    let mut keys = HashSet::new();
    for group in document["groups"].as_array().unwrap() {
        if !groups.insert(group["id"].as_str().unwrap()) {
            return Err(invalid("插件设置分类 ID 必须唯一"));
        }
        for option in group["options"].as_array().unwrap() {
            if keys.len() >= 128 || !keys.insert(option["key"].as_str().unwrap()) {
                return Err(invalid("插件设置键必须唯一，每个插件最多 128 项"));
            }
            if option["type"] == "action" {
                let action = option["action"].as_str().unwrap_or_default();
                if let Some(name) = action.strip_prefix("invoke.") {
                    if !actions.iter().any(|declared| declared == name) {
                        return Err(invalid("设置操作未在插件清单中声明"));
                    }
                } else if let Some(group) = action.strip_prefix("reset.") {
                    let prefix = format!("{group}.");
                    if group.is_empty()
                        || !options(&document).any(|field| {
                            field["key"]
                                .as_str()
                                .is_some_and(|key| key.starts_with(&prefix))
                        })
                    {
                        return Err(invalid("恢复默认值的范围必须包含本插件已声明的设置"));
                    }
                } else if !official
                    && !action
                        .strip_prefix("collection.")
                        .is_some_and(|s| s.starts_with(|c: char| c.is_ascii_alphabetic()))
                {
                    return Err(invalid("设置操作只能调用本插件声明的入口"));
                }
            } else if !valid(option, &option["default"]) {
                return Err(invalid("插件设置默认值与声明不符"));
            }
            if let Some(choices) = option["choices"].as_array()
                && choices
                    .iter()
                    .map(|choice| choice["value"].as_str())
                    .collect::<HashSet<_>>()
                    .len()
                    != choices.len()
            {
                return Err(invalid("插件设置候选值必须唯一"));
            }
        }
    }
    Ok(document)
}

pub fn legacy(manifest: &Value) -> Value {
    json!({"schemaVersion":1,"groups": if let Some(options) = manifest["settingsOptions"].as_array() {
        vec![json!({"id":"legacy","title":"插件选项","options":options})]
    } else {
        Vec::new()
    }})
}

fn valid(option: &Value, value: &Value) -> bool {
    match option["type"].as_str() {
        Some("boolean") => value.is_boolean(),
        Some("text") => value
            .as_str()
            .is_some_and(|text| text.chars().count() <= 1000),
        Some("number") => value.as_f64().is_some_and(|number| {
            (option["integer"] != true
                || (number.fract() == 0.0 && number.abs() <= 9007199254740991.0))
                && number >= option["min"].as_f64().unwrap_or(f64::NEG_INFINITY)
                && number <= option["max"].as_f64().unwrap_or(f64::INFINITY)
        }),
        Some("select") => option["choices"]
            .as_array()
            .is_some_and(|choices| choices.iter().any(|choice| &choice["value"] == value)),
        _ => false,
    }
}

pub fn migrate(connection: &Connection) -> CoreResult<()> {
    let exists: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM pragma_table_info('core_settings') WHERE name='scope')",
        [],
        |row| row.get(0),
    )?;
    if !exists {
        connection.execute_batch(
            "ALTER TABLE core_settings RENAME TO core_settings_legacy;
             CREATE TABLE core_settings(
                scope TEXT NOT NULL CHECK(scope IN ('app','plugin')),
                owner_id TEXT NOT NULL,
                key TEXT NOT NULL,
                section TEXT NOT NULL DEFAULT '',
                value TEXT NOT NULL,
                active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),
                updated_at TEXT NOT NULL,
                PRIMARY KEY(scope,owner_id,section,key)
             );",
        )?;
        let old = {
            let mut query =
                connection.prepare("SELECT key,value,updated_at FROM core_settings_legacy")?;
            query
                .query_map([], |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                    ))
                })?
                .collect::<Result<Vec<_>, _>>()?
        };
        for (key, encoded, at) in old {
            if let Ok(value) = serde_json::from_str(&encoded) {
                write_app(connection, &key, &value, &at)?;
            } else {
                connection.execute(
                    "INSERT INTO core_settings(scope,owner_id,key,value,updated_at) VALUES('app','',?1,?2,?3)",
                    params![key, encoded, at],
                )?;
            }
        }
        connection.execute_batch(
            "DROP TABLE core_settings_legacy;
             INSERT INTO core_settings(scope,owner_id,key,value,active,updated_at)
                SELECT 'plugin',s.plugin_id,s.key,s.value,COALESCE(p.installed,0),s.updated_at
                FROM core_plugin_storage s LEFT JOIN core_plugins p ON p.id=s.plugin_id WHERE s.kind='settings';
             DELETE FROM core_plugin_storage WHERE kind='settings';",
        )?;
    }
    let has_definition: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM pragma_table_info('core_plugins') WHERE name='settings_json')",
        [],
        |row| row.get(0),
    )?;
    if !has_definition {
        connection.execute_batch("ALTER TABLE core_plugins ADD COLUMN settings_json TEXT;")?;
        let installed = {
            let mut query =
                connection.prepare("SELECT id,manifest FROM core_plugins WHERE installed=1")?;
            query
                .query_map([], |row| {
                    Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
                })?
                .collect::<Result<Vec<_>, _>>()?
        };
        for (id, manifest) in installed {
            reconcile(
                connection,
                &id,
                &legacy(&serde_json::from_str(&manifest)?),
                false,
            )?;
        }
    }
    Ok(())
}

pub fn read_app(connection: &Connection, key: &str) -> CoreResult<Value> {
    if GROUPS.contains(&key) {
        let mut query = connection.prepare(
            "SELECT key,value FROM core_settings WHERE scope='app' AND owner_id='' AND section=?1",
        )?;
        let mut group = Map::new();
        for row in query.query_map([key], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
        })? {
            let (key, raw) = row?;
            group.insert(key, serde_json::from_str(&raw)?);
        }
        if !group.is_empty() {
            return Ok(Value::Object(group));
        }
    }
    read(connection, "app", "", key, true).map(|value| value.unwrap_or(Value::Null))
}

pub fn write_app(connection: &Connection, key: &str, value: &Value, at: &str) -> CoreResult<()> {
    if GROUPS.contains(&key) {
        connection.execute(
            "DELETE FROM core_settings WHERE scope='app' AND owner_id='' AND
             (section=?1 OR (section='' AND key=?1))",
            [key],
        )?;
        if let Some(group) = value.as_object().filter(|group| !group.is_empty()) {
            for (field, value) in group {
                store(connection, "app", "", key, field, value, at)?;
            }
            return Ok(());
        }
    }
    store(connection, "app", "", "", key, value, at)
}

fn read(
    connection: &Connection,
    scope: &str,
    owner: &str,
    key: &str,
    active: bool,
) -> CoreResult<Option<Value>> {
    let encoded: Option<String> = connection.query_row(
        "SELECT value FROM core_settings WHERE scope=?1 AND owner_id=?2 AND section='' AND key=?3 AND (?4=0 OR active=1)",
        params![scope, owner, key, active], |r| r.get(0),
    ).optional()?;
    encoded
        .map(|raw| serde_json::from_str(&raw).map_err(Into::into))
        .transpose()
}

fn store(
    connection: &Connection,
    scope: &str,
    owner: &str,
    section: &str,
    key: &str,
    value: &Value,
    at: &str,
) -> CoreResult<()> {
    connection.execute(
        "INSERT INTO core_settings(scope,owner_id,section,key,value,updated_at) VALUES(?1,?2,?3,?4,?5,?6)
         ON CONFLICT(scope,owner_id,section,key) DO UPDATE SET value=excluded.value,active=1,updated_at=excluded.updated_at",
        params![scope, owner, section, key, serde_json::to_string(value)?, at],
    )?;
    Ok(())
}

fn options(document: &Value) -> impl Iterator<Item = &Value> {
    document["groups"]
        .as_array()
        .into_iter()
        .flatten()
        .flat_map(|group| group["options"].as_array().into_iter().flatten())
        .filter(|option| option["type"] != "action")
}

pub fn definition(connection: &Connection, id: &str) -> CoreResult<(Value, bool)> {
    let (manifest, document): (String, Option<String>) = connection
        .query_row(
            "SELECT manifest,settings_json FROM core_plugins WHERE id=?1 AND installed=1",
            [id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?
        .ok_or_else(|| CoreError::new("PLUGIN_NOT_FOUND", "插件尚未安装"))?;
    match document {
        Some(raw) => Ok((serde_json::from_str(&raw)?, true)),
        None => Ok((legacy(&serde_json::from_str(&manifest)?), false)),
    }
}

pub fn reconcile(
    connection: &Connection,
    id: &str,
    document: &Value,
    declared: bool,
) -> CoreResult<()> {
    connection.execute(
        "UPDATE core_settings SET active=?2 WHERE scope='plugin' AND owner_id=?1",
        params![id, !declared],
    )?;
    let at = now();
    for option in options(document) {
        let Some(key) = option["key"].as_str() else {
            continue;
        };
        let old = read(connection, "plugin", id, key, false)?;
        let value = old
            .as_ref()
            .filter(|value| valid(option, value))
            .unwrap_or(&option["default"]);
        store(connection, "plugin", id, "", key, value, &at)?;
    }
    Ok(())
}

pub fn remove(connection: &Connection, id: &str, purge: bool) -> CoreResult<()> {
    let statement = if purge {
        "DELETE FROM core_settings WHERE scope='plugin' AND owner_id=?1"
    } else {
        "UPDATE core_settings SET active=0 WHERE scope='plugin' AND owner_id=?1"
    };
    connection.execute(statement, [id])?;
    Ok(())
}

pub fn plugin_value(connection: &Connection, id: &str, key: &str) -> CoreResult<Value> {
    read(connection, "plugin", id, key, true).map(|value| value.unwrap_or(Value::Null))
}

fn set_plugin_value(connection: &Connection, id: &str, key: &str, value: &Value) -> CoreResult<()> {
    if serde_json::to_vec(value)?.len() > 256 * 1024 {
        return Err(CoreError::new(
            "PAYLOAD_TOO_LARGE",
            "插件设置值超过大小限制",
        ));
    }
    store(connection, "plugin", id, "", key, value, &now())
}

pub fn plugin_settings(
    connection: &Connection,
    id: &str,
    changes: Option<&Map<String, Value>>,
) -> CoreResult<Value> {
    let (document, _) = definition(connection, id)?;
    if let Some(changes) = changes {
        if changes.len() > 128 {
            return Err(invalid("一次最多保存 128 项插件设置"));
        }
        for (key, value) in changes {
            let option = options(&document)
                .find(|option| option["key"].as_str() == Some(key.as_str()))
                .ok_or_else(|| invalid("插件未声明此设置项"))?;
            if !valid(option, value) {
                return Err(invalid("设置值与插件声明不符"));
            }
        }
        for (key, value) in changes {
            set_plugin_value(connection, id, key, value)?;
        }
    }
    let mut result = Map::new();
    for option in options(&document) {
        if let Some(key) = option["key"].as_str() {
            let stored = plugin_value(connection, id, key)?;
            result.insert(
                key.into(),
                if valid(option, &stored) {
                    stored
                } else {
                    option["default"].clone()
                },
            );
        }
    }
    Ok(Value::Object(result))
}

pub fn sdk(
    connection: &Connection,
    id: &str,
    operation: &str,
    payload: &Value,
) -> CoreResult<Value> {
    let key = payload["key"]
        .as_str()
        .ok_or_else(|| invalid("缺少设置键名"))?;
    validate_key(key)?;
    let (document, declared) = definition(connection, id)?;
    let option = options(&document).find(|option| option["key"] == key);
    if declared && option.is_none() {
        return Err(invalid("插件未声明此设置项"));
    }
    if operation == "settings.get" {
        return plugin_value(connection, id, key);
    }
    let value = &payload["value"];
    if option.is_some_and(|option| !valid(option, value)) {
        return Err(invalid("设置值与插件声明不符"));
    }
    set_plugin_value(connection, id, key, value)?;
    Ok(value.clone())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::core::database::Database;

    #[test]
    fn migrates_legacy_values_and_splits_application_groups() {
        let connection = Connection::open_in_memory().unwrap();
        connection.execute_batch(
            "CREATE TABLE core_settings(key TEXT PRIMARY KEY,value TEXT NOT NULL,updated_at TEXT NOT NULL);
             CREATE TABLE core_plugins(id TEXT PRIMARY KEY,manifest TEXT,installed INTEGER);
             CREATE TABLE core_plugin_storage(plugin_id TEXT,kind TEXT,key TEXT,value TEXT,updated_at TEXT);
             INSERT INTO core_plugins VALUES('example.test.plugin','{}',1);
             INSERT INTO core_settings VALUES('ui.preferences','{\"theme\":\"dark\",\"reduceMotion\":true}','now');
             INSERT INTO core_plugin_storage VALUES('example.test.plugin','settings','compact','true','now');"
        ).unwrap();
        migrate(&connection).unwrap();
        migrate(&connection).unwrap();
        assert_eq!(
            read_app(&connection, "ui.preferences").unwrap(),
            json!({"theme":"dark","reduceMotion":true})
        );
        assert_eq!(
            plugin_value(&connection, "example.test.plugin", "compact").unwrap(),
            json!(true)
        );
        let count: i64 = connection
            .query_row(
                "SELECT count(*) FROM core_settings WHERE scope='app'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(count, 2);
    }

    #[test]
    fn reset_actions_only_target_declared_value_prefixes() {
        let mut settings = json!({"schemaVersion":1,"groups":[{"id":"view","title":"View","options":[
            {"type":"action","key":"tool.reset","label":"Reset","action":"reset.tools"},
            {"type":"boolean","key":"tools.visible","label":"Show tools","default":true}
        ]}]});
        assert!(declaration(&serde_json::to_vec(&settings).unwrap(), false, &[]).is_ok());
        settings["groups"][0]["options"][0]["action"] = json!("reset.tool");
        assert!(declaration(&serde_json::to_vec(&settings).unwrap(), false, &[]).is_err());
    }

    #[test]
    fn settings_buttons_require_declared_exports() {
        let raw = serde_json::to_vec(
            &json!({"schemaVersion":1,"groups":[{"id":"data","title":"Data","options":[
                {"type":"action","key":"refresh","label":"Refresh","action":"invoke.refresh"}
            ]}]}),
        )
        .unwrap();
        assert!(declaration(&raw, false, &[]).is_err());
        assert!(declaration(&raw, false, &["refresh".into()]).is_ok());
    }

    #[test]
    fn declared_settings_survive_preserved_reinstall_and_reset_after_purge() {
        let directory = tempfile::tempdir().unwrap();
        let db = Database::open(&directory.path().join("settings.db")).unwrap();
        let id = "example.test.plugin";
        let manifest = json!({"id":id,"name":"Settings","version":"1.0.0","dbNamespace":"settings_test","permissions":[]});
        let schema = json!({"schemaVersion":1,"tables":[]});
        let document = json!({"schemaVersion":1,"groups":[{"id":"view","title":"View","options":[
            {"type":"number","key":"width","label":"Width","default":25,"integer":true,"min":10,"max":50},
            {"type":"boolean","key":"compact","label":"Compact","default":false}
        ]}]});
        let definition = declaration(&serde_json::to_vec(&document).unwrap(), false, &[]).unwrap();
        db.register_plugin_with_grants(&manifest, &schema, &[], Some(&definition))
            .unwrap();
        assert_eq!(db.plugin_setting_options(id, None).unwrap()["width"], 25);
        assert!(
            db.plugin_setting_options(id, Some(("width".into(), json!(99))))
                .is_err()
        );
        let invalid_batch =
            Map::from_iter([("compact".into(), json!(true)), ("width".into(), json!(99))]);
        assert!(db.save_plugin_settings(id, invalid_batch).is_err());
        assert_eq!(
            db.plugin_setting_options(id, None).unwrap(),
            json!({"width":25,"compact":false})
        );
        let changes =
            Map::from_iter([("compact".into(), json!(true)), ("width".into(), json!(40))]);
        assert_eq!(
            db.save_plugin_settings(id, changes).unwrap(),
            json!({"width":40,"compact":true})
        );
        db.remove_plugin(id, false).unwrap();
        assert_eq!(
            plugin_value(&db.lock().unwrap(), id, "width").unwrap(),
            Value::Null
        );
        db.register_plugin_with_grants(&manifest, &schema, &[], Some(&definition))
            .unwrap();
        assert_eq!(db.plugin_setting_options(id, None).unwrap()["width"], 40);
        db.remove_plugin(id, true).unwrap();
        db.register_plugin_with_grants(&manifest, &schema, &[], Some(&definition))
            .unwrap();
        assert_eq!(db.plugin_setting_options(id, None).unwrap()["width"], 25);
    }
}
