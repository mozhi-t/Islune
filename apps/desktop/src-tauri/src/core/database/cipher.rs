use std::path::Path;
use std::{fs, io::Read};

use rusqlite::{Connection, OpenFlags, OptionalExtension, ffi, params};
use zeroize::Zeroizing;

use crate::core::{
    error::{CoreError, CoreResult},
    sync::encryption::authentication_error,
    vault::VaultKey,
};

pub(crate) const SQLITE_HEADER: &[u8; 16] = b"SQLite format 3\0";

pub(crate) fn is_plaintext(path: &Path) -> CoreResult<bool> {
    let mut header = [0; 16];
    fs::File::open(path)?.read_exact(&mut header)?;
    Ok(&header == SQLITE_HEADER)
}

pub(crate) fn open_keyed(path: &Path, flags: OpenFlags, key: &VaultKey) -> CoreResult<Connection> {
    let connection = Connection::open_with_flags(path, flags | OpenFlags::SQLITE_OPEN_NO_MUTEX)?;
    apply_key(&connection, key)?;
    Ok(connection)
}

pub(crate) fn open_local(
    path: &Path,
    flags: OpenFlags,
    key: &VaultKey,
    encrypted: bool,
) -> CoreResult<Connection> {
    if is_plaintext(path)? == encrypted {
        return Err(authentication_error());
    }
    let connection = if encrypted {
        open_keyed(path, flags, key)?
    } else {
        let connection =
            Connection::open_with_flags(path, flags | OpenFlags::SQLITE_OPEN_NO_MUTEX)?;
        connection.execute_batch("PRAGMA trusted_schema=OFF; PRAGMA temp_store=MEMORY;")?;
        connection
    };
    check_vault(&connection, key)?;
    Ok(connection)
}

// Copy across codec formats without copying SQLCipher's page layout into a plain SQLite file.
pub(crate) fn export_to(
    source: &Connection,
    destination: &Path,
    key: Option<&VaultKey>,
    mut report: impl FnMut(u8),
) -> CoreResult<()> {
    let path = destination
        .to_str()
        .ok_or_else(|| CoreError::new("INVALID_PATH", "无法识别数据库临时路径"))?;
    let encoded = key.map(raw_key);
    let secret = encoded.as_deref().map_or("", String::as_str);
    source
        .execute(
            "ATTACH DATABASE ?1 AS islune_export KEY ?2",
            params![path, secret],
        )
        .map_err(|_| {
            CoreError::new(
                "DATABASE_EXPORT_FAILED",
                "无法打开转换数据库，请检查磁盘空间和权限",
            )
        })?;
    let result = (|| -> CoreResult<()> {
        source.execute_batch(
            "PRAGMA islune_export.journal_mode=DELETE; PRAGMA islune_export.synchronous=FULL;",
        )?;
        let auto_vacuum: i64 =
            source.pragma_query_value(Some("main".into()), "auto_vacuum", |row| row.get(0))?;
        let user_version: i64 =
            source.pragma_query_value(Some("main".into()), "user_version", |row| row.get(0))?;
        let application_id: i64 =
            source.pragma_query_value(Some("main".into()), "application_id", |row| row.get(0))?;
        let target = Some("islune_export".into());
        source.pragma_update(target.clone(), "auto_vacuum", auto_vacuum)?;
        report(10);
        source.query_row("SELECT sqlcipher_export('islune_export')", [], |_| Ok(()))?;
        report(90);
        source.pragma_update(target.clone(), "user_version", user_version)?;
        source.pragma_update(target, "application_id", application_id)?;
        Ok(())
    })();
    let detached = source.execute_batch("DETACH DATABASE islune_export;");
    result?;
    detached?;
    Ok(())
}

pub(crate) fn validate_local(connection: &Connection, encrypted: bool) -> CoreResult<()> {
    if encrypted {
        validate_encrypted(connection)
    } else {
        validate(connection)
    }
}

pub(crate) fn apply_key(connection: &Connection, key: &VaultKey) -> CoreResult<()> {
    let encoded = raw_key(key);
    // sqlite3_key copies the key into the codec before the first page access.
    let result = unsafe {
        ffi::sqlite3_key(
            connection.handle(),
            encoded.as_ptr().cast(),
            encoded.len() as i32,
        )
    };
    if result != ffi::SQLITE_OK {
        return Err(authentication_error());
    }
    connection.execute_batch("PRAGMA temp_store=MEMORY; PRAGMA trusted_schema=OFF;")?;
    let version: String = connection
        .query_row("PRAGMA cipher_version", [], |row| row.get(0))
        .map_err(|_| CoreError::new("SQLCIPHER_UNAVAILABLE", "此版本缺少 SQLCipher 支持"))?;
    if !version.starts_with("4.") {
        return Err(CoreError::new(
            "SQLCIPHER_UNAVAILABLE",
            "此版本需要 SQLCipher 4",
        ));
    }
    connection
        .query_row("SELECT count(*) FROM sqlite_schema", [], |row| {
            row.get::<_, i64>(0)
        })
        .map_err(|_| authentication_error())?;
    Ok(())
}

pub(crate) fn check_vault(connection: &Connection, key: &VaultKey) -> CoreResult<()> {
    let id: Option<String> = connection
        .query_row(
            "SELECT value FROM core_meta WHERE key='sync_vault_id'",
            [],
            |row| row.get(0),
        )
        .optional()
        .map_err(|_| authentication_error())?;
    if id.as_deref() != Some(&key.id) {
        return Err(authentication_error());
    }
    Ok(())
}

pub(super) fn raw_key(key: &VaultKey) -> Zeroizing<String> {
    let hex = Zeroizing::new(hex::encode(key.database.as_ref()));
    Zeroizing::new(format!("x'{}'", &*hex))
}

pub(crate) fn validate(connection: &Connection) -> CoreResult<()> {
    let mut statement = connection.prepare("PRAGMA integrity_check")?;
    let mut rows = statement.query([])?;
    if rows
        .next()?
        .map(|row| row.get::<_, String>(0))
        .transpose()?
        .as_deref()
        != Some("ok")
        || rows.next()?.is_some()
    {
        return Err(CoreError::new("DATABASE_CORRUPT", "数据库未通过完整性检查"));
    }
    Ok(())
}

pub(crate) fn validate_encrypted(connection: &Connection) -> CoreResult<()> {
    validate_page_authentication(connection)?;
    validate(connection)
}

pub(crate) fn validate_page_authentication(connection: &Connection) -> CoreResult<()> {
    if connection
        .prepare("PRAGMA cipher_integrity_check")?
        .query([])?
        .next()?
        .is_some()
    {
        return Err(authentication_error());
    }
    Ok(())
}

pub(crate) fn sync_parent(path: &Path) -> CoreResult<()> {
    #[cfg(unix)]
    if let Some(parent) = path.parent() {
        fs::File::open(parent)?.sync_all()?;
    }
    #[cfg(windows)]
    let _ = path;
    Ok(())
}

pub(crate) fn replace(file: tempfile::NamedTempFile, path: &Path) -> CoreResult<()> {
    publish(file, path, true)
}

pub(crate) fn publish(file: tempfile::NamedTempFile, path: &Path, replace: bool) -> CoreResult<()> {
    #[cfg(windows)]
    {
        let temp = file.into_temp_path();
        move_file(&temp, path, replace)?;
    }
    #[cfg(not(windows))]
    if replace {
        file.persist(path).map_err(|error| error.error)?;
    } else {
        file.persist_noclobber(path).map_err(|error| error.error)?;
    }
    sync_parent(path)
}

#[cfg(not(target_os = "android"))]
pub(crate) fn replace_path(source: &Path, destination: &Path) -> CoreResult<()> {
    #[cfg(windows)]
    move_file(source, destination, true)?;
    #[cfg(not(windows))]
    fs::rename(source, destination)?;
    sync_parent(destination)
}

#[cfg(windows)]
fn move_file(source: &Path, path: &Path, replace: bool) -> CoreResult<()> {
    use std::{io, os::windows::ffi::OsStrExt};
    use windows_sys::Win32::Storage::FileSystem::{
        MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH, MoveFileExW,
    };
    let source: Vec<u16> = source.as_os_str().encode_wide().chain(Some(0)).collect();
    let target: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
    // Both paths are on the same filesystem and the staged database is closed and synced.
    let flags = MOVEFILE_WRITE_THROUGH
        | if replace {
            MOVEFILE_REPLACE_EXISTING
        } else {
            0
        };
    if unsafe { MoveFileExW(source.as_ptr(), target.as_ptr(), flags) } == 0 {
        return Err(io::Error::last_os_error().into());
    }
    Ok(())
}
