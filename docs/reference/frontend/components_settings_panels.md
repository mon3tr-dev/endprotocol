# 设置面板与系统集成组件 — 文件功能参考

> 逐文件精读源码生成。行号基于当前工作区版本，仅用于快速定位。

## `src/components/settings-nav.tsx`
**职责**：设置页的「分区 / 设置项」索引与两种导航形态 —— 宽屏左侧吸附分区栏（`SettingsSideNav`）与窄屏顶部吸附条（`SettingsMobileNav`，搜索框 + 横向分区胶囊），两者共用同一份索引与同一套搜索匹配。设置项总数已达 40+ 且分布在 5 个子组件里，卡片顺序铺下来的长列表在手机上要滑好几屏，这个文件是「好找」的唯一实现点。
**导出**：`SettingsItem` / `SettingsSection` / `SettingsSectionFlags` / `SettingsSearchHit`（类型）、`buildSettingsSections`、`settingsItemLabel`、`searchSettings`、`jumpToSettingAnchor`、`useActiveSettingsSection`、`SettingsSideNav`、`SettingsMobileNav`。私有：`SettingsSearchField`、`SettingsSearchResults`、`normalize`，以及 9 个 `createMorphIcon` 图标常量（「插件设置」分区图标复用 `@/components/icons` 的 `PluginIcon`）。
**主要依赖**：`react`（`useCallback`/`useEffect`/`useMemo`/`useRef`/`useState`）、`react-i18next`、`clsx`、`lucide`（`SlidersHorizontal`/`Globe`/`Gamepad2`/`Palette`/`Activity`/`ListChecks`/`Code`/`Info`/`Search`）、`@/components/morph-icon`（`createMorphIcon`）、`@/components/ui/glass`（`GlassInput`）、`@/components/ui/app-icon`（`CloseIcon`）。

| 符号 | 说明 |
| --- | --- |
| `SettingsItem` | `{ id: string; labelKey: string; labelText?: string; keywords?: string[] }`。`id` **必须**是页面上真实存在的 DOM 锚点；`labelText` 为动态标签（如插件设置页名），提供时优先于 `labelKey` 翻译；`keywords` 放英文/技术词/同义词（`proxy`、`下载`、`dx11`…），弥补 i18n 文案里不出现的检索词 |
| `SettingsSection` | `{ id; anchor; labelKey; icon; items }`，`anchor` 是卡片级锚点 |
| `buildSettingsSections(flags)` | 按平台能力生成分区索引（8 个固定分区 + 条件性的「插件设置」）：`supportsLauncher` 为假不登记「游戏启动」；`supportsTray` 为假不登记「关闭窗口时 / 托盘显示用户」（这两行在移动端整段隐藏）；`supportsUpdateChecks` 为假不登记「更新通道 / 更新源」（iOS）。about 分区另登记 `settings-sponsor`（赞助）与 `settings-community`（交流群）。`flags.pluginSettingsPages`（`{anchor,label,keywords?}[]`，来自 `registerPage({kind:"settings"})`）非空时追加 `plugins` 分区（锚点 `settings-plugins`，标签 `settings.plugins_settings.title`，每项锚点 `settings-plugin-<pluginId>-<pageId>`、`labelText` 用页面名）。**与页面渲染的分支必须逐条对齐** |
| `settingsItemLabel(item, translate)` | 设置项显示文本：动态 `labelText` 优先于 `translate(labelKey)`；`searchSettings` 与两种导航渲染共用 |
| `searchSettings(sections, query, t)` | 归一化匹配（转小写 + 压掉 `空格 - _ / ·`）。命中分区标签时该分区下所有项一并命中；返回 `{section, item}[]` |
| `jumpToSettingAnchor(anchorId)` | 先给目标加 `.settings-anchor-flash`（globals.css 的 outline 动画，1.5s 后移除）再 `scrollIntoView({behavior:"smooth", block:"start"})`——长距离滚动要几百毫秒，高亮若等滚动结束才加，用户会先看到「什么都没发生」 |
| `useActiveSettingsSection(anchorIds)` | 当前分区。rAF 节流的**捕获阶段** `scroll` 监听（`scroll` 不冒泡，靠捕获才能接住任意内部滚动容器）；滚动基准由 `findScrollContainer` 从第一个锚点向上找**真正可滚**的祖先（`overflow-y: auto|scroll` 且 `scrollHeight > clientHeight`），**不能写死 `closest("main")`** —— 宽屏下滚的是右侧卡片列，`<main>` 自己已无滚动余量；按「最后一条顶边越过阈值」判定；滚到底（剩余 <8px）强制选中最后一个分区 |
| `SettingsSideNav` | 宽屏。**整体静止不参与滚动**（设置页是「标题固定 + 只有右侧列滚动」的满高布局，左栏不在滚动流里，因此不用 `sticky`）。`h-full max-h-[min(620px,calc(100dvh-8rem))]` 的竖向 flex：搜索框 + 导航 + 底部提示，面板高度受上限约束、底部留间隙；当前分区自动展开成员列表 |
| `SettingsMobileNav` | 窄屏。`sticky top-0 z-20` + 实底 `bg-background`（半透明挡不住下方加粗的分区标题）+ `-mx-3/sm:-mx-4` 拉回 `<main>` 的 padding。搜索结果容器限 `max-h-[45dvh]` 内滚，避免手机键盘弹起后整条超出视口；当前分区的胶囊会自动横滑到中间 |

**备注**：
- 两个导航都渲染了搜索框（DOM 里各一份），`Cmd/Ctrl+F` 用 `offsetParent !== null` 挑出可见的那个聚焦。
- 输入框用 `type="text"` 而非 `type="search"`：Android WebView 会给后者再画一个原生清除按钮，与组件自绘的 × 叠在一起。
- 锚点对应的样式约定见 `src/styles/globals.css`：`html[data-narrow-layout="on"] [id^="settings-"] { scroll-margin-top: 104px }`（**仅窄屏模式**，让开吸住的搜索条；判据是操作系统而非视口宽度，桌面窗口拖窄时分区栏仍在左侧、不该多出这段偏移）与 `.settings-anchor-flash`（outline 用**负** offset，卡片是 `overflow-hidden`，正 offset 会被裁掉）。
- **玻璃宿主与滚动容器必须分层**：`.lg-material` 的材质是宿主上的 `::before { position:absolute; inset:0 }`，它**不随内容滚动**。若把 `lg-material` 和 `overflow-y-auto` 写在同一个元素上，滚动时材质留在原地、内容滚走，露出透明底（分区栏曾出现这道断层）。正确写法是外层负责玻璃/圆角/裁切，内层负责滚动。
- **高度链用 `min-h-0 flex-1` 而不是 `h-full`**：`height:100%` 要求父级有确定高度，而滚动容器的高度来自 flex 分配，百分比在个别 WebView 会解析成 `auto`，导致内层跟着内容长高、`overflow-y` 永不触发。
- **滚动容器标 `data-no-ovs` 以隐藏滚动条**：`@/utils/overlayScrollbar` 会给每个 `overflow-y: auto|scroll` 的元素自动打 `data-ovs`，而 `[data-ovs]::-webkit-scrollbar { width: 8px }` 会把全局隐藏的滚动条恢复出来。分区栏**能滚但不要可见的条**（内容超出直接滚），故在**真正的滚动容器**上标 `data-no-ovs` —— 标在只负责玻璃的外层不起作用，因为外层是 `overflow-hidden`，不会被 `overlayScrollbar` 接管。
- **「固定 Feed 使用的账户」在「通用」分区**（2026-12 接入）：锚点
  `settings-feed-pinned-account`，`labelKey` 是
  `settings.general.feed_pinned_account`，`keywords` 覆盖 `feed` / `推送` /
  `森空岛` / `固定` / `account` / `follow` 等中英检索词 —— 用户多半是按
  「森空岛」「推送」找它，而不是按设置项原名。

## `src/components/network-settings.tsx`
**职责**：设置页「网络」分区的完整表单——自定义代理的启用开关、HTTP/SOCKS5 协议单选、主机/端口、排除主机、可选认证（用户名+密码）、SOCKS5 专属的远程 DNS 解析开关、从系统代理一键读取、自动嗅探本地代理、连通性测试与重置。**代理关闭时所有子选项与操作按钮都不显示**；字段变更后 **自动保存**（500ms 防抖），无需手动点「保存」；**开启代理时弹出警告对话框**（说明可能影响 API 可用性，可勾选「不再提示」）。
**导出**：`NetworkSettings`（其余 `Field`、`isValidPort`、`Notice`、`AUTOSAVE_DEBOUNCE_MS` 为模块内私有）。
**主要依赖**：`react`、`react-i18next`、`@tauri-apps/api/core`（`isTauri`）、`@/components/ui/glass`（`GlassAlertDialogCompound as GlassAlertDialog`/`GlassButton`/`GlassChip`/`GlassInput`/`GlassRadioGroup`/`GlassSkeleton`/`GlassSwitch`）、`@/components/ui/app-icon`（`CheckIcon`/`CloseIcon`/`GlobeIcon`/`LoadingIcon`）、`@/components/ui/settings-row`（`SettingsDivider`）、`@/utils/proxyService`、`@/utils/logger`（`logError`）。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `Notice`（type） | 32 | `{ tone: "success" \| "danger" \| "info"; text: string }`，操作后的行内反馈 |
| `isValidPort(port)` | 36-38 | 端口合法性：整数且 1-65535 |
| `AUTOSAVE_DEBOUNCE_MS` | 41 | `500`，自动保存防抖间隔（毫秒） |
| `NetworkSettings`（export） | 49-658 | 主组件，无 props |
| `Field`（私有） | 661-685 | 字段外壳：标题 + 必填/可选徽标 + 控件 |

**内部结构**：
- 1-31 行：导入区（含 `GlassAlertDialogCompound` 别名导入）。
- 32-41 行：`Notice` 类型、`isValidPort`、`AUTOSAVE_DEBOUNCE_MS`。
- 50-62 行：状态（`config`/`loading`/`saving`/`testing`/`importing`/`autoDetecting`/`notice`/`pacUrl`/`showEnableWarning`/`dontShowEnableWarning`）与 `noticeTimer`/`autosaveTimer` 两个 ref。
- 64-73 行：`showNotice`（4s 自动消失）。
- 75-79 行：挂载清理（同时清理 notice 与 autosave 定时器）。
- 81-96 行：挂载 effect——`getProxySettings()` 读取配置并 `normalizeProxyConfig` 收敛。
- 93-109 行：`persist`——`saveProxySettings()`，失败时行内提示 + `logError`（`silent` 为真时不弹成功提示）。
- 111-121 行：`patch`——更新 state 并**启动 500ms 防抖自动保存**（合并 `normalizeProxyConfig` 后 `persist(..., {silent:true})`）。
- 123-131 行：`handleTypeChange`（协议切换时若端口仍是旧协议默认值则同步为新协议默认端口）。
- 133-143 行：`handleToggle`——**开启时若未勾选「不再提示」则弹警告并暂停落盘**；关闭时直接静默落盘。
- 145-149 行：`confirmEnable`——勾选「不再提示」、关闭警告、正式落盘 `enabled: true`。
- 151-192 行：`handleImportSystem`——`readSystemProxy()`；禁用/空主机时提示「未找到代理」，PAC 脚本时把 `pac_url` 展示给用户；成功则填入表单并落盘。
- 194-216 行：`handleAutoDetect`——`autoDetectProxy()` 嗅探本地常用端口，成功填充协议/主机/端口并落盘；**结果用 `pushGlobalAlert` 全局 message（顶部 toast）提示**（成功 `success`、失败 `danger`），不走表单内 notice。
- 218-245 行：`handleTest`——先校验主机/端口，再 `testProxyConnection(config)`，成功提示状态码与耗时。
- 247-263 行：`handleReset`——清空全部代理内容（主机/端口/认证/排除/远程 DNS），只保留当前协议并回退到该协议默认端口；**保持 `enabled`「使用代理」开关的当前状态不变**（不自动开启也不自动关闭）。落盘并提示 `proxy_reset_done`。
- 255-267 行：`handleSave`——启用状态下校验主机/端口后 `normalizeProxyConfig` 落盘。
- 269-275 行：`protocolOptions`（HTTP / SOCKS5，文案复用 `settings.general.proxy_type_*`）。
- 277-298 行：`loading` 时的骨架屏。
- 300-598 行：渲染——总开关（始终显示）+ **可展开区域**（容器始终挂载，用 `grid-template-rows` 在 `0fr` 与 `1fr` 之间做 300ms 高度过渡 + `opacity` 淡入淡出 + 内层 `overflow-hidden` 裁切；上间距也用 `paddingTop: enabled ? 24 : 0` 同步过渡，收起时不残留空白与分隔线）包裹的全部子项：协议 `GlassRadioGroup`、主机+端口两列、**排除主机**输入、认证区、SOCKS5 专属「远程 DNS 解析」开关（**本身也是 `0fr ↔ 1fr` 展开动画，仅在 SOCKS5 时展开**）、系统代理读取 + 自动嗅探两个按钮、PAC 提示（`0fr ↔ 1fr` 淡入）；操作区（保存/测试/重置 + notice）位于同一展开区域内。
- 599-655 行：**开启代理警告对话框**（`GlassAlertDialog`，结构为 `Backdrop` → `Container` → `Dialog` 嵌套）——标题 `proxy_enable_warning_title`、正文 `proxy_enable_warning_body`（可能影响 API 可用性）、「不再提示」复选框（`dontShowEnableWarning`）、取消（`cancelEnable` → 保持关闭并静默落盘）与确认（`confirmEnable` → 置 `enabled: true` 并落盘）按钮。

**备注**：
- **invoke 命令名**：`get_proxy_settings`、`save_proxy_settings`（参数 `{ config }`，返回保存后的配置）、`read_system_proxy`、`test_proxy_connection`（参数 `{ config, url }`）、`auto_detect_proxy`（无参，返回嗅探到的配置）——均经 `@/utils/proxyService` 封装；`clear_proxy_settings` 由服务提供但本组件未使用（重置即写入默认配置）。
- **配置键**：`proxy_config`（结构 `{enabled, type, host, port, username, password, remoteDns, exclude}`，由后端 `ConfigService` 持久化；保存后同步刷新后端全局代理缓存并把 `exclude` 写入 `no_proxy`，后续所有 HTTP 请求即时生效）。
- **自动保存**：主机/端口/协议/排除主机/认证/远程 DNS 的每次变更都会在 500ms 后静默落盘；「保存」按钮保留给需要显式确认的场景。
- **i18n key 前缀**：`settings.network.title/desc`（卡标题，在 settings.tsx）与 `settings.network.proxy_*`（`saved`/`save_failed`/`import_*`/`invalid_*`/`test_*`/`auto_detect*`/`enable_warning_title`/`enable_warning_body`/`enable_dont_show`）；控件文案在 `settings.general.proxy_*`（`proxy_enable*`/`proxy_protocol*`/`proxy_type_*`/`proxy_host*`/`proxy_port*`/`proxy_exclude*`/`proxy_auth*`/`proxy_username*`/`proxy_password*`/`proxy_remote_dns*`/`proxy_socks5_only`/`proxy_import_system*`/`proxy_import_action`/`proxy_auto_detect`/`proxy_pac_notice`/`proxy_test*`）、`common.save`/`common.reset`/`common.cancel`/`common.confirm`。
- **无 window 事件、无 emit/listen**；一般反馈走组件内 `notice`，自动嗅探的结果走全局 `pushGlobalAlert`（`@/components/ui/global-alert`）。
- **必填/可选标注**：协议、主机、端口标注「必选/必填」；排除主机、用户名、密码标注「可选」；远程 DNS 带「仅 SOCKS5」徽标且选中 SOCKS5 时才出现。
- **「不再提示」的作用域**：当前为组件内状态，页面刷新后重置（如需永久记忆应改为写入配置键）。
- **DOM 锚点**（供 `settings-nav.tsx` 索引跳转）：`settings-proxy-enable`（总开关）、`settings-proxy-protocol`、`settings-proxy-host`（主机 + 端口）、`settings-proxy-exclude`、`settings-proxy-auth`、`settings-proxy-remote-dns`（SOCKS5 展开区内部）、`settings-proxy-import-system`。**每个锚点都包住整行**（标题 + 控件），不能只挂在标题上——`.settings-anchor-flash` 的 outline 画在锚点元素自身范围里。

## `src/components/appearance-settings.tsx`
**职责**：外观设置面板，集中管理主题模式（浅色/深色/跟随系统）、主题色（预设 + 自定义色阶）、窗口背景图（选择/删除/透明度/模糊）与**启动过场动画时长**，并实时写入 CSS 变量与持久化配置。主题色板与应用函数已抽到 `@/utils/theme`（与 `main.tsx`、`theme-switch.tsx`、`tray-panel.tsx` 共用），本文件只保留取色器专用的色彩空间转换。
**导出**：`AppearanceSettings`；并 re-export `getAllColors`、`findColorByName`（来自 `@/utils/theme`，兼容旧引用，仓库内仍无调用方）。未导出：`hexToHsl`/`hslToHex`/`hexToRgb`/`rgbToHex`/`hexToHsv`/`hsvToHex`、`useDragArea`、`generateColorScale`、`applyThemeModeLocal`（`applyThemeMode` 的本地别名）、`dispatchThemeChange`。
**主要依赖**：`react`（含 `createPortal`）、`react-i18next`、`@tauri-apps/api/core`（`isTauri`/`invoke`）、`@tauri-apps/api/event`（`emit`）、`@/components/ui/settings-row`（`SettingsDivider`）、`@/components/ui/slider`（`Slider`）、`@/components/screen-color-picker`（`ScreenColorPicker`）、`@/utils/configService`（`getConfig`/`setConfig`）、`@/utils/theme`（`DEFAULT_GLASS_CLARITY`、`DEFAULT_THEME_COLOR`、`PRESET_COLORS`、`applyGlassClarity`、`applyThemeColor`、`applyThemeMode`、`getAllColors` 及类型 `ThemeColor`/`ThemeMode`）、`@/utils/platform`（`isWindowsPlatform`）、`@/utils/splashSettings`（`DEFAULT_SPLASH_DURATION_MS`、`MAX_SPLASH_DURATION_MS`、`clampSplashDuration`、`loadSplashDuration`、`saveSplashDuration`）、`morphicons/react`（`MorphIcon`）、`lucide`（`Sun`/`Moon`/`Monitor`/`Check`/`Plus`/`Pencil`/`Trash2`/`Pipette`/`ImagePlus`/`X`）。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `export { findColorByName, getAllColors }` | 44 | 从 `@/utils/theme` 原样再导出，保持旧导入路径可用 |
| `hexToHsl(hex)` | 47-64 | HEX → HSL（度/百分比取整） |
| `hslToHex(h,s,l)` | 66-78 | HSL → HEX |
| `hexToRgb(hex)` | 80-87 | HEX → `{r,g,b}` |
| `rgbToHex(rgb)` | 89-92 | `{r,g,b}` → HEX |
| `hexToHsv(hex)` | 94-109 | HEX → HSV |
| `hsvToHex(h,s,v)` | 111-131 | HSV → HEX |
| `useDragArea(onPosition)` | 133-178 | 指针拖拽 hook，返回 `{ref, onPointerDown, onPointerMove, onPointerUp, onPointerCancel}`，回调归一化 0-1 的 `(left, top)` |
| `generateColorScale(hex)` | 180-197 | 由单色生成 50-900 色阶（500 为原色，foreground 固定白） |
| `AppearanceSettings`（export） | 199-1304 | 主组件，无 props；内部状态与处理函数见下表 |
| `applyThemeModeLocal` | 1306 | `applyThemeMode` 的本地别名（旧函数已删，行为不变） |
| `dispatchThemeChange()` | 1308-1310 | 派发 window `CustomEvent("themeChange")` |

**内部结构**：
- 1-42 行：导入（React hooks、`createPortal`、i18n、Tauri `invoke`/`isTauri`/`emit`、`SettingsDivider`、`Slider`、`ScreenColorPicker`、`getConfig`/`setConfig`、`@/utils/theme`、`MorphIcon`、lucide 图标）。
- 44 行：`findColorByName` / `getAllColors` 的兼容 re-export。
- 47-131 行：六组颜色空间转换纯函数（HSL/RGB/HSV ↔ HEX）。
- 133-178 行：`useDragArea` 拖拽 hook（用于取色面板）。
- 180-197 行：`generateColorScale` 色阶生成。
- 199-239 行：组件状态声明（主题模式/颜色/自定义色、取色器显隐与坐标、Hex/RGB 草稿、编辑中的颜色、右键菜单、屏幕取色开关、背景图路径/预览/透明度/模糊、**启动动画时长**、玻璃清晰度、文件输入 ref）。默认值 `DEFAULT_BG_IMAGE_OPACITY`/`DEFAULT_BG_BLUR` 仍为组件内常量，`DEFAULT_SPLASH_DURATION_MS` 从 `@/utils/splashSettings` 导入，`DEFAULT_GLASS_CLARITY` 改为从 `@/utils/theme` 导入。
- 241-326 行：取色器交互——`pickerHex` → RGB 草稿同步、`applyHex`、饱和度/亮度与色相拖拽回调、RGB 输入处理、`repositionPicker` 浮层定位（面板按 264×460 预估并做上下翻转）、草稿同步 effect、布局 effect、resize/scroll 监听。
- 328-386 行：`loadConfig`——并行读取 7 个配置键，应用 CSS 变量，调用 `invoke("read_image_file")` 读取背景图字节并生成 objectURL 写入 `--bg-image`。
- 388-402 行：监听 window `themeChange`，重新拉取主题配置以保持高亮同步。
- 404-421 行：主题色/模式应用 effect（`applyThemeColor` + `applyThemeModeLocal`）；`system` 模式下监听 `prefers-color-scheme` 变化并 `emit("theme-changed", "system")`。
- 423-438 行：取色器点击外部/滚动关闭（屏幕取色打开时不关闭）。
- 440-467 行：`handleModeChange`（写配置、派发事件、淡出淡入切换）、`handleColorChange`。
- 469-585 行：`convertToWebP`、背景图选择/删除、背景图透明度与模糊的修改与重置、玻璃清晰度修改与重置（均写 CSS 变量 + 配置键；清晰度还额外 `emit("theme-changed", themeModeRef.current)` 广播给其他窗口，供托盘浮层实时跟随）。
- 578-685 行：`handleSaveCustom`（新增/编辑自定义色）、`handleDeleteCustom`（删除并回退到 `PRESET_COLORS[0]`）、`openPicker`/`closePicker`、`handleScreenPick`、`handlePickFromScreen`（Tauri 走原生截图覆盖层，浏览器走 `EyeDropper`）。
- 687-708 行：`isLoading` 时返回 `null`；`modeOptions` 三选项（浅/深/系统，含图标）；计算当前 HSV。
- 705-736 行：主题模式分段按钮 UI。分段控件的轨道必须带 `self-start`（宽屏再 `sm:self-center` 复位）：外层那行是 `flex flex-col sm:flex-row`，窄屏纵向排列时 `align-items` 回到默认的 `stretch`，带可见底色的轨道会被拉满整行宽、而三个按钮仍是内容宽度——Android 上报的「主题模式版式错乱」就是这个（一条又宽又空的灰条、图标挤在左上角）。
- 740-1146 行：主题色区块——预设色行、自定义色行与右键菜单入口、新增按钮、取色器 portal（SV 面板、色相条、预览 + Hex 输入、屏幕取色按钮、RGB 输入、名称输入、取消/保存按钮）、自定义色右键菜单 portal、`ScreenColorPicker` portal。
- 1148-1263 行：背景图区块——隐藏 file input、预览与移除按钮、不透明度滑杆、模糊滑杆、无图时的虚线选择按钮。
- 背景图区块之后新增「启动动画」区块（`#settings-splash-duration`）：时长滑杆（0–4000ms，步进 100）、当前值文案（0 显示「已关闭」）与重置按钮，写入配置键 `splash_duration_ms`；时长由 `@/utils/splashSettings` 夹取到 2000–4000ms（`0` 表示关闭动画）。
- 1306-1310 行：文件末尾的 `applyThemeModeLocal` 别名与 `dispatchThemeChange`。

**设置项/能力清单**：

| 能力 | 配置键 | 控件 | 行号 |
| --- | --- | --- | --- |
| 主题模式（浅色/深色/跟随系统） | `theme_mode` | 三段按钮组（`handleModeChange`） | 590-611，UI 863-888 |
| 系统深色变化跟随 | `theme_mode`（读） | `matchMedia` 监听 + `emit` | 562-571 |
| 主题色预设（6 色） | `theme_color` | 圆形色块按钮（`handleColorChange`） | 613-617，UI 903-937 |
| 自定义主题色新增 | `theme_custom_colors` + `theme_color` | 「+」按钮 + 取色器弹层 + 保存 | 748-764，UI 977-985 / 1226-1231 |
| 自定义主题色编辑 | `theme_custom_colors` | 右键菜单「编辑」+ 取色器 | 733-746，菜单 1261-1275 |
| 自定义主题色删除 | `theme_color`（回退 indigo）+ `theme_custom_colors` | 右键菜单「删除」 | 766-778，菜单 1276-1282 |
| 取色器（SV 面板 / 色相条 / Hex 输入 / RGB 输入 / 名称输入） | 草稿态，保存时并入 `theme_custom_colors` | portal 弹层 + 拖拽 + 受控输入 | 面板 987-1236，交互 401-431 |
| 屏幕取色（Windows Tauri 截图放大镜 / 支持 EyeDropper 的浏览器） | —（结果进入取色器草稿） | `Pipette` 按钮 + `ScreenColorPicker` | 811-835，按钮 1159-1172，portal 1288-1295；Tauri macOS/Linux 隐藏 |
| 背景图选择/替换（WebP 转码后保存） | `bg_image_path` | 隐藏 file input + 预览按钮 | 644-666，input 1311-1318，预览 1323-1331 |
| 背景图移除 | `bg_image_path`（置 null） | 预览图右上角 X | 668-678，按钮 1333-1342 |
| 背景图不透明度（0-1） | `bg_image_opacity` | `Slider` + 重置按钮 | 680-697，UI 1345-1371 |
| 背景图模糊（0-40px） | `bg_blur` | `Slider` + 重置按钮 | 699-713，UI 1373-1399 |
| 启动动画时长（0=关闭，3000-6000ms） | `splash_duration_ms` | `Slider` + 重置按钮 + 「已关闭」文案 | `handleSplashDurationChange`，UI 见「启动动画」区块 |

**备注**：
- `invoke` 命令：`read_image_file`（516，参数 `{ path }`）、`save_background_image`（650，参数 `{ data }`，返回保存路径）、`delete_background_image`（670）。
- Tauri `emit` 事件：`theme-changed`（567、594）。
- window 事件：监听 `themeChange`（550）、派发 `themeChange`（593，由 1459-1461 的 `dispatchThemeChange` 封装；另在 616、741、761、776 调用）；另有原生 `resize`/`scroll`/`mousedown`/`matchMedia` 监听。本文件**没有** `listen(...)`。
- 配置键（经 `@/utils/configService`）：`theme_mode`、`theme_color`、`theme_custom_colors`、`bg_image_path`、`bg_image_opacity`、`bg_blur`。（旧 `glass_clarity` 已随 Liquid Glass 重构移除）
- 写入的 CSS 变量：`--primary-50`…`--primary-900`、`--primary`、`--primary-foreground`、`--bg-image-opacity`、`--bg-blur`、`--bg-image`。（旧 `--glass-blur` 等四个玻璃变量已随重构移除）
- 默认值常量：背景图透明度 0.5、背景模糊 16、默认取色 `#6366f1`、自定义色命名前缀 `custom-${Date.now()}`。（旧「玻璃清晰度 55」常量已删除）
- **DOM 锚点**：`settings-theme-mode`、`settings-theme-color`、`settings-background-image`（供 `settings-nav.tsx` 索引跳转）。

## `src/components/ko-fi-button.tsx`
**职责**：Ko-fi 赞助徽标按钮（`<a>` 包裹本地打包的官方小徽标图，点击在新窗口打开 `https://ko-fi.com/mon3tr111`）。侧边栏页脚与设置页「更新与关于」卡共用。
**导出**：`KO_FI_URL`、`KO_FI_BADGE_SRC`、`KoFiButtonProps`（interface）、`KoFiButton`。
**主要依赖**：`clsx`。静态资源：`public/assets/ko-fi-button.png`（Ko-fi 官方 `githubbutton_sm.svg` 的 3x 位图，453×61，离线可用）。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `KO_FI_URL`（export） | 4 | `https://ko-fi.com/mon3tr111` |
| `KO_FI_BADGE_SRC`（export） | 7 | `/assets/ko-fi-button.png` |
| `KoFiButtonProps`（export） | 9-14 | `{ className?: string; imgClassName?: string }`——外层链接附加类、徽标高度类（默认 `h-7`，约 208×28） |
| `KoFiButton`（export） | 20-38 | 徽标链接：`target="_blank"` + `rel="noopener noreferrer"`，hover 轻微放大 |

**备注**：图片带 `draggable={false}` / `select-none`，alt 与 title 均为 `Support me on Ko-fi`。

## `src/components/language-switch.tsx`
**职责**：顶栏语言切换下拉（English/中文），带搜索、旗帜图标与选中校验，切换后写入持久化配置。
**导出**：`LanguageSwitch`（另有导出的 `LanguageSwitchProps` 接口，以及导出的 `USFlag`、`CNFlag` 内联 SVG 组件）。
**主要依赖**：`react`、`react-dom`（`createPortal`）、`react-i18next`（`i18n`）、`@/components/ui/glass`（`GlassInput`）、`@/utils/configService`（`setConfig`）、`morphicons/react`（`MorphIcon`）、`lucide`（`ChevronDown`、`Check`）。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `USFlag`（export） | 12-26 | 美国国旗内联 SVG（`w-6 h-4`）；由 `LanguageSwitch` 渲染，OOBE 语言下拉间接复用 |
| `CNFlag`（export） | 28-40 | 中国国旗内联 SVG；由 `LanguageSwitch` 渲染，OOBE 语言下拉间接复用 |
| `LanguageSwitchProps`（export） | 42-45 | `{ compact?: boolean }`——`compact` 为真时仅显示旗帜、隐藏文字标签与下拉箭头（供折叠侧边栏使用） |
| `LanguageSwitch`（export） | 47-187 | 下拉切换组件，`compact` 默认 `false` |

**内部结构**：
- 43-49 行：`i18n`、开关/搜索状态、`wrapperRef`/`buttonRef`/`menuRef`、`dropdownPos` 浮层坐标。
- 51-57 行：硬编码语言列表（`en`/`zh`，含 `label`/`code`/`flag`）与当前选中项回退逻辑。
- 60-74 行：点击外部与滚动关闭浮层的 effect。
- 76-81 行：`handleLanguageChange`——`i18n.changeLanguage` + `setConfig("app.language", ...)` + 复位搜索。
- 83-87 行：`filteredLanguages` 按 label/code 过滤。
- 89-100 行：`handleToggle` 计算浮层初始位置（按钮下方 +4px，宽度取 `max(220, 按钮宽)`）。
- 103-118 行：渲染后按菜单实际高度/视口二次校准（下方放不下则翻到上方，左右各留 8px）。
- 120-178 行：渲染——触发按钮（123-136，旗帜 + 文案 + 旋转箭头）、portal 菜单（139-176，含搜索框 147-152、可滚动列表 154-173，选中项显示 `Check`）。

**备注**：无 `invoke`、无 `listen`、无 `emit`；配置键 `app.language`；window/document 事件：`mousedown`、`scroll`（capture）。语言列表当前仅 2 项且写死在组件内。

## `src/components/theme-switch.tsx`
**职责**：顶栏/侧边栏主题快捷切换按钮，只在浅色与深色之间切换（不进入「跟随系统」），与设置页通过 `themeChange` 事件双向同步。
**导出**：`ThemeSwitch`、`ThemeSwitchProps`。
**主要依赖**：`react`（`FC`）、`morphicons/react`（`MorphIcon`）、`lucide`（`Sun`、`Moon`）、`@/utils/configService`（`getConfig`、`setConfig`）、`@tauri-apps/api/event`（`emit`）、`@/utils/theme`（`applyThemeMode`、`isSystemDark` 及类型 `ThemeMode`）。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `ThemeSwitchProps`（export interface） | 8-10 | `className?: string` |
| `resolveEffective(mode)` | 13-16 | `system` 解析为当前实际生效的浅/深（旧 `getSystemDark` 已由 `@/utils/theme` 的 `isSystemDark` 取代） |
| `ThemeSwitch`（export） | 18-108 | 圆形切换按钮 |

**内部结构**：
- 19-21 行：`isMounted`、`themeMode`、`btnRef` 状态。
- 23-32 行：初始化——读 `theme_mode`、应用主题、置 `isMounted`。
- 35-44 行：监听 window `themeChange` 回读配置并应用（与设置页双向同步）。
- 47-56 行：`system` 模式下监听系统深浅变化，应用并 `emit("theme-changed", "system")`。
- 59-83 行：`toggleTheme`——解析当前有效模式，浅↔深切换，写 `theme_mode`、派发 `themeChange`、`emit("theme-changed", ...)`，再做 170ms 淡出 → 应用 → 40ms 淡入。
- 85-107 行：未挂载时渲染占位 `div`；否则渲染带 `Sun`/`Moon` 图标的按钮（含 `aria-label`）。

**备注**：`invoke`：无；`listen`：无；Tauri `emit`：`theme-changed`（52、66）；window 事件：监听 `themeChange`（42）、派发 `themeChange`（65）；配置键 `theme_mode`（读 25/37，写 64）。主题的浅/深应用函数与 `isSystemDark` 均来自 `@/utils/theme`（占位 `div` 注释里已没有本地 `applyThemeMode` 实现）。

## `src/components/game-launch-settings.tsx`
**职责**：游戏启动相关设置组（取消下载行为 / DX11 启动 / 下载线程数 / 断点续传 / 校验线程数 / 启动界面背景媒体）；这些字段由 `GameLaunchSettingsFields` 统一渲染，设置页与游戏行动面板的「游戏设置」弹窗共用。静默启动命令、`--dx11` 选项、Windows `.lnk` 快捷方式在独立弹窗 `QuickLaunchModal`；Steam 第三方游戏条目的参数调整再套一层独立弹窗 `SteamShortcutModal`。已不再支持 `--close-after-launch`（该开关与相关文案一并移除）。
**导出**：`GameLaunchSettings`、`GameLaunchSettingsFields`、`QuickLaunchModal`、`SteamShortcutModal`、`CANCEL_BEHAVIOR_KEY`、`VERIFY_THREADS_KEY`、`DOWNLOAD_THREADS_KEY`、`DOWNLOAD_RESUME_KEY`、`DX11_KEY`、`GAME_LAUNCH_SYNC_EVENT`、`readCancelBehavior`、`readVerifyThreads`、`readDownloadThreads`、`readDownloadResume`、`readDx11`、`persistGameLaunchSetting`、`setDx11Setting`。
**主要依赖**：`react`、`react-i18next`、`@tauri-apps/api/core`（`invoke` 读图标字节）、`@/components/ui/glass`（`GlassButton`、`GlassSwitch`、`GlassInput`）、`@/components/ui/slider`（`Slider`）、`@/components/ui/settings-row`（`SettingsDivider`）、`@/components/ui/modal`（`GlassModalCompound`）、`@/components/icons`（`TerminalIcon`/`ExternalLinkIcon`/`GamepadIcon`）、`@/stores/launcherMode`、`@/utils/launcherService`（静默启动 + Steam IPC）、`@/utils/configService`（`setConfig`）、`@/utils/platform`、`@tauri-apps/plugin-opener`。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `CANCEL_BEHAVIOR_KEY`（export） | 37 | localStorage 键 `launcher_cancel_behavior` |
| `VERIFY_THREADS_KEY`（export） | 38 | localStorage 键 `launcher_verify_threads` |
| `DOWNLOAD_THREADS_KEY`（export） | 39 | localStorage 键 `launcher_download_threads` |
| `DOWNLOAD_RESUME_KEY`（export） | 40 | localStorage 键 `launcher_download_resume` |
| `DX11_KEY`（export） | 41 | localStorage 键 `launcher_dx11` |
| `GAME_LAUNCH_SYNC_EVENT`（export） | 42 | window 事件名 `game-launch-settings-sync` |
| `readCancelBehavior()`（export） | 47-53 | 读取消行为，默认 `"ask"` |
| `readVerifyThreads()`（export） | 55-62 | 读线程数并夹取 1-32，默认 12 |
| `readDownloadThreads()`（export） | 64-78 | 读下载线程数并夹取 1-32，默认 8 |
| `readDownloadResume()`（export） | 80-86 | 读断点续传开关，默认 `true`（仅显式 `"false"` 时关闭） |
| `readDx11()`（export） | 88-94 | 读 DX11 开关，默认 `false` |
| `persistGameLaunchSetting(key, value)`（export） | 96-101 | 写 localStorage 并广播 `GAME_LAUNCH_SYNC_EVENT` |
| `setDx11Setting(value)`（export） | 104-107 | DX11 开关：写 localStorage（界面同步）+ `setConfig("launcher_dx11", value)`（后端静默启动读取） |
| `GameLaunchSettingsFields`（export） | 113-354 | 共享设置字段（取消下载行为 / DX11 / 下载线程数 / 断点续传 / 校验线程数 / 背景媒体，分隔线分隔）；监听同步事件与 `subscribeGameBgMode`，任意一处修改立即广播 |
| `GameLaunchSettings`（export） | 360-394 | 设置页分区：`GameLaunchSettingsFields` + 静默启动入口（打开 `QuickLaunchModal`） |
| `QuickLaunchModal`（export） | 399-636 | 独立弹窗；props：`onClose: () => void`；左栏「启动选项」只剩 DX11 一个 `GlassSwitch` |
| 命令加载 effect | 409-430 | `syncSilentLaunchConfig()` 同步游戏路径/渠道/DX11 到 app config，再取基础命令（`baseCommand`） |
| `dx11` state | 402 | 从 `readDx11()` 初始化；监听 `GAME_LAUNCH_SYNC_EVENT`（432-436）；切换调用 `setDx11Setting`（444-447） |
| 派生 `launchCommand` | 440-442 | `baseCommand` + 开启时追加 ` --dx11` |
| `handleCopyCommand` | 449-466 | 复制当前命令到剪贴板；成功仅触发 icon morph（Copy→Check）3 秒；失败经 `addMessage`（warn，tag `quick-launch-command`） |
| `handleCreateShortcut` | 468-500 | `createGameShortcut({dx11})`；成功后消息带「打开所在文件夹」动作 |
| `SteamShortcutModal` 挂载 | 634 | 由 `steamOpen` 控制，`onClose` 只关闭该子弹窗（父弹窗保持打开） |
| `IconPreview`（私有） | 639-672 | 用 `invoke("read_image_file")` 读 `.ico` 字节并转 blob URL 预览；失败回退 `GamepadIcon` 占位 |
| `SteamShortcutModal`（export） | 682 起 | Steam 条目参数弹窗；props：`onClose: () => void`（见下） |

**`SteamShortcutModal` 内部结构**：
- 挂载时 `syncSilentLaunchConfig()` → `getSteamShortcutDefaults()` 填充全部默认值；加载失败进消息队列（tag `quick-launch-steam`）。
- 字段：①「名字」`GlassInput`（默认「明日方舟：终末地」）；②「图标」左侧预览 + 路径文本（附一行说明：已从 `Endfield.exe` 提取 / 提取失败已回退 exe / 未找到游戏需自选）+ 右侧「选择…」（`pickSteamIcon`）、「从 exe 提取…」（`pickSteamIconSource` → `extractSteamIcon`）；③「DX11」`GlassSwitch`，切换同时写 localStorage 与后端配置；④分隔线后是 Overlay 提示区（按后端 `is_elevated` 选 `steam_overlay_hint` 或 `steam_overlay_hint_elevated`）+ 两个复选框：「创建以管理员身份启动 Steam 的快捷方式」（勾选后提交时弹保存对话框）、「将开始菜单中的 Steam 提升为管理员运行」（`start_menu_shortcut_count` 为 0 时禁用并显示 `*_none` 文案）。
- 提交：`addSteamShortcut({name, iconPath, dx11, createAdminShortcut, elevateStartMenu})` → 成功消息 `steam_created_title/body`（提示重启 Steam），有 `admin_shortcut` 时附带「打开所在文件夹」动作，然后 `onClose()`；失败进消息队列。
- backdrop `z-[320]`（高于父弹窗的 `z-[300]`），容器 `size="md"`。

**内部结构**（`QuickLaunchModal`）：
- Body 为左右两栏：左栏（`sm:w-56`，`justify-center items-center text-center`，右侧竖分隔线）顶部为「启动选项」小标题（`launch_options`），其下只剩 DX11 开关（标题/描述 + `GlassSwitch`）；右栏由 `divide-y` 在板块间划分割线，每个板块以左侧图标开篇——①「启动命令」（`TerminalIcon`）：单行截断（`truncate`）的 code 条 + 条内右端复制按钮为同一 `MorphIcon`（`Copy`/`Check` 间切换，成功保持 3 秒）；②「Windows 快捷方式」（`ExternalLinkIcon`）；③「Steam 第三方游戏」（`GamepadIcon`），按钮改为打开 `SteamShortcutModal`（不再直接执行添加）。所有完成/失败反馈进全局消息队列。backdrop `z-[300]`，容器 `size="lg"`。
- 两个打开入口：设置页「静默启动」区块内按钮，以及游戏行动面板汉堡菜单的「游戏设置」项。
- `.lnk` 与 Steam 条目的启动命令为 `--silent --launch-game`，按开关追加 `--dx11`；游戏目录、渠道与 DX11 设置同步到后端 `ConfigService`。

**备注**：通过 `launcherService` 调用 `get_game_launch_command` / `create_game_shortcut` / `steam_shortcut_defaults` / `pick_steam_icon` / `pick_steam_icon_source` / `extract_steam_icon` / `add_steam_shortcut`，并用 `set_config` 同步 `launcher_install_path` / `launcher_channel` / `launcher_dx11`；图标预览额外 `invoke("read_image_file")`。剪贴板使用浏览器 Clipboard API。localStorage 键：`launcher_cancel_behavior`、`launcher_verify_threads`、`launcher_download_threads`、`launcher_download_resume`、`launcher_dx11`、`launcher_install_path`、`launcher_channel`；window 事件：`game-launch-settings-sync`。下载线程数与断点续传由下载调用方（`game-action-panel.tsx`）在发起安装/预下载时读取并透传后端。文案位于 `settings.game_launch.*` 与 `launcher.*`。**DOM 锚点**（供 `settings-nav.tsx` 索引跳转）：`settings-cancel-behavior`、`settings-dx11`、`settings-download-threads`、`settings-download-resume`、`settings-verify-threads`、`settings-bg-media`、`settings-silent-launch`。`GameLaunchSettingsFields` 与游戏行动面板的「游戏设置」弹窗共用同一份字段（因此也带同名 id），但两者分处不同路由（设置页 / 仪表板），不会同时挂载，`document.getElementById` 不会取错。

## `src/components/in-app-browser.tsx`
**职责**：应用内嵌浏览器覆盖层——玻璃工具栏（后退/前进/刷新/外部打开/地址栏/关闭）+ **窗口控制组**（最小化/最大化-还原/关闭，接管被覆盖的标题栏）+ 加载进度条 + **原生子 Webview**（Tauri `new Webview()`，用于加载被 `X-Frame-Options` / CSP 禁止内嵌的站点），非 Tauri 环境降级为沙箱 `iframe`。开合与地址由 `@/stores/inAppBrowser` 状态驱动。
**导出**：`InAppBrowser`。
**主要依赖**：`react`、`react-i18next`、`@tauri-apps/api/core`（`isTauri`/`invoke`）、`@tauri-apps/api/webview`（`Webview`）、`@tauri-apps/api/dpi`（`LogicalPosition`/`LogicalSize`）、`@tauri-apps/api/window`（`getCurrentWindow`）、`@tauri-apps/api/event`（`listen`）、`@tauri-apps/plugin-opener`（`openUrl`）、`@/utils/logger`、`@/utils/configService`（`getConfig`）、`@/components/close-confirm-dialog`、`@/components/ui/app-icon`（`MinimizeIcon`/`MaximizeIcon`/`RestoreIcon`/`CloseIcon`）、`@/components/icons`（`ExternalLinkIcon`）、`@/stores/inAppBrowser`（`isBrowserOpen`、`getInAppBrowserUrl`、`getInAppBrowserInject`、`closeInAppBrowser`、`subscribeInAppBrowser`）、`@/utils/browserViewService`（`browserGoBack`/`browserGoForward`/`browserReload`/`browserNavigate`/`browserCurrentUrl`/`browserEval`、`BrowserPageLoadPayload`）、`@/utils/sklandWebAuthService`（`isSklandWebUrl`、`injectSklandWebSession`）。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `WEBVIEW_LABEL_PREFIX` | 41 | 子 Webview label 前缀，后端 `on_page_load` 按此前缀过滤转发事件 |
| `webviewSeq` | 44 | label 递增序列，避免新旧实例撞 label |
| `TOOLBAR_MIN_HEIGHT` | 52 | `h-11` 逻辑像素兜底下限 |
| `WEBVIEW_BACKGROUND` | 62 | 创建参数里的原生层底色（RGBA 元组，白色不透明）：未绘制区须与站点色调一致，否则深色底配深色字不可读 |
| `originOf` | 71-77 | 取 URL 的 origin（非法 URL 返回 `null`），注入脚本的目标源比对 |
| `WebviewHandle`（接口） | 65-69 | `{ webview, settled }`；`settled` 在 `tauri://created` / `tauri://error` 任一落定后 resolve |
| `InAppBrowser`（export） | 79-767 | 无 props；未打开时返回 `null` |

**内部结构**：
- 86-101 行：`containerRef`（占位容器）、`toolbarRef`（玻璃工具栏，用于量出原生层不得越过的下沿）、`handleRef`（Webview 句柄）、`pendingInjectRef`（`{ script, origin } | null` 待注入脚本）、`sklandInjectedRef`（已注入过森空岛登录态的 label）、`iframeRef`（降级分支）。
- 106-135 行：窗口控制状态 `isMaximized`，`checkMaximizedState` 读 `getCurrentWindow().isMaximized()`，并监听 `tauri://resize` / `tauri://move` 同步图标。
- 137-143 行：读配置键 `close_action`（`ask`/`minimize_to_tray`/`close`），并查询 `isTrayAvailable()` 决定是否允许「最小化到托盘」。
- 145-196 行：`handleWindowMinimize` → `invoke("minimize_window")`；`handleWindowMaximize` → `invoke("toggle_maximize_window")` + 100ms 后 `checkMaximizedState`；`handleWindowClose` 在托盘不可用（`isTrayAvailable()` 为 false）时直接 `invoke("app_quit")`，否则按 `closeAction` 分支（`ask` → 弹 `CloseConfirmDialog`，否则 `minimize_to_tray` / `app_quit`）。
- 217-265 行：store 订阅。关闭分支先清 `pendingInjectRef` 再 hide；打开/跳转时按 `getInAppBrowserInject()` + `originOf(url)` 刷新 `pendingInjectRef`；已打开且换 URL 走 `navigateHandle`（就地导航，保留实例与浏览历史）；已打开且**同 URL 重开**（不再触发 page-load）则直接 `browserEval` 注入兜底（脚本幂等，成功即清 ref）。
- 286-304 行：`measureBounds`——**创建与同步共用的唯一测量入口**，用 `getBoundingClientRect()` 换算逻辑坐标，并把 y 钳制在工具栏下沿之上（`Math.max(rect.top, toolbarBottom)`）。原生子 Webview 永远画在 DOM 之上、z-index 无效，一旦它的 y 落进工具栏区域，工具栏就直接看不见，所以宁可底部少画几像素也不越线；量不到工具栏时退回 `TOOLBAR_MIN_HEIGHT` 硬下限而非不裁剪。
- 306-324 行：`syncBounds`——把 `measureBounds` 的结果写回 `setPosition`/`setSize`，并 debug 记录实际矩形（工具栏遮挡类问题的唯一线索）。
- 333-376 行：`createWebview`——`new Webview(getCurrentWindow(), label, { url, ...measureBounds(), backgroundColor, focus: false })`，并把 `once("tauri://created"/"tauri://error")` 包成 `settled`。`focus: false` 避免原生层夺走主窗口焦点导致工具栏按钮点不动。
- 387-409 行：`destroyWebview`——先等 `settled` 再 `close()`，防止创建未完成时关闭失败泄漏原生层；带实例身份校验，异步竞态下不误关新实例。
- 417-439 行：生命周期 effect——`isOpen` 转 true 即 `createWebview(urlRef.current)`（**同步创建**，不等任何网络）；转 false（关闭/挂起）销毁；`ResizeObserver` + `window resize` 双通道同步尺寸。森空岛登录态不在这里注入：WebView2 只允许在页面自己所在 host 上写域内 cookie，创建前无从下手，改由下方 page-load 的 `finished` 分支处理。
- 441-447 行：`loading` 变化时再同步一次。loading 条是占位容器的**兄弟节点**，出现/收起会改变容器的 `top`；`ResizeObserver` 只在尺寸变化时触发，位置变化不触发，故显式补一次。
- 449-501 行：`listen("browser://page-load")` 驱动 loading 与地址栏回填，并在 `started`/`finished` 两个时机各 `syncBounds()` 一次（加载完成时布局可能已变化：loading 条收起、页面撑出滚动条）；`finished` 时若 `pendingInjectRef` 的 origin 与事件 URL 匹配，则清空 ref 并 `browserEval` 执行一次性注入脚本（如云端网页登录态）；随后若 `isSklandWebUrl(payload.url)` 且该 label 未处理过（`sklandInjectedRef`），记下 label 并 `void injectSklandWebSession(payload.label)`——后端在页面里写 cookie、回读确认后自动刷新一次。
- 503-517 行：`syncUrlFromWebview` 在地址栏点击时回读真实地址（补 SPA `pushState` 不触发 on_page_load 的盲区）。
- 519-583 行：`handleBack`/`handleForward`/`handleRefresh`/`handleOpenExternal`（非 Tauri 回落到 `iframe.contentWindow`）。
- 585 行：`!isOpen` 时返回 `null`。
- 587-606 行：根节点 `fixed inset-0 z-[400] flex flex-col`（**不是 portal**，直接铺满视口；`fixed` 而非 `absolute` 见下方挂载约束）。
- 610-734 行：玻璃工具栏（`ref={toolbarRef}`）。**布局保持在 Webview 区域之外**（原生层会覆盖 DOM），空白区即窗口拖拽区（`data-tauri-drag-region="deep"`，按钮由 Tauri `drag.js` 自动排除，地址栏等容器显式 `data-tauri-drag-region="false"`）；不用 `-webkit-app-region`，它在 WebKitGTK（Linux 发行版）上不生效。窗口控制组在 `isTauri()` 时渲染。
- 736-740 行：`loading` 时的顶部脉冲进度条。
- 742-758 行：占位容器 `div ref={containerRef}`；`!isTauri()` 时在容器内渲染降级 `iframe`（`sandbox="allow-same-origin allow-scripts allow-popups allow-forms allow-modals allow-downloads"`，`onLoad` 关闭 loading）。
- 759-765 行：`CloseConfirmDialog`（浏览器自带的关闭确认，backdrop 提到 `z-[410]`）。

**备注**：`invoke` 命令（见 [../backend/commands.md](../backend/commands.md)）：`browser_go_back`、`browser_go_forward`、`browser_reload`、`browser_navigate`、`browser_current_url`、`browser_eval`（经 `@/utils/browserViewService` 包装）、`browser_set_skland_session`（经 `@/utils/sklandWebAuthService`，在森空岛页面首屏完成后于页面内写 cookie 并刷新）；窗口控制走 `minimize_window`、`toggle_maximize_window`、`minimize_to_tray`、`app_quit`；`listen` 事件：`browser://page-load`（后端 `lib.rs` 的 `on_page_load` 桥接）；配置键：`close_action`；无 `postMessage` 依赖。开合状态与待注入脚本来自 `@/stores/inAppBrowser` 的订阅；注入仅在目标源首次 `finished` 时执行一次（或同 URL 重开时直接 eval 兜底），脚本须自身幂等（先比对再写）。森空岛地址（`*.skland.com`）**不走 `pendingInjectRef` 脚本注入**：组件只把 label 交给 `injectSklandWebSession`，cookie 字符串由后端组装（含 `encodeURIComponent` 后的 cred），凭据不经过前端；这条路必然多一次刷新（首屏以未登录渲染），是 WebView2 域内 cookie 只能页面内写的直接代价。关闭浏览器时 `sklandInjectedRef` 无需清理——label 每次创建都是新的。地址栏导航不改写浏览器 history（仅 store + Webview）。**层级取舍**：浏览器自身是 `z-[400]`，高于普通弹窗（`z-[100]`）/ 抽屉（`z-[200]`）/ 启动设置（`z-[320]`），低于 tooltip（`z-[9000]`）、消息浮窗（`z-[10005]`）、更新弹窗（`z-[10010]`）、图片查看器（`z-[10020]`）；但原生子 Webview **永远画在 DOM 之上**，`z-index` 对它无效，所以浏览器打开期间这些浮层即使 z 更高，只要落在 Webview 矩形内仍会被原生层盖住，属已知取舍（工具栏这一类 DOM 部件则靠 `measureBounds` 把 Webview 的 y 钳在工具栏下沿之下，不会互相遮挡）。

> ⚠️ **本组件必须挂在三个前台分支之外**（`layouts/dashboard.tsx` 里 `<DashboardShell>` 的**外面**，即 `DashboardLayout` 的 fragment 中）。它不是 portal，而是 `fixed inset-0 z-[400]` 的普通覆盖层。两条独立的要求：
>
> 1. **不能放进任何一个 early-return 分支**。`DashboardShell` 里森空岛 / 游戏 / 数据三个分支各自 `return` 整页，谁先命中谁返回、后面的内容不求值；挂进分支里就等于「只有那个前台点链接才有反应」，其它前台调 `openInAppBrowser` 只静默改掉 store、界面毫无变化（实际事故：`129a4ce` 把森空岛分支插在 game 分支之前，森空岛前台从此没有内置浏览器，作者主页简介里的链接全部点不动）。
> 2. **不能挂在带 `transform` 的容器里**：原生子 Webview 按视口坐标贴图，会被祖先的推移位移带偏；也不能套进带 `zIndex` 的页面层 —— 那样 `z-*` 只在该层内部排序、对外只表现为父层的 `z-index`（推移时 0/1），根层的标题栏右侧区（`z-20`）就会压住整条工具栏，浏览器自带的关闭按钮正好落在铃铛那一格，点 × 打开的是消息面板、浏览器关不掉。
>
> `z-[400]` 是为了从弹窗/抽屉里调起时（账号详情 `CustomModal` 是 `z-[100]`、启动设置 `z-[320]`、各类 alert `z-[300]`）不被压死 —— 原先的 `z-40` 会让工具栏看不见也关不掉。上限避开 `tooltip z-[9000]` / 下拉 `z-[9999]` / 消息面板 `z-[10005]` / 更新弹窗 `z-[10010]` / 图片查看器 `z-[10020]`。`components/close-confirm-dialog.tsx` 的 backdrop 相应提到 `z-[410]`，两个值必须同步改。

> ⚠️ 窗口控制必须走 app command（`minimize_window` / `toggle_maximize_window`），**不能**改用 `plugin:window|*` 前端 API：后者受 capability 作用域约束（子 webview 会继承 `main` 的 ACL），且 `is-maximized` 等 getter 在本项目 capability 下未授权（实测报 `window.is-maximized not allowed`）。app command 不经 capabilities 授权，行为稳定。

## `src/components/tray-panel.tsx`
**职责**：系统托盘悬浮面板——头部右上角展示**游戏账号等级**徽标，下方是当前用户的头像/昵称/理智（含自然回复倒计时）、每日活跃、每周事务、通行证五项数据，并提供「显示窗口」「退出」两个操作。视觉与主界面统一：`glass-native` 原生磨砂层（背景真透明、不再叠 CSS blur）、主题色圆点 + 全大写字距品牌标题、`glass` 风格的细进度条、`MorphIcon` 图标、全量 i18n 文案。
**导出**：`TrayPanel` 。（内部组件 `MetricRow`、`Avatar` 不导出）
**主要依赖**：`react`（`useCallback`/`useEffect`/`useMemo`/`useState`）、`react-i18next`、`@tauri-apps/api/core`（`invoke`）、`@tauri-apps/api/window`（`getCurrentWindow`）、`@tauri-apps/api/event`（`listen`）、`@/utils/imageLoader`（`Img`）、`@/utils/logger`、`@/utils/theme`（`loadTheme`）、`@/utils/trayService`（`TrayUserInfo` 类型）、`morphicons/react`（`MorphIcon`）、`morphicons`（`IconInput` 类型）、`lucide`（`ArrowUpRight`、`CalendarDays`、`CircleUserRound`、`Power`、`Ticket`、`Trophy`、`Zap`）。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `TrayUserInfo`（type import） | 9 | 不再在本文件声明，直接从 `@/utils/trayService` 复用，与后端 `tray.rs` 的 `TrayUserInfo` 保持单一来源 |
| `STAMINA_REFILL_SECONDS` | 23 | 432（6 分钟/点），与 `cards/account-progress` 的 `REFILL_INTERVAL` 一致 |
| `pad2` / `formatCountdown` | 25 / 30 | 秒数 → `HH:MM:SS`；`formatCountdown` 取代了旧的 `formatRecoveryTime`（旧实现返回 `"已满"` 中文字面量） |
| `clampPercent(value, max)` | 38 | 进度百分比，`max<=0` 时返回 0 |
| `MetricRow`（内部组件） | 47-102 | props：`icon: IconInput`、`label`、`current`、`max`、`hint?`、`valueText?`；图标胶囊 + 标签 + 数值 + 细进度条（满值时转 success 色） |
| `Avatar`（内部组件） | 105-134 | props：`src`、`alt`、`className`；图片失败时回退为首字母，不留空洞 |
| `TrayPanel`（export） | 136-384 | 面板主体，无 props |
| 理智推算 `stamina`（`useMemo`） | 195-234 | 用 `maxTs` + 432s 速率实时回算当前理智与「回满 / 下次回复」倒计时，而非停留在上次同步的静态值 |

**内部结构**：
- 137-139 行：`userInfo`、每秒 tick 的 `now`。
- 141-148 行：`loadUserInfo`——`invoke<TrayUserInfo | null>("get_tray_user_info")`，失败走 `logger.warn`。
- 150-182 行：mount effect——初始加载、`listen("tray-user-info-updated")` 更新数据、`getCurrentWindow().onFocusChanged`（获得焦点时刷新时间基准并重拉数据 + `loadTheme()`，失焦即 `win.hide()`）、1 秒定时器；清理时依次解绑。
- 184-189 行：派生值（`hasUser`、`accountLevel`（右上角徽标）、`maxStamina`/`maxTs`）；236-241 行：每日/每周/通行证当前与上限。
- 243-254 行：`handleShowMain`——`invoke("show_main_window")`，失败记日志并隐藏自身窗口。
- 256-262 行：`handleQuit`——`invoke("app_quit")`，失败记日志（旧实现回退调用不存在的 `getCurrentWindow().app.exit(0)`，已移除）。
- 264-383 行：渲染——品牌头部（主题色圆点 + `tray.title` + **账号等级徽标** 277-281）、用户概览（头像/昵称/理智倒计时/大号理智数字 285-313）、四个 `MetricRow`（理智 316-328、每日活跃 329-334、每周事务 335-340、通行证 341-346）、未选用户空状态（350-362）、底部操作区（显示窗口 367-373、退出 374-380）。

**备注**：
- `invoke` 命令：`get_tray_user_info`、`show_main_window`、`app_quit`。
- `listen` 事件：`tray-user-info-updated`（payload 为 `TrayUserInfo`）。
- 窗口事件：`getCurrentWindow().onFocusChanged`（获得焦点刷新、失焦隐藏）。
- **右上角徽标显示 `accountLevel`（游戏账号等级，来自 `char_detail` 的 `base.level`），不是通行证等级**；通行证等级只在下方 `tray.battle_pass` 那一行 `MetricRow` 里以 `bpCurLevel/bpMaxLevel` 呈现。徽标条件是 `hasUser && accountLevel > 0`，取不到等级时不显示，避免误呈现「等级 0」。数据由 `src/utils/trayService.ts` 组装。
- 无 `emit`、无配置键；文案全部走 i18n 命名空间 `tray.*`（`tray.title`/`stamina`/`daily_activity`/`weekly`/`battle_pass`/`level`/`full`/`recover_in`/`next_refill`/`no_user`/`no_user_hint`/`show_window`/`quit`），已不再硬编码中文。
- 主题色 / 玻璃清晰度由入口 `src/tray-panel.tsx` 统一注入（见 [entry_and_app.md](entry_and_app.md)），组件内只用语义化 token（`bg-primary`、`bg-default-100` 等），因此会跟随用户的自定义主题色。
- **透明策略**：窗口本身启用系统级 Acrylic（`lib.rs::create_full_windows` 的 `.effect(Effect::Acrylic)`），桌面磨砂由系统负责；面板根节点用 `.glass-native`（`backdrop-filter: none`），只压一层 `--surface` 渐变做可读性补偿，避免「模糊的模糊」把文字糊掉。窗口不设 `.shadow(true)`，否则透明边缘会出现灰色底板；托盘页 `html[data-window="tray-panel"]` 同时去掉 `body` 默认的 `rgba(255,255,255,.33)` 底色。
- **透明度**：托盘面板的 `.lg-native` 渐变不透明度已固化为静态 CSS 值（Liquid Glass 重构移除了旧的 `glass_clarity` 运行时链路）。面板每次获得焦点时调一次 `loadTheme()` 重读主题（模式 + 主题色），因此改完设置再弹出即生效；主窗口切换主题仍会 `emit("theme-changed")`，面板开着时实时跟随。
- 面板尺寸须与 `src-tauri/src/lib.rs::create_full_windows` 的 `inner_size(288, 376)` 保持一致；`tray.rs` 的 `PANEL_WIDTH`/`PANEL_HEIGHT` 仅作为取不到真实窗口尺寸时的定位回退。

## `src/components/update-dialog.tsx`
**职责**：应用更新对话框——打开时检查更新（或恢复进行中的下载状态），展示当前/最新版本、更新渠道、发布日期与 Markdown 风格更新日志，并提供下载按钮与进度提示。Android 下载完成后调用系统安装器，用户需在系统界面手动确认。**挂载在全局宿主 `UpdateDialogHost`（`provider.tsx`）**，不由设置页拥有。
**导出**：`UpdateDialog`（`UpdateDialogProps` 接口定义于同文件 21-24 行但未加 `export`，仅在文件内可见）。
**主要依赖**：`react`、`react-i18next`、`@/components/ui/button`（`GlassButton`）、`@/components/ui/modal`（`GlassModalCompound`）、`@/components/ui/skeleton`（`GlassSkeleton`）、`@/utils/platform`（`isAndroidApp`）、`@/utils/updateService`（`checkForUpdate`、`downloadUpdate`、`getChannel`、`getCurrentUpdateInfo`、`getIsDownloading`、`hasPendingAndroidApk`、`retryAndroidInstall`、`UpdateCheckResult`、`ChangelogStatus`、`UpdateChannel`）。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `UpdateDialogProps`（interface） | 21-24 | `isOpen: boolean`、`onOpenChange: (open: boolean) => void` |
| `UpdateDialog`（export） | 26-382 | 对话框主体 |

**内部结构**：
- 27-33 行：`result`、`isChecking`、`isDownloading`、`changelogStatus`、`changelog`、`channel`（默认 `"stable"`）状态。
- 36-82 行：`isOpen` 变化时的 effect——下载中则用 `getIsDownloading()`/`getCurrentUpdateInfo()` 恢复状态并补拉日志（42-61）；否则执行 `checkForUpdate()` 并用 `cancelled` 标记防止竞态（63-81）。
- 84-92 行：`handleDownload`——调用 `downloadUpdate()`，`finally` 复位 `isDownloading`。
- 94-98 行：`handleClose`。
- 100-103 行：`handleStopDownload`。
- 107 行：`canRetryInstall`——Android 且 `hasPendingAndroidApk()` 为真时，Footer 主按钮改为「重新安装」。
- 109-119 行：`handleRetryInstall`——调用 `retryAndroidInstall()`，成功即关闭对话框。
- 121-204 行：`renderChangelog`——`loading` 显示骨架屏、`failed`/`unavailable` 显示警告条、`success` 按行渲染 `#`/`##`/`- ` 层级。
- 206-276 行：`renderVersionInfo`——检查中显示骨架；有更新时展示当前版本、最新版本、渠道、发布日期四格。
- 278-379 行：`GlassModal` 结构——Android 可用更新且尚未下载时提示系统安装器将打开、需手动确认；Footer 下载中显示「停止下载」，否则「稍后」+「下载更新」（已缓存 APK 时为「重新安装」）。
- 281-284 行：`onOpenChange` 直接透传（下载中点「停止下载」会先停止下载再关闭；仅关闭对话框不中断已发起的下载任务）。
- **层级**：`GlassModal.Backdrop` 用 `z-[10010]`，必须高于消息面板（`AppInfoDrawer` 的 `z-[200]`/`[210]`）与标题栏未读气泡（`z-[10005]`）。入口之一是消息中心的「立即更新」，层级低了弹窗会被消息面板盖住，表现仍像"点了没反应"。

**备注**：本文件不直接 `invoke`/`listen`/`emit`，也不直接读写配置键——所有 Tauri 交互（含更新检查/下载/渠道/APK 安装重试）封装在 `@/utils/updateService`。window 事件：**本身不监听**，由宿主 `UpdateDialogHost` 监听 `openUpdateDialog` 并置 `isOpen`。i18n 键：`settings.update.update_available/checking/current_version/latest_version/channel/release_date/changelog_failed/downloading/downloading_install/later/download_update/stop_download/android_install_hint/android_install_retry`、`settings.update_channel.stable/preview`。

## `src/components/update-dialog-host.tsx`
**职责**：应用更新对话框的**全局宿主**——监听 window 事件 `openUpdateDialog`，据此控制 `UpdateDialog` 的 `isOpen`。两个入口共用它：设置页「更新到 vX」按钮（经 `updateService.openUpdateDialog()` 派发）与消息中心「立即更新」动作。
**导出**：`UpdateDialogHost`。
**主要依赖**：`react`（`useState`/`useEffect`/`useCallback`）、`@/components/update-dialog`（`UpdateDialog`）、`@/utils/platform`（`isMobileApp`、`isAndroidApp`）。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `UpdateDialogHost`（export） | update-dialog-host.tsx:26 | 平台门控 `supportsUpdateChecks = !isMobileApp() \|\| isAndroidApp()`（与设置页同语义）；不满足时不监听、不渲染 |
| `openUpdateDialog` 监听 | update-dialog-host.tsx:31-38 | `window.addEventListener("openUpdateDialog", () => setIsOpen(true))`，卸载时移除 |

**备注**：**必须挂在 `provider.tsx`，不能放回 `pages/settings.tsx`**。路由是逐页挂载 `DashboardLayout` 的，设置页为 `lazy` 加载且离开即卸载；早先 `UpdateDialog` 与监听都写在设置页里，于是首页/其他页点消息里的「立即更新」时事件无人接收，按钮完全没反应。window 事件：监听 `openUpdateDialog`。

## `src/components/announcement-host.tsx`
**职责**：urgent 运营公告的**全局弹窗宿主**——订阅 `@/utils/announcementService` 的 urgent 队列，逐条以 `GlassModal` 强弹（不可点遮罩关闭，Esc/「我知道了」均计为已读并出队）。
**导出**：`AnnouncementHost`。
**主要依赖**：`react`（`useSyncExternalStore`）、`react-i18next`、`@/components/ui/glass`（`GlassModal`/`GlassButton`）、`@/components/icons`（`MegaphoneIcon`）、`@/components/plugin-readme`（`PluginReadme`）、`@/utils/announcementService`。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `AnnouncementHost`（export） | announcement-host.tsx:19 | 队列为空时返回 `null`；`current = queue[0]` 逐条展示 |
| 弹窗结构 | announcement-host.tsx:29-52 | `GlassModal.Backdrop isDismissable={false} z-[105]` → `Container size="md"` → Header（Megaphone + 标题）/ Body（`PluginReadme` 渲染 Markdown 正文）/ Footer（`announcements.got_it` 确认） |

**备注**：挂在 `provider.tsx`（与 `UpdateDialogHost` 同级）。`onOpenChange(false)`（Esc）同样调用 `acknowledgeUrgent` 计已读。正文为 Markdown，`PluginReadme` 内链接点击走应用内浏览器（`openInAppBrowser`）。i18n 键：`announcements.got_it`。数据与已读逻辑见 [`utils_services_b.md`](utils_services_b.md#srcutilsannouncementservicets)。

## `src/components/system-resource-settings.tsx`
**职责**：全局设置页「系统资源卡片」分区，配置新增系统资源卡片/卡片组时的默认值。
**导出**：`SystemResourceSettings`。
**主要依赖**：`@/utils/systemResourceService`（`getSystemResourceDefaults`/`setSystemResourceDefaults`）、`@/types/system-resource`（`METRIC_ORDER`/`METRIC_CATALOG`/`REFRESH_PRESETS`/`DEFAULT_SYSTEM_RESOURCE_DEFAULTS`）、`@/components/cards/system-resource/color-picker`（预设/自定义色）、`@/components/ui/{settings-row,glass}`。

**配置项**：默认刷新频率、默认单位制式、默认精度、**默认自动翻页间隔**、默认告警阈值（warn/critical）、默认是否显示曲线、默认主题色（预设色/自定义色）、默认卡片组模板（指标多选）。任一改动即时 `setSystemResourceDefaults(patch)` 写入配置键 `system_resource_defaults`。（卡片尺寸由卡片自身的三档预设决定，不再作为全局默认值。）

**备注**：新增卡片/卡片组时由 `dashboard.tsx` + `buildDefaultCardSettings` 读取该配置键；卡片级配置可覆盖全局默认值。i18n 键：`settings.system_resource.*`，选项文案复用 `card:system_resource_*`。**DOM 锚点**：`settings-sys-refresh` / `-unit` / `-rotate` / `-precision` / `-thresholds` / `-sparklines` / `-accent` / `-template`（每项包住整行）。

## `src/components/todo-settings.tsx`
**职责**：全局设置页「To-Do 卡片」分区。
**导出**：`TodoSettings`。
**主要依赖**：`@/utils/todoDefaults`（`getTodoDefaults`/`setTodoDefaults`）、`@/types/todo`（`DEFAULT_TODO_DEFAULTS`/`TODO_COLORS`/`TODO_ICONS`）、`@/components/cards/todo/todo-icon`（图标标识渲染）、`@/components/ui/{settings-row,glass}`。

**配置项**：默认排序方式、默认是否隐藏已完成、默认优先级体系（是否启用）、默认是否开启截止时间、默认卡片颜色、默认图标；写入配置键 `todo_defaults`。

**备注**：**DOM 锚点**：`settings-todo-sort` / `-hide-completed` / `-priority` / `-due` / `-color` / `-icon`（每项包住整行）。
