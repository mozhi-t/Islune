use super::*;
use crate::core::services::CoreServices;
use std::{fs, sync::Arc};

const A: &str = "org.example.library";
const B: &str = "org.example.store";

fn workspace() -> (tempfile::TempDir, Arc<Database>, CoreServices) {
    let root = tempfile::tempdir().unwrap();
    let db = Arc::new(Database::open(&root.path().join("workspace.db")).unwrap());
    db.seed_test_packages().unwrap();
    let service = CoreServices::new(root.path().to_owned(), db.clone()).unwrap();
    (root, db, service)
}

#[test]
fn owned_binary_files_are_atomic_and_bound_to_the_caller() {
    let (root, db, service) = workspace();
    let call = |id, op, payload| service.request(id, op, payload);
    assert!(root.path().join("plugin-data").is_dir());
    assert!(call(A, "pluginData.write", json!({"path":"x","base64":""})).is_err());
    for id in [A, B] {
        assert_eq!(
            call(id, "pluginData.ensure", json!({})).unwrap()["created"],
            true
        );
        assert_eq!(
            call(id, "pluginData.ensure", json!({})).unwrap()["created"],
            false
        );
    }
    let path = "报告/记录.bin";
    call(A, "pluginData.write", json!({"path":path,"base64":"AP8="})).unwrap();
    let partial = call(
        A,
        "pluginData.write",
        json!({"path":path,"base64":"AQI=","more":true}),
    )
    .unwrap();
    let chunk = json!({"path":path,"base64":"Aw==","writeId":partial["writeId"]});
    assert!(call(B, "pluginData.write", chunk.clone()).is_err());
    assert!(call(B, "pluginData.read", json!({"path":path})).is_err());
    assert_eq!(
        call(B, "pluginData.list", json!({})).unwrap()["entries"],
        json!([])
    );
    assert_eq!(
        call(A, "pluginData.read", json!({"path":path})).unwrap()["base64"],
        "AP8="
    );
    assert_eq!(
        call(A, "pluginData.write", chunk.clone()).unwrap()["size"],
        3
    );
    assert!(call(A, "pluginData.write", chunk).is_err());
    assert_eq!(
        call(
            A,
            "pluginData.read",
            json!({"path":path,"offset":1,"length":1})
        )
        .unwrap(),
        json!({"size":3,"base64":"Ag==","eof":false})
    );
    assert_eq!(
        call(A, "pluginData.list", json!({"path":"报告"})).unwrap(),
        json!({"entries":[{"path":path,"directory":false,"size":3}],"nextOffset":null})
    );
    assert!(call(A, "pluginData.remove", json!({"path":"报告"})).is_err());
    db.set_plugin_permissions(A, &[]).unwrap();
    assert!(call(A, "pluginData.read", json!({"path":path})).is_err());
    db.set_plugin_permissions(A, &["storage.own".into()])
        .unwrap();
    call(A, "pluginData.remove", json!({"path":path})).unwrap();
    call(A, "pluginData.remove", json!({"path":"报告"})).unwrap();
    db.set_plugin_enabled(A, false).unwrap();
    assert!(call(A, "pluginData.ensure", json!({})).is_err());
}

#[test]
fn rejects_escapes_aliases_and_links() {
    let (root, _, service) = workspace();
    service.request(A, "pluginData.ensure", json!({})).unwrap();
    let owned = root.path().join("plugin-data").join(A);
    let target = root.path().join("secret");
    fs::write(&target, b"secret").unwrap();
    fs::hard_link(&target, owned.join("alias")).unwrap();
    for path in [
        "",
        "/",
        "./a",
        "../org.example.store/secret",
        "sub//file",
        "C:/data",
        "..\\secret",
        "file:stream",
        "NUL.log",
        "con .txt",
        "LPT²",
        "x.",
        "alias",
    ] {
        for op in ["pluginData.read", "pluginData.remove"] {
            assert!(
                service.request(A, op, json!({"path":path})).is_err(),
                "{path} {op}"
            );
        }
        assert!(
            service
                .request(A, "pluginData.write", json!({"path":path,"base64":"AA=="}))
                .is_err(),
            "{path}"
        );
    }
    assert!(service.request(A, "pluginData.list", json!({})).is_err());
    assert_eq!(fs::read(target).unwrap(), b"secret");
}

#[test]
fn main_window_decisions_are_scoped_durable_and_not_guest_operations() {
    let (root, db, service) = workspace();
    let call = |op, payload| service.request(A, op, payload);
    call("pluginData.ensure", json!({})).unwrap();
    let folder = &db.plugin_data_folders().unwrap()[0];
    let token = folder["token"].as_str().unwrap();
    assert_eq!(folder["notice"], true);
    // A purely local folder is not eligible until the plugin has opted in.
    assert!(db.decide_plugin_data(A, token, Decision::Approve).is_err());
    assert_eq!(
        call("pluginData.disableSync", json!({})).unwrap()["sync"],
        "local"
    );
    db.decide_plugin_data(A, token, Decision::Acknowledge)
        .unwrap();
    call("pluginData.ensure", json!({})).unwrap();
    assert_eq!(db.plugin_data_folders().unwrap()[0]["notice"], false);
    for op in [
        "pluginData.approve",
        "pluginData.decide",
        "plugin_data_decide",
    ] {
        assert!(permissions::authorize(&db, A, op).is_err());
        assert!(call(op, json!({"id":A,"token":token,"decision":"approve"})).is_err());
    }
    assert!(call("pluginData.requestSync", json!({"approved":true})).is_err());
    assert_eq!(
        call("pluginData.requestSync", json!({})).unwrap()["sync"],
        "pending"
    );
    assert!(db.decide_plugin_data(A, token, Decision::Approve).is_err());
    let folder = &db.plugin_data_folders().unwrap()[0];
    let token = folder["token"].as_str().unwrap();
    assert!(db.decide_plugin_data(B, token, Decision::Approve).is_err());
    db.decide_plugin_data(A, token, Decision::Deny).unwrap();
    assert!(db.decide_plugin_data(A, token, Decision::Approve).is_err());
    assert_eq!(
        call("pluginData.requestSync", json!({})).unwrap()["sync"],
        "denied"
    );
    let reopened = Database::open(&root.path().join("workspace.db")).unwrap();
    let folder = &reopened.plugin_data_folders().unwrap()[0];
    assert_eq!(folder["sync"], "denied");
    reopened
        .decide_plugin_data(A, folder["token"].as_str().unwrap(), Decision::Approve)
        .unwrap();
    assert_eq!(
        call("pluginData.status", json!({})).unwrap()["sync"],
        "enabled"
    );
    assert_eq!(
        call("pluginData.disableSync", json!({})).unwrap()["sync"],
        "paused"
    );
}

#[test]
fn explicit_uninstall_purge_only_removes_its_own_local_folder() {
    let (root, db, service) = workspace();
    for id in [A, B] {
        service.request(id, "pluginData.ensure", json!({})).unwrap();
        service
            .request(
                id,
                "pluginData.write",
                json!({"path":"test/abc","base64":"AQ=="}),
            )
            .unwrap();
    }
    let plugin_root = root.path().join("plugin-data");
    db.remove_plugin(A, false).unwrap();
    db.finish_plugin_data_purge(root.path(), A).unwrap();
    db.remove_plugin(B, true).unwrap();
    db.finish_plugin_data_purge(root.path(), B).unwrap();
    db.finish_plugin_data_purge(root.path(), B).unwrap();
    assert!(plugin_root.join(A).join("test/abc").is_file());
    assert!(!plugin_root.join(B).exists());
}

#[test]
fn existing_folders_after_database_restore_need_consent_and_can_still_be_purged() {
    let (root, db, service) = workspace();
    for id in [A, B] {
        service.request(id, "pluginData.ensure", json!({})).unwrap();
    }
    db.lock()
        .unwrap()
        .execute("DELETE FROM core_plugin_data", [])
        .unwrap();
    assert_eq!(
        service
            .request(A, "pluginData.requestSync", json!({}))
            .unwrap()["sync"],
        "pending"
    );
    let pending = &db.plugin_data_folders().unwrap()[0];
    let partial = service
        .request(
            A,
            "pluginData.write",
            json!({"path":"part","more":true,"base64":"AA=="}),
        )
        .unwrap();
    db.set_plugin_permissions(A, &[]).unwrap();
    assert!(service.request(A, "pluginData.status", json!({})).is_err());
    db.set_plugin_permissions(A, &["storage.own".into()])
        .unwrap();
    assert!(
        db.decide_plugin_data(A, pending["token"].as_str().unwrap(), Decision::Approve)
            .is_err()
    );
    assert!(
        service
            .request(
                A,
                "pluginData.write",
                json!({"path":"part","writeId":partial["writeId"],"base64":"AA=="})
            )
            .is_err()
    );
    assert_eq!(
        service.request(A, "pluginData.status", json!({})).unwrap()["sync"],
        "paused"
    );
    db.remove_plugin(B, true).unwrap();
    db.finish_plugin_data_purge(root.path(), B).unwrap();
    assert!(!root.path().join("plugin-data").join(B).exists());
    assert!(root.path().join("plugin-data").join(A).is_dir());
}

#[test]
fn redirects_are_rejected_at_every_directory_boundary() {
    let (root, db, service) = workspace();
    let other = tempfile::tempdir().unwrap();
    let base = root.path().join("plugin-data");
    service.request(A, "pluginData.ensure", json!({})).unwrap();
    for destination in [base.join(A).join("sub"), base.join(B)] {
        #[cfg(windows)]
        assert!(
            std::process::Command::new("cmd")
                .args(["/C", "mklink", "/J"])
                .arg(&destination)
                .arg(other.path())
                .output()
                .unwrap()
                .status
                .success()
        );
        #[cfg(unix)]
        std::os::unix::fs::symlink(other.path(), destination).unwrap();
    }
    for (id, path) in [(A, "sub/a"), (B, "a")] {
        assert!(
            service
                .request(id, "pluginData.write", json!({"path":path,"base64":"AQ=="}))
                .is_err()
        );
    }
    assert!(service.request(B, "pluginData.ensure", json!({})).is_err());
    assert!(fs::read_dir(other.path()).unwrap().next().is_none());
    fs::write(other.path().join("keep"), b"not owned").unwrap();
    db.remove_plugin(A, true).unwrap();
    db.finish_plugin_data_purge(root.path(), A).unwrap();
    assert_eq!(fs::read(other.path().join("keep")).unwrap(), b"not owned");
}
