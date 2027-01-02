use super::{
    permissions::{self, REQUEST_LIMIT},
    registry::ContributionRegistry,
};
use crate::core::{
    database::Database,
    error::{CoreError, CoreResult},
};
use extism::{Function, Plugin, PluginBuilder, UserData, ValType, Wasm};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    sync::{
        Arc, Mutex, RwLock,
        atomic::{AtomicU32, Ordering},
    },
    time::{Duration, Instant},
};

pub type ServiceDispatcher = Arc<dyn Fn(&str, &str, Value) -> CoreResult<Value> + Send + Sync>;

pub struct HostBridge {
    pub database: Arc<Database>,
    pub registry: Arc<Mutex<ContributionRegistry>>,
    pub service: RwLock<Option<ServiceDispatcher>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct HostRequest {
    api_version: String,
    request_id: String,
    operation: String,
    #[serde(default)]
    payload: Value,
    // This field is only a protocol compatibility field. It is never trusted.
    #[serde(default, rename = "pluginId")]
    _untrusted_plugin_id: Option<String>,
}

impl HostBridge {
    pub fn dispatch(&self, identity: &str, request: &str) -> CoreResult<String> {
        if request.len() > REQUEST_LIMIT {
            return Err(CoreError::new("REQUEST_TOO_LARGE", "插件请求过大"));
        }
        let parsed: HostRequest = serde_json::from_str(request)?;
        if parsed.api_version != "1.x"
            || parsed.request_id.is_empty()
            || parsed.request_id.len() > 128
        {
            return Err(CoreError::new(
                "PROTOCOL_ERROR",
                "插件协议版本或请求 ID 无效",
            ));
        }
        let result =
            permissions::authorize(&self.database, identity, &parsed.operation).and_then(|()| {
                match parsed.operation.as_str() {
                    "widgets.register" | "commands.register" => self
                        .registry
                        .lock()
                        .map_err(|_| CoreError::new("PLUGIN_ERROR", "插件注册器不可用"))?
                        .validate_registration(
                            identity,
                            parsed.operation.split('.').next().unwrap_or_default(),
                            &parsed.payload,
                        ),
                    "resources.discover" => {
                        self.database
                            .dispatch(identity, "resources.discover", parsed.payload)
                    }
                    op if op.starts_with("database.") => self.database.dispatch(
                        identity,
                        op.trim_start_matches("database."),
                        parsed.payload,
                    ),
                    op if op.starts_with("storage.") || op.starts_with("settings.") => {
                        self.database.dispatch(identity, op, parsed.payload)
                    }
                    op => match self
                        .service
                        .read()
                        .map_err(|_| CoreError::new("PLUGIN_ERROR", "插件服务不可用"))?
                        .as_ref()
                    {
                        Some(handler) => handler(identity, op, parsed.payload),
                        None => Err(CoreError::new(
                            "UNSUPPORTED_OPERATION",
                            "此宿主服务尚未连接",
                        )),
                    },
                }
            });
        let response = match result {
            Ok(value) => {
                json!({"apiVersion":"1.x","requestId":parsed.request_id,"ok":true,"data":value})
            }
            Err(error) => {
                json!({"apiVersion":"1.x","requestId":parsed.request_id,"ok":false,"error":error})
            }
        };
        let output = serde_json::to_string(&response)?;
        if output.len() > REQUEST_LIMIT {
            return Err(CoreError::new(
                "RESPONSE_TOO_LARGE",
                "插件响应过大，请缩小查询范围",
            ));
        }
        Ok(output)
    }
}

// Android has no global Wasmtime cache directory. Keep compiled code in the
// app-private, disposable cache, outside plugin storage, backups and sync.
#[cfg(target_os = "android")]
static ENGINE_CACHE: std::sync::OnceLock<std::path::PathBuf> = std::sync::OnceLock::new();

#[cfg(target_os = "android")]
pub(crate) fn configure_engine_cache(root: &std::path::Path) -> std::io::Result<()> {
    let modules = root.join("wasmtime");
    std::fs::create_dir_all(&modules)?;
    let config = root.join("wasmtime.toml");
    let directory = serde_json::to_string(&modules)?;
    std::fs::write(
        &config,
        format!("[cache]\ndirectory = {directory}\nfiles-total-size-soft-limit = '192Mi'\n"),
    )?;
    let _ = ENGINE_CACHE.set(config);
    Ok(())
}

pub struct ExtismHost {
    instance: Plugin,
    host_calls: Arc<AtomicU32>,
    activated: bool,
    calls: u32,
    period: Instant,
}

impl ExtismHost {
    pub fn load(bytes: Vec<u8>, identity: String, bridge: Arc<HostBridge>) -> CoreResult<Self> {
        Self::instantiate(bytes, identity, Some(bridge))
    }

    pub(crate) fn transaction_engine(bytes: Vec<u8>, identity: String) -> CoreResult<Self> {
        Self::instantiate(bytes, identity, None)
    }

    fn instantiate(
        bytes: Vec<u8>,
        identity: String,
        bridge: Option<Arc<HostBridge>>,
    ) -> CoreResult<Self> {
        let isolated = bridge.is_none();
        let mut manifest = extism::Manifest::new([Wasm::data(bytes)])
            .disallow_all_hosts()
            .with_allowed_paths(BTreeMap::<String, std::path::PathBuf>::new().into_iter())
            .with_memory_max(2048)
            .with_timeout(Duration::from_secs(2));
        manifest.memory.max_var_bytes = Some(if isolated {
            16 * 1024 * 1024
        } else {
            1024 * 1024
        });
        manifest.memory.max_http_response_bytes = Some(0);
        let host_calls = Arc::new(AtomicU32::new(0));
        let host = Function::new(
            "islune_request",
            [ValType::I64],
            [ValType::I64],
            UserData::new((identity, bridge, host_calls.clone())),
            |plugin, input, output, user_data| {
                let data = user_data.get()?;
                let (identity, bridge, host_calls) = &*data
                    .lock()
                    .map_err(|_| extism::Error::msg("Plugin context unavailable"))?;
                if host_calls.fetch_add(1, Ordering::Relaxed)
                    >= if bridge.is_none() { 4096 } else { 128 }
                    || plugin.time_remaining().is_some_and(|time| time.is_zero())
                {
                    return Err(extism::Error::msg("Plugin host call limit exceeded"));
                }
                let handle = plugin
                    .memory_from_val(&input[0])
                    .ok_or_else(|| extism::Error::msg("Invalid request pointer"))?;
                if handle.len()
                    > if bridge.is_none() {
                        8 * 1024 * 1024
                    } else {
                        REQUEST_LIMIT
                    }
                {
                    return Err(extism::Error::msg("Plugin request too large"));
                }
                let request = plugin.memory_str(handle)?.to_string();
                let response = match bridge {
                    Some(bridge) => bridge.dispatch(identity, &request),
                    None => crate::core::database::procedures::dispatch(identity, &request),
                }
                .map_err(|e| extism::Error::msg(format!("{}: {}", e.code, e.message)))?;
                plugin.memory_set_val(&mut output[0], response)?;
                Ok(())
            },
        )
        .with_namespace("extism:host/user");
        let builder = PluginBuilder::new(manifest)
            .with_wasi(true)
            .with_fuel_limit(if isolated { 1_000_000_000 } else { 100_000_000 })
            .with_initialization_fuel_limit(300_000_000)
            .with_functions([host]);
        #[cfg(target_os = "android")]
        let builder = {
            // Optimize for launch latency. Host permissions, fuel and memory limits
            // are applied by the same Extism builder on both device classes.
            let mut config = wasmtime::Config::new();
            config.cranelift_opt_level(wasmtime::OptLevel::None);
            let builder = builder.with_wasmtime_config(config);
            match ENGINE_CACHE.get().filter(|path| path.is_file()) {
                Some(path) => builder.with_cache_config(path),
                None => builder.with_cache_disabled(),
            }
        };
        let instance = builder.build().map_err(runtime_error)?;
        Ok(Self {
            instance,
            host_calls,
            activated: false,
            calls: 0,
            period: Instant::now(),
        })
    }

    pub(crate) fn run_transaction(&mut self, name: &str, payload: &Value) -> CoreResult<Value> {
        self.host_calls.store(0, Ordering::Relaxed);
        let input = serde_json::to_vec(payload)?;
        if input.len() > 12 * 1024 * 1024 {
            return Err(CoreError::new("LIMIT_EXCEEDED", "事务输入过大"));
        }
        let output: Vec<u8> = self.instance.call(name, input).map_err(runtime_error)?;
        if output.len() > 8 * 1024 * 1024 {
            return Err(CoreError::new("LIMIT_EXCEEDED", "事务输出过大"));
        }
        let value: Value = serde_json::from_slice(&output)?;
        if value["ok"] == true {
            Ok(value["data"].clone())
        } else {
            Err(CoreError::new(
                value["code"].as_str().unwrap_or("PLUGIN_ERROR"),
                value["message"].as_str().unwrap_or("插件事务失败"),
            ))
        }
    }

    pub fn has_function(&self, name: &str) -> bool {
        self.instance.function_exists(name)
    }

    pub fn deactivate(&mut self) -> CoreResult<()> {
        if self.activated && self.has_function("deactivate") {
            self.call("deactivate", &Value::Null)?;
        }
        self.activated = false;
        Ok(())
    }

    pub fn call(&mut self, entrypoint: &str, payload: &Value) -> CoreResult<Value> {
        if !self.activated {
            self.activated = true;
            if entrypoint != "activate" && self.has_function("activate") {
                self.call("activate", &Value::Null)?;
            }
        }
        self.host_calls.store(0, Ordering::Relaxed);
        permissions::bounded_json(payload)?;
        if self.period.elapsed() > Duration::from_secs(1) {
            self.calls = 0;
            self.period = Instant::now();
        }
        self.calls += 1;
        if self.calls > 30 {
            return Err(CoreError::new(
                "RATE_LIMITED",
                "插件调用频率过高，请稍后重试",
            ));
        }
        let output: Vec<u8> = self
            .instance
            .call(entrypoint, serde_json::to_vec(payload)?)
            .map_err(runtime_error)?;
        if output.is_empty() {
            return Ok(Value::Null);
        }
        if output.len() > REQUEST_LIMIT {
            return Err(CoreError::new("RESPONSE_TOO_LARGE", "插件输出超过大小限制"));
        }
        serde_json::from_slice(&output).map_err(Into::into)
    }
}

fn runtime_error(error: extism::Error) -> CoreError {
    log::warn!("Plugin runtime failed: {error:#}");
    let text = error.to_string();
    let code = if text.contains("timeout") || text.contains("fuel") || text.contains("epoch") {
        "PLUGIN_TIMEOUT"
    } else {
        "PLUGIN_RUNTIME_ERROR"
    };
    CoreError::new(code, "插件执行失败或超过资源限制，可重试或禁用该插件")
}

#[cfg(test)]
mod tests {
    use super::*;
    fn bridge() -> (tempfile::TempDir, Arc<HostBridge>) {
        let temp = tempfile::tempdir().unwrap();
        let db = Arc::new(Database::open(&temp.path().join("test.db")).unwrap());
        (
            temp,
            Arc::new(HostBridge {
                database: db,
                registry: Arc::new(Mutex::new(ContributionRegistry::default())),
                service: RwLock::new(None),
            }),
        )
    }
    #[test]
    fn infinite_wasm_loop_is_interrupted() {
        let (_temp, bridge) = bridge();
        let bytes =
            br#"(module (func (export "spin") (result i32) (loop $loop (br $loop)) i32.const 0))"#
                .to_vec();
        let mut host = ExtismHost::load(bytes, "com.example.loop".into(), bridge).unwrap();
        let start = Instant::now();
        assert!(host.call("spin", &Value::Null).is_err());
        assert!(start.elapsed() < Duration::from_secs(5));
    }
}
