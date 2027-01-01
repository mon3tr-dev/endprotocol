# 后端启动、窗口与全局配置 — 文件功能参考

> 逐文件精读源码生成。行号基于当前工作区版本，仅用于快速定位。
> 本文件覆盖：应用入口链（main → lib::run）、托盘、构建脚本、Cargo 依赖、Tauri 配置、ACL capability，以及签名测试示例。

## `src-tauri/src/main.rs`
**职责**：二进制入口（6 行）。仅设置 Windows 子系统属性后委托给库 crate 的 `run()`，不含任何业务逻辑。
**导出**：无（binary crate）。
**主要依赖**：`endprotocol_lib`（即 `src-tauri/src/lib.rs`，lib 名为 `endprotocol_lib`）。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `windows_subsystem` 属性 | main.rs:5 | **无条件** `#![windows_subsystem = "windows"]`（注释标注 DO NOT REMOVE）：release 与 debug 都不再创建控制台，被 Steam / 快捷方式等无控制台父进程拉起时不会闪现黑窗口；debug 下 `run()` 开头用 `AttachConsole(ATTACH_PARENT_PROCESS)` 附接父终端，`cargo run` 的控制台日志仍可输出 |
| `main` | main.rs:4 | 调用 `endprotocol_lib::run()`（main.rs:5） |

**备注**：`cargo run`/`pnpm tauri dev` 的实际逻辑全部在 lib.rs。

---

## `src-tauri/src/lib.rs`
**职责**：应用核心装配点。入口首先截获已有提权 helper，安装全局 panic hook，再由单实例插件处理后续启动请求。`--silent` 分支不创建 WebView、不注册完整应用插件和业务服务，只初始化配置、单实例和图标托盘；普通分支才初始化完整服务并动态创建主窗口/托盘面板。桌面完整模式管理 PP-OCRv5 OCR 服务，但模型仅在 Gallery 首次请求时下载/初始化。游戏启动继续复用 `launcher_start_game`。桌面完整模式在 setup 中保存 `AppHandle` 供崩溃广播，并调用 `utils::game_playtime::init()` 启动游戏在线时长统计（**两个游戏各计各的**），在 `RunEvent::Exit` 时 `utils::game_playtime::finalize()` 落盘。
**移动端（Android/iOS）分支**：桌面专属能力全部经 `cfg(desktop)` / `cfg(mobile)` 门控——单实例插件与 updater 插件不注册、`create_full_windows`（动态建窗）跳过（主窗口由 `tauri.android.conf.json` 静态创建）、`game_playtime` 不启动；setup 最先注入 `utils::paths` 的数据目录覆盖值（Android 无 HOME/XDG，`dirs` 全返回 None），随后初始化日志（桌面在 `run()` 早期完成）。日志/托盘/单实例的桌面专属依赖见 Cargo.toml 的 target 段。
**导出**：`pub fn run()`（唯一公开项）；其余为私有模块声明。
**主要依赖**：`commands`、`models`、`services`、`tray`、`utils` 模块；`services::{account_service, avatar_cache_service, cloud_service, config_service, gacha_service, game_launcher_service, network_service, skland_service}`；`tauri`、`tokio::sync::Mutex`、`std::sync::Arc`。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `mod commands/models/services/tray/utils` | lib.rs:7-11 | 后端模块声明（全部私有） |
| `mod ocr` | lib.rs:13 | 桌面专属 OCR 子系统模块 |
| `use services::*` | lib.rs:14-21 | 导入 8 个服务类型（Account/AvatarCache/Config/Gacha/GameLauncher/Network/Skland/SystemResource） |
| `run` | lib.rs:29 | 截获三类游戏 helper（`--endfield-launch-helper` / `--endfield-kill-helper` / `--endfield-session-keeper`，任一命中即以对应退出码退出、不做 Tauri 初始化）；桌面端最先截获 `--ep-plugin-host`（原生插件宿主子进程，进入 `services::native_plugin_child::run_child_main()` 并永不返回，不初始化 logger / Tauri / WebView）；随后解析 `--silent` / `--launch-game` / `--dx11`：仅 `--silent` → 直接返回（不做任何事）；`--silent --launch-game` → 不可见驻守实例（无托盘/无窗口/不计时/不注册单实例插件）；仅 `--launch-game` 或普通启动 → 完整模式（单实例）并在需要时启动游戏。完整模式在 `RunEvent::Exit` 调用 `utils::game_playtime::finalize()` |
| `utils::crash::install_panic_hook()` | lib.rs:70 | 在 helper 截获与 `--silent` 空操作检查之后、业务初始化之前安装 panic hook；崩溃写入 `logs/crashes/crash-*.log` 并广播 `app:crash` |
| `create_config_service` | lib.rs:446 | 初始化现有 `ConfigService`，并校验/更新配置键 `main_exe_path`；完整模式随后 `.manage` `PermissionStore`（插件权限沙箱）与桌面 `NativePluginManager`（原生插件子进程管理），`RunEvent::Exit` 调用 `stop_all()` |
| `crash::set_app_handle` / `api_health::init` | lib.rs:83 / 322-323 | 驻守/完整模式设置崩溃广播 handle；完整模式额外初始化 API 熔断器，二者均在 `.setup()` 最前调用 |
| `attach_parent_console`（私有，仅 Windows debug） | lib.rs:438 | `main.rs` 已无条件使用 GUI 子系统，进程本身不再创建控制台（根除黑窗口闪现：控制台在进程创建期生成，进程内 `ShowWindow(SW_HIDE)` 只能事后隐藏、仍会闪一瞬间）。此函数在 `run()` 最开头（logger / Tauri 初始化之前）尝试 `AttachConsole(ATTACH_PARENT_PROCESS)`：手动 `cargo run` 时附接父终端使日志可见，被 Steam / 快捷方式拉起时附接失败即静默无窗口。附接必须发生在首次 stdio 写入前（`eprintln!` 在 GUI 进程无控制台时会 panic，所有 stderr 写入均需经 `logger::safe_eprintln!`） |
| `app_ready_for_full_instance` / `dispatch_pending_requests` | lib.rs:461 / 470 | 完整模式 setup 完成后标记就绪，并处理插件在 setup 完成前排队的第二实例请求 |
| `dispatch_instance_request` | lib.rs:489 | 主实例收到第二实例转交的参数：含 `--launch-game` 时以 `--dx11` 转发启动游戏（`exit_when_game_ends=false`），随后显示主窗口 |
| `wait_for_game_session`（async） | lib.rs:505 | 驻守实例的驻留等待：每 2 秒通过 `utils::process::is_process_running`（窗口/90 秒启动宽限判定，排除无窗口挂起残留）探测**传入的游戏进程名**（终末地 `Endfield.exe` / 明日方舟 `Arknights.exe`，由 `commands::launcher::channel_process_name` 从渠道解析）；检测到运行后等待其退出；若 120 秒内未出现（启动失败/被取消）也结束等待，供 Steam 判定「游戏中」并记录时长 |
| `start_game_from_config` | lib.rs:524 | 按 `--game <endfield\|arknights>`（缺省终末地）读该游戏自己那一组配置键（`launcher_install_path[_arknights]` / `launcher_channel[_arknights]` / `launcher_dx11[_arknights]`）并调用 `commands::launcher::launch_game`；`dx11: Option<bool>` 优先取命令行 `--dx11`，`None` 时回退该游戏的 DX11 配置（默认 false）；`exit_when_game_ends=true`（仅驻守实例）时先按渠道算出要等的进程名，启动成功后调用 `wait_for_game_session`，游戏退出后才退出本进程；启动失败时同样退出 |
| `create_full_windows` / `suppress_window_border` / `apply_rounded_window_corners` / `exclude_from_alt_tab` / `create_main_window` / `app_webview_url` / `dev_asset_url` | lib.rs:716 / 788 / 836 / 876 / 1002 / 1114 / 1164 | 完整模式按需创建窗口；debug 优先连 Vite，开发服务器不可用时改由自定义协议 `endprotocol` 提供 `frontendDist` 资源。**`create_main_window` 返回 `tauri::Window<R>` 而非 `WebviewWindow<R>`**，且判重用 `app.get_window("main")`：`get_webview_window` 要求窗口下所有 webview 的 label 都等于窗口 label，in-app browser 的子 webview 会让它返回 `None`。**主窗口显式挂 `default_window_icon`**（`.icon(icon)`，与托盘同源）：`bundle.icon` 只写入 exe 的 `RT_GROUP_ICON`（Explorer 文件图标），任务栏 / Alt+Tab / 无边框窗口左上角读的是窗口自己的 `WM_SETICON`，不调用 `.icon()` 时这些位置是空白图标。`create_full_windows` 在创建托盘面板后立即调用 `suppress_window_border` + `exclude_from_alt_tab`（见下方两行），主窗口在建窗后同样调用 `suppress_window_border` + `apply_rounded_window_corners`（lib.rs:1059-1060）。**两个窗口都设了 `.shadow(false)`**（lib.rs:726 / lib.rs:1030）：tao 的「无边框+系统投影」模拟会保留一圈非客户区帧带，那正是残留边框的主因，见 `suppress_window_border` 与文末异常 11 |
| `suppress_window_border`（私有，仅 Windows 有实现） | lib.rs:788 | **去掉无边框窗口外沿的系统边框**。**两层成因，缺一不可**：① 描边本身 —— tao 保留 `WS_CAPTION \| WS_THICKFRAME`，DWM 按「带框窗口」描 1px，用 `DwmSetWindowAttribute(DWMWA_BORDER_COLOR, DWMWA_COLOR_NONE)` 关掉；② **帧带（主因）** —— tao 的 `MARKER_UNDECORATED_SHADOW` 模拟在 `WM_NCCALCSIZE` 里挖掉 `SM_CXSIZEFRAME+SM_CXPADDEDBORDER`+顶端 1px，那圈仍是非客户区、由 DWM 以 Acrylic 填充，只做①会留下「1px Acrylic 接缝」；解法是建窗时 `.shadow(false)`。**值陷阱**：`DWMWA_COLOR_NONE`=`0xFFFFFFFE`、`DWMWA_COLOR_DEFAULT`（恢复默认）=`0xFFFFFFFF`，只差 1，必须用常量。Windows 10（build < 22000）无此属性，失败只记 `log_debug!`。非 Windows 是空实现。上游同类方案 [tauri#16192](https://github.com/tauri-apps/tauri/pull/16192) | lib.rs:788 | **去掉无边框窗口外沿那条 Windows 11 系统描边**（1px 纯色、随强调色/激活态变色的那圈线，纯 CSS 抹不掉，它在客户区之外）。成因：tao 实现 `decorations(false)` 时**保留** `WS_CAPTION \| WS_THICKFRAME`（改变大小、系统投影、贴边布局、DWM 圆角都依赖它），只在 `WM_NCCALCSIZE` 里把客户区撑满并返回 `LRESULT(0)`；样式还在，DWM 就仍按「带框窗口」画自己的 1px 边框。做法：`DwmSetWindowAttribute(hwnd, DWMWA_BORDER_COLOR, DWMWA_COLOR_NONE)`，按微软文档「suppress the drawing of the window border」，**只关描边**，系统投影 / 圆角 / 四条拖拽边缘全部保留（优于关 `shadow` 或改成 `decorations(true)`）。Tauri 自己的 `shadow` 字段文档也印证二者在旧实现里绑死：「`true` will make undecorated window have a 1px white border」。**值陷阱**：`DWMWA_COLOR_NONE` = `0xFFFFFFFE`、`DWMWA_COLOR_DEFAULT`（恢复系统默认）= `0xFFFFFFFF`，只差 1，必须用常量而非字面量。Windows 10（build < 22000）无此属性，调用失败只记 `log_debug!` 且不回退。非 Windows 平台是空实现。上游同类方案见 [tauri#16192](https://github.com/tauri-apps/tauri/pull/16192) |
| `apply_rounded_window_corners`（私有，仅 Windows 有实现） | lib.rs:836 | **给主窗口补回 DWM 圆角**。圆角原本是「顺带」来的：tao 的帧带让 DWM 认为窗口有框架，从而给 Windows 11 默认圆角；为消除残留边框而 `.shadow(false)` 后客户区等于窗口矩形（实测 NC 内缩 `L=T=R=B=0`），DWM 判定无框架、**连圆角一并取消**（实测 `DWMWA_WINDOW_CORNER_PREFERENCE` 回落到 0 = DEFAULT）。这里显式设 `DWMWCP_ROUND`，实测读回 2。**只给主窗口调**：托盘面板由 CSS 画 `rounded-[10px]`（`tray-panel.tsx` 根节点），再叠 DWM 圆角会与 CSS 曲线错位；主窗口在 Windows 上前端不画圆角（`needsSelfDrawnWindowRadius()` 仅 Linux 为 true）。与 `DWMWA_BORDER_COLOR` 不同，**这个属性可读**，`DwmGetWindowAttribute(33)` 返回 2 即为生效，可作为可靠验收指标。Windows 10 无此属性，失败只记 `log_debug!` |
| `exclude_from_alt_tab`（私有，仅 Windows 有实现） | lib.rs:876 | **把辅助窗口移出 Windows 的 Alt+Tab 列表**：`skip_taskbar(true)` 只让 tao 调 `ITaskbarList::DeleteTab`（摘任务栏按钮），不碰扩展样式；tao 又默认给窗口加 `WS_EX_APPWINDOW`，explorer（`IsAltTabWindow` 只认 `WS_EX_TOOLWINDOW`）会在窗口第一次显示时把它注册成 Alt+Tab 条目 —— 之后窗口隐藏条目仍在，表现为一张没有界面预览的空白卡片。做法：`GetWindowLongW(GWL_EXSTYLE)` → 去掉 `WS_EX_APPWINDOW`、加上 `WS_EX_TOOLWINDOW` → `SetWindowLongW` + `SetWindowPos(SWP_FRAMECHANGED\|SWP_NOMOVE\|SWP_NOSIZE\|SWP_NOZORDER\|SWP_NOOWNERZORDER\|SWP_NOACTIVATE)`。非 Windows 平台是空实现。**注意已注册进 explorer 的旧条目由 explorer 持有，改样式不会追回，需重启应用（进程退出时条目随之消失）** |
| `register_dev_asset_protocol` / `dev_asset_error_response` | lib.rs:817 / 846 | debug 专用：注册 `endprotocol` URI scheme，经 `asset_resolver()` 提供构建产物（含 `.html`、目录 `index.html` 与入口 `index.html` 回退） |
| `.on_page_load(...)`（Builder 钩子） | lib.rs:305-318 | **in-app browser 事件桥**：把 label 以 `inapp-browser-` 开头的子 Webview 的 `PageLoadEvent::Started/Finished` 转成 `browser://page-load` 事件（`{ label, url, event }`）emit 给前端；其它 webview（主窗、tray-panel）直接 return，不产生事件 |

### 内部结构

| 行号区间 | 内容 |
| --- | --- |
| lib.rs:27 | `#[cfg_attr(mobile, tauri::mobile_entry_point)]` 属性 |
| lib.rs:36-50 | **提权启动 / 结束游戏 helper 截获**：`try_run_helper()` 命中 `--endfield-launch-helper` 时跑完「伪造官方父进程 + 启动游戏 + 等待退出」并以游戏退出码退出；`try_run_kill_helper()` 命中 `--endfield-kill-helper` 时结束游戏进程后退出。均不做 Tauri 初始化 |
| lib.rs:52-58 | **会话驻守截获**：`try_run_session_keeper()` 命中 `--endfield-session-keeper` 时驻守游戏会话（继承游戏 / 挂起官方父进程 / 清理 Job 句柄，游戏退出后终止挂起启动器并退出），同样不做 Tauri 初始化 |
| lib.rs:60-75 | 解析 `--silent` / `--launch-game`；仅 `--silent` 直接返回（不做任何事）；随后安装 panic hook 并解析 `--dx11`（`Option<bool>`，仅与 `--launch-game` 组合生效） |
| lib.rs:77-93 | **驻守实例**（`--silent --launch-game`）：不注册单实例插件、不创建窗口/托盘、不初始化 `game_playtime`；初始化 config 后启动游戏，由 `wait_for_game_session` 驻留到游戏退出，再随进程结束退出 |
| lib.rs:85-249 | 完整模式：初始化日志、创建单实例插件、注册 updater/process/opener/fs 插件与完整命令集 |
| lib.rs:251-325 | 完整模式 setup：动态窗口、全量服务、原托盘面板和账户刷新；`--launch-game` 时启动游戏 |
| lib.rs:333-522 | 配置初始化、第二实例请求转发（仅主实例）、按需启动游戏与驻留等待（`wait_for_game_session`） |
| lib.rs:715-741 | 完整模式窗口动态创建（`create_full_windows`）：主窗口 + 托盘面板，建窗后各自调用 `suppress_window_border` |
| lib.rs:743-815 | `suppress_window_border`：去掉无边框窗口的 Windows 11 系统描边（`DWMWA_BORDER_COLOR = DWMWA_COLOR_NONE`），主窗口（lib.rs:1059）与托盘面板（lib.rs:739）都调用 |
| lib.rs:817-863 | `apply_rounded_window_corners`：给主窗口补 DWM 圆角（`.shadow(false)` 去掉帧带后圆角会一并消失，必须显式设 `DWMWCP_ROUND`）；托盘面板不调（它由 CSS 画 `rounded-[10px]`） |
| lib.rs:865-914 | `exclude_from_alt_tab`：把辅助窗口移出 Alt+Tab 列表（`WS_EX_APPWINDOW` → `WS_EX_TOOLWINDOW`） |
| lib.rs:916-991 | `WEBVIEW2_BROWSER_ARGS` + `apply_webview2_browser_args()`：WebView2 启动参数，关掉 `CalculateNativeWinOcclusion` 等后台化开关，避免切走一段时间再回来时**背景视频停在最后一帧**；另有 `disable-background-timer-throttling` 保证后台时定时器不降到 1Hz。前端分级兜底见 `hooks/useResumeVideoOnForeground.ts`（`play()` → 重开媒体管线 → 重建元素） |
| lib.rs:40（`run()` 起点） | 调用 `apply_webview2_browser_args()` 写 `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS` 环境变量。**必须在任何 webview 创建之前**（WebView2 环境在首次创建 WebView 时建立，之后改环境变量不生效），所以放在 `run()` 最前面 |
| lib.rs:993-1103 | `create_main_window`：主窗口创建与「关闭→隐藏/退出」行为。建窗时 `.shadow(false)`（lib.rs:1030）关掉 tao 的帧带模拟，建窗后 `suppress_window_border` + `apply_rounded_window_corners`（lib.rs:1059-1060）。窗口尺寸 `inner_size(1200, 700)` + **`min_inner_size(640, 480)`**：标题栏（品牌区 + 模式拨杆 + 铃铛 + 三个窗口按钮）约需 400px 才排得下，再窄会把窗口按钮挤出可视区（表现为「关不掉、也拖不动」）。这与前端窄屏模式无关 —— 窄屏只看操作系统（`isNarrowLayout()`，仅 Android），桌面窗口再窄都保持桌面版式。建窗后立即 `suppress_window_border` + `apply_rounded_window_corners`（lib.rs:1059-1060）。主窗口另设 **`.user_agent(HG_GAME_CLIENT_USER_AGENT)`**（官方鹰角 PC 客户端 UA，含 `HGWebPC`）：明日方舟游戏内公告页（ak-webview）据此判定宿主为游戏客户端，其自带关闭按钮/Escape/外链改走 WVSDK，配合 iframe 参数 `hg_iframe=1` 以 postMessage 回传主窗口（`close`/`openExternalBrowser`），官方关闭按钮才能被接管——UA 不含 `hgwebpc` 时这些全是 no-op。`user_agent` 是**逐 webview** 的，仅主窗口及 iframe 生效，tray-panel 与 in-app browser 子 webview 保持默认 UA |
| lib.rs:1176-1211 | debug 专用：`endprotocol` 自定义协议，经 `register_uri_scheme_protocol` 提供 `frontendDist` 构建产物 |

> ⚠️ **WebView2 启动参数只能走进程级环境变量，不能用 `WebviewWindowBuilder::additional_browser_args`。**
> 后者是**逐 webview** 的，而 WebView2 的硬限制是「同一进程内，browser args 不同的 WebView 必须各自绑定不同的 data directory」。本项目有多个 webview（`main` / `tray-panel` / in-app browser 的 `inapp-browser-N`），只给主窗口传参、其余走默认参数却共用同一个 data directory，第二个 webview 创建时直接失败：`HRESULT(0x8007139F)` = `ERROR_INVALID_STATE`（「组或资源的状态不正确」），应用在 setup 阶段 panic 起不来。
> 环境变量是进程级的，所有 webview 共享同一套参数，不存在「参数不一致」这个前提。
> 注意 wry 的默认串（`--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection`）在逐窗口传参时会**被整体覆盖**（`wry/src/webview2/mod.rs` 的 `unwrap_or_else`）；走环境变量时 wry 仍会带默认串，故这里保留一份是幂等的。
>
> **环境变量确实胜过 `AdditionalBrowserArguments` 属性**（这是本方案成立的前提，且与直觉相反）：wry 每次创建环境都会**显式**调用 `options.set_additional_browser_arguments(...)`（`wry-0.57/src/webview2/mod.rs:308-341`），从不自己读环境变量。但 WebView2 运行时在 `CreateCoreWebView2EnvironmentWithOptions` 内部会先吃 API 传入的参数、再吃 `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS`，后者**后写覆盖前者**。见 [WebView2Feedback#5571](https://github.com/MicrosoftEdge/WebView2Feedback/issues/5571)（实测：`EmbeddedBrowserWebView.dll` 连续两次调 `CommandLineToArgvW`，第二次用环境变量的值盖掉第一次）。
> ⚠️ 另有两条边界：**提权进程忽略环境变量**（[WebView2 安全文档](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/webview2-features-flags)：elevated apps ignore flags set via the local device environment），以及 `secure_storage` 等零售版应用要求改用 API 参数。本项目主进程通常不以管理员运行（需要时走 runas helper 单起进程，那条路径不建窗口），所以环境变量是可行的；但**不能把它当成永远安全的前提**：若将来主进程改成提权启动，这些开关会静默失效，届时只能改用逐窗口 API 并为每个 webview 分配独立 data directory。

**插件注册**：
| 插件 | 行 | 对应 capability |
| --- | --- | --- |
| `tauri_plugin_single_instance` | lib.rs:116（注册 lib.rs:135） | **仅完整模式 + 仅桌面**（`#[cfg(desktop)]`；插件 crate 级 `cfg(not(android, ios))`，移动端不存在）。保证同时只有一个主实例；驻守实例（`--silent --launch-game`）不注册插件，可同时存在任意多个；Windows 命名互斥体默认按当前 Windows 会话隔离 |
| `tauri_plugin_updater` | lib.rs:136 | **仅桌面**（依赖只在 `cfg(not(any(android, ios)))` 目标编译）。仅完整模式，`updater:default`（desktop.json） |
| `tauri_plugin_process` | lib.rs:128 | 全平台注册；`process:allow-restart` 仅桌面授予（desktop.json 有 platforms 限定） |
| `tauri_plugin_opener` | lib.rs:129 | 仅完整模式，`opener:default` / `opener:allow-open-url`（default.json）、`opener:allow-open-path`（desktop.json） |
| `tauri_plugin_fs` | lib.rs:130 | 仅完整模式；**未授予任何 `fs:*` 权限**（见文末异常） |
| `tauri_plugin_apk_installer` | lib.rs:133 | 跨平台注册，Android 用 `src-tauri/plugins/apk-installer` Kotlin 插件打开受限缓存 APK；`apk-installer:default` 只在 `capabilities/android.json` 授予 |
| `tauri_plugin_safe_area` | lib.rs:137 | 跨平台注册，Android 用 `src-tauri/plugins/safe-area` Kotlin 插件读系统栏 inset（`env(safe-area-inset-*)` 在 Android WebView 里恒为 0）；`safe-area:default` 在 `capabilities/android.json` 授予 |

**稳定命令行参数**：`--game <endfield\|arknights>` 选择要启动的游戏（缺省终末地）；`--silent` 单独出现时不启动应用、不创建窗口/托盘/驻守进程，直接退出；`--silent --launch-game` 启动一个**不可见驻守实例**（无窗口、无托盘、不计时、不注册单实例插件）并启动 config 中配置的游戏，每 2 秒探测该渠道对应的游戏进程（终末地 `Endfield.exe` / 明日方舟 `Arknights.exe`），游戏退出（或 120 秒内未检测到游戏进程）后退出；仅 `--launch-game` 时以正常完整模式启动应用并一并启动游戏；`--dx11` 仅与 `--launch-game` 组合生效——存在时给游戏进程追加 `-force-d3d11`，不存在时使用应用内设置 `launcher_dx11`（默认 false）。完整模式注册单实例插件，因此同时只允许一个主实例；驻守实例彼此独立，且不受主实例或其它驻守实例启停影响。第二实例按普通启动方式转发给主实例并显示主窗口（`--dx11` 随请求转发）。debug 模式优先使用配置的 Vite `devUrl`；若开发服务器未运行，则在同一进程内注册自定义协议 `endprotocol`（Windows 为 `http://endprotocol.localhost`，其余平台为 `endprotocol://localhost`），由 `asset_resolver()` 回退读取 `frontendDist` 中构建好的文件（注册于 `register_dev_asset_protocol`），二者均不可用时返回明确错误。注意不能用 `tauri://localhost` / `http://tauri.localhost`：dev 构建不含内嵌资源，Tauri 协议处理器会直接报 `asset not found`。

### `.setup()` 初始化步骤顺序（完整模式）
| 步骤 | 行号 | 内容 |
| --- | --- | --- |
| 1 | lib.rs:247-250 | 初始化 `ConfigService`，校验并更新 `main_exe_path`，`.manage()` 注册；随后 `utils::game_playtime::init(config_service.clone())` 启动时长统计；再动态创建完整 WebView 窗口 |
| 2 | lib.rs:252-267 | 读配置键 `capture_autostart`（默认 false），为 true 时调用 `utils::capture::start()` 自动录制；成功/失败只记日志 |
| 3 | lib.rs:269-270 | `tray::setup_tray(app.handle(), config_service)`，沿用完整模式的右键托盘面板 |
| 4 | lib.rs:273 | `SklandService::new(config_service)` — **不** manage，作为依赖注入下游 |
| 5 | lib.rs:276-277 | `AvatarCacheService::new()` — 不 manage |
| 6 | lib.rs:280-281 | `GachaService::new(app.handle())` → `.manage()` |
| 7 | lib.rs:284 | `NetworkService::new(skland, avatar_cache)` — 不 manage |
| 8 | lib.rs:287-296 | `AccountService::new(config, skland, avatar_cache, network, app_handle)` 包进 `Arc<tokio::sync::Mutex<>>` → `.manage()` |
| 9 | lib.rs:299-300 | `Arc::new(Mutex::new(GameLauncherService::new()))` → `.manage()`（tokio Mutex） |
| 10 | lib.rs:302-305 | `Arc::new(std::sync::Mutex::new(SystemResourceService::new()))` → `.manage()` |
| 11 | lib.rs:308 | `AccountService::start_auto_refresh(timer_service)` 启动账户自动刷新定时器 |
| 12 | lib.rs:890 | 创建 `main` 窗口时挂 `CloseRequested`：`close_action=ask` 时拦截原生关闭并 emit `window-close-requested`；否则按配置退出或最小化托盘 |

**静默/驻守模式初始化**（lib.rs:59-75）：仅 `--silent` 在进入 Tauri 之前直接返回（lib.rs:48-51），不做任何事；`--silent --launch-game` 创建不可见驻守实例：只初始化配置服务、记录/更新 `main_exe_path` 并启动游戏，不注册 IPC 命令与单实例插件，不创建窗口/托盘，不启动 logger、`game_playtime`、账户自动刷新、缓存、抽卡/系统资源服务；启动成功后由 `wait_for_game_session` 驻留等待游戏退出，再结束进程。

### `.manage()` 的完整模式状态（桌面 6 个；驻守模式仅注册 config）
| State 类型 | 注册处 | 说明 |
| --- | --- | --- |
| `Arc<std::sync::Mutex<ConfigService>>` | lib.rs:248 | 全局配置（JSON 文件 + 内存缓存），完整/驻守模式共用 |
| `Arc<GachaService>` | lib.rs:266 | 抽卡记录服务（持有 AppHandle） |
| `Arc<tokio::sync::Mutex<AccountService>>` | lib.rs:284 | 账户服务（异步方法，tokio 锁） |
| `Arc<GameLauncherService>` | lib.rs:379 | 游戏启动器服务（仅完整模式）；内部 `active_operation` 自带 `Arc<Mutex<…>>`，无外层锁，写安装目录的长任务由内部 `write_gate`（容量 1 信号量）串行 |
| `Arc<std::sync::Mutex<SystemResourceService>>` | lib.rs:293 | 系统资源采集服务（仅完整模式） |
| `Arc<OcrService>` | lib.rs:400 | 桌面 OCR 服务（仅完整模式）；读取 `ocr_intra_op_threads` 配置，按需下载/验证模型，复用 ONNX Runtime Session |
| `Arc<PluginBackendRegistry>` | lib.rs:491 | 内置插件 Rust 后端注册表（完整模式）；将 `plugins/cloud/backend` crate 的 `CloudBackend` 接入 `plugin_backend_call`，并以 `CloudHost` trait 提供配置 / HTTP / 路径能力，见 [plugin_backend.md](plugin_backend.md) |

> 未 manage 的依赖服务：`SklandService`、`AvatarCacheService`、`NetworkService`，仅在 setup 内部传递。

**备注**：`lib.rs` 本身**没有任何 `emit`/`listen`**，也**没有全局应用菜单**；完整模式右键托盘仍打开原有托盘面板。

### 命令总表（完整模式 `.invoke_handler` 注册命令；驻守模式不注册 IPC 命令）

> 云插件命令已迁出为内置插件的 Rust 后端，经通用 `plugin_backend_call(pluginId, method, args)` 调用，不再有 `cloud_*` 专属 Tauri 命令；命令名与定义/调用关系以 [ipc_index.md](../ipc_index.md) 与 [commands.md](commands.md) 为准。
> 《明日方舟》数据命令（`get_arknights_player_info` / `get_arknights_cultivate` / `get_arknights_attendance` / `do_arknights_attendance`）注册在 attendance 命令组之后。
> 抽卡命令中，`get_arknights_gacha_categories` 注册在武器寻访命令组之后；其余 7 个抽卡命令**按角色所属游戏在运行时自动分流**（终末地 `GachaService` / 明日方舟 `ArknightsGachaService`），注册表本身不区分游戏。
> 截图 OCR 命令（`initialize_ocr` / `get_ocr_status` / `get_ocr_model_info` / `recognize_endfield_screenshot`）注册在截图枚举/删除命令之后；只有被调用时才下载模型。

完整命令清单与定义/调用关系见 [commands.md](commands.md) 和 [ipc_index.md](../ipc_index.md)；驻守分支为纯 `Builder::default().setup(...)`（lib.rs:59-75），不注册单实例插件，也无 `.invoke_handler`。

### 后端 emit 事件（全局，非 lib.rs 内发起）
| 事件名 | 发出位置 | 载荷 |
| --- | --- | --- |
| `tray-user-info-updated` | tray.rs:173（仅发给 tray-panel 窗口） | `TrayUserInfo` |
| `launcher-progress` | commands/launcher.rs:74/117/168 | 启动器下载/校验进度 |
| `ocr-model-download-progress` | ocr/engine.rs:89 | `{ asset, downloadedBytes, totalBytes }`，模型/字典下载进度 |
| `accounts-refreshed` | services/account_service.rs:812 | 账户刷新结果 |
| `download-progress` | commands/updater.rs:106 | 更新包下载进度 |
| `gacha-sync-progress` | services/gacha_service.rs:746（常量 `GACHA_SYNC_PROGRESS_EVENT`，定义于 gacha_service.rs:22） | 抽卡同步进度 |
| `launcher://switch-progress` | services/game_launcher_service.rs:2471 | 换渠道进度 |
| `launcher://progress` | services/game_launcher_service.rs:2472 | `ActiveOperation::Switching(progress)` |

> 后端 Rust 侧没有任何 `listen(...)`；其余监听均在前端（如 `custom-titlebar.tsx` 监听 `tauri://resize`、`tauri://move`）。

---

## `src-tauri/src/ocr/`
**职责**：桌面端 PP-OCRv5 Mobile Recognition 子系统；使用 `ort`/ONNX Runtime CPU 执行文本识别，不包含检测、方向分类或 Python/PaddlePaddle 运行时。服务按需下载并校验模型及字典，缓存到应用数据目录并复用 Session。
**导出**：`OcrService`、`OcrStatus`、`ScreenshotOcrRecognition`、`OcrModelInfo`。
**主要依赖**：`ort = 2.0.0-rc.15`（下载 pyke 预编译的 ONNX Runtime 1.31.0 **静态库**并静态链接）、`image = 0.25.10`、`reqwest`、`sha2`。

> ⚠️ **构建机的 glibc / libstdc++ 下限**：ONNX Runtime 1.31.0 的静态库需要 glibc ≥ 2.38（`__isoc23_*`）与 libstdc++ ≥ 13（`std::string::_M_replace_cold`），因此 Linux 构建机必须是 `ubuntu-24.04`（glibc 2.39 + libstdc++ 14）。在 `ubuntu-22.04` 上会在链接期报 `undefined symbol: __isoc23_strtoull`。详见 [development.md §7.0](../../development.md#70-linux-构建机必须是-ubuntu-2404)。

| 文件 | 职责 |
| --- | --- |
| `config.rs` | 输入形状、线程配置、版本/来源、HTTPS 资产 URL 与 SHA-256 |
| `model.rs` | 模型/字典下载、重试、临时文件与原子替换、哈希/字典项校验、模型信息 |
| `preprocess.rs` | 本地图像解码、透明像素合成、截图左下角裁剪、两行分割与 PP-OCR 输入张量预处理 |
| `decoder.rs` | CTC 贪心解码、字符字典映射与置信度计算 |
| `engine.rs` | `OcrService` 状态/Session 生命周期、后台识别、UID/昵称解析及本地 Benchmark |
| `error.rs` | OCR 下载、图像、推理、张量与同步错误 |

**模型记录**：官方 PP-OCRv5 mobile recognition inference 模型经 PaddleX 3.0.0 / PaddlePaddle 3.1.1 / Paddle2ONNX 2.0.2rc1 导出；ONNX opset 14，输入为 BGR/NCHW、`[1, 3, 48, 320]`，输出类别 18,385。转换前后 Paddle 与 ONNX 张量曾对真实 UI 图片做一致性核对；导出包的 `LICENSE` 为 Apache-2.0，发布模型资产时需一并保留许可文本。

| 资产 | 来源 / 校验 |
| --- | --- |
| `ppocrv5_mobile_rec_v1.onnx` | 16,557,276 bytes；SHA-256 `c08a4ed3e44362f4bb9d8ac8f8aa2da5d9c40931898d5bd8bd6d763f327526ec` |
| `ppocrv5_dict_v1.txt` | 官方 PP-OCRv5 字典；SHA-256 `d1979e9f794c464c0d2e0b70a7fe14dd978e9dc644c0e71f14158cdf8342af1b`；按行映射 CTC 类别（单行可能含多个 Unicode 码点），解码时追加 ASCII 空格 |

模型资产目标为现有 R2 域名的 `models/ocr/ppocrv5_mobile_rec/v1/`，但目前尚未上传；因此新安装首次联网初始化会失败，直到资产发布。模型与字典不嵌入 Rust 源码或安装包，需作为独立 HTTPS 资产交付。忽略测试 `benchmark_local_model` 需要通过 `ENDPROTOCOL_OCR_TEST_MODEL`、`ENDPROTOCOL_OCR_TEST_DICTIONARY`、`ENDPROTOCOL_OCR_TEST_IMAGE` 指定本地文件。

**Release Benchmark（Windows x64，真实截图 113 × 51）**：同一张截图预热 5 次后采样 30 次；结果为模型/字典校验与加载 25 ms、Session 初始化 207 ms、首次推理 61 ms、预热平均 29 ms、P50 29 ms、P95 30 ms。实测识别 UID `1113780450`、昵称 `Sciencekill`，置信度 `0.99715185`。设备为 AMD Ryzen 7 6800H（8 核 / 16 线程）、Windows 11 Pro for Workstations Insider Preview build 26300、15.2 GiB 可见内存。以上是单张截图的 Release 实测，不代表不同语言或图像条件的准确率；峰值内存、ONNX Runtime DLL 体积及 2×/3×缩放对比尚未测量，不作推测。

---

## `src-tauri/src/tray.rs`
**职责**：系统托盘图标与托盘悬浮面板（tray-panel 窗口）的创建、定位、显隐与 tooltip 更新，并记录托盘是否真的可用（289 行）。仅在完整模式创建；`--silent --launch-game` 驻守实例不显示托盘。
**移动端**：`tauri::tray` API 只在桌面存在，托盘构建路径（`build_tray`/`show_panel_at_position`/桌面版 `setup_tray`）整体 `#[cfg(desktop)]`；移动端 `setup_tray` 为 no-op stub（直接 `Ok(())`），`TRAY_AVAILABLE` 保持 false → `is_tray_available()` 恒 false（`minimize_to_tray` 退化为退出应用）；`update_tray_menu` 的 `tray_by_id` 段被 cfg 排除，`show/hide_tray_panel` 因面板窗口不存在而自然 no-op；`show_main_window_focus` / `TrayUserInfo` / `is_tray_available` 跨平台编译（`commands/tray.rs`、`commands/window.rs` 依赖它们）。
**导出**：`TrayUserInfo`、`show_main_window_focus`、`setup_tray`、`update_tray_menu`、`show_tray_panel`、`hide_tray_panel`、`is_tray_available`；私有 `show_panel_at_position`、`build_tray`、`tray_effectively_available`、`status_notifier_host_available`。
**主要依赖**：`tauri::tray::{TrayIconBuilder, TrayIconEvent, MouseButton}`、`tauri::{Emitter, Manager, Runtime}`、`windows-sys`（仅 Windows 分支）、`crate::services::config_service::ConfigService`。

### 内部结构

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `TRAY_ID` | tray.rs:10 | `"main-tray"`，托盘图标唯一 ID（`app.tray_by_id` 用） |
| `TRAY_PANEL_LABEL` | tray.rs:11 | `"tray-panel"`，与动态创建的托盘面板窗口 label 对应 |
| `PANEL_WIDTH` / `PANEL_HEIGHT` | tray.rs:15-16 | 288.0 × 376.0，**回退尺寸**：仅在 `outer_size()` 取不到真实窗口尺寸时用于定位；实际窗口尺寸由 `lib.rs::create_full_windows` 的 `inner_size(288.0, 376.0)` 决定，改一处需同步另一处 |
| `TRAY_AVAILABLE` / `is_tray_available` | tray.rs:23 / :26 | 托盘可用性标志：`setup_tray` 成功后写入 `tray_effectively_available()` 的结果。`minimize_to_tray`、窗口关闭兜底与前端 `tray_available` 命令都读它；不可用时禁止隐藏驻留 |
| `tray_effectively_available` / `status_notifier_host_available`（私有） | tray.rs:228 / :245 | Windows/macOS 恒可用；Linux 用 `gdbus`（回退 `dbus-send`）查询会话总线是否存在 `org.kde.StatusNotifierWatcher`。两者都不可用时按「无托盘」处理，避免 GNOME 等环境把窗口藏进后台 |
| `struct TrayUserInfo` | tray.rs:30 | 托盘展示的角色数据，serde `camelCase`，13 个 `Option` 字段：`role_id`、`nickname`、`avatar`、`account_level`、`cur_stamina`、`max_stamina`、`max_ts`、`daily_activation`、`max_daily_activation`、`weekly_score`、`weekly_total`、`bp_cur_level`、`bp_max_level`；配置键 `tray_user_info`。`account_level` 是**游戏账号等级**（`char_detail` 的 `base.level`），供面板右上角徽标显示；`bp_cur_level`/`bp_max_level` 是通行证等级，二者不可混用 |
| `show_main_window_focus` | tray.rs:55 | 取或动态创建 `main` 窗口 → `unminimize()` + `show()`；Windows 分支额外 `ShowWindow(SW_SHOW)` + `SetForegroundWindow`。取窗用 `app.get_window("main")`（非 `get_webview_window`），否则 in-app browser 打开时托盘唤不回主窗口 |
| `show_panel_at_position`（私有） | tray.rs:85 | 面板可见则隐藏；否则按**真实窗口物理尺寸**（`panel.outer_size()`）居中定位于托盘图标上方 8px，并用 `app.monitor_from_point` 取所在显示器工作区做 clamp，防止面板越出屏幕；随后 show + focus |
| `setup_tray` | tray.rs:128 | 完整模式读配置 `tray_user_info`，创建唯一托盘图标；**左键双击**显示主窗并关面板，**右键抬起**弹出原有面板。创建成功才把 `TRAY_AVAILABLE` 置为 `tray_effectively_available()`，失败则置 false（`lib.rs` 不再因托盘失败而中止启动） |
| `build_tray` | tray.rs:153 | 唯一图标构建逻辑；左键双击显示主窗并隐藏面板，右键抬起弹出面板 |
| `update_tray_menu` | tray.rs:189 | 按 `TrayUserInfo.nickname` 更新 tooltip，并向 tray-panel 窗口发送 `tray-user-info-updated` |
| `show_tray_panel` | tray.rs:206 | 命令入口的 toggle 显隐（可见→hide，否则 show+focus） |
| `hide_tray_panel` | tray.rs:219 | 强制隐藏面板（无错误时返回 Ok） |

**备注**：托盘只在完整模式创建；`--silent` 实例不显示托盘、不进入托盘交接流程。`update_tray_menu`、`show_tray_panel`、`hide_tray_panel` 被 `commands/tray.rs` 调用。`TrayUserInfo` 由前端 `src/utils/trayService.ts` 组装后写入，新增字段需同时改该服务与 `src/components/tray-panel.tsx` 复用的同名类型。

定位不再直接用 `PANEL_WIDTH`/`PANEL_HEIGHT` 与物理坐标相减：`inner_size` 是**逻辑**尺寸，在 125%/150% 缩放下按常量硬算会明显偏移，故改为读取窗口真实的物理 `outer_size()`。

---

## `src-tauri/build.rs`
**职责**：构建脚本（3 行），仅调用 `tauri_build::build()` 生成 Tauri 的代码生成产物（IPC 模式、ACL schema 到 `gen/schemas/`、上下文等）。
**导出**：无（build script）。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `main` | build.rs:1 | 调用 `tauri_build::build()`（build.rs:2） |

**备注**：`gen/schemas/`（`acl-manifests.json`、`capabilities.json`、`desktop-schema.json`、`windows-schema.json`）由它在编译期生成。

---

## `src-tauri/Cargo.toml`
**职责**：Rust 包清单（65 行）：定义 lib/bin 双 target、构建依赖、全部运行时依赖、（无效的）链接参数与 dev profile。
**导出**：crate `endprotocol_lib`（`staticlib` + `cdylib` + `rlib`）与 bin `endprotocol`。

### 逐 key 说明
| Key | 行号 | 用途 |
| --- | --- | --- |
| `package.name` | Cargo.toml:2 | `endprotocol`（bin 名） |
| `package.version` | :3 | `0.1.0`，与 tauri.conf.json `version` 一致 |
| `package.description` / `authors` / `edition` | :4-6 | `"A Tauri App"` / `["you"]` / `2021` |
| `lib.name` | :14 | `endprotocol_lib` — `_lib` 后缀避免与 bin 同名冲突（Windows 特有问题，见 :11-13 注释引用 rust-lang/cargo#8519） |
| `lib.crate-type` | :15 | `["staticlib", "cdylib", "rlib"]`（支持移动端静态链接 + 常规 Rust 引用） |
| `build-dependencies.tauri-build` | :17-18 | `2`，features 空 |
| `dependencies.tauri` | :21 | `~2.12` + features `tray-icon`（托盘必需）、`unstable`（**in-app browser 必需**：`new Webview()` 走 `plugin:webview|create_webview`，未开启该 feature 时此命令固定返回 `UnstableFeatureNotSupported`，详见 `commands/browser.rs`） |
| `dependencies.tauri-plugin-opener` / `-fs` | :22-23 | 打开 URL/路径、文件系统插件（完整模式注册） |
| `dependencies.tauri-plugin-apk-installer` | Cargo.toml | 本地 Android 安装器插件：通过 FileProvider 授予系统包安装器读取 app cache 内 APK 的权限 |
| `dependencies.serde` / `serde_json` | :24-25 | 序列化（serde 带 `derive`） |
| `dependencies.reqwest` | :26 | `0.12` + `json`、`stream`（流式下载） |
| `dependencies.futures-util` / `urlencoding` | :27-28 | 异步流工具、URL 编码 |
| `dependencies.tokio` | :29 | `1` + `full`（异步运行时） |
| `dependencies.thiserror` | :30 | 错误类型派生 |
| `dependencies.dirs` / `chrono` | :31-32 | 系统目录、时间（chrono 带 `serde`） |
| `dependencies.tracing` / `tracing-subscriber` | :33-34 | 日志（subscriber 带 `fmt`） |
| `dependencies.aes/cbc/ecb/des` | :35-37,:42 | 对称加密（游戏资源解密） |
| `dependencies.hmac/sha2/md-5/digest` | :38-41 | 森空岛签名（HMAC-SHA256 + MD5）与通用摘要 |
| `dependencies.rsa` | :43 | RSA 加密（登录/凭证） |
| `dependencies.flate2` | :44 | `zlib` 后端的 gzip 压缩/解压 |
| `dependencies.base64` / `bytes` / `http` | :45-47 | 编码与 HTTP 基础类型 |
| `dependencies.windows-sys` | Cargo.toml | `0.101`，仅 `cfg(windows)` 目标依赖；features：`Win32_Foundation`、`Win32_Graphics_Gdi`、`Win32_Graphics_Dwm`（`DwmSetWindowAttribute` —— 去掉无边框窗口的 Windows 11 系统描边，见 `suppress_window_border`）、`Win32_UI_WindowsAndMessaging`、`Win32_System_Com`、`Win32_UI_Shell`、`Win32_System_Threading`（托盘取前台窗口、取色、进程检测/终止）、`Win32_System_Power` / `Win32_System_Performance`（system_resource_service 采集实测 CPU 频率）、`Win32_System_Diagnostics_ToolHelp`（utils/process.rs 的 `CreateToolhelp32Snapshot` 进程枚举）；**免启动器启动**额外需要：`Win32_Security`（`CreateProcessW` 的 `SECURITY_ATTRIBUTES` 参数门控）、`Win32_Security_Cryptography` + `Win32_Security_Cryptography_Catalog` + `Win32_Security_Cryptography_Sip`（`WinVerifyTrust` 数据结构与两个 `WTHelper*` 函数）、`Win32_Security_WinTrust`、`Win32_System_Registry`（Reg* 与 `SHELLEXECUTEINFOW`）、`Win32_System_Environment`、`Win32_System_Console`、`Win32_System_Diagnostics_Debug`、`Win32_Storage_FileSystem`（见 utils/official_launcher.rs） |
| `dependencies.sysinfo` | Cargo.toml | 系统资源采集（CPU/内存/磁盘/网络/温度传感器），见 `services/system_resource_service.rs` |
| `dependencies.uuid` / `hex` / `rand` | :49-51 | UUID v4、十六进制、随机数 |
| `dependencies.indexmap` | :52 | 有序 map（带 `serde`） |
| `dependencies.tauri-plugin-process` | :52 | `2.3.1`，应用重启 |
| `dependencies.tauri-plugin-single-instance` | :53 | `2`，第二实例参数转发；Windows 命名互斥体按登录会话命名空间隔离 |
| `dependencies.rfd` | Cargo.toml（桌面 target 段） | `0.18`，`default-features = false, features = ["gtk3"]`（Linux 后端必须与 `tauri-plugin-dialog` 默认启用的 `gtk3` 对齐且恰好一个，rfd 默认的 `xdg-portal`+`wayland` 会与它冲突导致 Linux build.rs panic）；原生文件对话框（游戏目录与用户选定的快捷方式保存位置）；**仅桌面目标编译**（Android 无实现，无法构建），`commands/launcher.rs` / `commands/startup.rs` 的对话框命令在移动端提供返回明确错误的 stub |
| `dependencies.libloading` | Cargo.toml（桌面 target 段） | `0.8`，原生插件宿主子进程加载 Rust cdylib（DLL/SO/Dylib）；仅 `--ep-plugin-host` 分支使用，详见 [plugin_sandbox.md](plugin_sandbox.md) |
| `target.x86_64-pc-windows-msvc.rustflags` | :57-58 | 意图是 `-fuse-ld=lld`（lld 链接器）——**该 key 在 Cargo.toml 中无效**，见文末异常 |
| `target.'cfg(not(any(android,ios)))'.dependencies` | Cargo.toml 末段 | **桌面专属依赖**（Android/iOS 不编译）：`tauri`（补 `tray-icon` + `unstable` feature）、`reqwest`（补 `native-tls`，维持 Windows SChannel）、`tauri-plugin-single-instance`（插件 crate 级不支持移动端）、`tauri-plugin-updater`、`rfd`、`libloading`。同包在公共段与桌面段重复声明时 feature 按目标合并 |
| `target.'cfg(target_os = "android")'.dependencies` | Cargo.toml | **Android 专属**：`rustls` + `webpki-roots`。用于在 `utils/http_client.rs` 里显式构造使用内置根证书的 `rustls::ClientConfig`，绕开 `rustls-platform-verifier`（reqwest 0.13 rustls 后端的固定依赖，在 Android 上未初始化会 panic） |
| `profile.dev.debug` | :64 | `"line-tables-only"` — **在 workspace 中被忽略**（见异常） |
| `profile.dev.incremental` | :65 | `true` — 同上 |

### 依赖分组速查
| 用途 | crate |
| --- | --- |
| 框架/IPC | `tauri`、`tauri-plugin-{opener,fs,process,updater}`、本地 `tauri-plugin-apk-installer`、`tauri-build` |
| 网络 | `reqwest`、`futures-util`、`http`、`urlencoding` |
| 数据 | `serde`、`serde_json`、`chrono`、`indexmap`、`bytes`、`uuid`、`hex`、`rand` |
| 加密/签名 | `aes`、`cbc`、`ecb`、`des`、`rsa`、`hmac`、`sha2`、`md-5`、`digest`、`base64`、`flate2` |
| 系统/IO | `dirs`、`walkdir`、`rfd`；Windows 专用 `windows-sys` |
| 日志/错误 | `tracing`、`tracing-subscriber`、`thiserror` |

---

## `src-tauri/tauri.conf.json`
**职责**：Tauri v2 应用配置：应用标识、构建命令、安全策略、NSIS 打包与更新端点；`app.windows` 留空，由 Rust 入口按模式动态创建 WebView。
**导出**：无（JSON 配置）。

### 逐 key 说明
| Key | 行号 | 用途 |
| --- | --- | --- |
| `$schema` | :2 | `https://schema.tauri.app/config/2`（Tauri 2 schema） |
| `productName` | :3 | `endprotocol` — 产品名（安装包名） |
| `version` | :4 | `0.1.0`，与 Cargo.toml 同步 |
| `identifier` | :5 | `cn.msk-network.endprotocol` — 应用唯一标识（决定配置/数据目录） |
| `build.beforeDevCommand` | :7 | `node scripts/tauri-before-dev.mjs && pnpm dev`（先清理残留 debug 主实例，避免单实例插件让新进程立即退出并连带关闭 Vite；再启动 Vite） |
| `build.devUrl` | :8 | `http://localhost:1420` |
| `build.beforeBuildCommand` | :9 | `pnpm build`（构建沙箱 guest、Vite 产物并校验打包内容不含示例插件） |
| `build.frontendDist` | :10 | `../dist` |
| `app.windows` | :13 | 空数组；主窗口与 tray-panel 仅在完整模式由 `lib.rs:create_full_windows` 创建（仅桌面），驻守模式不创建 WebView。**Android** 上由平台覆盖配置 `tauri.android.conf.json` 静态声明 `main` 窗口（移动端不支持运行时建窗） |
| `app.security.csp` | :15 | `null` — 关闭 CSP（未设置内容安全策略） |
| `bundle.active` | :19 | `true` — 启用打包 |
| `bundle.createUpdaterArtifacts` | :20 | `true` — 生成 updater 用的签名产物 |
| `bundle.targets` | 未配置 | 使用 Tauri 当前构建平台的默认打包目标；保留 `bundle.windows.nsis` 的 Windows 安装器配置 |
| `bundle.icon` | :21-27 | 32/128/256 png、`icon.icns`（macOS）、`icon.ico`（Windows） |
| `bundle.windows.nsis.installerIcon` / `uninstallerIcon` | :31-32 | 均为 `icons/icon.ico` |
| `bundle.windows.nsis.installMode` | :34 | `currentUser` — 无需管理员权限的按用户安装 |
| `bundle.windows.nsis.startMenuFolder` | :36 | `ENDPROTOCOL` |
| `bundle.windows.nsis.languages` | :38 | `["SimpChinese", "English"]` |
| `plugins.updater.pubkey` | :44 | minisign 公钥（`dW50cnVzdGVkIGNvbW1lbnQ6...` base64） |
| `plugins.updater.endpoints` | :45-49 | 三个更新源，按序回退：`https://updates.msk-network.cn/stable/latest.json` → `https://updates.msk-network.cn/preview/latest.json` → `https://github.com/mon3tr-dev/endprotocol/releases/latest/download/latest.json` |

---

## `src-tauri/tauri.android.conf.json`
**职责**：Android 平台覆盖配置（Tauri 构建目标为 Android 时与 `tauri.conf.json` 深度合并）。核心作用是**静态声明主窗口**：移动端不支持 `WebviewWindowBuilder` 运行时建窗（桌面路径 `create_full_windows` 已被 `#[cfg(desktop)]` 排除），`main` 窗口必须由 `app.windows` 在启动时创建。
**导出**：无（JSON 配置）。

### 逐 key 说明
| Key | 用途 |
| --- | --- |
| `app.windows[0].label` | `"main"`，与桌面动态创建的主窗口同 label（托盘唤回、窗口命令都用它寻址） |
| `app.windows[0].title` / `url` | `"endprotocol"` / `"index.html"`（dev 构建由 CLI 自动改写到 devUrl） |
| `app.windows[0].width` / `height` / `resizable` | 1200×700 / true——移动端通常忽略具体尺寸（全屏），保留仅为语义完整 |

**备注**：不设 `decorations` / `transparent` / `effects`（移动端窗口由系统管理，透明窗口在 Android 上不可靠）。iOS 对应的 `tauri.ios.conf.json` 尚未创建。

---

## `src-tauri/capabilities/default.json`
**职责**：主窗口与托盘面板共用的基础 ACL 权限（30 行）。
**导出**：无。

### 逐 key 说明
| Key | 行号 | 用途 |
| --- | --- | --- |
| `$schema` | :2 | `../gen/schemas/desktop-schema.json`（由 build.rs 生成） |
| `identifier` | :3 | `default` |
| `description` | :4 | "Capability for the main window and tray panel" |
| `windows` | :5 | `["main", "tray-panel"]` — 对两个窗口同时生效 |
| `permissions` | :6-28 | 见下表 |

| 权限 | 行 | 用途 |
| --- | --- | --- |
| `core:default` | :7 | Tauri core 默认集（事件、资源等基础能力；含 `core:webview:default` 的 `allow-get-all-webviews`/`allow-webview-position`/`allow-webview-size`） |
| `core:window:allow-minimize` | :8 | 最小化 |
| `core:window:allow-maximize` / `allow-unmaximize` | :9-10 | 最大化/还原（配合 `toggle_maximize_window` 之外的前端 API） |
| `core:window:allow-close` | :11 | 关闭窗口 |
| `core:window:allow-show` / `allow-hide` | :12-13 | 显示/隐藏（托盘隐藏主窗、面板显隐） |
| `core:window:allow-is-visible` | :14 | 查询可见性 |
| `core:window:allow-set-focus` | :15 | 聚焦 |
| `core:window:allow-set-position` | :16 | 设定位置 |
| `core:window:allow-start-dragging` | :17 | 自绘标题栏/浏览器工具栏的 `data-tauri-drag-region` 拖动（Tauri 的 `drag.js` 经此 API 发起窗口拖动） |
| `core:window:allow-internal-toggle-maximize` | :18 | 拖动区**双击**切换最大化/还原（`drag.js` 内部走 `internal_toggle_maximize`） |
| `core:window:allow-primary-monitor` | :19 | 查询主显示器 |
| `core:window:allow-outer-position` / `allow-outer-size` | :20-21 | 查询窗口外框位置/尺寸（最大化状态判断等） |
| `core:webview:allow-create-webview` | :22 | in-app browser：`new Webview()` → `plugin:webview\|create_webview`（**不在 `core:webview:default` 内**） |
| `core:webview:allow-webview-close` | :23 | 卸载/关闭时销毁子 Webview（`Webview#close()`） |
| `core:webview:allow-webview-hide` | :24 | 关闭 in-app browser 时**先隐藏**子 Webview 再卸载 DOM（`Webview#hide()`，**不在 `core:webview:default` 内**；缺它时 hide 被 ACL 拒绝且被 catch 吞掉，表现为「工具栏先消失、网页内容卡一下才消失」） |
| `core:webview:allow-set-webview-position` | :25 | 同步子 Webview 位置（`Webview#setPosition()`） |
| `core:webview:allow-set-webview-size` | :26 | 同步子 Webview 尺寸（`Webview#setSize()`） |
| `opener:default` | :27 | opener 插件默认集（含 `reveal_item_in_dir`、mailto/tel/http(s) URL） |
| `opener:allow-open-url` | :28 | 无 scope 限制地打开任意 URL |

**备注**：
- **窗口拖动走 `data-tauri-drag-region`**（标题栏 `custom-titlebar.tsx`、in-app browser 工具栏 `in-app-browser.tsx`），因此需要 `allow-start-dragging`（拖动）与 `allow-internal-toggle-maximize`（拖动区双击最大化）。**不要退回 CSS `-webkit-app-region`**：它只在 Windows WebView2 123+ 生效，Linux 发行版用的 WebKitGTK 完全不认，那两块拖拽区在 Linux 上会毫无反应；`drag.js` 会自动排除按钮等可点击元素，组件里因此不再逐个标 `no-drag`（只有需要显式禁止的容器才写 `data-tauri-drag-region="false"`）。
- **未授予** `core:webview:allow-webview-show`：重新打开浏览器总是新建子 Webview（`in-app-browser.tsx` 生命周期 effect），没有「隐藏后复用」路径，无需 show。
- 子 Webview 的 `url`/`backgroundColor` 走创建参数（`create_webview` 一次带上），因此**不需要** `allow-set-webview-background-color`；后退/前进/刷新/导航/取地址由 `commands/browser.rs` 的 app command 承担，而 app command **不经 capabilities 授权**（本项目无 `__app-acl__` manifest，local origin 下直接放行），所以此处无需为 `browser_*` 添加权限项。
- `windows` 只列 `main`/`tray-panel`：能力按窗口匹配后对该窗口的**全部** webview 生效，故 `inapp-browser-*` 子 webview 自动继承这几条 `core:webview:*` 权限（本会话只用主 webview 调它们，子 webview 是 remote origin，无法调用任何 app command）。

---

## `src-tauri/plugins/apk-installer/`
**职责**：本地 Tauri 插件，将应用私有缓存中的更新 APK 交给 Android 系统安装器；不自行安装或绕过系统确认。

| 文件 | 说明 |
| --- | --- |
| `Cargo.toml` / `build.rs` | Rust 插件 crate 与 Tauri 权限元数据生成 |
| `src/lib.rs` | 注册 `plugin:apk-installer|install_apk`；仅 Android 调用 Kotlin 插件，其他平台明确返回不支持。返回 `InstallApkOutcome`（`opened` / `permissionRequired`），把 Kotlin 侧的结果原样转给前端 |
| `permissions/default.toml` | 声明 `apk-installer:default`，由 Android capability 授权 |
| `android/src/main/java/com/endprotocol/apk_installer/ApkInstallerPlugin.kt` | 校验 APK 位于应用私有 cache 下且扩展名为 `.apk`（不锁定具体子目录，`app_cache_dir()` 在 Android 上解析为 `getCacheDir()/<identifier>`）；缺少未知来源安装权限时打开系统设置并返回 `permissionRequired`，已授权则通过 `FileProvider` 启动 Android 包安装器并返回 `opened` |
| `android/src/main/java/com/endprotocol/apk_installer/ApkFileProvider.kt` | 插件专属 FileProvider 子类；manifest merger 以 `android:name` 为合并键，避免与 app 模板的基类 `androidx.core.content.FileProvider` 冲突 |
| `android/src/main/AndroidManifest.xml` | 声明 `REQUEST_INSTALL_PACKAGES` 与非导出 `ApkFileProvider`（authority `${applicationId}.apkprovider`） |
| `android/src/main/res/xml/apk_provider_paths.xml` | FileProvider 仅映射应用私有 cache |

**接口**：`install_apk(path)` 接收缓存 APK 路径，返回 `{ status: "opened" | "permissionRequired" }`。

- `opened`：已拉起 Android 包安装器，安装是否成功由系统界面与用户确认决定。
- `permissionRequired`：应用尚无「安装未知应用」权限，插件已打开系统设置页；**APK 仍保留在缓存中**，前端可用 `retryAndroidInstall()` 重新安装，无需重新下载。

**权限文件的坑（曾导致 `install_apk` 在 Android 上一直是 "not allowed"）**：
`permissions/default.toml` 必须写 **`[default]` 段**，不能写 `[[set]]`；且**不能**手写
`[[permission]] identifier = "allow-install-apk"`。

- Tauri 解析 `<plugin>:default` 走的是 manifest 的 `default_permission` 字段
  （`tauri-utils` 的 `acl/resolved.rs` → `get_permissions`），名为 "default" 的
  `[[set]]` 集合**永远不会被查到** —— capability 于是解析出空权限列表。
- 手写的 `[[permission]]` 会**遮蔽** `tauri-plugin` 构建脚本自动生成的那条
  （`permissions/autogenerated/commands/`），生成的 manifest 条目
  `commands.allow` 变空，效果同样是不允许。

---

## `src-tauri/plugins/safe-area/`
**职责**：本地 Tauri 插件，读取 Android 的系统栏 inset（状态栏 / 手势条 / 刘海），供前端让开被系统 UI 覆盖的区域。

**为什么需要**：Android 15+ 强制 edge-to-edge，WebView 排在状态栏之下，而
wry 的 Android WebView **从不把 inset 告诉页面** —— `env(safe-area-inset-*)`
恒为 `0px`（实测 Pixel 7 模拟器：状态栏实际 28.19 CSS px，`env()` 报 0）。
JS 侧也拿不到（`screen.height` / `innerHeight` / `visualViewport` 在
edge-to-edge 下都是全屏值）。详见 `docs/development.md` 的「Android 系统栏 inset」。

| 文件 | 说明 |
| --- | --- |
| `Cargo.toml` / `build.rs` | Rust 插件 crate；`build.rs` 声明命令名 `get_safe_area_insets`（自动生成权限文件） |
| `src/lib.rs` | 注册 `plugin:safe-area|get_safe_area_insets`；Android 下经 `run_mobile_plugin` 调 Kotlin 插件，其他平台返回全 0。返回 `SafeAreaInsets { top, bottom, left, right }`（**CSS px**） |
| `permissions/default.toml` | `[default]` 段引用自动生成的 `allow-get-safe-area-insets`（**不能写 `[[set]]`，也不能手写 `[[permission]]`** —— 见 apk-installer 那节的「权限文件的坑」） |
| `android/src/main/java/com/endprotocol/safe_area/SafeAreaPlugin.kt` | 读 `WindowInsetsCompat`（`systemBars() or displayCutout()`），物理 px ÷ `displayMetrics.density` 换算成 CSS px；读不到时返回全 0（前端保留 `env()` 默认值） |

**接口**：`get_safe_area_insets()` → `{ top, bottom, left, right }`（CSS px）。

**前端消费**：`src/utils/safeArea.ts` 的 `syncSafeAreaInsets()` 在启动时调用一次，
把结果写入根元素的 `--safe-area-top` / `--safe-area-bottom` /
`--safe-area-left` / `--safe-area-right`（**只写大于 0 的值**，平台报 0 时
保留 globals.css 里 `env()` 的默认值，iOS/桌面因此完全不受影响）。

---

## `src-tauri/capabilities/android.json`
**职责**：Android 主窗口的专属能力：授权 `apk-installer:default`（把已下载的私有缓存 APK 交给 Android 安装器）与 `safe-area:default`（读系统栏 inset）。
**导出**：无。

---

## `src-tauri/capabilities/desktop.json`
**职责**：桌面平台专属的补充权限（17 行）：更新器、打开路径、重启。
**导出**：无。

### 逐 key 说明
| Key | 行号 | 用途 |
| --- | --- | --- |
| `$schema` | — | **缺失**（default.json 有，此文件没有；不影响生成） |
| `identifier` | :2 | `desktop-capability` |
| `platforms` | :3-7 | `["macOS", "windows", "linux"]` — 仅桌面端生效（移动端不加载） |
| `windows` | :8-11 | `["main", "tray-panel"]` |
| `permissions` | :12-16 | `updater:default`（检查/下载/安装更新全流程，配合 updateService.ts:1 `check`）、`opener:allow-open-path`（无 scope 打开路径）、`process:allow-restart`（配合 updateService.ts:837 `relaunch()`） |

**备注**：**未授予** `process:allow-exit`；`fs` 插件已注册但两个 capability 文件均无任何 `fs:*` 权限。

---

## `src-tauri/examples/sign_test.rs`
**职责**：独立可运行示例（58 行，`cargo run --example sign_test`），用固定测试向量验证森空岛请求签名算法（HMAC-SHA256 → hex → MD5），并与 Python 实现的 header 顺序/紧凑格式对齐；用于调试对照，**不参与应用编译产物**。
**导出**：无（example binary）。
**主要依赖**：`hmac`、`sha2`、`md-5`（以 `md5` 名义）、`hex`、`serde_json`。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `type HmacSha256` | sign_test.rs:8 | `Hmac<Sha256>` 别名 |
| `calculate_sign` | sign_test.rs:10 | 拼 `h_ca` header JSON（键序固定 `platform/timestamp/dId/vName`，`vName: "1.45.1"`、`platform: "1"`，sign_test.rs:12-15）→ raw = `path + body + ts + h_ca_str`（:18）→ HMAC-SHA256(token) 取 hex（:19-21）→ MD5(hex) 输出小写 hex（:24-25） |
| `main` | sign_test.rs:28 | 固定向量：token `9f192562b31b3d6222a22591fda002e8`、path `/api/v1/game/attendance`、body `{"uid":45235032,"gameId":"1"}`、ts `1683100800`、did `Bexampledid==`（:30-34）；重算一遍 raw/hex 并打印调试信息（:38-57） |

**备注**：与生产实现 `services/skland_service.rs::calculate_sign`（skland_service.rs:422，同为 HMAC-SHA256 + MD5，带 `log_debug!`）算法一致；改签名规则时两处需同步。`vName` 硬编码为 `1.45.1`。

---

## 附：本次核对发现的异常
1. **Cargo.toml:57-58 `rustflags` 是无效 key** — `cargo check` 实测报 `warning: F:\endprotocol\src-tauri\Cargo.toml: unused manifest key: target.x86_64-pc-windows-msvc.rustflags`。`rustflags` 属于 `.cargo/config.toml`（本仓库不存在 `.cargo/` 目录），因此 `-fuse-ld=lld` 实际**未生效**，链接仍用默认 MSVC link。
2. **Cargo.toml:63-65 `[profile.dev]` 被忽略** — 仓库根 `Cargo.toml` 是 virtual workspace（仅 `members = ["src-tauri"]`），`cargo` 警告 `profiles for the non root package will be ignored`，`debug = "line-tables-only"` / `incremental = true` 未应用。
3. **workspace 缺 `resolver = "2"`** — `cargo` 警告 virtual workspace 默认 resolver 1，与 edition 2021 成员不匹配。
4. **`tauri_plugin_fs` 已注册（lib.rs:33）但无 `fs:*` 权限** — default.json/desktop.json 均未授予任何 fs 权限，且前端未引用 `@tauri-apps/plugin-fs`，该插件目前对 webview 不可用（Rust 侧直接用 std::fs 不受影响）。
5. ~~**`process:allow-exit` 未授予** — tray-panel.tsx 的回退分支 `getCurrentWindow().app.exit(0)` 非法~~ **已修复**：该回退分支已移除（`handleQuit` 失败只记日志），不再依赖不存在的 `Window.app` API。
6. **能力文件缺 schema** — `capabilities/desktop.json` 无 `$schema` 字段（`default.json` 有）。
7. **`cargo check` 通过但有 46 个 warning** — 大量未使用导入/死代码（如 `commands/tray.rs:2` 的 `Emitter`、`Manager`），另有 `error finalizing incremental compilation session directory ... (os error 5)` 的 target 目录权限问题（仅影响增量编译缓存，不阻断编译）。
8. **托盘面板尺寸双重定义（已收敛为回退值）** — 窗口尺寸唯一来源是 `lib.rs::create_full_windows` 的 `inner_size(288.0, 376.0)`；`tray.rs` 的 `PANEL_WIDTH`/`PANEL_HEIGHT` 只在 `outer_size()` 取不到真实尺寸时作为定位回退，不再是「必须与窗口尺寸逐值一致」的硬性重复。`tauri.conf.json` 的 `app.windows` 为空数组，面板窗口并不在那里定义（此前文档所述 `tauri.conf.json:28,31-32` 已过时）。
9. **托盘面板窗口不设 `shadow`** — 窗口是 `transparent(true)` + 系统 Acrylic，开启窗口阴影会在透明边缘补一块灰色底板，破坏「真透明」观感；立体层次改由前端 `.glass-native` 的圆角与色调层提供。
10. **Alt+Tab 里出现多个「EndProtocol」条目（已修复）** — `EnumWindows` 实测进程只有 2 个 Tauri 顶层窗口：`main`（可见、`WS_EX_APPWINDOW`，Alt+Tab 正常条目）与 `tray-panel`（隐藏、`WS_EX_APPWINDOW`、**无 `WS_EX_TOOLWINDOW`**）；另外 5 个是 `tray_icon_app`、单实例插件的 `cn.msk-network.endprotocol-sic`、`Tao Thread Event Target`（三者都带 `WS_EX_TOOLWINDOW`）以及 `IME` / `MSCTFIME UI` 两个有 owner 的子窗口。用 `IApplicationViewCollection::GetViewForHwnd`（explorer 生成 Alt+Tab 列表的同一份数据）核对，并观察到 `steamwebhelper` 的 `SDL_app` 在窗口隐藏后仍留在列表里 —— explorer 的条目一旦注册就不会随窗口隐藏而消失。根因即 `tray-panel`：`skip_taskbar(true)` 只让 tao 调 `ITaskbarList::DeleteTab`，而 tao 给它加了 `WS_EX_APPWINDOW`，面板每次被显示（右键托盘图标）都会被注册成一个没有界面预览的 Alt+Tab 条目。修复见 `lib.rs::exclude_from_alt_tab`。in-app browser 的子 webview 与此无关：`tauri-runtime-wry` 走 `WebviewKind::WindowChild → wry::build_as_child`，容器窗口是 `WS_CHILD`，压根不是顶层窗口。
11. **无边框窗口外沿的系统边框 + 圆角回归（已修复，三层递进）** — `decorations(false)` 之后窗口四周仍有一圈细线，颜色随系统强调色与激活态变化。**不是 CSS 画的**（在客户区之外，删任何 border / box-shadow 都无效），也不是 `tauri.conf.json` 配置项。修复过程分三层，**前两层单独做都不够**：

    - **① 描边本身**：tao 保留 `WS_CAPTION | WS_THICKFRAME`（实测 `main` 为 `style=0x34CF0000`），DWM 按「带框窗口」描 1px。解法 `DwmSetWindowAttribute(DWMWA_BORDER_COLOR, DWMWA_COLOR_NONE)`，即 `lib.rs::suppress_window_border`。
    - **② 帧带（真正的主因，也是圆角问题的伏笔）**：tao 的 `MARKER_UNDECORATED_SHADOW` 模拟在 `WM_NCCALCSIZE` 里挖掉 `SM_CXSIZEFRAME+SM_CXPADDEDBORDER`+顶端 1px，那圈仍是非客户区、仍由 DWM 以 Acrylic 填充。**只做①会退化成「1px Acrylic 接缝」，深色壁纸下尤其明显**（实测 NC 内缩 `L=7 T=1 R=7 B=7` 与此公式吻合）。解法：建窗 `.shadow(false)`，实测内缩变 `L=T=R=B=0`，边框彻底消失。
    - **③ 圆角回归（做②带来的新问题）**：帧带不只是描边的载体，**也是 DWM 绘制圆角的载体**。去掉后 DWM 判定「无框架」，连圆角一并取消（实测 `cornerPreference` 回落 0=DEFAULT）。解法：主窗口显式设 `DWMWA_WINDOW_CORNER_PREFERENCE = DWMWCP_ROUND`（`lib.rs::apply_rounded_window_corners`），实测读回 2。**托盘面板不设** —— 它由 CSS 画 `rounded-[10px]`，再叠 DWM 圆角会与 CSS 曲线错位。

    **`.shadow(false)` 不牺牲拖拽**：tao 的 `WM_NCHITTEST` 在没有 `MARKER_UNDECORATED_SHADOW` 时走完整 `hit_test`，四边都能改大小；有阴影时反而只处理顶边、另三边靠真实帧带。代价只是失去系统投影。

    **验收指标**：`DwmGetWindowAttribute(DWMWA_WINDOW_CORNER_PREFERENCE)` 可读，返回 2 即圆角生效；窗口几何 `NC 内缩` 应全 0（帧带已除）。**两个会误判的陷阱**：① `DwmGetWindowAttribute(DWMWA_BORDER_COLOR)` 读不回（返回 `0x80070057` = `E_INVALIDARG`），"读不到"不代表"没设上"；② `DWMWA_VISIBLE_FRAME_BORDER_THICKNESS` 是只读的预留厚度，抑制前后**都恒为 1**，不能当验收指标。