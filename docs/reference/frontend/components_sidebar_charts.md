# 侧边栏与抽卡图表组件 — 文件功能参考

> 逐文件精读源码生成。行号基于当前工作区版本，仅用于快速定位。

## `src/components/dashboard-sidebar.tsx`
**职责**：应用左侧全局侧边栏——展示当前选中账户卡片、可拖拽排序的主导航（仪表板/角色/勋章/出勤/抽卡/To-Do/区域/帝江号，换位带 FLIP 滑动动画）、仪表板多标签页列表（增删改、右键菜单、折叠、拖拽换位带动画）、底部功能入口与主题/语言切换；同时内含一个被硬关闭的命令面板式搜索模块。**主导航按当前账户的游戏过滤**：选中明日方舟账户时，终末地独占的页面（角色/勋章/区域/帝江号）整体不显示，只留两个游戏都支持的入口（仪表板/签到/抽卡/待办）。蒙版引导预览期间（`useGuidePreviewActive()` 为真）显示示例账户与全部导航项，并跳过「当前页面不被账户游戏支持」的重定向。
**导出**：`Sidebar`（唯一导出，命名导出，无 default）
**主要依赖**：`react-router-dom`（`Link`/`useLocation`/`useNavigate`）、`react-dom` 的 `createPortal`、`react-i18next` 的 `useTranslation`、`clsx`、`@/components/ui/glass`（`GlassKbd`、`GlassSkeleton`）、`@/components/icons`（14 个图标）、`@/components/theme-switch`、`@/components/language-switch`、`@/components/ui/account-avatar`、`@/components/ui/app-icon`（`ChevronDownIcon`/`ChevronLeftIcon`/`ChevronRightIcon`/`SwitchIcon`）、`./account-switch-modal`、`@/components/cards/card-context-menu`、`@/components/tab-editor-modal`、`@/components/ui/confirm-dialog`、`@/utils/accountService`、`@/utils/configService`、`@/utils/tabService`、`@/utils/tabIcons`、`@/utils/tabSnapshotService`（`runDashboardLeaveHandler` / `deleteTabSnapshotFile`）、`@/hooks/useFlipList`、`@/utils/imageCacheManager`、`@/utils/logger`、`@/config/site`、**`@/config/gameSupport`（`isNavVisible`/`NAV_ROUTES`/`pageSupportsGame`）**、`@/types`（`resolveServerLabel`）、`@/types/dashboard`（`DashboardTab`）、`@/stores/guidePreview`（`useGuidePreviewActive`）

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `SearchResult` | dashboard-sidebar.tsx:65 | 接口：`id`、`title`、`description?`、`path`、`category`、`elementId?`（页面内锚点）、`titleEn/titleZh/descriptionEn/descriptionZh/categoryEn/categoryZh?`（跨语言检索字段）、`matchedLang?("current"/"en"/"zh")`、`matchedText?` |
| `SidebarProps` | dashboard-sidebar.tsx:84 | props：`onNavigate?: () => void`（移动端点击导航后关闭抽屉的回调）、`collapsed?: boolean`（桌面端折叠为仅图标窄轨，默认 `false`）、`onToggleCollapsed?: () => void`（切换折叠状态；提供时页脚渲染折叠/展开按钮） |
| `NavKey` | dashboard-sidebar.tsx:95 | 联合类型：`"dashboard" \| "characters" \| "medals" \| "attendance" \| "gacha" \| "todo" \| "domain" \| "spaceship" \| "recruitment" \| "building" \| "gamedata"` |
| `NAV_KEYS` | dashboard-sidebar.tsx:97 | 默认导航顺序数组（11 项，含 `/domain` 区域信息与 `/spaceship` 帝江号页，以及 `/recruitment` 公开招募、`/building` 基地数据、`/game-data` 游戏数据——三者仅明日方舟账户可见），作为 `navOrder` 初值 |
| `GripHandle` | dashboard-sidebar.tsx:106 | 六点拖拽手柄按钮（内联 SVG）。props：`onPointerDown`（必需）、`onDragEnd?`、`isDragging?`；`pointerUp`/`click` 均 `preventDefault+stopPropagation`，hover 时才显示。**窄屏隐藏（`hidden lg:block`）** —— 拖拽换位依赖 `onMouseEnter` 越过另一项触发交换，触屏上 mouseenter 不触发，手柄显示出来也换不了位 |
| `Sidebar` | dashboard-sidebar.tsx:193 附近 | 主组件，全文件约 2550 行，见下方内部结构 |
| `handleNavClick` | dashboard-sidebar.tsx:291 | 导航点击守卫：`preventDefault` → await `runDashboardLeaveHandler()`（当前若停在仪表盘标签页则先截图）→ `navigate(href)` → `onNavigate?.()`。用于除「仪表盘父节点」「子标签」外的全部导航项与底部入口 |
| `useFlipList(navListRef, navOrder)` | dashboard-sidebar.tsx:302 | 主导航列表换位 FLIP 动画（260ms） |
| `currentNavKey` | dashboard-sidebar.tsx:359 | 由 `location.pathname` 反查的导航键（`NAV_ROUTES` 反查，`useMemo` 缓存） |
| `locationBlocked` | dashboard-sidebar.tsx:394-396 | 当前页面是否不被当前账户的游戏支持；`guidePreviewActive` 为真时恒为 `false`，且重定向 effect（397-407）在预览期间直接 return |
| `currentGame` | dashboard-sidebar.tsx:1127 | `guidePreviewActive ? undefined : selectedAccount?.game`；预览期间不过滤导航（全部页面可见），关闭预览后恢复按真实账户过滤 |
| `visibleNavOrder` | dashboard-sidebar.tsx:1128-1131 | **实际渲染的导航顺序**：`navOrder.filter(key => isNavVisible(key, currentGame))`。明日方舟账户下只剩 仪表盘/签到/抽卡/待办；预览期间为全部导航项 |
| `useFlipList(tabsListRef, tabIds)` | dashboard-sidebar.tsx:303 | 仪表板标签列表换位 FLIP 动画（220ms） |

**内部结构**（行号为当前工作区快照，改动后以源码为准）：

- **1-63 行**：import 区（依赖清单见上）。全文件无任何 Tauri `invoke`/`listen`，后端交互全部经由 `accountService`/`configService`/`tabService`/`tabSnapshotService` 封装。
- **65-104 行**：类型与常量（`SearchResult`、`SidebarProps`、`NavKey`、`NAV_KEYS`）。
- **106-143 行**：`GripHandle` 子组件。
- **145-203 行**：状态/引用声明。搜索态 `searchQuery`/`showResults`/`selectedIndex`/`searchMenuPos` 与 refs；账户态 `selectedAccount`/`isLoadingAccount`/`isSwitchModalOpen`/`accountUnavailable`/`isManualRefreshing`/`expectedAccountCount`；`developerMode`、`sidebarTabs`/`sidebarActiveTab`、`isDashboardCollapsed`、`contextMenu`、`isTabEditorOpen`/`editingTabForSidebar`；拖拽态 `navOrder`/`draggingNav`/`draggingTab` 及对应 ref；FLIP 容器 ref `navListRef`/`tabsListRef`（202-203）。
- **205-211 行**：把 `navOrder`、`sidebarTabs` 同步进 ref（供拖拽结束时读取最新值）。
- **213-225 行**：读取配置 `sidebar_nav_order`，过滤非法键并补齐缺失键后写入 `navOrder`。
- **228-282 行**：拖拽核心函数——`swapNav`(228)、`swapTab`(239)、`endNavDrag`(250，`setConfig("sidebar_nav_order", ...)` 持久化)、`endTabDrag`(257，`saveTabs(...)` 持久化)、`startNavDrag`(264)/`startTabDrag`(276)（标记目标 + 临时 `window pointerup` 结束拖拽）。**换位交换时列表位置移动由 FLIP 动画呈现，不再是瞬间跳位。**
- **291-300 行**：`handleNavClick` 导航守卫——`preventDefault()` → await `runDashboardLeaveHandler()`（DashboardPage 注册的「离开仪表盘先截图」钩子；不在仪表盘视图时为空操作）→ `navigate(href)` → `onNavigate?.()`。必须 preventDefault：Link 的默认导航不受 await 阻塞，否则 PrintWindow 会截到已切换的新页面。
- **302-307 行**：`useFlipList(navListRef, navOrder, {260ms})` 与 `useFlipList(tabsListRef, tabIds, {220ms})`——主导航与标签列表的换位 FLIP 动画（见 `@/hooks/useFlipList`）。
- **309-325 行**：加载标签页（`getAllTabs` + `getActiveTabId`），并监听 `tabsChanged`、`accountChanged` 两个 window 事件重载。
- **328-336 行**：监听 `themeChange` → `themeChangeKey++`，用于渲染起点强制重挂 `<aside>`。
- **340-366 行**：读取配置 `developer_mode`、`sidebar_collapsed` 初始化状态；监听 `developerModeChange`（CustomEvent，`detail.enabled`）。
- **369-460 行**：选中账户加载与同步——`Promise.all([getSelectedAccount(), getAccounts()])` 并按 id 匹配；订阅 `accountAvailability` 状态并在账户数据不可用时置 `accountUnavailable`（侧边栏显示「账号不可用 / 重新登录」并跳转 `/account`）；监听 `accountChanged`（重读配置 `refresh_on_account_switch`）、`manualRefresh`（`detail.count` 上限 5，置骨架屏 300ms 后复位）。409-432 行的 effect 依赖 `guidePreviewActive`：预览开启时加载示例账户，关闭后重新加载真实账户。
- **463-810 行**：`getAllSearchableContent`（`useMemo`，依赖 `t`/`i18n.language`）——硬编码的可检索条目表（导航项、仪表板块、设置块、开发者项），每条含中英双语 title/description/category 与可选 `elementId`。
- **813-1017 行**：`searchResults` 匹配（当前语言 → 备选语言，标注 `matchedLang`/`matchedText`）、`Cmd/Ctrl+K` 聚焦、点击外部/滚动关闭、键盘导航、选中项 `scrollIntoView`、`handleSelectResult`、`highlightMatch`。
- **1019-1043 行**：`bottomItems`（`useMemo`）——账户项固定；`developerMode` 为真时插入开发者项；最后追加设置项。
- **1045-1049 行**：派生 `tabsHidden = isDashboardCollapsed || collapsed`；渲染起点 `<aside key={themeChangeKey}>`。
- **1052-1113 行**：账户卡片区三态：骨架屏 / 已选账户（头像、昵称、`Lv.`、`resolveServerLabel` 服务器、森空岛 userId、hover 切换按钮）/ 未选择占位。
- **1115-1330 行**：搜索区，**被 `{false && ...}` 硬关闭**（输入框、清除按钮、⌘K 提示、`createPortal` 下拉、分组渲染、快捷键页脚）——死代码保留。
- **1455-2085 行**：主导航 `<nav>`，外层 `<div ref={navListRef}>`（1463），按 `navOrder.map` + `switch` 渲染；**每个导航项根 `<div>` 带 `data-flip-id="<key>"`**，hover 越过另一项时 `swapNav` 交换、FLIP 补间：
  - `dashboard`（1466-1660）：父节点 `<Link to="/">` 的 `onClick`(1491)：`preventDefault` → `setActiveTabId(null)` → `setSidebarActiveTab(null)` → `navigate("/")` → 派发 `dashboardOpenSelector` → `onNavigate?.()`——**点击父节点进入主界面（标签页总览），不再跳进任何仪表盘**；父节点高亮 = `pathname === "/" && !sidebarActiveTab`（1484，HomeIcon 判断同步修复）。折叠按钮（`setConfig("sidebar_collapsed", next)`）+ `GripHandle`；子级标签列表 `<div ref={tabsListRef}>`（1588）内每项带 `data-flip-id={tab.id}`（1603）、hover 拖拽交换、点击 `setActiveTabId` 后派发 `accountChanged`（页面侧经 leave handler 先给旧标签页截图）、激活态左侧竖条；空态提示。
  - `characters`/`medals`/`attendance`/`gacha`/`todo`/`domain`/`spaceship`（1677-2085）：结构相同，`onClick={(e) => void handleNavClick(e, "/xxx")}`。
- **2090-2135 行**：`CardContextMenu`（标签页右键）——`edit` 打开编辑器；`delete` 确认后 `removeTab` + `deleteTabSnapshotFile`（清理快照文件，2127）+ 派发 `tabsChanged`。
- **2138-2158 行**：`TabEditorModal`——`onSave` 按是否在编辑调用 `updateTab` 或 `addTab(name, icon, tags, defaultRoleId)`，随后刷新并派发 `tabsChanged`。
- **页脚**（约 2599-2800 行）：**展开态**两行——第一行 `bottomItems`（账户 / 开发者 / 插件 / 设置）收成与 GitHub 外链、`ThemeSwitch` 并列的小圆钮（`p-2 rounded-full`，16px 图标，`title`/`aria-label` 为条目名，激活项 `text-foreground`，设置项保留 `data-guide="settings-entry"`，`gap-0.5` + `flex-wrap` 兼容开发者模式多出的一项）；第二行 `KoFiButton`（Ko-fi 赞助徽标，链接 `https://ko-fi.com/mon3tr111`）+ 右侧折叠按钮。**折叠态**只留两个居中纵排按钮：`⋯`（`MorphIcon(Ellipsis)`，悬停/聚焦/点击打开右侧 flyout）与展开按钮；flyout 通过 `createPortal` 挂到 `body`（侧栏外层 `overflow-hidden` 会裁切），`fixed` 定位在折叠轨道右侧 8px、底边对齐 `⋯` 按钮，内容为完整底部导航列表（图标 + 文字）+ 分隔线 + GitHub / `ThemeSwitch` + `KoFiButton`；移出触发按钮/ flyout 有 160ms 延时关闭，`Esc` 或点击外部关闭，侧栏展开时自动关闭。原 `LanguageSwitch` 已从页脚移除（语言切换保留在设置页「通用」卡与首次启动 OOBE）。
- **2225 行附近**：`AccountSwitchModal`。
- **折叠（`collapsed`）**：账户卡片收缩为居中小头像（`AccountAvatar size` `md`→`sm`、外层 `px-3`→`px-[7px]`、卡片 `p-2`→`p-[5px]`、始终 `w-full`，过渡连续不跳变），文字/切换按钮 `max-w-0 + opacity-0` 隐藏；主导航与页脚项 `justify-center` 仅图标；`GripHandle` 与仪表板标签列表隐藏；页脚折叠为「`⋯` + 展开」两个居中按钮（`⋯` 的 flyout 承载全部隐藏内容）。所有过渡统一 `duration-300 ease-out`。
- **移动端适配**：
  - 导航项点击区加高到 44px（`py-3 min-h-[44px]`，原 `py-2.5`）—— 手指接触面比鼠标指针大得多，44×44 是 Apple HIG 与 WCAG 2.5.8 的可点区域下限。
  - **「切换账户」按钮在触屏上常驻**（`hover-reveal`）：Tailwind v4 的 `hover:` 变体被包在 `@media (hover: hover)` 里，触屏上 `group-hover:opacity-100` 不生效，这个按钮在手机上会永远点不到。
  - **拖拽手柄在窄屏隐藏**（`hidden lg:block`）：换位靠 `onMouseEnter` 越过另一项触发，触屏上 mouseenter 不触发。
  - 抽屉宽度由调用方（`layouts/dashboard.tsx`）改为 `w-[min(20rem,85vw)]`。

**备注**：
- **invoke 命令**：本文件 0 个直接 `invoke`；后端能力经 `getAccounts`/`getSelectedAccount`/`getConfig`/`setConfig`/`getAllTabs`/`addTab`/`updateTab`/`removeTab`/`saveTabs`/`getActiveTabId`/`setActiveTabId`/`runDashboardLeaveHandler`（间接触发 `save_tab_snapshot`）/`deleteTabSnapshotFile`（`delete_tab_snapshot`）间接调用。
- **listen/事件**（全部为 DOM 事件，非 Tauri `listen`）：
  - 监听：`window "tabsChanged"`(319)、`window "accountChanged"`(320, ~410)、`window "themeChange"`(332)、`window "developerModeChange"`(362)、`window "manualRefresh"`(~430)、`window "pointerup"`(272, 284)、`document "keydown"`/`"mousedown"`、`window "scroll"` capture（搜索区）。
  - 派发：`window.dispatchEvent(accountChanged)`（子标签点击）、`window.dispatchEvent(tabsChanged)`（删除/保存标签页）、`window.dispatchEvent(dashboardOpenSelector)`（父节点点击，1497）。
- **配置键（configService）**：读 `sidebar_nav_order`(~215)、`developer_mode`(~341)、`sidebar_collapsed`(~350)、`refresh_on_account_switch`(~415)；写 `sidebar_nav_order`(252)、`sidebar_collapsed`（折叠按钮）。（整条侧边栏的折叠状态 `sidebar_rail_collapsed` 由外层布局 `layouts/dashboard.tsx` 读写，本文件不涉及。）
- **`data-guide` 锚点**：`<aside data-guide="sidebar">`（约 :1135）、账户卡片外层 `data-guide="account-entry"`、底部导航 `item.href === "/settings"` 时 `data-guide="settings-entry"`，供主界面蒙版引导 `AppGuide` 定位高亮。
- **蒙版引导预览**：`guidePreviewActive` 为真时，`locationBlocked` 恒为 `false`、重定向跳过、`currentGame` 为 `undefined`（导航不过滤）；账户数据经 `accountService` 返回示例账户，关闭引导后 effect 重载真实账户。
- **Props 清单**：`Sidebar` 的 `onNavigate?`（默认 `{}`）、`collapsed`（默认 `false`）、`onToggleCollapsed?`。
- **异常/注意点**：① 搜索 UI 被 `{false && ...}` 永久隐藏，但其状态、4 个键盘/鼠标 effect 与约 500 行 JSX 仍保留在文件中（属死代码）。② `handleManualRefresh` 中 `void expectedAccountCount` 为规避 lint 的占位。③ `highlightMatch` 用带 `g` 标志的正则做 `.test()`，`lastIndex` 有状态残留风险。④ ~~`location.pathname === ""` 永不命中~~ 已修复：与父节点高亮统一为 `pathname === "/" && !sidebarActiveTab`。⑤ `startNavDrag`/`startTabDrag` 注册的 `pointerup` 监听只在触发后移除，拖拽中途卸载组件会短暂泄漏。⑥ FLIP 动画与 `grid-template-rows` 展开折叠并存：换位只改顺序（高度不变），折叠展开只改容器（keys 不变），互不干扰；`prefers-reduced-motion` 下 FLIP 自动跳过。

## `src/components/mobile-bottom-nav.tsx`
**职责**：**移动端底部导航条 —— 悬浮胶囊**形态。底部常驻五个一级入口，顺序为 **森空岛 Feed → 仪表盘 → 抽卡 → 签到 → 我的**。森空岛 Feed 是 `launcherMode = "skland"` 独立前台（不占路由），其余四项走 `data` 前台路由；最右一格「我的」仍是 `button:last-of-type`（跳 `/account`，窄屏显示 `MePage`）。待办等其他工具入口收进 `MePage` 矩阵与顶栏下拉箭头的「更多工具」顶部抽屉。
**导出**：`MobileBottomNav`（命名导出）、`MobileAccountIcon`（命名导出，`AccountIcon` 的再导出，供抽屉头部使用）。
**主要依赖**：`react`（`useMemo`/`useSyncExternalStore`）、`react-router-dom`（`useLocation`/`useNavigate`）、`react-i18next` 的 `useTranslation`、`@/components/icons`（`HomeIcon`/`CalendarIcon`/`GachaIcon`/`AccountIcon`）、`@/components/ui/app-icon`（`GlobeIcon`）、`@/stores/launcherMode`（`getLauncherMode`/`setLauncherMode`/`subscribeLauncherMode`/`LauncherViewMode`）、**`@/config/gameSupport`（`isNavVisible`）**。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `MobileBottomNavProps` | mobile-bottom-nav.tsx:41 | props：`game?: GameId \| string \| null`（当前**账户**的游戏，决定哪些入口可见）。~~`onOpenDrawer`~~ 已移除 |
| `NavEntry`（接口） | mobile-bottom-nav.tsx:46 | `{ key, mode: LauncherViewMode, path: string \| null, labelKey, Icon }` |
| `PRIMARY_NAV` | mobile-bottom-nav.tsx:63 | 底部常驻五个入口：**森空岛 Feed**（`mode:"skland"`，`path:null`，`key:"skland_feed"`）、**仪表盘**（`/`，`mobile_nav.dashboard`）、**抽卡**（`/gacha`）、**签到**（`/attendance`）、**我的**（`/account`）。短标签走 `mobile_nav.*`（森空岛/仪表盘/抽卡/签到/我的），中文「森空岛」3 字可放进等分格 |
| `MobileBottomNav` | mobile-bottom-nav.tsx:89 | 主组件 |

**形态（对齐 Apple 的悬浮导航条）**：
- **不贴边**：底部留 8px + 安全区（`.mobile-bottom-nav` 的 `padding-bottom`）。`nav` 本身是 `pointer-events: none` 的全宽层，只有胶囊吃指针事件（左右留白由内部胶囊自身宽度/布局约束）。
- **胶囊本体**：`mx-auto` + `rounded-full` + `border border-separator/70` + `p-1.5` + `shadow-lg` + `lg-control`。
- **竖排**：图标在上、文字在下（`GlassPillItem` 的 `className="flex-col gap-0.5"`）；选中态**由滑块指示器承担**（`GlassPillIndicator`），按钮本身只改文字色。

**内部结构**：
- 按当前游戏过滤入口：`PRIMARY_NAV.filter(entry => isNavVisible(entry.key, game))`（`skland_feed` 与 `me` 未登记在 `PAGE_GAME_SUPPORT`，任何账户下都常驻）。
- 模式订阅：`useSyncExternalStore(subscribeLauncherMode, getLauncherMode, getLauncherMode)` 读取当前前台。
- `isActive(entry)`：`entry.mode === "skland"` 时看 `viewMode === "skland"`；否则要求 `viewMode === "data"` 且按 `entry.path` 匹配（`"/"` 精确匹配，其余 `startsWith`）。
- `activeIndex = entries.findIndex(isActive)`：**找不到（`-1`，如 `/todo` `/settings` `/characters` 等次级页）时不渲染 `GlassPillIndicator`**，避免误高亮第一格。
- 点击 `handleSelect(entry)`：森空岛项在模式非 `skland` 时调 `setLauncherMode("skland")`；其余项在模式非 `data` 时**先 `setLauncherMode("data")` 再 `navigate(entry.path)`** —— 只调 `navigate` 不改模式会仍停在 SKLAND 分支导致切页无效。
- 渲染：`<nav class="mobile-bottom-nav hidden narrow:block">` → 胶囊容器 → （可选）`GlassPillIndicator` + 每个入口一个 `GlassPillItem`（`flex-1 min-w-0` 等分）。

**高度与内边距必须一起定（62px，实测确认）**：
- 胶囊 `h-[62px]` + `p-1.5`（6px）+ 1px 边框；52px / 58px 曾出现指示器环线贴图标或文字的问题，62px 实测环线上下各留约 4dp。
- **下游联动**：`DashboardFAB` 与 `BackToTopFab` 靠胶囊高度让位；森空岛 Feed 子视图在 `media-feed.tsx` 用 `narrow:pb-[calc(4.75rem_+_var(--safe-area-bottom))]`（76px + 安全区）给胶囊让位，首页滚动区末尾另有 spacer。

**备注**：
- **`data-guide` 锚点**：根 `<nav data-guide="mobile-nav">`（:126），供窄屏主界面蒙版引导 `AppGuide` 定位；「我的」仍是最后一格（`button:last-of-type` 选择器仍有效）。
- **游戏过滤的两套「游戏」不要混淆**：`game` prop 传的是当前选中账户的游戏，与 `stores/launcherGame` 不是一回事。
- **invoke 命令**：本文件 0 个直接 `invoke`；账户数据由布局层取好后传入。
- **使用点**：`src/layouts/dashboard.tsx` 的 **SKLAND MODE 与 DATA MODE 两个分支都渲染**（`hidden narrow:block`）。**显隐走 `narrow:` 变体而不是 `lg:`**：窄屏模式只看操作系统（仅 Android）。

## `src/components/me-page.tsx`
**职责**：**Android / 窄屏专属的「我的」页面**（个人中心形态）。底部导航最右一格「Me」进入的就是它（路由仍是 `/account`）。结构自上而下：**下拉刷新指示器** → 头部（`SwipeCarousel` 头像轮播，左右滑动切号；单账户时退化为静态头像）+ 昵称 + 用户 ID + 等级/服务器/同步状态 + 右上角设置 + **登录过期时的「重新登录」按钮** → **页面入口矩阵**（4 列网格，按账户游戏过滤）→ 账户维护列表（添加账户 / 设置）→ 版本号。重登录成功通过全局消息队列（`addMessage`，`tag:"account"`）通知，不在页面内挂横幅。
**导出**：`MePage`（命名导出）。
**主要依赖**：`react-router-dom`（`useNavigate`/`useLocation`）、`react-i18next`、`@/components/icons`、`@/components/ui/app-icon`（`ChevronRightIcon`/`RefreshIcon`）、`@/components/ui/glass`（`GlassButton`）、`@/utils/accountService`（`getAccounts`/`getSklandAccounts`/`getSklandUserInfo`/`getSelectedAccount`/`setSelectedAccount` 及类型 `Account`/`SklandAccount`）、`@/utils/accountAvailability`、`@/config/gameSupport`（`isNavVisible`）、`@/components/ui/account-avatar`、`@/components/ui/game-badge`、`@/components/ui/swipe-carousel`、`@/hooks/usePullToRefresh`、`@/types`（`resolveServerLabel`）、`@/utils/appInfoService`（`getAppVersion`）、`@/utils/tabSnapshotService`（`runDashboardLeaveHandler`）、`@/components/ui/status-badge`（`SYNC_STATUS_META`）、`@/components/add-account-modal`（`AddAccountModal`、类型 `ReloginTarget`）、`@/components/account-manager-drawer`、`@/components/account-switch-modal`、`@/utils/messageStore`（`addMessage`）。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `ME_GRID` | me-page.tsx:73 | 入口矩阵表：仪表板/签到/抽卡/待办/干员/蚀刻章/地区/帝江号/公开招募/基地/游戏数据，每项 `{ key, path, labelKey, Icon }`。**不含 `me`**（本页自身） |
| `MePage` | me-page.tsx:92 | 主组件：拉当前选中账户、监听 `accountChanged`/`manualRefresh`、按 `isNavVisible` 过滤矩阵、管理添加/重登录/切号/管理弹窗与设置导航 |
| `loadAccounts` | me-page.tsx:111 | 并发拉「当前选中 ID + 账户列表 + 森空岛父账户列表（昵称/手机号用于重登录标题与预填）」，失败时清空（空态） |
| `switchTo` | me-page.tsx:169 | 轮播换号：先乐观设置 `currentId`，`setSelectedAccount` 失败则回滚并广播 `accountChanged` |
| `usePullToRefresh` | me-page.tsx:156 | 下拉刷新（移动端主刷新方式，不设刷新按钮） |
| `isAuthExpired` | me-page.tsx:205 | 登录过期判定：`account.userId` 存在且 `syncStatus === "HYTOKEN_EXPIRED"`（与卡片 `EXPIRED` 徽标同源） |
| `handleOpenRelogin` | me-page.tsx:210 | 打开重登录：从 `sklandAccounts` 取同 `userId` 父账户的昵称/手机号，设 `reloginTarget` 并关闭添加弹窗 |
| `handleCloseAccountModal` | me-page.tsx:222 | 关闭添加/重登录共用的 `AddAccountModal`，清 `reloginTarget` 并重载账户 |
| `handleAccountModalAdded` | me-page.tsx:229 | 弹窗完成回调：若为重登录则先 `getSklandUserInfo(userId)` 刷新森空岛父账户资料缓存（昵称/头像/等级）再 `loadAccounts()`，派发 `manualRefresh`，并用 `addMessage({ type:"info", title: settings.account.relogin, body: settings.account.relogin_success, tag:"account" })` 写入消息队列 |

**关键行为**：
- **登录过期时卡片内直接重登录**：头像卡片底部（状态行/滑动提示下方）渲染 `GlassButton`「重新登录」，点击后以当前卡片的森空岛 `userId` 作为 `reloginTarget` 打开同一个 `AddAccountModal`（`isOpen={isAddOpen || reloginTarget !== null}`，见 me-page.tsx:511）。重登录成功由 `handleAccountModalAdded` 派发 `manualRefresh` 并写入消息队列（与桌面账户页 `finishRelogin` 同款 `addMessage`）；身份不符时由弹窗内拦截并提示「账户不匹配」，不覆盖原账户。
- **添加与重登录共用一个弹窗实例**：打开重登录前先 `setIsAddOpen(false)`，避免两种模式同时为真；关闭统一走 `handleCloseAccountModal`。
- **为什么单独一个组件**：`pages/account.tsx` 有 4800+ 行，承担森空岛父账户、角色绑定、扫码登录、设备认证、U8 授权等桌面工作流；在同一组件里按断点切结构，会让每条流程都多一套「窄屏怎么办」分支。这里只读账户数据，把「我的」做成一般应用的样子。
- **添加账户走自己的弹窗**：「添加账户」直接弹 [`add-account-modal.tsx`](#srccomponentsadd-account-modaltsx)（走完整登录 → 确认 → 选角色链路），**不再** `navigate("/account?desktop=1")` 转交桌面页。
- **账户管理走自己的抽屉**：「账户管理」弹 [`account-manager-drawer.tsx`](#srccomponentsaccount-manager-drawertsx)，补齐窄屏缺失的绑定/解绑、授权/取消授权、删除账户。
- **必须在 `AccountPage` 的 hooks 之后分流**：分流 return 放在全部 hooks 之后、主 return 之前（见 `pages/account.tsx` 的 `if (showMePage)`），否则宽窄屏切换会改变 hooks 数量，React 直接报错。
- **下拉刷新代替刷新按钮**：`common.refreshing` / `common.release_to_refresh` / `common.pull_to_refresh` 三个 key **在 locale 里不存在**，靠 `defaultValue` 兜底中文；补 key 时注意别让兜底失效。
- **页脚版本号附带版本代号**：`EndProtocol v{appVersion} · {APP_CODENAME}`（代号来自 `package.json` 的 `codename`，与设置页关于卡一致）。
- **invoke 命令**：本文件 0 个直接 `invoke`；经 `getAccounts`/`getSelectedAccount`/`setSelectedAccount` 间接调用。
- **配置键**：无直接读写。


## `src/components/account-manager-drawer.tsx`
**职责**：**窄屏「账户管理」抽屉** —— 补齐 Android 端缺失的账户写操作，与桌面 `pages/account.tsx` 的账户管理能力对齐：绑定/解绑游戏角色、授权/取消授权抽卡数据、删除森空岛账户。
**导出**：`AccountManagerDrawer`（命名导出）。props：`isOpen`、`onClose`、`onChanged`。
**主要依赖**：`@/components/custom-modal`、`@/components/ui/glass`（`GlassButton`/`GlassSpinner`）、`@/components/ui/account-avatar`、`@/components/ui/game-badge`、`@/components/ui/app-icon`（`ChevronRightIcon`）、`@/utils/accountService`（`getSklandAccounts`/`getAccounts`/`getSklandAccountRoles`/`saveSelectedRoles`/`authorizeRoleU8Token`/`revokeRoleU8Token`/`deleteSklandAccount`）。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `AccountManagerDrawer` | account-manager-drawer.tsx:47 | 主组件：森空岛账户列表 → 展开看角色 → 每角色两个开关（绑定 / 抽卡授权）+ 删账户 |
| `SklandRoleSet` | account-manager-drawer.tsx:39 | 展开后才拉的角色集：`roles` + `cred` + `token` |
| `toggleExpand` | account-manager-drawer.tsx:172 | 展开账户时按需 `get_skland_account_roles`（走两次网络，十几秒正常） |
| `toggleBind` | account-manager-drawer.tsx:201 | 绑/解绑：算出新的角色集再 `save_selected_roles` |
| `toggleU8` | account-manager-drawer.tsx:232 | 授权/取消：`authorize_role_u8token` / `revoke_role_u8token`，成功后**就地**改该行开关（不重拉整份列表） |
| `confirmDelete` | account-manager-drawer.tsx:289 | 账户级删除 `delete_skland_account`，带独立二次确认弹窗 |

**关键行为**：
- **为什么需要它**：窄屏「Me」指向 `/account`，但那里渲染的是简化的 `me-page.tsx`（只读账户）。桌面页的写操作在窄屏**没有任何入口** —— 用户看得见账户却改不了。这个抽屉补的就是这部分。
- **父子两级权限**：删除是**账户级**（父账户 + 全部角色 + 凭据一起删，不可逆，必须二次确认）；绑定/授权是**角色级**。
- **授权是幂等的开关写入**：后端每次现换令牌校验、令牌不落盘，所以反复点安全。
- **角色按需拉取并缓存**：`get_skland_accounts` 只给角色**数量**，详情要 `get_skland_account_roles`；展开哪个才拉哪个，重复展开不再请求。
- **invoke 命令**：`get_skland_accounts`、`get_accounts`、`get_skland_account_roles`、`save_selected_roles`、`authorize_role_u8token`、`revoke_role_u8token`、`delete_skland_account`。
- **配置键**：无直接读写（全部经 `accountService`）。


## `src/components/ui/swipe-carousel.tsx`
**职责**：头像轮播 —— **连续位置模型**：拖动时按「离中心多远」给每个头像独立插值缩放/饱和度/透明度（左淡出、当前缩小灰化、右变大恢复、外圈淡入），松手停在最近整格、首尾相连。
**导出**：`SwipeCarousel`（泛型组件）+ `SwipeCarouselProps`。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `SwipeCarousel` | swipe-carousel.tsx:60 | 主组件：唯一驱动真值是连续位置 `pos`（单位＝第几个账户，可为小数） |
| `ITEM_SIZE` / `SLOT_GAP` | swipe-carousel.tsx:40 | 居中头像 80px、相邻中心距 0.92×80 |
| `WINDOW` | swipe-carousel.tsx:45 | 渲染窗口 1.55：`|d|` 超过它即完全透明、不渲染 |
| `SETTLE_MS` / `FLING_VX` | swipe-carousel.tsx:47 | 停靠动画 300ms；甩动速度阈值 0.35 px/ms |
| `finish` | swipe-carousel.tsx:190 | 松手结算：`pos` 动画到最近整数，**同一次提交**内通知 `onIndexChange` |

**关键行为**：
- **连续插值取代刚性平移**：旧实现只有一个 `dragX` 让三张牌同步横移、松手靠 `index` 切换，看起来是「先回弹再换像」。现在每个头像按自己的 `d` 算形态：`d=0` 满尺寸满色；`d=±1` 缩到 0.62、`saturate(0.25)`、`opacity 0.45`；`|d|→WINDOW` 淡到 0。
- **虚拟槽位**：只渲染 `|k - pos| <= WINDOW` 的整数槽，`key` 用虚拟槽号 `k`（不是账户下标）—— 循环时同一账户会同时出现在两侧（count=2 时尤其明显），用 `k` 才能各自独立动画。
- **窗口上下界必须由 `pos` 直接算**：写死 `floor(pos)±2` 会在 `pos=2.4` 时把 `d=1.6` 的外圈裁掉，表现为「拖到一半时该淡入的那张永远不出现」。
- **轴向判定为纵向时不要 `setIsDragging(false)`**：那会让 `finish` 因 `isDragging` 已假而提前返回，指针捕获永不释放 —— 症状是「第一次滑动正常，之后每次按下都没反应」，与滚动/下拉刷新冲突时也不是这个解法（纵向只需 `return` 让事件冒泡）。
- **松手要显式 `releasePointerCapture`**：松手点可能已在元素外。
- **核心定位写内联样式**：`position/left/top/transform` 不走 Tailwind 工具类 —— 曾经用 `left-1/2` 等类，在没加载 CSS 的 harness 里头像直接跑到视口外（x=-132）。
- **回归必须用 touch 事件驱动**：CDP 的 `Input.dispatchMouseEvent` 在指针捕获下会派发 `pointercancel`，把拖动当场取消，用鼠标事件写回归会一直误报「第二次拖动没反应」。



## `src/components/add-account-modal.tsx`
**职责**：**窄屏「添加账户 / 重新登录」弹窗**，把「森空岛登录 → 确认父账户 → 挑游戏角色 → 落盘」这条完整链路封装在一个自持状态的组件里，供 `me-page.tsx` 直接弹出。传入 `reloginTarget` 时进入**重登录模式**：三种登录方式都带 `expectedUserId` 由后端在写凭据前校验身份，一致才覆盖原 `userId` 的凭证（保留已绑定角色，跳过选角色/授权），不一致整单丢弃并显示「账户不匹配」。
**导出**：`AddAccountModal`（default 导出）、类型 `ReloginTarget`（`{ userId; nickname?; phone? }`）。props：`isOpen`、`onClose`、`onAdded`、`reloginTarget?: ReloginTarget | null`。
**主要依赖**：`@/components/custom-modal`（`CustomModal`/`Header`/`Body`/`Footer`）、`@/components/ui/glass`（`GlassButton`/`GlassInput`/`GlassSpinner`）、`@/utils/accountService`（`addAccount`/`addAccountByCode`/`addAccountByScan`/`genScanLogin`/`scanStatus`/`sendVerificationCode`/`saveSklandAccount`/`getSklandAccountRoles`/`saveSelectedRoles`/`getSklandUserInfoByCred`/`getAccounts`/`getSelectedAccount`/`setSelectedAccount`/`refreshAccountData`/`resetApiHealth`）、`@/utils/accountAvailability`（`clearAccountUnavailable`/`parseAccountMismatch`）、`@/utils/imageLoader`（`Img`）、`@/components/ui/account-avatar`、`@/components/ui/game-badge`、`@/utils/logger`。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `Method` | add-account-modal.tsx:69 | 登录方式：`password` / `sms` / `qrcode` |
| `Stage` | add-account-modal.tsx:72 | 阶段机：`method` → `credentials` → `confirm` → `roles` → `auth` |
| `ReloginTarget` | add-account-modal.tsx:82 | 重登录目标：`userId`（目标森空岛父账户）、`nickname?`（标题展示）、`phone?`（自动回填） |
| `AddAccountModal` | add-account-modal.tsx:91 | 主组件；`reset(initialPhone)` 清空全部状态与 `mismatchActualId`，`useEffect` 在 `isOpen`/`reloginTarget` 变化时重置并按重登录目标预填手机号 |
| `loadProfile` | add-account-modal.tsx:201 | 用刚登录的 cred/token 拉森空岛资料（`get_skland_user_info_by_cred`），失败置 `profileFailed` 但**不阻断**流程 |
| `stopScanPolling` | add-account-modal.tsx:214 | 停止扫码轮询定时器（不匹配复位与凭据页返回共用） |
| `handleReloginMismatch` | add-account-modal.tsx:225 | **身份不符处理**：清空 cred/token/userId/密码/验证码/二维码、停轮询、回 `method` 阶段并置 `mismatchActualId`（触发顶部红色「账户不匹配」提示）；绝不调用 `saveSklandAccount` |
| `finishRelogin` | add-account-modal.tsx:253 | **重登录完成**：前端再校验 `nextUserId === reloginTarget.userId`（不符仍走 mismatch），一致则 `saveSklandAccount` → `clearAccountUnavailable` → `resetApiHealth` → `refreshAccountData` → 派发 `accountChanged` → `onAdded` |
| `handleLoginResult` | add-account-modal.tsx:303 | 登录结果分派。重登录模式：`parseAccountMismatch(errorMessage)` 命中或 `result.userId` 不一致 → mismatch；一致且有 cred/token/userId → `finishRelogin`。添加模式（原逻辑）：有 `account` → 完成；有 `availableRoles` → 角色页；只有 cred/token → 确认页 + 拉资料 |
| `startQr` | add-account-modal.tsx:364 | 扫码：生成二维码 + 2s 轮询；`status` 兼顾 1/101（已扫码）与 2/0（已确认 + `scanCode`）；重登录模式把 `reloginTarget.userId` 作为 `expectedUserId` 传给 `addAccountByScan` |
| `handleSendCode` | add-account-modal.tsx:403 | 发送短信验证码（倒计时） |
| `handleSubmit` | add-account-modal.tsx:416 | 密码 / 验证码登录入口；重登录模式附带 `expectedUserId = reloginTarget.userId` |
| `handleConfirmSkland` | add-account-modal.tsx:446 | **确认父账户**（仅添加模式）：`save_skland_account` → `get_skland_account_roles` → 进角色页；角色为空时仍进角色页给「重试」空态 |
| `handleConfirmRoles` | add-account-modal.tsx:486 | 角色落盘（仅添加模式）：`save_selected_roles` → 自动选号 → **进授权抽卡页**（不再是直接 `onAdded`） |
| `runAuthorizeRole` | add-account-modal.tsx:526 | 授权 / 取消授权单个角色：`authorize_role_u8token` / `revoke_role_u8token`，就地改该行状态 |
| `selectPreferredAccount` | add-account-modal.tsx:560 | 绑定后自动选号，优先终末地角色（明日方舟角色的数据接口与现有卡片不兼容） |

**关键行为**：
- **重登录的双重身份校验**：后端 `complete_login_from_token` 拿到 `user_id` 后、写 `hytoken`/`device_token`/`phone` 之前比对 `expected_user_id`，不一致返回 `AccountLoginResult { success:false, errorMessage:"ACCOUNT_MISMATCH:<实际userId>" }` 且不保存任何凭据；前端 `handleLoginResult` 用 `parseAccountMismatch` 识别该前缀，并在成功路径再比对一次 `userId`（防后端漏校验），两道防线任一不通过都走 `handleReloginMismatch`，绝不写原账户。
- **重登录不走确认/角色/授权阶段**：成功后直接 `finishRelogin` 写回原 `userId` 的 `cred`/`token`（`save_skland_account` 保留 `roles`），清除不可用状态、`reset_api_health` 解除熔断后刷新账户数据。
- **「账户不匹配」提示位置**：`CustomModalBody` 顶部渲染 `role="alert"` 危险色卡片（`me.relogin_mismatch_title` / `me.relogin_mismatch_desc`，展示 `expected` 与 `actual`）；回到方式选择后再次选择登录方式会清除该提示。
- **确认页必须自己拉资料**：此时账户**尚未保存**，`get_skland_user_info`（按 userId 读本地配置）读不到东西；必须用刚登录的 cred/token 走 `get_skland_user_info_by_cred`，否则确认页只剩空头像框。
- **确认按钮必须真的调后端**：`complete_login_from_token` 只返回 cred/token/userId（`account` 与 `available_roles` 恒为 `None`），所以「确认」不能直接 `onAdded()` 关弹窗 —— 必须 `save_skland_account` + `get_skland_account_roles`，否则就是「登录成功但账户没出现」。
- **`checkingRoles` 是独立真值**：不能用 `busy` 兼职。`busy` 一回落界面就会给出「暂无可绑定角色」这种**结论式**空态，用户看到的是「流程结束了」而不是「还在检测」。
- **绑定后先问要不要授权抽卡**：角色落盘后进 `auth` 阶段，按角色逐个给「授权 / 抽卡已授权」按钮，与桌面 `pages/account.tsx` 的 `openAuthStep` 对齐。抽卡同步需要每个角色单独授权，不授权只会得到「该角色还没有授权抽卡数据访问」—— 在这里顺手给入口，比让用户事后去账户管理里找好得多。授权可选：跳过直接完成，之后仍可在账户管理里补。
- **invoke 命令**：`add_account`、`add_account_by_code`、`add_account_by_scan`、`gen_scan_login`、`scan_status`、`send_verification_code`、`save_skland_account`、`get_skland_account_roles`、`save_selected_roles`、`get_skland_user_info_by_cred`、`get_accounts`、`get_selected_account`、`set_selected_account`。
- **配置键**：无直接读写（全部经 `accountService`）。



## `src/components/gacha-pity-chart.tsx`
**职责**：抽卡「寻访统计」保底条形图——按卡池分组，以横向柱条展示每次六星距离上个六星的抽数（或赠送十连内序号）及未出六星的余量，柱头附角色/武器圆形头像，支持卡池筛选与中英文案。
**导出**：`GachaPityChart`（default 导出）
**主要依赖**：`echarts/core`（按需引入，`echarts.use([...])` 注册 `CustomChart` + `GridComponent`/`TooltipComponent`/`GraphicComponent` + `CanvasRenderer`，自定义 `custom` series + `renderItem` 手绘）、`@tauri-apps/api/core` 的 `invoke`、`@/components/ui/glass`（`GlassCard`、`GlassSelect`）、`@/utils/imageCacheManager`（`cacheManager`、`usePinImages`）、`@/utils/logger` 的 `logError`、`@/types/gacha`（`GachaCategory`/`GachaPoolInfo`/`GachaPoolKind`/`GachaRecord`）

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `poolKindOf` | gacha-pity-chart.tsx:10 | 记录 → 卡池类型：优先 `pools[poolId].poolType` 含 `Joint`/`Standard`，否则按 `poolId` 前缀 `joint_`/`standard` 推断，兜底 `special` |
| `ChartRow` | gacha-pity-chart.tsx:22 | 行数据：`kind: "six" \| "leftover"`、`id?`（角色/武器 id，供图标）、`name`、`count`、`gachaTs?`、`inGift` |
| `ChartSection` | gacha-pity-chart.tsx:32 | 分组：`poolId`、`poolName`、`rows: ChartRow[]` |
| `computeSections` | gacha-pity-chart.tsx:41 | 核心：记录过滤 + 按 `poolId` 合并 + 保底计数（见下） |
| `firstSixTs` | gacha-pity-chart.tsx:120 | 卡池排序键：区间内最旧六星的 `gachaTs`；无六星则取 `leftover` 行时间 |
| `cssVar` | gacha-pity-chart.tsx:132 | 读 CSS 变量，缺省回退 |
| `circleAvatar` | gacha-pity-chart.tsx:138 | 经 `cacheManager.load` 取图 → 96px canvas 圆形裁剪 → PNG dataURL |
| `ROW_H`/`AVATAR_SIZE`/`GRID_LEFT`/`GRID_RIGHT`/`BAR_GAP`/`BAR_START_GAP`/`CHART_BOTTOM_PAD` | gacha-pity-chart.tsx:172-178 | 布局常量：44 / 36 / 84 / 64 / 10 / 10 / 14 |
| `HEADER_FONT` | gacha-pity-chart.tsx:180 | 卡池分组头字体 `600 12px system-ui...` |
| `_measureCtx` / `measureTextWidth` | gacha-pity-chart.tsx:182 / 183 | 离屏 canvas 测量文本宽度（SSR 兜底 `len*8`） |
| `ChartProps` | gacha-pity-chart.tsx:189 | 见 props 清单 |
| `GachaPityChart` | gacha-pity-chart.tsx:197 | 主组件，197-630 行 |
| `ChartHeader` | gacha-pity-chart.tsx:632 | 头部：标题 + `GlassSelect` 卡池下拉 + 图例（六星/未出六星）+ 六星总数 |
| `hexWithAlpha` | gacha-pity-chart.tsx:678 | hex（3/6 位）→ `rgba()`，用于渐变柱体配色 |
| `escapeHtml` | gacha-pity-chart.tsx:695 | tooltip HTML 转义 |
| `formatTime` | gacha-pity-chart.tsx:703 | `gachaTs` → `toLocaleString(zh-CN/en-US)` |

**Props（`ChartProps`，gacha-pity-chart.tsx:189-195）**：`roleId: string | null`（头像映射用）、`records: GachaRecord[]`（假定从新到旧）、`pools: Record<string, GachaPoolInfo>`、`category: GachaCategory`、`isZh: boolean`。
`ChartHeader` props（632-644）：`isZh`、`sixCount`、`poolOptions: {poolId,poolName}[]`、`poolFilter: string | null`、`onPoolChange: (v: string|null) => void`。

**输入数据结构**：`GachaRecord`（仅 `kind === "draw"` 参与，49/209）——用到 `poolId`、`poolName`、`poolType`（经 pools）、`rarity`、`isFree`、`charId`/`weaponId`、`charName`/`weaponName`/`nameText`、`gachaTs`；`GachaPoolInfo` 提供 `poolName`/`poolType`。中间结构 `ChartRow`/`ChartSection` 见表。

**图表类型与配置**：图表库 **ECharts**（`echarts.init`，332），**水平条形图**（`series.type: "custom"` + `renderItem` 自绘，434-594）。
- `grid`（368）：`left: GRID_LEFT(84)`、`right: GRID_RIGHT(64)`、`top: 0`、`bottom: CHART_BOTTOM_PAD(14)`。
- `xAxis`（369-377）：`type: "value"`，`min: 0`、`max: maxCount`（363：`max(10, 所有非 header 行的 count)`），轴线/刻度/标签/分隔线全部隐藏。
- `yAxis`（378-385）：`type: "category"`，`data` 为 `r0..rN`（362），`inverse: true`（首行在顶部），轴元素全隐藏。
- `tooltip`（386-419）：`trigger: "item"`，玻璃拟态 className，`formatter`（395-418）按 `meta[dataIndex].kind` 区分卡池名 / 六星事件间隔（赠送六星附来源提示）/ 未出六星余量。
- `graphic`（420-433）：`GRID_LEFT` 处的竖直分隔线，高度 = `meta.length * ROW_H`。
- `series`（434-594）：`type: "custom"`、`name: "pity"`、`clip: false`，`data` 每项 `value = header ? 0 : count`（439-442），`encode: {x:0,y:1}`；`renderItem`（444-593）：header 行绘制底纹 + 两段横线 + 截断的卡池名（450-495）；数据行依次绘制圆形头像或首字母占位圆（506-535）、圆角柱体（`r:[0,10,10,0]`）+ 线性渐变（六星用 `--primary`，余量用 `--default-400`）（538-560）、右侧计数标签（563-574）、赠送六星的红色「赠」字（577-590）。

**计算逻辑（`computeSections`，gacha-pity-chart.tsx:41-117）**：
- 47-61：按 `poolId` 聚合 `draw` 记录（`weapon`/`all` 分类不过滤，否则用 `poolKindOf` 过滤），组内保持输入的从新到旧顺序。
- 63-70：调用共享 `calculateGachaSixStarIntervals`，按 `seqId` 建立六星事件间隔映射；`n` 仅用于末尾未出六星余量。
- 72-103：从 `rows.length-1` 反向遍历（即**从旧到新**）；所有六星事件的 `count` 都读取共享间隔映射，普通/赠送六星命中后都重置余量计数 `n`。赠送无六星记录不生成柱子，也不计入事件间隔。
- 100-108：区间结束后若 `n > 0`，产出 `kind:"leftover"` 行（`count = n`，`gachaTs` 取最新一条记录）。
- 109-111：空组丢弃。
- 115：卡池按 `firstSixTs` 降序（最旧六星时间最新者在前；无六星按最近记录时间）。
- 318-325 `meta`：把每个 `ChartSection` 展开为 `header` 行 + 各数据行，行高固定 `ROW_H`，即图表总高 `meta.length * 44 + 14`（625）。

**内部流程要点**：205-219 `poolOptions`；221-226 `poolFilter` 状态（切分类时重置）；228-235 过滤后调 `computeSections`；238-246 收集六星 `neededIds`；253-269 **`invoke("resolve_gacha_avatar_map", { roleId })`** 合并头像映射（带 `resolvingRef` 防重入，失败仅 `logError`）；273-280 `usePinImages` 预缓存；282-304 批量 `circleAvatar` 生成圆形 dataURL；307-312 监听 `themeChange` 触发重绘；351-381 `echarts.init` + `ResizeObserver`（仅 `hasRows` 时挂载，变化即重建；**回调不直接 `chart.resize()`**，只登记一次 `requestAnimationFrame`，在帧内读出 `clientWidth/clientHeight` 并与上次比较、尺寸未变则跳过——回调里同步 resize 会在浏览器的 ResizeObserver 交付周期中写 DOM，触发 `ResizeObserver loop completed with undelivered notifications`）；382-385 `sixCount`；349-599 生成并 `setOption(option, true)`；601-616 空数据时只渲染头部与提示。

**备注**：
- **invoke 命令**：`resolve_gacha_avatar_map`（gacha-pity-chart.tsx:258，参数 `{ roleId }`，返回 `Record<string,string>` id→图片 src）。全文件仅此 1 个。
- **listen 事件**：无 Tauri `listen`；仅有 `window.addEventListener("themeChange")`（310，附带 `window.removeEventListener` 清理）。
- **Props 清单**：`roleId`、`records`、`pools`、`category`、`isZh`；子组件 `ChartHeader` 的 `isZh`、`sixCount`、`poolOptions`、`poolFilter`、`onPoolChange`。
- **异常/注意点**：① `poolKindOf` 与 `cssVar` 与 `gacha-stat-charts.tsx` 完全重复实现。② 282-304 的 effect 依赖写成 `neededIds.join(",")` 并显式 `eslint-disable`（303-304）。③ `ChartRow.name` 类型非可选，但 tooltip 中仍有 `row.name ?? "?"`（404）等防御写法。④ 卡池合并逻辑依赖 `records` 从新到旧的隐含约定（注释 46/68）。⑤ 头像映射按 `roleId` 维度整体请求，缺失 id 由后端在 `total.json` 中按名称补全（注释 248）。

## `src/components/gacha-stat-charts.tsx`
**职责**：抽卡统计三联图容器——星级占比环形图、按卡池分组的六星间隔折线图（含期望参考线）、六星间隔累积曲线（阶梯图，含期望参考线），间隔算法与统计卡片和保底图共用。
**导出**：`GachaStatCharts`（default 导出）
**主要依赖**：`echarts/core`（按需引入，`echarts.use([...])` 注册 `PieChart`/`LineChart` + `GridComponent`/`LegendComponent`/`MarkLineComponent`/`TooltipComponent` + `CanvasRenderer`）、`@/components/ui/glass` 的 `GlassCard`、`@/types/gacha`（`GachaCategory`/`GachaPoolKind`/`GachaRecord`）；无任何 Tauri 调用

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `SIX_STAR_EXPECTATION` | gacha-stat-charts.tsx:7 | 角色六星期望 `35.5` 抽/个 |
| `WEAPON_SIX_STAR_EXPECTATION` | gacha-stat-charts.tsx:8 | 武器六星期望 `25` 抽/个 |
| `cssVar` | gacha-stat-charts.tsx:10 | 读 CSS 变量（与 pity 图重复） |
| `tickIntervalFor` | gacha-stat-charts.tsx:20 | **刻度密度控制**：`max(1, ceil((max-min)/10))`，强制 `axis.interval` 使刻度数 ≤ 11（含首尾） |
| `useEchart` | gacha-stat-charts.tsx:45 | Hook：监听 `themeChange` 产生 `themeTick`（47-52），`echarts.init` + `ResizeObserver`（57-89；**回调只登记 `requestAnimationFrame`**，帧内合并 resize 并在 `clientWidth/clientHeight` 未变时跳过，避免在交付周期里写 DOM 触发 `ResizeObserver loop` 告警），返回 `{ setOption, themeTick }`。**返回值必须保持稳定引用**（`useCallback` + `useMemo`，70-79）：它进了三张图的 `useEffect` 依赖数组，若每次渲染都返回新对象，任何一次重渲染都会重新执行 notMerge 的 `setOption(option, true)` 把入场动画从头重播；`themeTick` 留在依赖里以覆盖主题切换重建实例的场景 |
| `useChronoRecords` | gacha-stat-charts.tsx:58 | 过滤当前分类的 `draw` 记录（64-68）并按 `Number(gachaTs)` **升序**（69）；`weapon`/`all` 不分类过滤，其余用 `poolKindOf` |
| `poolKindOf` | gacha-stat-charts.tsx:75 | 与 pity 图同名同逻辑的重复实现 |
| `useStarDistribution` | gacha-stat-charts.tsx:88 | 按 `rarity` 计数 → `{ total, series: [rarity, count][] }`，按稀有度降序（96） |
| `calculateGachaSixStarIntervals` | `utils/gachaIntervals.ts` | 共享间隔算法；被统计卡片、保底图与统计图复用 |
| `useCumulativeSix` | gacha-stat-charts.tsx:140 | **间隔累积曲线**：入参为 `GachaSixStarInterval[]`；取出间隔抽数并**升序排序**，起点 `[0,0]` 后逐个 push `[间隔, 序号+1]` → `{ points, total, maxInterval }`。`points` 语义：横轴 n 处纵轴 = 间隔 ≤ n 抽的六星个数 |
| `RARITY_COLORS` | gacha-stat-charts.tsx:140 | 稀有度配色：6 `#ef4444`、5 `#ffd700`、4 `#a855f7`、3 `#94a3b8` |
| `GachaStatCharts` | gacha-stat-charts.tsx:171 | 主组件，约 171-496 行 |

**Props（147-159）**：`records: GachaRecord[]`、`pools: Record<string, { poolType: string }>`、`category: GachaCategory`、`isWeapon: boolean`、`isZh: boolean`。

**输入数据结构**：`GachaRecord` 中的 `kind`、`poolId`、`poolName`、`rarity`、`isFree`、`gachaTs`；`pools` 提供 `poolType` 与卡池名称。派生结构：`{total, series}`（星级分布）、`GachaSixStarInterval[]`（按卡池分组的间隔项）、`points: [间隔抽数, 累计六星数][]`（升序）。

**计算逻辑（行号）**：
- 期望值选择：160 `expectation = isWeapon ? 25 : 35.5`。
- **六星间隔公式** `calculateGachaSixStarIntervals`（`utils/gachaIntervals.ts`）：**计数器按 poolId 独立维护**，每池从保存记录的第一抽开始。普通抽逐抽计数；赠送抽中没有六星的记录不计数，若赠送抽出了六星，则把此前普通抽数与本次连续赠送组中截至六星的抽数合并为一个事件间隔，并重置该池计数。间隔包含出六星的当抽；六星序号也按池独立。柱状图、折线图、累计图与统计卡片共用此算法。
- **间隔累积公式** `useCumulativeSix`（150-162）：取出共享算法的间隔抽数，升序排序后生成阶梯累积点。累积图汇总所有卡池的间隔，但每个间隔均先在所属卡池独立计算。
- **星级占比** `useStarDistribution`（88-99）：Map 计数 + 总数，percent 在 219-223 计算为 `round(c/total*1000)/10`（保留 1 位小数）。

**图表类型与配置**（三个容器均固定高 220px，库为 **ECharts**，各由一个 `useEchart` 实例驱动；按需注册 `LineChart`/`PieChart`/`GridComponent`/`LegendComponent`/`MarkLineComponent`/`MarkPointComponent`/`TooltipComponent` + `CanvasRenderer`，16-26）：

1. **星级分布环形图**（effect 180-228）
   - `series[0].type: "pie"`，`radius: ["45%","72%"]`、`center: ["50%","44%"]`、`avoidLabelOverlap`（206-208）；label `"{c} ({d}%)"`（209-214），`labelLine` 长度 8/6（215）。
   - `legend` 置底，数据为 `"6★".."3★"`（196-202）；调色板取自 `RARITY_COLORS`（182）。
   - tooltip `trigger: "item"`，formatter 输出名称与 `值 (百分比%)`（191-194）。
2. **按卡池着色的六星间隔折线图**（effect 248-322）
   - 图表仅有一条 `series.type: "line"`，按六星事件时间顺序连接所有卡池的数据；x 为全局事件序号，y 为共享算法计算的间隔抽数。
   - 数据点按所属卡池分别着色，图下方显示卡池颜色图例；tooltip 显示卡池名、该池六星序号及间隔。红色虚线 `yAxis: expectation` 标记期望抽数；该标线**保留默认的入场生长动画**（`markLine` 不设 `animation: false`），「期望 N 抽」文字改由同 series 的 `markPoint`（静止 `symbolSize: 1` 透明圆点，`position: "top"`、`align: "right"`）承载。
   - `xAxis` 为 value，从第一次六星事件序号 1 起始（范围 `1..max(1, intervals.length)`），按事件数量设置刻度；`yAxis` 为间隔抽数。
3. **六星间隔累积阶梯图**（effect 302-368）——标题「六星累计（按间隔） / Cumulative 6★ (by interval)」
   - `series.type: "line"`，`data: cumulative.points`（346），`showSymbol: false`、**`step: "end"`**（348，阶梯线，无 `smooth`）、渐变面积（351）。
   - `xAxis` value `0..maxX`，`maxX = max(1, maxInterval)`（303, 321-330），name「六星间隔（抽）/ 6★ interval (pulls)」（328）——横轴为数据轴，**不**强制刻度间隔，走 ECharts 自动刻度。
   - `yAxis` value `0..maxY`，`maxY = max(1, total)`（304），**`interval: tickIntervalFor(0, maxY)`（335）强制纵轴刻度密度（≤ 11 个）**、`minInterval: 1`（336），name「累计六星 / Cumulative 6★」（339）。`grid.top` 为 30（306）以让出轴名。
   - `markLine`：红色虚线 `xAxis: expectation`，含义为「间隔 ≤ 期望抽数」的分界，左侧高度即「期望内出的六星个数」。**标线保留默认的入场生长动画**（不设 `animation: false`：`MarkerModel.isAnimationEnabled` 未显式配置时取到 `"auto"`，即跟随 series 动画开启）。
   - **期望文字不能挂在 `markLine.label` 上**：`Line#beforeUpdate` 每帧按 `shape.percent` 重算 label 的 `rotation` 与位置，且当 `toPos[0] < fromPos[0]` 时 `rotation` 会额外 `+ π`；垂直于 x 轴的标线在生长途中两端点横坐标带浮点噪声（实测 2000 个生长比例里有 28 次差出 `-2.8e-14`），文字于是绕线顶在**中心对称的两处位置之间逐帧跳变**——表现即闪烁 + 一份更浅的镜像副本（apache/echarts#20834，v6.1.0 未修）。故 `markLine.label.show: false`，文字改由**静止的 `markPoint`** 承载（`symbol: "circle"`、`symbolSize: 1`、`itemStyle.color: "transparent"`、`animation: false`、`label.position: "top"`，落在标线顶端），其位置由数据坐标 `[expectation, maxY]` 决定，不随生长动画移动；期望值超出轴范围时 markPoint 与标线一同被过滤，不会撑开坐标轴。
   - tooltip `trigger: "axis"`，输出「N 抽内 / 六星: M」。

**渲染（379-415）**：`grid grid-cols-1 lg:grid-cols-3 gap-4` 内嵌三个 `GlassCard`，标题分别为「星级分布」、「各卡池六星间隔（期望 N 抽）」、「六星累计（按间隔）」；中间为单条连接所有卡池事件、数据点按卡池着色的折线图，右侧为间隔累积阶梯折线图。中间与右侧卡片均在 `intervals.length === 0` 时叠加「暂无六星记录」空态。

**备注**：
- **invoke 命令**：0 个（未引入 `@tauri-apps/api/core`）。
- **listen 事件**：无 Tauri `listen`；仅 `window.addEventListener("themeChange")`（gacha-stat-charts.tsx:49，在 `useEchart` 内）。
- **Props 清单**：`records`、`pools`、`category`、`isWeapon`、`isZh`。
- **异常/注意点**：① 间隔计数按 `poolId` 分组，与保底图同口径；每池首个六星的间隔从该池保存记录中的第一抽计起，历史记录不完整时不代表账号全历史。赠送无六星时不计，赠送出六星时将本次赠送组截至六星的抽数计入事件。② “平均六星间隔”按同一批事件求均值，不再使用总抽数÷六星数。③ 累积折线按间隔升序汇总卡池数据，参考线位于 `xAxis: expectation`，表示间隔分界；两张折线图的参考线都**保留生长动画**，而「期望 N 抽」文字一律由静止的 `markPoint` 承载（原因见 2/3 条，`markLine.label` 在生长动画期间会被逐帧重定位并在浮点噪声下翻转）。④ 环形图未处理空数据空态（另两张卡片均有）。⑤ `poolKindOf`/`cssVar` 与 `gacha-pity-chart.tsx` 重复。

## `src/components/gacha-fun-stats.tsx`
**职责**：抽卡页的「趣味统计」——一张 `GlassCard` 里放一排**标签小卡片**：运气指数、单抽出红、十连 N 红（十连双红 / 十连三红 / … / 十连十红）、十连公招。纯展示组件，分组、计数与指数全部来自 [`utils/gachaPulls.ts`](utils_services_b.md)。

**导出**：`GachaFunStats`（default 导出）

**主要依赖**：`@/components/ui/glass` 的 `GlassCard`、`GlassTooltip`（运气指数的说明浮层）、`@/utils/gachaPulls`（`GachaPullFunStats` / `GachaLuckIndex` 类型、`MAX_RED_TIER`）、`clsx`。**无任何 Tauri 调用**。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `RED_TIER_LABELS` | gacha-fun-stats.tsx:12 | 9 档中/英叫法：十连双红..十连十红 / 10-pull 2 Reds..10-pull 10 Reds（对应 6★ 个数 2..10） |
| `CHIP_CLASS` | gacha-fun-stats.tsx:25 | 两种标签配色：`red`（`border-danger/30 bg-danger/10 text-danger-text`）、`purple`（`#6d28d9` 浅色档 / `#a855f7` 深色档，与四星干员紫同色相） |
| `LUCK_GRADE` | gacha-fun-stats.tsx:32 | 六个评级的文案与配色：欧皇 legendary（红）/ 运气非常好 great（金）/ 略欧 good（绿）/ 正常 normal（中性）/ 有点非 bad（紫）/ 非酋 tragic（灰） |
| `FunChip` | gacha-fun-stats.tsx:70 | 标签数据：`key`、`label`、`count`、`tone` |
| `GachaFunStats` | gacha-fun-stats.tsx:86 | 主组件 |

**Props**：`stats: GachaPullFunStats`、`luck: GachaLuckIndex`、`isZh: boolean`。

**渲染**：外层 `GlassCard`（`p-3`）内一串 `flex flex-wrap gap-2` 的标签，每个标签是 `rounded-lg border px-2.5 py-1` 的小卡片。顺序为 **运气指数 → 单抽出红 → 十红倒着排到双红 → 十连公招**；红档用 danger 色、公招用紫色、运气指数按评级取色。

**备注**：
- **invoke 命令**：0 个。
- **listen 事件**：无（不订阅 `themeChange`，配色走语义色 token 与深色变体类，主题切换自动跟随）。
- **运气指数标签是唯一常驻的标签**：其余标签在次数为 0 时不渲染，但指数总显示（空记录时是 100「正常」），否则整块会因「没出过红」而空掉。
- **置信度不足时补 `样本 N`**：`luck.confidence < 0.9` 时（约 23 抽以下）指数已被压向 100，把抽数标出来，免得用户以为算错。
- **口径说明走 `GlassTooltip`，不写公式**：悬停运气指数标签时只给一句「100 分是期望水平，越高越欧」+ 一句样本量说明（抽数少 → 分数会往 100 靠）。此前是原生 `title` 上拼了三整句（六星/五星期望、小概率事件加分明细、样本归一），既是系统画的黑色方块，又与全站玻璃浮层不是一套风格，还劝人读公式 —— 一律不许回退。
- ⚠️ **标签文案自带「十连」前缀**：单看「双红」看不出是一次十连里出的，所以档位名统一是「十连双红」而不是「双红」；「单抽出红」也保留完整说法，两者靠前缀区分。
- ⚠️ **红档倒序生成**（`for` 从 `redTiers.length - 1` 递减）：真出了十红就该排在这一串的第一个，别改成升序 `forEach` 再补救。
- 十连公招的判定口径（要求 5★ 与 6★ 都为 0）与运气指数公式都在 `gachaPulls.ts`，本组件不重复判断。



