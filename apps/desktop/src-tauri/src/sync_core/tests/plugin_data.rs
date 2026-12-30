use super::{minio_pair, runtime, vault_prefix};
use crate::core::{database::Database, plugin_data::Decision, services::CoreServices};
use serde_json::json;
use std::fs;

const LIBRARY: &str = "org.example.library";
const STORE: &str = "org.example.store";

fn decide(db: &Database, id: &str, decision: Decision) {
    let folders = db.plugin_data_folders().unwrap();
    let folder = folders
        .as_array()
        .unwrap()
        .iter()
        .find(|v| v["id"] == id)
        .unwrap();
    db.decide_plugin_data(id, folder["token"].as_str().unwrap(), decision)
        .unwrap();
}

pub(super) fn enroll(service: &CoreServices, db: &Database, id: &str, preset: Option<bool>) {
    if let Some(value) = preset {
        db.lock().unwrap().execute("UPDATE core_plugins SET manifest=json_set(manifest,'$.pluginData.downloadAll',json(?2)) WHERE id=?1",
            [id,if value {"true"} else {"false"}]).unwrap();
    }
    service.request(id, "pluginData.ensure", json!({})).unwrap();
    assert_eq!(
        service
            .request(id, "pluginData.requestSync", json!({}))
            .unwrap()["sync"],
        "pending"
    );
    decide(db, id, Decision::Approve);
}

#[test]
#[ignore = "Requires isolated loopback MinIO"]
fn minio_plugin_data_consent_full_and_selective_downloads() {
    runtime(async {
        let ((one, a, first), (two, b, second), config) = minio_pair().await;
        let left = CoreServices::new(one.path().to_owned(), a.clone()).unwrap();
        let right = CoreServices::new(two.path().to_owned(), b.clone()).unwrap();
        let store = two.path().join("plugin-data").join(STORE);
        let library = two.path().join("plugin-data").join(LIBRARY);
        let provider = first.primary_provider(&config).await.unwrap();
        let prefix = format!("{}/plugin-data/", vault_prefix(&config));
        left.request(STORE, "pluginData.ensure", json!({})).unwrap();
        left.request(
            STORE,
            "pluginData.write",
            json!({"path":"not-shared.txt","base64":"AA=="}),
        )
        .unwrap();
        left.request(STORE, "pluginData.requestSync", json!({}))
            .unwrap();
        assert!(first.sync_now().await.unwrap().issues.is_none());
        decide(&a, STORE, Decision::Deny);
        assert!(first.sync_now().await.unwrap().issues.is_none());
        assert!(provider.list(&prefix).await.unwrap().is_empty());
        decide(&a, STORE, Decision::Approve);
        a.lock().unwrap().execute("UPDATE core_plugins SET manifest=json_set(manifest,'$.pluginData.downloadAll',json('false')) WHERE id=?1",[STORE]).unwrap();
        enroll(&left, &a, LIBRARY, Some(true));
        left.request(LIBRARY, "pluginData.mkdir", json!({"path":"empty"}))
            .unwrap();
        for id in [STORE, LIBRARY] {
            left.request(
                id,
                "pluginData.write",
                json!({"path":"pictures/资料.png","base64":"AAH/"}),
            )
            .unwrap();
        }
        let large = vec![33; 4 * 1024 * 1024 + 11];
        fs::write(
            one.path()
                .join("plugin-data")
                .join(LIBRARY)
                .join("large.bin"),
            &large,
        )
        .unwrap();
        let report = first.sync_now().await.unwrap();
        assert!(report.issues.is_none(), "{:?}", report.issues);
        assert_eq!(report.plugin_files_uploaded, 4);
        let objects = provider.list(&prefix).await.unwrap();
        assert!(
            objects
                .iter()
                .all(|o| !o.contains(STORE) && !o.contains("pictures") && !o.contains("large.bin"))
        );
        assert_eq!(objects.iter().filter(|o| o.contains("/chunks/")).count(), 5);
        let report = second.sync_now().await.unwrap();
        assert!(report.issues.is_none(), "{:?}", report.issues);
        assert_eq!(report.plugin_files_downloaded, 2);
        assert_eq!(
            fs::read(library.join("pictures/资料.png")).unwrap(),
            [0, 1, 255]
        );
        assert_eq!(fs::read(library.join("large.bin")).unwrap(), large);
        assert!(library.join("empty").is_dir());
        assert_eq!(fs::read_dir(&store).unwrap().count(), 0);
        assert_eq!(
            right
                .request(STORE, "pluginData.listRemote", json!({"path":"pictures"}))
                .unwrap()["entries"],
            json!([{"path":"pictures/资料.png","directory":false,"size":3}])
        );
        assert!(
            right
                .request(
                    STORE,
                    "pluginData.requestDownload",
                    json!({"path":"large.bin"})
                )
                .is_err()
        );
        right
            .request(
                STORE,
                "pluginData.requestDownload",
                json!({"path":"pictures/资料.png"}),
            )
            .unwrap();
        let fetched = second.sync_now().await.unwrap();
        assert_eq!(fetched.plugin_files_downloaded, 1, "{:?}", fetched.issues);
        assert_eq!(
            fs::read(store.join("pictures/资料.png")).unwrap(),
            [0, 1, 255]
        );
        assert!(!store.join("not-shared.txt").exists());
        assert_eq!(second.sync_now().await.unwrap().plugin_files_downloaded, 0);
        let image = json!({"path":"pictures/资料.png"});
        assert!(
            right
                .request(LIBRARY, "pluginData.evict", image.clone())
                .is_err()
        );
        // Even with upload permission, evicting a cached copy must not
        // propagate a delete, or cause it to download again on the next sync.
        right
            .request(STORE, "pluginData.requestSync", json!({}))
            .unwrap();
        decide(&b, STORE, Decision::Approve);
        right
            .request(STORE, "pluginData.evict", image.clone())
            .unwrap();
        let after = second.sync_now().await.unwrap();
        assert!(after.issues.is_none(), "{:?}", after.issues);
        assert_eq!(after.plugin_files_downloaded, 0);
        assert!(!store.join("pictures/资料.png").exists());
        right
            .request(STORE, "pluginData.requestDownload", image.clone())
            .unwrap();
        assert_eq!(second.sync_now().await.unwrap().plugin_files_downloaded, 1);
        right
            .request(
                STORE,
                "pluginData.write",
                json!({"path":"pictures/资料.png","base64":"AQID"}),
            )
            .unwrap();
        assert_eq!(
            right
                .request(STORE, "pluginData.evict", image)
                .unwrap_err()
                .code,
            "PLUGIN_DATA_NOT_CACHED"
        );
        assert_eq!(
            fs::read(store.join("pictures/资料.png")).unwrap(),
            [1, 2, 3]
        );
        assert_eq!(first.sync_now().await.unwrap().plugin_files_uploaded, 0);
        assert_eq!(provider.list(&prefix).await.unwrap(), objects);
        assert!(
            one.path()
                .join("plugin-data")
                .join(STORE)
                .join("not-shared.txt")
                .is_file()
        );
    });
}

#[cfg(not(target_os = "android"))]
#[test]
#[ignore = "Requires isolated loopback MinIO"]
fn minio_plugin_data_user_choice_updates_deletions_and_conflicts() {
    runtime(async {
        let ((one, a, first), (two, b, second), _) = minio_pair().await;
        let left = CoreServices::new(one.path().to_owned(), a.clone()).unwrap();
        let right = CoreServices::new(two.path().to_owned(), b.clone()).unwrap();
        let target = two.path().join("plugin-data").join(LIBRARY).join("item");
        enroll(&left, &a, LIBRARY, None);
        let write = |service: &CoreServices, data: &str| {
            service
                .request(
                    LIBRARY,
                    "pluginData.write",
                    json!({"path":"item","base64":data}),
                )
                .unwrap()
        };
        write(&left, "AQ==");
        assert!(first.sync_now().await.unwrap().issues.is_none());
        assert_eq!(second.sync_now().await.unwrap().plugin_files_downloaded, 0);
        assert!(!target.exists());
        let folder = &b.plugin_data_folders().unwrap()[0];
        assert_eq!(folder["remote"], true);
        assert_eq!(folder["remoteCount"], 1);
        assert_eq!(folder["remoteBytes"], 1);
        assert!(folder["downloadAll"].is_null());
        decide(&b, LIBRARY, Decision::OnDemand);
        assert!(second.sync_now().await.unwrap().issues.is_none());
        assert!(!target.exists());
        decide(&b, LIBRARY, Decision::DownloadAll);
        second.download_plugin_folder(LIBRARY).await.unwrap();
        assert_eq!(fs::read(&target).unwrap(), [1]);
        write(&left, "Ag==");
        assert!(first.sync_now().await.unwrap().issues.is_none());
        assert_eq!(second.sync_now().await.unwrap().plugin_files_downloaded, 1);
        assert_eq!(fs::read(&target).unwrap(), [2]);
        left.request(LIBRARY, "pluginData.remove", json!({"path":"item"}))
            .unwrap();
        assert!(first.sync_now().await.unwrap().issues.is_none());
        assert!(second.sync_now().await.unwrap().issues.is_none());
        assert!(!target.exists());
        write(&left, "Aw==");
        assert!(first.sync_now().await.unwrap().issues.is_none());
        assert!(second.sync_now().await.unwrap().issues.is_none());
        assert_eq!(fs::read(&target).unwrap(), [3]);
        write(&right, "BA==");
        assert_eq!(second.sync_now().await.unwrap().plugin_files_uploaded, 0);
        assert_eq!(
            right
                .request(LIBRARY, "pluginData.requestSync", json!({}))
                .unwrap()["sync"],
            "pending"
        );
        decide(&b, LIBRARY, Decision::Approve);
        write(&left, "BQ==");
        assert!(first.sync_now().await.unwrap().issues.is_none());
        let result = second.sync_now().await.unwrap();
        assert_eq!(result.issues.unwrap().first_code, "PLUGIN_DATA_CONFLICT");
        assert_eq!(fs::read(&target).unwrap(), [4]);
        assert_eq!(
            left.request(LIBRARY, "pluginData.read", json!({"path":"item"}))
                .unwrap()["base64"],
            "BQ=="
        );
    });
}

#[cfg(not(target_os = "android"))]
#[test]
#[ignore = "Requires isolated loopback MinIO"]
fn minio_plugin_data_retries_interrupted_download_and_retires_only_superseded_chunks() {
    runtime(async {
        let ((one, a, first), (two, _b, second), config) = minio_pair().await;
        let left = CoreServices::new(one.path().to_owned(), a.clone()).unwrap();
        let target = two.path().join("plugin-data").join(LIBRARY).join("safe");
        enroll(&left, &a, LIBRARY, Some(true));
        let provider = first.primary_provider(&config).await.unwrap();
        let prefix = format!("{}/plugin-data/", vault_prefix(&config));
        let write = |data: &str| {
            left.request(
                LIBRARY,
                "pluginData.write",
                json!({"path":"safe","base64":data}),
            )
            .unwrap()
        };
        write("AA==");
        assert!(first.sync_now().await.unwrap().issues.is_none());
        let report = second.first_storage_sync(false, &|_, _| {}).await.unwrap();
        assert!(report.issues.is_none(), "{:?}", report.issues);
        assert_eq!(fs::read(&target).unwrap(), [0]);
        let original = provider.list(&prefix).await.unwrap();
        let catalog = original.iter().find(|k| k.contains("/catalogs/")).unwrap();
        let (stale, bytes) = provider
            .get_if_changed(catalog, None, 1024 * 32)
            .await
            .unwrap()
            .unwrap();
        write("AQ==");
        assert!(first.sync_now().await.unwrap().issues.is_none());
        let updated = provider.list(&prefix).await.unwrap();
        assert_eq!(updated.len(), 2);
        let chunk = updated.iter().find(|k| k.contains("/chunks/")).unwrap();
        assert!(!original.contains(chunk));
        // A stale or create-only writer cannot replace the committed catalog.
        for condition in [None, Some(stale.as_str())] {
            let written = provider
                .put_if_version(catalog, condition, bytes.clone())
                .await
                .unwrap();
            assert!(written.is_none());
        }
        let valid = provider.get(chunk, 1024).await.unwrap();
        let mut damaged = valid.clone();
        damaged[0] ^= 1;
        provider.put(chunk, damaged).await.unwrap();
        assert!(second.sync_now().await.unwrap().issues.is_some());
        assert_eq!(fs::read(&target).unwrap(), [0]);
        assert_eq!(
            fs::read_dir(two.path().join("plugin-data/.staging"))
                .unwrap()
                .count(),
            0
        );
        provider.put(chunk, valid).await.unwrap();
        assert_eq!(second.sync_now().await.unwrap().plugin_files_downloaded, 1);
        assert_eq!(fs::read(&target).unwrap(), [1]);
        left.request(LIBRARY, "pluginData.remove", json!({"path":"safe"}))
            .unwrap();
        assert!(first.sync_now().await.unwrap().issues.is_none());
        assert_eq!(provider.list(&prefix).await.unwrap(), vec![catalog.clone()]);
        assert!(second.sync_now().await.unwrap().issues.is_none());
        assert!(!target.exists());
    });
}

#[cfg(not(target_os = "android"))]
#[test]
#[ignore = "Requires isolated loopback MinIO"]
fn minio_plugin_data_bootstraps_empty_and_uninstalled_folders_and_honors_local_policy() {
    runtime(async {
        let ((one, a, first), (two, b, second), _) = minio_pair().await;
        let left = CoreServices::new(one.path().to_owned(), a.clone()).unwrap();
        let right = CoreServices::new(two.path().to_owned(), b.clone()).unwrap();
        let extra = "org.example.photos";
        let photos = two.path().join("plugin-data").join(extra);
        let library = two.path().join("plugin-data").join(LIBRARY);
        let store = two.path().join("plugin-data").join(STORE);
        let manifest = json!({"id":extra,"name":"相册","version":"1.0.0","apiVersion":"1.x","dbNamespace":"photos","permissions":["storage.own"],"pluginData":{"downloadAll":true}});
        let schema = json!({"schemaVersion":1,"tables":[]});
        a.register_plugin(&manifest, &schema).unwrap();
        enroll(&left, &a, extra, Some(true));
        enroll(&left, &a, LIBRARY, Some(false));
        enroll(&left, &a, STORE, Some(true));
        b.lock().unwrap().execute(
            "UPDATE core_plugins SET manifest=json_set(manifest,'$.pluginData.downloadAll',json('false')) WHERE id=?1",
            [STORE],
        ).unwrap();
        for id in [extra, STORE] {
            left.request(
                id,
                "pluginData.write",
                json!({"path":"example","base64":"AA=="}),
            )
            .unwrap();
        }
        assert!(first.sync_now().await.unwrap().issues.is_none());
        let report = second.first_storage_sync(false, &|_, _| {}).await.unwrap();
        assert!(report.issues.is_none(), "{:?}", report.issues);
        assert_eq!(report.plugin_files_downloaded, 1);
        assert_eq!(fs::read(photos.join("example")).unwrap(), [0]);
        assert!(right.request(extra, "pluginData.list", json!({})).is_err());
        assert_eq!(fs::read_dir(&library).unwrap().count(), 0);
        assert_eq!(fs::read_dir(&store).unwrap().count(), 0);
        assert_eq!(
            right
                .request(STORE, "pluginData.status", json!({}))
                .unwrap()["downloadAll"],
            false
        );
        b.register_plugin(&manifest, &schema).unwrap();
        assert_eq!(
            right
                .request(extra, "pluginData.ensure", json!({}))
                .unwrap()["created"],
            false
        );
        assert_eq!(
            right
                .request(extra, "pluginData.read", json!({"path":"example"}))
                .unwrap()["base64"],
            "AA=="
        );
        b.set_plugin_enabled(extra, false).unwrap();
        left.request(
            extra,
            "pluginData.write",
            json!({"path":"example","base64":"AQ=="}),
        )
        .unwrap();
        assert!(first.sync_now().await.unwrap().issues.is_none());
        assert_eq!(second.sync_now().await.unwrap().plugin_files_downloaded, 0);
        assert_eq!(fs::read(photos.join("example")).unwrap(), [0]);
        b.set_plugin_enabled(extra, true).unwrap();
        assert_eq!(second.sync_now().await.unwrap().plugin_files_downloaded, 1);
        assert_eq!(fs::read(photos.join("example")).unwrap(), [1]);
    });
}

#[test]
#[ignore = "Requires isolated loopback MinIO"]
fn minio_plugin_data_path_type_changes_keep_unpublished_children() {
    runtime(async {
        let ((one, a, first), (two, b, second), _) = minio_pair().await;
        let left = CoreServices::new(one.path().to_owned(), a.clone()).unwrap();
        let right = CoreServices::new(two.path().to_owned(), b.clone()).unwrap();
        let path = two.path().join("plugin-data").join(LIBRARY).join("item");
        let write = |service: &CoreServices, path: &str| {
            service
                .request(
                    LIBRARY,
                    "pluginData.write",
                    json!({"path":path,"base64":"AQ=="}),
                )
                .unwrap();
        };
        let remove = |service: &CoreServices, path: &str| {
            service
                .request(LIBRARY, "pluginData.remove", json!({"path":path}))
                .unwrap();
        };
        enroll(&left, &a, LIBRARY, Some(true));
        write(&left, "item");
        assert!(first.sync_now().await.unwrap().issues.is_none());
        assert!(second.sync_now().await.unwrap().issues.is_none());
        assert!(path.is_file());
        remove(&left, "item");
        write(&left, "item/part");
        assert!(first.sync_now().await.unwrap().issues.is_none());
        let folder = second.sync_now().await.unwrap();
        assert!(folder.issues.is_none(), "{:?}", folder.issues);
        assert_eq!(fs::read(path.join("part")).unwrap(), [1]);
        write(&right, "item/local");
        remove(&left, "item/part");
        remove(&left, "item");
        write(&left, "item");
        assert!(first.sync_now().await.unwrap().issues.is_none());
        let conflict = second.sync_now().await.unwrap();
        assert_eq!(conflict.issues.unwrap().first_code, "PLUGIN_DATA_CONFLICT");
        assert_eq!(fs::read(path.join("local")).unwrap(), [1]);
        assert!(!path.join("part").exists());
        remove(&right, "item/local");
        assert!(second.sync_now().await.unwrap().issues.is_none());
        assert_eq!(fs::read(&path).unwrap(), [1]);
        assert!(second.sync_now().await.unwrap().issues.is_none());
    });
}

#[test]
#[ignore = "Requires isolated loopback MinIO"]
fn minio_plugin_data_upgrade_changes_only_future_devices_default() {
    runtime(async {
        let ((one, a, first), (two, b, second), config) = minio_pair().await;
        let (three, c, third) = super::workspace();
        third
            .import_recovery_key(first.export_recovery_key(None).unwrap(), None)
            .unwrap();
        super::configure_minio(&third, config).await;
        let left = CoreServices::new(one.path().to_owned(), a.clone()).unwrap();
        let right = CoreServices::new(two.path().to_owned(), b.clone()).unwrap();
        let fresh = CoreServices::new(three.path().to_owned(), c.clone()).unwrap();
        enroll(&left, &a, LIBRARY, Some(true));
        left.request(
            LIBRARY,
            "pluginData.write",
            json!({"path":"one","base64":"AQ=="}),
        )
        .unwrap();
        assert!(first.sync_now().await.unwrap().issues.is_none());
        assert_eq!(second.sync_now().await.unwrap().plugin_files_downloaded, 1);
        decide(&b, LIBRARY, Decision::DownloadAll);
        enroll(&right, &b, LIBRARY, Some(true));

        // No file changed during the upgrade. Only the encrypted catalog should change.
        a.lock().unwrap().execute(
            "UPDATE core_plugins SET version='2.0.0',
             manifest=json_set(manifest,'$.version','2.0.0','$.pluginData.downloadAll',json('false')) WHERE id=?1",
            [LIBRARY],
        ).unwrap();
        let updated = first.sync_now().await.unwrap();
        assert!(updated.issues.is_none(), "{:?}", updated.issues);
        assert_eq!(updated.plugin_files_uploaded, 0);
        right
            .request(
                LIBRARY,
                "pluginData.write",
                json!({"path":"two","base64":"Ag=="}),
            )
            .unwrap();
        assert_eq!(second.sync_now().await.unwrap().plugin_files_uploaded, 1);
        assert_eq!(
            right
                .request(LIBRARY, "pluginData.status", json!({}))
                .unwrap()["downloadAll"],
            true
        );

        // A third device observes the latest preset even after the older publisher wrote a file.
        let downloaded = third.sync_now().await.unwrap();
        assert!(downloaded.issues.is_none(), "{:?}", downloaded.issues);
        assert_eq!(downloaded.plugin_files_downloaded, 0);
        assert_eq!(
            fresh
                .request(LIBRARY, "pluginData.status", json!({}))
                .unwrap()["downloadAll"],
            false
        );
        assert_eq!(
            fresh
                .request(LIBRARY, "pluginData.listRemote", json!({}))
                .unwrap()["entries"]
                .as_array()
                .unwrap()
                .len(),
            2
        );
        assert_eq!(
            fs::read_dir(three.path().join("plugin-data").join(LIBRARY))
                .unwrap()
                .count(),
            0
        );
    });
}
