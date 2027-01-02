# 前端入口与应用骨架 — 文件功能参考

> 逐文件精读源码生成。行号基于当前工作区版本，仅用于快速定位。

## `src/main.tsx`
**职责**：主窗口（index.html）的唯一入口。在渲染前从配置服务读取语言、主题、OOBE 完成状态与蒙版引导完成状态并应用（避免闪白/闪黑），随后挂载 React 应用（未完成 OOBE 时以 `needsOobe` 交由 `App` 先渲染引导流程；直接进入主界面但蒙版引导未完成时，渲染前先开启 `guidePreview` 示例数据预览，并以 `needsGuide` 传给 `App`），并在渲染后串行触发卡片注册、启动任务、更新检查（OOBE 期间推迟）、公告检查（OOBE 期间推迟）、托盘数据拉取等副作用；原生 HTML Splash 覆盖 React 启动与首屏初始数据加载。
**导出**：（无导出）
**主要依赖**：`react` / `react-dom/client` / `react-router-dom`（BrowserRouter）、`./App.tsx`、`./provider.tsx`、`./i18n`、`@/styles/globals.css`、`@/utils/configService`、`@/utils/theme`（`applyThemeColor`、`applyThemeMode`、`resolveThemeColor` 及类型 `ThemeColor`/`ThemeMode`）、`@/cards/startup-service`、`@/components/cards/registry/loader`、`@/utils/overlayScrollbar`、`@/utils/updateService`、`@/utils/announcementService`（`checkAnnouncements`）、`@/utils/logger`、`@/utils/logSettings`（`initLogSettings`）、`@/utils/trayService`（`refreshTrayUserData`）、`@/utils/backgroundSettings`、`@/utils/launcherService`、`@/utils/startupProgress`、`@/utils/splashSettings`（`applySplashDuration`、`loadSplashDuration`）、`@/utils/accountAvailability`（`loadAccountAvailability`）、`@/utils/platform`（`applyWindowEffectsSupport`）、`@/utils/oobe`（`OOBE_COMPLETED_KEY`、`OOBE_GUIDE_COMPLETED_KEY`）、`@/stores/guidePreview`（`setGuidePreviewActive`）。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `installCrashHandlers()` | main.tsx:39 | 在最前面安装全局 `error` / `unhandledrejection` / 后端崩溃 / API 熔断监听（`@/utils/crashReporting`） |
| `clearTimeout(window.__endprotocolBootTimer)` | main.tsx:42-43 | 取消 `index.html` 中「前端脚本未启动」的静态兜底计时器，并隐藏静态错误面板；随后把 `window.__endprotocolBootTimer` 置为 `undefined`，让 `index.html` 的早期错误监听停手（此后由 `installCrashHandlers` 的崩溃弹窗接管） |
| `setStartupPhase(12, …)` / `setStartupPhase(30, …)` | main.tsx:51 / 68 | 更新静态 Splash 的初始化阶段文案 |
| `applyWindowEffectsSupport()` | main.tsx:58 | 在 `setStartupPhase(12)` 之后、读配置之前把 `<html data-window-effects="native\|fallback">` 与 `<html data-window-radius="native\|self">` 写定：Windows/macOS 走系统 Acrylic/Vibrancy 与系统圆角，Linux（WebKitGTK）拿不到系统效果，`globals.css` 据此给 `body` 铺不透明底色、并把窗口用 `clip-path` 裁圆（见 [types_locales_styles.md](types_locales_styles.md)） |
| `armStartupTimeout()` | main.tsx:53 | 配置初始化前启动 45 秒启动看门狗，覆盖 IPC/配置读取永久挂起、React 未挂载的卡死场景 |
| `syncSilentLaunchConfig` | main.tsx:54 | 完整前端启动时将既有 localStorage 的游戏目录/渠道迁移到 `ConfigService` |
| 配置读取 + 主题应用 | main.tsx:89-114 | 并行读 `app.language`/`theme_mode`/`theme_color`/`theme_custom_colors`/`oobe_completed`/`oobe_guide_completed` 与 `loadBackgroundSettings()`/`loadAccountAvailability()`/`initLogSettings()`；`resolveThemeColor` 解析色板后依次 `applyThemeColor`、`applyThemeMode`（渲染前应用，避免闪白） |
| OOBE 门控标志 | main.tsx:118-119 | `needsOobe = savedOobeCompleted !== true`、`needsGuide = savedGuideCompleted !== true`（读取失败或非 `true` 均视为未完成），传给 `<App needsOobe={...} needsGuide={...} />` |
| 启动前示例预览预激活 | main.tsx:120-122 | `!needsOobe && needsGuide` 时在首帧渲染前调用 `setGuidePreviewActive(true)`，避免真实页面先挂载一轮并请求接口；OOBE 期间不开启（OOBE 账户步骤需要真实账户服务） |
| `ReactDOM.createRoot(...).render(...)` | main.tsx:126-134 | `StrictMode > BrowserRouter > Provider > App`（传入 `needsOobe` 与 `needsGuide`），挂载到 `#root` |
| `beginStartupTracking(...)` | main.tsx:122-125 | React 挂载后开始跟踪首屏请求 |
| 托盘数据刷新 | main.tsx:106-115 | 读 `tray_user_role_id` → `refreshTrayUserData(roleId)`（`@/utils/trayService`），本文件不再直接 `invoke` |
| `failStartup(...)` 调用 | main.tsx:118 | 初始化配置失败时显示错误详情（第二个参数为 `String(error)`），Splash 错误面板可导出诊断日志/打开日志目录/重载 |

**备注**：
- 主题逻辑已迁移：本文件原先自定义的 `ThemeMode`/`ThemeColor`/`PRESET_COLORS`/`findColors`/`applyThemeColor`/`applyThemeMode` 全部移到 `@/utils/theme`（见 [utils_services_a.md](utils_services_a.md)），`main.tsx` 只负责读配置并调用这些函数。
- 初始化读取的配置键：`app.language`、`theme_mode`、`theme_color`、`theme_custom_colors`、`oobe_completed`、`oobe_guide_completed`，并 `loadBackgroundSettings()` 与 `loadAccountAvailability()`（渲染前恢复上一轮的账户不可用状态，让首屏即显示正确状态）；语言未保存时按 `navigator.language` 以 `zh` 开头判定中/英；主题色默认 indigo、主题模式默认 `system`（均由 `@/utils/theme` 的默认常量兜底）。
- OOBE 门控：`oobe_completed` 不是 `true` 时 `needsOobe=true`，`App` 先渲染 `OobeFlow`（详见 [components_dialogs.md](components_dialogs.md) 与 [utils_services_b.md](utils_services_b.md)），关闭/完成后才挂载主界面；完成时由 `completeOobe()` 写入 `oobe_completed=true`、`oobe_version=1`、`oobe_completed_at`（ISO 时间）。
- 蒙版引导门控：`oobe_guide_completed` 不是 `true` 时 `needsGuide=true`；首次启动时 `needsOobe=true` 故此时不预激活示例预览，`App.handleOobeComplete` 在离开 OOBE 时再开启预览；若 OOBE 已完成而引导未完成，则由 `main.tsx` 在首帧渲染前预激活预览，布局层直接渲染 `GuideSamplePage`，不请求真实 API。
- `initLogSettings()` 在渲染前读取 `developer_mode` 与 `log_level`，未开启开发者模式时把前后端日志级别都限制为 INFO 及以上，并注册 `developerModeChange` 监听，后续切换立即生效。
- 前端启动时另外同步 localStorage 键 `launcher_install_path`、`launcher_channel` 至同名 app config 键，供之后的 `--silent --launch-game` 使用；同步失败经 logger 明确记录。
- 渲染结构：`StrictMode > BrowserRouter > Provider > App`，挂载到 `#root`（main.tsx:80-88）。
- 启动 Splash 在 `index.html` 中由静态 HTML/CSS + 内联动画脚本提前展示，**不加载用户自定义背景**：背景改为品牌色低对比径向渐变 + 极轻噪点（避免色带），浅色/深色主题各一套。Logo 用内联 SVG 矢量绘制（几何数据见 `@/utils/splashAnimation`），**垂直居中、水平偏左**（`left: 36%` + `translate(-50%,-50%)`，尺寸 `clamp(168px, 17vw, 232px)`），因此任何窗口尺寸下 Logo 都精确落在「居中偏左」的那个点上，等比不变形。右侧是 56px 的大字名称（渐变文字），名称**上方左对齐**是 24px 加粗的项目版本代号（`wafarin`，Segoe Print 手写体纯文字渐变，字距 `0.06em`，取自《终末地》华法琳的血液红→宝石蓝主色调），名称**右下角**是小字 `Powered By mon3tr-dev`；**右下角**是一个 26px 的**常转加载指示器** + 加载进度文字（指示器不表示具体进度，只表示「还在加载」）。
- Logo 动画沿用「线条作为遮罩 / 幕布」的手法：**填充层从第 0 帧就存在**（Logo 的真实轮廓，颜色取自 `src-tauri/icons/icon.png` 的蓝 `#346CE4` / 绿 `#20B080`），只被 `<mask>` 遮住；遮罩是 Logo 的**中心线**加粗描边 + `stroke-dashoffset` 扫掠，因此颜色是被连续「揭开」而非事后贴上；同一条中心线再画一段**骑在揭开前沿上的短弧细线**（横跨「已揭开/未揭开」的交界，因此它就是幕布边缘），跑在中心线上所以位于填充层内部，收尾时是「变细 + 降不透明度 + 融入填充」而非硬切消失。遮罩描边用**圆头帽**且中心线**不做任何外延**——圆帽本身就覆盖了楔形断口，这样扫掠正好从 Logo 中心起步，不会先在空白处画一段线。遮罩上的 `<feGaussianBlur>` 提供羽化（无 alpha 硬边与背景撕裂）。两块 Logo 沿各自分离轴**轻微反向平移**（3/128，约 2.3%，是位移而非整体缩放），与揭开**重叠**发生。细线的淡出与收拢的回落都落在核心入场**之内**，所以 Logo 播完时一切已经静止。
- ⚠️ **遮罩的 dash 间隔必须是 `1000 2000`，不能是 `1000 1000`**。路径长 1000（`pathLength="1000"`），所以「1000 亮 + 1000 暗」的图案每 2000 单位重复一次：在 `dashoffset=1000` 时**下一个 dash 正好落在路径终点上**，圆头帽就会在那一端画出一个楔形色块 —— 那正是外侧两端闪一下又消失的碎片（实测在 `dashoffset=1000` 时有 4429 个多余像素落在外侧端点）。把间隔拉长到 2000，下一个 dash 永远够不到路径终点，泄漏归零，而其它帧的行为完全不变。
- **揭开的缓动是 `easeInOutCubic`**，不是 `easeOutCubic`。`easeOutCubic` 会把大部分进度压在前 1/3 的时间里（x=0.33 时就已到 70%），哪怕把入场时长设成 3 秒，Logo 也只花约 1.2 秒就画完了，剩下 1.8 秒是「画完的 Logo 干站着」，看起来像卡住。`easeInOutCubic` 起步慢、中段快、收尾慢，位移在整段时间里铺开，看上去才是「一笔画完 3 秒」。名称入场仍用 `easeOutCubic`（它有明确的开始时刻，要利落）。
- **名称与右下角进度区的入场跑在同一条 rAF 时间轴上**（不是另起一套 Web Animations），阶段先后因此是显式的：名称在 **3000ms**（`NAME_START_MS`）开始入场、**5000ms** 播完（与 Logo 的最后 1000ms 重叠，读起来是「Logo 还在收尾，名字已经浮上来了」）；淡入 + 轻微上移 + 字距从 `0.18em` 收紧到 `-0.015em`（读起来像「字被写出来再落定」）；代号与名称同步淡入 + 轻微上移；署名比名称晚 150ms 淡入；右下角进度区比名称晚 100ms 淡入 + 上移。
- **细线（幕布边缘）是从零长出来的**：它的 dash 长度也纳入时间轴，起始为 0（什么都看不见），在最初 420ms 内长到 90 个单位。于是「线从 Logo 中心冒出来」是连续的，而不是啪地一下蹦出一截线头。`startupProgress.ts` 汇总启动任务、仪表板首载、角色数据 IPC 与公告/背景加载，在请求静稳 650ms 后**等动画末帧站住**再淡出 Splash（420ms crossfade）交给 React；初始化配置异常时保留 Splash 并显示错误文案与 `#startup-splash-error` 操作面板（导出诊断日志/打开日志目录/重新加载）；45 秒超时同样停止加载并展示未完成请求数。
- 渲染后的四个延时副作用：`loadAllCards()` 立即执行注册启动处理器（main.tsx:95），随后 `setTimeout 0` 调用 `CardStartupService.runAll()`（main.tsx:96-98）；`setTimeout 3000` 调用 `checkAndNotify()` 自动检查更新（仅在 `!needsOobe` 时执行，main.tsx:133-138；未完成 OOBE 时改由进入主界面后的 `<UpdateChecker>` 触发）；`setTimeout 4500` 调用 `checkAnnouncements()` 拉取运营公告（main.tsx:158-161，仅在 `!needsOobe` 时执行；urgent 弹窗由 `AnnouncementHost` 消费、info 进消息中心，详见 [`utils_services_b.md`](utils_services_b.md)）；`setTimeout 5000` 读取 `tray_user_role_id`，命中时调用 `refreshTrayUserData(trayRoleId)`（main.tsx:106-115）推送托盘数据。
- 托盘数据不再在本文件组装：字段映射（含 `accountLevel` 游戏账号等级）全部下沉到 `@/utils/trayService`（main.tsx:16），本文件只在启动后触发一次刷新，因此 `invoke`/`roleDataService`/`getAccounts` 已不再直接出现在此。
- 魔数：3000（更新检查延迟 ms）、4500（公告检查延迟 ms，保证 Splash 已收起）、5000（托盘数据拉取延迟 ms）、0（启动任务延迟 ms）；进度/主题色阶键名 50–900 为 Tailwind 风格约定；OOBE 期间不执行启动更新检查，避免引导页背后弹出更新提示。
- `index.html` 的启动动画遵循 `prefers-reduced-motion`（`reduced` 时揭开直接跳到末帧、不做收拢位移，名称与进度区直接显示；转圈动画放慢到 3s），静态启动文案先按浏览器语言显示，配置读取后切换为应用保存语言。另有 30 秒静态兜底计时器 `window.__endprotocolBootTimer`：若前端模块脚本未执行（加载/语法错误），静态展示「启动超时」与重新加载按钮；`main.tsx` 一旦执行即清除该计时器，改由 `armStartupTimeout` 的 45 秒看门狗接管。
- `index.html` 的启动动画**核心入场固定 3000ms**，默认总时长 3600ms（可配置 3000–6000ms，0 关闭）**只决定末帧停留多久**。配置是异步读到的（内联脚本先于 React 执行），若让总时长影响揭开过程，姗姗来迟的值就会造成跳变或变速；`setDuration(0)` 则立刻隐藏 Logo、名称与进度区并结束动画（相当于关闭启动动画）。
- 右下角的加载指示器是一个**纯 CSS 的常转圆环**（`@keyframes startup-splash-spin`，1.1s 匀速无限循环，一段 26/100 的短弧绕圆心旋转），**不表示具体进度**，因此既没有百分比读数，也不设 `role="progressbar"`（那会让读屏软件报一个假的百分比）。匀速旋转本就不是缓动驱动的，所以用 CSS animation 而不是 JS 时间轴。
- `index.html` 的 `<head>` 内联脚本除了按 `theme` 挂 `.dark`，还会写 **`<html data-narrow-layout="on|off">`**（判据与 `utils/platform.ts` 的 `isNarrowLayout()` 一致：仅 Android）。这次写入早于样式表首帧，避免先闪一帧桌面版式；`globals.css` 的 `narrow:` / `wide:` 变体只读这个属性。⚠️ **不要把它改成视口宽度判断**：桌面窗口拖窄时切进窄屏版式会让窗口既不能拖动也关不掉。
- `index.html` 末尾另有一个**模块求值阶段**的早期错误监听（捕获阶段 `error` + `unhandledrejection`）：`main.tsx` 之前抛出的错误（例如 vendor chunk 的 `Cannot set properties of undefined (setting 'Activity')`、资源加载失败）此时 `installCrashHandlers` 还没装上，界面只会停在「正在启动…」；该监听把首个未捕获错误（含 `file:line:col` 或失败的资源 URL）直接写进 `#startup-splash-error-detail` 并把状态文案改为「启动失败」，同时隐藏导出/打开日志按钮（此时后端尚未就绪）。`main.tsx` 把 `__endprotocolBootTimer` 置为 `undefined` 后该监听立即失效，不会与 React 侧崩溃弹窗重复报告。

## `src/App.tsx`
**职责**：定义应用的路由表（除 `/marketplace` 外全部包在 `DashboardLayout` 中；`/marketplace` 用 `FullscreenLayout` 渲染为独立全屏页），并初始化待办列表/每日重置调度；同时挂载路由恢复（记住/还原 `last_route`）与更新检查副作用。首次启动且未完成 OOBE 时（`needsOobe`）先单独渲染 `OobeFlow` 全窗口引导，完成后才挂载 `RouteRestore`/`UpdateChecker`/`AppGuide`/`Routes` 与待办初始化；引导未完成时（`needsGuide`）在 OOBE 完成切回主界面前先开启 `guidePreview` 示例预览；`AppGuide` 在主界面首次进入时播放一次蒙版高亮引导；`App` 同时监听 `OOBE_REPLAY_EVENT`（`replayOobe`），供开发者页重新进入 OOBE。各页面通过 `React.lazy` + 动态 `import()` 按路由分包加载（页面加载态由 `DashboardLayout` 内的 `Suspense` 承载；`/marketplace` 使用 `FullscreenLayout` 自带的 `Suspense`）。
**导出**：`AppProps`（App.tsx:80-85）、`export default App`（App.tsx:87-232）。
**主要依赖**：`react`（lazy/useState/useEffect/useRef）、`react-router-dom`（Route/Routes/useLocation/useNavigate）、动态导入的页面组件 `@/pages/{dashboard,settings,developer,account,characters,medals,attendance,gacha-records,todo,domain,spaceship,recruitment,building,game-data,plugins,marketplace}`（云端签到页由内置插件动态注册）、`@/layouts/dashboard`、`@/layouts/fullscreen`（`FullscreenLayout`，`/marketplace` 全屏外壳）、`@/components/oobe-flow`（`OobeFlow`）、`@/components/app-guide`（`AppGuide`）、`@/utils/configService`（getConfig/setConfig）、`@/utils/oobe`（`OOBE_REPLAY_EVENT`）、`@/utils/updateService`（checkAndNotify）、`@/stores/todoStore`（ensureTodoLoaded）、`@/stores/guidePreview`（setGuidePreviewActive）。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `ROUTES` | App.tsx:38-56 | 白名单路由数组 `["/", "/settings", "/account", "/characters", "/medals", "/attendance", "/gacha", "/todo", "/domain", "/spaceship", "/recruitment", "/building", "/game-data", "/developer", "/plugins", "/marketplace"]`，用于校验可恢复路径（另允许插件页面路径 `getPluginPageByPath`） |
| `DashboardPage`…`MarketplacePage` | App.tsx:21-36 | 由 `React.lazy(() => import("@/pages/..."))` 创建的路由级懒加载组件（不含云端签到，后者由内置插件 `cloud` 动态注册），仅在访问对应路由时拉取分包 |
| `RouteRestore` | App.tsx:44-65 | 无 UI 组件。首次 effect 读取 `last_route`，若在白名单内且与当前路径不同则 `navigate(savedPath, { replace: true })`；`restored` ref 防止恢复前就覆盖保存；路径变化后写回 `setConfig("last_route", pathname)` |
| `UpdateChecker` | App.tsx:67-77 | 无 UI 组件。用 `notified` ref 保证 `checkAndNotify()` 仅执行一次 |
| `AppProps`（export） | App.tsx:80-85 | `{ needsOobe?: boolean; needsGuide?: boolean }`——未完成 OOBE / 未完成蒙版引导标记，默认均为 `false` |
| `App` 初始化 effect | App.tsx:87-89 | `showOobe` 为假时调用 `ensureTodoLoaded()`，使每日列表在启动时可补做当天到期的重置；OOBE 期间不触发 |
| `App` OOBE 重播 effect | App.tsx:91-95 | 监听 window `OOBE_REPLAY_EVENT`（`"replayOobe"`），收到后 `setShowOobe(true)` 直接重新渲染 `OobeFlow`；完成后经 `onComplete` 返回原路由（`last_route` 保留） |
| `handleOobeComplete` | App.tsx:90-93 | 离开 OOBE 时若 `needsGuide` 为真先 `setGuidePreviewActive(true)`，再 `setShowOobe(false)`，保证主界面首帧即使用示例数据预览 |
| `App` OOBE 分支 | App.tsx:105-107 | `showOobe` 由 `needsOobe` 初始化；为真时返回 `<OobeFlow onComplete={handleOobeComplete} />`，不挂载路由/布局/更新检查 |
| `AppGuide` 挂载 | App.tsx:113 | 主界面首次进入时渲染蒙版高亮引导（读取 `oobe_guide_completed`；桌面 17 步、非 Windows 16 步、窄屏 14 步，引导中开启 `guidePreview` 示例预览、自动切换页面与视图模式，结束/跳过后还原原始路由与模式并关闭预览），完成后不再出现；另监听 `replayOobeGuide` 事件可手动重播 |
| `App`（default） | App.tsx:87-232 | 渲染 `<RouteRestore/>`、`<UpdateChecker/>`、`<AppGuide/>` 与 `<Routes>`；`<UpdateChecker>` 位于 `App.tsx:112` |
| 路由 `/` | App.tsx:107-114 | `DashboardLayout` 包 `DashboardPage` |
| 路由 `/settings` | App.tsx:115-122 | `DashboardLayout` 包 `SettingsPage` |
| 路由 `/account` | App.tsx:123-130 | `DashboardLayout` 包 `AccountPage` |
| 路由 `/characters` | App.tsx:131-138 | `DashboardLayout` 包 `CharactersPage` |
| 路由 `/medals` | App.tsx:139-146 | `DashboardLayout` 包 `MedalsPage` |
| 路由 `/attendance` | App.tsx:147-154 | `DashboardLayout` 包 `AttendancePage` |
| 路由 `/gacha` | App.tsx:155-162 | `DashboardLayout` 包 `GachaRecordsPage` |
| 路由 `/todo` | App.tsx:163-170 | `DashboardLayout` 包 `TodoPage`（`@/pages/todo`） |
| 路由 `/domain` | App.tsx:171-178 | `DashboardLayout` 包 `DomainPage`（`@/pages/domain`，区域信息独立页面） |
| 路由 `/spaceship` | App.tsx:179-186 | `DashboardLayout` 包 `SpaceshipPage`（`@/pages/spaceship`，帝江号独立页面） |
| 路由 `/recruitment` | App.tsx:187-194 | `DashboardLayout` 包 `RecruitmentPage`（`@/pages/recruitment`，公开招募独立页面，仅明日方舟） |
| 路由 `/building` | App.tsx:195-202 | `DashboardLayout` 包 `BuildingPage`（`@/pages/building`，基地数据独立页面，仅明日方舟） |
| 路由 `/game-data` | App.tsx:203-210 | `DashboardLayout` 包 `GameDataPage`（`@/pages/game-data`，游戏数据独立页面，仅明日方舟；页面专属、无卡片） |
| 路由 `/developer` | App.tsx:294-301 | `DashboardLayout` 包 `DeveloperPage` |
| 路由 `/plugins` | App.tsx:294-301 | `DashboardLayout` 包 `PluginsPage` |
| 路由 `/marketplace` | App.tsx:304-310 | `FullscreenLayout` 包 `MarketplacePage`（`@/pages/marketplace`，独立全屏插件市场页；**不走 `DashboardLayout`**，无应用侧边栏/底栏，靠自身左栏与顶栏导航） |

**备注**：
- 路由表（path → 页面）：`/`→dashboard、`/settings`→settings、`/account`→account、`/characters`→characters、`/medals`→medals、`/attendance`→attendance、`/gacha`→gacha-records、`/todo`→todo、`/domain`→domain、`/spaceship`→spaceship、`/recruitment`→recruitment、`/building`→building、`/game-data`→game-data、`/developer`→developer、`/plugins`→plugins、`/marketplace`→marketplace；插件贡献的数据栏目页面（含内置插件 `cloud` 的 `/cloud`）动态注册，未知路径由 `UnknownRouteFallback` 处理。
- 配置键 `last_route` 由 `RouteRestore` 读写；`ROUTES` 与上述路径必须同步维护。
- 分包策略：页面为路由级懒加载（`React.lazy`），页面 `Suspense` 边界位于 `layouts/dashboard.tsx` 的 `<main>` 内（`/marketplace` 在 `layouts/fullscreen.tsx` 的 `<main>` 内），因此切换页面时侧边栏/标题栏保持挂载；第三方库由 `vite.config.ts` 的 `rolldownOptions.output.codeSplitting.groups` 拆分为 `vendor-react`/`vendor-echarts`/`vendor-zrender`/`vendor-i18n`/`vendor-ui`/`vendor-dnd`/`vendor-tauri` 等 chunk。
- 分包约束：这些 chunk 之间不得存在回边，包归属用「包根锚定」判定（不能用宽泛子串匹配，它会命中 `@radix-ui/react-dom`）。出现 `Circular chunk:` 时 Rolldown 会重排模块顶层声明，导致 React 工厂变量在其模块求值前被写入、前端在 `main.tsx` 之前抛错，Splash 永远停在「正在启动…」——该症状只在 Linux 发行版复现。

## `src/App.css`
**职责**：Vite/Tauri 模板遗留的全局样式（logo hover 光晕、根字体、按钮/输入框基础样式、暗色偏好媒体查询）。当前 `App.tsx` 与 `main.tsx` 均未导入它，实际样式来自 `@/styles/globals.css`。
**导出**：（无导出，纯 CSS）
**主要依赖**：无。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `.logo.vite:hover` / `.logo.react:hover` / `.logo.tauri:hover` | App.css:1-7, 40-42 | 模板 logo 的 drop-shadow 悬停光晕（#747bff / #61dafb / #24c8db） |
| `:root` | App.css:8-22 | 字体栈 Inter/Avenir/Helvetica 等、16px/24px、浅色前景 `#0f0f0f` 与背景 `#f6f6f6`、字体渲染优化 |
| `.container` / `.logo` / `.row` | App.css:24-47 | 模板布局：垂直居中容器、6em logo、水平 flex 行 |
| `a` / `a:hover` / `h1` | App.css:49-61 | 链接颜色 #646cff（hover #535bf2）、h1 居中 |
| `input, button` / `button:hover` / `button:active` | App.css:63-92 | 圆角 8px、白底、阴影与 hover/active 边框色 #396cd8 |
| `#greet-input` | App.css:94-96 | 模板 greet 输入框右边距 5px |
| `@media (prefers-color-scheme: dark)` | App.css:98-116 | 系统深色时翻转前景/背景、链接 hover 改 #24c8db、控件半透明深底 |

**备注**：疑似死代码（未被任何入口 import），后续 Agent 若要清理可整体删除，但需先全局确认无引用。

## `src/provider.tsx`
**职责**：应用级 UI 基础设施的组合层：最外层错误边界 + 崩溃/API 熔断提示宿主 + 全局弹窗宿主（确认对话框、**应用更新弹窗**、**urgent 公告弹窗**）+ **全局原生 `title` 提示替换宿主 `NativeTooltipHost`**，子内容包在其中。
**导出**：`Provider`（provider.tsx:14）。
**主要依赖**：`@/components/ui/error-boundary`（ErrorBoundary）、`@/components/ui/global-error-fallback`（GlobalErrorFallback）、`@/components/ui/global-alert`（仅工具函数，提示写入消息队列；不再挂载 Host）、`@/components/ui/confirm-dialog`（ConfirmDialogHost）、`@/components/crash-report-host`（CrashReportHost）、`@/components/update-dialog-host`（UpdateDialogHost）、`@/components/announcement-host`（AnnouncementHost）、`@/components/native-tooltip-host`（`NativeTooltipHost`）。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `ProviderProps`（接口） | provider.tsx:10 | `children: React.ReactNode` |
| `Provider` | provider.tsx:14-32 | 结构：`ErrorBoundary(fallback=(error) => <GlobalErrorFallback error={error}/>)` 内依次渲染 `ConfirmDialogHost`、`CrashReportHost`、`UpdateDialogHost`、`AnnouncementHost`、`NativeTooltipHost`、`PluginSlot`、`children` |

**备注**：仅在 `main.tsx` 中被使用，包在 `BrowserRouter` 内、`App` 外。**`UpdateDialogHost` 必须留在这一层**——消息中心的「立即更新」是全局入口，而设置页是路由懒加载、离开即卸载，挂在页面里的更新弹窗会让该按钮在非设置页时无人接收（见 [`components_settings_panels.md`](components_settings_panels.md#srccomponentsupdate-dialog-hosttsx)）。

## `src/i18n.ts`
**职责**：初始化 i18next（绑定 react-i18next），静态打包 en/zh 两份翻译 JSON，并提供渲染前切换初始语言的函数。
**导出**：`setInitialLanguage`（i18n.ts:30）、`export default i18n`（i18n.ts:35）。
**主要依赖**：`i18next`、`react-i18next`（initReactI18next）、`./locales/en/translation.json`、`./locales/zh/translation.json`。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `resources` | i18n.ts:8-15 | `{ en: { translation }, zh: { translation } }` 命名空间固定为 `translation` |
| `initialLanguage`（模块内变量） | i18n.ts:19 | 默认 `"en"`，由 `setInitialLanguage` 覆写 |
| i18n.init | i18n.ts:21-28 | `lng: initialLanguage`、`fallbackLng: "en"`、`interpolation.escapeValue: false`（React 已做 XSS 防护） |
| `setInitialLanguage` | i18n.ts:30-33 | 更新模块变量并调用 `i18n.changeLanguage(lng)`，由 `main.tsx` 在渲染前调用 |

**备注**：翻译键需在 `src/locales/en|zh/translation.json` 中成对维护；`import i18n from "./i18n"` 的副作用即完成初始化。

## `src/tray-panel.tsx`
**职责**：托盘面板窗口（`tray-panel.html`）的第二入口：初始化语言与完整主题（模式 / 主题色 / 玻璃清晰度），订阅主题变更事件实时跟随，然后把 `TrayPanel` 组件挂到 `#tray-panel-root`。
**导出**：（无导出）
**主要依赖**：`react` / `react-dom/client`、`./components/tray-panel`（TrayPanel）、`./styles/globals.css`、`./utils/configService`（getConfig）、`./utils/theme`（`loadTheme`、`applyThemeMode`、`applyThemeColor`、`applyGlassClarity`、`resolveThemeColor`）、`./utils/logger`、`./utils/platform`（`applyWindowEffectsSupport`）、`./i18n`（`setInitialLanguage`）、`@tauri-apps/api/event`（listen）。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `initLanguage()` | tray-panel.tsx:26-39 | 读 `app.language`，缺省按 `navigator.language` 推断 zh/en 并 `setInitialLanguage`；失败仅记日志 |
| `refreshThemeColor()` | tray-panel.tsx:41-47 | 主题色没有独立事件，故随 `theme-changed` 一并重读 `theme_color` + `theme_custom_colors` 并 `applyThemeColor` |
| `initTheme()` | tray-panel.tsx:49-68 | `loadTheme()` 一次性应用模式/主题色/清晰度（失败回退 `system`），并注册 `listen("theme-changed")` 同步三者 |
| 顶层调用 | tray-panel.tsx:68-71 | 模块加载即执行 `void initLanguage()`、`void initTheme()`，随后 `applyWindowEffectsSupport()` 写定窗口磨砂/圆角属性（托盘是同 label 独立的 webview，不继承主窗口） |
| 渲染调用 | tray-panel.tsx:73-78 | `StrictMode > (TrayPanel + NativeTooltipHost)` 挂到 `#tray-panel-root`（托盘不经 `Provider`，故单独挂载原生提示拦截宿主） |

**备注**：
- 双入口区分：根目录 `src/tray-panel.tsx` 是 HTML 入口（tray-panel.html 引用，vite.config.ts:40 定义 rollup input `tray-panel`，Tauri 窗口 label `tray-panel`，见 `src-tauri/src/lib.rs::create_full_windows`）；`src/components/tray-panel.tsx` 是被渲染的组件本体。
- Tauri 事件：`listen("theme-changed", ...)`，主题切换由主窗口侧 emit，托盘面板只订阅。
- 配置键：`app.language`、`theme_mode`、`theme_color`、`theme_custom_colors`。本文件不渲染路由、不挂 Provider。
- 主题逻辑已抽到 `@/utils/theme`，与 `main.tsx` / `appearance-settings.tsx` / `theme-switch.tsx` 共用同一份预设色板与应用函数，避免各入口重复实现导致托盘窗口拿不到自定义主题色。
- 入口 HTML `tray-panel.html` 的 `<html>` 带 `data-window="tray-panel"`，`globals.css` 据此去掉 `body` 默认底色，让窗口的系统 Acrylic 透出来。

## `src/vite-env.d.ts`
**职责**：Vite 客户端类型引用 + 声明 `*.json` 为任意类型模块，使 TS 允许直接 import 翻译 JSON；同时声明 `vite.config.ts` 注入的构建期常量。
**导出**：无运行时导出（纯类型声明文件）。
**主要依赖**：`vite/client` 类型。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `/// <reference types="vite/client" />` | vite-env.d.ts:1 | 引入 Vite 客户端全局类型（`import.meta.env` 等） |
| `declare module "*.json"` | vite-env.d.ts:11-14 | 兜底声明 JSON 模块默认导出为 `any` |
| `__APP_VERSION__` / `__APP_CODENAME__` / `__TAURI_CORE_VERSION__` / `__APP_IDENTIFIER__` | vite-env.d.ts:7-10 | `vite.config.ts` 的 `define` 注入值（`package.json` 的 `version`/`codename`、`Cargo.lock` 里 `tauri` 版本、`tauri.conf.json` 的 identifier）；供 `src/utils/appInfoService.ts` 在 IPC 取不到元信息时兜底，`__APP_CODENAME__` 则以 `APP_CODENAME` 对外暴露项目版本代号 |

## `src/config/site.ts`
**职责**：存放静态、与语言无关的站点元信息与外链（供 About/页脚等复用；需要本地化的 nav 标签由组件内 `useTranslation` 处理）。
**导出**：`siteConfig`（site.ts:5）、`SiteConfig`（类型，site.ts:16）。
**主要依赖**：无。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `siteConfig` | site.ts:5-14 | `as const` 对象：`name: "EndProtocol"`、`description`、`links.github`（mon3tr-dev/endprotocol）、`links.docs`（heroui.com）、`links.sponsor`（patreon.com/jrgarciadev） |
| `SiteConfig` | site.ts:16 | `typeof siteConfig` 派生类型 |

**备注**：`links.docs`/`links.sponsor` 仍是模板默认值（HeroUI / Patreon），疑似未替换。

## `src/config/gameSupport.ts`
**职责**：**「卡片 / 页面 → 支持的游戏」单一真值表**。侧边栏过滤（选中明日方舟账户时只显示支持的导航项）、添加卡片弹窗（右侧标注支持的游戏 + 不支持的卡片不出现）、各卡片「切换账户」弹窗（只列兼容账户）三处共用同一份映射，避免加一张卡片要改三四处、漏一处就出现「侧栏能进、卡片加不出来」的自相矛盾。
**导出**：`ALL_GAME_IDS`、`normalizeGameId`、`CARD_GAME_SUPPORT`、`PAGE_GAME_SUPPORT`、`NAV_ROUTES`、`gamesForCard`、`isCardGameAgnostic`、`cardSupportsGame`、`pageSupportsGame`、`filterAccountsForCard`、`filterAccountsForPage`、`isNavVisible`。
**主要依赖**：`@/utils/accountService`（`GameId` 类型）。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `ALL_GAME_IDS` | gameSupport.ts:30 | 全部游戏 `[endfield, arknights]`，顺序即徽标展示顺序 |
| `normalizeGameId` | gameSupport.ts:34 | `game === "arknights" ? "arknights" : "endfield"`；老缓存缺 `game` 时按终末地处理，与后端 `models::role::GAME_ENDFIELD` 默认一致。`@/components/ui/game-badge` 重新导出同一函数 |
| `CARD_GAME_SUPPORT` | gameSupport.ts:41 | 卡片类型 → 支持的游戏。**空数组 = 与游戏无关**（`system_resource`/`todo`，不读游戏数据，任何账户都能用、也不打徽标）；两个元素 = 两游戏通用（`attendance`/`account_info`/`account_progress`）；一个元素 = 该游戏独占（`character_list`/`achievement`/`domain_info`/`spaceship` 为终末地独占，依赖 `card/detail`；**`recruitment`/`building` 为明日方舟独占**，读 `player/info` 的 `recruit[]`/`building`） |
| `PAGE_GAME_SUPPORT` | gameSupport.ts:63 | 侧边栏导航键 → 支持的游戏。明日方舟可用：`dashboard`/`attendance`/`gacha`/`todo`/**`recruitment`/`building`/`gamedata`**；终末地独占：`characters`/`medals`/`domain`/`spaceship` |
| `NAV_ROUTES` | gameSupport.ts:76 | 导航键 → 路由（`dashboard → "/"`；`gamedata → "/game-data"`，键与路由段不同名），用于把 `location.pathname` 反查成导航键 |
| `gamesForCard` | gameSupport.ts:83 | 查卡片支持的游戏；**未登记类型返回两个游戏**（新卡片默认不阻塞用户） |
| `isCardGameAgnostic` | gameSupport.ts:92 | `gamesForCard(...).length === 0` |
| `cardSupportsGame` | gameSupport.ts:101 | `game` 缺失（未选账户）视为支持；与游戏无关的卡片对任何游戏都支持 |
| `pageSupportsGame` | gameSupport.ts:112 | 同上，页面维度；未登记的页面键视为支持 |
| `filterAccountsForCard` | gameSupport.ts:126 | 按卡片支持的游戏筛账户（各卡片「切换账户」弹窗用） |
| `filterAccountsForPage` | gameSupport.ts:137 | 按页面支持的游戏筛账户 |
| `isNavVisible` | gameSupport.ts:145 | 侧边栏导航项是否对当前游戏可见 |

**备注**：
- **明日方舟数据层依据**（后端已就绪）：`get_arknights_player_info`（等级/理智/主线/干员数/日常周常/剿灭）、`get_arknights_cultivate`（仓库）、`get_arknights_attendance`/`do_arknights_attendance`（签到）、`get_arknights_gacha_categories`（寻访分类）。终末地独占卡片依赖 `/api/v1/game/endfield/card/detail`（`query_role_data`），明日方舟没有对应接口。
- 改这张表就能同时影响侧栏可见性、添加弹窗的可选集合、各卡片的账户候选 —— **不要在别处另写一份映射**。

## `src/lib/cn.ts`
**职责**：`cn` 的再导出别名文件。
**导出**：`cn`（cn.ts:1，来自 `./utils`）。
**主要依赖**：`./utils`。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `cn`（re-export） | cn.ts:1 | 一行 `export { cn } from "./utils"`，实现见 `src/lib/utils.ts:4` |

## `src/lib/utils.ts`
**职责**：Tailwind 类名拼接工具：合并 clsx 输出并用 tailwind-merge 去重冲突类。
**导出**：`cn`（utils.ts:4）。
**主要依赖**：`clsx`（ClassValue）、`tailwind-merge`。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `cn` | utils.ts:4-6 | `twMerge(clsx(inputs))`，接受可变参数（对象/数组/字符串/条件值） |

## `src/hooks/useFlipList.ts`
**职责**：列表换位 FLIP 动画 Hook——针对「拖拽换位直接改数组顺序 → DOM 瞬间跳位」：`keys` 顺序变化后的同一帧内，按 `data-flip-id` 取每个子项新位置，与上一帧记录求差，先用 transform 按回旧位置再过渡回 0，让换位是滑过去而不是闪现。
**导出**：`useFlipList`（命名 + 默认，useFlipList.ts:37）。
**主要依赖**：`react`（useLayoutEffect/useRef）。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `FlipSnapshot`（接口） | useFlipList.ts:4-9 | 记录 `{top,left,width,height}`（相对容器的 rect 值） |
| `UseFlipListOptions`（接口） | useFlipList.ts:11-18 | `duration?`（默认 240ms）、`easing?`（默认 glide 曲线 `cubic-bezier(0.33,1,0.68,1)`）、`attr?`（默认 `data-flip-id`） |
| `useFlipList` | useFlipList.ts:37-147 | 参数 `(containerRef, keys, options?)`。核心 useLayoutEffect：`signature = keys.join('\\u0000')` 变化才介入；`measure()` 用 `getBoundingClientRect` 相对容器定位；未变化或 `prefers-reduced-motion: reduce` 时只记录基准位置；变化时对位移 ≥0.5px 的子项 `transition:none` + 旧位置 transform → 强制回流 → rAF 设回 `transition: transform {duration}ms {easing}` + `transform:""`；动画结束（duration+40ms）清掉临时 inline style；卸载时清理全部定时器 |

**备注**：
- 使用点：`dashboard-sidebar.tsx` 的主导航列表（`navListRef`，260ms）与仪表盘标签列表（`tabsListRef`，220ms）；子项须为容器**直接子元素**且带 `data-flip-id`。
- 与折叠/主题切换解耦：这些重渲染不改变 `keys` 顺序，effect 只更新记录，不打断进行中的动画。
- 测量的是重排后的最终布局（transform 不影响 rect 的 top/left 记录策略：记录在 layout 阶段读取，包含未播完动画的当前视觉位置，因此连续快速换位从当前位置续接）。

## `src/hooks/useSwitchTransition.ts`
**职责**：切换过渡 Hook——每次 `seq` 变化时让元素播放一次位移动画（用于切游戏时页面各处的平滑过渡：底部内容排、标题栏游戏名）。
**导出**：`useSwitchTransition`（useSwitchTransition.ts:17）。
**主要依赖**：`react`（useEffect/useRef）、浏览器原生 `Element.animate`（Web Animations API）与 `window.matchMedia`。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `useSwitchTransition` | useSwitchTransition.ts:17 | 参数 `(seq: number, direction: 1 \| -1, shiftToken = "--lg-shift-2")`，返回 `RefObject<T \| null>`。`seq` 变化时对元素播一次 `translateY(direction * shift) → translateY(0)`；时长取 `--lg-dur-slow`、缓动取 `--lg-ease-emphasized`、位移取 `shiftToken` 指向的令牌（都从 `getComputedStyle` 读，动效系统仍是唯一真相）。`seq === 0`（初次挂载，未切过）不播；`prefers-reduced-motion: reduce` 时不播 |

**备注**：
- **为什么用 Web Animations API 而不是「CSS 动画类 + 换 key 重建」**：换 key 会把整棵子树重建——面板的 state 丢失、进度事件要从头订阅、滚动位置归零；而这里只想让**已经在页面上的**元素动一下。`element.animate()` 每次调用都产生新的动画对象，天然支持重播，不需要靠换 key 逼浏览器重新应用样式。
- **只动 transform，不动 opacity**：元素 opacity < 1 会让它成为 backdrop root，其自身与后代的 backdrop-filter 当场失效，玻璃退化成半透明色块（globals.css「动效系统」里的硬约束）。
- `fill: "backwards"`：动画开始前保持首帧，结束后不保留终态（`forwards` 会让元素永久带着动画属性）。
- `prefers-reduced-motion` 必须自行判断：globals.css 里那条全局 `animation-duration: 80ms !important` 只覆盖 CSS 动画与过渡，**管不到 Web Animations API**（它不产生 CSS `animation-duration`）。
- 使用点：`layouts/dashboard.tsx` 的底部内容排（`contentRowRef`）、`components/custom-titlebar.tsx` 的游戏名（`titleRef`）；序号与方向来自 `stores/launcherGame.ts` 的 `getGameSwitchSeq()` / `getGameSwitchDirection()`。

## `src/hooks/useMediaQuery.ts`
**职责**：响应式媒体查询 Hook（SSR / 首帧安全），把「指针类型 / 设备能否悬停」这类**结构性**判断暴露给 React 组件；并提供**窄屏模式**的统一读取入口（判据是操作系统，见 `utils/platform.ts` 的 `isNarrowLayout()`）。Tailwind 的 `sm:` / `lg:` 只能在**样式**层面切换，而很多移动端优化要改的是**结构**（侧栏换成底部导航条、居中弹窗换成底部抽屉）；结构必须由 JS 决定渲染哪套 DOM，否则两套结构会同时挂载（双份 DOM、状态不同步、焦点错乱）。
**导出**：`useMediaQuery`（useMediaQuery.ts:16）、`useIsBelowSm`（:54）、`useNarrowLayout`（:64）、`useIsTouchPrimary`（:73）、`useSupportsHover`（:83）。
**主要依赖**：`react`、`window.matchMedia`、`@/utils/platform`（`isNarrowLayout`）。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `useMediaQuery` | useMediaQuery.ts:16-41 | 参数 `(query: string): boolean`。首帧返回 `false`（桌面假设），effect 里建 `MediaQueryList` 同步 `matches` 并监听 `change`；`matchMedia` 不可用或抛错时返回 `false` |
| `useIsBelowSm` | useMediaQuery.ts:54-56 | **历史命名保留，语义已改为「是否窄屏模式」**：直接返回 `isNarrowLayout()`（= 仅 Android），**不再读视口宽度**。原实现是 `(max-width: 639px)`，导致桌面窗口拖窄也被当成手机 —— 见下方备注 |
| `useNarrowLayout` | useMediaQuery.ts:64-66 | `useIsBelowSm` 的语义化别名，新代码用它。判据是常量（操作系统运行期不变），因此不订阅媒体查询，但保留 Hook 形态 |
| `useIsTouchPrimary` | useMediaQuery.ts:73-75 | `(pointer: coarse) and (hover: none)`——触屏主设备。用于把「只有悬停才出现」的控件在手机上改为常驻 / 点击触发 |
| `useSupportsHover` | useMediaQuery.ts:83-85 | `(hover: hover)`——设备能否悬停。tooltip 这类交互在手机上没有意义，用它在**渲染期**直接关掉，省掉一次无用的浮层渲染 |

**备注**：
- 首帧返回 `false` 与 Tailwind 断点行为一致（`lg:` 之前就是手机样式）。对「宽屏才渲染」的结构，首帧多渲染一次桌面结构是无害的。
- **窄屏模式只认操作系统**：`useIsBelowSm()` 曾用 `(max-width: 639px)`，与骨架层的 `lg:` 断点配合——桌面窗口一拖窄就切进窄屏版式，桌面标题栏被藏掉、换成不带 drag region 与窗口按钮的 `MobileTopBar`，窗口既不能拖也关不掉。现在判据统一为 `isNarrowLayout()`（仅 Android），CSS 侧对应 `globals.css` 的 `narrow:` / `wide:` 变体（读 `<html data-narrow-layout>`）；`sm:` `md:` `lg:` `xl:` 只保留给页面内容自身密度（字号、内边距、栅格列数）。
- 与 `utils/platform.ts` 的 `isTouchPrimaryDevice()` / `supportsHover()` 是**同一套判据的两种形态**：前者是零依赖的同步读（适合模块级判断），后者是可订阅的 Hook（适合组件内按指针类型切换渲染）。
- 使用点：`components/ui/modal.tsx` 与 `components/custom-modal.tsx`（窄屏底部抽屉）、`pages/account.tsx`（窄屏「我的」页分流）、`components/ui/tooltip.tsx`（触屏不渲染 tooltip）、`components/game-switch-rail.tsx` 与 `components/game-sidebar-rail.tsx`（触屏改点击驱动展开）、`components/game-action-panel.tsx`（长按显示取消入口）。

## `src/hooks/useMasonryColumns.ts`
**职责**：把一维列表按「**最矮列优先**」切成 N 列，得到错落瀑布流（用于媒体搜索、版区、作者主页与合集等发现视图；首页帖子流使用纵向虚拟列表）。
**导出**：`useMasonryColumns`（useMasonryColumns.ts:44）、`MasonryItem`（接口）。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `MasonryItem`（接口） | useMasonryColumns.ts:32-37 | `{key: string; aspect: number}` —— 唯一键 + 封面宽高比（估算高度用） |
| `CARD_FOOTER_HEIGHT` | :20 | 卡片文字区估算高度（96px），只参与「挑最矮列」 |
| `REFERENCE_COLUMN_WIDTH` | :29 | 估算基准列宽（280px）。刻意不读真实容器宽度：所有列同宽，它只是权重，固定值保证同样输入得到同样分列结果、也免掉 ResizeObserver 触发的整页重排 |
| `useMasonryColumns` | :44 | 参数 `(items, columns)` → 列数组 `T[][]`。`useMemo` 内逐项找最矮列推入，并列取下标小的（结果稳定） |

**备注**：
- ⚠️ **不要换回 CSS `columns` / `column-count`**：那是「填满一列再换下一列」，翻页追加时整列重排，
  卡片会在用户眼皮底下跳位置，且视觉顺序与 Tab 顺序相反。本 hook 是**增量**的 —— 第 N+1 项只追加到
  某一列末尾，前面已排好的位置不变（点赞/收藏导致的重渲染同理）。
- 高度是估算（`列宽 / aspect` + 文字区定高），只影响「分到哪一列」，不影响卡片实际尺寸。
- 调用方必须让 **JS 分列列数与 CSS 栅格列数来自同一个值**（`pages/media-feed.tsx` 用 `matchMedia`
  算 `layoutColumns` 再映射成静态 `grid-cols-*`）—— 只改一边会少掉整列内容。

## `src/hooks/useSharedElementFlip.ts`
**职责**：共享元素打开动画（FLIP）—— 让内容视图从**被点击的卡片封面 / 小头像**缩放移动到位，而不是生硬淡入。
**导出**：`useSharedElementFlip`（useSharedElementFlip.ts:42）。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `FlipFrom`（接口） | useSharedElementFlip.ts:4 | `{x, y, scaleX, scaleY}` —— 起点到终点的位移与非等比缩放 |
| `useSharedElementFlip` | :42 | 参数 `(active: boolean, originRect: DOMRect \| null \| undefined)` → `{targetRef, style, hasOrigin}`。`style` 是写 `--flip-from-*` 变量的内联样式；`targetRef` 挂到做动画的节点上 |

**备注**：
- **起点矩形由调用方在 `onClick` 那一刻量**（`getBoundingClientRect()`）：点击之后列表可能重排、卡片可能被滚走，事后再量就不准。所以外层量好，随视图栈传进来。
- 用 `useLayoutEffect` 而不是 `rAF` / `useEffect`：它在 DOM 挂载后、**浏览器绘制前**同步跑完，量到的目标尺寸准确；算完立刻 setState 触发同步重渲染，第一帧的 `--flip-from-*` 就是起点，不会先闪到最终位置再跳。
- 幂等 key 用「起点 + 目标尺寸」的字符串（`DOMRect` 每次都是新对象，比引用永远不等）：列表滚动后重新打开会重算，同一帧内重复渲染不会反复重播。
- ⚠️ **没有起点时返回 `undefined`**（连播切下一条、键盘直接进入），调用方退化成 `.flip-in-fallback` 的轻量淡入 —— 不能硬闪。
- ⚠️ 动画只能挂**不承担布局职责的叶子节点**（媒体舞台、封面图）。挂到带 `overflow` 的滚动容器或玻璃宿主上会引入新的合成层，导致 `backdrop-filter` 失效。
- ⚠️ 动画元素本身**不能带 `overflow:hidden` / `contain:paint`**：那会按最终盒子裁切，而 FLIP 第一帧是「缩小并移回卡片位置」，裁切会让动画在卡片处只剩一个空洞（看起来像没播）。所以详情视图的结构是「外层布局容器（overflow-hidden）+ 内层绝对定位动画层」。
- 关键帧在 `styles/globals.css` 的 `flip-in-shared` / `flip-in-fallback`；只动 `transform`、不动 `opacity`（理由见该处注释）。

## `src/hooks/useFeedSwipeAdvance.ts`
**职责**：视频帖的**上滑 / 向下滚滚轮 → 下一条**手势（联播）。跟手拖动、过半提交、不足一半回弹、甩动加速，全部由一个弹簧积分器驱动。
**导出**：`useFeedSwipeAdvance(options)`（:99）、`FEED_SWIPE_VAR`（:33）、`SWIPE_COMMIT_RATIO`（:39）。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `FEED_SWIPE_VAR` | useFeedSwipeAdvance.ts:33 | `--feed-swipe-y`：手势位移写进的 CSS 变量名。当前条与「下一条」预览层各自 `translate3d` 消费它，**拖动期间零 React 渲染** |
| `SWIPE_COMMIT_RATIO` | :39 | **0.5** —— 越过舞台高度的一半才切下一条，没到就回弹（用户要的「一半前返回、一半后转跳」） |
| `FLING_VELOCITY` / `FLING_MIN_RATIO` | :42 / :45 | 620px/s + 最小 12% 位移：够快的「一划」不必真拖过一半也切 |
| `BACK_RESISTANCE` / `EDGE_RESISTANCE` | :48 / :51 | 往下拖（没有上一条）与拖过一整屏之后压扁位移，只给反馈不允许越界 |
| `SNAP_SPRING` / `FLY_SPRING` | :60 / :63 | 回弹（ζ≈0.92，末端轻微过冲）与甩出（ζ≈1.16，不越过 `-height`）两套弹簧参数 |
| `boundOffset(raw, height)` | :92 | 逻辑位移 → 展示位移：正向 ×0.26、超界 ×0.12，中间段 1:1 跟手 |
| `useFeedSwipeAdvance` | :99 | 参数 `{enabled, onAdvance}` → `{setRoot, dragging, reset}`。`setRoot` 挂到手势面（媒体舞台）上，原生 `pointerdown` / `wheel` 都在那里绑 |

**备注**：
- **为什么位移走 CSS 变量**：拖动每帧都改位移，走 `setState` 会把评论列表、输入框、
  播放器壳一起 60fps 重渲染。写变量只触发一次样式计算。
- **为什么用弹簧积分而不是 CSS transition**：松手那一刻手上有速度，`transition`
  只能从 0 速度起步（会「顿一下」再走）；弹簧把速度当初始条件接力，回弹还会自然
  越过零点。位移函数 = 半隐式欧拉，`dt` 夹到 1/30 秒（切走再切回来差值可能是几秒）。
- **提交后不立即切内容**：先甩到 `-height`（预览层正好落到 0），动画结束才调
  `onAdvance`。`clampToTarget` 保证不越过 —— 越过会露出舞台底色。
- **滚轮**：必须是**非 passive** 监听（React 的 `onWheel` 在 WebView 里是 passive，
  `preventDefault` 无效）；累积位移后停 `WHEEL_SETTLE_MS`（150ms）再按同一套「过半」规则裁决。
- **拖完吞一次 click**（`capture` 阶段，350ms，且只吞落在手势面内部的）：
  否则松手补发的那一个 `click` 会被 `HlsVideo` 当成点画面 → 视频被暂停。
- `prefers-reduced-motion` 下不走弹簧，直接到位。
- 起手点在控件上（`input`/`button`/`[role=slider]` 等）时不接管：进度条、音量、
  全屏按钮的拖动不能被误判成切条。

## `src/hooks/useStageBackdrop.ts`
**职责**：把 `utils/imageTheme.ts` 的取色结果接进 React —— 给定一个图片 URL（和可选的舞台元素），返回一组可以直接铺在 `style` 上的 `--stage-*` 自定义属性。
**导出**：`useStageBackdrop(url, target?, forceDark?) => CSSProperties`。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `useCachedImage`（复用） | 见 `imageLoader` 一节 | 拿**blob URL** 而不是裸 CDN URL：canvas 采样靠它规避 CORS 污染 |
| `useIsDarkTheme`（复用） | 见本文件主题一节 | `MutationObserver` 盯 `<html class>`，主题一换立刻重算 |
| `useStageBackdrop` | useStageBackdrop.ts:1 | `(url: string \| undefined, target?: RefObject<HTMLElement \| null>, forceDark = false)`. 首次挂载时用 `getBoundingClientRect` 把舞台盒子量进 `boxRef`（只量一次），调 `extractImageTheme(url, box)`，再 `stageBackdrop(theme, dark, forceDark)` → `stageBackdropVars(...)` |

**备注**：
- `url` 为空 / 解码失败时返回**空对象**，此时由 `.lg-stage-mica` 的兜底变量（`:root` 与 `.dark` 里各一套）决定颜色 —— 不会出现「近白底 + 白字」。
- 盒子的宽高比决定四条边带的权重，所以 `target` 尽量传（详情页舞台传 `undefined`，只要求「大概什么颜色」）。
- `forceDark` 目前只给视频舞台：播放器画面外框本身是黑的，留边近白会在边界留一圈亮边。

## `src/hooks/useFeedFormat.ts`
**职责**：Feed 展示用的格式化 Hook —— 相对时间与数字缩写，供网格卡片与详情视图共用。
**导出**：`useRelativeTime`（useFeedFormat.ts:20）、`useCompactCount`（:45）。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `useRelativeTime` | useFeedFormat.ts:20-49 | 时间戳 → 「刚刚 / N 分钟前 / N 小时前 / N 天前」（超出 30 天走 `toLocaleDateString`）。⚠️ 入参放宽为 **`string \| number \| null \| undefined`**：服务端同一接口里也混用 —— 活动中心 `notification.createdAtTs` 是数字，而 `activityStartAtTs` / `activityEndAtTs` 是字符串；内部统一用 `toMillis` 归一，避免调用方逐个手包 |
| `useCompactCount` | :45-63 | `19248 → 1.9万`（中文）/ `19.2k`（英文），跟随 `i18n.language` |

**备注**：
- 这两个 Hook 原先写在 `pages/media-feed.tsx` 里；卡片/详情拆到 `components/feed/` 后必须外提 ——
  复制一份会出现两套格式化规则，两边数字迟早不一致。

## `src/hooks/useActionFeedback.ts`
**职责**：互动按钮（点赞 / 收藏 / 关注）的点击反馈 —— 决定图标该播「激活」还是「取消」动画，并给出用于重播光环的序号。
**导出**：`useActionFeedback`（useActionFeedback.ts:26）、`actionIconClass`（:76）、`ActionPhase`（类型，:22）。
**主要依赖**：`react`（useState/useEffect/useRef）；CSS 侧依赖 `styles/globals.css` 的 `.lg-action-icon` / `.lg-action-pop` / `.lg-action-unpop` / `.lg-action-burst`。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `ActionPhase` | useActionFeedback.ts:22 | `"pop" \| "unpop" \| null` —— 激活 / 取消 / 静止 |
| `useActionFeedback` | :26-71 | 入参是当前状态（`liked` / `collected` / `following`），返回 `{phase, burstKey}` |
| `actionIconClass` | :76-82 | `phase` → 图标类名；`lg-action-icon` 常驻（提供 `inline-block` + `transform-origin`），动画类只在动画期间挂着 |

**备注**：

- 🔴 **`previousRef` 初值必须是 `null` 而不是 `value`**：首次挂载是「把已有状态加载出来」，
  不是「用户点了一下」。初值取 `value` 会让打开一条**已经点过赞**的帖子先播一次点赞动画，
  看起来像刚被别人点了一下。
- **用定时器清 `phase`，不用 `onAnimationEnd`**：动画元素的父级随时可能因列表更新而卸载，
  `animationend` 不一定来；漏掉一次 `phase` 就永远停在动画态，而 CSS 动画只在类名**变化**时
  重播 —— 加一个已经存在的类名是空操作，等于该按钮从此哑掉。定时器不会漏。
- **`burstKey` 递增 + 拼进 `key`** 是重播同一段 CSS 动画的唯一可靠写法。布尔表达不了「再播一次」
  （`true → true` 类名没变）；另一条路「移除类名 → 强制 reflow → 加回类名」在 React 里既丑
  又容易和并发渲染打架。
- **`will-change` 只挂在 `.lg-action-pop` / `.lg-action-unpop` 上，不常驻**：常驻会让每个互动
  图标永久提升成合成层。详情页里是小事，但同一条规则被复制到列表卡片上就是「几百个永不释放的
  图层」—— 与 `.lg-material` 那条内存教训同源（见 `ui_components.md` 的玻璃层级说明）。
- 取消动效（`unpop`，缩到 0.86）刻意比激活（`pop`，放大到 1.32）**轻**：取消是「撤回」，
  不该和「新增」一样张扬。
- **失败回滚也会播 `unpop`**：点赞失败时 `liked` 从 `true` 翻回 `false`，动画照常触发。
  这是想要的 —— 视觉上正好表达「刚才那下被撤销了」，比无声无息地变回去更清楚。
- `prefers-reduced-motion` 不需要在本文件里处理：`globals.css` 末尾那条全局规则会把
  `animation-duration` 统一压到 80ms。

## `src/hooks/useElapsedSeconds.ts`
**职责**：等待计时 Hook——`active` 为 true 时从 0 开始每秒 +1，变回 false 时归零。给「只有转圈、没有进度」的等待加一个可见的时间刻度，让用户能判断「还在跑」还是「已经卡死」。
**导出**：`useElapsedSeconds(active: boolean): number`（useElapsedSeconds.ts:13）。
**主要依赖**：`react`（useState/useEffect/useRef）、`window.setInterval`。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `useElapsedSeconds` | useElapsedSeconds.ts:13 | `active` 变 true 时记下 `Date.now()` 起始时刻并每秒重算已过整秒数；变 false 时清定时器并归零 |

**备注**：
- 用「起始时刻 + Date.now() 差值」而不是逐次 `+1` 累加：定时器会漂移，累加会让显示的秒数越走越慢、和真实耗时对不上。
- 每秒只 `setSeconds` 一次，且仅在 `active` 时运行 —— 对渲染预算的影响可忽略。
- 使用点：`src/components/check-status.tsx`（角色检测与抽卡授权验证的「已检测 / 已等待 N 秒」）。

## `src/hooks/useResumeVideoOnForeground.ts`
**职责**：让背景 `<video>` 在被系统/引擎暂停后自动恢复播放。应用失去焦点、或被其它窗口完全遮挡一段时间后，WebView2（Chromium）会把窗口判为后台/被遮挡并暂停媒体；用户切回来时**播放器不会自己接着播**（`paused` 停在 true，画面冻结在最后一帧，看起来像「视频卡住了」）。
**导出**：`useResumeVideoOnForeground(videoRef, src?, options?): void`（useResumeVideoOnForeground.ts:72）；类型 `ResumeVideoOptions`。
**主要依赖**：`react`（useEffect、`RefObject` 类型）、`@/utils/logger`（`logDebug`）；无 `invoke` / `listen`。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `ResumeVideoOptions`（接口） | useResumeVideoOnForeground.ts:56-70 | `requestRebuild?: () => void`——判定管线僵死后请求重建元素（level 3）；`elementKey?: number`——元素代数，组件每次重建 `<video>` 就 +1 |
| `useResumeVideoOnForeground` | useResumeVideoOnForeground.ts:72-250 | 参数 `(videoRef, src?, options?)`。绑三条前台信号：`document.visibilitychange`（转 visible 时恢复）、`window` 的 `focus` / `pageshow`、以及 `<video>` 自身的 `pause`（若此刻已可见则立即拉起）。前台时用 `requestVideoFrameCallback` 做**帧存活探针**，确认画面是否真的在产出新帧，据此三级升级恢复 |

**备注**：
- **三种故障形态分级处理**（这是本 hook 的核心，旧的「只 `play()`」实现只覆盖了第 1 种）：
  1. **元素被暂停**（`paused === true`）——`play()` 即可。
  2. **元素在播但管线停了**（`paused === false`、`currentTime` 在走、画面不动）——`play()` 被 `paused` 守卫直接挡掉，什么都修不了；需重设 `src` + `load()` 重开媒体管线。
  3. **管线彻底僵死**（重开 `src` 也无新帧）——只能重建 DOM 元素，让 Chromium 重新分配解码器与合成器。这正是用户手动「切到图片模式再切回视频模式」能恢复的原因，本 hook 把该操作自动化。
- **帧存活探针**：`FRAME_PROBE_GRACE_MS`（900ms）内没收到 `requestVideoFrameCallback` 且元素声称在播 → 判为形态 2；`RELOAD_PROBE_GRACE_MS`（1200ms）复查仍无帧 → 判为形态 3。不支持 rVFC 的引擎退化为只看 `paused`，不会误伤。
- **探针的三道豁免**：`visibilityState === "hidden"`、`!document.hasFocus()`、`video.readyState < 2` 时都不升级 —— 前两者说明用户没在看（被全屏应用盖住时 `visibilityState` 仍可能是 `visible`，但窗口不接收帧提交），重开管线只会白白把播放进度拉回开头；没有数据则交给后续前台信号。
- **`elementKey` 不可省**：`videoRef` 是 `useRef` 返回的稳定对象，重建元素时它**不会变**，只看它的 effect 不会重跑，监听器会继续挂在被丢弃的旧节点上 —— 表现为「重建一次之后就再也不恢复」。放进依赖里，重建即重新绑定。
- **`selfReload` 标志必须有超时兜底**：`load()` 不一定同步发 `pause`，若只在 `pause` 处理里清标志，它会一直挂着，把**下一次真实的反向暂停**当成自己发起的而忽略。
- **`autoPlay` 管不了这个场景**：它只在元素首次挂载时生效，属性没变浏览器不会重新评估，所以必须显式调 `play()`。
- **三条信号缺一不可**：部分后台化只触发 `focus` / `pageshow` 而 `visibilityState` 始终是 `visible`，只监听 `visibilitychange` 会漏；反过来引擎直接暂停媒体时也可能一个页面事件都不发，靠 `pause` 事件兜。
- 使用点：`src/components/game-background-video.tsx`（游戏模式全屏背景视频）。
- **引擎侧根治**见 `src-tauri/src/lib.rs` 的 `WEBVIEW2_BROWSER_ARGS`（关掉 `CalculateNativeWinOcclusion` 等）；本 hook 是它失效时的兜底，两层都要有。
- 手工验证方法：把应用切到别的窗口停留 2–3 分钟再切回，背景视频应继续滚动。注意引擎参数在窗口创建时生效，改完必须重启应用（热重载无效）。

## `src/hooks/useLongPressDrag.ts`
**职责**：可复用的「长按进入编辑态并随后开始拖拽」Hook：长按期间按 40ms 步进显示进度环，达到时长后触发回调并置位待拖拽标志，提供取消与模拟 pointerdown 的接口。
**导出**：`useLongPressDrag`（useLongPressDrag.ts:23）。
**主要依赖**：`react`（useState/useEffect/useRef）、`@/utils/logger`。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `UseLongPressDragOptions`（接口） | useLongPressDrag.ts:4-9 | `isEditMode`、`isDragging`、`onLongPress?`、`longPressDuration?`（默认 1200ms） |
| `UseLongPressDragReturn`（接口） | useLongPressDrag.ts:11-17 | 返回 `longPressProgress`、`handlePointerDown`、`handlePointerUp`、`handlePointerLeave`、`triggerDragStart` |
| `useLongPressDrag` | useLongPressDrag.ts:23-146 | 主 Hook，内部状态与分支见「内部结构」 |

**内部结构**：
- `29-34 行`：状态定义——定时器、进度 0–100、进度 interval、`shouldStartDrag`、`enteredEditModeViaLongPress`、`pointerDownEventRef`。
- `36-80 行`：`handlePointerDown`——已处于编辑态或拖拽中直接 return；否则缓存事件，启动 40ms 间隔的进度累加（`increment = 100 / (duration/40)`），并设 `setTimeout(longPressDuration)` 触发 `onLongPress`、置 `enteredEditModeViaLongPress` 与 `shouldStartDrag`，150ms 后把进度清零。
- `83-96 行`：`triggerDragStart(onPointerDown)`——当 `shouldStartDrag` 且缓存事件与回调都存在时，延时 50ms 调用 `onPointerDown(缓存事件)` 模拟 pointerdown 启动拖拽，并复位标志；否则仅记日志。
- `98-111 行`：`handlePointerUp`——清理 timer/interval、进度归零、清 `shouldStartDrag` 与缓存事件。
- `113-115 行`：`handlePointerLeave` 直接转调 `handlePointerUp`。
- `118-129 行`：全局事件 `window 'clearLongPressTimers'` 监听（如弹窗打开时调用 `window.dispatchEvent(new Event('clearLongPressTimers'))` 可取消长按），回调执行 `handlePointerUp`；依赖 `[longPressTimer, progressInterval]`。
- `132-137 行`：`shouldStartDrag && isEditMode` 成立时把 `shouldStartDrag` 置回 false（拖拽由组件调用 `triggerDragStart` 负责）。
- `139-145 行`：返回对象。

**备注**：魔数——默认长按 1200ms（注释注明由 800ms 改为规范要求的 1200ms）、进度刷新 40ms、完成后进度隐藏延时 150ms、模拟 pointerdown 延时 50ms；日志 tag 为 `"useLongPressDrag"`。

## `src/stores/inAppBrowser.ts`
**职责**：应用内置浏览器（WebView 覆盖层）的极简可订阅状态 store（模块级单例，无依赖框架），支持打开/关闭/挂起/恢复/跳转，并可携带一份「页面注入」描述（如云端网页登录态脚本）。
**导出**：`InAppBrowserState`（接口，:1）、`InAppBrowserInject`（接口，:7）、`getInAppBrowserUrl`（:21）、`getInAppBrowserInject`（:25）、`isBrowserOpen`（:29）、`isBrowserSuspended`（:33）、`openInAppBrowser`（:37，可选第二参 `inject`）、`closeInAppBrowser`（:45）、`suspendInAppBrowser`（:53）、`resumeInAppBrowser`（:61）、`navigateInAppBrowser`（:69）、`subscribeInAppBrowser`（:74）。
**主要依赖**：无。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `InAppBrowserState`（接口） | inAppBrowser.ts:1-4 | `{ url: string; isOpen: boolean }`（注意：该类型当前未被本文件任何函数返回） |
| `InAppBrowserInject`（接口） | inAppBrowser.ts:7-9 | `{ script: string }`：页面加载完成后要在目标源注入执行一次的脚本（由 `in-app-browser.tsx` 消费，脚本需自身幂等） |
| 模块内状态 | inAppBrowser.ts:11-15 | `currentUrl`、`currentInject`、`isOpen`、`isSuspended`、`listeners` |
| `emit` | inAppBrowser.ts:17-19 | 遍历通知所有 listener（无参） |
| `getInAppBrowserUrl` | inAppBrowser.ts:21-23 | 返回当前 URL |
| `getInAppBrowserInject` | inAppBrowser.ts:25-27 | 返回当前待注入项（未设置/已关闭为 `null`） |
| `isBrowserOpen` | inAppBrowser.ts:29-31 | 是否处于打开态 |
| `isBrowserSuspended` | inAppBrowser.ts:33-35 | 是否处于挂起态 |
| `openInAppBrowser` | inAppBrowser.ts:37-43 | 设置 url、可选 `inject`、`isOpen=true`、清除挂起态并通知 |
| `closeInAppBrowser` | inAppBrowser.ts:45-51 | 全部复位（url 与 inject 清空）并通知 |
| `suspendInAppBrowser` | inAppBrowser.ts:53-59 | 仅当打开时：转为挂起、`isOpen=false`、通知（URL 保留以便恢复） |
| `resumeInAppBrowser` | inAppBrowser.ts:61-67 | 仅当挂起且有 URL 时恢复打开 |
| `navigateInAppBrowser` | inAppBrowser.ts:69-72 | 只换 URL（不改开关状态与 inject）并通知 |
| `subscribeInAppBrowser` | inAppBrowser.ts:74-79 | 注册回调，返回退订函数 |

**备注**：状态机为 `closed ↔ open ↔ suspended`；`suspend` 不清 URL，`close` 清 URL 与 inject。inject 只存脚本本身，目标源匹配与消费时机由组件侧处理（见 [components_settings_panels.md](components_settings_panels.md) 的 `in-app-browser.tsx`）。

## `src/stores/screenshotGallery.ts`
**职责**：截图图库「是否打开」的模块级可订阅 store，是这份状态的**唯一数据源**。
**导出**：`getScreenshotGalleryOpen`、`openScreenshotGallery`、`closeScreenshotGallery`、`subscribeScreenshotGallery`。
**主要依赖**：无。

| 符号 | 说明 |
| --- | --- |
| `getScreenshotGalleryOpen` | 返回 `isOpen`；直接作为 `useSyncExternalStore` 的 `getSnapshot` |
| `openScreenshotGallery` | 置为打开；已打开则提前返回（不发多余通知） |
| `closeScreenshotGallery` | 置为关闭；已关闭则提前返回 |
| `subscribeScreenshotGallery` | 注册回调，返回退订函数；签名与 `useSyncExternalStore` 的 `subscribe` 一致 |

**备注**：入口按钮（`game-action-panel.tsx`，渠道指示下方）与图库本体（`game-page.tsx` 挂载）不在同一棵子树，所以用 store 通信。

⚠️ **不能让组件再存一份 `isOpen`**：图库自己 `setIsOpen(false)` 之后，store 的 `close()` 仍会 `emit()`；若订阅回调是「打开图库」，就会把刚关掉的图库立刻打开回来 —— 表现为**点一次关不掉、必须点两次**（第二次仅因 store 里已是 `false`、`close` 提前 return 才生效）。因此图库侧用 `useSyncExternalStore(subscribeScreenshotGallery, getScreenshotGalleryOpen)` 派生，关闭只调 `closeScreenshotGallery()`。

## `src/stores/guidePreview.ts`
**职责**：蒙版引导是否正在使用静态示例数据的模块级瞬态 store。引导会依次切换全部主要页面；开启期间由布局层把真实页面替换为 `GuideSamplePage`，并让账户服务、标签服务返回离线快照数据，避免触发远程接口、轮询与重型列表渲染导致卡顿。**不持久化**，默认 `false`。
**导出**：`isGuidePreviewActive`（guidePreview.ts:17）、`setGuidePreviewActive`（guidePreview.ts:21）、`subscribeGuidePreview`（guidePreview.ts:27）、`useGuidePreviewActive`（guidePreview.ts:34）。
**主要依赖**：`react`（`useSyncExternalStore`）。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `active` | guidePreview.ts:10 | 模块级布尔开关，初始 `false` |
| `listeners` / `emit` | guidePreview.ts:11 / 13-15 | 订阅者集合与通知函数 |
| `isGuidePreviewActive` | guidePreview.ts:17-19 | 读取当前是否处于引导示例预览 |
| `setGuidePreviewActive` | guidePreview.ts:21-25 | 设置开关；值未变化则跳过通知 |
| `subscribeGuidePreview` | guidePreview.ts:27-32 | 注册监听并返回退订函数，供 `useSyncExternalStore` 使用 |
| `useGuidePreviewActive` | guidePreview.ts:34-40 | React hook，订阅并返回当前预览状态 |

**备注**：
- 写入方：`main.tsx`（引导未完成且直接进入主界面时首帧渲染前预激活）、`App.tsx`（离开 OOBE 时若引导未完成则激活）、`components/app-guide.tsx`（引导初始化/重播时激活，初始化发现已完成时关闭，完成/跳过照常及卸载且由自己持有预览时关闭）。
- 读取方：`layouts/dashboard.tsx`（替换数据/森空岛/游戏页面并跳过启动器数据请求）、`components/dashboard-sidebar.tsx`（引导期间显示全部导航、禁用不支持页面重定向、账户切换时同步示例账户）、`utils/accountService.ts`（`getAccounts`/`getSklandAccounts`/`refreshAccounts`/`getSelectedAccount` 返回快照账户，`setSelectedAccount` 不写配置）、`utils/tabService.ts`（标签读取返回快照、写入 no-op）、`cards/startup-service.ts`（`runAll` 跳过自动签到）。
- 不写入配置；重播引导期间同样激活，关闭后立即恢复真实页面与账户数据。

## `src/data/guideSnapshot.ts`
**职责**：蒙版引导静态模板的**内置离线快照**模块。数据来自 `guide-snapshot.json`（由 `scripts/export-guide-snapshot.py` 从真实本地缓存导出并经假名化脱敏：虚构昵称、同位数合成 roleId/userId/UID、通用标签名、无 ID 头像文件名），图片已落盘到 `public/assets/guide-snapshot/{ak-avatars,avatars,covers,illustrations,items,launcher,medals}` 并以 `/assets/guide-snapshot/...` Web 路径引用；运行时由 `Img` / `RemoteThumb` / `imageCacheManager` 直通浏览器加载，不访问远程 API、不写配置。仅被引导预览链路（`guide-sample/*` 模板、`accountService`/`tabService` 的 `isGuidePreviewActive()` 分支、`layouts/dashboard.tsx` 游戏预览背景）静态引用。
**导出**：`guideSnapshot`（:276 常量）、类型 `GuideCharacter` / `GuideCalendarEntry` / `GuideResourceInfo` / `GuideAttendanceData` / `GuideArknightsInfo` / `GuideGachaDataset` / `GuideLauncherGameData` / `GuideSnapshot`；辅助函数 `getGuideAccounts`（:304）、`getGuideSklandAccounts`（:308）、`getGuideSelectedAccountId`（:312）、`getGuideAllTabs`（:316）、`getGuideActiveTabId`（:320）、`getGuideRole(roleId)`（:324）。
**主要依赖**：`./guide-snapshot.json`（静态 import，不经过 `invoke`）及 `@/utils/accountService` / `@/types/*` 等纯类型。

| 快照顶层字段 | 内容 |
| --- | --- |
| `meta.capturedAtMs` | 快照采集时间戳（模板内 `GUIDE_NOW_MS`，所有倒计时/时间差以此为固定基准，不跳秒） |
| `accounts` / `selectedAccountId` / `sklandAccounts` / `accountGroups` | 脱敏后的角色账户、默认选中角色、森空岛账户与已绑定/未绑定角色分组（供账户页与侧栏服务分流） |
| `dashboard` | 仪表板 `tabs` 与 `activeTabId`（模板标题用 tab 名与图标） |
| `endfield` | `base`（账户信息）、`progress`（理智/日常/周常/通行证）、`chars`（干员列表）、`medals`（全部蚀刻章）、`displayMedals`（展示蜂窝 10 枚）、`domains`（两个区域与据点）、`spaceShipRooms`（帝江号舱室） |
| `arknights` / `attendance` / `gacha` / `todo` / `launcher` / `preferences` | 明日方舟多角色 `byRoleId`（`recruitmentRoleId`/`buildingRoleId`/`gameDataRoleId`）、多角色签到 `byRoleId`（`defaultRoleId`/`autoSignRoleIds`）、抽卡数据集 `byRoleId`（`defaultRoleId`）、待办列表、两个游戏的启动器数据（`backgroundUrl`/`banners`/`categories`/`sidebars`/`playtimeSeconds`）、主题与偏好快照 |

## `scripts/export-guide-snapshot.py`
一次性离线导出脚本（开发工具，不进应用运行时）：从应用本地配置与角色数据缓存读取真实账户、角色详情、签到、抽卡、待办、启动器元数据等，脱敏后写出 `src/data/guide-snapshot.json`，并把用到的头像/立绘/蚀刻章/横幅/物品图标下载或拷贝压缩为 webp 存入 `public/assets/guide-snapshot/`。

**内置双层脱敏与硬门禁**（`desensitize_personal_data` + `verify_sanitized`，在写出前强制执行）：
- **不读取凭证**：只读非敏感配置项与缓存，`clean_tree` 过滤 `token`/`cred`/`cookie`/`secret`/`password` 等敏感键（`secretary`/`u8Authorized` 白名单放行），绝不读 OS 凭据库 / `secrets.enc`。
- **角色 ID / UID 假名化**：按原位数映射为同长度合成数字 ID（如 8 位 → `10000001`，9 位 → `100000001`，10 位 → `1000000001`），同步替换 `id`/`roleId`/`uid`/`selectedAccountId`/`defaultRoleId`/`autoSignRoleIds`/`byRoleId` 字典键等全部引用位置，跨表关联保持一致。
- **森空岛 `userId` 假名化**：同位数映射为 `9` 开头合成 ID（如 `9000001`/`9000002`），同步替换 `accounts`/`sklandAccounts`/`accountGroups` 中的 `userId`。
- **玩家昵称假名化**：按 `#` 前的基础昵称归组映射到干员名称池 `NICKNAME_ALIAS_POOL`（`Mon3tr`/`凯尔希`/`能天使`/`德克萨斯`/`银灰`/`陈`；**`pool[0]` 即默认用户假名 `Mon3tr`**，映射默认主账户/森空岛账户的昵称，如 `Mon3tr`、`Mon3tr#2048`），带 `#` 的编号替换为合成后缀；覆盖 `nickname`、`endfield.base.name`、`arknights.*.status.name`。武器名、蚀刻章名、卡池名、公告标题等其余游戏公共数据保持不变。
- **干员别名配套头像**：`apply_operator_avatars` 把上述干员名账户/森空岛/角色/终末地 base/明日方舟 role 的头像字段统一替换为对应干员方形头像（按 `OPERATOR_ALIAS_CHAR_IDS` 的 charId 经 `ak_avatar_url` 拉取并压缩为本地 `ak-avatars/akav-<charId>-*.webp`，复用 `src/types/arknights.ts` 同款官方头像地址规则；其中默认用户 `Mon3tr` 对应 `char_4179_monstr`），原始真实玩家头像文件在孤儿清理阶段被删除，不再随包分发。
- **文件名去 ID**：头像导出 hint 使用序号（`skland-avatar-0`/`ak-role-avatar-0` 等），`desensitize_personal_data` 还会把任何含原始 ID 的头像路径原地改名为 `role-avatar-N.webp` / `skland-avatar-N.webp` 并全局更新引用。
- **仪表板标签去个人化**：tab `id`（用户 UUID）改为 `guide-tab-01` 等，`name` 改为 `综合概览` 等通用名称，`tags` 清空。
- **Dashboard 展示干员补充 `endfield.showcaseChars`（祀）**：Dashboard 原生干员列表卡固定展示「祀、庄方宜、洁尔佩塔」，其中「祀」不在源账号已拥有列表中，因此不混入真实的 `endfield.chars`（27 人），而是经 `build_si_showcase_char(pipeline)` 生成后放入独立的 `endfield.showcaseChars` 数组。祀的数据取自森空岛公开 wiki（`itemId=2338`）：`document.extraInfo.illustration` 全身立绘经主体居中裁剪（`_save_cropped_webp`）压缩为本地 `illustrations/*.webp`，`brief.cover` 半身像与方形裁剪头像压缩为 `avatars/*.webp`，稀有度 `6`/`rarity_6`、职业 `profession_supporter`（辅助）、属性 `char_property_cryst`（寒冷）、武器类型「双手剑」均与本地图标文件一致。只使用公开 CDN URL（无签名请求、不读凭据），文件全部注册进 `pipeline.used_paths`，且在 `verify_sanitized` 之前写入以便统一校验。
- **`verify_sanitized` 硬门禁**：除原有的敏感键、本地路径、手机号、图片缺失检查外，额外对 JSON 序列化结果与全部 `.webp` 文件名做原始昵称子串（不区分大小写）与原始数字 ID（数字边界正则）扫描，一旦发现任何泄露立即抛错拒绝写出。

## `src/stores/launcherMode.ts`
**职责**：三组模块级可订阅 store：视图模式（**data/game/skland**，localStorage + 后端配置双持久化）、背景媒体（内存态）、背景模式（video/image，localStorage 持久化）。`skland` 是森空岛媒体推送前台，由标题栏三态拨杆进入，**不进侧栏 nav**。
**导出**：`LauncherViewMode`（:1）、`getLauncherMode`（:19）、`setLauncherMode`（:23）、`isGameMode`（:32）、`subscribeLauncherMode`（:36）、`getPreviousLauncherMode`、`getModeSwitchSeq`、`LauncherBgMedia`（接口，:44）、`getLauncherBgMedia`（:56）、`setLauncherBgMedia`（:60）、`subscribeLauncherBgMedia`（:65）、`GameBgMode`（:73）、`getGameBgMode`（:91）、`setGameBgMode`（:95）、`subscribeGameBgMode`（:104）。
**主要依赖**：`localStorage`（浏览器原生）。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `LauncherViewMode` | launcherMode.ts:12 | `"data" \| "game" \| "skland"`；`skland` = 森空岛媒体推送独立前台 |
| `isViewMode` | launcherMode.ts:20 | 类型守卫，三个值都认 |
| `normalizeMode` | launcherMode.ts:25 | `game` 在非 Windows 降级为 `data`；`skland` 全平台保留（只依赖森空岛账户） |
| `STORAGE_KEY` | launcherMode.ts:3 | `"launcher_view_mode"` |
| `currentMode` 初始化 | launcherMode.ts:5-11 | 从 localStorage 读取并校验，非法/异常回退 `"data"` |
| `previousMode` | launcherMode.ts | **上一次**的模式，`applyMode` / `setLauncherMode` 里在切换前记录。标题栏拨杆的滑入动画用它当起点 —— 切模式会重建整个布局分支，组件内的 ref/state 在重建后是初值，`from` 会等于 `to`，动画退化成「原地播放」（观感即「惯性没了」） |
| `modeSwitchSeq` | launcherMode.ts | 模式切换序号，每次真正换模式自增。标题栏拨杆拿它当 React `key` —— key 变了才重建 `::before`、重放挂载动画。**不能改用 `viewMode` 当 key**：那样「切过一次模式后再切游戏」也会重放一次动画 |
| `getPreviousLauncherMode()` / `getModeSwitchSeq()` | launcherMode.ts | 上述两个状态的读取器（`custom-titlebar.tsx` 使用） |
| `emit` | launcherMode.ts:15-17 | 通知 view mode 监听者 |
| `getLauncherMode` | launcherMode.ts:19-21 | 读当前模式 |
| `setLauncherMode` | launcherMode.ts:23-30 | 相同值直接 return；写内存 + localStorage（try/catch）+ emit |
| `isGameMode` | launcherMode.ts:32-34 | `currentMode === "game"` |
| `subscribeLauncherMode` | launcherMode.ts:36-41 | 注册/退订 view mode |
| `LauncherBgMedia`（接口） | launcherMode.ts:145-150 | `{ image_url: string \| null; video_url: string \| null; overlay_url?: string \| null }`（`overlay_url` 为插件可选官方透明叠加层） |
| `emitBg` | launcherMode.ts:52-54 | 通知背景媒体监听者 |
| `getLauncherBgMedia` / `setLauncherBgMedia` / `subscribeLauncherBgMedia` | launcherMode.ts:56-70 | 背景媒体读写与订阅（**不持久化**，仅内存，随会话重置） |
| `GameBgMode` | launcherMode.ts:73 | `"video" \| "image"` |
| `BG_MODE_STORAGE_KEY` | launcherMode.ts:75 | `"game_bg_mode"` |
| `currentBgMode` 初始化 | launcherMode.ts:77-83 | 从 localStorage 读取校验，回退 `"video"` |
| `emitBgMode` | launcherMode.ts:87-89 | 通知背景模式监听者 |
| `getGameBgMode` / `setGameBgMode` / `subscribeGameBgMode` | launcherMode.ts:91-109 | 背景模式读写（相同值短路）与订阅 |

**备注**：三个 store 各自独立的 listeners 数组与 emit，互不干扰；localStorage 键名仅两枚：`launcher_view_mode`、`game_bg_mode`。

## `src/stores/launcherGame.ts`
**职责**：启动器里「当前选中的游戏」（终末地 / 明日方舟）这一维度的可订阅 store。选择结果持久化在 localStorage（键 `launcher_game`），供标题栏标题、左侧游戏切换栏、操作面板与安装路径/渠道/DX11 的按游戏分区配置共用。同时对外提供**本次切换的序号与方向**，供界面播切换过渡动画。
**导出**：`LauncherGame`（:9）、`DEFAULT_CHANNEL`（:15）、`gameOfChannel`（:21）、`ALL_GAMES`（:25）、`GameSwitchDirection`（type）、`getActiveGame`、`setActiveGame`、`subscribeActiveGame`、`getGameSwitchSeq`、`getGameSwitchDirection`。
**主要依赖**：`@/utils/launcherService`（`GameChannel` 类型，仅用于类型引用）、`localStorage`（浏览器原生）。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `LauncherGame` | launcherGame.ts:9 | `"endfield" \| "arknights"` |
| `STORAGE_KEY` | launcherGame.ts:12 | `"launcher_game"` |
| `DEFAULT_CHANNEL` | launcherGame.ts:15-18 | 每个游戏无记录时的默认渠道（终末地 `official`、明日方舟 `arknights`） |
| `gameOfChannel` | launcherGame.ts:21-23 | 渠道 → 所属游戏（与 `launcherService.CHANNEL_GAME` 同源，避免循环依赖重复定义） |
| `ALL_GAMES` | launcherGame.ts:25 | `["endfield", "arknights"]`，切换栏的渲染顺序 |
| `normalize` | launcherGame.ts:27-30 | 非法值 → `null`（私有） |
| `currentGame` 初始化 | launcherGame.ts:32-38 | 从 localStorage 读取并校验，异常回退 `"endfield"` |
| `GameSwitchDirection` | launcherGame.ts:42 | `1 \| -1`：`1` = 往下切（终末地 → 明日方舟），`-1` = 往上切 |
| `switchSeq` / `switchDirection` | launcherGame.ts:50-51 | 本次切换的序号（每次自增）与方向（私有） |
| `emit` | launcherGame.ts:53-55 | 通知全部监听者（私有） |
| `getActiveGame` | launcherGame.ts:57-59 | 读当前游戏 |
| `setActiveGame` | launcherGame.ts:61-72 | 相同值短路；**先算方向（按切换栏里的上下次序）与序号（自增）**，再写内存 + localStorage（try/catch）+ emit |
| `subscribeActiveGame` | launcherGame.ts:74-79 | 注册/退订监听，返回退订函数 |
| `getGameSwitchSeq` | launcherGame.ts:81-83 | 本次切换的序号。界面靠它判断「是不是刚切过游戏」——单看 `activeGame` 分不出「切过一次」与「本来就是这个游戏」，过渡动画就无从触发；也不能拿它当 React `key`（那会把整棵子树重建，玻璃层与滚动位置都跟着丢） |
| `getGameSwitchDirection` | launcherGame.ts:85-87 | 本次切换的方向，界面据此决定新内容往哪个方向让位 |

**备注**：订阅方——`components/custom-titlebar.tsx`（游戏模式下标题栏标题显示当前游戏名 + 标题推入动画）、`components/game-switch-rail.tsx`（左侧切换栏选中态）、`components/game-action-panel.tsx`（面板顶部游戏切换与配置分区）、`layouts/dashboard.tsx`（切游戏后重拉该游戏的渠道/公告/背景 + 页面过渡动画）。

## `src/cards/startup-service.ts`
**职责**：卡片启动任务服务（单例对象）：登记各卡片类型的启动处理器、管理「自动签到用户」名单与「卡片—用户」映射（均持久化到配置服务），启动时并行跑签到任务并对外广播任务状态。
**导出**：`CardStartupService`（startup-service.ts:25）。
**主要依赖**：`@/utils/configService`（getConfig/setConfig）、`@/utils/logger`（logInfo/logError）、`@/stores/guidePreview`（`isGuidePreviewActive`）。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `StartupHandler`（类型） | startup-service.ts:4 | `(roleId: string) => Promise<void>` |
| `StatusListener`（类型） | startup-service.ts:5 | 监听 `{ status: "pending"\|"running"\|"done"\|"error"; error? }` |
| `AutoSignListener`（类型） | startup-service.ts:6 | `(roleId, enabled) => void` |
| `AUTO_SIGN_KEY` | startup-service.ts:8 | 配置键 `"card_auto_sign_users"`（string[]） |
| `MAPPING_KEY` | startup-service.ts:9 | 配置键 `"card_user_mapping"`（`Record<roleId, cardId[]>`） |
| 模块内 Maps/Sets | startup-service.ts:11-14 | `handlers`（cardType→handler）、`taskStatuses`（roleId→状态）、`statusListeners`、`autoSignListeners` |
| `notifyStatusChange` | startup-service.ts:16-23 | 取 roleId 状态并通知该 roleId 的所有监听者（无状态则跳过） |
| `CardStartupService.register` | startup-service.ts:26-29 | 按 cardType 注册启动处理器（同名覆盖）并记日志 |
| `CardStartupService.hasHandler` | startup-service.ts:37 | 是否已注册某类启动任务；`runAll` 据此决定是否走内置兜底 |
| `CardStartupService.getAutoSignUsers` | startup-service.ts:31-38 | 读 `card_auto_sign_users`，异常返回 `[]` |
| `CardStartupService.isAutoSignEnabled` | startup-service.ts:40-43 | 名单是否包含 roleId |
| `CardStartupService.addAutoSignUser` | startup-service.ts:45-52 | 去重后追加、写回配置、广播 `(roleId, true)` |
| `CardStartupService.removeAutoSignUser` | startup-service.ts:54-61 | 过滤移除（无变化则跳过写入）、广播 `(roleId, false)` |
| `CardStartupService.setAutoSign` | startup-service.ts:92 | **设目标值 + 无条件广播**（与 add/remove 的「值未变则提前 return」不同）。批量弹窗/卡片设置都走它，保证多处 UI 同步 |
| `CardStartupService.onAutoSignChanged` | startup-service.ts:145 | 注册自动签到变更监听，返回退订函数 |
| `CardStartupService.updateUserMapping` | startup-service.ts:68-81 | 先把 cardId 从所有 roleId 下移除（空数组删键），再把 cardId 加入 `newRoleId`（`undefined` 表示解绑），最后写回 |
| `CardStartupService.removeCardFromMapping` | startup-service.ts:83-90 | 从所有 roleId 下移除该 cardId 并清理空项 |
| `CardStartupService.getCardIdsByUser` | startup-service.ts:92-95 | 返回 roleId 对应的 cardId 数组（默认 `[]`） |
| `CardStartupService.runAll` | startup-service.ts:142 | **蒙版引导预览期间（`isGuidePreviewActive()`）立即记日志并返回，绝不触发真实签到/远程 API**；否则取 `card_auto_sign_users`，为空直接返回；`Promise.all` 并行执行 `"attendance"`。**handler 缺失时走内置兜底**（动态 import `accountService` + `attendanceService` 自行分流签到），因此**即使没有任何签到卡片也能自动签到**；无处理器才置 `error`；否则 `running` → 执行 → `done`/`error`，每步 `notifyStatusChange` |
| `CardStartupService.getTaskStatus` | startup-service.ts:129-131 | 读单个 roleId 的任务状态 |
| `CardStartupService.subscribe` | startup-service.ts:133-141 | 按 roleId 注册状态监听（Set 去重），返回退订函数 |

**备注**：
- `runAll` 目前只执行 `"attendance"` 一个处理器（即使注册了其他 cardType 也不会跑），且注册必须发生在 `runAll` 之前——`main.tsx` 通过 `loadAllCards()` 同步注册、再 `setTimeout 0` 调用 `runAll` 来保证顺序。
- **自动签到是「按角色的全局开关」，与卡片实例无关**：`card_auto_sign_users` 存的是 roleId，handler 由卡片注册表全局注册一次。所以批量签到弹窗可以给**没有签到卡片**的账号开启自动签到，启动时照样会签；反之删掉卡片也不会关掉该账号的自动签到。
- **单一真值**：所有入口（批量弹窗、卡片设置弹窗、签到页面）都经 `setAutoSign` 读写同一个 `card_auto_sign_users` 并广播 `onAutoSignChanged`，因此各处显示的开关值始终一致。
- 状态四态：`pending` 实际只在类型上定义，运行时写入的是 `running` / `done` / `error`。
- 所有持久化均走配置服务（Tauri 后端存储），非 localStorage。
- 日志 tag：`"StartupService"`，消息前缀 `[Startup]`。
