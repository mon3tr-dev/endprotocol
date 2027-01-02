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
use std::sync::{mpsc, Arc, Mutex};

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

    let (init_fn, call_fn, free_fn, _shutdown_fn) = unsafe {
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

    // 关键并发模型：主循环线程专职读 stdin 并分派 `host_call` 回复，DLL 的 `call_fn`
    // 放到独立 worker 线程串行执行。
    // 若仍在读 stdin 的同一线程里同步执行 `call_fn`，DLL 内部再调 `host_call` 时会阻塞
    // 等待父进程回复，而唯一能读 stdin 分派该回复的线程正是它自己——自死锁至 30s 超时。
    // 拆成 reader + worker 线程池后，DLL 在 call 内同步 host_call 的回复即时被 reader 分派。
    let bridge_static: &'static HostBridge = bridge;
    let (req_tx, req_rx) = mpsc::channel::<(u64, Value)>();
    let shared_rx = Arc::new(Mutex::new(req_rx));
    let handle_addr = handle as usize;
    // 小池并发：避免单个慢网络请求（如 remote_info）独占 worker 而卡住 task_status / install_cancel。
    // 调用本身仍由 DLL 内部状态锁保证一致性；取消/状态查询可在其他 worker 上立即执行。
    for idx in 0..4 {
        let rx = Arc::clone(&shared_rx);
        std::thread::Builder::new()
            .name(format!("ep-native-dll-worker-{idx}"))
            .spawn(move || {
                run_call_worker(bridge_static, call_fn, free_fn, handle_addr, rx);
            })
            .unwrap_or_else(|e| fatal(&format!("failed to spawn DLL worker thread: {e}")));
    }

    let stdin = io::stdin();
    let mut reader = stdin.lock();
    let mut line = String::new();
    loop {
        line.clear();
        match reader.read_line(&mut line) {
            Ok(0) | Err(_) => break,
            Ok(_) => {}
        }
        if !handle_inbound_line(bridge_static, &req_tx, &line) {
            break;
        }
    }
    drop(req_tx);
    std::process::exit(0);
}

fn build_call_reply(
    call_fn: CallFn,
    free_fn: FreeFn,
    handle_addr: usize,
    id: u64,
    params: &Value,
) -> Value {
    let req_bytes = serde_json::to_vec(params).unwrap_or_default();
    let mut out_ptr: *mut u8 = std::ptr::null_mut();
    let mut out_len: usize = 0;
    let code = unsafe {
        call_fn(
            handle_addr as *mut c_void,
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

fn run_call_worker(
    bridge: &HostBridge,
    call_fn: CallFn,
    free_fn: FreeFn,
    handle_addr: usize,
    req_rx: Arc<Mutex<mpsc::Receiver<(u64, Value)>>>,
) {
    loop {
        // 只在接收任务时短暂持锁，DLL 执行期间释放锁让其他 worker 并行处理取消/状态请求。
        let job = match req_rx.lock() {
            Ok(rx) => rx.recv(),
            Err(_) => return,
        };
        let Ok((id, params)) = job else {
            break;
        };
        let reply = build_call_reply(call_fn, free_fn, handle_addr, id, &params);
        if bridge.write_line(&reply).is_err() {
            break;
        }
    }
}

/// 处理一行来自父进程的 JSON 消息；返回 `false` 表示收到 shutdown / 管道断开。
/// 注意：只有**无 `method` 字段的响应行**才进入 `dispatch_reply`，避免父进程新请求的
/// `id` 与进行中 `host_call` 的 `id` 数值相同时把新请求误吞成回复。
fn handle_inbound_line(
    bridge: &HostBridge,
    req_tx: &mpsc::Sender<(u64, Value)>,
    line: &str,
) -> bool {
    let Ok(msg) = serde_json::from_str::<Value>(line.trim()) else {
        return true;
    };
    let method = msg.get("method").and_then(Value::as_str).unwrap_or("");
    if method == "host_call" {
        return true;
    }
    if method.is_empty() && bridge.dispatch_reply(line) {
        return true;
    }
    let id = msg.get("id").and_then(Value::as_u64).unwrap_or(0);
    match method {
        "call" => {
            let params = msg.get("params").cloned().unwrap_or(Value::Null);
            req_tx.send((id, params)).is_ok()
        }
        "shutdown" => {
            let _ = bridge.write_line(&json!({ "id": id, "result": null }));
            false
        }
        _ => {
            let _ = bridge.write_line(&json!({ "id": id, "error": format!("unknown child method '{method}'") }));
            true
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::time::Duration;

    unsafe extern "C" fn mock_free(ptr: *mut u8, len: usize) {
        unsafe {
            drop(Box::from_raw(std::ptr::slice_from_raw_parts_mut(ptr, len)));
        }
    }

    static HOST_CALL_DONE: AtomicUsize = AtomicUsize::new(0);

    /// 模拟插件 DLL：在 `ep_plugin_call` 内同步调用宿主 `proxy_config`，随后才返回结果。
    unsafe extern "C" fn mock_call_with_host_call(
        handle: *mut c_void,
        _req: *const u8,
        _req_len: usize,
        out: *mut *mut u8,
        out_len: *mut usize,
    ) -> i32 {
        let req = br#"{"method":"proxy_config","params":{}}"#;
        let mut buf: *mut u8 = std::ptr::null_mut();
        let mut len: usize = 0;
        let code = ep_host_call_trampoline(
            handle,
            req.as_ptr(),
            req.len(),
            &mut buf,
            &mut len,
        );
        let value = if code == 0 && !buf.is_null() {
            let slice = unsafe { std::slice::from_raw_parts(buf, len) };
            let parsed: Value = serde_json::from_slice(slice).unwrap_or(Value::Null);
            ep_host_free_trampoline(std::ptr::null_mut(), buf, len);
            parsed
        } else {
            json!({ "ok": false })
        };
        let body = json!({ "ok": true, "value": value }).to_string();
        HOST_CALL_DONE.fetch_add(1, Ordering::SeqCst);
        return_bytes(body.as_bytes(), out, out_len)
    }

    #[test]
    fn parent_call_id_collision_does_not_get_swallowed_by_dispatch_reply() {
        let bridge = HostBridge::new();
        let (reply_tx, reply_rx) = mpsc::channel();
        bridge.pending.lock().unwrap().insert(7, reply_tx);
        let (req_tx, req_rx) = mpsc::channel();

        // 父进程新请求的 id 恰好与进行中的 host_call id 相同：必须进入 worker 队列而非当作回复。
        assert!(handle_inbound_line(
            &bridge,
            &req_tx,
            r#"{"id":7,"method":"call","params":{"method":"status"}}"#,
        ));
        assert_eq!(req_rx.try_recv().unwrap(), (7, json!({ "method": "status" })));
        assert!(reply_rx.try_recv().is_err());

        // 真正的 host_call 响应（无 method 字段）正常分派给 host_call 等待方。
        assert!(handle_inbound_line(
            &bridge,
            &req_tx,
            r#"{"id":7,"result":{"ok":true}}"#,
        ));
        let got = reply_rx.try_recv().unwrap();
        assert_eq!(got.get("ok").and_then(Value::as_bool), Some(true));
        assert!(req_rx.try_recv().is_err());
    }

    #[test]
    fn worker_host_call_completes_without_stdin_reader_deadlock() {
        let bridge: &'static HostBridge = Box::leak(Box::new(HostBridge::new()));
        let (req_tx, req_rx) = mpsc::channel::<(u64, Value)>();
        let handle_addr = bridge as *const HostBridge as usize;
        let shared_rx = Arc::new(Mutex::new(req_rx));
        let worker = std::thread::spawn(move || {
            run_call_worker(
                bridge,
                mock_call_with_host_call,
                mock_free,
                handle_addr,
                shared_rx,
            );
        });

        assert!(handle_inbound_line(
            bridge,
            &req_tx,
            r#"{"id":42,"method":"call","params":{"method":"remote_info"}}"#,
        ));

        // 父进程模拟器：看到 host_call 后回写响应（id 从 1 开始，与宿主调用序号一致）。
        let mut host_reply_seen = false;
        for _ in 0..40 {
            if HOST_CALL_DONE.load(Ordering::SeqCst) > 0 {
                break;
            }
            std::thread::sleep(Duration::from_millis(50));
            if !host_reply_seen {
                // 第一次 host_call 的 id 为 1；直接回复它即可解除 worker 阻塞。
                handle_inbound_line(
                    bridge,
                    &req_tx,
                    r#"{"id":1,"result":{"ok":true,"result":{"enabled":false}}}"#,
                );
                host_reply_seen = true;
            }
        }

        assert_eq!(
            HOST_CALL_DONE.load(Ordering::SeqCst),
            1,
            "worker must finish DLL host_call promptly instead of stalling for 30s"
        );
        drop(req_tx);
        match worker.join() {
            Ok(()) => {}
            Err(_) => panic!("worker panicked"),
        }
    }
}
