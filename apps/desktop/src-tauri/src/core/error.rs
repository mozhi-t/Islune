use serde::Serialize;

#[derive(Debug, Clone, Serialize, thiserror::Error)]
#[error("{message}")]
pub struct CoreError {
    pub code: String,
    pub message: String,
}

impl CoreError {
    pub fn new(code: &str, message: impl Into<String>) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
        }
    }
}

impl From<rusqlite::Error> for CoreError {
    fn from(error: rusqlite::Error) -> Self {
        log::error!("SQLite operation failed: {error}");
        if error.sqlite_error_code() == Some(rusqlite::ErrorCode::ConstraintViolation) {
            return Self::new(
                "DATABASE_CONSTRAINT",
                "数据不满足字段或唯一索引约束，已取消写入",
            );
        }
        if error.sqlite_error_code() == Some(rusqlite::ErrorCode::DiskFull) {
            return Self::new(
                "DATABASE_FULL",
                "磁盘空间不足，数据库更改未完成。请释放空间后重试",
            );
        }
        Self::new("DATABASE_ERROR", "数据库操作失败，请重试并检查日志")
    }
}

impl From<std::io::Error> for CoreError {
    fn from(error: std::io::Error) -> Self {
        log::error!("Storage operation failed: {error}");
        Self::new("STORAGE_ERROR", "文件操作失败，请检查文件和访问权限")
    }
}

impl From<serde_json::Error> for CoreError {
    fn from(_: serde_json::Error) -> Self {
        Self::new("INVALID_DATA", "数据格式不正确")
    }
}

pub type CoreResult<T> = Result<T, CoreError>;
