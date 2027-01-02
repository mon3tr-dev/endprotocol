//! 原生插件宿主子进程（`--ep-plugin-host`）。
//!
//! 只有这个独立进程会 `LoadLibrary`/`dlopen` 第三方 cdylib。子进程**不持有**
//! 账户凭据、配置写权限或网络策略；所有宿主能力都通过 stdio 上的 JSON-RPC
//! 回主进程申请，由主进程按 `PluginPermissions.effective` 裁决。
//!
//! DLL 需要导出的 C ABI（见 `examples/plugins/native-hello`）：
//! ```c
//! void *ep_plugin_init(const EpHostApi *api, const uint8_t *config, size_t len);
//! int32_t ep_plugin_call(void *handle, const uint8_t *req, size_t req_len,
//!                        uint8_t **out, size_t *out_len);
//! void ep_plugin_free_bytes(uint8_t *ptr, size_t len);
//! void ep_plugin_shutdown(void *handle);
//! ```

#![cfg(desktop)]

use std::collections::HashMap;
use std::ffi::c_void;
use std::io::{self, BufRead, Write};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{mpsc, Mutex};

use libloading::{Library, Symbol};
use serde_json::{json, Value};

const CONFIG_ENV: &str = "ENDPROTOCOL_PLUGIN_HOST_CONFIG";
const HOST_CALL_TIMEOUT_SECS: u64 = 30;

/// 传递给插件 DLL 的宿主回调表（ABI 版本 1）。
#[repr(C)]
pub struct EpHostApi {
    pub version: u32,
    /// 发起一次宿主能力调用，返回 JSON 字节（由调用方通过 `host_free` 释放）。
    pub host_call: extern "C" fn(
        ctx: *mut c_void,
        req: *const u8,
        req_len: usize,
        out: *mut *mut u8,
        out_len: *mut usize,
    ) -> i32,
    /// 释放 `host_call` 返回的缓冲区。
    pub host_free: extern "C" fn(ctx: *mut c_void, ptr: *mut u8, len: usize),
    pub ctx: *mut c_void,
}

type InitFn = unsafe extern "C" fn(*const EpHostApi, *const u8, usize) -> *mut c_void;
type CallFn = unsafe extern "C" fn(
    *mut c_void,
    *const u8,
    usize,
    *mut *mut u8,
    *mut usize,
) -> i32;
type FreeFn = unsafe extern "C" fn(*mut u8, usize);
type ShutdownFn = unsafe extern "C" fn(*mut c_void);

struct HostBridge {
    stdout: Mutex<io::Stdout>,
    next_id: AtomicU64,
    pending: Mutex<HashMap<u64, mpsc::Sender<Value>>>,
}

impl HostBridge {
    fn new() -> Self {
        Self {
            stdout: Mutex::new(io::stdout()),
            next_id: AtomicU64::new(1),
            pending: Mutex::new(HashMap::new()),
        }
    }

    fn write_line(&self, value: &Value) -> io::Result<()> {
        let mut out = self
            .stdout
            .lock()
            .map_err(|_| io::Error::other("stdout lock poisoned"))?;
        serde_json::to_writer(&mut *out, value)
            .map_err(|e| io::Error::other(format!("serialize rpc: {e}")))?;
        out.write_all(b"\n")?;
        out.flush()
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
        let reply = if let Some(error) = msg.get("error") {
            json!({ "ok": false, "error": error })
        } else {
            json!({ "ok": true, "result": msg.get("result").cloned().unwrap_or(Value::Null) })
        };
        let _ = sender.send(reply);
        true
    }

    /// DLL 调用宿主能力：向主进程发请求并等待权限裁决结果。
    fn host_call(&self, raw: &[u8]) -> Vec<u8> {
        let request = serde_json::from_slice::<Value>(raw)
            .unwrap_or_else(|_| json!({ "method": "__invalid_json", "raw": String::from_utf8_lossy(raw) }));
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = mpsc::channel();
        if let Ok(mut map) = self.pending.lock() {
            map.insert(id, tx);
        }
        let envelope = json!({
            "id": id,
            "method": "host_call",
            "params": request,
        });
        let result = match self.write_line(&envelope) {
            Ok(()) => match rx.recv_timeout(std::time::Duration::from_secs(HOST_CALL_TIMEOUT_SECS)) {
                Ok(value) => serde_json::to_vec(&value).unwrap_or_default(),
                Err(err) => serde_json::to_vec(&json!({
                    "ok": false,
                    "error": format!("host call timed out or parent exited: {err}")
                }))
                .unwrap_or_default(),
            },
            Err(err) => serde_json::to_vec(&json!({
                "ok": false,
                "error": format!("failed to send host call: {err}")
            }))
            .unwrap_or_default(),
        };
        if let Ok(mut map) = self.pending.lock() {
            map.remove(&id);
        }
        result
    }
}

fn return_bytes(buf: &[u8], out: *mut *mut u8, out_len: *mut usize) -> i32 {
    if out.is_null() || out_len.is_null() {
        return -1;
    }
    let boxed = buf.to_vec().into_boxed_slice();
    let len = boxed.len();
    let ptr = Box::into_raw(boxed) as *mut u8;
    unsafe {
        *out = ptr;
        *out_len = len;
    }
    0
}

extern "C" fn ep_host_call_trampoline(
    ctx: *mut c_void,
    req: *const u8,
    req_len: usize,
    out: *mut *mut u8,
    out_len: *mut usize,
) -> i32 {
    let Some(bridge) = (unsafe { (ctx as *const HostBridge).as_ref() }) else {
        return -1;
    };
    let slice = if req.is_null() || req_len == 0 {
        &[]
    } else {
        unsafe { std::slice::from_raw_parts(req, req_len) }
    };
    let response = bridge.host_call(slice);
    return_bytes(&response, out, out_len)
}

extern "C" fn ep_host_free_trampoline(_ctx: *mut c_void, ptr: *mut u8, len: usize) {
    if ptr.is_null() {
        return;
    }
    unsafe {
        drop(Box::from_raw(std::ptr::slice_from_raw_parts_mut(ptr, len)));
    }
}

fn fatal(message: &str) -> ! {
    let line = json!({ "fatal": message }).to_string();
    let _ = writeln!(io::stdout(), "{line}");
    let _ = io::stdout().flush();
    std::process::exit(2);
}

fn read_config() -> (String, String) {
    let raw = std::env::var(CONFIG_ENV).unwrap_or_default();
    let value: Value = serde_json::from_str(&raw).unwrap_or(Value::Null);
    let plugin_id = value
        .get("pluginId")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let dll = value.get("dll").and_then(Value::as_str).unwrap_or("").to_string();
    (plugin_id, dll)
}

/// 子进程入口，永不返回。
pub fn run_child_main() -> ! {
    let (plugin_id, dll_path) = read_config();
    if plugin_id.is_empty() || dll_path.is_empty() {
        fatal("missing plugin host configuration");
    }
    let bridge = Box::leak(Box::new(HostBridge::new()));

    // `Library` 必须活到整个子进程结束，不能提前 drop。
    let lib = match unsafe { Library::new(&dll_path) } {
        Ok(lib) => Box::leak(Box::new(lib)),
        Err(e) => fatal(&format!("failed to load native plugin '{dll_path}': {e}")),
    };

    let (init_fn, call_fn, free_fn, shutdown_fn) = unsafe {
        let init: Symbol<InitFn> = match lib.get(b"ep_plugin_init\0") {
            Ok(s) => s,
            Err(e) => fatal(&format!("missing ep_plugin_init: {e}")),
        };
        let call: Symbol<CallFn> = match lib.get(b"ep_plugin_call\0") {
            Ok(s) => s,
            Err(e) => fatal(&format!("missing ep_plugin_call: {e}")),
        };
        let free: Symbol<FreeFn> = match lib.get(b"ep_plugin_free_bytes\0") {
            Ok(s) => s,
            Err(e) => fatal(&format!("missing ep_plugin_free_bytes: {e}")),
        };
        let shutdown: Symbol<ShutdownFn> = match lib.get(b"ep_plugin_shutdown\0") {
            Ok(s) => s,
            Err(e) => fatal(&format!("missing ep_plugin_shutdown: {e}")),
        };
        (*init, *call, *free, *shutdown)
    };

    let api = EpHostApi {
        version: 1,
        host_call: ep_host_call_trampoline,
        host_free: ep_host_free_trampoline,
        ctx: bridge as *mut HostBridge as *mut c_void,
    };
    let init_config = json!({ "pluginId": plugin_id }).to_string();
    let handle = unsafe { init_fn(&api, init_config.as_ptr(), init_config.len()) };
    if handle.is_null() {
        fatal("ep_plugin_init returned null");
    }
    // 通知主进程 DLL 已成功加载并完成初始化。
    let _ = bridge.write_line(&json!({ "ready": true }));

    let stdin = io::stdin();
    let mut reader = stdin.lock();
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
        let id = msg.get("id").and_then(Value::as_u64).unwrap_or(0);
        let method = msg.get("method").and_then(Value::as_str).unwrap_or("");
        if method == "host_call" {
            continue;
        }
        if bridge.dispatch_reply(&line) {
            continue;
        }
        let reply = match method {
            "call" => {
                let params = msg.get("params").cloned().unwrap_or(Value::Null);
                let req_bytes = serde_json::to_vec(&params).unwrap_or_default();
                let mut out_ptr: *mut u8 = std::ptr::null_mut();
                let mut out_len: usize = 0;
                let code = unsafe {
                    call_fn(
                        handle,
                        req_bytes.as_ptr(),
                        req_bytes.len(),
                        &mut out_ptr,
                        &mut out_len,
                    )
                };
                if code != 0 {
                    json!({ "id": id, "error": format!("ep_plugin_call failed with code {code}") })
                } else if out_ptr.is_null() {
                    json!({ "id": id, "result": null })
                } else {
                    let raw = unsafe { std::slice::from_raw_parts(out_ptr, out_len) }.to_vec();
                    unsafe { free_fn(out_ptr, out_len) };
                    let parsed = serde_json::from_slice::<Value>(&raw)
                        .unwrap_or_else(|_| Value::String(String::from_utf8_lossy(&raw).into_owned()));
                    match parsed.get("ok").and_then(Value::as_bool) {
                        Some(false) => json!({
                            "id": id,
                            "error": parsed
                                .get("error")
                                .and_then(Value::as_str)
                                .unwrap_or("native plugin call failed")
                        }),
                        Some(true) if parsed.get("value").is_some() => {
                            json!({ "id": id, "result": parsed["value"] })
                        }
                        _ => json!({ "id": id, "result": parsed }),
                    }
                }
            }
            "shutdown" => {
                unsafe { shutdown_fn(handle) };
                let _ = bridge.write_line(&json!({ "id": id, "result": null }));
                std::process::exit(0);
            }
            _ => json!({ "id": id, "error": format!("unknown child method '{method}'") }),
        };
        if bridge.write_line(&reply).is_err() {
            break;
        }
    }
    unsafe { shutdown_fn(handle) };
    std::process::exit(0);
}
