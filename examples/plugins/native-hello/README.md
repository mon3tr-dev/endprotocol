# 原生 Rust 后端插件示例

演示 EndProtocol 的**后端插件化**：编译好的 Rust `cdylib`（Windows `.dll` / Linux `.so` / macOS `.dylib`）在独立子进程中运行，不进入主进程地址空间；所有宿主能力由主进程按用户授权逐次裁决。

## 目录结构

```
native-hello/
├─ plugin.json        # 声明 permissions 与 native 库路径（支持按平台映射）
├─ main.js            # 前端 ESM 入口，通过 ctx.api.native.call(...) 调用 Rust 后端
└─ native/            # 编译产物目录（见下方命令）
   └─ Cargo.toml + src/lib.rs  # Rust cdylib 源码（可单独 cargo build --release）
```

## 编译与安装

```bash
cd native-hello/native
cargo build --release
```

把产物复制到插件目录的 `native/` 下：

| 平台 | 产物 | 目标路径 |
| --- | --- | --- |
| Windows | `target/release/native_hello.dll` | `native/native_hello.dll` |
| Linux | `target/release/libnative_hello.so` | `native/libnative_hello.so` |
| macOS | `target/release/libnative_hello.dylib` | `native/libnative_hello.dylib` |

然后把整个 `native-hello/` 安装到应用插件目录（或经插件页「从文件夹安装」），在 `/plugins` 中点击「权限与授权」，逐项确认 `config` / `messages` / `invoke` / `native` 权限。启用后左侧会出现「原生后端示例」页面。

## ABI 与安全边界

DLL 需导出 4 个符号（详见 `native/src/lib.rs` 与 `docs/plugin_development.md`）：

- `ep_plugin_init(api: *const EpHostApi, config: *const u8, len: usize) -> *mut c_void`
- `ep_plugin_call(handle, req: *const u8, req_len, out: *mut *mut u8, out_len: *mut usize) -> i32`
- `ep_plugin_free_bytes(ptr: *mut u8, len: usize)`
- `ep_plugin_shutdown(handle: *mut c_void)`

`EpHostApi.host_call` 发往主进程 JSON-RPC，支持 `http_request` / `config_get` / `config_set` / `log` / `emit` / `invoke`。主进程按 `declared ∩ granted` 裁决：未授权域名不会发包，未授权命令不会执行，配置访问被限制在 `plugin_config.<id>.*`，事件只允许 `plugin:<id>:*`。Windows 上子进程还被绑定到 Job Object，宿主退出即终止。
