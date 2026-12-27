# 云端签到插件与 Turnstile 组件 — 功能参考

> 逐行精读源码生成。行号基于当前工作区版本，仅用于快速定位。

## `src/plugins/builtin/cloud/index.tsx`

**职责**：内置插件 `cloud` 的入口。导出 `manifest`、`readme` 并注册数据栏目页面：`id: "cloud"`、`path: "/cloud"`、支持游戏 `endfield` / `arknights`、`order: 120`、组件 `CloudPage`。`manifest` 含作者 `mon3tr-dev`、中英文名称/介绍、版本、主页与 `./icon.svg` 图标（插件管理页、侧边栏、移动端更多工具与「我的」页共用该图标资源，`resolvePluginIcon` 将图片 URL 包装为图标组件）；`readme` 为插件管理页「插件介绍」的 Markdown。导航与路由均由插件系统动态生成（`navKey = plugin:cloud:cloud`），不再硬编码在 `App.tsx` / 侧边栏 / 游戏支持表中。

**文件**：`index.tsx`、`CloudPage.tsx`、`icon.svg`。

**导出**：`manifest`、`readme`、`apply(ctx)`。

**主要依赖**：`@/plugins/types`（`PluginContext`）、`./CloudPage`、`./icon.svg`。

## `src/plugins/builtin/cloud/CloudPage.tsx`

**文件职责**：`/cloud` 云端签到页面（经 `PluginPageHost` 的 `{ pluginId, pageId, api }` props 渲染）。管理自托管地址、健康探测、Turnstile 登录/注册、云端账户、同意书与客户端上传、登录后本地/云端数据同步（覆盖云端或覆盖本地）、签到总览、角色云端签到开关与历史详情。**不支持手动签到**；所有提示统一通过 `pushGlobalAlert` / `addMessage` 进入消息队列，不使用内联 `GlassAlert`。所有请求经 `src/utils/cloudService.ts` 转发到后端 18 个 `cloud_*` 命令；不在页面保存密码与 token。

**导出**：`export default function CloudPage()`（CloudPage.tsx:158）。

**主要依赖**：
- `react`（`useCallback` / `useEffect` / `useRef` / `useState` / `ReactNode`）、`react-i18next`（`useTranslation`）、`@tauri-apps/plugin-opener`（`openUrl`）
- UI：`@/components/ui/glass`（`GlassAlertDialogCompound` as `GlassAlertDialog` / `GlassButton` / `GlassCard` / `GlassCheckbox` / `GlassChip` / `GlassChipTone` / `GlassInput` / `GlassModal` / `GlassSelect` / `GlassSwitch`）、`@/components/page-header`（`PageHeader`）
- 通知：`@/components/ui/global-alert`（`pushGlobalAlert`，写入 `messageStore` 队列）
- 图标：`@/components/ui/app-icon`（`AlertTriangleIcon` / `ChevronLeftIcon` / `ChevronRightIcon` / `CloudIcon` / `GlobeIcon` / `InfoIcon` / `LoadingIcon` / `LogInIcon` / `LogOutIcon` / `RefreshIcon` / `ServerIcon` / `UploadIcon`）、`@/components/icons`（`AccountIcon` / `CalendarIcon` / `ExternalLinkIcon` / `SearchIcon` / `TrashIcon` / `UsersIcon`）
- 业务：`@/components/cloud/turnstile-widget`（`TurnstileWidget`）、`@/utils/cloudService`（全部云端封装与类型）、`@/utils/logger`（`logger.warn`）

### 内部结构与行号

| 区间/符号 | 位置 | 说明 |
| --- | --- | --- |
| `ROLE_PAGE_SIZE` | CloudPage.tsx:76 | 角色列表每页 50 条 |
| `formatTime` / `formatDuration` | :78 / :91 | 按当前语言格式化时间；毫秒转 `Xs` / `Xm Ys` |
| `InfoTile` / `StatTile` | :95 / :121 | 服务信息块与统计数字块 |
| `statusTone` / `CheckinStatusChip` | :130 / :144 | 角色签到状态到 `GlassChip` 色调与标签的映射 |
| `CloudPage` 状态声明 | :160-207 | 加载/忙碌/错误；配置与地址输入、health；登录/注册表单与 Turnstile；用户/me/资料摘要/同意删除；总览；历史与详情；角色筛选分页；同步弹窗状态与 `syncPromptedRef` |
| 初始化 effect | :397 | 首次读取 `cloud_get_config`、`loadHealth`；已登录时加载账号数据并调用 `promptSync(true)` 自动检查同步差异 |
| `loadHealth` | :249 | 调 `cloudHealth` 更新服务信息；失败入队 `pushGlobalAlert` |
| `loadAccountData` | :261 | 调 `cloudMe` / `cloudGetData` / `cloudGetOverview` / `cloudListCheckins`；错误入队；会话失效清空状态 |
| `loadRoles` | :319 | 调 `cloudListRoles` 并映射筛选/分页；失败入队 |
| `promptSync` | :350 | 调 `cloudSyncStatus` 比较本地与云端；有差异时打开同步弹窗（自动检查只弹一次）；无差异仅在手动触发时提示 `in_sync` |
| `refreshAll` | :371 | 重新读取账号数据与当前角色页 |
| `saveBaseUrl` / `handleSaveUrl` / `handleTestHealth` | :441 / :488 / :495 | 保存或测试自托管地址；结果经 `pushGlobalAlert` |
| `handleOpenDashboard` | :510 | `openUrl` 打开网页控制台；失败经消息队列 |
| `resetTurnstile` / `handleAuthSubmit` | :519 / :524 | 重建 Turnstile；校验表单后登录/注册；成功后重置同步提示并加载账号数据与同步状态 |
| `handleLogout` | :593 | 调 `cloudLogout` 清空页面与同步状态 |
| `handleSaveName` / `handleToggleCloudEnabled` | :633 / :645 | 调 `cloudUpdateMe` 更新显示名 / 每日自动签到总开关 |
| `handleUpload` | :657 | 校验同意后调 `cloudUploadData` 上传客户端本地账号 |
| `handleSyncConfirm` | :684 | 覆盖云端：校验同意后调 `cloudUploadData`；覆盖本地：调 `cloudSyncOverwriteLocal`，随后派发 `accountChanged` 并刷新差异状态 |
| `handleDeleteData` | :731 | 确认后调 `cloudDeleteData` 撤回并清除云端数据 |
| `handleToggleRole` / `handleOpenRun` | :749 / :765 | 切换角色 `cloudSign`；打开运行详情 |
| 渲染：Header 与各卡片 | :815+ | 服务地址、登录/注册、云端账户、上传/撤回、同步弹窗（:1991+）、签到总览（无手动签到按钮）、角色、历史与删除/详情弹窗 |

**备注**：
- 调用命令（均经 `cloudService.ts`）：`cloud_get_config`、`cloud_set_base_url`、`cloud_health`、`cloud_register`、`cloud_login`、`cloud_logout`、`cloud_me`、`cloud_update_me`、`cloud_get_data`、`cloud_upload_data`、`cloud_delete_data`、`cloud_get_overview`、`cloud_list_roles`、`cloud_update_role`、`cloud_sync_status`、`cloud_sync_overwrite_local`、`cloud_list_checkins`、`cloud_get_checkin`。
- 无手动签到按钮与 `cloud_create_checkin` 调用；签到仅由服务端 Cron 执行。
- 所有成功/失败/校验错误提示都经 `pushGlobalAlert` 进入消息队列，页面不渲染内联 `GlassAlert`。
- 文案全部来自 `cloud_page.*`（`src/locales/{zh,en}/translation.json`）；页面描述已精简。

## `src/components/cloud/turnstile-widget.tsx`

**职责**：桌面端 Cloudflare Turnstile 显式渲染组件（`action` 为 `login` / `register`）。动态按需加载 Turnstile 脚本，按 `siteKey` / `action` / `theme` 渲染 widget，回调 token/过期/超时/错误；卸载或键变化时移除 widget。

**导出**：`TurnstileWidget`（turnstile-widget.tsx:57）、`TurnstileWidgetProps`（类型）。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `loadTurnstileScript` | turnstile-widget.tsx:29 | 单例 `scriptPromise` 复用脚本加载；失败重置以便重试 |
| `TurnstileWidgetProps` | :48 | `siteKey`、`action: "login" \| "register"`、`theme?`、`onToken(token)`、`onError?` |
| `TurnstileWidget` | :57 | 回调 ref 保存最新回调；effect 依赖 `[siteKey, action, theme]`；加载失败时通过 `addMessage` 入队通知（tag `cloud:turnstile-load`），不渲染内联错误；容器保持 `min-h-[65px]` |

**备注**：Turnstile 令牌单次有效（服务端约 300s）；提交失败后父页面通过 `resetTurnstile` 递增 `key` 重建组件获取新 token。`siteKey` 来自 `/api/v1/health` 的 `turnstile.siteKey`，`turnstile.enabled=false` 时不渲染该组件。
