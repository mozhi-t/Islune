#[cfg(any(test, unix))]
use std::fs;
#[cfg(test)]
use std::io::Read;
use std::path::Path;

use rusqlite::{Connection, OpenFlags, OptionalExtension, ffi};
use zeroize::Zeroizing;

use crate::core::{
    error::{CoreError, CoreResult},
    sync::encryption::authentication_error,
    vault::VaultKey,
};

pub(crate) const SQLITE_HEADER: &[u8; 16] = b"SQLite format 3\0";

#[cfg(test)]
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

fn raw_key(key: &VaultKey) -> Zeroizing<String> {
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
        use std::{io, os::windows::ffi::OsStrExt};
        use windows_sys::Win32::Storage::FileSystem::{
            MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH, MoveFileExW,
        };
        let temp = file.into_temp_path();
        let source: Vec<u16> = temp.as_os_str().encode_wide().chain(Some(0)).collect();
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
    }
    #[cfg(not(windows))]
    if replace {
        file.persist(path).map_err(|error| error.error)?;
    } else {
        file.persist_noclobber(path).map_err(|error| error.error)?;
    }
    sync_parent(path)
}
