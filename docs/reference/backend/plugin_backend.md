# 内置插件 Rust 后端桥（plugin_backend）

内置插件不再把 Rust 后端代码写进主仓库 `src-tauri/src/commands` / `services`，而是由独立插件仓库提供 crate（如 cloud 插件的 `plugins/cloud/backend/`，crate 名 `endprotocol-cloud-plugin`），主仓库通过路径依赖编译，并在宿主侧统一桥接为 `plugin_backend_call` 命令。

## `src-tauri/src/services/plugin_backend.rs`

**职责**：创建 `PluginBackendRegistry` 并注入各内置插件后端；用 `HostBridge` 实现插件 crate 定义的宿主能力 trait（当前为 `endprotocol_cloud_plugin::host::CloudHost`），把主进程的 `ConfigService`、全局 HTTP 客户端（复用代理）、错误描述、应用版本与应用数据目录暴露给插件后端。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `HostBridge` | :15 | 持有 `Arc<Mutex<ConfigService>>` |
| `impl CloudHost for HostBridge` | :19 | `config_get/config_set/config_remove/config_get_all`、`create_http_client`、`describe_error`、`app_version`、`app_data_dir` |
| `PluginBackendRegistry` | :63 | 内置插件后端注册表（当前字段 `cloud: CloudBackend`） |
| `PluginBackendRegistry::new` | :68 | 构造 `HostBridge` 与 `CloudBackend::new(host)` |
| `PluginBackendRegistry::dispatch` | :75 | `match plugin_id`：`"cloud"` → `cloud.dispatch(method, args).await`，其他 id 返回未注册错误 |

## `src-tauri/src/commands/plugin.rs::plugin_backend_call`

| 项 | 说明 |
| --- | --- |
| 位置 | commands/plugin.rs:204 |
| 参数 | `plugin_id: String`、`method: String`、`args: Option<Value>` |
| 返回 | `Result<Value, String>` |
| 流程 | 取 `app.try_state::<Arc<PluginBackendRegistry>>()` → `registry.dispatch`；若 `plugin_id == "cloud"` 且 `method == "syncOverwriteLocal"`，成功后清空 `AccountService` 全部账户缓存（`clear_all_account_caches`） |

前端插件通过 `ctx.api` / 宿主桥调用该命令（内置插件由 `builtinHost.ts` 暴露的 `invoke` 或 `ctx.api` 使用），不再存在云服务专属的 `cloud_*` Tauri 命令。

## `plugins/cloud/backend`（独立插件仓库 submodule）

| 文件 / 符号 | 说明 |
| --- | --- |
| `backend/src/host.rs` `CloudHost` (:8) | 插件定义的宿主能力 trait，解耦主仓库 `ConfigService` / `http_client` / `paths` 类型 |
| `backend/src/lib.rs` `CloudBackend` (:58) / `new` (:63) / `dispatch` (:69) | cloud 插件后端入口，`dispatch(method, args)` 分发 `getConfig`、`setBaseUrl`、`health`、`register`、`login`、`logout`、`me`、`uploadData`、`gachaSync`、`syncOverwriteLocal` 等方法 |
| `backend/src/cloud_service.rs` | EndProtocol Cloud 客户端（地址、会话机密读写、注册登录/Turnstile、上传授权、同步差异与覆盖本地、角色/签到/抽卡 API） |
| `backend/src/cloud_gacha.rs` | 抽卡记录本地读写与对比合并（`seqId` 语义与桌面端 `cloud_gacha` 一致） |

主仓库 `src-tauri/Cargo.toml` 以 `endprotocol-cloud-plugin = { path = "../plugins/cloud/backend" }` 引用；`src-tauri/src/lib.rs:491` 在 complete 模式中 `app.manage(Arc::new(PluginBackendRegistry::new(config_service.clone())))`。

## 新增内置插件后端步骤

1. 在插件仓库提供 `backend/Cargo.toml` 与 crate 源码，定义自己的 Host trait 或复用通用接口；
2. 在主仓库 `src-tauri/Cargo.toml` 添加路径依赖；
3. 在 `src-tauri/src/services/plugin_backend.rs` 的 `HostBridge` 实现该 trait，并在 `PluginBackendRegistry` 中持有 / 构造后端；
4. 在 `PluginBackendRegistry::dispatch` 按 `plugin_id` 路由；
5. 更新 `docs/reference/backend/plugin_backend.md` 与 `commands.md` 的插件命令表。
