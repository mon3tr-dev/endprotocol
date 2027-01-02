# 布局与仪表板/签到/勋章页面 — 文件功能参考

> 逐文件精读源码生成。行号基于当前工作区版本，仅用于快速定位。

## `src/layouts/dashboard.tsx`
**职责**：全局仪表板外壳布局。根据 `launcherMode` 切换**三个**前台：

- `game`（Windows）：游戏启动器全屏背景 + 顶部中央背景模式悬浮切换器 + 底部公告/轮播 + 游戏操作面板；
- `data`：侧边栏 + 可滚动内容区，包裹所有业务页面；
- `skland`：森空岛媒体推送整页（直接渲染 `pages/media-feed.tsx`）。

**蒙版引导示例预览**：当 `useGuidePreviewActive()` 为真时，三个前台都改为渲染 `GuideSamplePage`（数据模式按当前 `location.pathname` 分发、森空岛模式 `mode="skland"`、游戏模式 `mode="game"` 且使用本地背景图与标题栏控件），不挂载真实页面/懒加载分包、不执行启动器公告与背景请求。

同时负责加载背景媒体与公告数据、在游戏/数据模式间挂起与恢复内置浏览器；非 Windows 平台固定使用 data 模式且不请求启动器公告/背景。

⚠️ **`skland` 分支不渲染 `Sidebar`**（推流页需要整窗宽度：详情左栏 46% + 右栏评论并排，侧栏再占 288px 会明显拥挤），
也**不挂 `frost-with-sidebar`**（没有侧栏就不该有侧栏那半条横向磨砂）。
标题栏与窄屏顶栏保留（窗口拖拽/关闭按钮、返回、消息入口不能丢），退出推流走标题栏的模式拨杆。

**官方叠加层挂载**：游戏模式页面层（`pages.map` 每项的 `absolute inset-0 flex flex-col`）在背景层（`fixed inset-0 z-0`）之后、`CustomTitlebar brandOnly` 之前渲染 `<GameBackgroundOverlay overlayUrl={page.background?.overlay_url ?? null} featuredEvent={page.data.featured_event ?? null} />`（`src/components/game-background-overlay.tsx`），叠加星铁 logo、版本主题字与「版本热点」按钮并随整页推移一起移动。

**导出**：`export default function DashboardLayout`（默认导出，React 组件，接收 `{ children }`）。
内部拆成两层：`DashboardLayout` 只是一个 fragment——`<DashboardShell>{children}</DashboardShell>` + `<InAppBrowser />`；
三个前台的整页渲染全在**未导出**的 `DashboardShell` 里。

**主要依赖**：
- 项目内：`@/components/custom-titlebar`（`CustomTitlebar`）、`@/components/dashboard-sidebar`（`Sidebar`）、`@/components/in-app-browser`（`InAppBrowser`）、`@/components/game-action-panel`（`GameActionPanel`）、`@/components/game-sidebar-rail`（`GameSidebarRail`，游戏模式右侧官方社媒栏）、`@/stores/launcherMode`（模式、背景媒体与 `game_bg_mode` 的可订阅 store，含 `setGameBgMode`）、`@/stores/inAppBrowser`（`openInAppBrowser`/`suspendInAppBrowser`/`resumeInAppBrowser`）、`@/utils/launcherService`（`getNoticeContent`/`getBackgroundImage` 与 `GameChannel`/`BannerItem`/`AnnouncementItem`/`SidebarItem` 类型）、`@/utils/platform`（`isWindowsPlatform`）、`@/utils/startupProgress`（`trackStartupTask`）。
- 项目内（续）：`@/components/ui/glass`（`GlassProgressCircle`，作为懒加载页面的 `Suspense` 兜底——与页面自身的加载态用同一种环）、`@/utils/configService`（`getConfig`/`setConfig`，读写侧边栏折叠状态）、`@/components/guide-sample-page`（`GuideSamplePage`，引导期间静态示例页）、`@/stores/guidePreview`（`useGuidePreviewActive`，读取预览开关）。
- 第三方：`react`（`useState`/`useEffect`/`useRef`/`Suspense`）、`react-router-dom`（`useLocation`）、`clsx`、`react-i18next`（`useTranslation`）、`morphicons/react`（`MorphIcon`）、`lucide`（`ChevronLeft`/`ChevronRight`/`Video`/`Image as ImageIcon`）。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `DashboardLayoutProps` | dashboard.tsx:56-58 | 接口，仅含 `children: React.ReactNode` |
| `DashboardLayout` | dashboard.tsx:60 | 页面外壳组件：见下方「内部结构」 |
| `DashboardShell` | dashboard.tsx:118 | 内部组件（未导出）：真正的三前台外壳（森空岛 / 游戏 / 数据三个 early-return 分支都在这里）。**不含** `InAppBrowser` |
| `MobileTopBar` | dashboard.tsx:856 | 内部组件（未导出）：**窄屏顶栏**（**仅 DATA MODE 分支渲染**；SKLAND 分支不渲染它，避免与 Feed 自带安全区顶栏叠两层）——左侧**下拉箭头**（打开「更多工具」顶部抽屉）、居中标题 `ENDPROTOCOL`、右侧铃铛。props `onOpenDrawer: () => void`。「无需返回键」的 `NAV_PATHS` 为 `["/", "/attendance", "/gacha", "/account"]`（森空岛走模式不在其中；待办 `/todo` 移出底部导航后恢复显示返回键） |
| `MORE_TOOLS` | dashboard.tsx:1008 | 「更多工具」矩阵的次级入口表：干员/蚀刻章/地区/帝江号/公开招募/基地/游戏数据/设置/开发者（插件页面另由 `pluginPages` 追加），每项 `{ key, path, labelKey, Icon }`，顺序即网格顺序 |
| `MobileMoreTools` | dashboard.tsx:993 | 内部组件（未导出）：顶部抽屉内容的**矩阵（网格）**——`grid grid-cols-4` 排列「图标 + 短标签」，全宽贴顶；按 `isNavVisible` 与当前账户游戏过滤（开发者入口仅开发者模式开启时出现）；点击先 `runDashboardLeaveHandler()`（标签页截图）再跳转并关抽屉。**滚动链路**：调用方容器必须是 `flex flex-col`（`flex-1 min-h-0 overflow-hidden`），本层用 `flex-1 min-h-0 overflow-y-auto` 才能从抽屉的 `max-h-[85dvh]` 分到受限高度并真正滚动 |
| `BG_SWITCH_TRIGGER_HEIGHT` | dashboard.tsx:612 | 浮出触发区：指针距窗口顶部 ≤150px |
| `BG_SWITCH_TRIGGER_HALF_WIDTH` | dashboard.tsx:613 | 浮出触发区：指针水平距窗口中线 ≤220px |
| `BG_SWITCH_HIDE_DELAY` | dashboard.tsx:614 | 离开触发区后 300ms 收起 |
| `BG_MODE_OPTIONS` | dashboard.tsx:616-631 | 两个选项：`video`（`Video`）、`image`（`ImageIcon`），标签键 `settings.game_launch.bg_media_video` / `bg_media_image` |
| `GameBackgroundSwitch` | dashboard.tsx:637-735 | 内部组件（未导出）：游戏界面顶部中央的背景模式悬浮切换器；props `mode: GameBgMode`、`media: LauncherBgMedia`；监听 window `mousemove` 控制浮出/收起动画，点击图标调用 `setGameBgMode`（与设置页共用 store），`video_url`/`image_url` 缺失的选项禁用；激活态按当前游戏可用的媒体回退（如无视频时显示图片激活），全局模式偏好不变 |
| `guidePreviewActive` | dashboard.tsx:126 | `useGuidePreviewActive()` 返回值；引导预览期间跳过启动器预取/初次拉取、账户游戏同步并在三个前台分支替换为 `GuideSamplePage` |

**内部结构**：
- 1-52 行：导入与常量（`STORAGE_KEY_CHANNEL` 已随「按游戏分区」改造移除，渠道改由 `readGameChannel(game)` 读 `launcher_channel[_arknights]`）。
- 126 行：`guidePreviewActive = useGuidePreviewActive()`；282-285 行 `prefetchOtherGame` 效果与 292-298 行初次补拉效果均在预览期间直接 return；321-342 行账户/游戏同步 effect 依赖 `guidePreviewActive`，预览关闭后刷新真实账户。
- 451-460 行：森空岛前台 `<main data-guide="page-content">` 在预览时渲染 `<GuideSamplePage mode="skland" />`，否则渲染 `<MediaFeedPage />`。
- 游戏前台预览分支（`isGameMode && guidePreviewActive`）：背景优先使用离线快照中的真实游戏主视觉 `guideSnapshot.launcher[activeGame]?.backgroundUrl`（本地 `/assets/guide-snapshot/launcher/...`，缺失时回退 `illustration_background.png`）+ 渐变遮罩、标题栏品牌区 + 右侧仅控件覆盖层、`data-guide="page-content"` 容器与 `<GuideSamplePage mode="game" game={activeGame} />`，不挂 `GamePageContent` / `GameActionPanel` / `GameSwitchRail` / 截图图库。
- 747-758 行：数据模式 `<main data-guide="page-content">` 下方 `#dashboard-main` 在预览时渲染 `<GuideSamplePage mode="data" pathname={location.pathname} />`，否则渲染 `Suspense + children`；`831-838` 行为导出 `DashboardLayout`（页面调用链未变）。
- 54 行：旧键名注释（仅用于把历史选择迁移到按游戏分区的键上）。
- 60-83 行：组件声明与全部状态：`location`(useLocation)、`mobileOpen`（移动端抽屉开关）、`sidebarCollapsed`（桌面端侧边栏折叠为窄轨，初始 `false`）、`viewMode`（初始 `getLauncherMode()`）、`bgMediaMode`（初始 `getGameBgMode`）、`activeGame`（当前选中的游戏，初始 `getActiveGame()`）、`channel`（按游戏分区读取的 `GameChannel`，初始 `readGameChannel(getActiveGame())`）。
- 95-118 行：**整页推移**的状态：`push`（`PushState`：出栈页 / 入栈页 / 方向）、`pushProgress`（动画进度 0→1）、`pushRafRef`（rAF 句柄）、`pushProgressRef`。
- 120-167 行：`runPush(from, to, direction)`——rAF 驱动的推移动画（460ms，缓动与 `--lg-ease-emphasized` 一致）。**用 rAF 而不是 CSS transition**：两页的位置都由同一个进度算出来，CSS 要写两套 keyframes 且难以保证严格同步（一边先到、一边后到就穿帮了）。
- 169-181 行：`subscribeLauncherMode` 订阅 → 同步 `viewMode`；`prevModeRef` + effect 处理 `game ⇄ data` 的内嵌浏览器暂停/恢复。
- 193-204 行：订阅 `subscribeGameBgMode`，同步 `bgMediaMode`。
- 206-236 行：订阅 `subscribeActiveGame` → 切游戏时同步 `activeGame` 与该游戏的 `channel`，并触发**整页推移**：先看新页数据在不在缓存里（`getCachedPageData`），在就直接推，不在就等 `fetchPageData` 拉完再推（等的时候旧页还留在原地，不会出现「新页一片空白」）。
- 238-241 行：`prefetchOtherGame(activeGame)`——预取另一个游戏的数据，第一次切过去时不用等网络。
- 243-252 行：**初次进入补拉当前游戏**——页面数据缓存是模块级 Map（`game-page.tsx` 的 `pageCache`），F5 刷新/应用启动后为空，而预取只拉「另一个游戏」，当前游戏的背景与公告会一直空着（切一次游戏才恢复）。挂载时缓存没有当前游戏数据就 `fetchPageData`，完成后 bump `pageDataVersion` 触发 `pages` useMemo 重算（缓存读取不进依赖，靠这个版本号触发）。
- 243-249 行：`channel` 变化时若跨了游戏，把游戏选择也跟上（`setActiveGame(owner)`）。
- 251-264 行：读取配置 `sidebar_rail_collapsed` 初始化 `sidebarCollapsed`；`toggleSidebarCollapsed()` 切换并持久化。
- 266-272 行：卸载时 `setLauncherBgMedia(null)` 清理背景。
- 278-330 行：**页面层**（`pages`，`useMemo`）——推移期间渲染哪几页、每页的位移与数据。非推移时只有当前页；推移时是出栈页 + 入栈页两页，各自带着自己的背景与数据。

**游戏切换：整页推移**：
切游戏时不是「各处淡入淡出」，而是**两页同时在场、整页推移**：
- 往下切（《终末地》→《明日方舟》）：新页从下方进入，把旧页往上方推出视口。
- 往上切：方向相反。
- 每页是一个绝对定位的整屏容器（`transform: translateY(...)`），背景、横幅、公告、操作面板、标题栏品牌区都在这一页里，跟着一起被推走。
- **只动 transform，不做淡入**：元素 opacity < 1 会让它成为 backdrop root，自身与后代的 backdrop-filter 当场失效，玻璃退化成半透明色块（globals.css「动效系统」的硬约束）。
- **引导锚点**：`layouts/dashboard.tsx` 的森空岛与数据模式 `<main>`（`452` / `748` 行）、游戏示例预览容器（`500` 行）以及 `components/game-page.tsx` 的游戏内容层均带 `data-guide="page-content"`，供 `AppGuide` 在自动切换页面/视图模式后高亮内容区。
- **数据必须先于动画到位**：后台拉公告/背景要走 HTTP，耗时不可控，所以按游戏缓存 + 预取另一个游戏（见 `components/game-page.tsx`）。

**标题栏拆两半**（避免重复窗口按钮）：标题栏整条渲染两份会出现**重复的窗口控制按钮**，整条只渲染一份则品牌区（游戏名）不会跟着页面走。所以 `TitlebarBrand` 随页面走（两页各一份，`brandOnly`），`TitlebarControls`（铃铛 + 窗口三键）固定在右上角（只一份，`controlsOnly`）。

- 264-492 行：**GAME MODE 分支**：
  - 296-305 行：标题栏右侧区（`controlsOnly`）——固定不动，不跟页面走；覆盖层容器 `self-end` 只占右侧控件自身宽度（整宽的 `pointer-events-auto` + drag region 会盖住页面层品牌区，模式拨杆点不动）。
  - 307-... 行：**页面层**（`pages.map`）：每页一个 `absolute inset-0` 容器，`transform` 为该页当前的位移、`zIndex` 出栈页 0 / 入栈页 1（useMemo 依赖含 `pageDataVersion`——初次拉到页面数据后 bump 触发重算，否则刷新后背景/公告一直是空的）；页内含全屏背景（`<video autoPlay loop muted playsInline>`，或图片分支用 CSS 背景层：`background-size: cover` + `background-position: center` + `background-repeat: no-repeat`，即保持原始宽高比、取 `max(W/w, H/h)` 等比缩放到恰好完全覆盖视口、不留空白，溢出的长边方向居中裁掉；再叠加渐变遮罩；无资源时使用 CSS 渐变占位）、标题栏品牌区（`brandOnly`）、背景模式切换器、`GamePageContent`（右侧社媒栏 + 终末地截图图库入口 + 底部横幅公告盒 + 操作面板）。
  - **`InAppBrowser` 不挂在这里**（也不挂在任何前台分支里）——见下方「`DashboardShell` 之后」条目。这里只提它当初为什么曾挂在页面层之外：页面层带 `zIndex`（`enter ? 1 : 0`），自身就是一个层叠上下文，里面写 `z-40` 只在该层内部排序、对外只表现为「父层的 z-index」；标题栏右侧区是根层 `z-20`，`20 > 1`，于是铃铛与窗口按钮会压在内置浏览器工具栏之上——浏览器的关闭按钮正好落在铃铛那一格，点 × 打开的是消息面板、浏览器关不掉（用户报的「关闭按钮和消息按钮重合了」）。页面层还带 `transform`（推移），会把 `absolute` 后代一起推走，原生子 Webview 按视口坐标贴图就会错位；推移期间两页同场，挂在页面层里会**同时存在两个** `InAppBrowser` 实例。
  - 页面层之后：`GameSwitchRail`（左侧贴边游戏切换栏）——**只挂载一份、放在页面层之外**：它本身 portal 到 body、fixed 贴左边缘，不随页面推移；放进页面层会导致每次切换随新页重新挂载出收起态的新实例（portal 后入者的 DOM 顺序在上，盖住旧实例），表现为切一下游戏左侧栏就收回去、要再动一下鼠标才重新展开。
  - **游戏模式不挂磨砂层**：背景是视频，标题栏保持背景本身清晰（原先的 `.frost-main frost-titlebar-only` 已移除）。
- 494-609 行：**DATA MODE 分支**（默认业务界面）：
  - 497 行：`dashboard-background` 背景层；515 行：`CustomTitlebar`（**仅在非窄屏模式渲染**：`hidden wide:block`）。
  - 渐变磨砂层：`.frost-main frost-with-sidebar` 全屏覆盖层（504-512 行，`--frost-sidebar-w` 按折叠状态写入 `288px`/`64px`），纵向遮罩对应标题栏、横向遮罩对应侧边栏，两者取并集形成连通的 L 形强区；**游戏模式不再铺磨砂层**（原先的 `.frost-main frost-titlebar-only` 已移除，标题栏直接露出背景视频）。放在背景层之上、veil 之下、内容层之下。
  - **窄屏顶栏**：`<MobileTopBar onOpenDrawer={() => setMobileOpen(true)} />`（`hidden narrow:block`）。⚠️ **显隐走 `narrow:` 变体而不是 `lg:` 断点**：窄屏模式只看操作系统（`isNarrowLayout()`，仅 Android）。若按视口宽度判定，桌面窗口一拖窄，桌面标题栏（含 `data-tauri-drag-region` 与最小化/最大化/关闭按钮）就被换成这条顶栏 —— 而窄屏顶栏按设计不带窗口控制，窗口既不能拖也关不掉。桌面标题栏（`CustomTitlebar`）在真正窄屏下不适用：它带数据/游戏模式拨杆与三个窗口按钮，移动端既没有窗口可控制、模式拨杆也只在 Windows 上出现（见 `custom-titlebar.tsx` 里 `isWindowsPlatform()` 的判断），整条排布在 375px 宽的屏上必然溢出。窄屏顶栏自带头部安全区（`.mobile-top-bar` 的 `padding-top: var(--safe-area-top)`）。
  - 519-529 行：桌面端侧边栏（容器 `hidden wide:flex`，同样只看操作系统）——外层 `div` 宽度在 `w-72` 与 `w-[64px]` 间以 `transition-[width] duration-300 ease-out` 平滑过渡（`overflow-hidden` 裁剪），向 `<Sidebar collapsed={sidebarCollapsed} onToggleCollapsed={toggleSidebarCollapsed} />` 传入折叠状态与切换回调。
  - 531-563 行：移动端「更多工具」**顶部抽屉**（`mobileOpen` 为真时渲染遮罩 + 从顶部滑下的面板，`animate-slide-down-top`）。**Android 端不适配侧边栏式的抽屉**：原先的左侧抽屉（`inset-y-0 left-0` + `animate-slide-in-left` + `.frost-drawer` 磨砂层）已改为**从顶部展开的全宽抽屉**（`inset-x-0 top-0` + `max-h-[85dvh]`，材质用面板自身的 `lg-regular`，与底部导航胶囊、消息底部抽屉同一材质；不再用 `.frost-drawer` 磨砂层，因其 `fixed bottom: 0` 全高层会在滑入动画结束后向下多铺一截盖住页面）。抽屉容器带 `padding-top: var(--safe-area-top)` 内联样式，让 Android/iOS 状态栏不压住抽屉内容。**抽屉有显式头部**（「更多工具」标题 + 关闭按钮）：遮罩点按在窄屏上容易误触（内容区贴边时），必须有一个看得见的关闭入口。
    - ⚠️ **抽屉必须 `createPortal` 到 body**：这段 JSX 在 `<div class="relative z-10 flex flex-1 overflow-hidden">` 里面，那个容器有 `z-10` —— **它建立了一个层叠上下文**。抽屉的 `fixed z-[60]` 只在该上下文**内部**排序，对外只表现为「父容器的 z-10」。于是同为 root 层元素的窄屏顶栏（`sticky z-30`）与底部导航（`fixed z-40`）都会**盖在抽屉上面**：顶栏压住抽屉头部（标题与关闭按钮点不到）、导航浮在抽屉内容上（抽屉底部一截永远被压住）。portal 到 body 后抽屉与遮罩回到 root 层，`z-[60]` 高于顶栏的 z-30 与导航的 z-40，层级才正确（模拟器实测确认）。
  - 559-588 行：`<main>` 滚动容器（`overflow-y-auto overflow-x-hidden scroll-touch p-3 sm:p-4 lg:p-8 lg:pt-6 pb-28 wide:pb-8`）。**`overflow-x-hidden` 不能省**：`overflow-y-auto` 会让 `overflow-x` 被计算成 `auto`，任何超宽内容都会在 `<main>` 上生出一条横向滚动条；窄屏模式下卡片已改为单列堆叠（见 `cards/card-container.tsx` 的 `isNarrow`），这里是第二道保险。**`pb-28` 是给底部导航条留的位置，且只在窄屏模式下需要**（`wide:pb-8` 恢复桌面值 —— 桌面永不渲染底部导航）。内部 `div` 带 `id="dashboard-main"`（562，仪表盘快照的截图基准：`tabSnapshotService` 以它的视口矩形计算截取区域）并以 `location.pathname` 为 key 强制路由切换时重挂载，其中 `<Suspense>` 包裹 `{children}`，懒加载页面 chunk 未就绪时以居中的 `GlassProgressCircle`（不定量 lg）作为兜底（布局外壳保持挂载）。
  - **`#dashboard-hscroll-slot` 横向滚动条槽位**（`<main>` 之后、同一 flex 列）：`<div id="dashboard-hscroll-slot" class="dash-hscroll-slot shrink-0 px-3 sm:px-4 lg:px-8" />`。卡片网格把自己的**原生横向滚动条** portal 进这里（`components/ui/horizontal-scroll-proxy.tsx`），原因：网格高约 1400px，原生横条画在**它自己的底边**，不滚到底根本看不见。槽位独立占位，`<main>` 因 `flex-1` 自动让出这 8px，横条因此永远贴在窗口底边、不遮挡内容、左右留白与 `<main>` 内边距对齐（与纵向细滚动条是同一套 `[data-ovs]` 样式）。`globals.css` 的 `.dash-hscroll-slot:empty { height: 0 }` 保证其它路由不会多出一条空白。
  - **底部导航条**：`<MobileBottomNav game={activeGameAccountGame} />`（`hidden narrow:block`）。**原先的「右下角浮动菜单按钮」已撤除** —— 它和仪表板的「添加卡片」FAB（同样固定在右下角）会重叠，两个半透明圆钮叠在一起互相遮挡。底部导航条最右一格是**「我的」**（跳 `/account`，展示头像 / 昵称 / 等级等基础信息，与一般应用一致）；次级工具入口收进顶栏下拉箭头的「更多工具」顶部抽屉。胶囊高 **62px**（`h-[62px]`，52px 时滑块指示器的框线与文字贴死、58px 实测仅剩 2dp，62px 留 4dp，详见 [components_sidebar_charts.md](components_sidebar_charts.md)）；`DashboardFAB` 与 `BackToTopFab` 的移动端 `bottom` 都按这个高度抬高让位（前者 `5.5rem`，实测与胶囊间距 18dp），改胶囊高度要一起复核。
  - **`activeGameAccountGame`**：当前选中**账户**的游戏（`endfield` / `arknights`），与 `activeGame`（启动器的游戏页）不是一回事 —— 前者决定「哪些页面 / 卡片对当前账户可用」（侧栏过滤），后者决定「游戏模式里显示哪个游戏」。由 `getSelectedAccount()` + `getAccounts()` 取出，并监听 window `accountChanged` 刷新（账户切换后底部导航要立刻换掉上个账户允许的入口）。
- 612-735 行：背景模式切换器实现——触发区常量（612-614）、选项表 `BG_MODE_OPTIONS`（616-635）、`GameBackgroundSwitch`（637-735）：固定定位在 `top-12`（标题栏下方）居中，隐藏态 `-translate-y-2 scale-95 opacity-0 pointer-events-none`，显示态复位（`transition-all duration-300 ease-out` 浮出动画）；胶囊容器内为滑动主色指示块 + 两个图标按钮（`h-8 w-9`，`MorphIcon size=16`），激活态按有效媒体类型显示，激活图标使用 `text-primary-foreground`。

**`DashboardShell` 之后：`InAppBrowser` 的挂载约束**（⚠️ 改这里之前先读完）：

```tsx
// dashboard.tsx 末尾
export default function DashboardLayout({ children }: DashboardLayoutProps) {
  return (
    <>
      <DashboardShell>{children}</DashboardShell>
      <InAppBrowser />
    </>
  );
}
```

- **必须挂在三个前台分支之外**（森空岛 / 游戏 / 数据），也就是 `DashboardShell` 的**外面**。三个分支各自 `return` 整页、是 early return，谁先命中谁返回，后面的内容根本不会被求值 —— 挂进任何一个分支就等于「只有那个前台里点链接才有反应」，其它前台调 `openInAppBrowser` 只静默改掉 store，界面毫无变化，表现就是**链接点了没反应**。
- 历史教训（这条 bug 出现过一次）：`2c3411c` 把浏览器放进 game 页面层；`4b100c2` 把它提到 game 分支根层（当时只有 game / data 两个分支，所以没漏）；`129a4ce` 新增森空岛分支时**插在 game 分支之前**，early return 一跳过，森空岛前台就彻底没有内置浏览器了 —— 而作者主页 / 合集 / 通知里的简介链接全在森空岛前台，于是「简介里的链接点了没反应」。**新增任何前台分支时必须复核这里。**
- 一份实例：放在 fragment 里只有一份，前台切换不会重建原生 Webview（挂进分支则会随分支切换卸载重挂）。
- **`fixed inset-0 z-[400]`**（不再是 `absolute inset-0 z-40`）：
  - `fixed`：父级现在只是 `<></>`，没有 `relative` 容器可依赖；`fixed` 直接以视口为参照铺满整窗，也不受祖先 `transform`（页面推移）影响 —— 原生子 Webview 按视口坐标贴图，被推一下就会错位。
  - `z-[400]`：浏览器经常从弹窗/抽屉里被调起（设置 → 账号 → 详情弹窗里点简介链接，`CustomModal` 是 `z-[100]`；`game-launch-settings` 到 `z-[320]`；各类 `GlassAlertDialog` 覆盖到 `z-[300]`）。原来的 `z-40` 会被整层压死，工具栏看不见也关不掉 —— 和「点了没反应」是同一个观感。上限要避开 `tooltip z-[9000]`、各类下拉 `z-[9999]`、标题栏消息面板 `z-[10005]`、更新弹窗 `z-[10010]`、图片查看器 `z-[10020]`：这些是真正「永远在最上」的层。
  - 浏览器自带的关闭确认弹窗（`components/close-confirm-dialog.tsx`）必须仍可点，所以它的 `GlassAlertDialog.Backdrop` 显式提到 `z-[410]`（高于浏览器、低于 tooltip）。改这两个 z 值时**必须一起改**。
- 浏览器仍是**普通覆盖层、不是 portal**；原生子 Webview 永远画在 DOM 之上，`z-index` 对它无效，所以 z 只决定工具栏 / loading 这些 DOM 部分与其它弹层的先后，`measureBounds` 量矩形时也仍以工具栏下沿为 y 的下限。

**备注**：
- **invoke 命令**：本文件无直接 `invoke(...)`；间接经 `launcherService` 调用 `launcher_get_notice_content`（公告 + Banner + 右侧栏）与 `launcher_get_background_image`（背景）。蒙版引导预览期间跳过 `prefetchOtherGame` 与初次 `fetchPageData`，不请求上述启动器接口。
- 路由：作为所有业务路由的外层包裹（`App.tsx` 中 `/`、`/settings`、`/account`、`/characters`、`/medals`、`/attendance`、`/gacha`、`/developer` 均包在 `DashboardLayout` 内）。
- 平台限制：游戏启动器页面分支和公告/背景 IPC 仅在 Windows 启用；`launcherMode` store 在其他平台始终返回 data 模式。
- 移动端（Android/iOS）：标题栏经 globals.css 的 `.titlebar-shell` 让出顶部安全区（高度 = 44px + `env(safe-area-inset-top)`，磨砂带 `--lg-frost-titlebar-h` 同步延伸），抽屉与底部导航条各让出对应 inset。**窄屏模式用 `MobileTopBar` + `MobileBottomNav` 替代桌面标题栏与侧边栏**（见上方 DATA MODE 说明）——判据是**操作系统而非视口宽度**（`isNarrowLayout()`，仅 Android）：桌面窗口拖窄不会切过去，否则窗口会失去拖动区与关闭按钮；`index.html` 的 viewport 带 `viewport-fit=cover`（安全区 insets 生效的前提）。
  - ⚠️ **右下角悬浮控件的让位规则变了**：原先右下角有一个浮动菜单按钮（52×52），所有右下角悬浮控件都要让开它。该按钮**已撤除**（次级工具入口改由顶栏下拉箭头的「更多工具」顶部抽屉承担，底部导航条最右一格是「我的」），现在右下角只剩仪表盘的 `DashboardFAB`（`bottom: calc(4.5rem + var(--safe-area-bottom))`，`lg:right-6 lg:bottom-6`）。**抽卡页的吸底分类胶囊与 `BackToTopFab` 仍须让开 FAB 与底部导航条** —— 前者选择**横向让位**（停在 FAB 左边），后者选择**纵向让位**（抬到 FAB 上方）。
- 关键 window/事件语义：无自定义 window 事件；使用 store 订阅（`subscribeLauncherMode`/`subscribeLauncherBgMedia`/`subscribeGameBgMode`/`subscribeActiveGame`）；`GameBackgroundSwitch` 额外监听 window `mousemove` 实现顶部中央浮出与离场收起（右侧栏 `GameSidebarRail` 自己监听 `mousemove`，不在本文件）。
- localStorage：渠道按游戏分区读写 `launcher_channel` / `launcher_channel_arknights`（经 `launcherService.readGameChannel` / `gameConfigKey`）；背景模式 `game_bg_mode` 由 `stores/launcherMode` 读写；当前游戏 `launcher_game` 由 `stores/launcherGame` 读写。
- 配置键（configService）：读 `sidebar_rail_collapsed`；写 `sidebar_rail_collapsed`。
- i18n：切换器的分组/图标文案复用 `settings.game_launch.bg_media`、`bg_media_video`、`bg_media_image`；右侧栏文案见 `launcher.sidebar.*`（在 `game-sidebar-rail.tsx` 内）。
- 模式切换要点：`viewMode` 决定分支，`game` 分支**不渲染 children**（业务页面被丢弃），`data` 分支才渲染 `{children}`；因此 game 模式下页面组件会卸载。

## `src/layouts/default.tsx`
**职责**：极简默认布局：顶部 `Navbar` + 居中主内容容器 + 底部 “Powered by HeroUI” 页脚。当前为模板遗留代码。

**导出**：`export default function DefaultLayout`（默认导出，接收 `{ children }`）。

**主要依赖**：`@/components/navbar`（`Navbar`）；无第三方状态库。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `DefaultLayout` | default.tsx:3 | 布局组件：`div h-screen` → `Navbar`(10) → `main.container max-w-7xl pt-16`(11-13) → `footer`(14-24，外链 heroui.com) |

**内部结构**：
- 1 行：导入 `Navbar`。
- 3-7 行：函数签名与 props 类型。
- 8-26 行：JSX（无状态、无副作用）。

**备注**：
- **invoke 命令**：无。
- **异常**：全仓库搜索显示该组件**未被任何文件 import**（`App.tsx` 未使用），属未挂载的遗留布局；改动它不会影响现有界面。

## `src/layouts/fullscreen.tsx`
**职责**：全屏页面外壳（当前仅 `/marketplace` 插件市场页使用）。与 `DashboardLayout` 平级的独立前台：**不渲染**应用侧边栏、移动端底部导航与页面内边距，整窗空间交给页面自身布局（对标 Qoder 的全屏插件市场）。

**保留的窗口级能力**（脱离 `DashboardLayout` 后必须自带）：
- 背景三层：`dashboard-background` / `frost-main`（传入 `frostSidebarWidth` 时改挂 `frost-with-sidebar` 并写入 `--frost-sidebar-w`，侧栏那半条横向磨砂才生效）/ `dashboard-veil`，与数据模式同源；
- 桌面端 `CustomTitlebar`（`wide:` 显示，保留窗口拖拽区与窗口控制按钮；窄屏走 `main` 的 `narrow:pt-[var(--safe-area-top)]` 让开状态栏）；
- `Suspense` 懒加载兜底（`GlassProgressCircle`，与页面自身加载态同款——原先由 `DashboardLayout` 提供）；
- `<InAppBrowser />`（页面内 `openInAppBrowser` 的唯一挂载点必须存在，否则点了网页版没有反应）。

**导出**：`export default function FullscreenLayout`（默认导出，props `{ children: React.ReactNode; frostSidebarWidth?: string }`）。

**主要依赖**：`@/components/custom-titlebar`（`CustomTitlebar`）、`@/components/in-app-browser`（`InAppBrowser`）、`@/components/ui/glass`（`GlassProgressCircle`）、`react`（`Suspense`）。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `FullscreenLayoutProps` | fullscreen.tsx:7 | 接口：`children: React.ReactNode`；`frostSidebarWidth?: string`（页面左侧栏的 CSS 长度，如 `16rem`；传入时磨砂层挂 `frost-with-sidebar` 并内联 `--frost-sidebar-w`，不传只有标题栏那条磨砂） |
| `default FullscreenLayout` | fullscreen.tsx:31 | 外壳：`div.relative.flex.h-screen.flex-col` → 背景三层（`frost-main` 按 `frostSidebarWidth` 决定是否追加 `frost-with-sidebar`）→ 标题栏（`hidden wide:block`）→ `main[data-guide="page-content"]`（`relative z-10 flex-1 min-h-0`）内 `Suspense` → `{children}`，末尾挂 `<InAppBrowser />` |

**备注**：
- 无 invoke 命令、无 config 键、无事件。
- `main` 带 `data-guide="page-content"` 锚点（与 `DashboardLayout` 同约定），但该外壳不处理 `guidePreview` 示例预览分支——市场页不在蒙版引导的页面序列里。
- 页面若需「返回应用」，自行用 `useNavigate`（有 `window.history.state.idx` 历史退一格，否则回 `/`），见 `pages/marketplace.tsx` 的 `goBackToApp`。
- **侧栏毛玻璃**：`frostSidebarWidth` 的值必须与页面自己侧栏的宽度一致（`App.tsx` 给 `/marketplace` 传 `16rem`，对应 `pages/marketplace.tsx` 左栏 `w-64`）；页面侧栏本身不铺底色，磨砂来自布局层的 `frost-with-sidebar`。窄屏（`html[data-narrow-layout="on"]`）下 CSS 会撤掉横向遮罩，即使侧栏被 `hidden wide:flex` 隐藏也不会在左侧留下一条只有磨砂的空带。

## `src/pages/account.tsx`

**窄屏模式分流（Android「我的」页）**：组件顶层读 `useIsBelowSm()` 与 `useSearchParams()`，得到 `showMePage = isBelowSm && !forceDesktop`（`forceDesktop` 即 `?desktop=1`）。`useIsBelowSm()` **现在只看操作系统**（`isNarrowLayout()`，仅 Android），不再看视口宽度 —— 桌面窗口拖窄也会一直留在桌面账户工作台。为真时在**全部 hooks 之后、主 return 之前** `return <MePage />`（见 `components_sidebar_charts.md` 的 `me-page.tsx` 段）。
- 之所以不按断点切 JSX 样式：本文件 4800+ 行，承载森空岛父账户 / 角色绑定 / 扫码登录 / 设备认证 / U8 授权等桌面工作流，两套结构必须只挂载一套。
- 之所以必须在 hooks 之后：提前 return 若发生在 hooks 之前，宽窄屏切换会改变 hooks 调用数量，React 直接报错（当前判据是常量，理论上不会在运行期切换，但约定保持不变）。
- `?desktop=1` 是逃生门：`MePage` 的「添加账户」「退出登录」都跳这里，强制渲染桌面版。**Android 上添加账户能力完全依赖它**。

## `src/pages/dashboard.tsx`
**职责**：仪表板主页（主界面）。在「标签页选择器（selector，即主界面）」与「标签页卡片画布（tab）」两种视图间切换，负责 Tab 的增删改查、卡片（Card）的新增/删除/编辑模式、刷新、角色选择弹窗等完整交互流程；并实现**仪表盘快照**——离开当前标签页视图前趁画面仍是旧标签页，调用 `tabSnapshotService` 截内容区左上角落盘，主界面卡片即展示该截图。

**导出**：`export default function DashboardPage`（默认导出组件）。

**主要依赖**：
- 项目内：`@/components/ui/glass`（`GlassButton`/`GlassProgressCircle`/`GlassTooltip`）、`@/components/cards/card-container`（`CardContainer`）、`@/components/dashboard-fab`（`DashboardFAB`）、`@/components/add-card-modal`（`AddCardModal`）、`@/components/cards/character-list/character-list-size-modal`（`CharacterListSizeModal`）、`@/components/tab-selector`（`TabSelector`）、`@/components/tab-editor-modal`（`TabEditorModal`）、`@/components/custom-modal`（`CustomModal` 系列）、`@/components/ui/confirm-dialog`（`confirmDialog`）、`@/components/ui/app-icon`（`RefreshIcon`/`ChevronLeftIcon`）、`@/utils/accountService`、`@/utils/dashboardConfig`、`@/utils/tabService`、`@/utils/tabIcons`（`getTabIcon`，实为 `tabIcons.tsx`）、`@/utils/tabSnapshotService`（`captureTabSnapshot`/`deleteTabSnapshotFile`/`getSnapshotPaths`/`registerDashboardLeaveHandler`）、`@/utils/logger`、`@/utils/roleDetailService`、`@/utils/cardConfigService`（`CardConfigService`）、`@/cards/startup-service`（`CardStartupService`）、`@/utils/imageLoader`（`Img`）、`@/utils/startupProgress`（`trackStartupTask`）、`@/types/dashboard`、`@/types/card-settings`、`@/types`（`resolveServerLabel`）。
- 第三方：`react`（`useEffect`/`useRef`/`useState`）、`react-i18next`（`useTranslation`）。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `DashboardView`（type） | dashboard.tsx:59 | `"loading" \| "selector" \| "tab"` 三态视图类型；`"selector"` 即**主界面**（标签页总览 + 快照） |
| `DashboardPage` | dashboard.tsx:61 | 页面组件（唯一导出），见内部结构 |
| `activeTab`（派生） | dashboard.tsx:87 | `tabs.find(t => t.id === activeTabId)` |
| `snapshotPaths`（state） | dashboard.tsx:85 附近 | `{ [tabId]: PNG 路径 }`，selector 视图渲染时传给 `TabSelector` |
| `viewRef`/`tabIdRef` | dashboard.tsx:90 附近 | 当前视图/标签页的 ref 镜像，供异步回调读取最新值（截图判定） |
| `snapshotLeavingTab` | dashboard.tsx:101 | 若当前视图是某标签页则 `await captureTabSnapshot(tabId)`；所有「换掉当前视图」入口之前调用 |
| `loadDashboard` | dashboard.tsx:107 | 核心加载流程：先 `snapshotLeavingTab()` → 取选中账户 → `setCurrentRoleId` → 读全部 Tab → **有合法激活 Tab 进 `tab` 视图；否则进 `selector`（主界面），不再自动跳第一个 Tab** → `getDashboardConfig` |
| 初始加载 effect | dashboard.tsx:149 附近 | 挂载时 `trackStartupTask(loadDashboard())`；注册 leave handler（`registerDashboardLeaveHandler(snapshotLeavingTab)`，卸载时置 null）；监听 window `accountChanged`、`manualRefresh`、`dashboardOpenSelector`（侧栏父节点点击：leave 截图后回 selector） |
| selector 快照刷新 effect | dashboard.tsx:143-147 | `view === "selector"` 时 `getSnapshotPaths()` 刷新快照映射 |
| `handleRefresh` | dashboard.tsx:193 | 派发 `manualRefresh` → `refreshAccountData()` → `loadDashboard()`；控制 `isRefreshing` |
| `handleAddCard` | dashboard.tsx:~210 | 新增卡片入口：`character_list` 先弹尺寸弹窗，system_resource/todo 弹各自弹窗，其余直接 `openRoleSelect` |
| `openRoleSelect`/`closeRoleSelect`/`handleSizeConfirm` | dashboard.tsx:~220-260 | 拉取 `getAccounts()` 设置弹窗状态 / 关闭清理 / 记录 `pendingDisplayMode` 后转角色选择 |
| `handleRoleConfirm` | dashboard.tsx:~270 | 真正 `addCard(...)`：按卡片类型写入不同 `settings`，随后刷新并 `setHighlightedCardId` |
| 高亮滚动 effect | dashboard.tsx:~330 | 200ms 后 `scrollIntoView` 到 `[data-card-id="..."]`，2800ms 后清除高亮 |
| `handleRemoveCard` | dashboard.tsx:352 | 并行清理 `CardConfigService.removeCardSettings` + `CardStartupService.removeCardFromMapping` + `removeCard`，再重载配置 |
| `handleSelectTab` | dashboard.tsx:369 | 激活指定 Tab 并载入配置进 `tab` 视图；派发 `tabsChanged` 同步侧栏高亮 |
| `handleBackToSelector` | dashboard.tsx:379 | **先 `await snapshotLeavingTab()`** → 清空激活 Tab 与配置 → `view = "selector"` → 重读 Tab 列表；派发 `tabsChanged` |
| `handleCreateTab`/`handleEditTab` | dashboard.tsx:390/400 附近 | 打开 Tab 编辑弹窗（新建/编辑） |
| `handleDeleteTab` | dashboard.tsx:400 | `confirmDialog` 确认后 `removeTab` + `deleteTabSnapshotFile`（清理快照），删的是当前 Tab 则清空激活状态 |
| `handleSaveTab` | dashboard.tsx:420 | `editingTab` 存在走 `updateTab`，否则 `addTab(name, icon, tags, defaultRoleId)`，随后重载 Tab 列表 |
| 加载中渲染分支 | dashboard.tsx:437-448 | `isLoading && view === "loading"` 时渲染不定向 `GlassProgressCircle` |
| selector 渲染分支 | dashboard.tsx:450-471 | `TabSelector`（传 `snapshotPaths`）+ `TabEditorModal` |
| `IconComponent`（派生） | dashboard.tsx:474 | `getTabIcon(activeTab.icon)`，用于标题左侧图标 |
| tab 主渲染分支 | dashboard.tsx:476-672 | 头部（返回/标题/刷新，含 `id="dashboard-header"`）+ 内容（卡片容器）+ 各类弹窗。外层 div 带 `narrow:overflow-x-clip`（**只在窄屏**加：窄屏卡片已单列堆叠，这里再兜一道防横向滚动；用 `clip` 不用 `hidden`，避免把本层变成滚动容器、影响子元素 `backdrop-filter` 采样）。桌面端必须放开：卡片滚动容器被 `-mr-[42px]` 拽到窗口右缘，写死裁切会把那 42px 连同滚动条右端一起切掉 |

**内部结构**（行号为当前工作区快照，改动后以源码为准）：
- 1-57 行：导入。
- 59-96 行：类型与全部 state（20 个，新增 `snapshotPaths`）：`view`、`tabs`、`activeTabIdState`、`currentRoleId`、`dashboardConfig`、`isLoading`、`isEditMode`、`isAddCardModalOpen`、`isSystemResourceAddOpen`、`isTodoAddOpen`、`isRefreshing`、`isSizeModalOpen`、`pendingCardType`、`isEditorOpen`、`editingTab`、`isRoleSelectModalOpen`、`pendingDisplayMode`、`availableAccounts`、`selectedRoleId`、`highlightedCardId`；派生 `activeTab`（87）；截图判定用 `viewRef`/`tabIdRef`（90-96）。
- 101-105 行：`snapshotLeavingTab`——视图为 `tab` 且有激活标签页时 `await captureTabSnapshot`。
- 107-141 行：`loadDashboard` 异步流程：先 `snapshotLeavingTab()`；**激活 Tab 合法 → `tab` 视图；否则一律 `selector`（主界面），不再自动兜底进第一个 Tab**。
- 144-148 行：`view === "selector"` 时刷新 `snapshotPaths` 的 effect。
- 150-181 行：挂载 effect —— 初始化加载 + 注册 `registerDashboardLeaveHandler(snapshotLeavingTab)`（卸载置 null）+ window 事件 `accountChanged`/`manualRefresh`/`dashboardOpenSelector`（父节点点击：leave 截图后回 selector）。
- 183-191 行：监听 `cardLayoutChanged` 刷新当前标签页配置。
- 193-351 行：刷新与新增卡片相关处理函数（含 `SIZE_MAP`：`single→2x3`、`double→3x3`、`triple→4x3`，见 303-307 行）与高亮滚动 effect（337-351）。
- 352-435 行：删除卡片、Tab 选择/返回（均先截图）/新建/编辑/删除（删标签页时清理快照文件）/保存处理函数。
- 437-471 行：加载中与 selector 分支渲染。
- 474-667 行：tab 视图 JSX（头部、内容、FAB、弹窗）。

**备注**：
- **invoke 命令**：本文件无直接 `invoke(...)`，全部经服务层间接调用：
  - 账户：`get_selected_account`、`get_accounts`、`refresh_accounts`（`refreshAccountData = refreshAccounts`）。
  - Tab/配置存储：`get_config` / `set_config` / `remove_config`（键 `dashboard_tabs`、`dashboard_active_tab`、`dashboard_tab_snapshots`）。
  - 卡片设置：`get_card_settings` / `save_card_settings` / `remove_card_settings`。
  - 快照：经 `tabSnapshotService` 间接调用 `save_tab_snapshot` / `delete_tab_snapshot`。
  - 其余经 `roleDetailService.setCurrentRoleId`、`CardStartupService.removeCardFromMapping` 内部处理（其内部无直接 invoke 字符串）。
- 路由：`/`（`App.tsx:68-75`），外层为 `DashboardLayout`。
- window 事件：监听 `accountChanged`、`manualRefresh`、`dashboardOpenSelector`、`cardLayoutChanged`；派发 `manualRefresh`（`CustomEvent`，`detail.count = cards.length`）与 `tabsChanged`（`handleSelectTab`/`handleBackToSelector` 中，用于同步侧栏标签高亮）。**注意**：`handleRefresh` 既自己派发 `manualRefresh`（触发 listener 立即 `loadDashboard`）又在 `refreshAccountData` 后再次 `loadDashboard`，会造成一次冗余重载（快照截图按 tabId 去重且同 tab 重截幂等，无副作用）。
- i18n key：`tab.confirm_delete_title`、`tab.confirm_delete_body`、`common.delete/cancel/refresh/refreshing/confirm/unknown`、`nav.dashboard`、`dashboard.customize_hint`、`settings.account.back`、`card:select_role`、`card:no_accounts`。
- 卡片设置字段差异：`character_list` → `settings = { roleId, displayMode }` + 显式 `w/h`；`attendance` → `settings = { selectedRoleId }`（键名不同）；其他类型 → `settings = { roleId }`。
- 数据流：`tabService`（config 存储）→ `getDashboardConfig(tabId)` → `dashboardConfig.cards` → `CardContainer`；新增/删除卡片后必须重新 `getDashboardConfig` 才会刷新。
- 快照数据流：离开 tab 视图（切 Tab / 返回主界面 / 侧栏父节点 / 侧栏导航守卫）→ `tabSnapshotService.captureTabSnapshot` → invoke `save_tab_snapshot` → PNG 落盘 `snapshots/<tabId>-<ts>.png` + 映射写 config `dashboard_tab_snapshots` → selector 渲染时 `TabSnapshot` 经 `imageCacheManager.load(path)` 显示。

## `src/pages/attendance.tsx`
**职责**：签到（考勤）页面。读取当前选中账户 → 按角色所属游戏分流拉取签到数据 → 展示今日/明日奖励 + **签到按钮** + 角色切换 + 完整月度奖励面板；**右上角「批量签到」**打开 `AttendanceBatchModal`（多选未签到账户一键签到 + 每账号自动签到开关）。批量签到按钮旁渲染通用槽位 `<PluginSlot name="attendance.page.actions" className="contents" />`，由已启用的插件（如 cloud）注入签到状态徽标；插件停用时槽位自动清空。

> ⚠️ **历史 bug（已修）**：早先本页只渲染只读的 `AttendanceRewards`，**页面上根本没有任何签到按钮**，用户在签到页面点哪里都没反应（卡片里有 `handleSignIn`，页面却没有）。现在签到动作统一走 `@/utils/attendanceService`，卡片与页面共用同一套分流与幂等判定。

**导出**：`export default function AttendancePage`（默认导出组件）。

**主要依赖**：
- 项目内：`@/components/ui/glass`（`GlassCard`/`GlassProgressCircle`/`GlassButton`/`GlassSwitch`）、`@/utils/accountService`（`getSelectedAccount`/`getAccounts`/`setSelectedAccount`/`Account`）、`@/types`（`resolveServerLabel`）、`@/components/ui/game-badge`（`AccountNameLine`）、`@/components/cards/attendance/attendance-rewards`（`AttendanceRewards`）、`@/components/cards/attendance/index`（`parseAttendanceData`/`rewardAt`/`AttendanceData`）、**`@/utils/attendanceService`（`fetchAttendanceRaw`/`resolveAttendanceGame`/`signInWithFeedback`）、**`@/cards/startup-service`（`CardStartupService.isAutoSignEnabled`/`setAutoSign`/`onAutoSignChanged`）****、`@/utils/imageLoader`（`Img`）、`@/utils/logger`（`logError`）。
- 第三方：`react`（`useState`/`useEffect`/`useCallback`/`useMemo`/`useRef`）、`react-i18next`。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `AttendancePage` | attendance.tsx:20 | 页面组件 |
| `attendanceData` / `accounts` / `accountId` / `isLoading` / `error` / `signPhase` | attendance.tsx:21-27 | state；`signPhase` 为 `idle`/`spinning`/`done` |
| `accountsRef` | attendance.tsx:35 | 账户列表 ref 镜像：`loadData` 分流要读 `game` 但不进依赖数组，否则与「加载账户」互相触发 |
| `loadData(roleIdOverride?)` | attendance.tsx:37 | `useCallback([t])`：`getSelectedAccount`（或入参）→ `getAccounts` → `resolveAttendanceGame` 分流 → `fetchAttendanceRaw` → `parseAttendanceData`；失败设 `card:attendance_error` |
| 初始加载 / 账户切换 effect | — | `loadData()`；监听 window `accountChanged` |
| `selectedAccount` | — | `useMemo`：按 `accountId` 找当前账户 |
| `roleOptions` | — | 所有可签到角色（同一通行证下官服/B服各一个时用于切换） |
| `handleSignIn` | — | `signInWithFeedback(accountId, game, t, () => loadData(accountId))`；已用 `hasToday` 短路，避免无谓重复请求 |
| `handleSwitchRole` | — | `setSelectedAccount(roleId)` → `loadData(roleId)`，切角色后重新取数 |
| `showBatchModal` | — | 控制批量签到弹窗；右上角 `GlassButton`（`BatchIcon`）打开 |
| `<PluginSlot name="attendance.page.actions" />` | attendance.tsx:225 | 通用插件注入槽位；cloud 插件启用时贡献 `CloudCheckinBadge`，停用即卸载（见 [plugin_development.md](../plugin_development.md)） |
| `autoSign` | — | 当前账户「启动时自动签到」开关。真值来自全局配置 `card_auto_sign_users`（**与卡片实例无关**），经 `CardStartupService.isAutoSignEnabled` 读取 |
| `onAutoSignChanged` 订阅 | — | 监听广播：任意入口改了某角色开关，本页同步刷新（`changedRoleId === accountId` 才更新） |
| `handleToggleAutoSign(enabled)` | — | 乐观更新 → `CardStartupService.setAutoSign(accountId, enabled)` 落盘并广播；失败回滚 UI |
| `todayReward` / `tomorrowReward` | — | `rewardAt(data, todayIndex/tomorrowIndex)` |
| `signedToday` / `canSign` | — | `hasToday`；`canSign = accountId && data && !hasToday` → 控制按钮 `isDisabled` |
| `RewardSummary` | — | 页内组件：图标 + 名称 + 数量，`claimed` 时 45% 透明并叠对勾 |

**数据来源**
- `attend` 相关命令（经 `attendanceService` 分流）：明日方舟 `get_arknights_attendance` / `do_arknights_attendance`；终末地 `get_attendance` / `do_attendance`。
- 账户：`get_selected_account`、`get_accounts`、`set_selected_account`。
- i18n key：`sidebar.attendance`、`card:attendance_signed`、`card:attendance_not_signed`、`card:attendance_sign_btn`、`card:attendance_already_signed`、`card:attendance_refresh`、`card:attendance_today`、`card:attendance_tomorrow`、`card:attendance_select_account`、`card:attendance_error`、`card:attendance_no_account`。

**备注（invoke/listen）**：无 `listen`；命令均经 `attendanceService` / `accountService` 封装，本文件不直接 `invoke`。批量签到弹窗挂在页面底部（`<AttendanceBatchModal>`），签到完成后回调 `loadData()` 刷新当前账户。
## `src/pages/domain.tsx`
**职责**：区域信息独立页面。把 `domain_info` 卡片的数据（大世界区域等级、区域货币、基建建设点）以整页排版呈现：顶部页头（标题 + 账户切换按钮 + 刷新）→ 多区域胶囊切换 → 概览卡（区域名 / 等级 / 货币进度条）→ 建设点卡片网格（头像、名称、等级、MAX 徽标、货币与经验进度条、上次产出时间）。

**导出**：`export default function DomainPage`（默认导出组件）。

**主要依赖**：
- 项目内：`@/components/cards/domain-info/domain-shared`（`DomainData`/`DomainSettlement`/`formatMoney`/`formatDateTime`/`getMoneyName`，与卡片共用）、`@/utils/roleDataService`（`queryData`、`clearCache`）、`@/utils/accountService`（`getAccounts`/`getSelectedAccount`/`refreshAccountData`）、`@/utils/configService`（`getConfig`/`setConfig`）、`@/components/ui/glass`、`@/components/custom-modal`、`@/components/ui/account-avatar`、`@/components/icons`（`CardIcon`）、`@/utils/imageLoader`（`Img`）、`@/types`（`resolveServerLabel`）。
- 第三方：`react`、`react-i18next`。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `ROLE_CONFIG_KEY` | domain.tsx:38 | 配置键 `"domain_page_role_id"`，页面独立记忆的游戏账户；未设置时跟随全局选中账户 |
| `percent(current, max)` | domain.tsx:40 | 进度百分比工具（钳制 0–100） |
| `DomainPage()` | domain.tsx:50 | 页面组件 |
| `loadData` | domain.tsx:55 | `useCallback`：解析 roleId（配置优先，其次 `getSelectedAccount`）→ `roleDataService.queryData(id, "char_detail", ["domain"])` → 写入 `domains` 并校正 `selectedDomainId` |
| `handleRefresh` | domain.tsx:120 | `refreshAccountData()` → `roleDataService.clearCache(roleId, "char_detail", ["domain"])` → 重新加载 |
| `handleSelectRole` | domain.tsx:135 | `setConfig(ROLE_CONFIG_KEY, id)` + 以该账户重新加载（下拉菜单项点击） |
| 渲染 | domain.tsx:160+ | 加载进度圈 / 空态卡片（`domain_page.empty`）/ 概览卡 + 建设点网格 `grid-cols-1 sm:2 xl:3`；多区域时标题下方渲染毛玻璃胶囊区域 switch；页头账户切换为下拉菜单（样式对齐 `gacha-records.tsx`：`GlassButton` + 绝对定位列表 + 点击外部关闭），仅本页生效 |

**备注**：
- 路由：`/domain`（`App.tsx`，`ROUTES` 已加入 `/domain`），外层 `DashboardLayout`；侧栏入口见 `components/dashboard-sidebar.tsx` 的 `NavKey = "domain"`（`MapIcon`）。
- **invoke 命令**：无直接 `invoke(...)`；间接 `query_role_data`（`roleDataService`）、`get_accounts`/`get_selected_account`/`refresh_accounts`（`accountService`）、`get_config`/`set_config`（`configService`）。
- window 事件：监听 `accountChanged`（以全局选中账户重载）、`manualRefresh`（重载）。
- i18n key：`sidebar.domain`、`domain_page.{subtitle,domain,money,empty,switch_account}`、`common.{unknown,refresh,cancel}`，卡片键复用 `card:domain_info_*`、`card:select_role`、`card:no_accounts`、`card:current`。
- 与卡片的关系：卡片按 `cardId` 存 `DomainInfoCardSettings`；页面按 `ROLE_CONFIG_KEY` 全局存账户，两者互不影响。

## `src/pages/spaceship.tsx`
**职责**：帝江号独立页面。把 `spaceship` 卡片的数据（各舱室等级、派驻干员心情/信赖）以整页排版呈现：页头（图标标题 + 副标题 + 账户切换下拉 + 刷新）→ 概览卡（舱室数量、派驻干员总数、舱室等级 pill 一览）→ 舱室详情双列卡片（图标、名称、等级、每位派驻干员的头像色环 + 心情/信赖进度条）。点击概览区的舱室 pill 会弹出舱室详情 `CustomModal`。

**导出**：`export default function SpaceshipPage`（默认导出组件）。

**主要依赖**：
- 项目内：`@/components/cards/spaceship/spaceship-shared`（类型 + 心情/信赖计算 + 排序，与卡片共用）、`@/utils/roleDataService`（`queryData`、`getFullCharDetail`、`clearCache`）、`@/utils/accountService`（`getAccounts`/`getSelectedAccount`/`refreshAccountData`）、`@/utils/configService`（`getConfig`/`setConfig`）、`@/components/ui/glass`、`@/components/custom-modal`、`@/components/icons`（`CardIcon`）、`@/utils/imageLoader`（`Img`）、`@/types`（`resolveServerLabel`）、`@/types/charDetail`。
- 第三方：`react`、`react-i18next`、`clsx`。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `ROLE_CONFIG_KEY` | spaceship.tsx:43 | 配置键 `"spaceship_page_role_id"`，页面独立记忆的游戏账户；未设置时跟随全局选中账户 |
| `SpaceshipPage()` | spaceship.tsx:45 | 页面组件 |
| `loadData` | — | 并行 `queryData(id,"char_detail",["spaceShip"])` + `getFullCharDetail(id)`；写入 `rooms`/`charDetail` |
| `handleRefresh` | — | `refreshAccountData()` → `clearCache` → 重新加载 |
| `handleSelectRole` | — | 下拉菜单项点击：`setConfig` + 重载（账户下拉样式对齐 `gacha-records.tsx`） |
| `sortedRooms` / `roomsWithChars` | — | `sortSpaceshipRooms`（总控中枢置顶）+ 每舱室解析派驻干员视图 |
| `detailRoomIndex` | — | 舱室详情弹窗的打开索引（点击概览 pill 触发） |

**备注**：
- 路由：`/spaceship`（`App.tsx`，`ROUTES` 已加入），外层 `DashboardLayout`；侧栏入口 `NavKey = "spaceship"`（`SatelliteIcon`）。
- **invoke 命令**：无直接 `invoke(...)`；间接 `query_role_data`、`get_accounts`/`get_selected_account`/`refresh_accounts`、`get_config`/`set_config`。
- window 事件：监听 `accountChanged`、`manualRefresh`。
- i18n key：`spaceship_page.{subtitle,switch_account,total_rooms,stationed_total,room_levels,section_rooms}`、`common.{unknown,refresh}`，其余复用卡片命名空间 `card:spaceship_*`。
- 心情进度条渐变样式抽取为 `getMoodBarClass`（`spaceship-shared.ts`），页面使用；卡片仍用内联条件。

## `src/pages/recruitment.tsx`
**职责**：公开招募独立页面（**仅明日方舟**，`PAGE_GAME_SUPPORT.recruitment = ["arknights"]`）。页头（`CardIcon "clock"` + 账户下拉（仅列明日方舟账户）+ 刷新）→ **联络次数**条（`hire.refreshCount/3`，人力资源办公室产出）→ **4 个招募栏位**双列卡片（栏位号、状态徽标、`HH:MM:SS` 倒计时按秒重算、进度条、开始/完成时间）。

**导出**：`export default function RecruitmentPage`。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `ROLE_CONFIG_KEY` | recruitment.tsx:33 | `"recruitment_page_role_id"`，页面独立记忆的账户 |
| `STATE_BADGE_CLASS` | recruitment.tsx:35 | 四种槽位状态的徽标配色（与 `recruitment` 卡片共用语义） |
| `padSlots` | recruitment.tsx:42 | 补足 4 个栏位（缺失补 `state:0`） |
| `RecruitmentPage()` | recruitment.tsx:48 | 页面组件；`nowMs` 每秒重算倒计时 |
| `loadData` | — | `fetchArknightsPlayerInfo({ roleId })`（旧缓存自动强制刷新） |
| `handleRefresh` | — | `refreshAccountData()`（`refresh_accounts` 会重拉 player/info 落新缓存）→ 重读 |

**备注**：
- 路由 `/recruitment`；侧栏 `NavKey = "recruitment"`（`ClockIcon`）。
- 数据来源：`player/info.recruit[]`；工具函数与 `recruitment` 卡片共用（`cards/recruitment/recruit-shared.ts`）。
- i18n：`sidebar.recruitment`、`recruitment_page.{subtitle,slot,state_*,remaining,complete_at,start_time,hire_refresh,hire_refresh_usage,empty,switch_account}`。

## `src/pages/building.tsx`
**职责**：基地数据独立页面（**仅明日方舟**）。页头（`CardIcon "factory"`）→ 概览三卡（**无人机**：value/max + 距补满倒计时；**宿舍休息进度**：平均心情百分比 + 在休人数；**疲劳干员**：计数 + **全部**疲劳干员的小头像 chip（`flex-wrap` + `max-h-44` 内滚，`title` 里带房间位置））→ 办公室/训练室两卡（训练室带**受训干员与训练员的头像**）→ 按 `FACILITY_ORDER` 渲染各设施卡片（控制中枢/发电站/贸易站/制造站/宿舍/会客室），每段排班展示**干员头像**（`RemoteThumb` + `arknightsPortraitUrl(charId)`，见下）、槽位、干员心情条（名字来自 `charInfoMap`）、制造站批次进度/倒计时、贸易站订单数、会客室线索（库存/摆放/今日线索奖励）。

**导出**：`export default function BuildingPage`；文件内 `PageHeader`（账户切换 + 刷新，加载态/正常态共用，自带 `useTranslation`）。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `ROLE_CONFIG_KEY` | building.tsx:49 | `"building_page_role_id"` |
| `FACILITY_TITLE_KEY` | building.tsx:54 | 设施键 → `building_page.room_*` i18n 键 |
| `moodBarClass(mood)` | building.tsx:64 | 心情条配色：≤0 危险红 / <12 警告黄 / 其余成功绿 |
| `BuildingPage()` | building.tsx:70 | 页面组件；`nowMs` 每秒重算无人机/专精/办公室刷新倒计时 |
| `charName(charId)` | — | `info.charInfoMap[charId].name`，缺失回退 charId |
| `facilityTitle(key)` | — | 设施键 / `hire` / `training` → i18n 标题 |
| `slotLabel(slotId)` | — | `locateRoomSlot` + i18n；解析不到返回 `null`（不显示 id） |
| `roomChars(segment)` | — | 排班段 → `{name, mood, percent}` 视图 |

**备注**：
- 路由 `/building`；侧栏 `NavKey = "building"`（`FactoryIcon`）。
- 设施状态计算与 `building` 卡片共用（`cards/building/building-shared.ts`）；心情换算来自 `@/types/arknights`（`ap/360000` = 0..24）。
- **干员头像**：接口不下发（`charAssets` 实测空数组），前端按官方 CDN 拼地址 —— 小方形缩略图用 `arknightsAvatarUrl`（`char_skin/avatar/{charId}%231.png`，180×180 脸部特写），竖长图才用 `arknightsPortraitUrl`（`char/portrait/{charId}.png`，180×360 半身像；塞进方块会被裁成躯干）。经 `RemoteThumb` 下载缓存显示、失败回退首字母占位。
- **槽位 id 不上界面**：接口的 `slotId`（`slot_24` 之类）是内部主键，页面统一用 `locateRoomSlot` 翻成 `building_page.facility_room`（「贸易站 2」）或设施名；`tiredChars[].roomSlotId` 实测可能指向接口没下发的房间，此时只显示干员名、**不显示 id**。
- **疲劳干员全部显示**：`tiredChars` 实测可能有很多条（B 服账号 7 条），不要 `slice` 截断；用 `flex-wrap` + `max-h-44 overflow-y-auto` 兜住高度。
- **线索用词**：会客室那三处统一叫「线索」（`今日线索奖励已领/未领`），不要写「碎片」—— 游戏里没有「碎片」这个东西。
- **⚠️ 术语必须用官方原文**（英文一律照 International 版，别直译）：制造站 = **Factory**（加工站才是 Workshop）、无人机 = **Drones**、心情 = **Morale**、宿舍舒适度 = **Ambience**、公开招募 = **Open Recruitment**、办公室（人力资源办公室）= **Human Resources Office**（产出「联络次数 / Liaison Count」，不是"办公室刷新"）、专精 = **Specialization**；四个章节分类是 `SIDESTORY`=**别传/Side Story**、`MINISTORY`=**故事集/Story Collection**、`BRANCHLINE`=**插曲/Intermezzo**、空串=**活动/Event**（⚠️ 曾把 MINISTORY 当「插曲」、BRANCHLINE 当「支线」，两个都错位一格）；模式名：剿灭作战 = Annihilation、集成战略 = Integrated Strategies、保全派驻 = **Stationary Security Service**、生息演算 = **Reclamation Algorithm**（原「沙中之地/Sandbox」是错的）、引航者试炼 = **Trials for Navigator**（原「历险签约/Boss Rush」是错的）、复刻 = **Rerun**。
- **训练室**：`building.training.level` 依赖后端 `dataVersion >= 3` 的模型；旧缓存下 `level` 为 `undefined`，页面用 `?? 0` 兜底。专精结束后接口仍保留 `trainee` 但 `targetSkill = -1`，此时显示受训干员 + 「空闲」而不是整块隐藏。
- **人力资源办公室（`building.hire`）**：`refreshCount` 是**当前持有**的「联络次数」（0..3，满 3 封顶、随时间恢复、可跨天累积），**不是"今日已用"**；`completeWorkTime` 是**下次 +1 恢复**的时间戳。判断"已满"必须看 `refreshCount >= 3`，**不能**看 `completeWorkTime` 是否过期（那只说明此刻刚好恢复了一次）。
- **制造站**：只有 `complete > 0` 才算「有待收取」—— 空闲站的 `completeWorkTime` 是上一次生产的残留时间戳，不能当作完成标志。
- i18n：`sidebar.building`、`building_page.*`（room_*/drones/dorm_rest/orders/clue_*/hire_refresh_*/facility_* 等）。**英文必须用官方术语**：控制中枢 Control Center、发电站 Power Plant、贸易站 Trading Post、制造站 **Factory**（不是 Workshop）、宿舍 Dormitory、会客室 Reception Room、办公室 Office、训练室 Training Room、无人机 Drones、心情 **Morale**、舒适度 **Ambience**、专精 Specialization。
- ⚠️ 设施接口是「对象或数组」混用（control/meeting 为对象），后端 `one_or_many` 已收敛成 `Vec`，前端按数组渲染即可。

## `src/pages/game-data.tsx`
**职责**：游戏数据独立页面（**仅明日方舟**；**页面专属，没有对应卡片**）。页头（`CardIcon "chart"`）之后**全部区块均为 `CollapsibleCard` 可折叠卡片**（点击标题行折叠/展开，带 `grid-rows` 高度动画；折叠状态持久化在配置 `gamedata_page_folded`）：主线进度（`status.mainStageProgress` + `stageInfoMap[key].code/name`，B 服实测为空 → 占位文案）→ **章节进度按类别拆成 4 张独立卡片**（`activity[]` 按 `activityInfoMap[].type` 分组：别传 `SIDESTORY` / 故事集 `MINISTORY` / 插曲 `BRANCHLINE` / 其他活动（空串），组内按开始时间倒序，标题行右侧显示行数徽标，空分组不出卡；**章节行**：有封面时封面按原比例整幅渲染 —— **`sm` 以上**宽度缩到行的 1/3（`w-full aspect-[1002/180] sm:w-1/3`，实测统一 1002×180 不裁切），**窄屏（< sm）封面铺满整行宽度当横幅**（行改 `flex-col`：封面 → 状态块纵向堆叠，状态块 `w-full` 通栏；封面本身即带标题的活动横幅，铺满后标题放大到可读尺寸，故窄屏不再额外渲染活动名，名字只留在 `title`/`alt`），复刻徽标压在封面左上，`sm` 以上右侧 46% 宽内联放状态（☑ 已完成 / 进行中）+ `cleared/total` + 进度条（`ChapterStatus`，语义 token 色）；**无封面的活动（约 43%，插曲全部无封面）不渲染占位封面，降级为紧凑行**——复刻徽标 + 名称一行，右侧同宽 46% 内联状态/计数/进度条（窄屏同样 `flex-col` 堆叠、状态通栏））→ 剿灭作战（**据点行**：`h-16` 卡片，`campaignInfoMap[].picUrl` 作为整行背景（1002×180 横幅，右侧 `mask-image` 8%→72% 渐隐以免压住文字），左侧据点名 + **阵营徽标**（`campaignInfoMap[cid].campaignZoneId` → `campaignZoneInfoMap[zoneId].name`，如哥伦比亚/谢拉格/维多利亚/汐斯塔/炎国；缺表时不显示徽标），右侧「最高剿灭数 N」）→ 集成战略（**图片行**：固定行高 `h-14`；缩略图 `absolute inset-y-0 left-0 h-full w-auto` **绝对定位铺在行左缘、不占布局**（保持 1002:180 原比例不裁剪、上下无缝隙），右端 `mask-image` 在 15%→58% 处渐隐到卡片背景；文字块 `pl-[33%]` **精确落在行左侧 1/3 处、压在图片渐隐区上**；**行内字段对齐官方「集成战略」页：投资系统 = `bank.current`、收藏品 = `relicCnt`**，右上角为主题奖章 `medal.current/total`，按 `rogueInfoMap.sort` **降序**排序（= 官方顺序，最新主题在最上，如 `sort=6` 的「沉沦者的黑流树海」排第一；升序会把顺序整个颠倒）。⚠️ `bpLevel`（通票等级）不在官方该页展示；`clearTime` 实测是 `0/2/6` 这类小整数**而非时间戳**，曾按日期格式化成「01-01 08:00 首通」，现已不再渲染）与保全派驻（Stationary Security Service，同款图片行 + 名/subName + 最好成绩关卡数）双列，两者 `picUrl` 为空时**不渲染缩略图**（文字块也不加左内边距）→ 生息演算（Reclamation Algorithm，`sandbox[]`：基建等级/修复裂隙/最长天数/支线完成数）与**引航者试炼（Trials for Navigator）**双列 —— 试炼行与集成战略同款图片行：缩略图绝对定位铺左 + 期数文案 `gamedata_page.bossrush_season`（第 N 期 / Season N）与黄色 `#NN` 期数徽标（从 `actNbossrush` 解析，期数倒序）一起压在左侧 1/3 处、不出图右，右侧 played/难度或「暂无记录」。

**导出**：`export default function GameDataPage`；文件内 `PageHeader`、`ChapterRow`（章节聚合行）、`ChapterStatus`（章节行右侧状态块）、`CollapsibleCard`（可折叠区块卡）、`chapterGroupOf(type)`、`parseBossRushNum(id)`、`bossRushBadgeLabel(num)`、`CHAPTER_GROUP_ORDER` / `CHAPTER_GROUP_TITLE_KEY`。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `ROLE_CONFIG_KEY` | game-data.tsx:36 | `"gamedata_page_role_id"` |
| `FOLD_CONFIG_KEY` | game-data.tsx:39 | `"gamedata_page_folded"`，各区块折叠状态（`Record<sectionKey, boolean>`）的持久化键 |
| `chapterGroupOf(type)` | game-data.tsx:50 | `SIDESTORY→sidestory`、`MINISTORY→ministory`、`BRANCHLINE→branchline`、其余（含空串）→`other` |
| `parseBossRushNum(id)` | game-data.tsx:71 | `act6bossrush → 6`，正则不匹配返回 `null`（名称回退原始 id） |
| `bossRushBadgeLabel(num)` | game-data.tsx:77 | `6 → "#06"`（两位补零） |
| `ChapterStatus` | game-data.tsx:108 | 章节行右侧状态 + 进度块（内联语义 token 色，有封面行与无封面紧凑行共用） |
| `CollapsibleCard` | game-data.tsx:171 | 可折叠区块卡：标题行（标题 + 可选徽标 + 折叠箭头）点击切换（`aria-expanded`）；**展开/收起带动画**——内容区用 `grid-template-rows: 0fr ↔ 1fr` + `opacity` + 内层 `-translate-y-1`，`duration-300 ease-out`（沿用 `pages/account.tsx` 的方案，无需测量高度）；折叠后内容保留在 DOM，用 `aria-hidden` + `inert` 屏蔽交互与可访问性树 |
| `IMAGE_ROW_CLASS` | game-data.tsx:82 | 图片行容器：`relative h-14` 固定行高 + `overflow-hidden`，供缩略图绝对定位填满、无上下缝隙 |
| `IMAGE_THUMB_CLASS` | game-data.tsx:87 | 行内横幅缩略图：`absolute inset-y-0 left-0 h-full w-auto max-w-none`（不占布局、保持 1002:180 原比例不裁剪），右端 `mask-image` 15%→58% 渐隐到背景 |
| `IMAGE_TEXT_CLASS` | game-data.tsx:91 | 图片行文字块（`relative z-10`）；有图时由调用方追加 `pl-[33%]` 压在行左侧 1/3 处 |
| `rogueRecords` | game-data.tsx:397 | 集成战略各主题进度，按 `rogueInfoMap.sort` **降序**（官方顺序）；`bank`（投资系统）与 `relicCnt`（解锁道具）是页面实际展示字段 |
| `campaigns` | — | 剿灭据点：`campaign.records` + `campaignInfoMap`（名/封面）+ `campaignZoneInfoMap[campaignZoneId].name`（阵营），`maxKills` |
| `towerRecords` | — | 保全派驻训练场；直接沿用接口 `tower.records` 原始顺序（实测已与官方一致：7/9/10 号 → 阿尔斯特 → 塔山） |
| `mainStage` | — | `mainStageProgress` → `stageInfoMap`；code 与 id 可能差 1，**以 code 展示** |
| `ChapterRow.cover` | — | 章节封面 = `activityInfoMap[actId].picUrl`；**实测统一 1002×180（5.57:1）**，有值时按原比例整幅渲染、不裁切（`RemoteThumb` 加载失败回退首字母占位）：**窄屏（< sm）`w-full aspect-[1002/180]` 铺满整行当横幅**（379px 内容区 → 封面 377×67.7，行高 112px），**`sm` 以上收窄到 `sm:w-1/3`**（900px 宽 → 封面 299.3×53.8，行高 55.8px，与改动前的桌面观感完全一致）；**空时不渲染封面**（紧凑行） |
| `chapterGroups` | — | 章节聚合（活动名缺失回退 actId）；分区**不下发名称**，故不做分区拆行 |
| `bossRushList` | game-data.tsx:428 | `bossRush` 附加解析出的期数 `num`，按期数倒序（`#06` 在前，对齐官方排序） |

**备注**：
- 路由 `/game-data`（NavKey `"gamedata"`，键与路由段不同：`NAV_ROUTES.gamedata = "/game-data"`）；侧栏 `ChartIcon`。
- 数据全部来自 `get_arknights_player_info`（经 `arknightsDataService`，旧格式缓存自动刷新）；**没有卡片**（用户要求「只要页面不需要卡片」）。
- 封面/主题图都经 `RemoteThumb`（`@/components/ui/remote-thumb.tsx`）下载缓存，`IntersectionObserver` 式懒加载由缓存管理器天然覆盖（每个缩略图挂载才 load）。
- 折叠状态经 `ConfigService` 持久化：`gamedata_page_folded`（`Record<sectionKey, boolean>`；章节卡 key 为 `chapters_<group>`，其余为 `main`/`campaign`/`rogue`/`tower`/`sandbox`/`bossrush`；首次进入读取一次、变更即写回）。
- i18n：`sidebar.gamedata`、`gamedata_page.*`（chapter_type_*/state_*/max_kills/medal_progress/bank_invest=投资系统/relics=解锁道具/bossrush_name/not_played=暂无记录 等；`bp_level`、`cleared_at`、`not_cleared` 已不再被本页使用）。
- ⚠️ 77 个活动条目几乎都是 `0/total`（未复刻/未开放），页面靠分组 + 时间倒序让「最近有进度」的排前；这是数据源特性，不是 bug。
- ⚠️ **章节行的窄屏堆叠不能「优化」回单行**：封面按 1002:180 原比例，宽度一旦只给 1/3，高度就锁死在 `宽 ÷ 5.57`。Android 内容区 379px 时 1/3 宽只有 126px → 封面高 **22.6px**，整行连同状态一起被压成 **44.5px** 的细缝（用户报的「封面样式不对、每张卡太小」）。窄屏改成 `flex-col` + 封面 `w-full` 后，封面 377×67.7、行高 **112px**；`sm:w-1/3` 的桌面行为必须保持原样（实测 55.8px，与改动前逐像素一致）。

## `src/pages/media-feed.tsx`
**职责**：森空岛首页媒体推送（推荐流）浏览页。**宽屏（`wide:`）**：左侧栏以 `public/assets/skland-logo.svg` 作为品牌标识，搜索、账户头像/名称菜单、推荐/关注与游戏筛选分组各自使用 `.lg-material` 卡片；右侧为纵向帖子流。**窄屏（`narrow:`，仅 Android）**：左侧栏不再保留 `w-56`（224px）固定宽度，而是转为顶部紧凑工具区——第一行 `[账号胶囊(含下拉菜单)] + [搜索图标] + [森空岛消息图标(带未读角标)] + [发帖图标]`（第一行包裹层用 `contents narrow:flex`，宽屏下 `display:contents` 消除盒子、子元素回到左栏纵向流，**全程同一棵 DOM**，`accountMenuRef`/`feedScrollerRef` 均不重复），第二行「推荐 / 关注 + 版区」横排，第三行游戏分区 chips **横向单行滑动**（`flex-nowrap overflow-x-auto`）。窄屏首页外层去内边距、列表滚动区末尾放 spacer 让位悬浮底部导航；**所有非首页子视图**在 `feed-main-layer` / `feed-detail-layer` 上统一加 `narrow:pb-[calc(4.75rem_+_var(--safe-area-bottom))]` 在底部导航上方收口，末尾评论/输入框不被盖住。根节点统一带 `narrow:pt-[var(--safe-area-top)]`（SKLAND 窄屏不再渲染全局 `MobileTopBar`）。搜索页顶栏、统一 `FeedViewHeader`、详情视频评论面板顶栏的返回键在窄屏放大到 44×44 触控热区。

**导出**：`export default function MediaFeedPage`。卡片、详情、作者主页、搜索已拆到 `src/components/feed/`：

- `FeedCard`（`feed-card.tsx`）
- `FeedDetailView` + `EntryPatch`（`feed-detail-view.tsx`）
- **`FeedUserProfileView`**（`feed-user-profile-view.tsx`）—— 作者主页 + 关注
- **`FeedSearchView`**（`feed-search-view.tsx`）—— 搜索（热词 / 联想 / 结果）
- **`FeedDiscoveryView`**（`feed-boards-view.tsx`）—— 版区 / 话题发现（游戏栏、分区导航、官方筛选、公告 / 直播 / 热门话题、瀑布流）
- **`FeedComposeView` / `FeedCreationsView`**（`feed-discovery-views.tsx`）—— 创作管理（编辑器 / 草稿 / 已发布 / 审核中）
- **`FeedWebComments`**（`feed-web-comments.tsx`）—— 网页评论与楼中楼

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `MediaFeedPage` | media-feed.tsx:468 | 页面入口 |
| `GAME_ALL` | media-feed.tsx:78 | `0` = 全部游戏（首页「推荐」Tab 的 `gameId`） |
| `FEED_PAGE_SIZE` | media-feed.tsx:87 | 每页 **20** 条（后端 `MAX_PAGE_SIZE` 上限）；虚拟化列表按行窗口渲染 |
| `PREFETCH_AHEAD_PAGES` | media-feed.tsx:104 | **1 页缓冲**；水位 = `(scrollHeight − clientHeight − scrollTop) ÷ 实测页高` |
| `LOAD_MORE_RETRY_DELAY` | media-feed.tsx:113 | 补页失败后退避 **5000ms**，失败不关 `hasMore`，退避到点主动 `kick` 水位 |
| `readScrollAncestor` | media-feed.tsx:155 | 找最近的滚动祖先（只看 CSS `overflow-y`） |
| `settleScrollTop` | media-feed.tsx:178 | 写 `scrollTop` 并在最多 2 帧内重试 |
| `measureRemainingPages` | media-feed.tsx:204 | 剩余页数水位计算 |
| `refreshPageHeight` / `pageHeightRef` | media-feed.tsx:262 / :232 | 先刷新页高再算水位 |
| `useScrollWatermark` | media-feed.tsx:288 | scroll / resize / `ResizeObserver` + rAF 节流订阅水位，返回 `kick()` |
| `handleWatermark` | media-feed.tsx:1386 | 水位 ≤ 1 页 → `loadMore(silent = true)`；见底点亮底部指示器 |
| `pagesLoadedRef` / `retryTimerRef` / `watermarkKickRef` | media-feed.tsx:548 / 1259 / 1267 | 已加载页数 / 失败退避计时 / 主动重估入口 |
| `VIDEO_QUEUE_MIN` | media-feed.tsx:371 | 连播队列至少 **2** 条视频才启用自动连播 |
| `videoQueue` / `videoListIdRef` | media-feed.tsx:582 / :583 | 视频连播队列 + 会话 ID |
| `pageTokenRef` / `listIdRef` | media-feed.tsx:615 / 616 | 推荐流翻页游标 / 会话 ID：刷新换新、翻页复用 |
| `sentinelRef` / `feedScrollerRef` | media-feed.tsx:617 / 618 | 列表末尾哨兵 / 首页 Feed 独立滚动容器（单实例） |
| `sessionSeqRef` | media-feed.tsx:627 | 会话栅栏：刷新/切账户/切分区时 +1 |
| `feedScrollRef` / `prevViewRef` | media-feed.tsx:643 / 657 | 首页列表滚动位置与上一帧底层视图，返回时恢复滚动 |
| `heldImagesStackRef` | media-feed.tsx:667 | 按 `viewStack` 深度保存 `holdReferenced()` 封面路径并逐层 `unpin` |
| `handleEntryChanged` | media-feed.tsx:920 | 互动状态补丁回写栈顶 detail、`videoQueue` 与瀑布流快照 |
| `handleToggleLike` / `handleToggleCollect` | media-feed.tsx:957 / 974 | 列表内点赞 / 收藏（显式定向 + 乐观更新 + 失败回滚） |
| `loadFirstPage` | media-feed.tsx:1037 | 首屏 / 刷新：新会话 listId；关注 Tab 走 `fetchSklandFollowFeed` |
| `fetchInFlightRef` / `loadMore` | media-feed.tsx:1258 / 1268 | 翻页并发保护 / 翻页 |
| `loadMoreRef` | media-feed.tsx:1350 | 指向最新 `loadMore` |
| `handleVideoQueueExhausted` | media-feed.tsx:1454 | 连播队列到底后再拉视频流并并入主列表 |
| `handlePostLoadNext` / `postNextLoading` | `replaceTopEntry` 之后 | 详情顶栏「下一篇」在已加载到底时的动态加载：调 `loadMoreRef.current(true, 10)` 拉 10 条新内容（`loadMore` 现返回去重后的新条目数组），有结果则 `replaceTopEntry(fresh[0])` 直接切过去 |
| `handleFabRefresh` | media-feed.tsx:1667 | 右下角刷新 FAB（帖子流有内容时显示，宽屏唯一显式刷新入口）：先归零滚动容器 `scrollTop` 再走 `loadFirstPage` 换新会话 —— 回顶与刷新一体，避免新列表到达时 `scrollTop` 被夹在半截；`loading` 期间图标 `lg-spin` 自转。窄屏位置在底部导航上方（`narrow:bottom-[calc(5.5rem_+_var(--safe-area-bottom))]`）。与下拉刷新共用同一条 `loadFirstPage` 链路，i18n 复用 `media_feed_page.refresh` |
| `FeedView`（`@/types/feed`）/ `viewStack` | media-feed.tsx:68 / 557 | 内容视图栈：空栈 = 首页帖子流，栈顶 = 当前视图；详情交叉淡出由 `closingDetail` / `isDetailCrossfading`（:566）控制 |
| `unreadSeqRef` / `unreadOwnerRef` | media-feed.tsx:605 / 612 | 未读角标会话栅栏 / 所属账户（与 `sessionSeqRef` 分开） |
| `refreshUnread` | media-feed.tsx:819 | 拉未读角标（用 `unreadTotalCount(count)`，带会话栅栏，窄屏首页快捷铃铛复用同一 `unreadTotal`） |
| `pushView` / `popView` / `openEntry` / `openAuthor` | media-feed.tsx:669 / 703 / 785 / 792 | 压栈 / 弹栈 / 打开详情 / 打开主页 |
| `openNotificationLink` | media-feed.tsx:869 | 文本内链接统一落点（站内帖子换完整条目压栈，其余走内置浏览器） |
| `replaceTopEntry` | media-feed.tsx:1623 | 切条替换栈顶（`animateIn: false`）；可选第二参 `switchDir` 记入手动切条方向，连播调用不传 |
| `accountOptions` | media-feed.tsx:1531 | 账户下拉选项（头像走 `icon`，`hint` 显示固定标记或重复昵称尾号） |
| `listVirtualizer` / `virtualRows` | media-feed.tsx:1597 / 1604 | TanStack Virtual 动态测量，`overscan=1`；保持 `.lg-material` 上限 |
| `PULL_TO_REFRESH_THRESHOLD` / `PULL_TO_REFRESH_MAX` | media-feed.tsx:88 / :89 | 下拉刷新手势阈值（首页 scrollTop 为 0 时识别） |
| `accountMenuOpen` / `accountOptions` | media-feed.tsx:474 / :1531 | 头像/名称下拉菜单收纳创作、作品、版区、消息、收藏、关注/粉丝与账户切换；窄屏下移到下拉宽度 `min(20rem, 100vw - 1.5rem)`，菜单按钮 `py-2.5` 增大触控区 |
| `attitudeOptions` | media-feed.tsx:475 | 按账户读取表态配置传给首页 `FeedCard` |
| `autoAdvanceQueue` | media-feed.tsx:1607 | 连播队列（≥ 2 条时启用） |
| `feedTab` / `setFeedTab` | media-feed.tsx:501 | 首页数据源：`"recommend"` / `"follow"` |
| `pinnedUserId` / `setPinnedUserId` | media-feed.tsx:995 | 被固定的 Feed 账户（`feed_pinned_account_id`） |

**备注**：

- **没有路由**：`/media-feed` 已从 `App.tsx` 的 `ROUTES` 与路由表移除。本页由 `skland` 前台模式
  （`stores/launcherMode.ts` 的 `LauncherViewMode`）驱动，在 `layouts/dashboard.tsx` 的 SKLAND MODE
  分支里直接渲染。**窄屏入口在底部导航第一格「森空岛」**（`MobileBottomNav` 调 `setLauncherMode("skland")`），
  宽屏入口在标题栏模式拨杆；因此**不出现在侧栏 nav / 移动端「更多工具」里**。从 Feed 点底部导航其他项时，
  `MobileBottomNav` 会先 `setLauncherMode("data")` 再 `navigate(path)`。
- **打开动画（共享元素 / FLIP）**：点卡片时在 `onClick` 里量下**封面矩形**
  （`[data-feed-cover]`）并随视图栈传进详情视图；详情里的媒体舞台从那个矩形
  缩放移动到位，观感是「这张卡片长成了详情页」。首页封面 / 主页头像同理。
  - 实现在 `hooks/useSharedElementFlip.ts` + `globals.css` 的 `flip-in-shared`。
  - 没有起点时（连播切下一条）退化成 `flip-in-fallback` 的轻量淡入，不硬闪。
  - ⚠️ 动画层必须是**内层绝对定位 div**，不能挂在外层带 `overflow-hidden` 的
    舞台容器上 —— 否则第一帧会被按最终盒子裁掉，看起来像没播。
- **内容视图都是整窗页面**：详情 / 搜索 / 作者主页等视图替换首页帖子流、占满窗口，左上角统一返回键。
  `viewStack` 是一个**栈**（不是互斥布尔状态）：从首页帖子流进详情、详情里点作者进主页、
  主页里再点作品进详情 …… 返回键逐层回退。早先弹窗时代必须互斥（Esc 监听在 `window`
  上、滚动锁都改 `body`），改成页面后这个约束从结构上消失了；连播切下一条则**替换栈顶**
  而不是压栈，否则连播一串会堆几十层、返回要按几十次。
- **「关注」Tab 是换端点，不是换参数**（2026-12 接入）：推荐流走
  `/api/v2/rec/index`（`gameId` / `cateId` / `sortType` / `list_id`），
  关注流走 **`/api/v2/feed/index`**（**只有** `pageSize` / `pageToken`）。
  两者响应逐字段同构，所以首页帖子流、点赞、收藏、打开详情全部复用。
  ⚠️ 关注流**不支持游戏筛选** —— 服务端照单全收但**不生效**（返回的仍是全
  部分区内容），所以「关注」Tab 下**不渲染**游戏筛选条。
  ⚠️ `pageSize` 上限 **10**（传 11 → `code=10001` 整页空）。
- **「关注与粉丝」是另一个维度**（头部图标按钮 → `FeedRelationView`）：
  关注流是**内容**，关系列表是**人**。官方网页版也把它们分成 `/follow` 与
  `/profile/follows` 两个页面。⚠️ 关系列表的主体 uid 是**社区用户 id**，
  不是 imUid —— 后端 `get_skland_relations` 内部先查一次社区 id。
- **首页直播条复用 `LiveBanner`**：`feedTab !== "follow"` 且 `liveNav.liveId` 存在时，在帖子流上方用 `max-w-4xl` 居中的 `LiveBanner`（来自 `feed-boards-view.tsx`）展示，与版区推荐分区的直播卡保持同一套玻璃材质与排版。向下滚动时直播条以 `grid-template-rows` 过渡收起（`inert` + `aria-hidden`），向上滚动或回到顶部再展开；收起不裁剪卡片外投影（不加 `overflow-hidden`，靠 `opacity` 与位移淡出）。滚动监听挂在 `feedScrollerRef` 上，列表重挂载时重新绑定并复位。
- **固定账户**：进入页面时先读配置 `feed_pinned_account_id`，固定的那个账户
  在列表里就用它，否则用第一个可用账户（`resolveFeedAccount`）。
  ⚠️ 固定账户被删除时**必须退回第一个** —— 直接返回空串会让页面显示
  「还没有森空岛账户」，而用户明明装着一堆可用账户。
- **账户下拉带头像**：头像与昵称分别走 `GlassSelectOption.icon` / `.label`，由 `GlassSelect`
  内部放进同一条 `items-center` 的 flex 行；文案行高收到 `leading-tight` 修掉「昵称比头像低半行」的低位差
  （详见 `ui_components.md` 的 `select.tsx` 一节）。
- **消息 / 数据必须与账户严格对应（2026-12 修）**：内容视图的 `key` 一律带 `userId`
  （`detail` 是 `"<itemId>:<userId>"`、`search` / `notifications` / `collection` 是
  `"<kind>:<userId>"`、`profile` / `volume` 同样带）。这些视图内部几乎全是「按某次请求的
  结果铺开」的 state（搜索结果、聚合区 `head`、未读与最新消息、收藏列表与筛选条件、详情里的
  `itemRel` 与关注态），只靠 effect 重跑去覆盖的话，新数据回来之前屏幕上挂的仍是**上一个
  账号**的内容 —— 包括别人的私信标题。重挂载是唯一能一次清干净的写法，也不必给每个新增 state
  补一条清空逻辑（漏一条就是一个新的串号点）。
  - **角标另有两道保护**：`refreshUnread` 的会话栅栏（`unreadSeqRef`）丢弃跨账户的迟到响应；
    账户真的变了时先把 `unreadTotal` 清空再发请求（`unreadOwnerRef` 判断「真的变了」，
    从内容视图退回首页不会闪）。
  - 其余各视图（搜索 / 收藏 / 作者主页 / 合集 / 活动列表）各自都有独立的 `*SessionRef`
    栅栏，**不要合并**：它们请求不同端点、不同时机，共用一个计数器会让一次刷新把另一处的
    序号顶掉。
  - 注意账户下拉**只在首页帖子流页头渲染**，所以「停在内容视图里切账户」这条路径当前进不来；
    带 `userId` 的 `key` 是防它将来被挪到全局标题栏时才暴露的。
- 数据全部来自 `feedService`（10 个只读命令 + 4 个写命令），端点与字段见 [docs/feed_api.md](../../../docs/feed_api.md)。
- **`list_id` / `listId` 是「会话」而不是「翻页游标」**：下拉刷新必须换新 UUID（新推荐会话），翻页必须复用同一个。两者混用会让服务端把翻页当成新会话，表现为「翻来翻去都是第一页」。
- **视频连播的游标是 `startId`（内容 id）**，与推荐流的 `pageToken` 不是一套东西；会话参数是 `listId`（**驼峰**）。
- **材质全部走 Liquid Glass 设计系统**（`styles/globals.css`）：卡片 **`.lg-material-flat`**（内容层，**无模糊**——见下条）、筛选胶囊/刷新/搜索 `.lg-control`（功能层，hover/按压提亮走 `.lg-glass-interactive` 作用在 `::before` 上，**不能**挂在宿主元素——宿主带 `filter` 会变成 backdrop root，模糊当场失效）、创作者标签 `.lg-tag`。封面角标是唯一例外（纯色，理由见 `feed-card.tsx` 的 `MEDIA_BADGE_CLASS`）。
- **详情/合集/作者主页的玻璃在「卡片」上，不在「面板」上（2026-12 修）**：信息栏不再是一整块模糊面板，而是**一叠各自独立的玻璃卡**（与数据页的卡片同一套语言，用户明确要求如此）。两档材质的判据是「实例数有上限 **且** 卡内没有 `backdrop-filter` 子件」，缺一就用 `-flat`：

  | 位置 | 类 | 理由 |
  |---|---|---|
  | 详情·正文卡 | `.lg-material` | 一屏固定一块；卡内只有富文本（原先那行 `attitudes` 态度 chip 已删，接口仍回该字段、只是不展示） |
  | 详情·热门评论卡 | `.lg-material` | 一屏恒一条；`border-primary/25` 与普通评论区分 |
  | 详情·作者行 | `.lg-material` | 一屏恒一块；关注按钮用 `ghost`（无 `.lg-control`）→ 卡内无 blur 子件 |
  | 详情·互动条 | `lg-material-flat` | 内含 2 个 `.lg-control` |
  | 详情·评论（视口内） | `.lg-material` | 由 `IntersectionObserver`（`COMMENT_VISIBILITY_MARGIN`，20% 余量）判定；视口内每条都是真玻璃，避免同屏材质断层 |
  | 详情·评论（视口外） | `lg-material-flat` | 条数随翻页无上限，屏外条目零 blur，活模糊层数只跟视口容量有关 |
  | 详情·图文右栏外壳 | **不挂材质** | 只做宽度/边框/flex 分栏；材质全在下沉的卡片上 |
  | 详情·视频滑出面板 | `lg-material-flat` | 必须有不透明底（否则正文压在视频上）；内含 `GlassButton` + 两张 `.lg-material` 卡 → 不能真模糊 |
  | 合集头部卡 | `lg-material-flat` | 内含 `lg-control` 收藏按钮 |
  | 作者主页资料区 | `.lg-material` | 关注按钮改 `ghost` 后卡内无 blur 子件；三段共用一层（拆开就是 3 张卡，整片更连续） |
  | 评论输入区 | 外壳透明 + `lg-field` textarea | `<textarea>` 是替换元素，`::before` 不渲染且 `backdrop-filter: none` |

  - **为什么整体从「面板一层玻璃」改成「卡片叠层」**：前者省实例数（评论只用纯色叠加 `-row`/`-comment`），但整块面板成为一片连续模糊底 —— 正文、点赞数、评论糊在同一张玻璃上，没有卡片边界，与数据页那种卡片语言完全不同。给它叠 `.lg-material-comment` 这类纯色层只能救对比度，救不回「一块一块」的结构。
  - **同屏实例数上限**（`.frost-main` 全屏磨砂层按预算恒计 2）：
    | 视图 | 上限 | 组成 |
    |---|---|---|
    | 图文详情 | **8 + 视口内评论数** | 磨砂 2 + 作者行 1 + 正文卡 1 + 热评卡 1 + 点赞 1 + 收藏 1 + 发表 1（关注已改 `ghost`，记 0）+ 视口内评论 |
    | 视频详情 | **6 + 视口内评论数** | 磨砂 2 + 作者行 1 + 正文卡 1 + 热评卡 1 + 发布 1（`showActions={!isVideo}`，没有互动条）+ 视口内评论 |

    「加载更多评论」是 `variant="ghost"`（纯透明、**不带** `.lg-control`），返回键是 `tertiary`，评论输入框是替换元素 `lg-field`（`backdrop-filter: none`），关注按钮同为 `ghost` —— 这四者都记 0；评论卡由 `IntersectionObserver` 按是否在视口内（含 20% 余量）分档，视口外一律 `-flat`，与 `feed-relation-view.tsx` 同一套做法（上表未计入标题栏窗口按钮组的 1 个 `.lg-regular`，那属于全局外壳、不随页面变）。
    关键在**不随内容增长**：评论一万条也只对当前视口内的少数条目挂真模糊，翻页不改变活模糊层的量级；但一屏能同时看到多少条评论，就会有相应数量的 `.lg-material`（视口内的每一条统一为真玻璃，不再出现「前两条毛玻璃、后面半透明」的断层）。
    ⚠️ 早先「外壳一层玻璃」的方案同一时刻只多 0~1 个实例，但那 1 层是整片连续模糊；现在换成 2 张固定卡 + 4 个按钮，仍在预算内、且结构对得上数据页的卡片语言。
  - ⚠️ **加材质时必须删掉该元素上的 `bg-*` 底色**：`@layer utilities` 的 `bg-surface` 会覆盖 components 层的填充，卡片当场塌成实色板。
  - ⚠️ 视频帖评论面板的 `transform + opacity` 滑出过渡**仍然安全**，理由是两个稳态都合法：展开态恒 `opacity-100`（不建 backdrop root，里面的 `.lg-material` 卡全程有效），收起态 `opacity-0` 且已 `inert` + `pointer-events-none`（看不见，退化无从观察，与 `.flip-out` 同一豁免）。`opacity < 1` 期间面板内的玻璃卡会采样不到视频、退化成半透明色。**若将来给它加一个常驻可见的半透明态，必须把 opacity 从过渡里拿掉**。
- **卡片材质与模糊层预算**：`.lg-material` 的 `::before` 会增加真实 `backdrop-filter` 合成层；没有虚拟化上限的列表应使用 `.lg-material-flat`，避免每张卡片各自创建 backdrop 采样层。首页帖子流现由虚拟列表限制已挂载卡片；发现、搜索等未虚拟化列表仍必须使用 flat 材质。不要把先前观察到的 WebView 高内存归因于某一个 CSS 效果。
  - `.lg-material-flat` = 同样的画布/噪点/描边/投影，去掉 `backdrop-filter`，改用**更高的不透明度**（`--lg-fill-material-flat`，比 `--lg-fill-material` 多 +14%）来维持同样的「材质感」。
  - ⚠️ 它**故意不加入** `@layer components` 里那份 `:is(.lg-regular,.lg-clear,…,.lg-material,…)` 宿主列表：那条规则会给宿主写 `background: transparent`，正好会把 flat 自己的填充抹掉。所以它在**另一段** `@layer components` 里单独声明填充。
  - 同类判断标准：① **没有虚拟化上限、实例数随内容增长的列表**用 `.lg-material-flat`；有明确虚拟窗口/overscan 上限的列表可在层数预算内用 `.lg-material`（Feed 首页即此例，`overscan=1`）；固定几个面板也可用 `.lg-material`。② 卡片内**已有 `backdrop-filter` 子件**（`lg-control` 按钮、非 `ghost`/`tertiary` 的 `GlassButton`、玻璃 chip）时宿主仍只能用 `-flat` —— 否则就是两层嵌套模糊，违反 globals.css 的 nesting 禁令。判断 ① 已推广到 `endfield-screenshot-gallery.tsx` 的缩略图网格（不分页不虚拟化，且封面图铺满卡片使模糊不可见），见 [components_dialogs.md](components_dialogs.md)；判断 ② 的范例是 feed 详情的互动条（含 2 个 `lg-control`）与视频滑出面板（含 `GlassButton` 返回键）。
  - **「卡内要放按钮」不再等于「宿主只能 `-flat`」**：`ghost` / `tertiary` 两个变体不带 `.lg-control`（`ui/button.tsx`），放进玻璃卡不会嵌套。feed 详情的作者行与作者主页资料区就是这么从 `-flat` 升回 `.lg-material` 的 —— 关注按钮改成 `variant="ghost"`、强调改由文字色承担。⚠️ `defaultVariants.variant` 是 `secondary`，省略 `variant` 等于把玻璃底挂回来。
- **首页版面是纵向帖子流**（对齐官方网页）：单帖按作者/时间、最多 4 张并排图片、
  标题与互动的顺序展示；详情、搜索、版区等发现视图保留网格卡片布局。
- **网格断点用 `lg`（1024px）而不是 `xl`（1280px）**：桌面端侧边栏占 ~240px，窗口 1280 时内容区只剩 ~1000px，用 `xl` 会在常见窗口尺寸下退回三列，无法稳定「一行四个」。
- **详情视图见 `components/feed/feed-detail-view.tsx`**：占满整个窗口（不再是固定尺寸弹窗），
  媒体舞台 `h-full w-full` 铺满左区、图片 `object-contain` 不裁切 ——
  **所有 feed 打开后弹窗一样大**，不再随内容比例跳动。
  视频帖走沉浸式形态（媒体铺满 + 浮层点赞/收藏/评论按钮 + 右侧滑出评论面板），
  图文帖走左右两栏（左媒体 / 右作者·正文·互动·热评·评论），窄屏统一上下堆叠。
  纯文字帖（无媒体）也走左右两栏：左正文与互动、右作者与评论区（`splitBody`），窄屏上下分栏。
- **正文 / 评论里的行内链接也走 `openNotificationLink`（2026-12 加）**：正文的
  `link` 行内元素（`docs/feed_api.md` §3.2）会被用户粘成
  `https://www.skland.com/article?id=<itemId>`，分享文案与官方活动引导里尤其常见。
  页面把 `openNotificationLink` 作为 `onOpenLink` 传给 `FeedDetailView`，后者透传到
  `FeedRichParagraphs`（正文 / 热评 / 评论列表三处），于是站内帖子地址先经
  `sklandArticleId()` 认出 id、`fetchSklandFeedItem` 换完整条目再压栈，其余 `http(s)`
  才交给内置浏览器。⚠️ `feed-rich-text.tsx` 只透传 href、不认识帖子 id ——
  「id → 详情视图」的换算只有页面层会做（`viewStack` 在这里）。
  同一渲染组件 `FeedRichParagraphs` 的**正文卡**在非文字帖上传了 `collapsible`：正文超过约 8 行（默认 182px，按实际渲染高度而非段数判断）时默认折叠并在卡片底部给「展开全文 / 收起全文」，短正文不折叠也不出按钮。**文字帖（`viewKind=3`）一律不折叠**，不管正文多长（注意文字帖正文可以包含 `image` 块，帖子类型按 `viewKind` 判断而非有无图片）；折叠按钮是透明小字、不带额外玻璃层；热评与评论列表不传 `collapsible`，保持全文显示。细节（渐隐只挂在正文视口、键盘聚焦被裁链接自动展开、点收起后按钮回到视口）见 [ui_components.md](ui_components.md) 的 `feed-rich-text.tsx` 一节。
- **正文里指向自己的链接会再压一层**：`skland.com/article?id=<当前条目>` 不特判，
  点它会压入一条同样的详情（返回键回来即可）。特判要在页面层比对
  `currentView.entry.item.id`，而正文渲染层拿不到这个上下文，故暂不处理。
- **详情页的评论链路（2026-12-19 补全）**：
  - **排序**：评论区标题行右侧有「最热 / 最新」两个切换（`commentSort`）。
    ⚠️ 服务端只认 `hot` 与 `new`，其它值 400（见 `types/feed.ts` 的
    `FeedCommentSort`）。切换时**换新的 `listId`** 并清空列表重取 ——
    同一 `listId` 下服务端按会话记忆游标，复用会拿到上一页的内容。
  - **翻页**：游标是响应里的 `pageToken`（首屏空串，随后 `"2"`、`"3"`…）。
    追加时按 `comment.id` **去重**（同一页可能重复出现同一条）。
    翻页失败在列表下方给一行红色提示（`load_more_failed`），不静默吞掉。
  - **楼中楼**：父评论只带回复**计数**（`commentRts.commented`），明细要另外
    取（`get_skland_feed_comment_replies` → 网页版 `comment/list-by-topic`，
    `parentKind=comment`）。**懒加载**：点「N 条回复」才去取，取过的不重复请求。
    楼中楼回包是**另一种信封**（`meta` / `subMetas`），由
    `types/feed.ts` 的 `commentEntries` 归一成 App 结构（递归处理子回复）。
  - **评论附件**：`comment.images`（有图就渲染，含「只发图没有文字」的评论）
    见 [ui_components.md](ui_components.md) 的 `feed-comment-images.tsx` 一节。
  - **正文插图**：正文里的 `image` 块按块顺序渲染（早先被跳过 → 活动帖的
    「结果公示」整段消失），点开进 `ImageViewer`。
- **详情页的信息补齐（2026-12-19，对齐官方网页版）**：抓官方页面的 DOM 逐项
  比对，发现三处数据一直有但**从没渲染**：
  - **话题 / 活动标签**：`item.tags`（该帖两个：「明日方舟终末地创作者激励」
    「向渊行干员头像征集」）。放在**正文卡之外**（与作者行同级）—— 塞进玻璃
    卡里会多一层带底色的嵌套。`title` 带标签的 `description`。
  - **评论 IP 属地**：`comment.firstIpLocation`（「广西」「中国」…），显示在
    点赞数旁边。官方页面在时间后面显示。
  - **「首评」标记**：`comment.relatedItemState.first`（最早那条评论）。
  - **「编辑于」**：`item.latestEditAtTs`。⚠️ **不是** `updatedAtTs` ——
    后者含审核 / 置顶等任何更新，拿它当「编辑于」会显示作者从没做过的时间。
    与 `createdAtTs` 相等（从没编辑）时不显示。
- **视频帖「一律只显示视频」**：`buildDetailMediaItems` 把视频帖里的配图摘掉，
  `MediaPager.hideChrome` 关掉页码徽标/左右箭头/底部圆点/`▶ 视频 720P` 角标；
  标题栏改成**悬浮**的（`absolute` 叠在画面上，鼠标移动出现、静止 2s 淡出）。
- **视频连播有两条触发路径，共用同一套推进逻辑**：
  1. **播完自动**切下一条（`MediaPager.onVideoEnded` → `HlsVideo.onEnded`；有连播时**不能**
     传 `loop`，否则 `ended` 事件永远不触发）；
  2. **上滑 / 向下滚滚轮**手动切（`hooks/useFeedSwipeAdvance.ts`，见下条）。
  路径①在队列到底时调 `onVideoQueueExhausted` 让页面补一页；路径②要求**确有下一条**
  才启用（滑到一半再去等接口，只能弹回来，比「滑不动」更糟）。
- **视频帖的上滑联播（2026-12）**：媒体舞台就是手势面（`--feed-swipe-y` + 原生
  `pointerdown`/`wheel`）。舞台里叠两层：**当前条**（含 FLIP 动画层）与**下一条预览层**
  （`FeedNextPreview`，只有封面 + 标题，`translateY(calc(100% + 位移))` 跟着顶上来）。
  - **过半（50%）或甩得够快**才切，否则回弹；两条路径都用弹簧积分器，松手速度当初始条件
    （`SNAP_SPRING` 略欠阻尼有轻微过冲，`FLY_SPRING` 过阻尼且 `clampToTarget` 不越过
    `-height`）。动画演完才调 `onAdvance`，观感是「滑出去 → 下一条正好就位」。
  - ⚠️ **位移必须写在独立的一层**（当前条）上，不能和 FLIP 关键帧挤同一个元素：
    两者都占 `transform`，一拖动就会被打开动画的 `transform` 盖掉。
  - ⚠️ **预览层不预热播放器**：只画封面（多半已在列表缩略图缓存里）。用户可能只是划一下
    试试就弹回来，为它建一路 HLS + 拉详情 + 拉评论纯属白烧。
  - ⚠️ **拖完要吞一次 `click`**（`capture` + 350ms），否则松手会被当成点画面 → 视频暂停。
  - 手势与「播完自动切」都要 `replaceTopEntry`，因此那一条视频**不播打开动画**
    （`FeedView.animateIn = false`）。
- **视频帖的评论抽屉**：默认收起，点评论按钮从右侧滑出（`transform` + `opacity`，
  `--lg-dur-slow`）。**没有关闭按钮** —— 收起的手势是「点视频画面」，且此时**不暂停**
  （`MediaPager.onVideoTap` → `HlsVideo.onStageClick` 返回 `true` 消费这次点击）。
- **滚动性能与内存约束**：
  - 每页 20 条，使用 1 页缓冲水位；水位在滚动、尺寸及内容变化时重新计算；
  - **TanStack Virtual 动态高度虚拟化**：只挂载视口附近卡片及 1 行 overscan，底部状态作为额外虚拟行；数据项仍保留在 `entries`，虚拟化限制的是 DOM/卡片与图片引用，并非无限列表数据的硬上限；
  - **预取使用缓冲水位而非 `IntersectionObserver`**：IO 只在进出边界那一瞬回调，追加内容后哨兵若没真正移出边界就再也不触发；水位是每次滚动/resize/内容尺寸变化都重算的；
  - ~~列表一到就 `cacheManager.prefetch` 整屏封面（50ms 防抖合并）~~ —— **2026-12 已移除**，
    见下条「后台不再无限缓存」；
  - **限制缩略图与卡片驻留**：`RemoteThumb` 使用 `rootMargin: 400px` 的 `IntersectionObserver`
    懒加载；滑出缓冲区后交出引用并卸载图片，虚拟列表也会卸载远离视口的卡片。
    这能约束已解码图片和 DOM 的活跃量；`entries` 中的帖子数据仍随分页增长，不能据此
    宣称整个 Feed 内存有严格上限。当前不对整份列表执行 `cacheManager.prefetch`：
    - `RemoteThumb` 用 `rootMargin: 400px` 的 `IntersectionObserver` **懒加载**：
      进入缓冲带才下载/解码，滑出后**交出引用并把 `<img>` 换回占位块**（解码位图随之释放）；
    - 视口外的静止占位块**不画转圈**（否则几百个 `animate-spin` 一起烧 CPU）；
    - 媒体推送页 / 搜索结果 / 作者主页**都不要对整份列表 `cacheManager.prefetch`**，
      预热职责只在 `RemoteThumb` 内部，范围与「眼前看到什么」挂钩而不是「后台拉了多少页」。
  - `RemoteThumb` 加载中显示**转圈 +「正在加载…」**（`showLoadingText`），不再是一片脉冲空块；
  - 底部「正在加载」提示只在**水位进缓冲区**（`nearBottom`）时显示；已经见底时的补页会点亮 `loadingMore`（醒目的胶囊 + 转圈 + 文案），静默预取则不点亮。
  - ⚠️ 刷新/切分区用 `sessionSeqRef` 当栅栏：旧会话的在途响应到达时直接丢弃。
- **从详情退出要回到原位置**：内容视图是**整窗页面**，它一挂上，首页帖子流的虚拟列表
  就被卸载了。帖子流滚动容器是页面内独立容器；内容视图一矮，
  浏览器会把 `scrollTop` **夹到**新的最大值（≈0）；等退回首页帖子流重新挂载时，位置已经是 0
  （「从 post 退出会错误返回最上方」的根因）。
  - `pushView` 在**压栈前**把 `scrollTop` 量进 `feedScrollRef`（压栈后下一帧 DOM 就没了，届时读到的是 0）；
    只记**最底层**那一次离开（`viewStack.length === 0` 时）—— `详情 → 主页 → 详情` 这种多级压栈期间
    首页帖子流始终不在场，中途再记会记成 0。
  - 弹栈后（详情为关闭动画开始挂载底层视图时）由 `useLayoutEffect`（依赖 `baseView`）在**DOM 提交后、绘制前**写回 —— 换成 `useEffect`
    会先闪一下顶部再跳回来，正是要修的观感。触发条件是 `prevViewRef`「上一帧有视图、这一帧空了」
    （首次挂载与多级回退的中间步都不会进来），而不是在 `setViewStack` 的 updater 里写标记 ——
    updater 在并发渲染下可能被重放或丢弃，标记写歪就会在无关时刻把页面拽走。
  - 详情退出做**交叉淡出**：`FeedDetailView` 的 `onCloseStart` 把 `closingDetail` 置真，页面层立即把背底层视图挂到主层并挂 `.feed-view-enter` 淡入，详情自身留在独立层播 `.flip-out` 淡出，定时器到点才出栈；两层同帧启动，中间不再露出空背景。
  - 写入走 `settleScrollTop`：虚拟器保留已测行高，回到列表时按此前总高定位；重新布局或
    字体结算可能改变行高，由 2 帧重试兜住。
  - **同一处还要把封面按住（2026-12）**：位置还原对了、图却全被回收同样是「卡了一下」的观感。
    首页帖子流一卸载，缩略图的引用就归零，缓存 20s 后回收 —— 读长帖远超 20s，退出时那一屏
    全是空块、再一张张重新下载。`pushView` 在记 `scrollTop` 的同一分支里调
    `cacheManager.holdReferenced()`，回到首页帖子流（`currentView` 变回 `undefined`）时
    `unpin`；再配合 `RemoteThumb` 的首帧 `peek`（见 `ui_components.md`），回来的第一帧
    就是真图。两件事必须成对做：只 unpin 不 peek，图在缓存里但首帧仍画不出；只 peek 不 hold，
    用户稍读久一点缓存里根本没图。
  - ⚠️ 同一处的 `useScrollWatermark` 开关要带上 `!currentView`：进内容视图后哨兵不在文档里，
    但 `entries` 还在，只用 `entries.length > 0` 的话监听会继续按**已卸载**的哨兵算水位，
    在详情里滚动就能凭空补页。退出时清理、回来时重建，重建那一帧正好接上还原好的位置。
- 视频地址经媒体代理协议播放（CDN 只对 `game.skland.com` 回 CORS 头，hls.js 的 XHR 会被拦），详见 `ui_components.md` 与后端 `utils/media_proxy.rs`。
  ⚠️ 代理 URL 的**形态与平台相关**：Windows/Android 必须是 `http://skland-media.localhost/fetch?u=…`，
  macOS/Linux 才是 `skland-media://localhost/fetch?u=…`。写成后者时 WebView2 根本不拦截，
  表现为「视频永远不播、后端一条 `[media-proxy]` 日志都没有」—— 这是推流页视频放不出来的根因。
- **可写**：列表卡片、详情视图、作者主页、搜索结果都有点赞/收藏，详情视图可发评论，
  作者主页可关注。全部是**显式定向**（传目标状态，不是 toggle），乐观更新 + 失败严格回滚。
  它们都会在森空岛账号上产生真实副作用，仅由用户点击触发。
- 视频走 `HlsVideo`（`components/ui/hls-video.tsx`，hls.js）：WebView2 / Android WebView 都不保证原生支持 HLS，统一用 hls.js，仅 `canPlayType(
- 去重：翻页合并时按 `item.id` 过滤重复（服务端偶尔重复塞同一条运营内容）。
- **图标一律用 morphicons，不用 emoji / 字符画**：点赞 `HeartIcon`、收藏 `BookmarkIcon`、
  评论 `CommentIcon`、翻页 `ChevronLeftIcon`/`ChevronRightIcon`、播放 `PlayIcon`、搜索 `SearchIcon`，
  全部来自 `components/ui/app-icon.tsx` / `components/icons.tsx`。
- **推流页不显示侧边栏**：`layouts/dashboard.tsx` 的 SKLAND MODE 分支不渲染 `Sidebar`
  与 `frost-with-sidebar` 磨砂层；宽屏标题栏保留（模式拨杆切回数据），**窄屏也不渲染 `MobileTopBar`**
  （避免与 Feed 自带安全区顶栏叠两层），窄屏跨前台切换由常驻的 `MobileBottomNav` 承担。
  SKLAND 分支同样挂载了 `MobileBottomNav`。
- **窄屏子视图让位**：所有非首页视图（`viewStack` 非空时）由 `feed-main-layer` / `feed-detail-layer`
  统一加 `narrowSubViewBottomPad`，使详情、搜索、主页、版区、评论等内部 `overflow-y-auto` 滚动区在悬浮底部导航上方结束；首页列表则由 `feedScrollerRef` 内部的 spacer div 提供底部让位（卡片可从半透明胶囊下方滚过）。
- **标题 / 副标题 / 筛选条随内容一起滚走**，不做固定头部：整页由外层 `<main>`
  （`layouts/dashboard.tsx`）滚动，本页**不再套第二层 `overflow-y-auto`** —— 两层嵌套时
  外层先按内容高度撑开并裁剪，内层 `flex-1` 拿不到受限高度，底部内容会被切掉且出现两条滚动条。
- i18n：`sidebar.mediafeed`、`media_feed_page.*`（title/subtitle/refresh/retry/loading_*/badge_*/label_*/
  time_*/game_*/prev_item/next_item/goto_item/image_failed/close_detail、
  **search_***（搜索段）、**profile_***\+**stat_***\+**follow/following/creator_badge/ip_location/open_author/view_profile**）、
  `image_viewer.*`（查看器按钮与提示）。


## `src/pages/todo.tsx`
**职责**：To-Do 独立页面。左侧为列表管理（搜索、新建、拖拽排序、分组、复制、删除、设置），右侧为当前列表的完整编辑器（`TodoDetail`，与卡片/弹窗共用）；支持模板新建与 Markdown/JSON 导入导出；以 URL 查询参数 `?list=<id>` 记录当前列表。
**导出**：`export default TodoPage`。
**主要依赖**：`@/stores/todoStore`（`useTodoLists`/`createTodoList`/`deleteTodoList`/`duplicateTodoList`/`reorderTodoLists`/`isOverdue`）、`@/utils/todoDefaults`、`@/utils/todoImportExport`、`@/components/cards/todo/todo-detail`、`@/components/cards/todo/list-settings-modal`、`@/components/ui/{page-header,empty-state,confirm-dialog}`、`@/components/custom-modal`。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `TodoPage()` | 默认导出 | 页面组件 |
| `activeListId` | 顶部 | 来自 `useSearchParams().get("list")`；不自动选择列表；选中列表被删除后清除 URL 选择 |
| `grouped` | useMemo | `groupBy` 开启时按 `list.group` 分组，未分组归入 `todo_page.ungrouped` |
| `handleCreate` | — | 按 `TODO_TEMPLATES` 选中的模板生成初始事项（标题/事项文案走 `card:` i18n），再跳转到新列表 |
| `handleImport` | — | 读取文件文本，`.json` 走 `parseJsonList`，否则 `parseMarkdownList`，随后 `createTodoList` |
| `handleExport` | — | `listToMarkdown` / `listToJson` → `Blob` → `<a download>` |

**备注**：
- 顶部操作为「导入 / 导出 Markdown / 导出 JSON / 新建列表」。
- 路由：`/todo`（`App.tsx`，`ROUTES` 已加入 `/todo`），外层 `DashboardLayout`；侧栏入口见 `components/dashboard-sidebar.tsx` 的 `NavKey = "todo"`。
- 未使用 `invoke`；持久化全部经 `todoStore` → `utils/configService` → `get_config`/`set_config`。
