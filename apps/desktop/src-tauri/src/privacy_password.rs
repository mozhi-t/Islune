use std::{
    sync::{
        Mutex, MutexGuard,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};

use hkdf::Hkdf;
use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};
use sha2::Sha256;
use subtle::ConstantTimeEq;
use tauri::{AppHandle, Emitter, Manager, State};
use zeroize::Zeroizing;

use crate::{
    core::{
        database::{Database, PRIVACY_PASSWORD_KEY},
        error::{CoreError, CoreResult},
        sync_core::encryption,
    },
    state::AppState,
    storage_maintenance::{Activity, Normal, preview_enabled},
};

const PIN_LENGTH: usize = 6;
const WARN_AFTER: u8 = 3;
const MAX_FAILURES: u8 = WARN_AFTER + 1 + 5;
const PENALTY: Duration = Duration::from_secs(30);
const PREVIEW_PENALTY: Duration = Duration::from_secs(5);
const AAD: &[u8] = b"islune/privacy-password/v1";
const MAX_IDLE_MINUTES: u16 = 1440;

#[derive(Clone, Copy, PartialEq, Eq)]
enum VerificationPurpose {
    Unlock,
    PluginInstall,
    Disable,
}

#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Protection {
    idle_minutes: Option<u16>,
    verify_plugin_install: bool,
    #[serde(default)]
    require_on_startup: bool,
}

#[derive(Clone, Deserialize, Serialize)]
struct Stored {
    ciphertext: String,
    protection: Protection,
    locked: bool,
    failures: u8,
    penalty_pending: bool,
}

struct Session {
    stored: Option<Stored>,
    last_input: Instant,
    penalty_until: Option<Instant>,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub(super) struct Status {
    enabled: bool,
    locked: bool,
    idle_minutes: Option<u16>,
    verify_plugin_install: bool,
    require_on_startup: bool,
    retry_seconds: u64,
    attempts_remaining: Option<u8>,
}

impl Session {
    fn locked(&self) -> bool {
        self.stored.as_ref().is_some_and(|stored| stored.locked)
    }

    fn status(&self, now: Instant) -> Status {
        let stored = self.stored.as_ref();
        let remaining = self
            .penalty_until
            .map_or(Duration::ZERO, |until| until.saturating_duration_since(now));
        Status {
            enabled: stored.is_some(),
            locked: self.locked(),
            idle_minutes: stored.and_then(|stored| stored.protection.idle_minutes),
            verify_plugin_install: stored
                .is_some_and(|stored| stored.protection.verify_plugin_install),
            require_on_startup: stored.is_some_and(|stored| stored.protection.require_on_startup),
            retry_seconds: remaining.as_secs() + u64::from(remaining.subsec_nanos() > 0),
            attempts_remaining: stored
                .filter(|stored| (WARN_AFTER + 1..MAX_FAILURES).contains(&stored.failures))
                .map(|stored| MAX_FAILURES - stored.failures),
        }
    }

    fn resume_penalty(&mut self, now: Instant, duration: Duration) {
        if self.penalty_until.is_none()
            && self
                .stored
                .as_ref()
                .is_some_and(|stored| stored.penalty_pending)
        {
            self.penalty_until = Some(now + duration);
        }
    }

    fn save(&mut self, database: &Database, next: Stored) -> CoreResult<()> {
        database.lock()?.execute(
            "INSERT INTO core_meta(key,value) VALUES(?1,?2) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
            params![PRIVACY_PASSWORD_KEY, serde_json::to_string(&next)?],
        )?;
        self.stored = Some(next);
        Ok(())
    }

    fn finish_penalty(&mut self, database: &Database, now: Instant) -> CoreResult<()> {
        if self.penalty_until.is_some_and(|until| until <= now) {
            let mut next = self.require_password()?.clone();
            next.failures = 0;
            next.penalty_pending = false;
            self.save(database, next)?;
            self.penalty_until = None;
        }
        Ok(())
    }

    fn require_password(&self) -> CoreResult<&Stored> {
        self.stored
            .as_ref()
            .ok_or_else(|| CoreError::new("PRIVACY_PASSWORD_NOT_SET", "请先设置隐私密码"))
    }
}

pub(super) struct PrivacyPassword {
    session: Mutex<Session>,
    locked: AtomicBool,
}

impl PrivacyPassword {
    pub(super) fn load(database: &Database) -> CoreResult<Self> {
        let encoded: Option<String> = database
            .lock()?
            .query_row(
                "SELECT value FROM core_meta WHERE key=?1",
                [PRIVACY_PASSWORD_KEY],
                |row| row.get(0),
            )
            .optional()?;
        let mut stored: Option<Stored> =
            encoded.as_deref().map(serde_json::from_str).transpose()?;
        if let Some(saved) = &mut stored {
            saved.locked |= saved.protection.require_on_startup;
        }
        let now = Instant::now();
        let locked = stored.as_ref().is_some_and(|stored| stored.locked);
        Ok(Self {
            session: Mutex::new(Session {
                stored,
                last_input: now,
                // Restart an unfinished penalty when the lock screen reads its status.
                penalty_until: None,
            }),
            locked: AtomicBool::new(locked),
        })
    }

    fn session(&self) -> CoreResult<MutexGuard<'_, Session>> {
        self.session.lock().map_err(|_| unavailable())
    }

    fn set(&self, database: &Database, pin: &str) -> CoreResult<Status> {
        if !valid_pin(pin) {
            return Err(CoreError::new(
                "INVALID_PRIVACY_PASSWORD",
                "请输入 6 位数字",
            ));
        }
        let mut session = self.session()?;
        if session.stored.is_some() {
            return Err(CoreError::new(
                "PRIVACY_PASSWORD_ALREADY_SET",
                "隐私密码已设置",
            ));
        }
        let key = password_key(database)?;
        let ciphertext = encryption::seal(&key, pin.as_bytes(), AAD)?;
        session.save(
            database,
            Stored {
                ciphertext: hex::encode(ciphertext),
                protection: Protection::default(),
                locked: false,
                failures: 0,
                penalty_pending: false,
            },
        )?;
        let now = Instant::now();
        session.last_input = now;
        Ok(session.status(now))
    }

    fn configure(&self, database: &Database, protection: Protection) -> CoreResult<Status> {
        if protection
            .idle_minutes
            .is_some_and(|minutes| !(1..=MAX_IDLE_MINUTES).contains(&minutes))
        {
            return Err(CoreError::new(
                "INVALID_IDLE_TIMEOUT",
                format!("自动锁定时间需要在 1 到 {MAX_IDLE_MINUTES} 分钟内"),
            ));
        }
        let mut session = self.session()?;
        if session.locked() {
            return Err(locked_error());
        }
        let mut next = session.require_password()?.clone();
        if next.protection.idle_minutes != protection.idle_minutes {
            session.last_input = Instant::now();
        }
        next.protection = protection;
        session.save(database, next)?;
        Ok(session.status(Instant::now()))
    }

    fn lock(&self, database: &Database, idle_only: bool) -> CoreResult<Option<Status>> {
        let mut session = self.session()?;
        let now = Instant::now();
        session.finish_penalty(database, now)?;
        let Some(stored) = session.stored.as_ref().filter(|stored| !stored.locked) else {
            return Ok(None);
        };
        if idle_only
            && !stored.protection.idle_minutes.is_some_and(|minutes| {
                now.duration_since(session.last_input)
                    >= Duration::from_secs(u64::from(minutes) * 60)
            })
        {
            return Ok(None);
        }
        let mut next = stored.clone();
        next.locked = true;
        session.save(database, next)?;
        self.locked.store(true, Ordering::Release);
        Ok(Some(session.status(now)))
    }

    fn record_input(&self) {
        if let Ok(mut session) = self.session() {
            session.last_input = Instant::now();
        }
    }

    fn verify(
        &self,
        database: &Database,
        pin: Option<&str>,
        purpose: VerificationPurpose,
    ) -> CoreResult<Verification> {
        let mut session = self.session()?;
        let now = Instant::now();
        let unlock = purpose == VerificationPurpose::Unlock;
        if unlock && !session.locked() {
            return Err(CoreError::new(
                "PRIVACY_PASSWORD_NOT_LOCKED",
                "软件当前未锁定",
            ));
        }
        if !unlock && session.locked() {
            return Err(locked_error());
        }
        if purpose == VerificationPurpose::PluginInstall
            && !session.status(now).verify_plugin_install
        {
            return Ok(Verification::new(true, session.status(now), PENALTY));
        }
        let penalty = penalty_duration(database)?;
        session.resume_penalty(now, penalty);
        session.finish_penalty(database, now)?;
        if session.penalty_until.is_some() {
            return Ok(Verification::new(false, session.status(now), penalty));
        }
        let pin = pin.ok_or_else(|| {
            CoreError::new("PRIVACY_PASSWORD_REQUIRED", "请验证隐私密码后安装插件")
        })?;
        if !valid_pin(pin) {
            return Err(CoreError::new(
                "INVALID_PRIVACY_PASSWORD",
                "请输入 6 位数字",
            ));
        }
        let mut next = session.require_password()?.clone();
        let ciphertext = hex::decode(&next.ciphertext).map_err(|_| unavailable())?;
        let key = password_key(database)?;
        let expected = Zeroizing::new(encryption::open(&key, &ciphertext, AAD)?);
        let accepted = bool::from(expected.as_slice().ct_eq(pin.as_bytes()));
        if accepted && purpose == VerificationPurpose::Disable {
            database
                .lock()?
                .execute("DELETE FROM core_meta WHERE key=?1", [PRIVACY_PASSWORD_KEY])?;
            session.stored = None;
            return Ok(Verification::new(true, session.status(now), penalty));
        }
        if accepted {
            next.failures = 0;
            if unlock {
                next.locked = false;
                session.last_input = now;
            }
        } else {
            next.failures = next.failures.saturating_add(1);
            if next.failures >= MAX_FAILURES {
                next.locked = true;
                next.penalty_pending = true;
            }
        }
        let penalty_started = next.penalty_pending;
        session.save(database, next)?;
        self.locked.store(session.locked(), Ordering::Release);
        if penalty_started {
            session.penalty_until = Some(Instant::now() + penalty);
        }
        Ok(Verification::new(
            accepted,
            session.status(Instant::now()),
            penalty,
        ))
    }
}

fn penalty_duration(database: &Database) -> CoreResult<Duration> {
    Ok(if preview_enabled(database)? {
        PREVIEW_PENALTY
    } else {
        PENALTY
    })
}

fn valid_pin(pin: &str) -> bool {
    pin.len() == PIN_LENGTH && pin.bytes().all(|byte| byte.is_ascii_digit())
}

fn password_key(database: &Database) -> CoreResult<Zeroizing<[u8; 32]>> {
    let vault = database.vault.as_ref().ok_or_else(unavailable)?;
    let uuid = uuid::Uuid::parse_str(&vault.id).map_err(|_| unavailable())?;
    let kdf = Hkdf::<Sha256>::new(Some(uuid.as_bytes()), vault.root.as_ref());
    let mut key = Zeroizing::new([0; 32]);
    kdf.expand(AAD, key.as_mut()).map_err(|_| unavailable())?;
    Ok(key)
}

fn unavailable() -> CoreError {
    CoreError::new("PRIVACY_PASSWORD_UNAVAILABLE", "无法读取隐私密码设置")
}

pub(super) fn locked_error() -> CoreError {
    CoreError::new("PRIVACY_PASSWORD_LOCKED", "软件已锁定，请输入隐私密码")
}

pub(super) fn is_locked(app: &AppHandle) -> bool {
    app.try_state::<AppState>()
        .is_some_and(|state| state.privacy_password.locked.load(Ordering::Acquire))
}

pub(super) fn allows(app: &AppHandle, command: &str) -> bool {
    !is_locked(app)
        || matches!(
            command,
            "privacy_password_status"
                | "privacy_password_unlock"
                | "application_exit"
                | "application_resolve_close"
        )
}

#[cfg(target_os = "android")]
fn notify_locked(app: &AppHandle, status: Status, _reveal: bool) -> CoreResult<()> {
    crate::android::plugins::close_invalid_windows(app);
    app.emit_to("main", "privacy-password-locked", status)
        .map_err(|_| unavailable())
}

#[cfg(not(target_os = "android"))]
fn notify_locked(app: &AppHandle, status: Status, reveal: bool) -> CoreResult<()> {
    let handle = app.clone();
    app.run_on_main_thread(move || {
        if !is_locked(&handle) {
            return;
        }
        let _ = handle.emit_to("main", "privacy-password-locked", status);
        crate::desktop_notifications::clear(&handle);
        let mut reveal = reveal;
        for (label, window) in handle.webview_windows() {
            if label == "capture"
                || label == "marketplace"
                || label == crate::desktop_notifications::WINDOW
                || label.starts_with("plugin-")
            {
                reveal |= window.is_focused().unwrap_or(false);
                let _ = window.hide();
                let _ = window.destroy();
            }
        }
        if reveal && let Some(window) = handle.get_webview_window("main") {
            let _ = window.show();
            let _ = window.set_focus();
        }
    })
    .map_err(|_| unavailable())
}

pub(super) fn start_worker(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        #[cfg(windows)]
        let mut last_tick = windows_input_tick();
        loop {
            tokio::time::sleep(Duration::from_millis(250)).await;
            let Ok(_activity) = app.state::<Normal>().activity() else {
                continue;
            };
            let state = app.state::<AppState>();
            #[cfg(windows)]
            {
                let tick = windows_input_tick();
                if tick != last_tick && foreground_is_plugin(&app) {
                    state.privacy_password.record_input();
                }
                last_tick = tick;
            }
            let result = state
                .privacy_password
                .lock(&state.database, true)
                .and_then(|status| {
                    status.map_or(Ok(()), |status| notify_locked(&app, status, false))
                });
            if let Err(error) = result {
                log::warn!("Privacy password timer: {}", error.code);
            }
        }
    });
}

#[cfg(windows)]
fn windows_input_tick() -> Option<u32> {
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO};
    let mut info = LASTINPUTINFO {
        cbSize: std::mem::size_of::<LASTINPUTINFO>() as u32,
        dwTime: 0,
    };
    (unsafe { GetLastInputInfo(&mut info) } != 0).then_some(info.dwTime)
}

#[cfg(windows)]
fn foreground_is_plugin(app: &AppHandle) -> bool {
    use windows_sys::Win32::UI::WindowsAndMessaging::GetForegroundWindow;
    let foreground = unsafe { GetForegroundWindow() };
    if foreground.is_null() {
        return false;
    }
    // Detached plugin pages have no trusted host input reporter.
    app.webview_windows().into_iter().any(|(label, window)| {
        label.starts_with("plugin-") && window.hwnd().is_ok_and(|hwnd| hwnd.0 == foreground)
    })
}

#[tauri::command]
pub(super) fn privacy_password_status(state: State<AppState>) -> CoreResult<Status> {
    let mut session = state.privacy_password.session()?;
    let now = Instant::now();
    if session.penalty_until.is_none()
        && session
            .stored
            .as_ref()
            .is_some_and(|stored| stored.penalty_pending)
    {
        session.resume_penalty(now, penalty_duration(&state.database)?);
    }
    session.finish_penalty(&state.database, now)?;
    Ok(session.status(now))
}

#[tauri::command]
pub(super) fn privacy_password_set(
    _activity: Activity,
    state: State<AppState>,
    password: String,
) -> CoreResult<Status> {
    state
        .privacy_password
        .set(&state.database, &Zeroizing::new(password))
}

#[tauri::command]
pub(super) fn privacy_password_configure(
    _activity: Activity,
    state: State<AppState>,
    protection: Protection,
) -> CoreResult<Status> {
    state
        .privacy_password
        .configure(&state.database, protection)
}

#[tauri::command]
pub(super) fn privacy_password_lock(
    _activity: Activity,
    app: AppHandle,
    state: State<AppState>,
) -> CoreResult<Status> {
    if let Some(status) = state.privacy_password.lock(&state.database, false)? {
        notify_locked(&app, status.clone(), false)?;
        return Ok(status);
    }
    privacy_password_status(state)
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Verification {
    accepted: bool,
    status: Status,
    penalty_seconds: u64,
}

impl Verification {
    fn new(accepted: bool, status: Status, penalty: Duration) -> Self {
        Self {
            accepted,
            status,
            penalty_seconds: penalty.as_secs(),
        }
    }
}

#[tauri::command]
pub(super) fn privacy_password_unlock(
    _activity: Activity,
    state: State<AppState>,
    password: String,
) -> CoreResult<Verification> {
    state.privacy_password.verify(
        &state.database,
        Some(&Zeroizing::new(password)),
        VerificationPurpose::Unlock,
    )
}

#[tauri::command]
pub(super) fn privacy_password_disable(
    _activity: Activity,
    app: AppHandle,
    state: State<AppState>,
    password: String,
) -> CoreResult<Verification> {
    let result = state.privacy_password.verify(
        &state.database,
        Some(&Zeroizing::new(password)),
        VerificationPurpose::Disable,
    )?;
    if result.status.locked {
        notify_locked(&app, result.status.clone(), false)?;
    }
    Ok(result)
}

#[tauri::command]
pub(super) fn privacy_password_activity(state: State<AppState>) {
    state.privacy_password.record_input();
}

pub(super) fn authorize_plugin_install(
    app: &AppHandle,
    state: &AppState,
    password: Option<String>,
) -> CoreResult<()> {
    let password = password.map(Zeroizing::new);
    let result = state.privacy_password.verify(
        &state.database,
        password.as_ref().map(|password| password.as_str()),
        VerificationPurpose::PluginInstall,
    )?;
    if result.accepted {
        return Ok(());
    }
    if result.status.locked {
        notify_locked(app, result.status, true)?;
        return Err(locked_error());
    }
    Err(CoreError::new(
        "PRIVACY_PASSWORD_INCORRECT",
        result.status.attempts_remaining.map_or_else(
            || "隐私密码错误，请重试。".into(),
            |remaining| {
                format!(
                    "隐私密码错误。再输错 {remaining} 次将锁定 {} 秒。",
                    result.penalty_seconds
                )
            },
        ),
    ))
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use crate::core::vault::VaultKey;

    use super::*;
    use VerificationPurpose::{Disable, PluginInstall, Unlock};

    const PASSWORD: &str = "042731";

    fn database(path: &std::path::Path) -> (Database, Arc<VaultKey>) {
        let key = Arc::new(
            VaultKey::new(uuid::Uuid::new_v4().to_string(), encryption::random_key()).unwrap(),
        );
        (Database::initialize_keyed(path, key.clone()).unwrap(), key)
    }

    #[test]
    fn plugin_and_unlock_attempts_share_a_penalty_that_restarts_from_thirty_seconds() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("workspace.db");
        let (db, key) = database(&path);
        let gate = PrivacyPassword::load(&db).unwrap();
        assert_eq!(
            gate.set(&db, "abc123").unwrap_err().code,
            "INVALID_PRIVACY_PASSWORD"
        );
        gate.set(&db, PASSWORD).unwrap();
        gate.configure(
            &db,
            Protection {
                verify_plugin_install: true,
                ..Protection::default()
            },
        )
        .unwrap();
        assert_eq!(
            gate.verify(&db, None, PluginInstall).unwrap_err().code,
            "PRIVACY_PASSWORD_REQUIRED"
        );
        assert!(
            gate.verify(&db, Some(PASSWORD), PluginInstall)
                .unwrap()
                .accepted
        );
        for count in 1..=4 {
            let result = gate.verify(&db, Some("111111"), PluginInstall).unwrap();
            assert!(!result.accepted);
            assert_eq!(result.status.attempts_remaining, (count == 4).then_some(5));
        }
        gate.lock(&db, false).unwrap();
        for _ in 4..MAX_FAILURES - 1 {
            let result = gate.verify(&db, Some("111111"), Unlock).unwrap();
            assert!(!result.accepted);
            assert_eq!(result.status.retry_seconds, 0);
        }
        let result = gate.verify(&db, Some("111111"), Unlock).unwrap();
        assert_eq!(result.status.retry_seconds, 30);
        assert!(result.status.locked);
        assert!(!gate.verify(&db, Some(PASSWORD), Unlock).unwrap().accepted);
        assert_ne!(
            gate.session()
                .unwrap()
                .require_password()
                .unwrap()
                .ciphertext,
            hex::encode(PASSWORD)
        );
        drop(gate);
        drop(db);

        let db = Database::open_keyed(&path, key.clone()).unwrap();
        let gate = PrivacyPassword::load(&db).unwrap();
        {
            let mut session = gate.session().unwrap();
            session.resume_penalty(Instant::now(), penalty_duration(&db).unwrap());
            let until = session.penalty_until.unwrap();
            assert!(session.locked());
            assert_eq!(session.status(until - PENALTY).retry_seconds, 30);
            session.finish_penalty(&db, until).unwrap();
            assert!(session.locked());
            assert_eq!(session.status(until).retry_seconds, 0);
        }
        drop(gate);
        drop(db);
        let db = Database::open_keyed(&path, key).unwrap();
        let gate = PrivacyPassword::load(&db).unwrap();
        let result = gate.verify(&db, Some(PASSWORD), Unlock).unwrap();
        assert!(result.accepted);
        assert!(!result.status.locked);
    }

    #[test]
    fn idle_lock_and_backup_restore_keep_local_protection() {
        let directory = tempfile::tempdir().unwrap();
        let (db, _) = database(&directory.path().join("workspace.db"));
        let path = directory.path().join("backup.db");
        db.create_backup(&path).unwrap();
        let gate = PrivacyPassword::load(&db).unwrap();
        gate.set(&db, PASSWORD).unwrap();
        gate.configure(
            &db,
            Protection {
                idle_minutes: Some(1),
                ..Protection::default()
            },
        )
        .unwrap();
        db.restore_from_backup(&path).unwrap();
        let gate = PrivacyPassword::load(&db).unwrap();
        assert!(gate.lock(&db, true).unwrap().is_none());
        gate.session().unwrap().last_input -= Duration::from_secs(61);
        assert!(gate.lock(&db, true).unwrap().unwrap().locked);
        assert!(gate.verify(&db, Some(PASSWORD), Unlock).unwrap().accepted);
        assert!(gate.lock(&db, true).unwrap().is_none());
    }

    #[test]
    fn custom_idle_time_and_startup_lock_persist_without_locking_the_current_session() {
        let directory = tempfile::tempdir().unwrap();
        let (db, _) = database(&directory.path().join("workspace.db"));
        let gate = PrivacyPassword::load(&db).unwrap();
        gate.set(&db, PASSWORD).unwrap();
        let legacy: Protection = serde_json::from_value(serde_json::json!({
            "idleMinutes": 60, "verifyPluginInstall": true
        }))
        .unwrap();
        assert!(!legacy.require_on_startup);
        let mut protection = Protection {
            idle_minutes: Some(90),
            require_on_startup: true,
            ..legacy
        };
        let status = gate.configure(&db, protection.clone()).unwrap();
        assert!(!status.locked);
        assert_eq!(status.idle_minutes, Some(90));
        assert_eq!(
            gate.configure(
                &db,
                Protection {
                    idle_minutes: Some(MAX_IDLE_MINUTES + 1),
                    ..protection.clone()
                }
            )
            .unwrap_err()
            .code,
            "INVALID_IDLE_TIMEOUT"
        );

        for _ in 0..2 {
            let restart = PrivacyPassword::load(&db).unwrap();
            assert!(restart.locked.load(Ordering::Acquire));
            let result = restart.verify(&db, Some(PASSWORD), Unlock).unwrap();
            assert!(result.accepted);
            assert!(!result.status.locked);
            assert_eq!(result.status.idle_minutes, Some(90));
            assert!(result.status.require_on_startup);
        }

        let restart = PrivacyPassword::load(&db).unwrap();
        restart.verify(&db, Some(PASSWORD), Unlock).unwrap();
        protection.require_on_startup = false;
        restart.configure(&db, protection).unwrap();
        let restart = PrivacyPassword::load(&db).unwrap();
        assert!(!restart.locked.load(Ordering::Acquire));
        restart.session().unwrap().last_input -= Duration::from_secs(90 * 60 + 1);
        assert!(restart.lock(&db, true).unwrap().unwrap().locked);
    }

    #[test]
    fn preview_penalty_restarts_from_five_seconds_and_disabling_requires_a_valid_password() {
        use crate::core::database::settings::{DEVELOPER_MODE, DEVELOPER_PREVIEW};
        let directory = tempfile::tempdir().unwrap();
        let (db, _) = database(&directory.path().join("workspace.db"));
        db.set_setting(DEVELOPER_MODE, serde_json::json!(true))
            .unwrap();
        db.set_setting(DEVELOPER_PREVIEW, serde_json::json!(true))
            .unwrap();
        db.set_setting(DEVELOPER_MODE, serde_json::json!(false))
            .unwrap();
        assert_eq!(penalty_duration(&db).unwrap(), PENALTY);
        db.set_setting(DEVELOPER_MODE, serde_json::json!(true))
            .unwrap();
        let gate = PrivacyPassword::load(&db).unwrap();
        gate.set(&db, PASSWORD).unwrap();
        for _ in 1..MAX_FAILURES {
            let result = gate.verify(&db, Some("111111"), Disable).unwrap();
            assert!(!result.accepted);
            assert!(result.status.enabled);
            assert!(!result.status.locked);
            assert_eq!(result.penalty_seconds, 5);
        }
        let result = gate.verify(&db, Some("111111"), Disable).unwrap();
        assert_eq!(result.status.retry_seconds, 5);
        assert!(result.status.locked);

        let gate = PrivacyPassword::load(&db).unwrap();
        {
            let mut session = gate.session().unwrap();
            let now = Instant::now();
            session.resume_penalty(now, penalty_duration(&db).unwrap());
            assert_eq!(session.status(now).retry_seconds, 5);
            let until = session.penalty_until.unwrap();
            session.finish_penalty(&db, until).unwrap();
        }
        assert!(gate.verify(&db, Some(PASSWORD), Unlock).unwrap().accepted);
        let result = gate.verify(&db, Some(PASSWORD), Disable).unwrap();
        assert!(result.accepted);
        assert!(!result.status.enabled);
        assert!(gate.lock(&db, false).unwrap().is_none());
        let reloaded = PrivacyPassword::load(&db).unwrap();
        reloaded.set(&db, "123456").unwrap();
    }
}
