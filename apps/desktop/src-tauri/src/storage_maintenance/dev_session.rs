use std::{
    fs::{self, File, OpenOptions},
    io,
    path::{Path, PathBuf},
    process::Command,
};

const SUPERVISE: &str = "ISLUNE_SUPERVISE_DEV";
const SESSION: &str = "ISLUNE_DEV_SESSION_DIRECTORY";
const HANDOFF_EXIT: i32 = 77;
const OUTCOME: &str = "maintenance-outcome";

/// Cargo and Tauri must keep tracking a live process while the normal app releases
/// its WebView and database. Otherwise Tauri stops the development server on exit.
pub(crate) fn supervise_if_requested() {
    if !cfg!(debug_assertions) || !std::env::var_os(SUPERVISE).is_some_and(|value| value == "1") {
        return;
    }
    match supervise() {
        Ok(code) => std::process::exit(code),
        Err(error) => {
            super::show_startup_error(&format!("无法恢复 Islune 开发进程。{error}"));
            std::process::exit(1);
        }
    }
}

fn supervise() -> io::Result<i32> {
    let session = tempfile::tempdir()?;
    let executable = std::env::current_exe()?;
    let mut child = Command::new(executable);
    child
        .args(std::env::args_os().skip(1))
        .env_remove(SUPERVISE)
        .env(SESSION, session.path());

    loop {
        let code = child.status()?.code().unwrap_or(1);
        if code != HANDOFF_EXIT {
            return Ok(code);
        }
        if !wait_for_maintenance(session.path())? {
            return Ok(0);
        }
    }
}

fn session_directory() -> Option<PathBuf> {
    if !cfg!(debug_assertions) {
        return None;
    }
    std::env::var_os(SESSION).map(PathBuf::from)
}

pub(super) fn handoff_exit_code() -> i32 {
    if session_directory().is_some() {
        HANDOFF_EXIT
    } else {
        0
    }
}

fn lock_maintenance(directory: &Path) -> io::Result<File> {
    let lock = OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(directory.join("maintenance.lock"))?;
    lock.lock()?;
    Ok(lock)
}

fn wait_for_maintenance(directory: &Path) -> io::Result<bool> {
    let _lock = lock_maintenance(directory)?;
    let path = directory.join(OUTCOME);
    let outcome = fs::read(&path).map_err(|error| {
        if error.kind() == io::ErrorKind::NotFound {
            io::Error::other("数据维护进程提前结束。再次运行 pnpm dev 可继续未完成的操作。")
        } else {
            error
        }
    })?;
    fs::remove_file(path)?;
    match outcome.as_slice() {
        b"restart" => Ok(true),
        b"close" => Ok(false),
        _ => Err(io::Error::other("无法识别数据维护结束状态")),
    }
}

pub(super) struct Maintenance {
    directory: PathBuf,
    _lock: File,
}

impl Maintenance {
    /// Acquire the lock before acknowledging the handoff to the original app.
    pub fn begin() -> io::Result<Option<Self>> {
        session_directory().map(Self::open).transpose()
    }

    fn open(directory: PathBuf) -> io::Result<Self> {
        let lock = lock_maintenance(&directory)?;
        Ok(Self {
            directory,
            _lock: lock,
        })
    }

    pub fn finish(&self, restart: bool) -> io::Result<()> {
        fs::write(
            self.directory.join(OUTCOME),
            if restart {
                &b"restart"[..]
            } else {
                &b"close"[..]
            },
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn consumes_each_outcome_once_and_reports_an_interrupted_helper() {
        let directory = tempfile::tempdir().unwrap();
        for restart in [true, false] {
            let maintenance = Maintenance::open(directory.path().to_path_buf()).unwrap();
            maintenance.finish(restart).unwrap();
            drop(maintenance);
            assert_eq!(wait_for_maintenance(directory.path()).unwrap(), restart);
        }
        assert!(wait_for_maintenance(directory.path()).is_err());
    }
}
