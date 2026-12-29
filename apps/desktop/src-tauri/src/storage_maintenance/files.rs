use std::{
    fs::{self, File, OpenOptions},
    io::{self, Read, Write},
    path::{Path, PathBuf},
};

use rusqlite::OpenFlags;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use uuid::Uuid;

use crate::{
    core::{
        database::{cipher, workspace_database_path},
        error::{CoreError, CoreResult},
        sync::{credentials::SecretStore, write_json_atomic},
    },
    storage::metadata,
    vault_boot::Workspace,
};

const MARKER: &str = ".islune-storage-operation";

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Kind {
    Move,
    Reset,
    EncryptDatabase,
    DecryptDatabase,
}

impl Kind {
    pub(super) fn database_encrypted(self) -> Option<bool> {
        match self {
            Self::EncryptDatabase => Some(true),
            Self::DecryptDatabase => Some(false),
            Self::Move | Self::Reset => None,
        }
    }

    pub(super) fn database_conversion_step(self) -> &'static str {
        if self == Self::EncryptDatabase {
            "正在加密数据库"
        } else {
            "正在解密数据库"
        }
    }
}

pub(super) const DB_PREPARE: &str = "正在准备数据库";
pub(super) const DB_VERIFY: &str = "正在校验数据库";
pub(super) const DB_APPLY: &str = "正在应用更改";

#[derive(Clone, Copy, Deserialize, Serialize, PartialEq, Eq)]
enum Phase {
    Preparing,
    Verified,
    Committed,
}

#[derive(Clone, Deserialize, Serialize)]
pub(super) struct Job {
    pub id: Uuid,
    pub kind: Kind,
    pub source: PathBuf,
    target: PathBuf,
    phase: Phase,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    database_digest: Option<String>,
}

#[derive(Default, Deserialize, Serialize)]
pub(super) struct Record {
    pub active: Option<PathBuf>,
    pub job: Option<Job>,
}

pub(super) fn problem(message: impl Into<String>) -> CoreError {
    CoreError::new("STORAGE_MAINTENANCE", message)
}

impl Record {
    pub fn load(control: &Path) -> CoreResult<Self> {
        let path = control.join("storage.json");
        if metadata(&path)?.is_none() {
            return Ok(Self::default());
        }
        serde_json::from_reader(File::open(path)?)
            .map_err(|_| problem("无法读取数据目录记录，请保留数据文件并检查记录"))
    }

    pub fn save(&self, control: &Path) -> CoreResult<()> {
        write_json_atomic(&control.join("storage.json"), self)
    }
}

fn checked_directory(path: &Path) -> CoreResult<PathBuf> {
    let resolved = checked_ancestors(path)?;
    if resolved.parent().is_none() || resolved.to_string_lossy().starts_with("\\\\") {
        return Err(problem("请选择本地磁盘上的子目录"));
    }
    Ok(resolved)
}

fn checked_ancestors(path: &Path) -> CoreResult<PathBuf> {
    if !path.is_absolute()
        || path
            .components()
            .any(|part| matches!(part, std::path::Component::ParentDir))
    {
        return Err(problem("请选择有效的绝对目录路径"));
    }
    for ancestor in path.ancestors() {
        if !metadata(ancestor)?.is_some_and(|entry| entry.is_dir()) {
            return Err(problem("目录不可用，请检查目录及访问权限"));
        }
    }
    #[cfg(windows)]
    let resolved = dunce::canonicalize(path)?;
    #[cfg(not(windows))]
    let resolved = path.canonicalize()?;
    Ok(resolved)
}

fn contains(parent: &Path, child: &Path) -> bool {
    #[cfg(windows)]
    {
        let parent = parent.to_string_lossy().to_uppercase();
        let child = child.to_string_lossy().to_uppercase();
        Path::new(&child).starts_with(Path::new(&parent))
    }
    #[cfg(not(windows))]
    child.starts_with(parent)
}

fn overlaps(left: &Path, right: &Path) -> bool {
    contains(left, right) || contains(right, left)
}

pub(super) fn active_directory(path: &Path) -> CoreResult<PathBuf> {
    checked_directory(path)
}

pub(super) fn validate_target(source: &Path, target: &Path, control: &Path) -> CoreResult<PathBuf> {
    let source = checked_directory(source)?;
    let target = checked_directory(target)?;
    let control = checked_directory(control)?;
    if overlaps(&source, &target) || overlaps(&control, &target) {
        return Err(problem(
            "请选择与当前数据目录和程序控制目录互不包含的空文件夹",
        ));
    }
    if fs::read_dir(&target)?.next().transpose()?.is_some() {
        return Err(problem("目标文件夹必须为空"));
    }
    Ok(target)
}

impl Job {
    pub fn new(
        kind: Kind,
        source: &Path,
        target: Option<&Path>,
        control: &Path,
    ) -> CoreResult<Self> {
        let source = checked_directory(source)?;
        let control = checked_directory(control)?;
        if overlaps(&source, &control) {
            return Err(problem("数据目录和程序控制目录必须分开"));
        }
        let target = match kind {
            Kind::Move => validate_target(
                &source,
                target.ok_or_else(|| problem("请先选择目标文件夹"))?,
                &control,
            )?,
            Kind::Reset | Kind::EncryptDatabase | Kind::DecryptDatabase => source.clone(),
        };
        Ok(Self {
            id: Uuid::new_v4(),
            kind,
            source,
            target,
            phase: Phase::Preparing,
            database_digest: None,
        })
    }

    fn staging(&self) -> PathBuf {
        self.target
            .with_file_name(format!(".islune-stage-{}", self.id))
    }

    fn retired(&self) -> PathBuf {
        self.source
            .with_file_name(format!(".islune-retired-{}", self.id))
    }

    fn matches(&self, root: &Path) -> CoreResult<bool> {
        if !metadata(root)?.is_some_and(|entry| entry.is_dir()) {
            return Ok(false);
        }
        let path = root.join(MARKER);
        if !metadata(&path)?.is_some_and(|entry| entry.is_file()) {
            return Ok(false);
        }
        Ok(fs::read_to_string(path)? == self.id.to_string())
    }

    fn validate_layout(&self, control: &Path) -> CoreResult<()> {
        let source_parent = self.source.parent().ok_or_else(|| problem("源目录无效"))?;
        let target_parent = self
            .target
            .parent()
            .ok_or_else(|| problem("目标目录无效"))?;
        for parent in [source_parent, target_parent] {
            checked_ancestors(parent)?;
        }
        let control = checked_directory(control)?;
        if overlaps(&self.source, &control)
            || overlaps(&self.target, &control)
            || (self.kind == Kind::Move && overlaps(&self.source, &self.target))
            || (self.kind != Kind::Move && self.source != self.target)
        {
            return Err(problem("操作记录中的目录互相冲突"));
        }
        Ok(())
    }

    fn prepare(
        &self,
        stage: &Path,
        control: &Path,
        secrets: &dyn SecretStore,
        report: &impl Fn(&'static str, Option<u8>),
    ) -> CoreResult<()> {
        let source = checked_directory(&self.source)?;
        let entries = inventory(&source)?;
        if self.kind == Kind::Move {
            validate_target(&source, &self.target, control)?;
        }
        if self.matches(stage)? {
            fs::remove_dir_all(stage)?;
        } else if metadata(stage)?.is_some() {
            // A process can stop between creating the staging directory and writing its marker.
            fs::remove_dir(stage)?;
        }
        fs::create_dir(stage)?;
        create_marker(stage, self.id)?;
        match self.kind {
            Kind::Move => copy_tree(&source, stage, &entries, report)?,
            Kind::Reset => {
                report("正在创建空白加密数据库", Some(12));
                Workspace { root: source }.prepare_reset(stage, secrets)?;
            }
            Kind::EncryptDatabase | Kind::DecryptDatabase => unreachable!("database-only job"),
        }
        let (_, encrypted) = Workspace {
            root: stage.to_owned(),
        }
        .local_key_and_format(secrets)?;
        report(
            if encrypted {
                "正在校验加密数据库"
            } else {
                "正在校验数据库"
            },
            Some(77),
        );
        verify_database(stage, secrets)
    }

    fn publish(&self, stage: &Path, retired: &Path) -> CoreResult<()> {
        if self.matches(&self.target)? {
            return Ok(());
        }
        if !self.matches(stage)? {
            return Err(problem("已校验的临时目录不可用"));
        }
        match self.kind {
            Kind::Move => {
                if metadata(&self.target)?.is_some() {
                    fs::remove_dir(&self.target)
                        .map_err(|_| problem("目标文件夹已被占用，请选择空文件夹"))?;
                }
            }
            Kind::Reset if metadata(retired)?.is_none() => {
                rename_directory(&self.source, retired)?;
            }
            Kind::Reset => {}
            Kind::EncryptDatabase | Kind::DecryptDatabase => unreachable!("database-only job"),
        }
        rename_directory(stage, &self.target)
    }

    pub fn rollback(&self, control: &Path) -> CoreResult<bool> {
        self.validate_layout(control)?;
        let mut record = Record::load(control)?;
        let job = record
            .job
            .as_ref()
            .ok_or_else(|| problem("操作记录已不存在"))?;
        if job.id != self.id || job.phase == Phase::Committed {
            return Ok(false);
        }
        if self.kind.database_encrypted().is_some() {
            if let Some(hash) = &job.database_digest {
                let active = workspace_database_path(&self.source);
                if metadata(&self.database_stage())?.is_none()
                    || database_digest(&active, |_| {})? == *hash
                {
                    return Ok(false);
                }
            }
            self.clear_database_stage()?;
            record.job = None;
            record.save(control)?;
            return Ok(true);
        }
        let retired = self.retired();
        if self.matches(&self.target)? {
            fs::remove_dir_all(&self.target)?;
        }
        if self.kind == Kind::Reset && metadata(&retired)?.is_some() {
            rename_directory(&retired, &self.source)?;
        }
        if self.kind == Kind::Move && metadata(&self.target)?.is_none() {
            fs::create_dir(&self.target)?;
        }
        checked_directory(&self.source)?;
        let stage = self.staging();
        if self.matches(&stage)? {
            fs::remove_dir_all(stage)?;
        }
        record.job = None;
        record.save(control)?;
        Ok(true)
    }

    pub fn execute(
        mut self,
        control: &Path,
        secrets: &dyn SecretStore,
        report: impl Fn(&'static str, Option<u8>),
    ) -> CoreResult<()> {
        self.validate_layout(control)?;
        if let Some(encrypted) = self.kind.database_encrypted() {
            return self.convert_database(control, secrets, encrypted, &report);
        }
        let mut record = Record::load(control)?;
        let stage = self.staging();
        let retired = self.retired();
        if self.phase == Phase::Preparing {
            self.prepare(&stage, control, secrets, &report)?;
            self.phase = Phase::Verified;
            record.job = Some(self.clone());
            record.save(control)?;
        }
        if self.phase == Phase::Verified {
            report("正在应用数据目录", Some(80));
            self.publish(&stage, &retired)?;
            self.phase = Phase::Committed;
            record.active = Some(self.target.clone());
            record.job = Some(self.clone());
            record.save(control)?;
        }
        // On recovery, recheck the published database before removing any original files.
        verify_database(&self.target, secrets)?;
        report("正在清理旧数据", Some(85));
        if self.kind == Kind::Move && metadata(&self.source)?.is_some() {
            rename_directory(&self.source, &retired)?;
        }
        if metadata(&retired)?.is_some() {
            purge(&retired, &report)?;
        }
        if self.matches(&self.target)? {
            fs::remove_file(self.target.join(MARKER))?;
        }
        record.job = None;
        record.save(control)
    }

    fn database_stage(&self) -> PathBuf {
        workspace_database_path(&self.source)
            .with_file_name(format!(".islune-database-conversion-{}.tmp", self.id))
    }

    fn clear_database_stage(&self) -> CoreResult<()> {
        let stage = self.database_stage();
        for suffix in ["-journal", "-wal", "-shm", ""] {
            let path = database_sidecar(&stage, suffix);
            if let Some(entry) = metadata(&path)? {
                if !entry.is_file() {
                    return Err(problem("数据库暂存路径被占用"));
                }
                fs::remove_file(path)?;
            }
        }
        cipher::sync_parent(&stage)
    }

    fn convert_database(
        mut self,
        control: &Path,
        secrets: &dyn SecretStore,
        encrypted: bool,
        report: &impl Fn(&'static str, Option<u8>),
    ) -> CoreResult<()> {
        report(DB_PREPARE, Some(0));
        let workspace = Workspace {
            root: self.source.clone(),
        };
        let _workspace = workspace.lock()?;
        let active = workspace_database_path(&self.source);
        checked_ancestors(active.parent().ok_or_else(|| problem("数据库目录无效"))?)?;
        let (key, current) = workspace.local_key_and_format(secrets)?;
        let stage = self.database_stage();
        let mut record = Record::load(control)?;

        if self.phase == Phase::Preparing {
            report(DB_PREPARE, Some(30));
            if encrypted == current {
                return Err(problem("数据库加密状态已变更，请重新确认"));
            }
            self.clear_database_stage()?;
            let staged_file = OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&stage)?;
            let source =
                open_checked_local(&active, &key, current, OpenFlags::SQLITE_OPEN_READ_WRITE)?;
            report(DB_PREPARE, Some(60));
            let (busy, _, _): (i64, i64, i64) =
                source.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |row| {
                    Ok((row.get(0)?, row.get(1)?, row.get(2)?))
                })?;
            let journal: String =
                source.query_row("PRAGMA journal_mode=DELETE", [], |row| row.get(0))?;
            if busy != 0 || journal != "delete" {
                return Err(problem("数据库仍在使用，请稍后重试"));
            }
            report(DB_PREPARE, Some(100));
            let conversion = self.kind.database_conversion_step();
            report(conversion, Some(0));
            cipher::export_to(&source, &stage, encrypted.then_some(&key), |value| {
                report(conversion, Some(value))
            })?;
            source.close().map_err(|(_, error)| error)?;
            report(conversion, Some(100));
            report(DB_VERIFY, Some(0));
            verify_local(&stage, &key, encrypted)?;
            staged_file.sync_all()?;
            drop(staged_file);
            report(DB_VERIFY, Some(40));
            self.database_digest = Some(database_digest(&stage, |value| {
                report(DB_VERIFY, Some(fraction(value.into(), 100, 40, 55)))
            })?);
            self.phase = Phase::Verified;
            record.job = Some(self.clone());
            record.save(control)?;
            report(DB_VERIFY, Some(100));
        }

        report(DB_APPLY, Some(0));
        let expected = self
            .database_digest
            .as_deref()
            .ok_or_else(|| problem("缺少数据库转换校验记录"))?;
        if metadata(&stage)?.is_some() {
            if current == encrypted
                || database_digest(&stage, |value| {
                    report(DB_APPLY, Some(fraction(value.into(), 100, 0, 35)))
                })? != expected
            {
                return Err(problem("已校验的暂存数据库发生变化"));
            }
            for suffix in ["-wal", "-shm", "-journal"] {
                if metadata(&database_sidecar(&active, suffix))?.is_some() {
                    return Err(problem("数据库仍有未释放的日志文件"));
                }
            }
            cipher::replace_path(&stage, &active)?;
        }
        report(DB_APPLY, Some(45));
        if database_digest(&active, |value| {
            report(DB_APPLY, Some(fraction(value.into(), 100, 45, 30)))
        })? != expected
        {
            return Err(problem("无法验证已发布的数据库"));
        }
        verify_local(&active, &key, encrypted)?;
        report(DB_APPLY, Some(90));
        workspace.save_local_format(&key, encrypted)?;
        self.clear_database_stage()?;
        record.job = None;
        record.save(control)?;
        report(DB_APPLY, Some(100));
        Ok(())
    }
}

fn database_sidecar(path: &Path, suffix: &str) -> PathBuf {
    let mut output = path.as_os_str().to_owned();
    output.push(suffix);
    PathBuf::from(output)
}

fn database_digest(path: &Path, mut report: impl FnMut(u8)) -> CoreResult<String> {
    let info = metadata(path)?
        .filter(|entry| entry.is_file())
        .ok_or_else(|| problem("未找到待校验的数据库文件"))?;
    let mut read = 0;
    let mut reported = 0;
    let hash = digest(
        &mut File::open(path)?,
        |bytes| {
            read += bytes;
            let progress = fraction(read, info.len(), 0, 100);
            if progress > reported {
                reported = progress;
                report(progress);
            }
        },
        None,
    )?;
    Ok(hex::encode(hash))
}

fn open_checked_local(
    path: &Path,
    key: &crate::core::vault::VaultKey,
    encrypted: bool,
    flags: OpenFlags,
) -> CoreResult<rusqlite::Connection> {
    if !metadata(path)?.is_some_and(|kind| kind.is_file()) {
        return Err(problem("未找到已发布的数据库文件"));
    }
    cipher::open_local(path, flags, key, encrypted)
}

fn verify_local(
    path: &Path,
    key: &crate::core::vault::VaultKey,
    encrypted: bool,
) -> CoreResult<()> {
    let connection = open_checked_local(path, key, encrypted, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    cipher::validate_local(&connection, encrypted)
}

fn create_marker(path: &Path, id: Uuid) -> CoreResult<()> {
    let mut file = OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(path.join(MARKER))?;
    file.write_all(id.to_string().as_bytes())?;
    file.sync_all()?;
    Ok(())
}

fn rename_directory(from: &Path, to: &Path) -> CoreResult<()> {
    if metadata(to)?.is_some() {
        return Err(problem("目标位置已被占用"));
    }
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::Storage::FileSystem::{MOVEFILE_WRITE_THROUGH, MoveFileExW};
        let from: Vec<_> = from.as_os_str().encode_wide().chain(Some(0)).collect();
        let to: Vec<_> = to.as_os_str().encode_wide().chain(Some(0)).collect();
        if unsafe { MoveFileExW(from.as_ptr(), to.as_ptr(), MOVEFILE_WRITE_THROUGH) } == 0 {
            return Err(io::Error::last_os_error().into());
        }
    }
    #[cfg(not(windows))]
    {
        fs::rename(from, to)?;
        cipher::sync_parent(to)?;
    }
    Ok(())
}

fn verify_database(root: &Path, secrets: &dyn SecretStore) -> CoreResult<()> {
    let root = checked_directory(root)?;
    let workspace = Workspace { root: root.clone() };
    let (key, encrypted) = workspace.local_key_and_format(secrets)?;
    let path = workspace_database_path(&root);
    checked_directory(path.parent().ok_or_else(|| problem("数据库目录无效"))?)?;
    verify_local(&path, &key, encrypted)
}

struct Entry {
    path: PathBuf,
    bytes: Option<u64>,
}

fn inventory(root: &Path) -> CoreResult<Vec<Entry>> {
    let mut entries = Vec::new();
    let mut pending = vec![PathBuf::new()];
    while let Some(dir) = pending.pop() {
        for entry in fs::read_dir(root.join(&dir))? {
            let entry = entry?;
            let path = dir.join(entry.file_name());
            let info = metadata(&entry.path())?.ok_or_else(|| problem("扫描期间文件发生变化"))?;
            if info.is_dir() {
                pending.push(path.clone());
                entries.push(Entry { path, bytes: None });
            } else if info.is_file() {
                entries.push(Entry {
                    path,
                    bytes: Some(info.len()),
                });
            } else {
                return Err(problem("目录中含有无法安全处理的文件"));
            }
        }
    }
    Ok(entries)
}

fn fraction(done: u64, total: u64, start: u8, span: u8) -> u8 {
    start + ((u128::from(done.min(total)) * u128::from(span)) / u128::from(total.max(1))) as u8
}

fn digest(
    input: &mut File,
    mut progress: impl FnMut(u64),
    copy: Option<&mut File>,
) -> io::Result<[u8; 32]> {
    let mut hasher = Sha256::new();
    let mut buffer = vec![0; 256 * 1024];
    let mut copy = copy;
    loop {
        let read = input.read(&mut buffer)?;
        if read == 0 {
            break;
        }
        let chunk = &buffer[..read];
        if let Some(output) = copy.as_deref_mut() {
            output.write_all(chunk)?;
        }
        hasher.update(chunk);
        progress(read as u64);
    }
    Ok(hasher.finalize().into())
}

fn copy_tree(
    source: &Path,
    stage: &Path,
    entries: &[Entry],
    report: &impl Fn(&'static str, Option<u8>),
) -> CoreResult<()> {
    let total = entries
        .iter()
        .filter_map(|entry| entry.bytes)
        .fold(0u64, u64::saturating_add);
    let mut copied = 0u64;
    let mut verified = 0u64;
    let mut hashes = Vec::new();
    report("正在复制数据文件", Some(1));
    for entry in entries {
        let from = source.join(&entry.path);
        let to = stage.join(&entry.path);
        let info = metadata(&from)?.ok_or_else(|| problem("复制期间源文件发生变化"))?;
        if entry.bytes.is_none() && info.is_dir() {
            fs::create_dir(to)?;
            continue;
        }
        if !info.is_file() || entry.bytes != Some(info.len()) {
            return Err(problem("复制期间源文件发生变化"));
        }
        let mut output = OpenOptions::new().create_new(true).write(true).open(&to)?;
        let hash = digest(
            &mut File::open(from)?,
            |count| {
                copied = copied.saturating_add(count);
                report("正在复制数据文件", Some(fraction(copied, total, 1, 53)));
            },
            Some(&mut output),
        )?;
        output.sync_all()?;
        hashes.push((to, hash));
    }
    report("正在校验数据文件", Some(54));
    for (path, expected) in hashes {
        let actual = digest(
            &mut File::open(path)?,
            |count| {
                verified = verified.saturating_add(count);
                report("正在校验数据文件", Some(fraction(verified, total, 54, 22)));
            },
            None,
        )?;
        if actual != expected {
            return Err(problem("文件校验失败，已停止应用新目录"));
        }
    }
    Ok(())
}

fn purge(root: &Path, report: &impl Fn(&'static str, Option<u8>)) -> CoreResult<()> {
    checked_directory(root)?;
    let entries = inventory(root)?;
    let total = entries.len() as u64 + 1;
    for (index, entry) in entries.into_iter().rev().enumerate() {
        let path = root.join(entry.path);
        let info = metadata(&path)?.ok_or_else(|| problem("清理期间旧目录发生变化，请重试"))?;
        if entry.bytes.is_some() && info.is_file() {
            #[cfg(windows)]
            #[allow(
                clippy::permissions_set_readonly_false,
                reason = "Windows only clears the read-only file attribute"
            )]
            if info.permissions().readonly() {
                let mut permissions = info.permissions();
                permissions.set_readonly(false);
                fs::set_permissions(&path, permissions)?;
            }
            fs::remove_file(path)?;
        } else if entry.bytes.is_none() && info.is_dir() {
            fs::remove_dir(path)?;
        } else {
            return Err(problem("清理期间旧目录发生变化，请重试"));
        }
        report(
            "正在清理旧数据",
            Some(fraction(index as u64 + 1, total, 85, 14)),
        );
    }
    fs::remove_dir(root)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{core::sync::credentials::MemorySecretStore, vault_boot::Unlock};

    struct Fixture {
        _home: tempfile::TempDir,
        source: PathBuf,
        target: PathBuf,
        control: PathBuf,
        secrets: MemorySecretStore,
    }

    impl Fixture {
        fn new() -> Self {
            let home = tempfile::tempdir().unwrap();
            let source = home.path().join("source");
            let target = std::env::var_os("ISLUNE_TEST_MIGRATION_TARGET")
                .map(PathBuf::from)
                .unwrap_or_else(|| home.path().to_path_buf())
                .join(format!("target-{}", Uuid::new_v4()));
            let control = home.path().join("control");
            for directory in [&source, &target, &control] {
                fs::create_dir(directory).unwrap();
            }
            let secrets = MemorySecretStore::new();
            let workspace = Workspace {
                root: source.clone(),
            };
            let db = workspace.unlock(&secrets, Unlock::Initialize).unwrap();
            db.set_setting("example", serde_json::json!("existing data"))
                .unwrap();
            for path in [
                "attachments/one",
                "plugins/example",
                "plugin-data/org.example.library/books/cover.jpg",
                "backups/one",
                "EBWebView/Preferences",
            ] {
                let path = source.join(path);
                fs::create_dir_all(path.parent().unwrap()).unwrap();
                fs::write(path, b"preserve this file").unwrap();
            }
            Self {
                _home: home,
                source,
                target,
                control,
                secrets,
            }
        }

        fn job(&self, kind: Kind) -> Job {
            let job = Job::new(kind, &self.source, Some(&self.target), &self.control).unwrap();
            Record {
                active: None,
                job: Some(job.clone()),
            }
            .save(&self.control)
            .unwrap();
            job
        }
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            // The optional destination parent belongs to the test runner, not the fixture.
            let _ = fs::remove_dir_all(&self.target);
        }
    }

    #[test]
    fn database_conversion_preserves_vault_search_and_encrypted_snapshots() {
        let fixture = Fixture::new();
        let workspace = Workspace {
            root: fixture.source.clone(),
        };
        let path = workspace_database_path(&fixture.source);
        let before = fixture.secrets.0.lock().unwrap().clone();
        {
            let db = workspace.unlock(&fixture.secrets, Unlock::Retry).unwrap();
            db.seed_test_packages().unwrap();
            db.dispatch(
                "org.example.library",
                "insert",
                serde_json::json!({
                    "table": "documents",
                    "values": {
                        "id": "converted-note",
                        "title": "Preserved note",
                        "content": { "type": "doc", "content": [] }
                    }
                }),
            )
            .unwrap();
            let connection = db.lock().unwrap();
            connection.execute_batch(
                "PRAGMA user_version=13;
                 INSERT INTO core_search_keys(search_rowid,plugin_id,table_name,record_id)
                    VALUES(42,'org.example.library','documents','original-note');
                 INSERT INTO core_search(rowid,plugin_id,table_name,record_id,title,body)
                    VALUES(42,'org.example.library','documents','original-note','Sentinel Note','Index payload');",
            ).unwrap();
        }

        let mut observed = Vec::new();
        for kind in [Kind::DecryptDatabase, Kind::EncryptDatabase] {
            let encrypted = kind == Kind::EncryptDatabase;
            let reports = std::cell::RefCell::new(Vec::new());
            fixture
                .job(kind)
                .execute(&fixture.control, &fixture.secrets, |label, progress| {
                    reports.borrow_mut().push((label, progress.unwrap()));
                })
                .unwrap();
            let reports = reports.into_inner();
            let mut steps = Vec::new();
            for group in reports.chunk_by(|(a, _), (b, _)| a == b) {
                steps.push(group[0].0);
                assert_eq!(group[0].1, 0);
                assert_eq!(group.last().unwrap().1, 100);
                assert!(group.windows(2).all(|pair| pair[0].1 <= pair[1].1));
            }
            observed.push(steps);
            assert_eq!(cipher::is_plaintext(&path).unwrap(), !encrypted);
            let db = workspace.unlock(&fixture.secrets, Unlock::Retry).unwrap();
            assert_eq!(db.encrypted, encrypted);
            assert_eq!(db.get_setting("example").unwrap(), "existing data");
            assert_eq!(*fixture.secrets.0.lock().unwrap(), before);
            {
                let connection = db.lock().unwrap();
                let search_row: i64 = connection
                    .query_row(
                        "SELECT rowid FROM core_search WHERE core_search MATCH 'sentinel'",
                        [],
                        |row| row.get(0),
                    )
                    .unwrap();
                assert_eq!(search_row, 42);
                let title: String = connection
                    .query_row(
                        "SELECT title FROM library_documents WHERE id='converted-note'",
                        [],
                        |row| row.get(0),
                    )
                    .unwrap();
                assert_eq!(title, "Preserved note");
                let queued: i64 = connection
                    .query_row(
                        "SELECT count(*) FROM core_sync_changes WHERE plugin_id='org.example.library'
                     AND record_id='converted-note' AND synced_at IS NULL",
                        [],
                        |row| row.get(0),
                    )
                    .unwrap();
                assert_eq!(queued, 1);
                let user_version: i64 = connection
                    .query_row("PRAGMA user_version", [], |row| row.get(0))
                    .unwrap();
                assert_eq!(user_version, 13);
            }
            if !encrypted {
                let (key, _) = workspace.local_key_and_format(&fixture.secrets).unwrap();
                let wrong = crate::core::vault::VaultKey::new(
                    key.id.clone(),
                    zeroize::Zeroizing::new([9; 32]),
                )
                .unwrap();
                assert!(
                    workspace
                        .unlock(
                            &fixture.secrets,
                            Unlock::Recovery {
                                key: wrong,
                                backup: None
                            }
                        )
                        .is_err()
                );
                let snapshot = fixture.source.join("snapshot.db");
                db.create_backup(&snapshot).unwrap();
                assert!(!cipher::is_plaintext(&snapshot).unwrap());
                db.set_setting("example", serde_json::json!("newer"))
                    .unwrap();
                db.restore_from_backup(&snapshot).unwrap();
                assert!(cipher::is_plaintext(&path).unwrap());
                assert_eq!(db.get_setting("example").unwrap(), "existing data");
            }
        }
        assert_eq!(
            observed[0],
            [DB_PREPARE, "正在解密数据库", DB_VERIFY, DB_APPLY]
        );
        assert_eq!(
            observed[1],
            [DB_PREPARE, "正在加密数据库", DB_VERIFY, DB_APPLY]
        );
        assert!(Record::load(&fixture.control).unwrap().job.is_none());
    }

    #[test]
    fn database_conversion_recovers_after_replacement_and_before_binding_update() {
        let fixture = Fixture::new();
        let workspace = Workspace {
            root: fixture.source.clone(),
        };
        let path = workspace_database_path(&fixture.source);
        let (key, _) = workspace.local_key_and_format(&fixture.secrets).unwrap();
        let mut job = fixture.job(Kind::DecryptDatabase);
        let source =
            cipher::open_local(&path, OpenFlags::SQLITE_OPEN_READ_WRITE, &key, true).unwrap();
        source.execute_batch("PRAGMA journal_mode=DELETE;").unwrap();
        File::create(job.database_stage()).unwrap();
        cipher::export_to(&source, &job.database_stage(), None, |_| {}).unwrap();
        drop(source);
        job.database_digest = Some(database_digest(&job.database_stage(), |_| {}).unwrap());
        job.phase = Phase::Verified;
        Record {
            active: None,
            job: Some(job.clone()),
        }
        .save(&fixture.control)
        .unwrap();
        cipher::replace_path(&job.database_stage(), &path).unwrap();
        assert!(workspace.unlock(&fixture.secrets, Unlock::Retry).is_err());
        assert!(!job.rollback(&fixture.control).unwrap());
        job.execute(&fixture.control, &fixture.secrets, |_, _| {})
            .unwrap();
        let db = workspace.unlock(&fixture.secrets, Unlock::Retry).unwrap();
        assert!(!db.encrypted);
        assert_eq!(db.get_setting("example").unwrap(), "existing data");
    }

    #[test]
    fn database_conversion_rolls_back_a_failed_publication() {
        let fixture = Fixture::new();
        let workspace = Workspace {
            root: fixture.source.clone(),
        };
        let path = workspace_database_path(&fixture.source);
        let job = fixture.job(Kind::DecryptDatabase);
        let result = job
            .clone()
            .execute(&fixture.control, &fixture.secrets, |label, _| {
                if label == DB_APPLY {
                    fs::write(job.database_stage(), b"changed after validation").unwrap();
                }
            });
        assert!(result.is_err());
        assert!(job.rollback(&fixture.control).unwrap());
        assert!(!job.database_stage().exists());
        assert!(!cipher::is_plaintext(&path).unwrap());
        let db = workspace.unlock(&fixture.secrets, Unlock::Retry).unwrap();
        assert_eq!(db.get_setting("example").unwrap(), "existing data");
    }

    #[cfg(windows)]
    #[test]
    fn database_conversion_preserves_the_original_when_replacement_is_locked() {
        use std::os::windows::fs::OpenOptionsExt;

        let fixture = Fixture::new();
        let path = workspace_database_path(&fixture.source);
        let lock = std::cell::RefCell::new(None);
        let job = fixture.job(Kind::DecryptDatabase);
        let result = job
            .clone()
            .execute(&fixture.control, &fixture.secrets, |label, _| {
                if label == DB_APPLY {
                    let open = OpenOptions::new()
                        .read(true)
                        .share_mode(3)
                        .open(&path)
                        .unwrap();
                    *lock.borrow_mut() = Some(open);
                }
            });
        assert!(result.is_err());
        drop(lock);
        assert!(job.rollback(&fixture.control).unwrap());
        assert!(!cipher::is_plaintext(&path).unwrap());
        assert!(!job.database_stage().exists());
    }

    #[test]
    fn moving_and_resetting_a_plaintext_database_preserve_the_vault_key() {
        let fixture = Fixture::new();
        let before = fixture.secrets.0.lock().unwrap().clone();
        for kind in [Kind::DecryptDatabase, Kind::Move] {
            fixture
                .job(kind)
                .execute(&fixture.control, &fixture.secrets, |_, _| {})
                .unwrap();
        }
        let mut record = Record::load(&fixture.control).unwrap();
        let active = record.active.clone().unwrap();
        let workspace = Workspace {
            root: active.clone(),
        };
        let plain = workspace.unlock(&fixture.secrets, Unlock::Retry).unwrap();
        assert!(!plain.encrypted);
        assert_eq!(plain.get_setting("example").unwrap(), "existing data");
        drop(plain);
        let reset = Job::new(Kind::Reset, &active, None, &fixture.control).unwrap();
        record.job = Some(reset.clone());
        record.save(&fixture.control).unwrap();
        reset
            .execute(&fixture.control, &fixture.secrets, |_, _| {})
            .unwrap();
        let blank = workspace.unlock(&fixture.secrets, Unlock::Retry).unwrap();
        assert!(blank.encrypted);
        assert_eq!(*fixture.secrets.0.lock().unwrap(), before);
    }

    #[test]
    fn move_resumes_after_publishing_and_reopens_original_encrypted_data() {
        let fixture = Fixture::new();
        let mut job = fixture.job(Kind::Move);
        let stage = job.staging();
        job.prepare(&stage, &fixture.control, &fixture.secrets, &|_, _| {})
            .unwrap();
        job.phase = Phase::Verified;
        Record {
            active: None,
            job: Some(job.clone()),
        }
        .save(&fixture.control)
        .unwrap();
        job.publish(&stage, &job.retired()).unwrap();
        assert!(fixture.source.exists());
        Record::load(&fixture.control)
            .unwrap()
            .job
            .unwrap()
            .execute(&fixture.control, &fixture.secrets, |_, _| {})
            .unwrap();
        let record = Record::load(&fixture.control).unwrap();
        let active = record.active.unwrap();
        assert_eq!(active, checked_directory(&fixture.target).unwrap());
        assert!(record.job.is_none());
        assert!(!fixture.source.exists());
        for path in [
            "attachments/one",
            "plugins/example",
            "plugin-data/org.example.library/books/cover.jpg",
            "backups/one",
            "EBWebView/Preferences",
        ] {
            assert_eq!(fs::read(active.join(path)).unwrap(), b"preserve this file");
        }
        let db = Workspace { root: active }
            .unlock(&fixture.secrets, Unlock::Retry)
            .unwrap();
        assert_eq!(db.get_setting("example").unwrap(), "existing data");
    }

    #[test]
    fn reset_replaces_every_user_file_while_reusing_the_vault_binding_and_key() {
        let fixture = Fixture::new();
        let binding = fs::read(fixture.source.join("vault.json")).unwrap();
        let before = fixture.secrets.0.lock().unwrap().clone();
        let job = fixture.job(Kind::Reset);
        let retired = job.retired();
        job.execute(&fixture.control, &fixture.secrets, |_, _| {})
            .unwrap();
        assert_eq!(
            fs::read(fixture.source.join("vault.json")).unwrap(),
            binding
        );
        assert_eq!(*fixture.secrets.0.lock().unwrap(), before);
        assert!(!retired.exists());
        for path in [
            "attachments",
            "plugins",
            "plugin-data",
            "backups",
            "EBWebView",
        ] {
            assert!(!fixture.source.join(path).exists());
        }
        let db = Workspace {
            root: fixture.source.clone(),
        }
        .unlock(&fixture.secrets, Unlock::Retry)
        .unwrap();
        assert!(db.get_setting("example").unwrap().is_null());
    }

    #[test]
    fn rollback_restores_quarantined_reset_source_before_commit() {
        let fixture = Fixture::new();
        let mut job = fixture.job(Kind::Reset);
        job.prepare(
            &job.staging(),
            &fixture.control,
            &fixture.secrets,
            &|_, _| {},
        )
        .unwrap();
        job.phase = Phase::Verified;
        Record {
            active: None,
            job: Some(job.clone()),
        }
        .save(&fixture.control)
        .unwrap();
        rename_directory(&job.source, &job.retired()).unwrap();
        assert!(job.rollback(&fixture.control).unwrap());
        assert!(fixture.source.join("attachments/one").is_file());
        assert!(!job.staging().exists());
        assert!(Record::load(&fixture.control).unwrap().job.is_none());
    }

    #[test]
    fn occupied_target_preserves_source_and_foreign_target_contents() {
        let fixture = Fixture::new();
        let job = fixture.job(Kind::Move);
        fs::write(fixture.target.join("foreign"), b"foreign").unwrap();
        assert!(
            job.clone()
                .execute(&fixture.control, &fixture.secrets, |_, _| {})
                .is_err()
        );
        assert!(job.rollback(&fixture.control).unwrap());
        assert!(fixture.source.join("attachments/one").is_file());
        assert_eq!(
            fs::read(fixture.target.join("foreign")).unwrap(),
            b"foreign"
        );
        let inside = fixture.source.join("empty");
        fs::create_dir(&inside).unwrap();
        assert!(validate_target(&fixture.source, &inside, &fixture.control).is_err());
        assert!(validate_target(&fixture.source, &fixture.source, &fixture.control).is_err());
    }

    #[cfg(windows)]
    #[test]
    fn committed_cleanup_can_retry_after_a_windows_file_lock() {
        use std::os::windows::fs::OpenOptionsExt;

        let fixture = Fixture::new();
        let mut job = fixture.job(Kind::Move);
        job.prepare(
            &job.staging(),
            &fixture.control,
            &fixture.secrets,
            &|_, _| {},
        )
        .unwrap();
        job.publish(&job.staging(), &job.retired()).unwrap();
        job.phase = Phase::Committed;
        Record {
            active: Some(job.target.clone()),
            job: Some(job.clone()),
        }
        .save(&fixture.control)
        .unwrap();

        let held = OpenOptions::new()
            .read(true)
            .share_mode(0)
            .open(fixture.source.join("attachments/one"))
            .unwrap();
        assert!(
            job.clone()
                .execute(&fixture.control, &fixture.secrets, |_, _| {})
                .is_err()
        );
        assert!(!job.rollback(&fixture.control).unwrap());
        assert!(fixture.target.join("attachments/one").is_file());
        drop(held);

        job.execute(&fixture.control, &fixture.secrets, |_, _| {})
            .unwrap();
        assert!(!fixture.source.exists());
        assert!(Record::load(&fixture.control).unwrap().job.is_none());
    }
}
