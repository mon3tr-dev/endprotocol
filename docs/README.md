# EndProtocol 文档中心

本目录分两类文档，给不同用途：

| 类别 | 位置 | 用途 | 何时读 |
| --- | --- | --- | --- |
| **开发指南** | `docs/*.md`（11 篇） | 规范、流程、扩展方法（怎么写代码） | 动手改代码之前 |
| **文件参考** | `docs/reference/**/*.md`（30 篇） | 每个源文件做什么、符号在哪一行（代码在哪） | **找位置时先读这里，不用翻源码** |

> **给 Agent 的约定**（完整版见仓库根目录 [AGENTS.md](../AGENTS.md)）：需要定位某个功能/命令/类型的实现位置时，先查下面的「快速定位表」和 `reference/` 文档；只有在 reference 与代码不符或需要看完整实现时才打开源码。reference 文档中的行号基于生成时的代码版本，若已发生改动，以源码为准并同步更新文档。**完成改动后必须同步更新受影响的 reference 文档与索引。**

---

## 1. 快速定位表（我想找 X → 打开哪个文件）

### 1.1 业务功能

| 需求 | 入口（源文件） | 详细参考 |
| --- | --- | --- |
| 账户登录（密码/验证码/扫码）、登出、刷新 | `src/pages/account.tsx`、`src/utils/accountService.ts` | [pages_account.md](reference/frontend/pages_account.md)、[utils_services_a.md](reference/frontend/utils_services_a.md)、[services_account.md](reference/backend/services_account.md) |
| 账户不可用 / 重新登录（不强制输手机号、扫码校验账户身份） | `src/utils/accountAvailability.ts`、`src/pages/account.tsx`（`handleOpenRelogin` / `finishRelogin`）、后端 `AccountService::complete_login_from_token` 的 `expected_user_id` 校验 | [utils_services_b.md](reference/frontend/utils_services_b.md)、[pages_account.md](reference/frontend/pages_account.md)、[services_account.md](reference/backend/services_account.md) |
| 数美设备指纹频繁失败（重启电脑 + 同步时区提示） | `src-tauri/src/services/skland_service.rs`（`fetch_new_did`）、`src-tauri/src/utils/api_health.rs`（`DeviceFingerprint`）、`src/utils/crashReporting.ts` | [services_skland.md](reference/backend/services_skland.md)、[utils.md](reference/backend/utils.md)、[utils_services_b.md](reference/frontend/utils_services_b.md) |
| 森空岛用户资料（昵称/头像/游戏等级） | `src/utils/accountService.ts` → `get_skland_user_info` | [services_account.md](reference/backend/services_account.md)、[services_skland.md](reference/backend/services_skland.md) |
| **图片路径判定（内置资源 vs 设备绝对路径）**：Android 上头像/缓存图路径以 `/data/user/0/...` 开头，不能按「`/` 开头即内置资源」处理 | `src/utils/assetPath.ts`（`isBundledAssetPath`），被 `imageLoader.tsx` / `imageCacheManager.ts` / `remote-thumb.tsx` 复用 | [utils_services_b.md](reference/frontend/utils_services_b.md) |
| **Feed 固定账户（设置项）**：固定森空岛媒体推送使用的账号，避免多账号时点赞/收藏落到别的号 | `src/utils/feedAccountService.ts`（配置键 `feed_pinned_account_id`）、`src/pages/settings.tsx`（`settings-feed-pinned-account`）、`src/pages/media-feed.tsx`（`resolveFeedAccount`） | [utils_services_b.md](reference/frontend/utils_services_b.md)、[pages_settings_developer.md](reference/frontend/pages_settings_developer.md)、[components_settings_panels.md](reference/frontend/components_settings_panels.md) |
| **抽卡数据授权（u8token 不落盘，每次现换；官服/B服同一链路）** | `src/pages/account.tsx`（`openAuthStep` / `runAuthorizeRole` / `handleRevokeRoleU8`）、后端 `AccountService::authorize_role_u8token` / `revoke_role_u8token` / `fetch_role_u8token`，命令 `authorize_role_u8token` / `revoke_role_u8token`，`SklandService::get_u8_token_by_uid` | [services_account.md](reference/backend/services_account.md)、[services_skland.md](reference/backend/services_skland.md)、[pages_account.md](reference/frontend/pages_account.md)、[api_communication.md](api_communication.md) |
| **删除森空岛账户（父账户 + 全部角色 + 凭据）** | `src/pages/account.tsx`（`handleConfirmDeleteAccount` + 删除确认弹窗）、后端 `AccountService::delete_skland_account`，命令 `delete_skland_account`；与「解绑单个角色」的 `logout_account` 不同 | [pages_account.md](reference/frontend/pages_account.md)、[services_account.md](reference/backend/services_account.md)、[commands.md](reference/backend/commands.md) |
| 角色（干员）数据查询与缓存 | `src/utils/roleDataService.ts`、`roleDetailService.ts` | [utils_services_a.md](reference/frontend/utils_services_a.md)、`query_role_data` 见 [commands.md](reference/backend/commands.md) |
| **明日方舟数据（player/info、养成/仓库、签到）** | 后端 `src-tauri/src/services/arknights_service.rs`、`models/arknights.rs`、`commands/arknights.rs`；命令 `get_arknights_player_info` / `get_arknights_cultivate` / `get_arknights_attendance` / `do_arknights_attendance` | [services_others.md](reference/backend/services_others.md)、[models.md](reference/backend/models.md)、[commands.md](reference/backend/commands.md)、[api_communication.md](api_communication.md) §3.2.1 |
| **账户的游戏标识（终末地 / 明日方舟）** | 后端 `src-tauri/src/models/role.rs`（`GAME_*` 常量、`GameRoleBinding`）、`SklandService::extract_game_roles`、`AccountService::fetch_game_roles`；前端 `src/components/ui/game-badge.tsx`、`src/pages/account.tsx`（展开区按游戏分组） | [models.md](reference/backend/models.md)、[services_account.md](reference/backend/services_account.md)、[services_skland.md](reference/backend/services_skland.md)、[ui_components.md](reference/frontend/ui_components.md)、[pages_account.md](reference/frontend/pages_account.md) |
| **卡片 / 页面 → 支持的游戏（单一真值表）** | `src/config/gameSupport.ts`（`CARD_GAME_SUPPORT`/`PAGE_GAME_SUPPORT`）、`src/utils/roleGame.ts`（角色 → 游戏，带 TTL 缓存）、`src/utils/attendanceHelpers.ts`（明日方舟「今天是否已签到」） | [entry_and_app.md](reference/frontend/entry_and_app.md)、[utils_services_b.md](reference/frontend/utils_services_b.md) |
| **侧栏按游戏过滤 + 添加卡片门禁 + 卡片内游戏徽标 + 插件页面导航** | `src/components/dashboard-sidebar.tsx`（`visibleNavOrder` / `locationBlocked` / 插件导航 default 分支）、`src/components/add-card-modal.tsx`（右侧徽标 + 过滤）、`src/components/cards/*/index.tsx`（`filterAccountsForCard`）、`src/components/ui/game-badge.tsx`（`AccountNameLine`）、`src/plugins/registry.ts`（`usePluginPages`） | [components_sidebar_charts.md](reference/frontend/components_sidebar_charts.md)、[cards_core.md](reference/frontend/cards_core.md)、[cards_attendance_domain_spaceship.md](reference/frontend/cards_attendance_domain_spaceship.md)、[plugin_development.md](plugin_development.md) |
| 干员列表卡片 / 选择弹窗（实际生效实现） | `src/components/cards/character-list/char-select-modal.tsx` | [cards_character_list.md](reference/frontend/cards_character_list.md) |
| 卡片自动发现与注册 | `src/components/cards/registry/loader.ts` | [cards_core.md](reference/frontend/cards_core.md) |
| **插件系统（独立插件仓库 / git submodule 内置插件 / 热插拔 / iframe + 子进程双层权限沙箱 / 槽位注入 / 原生 Rust 后端）** | `src/plugins/`（`runtime.ts`、`builtinHost.ts`、`capabilities.ts`、`sandbox/`、`registry.ts`、`gameRegistry.ts`、`hostApi.ts`、`types.ts`）、`scripts/build-plugin-sandbox.mjs`、`scripts/build-builtin-plugins.mjs`、`plugins/cloud/`（submodule）、`src/pages/plugins.tsx`（`/plugins`）、`src/pages/marketplace.tsx`（独立全屏插件市场页 `/marketplace`，`src/layouts/fullscreen.tsx` 承载）、`src/utils/marketplaceService.ts`（市场 API 封装）、`src/utils/pluginService.ts`、后端 `services/plugin_service.rs` + `plugin_permissions.rs` + `plugin_backend.rs` + `native_plugin_child.rs` + `native_plugin_runtime.rs` + `commands/plugin.rs`、`examples/plugins/sample-game/`、`examples/plugins/native-hello/` | [plugin_development.md](plugin_development.md)、[reference/frontend/plugin_sandbox.md](reference/frontend/plugin_sandbox.md)、[reference/backend/plugin_sandbox.md](reference/backend/plugin_sandbox.md)、[reference/backend/plugin_backend.md](reference/backend/plugin_backend.md) |
| 应用启动 Splash 与初始数据加载 | `index.html`、`src/utils/startupProgress.ts` | [entry_and_app.md](reference/frontend/entry_and_app.md)、[utils_services_b.md](reference/frontend/utils_services_b.md) |
| **首次启动引导（OOBE）与蒙版引导** | 语言（下拉框） → 外观 → 账户 → 偏好 → 完成 5 步引导，完成后写入 `oobe_completed` / `oobe_version` / `oobe_completed_at`；随后主界面首次进入时播放蒙版高亮引导：自动切换页面依次展示仪表板、干员、蚀刻章、签到、抽卡、待办、地区、帝江号、公开招募、基地、游戏数据、账户、设置，以及视图切换、游戏启动器、森空岛社区（桌面 17 步 / 窄屏 14 步），看完或跳过写入 `oobe_guide_completed`；**引导/重播期间通过 `guidePreview` store 启用静态示例数据**，布局三个前台均渲染 `GuideSamplePage`（薄入口按路由分发到 `components/guide-sample/` 下 15 个纯展示模板，复刻真实页面版式并填充 `data/guideSnapshot` 离线快照数据，图片全部为 `public/assets/guide-snapshot/` 本地资源；仪表板采用重新设计的 12 栏等高水平带布局），账户/标签服务返回快照数据、卡片启动自动签到在预览期间跳过，不挂载真实页面、不请求远程 API；开发者页提供「重新播放」按钮，分别派发 `replayOobe` / `replayOobeGuide` 窗口事件重播 OOBE 与蒙版引导 | `src/components/oobe-flow.tsx`、`src/components/ui/mask-guide.tsx`、`src/components/app-guide.tsx`、`src/components/guide-sample-page.tsx`、`src/components/guide-sample/`、`src/data/guideSnapshot.ts`、`scripts/export-guide-snapshot.py`、`src/stores/guidePreview.ts`、`src/utils/oobe.ts`、`src/utils/accountService.ts`、`src/layouts/dashboard.tsx`、`src/components/dashboard-sidebar.tsx`、`src/App.tsx`、`src/main.tsx`、`src/pages/developer.tsx` | [components_dialogs.md](reference/frontend/components_dialogs.md)、[ui_components.md](reference/frontend/ui_components.md)、[utils_services_a.md](reference/frontend/utils_services_a.md)、[utils_services_b.md](reference/frontend/utils_services_b.md)、[entry_and_app.md](reference/frontend/entry_and_app.md)、[pages_core.md](reference/frontend/pages_core.md)、[components_sidebar_charts.md](reference/frontend/components_sidebar_charts.md)、[pages_settings_developer.md](reference/frontend/pages_settings_developer.md) |
| **启动过场动画（遮罩揭示 Logo，可配置时长）** | `src/utils/splashAnimation.ts`（矢量几何）、`src/utils/splashSettings.ts`（时长配置） | [utils_services_b.md](reference/frontend/utils_services_b.md) |
| 卡片内部配置存取 | `src/utils/cardConfigService.ts`、`commands/card_config.rs` | [utils_services_a.md](reference/frontend/utils_services_a.md)、[card_configuration.md](card_configuration.md) |
| **机密存储（凭据放 OS 凭据库）** | `src-tauri/src/services/secret_registry.rs`（登记表）、`secret_store.rs`（凭据库）、`commands/config.rs` | [secure_storage.md](secure_storage.md)、[services_others.md](reference/backend/services_others.md) |
| 系统资源卡片（原子/卡片组、指标配置） | `src/components/cards/system-resource/`、`src/utils/systemResourceService.ts`、`commands/system_resource.rs` | [cards_system_todo.md](reference/frontend/cards_system_todo.md)、[services_others.md](reference/backend/services_others.md) |
| To-Do 卡片 / 页面 / 弹窗 | `src/components/cards/todo/`、`src/stores/todoStore.ts`、`src/pages/todo.tsx` | [cards_system_todo.md](reference/frontend/cards_system_todo.md) |
| 卡片全局默认值（系统资源 / To-Do） | `src/components/system-resource-settings.tsx`、`src/components/todo-settings.tsx` | [cards_system_todo.md](reference/frontend/cards_system_todo.md) |
| 仪表板布局 / 标签页（多 Tab） | `src/pages/dashboard.tsx`、`src/utils/dashboardConfig.ts` | [pages_core.md](reference/frontend/pages_core.md)、[utils_services_a.md](reference/frontend/utils_services_a.md) |
| 仪表盘主界面（标签页总览 + 快照缩略图）；侧栏「仪表盘」父节点进入主界面 | `src/pages/dashboard.tsx`（selector 视图）、`src/components/tab-selector.tsx`、`src/components/tab-snapshot.tsx` | [pages_core.md](reference/frontend/pages_core.md)、[components_dialogs.md](reference/frontend/components_dialogs.md) |
| 仪表盘标签页快照（离开标签页时截取内容区左上角落盘） | `src/utils/tabSnapshotService.ts`、`src-tauri/src/commands/window.rs`（`save_tab_snapshot`/`delete_tab_snapshot`，PrintWindow） | [utils_services_a.md](reference/frontend/utils_services_a.md)、[commands.md](reference/backend/commands.md) |
| 侧边栏拖拽换位 FLIP 动画（导航项/标签页） | `src/hooks/useFlipList.ts`、`src/components/dashboard-sidebar.tsx` | [components_sidebar_charts.md](reference/frontend/components_sidebar_charts.md)、[entry_and_app.md](reference/frontend/entry_and_app.md) |
| 每日签到（**卡片与签到页面共用 `src/utils/attendanceService.ts`**） | `src/components/cards/attendance/index.tsx`、`pages/attendance.tsx`、`utils/attendanceService.ts`、`utils/attendanceHelpers.ts`、`commands/attendance.rs` |
| **批量签到 + 每账号自动签到开关（无卡片也能自动签）** | `src/components/cards/attendance/attendance-batch-modal.tsx`、`pages/attendance.tsx`（右上角入口）、`cards/startup-service.ts`（`setAutoSign` 单一真值 + `runAll` 内置兜底）、`commands/arknights.rs`（`do_batch_attendance`） | [cards_attendance_domain_spaceship.md](reference/frontend/cards_attendance_domain_spaceship.md)、[commands.md](reference/backend/commands.md) |
| 区域信息卡片 / 独立页面（`/domain`） | `src/components/cards/domain-info/`（含 `domain-shared.ts`）、`src/pages/domain.tsx` | [cards_attendance_domain_spaceship.md](reference/frontend/cards_attendance_domain_spaceship.md)、[pages_core.md](reference/frontend/pages_core.md) |
| 帝江号卡片 / 独立页面（`/spaceship`） | `src/components/cards/spaceship/`（含 `spaceship-shared.ts`）、`src/pages/spaceship.tsx` | [cards_attendance_domain_spaceship.md](reference/frontend/cards_attendance_domain_spaceship.md)、[pages_core.md](reference/frontend/pages_core.md) |
| **公开招募卡片 / 独立页面（`/recruitment`，明日方舟：4 个招募位 + 倒计时）** | `src/components/cards/recruitment/`（含 `recruit-shared.ts`）、`src/pages/recruitment.tsx` | [cards_attendance_domain_spaceship.md](reference/frontend/cards_attendance_domain_spaceship.md)、[pages_core.md](reference/frontend/pages_core.md) |
| **基地数据卡片 / 独立页面（`/building`，明日方舟：无人机/休息进度/设施）** | `src/components/cards/building/`（含 `building-shared.ts`）、`src/pages/building.tsx` | [cards_attendance_domain_spaceship.md](reference/frontend/cards_attendance_domain_spaceship.md)、[pages_core.md](reference/frontend/pages_core.md) |
| **游戏数据页面（`/game-data`，明日方舟：章节/活动进度，页面专属无卡片）** | `src/pages/game-data.tsx`、`src/types/arknights.ts`、`src/utils/arknightsDataService.ts` | [pages_core.md](reference/frontend/pages_core.md)、[types_locales_styles.md](reference/frontend/types_locales_styles.md)、[utils_services_a.md](reference/frontend/utils_services_a.md) |
| **森空岛媒体推送**（侧栏使用 `public/assets/skland-logo.svg` 品牌标识，搜索 / 账户 / 筛选分组各自采用毛玻璃卡片；顶部下拉刷新；首页纵向虚拟帖子流使用独立毛玻璃卡片；按 `viewKind` 区分视频、图片图集、正文含图/文字帖；单行最多 4 张图、表态贴纸、点赞/收藏/评论；版区 / 话题 / 搜索 / 作者主页 / 消息 / 合集 / 视频连播） | `src/pages/media-feed.tsx`、`public/assets/skland-logo.svg`、`src/components/feed/`、`src/utils/feedService.ts`、`src/utils/feedWebService.ts`、`src/types/feed.ts`、`src/types/feedWeb.ts`、后端 `src-tauri/src/{commands,models,services}/feed*` | [feed_api.md](feed_api.md)、[pages_core.md](reference/frontend/pages_core.md)、[ui_components.md](reference/frontend/ui_components.md)、[commands.md](reference/backend/commands.md)、[services_skland.md](reference/backend/services_skland.md) |
| **森空岛网页版 Feed 扩展**（版区 / 话题 / 热门标签 / 网页评论与楼中楼 / 表态 / 屏蔽 / 图片上传 / 创作管理 / 本地草稿） | `src/components/feed/feed-boards-view.tsx`、`src/components/feed/feed-discovery-views.tsx`、`src/components/feed/feed-web-comments.tsx`、`src/utils/feedWebService.ts`、`src/types/feedWeb.ts`、`src-tauri/src/commands/feed_web.rs`、`src-tauri/src/services/feed_web_service.rs`、`src-tauri/src/models/feed_web.rs` | [feed_api.md](feed_api.md) §15、[commands.md](reference/backend/commands.md)、[models.md](reference/backend/models.md)、[utils_services_b.md](reference/frontend/utils_services_b.md)、[ui_components.md](reference/frontend/ui_components.md) |
| 抽卡记录同步与统计（**终末地 + 明日方舟，两套 API 分流**） | `src/pages/gacha-records.tsx`、`services/gacha_service.rs`（终末地 `ef-webview`）、**`services/arknights_gacha_service.rs`（明日方舟 `ak-webview`）**、命令层唯一分流点 `commands/gacha.rs::lookup_role_owner`（`RoleOwner.game` → `is_arknights()`） | [pages_game_data.md](reference/frontend/pages_game_data.md)、[services_others.md](reference/backend/services_others.md)（含两套 API 差异对照表） |
| 抽卡图表与逐池六星间隔统计 | `src/components/gacha-pity-chart.tsx`、`gacha-stat-charts.tsx`、`src/utils/gachaIntervals.ts` | [components_sidebar_charts.md](reference/frontend/components_sidebar_charts.md)、[utils_services_b.md](reference/frontend/utils_services_b.md) |
| **抽卡趣味统计（卡片内一排标签：单抽出红 / 十连 N 红 / 十连公招紫色；同池且间隔 <1.5 秒视为一次连抽）** | `src/components/gacha-fun-stats.tsx`、`src/utils/gachaPulls.ts` | [components_sidebar_charts.md](reference/frontend/components_sidebar_charts.md)、[utils_services_b.md](reference/frontend/utils_services_b.md) |
| 启动器：下载/校验/切服/进程管理 | `src/components/game-action-panel.tsx`、`src/utils/launcherService.ts` | [components_game_action_panel.md](reference/frontend/components_game_action_panel.md)、[utils_services_a.md](reference/frontend/utils_services_a.md)、[services_launcher.md](reference/backend/services_launcher.md) |
| 游戏界面右侧官方社媒栏（浮标 + 靠近展开 + 二维码 flyout，数据来自 `get_sidebar`） | `src/components/game-sidebar-rail.tsx`、`src/layouts/dashboard.tsx`、后端 `GameLauncherService::get_notice_content` / `parse_sidebars` | [components_dialogs.md](reference/frontend/components_dialogs.md)、[pages_core.md](reference/frontend/pages_core.md)、[services_launcher.md](reference/backend/services_launcher.md)、[models.md](reference/backend/models.md) |
| 启动器右侧公告 Tab 行右端游戏内公告图标与官方公告网页悬浮 Modal（终末地 + 明日方舟；iframe + WVSDK `hg_iframe` 桥，终末地假 `ready` 自动重试、已读存 localStorage 跨重启；明日方舟靠主窗口官方客户端 UA + `hg_iframe` 接管页面自带关闭按钮/外链，`onLoad` 判就绪、已读由页面自身 localStorage 持久化） | `src/components/game-bulletin-modal.tsx`、`src/components/game-page.tsx`、`src-tauri/src/lib.rs`（`HG_GAME_CLIENT_USER_AGENT`） | [components_dialogs.md](reference/frontend/components_dialogs.md)、[bootstrap.md](reference/backend/bootstrap.md) |
| **终末地游戏内截图图库（入口在右上角渠道指示下方；浏览/预览/删除；OCR 默认关闭，开启后 Rust PP-OCRv5 优先识别左下角页脚 UID/昵称、必要时回退整图，按 API 账户名筛选，读取 `Pictures/ENDFIELD`）** | `src/components/endfield-screenshot-gallery.tsx`、`src/utils/screenshotGalleryService.ts`、`src/utils/screenshotGalleryOcr.ts`、`src/stores/screenshotGallery.ts`、`src/utils/accountService.ts`、`src-tauri/src/commands/image.rs`、`src-tauri/src/commands/ocr.rs`、`src-tauri/src/ocr/` | [components_dialogs.md](reference/frontend/components_dialogs.md)、[utils_services_b.md](reference/frontend/utils_services_b.md)、[commands.md](reference/backend/commands.md)、[bootstrap.md](reference/backend/bootstrap.md) |
| **明日方舟截图图库（同一入口按钮、同一开关 store；**无 OCR**：`Pictures/Arknights_Screenshots` 下的一级子目录名即游戏账号 id，后端按子目录枚举并打 `accountId`，前端直接按账号筛选；本地账户 API 昵称仅作展示增强）** | `src/components/arknights-screenshot-gallery.tsx`、`src/utils/arknightsScreenshotService.ts`、`src/stores/screenshotGallery.ts`、`src-tauri/src/commands/image.rs`（`get_arknights_screenshots` / `delete_arknights_screenshot`） | [components_dialogs.md](reference/frontend/components_dialogs.md)、[utils_services_b.md](reference/frontend/utils_services_b.md)、[commands.md](reference/backend/commands.md)、[ipc_index.md](reference/ipc_index.md) |
| 游戏界面左侧游戏切换栏（终末地 / 明日方舟 / 插件注册的游戏，贴左边缘悬停展开；切换后标题栏标题与整套按游戏分区的配置随之更换） | `src/components/game-switch-rail.tsx`、`src/stores/launcherGame.ts`、`src/components/custom-titlebar.tsx`、`src/plugins/gameRegistry.ts` | [components_dialogs.md](reference/frontend/components_dialogs.md)、[entry_and_app.md](reference/frontend/entry_and_app.md)、[utils_services_a.md](reference/frontend/utils_services_a.md)、[plugin_development.md](plugin_development.md) |
| 游戏界面整页推移（切游戏时旧页往一个方向退出、新页从另一方向进入，两页同场各带自己的数据） | `src/layouts/dashboard.tsx`、`src/components/game-page.tsx`、`src/components/custom-titlebar.tsx`、`src/components/game-action-panel.tsx`、`src/stores/launcherGame.ts` | [pages_core.md](reference/frontend/pages_core.md)、[components_dialogs.md](reference/frontend/components_dialogs.md)、[entry_and_app.md](reference/frontend/entry_and_app.md) |
| 启动游戏 / 免启动器启动 / 为什么要 UAC / Steam Overlay 注入链 | `src-tauri/src/commands/launcher.rs`（`launcher_start_game`）、`src-tauri/src/utils/official_launcher.rs` | [commands.md](reference/backend/commands.md)、[utils.md](reference/backend/utils.md) |
| 静默启动、单实例转发、游戏快捷方式与命令行、Steam 第三方游戏注入（名字/图标/DX11/Overlay 管理员快捷方式）、DX11 启动（`--dx11` / `-force-d3d11`） | `src-tauri/src/lib.rs`、`src-tauri/src/commands/startup.rs`、`src-tauri/src/utils/steam.rs`、`src-tauri/src/utils/game_icon.rs`、`src/components/game-launch-settings.tsx` | [bootstrap.md](reference/backend/bootstrap.md)、[commands.md](reference/backend/commands.md)、[utils.md](reference/backend/utils.md)、[components_settings_panels.md](reference/frontend/components_settings_panels.md) |
| 应用自更新（桌面 updater；Android Release APK 下载并手动安装） | `src/utils/updateService.ts`、`src/components/update-dialog-host.tsx`（全局弹窗宿主）、`commands/updater.rs`、`plugins/apk-installer/` | [utils_services_b.md](reference/frontend/utils_services_b.md)、[components_settings_panels.md](reference/frontend/components_settings_panels.md)、[commands.md](reference/backend/commands.md)、[bootstrap.md](reference/backend/bootstrap.md) |
| 运营公告（manage 控制台发布；urgent 启动强弹窗、info 进消息中心，未读才展示） | `src/utils/announcementService.ts`、`src/components/announcement-host.tsx`（全局弹窗宿主，挂在 `provider.tsx`）；服务端见 F:\endprotocol-manage | [utils_services_b.md](reference/frontend/utils_services_b.md)、[components_settings_panels.md](reference/frontend/components_settings_panels.md)、[entry_and_app.md](reference/frontend/entry_and_app.md) |
| 外观设置（主题/背景/取色） | `src/components/appearance-settings.tsx` | [components_settings_panels.md](reference/frontend/components_settings_panels.md) |
| 设置页 / 开发者页 | `src/pages/settings.tsx`、`src/pages/developer.tsx` | [pages_settings_developer.md](reference/frontend/pages_settings_developer.md) |
| 托盘与托盘面板 | `src-tauri/src/tray.rs`、`src/utils/trayService.ts`（数据组装）、`src/components/tray-panel.tsx`、`src/tray-panel.tsx` | [bootstrap.md](reference/backend/bootstrap.md)、[components_settings_panels.md](reference/frontend/components_settings_panels.md)、[entry_and_app.md](reference/frontend/entry_and_app.md)、[utils_services_a.md](reference/frontend/utils_services_a.md) |
| **后台任务中心（所有长任务的统一进度入口：应用更新 / 游戏更新·部署·校验·预下载 / 切服 / 抽卡同步 / OCR 索引）** | `src/utils/taskStore.ts`（单一数据源）、`src/utils/launcherTasks.ts`（启动器事件桥）、`src/components/background-tasks.tsx`（标题栏图标 + 面板） | [utils_services_a.md](reference/frontend/utils_services_a.md)、[components_dialogs.md](reference/frontend/components_dialogs.md) |
| 窗口控制（最小化/最大化/关闭/托盘化） | `src/components/custom-titlebar.tsx`、`commands/window.rs` | [components_dialogs.md](reference/frontend/components_dialogs.md)、[commands.md](reference/backend/commands.md) |
| 屏幕取色器 | `src/components/screen-color-picker.tsx`、`commands/color_picker.rs` | [components_dialogs.md](reference/frontend/components_dialogs.md) |
| 图片缓存与背景图管理 | `src/utils/imageCacheManager.ts`、`src/utils/assetPath.ts`、`commands/image.rs`、`services/avatar_cache_service.rs` | [utils_services_b.md](reference/frontend/utils_services_b.md)、[services_others.md](reference/backend/services_others.md) |
| Wiki 表格/技能描述解析 | `src/utils/wikiTableParser.ts`、`skillDescParser.tsx` | [utils_services_b.md](reference/frontend/utils_services_b.md) |
| 网络代理（HTTP / SOCKS5、系统代理读取、连通性测试） | `src/components/network-settings.tsx`、`src/utils/proxyService.ts`、`src-tauri/src/commands/proxy.rs`、`src-tauri/src/utils/proxy.rs` | [components_settings_panels.md](reference/frontend/components_settings_panels.md)、[utils_services_a.md](reference/frontend/utils_services_a.md)、[commands.md](reference/backend/commands.md)、[utils.md](reference/backend/utils.md) |
| 网络抓包（开发者页） | `src-tauri/src/utils/capture.rs` | [utils.md](reference/backend/utils.md) |
| 内嵌浏览器（原生子 Webview，加载禁嵌站点；森空岛网页自动登录） | `src/components/in-app-browser.tsx`、`src/stores/inAppBrowser.ts`、`src/utils/browserViewService.ts`、`src/utils/sklandWebAuthService.ts`、`src-tauri/src/commands/browser.rs`、`src-tauri/src/lib.rs`（`on_page_load` 桥） | [components_settings_panels.md](reference/frontend/components_settings_panels.md)、[utils_services_b.md](reference/frontend/utils_services_b.md)、[commands.md](reference/backend/commands.md)、[bootstrap.md](reference/backend/bootstrap.md) |
| **Android 适配（平台门控总览）** | `src/utils/platform.ts`（`isMobileApp` 等）、`src-tauri/Cargo.toml`（桌面 target 依赖段）、`src-tauri/src/lib.rs`（`cfg(desktop)`/`cfg(mobile)` 分支）、`src-tauri/tauri.android.conf.json` | [development.md](development.md) §2.1 差异表、[utils_services_b.md](reference/frontend/utils_services_b.md)（platform.ts）、[bootstrap.md](reference/backend/bootstrap.md)（lib.rs / Cargo.toml / android 配置） |
| **移动端 UI 适配（悬停失效 / 底部导航 / 底部抽屉 / 安全区）** | `src/utils/platform.ts`（`isTouchPrimaryDevice`/`supportsHover`）、`src/hooks/useMediaQuery.ts`、`src/styles/globals.css`（移动端适配层）、`src/components/mobile-bottom-nav.tsx`、`src/components/me-page.tsx`（**窄屏「我的」页**）、`src/components/add-account-modal.tsx`（**窄屏添加账户弹窗**）、`src/components/ui/modal.tsx`、`src/layouts/dashboard.tsx` | [types_locales_styles.md](reference/frontend/types_locales_styles.md)（globals.css 移动端适配层）、[entry_and_app.md](reference/frontend/entry_and_app.md)（useMediaQuery）、[components_sidebar_charts.md](reference/frontend/components_sidebar_charts.md)（mobile-bottom-nav、me-page、add-account-modal）、[ui_components.md](reference/frontend/ui_components.md)（modal 底部抽屉）、[pages_core.md](reference/frontend/pages_core.md)（dashboard 窄屏外壳、account 窄屏分流） |

| **云服务（内置插件 cloud，原云端签到；独立插件仓库 + 子模块内置 + 后端 crate）** | 独立仓库 [mon3tr-dev/endprotocol-plugin-cloud](https://github.com/mon3tr-dev/endprotocol-plugin-cloud)（主仓库子模块 `plugins/cloud/`：前端 `src/`、宿主 shim `src/host/`、Rust crate `backend/`、`scripts/build.mjs`、`.github/workflows/release.yml`）；宿主侧桥接 `src/plugins/builtinHost.ts`、`src-tauri/src/services/plugin_backend.rs`、`plugin_backend_call` 命令；随包产物 `dist/__builtin/cloud/` | [plugin_development.md](plugin_development.md)、[plugin_backend.md](reference/backend/plugin_backend.md)、[plugin_sandbox.md](reference/backend/plugin_sandbox.md) |
| **云端抽卡记录同步（对比同步 + 分歧弹窗裁决 + 抽卡页槽位注入）** | cloud 插件仓库 `src/syncStore.ts`、`GachaSyncModal.tsx`、`GachaConflictHost.tsx`、`badges.tsx`；宿主仅提供槽位 `gacha.page.actions`（`src/pages/gacha-records.tsx`）与 `app.global`（`src/provider.tsx`），插件停用即回收注入 | 插件仓库 `README.md`、[plugin_development.md](plugin_development.md)、[pages_game_data.md](reference/frontend/pages_game_data.md) |
| **云端签到服务端（独立公开仓库，可自托管）** | `F:/endprotocol-cloud`（GitHub: [mon3tr-dev/endprotocol-cloud](https://github.com/mon3tr-dev/endprotocol-cloud)）：Cloudflare Worker + D1 + R2 + HeroUI Dashboard（复刻客户端界面，栏目独立成页，侧栏含当前游戏开关）+ Turnstile；托管实例 `https://cloud.msk-network.cn` | [README.md](https://github.com/mon3tr-dev/endprotocol-cloud/blob/main/README.md)、[API.md](https://github.com/mon3tr-dev/endprotocol-cloud/blob/main/API.md)、[openapi.yaml](https://github.com/mon3tr-dev/endprotocol-cloud/blob/main/openapi.yaml) |

### 1.2 横切关注点

| 需求 | 位置 | 详细参考 |
| --- | --- | --- |
| **IPC 命令在哪定义 / 前端谁调用** | 生成的对照表 | [ipc_index.md](reference/ipc_index.md)（235 个命令全表） |
| 新增/修改一个 Tauri 命令 | `src-tauri/src/commands/`、`src-tauri/src/lib.rs` | [commands.md](reference/backend/commands.md)、[bootstrap.md](reference/backend/bootstrap.md)、[backend_development.md](backend_development.md) |
| 错误类型与转换 | `src-tauri/src/utils/error.rs` | [utils.md](reference/backend/utils.md) |
| 加密与签名（RSA/AES/DES/HMAC） | `src-tauri/src/utils/hg_crypto.rs`、`services/skland_service.rs` | [utils.md](reference/backend/utils.md)、[services_skland.md](reference/backend/services_skland.md) |
| **日志/界面脱敏（令牌遮罩）** | `src-tauri/src/utils/redact.rs`、`src/utils/redact.ts` | [utils.md](reference/backend/utils.md) |
| HTTP 客户端与超时 | `src-tauri/src/utils/http_client.rs` | [utils.md](reference/backend/utils.md) |
| 日志（前端/后端） | `src/utils/logger.ts`、`src-tauri/src/utils/logger.rs` | [utils_services_b.md](reference/frontend/utils_services_b.md)、[utils.md](reference/backend/utils.md) |
| 崩溃提示 / 日志导出 / 错因判断 / API 熔断 | `src/utils/crashReporting.ts`、`src/components/crash-report-host.tsx`、`src-tauri/src/utils/{crash,api_health,diagnostics}.rs` | [utils_services_b.md](reference/frontend/utils_services_b.md)、[ui_components.md](reference/frontend/ui_components.md)、[utils.md](reference/backend/utils.md) |
| 数据模型（结构体定义） | `src-tauri/src/models/` | [models.md](reference/backend/models.md) |
| TypeScript 类型 | `src/types/` | [types_locales_styles.md](reference/frontend/types_locales_styles.md) |
| **应用版本 / 项目版本代号** | 版本号由 CI 从 git tag 注入 `package.json` 与 `src-tauri/tauri.conf.json`；代号在 `package.json` 的 `codename`（当前 `wafarin`），经 `vite.config.ts` → `src/utils/appInfoService.ts`（`APP_CODENAME`）供标题栏（名称下方右对齐小字）、设置页关于卡（右侧带日文引号的大号纯文字 `「wafarin」`，位置在版本号旁而非徽标）、「我的」页展示；启动 Splash 另在 `index.html` 静态展示（名称上方左对齐）；Splash/标题栏/设置页代号前景统一用 Segoe Print 手写体 + 华法琳主色调渐变（血液红→宝石蓝，见 `globals.css` 的 `--codename-gradient` 与 `.codename-accent-text`） | [entry_and_app.md](reference/frontend/entry_and_app.md)、[components_dialogs.md](reference/frontend/components_dialogs.md)、[utils_services_b.md](reference/frontend/utils_services_b.md)（appInfoService.ts） |
| 国际化文案 | `src/locales/{zh,en}/translation.json`、`src/i18n.ts` | [types_locales_styles.md](reference/frontend/types_locales_styles.md) |
| 全局样式 / 主题变量 / 玻璃拟态 | `src/styles/globals.css`、`src/utils/theme.ts` | [types_locales_styles.md](reference/frontend/types_locales_styles.md)、[utils_services_a.md](reference/frontend/utils_services_a.md) |
| 通用 UI 组件（按钮/弹窗/选择器…）与悬停提示 | `src/components/ui/`、`src/components/native-tooltip-host.tsx`（原生 `title` 全局替换玻璃气泡） | [ui_components.md](reference/frontend/ui_components.md) |
| 路由与应用入口 | `src/main.tsx`、`src/App.tsx` | [entry_and_app.md](reference/frontend/entry_and_app.md) |
| 卡片间事件联动 | `window` CustomEvent `"cardAction"` | [cards_core.md](reference/frontend/cards_core.md) |
| 状态事件（Tauri emit/listen） | 各 service / 组件的 `emit`/`listen` | 各 reference 文档的「备注」段落 |

---

## 2. 开发指南（11 篇）

| 文件 | 内容 |
| --- | --- |
| [project_structure.md](project_structure.md) | 项目概述、技术栈、目录结构、启动与核心数据流 |
| [development.md](development.md) | **开发者环境与构建**：本机/CI 构建、**Android 构建与平台差异表**、验证命令、提交规范 |
| [frontend_development.md](frontend_development.md) | 前端目录约定、编码规范、新增卡片/页面/命令调用的方法 |
| [backend_development.md](backend_development.md) | Rust 分层、错误处理、异步与状态管理、加密签名说明 |
| [api_communication.md](api_communication.md) | IPC 机制、命名规范、登录/懒加载/配置同步等数据流 |
| [card_development.md](card_development.md) | 卡片插件化开发完整指南（3 步新增卡片、meta 契约、最佳实践） |
| [plugin_development.md](plugin_development.md) | **插件系统开发指南**：独立插件仓库与 git submodule 内置插件格式、`plugins/*` 构建到 `public/__builtin`、宿主模块 shim 与 `plugin_backend_call` 后端桥、清单与入口契约、iframe + 子进程双层权限沙箱、`ctx` 上下文、页面 / 游戏 / 槽位注入、宿主 API、热插拔、内置覆盖更新与发布工作流模板 |
| [card_configuration.md](card_configuration.md) | 卡片配置存储结构、前后端 API、旧格式迁移 |
| [secure_storage.md](secure_storage.md) | **机密存储**：OS 凭据库架构、**机密字段登记表**、新增机密字段的流程 |
| [feed_api.md](feed_api.md) | **森空岛首页媒体推送（推荐流）逆向说明**：`rec/index` 分页与 `list_id` 会话、内容/评论数据结构、点赞·收藏·关注·评论（**各有独立的正向/取消端点，不是 toggle**）、埋点回传闭环（`track.requestId`）、**作者主页 `user/center` + 作品列表、搜索（热词/联想/结果 + `head` 聚合区）、视频连播流 `video/rec/index`**、**消息中心（`unread/count` · `unread/latest` · `notification/activity/list`，`total` 只算互动的坑）、我的收藏 `action/list?action=21`（**筛选排序只能前端做**）、合集 `item/volume/*` 与 `action=41`**、`skland://rn` 深链、未验证接口清单 |
| [memory_optimization_report.md](memory_optimization_report.md) | **内存优化报告**：分进程基线、分层归因（Rust / renderer / JS 堆 / 系统资源）、优化项清单与风险等级、前后对比、回归验证、剩余风险 |

---

## 3. 文件参考（30 篇）

### 3.1 后端 `src-tauri/`

| 文件 | 覆盖范围 |
| --- | --- |
| [reference/backend/bootstrap.md](reference/backend/bootstrap.md) | `main.rs`、`lib.rs`（含全部命令注册清单）、`tray.rs`、`build.rs`、`Cargo.toml`、`tauri.conf.json`、`capabilities/*`、`examples/sign_test.rs` |
| [reference/backend/commands.md](reference/backend/commands.md) | `commands/` 全部 23 个文件、**235 个唯一 `#[tauri::command]` 命令**：参数、返回值、内部调用链（含 `plugin.rs` 的插件命令与 `plugin_backend_call`、`proxy.rs` 的 5 个代理命令、`window.rs` 的快照命令、`account.rs` 的按角色 u8token 授权命令、**`arknights.rs` 的 4 个《明日方舟》数据命令**、**`gacha.rs` 的两个游戏抽卡分流命令 + `get_arknights_gacha_categories`**、**`image.rs` 的终末地截图图库命令**） |
| [reference/backend/models.md](reference/backend/models.md) | `models/` 全部 8 个文件：`account.rs`、**`arknights.rs`（《明日方舟》player/info / cultivate / attendance 模型）**、`char_detail.rs`、`gacha.rs`、`game.rs`、`login.rs`、`role.rs` 的结构体字段与 serde 映射 |
| [reference/backend/services_account.md](reference/backend/services_account.md) | `services/account_service.rs`（约 3100 行）：登录、凭证刷新、角色数据、状态中枢 |
| [reference/backend/services_skland.md](reference/backend/services_skland.md) | `services/skland_service.rs`：森空岛 API 端点总表、签名与加密流程 |
| [reference/backend/services_launcher.md](reference/backend/services_launcher.md) | `services/game_launcher_service.rs`（约 2960 行）：下载/校验/切服/进度事件 |
| [reference/backend/plugin_sandbox.md](reference/backend/plugin_sandbox.md) | **插件权限沙箱与原生后端**：`plugin_permissions.rs`（最小权限声明、声明指纹、用户逐项授权、URL/命令/config 白名单）、`native_plugin_child.rs`（`--ep-plugin-host` 子进程 C ABI + stdio JSON-RPC）、`native_plugin_runtime.rs`（主进程权限裁决与进程管理）、`utils/job_object.rs`、新增 `commands/plugin.rs` 命令表 |
| [reference/backend/plugin_backend.md](reference/backend/plugin_backend.md) | **内置插件 Rust 后端桥**：`services/plugin_backend.rs`（`PluginBackendRegistry` / `HostBridge`：配置、HTTP、错误描述、版本、应用数据目录）、`commands/plugin.rs` 的 `plugin_backend_call`、`plugins/cloud/backend`（`endprotocol-cloud-plugin` crate 路径依赖） |
| [reference/backend/services_others.md](reference/backend/services_others.md) | **`arknights_gacha_service`（《明日方舟》寻访记录服务：ak-webview 的 cate/history 抓取、归一化与文件缓存，含与终末地的 API 差异对照表）**、**`arknights_service`（《明日方舟》数据服务：player/info、cultivate、attendance 的拉取/解析/文件缓存）**、`gacha_service`（终末地 ef-webview）、`char_detail_service`、`char_wiki_detail_service`、`avatar_cache_service`、`config_service`、`data_query`、`network_service`、**`secret_registry`（机密字段登记表）**、**`secret_store`（OS 凭据库封装）** |
| [reference/backend/utils.md](reference/backend/utils.md) | `utils/`：错误类型、加密、HTTP（含全局代理缓存）、**代理（`proxy`：配置解析/系统代理/连通性测试）**、**脱敏（`redact`：日志令牌遮罩）**、日志、路径、抓包、进程探测（`process`）、游戏时长统计（`game_playtime`）、Steam 第三方游戏注入（`steam`）、exe 图标提取（`game_icon`）、崩溃捕获（`crash`）、API 熔断（`api_health`）、诊断导出（`diagnostics`） |
| [reference/ipc_index.md](reference/ipc_index.md) | 命令名 ↔ 后端定义位置 ↔ 前端调用方（脚本生成的对照表） |

### 3.2 前端 `src/`

| 文件 | 覆盖范围 |
| --- | --- |
| [reference/frontend/entry_and_app.md](reference/frontend/entry_and_app.md) | `main.tsx`、`App.tsx`（路由表、OOBE/蒙版引导门控与 `SandboxHostSync`）、`provider.tsx`、`i18n.ts`、`tray-panel.tsx`、`stores/`（含 `guidePreview.ts`）、`hooks/`、`lib/`、`config/site.ts`、`cards/startup-service.ts`、`data/guideSnapshot.ts`（离线快照）与 `scripts/export-guide-snapshot.py` |
| [reference/frontend/plugin_sandbox.md](reference/frontend/plugin_sandbox.md) | **外部 JS 插件 iframe 沙箱**：不透明 origin + CSP + srcdoc 单文件 guest、带 token 的 postMessage RPC、runtime/view 双 iframe 模型、页面/槽位/游戏回调代理、`scripts/build-plugin-sandbox.mjs` |
| [reference/frontend/pages_core.md](reference/frontend/pages_core.md) | `layouts/*`、`pages/dashboard.tsx`、`attendance.tsx`、`medals.tsx`、`domain.tsx`（区域信息独立页面）、`spaceship.tsx`（帝江号独立页面）、`recruitment.tsx`（公开招募独立页面）、`building.tsx`（基地数据独立页面）、`game-data.tsx`（游戏数据独立页面） |
| [reference/frontend/pages_account.md](reference/frontend/pages_account.md) | `pages/account.tsx`（约 3600 行） |
| [reference/frontend/pages_settings_developer.md](reference/frontend/pages_settings_developer.md) | `pages/settings.tsx`（设置项清单）、`pages/developer.tsx` |
| [reference/frontend/pages_game_data.md](reference/frontend/pages_game_data.md) | `pages/characters.tsx`、`gacha-records.tsx` |
| [reference/frontend/components_dialogs.md](reference/frontend/components_dialogs.md) | 25 个弹窗与交互组件（**OOBE 引导流程**、**主界面蒙版引导**、**引导静态示例入口 `guide-sample-page.tsx` 与 `guide-sample/` 模板集**、标题栏、**后台任务面板**、模态框、标签页、取色器、分页、游戏右侧社媒栏、游戏切换栏…） |
| [reference/frontend/components_settings_panels.md](reference/frontend/components_settings_panels.md) | `appearance-settings`（能力清单）、语言/主题切换、启动器设置、内嵌浏览器、托盘面板、更新弹窗 |
| [reference/frontend/components_game_action_panel.md](reference/frontend/components_game_action_panel.md) | `game-action-panel.tsx`（约 2400 行） |
| [reference/frontend/components_sidebar_charts.md](reference/frontend/components_sidebar_charts.md) | `dashboard-sidebar.tsx`（约 2550 行）、两个抽卡图表组件 |
| [reference/frontend/cards_core.md](reference/frontend/cards_core.md) | 卡片 `registry/`、`base/`、`card-container.tsx`、右键菜单、`_template/` |
| [reference/frontend/cards_character_list.md](reference/frontend/cards_character_list.md) | `character-list/`（含约 3300 行的 `char-select-modal.tsx`，**冻结件**：Liquid Glass 重构中内部未动） |
| [reference/frontend/cards_account_achievement.md](reference/frontend/cards_account_achievement.md) | `account-info/`、`account-progress/`、`achievement/` |
| [reference/frontend/cards_attendance_domain_spaceship.md](reference/frontend/cards_attendance_domain_spaceship.md) | `attendance/`、`domain-info/`、`spaceship/`、`recruitment/`（公开招募）、`building/`（基地数据） |
| [reference/frontend/cards_system_todo.md](reference/frontend/cards_system_todo.md) | `system-resource/`、`todo/` 两类新卡片（含 `todoStore`、相关 types/utils/设置分区/`pages/todo.tsx`） |
| [reference/frontend/utils_services_a.md](reference/frontend/utils_services_a.md) | 账户/配置/**代理**/卡片配置/仪表板/角色/标签页/启动器/**托盘**/**后台任务中心（taskStore、launcherTasks）**等 18 个服务封装（含每个函数对应的命令名） |
| [reference/frontend/utils_services_b.md](reference/frontend/utils_services_b.md) | 更新、Wiki 解析、图片缓存、技能描述解析、日志、崩溃上报、诊断导出、滚动条、启动进度、**首次启动引导状态（OOBE）**、**启动过场动画几何与配置**、Feed 视图快照缓存（`feedViewCache.ts`，有界 LRU/TTL） |
| [reference/frontend/ui_components.md](reference/frontend/ui_components.md) | `src/components/ui/` 全部 39 个通用组件（含 `mask-guide.tsx`、`radio-group.tsx`、`remote-thumb.tsx`）+ `primitives`/`icons`/`morph-icon`（含每个组件的 props）+ `src/components/native-tooltip-host.tsx` |
| [reference/frontend/types_locales_styles.md](reference/frontend/types_locales_styles.md) | `src/types/*`、`locales/*`（命名空间清单）、`globals.css`（主题变量体系） |

---

## 4. 仓库其他目录（非 `src`/`src-tauri`）

| 目录/文件 | 用途 |
| --- | --- |
| `responses/` | 抓取的森空岛/Wiki API 响应样本（`wiki_*.json`、`gacha/`、`weapon/` 等，共 28 个文件），用于联调与解析器调试 |
| `wiki_data/` | Wiki 数据的临时/派生数据目录（当前为空） |
| `public/` | Vite 静态资源（图标、`app-icon.png`、`assets/skland-logo.svg` 品牌标识、`assets/icons/`（职业/属性/潜力/专精等游戏图标，以及 `assets/icons/sidebar/` 的 9 个反色白色社媒图标，统一 32×32 画布）） |
| `prom-assets/` | 宣传物料图片（`promotional-cover.html`、`promotional-demo.html` 使用） |
| `tray-panel.html` | 托盘面板的独立 HTML 入口（对应 `src/tray-panel.tsx`） |
| `index.html` | 主窗口 HTML 入口（含启动过场动画的静态 SVG、内联时间轴驱动与品牌色背景） |
| `scripts/gen_splash_geometry.py` | 从 `src-tauri/icons/icon.png` 提取启动过场动画的矢量几何（填充轮廓 + 中心线），用 IoU 校验后生成 `src/utils/splashAnimation.ts`；`--check` 只校验不写文件 |
| `.github/workflows/release.yml` | 发布流水线（Release 标题带 `package.json` 中的项目版本代号，如 `Release v0.1.7 「wafarin」`；Windows / Linux 安装包、Android 按 ABI 拆分的 release APK 与 updater 签名清单；Android 打包前会用 `src-tauri/icons/android/` 覆盖 `tauri android init` 的模板启动图标，打包后断言自适应图标确实生效、每个 APK 只含自己的 ABI 且体积在预算内） |
| 独立仓库 `endprotocol-cloud` | 云端签到 Worker 与 Dashboard 已迁出到独立公开仓库 [mon3tr-dev/endprotocol-cloud](https://github.com/mon3tr-dev/endprotocol-cloud)（本机路径 `F:/endprotocol-cloud`）：Cloudflare Worker（`src/`）、D1 迁移（`migrations/`）、HeroUI Dashboard（`dashboard/`，视觉上复刻本地客户端：侧栏、玻璃卡片、栏目标题；不同栏目独立成页，游戏数据拆为总览/干员/帝江号/地区/奖章与总览/干员/基建/公开招募/活动进度，侧栏「当前游戏」开关仅影响角色与游戏数据页面；所有图片由浏览器直连源站，Worker 不缓存图片）、`wrangler.example.jsonc` 脱敏模板、API 文档与 OpenAPI；桌面端通过内置插件仓库 [mon3tr-dev/endprotocol-plugin-cloud](https://github.com/mon3tr-dev/endprotocol-plugin-cloud)（主仓库子模块 `plugins/cloud/`，经 `plugin_backend_call` 调用其 Rust crate）访问，并支持在页面中配置自托管 URL |
| 子模块 `plugins/cloud` | 内置云服务插件仓库源码；打包时由 `scripts/build-builtin-plugins.mjs` 构建进 `public/__builtin/cloud/` 并随 `dist/` 分发，前端运行时从 `/__builtin/index.json` 加载；`public/__builtin/` 已 gitignore |
| 独立仓库 `endprotocol-marketplace` | 插件市场在线平台 [mon3tr-dev 仓库群，本机路径 `F:/endprotocol-marketplace`]：Cloudflare Worker（Hono 风格原生路由 + D1 + R2，`src/`）、迁移（`migrations/`）、React 19 SPA（`web/`：浏览 / 开发者控制台 / 管理员面板）；线上地址 `https://marketplace.msk-network.cn`，提供公开插件列表 / 详情 / 与客户端更新器兼容的 `update.json` / zip 下载（SHA-256）；插件包**封面必填**、可选最多 6 张展示配图（经 `/api/packages/:id/cover` 与 `/api/packages/:id/images/:imageId` 直出）；客户端通过独立全屏页面 `src/pages/marketplace.tsx`（路由 `/marketplace`，由 `src/layouts/fullscreen.tsx` 的 `FullscreenLayout` 整窗渲染，数据走 `src/utils/marketplaceService.ts`）浏览并一键安装 |
| `dist/`、`target/`、`node_modules/` | 构建产物与依赖，**不要阅读** |
| `src-tauri/gen/schemas/` | Tauri 自动生成的权限 schema，**不要手改** |

---

## 5. 文档维护约定

1. **改动代码时同步 reference**：新增/删除/重命名文件或导出符号后，更新对应 reference 文档的行号与表格。
2. **新增 Tauri 命令**后，重新生成 `reference/ipc_index.md`（脚本逻辑：扫描 `#[tauri::command]` 的下一个 `pub fn` 名，以及前端 `invoke("<name>")` 字面量），并更新 `commands.md`。
3. **新增卡片**遵循 [card_development.md](card_development.md)，其文件说明追加到对应的 `cards_*.md`。
4. reference 文档统一格式：`## 文件路径` → `职责/导出/主要依赖` → `符号表（符号｜行号｜说明）` → `备注（invoke 命令、配置键、事件名）`。
5. 发现文档与代码不一致时，**以代码为准**并修正文档。

### 5.1 重新生成 `reference/ipc_index.md`

在仓库根目录执行（PowerShell，会整体覆盖该文件）：

```powershell
$root=(Get-Location).Path; $be=@{}; $fe=@{}
Get-ChildItem src-tauri\src -Recurse -Filter *.rs | ForEach-Object { $f=$_.FullName
  Select-String -Path $f -Pattern '#\[tauri::command\]' -Context 0,2 | ForEach-Object {
    $nxt=($_.Context.PostContext -join ' ')
    if($nxt -match 'pub (async )?fn (\w+)'){
      $be[$Matches[2]] = (($f.Substring($root.Length+1) -replace '\\','/') + ':' + $_.LineNumber) } } }
Get-ChildItem src -Recurse -Include *.ts,*.tsx -File | ForEach-Object { $rel=$_.FullName.Substring($root.Length+1) -replace '\\','/'
  Select-String -Path $_.FullName -Pattern 'invoke\s*(?:<[^()]*>)?\s*\(\s*[''"]([a-z_0-9]+)[''"]' -AllMatches | ForEach-Object {
    $_.Matches | ForEach-Object { $c=$_.Groups[1].Value
      if(-not $fe[$c]){$fe[$c]=@()}; if($fe[$c] -notcontains $rel){$fe[$c]+=$rel} } } }
# 之后按 表头 + 数据行输出：命令名 | 定义位置（file:line） | 前端调用方列表
"commands=$($be.Count) invoked=$($fe.Count)"
```

注意：正则里的 `<[^()]*>` 用于兼容 `invoke<Record<string, any>>(...)` 这类嵌套泛型写法；不要用 `<[^>]*>`，会漏掉 `query_role_data` 等调用。

