# 云端签到插件与 Turnstile 组件 — 功能参考

> 逐行精读源码生成。行号基于当前工作区版本，仅用于快速定位。

## `src/plugins/builtin/cloud/index.tsx`

**职责**：内置插件 `cloud` 的入口。导出 `manifest`、`readme` 并在 `apply(ctx)` 中注册**两个页面**：

| 页面 | id / path | kind | order | 组件 |
| --- | --- | --- | --- | --- |
| 概览 | `cloud` / `/cloud` | `page`（缺省） | 120 | `CloudPage` |
| 设置 | `cloud-settings` / `/cloud/settings` | `settings` | 121 | `CloudSettingsPage` |

两页均支持游戏 `endfield` / `arknights`。`apply(ctx)` 还会经 `ctx.effect(() => startAutoSyncLoop())` 注册**后台自动同步循环**（启用方向偏好后每 10 分钟向服务器同步一轮抽卡记录，插件停用即清理）。`manifest`（version `1.1.0`）含作者 `mon3tr-dev`、中英文名称/介绍、主页、`./icon.svg` 图标与 **`settingsPageId: "cloud-settings"`**——插件管理页据此在卡片上渲染「打开设置」按钮（`findPluginSettingsPage(info.id, info.manifest.settingsPageId)`）。`kind: "settings"` 的页面不进侧栏导航（registry 强制 `nav: false`），统一登记在「设置 → 插件设置」。图标 `icon.svg` 为透明背景、云朵 + 对勾描边线稿，描边使用 EndProtocol logo 配色渐变（`#4338ca → #6366f1 → #a78bfa`）。导航与路由均由插件系统动态生成（`navKey = plugin:cloud:cloud`）。

**文件**：`index.tsx`、`CloudPage.tsx`、`CloudSettingsPage.tsx`、`GachaSyncModal.tsx`、`CheckinRolesModal.tsx`、`badges.tsx`、`widgets.tsx`、`chart.tsx`、`shared.ts`、`syncStore.ts`、`icon.svg`。

**导出**：`manifest`、`readme`、`apply(ctx)`。

**主要依赖**：`@/plugins/types`（`PluginContext`）、`./CloudPage`、`./CloudSettingsPage`、`./icon.svg`。

## `src/plugins/builtin/cloud/CloudPage.tsx`

**文件职责**：`/cloud` 概览仪表盘（经 `PluginPageHost` 的 `{ pluginId, pageId, api }` props 渲染）。设计原则是「提炼信息」：只展示聚合结果与快捷操作，明细下钻到 modal，复杂配置全部移到 `/cloud/settings`。未登录时渲染：简介卡（`cloud_page.intro.*`）+ 登录/注册卡（Turnstile）+「高级配置」引导卡（跳设置页）。已登录后为 **bento 栅格**（`grid grid-cols-1 lg:grid-cols-12 gap-4`）：

| 区块（栅格占位） | 内容 |
| --- | --- |
| 今日签到（col-span-7） | echarts **环形图**汇总角色状态（成功/已签/失败/待签/未托管，颜色取 `CHECKIN_COLOR`），中心叠加「今日完成 / 已托管」计数；扇区可点击（`checkinEvents`）下钻 `CheckinRolesModal`；下方四枚可点击 `StatTile` 同效；底部为下次任务倒计时与活动任务进度条 |
| 账号摘要（col-span-5） | 头像/显示名/邮箱、`cloudEnabled` 与已上传徽标、今日主任务/重试计数、入口按钮（设置页 / 数据同步） |
| 抽卡记录同步（col-span-5） | 小号环形图 + 按状态可点击列表（`GACHA_STATE_COLOR`），点击带初始筛选打开 `GachaSyncModal`；「管理」按钮 |
| 任务趋势（col-span-7） | 最近 10 次已完成任务（`TREND_RUN_LIMIT`）的堆叠柱（成功/已签/失败），点击柱体打开任务详情 modal |
| 最近任务（col-span-12） | 最近 5 条运行记录按钮（类型/状态徽标 + 计数 + 相对时间）→ 详情 modal |

其余：顶部服务状态条（健康 chip + 「服务地址在设置页」链接 + 打开网页控制台）；`user && !user.dataUploadedAt` 时展示上传引导横幅（跳设置页）；登录/注册（`TurnstileWidget`，成功后 `refreshCloudSession()`）、登录后自动 `promptSync(true)`（每会话一次）、本地/云端数据差异 modal（覆盖云端/覆盖本地 + 同意勾选，覆盖本地后派发 `accountChanged`）。`activeRun` 存在时每 2.5s 轮询。**不支持手动签到**；所有提示统一经 `pushGlobalAlert` / `addMessage` 进入消息队列。**本页不再内嵌任何配置表单**（自托管地址、会话明细、上传授权、删除数据、账号开关全在 `CloudSettingsPage`）。

**导出**：`export default function CloudPage()`（CloudPage.tsx:92）。

**主要依赖**：
- `react`、`react-i18next`、`react-router-dom`（`useNavigate` 跳 `/cloud/settings`）、`@tauri-apps/plugin-opener`（`openUrl`）
- UI：`@/components/ui/glass`（`GlassButton` / `GlassCard` / `GlassCheckbox` / `GlassChip` / `GlassInput` / `GlassModal`）、`@/components/ui/page-header`、`@/components/ui/global-alert`
- 图表：`./chart`（`EChart` / `cssVar` / `useThemeTick`）、`echarts` 类型 `EChartsOption`（三个 option memo 显式标注泛型，trend 为 `EChartsOption | null`）
- 本插件模块：`./syncStore`（`useCloudSession` / `useGachaSyncStore` / `refreshCloudSession` / `refreshGachaRoles` / `GACHA_SYNC_STATES` / `type GachaSyncState`）、`./shared`（`CHECKIN_COLOR` / `GACHA_STATE_COLOR` / `formatCountdown` / `formatRelative` / `formatTime` / `runStatusTone` 等）、`./widgets`（`InfoTile` / `StatTile` / `CheckinStatusChip` / `SectionHeading`）、`./CheckinRolesModal`、`./GachaSyncModal`
- 业务：`@/components/cloud/turnstile-widget`、`@/utils/cloudService`（`cloudGetOverview` / `cloudListCheckins` / `cloudHealth` / `cloudLogin` / `cloudRegister` / `cloudSyncStatus` / `cloudSyncOverwriteLocal` / `cloudUploadData` 及类型）、`@/utils/logger`

### 内部结构与行号

| 区间/符号 | 位置 | 说明 |
| --- | --- | --- |
| `TREND_RUN_LIMIT` | CloudPage.tsx:82 | 趋势图取最近 10 次任务 |
| `EmptyChart` | :84 | 图表空态占位 |
| `CloudPage` 状态声明 | :92-140 | health / overview / runs / 登录表单 / Turnstile / 同步差异 / modal 开关 / `syncPromptedRef` / `activeRun` 轮询定时器 |
| 初始化 effect | :141 | 首读 `cloudHealth` + `refreshCloudSession()`；已登录时 `loadAccountData()` 并 `promptSync(true)` |
| `loadAccountData` | :145 | `Promise.all(cloudGetOverview, cloudListCheckins({limit:10}))` + `refreshGachaRoles()`；失败入队 |
| `promptSync` | :155 | `cloudSyncStatus` 比较本地/云端；有差异开差异 modal（自动检查每会话只弹一次） |
| `refreshAll` | :176 | 重载账号数据（含抽卡 store） |
| activeRun 轮询 / 会话同步 effect | :186-:232 | 任务运行中 2.5s 轮询 overview；登录态变化刷新会话 |
| `handleAuthSubmit` | :233 | Turnstile 校验后登录/注册；成功后 `refreshCloudSession()` + 加载数据 |
| `handleSyncConfirm` | :301 | 覆盖云端 `cloudUploadData` / 覆盖本地 `cloudSyncOverwriteLocal`（随后派发 `accountChanged`） |
| `handleOpenRun` | :346 | `cloudGetCheckin(runId)` 打开任务详情 modal |
| `openRoles` / `openGacha` | :358 / :363 | 带初始筛选打开下钻 modal |
| `checkinSegments` / `checkinOption` / `checkinEvents` | :385 / :432 / :467 | 环形图数据（含「未托管」段 = total − cloudSignEnabled）、`EChartsOption`、扇区点击映射 |
| `gachaSegments` / `gachaOption` / `gachaEvents` | :477 / :488 / :515 | 抽卡同步环形图（按 `GACHA_SYNC_STATES` 计数） |
| `trendRuns` / `trendOption` | :529 / :534 | 已完成任务倒序堆叠柱；x 轴标签 `MM-DD`（retry 加 `·R`） |
| 渲染 | :647+ | 状态条 :647、未上传横幅 :902、今日签到 :925、账号 :1017、抽卡 :1109、趋势 :1173、最近任务 :1193；modal：角色 :1246、抽卡 :1254、任务详情 :1261、数据差异 :1393 |

**备注**：
- 调用命令（均经 `cloudService.ts`）：`cloud_get_config`、`cloud_health`、`cloud_register`、`cloud_login`、`cloud_logout`（设置页）、`cloud_get_overview`、`cloud_list_checkins`、`cloud_get_checkin`、`cloud_sync_status`、`cloud_sync_overwrite_local`、`cloud_upload_data`。
- 无手动签到按钮与 `cloud_create_checkin` 调用；签到仅由服务端 Cron 执行。
- 提示全部经 `pushGlobalAlert` 进入消息队列，页面不渲染内联 `GlassAlert`。
- 文案：`cloud_page.*`，本次新增 `cloud_page.overview.*`（仪表盘）、`cloud_page.settings.*`（设置页）、`cloud_page.badge.*`（徽标）与 `cloud_page.gacha.modal_title` / `filter_all` / `state_*` / `no_local_short` / `view_result`。

## `src/plugins/builtin/cloud/CloudSettingsPage.tsx`

**文件职责**：`/cloud/settings` 独立设置页（`kind: "settings"`，从「设置 → 插件设置」或概览/徽标 flyout 进入）。以 `SectionHeading` 分四段，复杂配置全部集中于此：

1. **服务器连接**：自托管地址输入（保存 `cloud_set_base_url` / 测试 `cloudHealth(target)` / 恢复默认），健康探测 `InfoTile`（版本、协议、Turnstile、任务计划），会话信息（用户 ID、token 过期时间）；未登录时仅显示此段 + 登录引导卡。
2. **账号偏好**：头像预览、显示名保存（`cloudUpdateMe`）、`cloudEnabled` 总开关（`GlassSwitch`）、退出登录。
3. **数据上传与授权**：授权要点列表 + `GlassCheckbox` 同意（`CONSENT_VERSION`）、`cloudUploadData({consent:true, consentVersion})`、数据摘要 `InfoTile`（修订号、最近上传时间、账号/角色数）、账户凭据状态徽标列表、「删除云端数据」（`GlassAlertDialog` 二次确认）。
4. **抽卡记录同步策略**：自动同步三态按钮（off/cloud/local，写配置键 `cloud_gacha_auto_sync`）、五种同步状态计数徽标（`GACHA_STATE_COLOR` 着色）、刷新与「管理同步明细」（打开 `GachaSyncModal`）。进入本页 / 切换方向即刻调 `runAutoSyncOnce()` 静默同步一轮；周期性同步由插件激活时注册的后台循环负责（每 10 分钟，见 `startAutoSyncLoop`），无需停留在云端页面。

**导出**：`export default function CloudSettingsPage()`（CloudSettingsPage.tsx:67）。

**主要依赖**：`react`、`react-i18next`、`react-router-dom`（返回 `/cloud`）、`@/components/ui/glass`（含 `GlassSwitch` / `GlassCheckbox` / `GlassAlertDialog` / `GlassChip`）、`@/components/ui/page-header`（返回按钮 `ChevronLeftIcon`）、`@/utils/cloudService`（`cloudGetConfig` / `cloudSetBaseUrl` / `cloudHealth` / `cloudMe` / `cloudGetData` / `cloudUpdateMe` / `cloudLogout` / `cloudUploadData` / `cloudDeleteData` 及类型）、`./syncStore`（`useCloudSession` / `useGachaSyncStore` / `useAutoSyncPreference` / `refreshCloudSession` / `refreshGachaRoles` / `GACHA_SYNC_STATES`）、`./shared`、`./widgets`、`./GachaSyncModal`。

### 内部结构与行号

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| 状态声明 | :67-97 | config / baseUrlInput / health(+error) / user / me / data / consent / 删除确认 / gacha modal |
| `applyUser` | :99 | 用户信息写入 state 与 `useCloudSession` 快照 |
| `loadHealth` / `loadAccountData` | :105 / :117 | 健康探测；`cloudGetConfig` + `cloudMe` + `cloudGetData` 并 `refreshCloudSession()` |
| 自动同步 effect | :157-164 | 进入设置页或切换方向偏好后立即调 `runAutoSyncOnce()` 静默同步一轮（`autoSyncRunMode` ref 只对新模式触发；在途去重与后台循环共享） |
| `saveBaseUrl` / `handleTestHealth` | :173 / :209 | 保存自托管地址（会话可能被后端吊销时同步清本地）/ 测试连通性 |
| `handleLogout` | :224 | `cloudLogout` + 重载配置 + `refreshCloudSession()` |
| `handleSaveName` / `handleToggleCloudEnabled` | :248 / :260 | `cloudUpdateMe` 显示名 / 自动签到总开关 |
| `handleUpload` / `handleDeleteData` | :273 / :297 | 同意校验后上传 / 删除云端数据 |
| `credentialLabel` / `credentialTone` | :314 / :320 | 账户凭据状态 → 标签与色调 |
| 渲染分区 | :367 / :520 / :614 / :747 | 服务器连接 / 账号偏好 / 数据上传与授权 / 抽卡同步策略 |

**备注**：文案 `cloud_page.settings.*`；页面标题经 `PageHeader`（`cloud_page.settings.title` + `desc`，返回按钮 `cloud_page.settings.back`）。所有登录态变化都经 `refreshCloudSession()` 广播给概览与徽标。

## `src/plugins/builtin/cloud/syncStore.ts`

**文件职责**：模块级共享 store（`useSyncExternalStore`），让概览、设置页、抽卡 modal、宿主页徽标共用同一份数据与在途请求，不依赖组件树。

**导出**（行号）：
- `GachaSyncState`（:25）= `localNewer | remoteNewer | upToDate | never | unauthorized`；`GACHA_SYNC_STATES`（:32）固定展示顺序
- `AutoSyncMode`（:40）= `off | cloud | local`；`AUTO_SYNC_CONFIG_KEY`（:43）= `cloud_gacha_auto_sync`
- `gachaSyncStateOf(role)`（:45）：`CloudGachaRoleSummary` → 同步状态（先查 `authorized`/`localAvailable`，再比较 `localRevision` 与 `cloudRevision` 与 `lastSyncAt`）
- `GachaSyncSummary`（:55）/ `summarizeGachaRoles(roles)`（:60）：`byState` 计数 + `pending`（localNewer+remoteNewer）
- `refreshGachaRoles()`（:108）：调 `cloudGachaRoles`，in-flight promise 去重；失败记录 error
- `useGachaSyncStore()`（:142）：`{loaded, loading, error, roles, outcomes, summary, runAction(action, role, preference?), roleFor(roleKey)}`；`runAction` 调 `cloudGachaUpload/Download/Sync`、写入 `outcomes[roleKey]`、`pushGlobalAlert` 并静默重拉列表
- `useAutoSyncPreference()`（:188）：读写 `ConfigService` 键 `cloud_gacha_auto_sync`
- `AUTO_SYNC_INTERVAL_MS`（:208）= 10 分钟；`runAutoSyncOnce()`（:214）：登录 + 偏好非 off 时对 `localAvailable && authorized` 的角色逐个 `cloudGachaSync(roleKey, mode)`，结果静默写入 `outcomes`（不弹全局提示），结束后重拉摘要并派发 `gachaCloudSynced`；模块级在途去重
- `startAutoSyncLoop()`（:250）：插件激活时经 `ctx.effect` 注册——启动 30s 后跑首轮，之后每 `AUTO_SYNC_INTERVAL_MS` 一次；返回清理函数（插件停用即停表）
- `refreshCloudSession()`（:217）/ `useCloudSession()`（:233）：`cloudGetConfig` 快照 `{loaded, config, user, loggedIn}`，供所有云端 UI 共享登录态
- `GachaOutcome`（:74）：单次操作结果 `{roleKey, action, payload, finishedAt, error?}`

**主要依赖**：`react`（`useSyncExternalStore` / `useCallback` / `useEffect` / `useMemo`）、`@/utils/cloudService`（`cloudGachaRoles` 等与类型）、`@/utils/configService`、`@/components/ui/global-alert`。

## `src/plugins/builtin/cloud/shared.ts`

**文件职责**：无 React 依赖的格式化工具与配色常量。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `formatTime` / `formatMsTime` | :5 / :18 | ISO 字符串 / 毫秒时间戳按语言格式化 |
| `formatRelative` | :32 | 相对时间（超 7 天退回日期） |
| `formatCountdown` | :52 | 距下次任务的倒计时文本 |
| `checkinStatusTone` / `runStatusTone` | :68 / :77 | 状态 → `GlassChipTone` |
| `GACHA_STATE_COLOR` | :85 | 五种抽卡同步状态的图表/圆点色 |
| `CHECKIN_COLOR` | :94 | success/already/failed/pending/disabled 图表色 |

## `src/plugins/builtin/cloud/chart.tsx`

**文件职责**：echarts 声明式封装（模块化注册 `echarts/core`：PieChart/BarChart + Tooltip/Legend/Grid + CanvasRenderer）。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `cssVar(name, fallback)` | :24 | 读取 CSS 变量当前值（图表取主题色） |
| `useThemeTick()` | :30 | 监听 window `themeChange` 计数，驱动 option 随主题重算 |
| `EChart({option, className, style, onEvents})` | :44 | `setOption(option, true)` 全量替换；ResizeObserver + rAF 自适应；事件按 `eventNames` 稳定键重绑，处理函数经 ref 转发避免实例重建 |

## `src/plugins/builtin/cloud/widgets.tsx`

**文件职责**：cloud 插件的小型展示件。`InfoTile`（:8，标签+值+图标）、`StatTile`（:35，可点击统计块，传 `onClick` 渲染 button，带 `active` 描边）、`CheckinStatusChip`（:77，`cloud_page.status.*` 标签）、`SectionHeading`（:92，图标+标题+描述+右侧插槽）；再导出 `GlassChipTone` 类型。

## `src/plugins/builtin/cloud/GachaSyncModal.tsx`

**文件职责**：抽卡同步明细下钻 modal（替代旧 `GachaSyncSection.tsx`，后者已删除）。顶部五枚可点击 `StatTile` 状态筛选（全部/本地更新/远端更新/已同步/未同步/不可同步，`cloud_page.gacha.state_*`）+ 自动同步方向按钮（`useAutoSyncPreference`）；角色行显示昵称/游戏/状态圆点（`GACHA_STATE_COLOR`）/本地与云端修订，操作为同步/上传/下载（`store.runAction`，busy 行内转圈）；每行可展开 `OutcomePanel`：结果模式（`result_mode_*`）、`newer_*` / `authority_*` 判定、`mergeStats` 统计（角色+武器新增/更新/移除/保留/未变化）、冲突明细（`conflict_kind_*` / `conflict_resolution_*`，最多 12 条 `CONFLICT_DISPLAY_LIMIT`）。下载/同步成功后派发 `gachaCloudSynced` 事件通知抽卡分析页重载本地记录。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `CONFLICT_DISPLAY_LIMIT` | :28 | 冲突明细展示上限 12 |
| `mergeStats` | :30 | `CloudGachaMergeResult` → `stat_*` 计数列表 |
| `conflictsOf` | :56 | 截取冲突列表与截断标记 |
| `resolutionTone` / `outcomeChips` | :85 / :91 | 冲突解决策略色调；操作结果 → 标题 key/统计/色调 |
| `OutcomePanel` | :121 | 单次结果展开面板 |
| `GachaSyncModal({open,onOpenChange,initialFilter})` | :194 | 主体（读 `useGachaSyncStore`） |
| `stateTone` | :474 | 同步状态 → 徽标色调 |

## `src/plugins/builtin/cloud/CheckinRolesModal.tsx`

**文件职责**：签到角色明细下钻 modal。状态筛选（`RoleStatusFilter`，:26，由概览环形图/StatTile 带入初始值）、关键字搜索（300ms 防抖）、游戏 `GlassSelect` 筛选、分页（`PAGE_SIZE = 20`，:24）、每行 `GlassSwitch` 切换角色 `cloudSign`（`cloudUpdateRole`，成功后回调 `onChanged` 刷新概览）。

**导出**：`CheckinRolesModal({open,onOpenChange,initialStatus,onChanged})`（:32）、`RoleStatusFilter`（类型，:26）。

## `src/plugins/builtin/cloud/badges.tsx`

**文件职责**：注入宿主页面的云端状态徽标（本次新增的跨页面集成点）。因 `GlassTooltip` 是 pointer-events-none，自带 **`HoverFlyout`**（:47）：hover 180ms 延迟关闭、外部 pointerdown 关闭、无 hover 能力时点击开合；面板进出场按站内小浮层标准播 `lg-float-in-sm` / `lg-float-out-sm`（关闭后保持挂载 200ms 播完退出动画再卸载，同 feed-comment-composer）。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `BadgePill` | :140 | 徽标胶囊：直接复用站内 `GlassChip`（soft / sm / `GlassChipTone` 语义色），不自绘胶囊样式；状态圆点/图标作为 children 传入 |
| `GachaSyncBadge({game, roleId})` | :165 | **注入抽卡分析页头部**：按 `${game}:${roleId}` 从 `useGachaSyncStore` 解析角色，展示同步状态（含待同步数 `localNewer+remoteNewer`）；flyout 提供该角色 同步/上传/下载、自动同步方向切换、跳 `/cloud/settings` 与 `/cloud`；未登录显示 `cloud_off` 胶囊；会话未就绪显示 loading 胶囊 |
| `CloudCheckinBadge({overview, cloudEnabled})` | :387 | **注入签到页头部**：托管开/关/今日有失败三态胶囊；flyout 展示成功/已签/失败迷你统计、待签数、下次任务倒计时与入口按钮 |
| `useCloudCheckinSummary()` | :476 | 等 `useCloudSession().loaded` 后懒加载 `cloudGetOverview`，返回 `{overview, cloudEnabled, ready}`；未登录不请求 |

**主要依赖**：`@/hooks/useMediaQuery`（hover 能力探测）、`@/utils/cloudService`、`./syncStore`、`./shared`、`@/components/ui/glass`、图标来自 `@/components/ui/app-icon` 与 `@/components/icons`。

## 宿主页面注入点（非本目录文件）

- `src/pages/gacha-records.tsx`：头部操作区第一个元素为 `<GachaSyncBadge game={game ?? "endfield"} roleId={roleId} />`；监听 window `gachaCloudSynced` 事件，收到后重载当前角色的本地记录（`loadSaved` / `loadWeaponSaved` / `loadAkCategories`）。
- `src/pages/attendance.tsx`：头部右侧批量签到按钮旁渲染 `<CloudCheckinBadge>`（数据来自 `useCloudCheckinSummary()`）。

## `src/components/cloud/turnstile-widget.tsx`

**职责**：桌面端 Cloudflare Turnstile 显式渲染组件（`action` 为 `login` / `register`）。动态按需加载 Turnstile 脚本，按 `siteKey` / `action` / `theme` 渲染 widget，回调 token/过期/超时/错误；卸载或键变化时移除 widget。

**导出**：`TurnstileWidget`（turnstile-widget.tsx:57）、`TurnstileWidgetProps`（类型）。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `loadTurnstileScript` | turnstile-widget.tsx:29 | 单例 `scriptPromise` 复用脚本加载；失败重置以便重试 |
| `TurnstileWidgetProps` | :48 | `siteKey`、`action: "login" \| "register"`、`theme?`、`onToken(token)`、`onError?` |
| `TurnstileWidget` | :57 | 回调 ref 保存最新回调；effect 依赖 `[siteKey, action, theme]`；加载失败时通过 `addMessage` 入队通知（tag `cloud:turnstile-load`），不渲染内联错误；容器保持 `min-h-[65px]` |

**备注**：Turnstile 令牌单次有效（服务端约 300s）；提交失败后父页面通过 `resetTurnstile` 递增 `key` 重建组件获取新 token。`siteKey` 来自 `/api/v1/health` 的 `turnstile.siteKey`，`turnstile.enabled=false` 时不渲染该组件。
