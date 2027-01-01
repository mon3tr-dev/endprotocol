# 设置页与开发者页 — 文件功能参考

> 逐行精读源码生成。行号基于当前工作区版本，仅用于快速定位。

## `src/pages/settings.tsx`
**文件职责**：应用「设置」路由页（`/settings`）的全部 UI 与状态管理。呈现通用偏好、外观、开发者模式开关、更新与关于信息，并负责把偏好写入配置服务（`configService`）或后端状态，附带三个确认对话框与更新对话框；Windows 额外显示游戏启动设置卡，macOS/Linux 隐藏该卡。
**导出**：`export default function SettingsPage()`（settings.tsx:43），仅此一个导出。
**主要依赖**：`react-i18next`（`useTranslation`）、`@/components/ui/glass`（GlassAlertDialog/GlassButton/GlassCard/GlassSelect/GlassSkeleton/GlassSwitch）、`@/components/game-launch-settings`（`GameLaunchSettings`）、`@/components/appearance-settings`（`AppearanceSettings`）、`react`（useState/useEffect/useRef/useCallback）、`react-dom`（`createPortal`）、`react-router-dom`（`useNavigate`，插件设置页跳转）、`@/plugins/registry`（`usePluginPages`）、`@/plugins/iconResolver`（`resolvePluginIcon`）、`@/plugins/types`（`resolveLocalized`、`PluginPageDefinition`）、`@/utils/appInfoService`（`APP_CODENAME` 项目版本代号，以及 `getAppVersion`/`getTauriVersionSafe`/`getAppIdentifier`，三个函数永不 reject、IPC 失败时退回构建期常量）、`@/utils/configService`（`getConfig`/`setConfig`）、`@/utils/roleDetailService`、`@/utils/trayService`（`setTrayUser`）、`@/components/ui/settings-row`（`SettingsDivider`）、`@/utils/updateService`（`fetchRemoteVersion`/`getRemoteVersion`/`subscribeRemoteVersion`/`getChannel`/`setChannel`/`getSource`/`setSource`/`initializeChannel`）、`@/components/ui/global-alert`（`pushGlobalAlert`）、`@/utils/platform`（`isWindowsPlatform`）。**注意：本页不再 import `@/components/update-dialog`** —— 更新弹窗由全局 `UpdateDialogHost` 承担，本页只通过 `updateService.openUpdateDialog()` 派发事件。

> 托盘相关的 `invoke`（`set_tray_user`/`update_tray_user_data`）与 `roleDataService.queryData` 组装已迁到 `@/utils/trayService`（见 [utils_services_a.md](utils_services_a.md)），本文件因此不再直接依赖 `@tauri-apps/api/core` 与 `@/utils/roleDataService`；账号列表只在 `loadConfig` 里动态 `import("@/utils/accountService")`。

### 布局与设置导航
页面布局由「8 张卡片顺序铺下的长列表」改为**导航 + 单列内容**：

宽屏（`lg+`）是**满高、只有右侧卡片列滚动**的结构 —— 标题与左侧分区栏都不跟随滚动：

```
根容器  mx-auto flex flex-col lg:h-full            ← 高度取自 <main>，页面自身不滚
├ header                shrink-0                    ← 标题固定
├ SettingsMobileNav     (lg:hidden)                 ← 窄屏吸附条
└ 网格  lg:min-h-0 lg:flex-1 lg:grid-rows-[minmax(0,1fr)]
   ├ SettingsSideNav    静止                        ← 左栏不滚
   └ div  block + space-y-6                         ← 唯一滚动容器（不能是 grid/flex）
```

> ⚠️ **右列必须是块级，不能用 `grid` / `flex`。** 它的高度被父级网格行
> `minmax(0,1fr)` 压死，一旦右列自己是 grid/flex，卡片就成了它的布局子项、
> 会参与压缩分配（grid 的 `auto` 行、flex 的 `flex-shrink:1` 都会收缩），
> 实测 4 张卡从应有的 356px 被压到 **169px**，正文被卡片的 `overflow:hidden`
> 裁掉 —— 页面只剩一排标题条。块级布局没有收缩语义，卡片保持内容高度，
> 超出部分交给容器的 `overflow-y: auto`。间距用 `space-y-6`（块级 margin）。

| 断点 | 导航形态 | 说明 |
| --- | --- | --- |
| `< lg`（手机 / Android） | `SettingsMobileNav`：顶部 `sticky top-0` 的**搜索框 + 横向分区胶囊**（可横滑，当前分区的胶囊会自动滚到中间） | 实底 `bg-background` 而非半透明玻璃：下方加粗的分区标题会透出来。`-mx-3/sm:-mx-4` 拉回 `<main>` 的 padding，吸住时左右不留缝 |
| `lg+` | `SettingsSideNav`：左侧 `248px` 静止分区栏 + 搜索框；当前分区自动展开成员列表 | 见上方结构图 |

导航索引与搜索都在 `src/components/settings-nav.tsx`（见 [components_settings_panels.md](components_settings_panels.md)）：

- `buildSettingsSections({supportsLauncher, supportsTray, supportsUpdateChecks, pluginSettingsPages})` 按平台能力生成分区，与页面真实渲染的卡片严格对应（Windows 才有「游戏启动」，移动端无「关闭窗口时 / 托盘显示用户」，「更新通道 / 更新源」随 `supportsUpdateChecks`）。`pluginSettingsPages` 来自 `usePluginPages().filter(p => p.kind === "settings")`，非空时追加「插件设置」分区（锚点 `settings-plugin-<pluginId>-<pageId>`，标签为页面名 `labelText`）。
- 搜索对「分区标签 + 设置项标签 + `keywords`」做归一化匹配（转小写、压掉空格与 `-_/·`），所以「下载线程」「download-threads」都能命中同一条。
- 跳转走 `jumpToSettingAnchor(anchorId)`：`scrollIntoView({block:"start"})` + 给目标加 `.settings-anchor-flash`（globals.css 的 outline 动画，1.4s 后自动移除）。窄屏模式用 `html[data-narrow-layout="on"] [id^="settings-"] { scroll-margin-top: 104px }` 让开吸住的搜索条（判据是操作系统：`isNarrowLayout()`，仅 Android；桌面窗口拖窄时左侧分区栏仍在，不需要这段偏移）。
- 当前分区由 `useActiveSettingsSection(anchorIds)` 计算：rAF 节流的**捕获阶段** `scroll` 监听（`<main>` 是滚动容器，`scroll` 不冒泡），按「最后一条顶边越过阈值」判定，滚到底强制选中最后一个分区。
- 桌面 `Cmd/Ctrl+F` 聚焦可见的那个搜索框（两个断点各渲染一个，`display:none` 的那个 `focus()` 无效）。

### 内部结构总览
| 区间 | 内容 |
| --- | --- |
| settings.tsx:1-41 | import 区（UI 组件、子设置组件、设置导航、Tauri API、配置/更新/托盘服务、对话框） |
| settings.tsx:43-81 | `SettingsPage` 组件开头：`t`/`i18n` 解构、`supportsLauncher` 与全部 `useState`（语言下拉、6 个偏好、版本/更新状态、对话框可见性） |
| settings.tsx:83-86 | `languages` 常量（`en` / `zh` 两个选项） |
| — | 设置导航状态：`navQuery`、`sections`（`buildSettingsSections` + `useMemo`）、`sectionAnchors`、`activeAnchor`；回调 `jumpToItem`（先清搜索再滚）/ `jumpToSection`；`Cmd/Ctrl+F` 聚焦 effect |
| settings.tsx:88-156 | 挂载 effect：`loadConfig()`（89-142）并行读取 9 项配置与应用版本信息 → 动态 import 载入账号列表 → `initializeChannel()` 后 `fetchRemoteVersion()`；并 `subscribeRemoteVersion` 订阅更新状态 |
| settings.tsx:158-172 | 语言下拉的外点/滚动关闭 effect（`mousedown` + 捕获阶段 `scroll`） |
| settings.tsx:174-201 | 5 个轻量 handler：语言切换、刷新开关、懒加载、Wiki 预加载、关闭行为 |
| settings.tsx:203-207 | `handleTrayUserChange`：写 state + `setConfig("tray_user_role_id")` → `setTrayUser(value)`（`@/utils/trayService`，内部完成 `set_tray_user` + 查 `char_detail` 汇总等级/体力/活跃/周分/BP + `update_tray_user_data`） |
| settings.tsx:209-228 | 开发者模式：`handleDevModeToggle`（开启先弹警告）与 `confirmDevMode`，均派发 `developerModeChange` 自定义事件 |
| settings.tsx:230-262 | `handleCheckUpdate`：拉取远端版本并用 `pushGlobalAlert` 反馈三种结果 |
| settings.tsx:264-326 | 更新通道/更新源切换与二次确认：`handleChannelChange`、`handleSourceChange`、`confirmPreviewChannel`、`confirmGithubSource`（stable→preview、mirror→github 各需确认） |
| settings.tsx:328-333 | ≈ 更新弹窗入口的注释说明（**无本地监听器**）。弹窗由全局 `UpdateDialogHost`（`provider.tsx`）渲染与监听；本页只调 `updateService.openUpdateDialog()` 派发事件 |
| settings.tsx:335-341 | `platformInfo` IIFE：按 UA 推断 Windows x64 / macOS / Linux |
| settings.tsx:343-352 | 页头（`settings.title` + `common.managePreferences`） |
| settings.tsx:355-675 | 通用设置卡 `#settings-general`：加载骨架屏 375-416；语言下拉 420-521（按钮 + portal 菜单）；切换刷新 525-549；懒加载 553-575；Wiki 预加载 579-603；关闭行为 608-647；托盘用户 652-672。**代理设置已迁出**至独立「网络」卡 |
| settings.tsx:677-704 | 网络设置卡 `#settings-network`（标题「网络」+ 副标题 `settings.network.desc`，整卡委托给 `NetworkSettings`，settings.tsx:703） |
| settings.tsx:706-738 | Windows 上显示游戏启动设置卡 `#settings-game-launch`（整卡委托给 `GameLaunchSettings`，settings.tsx:736） |
| settings.tsx:741-761 | 外观设置卡 `#settings-appearance`（整卡委托给 `AppearanceSettings`，settings.tsx:760） |
| settings.tsx:763-784 | 系统资源默认值卡 `#settings-system-resource`（委托 `SystemResourceSettings`，settings.tsx:783） |
| settings.tsx:786-807 | To-Do 默认值卡 `#settings-todo`（委托 `TodoSettings`，settings.tsx:806） |
| settings.tsx:809-863 | 开发者模式卡 `#settings-developer`：骨架屏 814 起，开关 851-858 |
| settings.tsx:865-1425 | 更新与关于卡 `#settings-about`：应用头像/更新状态徽标 + `v{appVersion}`；右侧大号版本代号 `「${APP_CODENAME}」`（当前 `「wafarin」`，`codename-accent-text` 手写体渐变，14/20/28px 响应式，已去掉旧徽标）；更新通道（`supportsUpdateChecks` 964 起）；更新源（1042-1114，`supportsUpdateChecks` 门控，桌面与 Android 均显示）；版本四宫格；发布日期；「更新到 vX」；「检查更新」；identifier；License；开源致谢列表（20 项）；特别鸣谢列表（2 项：Xel-Launcher / Better-Endfield）；**赞助区 `#settings-sponsor`（`KoFiButton`，链接 `https://ko-fi.com/mon3tr111`）**；**交流群区 `#settings-community`（QQ 群 `1139405597`：内嵌玻璃面板，左侧 `QqIcon` 渐变图标块 + 群名 + 一键加群渐变按钮（`<a>` → `https://qm.qq.com/q/uklZKdanK0`）+ 群号复制按钮（点击后短暂显示「已复制」）；右侧入群二维码 `public/assets/qq-group-qr.webp`（由群二维码原图裁成的正方形），点击弹出二维码放大对话框）**；GitHub/License 链接 |
| — | **插件设置卡 `#settings-plugins`**（settings.tsx:1917-1984，仅当注册表存在 `kind: "settings"` 页面时渲染）：列出插件贡献的全部设置页（`usePluginPages()` 过滤），每项按钮 = 插件图标（`resolvePluginIcon`）+ 页面名（`resolveLocalized(page.name)`）+ 路由 path，点击 `navigate(page.path)`；锚点与 `buildSettingsSections`「插件设置」分区的 `settings-plugin-<pluginId>-<pageId>` 一一对应 |
| settings.tsx:1428-1460 | 开发者模式警告对话框（`GlassAlertDialog`） |
| settings.tsx:1462-1528 | 测试版通道警告对话框（内容为内联中英双语） |
| settings.tsx:1530-1601 | GitHub 源警告对话框（内容为内联中英双语） |
| — | **交流群二维码对话框（`GlassAlertDialog`，`qqQrOpen`）**：放大显示 `QQ_GROUP_QR_SRC` 二维码 + `QqIcon` 图标块/群名/群号 + 底部「关闭」与「加入 QQ 群」外链（`QQ_GROUP_JOIN_URL`） |
| — | **不再在本页挂载 `<UpdateDialog>`**：弹窗由全局宿主 `UpdateDialogHost`（`provider.tsx` → `components/update-dialog-host.tsx`）统一渲染，本页离开/卸载都不影响消息中心的「立即更新」入口 |

### 组件与函数清单
| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `SettingsPage`（default） | settings.tsx:43 | 页面根组件，返回 7 张卡片 + 3 个警告对话框（更新弹窗由全局 `UpdateDialogHost` 渲染，不在此处）。**平台门控**：`supportsLauncher`（仅 Windows）隐藏「游戏启动」卡；`supportsTray` 隐藏移动端托盘项；`supportsUpdater` 为 `!isMobileApp()`（Tauri updater 装包能力，仅桌面），`supportsUpdateChecks` 为 `supportsUpdater \|\| isAndroidApp()`；更新通道与**更新源**都按 `supportsUpdateChecks` 显示——Android 也能选 GitHub / 镜像源（下载 APK 后通过系统安装器要求用户确认），只有 iOS 隐藏更新入口 |
| `languages` | settings.tsx:83-86 | 语言选项常量：`{key:"en",label:"English"}`、`{key:"zh",label:"简体中文"}` |
| `refreshOnSwitch` 等偏好 state | settings.tsx:55-59 | `refreshOnSwitch`、`lazyLoadEnabled`、`wikiDetailPreload`、`closeAction`、`trayUserRoleId`（代理配置已不在本文件，见 `NetworkSettings`） |
| `accounts` | settings.tsx:60-62 | 托盘角色下拉用的账号列表（id/nickname/avatar） |
| `developerMode` / `showDevWarning` | settings.tsx:64-65 | 开发者模式开关与警告弹窗可见性 |
| `isConfigLoading` / `appVersion` / `tauriVersion` / `appId` | settings.tsx:66-69 | 加载态与应用元信息（经 `@/utils/appInfoService` 读取，取不到时用 Vite `define` 注入的构建期常量，卡片不会停在 `...`） |
| `isCheckingUpdate` / `remoteVersion` / `updateChannel` / `updateSource` | settings.tsx:70-74 | 更新检查状态、远端版本状态、通道与来源 |
| `showPreviewWarning` / `showGithubWarning` / `pendingChannel` / `pendingSource` | settings.tsx 状态区 | 警告对话框可见性与待确认的通道/来源（更新弹窗自身的可见性已移交全局宿主，本页不再持有） |
| `isLangDropdownOpen` / `langDropdownPos` + 三个 ref | settings.tsx:46-54 | 语言下拉的开关、portal 定位与 DOM 引用 |
| `loadConfig`（effect 内部 async） | settings.tsx:89-142 | `Promise.all` 读 9 项（版本/标识符三项走 `@/utils/appInfoService`，失败不 reject）；随后动态 import 账号、初始化更新通道/来源 |
| 初始化 effect | settings.tsx:88-156 | 调 `loadConfig`，完成后 `fetchRemoteVersion()`；订阅远端版本并清理 |
| 下拉关闭 effect | settings.tsx:158-172 | 菜单/按钮外点击或任意滚动（捕获）时关闭语言下拉 |
| `handleLanguageChange` | settings.tsx:174-177 | `i18n.changeLanguage(langKey)` 并关闭下拉 |
| `handleRefreshOnSwitchChange` | settings.tsx:179-182 | state + `setConfig("refresh_on_account_switch")` |
| `handleLazyLoadChange` | settings.tsx:184-191 | 调 `roleDetailService.setLazyLoadEnabled`，失败回滚 state |
| `handleWikiDetailPreloadChange` | settings.tsx:193-196 | state + `setConfig("wiki_detail_preload")` |
| `handleFeedPinnedAccountChange` | settings.tsx:299-302 | state + `setFeedPinnedAccount(value)`（`@/utils/feedAccountService`）。传**空串** = 取消固定 |
| `feedPinnedAccount` / `sklandAccounts` | settings.tsx:76-92 | 被固定的森空岛账户 id / 可供固定的森空岛账户列表（动态 import `getSklandAccounts()`）。⚠️ 与托盘用的 `accounts`（**游戏角色**）**不是同一批东西** |
| `handleCloseActionChange` | settings.tsx:198-201 | state + `setConfig("close_action")` |
| `handleTrayUserChange` | settings.tsx:203-207 | 写 state + `setConfig("tray_user_role_id")` → `setTrayUser(value)`（`@/utils/trayService`：`invoke("set_tray_user")` + `refreshTrayUserData()`，本文件不再直接查 `char_detail` 或拼 `userInfo`） |
| `handleDevModeToggle` | settings.tsx:209-219 | 开启弹警告；关闭直接写 `developer_mode=false` 并派发 `developerModeChange` 事件 |
| `confirmDevMode` | settings.tsx:221-228 | 写 `developer_mode=true`、关警告、派发 `developerModeChange` |
| `handleCheckUpdate` | settings.tsx:230-262 | `fetchRemoteVersion()` 后按 `hasUpdate`/`error`/正常三路 `pushGlobalAlert` |
| `handleChannelChange` | settings.tsx:264-280 | stable→preview 先挂起 `pendingChannel` 并弹警告，否则直接 `setChannel` |
| `handleSourceChange` | settings.tsx:282-298 | mirror→github 先挂起 `pendingSource` 并弹警告，否则直接 `setSource` |
| `confirmPreviewChannel` | settings.tsx:300-312 | 确认后执行 `setChannel(pendingChannel)` 并清空挂起值 |
| `confirmGithubSource` | settings.tsx:314-326 | 确认后执行 `setSource(pendingSource)` 并清空挂起值 |
| ~~`openUpdateDialog` effect~~ | — | **已移除**：本页不再监听该事件，改由全局 `UpdateDialogHost` 监听（见 `components_settings_panels.md`） |
| `platformInfo` | settings.tsx:335-341 | UA 推断平台字符串（Windows x64 / macOS / Linux / `navigator.platform`） |

### 设置项清单（对 settings.tsx 必填）
| 设置项 | 存储位置（配置键/state） | 控件 | 默认值 | 行号 |
| --- | --- | --- | --- | --- |
| 界面语言 | i18next 运行时 `i18n.language`（本文件**未**写入配置；`app.language` 由 `src/main.tsx` 读取、`src/components/language-switch.tsx` 写入） | 自定义下拉：`GlassButton` + `createPortal` 浮层菜单 | `en`（`i18n.ts` 初始值） | state 46-54；选项 83-86；handler 174-177；UI 420-521 |
| 切换账户时刷新数据 | 配置键 `refresh_on_account_switch`（state `refreshOnSwitch`） | `GlassSwitch` | `false` | state 55；读 102/112；写 181；UI 525-549 |
| 懒加载模式 | 后端持久状态，经 `roleDetailService`：invoke `is_lazy_load_enabled` / `set_lazy_load_enabled`（不走 `configService`） | `GlassSwitch` | `true`（读取失败时后端兜底 true） | state 56；读 103/113；写 187；UI 553-575 |
| 启动时预加载 Wiki 详情 | 配置键 `wiki_detail_preload`（state `wikiDetailPreload`） | `GlassSwitch` | `false` | state 57；读 105/114；写 195；UI 579-603 |
| **固定 Feed 使用的账户** | 配置键 **`feed_pinned_account_id`**（经 `@/utils/feedAccountService` 读写；state `feedPinnedAccount`）。存森空岛**社区用户 id** | `GlassSelect`（选项来自动态 import 的 `getSklandAccounts()`；第一项是「不固定」） | 空串（不固定，用第一个账户） | state 76；读 181/207；写 299-302；UI 774-808 |
| **Feed 图片下载文件夹** | 配置键 **`feed_image_download_dir`**（经 `@/utils/imageDownloadService` 读写；state `feedDownloadDir`；空串 = 默认 `图片/EndProtocol/Feed`，展示时回填生效路径） | `GlassInput`（失焦 / 回车保存）+ 桌面端 `GlassButton` 调 `pick_feed_download_dir` 原生目录选择框 | 空串（后端默认位置） | 锚点 `settings-feed-download-dir`；state `feedDownloadDir`；加载 `getImageDownloadDir()`；handler `handleFeedDownloadDirCommit` / `handlePickFeedDownloadDir` |
| 关闭窗口行为 | 配置键 `close_action`（state `closeAction`，取值 `close`/`minimize_to_tray`/`ask`）；托盘不可用（`isTrayAvailable()` 为 false）时选项里不出现 `minimize_to_tray`，并在描述下显示「无系统托盘」提示 | 文字按钮组（2 或 3 段） | `ask` | state 59；读 110/120；写 199-202；UI 612-651 |
| 托盘显示角色 | 配置键 `tray_user_role_id`；invoke `set_tray_user`、`update_tray_user_data` 经 `@/utils/trayService` 的 `setTrayUser` 触发（state `trayUserRoleId`） | `GlassSelect`（选项来自动态 import 的 `getAccounts()` 账号昵称） | 空串（未选择） | state 59；读 110/120；写 203-207；UI 652-672 |
| 开发者模式 | 配置键 `developer_mode` + 窗口事件 `developerModeChange`（state `developerMode`） | `GlassSwitch` + `GlassAlertDialog` 二次确认 | `false` | state 64-65；读 104/115；写 214/223；UI 851-858；对话框 1428-1460 |
| 更新通道 | 配置键 `update_channel`（由 `updateService.getChannel/setChannel` 读写；state `updateChannel`） | 双卡片单选按钮（stable / preview） | `stable` | state 73；读 140；写 264-280、300-312；UI 922-992；警告框 1462-1528 |
| 更新源 | 配置键 `update_source`（由 `updateService.getSource/setSource` 读写；state `updateSource`） | 双卡片单选按钮（github / mirror） | `github` | state 74；读 141；写 282-298、314-326；UI 996-1066；警告框 1530-1601 |
| 代理设置（整卡委托） | 子组件 `NetworkSettings`：配置键 `proxy_config`（经 `proxyService` 的 `get_proxy_settings` / `save_proxy_settings` / `clear_proxy_settings` 读写），本文件不读写 | 子组件 `NetworkSettings`（开关 + 协议单选组 + 字段表单 + 系统代理读取 + 连通性测试） | `{enabled:false,type:"http",host:"",port:8080}` | 677-704（渲染 703） |
| 游戏启动设置（整卡委托） | 子组件内：`@/stores/launcherMode`（zustand）与 `localStorage` 键（如 `CANCEL_BEHAVIOR_KEY`、`VERIFY_THREADS_KEY`），本文件不读写 | 子组件 `GameLaunchSettings` | 见子组件 | 706-738（渲染 736） |
| 外观设置（整卡委托） | 子组件内配置键：`theme_mode`、`theme_color`、`theme_custom_colors`、`bg_image_path`、`bg_image_opacity`、`bg_blur` | 子组件 `AppearanceSettings` | 见子组件 | 741-761（渲染 760） |

**备注**：
- **invoke 命令名（本文件直接调用）**：无。托盘相关的 `set_tray_user` / `update_tray_user_data` 已随数据组装逻辑迁到 `@/utils/trayService`（见 [utils_services_a.md](utils_services_a.md) 的 `trayService` 一节）。
- **invoke 命令名（经服务间接触发）**：`set_tray_user`、`update_tray_user_data`、`query_role_data`（`setTrayUser`→`refreshTrayUserData`→`roleDataService.queryData`）、`is_lazy_load_enabled` / `set_lazy_load_enabled`（roleDetailService）、`fetch_url`（updateService 内部拉取更新元数据）；代理相关命令全部由 `NetworkSettings` 经 `proxyService` 触发（见 `components_settings_panels.md`）。
- **配置键**：`refresh_on_account_switch`、`wiki_detail_preload`、`close_action`、`tray_user_role_id`、`developer_mode`、`feed_pinned_account_id`（本文件直接读写）；`update_channel`、`update_source`（经 updateService 间接读写）；委托组件另用 `proxy_config`、`app.language`、`theme_mode`、`theme_color`、`theme_custom_colors`、`bg_image_path`、`bg_image_opacity`、`bg_blur`。
- **i18n key 前缀**：`settings.title`、`settings.nav.*`（`search_placeholder`/`clear`/`no_results`/`sections`/`search_hint`）、`common.managePreferences`、`settings.general.*`（含 `language`、`close_action*`、`tray_user*`、`refresh_on_switch*`、`lazy_load*`、`wiki_detail_preload*`、**`feed_pinned_account*`**、`title`）、`settings.network.*`（`title`/`desc`，网络卡标题）、`settings.game_launch.title`、`settings.appearance.title`、`settings.system_resource.title`、`settings.todo.title`、`settings.developer.*`（`title`/`enable`/`enable_desc`/`warning_*`）、`settings.update_channel.*`、`settings.update_source.*`、`settings.update.*`（`about_section`/`app_version`/`tauri_version`/`platform`/`latest_version`/`release_date`/`license*`/`open_source_credits`/`special_thanks`/`xel_launcher_desc`/`better_endfield_desc`/`sponsor`/`sponsor_desc`/`community`/`community_desc`/`qq_group_copy`/`qq_group_copied`/`qq_group_hint`/`qq_group_join`/`qq_group_name`/`qq_group_sub`/`qq_group_join_btn`/`qq_group_scan`/`qq_group_qr_hint`/`qq_group_modal_hint`；另有 `common.close`）。
- **窗口事件**：`openUpdateDialog`（**仅派发**，由「更新到 vX」按钮经 `updateService.openUpdateDialog()` 触发；监听方是全局 `UpdateDialogHost`，不在本页）、`developerModeChange`（派发两次，settings.tsx:216、:226，detail 为 `{enabled:boolean}`；`@/utils/logSettings` 监听后同步前后端日志级别，关闭时回到 INFO）。
- **DOM 锚点 id**：分区卡片 `settings-general`、`settings-network`、`settings-game-launch`、`settings-appearance`、`settings-system-resource`、`settings-todo`、`settings-developer`、`settings-about`；行级锚点见 [components_settings_panels.md](components_settings_panels.md) 各子组件的「DOM 锚点」小节；关于卡内另有 `settings-sponsor`、`settings-community`（已登记进 `settings-nav.tsx` 的 about 分区）。**这些 id 是 `settings-nav.tsx` 里 `buildSettingsSections()` 索引的唯一真值来源**——改 id 必须同步改索引，否则导航跳到空处。
- 非持久化展示项：远端版本徽标、版本四宫格、发布日期、identifier、License、20 条开源致谢（内联数组）、2 条特别鸣谢（Xel-Launcher / Better-Endfield，内联数组，说明文案走 i18n）、赞助区（`KoFiButton` + `settings.update.sponsor*`）、交流群区（QQ 群 `1139405597`，模块级常量 `QQ_GROUP_NUMBER` / `QQ_GROUP_JOIN_URL` / `QQ_GROUP_QR_SRC`；一键加群按钮是外链 `QQ_GROUP_JOIN_URL`，群号按钮走 `handleCopyQqGroup` 写剪贴板并用 `qqGroupCopied` state 2 秒反馈；二维码缩略图点击 `setQqQrOpen(true)` 打开 `GlassAlertDialog` 二维码弹窗，`qqQrOpen` 控制显隐）、GitHub/License 外链、「检查更新」与「更新到 vX」按钮。

## `src/pages/developer.tsx`
**文件职责**：应用「开发者」路由页（`/developer`）。自上而下提供四块能力：引导与首次启动回放（重新播放 OOBE / 蒙版引导）、图片缓存调优（模式/容量/统计/逐项浏览）、网络请求录制与会话回放（启动停止、分页读取、请求/响应详情）、前后端合并日志查看器（来源与级别过滤、日志级别调整、轮询刷新）。
**导出**：`export default function DeveloperPage()`（developer.tsx:144），仅此一个导出；其余接口/常量/辅助函数均为模块内私有。
**主要依赖**：`react-i18next`、`@/components/ui/glass`（GlassButton/GlassCard/GlassLabel/GlassMeter/GlassNumberField/GlassSelect/GlassSkeleton/GlassSwitch/GlassTable）、`react`（useState/useEffect/useRef/useMemo/useCallback）、`@/utils/configService`（`getConfig`/`setConfig`）、`@/utils/imageCacheManager`（`cacheManager`、`CacheMode`）、`@tauri-apps/plugin-opener`（`revealItemInDir`）、`@/utils/logger`（`logger`、`LogEntry`、`LogLevel`、`parseLogLevel`、`logError`）、`@/utils/logSettings`（`setLogLevel`）、`@tauri-apps/api/core`（`invoke`）、`@/utils/oobe`（`OOBE_REPLAY_EVENT`、`OOBE_GUIDE_REPLAY_EVENT`）、`morphicons/react`（`MorphIcon`）、`lucide`（`FileText`、`Settings`）。

### 内部结构总览
| 区间 | 内容 |
| --- | --- |
| developer.tsx:1-26 | import 区 |
| developer.tsx:28-71 | 录制相关类型：`CaptureBody`、`CaptureEntry`、`CaptureSession`、`CaptureStatusInfo`、`CapturePage` |
| developer.tsx:73-74 | 常量 `CAPTURE_PAGE_SIZE = 100`、`MAX_BODY_VIEW = 50000` |
| developer.tsx:76-101 | 模块级辅助：`formatBytes`、`formatBodyText`（JSON 美化 + 截断 + base64 标注） |
| developer.tsx:103-136 | 日志级别样式映射：`LOG_LEVEL_NAMES`、`LEVEL_BADGE_BG`、`LEVEL_TEXT`、`LEVEL_BG_SOFT`、`LEVEL_BORDER` |
| developer.tsx:138-142 | `MAX_VISIBLE_LOGS = 500`、`MAX_MESSAGE_LENGTH = 300`、类型 `LogFilter` / `LogLevelFilter` |
| developer.tsx:144-175 | `DeveloperPage` state：缓存、日志过滤与级别、录制会话与详情、`cacheEntries` useMemo |
| developer.tsx:177-288 | 录制相关 handler：`refreshCapture`、`loadCaptureEntries`、`handleCaptureStart/Stop`、`handleViewSession`、`handleCloseSession`、`handleDeleteSession`、`handleOpenCaptureDir`、`handleAutoStartChange` |
| developer.tsx:290-301 | 两个录制 effect：初始化（刷新 + 读 `capture_autostart`）、录制中每 2s 轮询状态 |
| developer.tsx:303-328 | 缓存与日志级别配置加载 effect：读 `cache_mode`/`cache_max_entries`/`cache_max_size_mb`/`log_level` 并 `cacheManager.configure` |
| developer.tsx:330-373 | `fetchBackendLogs`（invoke 拉后端日志、按 timestamp 去重、超量裁剪）与 3s 轮询 effect |
| developer.tsx:375-385 | 日志容器贴近底部时自动滚底 effect |
| developer.tsx:387-405 | `filteredLogs` useMemo：合并前后端 → 按来源/级别过滤 → 按时间排序 → 取末 500 条 |
| developer.tsx:407-451 | 缓存与日志操作：`handleCacheModeChange`、`handleCacheMaxEntriesChange`、`handleCacheMaxSizeMBChange`、`refreshCacheStats`、`cleanInactive`、`clearLogs`、`handleLogLevelChange` |
| developer.tsx:453-488 | 导出诊断、引导回放与 `truncateMessage`：`handleExportDiagnostics`、`handleReplayOobe`、`handleReplayOobeGuide`、`truncateMessage` |
| developer.tsx:490-497 | 页头（`settings.developer.title` + `settings.developer.enable_desc`） |
| developer.tsx:500-536 | 引导卡 `#developer-guide`：两行「重新播放」按钮，分别派发 `replayOobe` / `replayOobeGuide` 窗口事件 |
| developer.tsx:537-731 | 图片缓存卡 `#developer-cache`：骨架屏；模式开关；manual 模式下条数/容量输入；统计/清理；缓存明细表折叠 |
| developer.tsx:734-1100 | 网络录制卡 `#developer-capture`：标题与开始/停止/目录/刷新按钮；功能说明；启动自动录制开关；错误提示；状态条；会话表；会话内条目表；单条详情面板 |
| developer.tsx:1103-1265 | 日志卡 `#developer-logs`：标题与导出诊断/刷新/清除；日志级别选择；来源 tabs；级别过滤 chips；日志列表 |

### 组件与函数清单
| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `CaptureBody`（interface） | developer.tsx:28-33 | 请求/响应体：`encoding`/`size`/`truncated`/`data` |
| `CaptureEntry`（interface） | developer.tsx:35-48 | 单条请求记录：index、timestamp、method、url、请求头/体、status、响应头/体、duration_ms、error、note |
| `CaptureSession`（interface） | developer.tsx:50-58 | 录制会话：id、起止时间、status、count、size_bytes、path |
| `CaptureStatusInfo`（interface） | developer.tsx:60-66 | 录制状态：recording、session_id、started_at、count、size_bytes |
| `CapturePage`（interface） | developer.tsx:68-71 | 分页结果：`total` + `entries` |
| `CAPTURE_PAGE_SIZE` | developer.tsx:73 | `100`，每页读取条数 |
| `MAX_BODY_VIEW` | developer.tsx:74 | `50000`，详情面板正文字节上限 |
| `formatBytes` | developer.tsx:76-80 | B / KB / MB 三档格式化 |
| `formatBodyText` | developer.tsx:82-101 | note 兜底、base64 标注为 `[binary]`、JSON pretty-print、超长截断与 truncated 标注 |
| `LOG_LEVEL_NAMES` | developer.tsx:103-108 | `LogLevel` → 显示名 DEBUG/INFO/WARN/ERROR |
| `LEVEL_BADGE_BG` | developer.tsx:110-115 | 级别徽标底色（bg-secondary/success/warning/danger） |
| `LEVEL_TEXT` | developer.tsx:117-122 | 级别文字色 |
| `LEVEL_BG_SOFT` | developer.tsx:124-129 | 级别浅底色（`/15` 透明度） |
| `LEVEL_BORDER` | developer.tsx:131-136 | 级别过滤 chip 边框色 |
| `MAX_VISIBLE_LOGS` / `MAX_MESSAGE_LENGTH` | developer.tsx:138-139 | `500`（列表上限）/ `300`（单条消息截断长度） |
| `LogFilter` / `LogLevelFilter`（type） | developer.tsx:141-142 | `"all" \| "frontend" \| "backend"`；`LogLevel \| "all"` |
| `DeveloperPage`（default） | developer.tsx:144 | 页面根组件 |
| `logLevel` / `setLogLevelState` | developer.tsx:156 | 当前日志级别（开发者模式内可调，默认 DEBUG） |
| `cacheEntries`（useMemo） | developer.tsx:163 | 依赖 `cacheStats` 重算 `cacheManager.getEntries()` |
| `refreshCapture` | developer.tsx:177-188 | 并行 `capture_status` + `capture_list_sessions`，失败静默（非 Tauri 环境） |
| `loadCaptureEntries` | developer.tsx:190-208 | `capture_read_entries`（offset/limit=100），按 `replace` 决定覆盖或追加，失败写 `captureError` |
| `handleCaptureStart` | developer.tsx:210-222 | `capture_start` 后刷新状态 |
| `handleCaptureStop` | developer.tsx:224-239 | `capture_stop` 后刷新状态；若正在浏览该会话则重载第一页 |
| `handleViewSession` | developer.tsx:241-247 | 进入会话浏览，清空后加载首页 |
| `handleCloseSession` | developer.tsx:249-254 | 退出会话浏览并清空条目/选中项 |
| `handleDeleteSession` | developer.tsx:256-268 | `capture_delete_session`；删除的是当前会话则先关闭，再刷新 |
| `handleOpenCaptureDir` | developer.tsx:270-278 | `capture_dir` 取目录后 `revealItemInDir` 在文件管理器中显示 |
| `handleAutoStartChange` | developer.tsx:280-288 | 写配置 `capture_autostart`，失败回滚入 `captureError` |
| 初始化/轮询 effect | developer.tsx:290-301 | 挂载刷新录制状态并读 `capture_autostart`；`recording` 时每 2000ms 轮询 |
| 缓存与日志级别配置加载 effect | developer.tsx:303-328 | 读四键（回退 smart/200/100/DEBUG）→ `cacheManager.configure` → 刷新统计 |
| `fetchBackendLogs` | developer.tsx:330-367 | `get_backend_logs` → level 字符串映射 → 按 timestamp 去重累入 `backendLogsRef`，超过 `MAX_VISIBLE_LOGS*2` 裁剪并重建去重集合 → 递增 `displayKey` 触发重渲染 |
| 后端日志轮询 effect | developer.tsx:369-373 | 立即拉取一次，之后每 3000ms |
| 自动滚底 effect | developer.tsx:375-385 | 距底部 <80px 时 `requestAnimationFrame` 滚到底 |
| `filteredLogs`（useMemo） | developer.tsx:387-405 | 前端 `logger.getLogs()` + `backendLogsRef` 合并 → 来源/级别过滤 → timestamp 升序 → 末 500 条 |
| `handleCacheModeChange` | developer.tsx:407-412 | `cacheManager.configure({mode})` + 写 `cache_mode` + 刷新统计 |
| `handleCacheMaxEntriesChange` | developer.tsx:414-420 | 夹取 10–5000 → configure + 写 `cache_max_entries` |
| `handleCacheMaxSizeMBChange` | developer.tsx:422-428 | 夹取 10–10000 → configure + 写 `cache_max_size_mb` |
| `refreshCacheStats` | developer.tsx:430-432 | 重取 `cacheManager.getStats()` |
| `cleanInactive` | developer.tsx:434-437 | `cacheManager.evictInactive()` 后刷新统计 |
| `clearLogs` | developer.tsx:439-444 | 清前端日志 + 空置后端缓存与去重集合 + 递增 `displayKey` |
| `handleLogLevelChange` | developer.tsx:446-451 | `parseLogLevel` → 本地 state → `logSettings.setLogLevel`（持久化 `log_level` 并同步前后端）→ 递增 `displayKey` |
| `handleExportDiagnostics` | developer.tsx:453-473 | `exportDiagnostics("Developer log export")` → `revealDiagnostics(path)` → 成功/失败 `pushGlobalAlert` |
| `handleReplayOobe` | developer.tsx:475-477 | 派发 window `OOBE_REPLAY_EVENT`（`"replayOobe"`），`App` 收到后重新渲染 `OobeFlow` |
| `handleReplayOobeGuide` | developer.tsx:479-481 | 派发 window `OOBE_GUIDE_REPLAY_EVENT`（`"replayOobeGuide"`），`AppGuide` 收到后从第 1 步重新播放蒙版引导 |
| `truncateMessage` | developer.tsx:483-488 | 消息超 300 字符截断 |

**备注**：
- **invoke 命令名（全部）**：`capture_status`、`capture_list_sessions`、`capture_read_entries`（参数 `id`/`offset`/`limit`）、`capture_start`、`capture_stop`、`capture_delete_session`（参数 `id`）、`capture_dir`、`get_backend_logs`；日志级别变更经 `@/utils/logSettings` 间接 invoke `set_log_level`。
- **诊断导出**：日志卡「导出诊断日志」经 `@/utils/diagnostics`（`export_diagnostics`）打包前后端日志、崩溃报告与系统信息，成功后用 `revealItemInDir` 定位 zip；失败通过 `pushGlobalAlert` 提示。
- **配置键**：`capture_autostart`、`cache_mode`、`cache_max_entries`、`cache_max_size_mb`、`log_level`。缓存参数同步下发给 `cacheManager.configure`，改完立即刷新 `getStats()`；`log_level` 经 `logSettings.setLogLevel` 持久化并同步到后端 `set_log_level`。
- **引导回放**：`#developer-guide` 卡提供两个动作按钮，仅派发窗口事件，不改写 `oobe_completed` / `oobe_guide_completed`；OOBE 重播结束后回到原页面（`last_route` 不变），蒙版引导重播结束/跳过时 `AppGuide` 会把路由与视图模式还原到开始前（当前开发者页）。
- **i18n key 前缀**：`settings.cache.*`（title/mode/mode_smart_desc/mode_manual_desc/max_entries*/max_size_mb*/current_cache/clean_inactive/entries_count/size_usage/cached_resources/filename/size/status/status_pinned/status_active/status_inactive/open_file_location/no_cached）、`settings.logs.title`、`settings.developer.title`、`settings.developer.enable_desc`、`settings.developer.guide_title`、`settings.developer.oobe_title`、`settings.developer.oobe_desc`、`settings.developer.mask_guide_title`、`settings.developer.mask_guide_desc`、`settings.developer.replay`、`common.refresh`。
- **未走 i18n 的文案**：网络录制整卡（标题、按钮、说明、表头、详情面板，:742-1084）与日志卡的清除按钮、tabs、级别 chips、空态（:1125-1212）均使用 `i18n.language === "zh"` 三元硬编码中英双语，未接入翻译资源。
- **DOM 锚点 id**：`developer-guide`、`developer-cache`、`developer-capture`、`developer-logs`。
- **轮询周期**：录制状态 2000ms（仅 `recording` 时）、后端日志 3000ms；常量 100（分页）、50000（正文上限）、500（日志条数）、300（消息截断）。
- **外部交互**：`revealItemInDir` 用于打开缓存文件（:701）与录制会话文件（:909）所在目录；缓存明细行点击、会话行的浏览/目录/删除、条目行选中展开详情均为内联事件。
