pub mod application;
pub(crate) mod cache;
pub mod capture;
pub mod data;
pub mod developer_avatar;
pub mod documents;
pub(crate) mod pairing;
pub mod plugins;
pub mod sync;

pub async fn blocking<T: Send + 'static>(
    task: impl FnOnce() -> crate::core::error::CoreResult<T> + Send + 'static,
) -> crate::core::error::CoreResult<T> {
    tauri::async_runtime::spawn_blocking(task)
        .await
        .map_err(|_| {
            crate::core::error::CoreError::new("SERVICE_UNAVAILABLE", "后台操作未能完成，请重试")
        })?
}
