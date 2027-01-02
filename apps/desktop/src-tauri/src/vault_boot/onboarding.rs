use crate::core::{
    database::{Database, now, settings},
    error::CoreResult,
};
#[cfg(not(target_os = "android"))]
use crate::desktop_preferences::CloseMode;
use serde::{Deserialize, Serialize};
use serde_json::json;

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum Theme {
    Light,
    Dark,
    System,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct FirstRun {
    theme: Theme,
    reduce_motion: bool,
    #[cfg(not(target_os = "android"))]
    close_mode: CloseMode,
    // The shared device-pairing dialog also serializes the desktop choice.
    #[cfg(target_os = "android")]
    #[serde(default, rename = "closeMode")]
    _desktop_close_mode: Option<serde::de::IgnoredAny>,
    #[cfg(target_os = "android")]
    #[serde(default)]
    high_contrast: bool,
}

impl FirstRun {
    // Only explicit creation (including pairing a new device) starts setup.
    // A missing key is an existing installation, even after a version change.
    pub(crate) fn start(&self, db: &Database, step: &str) -> CoreResult<()> {
        let mut connection = db.lock()?;
        let tx = connection.transaction()?;
        let at = now();
        for (key, value) in [
            #[cfg(target_os = "android")]
            (
                "ui.mobilePreferences",
                json!({"theme": self.theme, "reduceMotion": self.reduce_motion, "highContrast":self.high_contrast}),
            ),
            #[cfg(not(target_os = "android"))]
            (
                "ui.preferences",
                json!({"theme": self.theme, "reduceMotion": self.reduce_motion}),
            ),
            #[cfg(not(target_os = "android"))]
            ("general.preferences", json!({"closeMode": self.close_mode})),
            ("onboarding.step", json!(step)),
            ("onboarding.completed", json!(false)),
        ] {
            settings::write_app(&tx, key, &value, &at)?;
        }
        tx.commit()?;
        Ok(())
    }
}

#[cfg(all(test, not(target_os = "android")))]
#[test]
fn only_explicit_setup_marks_a_new_workspace_and_persists_choices() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("setup.db");
    let db = Database::open(&path).unwrap();
    assert!(db.get_setting("onboarding.completed").unwrap().is_null());
    let setup: FirstRun = serde_json::from_value(json!({
        "theme": "dark", "closeMode": "tray", "reduceMotion": true
    }))
    .unwrap();
    setup.start(&db, "storage").unwrap();
    drop(db);
    let db = Database::open(&path).unwrap();
    assert_eq!(db.get_setting("onboarding.completed").unwrap(), false);
    assert_eq!(db.get_setting("onboarding.step").unwrap(), "storage");
    assert_eq!(
        db.get_setting("ui.preferences").unwrap()["reduceMotion"],
        true
    );
    assert_eq!(db.get_setting("ui.preferences").unwrap()["theme"], "dark");
    assert_eq!(
        db.get_setting("general.preferences").unwrap()["closeMode"],
        "tray"
    );
    db.set_setting("onboarding.completed", true.into()).unwrap();
    drop(db);
    assert_eq!(
        Database::open(&path)
            .unwrap()
            .get_setting("onboarding.completed")
            .unwrap(),
        true
    );
}
