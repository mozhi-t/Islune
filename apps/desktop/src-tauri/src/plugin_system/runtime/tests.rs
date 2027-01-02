use super::{
    installer::InstallJournal,
    manager::{ExpectedPackage, PluginManager},
    manifest::Platform,
    registry::ContributionRegistry,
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
    json!({"id":"com.example.test","name":"Test","version":version,"apiVersion":"1.x","systemVersion":"1.0","dbNamespace":"example","entrypoints":{"wasm":"engine.wasm"},"permissions":["storage.own"],"contributes":{"commands":[{"id":"run","name":"Run","entrypoint":"run"}]}})
}
fn schema(version: u32) -> Value {
    json!({"schemaVersion":version,"tables":[{"name":"items","columns":[{"name":"title","type":"TEXT","default":""}]}]})
}
fn package(root: &Path, manifest: &Value, schema: &Value) -> PathBuf {
    let target = root.join(format!(
        "test-{}.islune-plugin",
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
fn local_package_shows_synced_records_immediately_after_installation() {
    let (temp, target, manager) = setup();
    let source = Database::open(&temp.path().join("source.db")).unwrap();
    let manifest = manifest("1.0.0");
    let schema = schema(1);
    source.register_plugin(&manifest, &schema).unwrap();
    let id = "com.example.test";
    source
        .dispatch(
            id,
            "insert",
            json!({"table":"items","values":{"title":"before install"}}),
        )
        .unwrap();
    let change = source.pending_sync_changes().unwrap().remove(0);
    target.apply_remote_change(&change).unwrap();
    assert_eq!(
        target
            .replay_pending_plugin(Some("com.example.other"))
            .unwrap(),
        0
    );
    let path = package(temp.path(), &manifest, &schema);
    manager
        .install(&path, &["storage.own".into()], true)
        .unwrap();
    let rows = target
        .dispatch(id, "select", json!({"table":"items"}))
        .unwrap();
    assert_eq!(rows[0]["title"], "before install");
    assert_eq!(target.replay_deferred_changes().unwrap(), 0);
}

#[test]
fn upgrade_record_runs_only_as_part_of_a_versioned_migration() {
    let (temp, _, manager) = setup();
    let mut manifest = manifest("1.2.0");
    manifest["systemVersion"] = json!("1.1");
    let mut database = schema(2);
    database["procedures"] = json!({"upgradeRecord":"upgrade_record"});
    let path = package(temp.path(), &manifest, &database);
    assert!(
        manager
            .inspect(&path)
            .err()
            .unwrap()
            .message
            .contains("migrations")
    );
    database["migrations"] = json!([{"to":2,"steps":[]}]);
    manager
        .inspect(&package(temp.path(), &manifest, &database))
        .unwrap();
    manifest["systemVersion"] = json!("1.0");
    let path = package(temp.path(), &manifest, &database);
    assert!(
        manager
            .inspect(&path)
            .err()
            .unwrap()
            .message
            .contains("1.1")
    );
}

#[test]
fn market_uses_valid_local_packages_and_detects_newer_versions() {
    let (temp, db, manager) = setup();
    assert_eq!(manager.market_catalog().unwrap()["allowThirdParty"], false);
    assert_eq!(manager.market_catalog().unwrap()["catalog"], json!([]));
    let directory = temp.path().join("plugins/market");
    fs::create_dir(&directory).unwrap();
    package(&directory, &manifest("1.2.0"), &schema(1));
    package(&directory, &manifest("1.10.0"), &schema(1));
    fs::write(directory.join("invalid.islune-plugin"), b"bad archive").unwrap();
    assert_eq!(manager.market_catalog().unwrap()["thirdParty"], json!([]));
    db.set_setting("ui.pluginPreferences", json!({"allowThirdParty": true}))
        .unwrap();
    let catalog = manager.market_catalog().unwrap();
    assert_eq!(catalog["catalog"], json!([]));
    assert_eq!(catalog["thirdParty"].as_array().unwrap().len(), 1);
    assert_eq!(catalog["thirdParty"][0]["manifest"]["version"], "1.10.0");
    let old = package(temp.path(), &manifest("1.2.0"), &schema(1));
    manager
        .install(&old, &["storage.own".into()], true)
        .unwrap();
    assert_eq!(
        manager.available_updates().unwrap()["com.example.test"]["version"],
        "1.10.0"
    );
    db.set_setting("ui.pluginPreferences", json!({"allowThirdParty": false}))
        .unwrap();
    assert_eq!(manager.available_updates().unwrap(), json!({}));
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
    assert_eq!(
        manager.inspect(&path).unwrap().previous_permissions,
        Some(vec!["storage.own".into()])
    );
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
fn install_journal_ignores_interrupted_writes_and_preserves_pending_recovery() {
    let (temp, db, manager) = setup();
    let package = package(temp.path(), &manifest("1.0.0"), &schema(1));
    manager
        .install(&package, &["storage.own".into()], true)
        .unwrap();
    drop(manager);
    let root = temp.path().join("plugins");
    let directory = root.join(".journal");
    let journal = directory.join("com.example.test.json");
    let mut interrupted = tempfile::NamedTempFile::new_in(&directory).unwrap();
    interrupted
        .write_all(br#"{"id":"com.example.test","#)
        .unwrap();
    interrupted.as_file().sync_all().unwrap();
    assert!(!journal.exists());
    let mut record = InstallJournal {
        id: "com.example.test".into(),
        version: "2.0.0".into(),
        old_exists: true,
        rollback_name: "pending-install".into(),
        operation: "install".into(),
    };
    super::installer::write_journal(&journal, &record).unwrap();
    let expected = serde_json::to_vec(&record).unwrap();
    record.operation = "uninstall".into();
    assert!(super::installer::write_journal(&journal, &record).is_err());
    assert_eq!(fs::read(&journal).unwrap(), expected);

    // Power loss just after publication: no files have moved, and the old
    // package is still authoritative. The temporary fragment is not a journal.
    let manager = PluginManager::new(root.clone(), db).unwrap();
    assert_eq!(manager.list().unwrap()[0]["version"], "1.0.0");
    assert!(root.join("com.example.test/engine.wasm").is_file());
    assert!(!journal.exists());
}

#[test]
fn install_journal_recovers_from_a_torn_legacy_record_without_guessing_paths() {
    let (temp, db, manager) = setup();
    let package = package(temp.path(), &manifest("1.0.0"), &schema(1));
    manager
        .install(&package, &["storage.own".into()], true)
        .unwrap();
    drop(manager);
    let root = temp.path().join("plugins");
    let directory = root.join(".journal");
    let journal = directory.join("com.example.test.json");
    let fragment = br#"{"id":"com.example.test","operation":"uninstall""#;
    fs::write(&journal, fragment).unwrap();
    let manager = PluginManager::new(root.clone(), db.clone()).unwrap();
    assert_eq!(manager.list().unwrap()[0]["version"], "1.0.0");
    assert!(!journal.exists());
    let saved = fs::read_dir(&directory)
        .unwrap()
        .next()
        .unwrap()
        .unwrap()
        .path();
    assert_eq!(saved.extension().unwrap(), "incomplete");
    assert_eq!(fs::read(&saved).unwrap(), fragment);
    drop(manager);
    let manager = PluginManager::new(root, db).unwrap();
    assert_eq!(manager.list().unwrap()[0]["version"], "1.0.0");
    assert!(saved.is_file());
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
    db.register_plugin_with_grants(
        &manifest("1.0.0"),
        &schema(1),
        &["storage.own".into()],
        None,
    )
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

fn connect_services(root: &Path, db: &Arc<Database>, manager: &PluginManager) {
    let services =
        crate::core::services::CoreServices::new(root.to_path_buf(), db.clone()).unwrap();
    manager
        .set_service_dispatcher(Arc::new(move |caller, operation, payload| {
            services.request(caller, operation, payload)
        }))
        .unwrap();
}

#[test]
fn bound_window_does_not_accept_another_window_or_token() {
    let (temp, db, manager) = setup();
    connect_services(temp.path(), &db, &manager);
    let mut metadata = manifest("1.0.0");
    metadata["pluginData"] = json!({"downloadAll":false});
    let path = package(temp.path(), &metadata, &schema(1));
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
    let request = |op: &str, data: Value| {
        manager.invoke_bound("plugin-example", &token, "host.request",
            json!({"apiVersion":"1.x","requestId":"test","pluginId":"official.notes","operation":op,"payload":data}))
    };
    assert_eq!(
        request("pluginData.ensure", json!({})).unwrap()["data"]["created"],
        true
    );
    assert!(temp.path().join("plugin-data/com.example.test").is_dir());
    assert!(!temp.path().join("plugin-data/official.notes").exists());
    assert_eq!(
        request("pluginData.requestSync", json!({})).unwrap()["data"]["sync"],
        "pending"
    );
    assert_eq!(
        request("pluginData.approve", json!({})).unwrap()["ok"],
        false
    );
    let stored: String = db
        .lock()
        .unwrap()
        .query_row(
            "SELECT manifest FROM core_plugins WHERE id='com.example.test'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(
        serde_json::from_str::<Value>(&stored).unwrap()["pluginData"]["downloadAll"],
        false
    );
    let result = request(
        "database.transaction",
        json!({"operations":[
            {"operation":"insert","table":"items","values":{"id":"example","title":"Example"}}
        ]}),
    )
    .unwrap();
    assert_eq!(result["data"][0]["id"], "example");
    assert_eq!(
        request("database.count", json!({"table":"items"})).unwrap()["data"]["count"],
        1
    );
    assert!(request("notes.history", json!({})).is_err());
    assert_eq!(
        request("database.select", json!({"table":"documents"})).unwrap()["ok"],
        false
    );
    manager.set_permissions("com.example.test", &[]).unwrap();
    assert_eq!(request("pluginData.list", json!({})).unwrap()["ok"], false);
    assert!(request("database.count", json!({"table":"items"})).is_ok_and(|r| r["ok"] == false));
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
    let focus_package = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../plugins/examples/focus-timer/dist/com.example.focus-1.0.0.islune-plugin");
    manager
        .install(&focus_package, &["storage.own".into()], true)
        .unwrap();
    let view = manager
        .invoke("com.example.focus", "render", Value::Null)
        .unwrap();
    assert_eq!(view["type"], "Card");
    let started = manager
        .invoke("com.example.focus", "start", json!({"minutes":1}))
        .unwrap();
    assert_eq!(
        started["running"], true,
        "start must dispatch to the start export"
    );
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

#[test]
#[ignore = "Build and pack plugins/examples/ui-components first"]
fn compiled_shared_ui_plugin_saves_through_the_bound_window() {
    let (temp, db, manager) = setup();
    let package = Path::new(env!("CARGO_MANIFEST_DIR")).join(
        "../../../plugins/examples/ui-components/dist/com.example.uicomponents-1.0.0.islune-plugin",
    );
    let id = "com.example.uicomponents";
    manager
        .install(&package, &["storage.own".into()], true)
        .unwrap();
    for asset in ["ui/index.html", "ui/plugin-ui.js", "ui/plugin-ui.css"] {
        assert!(manager.ui_asset(id, asset).unwrap().is_file(), "{asset}");
    }
    let view = manager.invoke(id, "render", Value::Null).unwrap();
    assert_eq!(view["type"], "Surface");
    assert_eq!(view["children"][1]["props"]["checked"], true);
    let token = manager.bind_window("plugin-shared-ui", id).unwrap();
    let saved = manager
        .invoke_bound(
            "plugin-shared-ui",
            &token,
            "save",
            json!({"enabled":false,"value":37,"name":"Shared UI"}),
        )
        .unwrap();
    assert_eq!(saved["message"], "插件设置已保存");
    manager
        .invoke(
            id,
            "save",
            json!({"fieldId":"value","value":38,"values":{"value":38}}),
        )
        .unwrap();
    drop(manager);
    let manager = PluginManager::new(temp.path().join("plugins"), db).unwrap();
    let view = manager.invoke(id, "render", Value::Null).unwrap();
    assert_eq!(view["children"][1]["type"], "Switch");
    assert_eq!(view["children"][1]["props"]["checked"], false);
    assert_eq!(view["children"][2]["type"], "Slider");
    assert_eq!(view["children"][2]["props"]["value"], 38);
}

#[test]
#[ignore = "Build and pack plugins/examples/mobile-ui first"]
fn compiled_mobile_ui_plugin_shares_page_and_dashboard_values() {
    let (temp, db, manager) = setup();
    let package = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../plugins/examples/mobile-ui/dist/com.example.mobileui-1.0.0.islune-plugin");
    let id = "com.example.mobileui";
    manager
        .install(&package, &["storage.own".into()], true)
        .unwrap();
    assert!(manager.ui_asset(id, "ui/plugin-ui.js").unwrap().is_file());
    let token = manager.bind_window("plugin-mobile-sample", id).unwrap();
    let saved = json!({"name":"手机组件","enabled":false,"level":73,"accent":"green"});
    assert_eq!(
        manager
            .invoke_bound("plugin-mobile-sample", &token, "save", saved.clone())
            .unwrap(),
        saved
    );
    drop(manager);
    let manager = PluginManager::new(temp.path().join("plugins"), db).unwrap();
    assert_eq!(manager.invoke(id, "load", Value::Null).unwrap(), saved);
    let widget = manager
        .invoke(id, "render", json!({"settings":{"title":"主页组件"}}))
        .unwrap();
    assert_eq!(widget["children"][0]["props"]["text"], "主页组件");
    assert_eq!(widget["children"][2]["props"]["value"], 73);
    manager.set_permissions(id, &[]).unwrap();
    assert!(manager.invoke(id, "load", Value::Null).is_err());
}

#[test]
#[ignore = "Build Focus Timer with pnpm plugin build plugins/examples/focus-timer first"]
fn compiled_focus_timer_scheduler_survives_restart_and_respects_revocation() {
    use crate::core::services::CoreServices;
    use chrono::{Duration, Utc};

    let (temp, db, manager) = setup();
    let grants = vec![
        "storage.own".into(),
        "scheduler.own".into(),
        "notifications.send".into(),
    ];
    let package = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../plugins/examples/focus-timer/dist/com.example.focus-1.0.0.islune-plugin");
    let services = Arc::new(CoreServices::new(temp.path().to_path_buf(), db.clone()).unwrap());
    let dispatcher = services.clone();
    manager
        .set_service_dispatcher(Arc::new(move |caller, operation, payload| {
            dispatcher.request(caller, operation, payload)
        }))
        .unwrap();
    manager.install(&package, &grants, true).unwrap();
    let started = manager
        .invoke("com.example.focus", "start", json!({"minutes":1}))
        .unwrap();
    assert_eq!(started["running"], true);
    assert!(started["warning"].is_null());
    let pending: i64 = db
        .lock()
        .unwrap()
        .query_row(
            "SELECT count(*) FROM core_plugin_jobs WHERE plugin_id='com.example.focus' AND job_id='focus-complete' AND status='pending'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(pending, 1, "The WASM must persist a real Core timer job");
    assert!(services.due_plugin_jobs().unwrap().is_empty());
    drop(manager);
    drop(services);

    // Recreate both services rather than invoking an in-memory browser timer.
    let services = Arc::new(CoreServices::new(temp.path().to_path_buf(), db.clone()).unwrap());
    let manager = PluginManager::new(temp.path().join("plugins"), db.clone()).unwrap();
    let dispatcher = services.clone();
    manager
        .set_service_dispatcher(Arc::new(move |caller, operation, payload| {
            dispatcher.request(caller, operation, payload)
        }))
        .unwrap();
    let mut timer = db
        .dispatch("com.example.focus", "storage.get", json!({"key":"timer"}))
        .unwrap();
    assert_eq!(timer["running"], true);
    // Move only fixture deadlines into the past to make delivery deterministic and fast.
    timer["endsAt"] = json!((Utc::now() - Duration::seconds(2)).timestamp_millis());
    db.dispatch(
        "com.example.focus",
        "storage.set",
        json!({"key":"timer","value":timer}),
    )
    .unwrap();
    services
        .request(
            "com.example.focus",
            "scheduler.schedule",
            json!({"id":"focus-complete","at":(Utc::now()-Duration::seconds(1)).to_rfc3339(),"entrypoint":"handle_event","payload":{"event":"timer.complete"}}),
        )
        .unwrap();

    manager
        .set_permissions(
            "com.example.focus",
            &["storage.own".into(), "notifications.send".into()],
        )
        .unwrap();
    assert!(
        services.due_plugin_jobs().unwrap().is_empty(),
        "Revoking scheduling must stop delivery of already queued jobs"
    );
    manager
        .set_permissions("com.example.focus", &grants)
        .unwrap();
    manager.set_enabled("com.example.focus", false).unwrap();
    assert!(services.due_plugin_jobs().unwrap().is_empty());
    manager.set_enabled("com.example.focus", true).unwrap();
    let jobs = services.due_plugin_jobs().unwrap();
    assert_eq!(jobs.len(), 1);
    assert_eq!(jobs[0]["entrypoint"], "handle_event");
    let completed = manager
        .invoke(
            "com.example.focus",
            jobs[0]["entrypoint"].as_str().unwrap(),
            jobs[0]["payload"].clone(),
        )
        .unwrap();
    assert_eq!(completed["completed"], true);
    services
        .mark_plugin_job(jobs[0]["id"].as_str().unwrap(), true)
        .unwrap();
    assert!(services.due_plugin_jobs().unwrap().is_empty());
    let sessions = db
        .dispatch("com.example.focus", "select", json!({"table":"sessions"}))
        .unwrap();
    assert_eq!(sessions.as_array().unwrap().len(), 1);
    let notices = services.due_notifications().unwrap();
    assert!(
        notices
            .iter()
            .any(|notice| notice["pluginId"] == "com.example.focus")
    );
    // A duplicate callback after a crash cannot add a second session or notification.
    assert_eq!(
        manager
            .invoke("com.example.focus", "handle_event", Value::Null)
            .unwrap()["completed"],
        false
    );
    assert_eq!(
        db.dispatch("com.example.focus", "select", json!({"table":"sessions"}))
            .unwrap()
            .as_array()
            .unwrap()
            .len(),
        1
    );
}

#[test]
#[ignore = "requires ISLUNE_TEST_PLUGINS with independently built plugin engines"]
fn external_resource_actions_run_inside_the_plugin() {
    let root = PathBuf::from(std::env::var_os("ISLUNE_TEST_PLUGINS").unwrap());
    let (temp, db, _manager) = setup();
    for name in ["fragments", "whiteboard", "notes", "task-list"] {
        let read = |file: &str| -> Value {
            serde_json::from_slice(&fs::read(root.join(name).join(file)).unwrap()).unwrap()
        };
        let manifest = read("manifest.json");
        let plugin_root = temp
            .path()
            .join("plugins")
            .join(manifest["id"].as_str().unwrap());
        fs::create_dir_all(&plugin_root).unwrap();
        fs::copy(
            root.join(name).join("engine.wasm"),
            plugin_root.join("engine.wasm"),
        )
        .unwrap();
        super::manifest::PluginManifest::parse(&serde_json::to_vec(&manifest).unwrap()).unwrap();
        let permissions: Vec<String> =
            serde_json::from_value(manifest["permissions"].clone()).unwrap();
        db.register_catalog_package(
            &manifest,
            &read("database/schema.json"),
            &permissions,
            Some(&read("settings.json")),
        )
        .unwrap();
    }
    let caller = "official.fragments";
    let bridge = Arc::new(HostBridge {
        database: db.clone(),
        registry: Arc::new(Mutex::new(ContributionRegistry::default())),
        service: RwLock::new(None),
    });
    let mut guest = super::runtime::ExtismHost::load(
        fs::read(root.join("fragments/engine.wasm")).unwrap(),
        caller.into(),
        bridge,
    )
    .unwrap();
    db.dispatch(
        caller,
        "insert",
        json!({"table":"items","values":{"id":"idea","content":"第一行\n第二行"}}),
    )
    .unwrap();
    db.dispatch(
        "official.whiteboard",
        "insert",
        json!({"table":"boards","values":{"id":"board"}}),
    )
    .unwrap();
    for target in ["note", "task", "whiteboard"] {
        let mut payload = json!({"id":"idea","target":target});
        if target == "whiteboard" {
            payload["targetId"] = json!("board");
        }
        let result = guest.call("convert_fragment", &payload).unwrap();
        assert_eq!(result["alreadyConverted"], false);
        let retry = guest.call("convert_fragment", &payload).unwrap();
        assert_eq!(retry["alreadyConverted"], true);
        assert_eq!(retry["reference"], result["reference"]);
    }
    let read = |id, table: &str| db.dispatch(id, "select", json!({"table":table})).unwrap();
    assert_eq!(
        read("official.notes", "documents")[0]["plain_text"],
        "第一行\n第二行"
    );
    assert_eq!(
        read("official.task-list", "tasks")[0]["description"],
        "第一行\n第二行"
    );
    assert_eq!(
        read("official.whiteboard", "boards")[0]["elements"][0]["text"],
        "第一行\n第二行"
    );
    assert_eq!(read(caller, "items")[0]["status"], "converted");
    let notes = "official.notes";
    let note = read(notes, "documents")[0].clone();
    let update = |payload| {
        db.dispatch(
            notes,
            "update",
            json!({"table":"documents","where":{"id":note["id"]},"values":payload}),
        )
    };
    db.dispatch(
        notes,
        "settings.set",
        json!({"key":"historyEnabled","value":true}),
    )
    .unwrap();
    let next=update(json!({"content":{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"改动"}]}]}})).unwrap();
    let snapshots = read(notes, "revisions");
    let baseline = snapshots
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["operation"] == "baseline")
        .unwrap();
    let restore = json!({"name":"restore","payload":{"documentId":note["id"],"expectedVersion":next["version"],"revisionId":baseline["id"]}});
    assert_eq!(
        db.dispatch(notes, "procedure", restore.clone()).unwrap()["plain_text"],
        "第一行\n第二行"
    );
    assert!(db.dispatch(notes, "procedure", restore).is_err());
    let count = read(notes, "revisions").as_array().unwrap().len();
    update(json!({"history_enabled":0})).unwrap();
    update(json!({"title":"暂停后编辑"})).unwrap();
    assert_eq!(read(notes, "revisions").as_array().unwrap().len(), count);
    update(json!({"locked":1})).unwrap();
    assert_eq!(
        update(json!({"title":"拒绝"})).unwrap_err().code,
        "NOTE_LOCKED"
    );
    assert!(
        db.dispatch(notes, "procedure", json!({"name":"before_save"}))
            .is_err()
    );
    let task = "official.task-list";
    let day = chrono::Utc::now().format("%Y-%m-%d").to_string();
    let saved=db.dispatch(task,"procedure",json!({"name":"save","payload":{"repeatRule":"FREQ=DAILY;COUNT=3","values":{"title":"Daily","due_date":day,"due_time":"12:00","timezone":"UTC","notify_enabled":1,"reminder_offsets":[0]}}})).unwrap();
    assert!(saved["series_id"].is_string());
    for _ in 0..2 {
        let feed = db
            .dispatch(task, "procedure", json!({"name":"list","payload":{}}))
            .unwrap();
        assert_eq!(
            feed["tasks"]
                .as_array()
                .unwrap()
                .iter()
                .filter(|t| t["series_id"] == saved["series_id"])
                .count(),
            3
        );
    }
    let request = json!({"name":"stopSeries","payload":{"id":saved["series_id"],"after":saved["occurrence_at"]}});
    db.dispatch(task, "procedure", request).unwrap();
    assert_eq!(
        read(task, "tasks")
            .as_array()
            .unwrap()
            .iter()
            .filter(|t| t["series_id"] == saved["series_id"])
            .count(),
        1
    );
    for plugin in [caller, task, notes] {
        let request = json!({"name":"capture","payload":{"text":"输入 #工作/会议"}});
        let receipt = db.dispatch(plugin, "procedure", request.clone()).unwrap();
        assert!(receipt["id"].is_string());
        let readonly = json!({"name":"capture","readOnly":true,"payload":request["payload"]});
        assert!(db.dispatch(plugin, "procedure", readonly).is_err());
    }
    assert_eq!(read(caller, "tags").as_array().unwrap().len(), 2);
    assert_eq!(read(caller, "item_tags").as_array().unwrap().len(), 1);
    assert_eq!(read(caller, "items").as_array().unwrap().len(), 2);
    let visits =
        json!({"name":"visits","payload":{"entries":[{"id":note["id"],"time":"2026-01-01"}]}});
    db.dispatch(notes, "procedure", visits).unwrap();
    let recent = db
        .dispatch(notes, "procedure", json!({"name":"recent","readOnly":true}))
        .unwrap();
    assert_eq!(recent[0]["id"], note["id"]);
}

// A third-party package with no dependency on a desktop route or a catalog plugin.
// Build a tiny guest in memory so CI can exercise the ABI without an external compiler.
fn install_transaction_guest(root: &Path, id: &str) {
    fn buffer(text: &str) -> String {
        let mut instructions = format!("(local.set $p (call $alloc (i64.const {})))", text.len());
        for (offset, byte) in text.bytes().enumerate() {
            instructions.push_str(&format!(
                "(call $store (i64.add (local.get $p) (i64.const {offset})) (i32.const {byte}))"
            ));
        }
        instructions
    }
    let dir = root.join("plugins").join(id);
    fs::create_dir_all(&dir).unwrap();
    let mut module = String::from(
        r#"(module
        (import "extism:host/env" "alloc" (func $alloc (param i64) (result i64)))
        (import "extism:host/env" "store_u8" (func $store (param i64 i32)))
        (import "extism:host/env" "output_set" (func $output (param i64 i64)))
        (import "extism:host/user" "islune_request" (func $request (param i64) (result i64)))"#,
    );
    for (name, success) in [("add", true), ("abort", false)] {
        let request=json!({"requestId":"1","operation":"database.write","payload":[{"operation":"insert","table":"items","values":{"id":name}}]}).to_string();
        let result = json!({"ok":success,"data":"written","code":"REJECTED"}).to_string();
        module.push_str(&format!(
            r#"(func (export "{name}") (result i32) (local $p i64)
            {} (drop (call $request (local.get $p)))
            {} (call $output (local.get $p) (i64.const {})) (i32.const 0))"#,
            buffer(&request),
            buffer(&result),
            result.len()
        ));
    }
    module.push(')');
    fs::write(dir.join("engine.wasm"), module).unwrap();
}

#[test]
fn restoring_a_package_migration_never_reuses_the_backup_devices_sequence() {
    let (temp, db, _manager) = setup();
    let id = "com.example.test";
    install_transaction_guest(temp.path(), id);
    db.register_plugin(&manifest("1.0.0"), &schema(1)).unwrap();
    let insert = |key: &str| {
        db.dispatch(id, "insert", json!({"table":"items","values":{"id":key}}))
            .unwrap()
    };
    insert("original");
    let original = db.pending_sync_changes().unwrap().remove(0);
    let backup = temp.path().join("before.db");
    db.create_backup(&backup).unwrap();

    let mut spec = schema(2);
    spec["migrate"] = json!("abort");
    let mut package = manifest("2.0.0");
    package["systemVersion"] = json!("1.1");
    assert_eq!(
        db.register_plugin(&package, &spec).unwrap_err().code,
        "REJECTED"
    );
    assert_eq!(
        db.pending_sync_changes().unwrap(),
        std::slice::from_ref(&original)
    );
    spec["migrate"] = json!("add");
    db.register_plugin(&package, &spec).unwrap();
    let live = db.pending_sync_changes().unwrap();
    assert_eq!(live.len(), 2);
    assert_eq!(live[1].record_id, "add");
    assert_eq!(live[1].device_id, original.device_id);
    assert_eq!(live[1].sequence, 2);

    db.restore_from_backup(&backup).unwrap();
    insert("after");
    let changes = db.pending_sync_changes().unwrap();
    assert_eq!(changes.len(), 3);
    let find = |id: &str| changes.iter().find(|c| c.record_id == id).unwrap();
    assert_eq!(*find("original"), original);
    let migrated = find("add");
    assert_ne!(migrated.device_id, original.device_id);
    assert_eq!(migrated.sequence, 1);
    assert_eq!(migrated.device_id, find("after").device_id);
    assert_eq!(find("after").sequence, 2);
}

#[test]
fn third_party_procedures_commit_rollback_and_respect_grants() {
    let (temp, db, _manager) = setup();
    let id = "com.example.test";
    install_transaction_guest(temp.path(), id);
    let mut spec = schema(1);
    spec["procedures"] = json!({"commit":"add","rollback":"abort"});
    db.register_plugin(&manifest("1.0.0"), &spec).unwrap();
    let run = |name: &str, read_only: bool| {
        db.dispatch(id, "procedure", json!({"name":name,"readOnly":read_only}))
    };
    assert!(run("add", false).is_err());
    assert!(run("commit", true).is_err());
    assert_eq!(run("rollback", false).unwrap_err().code, "REJECTED");
    assert_eq!(
        db.dispatch(id, "count", json!({"table":"items"})).unwrap()["count"],
        0
    );
    assert_eq!(run("commit", false).unwrap(), "written");
    assert_eq!(
        db.dispatch(id, "count", json!({"table":"items"})).unwrap()["count"],
        1
    );
    db.set_plugin_permissions(id, &[]).unwrap();
    assert_eq!(
        run("rollback", false).unwrap_err().code,
        "PERMISSION_DENIED"
    );
    db.set_plugin_permissions(id, &["storage.own".into()])
        .unwrap();
    spec["schemaVersion"] = json!(2);
    spec["migrate"] = json!("abort");
    assert_eq!(
        db.register_plugin(&manifest("1.1.0"), &spec)
            .unwrap_err()
            .code,
        "REJECTED"
    );
    assert_eq!(db.plugin_list().unwrap()[0]["schemaVersion"], 1);
    spec["migrate"] = json!("absent");
    assert!(db.register_plugin(&manifest("1.1.0"), &spec).is_err());
}

#[test]
fn embedded_pages_are_declared_by_packages_and_revoked_when_disabled() {
    let (_temp, db, _manager) = setup();
    let mut registry = super::registry::ContributionRegistry::default();
    for id in ["org.example.library", "official.new-library"] {
        let namespace = if id.starts_with("org.") {
            "community_library"
        } else {
            "catalog_library"
        };
        let manifest = json!({"id":id,"name":"Library","version":"2.3.0","apiVersion":"1.x","systemVersion":"1.0",
            "dbNamespace":namespace,"permissions":["storage.own","files.select"],
            "entrypoints":{"wasm":"engine.wasm","ui":"ui/index.html","surface":"embedded"},
            "contributes":{"pages":[{"id":"library","name":"Library","path":"ui/index.html"}],
            "sidebar":[{"id":"library-nav","name":"Library","pageId":"library"}]}});
        let schema = json!({"schemaVersion":1,"tables":[]});
        let parsed =
            super::manifest::PluginManifest::parse(&serde_json::to_vec(&manifest).unwrap())
                .unwrap();
        let grants = super::permissions::initial_grants(&parsed.permissions);
        assert_eq!(grants, ["storage.own"]);
        registry.register(parsed);
        assert!(registry.has_page("/library"));
        assert!(registry.has_page(&format!("/plugin/{id}/library")));
        assert!(!registry.has_page("/unregistered"));
        if super::publisher::owns(id) {
            assert!(db.register_plugin(&manifest, &schema).is_err());
            db.register_catalog_package(&manifest, &schema, &grants, None)
                .unwrap();
        } else {
            db.register_plugin_with_grants(&manifest, &schema, &grants, None)
                .unwrap();
        }
        db.require_surface(id).unwrap();
        assert!(super::permissions::require(&db, id, "files.select").is_err());
        db.set_plugin_enabled(id, false).unwrap();
        assert!(db.require_surface(id).is_err());
        registry.unregister(id);
        assert!(!registry.has_page("/library"));
    }
}

#[test]
#[ignore = "Explicit isolated cold-start and warmed transaction timings"]
fn system_procedure_timings() {
    let (temp, db, _manager) = setup();
    let id = "com.example.test";
    let dir = temp.path().join("plugins").join(id);
    fs::create_dir_all(&dir).unwrap();
    let output = r#"{"ok":true,"data":42}"#;
    let mut instructions = String::new();
    for (offset, b) in output.bytes().enumerate() {
        instructions.push_str(&format!(
            "(call $store (i64.add (local.get $p) (i64.const {offset})) (i32.const {b}))"
        ));
    }
    let size = output.len();
    let guest = format!(
        r#"(module
        (import "extism:host/env" "alloc" (func $alloc (param i64) (result i64)))
        (import "extism:host/env" "store_u8" (func $store (param i64 i32)))
        (import "extism:host/env" "output_set" (func $output (param i64 i64)))
        (func (export "answer") (result i32) (local $p i64)
        (local.set $p (call $alloc (i64.const {size}))) {instructions}
        (call $output (local.get $p) (i64.const {size})) (i32.const 0)))"#
    );
    fs::write(dir.join("engine.wasm"), guest).unwrap();
    let mut spec = schema(1);
    spec["procedures"] = json!({"answer":"answer"});
    let start = std::time::Instant::now();
    db.register_plugin(&manifest("1.0.0"), &spec).unwrap();
    let cold = start.elapsed();
    let mut samples = Vec::new();
    for _ in 0..500 {
        let now = std::time::Instant::now();
        assert_eq!(
            db.dispatch(id, "procedure", json!({"name":"answer","readOnly":true}))
                .unwrap(),
            42
        );
        samples.push(now.elapsed());
    }
    samples.sort_unstable();
    println!(
        "Islune Plugin System: register={cold:?} p50={:?} p95={:?} p99={:?}",
        samples[249], samples[474], samples[494]
    );
}

#[test]
fn discovery_exposes_only_active_granted_resource_actions() {
    let (_temp, db, _) = setup();
    let mut caller = manifest("1.0.0");
    caller["permissions"] = json!(["storage.own", "resources.read", "resources.write"]);
    db.register_plugin(&caller, &schema(1)).unwrap();
    let mut provider = manifest("1.0.0");
    provider["id"] = json!("org.example.inventory");
    provider["dbNamespace"] = json!("inventory");
    provider["contributes"] = json!({"resources":[{"id":"export-items","type":"items","table":"items","name":"Items","actions":["read","create"]}],"pages":[{"id":"browse","name":"Browse"}]});
    db.register_plugin(&provider, &schema(1)).unwrap();
    let discover = |actions: Value| {
        db.dispatch(
            "com.example.test",
            "resources.discover",
            json!({"type":"items","actions":actions}),
        )
        .unwrap()
    };
    db.set_plugin_permissions("com.example.test", &["resources.read".into()])
        .unwrap();
    let rows = discover(json!(["read"]));
    let found = rows
        .as_array()
        .unwrap()
        .iter()
        .find(|item| item["pluginId"] == "org.example.inventory")
        .unwrap();
    assert_eq!(found["pageId"], "browse");
    assert_eq!(found["actions"], json!(["read"]));
    assert!(found.get("table").is_none());
    let absent = |rows: Value| {
        rows.as_array()
            .unwrap()
            .iter()
            .all(|item| item["pluginId"] != "org.example.inventory")
    };
    assert!(absent(discover(json!(["create"]))));
    db.set_plugin_permissions("com.example.test", &[]).unwrap();
    assert!(absent(discover(json!(["read"]))));
    db.set_plugin_permissions("com.example.test", &["resources.write".into()])
        .unwrap();
    assert!(!absent(discover(json!(["create"]))));
    let provider = "org.example.inventory";
    let create = |batch: bool| {
        let data = json!({"provider":provider,"resource":"items","values":{"title":"new"}});
        if batch {
            let mut step = data;
            step["operation"] = json!("createResource");
            db.dispatch(
                "com.example.test",
                "transaction",
                json!({"operations":[step]}),
            )
        } else {
            db.dispatch("com.example.test", "resources.create", data)
        }
    };
    let read = || {
        db.dispatch(
            "com.example.test",
            "resources.query",
            json!({"provider":provider,"resource":"items"}),
        )
    };
    db.set_plugin_permissions("com.example.test", &["storage.own".into()])
        .unwrap();
    assert_eq!(read().unwrap_err().code, "PERMISSION_DENIED");
    for batch in [false, true] {
        assert_eq!(create(batch).unwrap_err().code, "PERMISSION_DENIED");
    }
    db.set_plugin_permissions(
        "com.example.test",
        &[
            "resources.read".into(),
            "resources.write".into(),
            "storage.own".into(),
        ],
    )
    .unwrap();
    db.set_plugin_permissions(provider, &[]).unwrap();
    assert_eq!(read().unwrap_err().code, "PERMISSION_DENIED");
    assert!(absent(discover(json!(["create"]))));
    for batch in [false, true] {
        assert_eq!(create(batch).unwrap_err().code, "PERMISSION_DENIED");
    }
    db.set_plugin_permissions(provider, &["storage.own".into()])
        .unwrap();
    for batch in [false, true] {
        create(batch).unwrap();
    }
    assert_eq!(read().unwrap().as_array().unwrap().len(), 2);
    db.set_plugin_enabled("org.example.inventory", false)
        .unwrap();
    assert!(absent(discover(json!(["create"]))));
    assert!(read().is_err());
    for batch in [false, true] {
        assert!(create(batch).is_err());
    }
}

#[test]
#[ignore = "requires ISLUNE_TEST_SDK_PACKAGE built using the standalone SDK UI scaffold"]
fn standalone_sdk_package_installs_without_an_existing_catalog() {
    let (temp, database, manager) = setup();
    connect_services(temp.path(), &database, &manager);
    assert_eq!(database.plugin_list().unwrap(), json!([]));
    let package = PathBuf::from(std::env::var_os("ISLUNE_TEST_SDK_PACKAGE").unwrap());
    let manifest = manager
        .install(&package, &["storage.own".into()], true)
        .unwrap();
    let page = manifest.entrypoints.ui.as_ref().unwrap();
    assert!(manager.ui_asset(&manifest.id, page).unwrap().is_file());
    let view = manager.invoke(&manifest.id, "render", Value::Null).unwrap();
    assert_eq!(view["type"], "Text");
    assert_eq!(view["props"]["text"], "Hello, Islune!");
    let installed = database.plugin_list().unwrap();
    assert_eq!(installed.as_array().unwrap().len(), 1);
    assert_eq!(installed[0]["managed"], false);
}

#[test]
fn explicit_reinstall_reactivates_removed_packages_and_invalidates_old_windows() {
    let (temp, db, manager) = setup();
    let id = "com.example.test";
    let grants = ["storage.own".into()];
    let first = package(temp.path(), &manifest("1.0.0"), &schema(1));
    let update = package(temp.path(), &manifest("1.1.0"), &schema(1));
    manager.install(&first, &grants, true).unwrap();
    manager.set_enabled(id, false).unwrap();
    manager.install(&update, &grants, true).unwrap();
    assert_eq!(manager.list().unwrap()[0]["enabled"], false);
    manager.set_enabled(id, true).unwrap();
    let token = manager.bind_window("plugin-old", id).unwrap();
    manager.uninstall(id, false).unwrap();
    assert!(!temp.path().join("plugins").join(id).exists());
    assert!(manager.install(&first, &grants, true).is_err());
    assert!(manager.restore_catalog(id).is_err());
    manager.install(&update, &grants, true).unwrap();
    assert_eq!(db.plugin_list().unwrap()[0]["enabled"], true);
    assert!(manager.bound_identity("plugin-old", &token).is_err());
    assert!(manager.install(&update, &grants, true).is_err());
}

#[test]
fn catalog_uninstall_removes_active_files_and_rejects_unverified_recovery() {
    let (temp, db, manager) = setup();
    let id = format!("{}example", super::publisher::SOURCE.prefix);
    let mut info = manifest("1.0.0");
    info["id"] = json!(id);
    db.register_catalog_package(&info, &schema(1), &["storage.own".into()], None)
        .unwrap();
    let root = temp.path().join("plugins");
    let path = root.join(&id);
    fs::create_dir(&path).unwrap();
    fs::write(
        path.join("manifest.json"),
        serde_json::to_vec(&info).unwrap(),
    )
    .unwrap();
    fs::write(path.join("signature.json"), b"{}").unwrap();
    let token = manager.bind_window("plugin-checked", &id).unwrap();
    manager.uninstall(&id, false).unwrap();
    assert!(!path.exists());
    assert!(
        !root
            .join(".offline")
            .join(&id)
            .join("manifest.json")
            .exists()
    );
    assert!(manager.bound_identity("plugin-checked", &token).is_err());
    assert!(manager.restore_catalog(&id).is_err());
    assert!(!db.plugin_install_record(&id).unwrap().unwrap().installed);
}

#[test]
fn interrupted_uninstall_rolls_back_or_finishes_using_database_state() {
    for committed in [false, true] {
        let (temp, db, manager) = setup();
        let id = "com.example.test";
        let path = package(temp.path(), &manifest("1.0.0"), &schema(1));
        manager
            .install(&path, &["storage.own".into()], true)
            .unwrap();
        let root = temp.path().join("plugins");
        let journal = root.join(".journal").join(format!("{id}.json"));
        let rollback = root.join(".rollback/old");
        super::installer::write_journal(
            &journal,
            &InstallJournal {
                id: id.into(),
                version: "1.0.0".into(),
                rollback_name: "old".into(),
                operation: "uninstall-cache".into(),
                old_exists: true,
            },
        )
        .unwrap();
        fs::rename(root.join(id), &rollback).unwrap();
        if committed {
            db.remove_plugin(id, false).unwrap();
        }
        drop(manager);
        let recovered = PluginManager::new(root.clone(), db).unwrap();
        assert_eq!(
            recovered.list().unwrap().as_array().unwrap().is_empty(),
            committed
        );
        assert_eq!(root.join(id).is_dir(), !committed);
        assert_eq!(root.join(".offline").join(id).is_dir(), committed);
        assert!(!journal.exists() && !rollback.exists());
    }
}

#[test]
fn upgrading_replaces_failed_instances_and_revokes_their_window_tokens() {
    let (temp, _, manager) = setup();
    let id = "com.example.test";
    let install = |version| {
        let file = package(temp.path(), &manifest(version), &schema(1));
        manager
            .install(&file, &["storage.own".into()], true)
            .unwrap();
    };
    install("1.0.0");
    let token = manager.bind_window("plugin-failed", id).unwrap();
    // The minimal test module has no run export.
    assert!(manager.invoke(id, "run", Value::Null).is_err());
    assert!(manager.list().unwrap()[0]["runtimeError"].is_object());
    install("1.1.0");
    assert!(manager.list().unwrap()[0]["runtimeError"].is_null());
    assert!(manager.bound_identity("plugin-failed", &token).is_err());
}

#[test]
fn local_upgrade_and_verified_offline_recovery() {
    let (dir, db, manager) = setup();
    let id = "com.example.test";
    let allow = |value| {
        db.set_setting("ui.pluginPreferences", json!({"allowThirdParty":value}))
            .unwrap()
    };
    allow(true);
    let grants = ["storage.own".into()];
    manager
        .install(
            &package(dir.path(), &manifest("1.0.0"), &schema(1)),
            &grants,
            true,
        )
        .unwrap();
    db.dispatch(
        id,
        "insert",
        json!({"table":"items","values":{"id":"one","title":"preserved"}}),
    )
    .unwrap();
    manager.set_enabled(id, false).unwrap();
    let market = dir.path().join("plugins/market");
    fs::create_dir_all(&market).unwrap();
    let mut next = manifest("1.1.0");
    next["permissions"] = json!(["storage.own", "files.select"]);
    let path = package(&market, &next, &schema(1));
    assert_eq!(manager.available_updates().unwrap()[id]["version"], "1.1.0");
    manager.install(&path, &grants, true).unwrap();
    assert_eq!(db.plugin_list().unwrap()[0]["enabled"], false);
    assert_eq!(manager.available_updates().unwrap(), json!({}));
    assert!(manager.install(&path, &grants, true).is_err());
    manager.uninstall(id, false).unwrap();
    fs::remove_file(path).unwrap();
    assert_eq!(
        manager.market_catalog().unwrap()["catalog"][0]["managed"],
        false
    );
    allow(false);
    assert_eq!(
        manager.market_catalog().unwrap()["catalog"][0]["installed"],
        false
    );
    assert!(manager.restore_catalog(id).is_err());
    allow(true);
    let cached = dir.path().join("plugins/.offline").join(id);
    let wasm = cached.join("engine.wasm");
    let original = fs::read(&wasm).unwrap();
    fs::write(&wasm, b"\0asm\x01\0\0\0\0\x01\0").unwrap();
    assert!(manager.restore_catalog(id).is_err());
    assert!(!db.plugin_install_record(id).unwrap().unwrap().installed);
    fs::write(&wasm, original).unwrap();
    fs::write(cached.join("extra.js"), b"ignored").unwrap();
    manager.restore_catalog(id).unwrap();
    assert!(
        !dir.path()
            .join("plugins")
            .join(id)
            .join("extra.js")
            .exists()
    );
    assert!(!cached.exists());
    allow(false);
    assert_eq!(
        manager.market_catalog().unwrap()["catalog"][0]["installed"],
        true
    );
    assert_eq!(db.plugin_permissions(id).unwrap(), grants);
    assert_eq!(
        db.dispatch(id, "select", json!({"table":"items"})).unwrap()[0]["title"],
        "preserved"
    );
}

#[test]
fn developer_mode_limits_catalog_signatures_to_the_official_source() {
    use super::publisher::SOURCE;
    use base64::{Engine, engine::general_purpose::STANDARD};
    use ed25519_dalek::{Signer, SigningKey};

    let bytes = b"Islune catalog verification test";
    let signature =
        "5hmx/B0iucW4YGOYxOXUEnBek0ps+nPOCJ8SL6Je+cMY6Je5aUt67y115P4m7u/cQ4tk2IqRJCTwRbWQsrY6Dw==";
    assert!(SOURCE.verify(bytes, signature, false).is_err());
    SOURCE.verify(bytes, signature, true).unwrap();
    assert!(SOURCE.verify(b"changed", signature, true).is_err());

    let key = SigningKey::from_bytes(&[9; 32]);
    let mut feed = SOURCE.clone();
    feed.key_id = "example".into();
    feed.public_key = STANDARD.encode(key.verifying_key().to_bytes());
    assert!(feed.verify(bytes, signature, true).is_err());
    let normal = STANDARD.encode(key.sign(bytes).to_bytes());
    for enabled in [false, true] {
        feed.verify(bytes, &normal, enabled).unwrap();
        assert!(SOURCE.verify(bytes, &normal, enabled).is_err());
    }
}

// A CLI-signed empty WASM module. Only the public signature is needed in CI.
const DEV_MANIFEST: &[u8] = br#"{"id":"official.development-test","name":"Signing Test","version":"1.0.0","apiVersion":"1.x","systemVersion":"1.0","dbNamespace":"signing_test","entrypoints":{"wasm":"engine.wasm"},"permissions":[],"contributes":{}}"#;
const DEV_SIGNATURE: &str =
    "COqx0nLLcyQ2GC5eTgGmoSbmC57c7vbpnVcDQ1rvtgWfDAJeYXd9+f0xZfMHRyrAKy/nsMuTvWnUqMvcOVkwCQ==";
fn development_package(directory: &Path, key_id: &str, signature: &str) -> PathBuf {
    use sha2::{Digest, Sha256};
    let wasm = b"\0asm\x01\0\0\0";
    let path = directory.join("dev.islune-plugin");
    let mut zip = zip::ZipWriter::new(fs::File::create(&path).unwrap());
    let mut files = std::collections::BTreeMap::new();
    let options = zip::write::SimpleFileOptions::default();
    for (name, bytes) in [
        ("manifest.json", DEV_MANIFEST),
        ("engine.wasm", wasm.as_slice()),
    ] {
        zip.start_file(name, options).unwrap();
        zip.write_all(bytes).unwrap();
        files.insert(name, hex::encode(Sha256::digest(bytes)));
    }
    zip.start_file("signature.json", options).unwrap();
    serde_json::to_writer(
        &mut zip,
        &json!({
            "algorithm": "Ed25519", "keyId": key_id, "files": files, "signature": signature
        }),
    )
    .unwrap();
    zip.finish().unwrap();
    path
}

#[test]
fn onboarding_installs_a_matching_signed_package_only_during_setup() {
    use super::publisher::DEVELOPMENT_KEY_ID;
    use crate::catalog_plugin_updates::{Package, install_onboarding_package};
    let (dir, db, manager) = setup();
    let path = development_package(dir.path(), DEVELOPMENT_KEY_ID, DEV_SIGNATURE);
    manager.set_developer_mode(true).unwrap();
    let inspected = manager.inspect(&path).unwrap();
    let package: Package = serde_json::from_value(json!({
        "id": inspected.manifest.id, "version": "1.0.0", "name": "Signing Test",
        "sha256": inspected.sha256, "systemVersion": "1.0", "hostVersionRange": "*",
        "asset": "dev.islune-plugin", "size": path.metadata().unwrap().len(),
        "changes": {"added": [], "fixed": [], "other": []},
    }))
    .unwrap();
    let install = || install_onboarding_package(&db, &manager, &path, &package, &[]);
    assert_eq!(install().unwrap_err().code, "PERMISSION_DENIED");
    db.set_setting("onboarding.completed", false.into())
        .unwrap();
    db.set_setting("onboarding.step", json!("storage")).unwrap();
    assert_eq!(install().unwrap_err().code, "PERMISSION_DENIED");
    db.set_setting("onboarding.step", json!("plugins")).unwrap();
    let invalid = install_onboarding_package(
        &db,
        &manager,
        &path,
        &package,
        &["notifications.send".into()],
    );
    assert_eq!(invalid.unwrap_err().code, "PERMISSION_DENIED");
    assert!(
        manager
            .inspect(&path)
            .unwrap()
            .previous_permissions
            .is_none()
    );
    install().unwrap();
    assert_eq!(
        manager.inspect(&path).unwrap().previous_permissions,
        Some(vec![])
    );
    let installed = manager.list().unwrap();
    assert_eq!(installed[0]["id"], inspected.manifest.id);
    assert_eq!(installed[0]["enabled"], true);
    assert_eq!(installed[0]["managed"], true);
    db.set_setting("onboarding.completed", true.into()).unwrap();
    assert_eq!(install().unwrap_err().code, "PERMISSION_DENIED");
}

#[test]
fn developer_mode_rechecks_install_update_activation_and_offline_restore() {
    use super::publisher::{DEVELOPMENT_KEY_ID, DEVELOPMENT_PUBLIC_KEY, SOURCE};
    use crate::core::database::{PackageReceipt, Registration};

    let (dir, db, manager) = setup();
    let id = "official.development-test";
    let manifest = DEV_MANIFEST;
    let signature = DEV_SIGNATURE;
    let signed = |key_id: &str, sig: &str| development_package(dir.path(), key_id, sig);
    assert!(!db.developer_mode().unwrap());
    assert!(
        manager
            .trust_signer(DEVELOPMENT_KEY_ID.into(), SOURCE.public_key.clone())
            .is_err()
    );
    assert!(
        manager
            .trust_signer("alias".into(), DEVELOPMENT_PUBLIC_KEY.into())
            .is_err()
    );
    let path = signed(DEVELOPMENT_KEY_ID, signature);
    assert_eq!(
        manager.inspect(&path).unwrap_err().code,
        "CATALOG_PLUGIN_SIGNATURE"
    );
    assert!(manager.install(&path, &[], true).is_err());
    manager.set_developer_mode(true).unwrap();
    assert!(manager.inspect(&signed(&SOURCE.key_id, signature)).is_err());
    assert!(
        manager
            .inspect(&signed(DEVELOPMENT_KEY_ID, &signature.replace('C', "D")))
            .is_err()
    );
    let path = signed(DEVELOPMENT_KEY_ID, signature);
    let inspected = manager.inspect(&path).unwrap();
    assert!(inspected.managed);
    assert_eq!(
        inspected.signer_key.as_deref(),
        Some(DEVELOPMENT_PUBLIC_KEY)
    );
    // Start from an older release receipt. CI never needs either signing key.
    let mut previous: Value = serde_json::from_slice(manifest).unwrap();
    previous["version"] = json!("0.9.0");
    db.register_inner(
        &previous,
        &json!({"schemaVersion":1,"tables":[]}),
        Some(&[]),
        None,
        Registration {
            managed: true,
            receipt: Some(&PackageReceipt {
                signature: format!("verified:{}", SOURCE.key_id),
                signer_key: Some(SOURCE.public_key.clone()),
                files: Default::default(),
            }),
            restored_state: None,
        },
    )
    .unwrap();
    let expected = ExpectedPackage {
        id,
        version: &semver::Version::new(1, 0, 0),
        digest: &inspected.sha256,
        system: "1.0",
        platforms: Some(&[Platform::Mobile, Platform::Desktop]),
    };
    assert!(expected.matches(&inspected));
    let different = ExpectedPackage {
        platforms: Some(&[Platform::Desktop]),
        ..expected
    };
    assert!(
        manager
            .install_catalog_package(&path, different, |_| {})
            .is_err()
    );
    let install = || manager.install_catalog_package(&path, expected, |_| {});
    manager.set_developer_mode(false).unwrap();
    assert_eq!(manager.list().unwrap()[0]["enabled"], true);
    assert!(install().is_err());
    assert!(
        manager
            .install_reviewed(&path, &[], false, Some(&inspected.sha256))
            .is_err()
    );
    manager.set_developer_mode(true).unwrap();
    assert!(install().unwrap());
    let token = manager.bind_window("plugin-test", id).unwrap();
    manager.set_developer_mode(false).unwrap();
    assert_eq!(manager.list().unwrap()[0]["enabled"], false);
    assert!(manager.bound_identity("plugin-test", &token).is_err());
    assert!(manager.set_enabled(id, true).is_err());
    manager.set_developer_mode(true).unwrap();
    manager.set_enabled(id, true).unwrap();
    manager.uninstall(id, false).unwrap();
    manager.set_developer_mode(false).unwrap();
    assert!(manager.restore_catalog(id).is_err());
    manager.set_developer_mode(true).unwrap();
    manager.restore_catalog(id).unwrap();
    assert_eq!(manager.list().unwrap()[0]["managed"], true);
}

#[test]
fn trusted_feed_is_bound_to_the_installed_signer_and_requires_opt_in() {
    use base64::{Engine, engine::general_purpose::STANDARD};
    use ed25519_dalek::{Signer, SigningKey};
    use sha2::{Digest, Sha256};
    let (dir, db, manager) = setup();
    let id = "com.example.test";
    let key = SigningKey::from_bytes(&[9; 32]);
    manager
        .trust_signer(
            "example".into(),
            STANDARD.encode(key.verifying_key().to_bytes()),
        )
        .unwrap();
    let signed = |version: &str| {
        let path = package(dir.path(), &manifest(version), &schema(1));
        let mut hashes = std::collections::BTreeMap::new();
        for (name, data) in [
            (
                "manifest.json",
                serde_json::to_vec(&manifest(version)).unwrap(),
            ),
            (
                "database/schema.json",
                serde_json::to_vec(&schema(1)).unwrap(),
            ),
            ("engine.wasm", b"\0asm\x01\0\0\0".to_vec()),
        ] {
            hashes.insert(name, hex::encode(Sha256::digest(data)));
        }
        let sig = key.sign(&serde_json::to_vec(&hashes).unwrap());
        let file = fs::OpenOptions::new()
            .read(true)
            .write(true)
            .open(&path)
            .unwrap();
        let mut zip = zip::ZipWriter::new_append(file).unwrap();
        zip.start_file("signature.json", zip::write::SimpleFileOptions::default())
            .unwrap();
        zip.write_all(&serde_json::to_vec(&json!({"algorithm":"Ed25519","keyId":"example","files":hashes,"signature":STANDARD.encode(sig.to_bytes())})).unwrap()).unwrap();
        zip.finish().unwrap();
        path
    };
    let config = dir.path().join("plugins/update-sources.json");
    let configure = |prefix: &str| {
        fs::write(&config,serde_json::to_vec(&json!([{"repo":"example/plugins","keyId":"example","catalog":"index.json","prefix":prefix}])).unwrap()).unwrap()
    };
    configure("com.example.");
    assert_eq!(manager.update_sources().unwrap().len(), 1);
    db.set_setting("ui.pluginPreferences", json!({"allowThirdParty":true}))
        .unwrap();
    let source = manager.update_sources().unwrap().pop().unwrap();
    assert!(!manager.matches_source(id, &source).unwrap());
    manager
        .install(&signed("1.0.0"), &["storage.own".into()], false)
        .unwrap();
    assert!(manager.matches_source(id, &source).unwrap());
    let file = signed("1.1.0");
    let hash = manager.inspect(&file).unwrap().sha256;
    let expected = ExpectedPackage {
        id,
        version: &semver::Version::new(1, 1, 0),
        digest: &hash,
        system: "1.0",
        platforms: None,
    };
    let install = || manager.install_release(&file, &source, expected, |_| {});
    configure(&super::publisher::SOURCE.prefix);
    assert!(manager.update_sources().is_err());
    assert!(install().is_err());
    configure("com.example.");
    assert!(install().unwrap());
    assert!(!install().unwrap());
    let unsigned = package(dir.path(), &manifest("1.2.0"), &schema(1));
    assert!(
        manager
            .install(&unsigned, &["storage.own".into()], true)
            .is_err()
    );
    manager.uninstall(id, false).unwrap();
    assert!(!install().unwrap());
    manager.restore_catalog(id).unwrap();
    assert_eq!(manager.list().unwrap()[0]["version"], "1.1.0");
}

fn protected_workspace() -> (tempfile::TempDir, Arc<Database>, PluginManager) {
    let temp = tempfile::tempdir().unwrap();
    let key = crate::core::vault::VaultKey::new(
        uuid::Uuid::new_v4().to_string(),
        zeroize::Zeroizing::new([12; 32]),
    )
    .unwrap();
    let db =
        Arc::new(Database::initialize_keyed(&temp.path().join("db.db"), Arc::new(key)).unwrap());
    let manager = PluginManager::new(temp.path().join("plugins"), db.clone()).unwrap();
    (temp, db, manager)
}
#[test]
fn restore_keeps_local_version_receipt_and_revocations() {
    let (dir, db, manager) = protected_workspace();
    let id = "com.example.test";
    let backup = dir.path().join("backup.db");
    db.set_setting("ui.pluginPreferences", json!({"allowThirdParty":true}))
        .unwrap();
    for version in ["1.0.0", "1.1.0"] {
        manager
            .install(
                &package(dir.path(), &manifest(version), &schema(1)),
                &["storage.own".into()],
                true,
            )
            .unwrap();
        if version == "1.0.0" {
            db.create_backup(&backup).unwrap();
        }
    }
    manager.set_permissions(id, &[]).unwrap();
    manager.set_enabled(id, false).unwrap();
    db.restore_from_backup(&backup).unwrap();
    manager.reload_after_restore().unwrap();
    assert_eq!(manager.list().unwrap()[0]["version"], "1.1.0");
    assert_eq!(manager.list().unwrap()[0]["enabled"], false);
    assert!(db.plugin_permissions(id).unwrap().is_empty());
    manager.uninstall(id, false).unwrap();
    db.restore_from_backup(&backup).unwrap();
    assert_eq!(manager.list().unwrap(), json!([]));
    manager.restore_catalog(id).unwrap();
    assert!(db.plugin_permissions(id).unwrap().is_empty());
    assert_eq!(manager.list().unwrap()[0]["version"], "1.1.0");
}
#[test]
fn staged_restore_can_prepare_local_procedures() {
    let (dir, db, _manager) = protected_workspace();
    let root = dir.path().join("plugins/com.example.test");
    fs::create_dir_all(&root).unwrap();
    fs::write(
        root.join("engine.wasm"),
        r#"(module (func (export "add") (result i32) (i32.const 0)))"#,
    )
    .unwrap();
    let backup = dir.path().join("backup.db");
    for version in [1, 2] {
        let mut spec = schema(version);
        spec["procedures"] = json!({"commit":"add"});
        db.register_plugin(&manifest("1.0.0"), &spec).unwrap();
        if version == 1 {
            db.create_backup(&backup).unwrap();
        }
    }
    db.restore_from_backup(&backup).unwrap();
    assert_eq!(db.plugin_list().unwrap()[0]["schemaVersion"], 2);
}

#[test]
fn local_uninstall_with_purge_removes_records_and_keeps_only_verified_reinstall_files() {
    let (dir, db, manager) = setup();
    let id = "com.example.test";
    db.set_setting("ui.pluginPreferences", json!({"allowThirdParty":true}))
        .unwrap();
    let file = package(dir.path(), &manifest("1.0.0"), &schema(1));
    let grants = ["storage.own".into()];
    assert!(
        manager
            .install_reviewed(&file, &grants, true, Some("different"))
            .is_err()
    );
    manager.install(&file, &grants, true).unwrap();
    db.dispatch(
        id,
        "insert",
        json!({"table":"items","values":{"id":"a","title":"old"}}),
    )
    .unwrap();
    manager.set_permissions(id, &[]).unwrap();
    manager.set_enabled(id, false).unwrap();
    manager.uninstall(id, true).unwrap();
    assert_eq!(
        manager.market_catalog().unwrap()["catalog"][0]["installed"],
        false
    );
    manager.restore_catalog(id).unwrap();
    assert!(db.plugin_permissions(id).unwrap().is_empty());
    manager.set_permissions(id, &grants).unwrap();
    assert_eq!(
        db.dispatch(id, "select", json!({"table":"items"})).unwrap(),
        json!([])
    );
}
#[test]
fn uninstall_purges_indexed_data_without_running_removed_guest_for_either_origin() {
    for managed in [false, true] {
        let (dir, db, manager) = setup();
        let mut info = manifest("1.0.0");
        if managed {
            info["id"] = json!(format!("{}example", super::publisher::SOURCE.prefix));
        }
        let id = info["id"].as_str().unwrap();
        let root = dir.path().join("plugins").join(id);
        fs::create_dir_all(&root).unwrap();
        fs::write(
            root.join("manifest.json"),
            serde_json::to_vec(&info).unwrap(),
        )
        .unwrap();
        fs::write(
            root.join("engine.wasm"),
            r#"(module (func (export "index") (result i32) (i32.const 0)))"#,
        )
        .unwrap();
        let register = |spec: &Value| {
            if managed {
                db.register_catalog_package(&info, spec, &["storage.own".into()], None)
            } else {
                db.register_plugin(&info, spec)
            }
        };
        register(&schema(1)).unwrap();
        db.dispatch(
            id,
            "insert",
            json!({"table":"items","values":{"id":"a","title":"old"}}),
        )
        .unwrap();
        let mut indexed = schema(2);
        indexed["tables"][0]["onIndex"] = json!("index");
        indexed["tables"]
            .as_array_mut()
            .unwrap()
            .push(json!({"name":"derived","derived":true,"columns":[]}));
        register(&indexed).unwrap();
        manager.set_permissions(id, &[]).unwrap();
        manager.set_enabled(id, false).unwrap();
        manager.uninstall(id, true).unwrap();
        assert!(!root.exists());
        assert!(manager.list().unwrap().as_array().unwrap().is_empty());
        assert_eq!(
            db.lock()
                .unwrap()
                .query_row("SELECT count(*) FROM example_items", [], |r| r
                    .get::<_, i64>(0))
                .unwrap(),
            0
        );
    }
}

#[test]
fn new_workspace_restores_data_but_has_no_executable_or_grants_until_install() {
    let (dir, db, manager) = protected_workspace();
    let id = "com.example.test";
    let file = package(dir.path(), &manifest("1.0.0"), &schema(1));
    manager
        .install(&file, &["storage.own".into()], true)
        .unwrap();
    db.dispatch(
        id,
        "insert",
        json!({"table":"items","values":{"id":"a","title":"kept"}}),
    )
    .unwrap();
    let snapshot = dir.path().join("snapshot.db");
    db.create_backup(&snapshot).unwrap();
    let staged =
        Arc::new(Database::open_keyed(&snapshot, db.vault.as_ref().unwrap().clone()).unwrap());
    staged.reset_restored_workspace().unwrap();
    assert!(staged.package_receipt(id).unwrap().is_none());
    assert!(staged.plugin_permissions(id).unwrap().is_empty());
    let clean = PluginManager::new(dir.path().join("clean"), staged.clone()).unwrap();
    assert_eq!(clean.list().unwrap(), json!([]));
    assert_eq!(clean.market_catalog().unwrap()["catalog"], json!([]));
    clean.install(&file, &["storage.own".into()], true).unwrap();
    assert_eq!(
        staged
            .dispatch(id, "select", json!({"table":"items"}))
            .unwrap()[0]["title"],
        "kept"
    );
}

#[test]
fn broken_installation_keeps_data_and_signer_for_same_version_repair() {
    let (temp, db, manager) = setup();
    let id = "com.example.test";
    let path = package(temp.path(), &manifest("1.0.0"), &schema(1));
    let grants = vec!["storage.own".into()];
    manager.install(&path, &grants, true).unwrap();
    let receipt = db.package_receipt(id).unwrap().unwrap();
    db.dispatch(
        id,
        "insert",
        json!({"table":"items","values":{"id":"one","title":"keep"}}),
    )
    .unwrap();
    drop(manager);
    let root = temp.path().join("plugins");
    fs::remove_file(root.join(id).join("engine.wasm")).unwrap();
    let manager = PluginManager::new(root, db.clone()).unwrap();
    assert!(!db.plugin_install_record(id).unwrap().unwrap().installed);
    assert_eq!(db.package_receipt(id).unwrap(), Some(receipt));
    assert_eq!(db.plugin_permissions(id).unwrap(), grants);
    assert!(db.dispatch(id, "select", json!({"table":"items"})).is_err());
    manager.install(&path, &grants, true).unwrap();
    assert_eq!(
        db.dispatch(id, "select", json!({"table":"items"})).unwrap()[0]["title"],
        "keep"
    );
}

#[test]
fn migration_contract_is_checked_before_swapping_guest_files() {
    let (temp, db, manager) = setup();
    let current = package(temp.path(), &manifest("1.0.0"), &schema(1));
    manager
        .install(&current, &["storage.own".into()], true)
        .unwrap();
    let mut next = schema(2);
    next["migrations"] = json!([{"to":2,"steps":[]}]);
    let mut metadata = manifest("1.1.0");
    let old_system = package(temp.path(), &metadata, &next);
    assert!(manager.inspect(&old_system).is_err());
    metadata["systemVersion"] = json!("1.1");
    metadata["permissions"] = json!([]);
    assert!(
        manager
            .inspect(&package(temp.path(), &metadata, &next))
            .is_err()
    );
    metadata["permissions"] = json!(["storage.own"]);
    let new_system = package(temp.path(), &metadata, &next);
    manager
        .install(&new_system, &["storage.own".into()], true)
        .unwrap();
    assert_eq!(db.plugin_list().unwrap()[0]["schemaVersion"], 2);
}
