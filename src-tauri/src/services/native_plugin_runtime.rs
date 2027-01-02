//! 原生 Rust 插件运行时（独立子进程沙箱，仅桌面端）。
//!
//! ## 安全边界
//! 1. 主进程校验 `permissions.effective.native` 后，才派生 `endprotocol --ep-plugin-host`
//!    子进程加载插件目录内的 cdylib（`.dll` / `.so` / `.dylib`）。
//! 2. 子进程只拿到最小环境变量与插件 DLL 路径；不继承配置服务、账户服务或 secrets。
//! 3. 子进程调用的每个宿主能力都通过 stdio JSON-RPC 回主进程，由主进程按
//!    `PluginPermissions.effective` 逐次裁决；DLL 无法直连网络/磁盘/凭据。
//! 4. Windows 上通过 Job Object 绑定父子进程生命周期（宿主退出即杀死插件进程）。
//!
//! 这不是「同进程加载 DLL」。进程内 `libloading` 无法提供任何权限隔离，因此刻意不采用。

#![cfg(desktop)]

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::Duration;

use serde::Serialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter};

use crate::commands::plugin::dispatch_allowed_command;
use crate::services::config_service::ConfigService;
use crate::services::plugin_permissions::{self, PermissionStore, PluginPermissions};
use crate::services::plugin_service::{self, PluginHttpRequest};
use crate::utils::job_object::JobGuard;

const HOST_ARG: &str = "--ep-plugin-host";
const HOST_CONFIG_ENV: &str = "ENDPROTOCOL_PLUGIN_HOST_CONFIG";
const CALL_TIMEOUT: Duration = Duration::from_secs(20);
const HOST_CALL_TIMEOUT: Duration = Duration::from_secs(35);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NativePluginStatus {
    pub running: bool,
    pub pid: Option<u32>,
    pub error: Option<String>,
}

impl Default for NativePluginStatus {
    fn default() -> Self {
        Self {
            running: false,
            pid: None,
            error: None,
        }
    }
}

struct PluginProcess {
    child: Mutex<Child>,
    stdin: Mutex<ChildStdin>,
    next_id: AtomicU64,
    pending: Mutex<HashMap<u64, mpsc::Sender<Result<Value, String>>>>,
    /// Windows Job Object 必须在子进程存活期间保持打开。
    _job: Option<JobGuard>,
}

impl PluginProcess {
    fn write_line(&self, value: &Value) -> Result<(), String> {
        let mut stdin = self
            .stdin
            .lock()
            .map_err(|_| "plugin stdin lock poisoned".to_string())?;
        serde_json::to_writer(&mut *stdin, value).map_err(|e| e.to_string())?;
        stdin.write_all(b"\n").map_err(|e| e.to_string())?;
        stdin.flush().map_err(|e| e.to_string())
    }

    fn dispatch_reply(&self, line: &str) -> bool {
        let Ok(msg) = serde_json::from_str::<Value>(line) else {
            return false;
        };
        let Some(id) = msg.get("id").and_then(Value::as_u64) else {
            return false;
        };
        let sender = self.pending.lock().ok().and_then(|mut map| map.remove(&id));
        let Some(sender) = sender else {
            return false;
        };
        let result = if let Some(error) = msg.get("error") {
            Err(error.as_str().unwrap_or("unknown native plugin error").to_string())
        } else {
            Ok(msg.get("result").cloned().unwrap_or(Value::Null))
        };
        let _ = sender.send(result);
        true
    }

    fn call(&self, method: &str, payload: Value, timeout: Duration) -> Result<Value, String> {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = mpsc::channel();
        if let Ok(mut map) = self.pending.lock() {
            map.insert(id, tx);
        }
        // 外层 method 固定为子进程协议方法 "call"，业务方法名放在 params.method。
        let request = json!({
            "id": id,
            "method": "call",
            "params": { "method": method, "payload": payload }
        });
        if let Err(err) = self.write_line(&request) {
            if let Ok(mut map) = self.pending.lock() {
                map.remove(&id);
            }
            return Err(format!("native plugin process disconnected: {err}"));
        }
        match rx.recv_timeout(timeout) {
            Ok(result) => result,
            Err(mpsc::RecvTimeoutError::Timeout) => {
                if let Ok(mut map) = self.pending.lock() {
                    map.remove(&id);
                }
                Err(format!(
                    "native plugin call '{method}' timed out after {}ms",
                    timeout.as_millis()
                ))
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                if let Ok(mut map) = self.pending.lock() {
                    map.remove(&id);
                }
                Err("native plugin process disconnected".to_string())
            }
        }
    }
}

pub struct NativePluginManager {
    app: AppHandle,
    config: Arc<Mutex<ConfigService>>,
    permissions: Arc<PermissionStore>,
    processes: Mutex<HashMap<String, Arc<PluginProcess>>>,
}

impl NativePluginManager {
    pub fn new(
        app: AppHandle,
        config: Arc<Mutex<ConfigService>>,
        permissions: Arc<PermissionStore>,
    ) -> Self {
        Self {
            app,
            config,
            permissions,
            processes: Mutex::new(HashMap::new()),
        }
    }

    pub fn status(&self, plugin_id: &str) -> NativePluginStatus {
        let map = self.processes.lock().ok();
        let Some(proc) = map.as_ref().and_then(|m| m.get(plugin_id)) else {
            return NativePluginStatus::default();
        };
        let pid = proc.child.lock().ok().and_then(|mut child| {
            match child.try_wait() {
                Ok(Some(_)) => None,
                _ => Some(child.id()),
            }
        });
        NativePluginStatus {
            running: pid.is_some(),
            pid,
            error: None,
        }
    }

    /// 启动原生插件子进程。
    pub fn start(&self, plugin_id: &str, native_rel_path: &str) -> Result<NativePluginStatus, String> {
        let declared = plugin_service::declared_permissions(plugin_id)?;
        let effective = self.permissions.effective(plugin_id, &declared);
        if !effective.native {
            return Err(format!(
                "Plugin '{plugin_id}' has not been granted the 'native' capability"
            ));
        }
        {
            let map = self.processes.lock().map_err(|_| "process map poisoned")?;
            if let Some(proc) = map.get(plugin_id) {
                if let Ok(mut child) = proc.child.lock() {
                    if child.try_wait().ok().flatten().is_none() {
                        return Ok(NativePluginStatus {
                            running: true,
                            pid: Some(child.id()),
                            error: None,
                        });
                    }
                }
            }
        }

        let (dir, manifest) = plugin_service::find_plugin_dir(plugin_id)?;
        let rel = plugin_service::resolve_native_path(&manifest)
            .ok_or_else(|| format!("Plugin '{plugin_id}' did not declare a native library"))?;
        if rel != native_rel_path {
            return Err("Native library path does not match plugin manifest".to_string());
        }
        let canonical_dir = std::fs::canonicalize(&dir).map_err(|e| e.to_string())?;
        let dll_path = std::fs::canonicalize(dir.join(rel)).map_err(|e| e.to_string())?;
        if !dll_path.starts_with(&canonical_dir) {
            return Err("Native library escapes plugin directory".to_string());
        }
        let expected_ext: &str = {
            #[cfg(windows)]
            { "dll" }
            #[cfg(target_os = "macos")]
            { "dylib" }
            #[cfg(not(any(windows, target_os = "macos")))]
            { "so" }
        };
        if !dll_path
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.eq_ignore_ascii_case(expected_ext))
            .unwrap_or(false)
        {
            return Err(format!("Native library must have '.{expected_ext}' extension"));
        }

        let exe = std::env::current_exe().map_err(|e| format!("Resolve executable: {e}"))?;
        let mut command = Command::new(exe);
        command
            .arg(HOST_ARG)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .env_clear();
        // 最小环境变量集：Windows 的 native-tls / DNS 依赖 SYSTEMROOT；
        // 把插件目录追加进 PATH 以便加载同目录依赖，但绝不清空/继承用户凭据变量。
        if let Some(path) = std::env::var_os("PATH") {
            let mut paths = vec![path];
            paths.push(canonical_dir.as_os_str().to_os_string());
            command.env("PATH", std::env::join_paths(paths).unwrap_or_default());
        }
        #[cfg(windows)]
        if let Some(system_root) = std::env::var_os("SYSTEMROOT") {
            command.env("SYSTEMROOT", system_root);
        }
        if let Some(temp) = std::env::var_os("TEMP") {
            command.env("TEMP", temp);
        }
        if let Some(tmp) = std::env::var_os("TMP") {
            command.env("TMP", tmp);
        }
        command.env(
            HOST_CONFIG_ENV,
            json!({ "pluginId": plugin_id, "dll": dll_path.to_string_lossy() }).to_string(),
        );

        let mut child = command
            .spawn()
            .map_err(|e| format!("Spawn plugin host process failed: {e}"))?;
        let job = match JobGuard::create_kill_on_close() {
            Ok(job) => match job.assign_pid(child.id()) {
                Ok(()) => Some(job),
                Err(err) => {
                    let _ = child.kill();
                    return Err(format!("Failed to apply process sandbox: {err}"));
                }
            },
            Err(err) => {
                let _ = child.kill();
                return Err(format!("Failed to create process sandbox: {err}"));
            }
        };

        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| "Child stdin unavailable".to_string())?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| "Child stdout unavailable".to_string())?;
        let pid = child.id();
        let proc = Arc::new(PluginProcess {
            child: Mutex::new(child),
            stdin: Mutex::new(stdin),
            next_id: AtomicU64::new(1),
            pending: Mutex::new(HashMap::new()),
            _job: job,
        });

        {
            let mut map = self
                .processes
                .lock()
                .map_err(|_| "process map poisoned".to_string())?;
            if let Some(old) = map.insert(plugin_id.to_string(), Arc::clone(&proc)) {
                let _ = old.write_line(&json!({ "method": "shutdown" }));
                if let Ok(mut guard) = old.child.lock() {
                    let _ = guard.kill();
                }
            }
        }
        let (startup_tx, startup_rx) = mpsc::channel::<Result<(), String>>();
        self.start_reader(
            plugin_id.to_string(),
            Arc::clone(&proc),
            stdout,
            Some(startup_tx),
        );
        // 等 DLL 完成加载初始化，避免把加载失败当成「运行中」。
        let startup_result = match startup_rx.recv_timeout(Duration::from_secs(5)) {
            Ok(result) => result,
            Err(_) => Err("Native plugin host did not become ready within 5s".to_string()),
        };
        if let Err(err) = startup_result {
            let _ = self.stop(plugin_id);
            return Err(err);
        }
        Ok(NativePluginStatus {
            running: true,
            pid: Some(pid),
            error: None,
        })
    }

    fn start_reader(
        &self,
        plugin_id: String,
        proc: Arc<PluginProcess>,
        stdout: std::process::ChildStdout,
        startup_tx: Option<mpsc::Sender<Result<(), String>>>,
    ) {
        let app = self.app.clone();
        let config = Arc::clone(&self.config);
        let permissions = Arc::clone(&self.permissions);
        std::thread::spawn(move || {
            let mut startup_tx = startup_tx;
            let mut reader = BufReader::new(stdout);
            let mut line = String::new();
            loop {
                line.clear();
                match reader.read_line(&mut line) {
                    Ok(0) | Err(_) => break,
                    Ok(_) => {}
                }
                let Ok(msg) = serde_json::from_str::<Value>(line.trim()) else {
                    continue;
                };
                if msg.get("ready").and_then(Value::as_bool) == Some(true) {
                    if let Some(tx) = startup_tx.take() {
                        let _ = tx.send(Ok(()));
                    }
                    continue;
                }
                if let Some(fatal) = msg.get("fatal").and_then(Value::as_str) {
                    crate::log_error!("[plugin:{plugin_id}:native] {fatal}");
                    if let Some(tx) = startup_tx.take() {
                        let _ = tx.send(Err(fatal.to_string()));
                    }
                    continue;
                }
                if msg.get("method").and_then(Value::as_str) == Some("host_call") {
                    let proc = Arc::clone(&proc);
                    let app = app.clone();
                    let config = Arc::clone(&config);
                    let permissions = Arc::clone(&permissions);
                    let plugin_id = plugin_id.clone();
                    let request = msg.clone();
                    tauri::async_runtime::spawn(async move {
                        let id = request.get("id").and_then(Value::as_u64).unwrap_or(0);
                        let response = match handle_host_call(
                            &app,
                            &config,
                            &permissions,
                            &plugin_id,
                            &request,
                        )
                        .await
                        {
                            Ok(result) => json!({ "id": id, "result": result }),
                            Err(error) => json!({ "id": id, "error": error }),
                        };
                        let _ = proc.write_line(&response);
                    });
                    continue;
                }
                if proc.dispatch_reply(&line) {
                    continue;
                }
            }
            if let Some(tx) = startup_tx.take() {
                let _ = tx.send(Err("Native plugin host exited during startup".to_string()));
            }
        });
    }

    pub fn call(
        &self,
        plugin_id: &str,
        method: &str,
        payload: Value,
        timeout: Option<Duration>,
    ) -> Result<Value, String> {
        let proc = self
            .processes
            .lock()
            .map_err(|_| "process map poisoned")?
            .get(plugin_id)
            .cloned()
            .ok_or_else(|| format!("Native plugin '{plugin_id}' is not running"))?;
        let timeout = timeout
            .unwrap_or(CALL_TIMEOUT)
            .clamp(Duration::from_secs(1), Duration::from_secs(600));
        let result = proc.call(method, payload, timeout);
        if let Err(err) = &result {
            // 仅子进程断开/退出时清理进程；普通业务错误或单次超时保留子进程继续运行。
            if err.starts_with("native plugin process disconnected")
                || err.contains("unknown child method")
                || !self.status(plugin_id).running
            {
                let _ = self.stop(plugin_id);
            }
        }
        result
    }

    pub fn stop(&self, plugin_id: &str) -> Result<(), String> {
        let proc = {
            let mut map = self
                .processes
                .lock()
                .map_err(|_| "process map poisoned".to_string())?;
            map.remove(plugin_id)
        };
        let Some(proc) = proc else {
            return Ok(());
        };
        let _ = proc.write_line(&json!({ "method": "shutdown" }));
        if let Ok(mut child) = proc.child.lock() {
            let _ = child.kill();
            let _ = child.wait();
        }
        Ok(())
    }

    pub fn stop_all(&self) {
        let ids: Vec<String> = self
            .processes
            .lock()
            .map(|map| map.keys().cloned().collect())
            .unwrap_or_default();
        for id in ids {
            let _ = self.stop(&id);
        }
    }
}

/// 子进程申请的宿主能力：全部在此由主进程按有效权限裁决。
async fn handle_host_call(
    app: &AppHandle,
    config: &Arc<Mutex<ConfigService>>,
    permissions: &PermissionStore,
    plugin_id: &str,
    request: &Value,
) -> Result<Value, String> {
    let method = request
        .get("params")
        .and_then(|p| p.get("method"))
        .or_else(|| request.get("method"))
        .and_then(Value::as_str)
        .unwrap_or("");
    let params = request
        .get("params")
        .and_then(|p| p.get("params"))
        .cloned()
        .unwrap_or_else(|| request.get("params").cloned().unwrap_or(json!({})));

    let declared = plugin_service::declared_permissions(plugin_id)?;
    let effective = permissions.effective(plugin_id, &declared);
    if !effective.native {
        return Err("native capability has been revoked".to_string());
    }

    match method {
        "http_request" => {
            plugin_permissions::url_allowed(&effective, params.get("url").and_then(Value::as_str).unwrap_or(""))?;
            let req: PluginHttpRequest = serde_json::from_value(params)
                .map_err(|e| format!("invalid http_request params: {e}"))?;
            let response = plugin_service::plugin_http_request(plugin_id, req, &effective).await?;
            serde_json::to_value(response).map_err(|e| e.to_string())
        }
        "proxy_config" => {
            // 供原生下载器在子进程内复用应用代理（env_clear 后子进程读不到主进程环境变量）。
            // 仅在原生权限 + 声明了 network 白名单时开放。
            if effective.network.is_empty() {
                return Err("network permission is required for proxy_config".to_string());
            }
            let cfg = crate::utils::http_client::global_proxy_config().unwrap_or(Value::Null);
            Ok(json!({
                "enabled": cfg.get("enabled").and_then(Value::as_bool).unwrap_or(false),
                "host": cfg.get("host").cloned().unwrap_or(Value::Null),
                "port": cfg.get("port").cloned().unwrap_or(Value::Null),
                "type": cfg.get("type").cloned().unwrap_or(Value::String("http".to_string())),
                "remoteDns": cfg.get("remoteDns").and_then(Value::as_bool).unwrap_or(false),
                "username": cfg.get("username").cloned().unwrap_or(Value::Null),
                "password": cfg.get("password").cloned().unwrap_or(Value::Null),
                "exclude": cfg.get("exclude").and_then(Value::as_str).unwrap_or(""),
            }))
        }
        "config_get" => {
            if !effective.config {
                return Err("config capability is not granted".to_string());
            }
            let key = params
                .get("key")
                .and_then(Value::as_str)
                .ok_or("config_get requires 'key'")?;
            let key = plugin_permissions::scoped_config_key(plugin_id, key)?;
            let guard = config.lock().map_err(|_| "config lock poisoned")?;
            Ok(guard.get::<Value>(&key).unwrap_or(Value::Null))
        }
        "config_set" => {
            if !effective.config {
                return Err("config capability is not granted".to_string());
            }
            let key = params
                .get("key")
                .and_then(Value::as_str)
                .ok_or("config_set requires 'key'")?;
            let key = plugin_permissions::scoped_config_key(plugin_id, key)?;
            let value = params.get("value").cloned().unwrap_or(Value::Null);
            let mut guard = config.lock().map_err(|_| "config lock poisoned")?;
            guard.set(key, value).map_err(|e| e.to_string())?;
            Ok(Value::Null)
        }
        "log" => {
            let level = params.get("level").and_then(Value::as_u64).unwrap_or(1);
            let message = params
                .get("message")
                .and_then(Value::as_str)
                .unwrap_or("");
            match level {
                0 => crate::log_debug!("[plugin:{plugin_id}:native] {message}"),
                2 => crate::log_warn!("[plugin:{plugin_id}:native] {message}"),
                3 => crate::log_error!("[plugin:{plugin_id}:native] {message}"),
                _ => crate::log_info!("[plugin:{plugin_id}:native] {message}"),
            }
            Ok(Value::Null)
        }
        "emit" => {
            let event = params
                .get("event")
                .and_then(Value::as_str)
                .ok_or("emit requires 'event'")?;
            let allowed_prefix = format!("plugin:{plugin_id}:");
            if !event.starts_with(&allowed_prefix) {
                return Err(format!(
                    "Native plugin may only emit events under '{allowed_prefix}*'"
                ));
            }
            let payload = params.get("payload").cloned().unwrap_or(Value::Null);
            app.emit(event, payload).map_err(|e| e.to_string())?;
            Ok(Value::Null)
        }
        "invoke" => {
            let command = params
                .get("command")
                .and_then(Value::as_str)
                .ok_or("invoke requires 'command'")?;
            let args = params.get("args").cloned();
            let p: &PluginPermissions = &effective;
            dispatch_allowed_command(app, plugin_id, p, command, args).await
        }
        _ => Err(format!("Unsupported native host call '{method}'")),
    }
}
