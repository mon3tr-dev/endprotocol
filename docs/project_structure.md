# 项目结构与运行流程说明

> 找具体代码位置请查 [README.md](README.md) 的**快速定位表**，或直接进入 [reference/](reference/)（逐文件功能参考，含行号）。

## 1. 项目概述

EndProtocol 是一个基于 Tauri 2.x 和 React 19 构建的桌面应用程序，主要用于集成森空岛（Skland）API，提供多账户管理、角色数据查询与展示、每日签到、抽卡统计、游戏启动器等功能。

## 2. 技术栈

- **前端**: React 19, TypeScript, Vite, Tailwind CSS, HeroUI/Glass 组件, i18next, @dnd-kit/core, echarts, react-router-dom
- **后端**: Tauri 2.x, Rust, reqwest, tokio, serde, tracing（加密：aes / rsa / hmac、数美相关 hg_crypto）
- **通信**: Tauri Invoke (IPC) + `emit`/`listen` 事件；卡片间用 `window` CustomEvent
- **云端签到与插件**：服务端位于独立公开仓库 [endprotocol-cloud](https://github.com/mon3tr-dev/endprotocol-cloud)（本机 `F:/endprotocol-cloud`）：Cloudflare Workers + D1（索引/元数据/状态）+ R2（凭据/详情）+ Cloudflare Turnstile + MUI 7 Dashboard；客户端内置云插件独立存放在仓库 [endprotocol-plugin-cloud](https://github.com/mon3tr-dev/endprotocol-plugin-cloud)，在主仓库以 git submodule `plugins/cloud/` 引入，构建时打包进 `dist/__builtin/cloud/` 并由运行时从 `/__builtin/index.json` 加载；插件 Rust 后端 crate 经路径依赖编译并由 `plugin_backend_call` 分发，内置插件默认关闭

## 3. 目录结构

```
EndProtocol/
├── docs/                          # 文档（先读 docs/README.md）
│   ├── README.md                  # 总索引 + 快速定位表
│   ├── project_structure.md       # 本文件
│   ├── frontend_development.md    # 前端规范
│   ├── backend_development.md     # 后端规范
│   ├── api_communication.md       # IPC 契约与数据流
│   ├── card_development.md        # 卡片开发指南
│   ├── card_configuration.md      # 卡片配置系统
│   └── reference/                 # ★ 逐文件功能参考（30 篇）
│       ├── ipc_index.md           # 235 个命令 ↔ 定义 ↔ 调用方
│       ├── frontend/  (19 篇)
│       └── backend/   (10 篇)
├── Cargo.toml / Cargo.lock        # ★ cargo workspace 根（members = ["src-tauri"]），根锁文件唯一有效
├── index.html                     # 主窗口入口
├── tray-panel.html                # 托盘面板入口
├── promotional-cover.html / promotional-demo.html   # 宣传页
├── public/  prom-assets/          # 静态图片资源
├── responses/                     # 抓取的 API 响应样本（联调用）
├── wiki_data/                     # Wiki 派生数据（可为空）
├── src/                           # ===== 前端源码 =====
│   ├── main.tsx                   # 应用挂载、全局初始化、托盘事件
│   ├── App.tsx                    # 路由表与登录态跳转
│   ├── provider.tsx / i18n.ts     # 全局 Provider（错误边界 + 全局弹窗宿主，含
│   │                              #   UpdateDialogHost）/ i18n 初始化
│   ├── tray-panel.tsx             # 托盘面板窗口入口
│   ├── pages/                     # 14 个页面：dashboard、account、char-select、
│   │                              #   characters、gacha-records、attendance、
│   │                              #   medals、todo、settings、developer、
│   │                              #   domain、spaceship、recruitment、building、
│   │                              #   game-data、media-feed
│   ├── layouts/                   # dashboard / default 布局
│   ├── components/
│   │   ├── ui/                    # 37 个通用 UI 组件 + glass/（含 remote-thumb）
│   │   ├── cards/                 # 卡片系统：registry/ base/ card-container + 各卡片
│   │   │   ├── registry/          #   自动发现与注册（loader/types）
│   │   │   ├── base/              #   CardWrapper、useCardData
│   │   │   ├── _template/         #   新卡片模板
│   │   │   └── <card-name>/       #   13 张卡片（含 locales/、*.meta.json；
│   │   │                          #   含 system-resource/、todo/、recruitment/、building/）
│   │   └── *.tsx                  # 弹窗/面板/侧栏/图表等大组件
│   ├── utils/                     # 56 个服务封装与工具（accountService、
│   │                              #   configService、roleDataService、arknightsDataService、
│   │                              #   updateService、tabSnapshotService、splashAnimation、
│   │                              #   splashSettings…）
│   ├── types/                     # TS 类型（card-settings、charDetail、gacha、dashboard、arknights）
│   ├── locales/{zh,en}/           # 国际化资源
│   ├── styles/globals.css         # 全局样式与主题变量
│   ├── stores/ hooks/ lib/ config/ cards/  # zustand 风格 store、hooks（useLongPressDrag、useFlipList）、工具
│   │                              #   （含 todoStore.ts：To-Do 单一数据源）
├── src-tauri/                     # ===== 后端源码 =====
│   ├── src/main.rs                # 进程入口
│   ├── src/lib.rs                 # 启动模式分流、helper/会话驻守截获、完整模式单实例、驻守实例、插件/状态/托盘/命令注册
│   ├── src/tray.rs                # 完整模式托盘与悬浮面板（驻守实例无托盘）
│   ├── src/commands/              # 24 个文件（23 命令 + mod.rs）：IPC 命令入口
│   ├── src/services/              # 23 个服务：account、arknights、《明日方舟》数据、
│   │                              #   skland、game_launcher、
│   │                              #   gacha、char_detail、char_wiki、config、
│   │                              #   avatar_cache、data_query、network、
│   │                              #   secret_registry、secret_store、plugin_service、plugin_backend、
│   │                              #   plugin_permissions、native_plugin、feed、system_resource
│   ├── src/models/                # 8 个文件：序列化数据结构
│   │                              #   （account、arknights、char_detail、gacha、game、login、role、mod）
│   ├── tests/                     # 集成测试：arknights_live（真实联网，需环境变量）、
│   │                              #   arknights 夹具 fixtures/、secret_storage
│   ├── examples/                  # 调试工具：arknights_probe（抓 player/info 看结构）、
│   │                              #   sign_test、cred_cleanup
│   ├── src/utils/                 # error、hg_crypto、http_client、
│   │                              #   logger、official_launcher、paths、capture、
│   │                              #   game_playtime（游戏时长统计）、process（进程探测）、
│   │                              #   game_icon（exe 图标提取）、
│   │                              #   steam（Steam 第三方游戏注入与管理员快捷方式）
│   ├── capabilities/  tauri.conf.json  tauri.android.conf.json  Cargo.toml
│   │                              #   tauri.android.conf.json = Android 平台覆盖配置
│   │                              #   （静态声明 main 窗口；移动端不支持运行时建窗）
│   ├── plugins/apk-installer/      # Android APK 安装交接插件（系统安装器 + 用户手动确认）
│   ├── icons/android/              # Android 启动图标（自适应图标，前景层已缩放进 66dp 安全区）
│   │                              #   `tauri android init` 生成的是 CLI 模板占位图，
│   │                              #   打包前须用本目录覆盖 gen/android/.../res/（见 development.md §2.1）
│   └── gen/                       # Tauri 自动生成（勿手改）
├── plugins/cloud/                 # 内置插件子模块（独立仓库 mon3tr-dev/endprotocol-plugin-cloud）
├── scripts/                       # 维护脚本（regen-android-launcher-foreground.mjs：
│                                  #   从 icons/icon.png 重做 Adaptive Icon 前景层；
│                                  #   build-plugin-sandbox.mjs：构建插件 iframe guest 运行时；
│                                  #   build-builtin-plugins.mjs：构建 plugins/* 内置插件到 public/__builtin；
│                                  #   verify-package-content.mjs：打包前确认不含示例插件；
│                                  #   tauri-before-dev.mjs：tauri dev 前清理残留 debug 实例）
├── dist/  target/  node_modules/  # 构建产物与依赖（勿读）
└── .github/workflows/release.yml  # 发布流水线
```

## 4. 项目运行流程

1. **启动阶段**：
   - `src-tauri/src/main.rs` 启动 Tauri 应用；`lib.rs` 先截获游戏提权 helper / 结束游戏 helper / 会话驻守进程（`--endfield-launch-helper` / `--endfield-kill-helper` / `--endfield-session-keeper`），再按参数分流。普通模式创建主窗口和托盘面板并初始化完整服务，且注册单实例插件（同时只允许一个主实例）；`--silent --launch-game` 创建不可见驻守实例（只初始化 LocalAppData 配置和游戏启动链，不创建 WebView/托盘、不计时、不注册单实例插件，可与主实例及多个驻守实例并存）；仅 `--silent` 直接退出，不做任何事。
   - 前端 `src/main.tsx` 挂载 React、初始化 i18n、主题、日志与托盘事件监听。
2. **前端加载**：
   - `src/App.tsx` 挂载路由，根据用户登录状态跳转至仪表板或账户页。
3. **数据交互**：
   - 前端通过 `@tauri-apps/api/core` 的 `invoke` 调用后端命令（多经 `src/utils/*Service.ts` 封装）。
   - 后端执行异步任务（API 请求、加密解密、文件读写），通过 `Result<T, AppError>` 返回。
   - 后端主动推送用 `emit`（如启动器进度、主题变更），前端 `listen` 订阅。
4. **持久化**：
   - 配置信息由 `ConfigService` 存储在本地 `app_config.json`（键值 + 点号路径，如 `card_settings.{cardId}`）。
   - **数据根目录**：桌面为 `dirs::data_local_dir()/cn.msk-network.endprotocol`；Android 为 `{filesDir}/cn.msk-network.endprotocol`（由 `lib.rs` setup 注入 `utils::paths` 的覆盖值，因为 Android 无 `$HOME`/XDG）。见 `docs/development.md` §2.1。
   - **账户凭据等机密字段不落盘** —— 由 `ConfigService` 分流到操作系统凭据库（Windows Credential Manager / macOS Keychain / Linux Secret Service / **Android Keystore**），配置文件里只留非机密子字段。不可用时自动降级为 AES-256-GCM 文件（`secrets.enc`）。登记与流程见 [`secure_storage.md`](secure_storage.md)。
   - 图片经 `ImageCacheService`/`AvatarCacheService` 本地缓存；抽卡记录、Wiki 详情各自落盘。

## 5. 核心业务流程

- **账户登录**：输入手机号/密码（或验证码、扫码）→ 生成设备标识 → 下发/提交验证码 → 登录获取 `token`/`cred` → 写入 `AccountService` 与 `account_token_{userId}`。
- **角色数据**：懒加载策略（`set_lazy_load_enabled`）→ 统一经 `query_role_data` → 首次访问从森空岛获取 → 存入内存并同步本地缓存。
- **仪表板**：多标签页（`dashboard_tabs`）→ 拖拽/增删卡片 → `dashboardConfig.ts` 计算位置 → `set_config` 落盘；卡片内部设置另存 `card_settings.{cardId}`。
- **卡片系统**：`registry/loader.ts` 用 `import.meta.glob` 自动发现 `src/components/cards/*/{name}.meta.json + index.tsx`，无需手工注册。
- **系统资源卡片**：`system-resource/index.tsx` 按 `refreshMs` 轮询 `get_system_snapshot`（`SystemResourceService`，`spawn_blocking` + `sysinfo`/`nvidia-smi`），按 `layout` 渲染单指标或卡片组；默认值存 `system_resource_defaults`。
- **To-Do**：`todoStore.ts` 是全应用唯一数据源（持久化 `todo_lists`），卡片内联、`pages/todo.tsx` 页面与 `todo-modal.tsx` 弹窗三处共用 `TodoDetail`，经订阅 + `todoChanged` 事件实时同步。
- **启动器**：`game-action-panel.tsx` → `launcherService.ts` → `commands/launcher.rs` → `GameLauncherService`（下载/校验/切服/进程），进度经事件推送。
- **静默游戏启动**：`--silent --launch-game` 通过 `ConfigService` 中的 `launcher_install_path` / `launcher_channel` 调用既有 `launcher_start_game`，并驻留到游戏退出后结束；仅 `--launch-game` 以完整模式启动并一并启动游戏。
- **云端签到（客户端插件 + 独立 Worker）**：服务端位于独立公开仓库 [mon3tr-dev/endprotocol-cloud](https://github.com/mon3tr-dev/endprotocol-cloud)（本机 `F:/endprotocol-cloud`，不随本仓库分发），托管实例 `https://cloud.msk-network.cn`；用户注册/登录需通过 Turnstile 人机验证，明确同意（`CONSENT_VERSION`）后由 EndProtocol **客户端**上传数据（`PUT /api/v1/data` 强制 `X-EndProtocol-Client: endprotocol`，网页不提供上传），凭据写入 R2 `users/{userId}/profile.json`，D1 只存索引、会话、任务与状态；UTC+8 08:00（UTC Cron `0 0 * * *`）签到开启云端签到的角色，16:00（UTC Cron `0 8 * * *`）重试当天失败角色。客户端页面由独立内置插件仓库 [mon3tr-dev/endprotocol-plugin-cloud](https://github.com/mon3tr-dev/endprotocol-plugin-cloud) 提供（主仓库子模块 `plugins/cloud/`，前端源码 / `src/host/*` 宿主 shim / Rust crate `backend/` / 发布工作流均在该仓库）：`/cloud` 概览仪表盘与 `/cloud/settings` 独立设置页通过 `ctx.registerPage` 动态注册，抽卡页与签到页对宿主仅以槽位 `gacha.page.actions` / `attendance.page.actions` 注入徽标、`app.global` 注入全局冲突弹窗，插件停用即回收注入；后端经 `plugin_backend_call` → `src-tauri/src/services/plugin_backend.rs` → `endprotocol-cloud-plugin` crate 访问，服务地址存 `cloud_config.baseUrl`，会话 `cloud_session.token` 登记为机密，抽卡同步开关存 `cloud_gacha_auto_sync`（`off | on`；开启后实时同步：本地新增记录或账号变化即时触发、每 10 分钟后台兜底，一侧明显更新时新覆盖旧，双方分歧时 `gacha_sync` 返回 `mode: "conflict"` 不写入、由全局 `GachaConflictHost` 弹窗裁决）、档案自动上传开关存 `cloud_auto_upload`（默认开；完成首次上传后本地与云端不一致即自动 `PUT /api/v1/data`，`auto` 模式下动态凭据 cred/token/hytoken 回填云端已刷新的值、无结构差异直接跳过）；数据处理协议一次同意不再重复询问，版本 `CLOUD_AGREEMENT_VERSION` 与服务端 `DEFAULT_CONSENT_VERSION` 对齐；手动签到已禁用，支持在设置页内切换到自托管 URL。部署与 API 文档见 endprotocol-cloud 仓库 `README.md` / `API.md` / `openapi.yaml`，插件格式与发布见插件仓库 `README.md` 与 [plugin_development.md](plugin_development.md)。

## 6. 本文件与其他文档的关系

| 想做什么 | 读哪篇 |
| --- | --- |
| 找代码位置 | [README.md](README.md) 快速定位表 → `reference/**` |
| 前端写新页面/组件 | [frontend_development.md](frontend_development.md) |
| 后端写新命令/服务 | [backend_development.md](backend_development.md) |
| 理解 IPC 与数据流 | [api_communication.md](api_communication.md) |
| 新增卡片 | [card_development.md](card_development.md) |
| 卡片配置存储 | [card_configuration.md](card_configuration.md) |

