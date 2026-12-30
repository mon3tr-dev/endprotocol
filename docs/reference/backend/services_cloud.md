# `src-tauri/src/services/cloud_service.rs`

**职责**：EndProtocol Cloud 客户端服务。封装与自托管 Cloudflare Worker（默认托管实例 `https://cloud.msk-network.cn`）的全部 HTTP 交互：服务地址读写、健康检查、Turnstile 辅助的注册/登录、会话存取、同意上传本地账号凭据、登录后云/本地数据差异比较与覆盖本地、签到总览/角色/历史，以及抽卡记录的云端上传/下载/对比同步。签到仅由服务端定时触发，客户端不提供手动签到。由 `lib.rs` 通过 `app.manage(Arc::new(CloudService::new(config_service.clone())))` 管理为 Tauri State；命令层见 `src-tauri/src/commands/cloud.rs`；抽卡本地文件读写与对比合并在同目录 `cloud_gacha.rs`。

**导出**：`DEFAULT_CLOUD_BASE_URL`、`CloudService`、`error_message`。

**主要依赖**：`ConfigService`（`cloud_config` / `cloud_session` / `account_token_*` / `account_list` / `selected_account_id`）、`services::cloud_gacha`、`utils::http_client::create_client`、`reqwest`、`serde_json`、`url`、`AppError`、`log_info!` / `log_warn!`。

## 配置与机密

| 配置键 | 内容 | 说明 |
| --- | --- | --- |
| `cloud_config` | `{ baseUrl }` | 非机密，服务地址；空值/非法时回落到 `DEFAULT_CLOUD_BASE_URL`。修改地址会清除旧地址的会话 |
| `cloud_session` | `{ token, user, expiresAt, baseUrl }` | `token` 在 `secret_registry.rs` 中登记为机密（存 OS 凭据库）；`user` / `expiresAt` / `baseUrl` 明文。会话仅在 `session.baseUrl == configured_base_url()` 时有效 |
| `account_token_*` | 本地账户凭据 | 上传与同步时读取：`cred` / `token` / `hytoken` / `user_info.nickname` / `user_info.avatar` / `roles`；覆盖本地时写回并重建 `account_list`、修正失效的 `selected_account_id` |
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
| `config_payload` / `get_config_payload` | :201 / :214 | 返回 `{ baseUrl, defaultBaseUrl, loggedIn, user, expiresAt }` |
| `set_base_url` | :220 | 规范化并写入 `cloud_config.baseUrl`；地址变化时清除 `cloud_session` |
| `health` | :238 | `GET /api/v1/health`（可传临时 `base_url`，不要求登录） |
| `register` | :247 | `POST /api/v1/auth/register`，附带可选 `displayName` 与 `turnstileToken`，成功后保存会话 |
| `login` | :272 | `POST /api/v1/auth/login`，附带可选 `turnstileToken`，成功后保存会话 |
| `store_auth_response` | :293 | 校验响应 `token` 并写 `cloud_session`（`log_info!` 不输出 token） |
| `logout` | :309 | 尝试 `POST /api/v1/auth/logout`（忽略失败），随后无条件清除本地会话 |
| `me` | :326 | `GET /api/v1/me`，刷新缓存用户 |
| `session_token` | :338 | 同步返回当前会话 `token`（未登录 `None`），仅供内置浏览器注入云端网页登录态 |
| `update_me` | :336 | `PATCH /api/v1/me`（`displayName` 空白转 `null`、`cloudEnabled`）；无字段时报校验错误 |
| `upload_avatar` | :379 | `PUT /api/v1/me/avatar`（multipart：`file` 为前端裁剪好的 256×256 JPEG + `turnstileToken`，Turnstile 动作 `avatar`）；401 清除会话，成功后刷新缓存用户 |
| `delete_avatar` | :446 | `DELETE /api/v1/me/avatar`，刷新缓存用户 |
| `get_data` / `delete_data` | :370 / :374 | `GET /api/v1/data` 摘要；`DELETE /api/v1/data` 撤回同意并清数据（刷新缓存用户） |
| `upload_data` | :388 | 收集本地账户后 `PUT /api/v1/data`（`consent` / `consentVersion` / `source` / `accounts` / 可选 `autoSignRoleIds`），附客户端标识头；`preserve_cloud = true`（自动上传）时先拉云端完整档案，用 `preserve_cloud_fields` 回填动态凭据（cred/token/hytoken 与角色 cloudSign 以云端非空值为准），归一化后无结构差异直接返回 `{ skipped: true }`；成功后刷新缓存用户并记录计数日志 |
| `collect_local_accounts` | :455 | 遍历 `account_token_*`，跳过无凭据/无角色项；映射凭据与角色字段，昵称优先 `user_info.nickname`，并将 `user_info.avatar`（仅 http/https）作为账号 `avatar` 一并上传 |
| `overview` | :580 | `GET /api/v1/overview` |
| `list_roles` | :585 | `GET /api/v1/roles`（`limit` / `offset` / `game` / `status` / `cloudSign` / `search`，空值不发送） |
| `update_role` | :613 | `PATCH /api/v1/roles/{roleKey}`（`cloudSign`），路径段 URL 编码 |
| `fetch_cloud_profile` | :630 | `GET /api/v1/data/profile`，获取云端完整配置用于同步比较/覆盖本地/自动上传回填 |
| `local_sync_accounts` | :640 | 将 `collect_local_accounts` 结果反序列化为 `SyncAccount` 列表 |
| `sync_status` | :648 | 对比本地与云端，返回非敏感差异摘要（账号/角色计数、`localOnly`/`cloudOnly`/`changed`、凭据/昵称/角色差异） |
| `sync_overwrite_local` | :655 | 用云端账号与角色覆盖本地凭据；保留本地已有角色的其他缓存字段，移除云端不存在的本地账号，重建 `account_list` 并校正 `selected_account_id` |
| `list_checkins` | :787 | `GET /api/v1/checkins`（`limit` / `offset` / `kind` / `status`） |
| `get_checkin` | :810 | `GET /api/v1/checkins/{runId}` |
| `local_gacha_role` / `require_gacha_role` | :823 / :839 | 从 `account_token_*` 定位本地角色（`game:roleId`）；`require_gacha_role` 额外要求 `u8Authorized == true` |
| `gacha_role_path` / `parse_remote_dataset` / `persist_remote_dataset` | :849 / :853 / :865 | `/api/v1/gacha/roles/{roleKey}` 路径、响应 `dataset` 反序列化、写回本地文件 |
| `gacha_roles` | :875 | `GET /api/v1/gacha` 合并本地角色统计，返回 `{ roles: [...] }`（含本地/云端记录数、最近同步、来源 `client`/`web`） |
| `gacha_upload` | :942 | 读取本地记录后 `PUT /api/v1/gacha/roles/{roleKey}`（`source: "client"`，追加合并） |
| `gacha_download` | :972 | `GET` 后直接用云端数据集覆盖本地文件 |
| `gacha_sync` | :1017 | 双向对比同步：本地与远端各取一次，`cloud_gacha::compare_and_merge` 判定较新一方后覆盖较旧一方，并返回 `mode`/`newer`/`authority`/`merge`/`conflicts`；`preference`（`"cloud"`/`"local"`）仅在冲突/分歧时决定权威侧；**歧义且无偏好时不写入**，返回 `mode: "conflict"`（`localOnlyRecords`/`remoteOnlyRecords`/`conflicts` resolution=`pending`）交前端弹窗裁决 |
| `conflicts_json` | :1428 | 把 `SyncConflict` 列表转为带 `resolution` 的 JSON 数组 |
| `preserve_cloud_fields` | :1303 | 模块级：按 `userId` 把云端非空 `cred`/`token`/`hytoken` 回填进本地账户，按 `(game, roleId)` 回填角色 `cloudSign`；服务端签到流程会自行刷新凭据，自动上传不得用本地陈旧值覆盖 |
| `profile_structurally_equal` | :1372 | 模块级：两侧账号（按 userId 排序）与角色（按 game+roleId 排序）做字段归一化比较（忽略 cred/token/hytoken 等动态字段），用于自动上传的无差异跳过 |
| `authed_json` | :1226 | 统一带 Bearer 请求；401 时清除会话 |
| `send_json` | :1251 | 创建客户端、发请求、解析 JSON 成功响应或 `parse_api_error` |
| `normalize_sync_game` / `role_key` / `role_changed` | :849 / :857 / :861 | 同步比较辅助：游戏名规范化、`game:roleId` 键、角色字段差异判断 |
| `build_sync_status` | :869 | 生成 `cloud_sync_status` 返回结构（含逐账号差异列表） |
| `json_string` | :1017 | 可选 JSON 值转 trim 后的字符串 |
| `normalize_base_url` | :1025 | 服务地址校验与规范化 |
| `build_query` | :1053 | 仅拼接 `Some` 参数的查询串 |
| `parse_api_error` | :1063 | HTTP 错误响应 → `AppError::ApiError` |
| `error_message` | :1103 | 把 `AppError` 转为单行展示文案 |

**备注**：
- 调用命令：`cloud_get_config`、`cloud_set_base_url`、`cloud_health`、`cloud_register`、`cloud_login`、`cloud_logout`、`cloud_me`、`cloud_get_session_token`、`cloud_update_me`、`cloud_upload_avatar`、`cloud_remove_avatar`、`cloud_get_data`、`cloud_upload_data`、`cloud_delete_data`、`cloud_get_overview`、`cloud_list_roles`、`cloud_update_role`、`cloud_sync_status`、`cloud_sync_overwrite_local`、`cloud_list_checkins`、`cloud_get_checkin`、`cloud_gacha_roles`、`cloud_gacha_upload`、`cloud_gacha_download`、`cloud_gacha_sync`（共 25 个）。
- 上传只在客户端路径发生：`send_json` 对所有请求都附带 `X-EndProtocol-Client: endprotocol`，服务端据此校验 `PUT /api/v1/data` 与 `GET /api/v1/data/profile`。
- 不记录密码/Turnstile token/会话 token；仅记录 `[cloud] session established`、`session cleared`、上传计数、覆盖本地计数、抽卡上传/下载/同步摘要与缓存用户刷新失败。
- 云端 API 文档：独立仓库 `endprotocol-cloud` 的 `API.md` / `openapi.yaml`。

## `src-tauri/src/services/cloud_gacha.rs`（抽卡同步辅助）

**职责**：抽卡记录的本地文件读写、云端数据集转换、双向对比与冲突检测；与云端 `src/gacha.ts` 保持同一套 `seqId` 语义。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `LocalRole` / `LocalGachaData` / `RemoteGachaDataset` / `SyncConflict` / `CompareOutcome` | :25 / :44 / :65 / :103 / :111 | 本地角色、本地数据、云端 `dataset`、冲突项（`kind`/`seqId`/`fields`）、对比结果（含合并视图、双方独有记录数、`metadata_merged`） |
| `collect_local_roles` | :141 | 遍历 `account_token_*` 提取角色（`roleKey = "{game}:{roleId}"`，读取 `u8Authorized`，缺省 `false`） |
| `load_local` | :268 | 读取本地文件：明日方舟 `arknights_gacha_records_{bindingUid}.json`；终末地 `gacha_records_{userId}_{serverId}.json`（兼容旧位置回退）+ `gacha_weapon_records_{userId}_{serverId}.json`，`lastSyncTime` 取两者最大 |
| `save_local` | :324 | 用给定数据集覆盖本地文件（终末地同时写角色/武器两份；明日方舟固定 `serverId = "1"`） |
| `upload_payload` | :360 | 构造 `PUT /api/v1/gacha/roles/{roleKey}` 请求体（可选 `replaceExisting`） |
| `normalized_value` / `records_equal` / `differing_fields` | :418 / :453 / :457 | 与云端一致的字段归一化（缺失、`null`、空串等价；对象键排序），用于判断冲突与列出差异字段 |
| `compare_and_merge` | :568 | 合并本地与远端：并集、按 `seqId` 对比冲突、卡池表并集、`lastSyncTime` 取最大；合并视图在冲突时保留本地值 |
| `has_local_data` | :616 | 本地是否存在记录 |

**同步判定（`CloudService::gacha_sync`）**：

1. 云端还没有该角色数据集时，直接把本地作为初始版本上传（`mode: "upload"`）。
2. 比较双方总记录数（角色 + 武器）判定较新方；数量相同再比较 `lastSyncTime`；再相同视为 `equal`。
3. **方向偏好（冲突裁决）**：`preference`（`"cloud"`/`"local"`，非法值忽略）仅在「歧义」时生效——即存在同 `seqId` 冲突，或双方各有独有记录（`local_only > 0 && remote_only > 0`）。歧义时 `authority` 取偏好侧（`cloud`→`remote`、`local`→`local`）；非歧义（某一边明显更新）时忽略偏好，`authority` 仍按第 2 步的 `newer` 新覆盖旧。响应同时携带 `newer` 与 `authority`，前端可据此提示偏好是否生效（`forced`）。
4. 本地较新（或歧义时偏好为 `local`）：以「并集 + 本地值优先」（`replaceExisting: true` + `conflictPolicy: "incoming"`）覆盖云端，并写回本地（`mode: "upload"`）。
5. 云端较新（或歧义时偏好为 `cloud`）：直接用云端覆盖本地（`mode: "download"`）；歧义且**无偏好**（实时自动同步场景）时不写入任何一侧，返回 `mode: "conflict"` 与分歧统计（`localOnlyRecords` / `remoteOnlyRecords` / `conflicts` 标记为 `pending`），由前端 `GachaConflictHost` 弹窗让用户裁决后带 `preference` 重跑。
6. 两侧一致：仅同步卡池表与 `lastSyncTime` 元数据；无任何差异时返回 `mode: "upToDate"`，不写文件。
7. 任何同 `seqId` 内容不同的记录都会在响应 `conflicts`（并可能出现在 `merge.conflicts`）中返回，供前端提示用户；下载/同步写回本地后调用 `AccountService` 的账号缓存无需清理（抽卡记录由文件直接读取）。
