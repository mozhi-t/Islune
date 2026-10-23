use super::{
    installer::InstallJournal, manager::PluginManager, registry::ContributionRegistry,
    runtime::HostBridge,
};
use crate::core::database::Database;
use serde_json::{Value, json};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::{Arc, Mutex, RwLock},
};

fn manifest(version: &str) -> Value {
    json!({"id":"com.example.test","name":"Test","version":version,"apiVersion":"1.x","dbNamespace":"example","entrypoints":{"wasm":"engine.wasm"},"permissions":["storage.own"],"contributes":{"commands":[{"id":"run","name":"Run","entrypoint":"run"}]}})
}
fn schema(version: u32) -> Value {
    json!({"schemaVersion":version,"tables":[{"name":"items","columns":[{"name":"title","type":"TEXT","default":""}]}]})
}
fn package(root: &Path, manifest: &Value, schema: &Value) -> PathBuf {
    let target = root.join(format!(
        "test-{}.workspace-plugin",
        manifest["version"].as_str().unwrap()
    ));
    let mut zip = zip::ZipWriter::new(fs::File::create(&target).unwrap());
    let options = zip::write::SimpleFileOptions::default();
    zip.start_file("manifest.json", options).unwrap();
    zip.write_all(&serde_json::to_vec(manifest).unwrap())
        .unwrap();
    zip.start_file("database/schema.json", options).unwrap();
    zip.write_all(&serde_json::to_vec(schema).unwrap()).unwrap();
    zip.start_file("engine.wasm", options).unwrap();
    zip.write_all(b"\0asm\x01\0\0\0").unwrap();
    zip.finish().unwrap();
    target
}
fn setup() -> (tempfile::TempDir, Arc<Database>, PluginManager) {
    let temp = tempfile::tempdir().unwrap();
    let db = Arc::new(Database::open(&temp.path().join("app.db")).unwrap());
    let manager = PluginManager::new(temp.path().join("plugins"), db.clone()).unwrap();
    (temp, db, manager)
}

#[test]
fn install_requires_confirmation_and_owns_its_tables() {
    let (temp, db, manager) = setup();
    let path = package(temp.path(), &manifest("1.0.0"), &schema(1));
    assert_eq!(
        manager
            .install(&path, &["storage.own".into()], false)
            .unwrap_err()
            .code,
        "UNSIGNED_PLUGIN"
    );
    manager
        .install(&path, &["storage.own".into()], true)
        .unwrap();
    let row = db
        .dispatch(
            "com.example.test",
            "insert",
            json!({"table":"items","values":{"title":"persisted"}}),
        )
        .unwrap();
    manager.set_enabled("com.example.test", false).unwrap();
    assert!(
        manager
            .invoke("com.example.test", "run", Value::Null)
            .is_err()
    );
    manager.set_enabled("com.example.test", true).unwrap();
    assert_eq!(
        db.dispatch(
            "com.example.test",
            "select",
            json!({"table":"items","where":{"id":row["id"]}})
        )
        .unwrap()[0]["title"],
        "persisted"
    );
    manager.uninstall("com.example.test", false).unwrap();
    assert!(manager.list().unwrap().as_array().unwrap().is_empty());
    manager
        .install(&path, &["storage.own".into()], true)
        .unwrap();
    manager.set_enabled("com.example.test", true).unwrap();
    assert_eq!(
        db.dispatch("com.example.test", "select", json!({"table":"items"}))
            .unwrap()
            .as_array()
            .unwrap()
            .len(),
        1
    );
}

#[test]
fn failed_upgrade_restores_previous_files_and_database() {
    let (temp, db, manager) = setup();
    let original = package(temp.path(), &manifest("1.0.0"), &schema(1));
    manager
        .install(&original, &["storage.own".into()], true)
        .unwrap();
    let mut invalid_schema = schema(2);
    invalid_schema["tables"][0]["columns"][0]["type"] = json!("INTEGER");
    let update = package(temp.path(), &manifest("1.1.0"), &invalid_schema);
    assert!(
        manager
            .install(&update, &["storage.own".into()], true)
            .is_err()
    );
    assert_eq!(db.plugin_list().unwrap()[0]["version"], "1.0.0");
    let installed: Value = serde_json::from_slice(
        &fs::read(temp.path().join("plugins/com.example.test/manifest.json")).unwrap(),
    )
    .unwrap();
    assert_eq!(installed["version"], "1.0.0");
    assert!(
        manager
            .install(&original, &["storage.own".into()], true)
            .is_err()
    );
}

#[test]
fn uncommitted_install_is_recovered_after_restart() {
    let (temp, db, manager) = setup();
    let path = package(temp.path(), &manifest("1.0.0"), &schema(1));
    manager
        .install(&path, &["storage.own".into()], true)
        .unwrap();
    drop(manager);
    let root = temp.path().join("plugins");
    let old = root.join(".rollback/old-version");
    fs::rename(root.join("com.example.test"), &old).unwrap();
    fs::create_dir(root.join("com.example.test")).unwrap();
    let record = InstallJournal {
        id: "com.example.test".into(),
        version: "2.0.0".into(),
        old_exists: true,
        rollback_name: "old-version".into(),
        operation: "install".into(),
    };
    super::installer::write_journal(&root.join(".journal/com.example.test.json"), &record).unwrap();
    let manager = PluginManager::new(root.clone(), db).unwrap();
    assert_eq!(manager.list().unwrap()[0]["version"], "1.0.0");
    assert!(root.join("com.example.test/engine.wasm").exists());
    assert!(!old.exists());
}

#[test]
fn bridge_ignores_spoofed_identity_and_checks_revocation_each_call() {
    let (_temp, db, _manager) = setup();
    db.register_plugin_with_grants(&manifest("1.0.0"), &schema(1), &["storage.own".into()])
        .unwrap();
    let bridge = HostBridge {
        database: db.clone(),
        registry: Arc::new(Mutex::new(ContributionRegistry::default())),
        service: RwLock::new(None),
    };
    let request=json!({"apiVersion":"1.x","requestId":"test","pluginId":"official.notes","operation":"storage.set","payload":{"key":"own","value":42}}).to_string();
    let answer: Value =
        serde_json::from_str(&bridge.dispatch("com.example.test", &request).unwrap()).unwrap();
    assert_eq!(answer["ok"], true);
    db.set_plugin_permissions("com.example.test", &[]).unwrap();
    let answer: Value =
        serde_json::from_str(&bridge.dispatch("com.example.test", &request).unwrap()).unwrap();
    assert_eq!(answer["error"]["code"], "PERMISSION_DENIED");
    db.set_plugin_enabled("com.example.test", false).unwrap();
    let answer: Value =
        serde_json::from_str(&bridge.dispatch("com.example.test", &request).unwrap()).unwrap();
    assert_eq!(answer["error"]["code"], "PLUGIN_DISABLED");
}

#[test]
fn bound_window_does_not_accept_another_window_or_token() {
    let (temp, _db, manager) = setup();
    let path = package(temp.path(), &manifest("1.0.0"), &schema(1));
    manager
        .install(&path, &["storage.own".into()], true)
        .unwrap();
    let token = manager
        .bind_window("plugin-example", "com.example.test")
        .unwrap();
    assert!(
        manager
            .invoke_bound("main", &token, "run", Value::Null)
            .is_err()
    );
    assert!(
        manager
            .invoke_bound("plugin-example", "wrong", "run", Value::Null)
            .is_err()
    );
    manager.set_enabled("com.example.test", false).unwrap();
    assert!(
        manager
            .invoke_bound("plugin-example", &token, "run", Value::Null)
            .is_err()
    );
}

#[test]
#[ignore = "Build Focus Timer with pnpm plugin build plugins/examples/focus-timer first"]
fn compiled_focus_timer_runs_without_recompiling_host() {
    let (temp, db, manager) = setup();
    let focus_package = Path::new(env!("CARGO_MANIFEST_DIR")).join(
        "../../../plugins/examples/focus-timer/dist/com.example.focus-1.0.0.workspace-plugin",
    );
    manager
        .install(&focus_package, &["storage.own".into()], true)
        .unwrap();
    let view = manager
        .invoke("com.example.focus", "render", Value::Null)
        .unwrap();
    assert_eq!(view["type"], "Card");
    manager
        .invoke("com.example.focus", "start", json!({"minutes":1}))
        .unwrap();
    drop(manager);
    let manager = PluginManager::new(temp.path().join("plugins"), db.clone()).unwrap();
    manager
        .invoke("com.example.focus", "pause", Value::Null)
        .unwrap();
    let state = db
        .dispatch("com.example.focus", "storage.get", json!({"key":"timer"}))
        .unwrap();
    assert_eq!(state["duration"], 60);
    assert_eq!(state["running"], false);
    manager
        .invoke(
            "com.example.focus",
            "render_settings",
            json!({"save":true,"values":{"minutes":"35"}}),
        )
        .unwrap();
    assert_eq!(
        db.dispatch(
            "com.example.focus",
            "settings.get",
            json!({"key":"durationMinutes"})
        )
        .unwrap(),
        35
    );
    db.dispatch("com.example.focus", "insert", json!({"table":"sessions","values":{"id":"searchable-session","started_at":"2026-10-24T09:00:00Z","completed_at":"2026-10-24T09:25:00Z","duration_seconds":1500}})).unwrap();
    let mut broken = manifest("1.0.0");
    broken["contributes"]["search"] =
        json!([{"id":"broken-search","name":"Broken","entrypoint":"run"}]);
    let broken_package = package(temp.path(), &broken, &schema(1));
    manager
        .install(&broken_package, &["storage.own".into()], true)
        .unwrap();
    let found = super::search::search(&manager, "2026-10-24").unwrap();
    assert_eq!(found["results"][0]["id"], "searchable-session");
    assert_eq!(found["results"][0]["pluginId"], "com.example.focus");
    assert_eq!(found["failures"][0]["pluginId"], "com.example.test");
    let history = manager
        .invoke(
            "com.example.focus",
            "render_history",
            found["results"][0]["payload"].clone(),
        )
        .unwrap();
    assert_eq!(
        history["children"][0]["children"][0]["id"],
        "searchable-session"
    );
    manager.set_permissions("com.example.focus", &[]).unwrap();
    assert!(
        manager
            .invoke("com.example.focus", "render", Value::Null)
            .is_err()
    );
}
