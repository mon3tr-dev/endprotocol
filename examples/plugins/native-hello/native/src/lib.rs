//! 原生插件示例（Rust cdylib）。
//!
//! 编译产物放到插件目录的 `native/` 下，由主进程以 `--ep-plugin-host` 派生独立
//! 子进程加载。本库**不直接访问文件、网络或凭据**，所有特权操作通过 `EpHostApi`
//! 回主进程申请，由主进程按用户在 `/plugins` 勾选的权限逐次裁决。
//!
//! 编译：
//! ```bash
//! cargo build --release
//! # Windows: 拷贝 target/release/native_hello.dll -> <plugin>/native/native_hello.dll
//! # Linux:   拷贝 target/release/libnative_hello.so -> <plugin>/native/libnative_hello.so
//! # macOS:   拷贝 target/release/libnative_hello.dylib -> <plugin>/native/libnative_hello.dylib
//! ```

use std::ffi::c_void;
use std::ptr;

use serde_json::{json, Value};

#[repr(C)]
#[derive(Clone, Copy)]
pub struct EpHostApi {
    pub version: u32,
    pub host_call: extern "C" fn(
        ctx: *mut c_void,
        req: *const u8,
        req_len: usize,
        out: *mut *mut u8,
        out_len: *mut usize,
    ) -> i32,
    pub host_free: extern "C" fn(ctx: *mut c_void, ptr: *mut u8, len: usize),
    pub ctx: *mut c_void,
}

struct PluginState {
    api: EpHostApi,
}

fn host_call(state: &PluginState, method: &str, params: Value) -> Result<Value, String> {
    let req = serde_json::to_vec(&json!({ "method": method, "params": params }))
        .map_err(|e| e.to_string())?;
    let mut out = ptr::null_mut();
    let mut len = 0usize;
    let code = (state.api.host_call)(
        state.api.ctx,
        req.as_ptr(),
        req.len(),
        &mut out,
        &mut len,
    );
    if code != 0 {
        return Err(format!("host call '{method}' failed with code {code}"));
    }
    if out.is_null() {
        return Ok(Value::Null);
    }
    let raw = unsafe { std::slice::from_raw_parts(out, len) }.to_vec();
    (state.api.host_free)(state.api.ctx, out, len);
    let response: Value = serde_json::from_slice(&raw).map_err(|e| e.to_string())?;
    if response.get("ok").and_then(Value::as_bool) == Some(true) {
        Ok(response.get("result").cloned().unwrap_or(Value::Null))
    } else {
        Err(response
            .get("error")
            .and_then(Value::as_str)
            .unwrap_or("host denied the call")
            .to_string())
    }
}

fn handle_call(state: &PluginState, request: &Value) -> Result<Value, String> {
    let method = request.get("method").and_then(Value::as_str).unwrap_or("");
    let payload = request.get("payload").cloned().unwrap_or(json!({}));
    match method {
        "ping" => Ok(json!({
            "message": "pong from native rust",
            "pid": std::process::id(),
            "hostApiVersion": state.api.version,
            "echo": payload,
        })),
        "config_get" => host_call(state, "config_get", payload),
        "config_set" => host_call(state, "config_set", payload),
        "selected_account" => host_call(
            state,
            "invoke",
            json!({ "command": "get_selected_account", "args": {} }),
        ),
        "log" => {
            host_call(
                state,
                "log",
                json!({
                    "level": 1,
                    "message": payload.get("message").and_then(Value::as_str).unwrap_or("")
                }),
            )?;
            Ok(Value::Null)
        }
        "emit" => host_call(state, "emit", payload),
        _ => Err(format!("unknown native method '{method}'")),
    }
}

fn write_response(result: &Result<Value, String>, out: *mut *mut u8, out_len: *mut usize) -> i32 {
    if out.is_null() || out_len.is_null() {
        return -1;
    }
    let value = match result {
        Ok(value) => json!({ "ok": true, "value": value }),
        Err(error) => json!({ "ok": false, "error": error }),
    };
    let boxed = value.to_string().into_bytes().into_boxed_slice();
    let len = boxed.len();
    let ptr = Box::into_raw(boxed) as *mut u8;
    unsafe {
        *out = ptr;
        *out_len = len;
    }
    0
}

#[no_mangle]
pub extern "C" fn ep_plugin_init(
    api: *const EpHostApi,
    _config: *const u8,
    _config_len: usize,
) -> *mut c_void {
    if api.is_null() {
        return ptr::null_mut();
    }
    let api = unsafe { *api };
    if api.version < 1 {
        return ptr::null_mut();
    }
    let state = Box::new(PluginState { api });
    Box::into_raw(state) as *mut c_void
}

#[no_mangle]
pub extern "C" fn ep_plugin_call(
    handle: *mut c_void,
    req: *const u8,
    req_len: usize,
    out: *mut *mut u8,
    out_len: *mut usize,
) -> i32 {
    let Some(state) = (unsafe { (handle as *const PluginState).as_ref() }) else {
        return -1;
    };
    let result = if req.is_null() || req_len == 0 {
        Err("empty request".to_string())
    } else {
        let raw = unsafe { std::slice::from_raw_parts(req, req_len) };
        serde_json::from_slice::<Value>(raw)
            .map_err(|e| e.to_string())
            .and_then(|value| handle_call(state, &value))
    };
    write_response(&result, out, out_len)
}

#[no_mangle]
pub extern "C" fn ep_plugin_free_bytes(ptr: *mut u8, len: usize) {
    if ptr.is_null() {
        return;
    }
    unsafe {
        drop(Box::from_raw(std::ptr::slice_from_raw_parts_mut(ptr, len)));
    }
}

#[no_mangle]
pub extern "C" fn ep_plugin_shutdown(handle: *mut c_void) {
    if handle.is_null() {
        return;
    }
    unsafe {
        drop(Box::from_raw(handle as *mut PluginState));
    }
}
