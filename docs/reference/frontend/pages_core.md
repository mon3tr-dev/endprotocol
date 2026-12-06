# 布局与仪表板/签到/勋章页面 — 文件功能参考

> 逐文件精读源码生成。行号基于当前工作区版本，仅用于快速定位。

## `src/layouts/dashboard.tsx`
**职责**：全局仪表板外壳布局。根据 `launcherMode` 切换**三个**前台：

- `game`（Windows）：游戏启动器全屏背景 + 顶部中央背景模式悬浮切换器 + 底部公告/轮播 + 游戏操作面板；
- `data`：侧边栏 + 可滚动内容区，包裹所有业务页面；
- `skland`：森空岛媒体推送整页（直接渲染 `pages/media-feed.tsx`）。

同时负责加载背景媒体与公告数据、在游戏/数据模式间挂起与恢复内置浏览器；非 Windows 平台固定使用 data 模式且不请求启动器公告/背景。

⚠️ **`skland` 分支不渲染 `Sidebar`**（推流页需要整窗宽度：详情左栏 46% + 右栏评论并排，侧栏再占 288px 会明显拥挤），
也**不挂 `frost-with-sidebar`**（没有侧栏就不该有侧栏那半条横向磨砂）。
标题栏与窄屏顶栏保留（窗口拖拽/关闭按钮、返回、消息入口不能丢），退出推流走标题栏的模式拨杆。

**导出**：`export default function DashboardLayout`（默认导出，React 组件，接收 `{ children }`）。

**主要依赖**：
- 项目内：`@/components/custom-titlebar`（`CustomTitlebar`）、`@/components/dashboard-sidebar`（`Sidebar`）、`@/components/in-app-browser`（`InAppBrowser`）、`@/components/game-action-panel`（`GameActionPanel`）、`@/components/game-sidebar-rail`（`GameSidebarRail`，游戏模式右侧官方社媒栏）、`@/stores/launcherMode`（模式、背景媒体与 `game_bg_mode` 的可订阅 store，含 `setGameBgMode`）、`@/stores/inAppBrowser`（`openInAppBrowser`/`suspendInAppBrowser`/`resumeInAppBrowser`）、`@/utils/launcherService`（`getNoticeContent`/`getBackgroundImage` 与 `GameChannel`/`BannerItem`/`AnnouncementItem`/`SidebarItem` 类型）、`@/utils/platform`（`isWindowsPlatform`）、`@/utils/startupProgress`（`trackStartupTask`）。
- 项目内（续）：`@/components/ui/glass`（`GlassProgressCircle`，作为懒加载页面的 `Suspense` 兜底——与页面自身的加载态用同一种环）、`@/utils/configService`（`getConfig`/`setConfig`，读写侧边栏折叠状态）。
- 第三方：`react`（`useState`/`useEffect`/`useRef`/`Suspense`）、`react-router-dom`（`useLocation`）、`clsx`、`react-i18next`（`useTranslation`）、`morphicons/react`（`MorphIcon`）、`lucide`（`ChevronLeft`/`ChevronRight`/`Video`/`Image as ImageIcon`）。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `DashboardLayoutProps` | dashboard.tsx:56-58 | 接口，仅含 `children: React.ReactNode` |
| `DashboardLayout` | dashboard.tsx:60 | 页面外壳组件：见下方「内部结构」 |
| `MobileTopBar` | dashboard.tsx:~672 | 内部组件（未导出）：**窄屏顶栏**——左侧**下拉箭头**（打开「更多工具」顶部抽屉，箭头方向与展开方向一致）、居中标题 `ENDPROTOCOL`、右侧铃铛（消息中心，与桌面标题栏同一个入口）。props `onOpenDrawer: () => void` |
| `MORE_TOOLS` | dashboard.tsx:~740 | 「更多工具」矩阵的次级入口表：干员/蚀刻章/地区/帝江号/公开招募/基地/游戏数据/设置/开发者，每项 `{ key, path, labelKey, Icon }`，顺序即网格顺序 |
| `MobileMoreTools` | dashboard.tsx:~772 | 内部组件（未导出）：顶部抽屉内容的**矩阵（网格）**——`grid grid-cols-4` 排列「图标 + 短标签」，全宽贴顶；按 `isNavVisible` 与当前账户游戏过滤（开发者入口仅开发者模式开启时出现）；点击先 `runDashboardLeaveHandler()`（标签页截图）再跳转并关抽屉。**滚动链路**：调用方容器必须是 `flex flex-col`（`flex-1 min-h-0 overflow-hidden`），本层用 `flex-1 min-h-0 overflow-y-auto` 才能从抽屉的 `max-h-[85dvh]` 分到受限高度并真正滚动 —— 块级父容器下 `flex-1`/`h-full` 都解析成 auto，工具一多就会被裁掉而滚不动 |
| `BG_SWITCH_TRIGGER_HEIGHT` | dashboard.tsx:612 | 浮出触发区：指针距窗口顶部 ≤150px |
| `BG_SWITCH_TRIGGER_HALF_WIDTH` | dashboard.tsx:613 | 浮出触发区：指针水平距窗口中线 ≤220px |
| `BG_SWITCH_HIDE_DELAY` | dashboard.tsx:614 | 离开触发区后 300ms 收起 |
| `BG_MODE_OPTIONS` | dashboard.tsx:616-631 | 两个选项：`video`（`Video`）、`image`（`ImageIcon`），标签键 `settings.game_launch.bg_media_video` / `bg_media_image` |
| `GameBackgroundSwitch` | dashboard.tsx:637-735 | 内部组件（未导出）：游戏界面顶部中央的背景模式悬浮切换器；props `mode: GameBgMode`、`media: LauncherBgMedia`；监听 window `mousemove` 控制浮出/收起动画，点击图标调用 `setGameBgMode`（与设置页共用 store），`video_url`/`image_url` 缺失的选项禁用；激活态按当前游戏可用的媒体回退（如无视频时显示图片激活），全局模式偏好不变 |

**内部结构**：
- 1-52 行：导入与常量（`STORAGE_KEY_CHANNEL` 已随「按游戏分区」改造移除，渠道改由 `readGameChannel(game)` 读 `launcher_channel[_arknights]`）。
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
- **数据必须先于动画到位**：后台拉公告/背景要走 HTTP，耗时不可控，所以按游戏缓存 + 预取另一个游戏（见 `components/game-page.tsx`）。

**标题栏拆两半**（避免重复窗口按钮）：标题栏整条渲染两份会出现**重复的窗口控制按钮**，整条只渲染一份则品牌区（游戏名）不会跟着页面走。所以 `TitlebarBrand` 随页面走（两页各一份，`brandOnly`），`TitlebarControls`（铃铛 + 窗口三键）固定在右上角（只一份，`controlsOnly`）。

- 264-492 行：**GAME MODE 分支**：
  - 296-305 行：标题栏右侧区（`controlsOnly`）——固定不动，不跟页面走；覆盖层容器 `self-end` 只占右侧控件自身宽度（整宽的 `pointer-events-auto` + drag region 会盖住页面层品牌区，模式拨杆点不动）。
  - 307-... 行：**页面层**（`pages.map`）：每页一个 `absolute inset-0` 容器，`transform` 为该页当前的位移、`zIndex` 出栈页 0 / 入栈页 1（useMemo 依赖含 `pageDataVersion`——初次拉到页面数据后 bump 触发重算，否则刷新后背景/公告一直是空的）；页内含全屏背景（`<video autoPlay loop muted playsInline>`，或图片分支用 CSS 背景层：`background-size: cover` + `background-position: center` + `background-repeat: no-repeat`，即保持原始宽高比、取 `max(W/w, H/h)` 等比缩放到恰好完全覆盖视口、不留空白，溢出的长边方向居中裁掉；再叠加渐变遮罩；无资源时使用 CSS 渐变占位）、标题栏品牌区（`brandOnly`）、背景模式切换器、`GamePageContent`（右侧社媒栏 + 终末地截图图库入口 + 底部横幅公告盒 + 操作面板）。
  - **`InAppBrowser` 必须挂在页面层之外（根层）**——它要全屏覆盖含标题栏，而这只有根层叠上下文里才成立。页面层带 `zIndex`（`enter ? 1 : 0`），自身就是一个层叠上下文，里面写 `z-40` 只在该层内部排序、对外只表现为「父层的 z-index」；标题栏右侧区是根层 `z-20`，`20 > 1`，于是铃铛与窗口按钮永远压在内置浏览器工具栏之上——浏览器的关闭按钮正好落在铃铛那一格，点 × 打开的是消息面板、浏览器关不掉（用户报的「关闭按钮和消息按钮重合了」）。挂在页面层外还顺带修掉两处同源问题：页面层带 `transform`（推移）会把 `absolute` 后代一起推走，原生子 Webview 按视口坐标贴图就会错位；推移期间两页同场，挂在页面层里会**同时存在两个** `InAppBrowser` 实例。
  - 页面层之后：`InAppBrowser`（内置浏览器全屏覆盖层，`absolute inset-0 z-40`）——**只挂载一份、必须在页面层之外**（理由见上方页面层条目）；然后是 `GameSwitchRail`（左侧贴边游戏切换栏）——同样**只挂载一份、放在页面层之外**：它本身 portal 到 body、fixed 贴左边缘，不随页面推移；放进页面层会导致每次切换随新页重新挂载出收起态的新实例（portal 后入者的 DOM 顺序在上，盖住旧实例），表现为切一下游戏左侧栏就收回去、要再动一下鼠标才重新展开。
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

**备注**：
- **invoke 命令**：本文件无直接 `invoke(...)`；间接经 `launcherService` 调用 `launcher_get_notice_content`（公告 + Banner + 右侧栏）与 `launcher_get_background_image`（背景）。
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
**职责**：签到（考勤）页面。读取当前选中账户 → 按角色所属游戏分流拉取签到数据 → 展示今日/明日奖励 + **签到按钮** + 角色切换 + 完整月度奖励面板；**右上角「批量签到」**打开 `AttendanceBatchModal`（多选未签到账户一键签到 + 每账号自动签到开关）。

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
**职责**：森空岛首页媒体推送（推荐流）的**只读**浏览页。页头（`PageHeader` + 刷新按钮 + 多账户下拉）→ 游戏筛选胶囊（全部/明日方舟/来自星尘/终末地/泡姆泡姆/纳斯特港/开拓芯，取 `gameId`）→ **响应式网格**（`grid-cols-2 sm:grid-cols-3 lg:grid-cols-4`，桌面一行四个；卡片是**竖版**：上方 `aspect-[4/5]` 封面，下方标题两行/作者/游戏标签/**可点击的点赞与收藏**/评论数/相对时间，材质 `.lg-material`）。**左右结构在详情弹窗里**（左媒体 / 右文字与评论；左栏的图片与视频已合并进同一个 `MediaPager`）→ 触底 `IntersectionObserver`（`rootMargin: 600px`）自动翻页 → 点卡片开详情弹窗（`GlassModalCompound`：图集走 `ImagePager` **一次一张翻页**、点开进 `ImageViewer` 可缩放/拖拽/旋转、视频走 `HlsVideo` 播放、正文富文本段落、点赞/收藏/评论合计、6 种态度点赞细分、热门评论、评论列表 + 分页）。

**导出**：`export default function MediaFeedPage`；文件内 `FeedCard`（网格单元）、`FeedDetailModal`（详情弹窗）、`newSessionId`、`useRelativeTime`、`useCompactCount`、`MEDIA_BADGE_CLASS`。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `GAME_ALL` | media-feed.tsx:38 | `0` = 全部游戏（首页「推荐」Tab 的 `gameId`） |
| `newSessionId()` | media-feed.tsx:41 | 生成 `list_id`（`crypto.randomUUID()`，老内核走 `Math.random` 兜底） |
| `useRelativeTime()` | media-feed.tsx:51 | 秒级字符串时间戳 → 「刚刚 / N 分钟前 / N 小时前 / N 天前」（i18n） |
| `useCompactCount()` | media-feed.tsx:76 | `19248 → 1.9万`（中文）/ `19.2k`（英文） |
| `FeedCard` | media-feed.tsx:183 | **竖版**网格单元：上封面 `aspect-[4/5]` + 下文字与互动。根元素是 `role="button"` 的 `<div>`，因为内含点赞/收藏两个真按钮（`<button>` 不能嵌 `<button>`） |
| `ActionButton` | media-feed.tsx:117 | 列表内的点赞/收藏按钮：`aria-pressed` 表达选中态，`stopPropagation` 防止触发「打开详情」 |
| `EntryPatch` | media-feed.tsx:44 | 互动状态补丁 `{like?, collect?, commentDelta?}`：详情弹窗 → 列表的回写通道 |
| `MEDIA_BADGE_CLASS` | media-feed.tsx:95 | 封面角标（视频/多图）。**刻意不用玻璃**：卡片已是 `.lg-material`（自带模糊），再叠 `backdrop-filter` 就违反「互为祖先不得超过一层」的约束，故用 `bg-black/55` 纯色 |
| `FeedDetailModal` | media-feed.tsx:229 | 详情弹窗；进页时并拉 `item` + `comment`（第一页），`listIdRef` 记住本次会话 |
| `listIdRef` | media-feed.tsx:253 | **同一详情页内评论翻页必须复用**的 `listId` |
| `pageTokenRef` | media-feed.tsx:600 | 推荐流翻页游标 |
| `listIdRef`（页面级） | media-feed.tsx:601 | 推荐流会话 ID：**刷新换新、翻页复用** |
| `sentinelRef` | media-feed.tsx:602 | 触底哨兵（`IntersectionObserver`） |

**备注**：
- **没有路由**：`/media-feed` 已从 `App.tsx` 的 `ROUTES` 与路由表移除。本页由**标题栏三态拨杆**的
  `skland` 模式驱动（`stores/launcherMode.ts` 的 `LauncherViewMode`），在 `layouts/dashboard.tsx`
  的 SKLAND MODE 分支里直接渲染 —— 因此**不出现在侧栏 nav / 移动端「更多工具」里**（用户要求单独显示）。
- 数据全部来自 `feedService`（4 个只读命令），端点与字段见 [docs/feed_api.md](../../../docs/feed_api.md)。
- **`list_id` / `listId` 是「会话」而不是「翻页游标」**：下拉刷新必须换新 UUID（新推荐会话），翻页必须复用同一个。两者混用会让服务端把翻页当成新会话，表现为「翻来翻去都是第一页」。
- **材质全部走 Liquid Glass 设计系统**（`styles/globals.css`）：卡片 `.lg-material`（内容层）、筛选胶囊/刷新 `.lg-control`（功能层，hover/按压提亮走 `.lg-glass-interactive` 作用在 `::before` 上，**不能**挂在宿主元素——宿主带 `filter` 会变成 backdrop root，模糊当场失效）、详情里的次级块与评论行 `.lg-material-row`、态度标签 `.lg-tag`。封面角标是唯一例外（纯色，理由见 `MEDIA_BADGE_CLASS`）。
- **网格断点用 `lg`（1024px）而不是 `xl`（1280px）**：桌面端侧边栏占 ~240px，窗口 1280 时内容区只剩 ~1000px，用 `xl` 会在常见窗口尺寸下退回三列，无法稳定「一行四个」。
- **左栏媒体合并翻页**：图片与视频由 `buildMediaItems` 合成一条序列，交给 `MediaPager`。
  这样视频不再单独占一块（否则视频帖左栏明显更高、弹窗高度随内容跳动）。
  图片按**自然尺寸封顶**（`max-h` + `object-contain`）：小图不放大、竖图不裁切，
  加载中用服务端 `width/height` 预留 `aspect-ratio`，切换时不跳高度。
- **视频帖不显示封面图**：`buildMediaItems` / `viewerImages` 会把与 `video.cover`
  同一张的图从图集里剔除，点开视频帖直接落在播放器上。
- 视频地址经媒体代理协议播放（CDN 只对 `game.skland.com` 回 CORS 头，hls.js 的 XHR 会被拦），详见 `ui_components.md` 与后端 `utils/media_proxy.rs`。
  ⚠️ 代理 URL 的**形态与平台相关**：Windows/Android 必须是 `http://skland-media.localhost/fetch?u=…`，
  macOS/Linux 才是 `skland-media://localhost/fetch?u=…`。写成后者时 WebView2 根本不拦截，
  表现为「视频永远不播、后端一条 `[media-proxy]` 日志都没有」—— 这是推流页视频放不出来的根因。
- **详情弹窗是左右两栏**（`wide:flex-row`）：左 `wide:w-[46%]` 放图集翻页器/视频/态度标签，右 `flex-1` 放作者/正文/互动/热评/评论列表；窄屏（`narrow:`）退回上下堆叠。
  右栏内部再分两层：**可滚动区**（作者→评论列表）+ **固定的评论输入框**，否则评论一多输入框会被推出视口。
  ⚠️ `GlassModal.Body` 自带 `overflow-y-auto`，此处必须 `wide:overflow-visible` —— 两层 overflow-auto 嵌套会让内层 `flex-1` 拿不到受限高度，底部输入框被裁掉一半。
- ⚠️ **详情 effect 的依赖只能有 `itemId`**，不能放 `entry` 对象：点赞/收藏会 `setEntries`，传进来的 `entry` 换了新引用但内容没变，effect 会重跑 → 正文被清空 → 闪一下「加载正文」。
- **可写**：列表卡片与详情弹窗都有点赞/收藏（toggle，乐观更新 + 失败回滚），详情弹窗可发评论。
  三者都会在森空岛账号上产生真实副作用，仅由用户点击触发。`docs/feed_api.md` §9 列了「取消点赞 / 取消收藏 / 关注 / 回复 / 删除」等未验证接口 —— 抓包里只有正向操作，取消类码值未知，贸然实现会误改用户数据。
- 视频走 `HlsVideo`（`components/ui/hls-video.tsx`，hls.js）：WebView2 / Android WebView 都不保证原生支持 HLS，统一用 hls.js，仅 `canPlayType('application/vnd.apple.mpegurl')` 为真时才直连。`auth_key` 过期会触发 fatal error，组件回退到封面且不重试（重试必然还是 403；重新打开详情会拿到新签名）。
- 去重：翻页合并时按 `item.id` 过滤重复（服务端偶尔重复塞同一条运营内容）。
- **图标一律用 morphicons，不用 emoji / 字符画**：点赞 `HeartIcon`、收藏 `BookmarkIcon`、
  评论 `CommentIcon`、翻页 `ChevronLeftIcon`/`ChevronRightIcon`、播放 `PlayIcon`，
  全部来自 `components/ui/app-icon.tsx`（`createMorphIcon` 包装 lucide 图标节点）。
- **推流页不显示侧边栏**：`layouts/dashboard.tsx` 的 SKLAND MODE 分支不再渲染 `Sidebar`
  与 `frost-with-sidebar` 磨砂层（没有侧栏就不该有侧栏那半条横向磨砂）；
  标题栏保留（窗口拖拽/关闭按钮不可丢），退出推流走标题栏的模式拨杆。
- **标题 / 副标题 / 筛选条随内容一起滚走**，不做固定头部：早期是「外层
  `flex h-full flex-col` + 头部固定 + 内层 `flex-1 overflow-y-auto`」，标题永远钉在顶上、
  内容区只剩半屏。现在整页由外层 `<main>`（`layouts/dashboard.tsx`）滚动，本页
  **不再套第二层 `overflow-y-auto`** —— 两层嵌套时外层先按内容高度撑开并裁剪，
  内层 `flex-1` 拿不到受限高度，底部内容会被切掉且出现两条滚动条。
- i18n：`sidebar.mediafeed`、`media_feed_page.*`（title/subtitle/refresh/retry/loading_*/badge_*/label_*/attitude_*/time_*/game_*/readonly_notice/prev_item/next_item/goto_item/image_failed 等）、`image_viewer.*`（查看器按钮与提示）。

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
