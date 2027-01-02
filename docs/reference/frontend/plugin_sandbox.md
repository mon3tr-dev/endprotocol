# 外部 JS 插件 iframe 沙箱（前端）

外部插件与内置插件走不同执行路径：内置插件（`plugins/<id>/` 子模块，构建到 `dist/__builtin/` 随包分发）是打包进应用的可信代码，经 `src/plugins/builtinHost.ts` 注入的宿主模块直接复用宿主 React / 组件 / `hostApi`；**所有外部插件都在不透明 origin 的 `iframe` 沙箱中运行**，与宿主 DOM、React 实例、`localStorage` 隔离。Tauri 初始化脚本会注入所有 frame（包括沙箱 iframe），因此 `window.__TAURI_INTERNALS__` / `window.ipc` 在 guest realm 中可见且不可删除，但**无法借此调用后端命令** —— 见 §1「Tauri IPC」行。

## 1. 隔离边界

| 层 | 机制 |
| --- | --- |
| iframe 属性 | `sandbox="allow-scripts"`（**不含 `allow-same-origin`**）+ `referrerpolicy="no-referrer"`；文档 origin 为不透明值 |
| 加载方式 | 宿主读取构建期生成的单文件 IIFE `public/__sandbox/guest.js` 与 `guest.css`，内联进 `iframe.srcdoc`（避免 Tauri 内置协议 `ACAO: <window_origin>` 对不透明 origin 的 CORS 阻断） |
| CSP | `default-src 'none'; script-src 'unsafe-inline' blob:; style-src 'unsafe-inline'; img-src data: blob: <hostOrigin>; font-src data:; media-src data: blob:; connect-src 'none'; object-src 'none'; frame-src 'none'; base-uri <hostOrigin>; form-action 'none'`；配合 `<base href="<hostOrigin>/">` 让相对资源指向宿主自身 |
| 插件源码 | 宿主读取源码文本后经 `init` 传入；iframe 内 `URL.createObjectURL` + 动态 `import()` 求值（Blob URL 属同一不透明 origin） |
| 消息鉴权 | 每次初始化生成 128bit 随机 token；宿主校验 `event.source === iframe.contentWindow` 且 `envelope.token === this.token` |
| 权限裁决 | 全部 `ctx.api` / `ctx.config` / 事件 / 游戏回调 / 贡献注册转为 JSON-RPC；宿主每次重新读取 `effective = declared ∩ granted`，再经 `createScopedApi` 与后端 `plugin_permissions.rs` 二次校验 |
| Tauri IPC | guest realm 能看到 Tauri 注入的 `__TAURI_INTERNALS__`（属性不可配置，删不掉），但调用被两层拦截：① CSP `connect-src 'none'` 阻断 `fetch(ipc://…)` 自定义协议路径；② 回退的 `window.ipc.postMessage` 由 wry 以来源 URL（`about:srcdoc`）上报，Tauri `on_message` 判为非本地来源，在 capabilities 未声明 remote 访问时按 ACL 拒绝，且响应只投递主 frame（沙箱里的 Promise 永不落地）。**改动这两处 CSP 或新增 remote capability 前必须重新评估** |

## 2. 双 iframe 模型

- **runtime iframe（隐藏，每插件一个）**：执行 `apply(ctx)`，处理 `registerPage` / `registerSlot` / `registerGame` / `registerLocales` / `on` / `effect` 等全局注册与事件订阅，并承接游戏 `launcher` / `pageData` 回调。
- **view iframe（每个可见页面 / 槽位 / 游戏面板一个）**：用同一份插件源码与 `ctx` 代理执行 `apply(ctx)`，但 `register*` 只本地捕获组件引用，再挂载指定 `(kind, key)` 的组件；通过 `ResizeObserver` 回传内容高度给宿主，避免双层滚动条。

## 3. 文件与符号

### `src/plugins/sandbox/protocol.ts`

| 符号 | 行 | 说明 |
| --- | --- | --- |
| `SANDBOX_CHANNEL` | 16 | postMessage 通道标识 `ep-plugin-sandbox` |
| `SandboxInitPayload` | 34 | 初始化载荷（mode、源码、清单、effective、locale、route、theme、view） |
| `HostToGuestKind` / `GuestToHostKind` | 54 / 64 | 双向消息类型 |
| `isSandboxEnvelope` | 110 | envelope 结构校验 |

### `src/plugins/sandbox/guest.tsx`（iframe 内运行）

| 符号 | 行 | 说明 |
| --- | --- | --- |
| `send` / `callHost` | 73 / 88 | 向宿主发消息 / 带超时与 id 的 RPC 调用 |
| `createRpcProxy` | 111 | 任意层级 `api.*` 能力代理（函数跨 iframe 转路径字符串） |
| `SandboxLink` / `SandboxNavLink` | 165 / 197 | 宿主路由导航的 iframe 侧链接组件 |
| `createSandboxApi` | 255 | 构造沙箱 `HostApi`：本地 React / glass / icons / router / i18n + RPC 服务；`native.call(method, payload, timeoutMs?)` 透传可选超时，`listen` 注册到本地 `apiHandlers` 后调用 `api.listen` |
| `createSandboxConfigApi` | 342 | 插件配置 RPC 代理（宿主按 `effective.config` 校验） |
| `serializeGameDefinition` / `reviveRpcArgs` / `reviveViewProps` | 361 / 424 / 442 | 游戏定义函数、宿主回调（api / onProgress）与 view props 函数的句柄往返（`launcher` 额外透传纯数据 `processName`）；`reviveViewProps` 用 `callHost("viewFn")` 恢复函数，因此 view 回调（如 `browseFolder`）可返回 Promise 结果 |
| `createSandboxContext` | 458 | 构造沙箱 `PluginContext`（runtime 注册到宿主，view 本地捕获组件） |
| `importPluginSource` | 604 | Blob ESM 动态导入插件入口 |
| `mountView` / `handleInit` / `handleHostMessage` | 654 / 720 / 753 | 视图挂载、插件激活、宿主消息分发（`scope: "api"` 派发到 `apiHandlers`，`scope: "ctx"` 派发到 `ctxHandlers`） |
| `startSandbox` | 864 | 入口：监听 `message` 并发送 `hello` |

### `src/plugins/sandbox/host.tsx`（宿主窗口运行）

| 符号 | 行 | 说明 |
| --- | --- | --- |
| `SandboxHostServices` | 48 | 宿主注入的能力接口（由 `src/plugins/runtime.ts` 实现） |
| `loadSandboxDocument` | 117 | 读取 `guest.js`/`guest.css` 并组装 srcdoc + CSP；只缓存成功结果，失败后清空缓存以便重载重试 |
| `looksLikeHtml` / `fetchSandboxAsset` | 175 / 179 | 判断 fetch 文本是否为开发服务器 SPA 回退 HTML / 读取单个 guest 资源，网络失败、非 2xx 或返回 HTML 时抛出带 URL 与原因的错误 |
| `syncSandboxRoute` / `broadcastSandboxTheme` / `broadcastSandboxLocale` | 70 / 85 / 89 | 由 `src/App.tsx` 的 `SandboxHostSync` 同步路由 / 主题 / 语言 |
| `encodeViewProps` | 242 | 把 view props 中的函数替换为 `__epViewFn` 句柄，避免 structured clone 失败 |
| `stripHostApi` | 277 | 从 view props 中剔除宿主 `api` 对象（guest 使用自己的 `apiProxy`） |
| `SandboxFrame` | 291 | iframe 生命周期与消息鉴权基类（持有 `eventOffs` 内存总线订阅与 `tauriEventOffs` Tauri 事件订阅两张表，`dispose` 时统一解绑） |
| `SandboxFrame.handleCall` | 395 | 能力分发：`config.*`、`register*`、`on/off`、`api.listen`（:480，经 `host.getScopedApi(pluginId).listen` 订阅真实 Tauri 事件并校验白名单）、`emit`、`viewFn`（:521，返回 `handleViewCallback` 的结果供 `callHost` 回传）、`readAsset`、`log`、`api.*` |
| `SandboxFrame.callGame` | 567 | 宿主调用 sandbox 游戏函数（含 `onProgress` 回调句柄） |
| `createProxiedGameDefinition` | 629 | 把序列化游戏定义还原成带 RPC 函数的 `PluginGameDefinition`（含纯数据字段 `processName`） |
| `makeSandboxViewComponent` / `SandboxView` | 700 / 720 | 页面 / 槽位 / 游戏面板的宿主代理组件（`gamePanel` 传入 `browseFolder` 等宿主回调时经 `encodeViewProps` 转为 `__epViewFn` 句柄） |
| `PluginSandbox` | 863 | 外部插件的 runtime iframe 封装（`ready` / `callGame` / `dispose`） |

### 其它

- `pageData` 返回值（`PluginGamePageData`，`src/plugins/types.ts:264-270`）除 `background`/`banners`/`announcements`/`sidebars` 外支持可选 `featured_event`（`PluginGameFeaturedEvent`，`types.ts:258-262`：`image_url`、`hover_image_url?`、`jump_url`），`background`（`PluginGameBackground`，`types.ts:230-235`）支持可选 `overlay_url`；两者为纯数据，经 `gameResult` RPC 原样回传主窗口，由 `dashboard.tsx` 的 `GameBackgroundOverlay` 统一按 cover 几何叠放。
- `src/components/plugin-game-action-panel.tsx` / `src/components/plugin-game-hud-panel.tsx` / `src/components/game-action/plugin-hud-model.ts`：插件游戏右下角 HUD。未声明 `launcher.panel` 时直接渲染主窗口 React 组件 `PluginGameHudPanel`（无 iframe、无原生 `<select>`，复用终末地 `PILL_BASE`/`lg-media-chip`/`ButtonProgressRing`/`ProgressFlyout` 与 portal 汉堡菜单；渠道胶囊与终末地同心几何一致（32px 当前图标、24px 候选图标、`paddingLeft: 4`、最左圆心 x=16 同心），图标按 `channels[].icon`（`PluginGameChannel.icon`，`normalizeGameChannels` 透传）→ `CHANNEL_ICON_SRC[id]` → `short` 回退；**不显示版本胶囊**；主按钮行最左侧为与终末地一致的游戏累计运行时长胶囊：当 `launcher.processName`（可选字符串，如 `"StarRail.exe"`，沙箱桥 `guest.tsx`/`host.tsx` 已透传）存在且 `installed=true` 时，每 5s 调 `getGamePlaytime(game, processName)` → `launcher_get_game_playtime` 拉取后端按进程动态计时的快照，用时钟图标 + `<ElapsedTime>` 平滑滚动展示，`running` 取插件 `status.running`）；`launcher.status` 的 `progress`/`preload`/`lastTask`/`canResume` 与 `launcher.preload`/`launcher.cancel` 驱动进度环、取消、预下载、断点续传按钮文案（`!installed && canResume` 时主按钮显示 `launcher.resume`「继续下载」并触发 `start-install`）与终态通知（沙箱桥 `guest.tsx`/`host.tsx` 已代理 `preload`/`cancel`）。任务进行中主按钮走终末地同款 2.8s 三段轮播（`computePluginTaskStats` / `resolvePluginCarouselItems`：「下载中 N%」（校验为「校验中 N%」）/ 速度 / 剩余时间，1s 快照节流，悬停停住显示取消，网格探针锁宽）；浮层标题由 `resolvePluginProgressTitle` 推导，`downloading` 固定显示 `launcher.downloading`，不透出插件原生状态长句，`currentFile` 仅用于真实文件路径。显式声明 `launcher.panel` 时才走沙箱 iframe 自定义面板。
- `src/plugins/sandbox/entry.tsx`：IIFE 打包入口，导入 `globals.css` 并调用 `startSandbox()`。
- `scripts/build-plugin-sandbox.mjs`：Vite lib 模式（IIFE）把 guest 打成 `public/__sandbox/guest.js` + `guest.css`；`npm run dev` / `npm run build` 前置执行；产物已在 `.gitignore` 中忽略。
- `scripts/verify-package-content.mjs`：`npm run build` 末尾执行，断言 `dist/` 与 `tauri.conf.json` 的 `build.frontendDist` / `bundle.resources` 不含示例插件路径（`examples` / `sample-game` / `native-hello`）或 `plugin.json`（仅 `dist/__builtin/` 下内置插件清单例外），防止示例插件随安装包分发。
- `src/components/plugin-slot.tsx`：通用插件槽位组件 `<PluginSlot name props className />`，渲染 `registry` 中该槽位的贡献并合并传入 props；无贡献返回 null。`app.global` / `attendance.page.actions` / `gacha.page.actions` 已接入。
- `src/plugins/runtime.ts`：`sandboxHostServices` 实现、`createScopedConfigApi`（补齐 `config` 权限判定）、外部插件改走 `PluginSandbox`。
- `src/App.tsx`：`SandboxHostSync` 同步路由、主题、语言并监听 `ep-sandbox-navigate`。

## 4. 与旧插件的兼容性

- `ctx.api.React` / `api.ui` / `api.icons` / `api.router` / `api.i18n` 在沙箱内是独立实例（同款 React 19 与玻璃组件，同一份全局样式），因此 `examples/plugins/sample-game/main.js` 等既有插件无需改动即可运行。
- 函数与 React 组件无法跨 postMessage 传递：页面 `icon` 仅支持字符串图标名，游戏 `icon` 仅支持字符串或 `{ asset }`；`registerPage` / `registerSlot` 的 `component` 由宿主替换为 `SandboxView` 代理。
- `api.listen` 与 `ctx.on` 的事件来源不同：`api.listen` 经宿主 `getScopedApi(pluginId).listen` 订阅真实 Tauri 事件（范围限公共事件、`plugin:<id>:*`、`pluginConfigChanged`），因此能收到原生 DLL `host_call("emit")` 发出的 `plugin:<id>:*` 事件；`ctx.on` 订阅的是 `onPluginEvent` 插件内存事件总线（对应 `ctx.emit`）。两者在宿主侧分别缓存解绑函数（key 前缀 `tauri:` / `ctx:`），最后一个 guest handler 移除时发送 `off`（`scope: "api" | "ctx"`）解绑，`dispose` 兜底全部解绑。`config.onChange` 仍通过配置变更通知转发；`emit` 仅允许 `plugin:<id>:*` 与公共事件白名单。
- 显式自定义游戏面板（`launcher.panel`，可选逃生舱）收到 `PluginGamePanelProps`（`src/plugins/types.ts`）：除 `installPath` / `channel` / `channels` / `setInstallPath` / `setChannel` 外，宿主 `src/components/plugin-game-action-panel.tsx` 还传入 `browseFolder()`——在宿主侧弹出系统目录选择框、持久化路径并自动调用 `launcher.detectChannel` 更新渠道，返回所选路径（取消/失败为 `null`）。沙箱面板无需也不能通过 `api.services.launcher` 自行选目录（该服务对外部插件默认拒绝）。


## 4. 内置插件宿主桥（builtin）

### `src/plugins/builtinHost.ts`

**职责**：安装 `globalThis.__EP_PLUGIN_HOST__`，按模块名向内置插件 IIFE 暴露宿主模块；`runtime.ts` 在加载内置插件前调用 `installBuiltinPluginHost()`，插件源码中的 `src/host/*.ts` shim 只从该全局对象取模块，不直接打包宿主依赖。

| 导出 / 模块 | 说明 |
| --- | --- |
| `installBuiltinPluginHost()` | 幂等安装全局宿主模块表（react、react/jsx-runtime、react-i18next、react-router-dom、@tauri-apps/api/core、echarts、@/components/ui/glass、app-icon、icons、global-alert、page-header、logger、messageStore、configService、stores/inAppBrowser、hooks/useMediaQuery 等） |
| `invoke` | 暴露给内置插件的 Tauri invoke 封装 |

### `scripts/build-builtin-plugins.mjs`

**职责**：扫描 `plugins/*/plugin.json`，校验插件 id，执行各插件仓库的 `scripts/build.mjs`，检查 `dist/<entry>` 产物，复制到 `public/__builtin/<id>/`，读取 `dist/README.md` 并写出 `public/__builtin/index.json`（`{ plugins: [{ id, entry, manifest, readme? }] }`）。产物目录 gitignore，由 Vite 构建原样复制进 `dist/__builtin/`。

### `src/plugins/runtime.ts`（builtin 部分）

- `loadShippedBuiltins()`：从 `window.location.origin/__builtin/index.json` 读取随包内置清单；
- `loadBuiltinModule(record)`：优先使用用户目录覆盖包（`<app_data_dir>/plugins/<id>/`，清单必须 `builtin: true` 且 id 在随包索引中），否则 fetch 随包入口；通过 `new Function` 求值 IIFE 取 `EndProtocolBuiltinPlugin`；
- 内置记录始终视为 `source: "builtin"`，用户目录存在覆盖包时携带 `dir`（插件管理页据此提供「移除更新覆盖」）；移除覆盖后恢复随包版本与清单；
- 内置更新同样支持 `checkPluginUpdate` / `updatePlugin` / `maybeCheckDueUpdates`，检查 URL 可回退随包清单的 `update.url`；
- 槽位注入（`app.global` / `attendance.page.actions` / `gacha.page.actions` / `settings.sections`）随插件事务注册，停用 / 重载 / 卸载时自动 dispose。

## 5. 插件市场页（marketplace）

### `src/pages/marketplace.tsx`（路由 `/marketplace`）

**职责**：独立**全屏**插件市场页面（不再内嵌在 `/plugins` 页；侧边栏底部导航「插件市场」与侧边栏搜索目录 `nav-marketplace` 进入，`/marketplace` 已加入 `App.tsx` 的 `ROUTES` 恢复白名单；路由由 `src/layouts/fullscreen.tsx` 的 `FullscreenLayout` 承载，**不走 `DashboardLayout`**，不渲染应用侧边栏、底栏与页面内边距）。页面形态参考 Qoder 插件市场（整窗双栏）：左侧固定导航栏（`wide:` 桌面显示，`w-64`，自身不铺底色、毛玻璃来自 `FullscreenLayout` 的 `frost-with-sidebar` 磨砂层，宽度由 `App.tsx` 的 `frostSidebarWidth="16rem"` 对齐——品牌图标 + 标题 + 平台域名 + 返回应用按钮、分类集合列表（全部插件 / 已安装 / 按分类聚合，带数量；选中态在进入详情后清空）、底部「网页版」按钮）+ 右侧主区（顶栏：搜索框 / 刷新；详情态改为「返回市场」+ 包名；窄屏顶栏带返回应用 + 网页版图标按钮，其下为横向分类条 `wide:hidden`）+ 可滚动内容区（列表：16:9 封面卡片网格，`sm:2 / xl:3 / 2xl:4` 列；详情：`renderDetail` 渲染封面与配图缩略图切换画廊、名称 / 标识 / 作者 / 描述、下载量 / 最新版本 / 更新时间统计、安装按钮、项目主页、README（`PluginReadme` 渲染）、版本历史、插件信息、安装说明、网页版链接）。数据经 `src/utils/marketplaceService.ts` 从 `https://marketplace.msk-network.cn/api/packages`（公开只读）拉取；列表响应已含 `readme` / `versions` / `coverUrl` / `images`，无需额外请求。

| 导出 | 位置 | 说明 |
| --- | --- | --- |
| `default MarketplacePage` | 组件 | 状态：`items` / `loading` / `refreshing` / `error` / `query` / `collection`（`all` \| `installed` \| `category:<分类>`）/ `selectedId` / `activeMedia` / `installingId`；已安装列表来自 `usePluginInfos()`；分类与搜索均在客户端本地过滤（一次拉全量，按 `sort=updated`）；`selectedId` 命中包时右侧主区渲染 `renderDetail(pkg)`（左栏保持可见），否则渲染列表；`selectCollection` 切分类并清空 `selectedId`；`goBackToApp` 读 `window.history.state.idx`：有历史退一格（`navigate(-1)`），否则回 `/`（启动恢复直达 `/marketplace` 时） |

**安装链路**：第三方风险确认弹窗（复用 `plugins.third_party_warning_*` / `plugins.cancel`）→ `installPluginFromUrl(pkg.id, zipUrl, pkg.latest.sha256)`（后端 `plugin_install_url`，SHA-256 校验；`downloadUrl` 经 `absoluteMarketplaceUrl` 拼成绝对 HTTPS URL）→ `refreshExternalPlugins()` 刷新 `usePluginInfos()` 订阅 → 成功 / 失败均经 `addMessage` 提示，失败同时 `logger.warn` 记录。已知分类 `plugin/game/tool/theme/service` 用 `marketplace.categories.*` 文案，其余分类原样显示。

### `src/utils/marketplaceService.ts`

**职责**：市场公开 API 的客户端封装与类型定义（页面不直接散写 `fetch`）。**导出**：`MARKETPLACE_ORIGIN`（`https://marketplace.msk-network.cn`）、`LocalizedText`、`MarketplaceVersion`、`MarketplaceImage`、`MarketplacePackage`（含 `coverUrl: string | null`、`images[]`、`latest`、`versions?`、`readme?`）、`MarketplaceListResult`（`{ ok: true; packages }` \| `{ ok: false; error }`）、`absoluteMarketplaceUrl(url)`（相对路径拼平台域名，已是 http(s) 原样返回）、`fetchMarketplacePackages({ query?, category?, sort? })`（`GET /api/packages`；失败不抛异常，`logger.warn` 后返回 `{ ok: false, error }`）。

**平台契约**：市场平台本体为独立仓库 `endprotocol-marketplace`（`F:/endprotocol-marketplace`，Cloudflare Workers + D1 + R2）；插件包**必须上传封面**（创建接口为 multipart 且 `cover` 必填），可选最多 6 张展示配图，封面 / 配图由平台 `/api/packages/:id/cover` 与 `/api/packages/:id/images/:imageId` 从 R2 直出；`update.json` 端点与客户端更新器契约见 `src/plugins/types.ts` 的 `PluginUpdateMeta`。
