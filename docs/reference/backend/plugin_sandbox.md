# 插件权限沙箱与原生后端 — 文件功能参考

> 覆盖插件权限模型、原生 Rust cdylib 子进程沙箱与新增 IPC 命令。行号为定位辅助，代码变更以源码为准。
> 设计说明与插件开发契约见 [`docs/plugin_development.md`](../../plugin_development.md)。

## 架构总览

```
外部插件（JS ESM / Rust cdylib）
   │  ctx.api（能力裁剪） / JSON-RPC（原生子进程）
   ▼
宿主权限边界：declared（plugin.json）∩ granted（用户逐项授权，app_config.json: plugin_grants）
   │
   ├─ plugin_http_request   → URL 白名单校验 → http_client（复用全局代理）
   ├─ plugin_invoke / host_call("invoke") → ALLOWED_PLUGIN_COMMANDS 白名单分发
   ├─ config_get / set      → 限制在 plugin_config.<id>.*
   ├─ emit                  → 限制在 plugin:<id>:*
   └─ native                → 派生 --ep-plugin-host 子进程加载 DLL/SO，Windows Job Object 绑定
```

**安全前提**：一期前端 JS 仍在主 WebView 中运行（能力代理是 UX 层），真正的安全校验全部位于 Rust 侧；原生 DLL 绝不进入主进程地址空间。

---

## `src-tauri/src/services/plugin_permissions.rs`

职责：权限数据结构、URL 白名单匹配、声明指纹、用户授权持久化与命令白名单。

| 符号 | 行号 | 说明 |
| --- | --- | --- |
| `ALLOWED_PLUGIN_COMMANDS` | 29 | 宿主命令硬白名单：`get_config` / `get_accounts` / `get_selected_account`（默认拒绝其它 220+ 命令） |
| `PluginPermissions` | 40 | `network: Vec<String>`、`config` / `accounts` / `messages` / `browser` / `native: bool`、`invoke: Vec<String>` |
| `PluginPermissions::intersect` | 61 | 计算 `declared ∩ granted` |
| `PluginPermissions::sanitize_grant` | 88 | 拒绝超出声明或白名单的授权项 |
| `PluginPermissions::normalize_declared` | 122 | 过滤非法 URL 模式与白名单外命令、去重排序 |
| `PluginPermissions::allows_url` | 145 | 仅允许 http/https，禁止 URL 内嵌凭据，按模式匹配 host/port/path |
| `PluginGrant` | 185 | 授权记录，绑定 `declared_fingerprint` |
| `PluginPermissionStatus` | 193 | 返回前端的 `declared` / `granted` / `effective` / `approved` / `needsApproval` |
| `declaration_fingerprint` | 206 | 规范化声明的 SHA-256；权限升级后旧授权自动失效 |
| `matches_url_pattern` | 250 | 支持 `*.example.com` 与路径 `*` glob；省略路径表示整个 host |
| `PermissionStore` | 288 | 内存缓存 + `app_config.json` 顶层 `plugin_grants` 持久化；`status` / `effective` / `grant` / `revoke` |
| `url_allowed` / `command_allowed` | 393 / 405 | 便捷校验函数，失败返回明确拒绝原因 |
| `scoped_config_key` | 416 | 只允许 `plugin_config.<id>` 及子键，阻断跨插件与账户凭据键 |
| `as_object` | 428 | 插件命令参数反序列化 |

备注：单元测试覆盖白名单默认拒绝、通配符匹配、权限升级指纹、越权授权拦截与配置键隔离。

---

## `src-tauri/src/services/native_plugin_child.rs`（仅桌面）

职责：`--ep-plugin-host` 子进程入口；唯一加载第三方 cdylib 的进程。

| 符号 | 行号 | 说明 |
| --- | --- | --- |
| `EpHostApi` | 32 | 传给 DLL 的 C ABI 回调表（version / `host_call` / `host_free` / `ctx`） |
| `HostBridge` | 58 | stdio JSON-RPC 客户端：分配请求 id、线程安全写 stdout、分派主进程回包到等待队列（`pending: Mutex<HashMap<u64, mpsc::Sender<Value>>>`） |
| `ep_host_call_trampoline` | 154 | FFI 回调：DLL → 主进程申请能力 |
| `ep_host_free_trampoline` | 173 | 释放 `host_call` 返回的缓冲区 |
| `run_child_main` | 202 | 读取 `ENDPROTOCOL_PLUGIN_HOST_CONFIG`，`libloading::Library::new` 加载 DLL，解析 4 个导出符号；启动**专职 stdin 读取线程** + **4 个 DLL worker 线程池**处理 `call`，主线程专职 `shutdown` 接收与进程退出 |
| `build_call_reply` | 287 | 单次 DLL `ep_plugin_call` 调用与 `{"ok","value"/"error"}` 信封解包（在 worker 线程执行） |
| `run_call_worker` | 331 | worker 循环：仅在取任务时短暂锁 `Arc<Mutex<Receiver>>`，DLL 调用期间释放锁让其他 worker 并行处理 `task_status`/`install_cancel` |

DLL 导出符号：`ep_plugin_init`、`ep_plugin_call`、`ep_plugin_free_bytes`、`ep_plugin_shutdown`。

子进程并发模型（MON-48 修复自死锁）：**stdin 只能由唯一的专职 reader 线程读取**并调用 `bridge.dispatch_reply` 分派 `host_call` 响应；`ep_plugin_call` 在 4 个 worker 线程上执行（`HostBridge` 通过 `Box::leak` 共享 `'static` 引用，`call_fn`/`free_fn` 函数指针 `Copy` 传入）。旧实现把 stdin 读取、`host_call` 回复分派和 `ep_plugin_call` 放在同一个线程里，一旦 DLL 在 `call` 内同步调用 `host_call`（如读取 `proxy_config`）就会永久自死锁 30s，导致后续所有调用超时；worker 池并发度设为 4 以避免单个慢网络元数据请求阻塞取消与状态轮询。

子进程 `call` 响应规则：DLL 返回 `{"ok": false, "error": "..."}` 时子进程回 `{"id", "error"}`；返回 `{"ok": true, "value": ...}` 时回 `{"id", "result": value}`；其它未包装信封的 JSON 原样放入 `result`。`ep_plugin_call` 收到的请求体为 `{"method": <业务方法>, "payload": ...}`。

---

## `src-tauri/src/services/native_plugin_runtime.rs`（仅桌面）

职责：主进程侧原生插件生命周期管理与权限裁决。

| 符号 | 行号 | 说明 |
| --- | --- | --- |
| `NativePluginStatus` | 39 | `{ running, pid, error }` |
| `PluginProcess` | 55 | 子进程句柄、stdin 锁、RPC 请求 id 与等待队列；`PluginProcess::call`（:95）外层发送固定 `"method": "call"`，按传入 `timeout` 等待，超时/断开均清理 `pending` |
| `NativePluginManager` | 134 | `start` / `call` / `stop` / `stop_all` / `status`；全局 `.manage(Arc<...>)` |
| `NativePluginManager::start` | 174 | 校验 `effective.native`、路径边界与扩展名（`.dll`/`.so`/`.dylib`）；`env_clear()` 后仅注入最小环境变量；绑定 Windows Job Object；等待子进程 `ready` 信号 |
| `NativePluginManager::start_reader` | 324 | 读取子进程 stdout，`host_call` 交主进程裁决，其它消息分派给等待中的调用 |
| `NativePluginManager::call` | 395 | 签名 `(plugin_id, method, payload, timeout: Option<Duration>)`；超时默认 20s（`CALL_TIMEOUT`），钳制在 1s–600s；仅子进程断开、协议错误或进程已退出时调用 `self.stop`，普通业务错误/超时保留子进程 |
| `handle_host_call` | 457 | 能力分发：`http_request` / `proxy_config`（:490，需 `network` 非空，返回 `global_proxy_config()` 字段）/ `config_get` / `config_set` / `log` / `emit`（Tauri `app.emit`）/ `invoke`；除 `proxy_config` 外先查 `effective.native` |

备注：应用退出时 `lib.rs` 的 `RunEvent::Exit` 会调用 `stop_all()`。

---

## `src-tauri/src/utils/job_object.rs`

职责：Windows Job Object（`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | ACTIVE_PROCESS=1`），宿主崩溃/退出时强制结束原生插件子进程；非 Windows 为空实现。

| 符号 | 行号 | 说明 |
| --- | --- | --- |
| `JobGuard` | 7 / 84 | RAII 句柄，随 `PluginProcess` 一起释放 |

---

## `src-tauri/src/commands/plugin.rs`（新增命令）

| 命令 | 行号 | 参数 | 返回 | 权限校验 |
| --- | --- | --- | --- | --- |
| `plugin_get_permissions` | 91 | `plugin_id` | `PluginPermissionStatus` | 读取清单声明与用户授权 |
| `plugin_grant_permissions` | 101 | `plugin_id`、`granted` | `PluginPermissionStatus` | `sanitize_grant` 拒绝越界授权 |
| `plugin_revoke_permissions` | 112 | `plugin_id` | `()` | 撤销授权并停止原生子进程 |
| `plugin_invoke` | 122 | `plugin_id`、`command`、`args` | `Value` | `effective.invoke` 白名单 + `dispatch_allowed_command` |
| `plugin_http_request` | 135 | `plugin_id`、`request` | `PluginHttpResponse` | `effective.network` URL 白名单 |
| `plugin_fetch_update_meta` | 195 | `plugin_id`、`update_url?` | `String`（JSON） | 优先清单 `update.url`，内置插件覆盖/随包场景可传兜底地址；强制 HTTPS |
| `plugin_backend_call` | 204 | `plugin_id`、`method`、`args?` | `Value` | 内置插件 Rust 后端统一入口（`PluginBackendRegistry::dispatch`），不透明沙箱外部插件不可用 |
| `plugin_native_start` | 233（async） | `plugin_id` | `NativePluginStatus` | `spawn_blocking` 执行 `native.start`；`effective.native` + 路径边界 |
| `plugin_native_call` | 250（async） | `plugin_id`、`method`、`payload?`、`timeout_ms?` | `Value` | `spawn_blocking` 执行 `native.call`，透传可选超时；子进程必须处于授权后的运行状态 |
| `plugin_native_stop` | 267 | `plugin_id` | `()` | 终止子进程 |
| `plugin_native_status` | 273 | `plugin_id` | `NativePluginStatus` | 只读 |
| `plugin_pick_folder` | 315 | — | `Option<String>` | 系统目录选择对话框（宿主直接调用，不在插件 `invoke` 白名单中） |

说明：`plugin_uninstall` 会同步停止原生子进程并撤销授权；`dispatch_allowed_command`（147 行）是 JS 与原生插件共用的命令白名单分发点，`get_accounts` 只返回 `AccountSummary` 脱敏摘要（不含 `cred` / `token`）。非桌面平台的 `plugin_native_*` 同名桩命令（:282 起）同样返回 async `Result` 错误。

---

## 前端对应文件

| 文件 | 职责 |
| --- | --- |
| `src/plugins/capabilities.ts` | `createScopedApi(pluginId, effective)`：按有效权限裁剪 `ctx.api`，`invoke` 改走 `plugin_invoke`，`http` 注入 `pluginId`，`listen` 限制事件前缀（`plugin:<id>:*` 等，订阅真实 Tauri 事件），`native.call(method, payload, timeoutMs?)` 仅在授权后提供 |
| `src/plugins/runtime.ts` | 扫描时同步权限状态；`needs_approval` 阻塞激活；权限声明变更自动回收并重新审批；授权 `native` 时自动拉起 / 停用时停止原生子进程 |
| `src/pages/plugins.tsx` | 「权限与授权」逐项审批弹窗、撤销授权、原生后端启停状态 |
| `src/utils/pluginService.ts` | 新增 `getPluginPermissions` / `grantPluginPermissions` / `revokePluginPermissions` / `pluginInvoke` / `fetchPluginUpdateMeta` / `native*` 封装 |
