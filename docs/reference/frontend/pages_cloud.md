# 云服务插件与 Turnstile 组件 — 功能参考

> 逐行精读源码生成。行号基于当前工作区版本，仅用于快速定位。

## `src/plugins/builtin/cloud/index.tsx`

**职责**：内置插件 `cloud` 的入口。导出 `manifest`、`readme` 并在 `apply(ctx)` 中注册**两个页面**：

| 页面 | id / path | kind | order | 组件 |
| --- | --- | --- | --- | --- |
| 概览 | `cloud` / `/cloud` | `page`（缺省） | 120 | `CloudPage` |
| 设置 | `cloud-settings` / `/cloud/settings` | `settings` | 121 | `CloudSettingsPage` |

两页均支持游戏 `endfield` / `arknights`。`apply(ctx)` 还会经 `ctx.effect(() => startAutoSyncLoop())` 注册**后台自动循环**（档案自动上传 + 抽卡实时/周期同步：启动 30s 后首轮、每 10 分钟兜底、本地数据变化即时补跑；插件停用即清理）。`manifest`（version `1.2.0`，显示名「云服务 / Cloud Services」）含作者 `mon3tr-dev`、中英文名称/介绍、主页、`./icon.svg` 图标与 **`settingsPageId: "cloud-settings"`**——插件管理页据此在卡片上渲染「打开设置」按钮（`findPluginSettingsPage(info.id, info.manifest.settingsPageId)`）。`kind: "settings"` 的页面不进侧栏导航（registry 强制 `nav: false`），统一登记在「设置 → 插件设置」。图标 `icon.svg` 为透明背景、云朵 + 对勾描边线稿，描边使用 EndProtocol logo 配色渐变（`#4338ca → #6366f1 → #a78bfa`）；viewBox 收紧至描边包围盒（`21 -4 238 238`），使侧栏视觉尺寸与其他导航图标一致。导航与路由均由插件系统动态生成（`navKey = plugin:cloud:cloud`）。`readme` 描述当前行为：首次上传后档案自动上传、协议一次同意、抽卡实时同步 + 分歧弹窗裁决。

**文件**：`index.tsx`、`CloudPage.tsx`、`CloudSettingsPage.tsx`、`GachaSyncModal.tsx`、`CheckinRolesModal.tsx`、`badges.tsx`、`widgets.tsx`、`chart.tsx`、`shared.ts`、`syncStore.ts`、`agreement.ts`、`AgreementModal.tsx`、`GachaConflictHost.tsx`、`icon.svg`。

**导出**：`manifest`、`readme`、`apply(ctx)`。

**主要依赖**：`@/plugins/types`（`PluginContext`）、`./CloudPage`、`./CloudSettingsPage`、`./icon.svg`。

## `src/plugins/builtin/cloud/CloudPage.tsx`

**文件职责**：`/cloud` 概览仪表盘（经 `PluginPageHost` 的 `{ pluginId, pageId, api }` props 渲染）。设计原则是「提炼信息」：只展示聚合结果与快捷操作，明细下钻到 modal，复杂配置全部移到 `/cloud/settings`。未登录时渲染：简介卡（`cloud_page.intro.*`）+ 登录/注册卡（Turnstile）+「高级配置」引导卡（跳设置页）。已登录后为 **bento 栅格**（`grid grid-cols-1 lg:grid-cols-12 gap-4`）：

| 区块（栅格占位） | 内容 |
| --- | --- |
| 今日签到（col-span-7） | echarts **环形图**汇总角色状态（成功/已签/失败/待签/未托管，颜色取 `CHECKIN_COLOR`），中心叠加「今日完成 / 已托管」计数；扇区可点击（`checkinEvents`）下钻 `CheckinRolesModal`；下方四枚可点击 `StatTile` 同效；底部为下次任务倒计时与活动任务进度条 |
| 账号摘要（col-span-5） | 头像为按钮（悬停显相机角标，点击打开 `AvatarUploadModal` 本地上传/移除头像）、显示名/邮箱、`cloudEnabled` 与已上传徽标、今日主任务/重试计数、入口按钮（设置页 / 数据同步） |
| 抽卡记录同步（col-span-5） | 小号环形图 + 按状态可点击列表（`GACHA_STATE_COLOR`），点击带初始筛选打开 `GachaSyncModal`；「管理」按钮 |
| 任务趋势（col-span-7） | 最近 10 次已完成任务（`TREND_RUN_LIMIT`）的堆叠柱（成功/已签/失败），点击柱体打开任务详情 modal |
| 最近任务（col-span-12） | 最近 5 条运行记录按钮（类型/状态徽标 + 计数 + 相对时间）→ 详情 modal |

其余：顶部服务状态条（健康 chip + 「服务地址在设置页」链接 + 打开网页控制台）；`user && !user.dataUploadedAt` 时展示上传引导横幅（跳设置页）；登录/注册（`TurnstileWidget`，成功后 `refreshCloudSession()` + `loadAccountData()` 并静默触发 `runAutoUploadOnce()` / `runAutoSyncOnce()`，**登录后不再自动弹差异提醒**）；本地/云端数据差异 modal 仅由手动「数据同步」入口打开（覆盖云端/覆盖本地；协议已一次同意时显示 `sync.consent_granted` + `AgreementLink` 而非重复勾选，覆盖云端走 `cloudUploadData({auto:true})`，无差异返回 `skipped` 提示「本地与云端一致」；覆盖本地后派发 `accountChanged`）；监听 `cloudProfileAutoUploaded` 事件自动 `refreshAll`。`activeRun` 存在时每 2.5s 轮询。**不支持手动签到**；所有提示统一经 `pushGlobalAlert` / `addMessage` 进入消息队列。**本页不再内嵌任何配置表单**（自托管地址、会话明细、上传授权、删除数据、账号开关全在 `CloudSettingsPage`）。

**导出**：`export default function CloudPage()`（CloudPage.tsx:95）。

**主要依赖**：
- `react`、`react-i18next`、`react-router-dom`（`useNavigate` 跳 `/cloud/settings`）、`@/stores/inAppBrowser`（`openInAppBrowser` 内置浏览器打开云端网页）
- UI：`@/components/ui/glass`（`GlassButton` / `GlassCard` / `GlassCheckbox` / `GlassChip` / `GlassInput` / `GlassModal`）、`@/components/ui/page-header`、`@/components/ui/global-alert`
- 图表：`./chart`（`EChart` / `cssVar` / `useThemeTick`）、`echarts` 类型 `EChartsOption`（三个 option memo 显式标注泛型，trend 为 `EChartsOption | null`）
- 本插件模块：`./syncStore`（`useCloudSession` / `useGachaSyncStore` / `refreshCloudSession` / `refreshGachaRoles` / `runAutoSyncOnce` / `runAutoUploadOnce` / `CLOUD_PROFILE_AUTO_UPLOADED_EVENT` / `GACHA_SYNC_STATES` / `type GachaSyncState`）、`./shared`（`CHECKIN_COLOR` / `GACHA_STATE_COLOR` / `formatCountdown` / `formatRelative` / `formatTime` / `runStatusTone` 等）、`./widgets`（`InfoTile` / `StatTile` / `CheckinStatusChip` / `SectionHeading`）、`./CheckinRolesModal`、`./GachaSyncModal`、`./AvatarUploadModal`、`./AgreementModal`（`AgreementLink`）
- 业务：`@/components/cloud/turnstile-widget`、`@/utils/cloudService`（`cloudGetOverview` / `cloudListCheckins` / `cloudHealth` / `cloudLogin` / `cloudRegister` / `cloudSyncStatus` / `cloudSyncOverwriteLocal` / `cloudUploadData` / `cloudGetSessionToken` 及类型）、`@/utils/logger`

### 内部结构与行号

| 区间/符号 | 位置 | 说明 |
| --- | --- | --- |
| `TREND_RUN_LIMIT` | CloudPage.tsx:85 | 趋势图取最近 10 次任务 |
| `CLOUD_DASHBOARD_TOKEN_KEY` / `buildDashboardTokenScript` | :88 / :94 | 注入脚本常量与构造函数；键名必须与 endprotocol-cloud `dashboard/src/api.ts` 的 `TOKEN_KEY` 一致（跨仓库契约） |
| `EmptyChart` | :100 | 图表空态占位 |
| `CloudPage` 状态声明 | :108-158 | health / overview / runs / 登录表单 / Turnstile / 同步差异 / modal 开关 / `activeRun` 轮询定时器 |
| 初始化 effect | :156 起 | 首读 `cloudHealth` + `refreshCloudSession()`；已登录时 `loadAccountData()`（**不再自动 `promptSync`**） |
| `loadAccountData` | :160 | `Promise.all(cloudGetOverview, cloudListCheckins({limit:10}))` + `refreshGachaRoles()`；失败入队 |
| `promptSync` | :170 | `cloudSyncStatus` 比较本地/云端；有差异开差异 modal（仅手动入口调用） |
| `refreshAll` | :186 | 重载账号数据（含抽卡 store） |
| activeRun 轮询 / 会话与自动上传事件 effect | :196-:245 | 任务运行中 2.5s 轮询 overview；监听 `CLOUD_PROFILE_AUTO_UPLOADED_EVENT` → `refreshAll(true)` |
| `handleAuthSubmit` | :246 | Turnstile 校验后登录/注册；成功后 `refreshCloudSession()` + `loadAccountData()` + `runAutoUploadOnce()` / `runAutoSyncOnce()` |
| `handleOpenDashboard` | :305 | 已登录时 `cloudGetSessionToken()` 取会话令牌，`openInAppBrowser(base, { script })` 在目标源加载完成后注入写站点 localStorage 并刷新，免网页端再次登录；未登录或取令牌失败则直接打开 |
| `consentAlreadyGranted` | :335 | `user.consentGranted && consentVersion` 与服务端版本一致 → 差异 modal 不再要求勾选 |
| `handleSyncConfirm` | :341 | 覆盖云端 `cloudUploadData({consent:true, consentVersion, auto:true})`（`skipped` → 一致提示）/ 覆盖本地 `cloudSyncOverwriteLocal`（随后派发 `accountChanged`） |
| `handleOpenRun` | :397+ | `cloudGetCheckin(runId)` 打开任务详情 modal |
| `checkinSegments` / `checkinOption` / `checkinEvents` | :390 起 | 环形图数据（含「未托管」段 = total − cloudSignEnabled）、`EChartsOption`、扇区点击映射 |
| `gachaSegments` / `gachaOption` / `gachaEvents` | :480 起 | 抽卡同步环形图（按 `GACHA_SYNC_STATES` 计数） |
| `trendRuns` / `trendOption` | :530 起 | 已完成任务倒序堆叠柱；x 轴标签 `MM-DD`（retry 加 `·R`） |
| 渲染 | :620+ | 状态条、未上传横幅、今日签到、账号、抽卡、趋势、最近任务；modal：角色、抽卡、任务详情、数据差异（含 `AgreementLink` / `consent_granted`） |

**备注**：
- 调用命令（均经 `cloudService.ts`）：`cloud_get_config`、`cloud_health`、`cloud_register`、`cloud_login`、`cloud_logout`（设置页）、`cloud_get_overview`、`cloud_list_checkins`、`cloud_get_checkin`、`cloud_sync_status`、`cloud_sync_overwrite_local`、`cloud_upload_data`、`cloud_get_session_token`。
- 无手动签到按钮与 `cloud_create_checkin` 调用；签到仅由服务端 Cron 执行。
- 提示全部经 `pushGlobalAlert` 进入消息队列，页面不渲染内联 `GlassAlert`。
- 文案：`cloud_page.*`，本次新增 `cloud_page.overview.*`（仪表盘）、`cloud_page.settings.*`（设置页）、`cloud_page.badge.*`（徽标）、`cloud_page.gacha.modal_title` / `filter_all` / `state_*` / `no_local_short` / `view_result`，以及 `cloud_page.agreement.*`（协议弹窗）、`cloud_page.consent.*`（一次同意）、`cloud_page.conflict.*`（冲突裁决弹窗）、`cloud_page.sync.consent_granted`、`cloud_page.upload.auto_*` / `in_sync`、`cloud_page.gacha.result_mode_conflict` / `stat_local_only` / `stat_remote_only` / `conflict_resolve_hint` / `conflict_resolution_pending` / `auto_sync_on` / `auto_sync_off`。协议正文不在 translation.json，见 `agreement.ts`。

## `src/plugins/builtin/cloud/CloudSettingsPage.tsx`

**文件职责**：`/cloud/settings` 独立设置页（`kind: "settings"`，从「设置 → 插件设置」或概览/徽标 flyout 进入）。以 `SectionHeading` 分四段，复杂配置全部集中于此：

1. **服务器连接**：自托管地址输入（保存 `cloud_set_base_url` / 测试 `cloudHealth(target)` / 恢复默认），健康探测 `InfoTile`（版本、协议、Turnstile、任务计划），会话信息（用户 ID、token 过期时间）；未登录时仅显示此段 + 登录引导卡。
2. **账号偏好**：头像预览、显示名保存（`cloudUpdateMe`）、`cloudEnabled` 总开关（`GlassSwitch`）、退出登录。
3. **数据上传与授权**：授权要点列表（含 `AgreementLink` 协议弹窗入口）；**协议一次同意**——`consentAlreadyGranted`（`user.consentGranted` 且版本一致）时显示「已同意 {{version}}」徽标 + 不再重复询问提示，否则才渲染 `GlassCheckbox`；`cloudUploadData({consent:true, consentVersion, auto:true})`（无差异 `skipped` → `upload.in_sync` 提示）、数据摘要 `InfoTile`（修订号、最近上传时间、账号/角色数）、账户凭据状态徽标列表、**档案自动上传 `GlassSwitch`**（配置键 `cloud_auto_upload`，默认开；开启即补跑一轮 `runAutoUploadOnce()`）、「删除云端数据」（`GlassAlertDialog` 二次确认）。
4. **抽卡记录同步**：**开/关 `GlassSwitch`**（配置键 `cloud_gacha_auto_sync`，`off | on`，旧值 `cloud`/`local` 由 `normalizeAutoSyncMode` 迁移为 `on`；不再有方向三按钮），开启即刻 `runAutoSyncOnce()`；五种同步状态计数徽标（`GACHA_STATE_COLOR` 着色）与「管理同步明细」（打开 `GachaSyncModal`）。进入本页（已登录时）静默跑一轮 `runAutoUploadOnce()` + `runAutoSyncOnce()`；周期兜底与本地变化实时触发由后台循环负责（见 `startAutoSyncLoop`），无需停留在云端页面。

**导出**：`export default function CloudSettingsPage()`（CloudSettingsPage.tsx:70）。

**主要依赖**：`react`、`react-i18next`、`react-router-dom`（返回 `/cloud`）、`@/components/ui/glass`（含 `GlassSwitch` / `GlassCheckbox` / `GlassAlertDialog` / `GlassChip`）、`@/components/ui/page-header`（返回按钮 `ChevronLeftIcon`）、`@/utils/cloudService`（`cloudGetConfig` / `cloudSetBaseUrl` / `cloudHealth` / `cloudMe` / `cloudGetData` / `cloudUpdateMe` / `cloudLogout` / `cloudUploadData` / `cloudDeleteData` 及类型）、`./syncStore`（`useCloudSession` / `useGachaSyncStore` / `useAutoSyncPreference` / `useAutoUploadPreference` / `runAutoSyncOnce` / `runAutoUploadOnce` / `refreshCloudSession` / `refreshGachaRoles` / `GACHA_SYNC_STATES`）、`./AgreementModal`（`AgreementLink`）、`./shared`、`./widgets`、`./GachaSyncModal`。

### 内部结构与行号

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| 状态声明 | :70-100 | config / baseUrlInput / health(+error) / user / me / data / consent / 删除确认 / gacha modal |
| `consentAlreadyGranted` | :102 | 一次同意判定（granted + 版本一致） |
| `applyUser` | :108 | 用户信息写入 state 与 `useCloudSession` 快照 |
| `loadHealth` / `loadAccountData` | :114 / :126 | 健康探测；`cloudGetConfig` + `cloudMe` + `cloudGetData` 并 `refreshCloudSession()` |
| 进入页面自动处理 effect | :167 | 已登录挂载时 `runAutoUploadOnce()` + `runAutoSyncOnce()`（在途去重与后台循环共享） |
| `saveBaseUrl` / `handleTestHealth` | :173 / :209 | 保存自托管地址（会话可能被后端吊销时同步清本地）/ 测试连通性 |
| `handleLogout` | :224 | `cloudLogout` + 重载配置 + `refreshCloudSession()` |
| `handleSaveName` / `handleToggleCloudEnabled` | :248 / :260 | `cloudUpdateMe` 显示名 / 自动签到总开关 |
| `handleUpload` / `handleDeleteData` | :273 / :308 | 一次同意校验后 `cloudUploadData({auto:true})`（`skipped` → 一致提示，`applyUser` 刷新）/ 删除云端数据 |
| `credentialLabel` / `credentialTone` | :325 / :331 | 账户凭据状态 → 标签与色调 |
| 渲染分区 | :378 / :531 / :625 / :796 | 服务器连接 / 账号偏好 / 数据上传与授权（自动上传开关 :741 附近）/ 抽卡同步开关（:810 附近） |

**备注**：文案 `cloud_page.settings.*`；页面标题经 `PageHeader`（`cloud_page.settings.title` + `desc`，返回按钮 `cloud_page.settings.back`）。所有登录态变化都经 `refreshCloudSession()` 广播给概览与徽标。

## `src/plugins/builtin/cloud/syncStore.ts`

**文件职责**：模块级共享 store（`useSyncExternalStore`），让概览、设置页、抽卡 modal、宿主页徽标共用同一份数据与在途请求，不依赖组件树。

**导出**（行号）：
- `GachaSyncState`（:26）= `localNewer | remoteNewer | upToDate | never | unauthorized`；`GACHA_SYNC_STATES`（:33）固定展示顺序
- `AutoSyncMode`（:41）= `off | on`；`AUTO_SYNC_CONFIG_KEY`（:44）= `cloud_gacha_auto_sync`、`AUTO_UPLOAD_CONFIG_KEY`（:46）= `cloud_auto_upload`；`normalizeAutoSyncMode`（:49）把旧方向值 `cloud`/`local` 一律视为 `on`
- `gachaSyncStateOf(role)`（:53）：`CloudGachaRoleSummary` → 同步状态（先查 `authorized`/`localAvailable`，再比较两侧最近同步时刻）
- `GachaSyncSummary`（:63）/ `summarizeGachaRoles(roles)`（:68）：`byState` 计数
- `GachaAction`（:80）/ `GachaOutcome`（:82）：`{action, payload}` 记入 `outcomes[roleKey]`
- `refreshGachaRoles()`（:116）：调 `cloudGachaRoles`，in-flight promise 去重；失败记录 error
- `useGachaSyncStore()`（:150）：`{loaded, loading, error, roles, outcomes, summary, runAction(action, role, preference?), roleFor(game, roleId)}`；`runAction` 返回 `{ok, error?, payload?}`（payload 为原始响应，调用方据此判 `mode: conflict`），写入 `outcomes` 并静默重拉列表
- `useAutoSyncPreference()`（:203）：读写 `cloud_gacha_auto_sync`（`off | on`）
- `useAutoUploadPreference()`（:222）：读写 `cloud_auto_upload`，默认开（仅显式 `false` 关闭）
- 事件常量：`AUTO_SYNC_INTERVAL_MS`（:242）= 10 分钟；`GACHA_LOCAL_RECORDS_CHANGED_EVENT`（:245）= `gachaLocalRecordsChanged`（gacha-records 页本地写入后派发）、`GACHA_SYNC_CONFLICT_EVENT`（:247）= `gachaSyncConflict`（GachaConflictHost 监听）、`CLOUD_PROFILE_AUTO_UPLOADED_EVENT`（:249）= `cloudProfileAutoUploaded`（CloudPage 监听刷新）
- `GachaConflictEventDetail`（:251）/ `notifyGachaSyncConflict(role, response)`（:260）：冲突详情（roleKey/昵称/仅本地/仅云端/字段冲突数）派发全局事件
- `runAutoSyncOnce()`（:281）：登录 + `on` 时对 `localAvailable && authorized` 的角色逐个 `cloudGachaSync(roleKey, null)`；`mode: conflict` → `notifyGachaSyncConflict`（不写入），实际同步 → 派发 `gachaCloudSynced`；结果静默写入 `outcomes`；模块级在途去重 + 排队补跑
- `runAutoUploadOnce()`（:336）：门控为登录 + 已同意 + 已完成过首次上传 + 自动开关未关；`cloudUploadData({consent:true, consentVersion, auto:true})`，后端 `skipped` 静默、真实上传后 `refreshCloudSession()` 并派发 `cloudProfileAutoUploaded`；同样的在途去重模式
- `startAutoSyncLoop()`（:382）：插件激活时经 `ctx.effect` 注册——启动 30s 后跑首轮（上传 + 同步各一轮），之后每 `AUTO_SYNC_INTERVAL_MS` 兜底；监听 `gachaLocalRecordsChanged` 与 `accountChanged`（1.5s 防抖即时补跑）；返回清理函数
- `refreshCloudSession()`（:425）/ `useCloudSession()`（:441）：`cloudGetConfig` 快照 `{loaded, config}`，供所有云端 UI 共享登录态

**主要依赖**：`react`（`useSyncExternalStore` / `useCallback` / `useEffect` / `useMemo`）、`@/utils/cloudService`（`cloudGachaRoles` 等与类型）、`@/utils/configService`、`@/utils/logger`。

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

**文件职责**：抽卡同步明细下钻 modal。**操作只有「同步」**（不再有上传/下载按钮）：`runSync(role, preference?)` 经 `store.runAction("sync", ...)`，`mode: conflict` 时弹 warning 提示并展开该行 `OutcomePanel` 供就地裁决（以云端为准/以本地为准 → 带 `preference` 重跑），其余模式成功后派发 `gachaCloudSynced`。顶部状态摘要可点击过滤 + **自动同步开/关 `GlassSwitch`**（`off | on`，开启即刻 `runAutoSyncOnce()`）。`OutcomePanel`：结果模式（`result_mode_*`，含 `result_mode_conflict`）、`newer_*` / `authority_*` 判定、`mergeStats` 统计与 conflict 模式的 `stat_local_only` / `stat_remote_only`、冲突明细（`conflict_kind_*` / `conflict_resolution_*`，`pending` 为 danger 色，最多 12 条 `CONFLICT_DISPLAY_LIMIT`）。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `CONFLICT_DISPLAY_LIMIT` | GachaSyncModal.tsx:26 | 冲突明细展示上限 12 |
| `mergeStats` | :28 | `CloudGachaMergeResult` → `stat_*` 计数列表 |
| `conflictsOf` | :54 | 截取冲突列表与截断标记 |
| `resolutionTone` / `outcomeChips` | :83 / :90 | 冲突解决策略色调（`pending` → danger）；操作结果 → 标题 key/统计/色调 |
| `OutcomePanel({outcome,onResolve,resolving})` | :126 | 单次结果展开面板；`mode: conflict` 且传入 `onResolve` 时渲染就地裁决按钮 |
| `GachaSyncModal({open,onOpenChange,initialFilter})` | :230 | 主体（读 `useGachaSyncStore` / `useAutoSyncPreference`） |
| `stateTone` | :499 | 同步状态 → 徽标色调 |

## `src/plugins/builtin/cloud/AvatarUploadModal.tsx`

**文件职责**：本地头像上传弹窗。选图（JPEG/PNG/WebP，≤20 MB）→ 方形裁剪舞台（拖拽平移、滚轮/滑杆缩放 1×–4×、重置、三分参考线、白底补色）→ canvas 输出 256×256 JPEG（质量 0.9，所见即所得的 canvas 预览）→ 服务端启用 Turnstile 时须先完成动作 `avatar` 验证 → `cloudUploadAvatar`（base64 经 IPC 提交）。已有头像时提供「移除头像」（`cloudRemoveAvatar`）。成功派发 `addMessage`（tag `cloud:avatar`）并回调 `onChanged` 刷新会话。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `OUTPUT_SIZE` / `MAX_SOURCE_BYTES` / `MIN_ZOOM` / `MAX_ZOOM` | AvatarUploadModal.tsx:18-22 | 256 输出、20 MB 选图上限、缩放范围 |
| `blobToBase64` | :35 | Data URL 去前缀取纯 base64 |
| `AvatarUploadModal({isOpen,onClose,siteKey,hasAvatar,onChanged})` | :55 | 主体；`siteKey=null` 表示 Turnstile 未启用 |
| `cover` / `scale` / `clampOffset` / `applyZoom` | :84 / :85 / :131 / :145 | 短边铺满基准缩放与平移钳制（图片始终盖满裁剪框） |
| `handleFile` | :154 | 校验类型/大小、`createImageBitmap` 取尺寸并留存位图；换图后递增 `turnstileKey` 重建验证 |
| `drawCrop(canvas, size)` | :215 | 按 stage 实测边长换算视口→源图矩形，绘制到任意 canvas（导出与预览共用） |

**备注**：`invoke` 命令：`cloud_upload_avatar`、`cloud_remove_avatar`；配置来源：`/api/v1/health` 的 `turnstile.siteKey`（CloudPage 传入）；关闭与卸载时释放 object URL 与 ImageBitmap；上传失败（含 Turnstile 校验失败）清空 token 并重建 widget。i18n 命名空间 `cloud_page.avatar.*`。

## `src/plugins/builtin/cloud/agreement.ts`

**文件职责**：云端数据处理协议**全文**（中文/英文各一份完整十节文档：处理范围与数据类别、目的、自动化处理行为、存储与安全、第三方接口、自动上传与同步边界、保留与删除、用户权利、协议变更、责任限制）。协议是法务文本而非 UI 字符串，**刻意不放进 translation.json**，按语言由 `getCloudAgreement(language)` 选取。**`CLOUD_AGREEMENT_VERSION` 必须与服务端 `endprotocol-cloud/src/db.ts` 的 `DEFAULT_CONSENT_VERSION` 保持一致**（改协议 = 同步改版本号，服务端会据此要求重新同意）。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `CLOUD_AGREEMENT_VERSION` | agreement.ts:9 | `"2026-12-27"` |
| `AgreementSection` / `AgreementDocument` | :11 / :17 | 章节（heading/paragraphs/bullets）与整份文档类型 |
| `zh` / `en` | :25 / :110 | 两种语言全文 |
| `getCloudAgreement(language)` | :195 | zh 以外均回退英文 |

## `src/plugins/builtin/cloud/AgreementModal.tsx`

**文件职责**：协议查看弹窗。`AgreementModal({open,onOpenChange})` 用 `GlassModal`（lg / scroll outside）渲染 `agreement.ts` 文档：标题 + 版本/生效日期、可滚动正文（`max-h-[62vh]`，编号章节）、底部关闭按钮。**`AgreementLink({className})`** 是超链接入口按钮（`text-primary hover:underline`，文案 `cloud_page.agreement.link_text`），自带 `useState` 管理弹窗开关——CloudPage 差异 modal、设置页授权要点、上传引导等处直接嵌入，无需宿主管理状态。

**导出**：`AgreementModal`（AgreementModal.tsx:10）、`AgreementLink`（:75）。

## `src/plugins/builtin/cloud/GachaConflictHost.tsx`

**文件职责**：全局冲突裁决弹窗（挂载于 `src/provider.tsx`，独立于任何页面）。监听 `gachaSyncConflict` 事件（后台自动同步或徽标 flyout 同步遇到 `mode: conflict` 时派发），按 `roleKey` 去重排队、一次展示一个：角色昵称 + 「未写入」warning 徽标 + 说明 + 三枚计数块（仅本地/仅云端/字段冲突），底部「稍后处理 / 以本地为准 / 以云端为准」；裁决调用 `cloudGachaSync(roleKey, preference)`，成功后 `refreshGachaRoles()` 并派发 `gachaCloudSynced`，结果以 `pushGlobalAlert` 提示。

**导出**：`GachaConflictHost()`（GachaConflictHost.tsx:19）。

## `src/plugins/builtin/cloud/CheckinRolesModal.tsx`

**文件职责**：签到角色明细下钻 modal。状态筛选（`RoleStatusFilter`，:26，由概览环形图/StatTile 带入初始值）、关键字搜索（300ms 防抖）、游戏 `GlassSelect` 筛选、分页（`PAGE_SIZE = 20`，:24）、每行 `GlassSwitch` 切换角色 `cloudSign`（`cloudUpdateRole`，成功后回调 `onChanged` 刷新概览）。

**导出**：`CheckinRolesModal({open,onOpenChange,initialStatus,onChanged})`（:32）、`RoleStatusFilter`（类型，:26）。

## `src/plugins/builtin/cloud/badges.tsx`

**文件职责**：注入宿主页面的云端状态徽标。因 `GlassTooltip` 是 pointer-events-none，自带 **`HoverFlyout`**（:41）：hover 180ms 延迟关闭、外部 pointerdown 关闭、无 hover 能力时点击开合；面板进出场按站内小浮层标准播 `lg-float-in-sm` / `lg-float-out-sm`（关闭后保持挂载 200ms 播完退出动画再卸载，同 feed-comment-composer）。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `BadgePill` | :134 | 徽标胶囊：直接复用站内 `GlassChip`（soft / sm / `GlassChipTone` 语义色），不自绘胶囊样式；状态圆点/图标作为 children 传入 |
| `GachaSyncBadge({game, roleId})` | :159 | **注入抽卡分析页头部**：按 `${game}:${roleId}` 从 `useGachaSyncStore` 解析角色，展示同步状态（含待同步数 `localNewer+remoteNewer`）；flyout 提供该角色**同步**单一操作（`store.runAction("sync", role, null)`；`mode: conflict` → `notifyGachaSyncConflict` 交给全局弹窗裁决）、自动同步开关状态文本（`auto_sync_on/off`）、跳 `/cloud/settings` 与 `/cloud`；未登录显示 `cloud_off` 胶囊；会话未就绪显示 loading 胶囊 |
| `CloudCheckinBadge({overview, cloudEnabled})` | :352 | **注入签到页头部**：托管开/关/今日有失败三态胶囊；flyout 展示成功/已签/失败迷你统计、待签数、下次任务倒计时与入口按钮 |
| `useCloudCheckinSummary()` | :441 | 等 `useCloudSession().loaded` 后懒加载 `cloudGetOverview`，返回 `{overview, cloudEnabled, ready}`；未登录不请求 |

**主要依赖**：`@/hooks/useMediaQuery`（hover 能力探测）、`@/utils/cloudService`（类型）、`./syncStore`（含 `notifyGachaSyncConflict`）、`./shared`、`@/components/ui/glass`、图标来自 `@/components/ui/app-icon`。

## 宿主页面注入点（非本目录文件）

- `src/provider.tsx`：全局挂载 `<GachaConflictHost />`（与 `AnnouncementHost` 并列），后台循环在任何页面发现分歧都能弹窗裁决。
- `src/pages/gacha-records.tsx`：头部操作区第一个元素为 `<GachaSyncBadge game={game ?? "endfield"} roleId={roleId} />`；监听 window `gachaCloudSynced` 事件，收到后重载当前角色的本地记录（`loadSaved` / `loadWeaponSaved` / `loadAkCategories`）；本地同步成功后若 `newRecords > 0` 派发 `gachaLocalRecordsChanged`（约 :590），驱动云端插件自动同步循环即时补跑。
- `src/pages/attendance.tsx`：头部右侧批量签到按钮旁渲染 `<CloudCheckinBadge>`（数据来自 `useCloudCheckinSummary()`）。

## `src/components/cloud/turnstile-widget.tsx`

**职责**：桌面端 Cloudflare Turnstile 显式渲染组件（`action` 为 `login` / `register` / `avatar`）。动态按需加载 Turnstile 脚本，按 `siteKey` / `action` / `theme` 渲染 widget，回调 token/过期/超时/错误；卸载或键变化时移除 widget。

**导出**：`TurnstileWidget`（turnstile-widget.tsx:57）、`TurnstileWidgetProps`（类型）。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `loadTurnstileScript` | turnstile-widget.tsx:29 | 单例 `scriptPromise` 复用脚本加载；失败重置以便重试 |
| `TurnstileWidgetProps` | :48 | `siteKey`、`action: "login" \| "register" \| "avatar"`、`theme?`、`onToken(token)`、`onError?` |
| `TurnstileWidget` | :57 | 回调 ref 保存最新回调；effect 依赖 `[siteKey, action, theme]`；加载失败时通过 `addMessage` 入队通知（tag `cloud:turnstile-load`），不渲染内联错误；容器保持 `min-h-[65px]` |

**备注**：Turnstile 令牌单次有效（服务端约 300s）；提交失败后父页面通过 `resetTurnstile` 递增 `key` 重建组件获取新 token。`siteKey` 来自 `/api/v1/health` 的 `turnstile.siteKey`，`turnstile.enabled=false` 时不渲染该组件。
