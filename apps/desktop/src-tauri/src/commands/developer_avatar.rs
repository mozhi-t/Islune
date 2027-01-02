use crate::{core::error::CoreResult, state::AppState};
use base64::{Engine, engine::general_purpose::STANDARD};
use std::{
    fs,
    io::{self, Read, Write},
    path::{Path, PathBuf},
    time::Duration,
};
use tauri::State;

const GITHUB_AVATAR: &str = "https://github.com/mozhi-t.png?size=96";
const CACHE_FILE: &str = "developer-avatar.img";
const MAX_AVATAR_BYTES: usize = 1024 * 1024;

#[tauri::command]
pub async fn developer_avatar(
    _activity: crate::storage_maintenance::Activity,
    state: State<'_, AppState>,
    refresh: bool,
) -> CoreResult<Option<String>> {
    Ok(load_avatar(state.data_dir.clone(), refresh, download_avatar()).await)
}

async fn load_avatar(
    data_dir: PathBuf,
    refresh: bool,
    download: impl Future<Output = Option<Vec<u8>>>,
) -> Option<String> {
    let cache_dir = data_dir.clone();
    let cached = super::blocking(move || read_avatar(&cache_dir))
        .await
        .unwrap_or_else(|error| {
            log::debug!("Could not read developer avatar cache: {error}");
            None
        });

    if refresh
        && let Some(avatar) = download.await
        && let Some(src) = avatar_src(&avatar)
    {
        if cached.as_ref() != Some(&avatar)
            && let Err(error) = super::blocking(move || save_avatar(&data_dir, &avatar)).await
        {
            log::debug!("Could not write developer avatar cache: {error}");
        }
        return Some(src);
    }

    cached.as_deref().and_then(avatar_src)
}

async fn download_avatar() -> Option<Vec<u8>> {
    #[cfg(target_os = "android")]
    let builder = crate::android::network::client().ok()?;
    #[cfg(not(target_os = "android"))]
    let builder = reqwest::Client::builder();
    let client = builder
        .timeout(Duration::from_secs(6))
        .https_only(true)
        .redirect(reqwest::redirect::Policy::custom(|attempt| {
            if attempt.previous().len() == 1
                && attempt.url().scheme() == "https"
                && attempt.url().host_str() == Some("avatars.githubusercontent.com")
            {
                attempt.follow()
            } else {
                attempt.stop()
            }
        }))
        .build()
        .ok()?;
    let mut response = client.get(GITHUB_AVATAR).send().await.ok()?;
    if !response.status().is_success()
        || response
            .content_length()
            .is_some_and(|len| len > MAX_AVATAR_BYTES as u64)
    {
        return None;
    }

    let mut avatar = Vec::new();
    while let Some(chunk) = response.chunk().await.ok()? {
        if chunk.len() > MAX_AVATAR_BYTES - avatar.len() {
            return None;
        }
        avatar.extend_from_slice(&chunk);
    }
    Some(avatar)
}

fn read_avatar(data_dir: &Path) -> CoreResult<Option<Vec<u8>>> {
    let Some(cache) = super::cache::directory(data_dir)? else {
        return Ok(None);
    };
    let path = cache.join(CACHE_FILE);
    let metadata = match fs::symlink_metadata(&path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error.into()),
    };
    if !metadata.is_file() || metadata.len() > MAX_AVATAR_BYTES as u64 {
        return Ok(None);
    }

    let mut avatar = Vec::new();
    fs::File::open(path)?
        .take(MAX_AVATAR_BYTES as u64 + 1)
        .read_to_end(&mut avatar)?;
    Ok((avatar.len() <= MAX_AVATAR_BYTES).then_some(avatar))
}

fn save_avatar(data_dir: &Path, avatar: &[u8]) -> CoreResult<()> {
    fs::create_dir_all(data_dir.join("cache"))?;
    let cache = super::cache::directory(data_dir)?.ok_or_else(|| {
        io::Error::new(io::ErrorKind::NotFound, "Avatar cache directory is missing")
    })?;
    let mut temporary = tempfile::NamedTempFile::new_in(&cache)?;
    temporary.write_all(avatar)?;
    temporary.as_file().sync_all()?;
    crate::core::database::cipher::replace(temporary, &cache.join(CACHE_FILE))
}

fn avatar_src(avatar: &[u8]) -> Option<String> {
    let mime_type = match avatar {
        [0xff, 0xd8, 0xff, ..] => "image/jpeg",
        [0x89, b'P', b'N', b'G', 13, 10, 26, 10, ..] => "image/png",
        [b'G', b'I', b'F', b'8', b'7' | b'9', b'a', ..] => "image/gif",
        [
            b'R',
            b'I',
            b'F',
            b'F',
            _,
            _,
            _,
            _,
            b'W',
            b'E',
            b'B',
            b'P',
            ..,
        ] => "image/webp",
        _ => return None,
    };
    Some(format!(
        "data:{mime_type};base64,{}",
        STANDARD.encode(avatar)
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::future::ready;

    #[test]
    fn refresh_replaces_the_cached_avatar_and_offline_keeps_it() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().to_path_buf();
        let previous = vec![0xff, 0xd8, 0xff, 0x01];
        let updated = vec![0xff, 0xd8, 0xff, 0x02];
        tauri::async_runtime::block_on(async {
            let first = load_avatar(path.clone(), true, ready(Some(previous.clone()))).await;
            assert_eq!(first, avatar_src(&previous));
            let cached = load_avatar(path.clone(), false, async {
                panic!("cached read made a request")
            })
            .await;
            assert_eq!(cached, first);

            let fresh = load_avatar(path.clone(), true, ready(Some(updated.clone()))).await;
            assert_eq!(fresh, avatar_src(&updated));
            assert_ne!(fresh, first);
            assert_eq!(load_avatar(path.clone(), true, ready(None)).await, fresh);
            assert_eq!(
                load_avatar(
                    path.clone(),
                    true,
                    ready(Some(b"invalid response".to_vec()))
                )
                .await,
                fresh
            );
            assert_eq!(read_avatar(&path).unwrap(), Some(updated));
            super::super::cache::clear(&path).unwrap();
            assert_eq!(load_avatar(path, false, ready(None)).await, None);
        });
    }
}
