# 云端签到插件与 Turnstile 组件 — 功能参考

> 逐行精读源码生成。行号基于当前工作区版本，仅用于快速定位。

## `src/plugins/builtin/cloud/index.tsx`

**职责**：内置插件 `cloud` 的入口。导出 `manifest`、`readme` 并注册数据栏目页面：`id: "cloud"`、`path: "/cloud"`、支持游戏 `endfield` / `arknights`、`order: 120`、组件 `CloudPage`。`manifest` 含作者 `mon3tr-dev`、中英文名称/介绍、版本、主页与 `./icon.svg` 图标（插件管理页、侧边栏、移动端更多工具与「我的」页共用该图标资源，`resolvePluginIcon` 将图片 URL 包装为图标组件）；`readme` 为插件管理页「插件介绍」的 Markdown。图标 `icon.svg` 为透明背景、云朵 + 对勾描边线稿，描边使用 EndProtocol logo 配色渐变（`#4338ca → #6366f1 → #a78bfa`）。导航与路由均由插件系统动态生成（`navKey = plugin:cloud:cloud`），不再硬编码在 `App.tsx` / 侧边栏 / 游戏支持表中。

**文件**：`index.tsx`、`CloudPage.tsx`、`GachaSyncSection.tsx`、`icon.svg`。

**导出**：`manifest`、`readme`、`apply(ctx)`。

**主要依赖**：`@/plugins/types`（`PluginContext`）、`./CloudPage`、`./icon.svg`。

## `src/plugins/builtin/cloud/CloudPage.tsx`

**文件职责**：`/cloud` 云端签到页面（经 `PluginPageHost` 的 `{ pluginId, pageId, api }` props 渲染），排版面向不了解云服务机制的用户：未登录时先展示「三步简介」引导卡；已登录后顶部为「快速上手」卡（上传数据 / 打开自动签到 / 勾选角色三态进度，未完成步骤可一键滚动定位）。自托管地址、健康探测明细、会话信息（用户 ID、过期时间）、上传细节（协议授权态、修订、凭据状态列表）与「删除云端数据」全部收进「云服务连接」卡的**高级设置**折叠区；账户卡仅保留自定义头像（`user.avatarUrl` 拼接 `config.baseUrl`，未上传或加载失败时隐藏；该头像为用户自传、仅用于 Cloud 服务，与森空岛账号头像/角色头像无关）、邮箱、显示名、自动签到开关与退出；上传卡精简为最近上传时间 + 通俗授权说明 + 上传按钮。管理 Turnstile 登录/注册、同意书与客户端上传、登录后本地/云端数据同步（覆盖云端或覆盖本地）、签到总览、角色云端签到开关与历史详情。**不支持手动签到**；所有提示统一通过 `pushGlobalAlert` / `addMessage` 进入消息队列，不使用内联 `GlassAlert`。所有请求经 `src/utils/cloudService.ts` 转发到后端 22 个 `cloud_*` 命令；不在页面保存密码与 token。页面在角色卡片与历史卡片之间渲染 `<GachaSyncSection />`（抽卡记录同步分区）。

**导出**：`export default function CloudPage()`（CloudPage.tsx:158）。

**主要依赖**：
- `react`（`useCallback` / `useEffect` / `useRef` / `useState` / `ReactNode`）、`react-i18next`（`useTranslation`）、`@tauri-apps/plugin-opener`（`openUrl`）
- UI：`@/components/ui/glass`（`GlassAlertDialogCompound` as `GlassAlertDialog` / `GlassButton` / `GlassCard` / `GlassCheckbox` / `GlassChip` / `GlassChipTone` / `GlassInput` / `GlassModal` / `GlassSelect` / `GlassSwitch`）、`@/components/page-header`（`PageHeader`）
- 通知：`@/components/ui/global-alert`（`pushGlobalAlert`，写入 `messageStore` 队列）
- 图标：`@/components/ui/app-icon`（`AlertTriangleIcon` / `CheckIcon` / `ChevronDownIcon` / `ChevronLeftIcon` / `ChevronRightIcon` / `CloudIcon` / `GlobeIcon` / `InfoIcon` / `LoadingIcon` / `LogInIcon` / `LogOutIcon` / `RefreshIcon` / `ServerIcon` / `UploadIcon`）、`@/components/icons`（`AccountIcon` / `CalendarIcon` / `ExternalLinkIcon` / `SearchIcon` / `TrashIcon` / `UsersIcon`）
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
| 渲染：简介/状态/引导/各卡片 | :815+ | 未登录：`intro` 简介卡 + 登录/注册；已登录：`guide` 三步引导卡（`guideDone` 后隐藏）、账户卡（自定义头像/邮箱/显示名/自动签到/退出）、上传卡（授权 + 上传，删除按钮移入高级区）、「云服务连接」卡（`advancedOpen` 折叠：自托管地址、健康信息、会话信息、上传细节与删除云端数据）、签到总览（无手动签到按钮）、角色、`<GachaSyncSection />`、历史记录与删除/详情弹窗 |

**备注**：
- 调用命令（均经 `cloudService.ts`）：`cloud_get_config`、`cloud_set_base_url`、`cloud_health`、`cloud_register`、`cloud_login`、`cloud_logout`、`cloud_me`、`cloud_update_me`、`cloud_get_data`、`cloud_upload_data`、`cloud_delete_data`、`cloud_get_overview`、`cloud_list_roles`、`cloud_update_role`、`cloud_sync_status`、`cloud_sync_overwrite_local`、`cloud_list_checkins`、`cloud_get_checkin`；`GachaSyncSection` 额外调用 `cloud_gacha_roles`、`cloud_gacha_upload`、`cloud_gacha_download`、`cloud_gacha_sync`。
- 无手动签到按钮与 `cloud_create_checkin` 调用；签到仅由服务端 Cron 执行。
- 所有成功/失败/校验错误提示都经 `pushGlobalAlert` 进入消息队列，页面不渲染内联 `GlassAlert`。
- 文案全部来自 `cloud_page.*`（`src/locales/{zh,en}/translation.json`）；页面描述已精简，新增 `cloud_page.intro.*`（简介卡）、`cloud_page.status_bar.*`（云服务连接卡与高级区标题）、`cloud_page.guide.*`（三步引导）与 `cloud_page.upload.last_upload_never`。

## `src/plugins/builtin/cloud/GachaSyncSection.tsx`

**文件职责**：云端页面的「抽卡记录同步」分区（`export function GachaSyncSection()`，约 530 行）。登录后挂载即调用 `cloudGachaRoles` 拉取本地角色与云端摘要清单；每个角色展示昵称/角色 ID、游戏标签、授权状态（未授权时禁用同步与上传）、本地记录数/最近同步时间、云端版本（`v{revision}`）/记录数/来源（`client` 上传或 `web` 网页同步）/更新时间，并提供「对比同步」「上传」「下载」三个操作（下载在云端 `cloudRevision > 0` 时可用）。分区头部下方有「自动同步」设置（关闭 / 自动同步云端 / 自动同步本地），持久化在配置键 `cloud_gacha_auto_sync`；非关闭时，角色列表加载完成后对每个 `localAvailable && authorized` 的角色**依次**执行 `cloudGachaSync(roleKey, preference)`，不弹任何确认（每个挂载周期只跑一轮，`autoSyncStarted` ref 守卫）。操作完成后在角色卡片内展示结果：模式标签、`newer` 判定、当 `authority !== newer`（即方向偏好在冲突/分歧时生效）时额外展示 `authority_*` 提示标签、新增/更新/移除/保留/未变化统计（`merge` 累加角色与武器记录），以及冲突明细（`kind`、`seqId`、`resolution` 标签、差异字段，最多展示 12 条，标题显示总数与截断提示）。

**导出**：`GachaSyncSection`（GachaSyncSection.tsx:136）。

**主要依赖**：`react`（`useCallback` / `useEffect` / `useRef` / `useState` / `ReactNode`）、`react-i18next`、`@/components/ui/glass`（`GlassButton` / `GlassCard` / `GlassChip` / `GlassChipTone`）、`@/components/ui/global-alert`（`pushGlobalAlert`）、`@/components/ui/app-icon`（`DownloadIcon` / `LoadingIcon` / `RefreshIcon` / `UploadIcon`）、`@/components/icons`（`GachaIcon`）、`@/utils/configService`（`getConfig` / `setConfig`，键 `cloud_gacha_auto_sync`）、`@/utils/cloudService`（`cloudGachaRoles` / `cloudGachaUpload` / `cloudGachaDownload` / `cloudGachaSync` 及类型）。

### 内部结构与行号

| 区间/符号 | 位置 | 说明 |
| --- | --- | --- |
| `AUTO_SYNC_CONFIG_KEY` | :36 | 配置键 `cloud_gacha_auto_sync`（`"off"` / `"cloud"` / `"local"`） |
| `formatMs` / `formatIsoTime` | :50 / :63 | 毫秒时间戳 / ISO 时间按当前语言格式化 |
| `mergeStats` | :76 | 把 `CloudGachaMergeResult` 汇总为新增/更新/移除/保留/未变化计数（角色 + 武器） |
| `conflictsOf` | :102 | 取同步响应中 `merge.conflicts` 或 `conflicts`，截取前 12 条并返回总数/截断标记 |
| `loadRoles` | :152 | 调 `cloudGachaRoles`，挂载时与刷新按钮触发 |
| `runAction` | :168 | 依次调用上传/下载/同步（同步可带 `preference`）；成功后写入 `outcomes[roleKey]`、`pushGlobalAlert` 并静默刷新列表 |
| 自动同步副作用 | :206 | 配置读取完成 + 列表加载后，非 `off` 时对可操作角色逐个执行带偏好的对比同步，每挂载周期一次 |
| `renderOutcome` | :220 | 渲染单次操作结果卡片（模式、`newer` 判定、`authority_*` 偏好生效标签、统计、冲突明细） |
| 自动同步设置行 | :349+ | 三态按钮（primary/tertiary），点击即 `setConfig` 持久化 |
| 角色行与操作按钮 | :400+ | 角色信息与统计、三个操作按钮（`busyKey` 控制加载与禁用） |
| 文案 | `cloud_page.gacha.*` | 结果模式 `result_mode_*`、判定 `newer_*`、偏好生效 `authority_*`、自动同步设置 `auto_sync_*`、冲突 `conflict_*`、统计 `stat_*` 等中英文文案 |

**备注**：`cloudGachaRoles` 需要已登录的云端会话（未登录时由 `CloudPage` 不渲染该分区）；后端 `gacha_sync` 已做冲突检测与覆盖策略——某一边明显更新时始终新覆盖旧（偏好被绕过），仅在冲突/分歧（`conflicts` 非空或双向各有独有记录）时按 `preference` 决定权威侧，分区仅负责展示与触发。

## `src/components/cloud/turnstile-widget.tsx`

**职责**：桌面端 Cloudflare Turnstile 显式渲染组件（`action` 为 `login` / `register`）。动态按需加载 Turnstile 脚本，按 `siteKey` / `action` / `theme` 渲染 widget，回调 token/过期/超时/错误；卸载或键变化时移除 widget。

**导出**：`TurnstileWidget`（turnstile-widget.tsx:57）、`TurnstileWidgetProps`（类型）。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `loadTurnstileScript` | turnstile-widget.tsx:29 | 单例 `scriptPromise` 复用脚本加载；失败重置以便重试 |
| `TurnstileWidgetProps` | :48 | `siteKey`、`action: "login" \| "register"`、`theme?`、`onToken(token)`、`onError?` |
| `TurnstileWidget` | :57 | 回调 ref 保存最新回调；effect 依赖 `[siteKey, action, theme]`；加载失败时通过 `addMessage` 入队通知（tag `cloud:turnstile-load`），不渲染内联错误；容器保持 `min-h-[65px]` |

**备注**：Turnstile 令牌单次有效（服务端约 300s）；提交失败后父页面通过 `resetTurnstile` 递增 `key` 重建组件获取新 token。`siteKey` 来自 `/api/v1/health` 的 `turnstile.siteKey`，`turnstile.enabled=false` 时不渲染该组件。
