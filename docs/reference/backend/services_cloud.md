# `src-tauri/src/services/cloud_service.rs`

**职责**：EndProtocol Cloud 客户端服务。封装与自托管 Cloudflare Worker（默认托管实例 `https://cloud.msk-network.cn`）的全部 HTTP 交互：服务地址读写、健康检查、Turnstile 辅助的注册/登录、会话存取、同意上传本地账号凭据、登录后云/本地数据差异比较与覆盖本地、签到总览/角色/历史。签到仅由服务端定时触发，客户端不提供手动签到。由 `lib.rs` 通过 `app.manage(Arc::new(CloudService::new(config_service.clone())))` 管理为 Tauri State；命令层见 `src-tauri/src/commands/cloud.rs`。

**导出**：`DEFAULT_CLOUD_BASE_URL`、`CloudService`、`error_message`。

**主要依赖**：`ConfigService`（`cloud_config` / `cloud_session` / `account_token_*` / `account_list` / `selected_account_id`）、`utils::http_client::create_client`、`reqwest`、`serde_json`、`url`、`AppError`、`log_info!` / `log_warn!`。

## 配置与机密

| 配置键 | 内容 | 说明 |
| --- | --- | --- |
| `cloud_config` | `{ baseUrl }` | 非机密，服务地址；空值/非法时回落到 `DEFAULT_CLOUD_BASE_URL`。修改地址会清除旧地址的会话 |
| `cloud_session` | `{ token, user, expiresAt, baseUrl }` | `token` 在 `secret_registry.rs` 中登记为机密（存 OS 凭据库）；`user` / `expiresAt` / `baseUrl` 明文。会话仅在 `session.baseUrl == configured_base_url()` 时有效 |
| `account_token_*` | 本地账户凭据 | 上传与同步时读取：`cred` / `token` / `hytoken` / `user_info.nickname` / `roles`；覆盖本地时写回并重建 `account_list`、修正失效的 `selected_account_id` |
| `account_list` / `selected_account_id` | 本地账户角色 ID 索引 / 当前选中角色 | 覆盖本地后自动重建与校正 |

## 请求约定

- 所有请求附带 `Accept: application/json`、`X-EndProtocol-Client: endprotocol`、`User-Agent: EndProtocol/<version>`，超时 30s。
- 需要认证的请求加 `Authorization: Bearer <token>`；收到 401 时清除本地 `cloud_session` 并向上返回错误。
- 服务地址规范化（`normalize_base_url`）：trim + 去掉末尾 `/`，仅支持 `http` / `https`，必须有主机名，不允许 query / fragment。
- 错误响应解析（`parse_api_error`）：读取 JSON `error` 与 `details[].message` 拼成一行用户文案；非 JSON 时截断到 300 字符。
- 覆盖本地调用 `GET /api/v1/data/profile`（返回完整凭据，服务端同样校验客户端请求头）；命令层完成后调用 `AccountService::clear_all_account_caches()`。

## 符号表

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `DEFAULT_CLOUD_BASE_URL` | cloud_service.rs:22 | 内置托管地址 `https://cloud.msk-network.cn` |
| `CLOUD_CONFIG_KEY` / `CLOUD_SESSION_KEY` | :24-25 | `cloud_config` / `cloud_session` |
| `CLIENT_HEADER_NAME` / `CLIENT_HEADER_VALUE` | :26-27 | `X-EndProtocol-Client` / `endprotocol` |
| `ACCOUNT_TOKEN_PREFIX` | :28 | `account_token_`，收集本地账户用 |
| `CloudConfig` / `CloudSession` | :30-47 | 持久化结构（camelCase 序列化） |
| `SyncRole` / `SyncAccount` / `CloudProfileResponse` 等同步结构 | :54+ | 本地与云端同步比较/写回使用的反序列化结构 |
| `CloudService::new` | :122 | 注入 `Arc<Mutex<ConfigService>>` |
| `configured_base_url` | :132 | 读取并规范化 `cloud_config.baseUrl`，失败回落默认地址 |
| `load_session` / `require_session` / `clear_session` | :142 / :153 / :159 | 会话校验、取会话或报未登录、删除会话 |
| `save_session` / `update_cached_user` | :165 / :183 | 写入 `cloud_session`；刷新缓存的 `user` |
| `config_payload` / `get_config_payload` | :198 / :211 | 返回 `{ baseUrl, defaultBaseUrl, loggedIn, user, expiresAt }` |
| `set_base_url` | :217 | 规范化并写入 `cloud_config.baseUrl`；地址变化时清除 `cloud_session` |
| `health` | :235 | `GET /api/v1/health`（可传临时 `base_url`，不要求登录） |
| `register` | :244 | `POST /api/v1/auth/register`，附带可选 `displayName` 与 `turnstileToken`，成功后保存会话 |
| `login` | :269 | `POST /api/v1/auth/login`，附带可选 `turnstileToken`，成功后保存会话 |
| `store_auth_response` | :290 | 校验响应 `token` 并写 `cloud_session`（`log_info!` 不输出 token） |
| `logout` | :306 | 尝试 `POST /api/v1/auth/logout`（忽略失败），随后无条件清除本地会话 |
| `me` | :323 | `GET /api/v1/me`，刷新缓存用户 |
| `update_me` | :333 | `PATCH /api/v1/me`（`displayName` 空白转 `null`、`cloudEnabled`）；无字段时报校验错误 |
| `get_data` / `delete_data` | :367 / :371 | `GET /api/v1/data` 摘要；`DELETE /api/v1/data` 撤回同意并清数据（刷新缓存用户） |
| `upload_data` | :381 | 收集本地账户后 `PUT /api/v1/data`（`consent` / `consentVersion` / `source` / `accounts` / 可选 `autoSignRoleIds`），附客户端标识头；成功后刷新缓存用户并记录计数日志 |
| `collect_local_accounts` | :426 | 遍历 `account_token_*`，跳过无凭据/无角色项；映射凭据与角色字段，昵称优先 `user_info.nickname` |
| `overview` | :534 | `GET /api/v1/overview` |
| `list_roles` | :539 | `GET /api/v1/roles`（`limit` / `offset` / `game` / `status` / `cloudSign` / `search`，空值不发送） |
| `update_role` | :567 | `PATCH /api/v1/roles/{roleKey}`（`cloudSign`），路径段 URL 编码 |
| `fetch_cloud_profile` | :584 | `GET /api/v1/data/profile`，获取云端完整配置用于同步比较/覆盖本地 |
| `local_sync_accounts` | :594 | 将 `collect_local_accounts` 结果反序列化为 `SyncAccount` 列表 |
| `sync_status` | :602 | 对比本地与云端，返回非敏感差异摘要（账号/角色计数、`localOnly`/`cloudOnly`/`changed`、凭据/昵称/角色差异） |
| `sync_overwrite_local` | :609 | 用云端账号与角色覆盖本地凭据；保留本地已有角色的其他缓存字段，移除云端不存在的本地账号，重建 `account_list` 并校正 `selected_account_id` |
| `list_checkins` | :741 | `GET /api/v1/checkins`（`limit` / `offset` / `kind` / `status`） |
| `get_checkin` | :764 | `GET /api/v1/checkins/{runId}` |
| `authed_json` | :775 | 统一带 Bearer 请求；401 时清除会话 |
| `send_json` | :800 | 创建客户端、发请求、解析 JSON 成功响应或 `parse_api_error` |
| `normalize_sync_game` / `role_key` / `role_changed` | :849 / :857 / :861 | 同步比较辅助：游戏名规范化、`game:roleId` 键、角色字段差异判断 |
| `build_sync_status` | :869 | 生成 `cloud_sync_status` 返回结构（含逐账号差异列表） |
| `json_string` | :1017 | 可选 JSON 值转 trim 后的字符串 |
| `normalize_base_url` | :1025 | 服务地址校验与规范化 |
| `build_query` | :1053 | 仅拼接 `Some` 参数的查询串 |
| `parse_api_error` | :1063 | HTTP 错误响应 → `AppError::ApiError` |
| `error_message` | :1103 | 把 `AppError` 转为单行展示文案 |

**备注**：
- 调用命令：`cloud_get_config`、`cloud_set_base_url`、`cloud_health`、`cloud_register`、`cloud_login`、`cloud_logout`、`cloud_me`、`cloud_update_me`、`cloud_get_data`、`cloud_upload_data`、`cloud_delete_data`、`cloud_get_overview`、`cloud_list_roles`、`cloud_update_role`、`cloud_sync_status`、`cloud_sync_overwrite_local`、`cloud_list_checkins`、`cloud_get_checkin`（共 18 个）。
- 上传只在客户端路径发生：`send_json` 对所有请求都附带 `X-EndProtocol-Client: endprotocol`，服务端据此校验 `PUT /api/v1/data` 与 `GET /api/v1/data/profile`。
- 不记录密码/Turnstile token/会话 token；仅记录 `[cloud] session established`、`session cleared`、上传计数、覆盖本地计数与缓存用户刷新失败。
- 云端 API 文档：独立仓库 `endprotocol-cloud` 的 `API.md` / `openapi.yaml`。
