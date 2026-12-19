use crate::{
    core::error::{CoreError, CoreResult},
    state::AppState,
};
use serde::Deserialize;
use serde_json::Value;
use std::fs;
use std::{
    collections::HashMap,
    sync::{Mutex, OnceLock},
};

const FONT_ASSET_PREFIX: &str = "/islune-host/fonts/";
const FONT_STYLESHEET: &str = "/islune-host/fonts/harmonyos-sans.css";

static LIMITS: OnceLock<Mutex<HashMap<String, usize>>> = OnceLock::new();
pub struct ProtocolPermit(String);
impl Drop for ProtocolPermit {
    fn drop(&mut self) {
        if let Ok(mut limits) = LIMITS.get_or_init(Default::default).lock()
            && let Some(value) = limits.get_mut(&self.0)
        {
            *value = value.saturating_sub(1);
            if *value == 0 {
                limits.remove(&self.0);
            }
        }
    }
}
pub fn reserve(label: &str) -> Option<ProtocolPermit> {
    if !label.starts_with("plugin-") {
        return None;
    }
    let mut limits = LIMITS.get_or_init(Default::default).lock().ok()?;
    if limits.values().sum::<usize>() >= 32 || limits.get(label).copied().unwrap_or(0) >= 4 {
        return None;
    }
    *limits.entry(label.into()).or_default() += 1;
    Some(ProtocolPermit(label.into()))
}
pub fn rejected() -> Response<Vec<u8>> {
    response(
        StatusCode::TOO_MANY_REQUESTS,
        "application/json",
        b"{\"code\":\"RATE_LIMITED\",\"message\":\"Plugin request limit exceeded\"}".to_vec(),
    )
}
use tauri::{
    Manager,
    http::{Request, Response, StatusCode},
};

pub fn locked() -> Response<Vec<u8>> {
    response(
        StatusCode::FORBIDDEN,
        "application/json",
        serde_json::to_vec(&crate::vault_window::locked_error()).unwrap_or_default(),
    )
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct BridgeRequest {
    token: String,
    entrypoint: String,
    #[serde(default)]
    payload: Value,
}

pub fn handle(app: &tauri::AppHandle, label: &str, request: Request<Vec<u8>>) -> Response<Vec<u8>> {
    match serve(app, label, &request) {
        Ok((mime, bytes)) => response(StatusCode::OK, mime, bytes),
        Err(error) => response(
            StatusCode::FORBIDDEN,
            "application/json",
            serde_json::to_vec(&error).unwrap_or_default(),
        ),
    }
}
fn serve(
    app: &tauri::AppHandle,
    label: &str,
    request: &Request<Vec<u8>>,
) -> CoreResult<(&'static str, Vec<u8>)> {
    if crate::privacy_password::is_locked(app) {
        return Err(crate::privacy_password::locked_error());
    }
    let state = app
        .try_state::<AppState>()
        .ok_or_else(crate::vault_window::locked_error)?;
    let id = state
        .plugin_windows
        .lock()
        .map_err(|_| CoreError::new("PLUGIN_ERROR", "窗口状态不可用"))?
        .get(label)
        .cloned()
        .ok_or_else(|| CoreError::new("PERMISSION_DENIED", "窗口没有插件权限"))?;
    let expected_native = format!("islune-plugin://{id}");
    let expected_windows = format!("http://islune-plugin.{id}");
    if let Some(origin) = request.headers().get("Origin") {
        let origin = origin.to_str().unwrap_or("");
        if origin != expected_native && origin != expected_windows {
            return Err(CoreError::new("PERMISSION_DENIED", "请求来源无效"));
        }
    }
    if request.uri().path() == "/__host" {
        if request.method() != tauri::http::Method::POST || request.body().len() > 1024 * 1024 {
            return Err(CoreError::new("INVALID_REQUEST", "桥接请求无效或过大"));
        }
        let input: BridgeRequest = serde_json::from_slice(request.body())?;
        if input.entrypoint == "notifications.send" {
            let plugin = state.plugins.bound_identity(label, &input.token)?;
            let message = serde_json::from_value(input.payload)?;
            let foreground = tauri::async_runtime::block_on(
                crate::desktop_notifications::send_from_ui(app, label, Some(plugin), message),
            )?;
            return Ok(("application/json", serde_json::to_vec(&foreground)?));
        }
        let value =
            state
                .plugins
                .invoke_bound(label, &input.token, &input.entrypoint, input.payload)?;
        return Ok(("application/json", serde_json::to_vec(&value)?));
    }
    assets(app, state.plugins.as_ref(), &id, request)
}

pub fn official_embed(app: &tauri::AppHandle, request: Request<Vec<u8>>) -> Response<Vec<u8>> {
    let result: CoreResult<_> = (|| {
        let state = app
            .try_state::<AppState>()
            .ok_or_else(crate::vault_window::locked_error)?;
        let host = request.uri().host().unwrap_or_default();
        let host = host.strip_prefix("islune-official.").unwrap_or(host);
        let id = host.strip_suffix(".localhost").unwrap_or(host);
        if !crate::core::plugin::official::IDENTITIES
            .iter()
            .any(|(known, _)| *known == id)
            || !state
                .database
                .plugin_install_record(id)?
                .is_some_and(|record| record.official && record.packaged && record.installed)
        {
            return Err(CoreError::new(
                "PERMISSION_DENIED",
                "此页面只允许已安装的官方插件",
            ));
        }
        let (mime, bytes) = assets(app, state.plugins.as_ref(), id, &request)?;
        if request.uri().path() == "/plugin-ui.css"
            && mime == "text/css"
            && let Ok(css) = std::str::from_utf8(&bytes)
        {
            // Older signed plugins bring a complete stylesheet. Scope the compatibility
            // rules to their embedded widget root so plugin pages stay untouched.
            let mut sheet = String::new();
            if !css.contains(FONT_STYLESHEET) {
                sheet.push_str(&format!("@import url('{FONT_STYLESHEET}');\n"));
            }
            sheet.push_str(css);
            sheet.push_str(include_str!(
                "../../../../packages/ui/src/recipes/official-widget-legacy.css"
            ));
            return Ok((mime, sheet.into_bytes()));
        }
        Ok((mime, bytes))
    })();
    match result {
        Ok((mime, bytes)) => response(StatusCode::OK, mime, bytes),
        Err(error) => response(
            StatusCode::FORBIDDEN,
            "application/json",
            serde_json::to_vec(&error).unwrap_or_default(),
        ),
    }
}

fn assets(
    app: &tauri::AppHandle,
    plugins: &crate::core::plugin::PluginManager,
    id: &str,
    request: &Request<Vec<u8>>,
) -> CoreResult<(&'static str, Vec<u8>)> {
    if request.method() != tauri::http::Method::GET {
        return Err(CoreError::new("PERMISSION_DENIED", "不允许此资源操作"));
    }
    if let Some(filename) = request.uri().path().strip_prefix(FONT_ASSET_PREFIX) {
        return shared_font(app, filename);
    }
    let decoded = percent_encoding::percent_decode_str(request.uri().path())
        .decode_utf8()
        .map_err(|_| CoreError::new("INVALID_PATH", "插件资源路径编码无效"))?;
    let relative = format!("ui/{}", decoded.trim_start_matches('/'));
    let path = plugins.ui_asset(id, &relative)?;
    if fs::metadata(&path)?.len() > 16 * 1024 * 1024 {
        return Err(CoreError::new("LIMIT_EXCEEDED", "插件资源文件过大"));
    }
    let mime = match path.extension().and_then(|s| s.to_str()).unwrap_or("") {
        "html" => "text/html; charset=utf-8",
        "js" | "mjs" => "text/javascript",
        "css" => "text/css",
        "json" => "application/json",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "woff2" => "font/woff2",
        "woff" => "font/woff",
        "wasm" => "application/wasm",
        "gif" => "image/gif",
        "avif" => "image/avif",
        _ => return Err(CoreError::new("PERMISSION_DENIED", "此资源类型不允许访问")),
    };
    Ok((mime, fs::read(path)?))
}

fn shared_font(_app: &tauri::AppHandle, filename: &str) -> CoreResult<(&'static str, Vec<u8>)> {
    let mime = match filename {
        "harmonyos-sans.css" => "text/css",
        name if name.starts_with("HarmonyOS_Sans_")
            && name.strip_suffix(".ttf").is_some_and(|stem| {
                stem.bytes()
                    .all(|byte| byte.is_ascii_alphabetic() || byte == b'_')
            }) =>
        {
            "font/ttf"
        }
        _ => return Err(CoreError::new("INVALID_PATH", "共享字体资源路径无效")),
    };
    let relative = format!("islune-host/fonts/{filename}");
    // `tauri dev` serves the frontend from Vite and has no embedded frontend assets.
    #[cfg(not(feature = "custom-protocol"))]
    let bytes = fs::read(
        std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../../packages/ui/public")
            .join(relative),
    )?;
    #[cfg(feature = "custom-protocol")]
    let bytes = _app
        .asset_resolver()
        .get(relative)
        .filter(|asset| match mime {
            "font/ttf" => asset.mime_type == "application/font-sfnt",
            _ => asset.mime_type == mime,
        })
        .ok_or_else(|| CoreError::new("INVALID_PATH", "共享字体资源不存在"))?
        .bytes;
    Ok((mime, bytes))
}

fn response(status: StatusCode, mime: &str, bytes: Vec<u8>) -> Response<Vec<u8>> {
    Response::builder().status(status).header("Content-Type",mime).header("Content-Security-Policy","default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; worker-src 'self' blob:; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'").header("X-Content-Type-Options","nosniff").header("Cache-Control","no-store").body(bytes).expect("Static response headers are valid")
}
