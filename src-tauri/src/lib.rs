// 仅桌面 debug：app_webview_url 用它们探测 Vite dev server 是否在监听。
#[cfg(all(desktop, debug_assertions))]
use std::net::{TcpStream, ToSocketAddrs};
// AtomicBool/Ordering 仅用于桌面单实例插件的就绪标记。
#[cfg(desktop)]
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex as StdMutex};
use tauri::{Emitter, Manager, Runtime};
// 动态建窗只在桌面有实现（`WebviewWindowBuilder` 的装饰/透明/磨砂等方法均桌面限定）；
// `WebviewUrl` 仅被建窗路径（app_webview_url / dev_asset_url）使用。
#[cfg(desktop)]
use tauri::{WebviewUrl, WebviewWindowBuilder};
use tokio::sync::Mutex;

mod commands;
pub mod models;
#[cfg(desktop)]
mod ocr;
pub mod services;
mod tray;
pub mod utils;

use services::account_service::AccountService;
use services::arknights_gacha_service::ArknightsGachaService;
use services::avatar_cache_service::AvatarCacheService;
use services::config_service::ConfigService;
use services::gacha_service::GachaService;
use services::game_launcher_service::GameLauncherService;
use services::network_service::NetworkService;
use services::plugin_permissions::PermissionStore;
#[cfg(desktop)]
use services::native_plugin_runtime::NativePluginManager;
use services::plugin_backend::PluginBackendRegistry;
use services::skland_service::SklandService;
use services::system_resource_service::SystemResourceService;

const SILENT_ARG: &str = "--silent";
const LAUNCH_GAME_ARG: &str = "--launch-game";
const DX11_ARG: &str = "--dx11";

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // 原生插件宿主子进程模式：由主进程以 `--ep-plugin-host` 派生，
    // 只负责加载 cdylib 并通过 stdio JSON-RPC 向主进程申请能力，绝不初始化 Tauri。
    #[cfg(desktop)]
    if std::env::args().any(|arg| arg == "--ep-plugin-host") {
        services::native_plugin_child::run_child_main();
    }

    // WebView2 的进程级启动参数必须在**任何 webview 被创建之前**写好：
    // 环境由第一次创建 WebView 时建立，之后修改不再生效。
    // 这里是全进程最早的安全位置（helper 模式分支在下面，它们不建窗口）。
    apply_webview2_browser_args();

    // main.rs 现在无条件使用 Windows 子系统（不再创建控制台，避免被 Steam /
    // 快捷方式拉起时闪现黑窗口）；debug 构建下尝试附接父进程的终端，
    // 让 `cargo run` 的日志仍能打印到运行环境。
    #[cfg(all(target_os = "windows", debug_assertions))]
    attach_parent_console();

    // 提权启动 helper 模式（见 utils/official_launcher.rs）：
    // 必须在 logger / tracing / Tauri 初始化之前截获 —— 这个进程是被 launcher_start_game
    // 以 runas 拉起来的第二个实例，只负责「伪造官方父进程 + 启动游戏 + 转发退出码」，
    // 全程不创建任何窗口；退出码即游戏退出码。
    if let Some(code) = utils::official_launcher::try_run_helper() {
        // try_run_helper 内部已完成收尾（挂起的官方启动器已被终止并等待结束）。
        std::process::exit(code);
    }

    // 提权结束游戏 helper 模式（见 utils/official_launcher.rs）：同样是 runas 拉起的第二个
    // 实例，只结束游戏进程然后退出。必须在 logger / tracing / Tauri 初始化之前截获 ——
    // logger 会持有日志文件句柄，而本进程的全部使命只是一次进程终止。
    if let Some(code) = utils::official_launcher::try_run_kill_helper() {
        std::process::exit(code);
    }

    // 会话驻守模式（见 utils/official_launcher.rs）：已提权启动游戏后由本进程拉起的
    // 独立驻守实例，继承「游戏 + 挂起官方父进程 + 清理 Job」句柄，游戏退出后才收尾。
    // 它让游戏进程与应用进程生命周期彻底解耦（应用退出不再连带结束游戏），同样必须
    // 在 logger / tracing / Tauri / 单实例插件初始化之前截获。
    if let Some(code) = utils::official_launcher::try_run_session_keeper() {
        std::process::exit(code);
    }

    let args = std::env::args().collect::<Vec<_>>();
    let silent_mode = args.iter().any(|arg| arg == SILENT_ARG);
    let launch_game = args.iter().any(|arg| arg == LAUNCH_GAME_ARG);

    // 单独的 `--silent` 不做任何事：不启动应用、不创建驻守进程。
    if silent_mode && !launch_game {
        return;
    }

    // 在任何业务逻辑之前安装崩溃捕获，确保初始化阶段 panic 也能落盘。
    utils::crash::install_panic_hook();

    // 启动即把存量崩溃报告压回 50MB 独立配额（移动端目录未就绪时静默跳过）。
    utils::crash::enforce_quota();

    // `--dx11` / `--game` 只与 `--launch-game` 组合生效；缺省时在 start_game_from_config
    // 中读取应用设置（DX11 按游戏各存一份）。
    let requested_dx11 = args.iter().any(|arg| arg == DX11_ARG).then_some(true);
    let requested_game = commands::startup::game_from_args(&args);

    if silent_mode {
        // 驻守实例（`--silent --launch-game`）：不可见、无托盘、不计时、不注册单实例插件，
        // 因此可与主实例及其它驻守实例同时存在；游戏退出后本进程退出。
        let initial_dx11 = requested_dx11;
        tauri::Builder::default()
            .setup(move |app| {
                utils::crash::set_app_handle(app.handle().clone());
                let config_service = create_config_service()?;
                app.manage(config_service);
                start_game_from_config(app.handle(), initial_dx11, true, requested_game);
                Ok(())
            })
            .build(tauri::generate_context!())
            .expect("error while running silent tauri application")
            .run(|_, _| {});
        return;
    }

    // 初始化日志系统（静默模式刻意不初始化完整日志和业务服务）。
    // 移动端推迟到 setup：日志目录依赖 utils::paths 的数据目录覆盖值，
    // 而覆盖值必须等 Tauri 路径解析器可用（setup 拿到 AppHandle）才能注入；
    // 过早初始化会因目录不可写而失败，日志从此全部落入丢弃实例。
    #[cfg(desktop)]
    if let Err(e) = utils::logger::init_logger() {
        crate::safe_eprintln!("Failed to initialize logger: {}", e);
    }

    // 初始化 tracing subscriber，将 tracing 事件桥接到自定义 Logger
    #[cfg(desktop)]
    utils::logger::init_tracing_subscriber();

    // 一次性清理旧版导出目录 logs/exports/：导出已改为用户自选保存位置（桌面端），
    // 历史堆积的诊断 zip 也是日志膨胀的组成部分，见 utils/diagnostics.rs。
    #[cfg(desktop)]
    utils::diagnostics::cleanup_legacy_exports();

    // 桌面：单实例插件（第二实例参数转发）与其就绪标记 / 请求队列。
    // 移动端（Android/iOS）没有"第二实例"概念，插件也不支持
    // （crate 级 cfg(not(android, ios))，init 不存在），整体跳过。
    #[cfg(desktop)]
    let app_ready = Arc::new(AtomicBool::new(false));
    #[cfg(desktop)]
    let pending_requests = Arc::new(StdMutex::new(Vec::<Vec<String>>::new()));
    #[cfg(desktop)]
    let single_instance_plugin = {
        let ready_for_callback = app_ready.clone();
        let pending_for_callback = pending_requests.clone();
        tauri_plugin_single_instance::init(move |app, argv, _cwd| {
            if ready_for_callback.load(Ordering::Acquire) {
                dispatch_instance_request(app, &argv);
            } else if let Ok(mut pending) = pending_for_callback.lock() {
                pending.push(argv);
            } else {
                write_startup_error("Could not queue a second-instance launch request.");
            }
        })
    };

    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_fs::init())
        // 原生文件对话框：诊断导出的“另存为”由 Rust 侧 DialogExt 调用
        // （commands/diagnostics.rs），前端无需引入 plugin-dialog 的 JS 包。
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_apk_installer::init())
        // 系统栏 inset 查询：Android 15+ 强制 edge-to-edge，WebView 会排到状态栏/
        // 手势条之下，而 wry 不会把 inset 告诉 WebView（`env(safe-area-inset-*)`
        // 恒为 0）。前端据此写入 CSS 变量，见 src/utils/safeArea.ts。
        .plugin(tauri_plugin_safe_area::init());

    // 桌面专属插件：单实例转发 + 自更新（两者的依赖都只在桌面目标编译）。
    #[cfg(desktop)]
    let builder = builder
        .plugin(single_instance_plugin)
        .plugin(tauri_plugin_updater::Builder::new().build());

    // 开发构建下额外注册一个自定义协议，用于在没有 Vite dev server 时直接提供
    // frontendDist 中的构建产物（见 app_webview_url）。仅桌面：移动端主窗口由
    // tauri.android.conf.json 静态创建，不走动态建窗/自定义协议路径。
    #[cfg(all(desktop, debug_assertions))]
    let builder = register_dev_asset_protocol(builder);

    // 森空岛媒体代理协议（skland-media://）。
    //
    // CDN 只对 `game.skland.com` 回 CORS 头，WebView 里 hls.js 用 XHR 拉
    // m3u8/分片会被同源策略拦掉（图片走 no-cors 不受限，所以只有视频失败）。
    // 经这个协议把媒体请求转给 Rust 发出，并重写清单里的分片地址。
    // 详见 utils/media_proxy.rs。
    let builder = utils::media_proxy::register(builder);

    builder
        .invoke_handler(tauri::generate_handler![
            // Config commands
            commands::config::get_config,
            commands::config::set_config,
            commands::config::remove_config,
            commands::config::get_all_configs,
            commands::config::get_secret_storage_status,
            // Proxy commands
            commands::proxy::get_proxy_settings,
            commands::proxy::save_proxy_settings,
            commands::proxy::clear_proxy_settings,
            commands::proxy::read_system_proxy,
            commands::proxy::test_proxy_connection,
            commands::proxy::auto_detect_proxy,
            // Attendance commands
            commands::attendance::get_attendance,
            commands::attendance::do_attendance,
            // 批量签到（两个游戏混传，后端按角色 app 自行分流）
            commands::arknights::do_batch_attendance,
            // Arknights (明日方舟) data commands —— 与终末地的 query_role_data 平行，
            // 走森空岛的 /api/v1/game/player/* 系列（按渠道绑定 uid 寻址）
            commands::arknights::get_arknights_player_info,
            commands::arknights::get_arknights_cultivate,
            commands::arknights::get_arknights_attendance,
            commands::arknights::do_arknights_attendance,
            // Gacha record commands（终末地 / 明日方舟按角色自动分流）
            commands::gacha::get_gacha_pool_meta,
            commands::gacha::sync_gacha_records,
            commands::gacha::get_saved_gacha_records,
            commands::gacha::get_gacha_record_stats,
            commands::gacha::resolve_gacha_avatar_map,
            // Weapon gacha record commands（仅终末地；明日方舟返回空）
            commands::gacha::sync_weapon_gacha_records,
            commands::gacha::get_saved_weapon_gacha_records,
            // Arknights gacha（明日方舟寻访：cate 分类枚举）
            commands::gacha::get_arknights_gacha_categories,
            // Skland media feed commands（森空岛首页媒体推送）
            commands::feed::get_skland_feed,
            commands::feed::get_skland_video_feed,
            commands::feed::get_skland_feed_item,
            commands::feed::get_skland_feed_comments,
            commands::feed::get_skland_feed_comment_replies,
            commands::feed::get_skland_feed_games,
            // 关注流 / 关注列表
            commands::feed::get_skland_follow_feed,
            commands::feed::get_skland_relations,
            // 作者主页 / 作者作品
            commands::feed::get_skland_user_center,
            commands::feed::get_skland_user_items,
            // 搜索（热词 / 联想 / 结果）
            commands::feed::get_skland_search_hot,
            commands::feed::get_skland_search_suggestions,
            commands::feed::search_skland_feed,
            // 消息中心（未读计数 / 最新消息 / 活动中心）
            commands::feed::get_skland_unread_count,
            commands::feed::get_skland_unread_latest,
            commands::feed::get_skland_notification_activities,
            // 我的收藏 / 合集
            commands::feed::get_skland_collected_items,
            commands::feed::get_skland_user_volumes,
            commands::feed::get_skland_volume_info,
            commands::feed::get_skland_volume_items,
            commands::feed::collect_skland_volume,
            // 写操作（会真实改变森空岛账号状态，仅由用户点击触发）
            commands::feed::like_skland_feed_item,
            commands::feed::collect_skland_feed_item,
            commands::feed::follow_skland_user,
            commands::feed::submit_skland_feed_comment,
            // Web feed extensions: categories / tags / rich comments / creation
            commands::feed_web::get_skland_web_boards,
            commands::feed_web::get_skland_live_nav,
            commands::feed_web::get_skland_bulletins,
            commands::feed_web::get_skland_attitude_config,
            commands::feed_web::get_skland_category_feed,
            commands::feed_web::get_skland_web_recommend_feed,
            commands::feed_web::get_skland_tag,
            commands::feed_web::get_skland_tag_feed,
            commands::feed_web::follow_skland_tag,
            commands::feed_web::get_skland_hot_tags,
            commands::feed_web::get_skland_web_comments,
            commands::feed_web::submit_skland_web_comment,
            commands::feed_web::delete_skland_feed_comment,
            commands::feed_web::pin_skland_feed_comment,
            commands::feed_web::set_skland_comment_like,
            commands::feed_web::set_skland_feed_attitude,
            commands::feed_web::block_skland_user,
            commands::feed_web::delete_skland_feed_item,
            commands::feed_web::search_skland_web,
            commands::feed_web::search_skland_mention_users,
            commands::feed_web::get_skland_user_collection,
            commands::feed_web::get_skland_creation_items,
            commands::feed_web::get_skland_creation_counts,
            commands::feed_web::get_skland_creation_detail,
            commands::feed_web::upload_skland_image,
            commands::feed_web::save_skland_creation,
            // Account commands
            commands::account::get_accounts,
            commands::account::get_skland_accounts,
            commands::account::save_skland_account,
            commands::account::get_skland_account_roles,
            commands::account::get_skland_user_info,
            commands::account::get_skland_user_info_by_cred,
            commands::account::get_skland_games,
            commands::account::add_account,
            commands::account::logout_account,
            commands::account::delete_skland_account,
            commands::account::batch_logout,
            commands::account::refresh_accounts,
            commands::account::send_verification_code,
            commands::account::add_account_by_code,
            commands::account::gen_scan_login,
            commands::account::scan_status,
            commands::account::add_account_by_scan,
            commands::account::save_selected_roles,
            commands::account::get_selected_account,
            commands::account::set_selected_account,
            commands::account::check_and_refresh_cred,
            commands::account::authorize_role_u8token,
            commands::account::revoke_role_u8token,
            // Card config commands
            commands::card_config::get_card_settings,
            commands::card_config::save_card_settings,
            commands::card_config::remove_card_settings,
            // System resource commands
            commands::system_resource::get_system_snapshot,
            commands::account::query_role_data,
            commands::account::set_lazy_load_enabled,
            commands::account::is_lazy_load_enabled,
            commands::account::set_current_role_id,
            // Image commands
            commands::image::read_image_file,
            commands::image::get_image_cache_dir,
            commands::image::download_image,
            commands::image::download_feed_image,
            commands::image::download_feed_images,
            commands::image::get_feed_download_dir,
            commands::image::pick_feed_download_dir,
            commands::image::get_backgrounds_dir,
            commands::image::save_background_image,
            commands::image::delete_background_image,
            commands::image::get_endfield_screenshots,
            commands::image::delete_endfield_screenshot,
            // Arknights screenshots: account subdirectories, no OCR needed
            commands::image::get_arknights_screenshots,
            commands::image::delete_arknights_screenshot,
            // Endfield screenshot OCR (the model is downloaded and verified on first use)
            commands::ocr::initialize_ocr,
            commands::ocr::get_ocr_status,
            commands::ocr::get_ocr_model_info,
            commands::ocr::recognize_endfield_screenshot,
            commands::ocr::recognize_endfield_screenshots,
            // Window commands
            commands::window::minimize_window,
            commands::window::toggle_maximize_window,
            commands::window::close_window,
            commands::window::minimize_to_tray,
            commands::window::save_tab_snapshot,
            commands::window::delete_tab_snapshot,
            // In-app browser commands (native child webview navigation)
            commands::browser::browser_go_back,
            commands::browser::browser_go_forward,
            commands::browser::browser_reload,
            commands::browser::browser_navigate,
            commands::browser::browser_eval,
            commands::browser::browser_current_url,
            commands::browser::browser_set_skland_session,
            // Color picker commands
            commands::color_picker::capture_screen,
            commands::color_picker::finish_screen_pick,
            // Logger commands
            commands::logs::get_backend_logs,
            commands::logs::set_log_level,
            // Diagnostics & crash handling commands
            commands::diagnostics::get_log_dir,
            commands::diagnostics::export_diagnostics,
            commands::diagnostics::get_pending_crash_reports,
            commands::diagnostics::ack_crash_reports,
            commands::diagnostics::get_api_health,
            commands::diagnostics::reset_api_health,
            // Network capture commands
            commands::capture::capture_start,
            commands::capture::capture_stop,
            commands::capture::capture_status,
            commands::capture::capture_list_sessions,
            commands::capture::capture_read_entries,
            commands::capture::capture_delete_session,
            commands::capture::capture_dir,
            // Updater commands
            commands::updater::write_file,
            commands::updater::get_temp_dir,
            commands::updater::fetch_url,
            commands::updater::download_file,
            commands::updater::download_android_apk,
            commands::updater::get_android_abi,
            commands::updater::run_installer,
            commands::updater::check_update_endpoint,
            commands::updater::install_update_endpoint,
            commands::updater::cancel_download,
            commands::updater::reset_download_cancel,
            // Tray commands
            commands::tray::get_tray_user_info,
            commands::tray::set_tray_user,
            commands::tray::update_tray_user_data,
            commands::tray::show_tray_panel,
            commands::tray::hide_tray_panel,
            commands::tray::show_main_window,
            commands::tray::app_quit,
            commands::tray::tray_available,
            // Launcher commands
            commands::launcher::launcher_check_status,
            commands::launcher::launcher_get_process_read_bytes,
            commands::launcher::launcher_install_or_update,
            commands::launcher::launcher_verify_and_repair,
            commands::launcher::launcher_preload_download,
            commands::launcher::launcher_install_preload,
            commands::launcher::launcher_get_remote_version,
            commands::launcher::launcher_get_payload_state,
            commands::launcher::launcher_cancel_download,
            commands::launcher::launcher_has_download_cache,
            commands::launcher::launcher_read_official_update_state,
            commands::launcher::launcher_reset_download_cancel,
            commands::launcher::launcher_decrypt_file,
            commands::launcher::launcher_get_banners,
            commands::launcher::launcher_get_announcements,
            commands::launcher::launcher_get_notice_content,
            commands::launcher::launcher_get_background_image,
            commands::launcher::launcher_start_game,
            commands::launcher::launcher_browse_folder,
            commands::launcher::launcher_check_executable,
            commands::launcher::launcher_check_game_running,
            commands::launcher::launcher_kill_game,
            commands::launcher::launcher_get_game_playtime,
            commands::launcher::launcher_detect_channel,
            commands::launcher::launcher_scan_install_dir,
            commands::launcher::launcher_get_disk_space,
            commands::launcher::launcher_switch_channel,
            commands::launcher::launcher_cancel_switch,
            commands::launcher::launcher_cancel_all,
            commands::startup::get_game_launch_command,
            commands::startup::create_game_shortcut,
            commands::startup::steam_shortcut_defaults,
            commands::startup::pick_steam_icon,
            commands::startup::pick_steam_icon_source,
            commands::startup::extract_steam_icon,
            commands::startup::add_steam_shortcut,
            commands::startup::repair_steam_playtime,
            // Plugin commands（外部插件扫描 / 安装 / 资源 / HTTP 代理）
            commands::plugin::plugin_list,
            commands::plugin::plugin_get_source,
            commands::plugin::plugin_read_asset,
            commands::plugin::plugin_read_readme,
            commands::plugin::plugin_install_folder,
            commands::plugin::plugin_install_zip,
            commands::plugin::plugin_install_url,
            commands::plugin::plugin_uninstall,
            commands::plugin::plugin_dir,
            commands::plugin::plugin_http_request,
            commands::plugin::plugin_pick_folder,
            commands::plugin::plugin_pick_zip,
            commands::plugin::plugin_get_permissions,
            commands::plugin::plugin_grant_permissions,
            commands::plugin::plugin_revoke_permissions,
            commands::plugin::plugin_invoke,
            commands::plugin::plugin_fetch_update_meta,
            commands::plugin::plugin_backend_call,
            commands::plugin::plugin_native_start,
            commands::plugin::plugin_native_call,
            commands::plugin::plugin_native_stop,
            commands::plugin::plugin_native_status,
        ])
        // 页面加载钩子：把子 Webview（in-app browser）的加载事件桥接成
        // `browser://page-load` 事件发给前端。JS 侧 Webview 类没有
        // onPageLoad/onNavigation，只能在 Rust 侧 on_page_load 里 emit。
        .on_page_load(|webview, payload| {
            if !webview.label().starts_with("inapp-browser-") {
                return;
            }
            let kind = match payload.event() {
                tauri::webview::PageLoadEvent::Started => "started",
                tauri::webview::PageLoadEvent::Finished => "finished",
            };
            let data = serde_json::json!({
                "label": webview.label(),
                "url": payload.url().as_str(),
                "event": kind,
            });
            let _ = webview.app_handle().emit("browser://page-load", &data);
        })
        .setup(move |app| {
            // 移动端（Android/iOS）没有 HOME/XDG 目录，`dirs` 系列全部返回 None。
            // 必须在创建任何服务之前把 Tauri 路径解析器拿到的应用数据目录注入
            // utils::paths（桌面保持 dirs 行为不变，历史数据位置不受影响）。
            #[cfg(mobile)]
            {
                if let Ok(data_dir) = app.path().app_data_dir() {
                    utils::paths::set_app_data_dir_override(data_dir);
                }
                // 数据目录就绪后初始化日志（桌面在 run() 早期完成）。
                if let Err(error) = utils::logger::init_logger() {
                    crate::safe_eprintln!("Failed to initialize logger: {error}");
                }
                utils::logger::init_tracing_subscriber();
            }

            // 主窗口与托盘面板仅在完整模式创建，静默模式不建立 WebView。
            utils::crash::set_app_handle(app.handle().clone());
            utils::api_health::init(app.handle().clone());
            let config_service = create_config_service()?;
            app.manage(config_service.clone());
            app.manage(Arc::new(PluginBackendRegistry::new(config_service.clone())));
            // 插件权限沙箱：先于任何插件命令注册，默认拒绝全部能力。
            let permission_store = Arc::new(PermissionStore::new(config_service.clone()));
            app.manage(permission_store.clone());
            #[cfg(desktop)]
            app.manage(Arc::new(NativePluginManager::new(
                app.handle().clone(),
                config_service.clone(),
                permission_store,
            )));
            #[cfg(desktop)]
            {
                let ocr_intra_op_threads = match config_service.lock() {
                    Ok(config) => config.get::<usize>("ocr_intra_op_threads"),
                    Err(error) => {
                        crate::log_warn!(
                            "[ocr] Could not read OCR thread configuration; using the CPU-based default: {}",
                            error
                        );
                        None
                    }
                };
                app.manage(Arc::new(ocr::OcrService::new(ocr_intra_op_threads)));
            }

            // 在业务服务启动前应用开发者模式 / 日志级别配置。
            {
                let (developer_mode, preferred_level) = {
                    let service = config_service.lock().map_err(|e| e.to_string())?;
                    (
                        service.get::<bool>("developer_mode").unwrap_or(false),
                        service
                            .get::<String>("log_level")
                            .and_then(|value| utils::logger::LogLevel::parse(&value))
                            .unwrap_or(utils::logger::LogLevel::Debug),
                    )
                };
                // 未开启开发者模式时屏蔽 DEBUG。
                let effective = if developer_mode {
                    preferred_level
                } else {
                    preferred_level.max(utils::logger::LogLevel::Info)
                };
                utils::logger::set_log_level(effective);
            }

            // 游戏在线时长统计依赖进程枚举（桌面语义），移动端没有可执行游戏进程。
            #[cfg(desktop)]
            utils::game_playtime::init(config_service.clone());
            // 移动端主窗口来自 tauri.conf.json 的静态配置（tauri.android.conf.json），
            // 不支持运行时动态建窗；托盘面板等辅助窗口同样是桌面专属。
            #[cfg(desktop)]
            create_full_windows(app.handle())?;

            // 启动时自动录制：必须在任何 API 请求发出之前开始
            let auto_capture = config_service
                .lock()
                .map(|config| config.get::<bool>("capture_autostart"))
                .unwrap_or(None)
                .unwrap_or(false);
            if auto_capture {
                match utils::capture::start() {
                    Ok(status) => {
                        log_info!("[capture] auto-started on launch: {:?}", status.session_id);
                    }
                    Err(e) => {
                        log_warn!("[capture] auto-start on launch failed: {}", e);
                    }
                }
            }

            // 托盘只是增强功能：Linux 上没有 StatusNotifier 宿主时创建失败或不可见，
            // 不能因此让整个应用起不来，也不能允许把窗口藏进托盘。
            if let Err(error) = tray::setup_tray(app.handle(), config_service.clone()) {
                log_warn!(
                    "[tray] system tray unavailable, minimize-to-tray disabled: {error}"
                );
            }

            // 初始化 Skland 服务
            let skland_service = Arc::new(SklandService::new(config_service.clone()));

            // 初始化头像缓存服务
            let avatar_cache_service =
                Arc::new(AvatarCacheService::new().map_err(|e| e.to_string())?);

            // 初始化抽卡记录服务（终末地：ef-webview）
            let gacha_service = Arc::new(GachaService::new(app.handle().clone()));
            app.manage(gacha_service);

            // 初始化《明日方舟》寻访记录服务（ak-webview）
            // 与终末地是两套独立的 API，另起一个服务而不是在 GachaService 里加分支
            let arknights_gacha_service =
                Arc::new(ArknightsGachaService::new(app.handle().clone()));
            app.manage(arknights_gacha_service);

            // 初始化网络数据服务
            let network_service = Arc::new(NetworkService::new(skland_service.clone()));

            // 初始化账户服务（使用 tokio::sync::Mutex，因为它包含异步方法）
            let account_service = AccountService::new(
                config_service.clone(),
                skland_service,
                avatar_cache_service,
                network_service,
                app.handle().clone(),
            );
            let managed_service = Arc::new(Mutex::new(account_service));
            let timer_service = managed_service.clone();
            app.manage(managed_service);

            // 初始化游戏启动器服务（内部状态自带 Arc/Mutex，长任务另有 write_gate 串行，
            // 不再用一把外层锁把整个服务锁住——下载期间公告/背景/状态查询仍要能返回）
            let game_launcher_service = Arc::new(GameLauncherService::new());
            app.manage(game_launcher_service);

            // 初始化系统资源采集服务（CPU/内存/磁盘/网络/GPU）
            let system_resource_service =
                Arc::new(std::sync::Mutex::new(SystemResourceService::new()));
            app.manage(system_resource_service);

            // 启动自动刷新定时器（此时 tokio runtime 已启动）
            AccountService::start_auto_refresh(timer_service);

            if launch_game {
                start_game_from_config(app.handle(), requested_dx11, false, requested_game);
            }

            // 完整模式就绪标记 + 处理单实例插件排队期间的第二实例请求（仅桌面）。
            #[cfg(desktop)]
            app_ready_for_full_instance(app.handle(), &app_ready, &pending_requests);
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while running tauri application")
        .run(|app_handle, event| {
            if let tauri::RunEvent::Exit = event {
                // 移动端从未初始化时长统计，跳过落盘。
                #[cfg(desktop)]
                utils::game_playtime::finalize();
                // 确保原生插件子进程随宿主退出，即使 Job Object 未生效。
                #[cfg(desktop)]
                if let Some(native) = app_handle.try_state::<Arc<NativePluginManager>>() {
                    native.stop_all();
                }
            }
        });
}

#[cfg(all(target_os = "windows", debug_assertions))]
fn attach_parent_console() {
    use windows_sys::Win32::System::Console::{AttachConsole, ATTACH_PARENT_PROCESS};

    unsafe {
        AttachConsole(ATTACH_PARENT_PROCESS);
    }
}

fn create_config_service() -> Result<Arc<StdMutex<ConfigService>>, String> {
    let config_service = Arc::new(StdMutex::new(
        ConfigService::new().map_err(|error| error.to_string())?,
    ));
    commands::startup::refresh_main_exe_path(&config_service)?;
    // 代理配置缓存在全局 RwLock 中，所有 HTTP 客户端创建时都会读取。
    utils::http_client::set_global_proxy_config(
        config_service
            .lock()
            .map_err(|error| error.to_string())?
            .get_proxy_config(),
    );
    Ok(config_service)
}

/// 完整模式 setup 完成：置就绪标记并处理排队的第二实例请求（仅桌面，配合单实例插件）。
#[cfg(desktop)]
fn app_ready_for_full_instance<R: Runtime>(
    app: &tauri::AppHandle<R>,
    ready: &Arc<AtomicBool>,
    pending: &Arc<StdMutex<Vec<Vec<String>>>>,
) {
    ready.store(true, Ordering::Release);
    dispatch_pending_requests(app, pending);
}

#[cfg(desktop)]
fn dispatch_pending_requests<R: Runtime>(
    app: &tauri::AppHandle<R>,
    pending: &Arc<StdMutex<Vec<Vec<String>>>>,
) {
    let requests = match pending.lock() {
        Ok(mut requests) => std::mem::take(&mut *requests),
        Err(error) => {
            write_startup_error(&format!(
                "Could not process queued second-instance requests: {error}"
            ));
            return;
        }
    };
    for args in requests {
        dispatch_instance_request(app, &args);
    }
}

/// 主实例收到第二实例转交的启动参数：按需启动游戏并显示主窗口（仅桌面）。
#[cfg(desktop)]
fn dispatch_instance_request<R: Runtime>(app: &tauri::AppHandle<R>, args: &[String]) {
    if args.iter().any(|arg| arg == LAUNCH_GAME_ARG) {
        let dx11 = args.iter().any(|arg| arg == DX11_ARG).then_some(true);
        let game = commands::startup::game_from_args(args);
        start_game_from_config(app, dx11, false, game);
    }
    tray::show_main_window_focus(app);
}

/// 驻留等待本次游戏会话结束。
///
/// 驻守实例被 Steam 等外部启动器拉起的进程退出后会立刻停止「游戏中」状态并停止计时，
/// 因此驻守实例在游戏运行期间保持存活，游戏退出后再退出应用。
/// 游戏在 120 秒内未出现（启动失败/被取消）时同样结束等待。
///
/// `game_process` 是要等的进程名：终末地 `Endfield.exe`、明日方舟 `Arknights.exe`。
async fn wait_for_game_session(game_process: &str) {
    use std::time::{Duration, Instant};

    const POLL_INTERVAL: Duration = Duration::from_secs(2);
    const GAME_LAUNCH_GRACE: Duration = Duration::from_secs(120);

    let started = Instant::now();
    let mut seen = false;

    loop {
        if utils::process::is_process_running(game_process).await {
            seen = true;
        } else if seen || started.elapsed() >= GAME_LAUNCH_GRACE {
            return;
        }
        tokio::time::sleep(POLL_INTERVAL).await;
    }
}

fn start_game_from_config<R: Runtime>(
    app: &tauri::AppHandle<R>,
    dx11: Option<bool>,
    exit_when_game_ends: bool,
    game: commands::startup::LauncherGame,
) {
    let config = match app.try_state::<Arc<StdMutex<ConfigService>>>() {
        Some(config) => config.inner().clone(),
        None => {
            write_startup_error("Cannot start the game because app config is unavailable.");
            return;
        }
    };
    let config = match config.lock() {
        Ok(config) => config,
        Err(error) => {
            write_startup_error(&format!("Could not read game launch config: {error}"));
            return;
        }
    };
    // 安装路径 / 渠道 / DX11 都按游戏分区：静默启动带的是哪个 `--game`，就读哪一组键。
    let (Some(install_path), Some(channel), stored_dx11) = (
        config.get::<String>(game.install_path_key()),
        config.get::<String>(game.channel_key()),
        config.get::<bool>(game.dx11_key()).unwrap_or(false),
    ) else {
        write_startup_error(&format!(
            "Cannot start {}: its installation path or channel is not configured.",
            game.id()
        ));
        return;
    };
    drop(config);

    // 命令行 `--dx11` 优先；未提供时使用应用内设置（配置键 launcher_dx11[_arknights]，默认 false）。
    let dx11 = dx11.unwrap_or(stored_dx11);
    let app_handle = app.clone();
    // 驻守实例要知道自己该等哪个进程（终末地 / 明日方舟），先解析出来再移交 channel
    let game_process = commands::launcher::channel_process_name(&channel).unwrap_or_else(|| {
        models::game::GameChannel::Official
            .process_name()
            .to_string()
    });
    tauri::async_runtime::spawn(async move {
        match commands::launcher::launch_game(install_path, channel, dx11).await {
            Ok(result) if result.success => {
                if let Some(warning) = result.warning {
                    write_startup_error(&format!("Game launch warning: {warning}"));
                }
                if exit_when_game_ends {
                    wait_for_game_session(&game_process).await;
                    app_handle.exit(0);
                }
            }
            Ok(result) => {
                write_startup_error(result.message.as_str());
                if exit_when_game_ends {
                    app_handle.exit(0);
                }
            }
            Err(error) => {
                write_startup_error(&format!("Game launch failed: {error}"));
                if exit_when_game_ends {
                    app_handle.exit(0);
                }
            }
        }
    });
}

fn write_startup_error(message: &str) {
    use std::io::Write;

    let Ok(data_dir) = utils::paths::app_data_dir() else {
        crate::safe_eprintln!("{message}");
        return;
    };
    let log_dir = data_dir.join("logs");
    if let Err(error) = std::fs::create_dir_all(&log_dir) {
        crate::safe_eprintln!("{message}; could not create startup log directory: {error}");
        return;
    }
    match std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(log_dir.join("startup.log"))
    {
        Ok(mut file) => {
            let timestamp = chrono::Local::now().to_rfc3339();
            if let Err(error) = writeln!(file, "[{timestamp}] {message}") {
                crate::safe_eprintln!("Could not write startup log: {error}");
            }
        }
        Err(error) => crate::safe_eprintln!("{message}; could not open startup log: {error}"),
    }
}

/// 完整模式窗口创建（仅桌面）：主窗口 + 托盘面板。
///
/// 移动端（Android/iOS）不支持运行时动态创建窗口，主窗口由
/// `tauri.android.conf.json` 的 `app.windows` 静态配置在启动时创建。
#[cfg(desktop)]
fn create_full_windows<R: Runtime>(app: &tauri::AppHandle<R>) -> Result<(), String> {
    create_main_window(app)?;
    if app.get_webview_window("tray-panel").is_none() {
        let tray_panel =
            WebviewWindowBuilder::new(app, "tray-panel", app_webview_url(app, "tray-panel.html")?)
                .title("tray-panel")
                .inner_size(288.0, 376.0)
                .resizable(false)
                .decorations(false)
                // 关掉 tao 的「无边框 + 系统投影」模拟，见 suppress_window_border 的注释。
                .shadow(false)
                .transparent(true)
                .visible(false)
                .skip_taskbar(true)
                .always_on_top(true)
                .effects(
                    tauri::window::EffectsBuilder::new()
                        .effect(tauri::window::Effect::Acrylic)
                        .color(tauri::window::Color(18, 18, 20, 30))
                        .build(),
                )
                .build()
                .map_err(|error| error.to_string())?;
        suppress_window_border(&tray_panel);
        exclude_from_alt_tab(&tray_panel);
    }
    Ok(())
}

/// 去掉无边框窗口外沿那圈 Windows 系统边框（仅 Windows 桌面）。
///
/// **症状**：`decorations(false)` 之后，窗口四周仍有一圈细线，颜色随系统强调色变化、
/// 随窗口激活/失焦变深变浅，圆角外侧也能看到它 —— 看起来就是「Windows 自带的一圈
/// 纯色边框」，纯 CSS 抹不掉（它在客户区之外，不属于网页内容）。
///
/// **成因（两层，缺一不可）**：
///
/// 1. **那圈线本身**：tao 做无边框时保留 `WS_CAPTION | WS_THICKFRAME`，DWM 因此仍按
///    「带框窗口」沿外沿描 1px。`DWMWA_BORDER_COLOR = DWMWA_COLOR_NONE` 可以关掉它，
///    本函数负责这一步。
/// 2. **描边赖以存在的那条非客户区帧带**：tao 的「无边框 + 系统投影」模拟
///    （`WindowFlags::MARKER_UNDECORATED_SHADOW`）会保留帧样式，并在 `WM_NCCALCSIZE`
///    里按 `calculate_insets_for_dpi()` 挖掉外沿 `SM_CXSIZEFRAME + SM_CXPADDEDBORDER`
///    （120% DPI 下 7px）+ 顶端 1px。**那圈仍是非客户区、仍由 DWM 绘制**，所以只做第
///    一步时会退化成「1px 的 Acrylic 接缝」，肉眼仍是条线。本机实测客户区内缩
///    `L=7 T=1 R=7 B=7` 与此公式吻合。解法是建窗时 `.shadow(false)`（见
///    `create_main_window` / `create_full_windows`），把这条模拟整个关掉。
///
/// **为什么 `.shadow(false)` 是安全的**：tao 的 `WM_NCHITTEST` 在**没有**
/// `MARKER_UNDECORATED_SHADOW` 时走完整的 `hit_test`，四边都能拖拽改变大小；反倒是
/// 有阴影时它只手工处理顶边、其余三边靠真实帧带。所以关掉阴影后拖拽能力不受影响，
/// 只是失去系统投影（本就与全程透明 + Acrylic 的观感冲突）。
///
/// **修法**：`DWMWA_BORDER_COLOR` 传 `DWMWA_COLOR_NONE`(0xFFFFFFFE)。微软文档原话：
/// "Specifying DWMWA_COLOR_NONE ... will suppress the drawing of the window border.
/// This makes it possible to have a rounded window with no border."
///
/// **反向陷阱**：`DWMWA_COLOR_DEFAULT`(0xFFFFFFFF) 是「恢复系统默认」，数值只差 1，
/// 写错就等于没修，故用常量而不是字面量。
///
/// **别拿 `DWMWA_VISIBLE_FRAME_BORDER_THICKNESS` 当验收指标**：它是只读的「DWM 预留
/// 边框厚度」，实测抑制前后都恒为 1（描述预留区宽度，不是「有没有画线」）。同理
/// `DwmGetWindowAttribute(DWMWA_BORDER_COLOR)` 根本不支持读取（返回 `0x80070057` =
/// `E_INVALIDARG`）。可靠的验收指标是**窗口矩形与客户区矩形之差**：关掉模拟后应只剩
/// 边框样式带来的最小内缩，`T` 不再是 1。
///
/// Windows 10（build < 22000）没有这个属性，`DwmSetWindowAttribute` 直接返回失败；
/// 这里只记 debug，不报错也不回退 —— 那些系统上本来就只有这一圈描边，没有更优解。
/// 非 Windows / 移动端是空实现，调用点不必写 cfg。
///
/// [tauri#16192]: https://github.com/tauri-apps/tauri/pull/16192
#[cfg(all(target_os = "windows", desktop))]
fn suppress_window_border<R: Runtime>(window: &tauri::WebviewWindow<R>) {
    use windows_sys::Win32::Graphics::Dwm::{
        DwmSetWindowAttribute, DWMWA_BORDER_COLOR, DWMWA_COLOR_NONE,
    };

    let Ok(hwnd) = window.hwnd() else {
        return;
    };

    // 该属性只写不读（`DwmGetWindowAttribute` 对它返回 E_INVALIDARG），只能靠
    // 返回值判断是否生效。
    let color: u32 = DWMWA_COLOR_NONE;
    let result = unsafe {
        DwmSetWindowAttribute(
            hwnd.0,
            DWMWA_BORDER_COLOR as u32,
            &color as *const u32 as *const core::ffi::c_void,
            std::mem::size_of::<u32>() as u32,
        )
    };
    if result < 0 {
        // 预期内：Windows 10 及更早没有 DWMWA_BORDER_COLOR（E_INVALIDARG）。
        log_debug!("[window] DWMWA_BORDER_COLOR unavailable, border stays: HRESULT({result:#010X})");
    }
}

#[cfg(all(not(target_os = "windows"), desktop))]
fn suppress_window_border<R: Runtime>(_window: &tauri::WebviewWindow<R>) {}

/// 给主窗口补回 DWM 圆角（仅 Windows 桌面）。
///
/// **为什么必须单独补**：圆角原本是**顺带**来的 —— tao 的帧带
/// （`WindowFlags::MARKER_UNDECORATED_SHADOW`）在 `WM_NCCALCSIZE` 里留出非客户区，
/// DWM 因此认为这是个「有框架的窗口」，按 Windows 11 默认给圆角。为消除那条残留边框
/// 而 `.shadow(false)` 之后，客户区等于整个窗口矩形（实测 NC 内缩 `L=T=R=B=0`），
/// DWM 判定「无框架」，**连圆角一并取消**（`DWMWA_WINDOW_CORNER_PREFERENCE` 实测回落
/// 到 0 = DEFAULT，而 DEFAULT 对无框架窗口不生效）。所以这里把它显式设成 ROUND。
///
/// **为什么只给主窗口调**：托盘面板是 `transparent(true)` + 前端 `.glass-native` 自己
/// 画的 `rounded-[10px]`（tray-panel.tsx 根节点），圆角本来就不依赖 DWM；再叠一层
/// DWM 圆角只会和 CSS 曲线错位。主窗口则相反 —— 前端在 Windows 上**不**画圆角
/// （`needsSelfDrawnWindowRadius()` 只对 Linux 返回 true，见 `utils/platform.ts`）。
///
/// **微软文档的两条限制**：该属性「是给系统的 hint，不保证一定圆角」，且使用逐像素
/// alpha 或窗口区域的窗口「永远无法圆角」。本项目窗口是 `transparent(true)` +
/// `DwmEnableBlurBehindWindow`（tao 的透明实现），并非 `UpdateLayeredWindow` 那种逐像素
/// alpha，也不设窗口区域，故不在排除之列。
#[cfg(all(target_os = "windows", desktop))]
fn apply_rounded_window_corners<R: Runtime>(window: &tauri::WebviewWindow<R>) {
    use windows_sys::Win32::Graphics::Dwm::{
        DwmSetWindowAttribute, DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_ROUND,
    };

    let Ok(hwnd) = window.hwnd() else {
        return;
    };

    let corner: i32 = DWMWCP_ROUND;
    let result = unsafe {
        DwmSetWindowAttribute(
            hwnd.0,
            DWMWA_WINDOW_CORNER_PREFERENCE as u32,
            &corner as *const i32 as *const core::ffi::c_void,
            std::mem::size_of::<i32>() as u32,
        )
    };
    if result < 0 {
        // Windows 10（build < 22000）没有这个属性；那些系统本来就不圆角。
        log_debug!(
            "[window] DWMWA_WINDOW_CORNER_PREFERENCE unavailable: HRESULT({result:#010X})"
        );
    }
}

#[cfg(all(not(target_os = "windows"), desktop))]
fn apply_rounded_window_corners<R: Runtime>(_window: &tauri::WebviewWindow<R>) {}

/// 把辅助窗口从 Windows 的 Alt+Tab 列表里排除掉（仅桌面；移动端没有窗口枚举概念）。
///
/// `skip_taskbar(true)` 管不到 Alt+Tab：tao 对它只调用 `ITaskbarList::DeleteTab`
/// （摘掉任务栏按钮），既不碰扩展样式，也不影响 explorer 的窗口切换列表。而 tao 会给
/// 普通窗口加上 `WS_EX_APPWINDOW`，explorer 在窗口第一次被显示时就会把它注册成一个
/// Alt+Tab 条目 —— 之后窗口隐藏了，条目仍留在列表里，表现为一张没有界面预览的空白卡片
/// （托盘面板只要被显示过一次就会留下一个）。
///
/// Alt+Tab 的判定（explorer 的 `IsAltTabWindow`）只认 `WS_EX_TOOLWINDOW`：带这个样式
/// 的窗口既不会进任务栏，也不会进 Alt+Tab。这里把 `WS_EX_APPWINDOW` 换成它。
#[cfg(all(target_os = "windows", desktop))]
fn exclude_from_alt_tab<R: Runtime>(window: &tauri::WebviewWindow<R>) {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetWindowLongW, SetWindowLongW, SetWindowPos, GWL_EXSTYLE, SWP_FRAMECHANGED,
        SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOOWNERZORDER, SWP_NOSIZE, SWP_NOZORDER, WS_EX_APPWINDOW,
        WS_EX_TOOLWINDOW,
    };

    let Ok(hwnd) = window.hwnd() else {
        return;
    };

    unsafe {
        let hwnd = hwnd.0;
        let ex_style = GetWindowLongW(hwnd, GWL_EXSTYLE);
        let tool_style = (ex_style & !(WS_EX_APPWINDOW as i32)) | WS_EX_TOOLWINDOW as i32;
        if tool_style == ex_style {
            return;
        }
        SetWindowLongW(hwnd, GWL_EXSTYLE, tool_style);
        // 换了扩展样式必须让系统重算非客户区，否则窗口仍按旧样式参与窗口枚举。
        let _ = SetWindowPos(
            hwnd,
            std::ptr::null_mut(),
            0,
            0,
            0,
            0,
            SWP_FRAMECHANGED
                | SWP_NOMOVE
                | SWP_NOSIZE
                | SWP_NOZORDER
                | SWP_NOOWNERZORDER
                | SWP_NOACTIVATE,
        );
    }
}

#[cfg(all(not(target_os = "windows"), desktop))]
fn exclude_from_alt_tab<R: Runtime>(_window: &tauri::WebviewWindow<R>) {}

/// WebView2 的启动参数（仅 Windows 生效，其它平台由 wry 忽略）。
///
/// 症状：游戏界面切到别的窗口一段时间再切回来，背景视频停在最后一帧不动
/// （前端 `useResumeVideoOnForeground` 是兜底，这里从引擎侧根治）。
///
/// ⚠️ **必须走 `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS` 环境变量，不能用
/// `WebviewWindowBuilder::additional_browser_args`。** 后者是**逐 webview** 的，
/// 而 WebView2 的硬限制是：同一进程内，browser args 不同的 WebView 必须各自绑定
/// 不同的 data directory（`tauri-utils` 的 `additional_browser_args` 文档、以及
/// `tauri-runtime-wry` 里 `web_context.entry(webview_attributes.data_directory)` 的
/// 索引方式都印证这一点）。本项目有多处 webview：
///   - `create_main_window`（要带参数）
///   - `create_full_windows` 的 `tray-panel`（`lib.rs` 里另建，默认参数）
///   - in-app browser 运行时创建的 `inapp-browser-N`（`commands/browser.rs`）
/// 只给主窗口加参数，其余仍用默认参数却共用同一个 data directory，第二个
/// webview 创建时直接失败：`HRESULT(0x8007139F)` = `ERROR_INVALID_STATE`
/// （「组或资源的状态不正确」），应用在 setup 阶段就 panic 起不来。
///
/// 环境变量是**进程级**的，WebView2 的环境初始化时读一次，所有 webview 共享同一
/// 套参数，也就不会出现「参数不一致」这个前提，无需为每个 webview 分配独立目录。
///
/// 为什么环境变量能盖过 wry 显式设的属性值：wry 每次建环境都会调
/// `options.set_additional_browser_arguments(...)`（`wry/src/webview2/mod.rs`），
/// 它自己从不读环境变量；但 WebView2 运行时在 `CreateCoreWebView2EnvironmentWithOptions`
/// 内部会解析完 API 参数之后**再解析一遍** `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS`，
/// 后者后写覆盖前者（实测见 WebView2Feedback#5571）。所以这里的开关是真正生效的。
///
/// ⚠️ 这条链路有个前提：**提权进程忽略环境变量**（WebView2 官方安全文档：
/// "Elevated apps ignore flags that are set via the local device environment"）。
/// 本进程正常不以管理员运行（需要管理员时由 `launch_game` 经 runas 另起一个
/// 不建窗口的 helper 进程），故当前可行；若将来主进程改为提权启动，这些开关会
/// **静默失效**，视频卡住的老 bug 会复发，届时必须改用逐窗口 API 并给每个
/// webview 分配独立 data directory。
///
/// 各开关分工：
/// - `CalculateNativeWinOcclusion` 关闭：Windows 原生遮挡探测。窗口被其它窗口完全
///   遮住时，Chromium 会判定「不可见」并降级甚至暂停整个渲染进程 —— 本 bug 主因。
/// - `disable-backgrounding-occluded-windows`：被遮挡窗口不被转入后台队列。
/// - `disable-renderer-backgrounding`：渲染进程不因不可见而降优先级。
/// - `disable-background-timer-throttling`：后台时定时器不降到 1Hz（轮播、
///   加载进度、游戏时长统计都依赖它）。
/// - `autoplay-policy`：wry 仅在 `autoplay` 属性为真时才自动补这一项，这里显式
///   补上，保证无用户交互也能起播。
///
/// 前三个 `msWebOOUI,msPdfOOUI,msSmartScreenProtection` 是 wry 的默认串
/// （`wry/src/webview2/mod.rs` 的 `unwrap_or_else`）——走环境变量时 wry 仍会
/// 传它自己的默认串，这里保留一份是幂等的，也防止将来有人改回逐窗口传参时
/// 把默认项整个丢掉（那样会重新冒出 WebView2 迷你菜单 / PDF 菜单 / SmartScreen 拦截）。
#[cfg(all(desktop, target_os = "windows"))]
const WEBVIEW2_BROWSER_ARGS: &str = concat!(
    "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection,CalculateNativeWinOcclusion ",
    "--disable-backgrounding-occluded-windows ",
    "--disable-renderer-backgrounding ",
    "--disable-background-timer-throttling ",
    "--autoplay-policy=no-user-gesture-required",
);

/// 把 `WEBVIEW2_BROWSER_ARGS` 写进进程环境变量。
///
/// 必须在**任何 webview 被创建之前**调用 —— WebView2 的环境在第一次创建
/// WebView 时就建立好了，之后再改环境变量不再生效。所以放在 `run()` 的最前面。
#[cfg(all(desktop, target_os = "windows"))]
fn apply_webview2_browser_args() {
    // SAFETY: 这是单线程的进程启动阶段（Tauri 尚未初始化、任何 webview 都还没建、
    // 也没有其它线程在读环境），满足 `std::env::set_var` 的安全前提。
    unsafe {
        #[allow(unused_mut)]
        let mut args = String::from(WEBVIEW2_BROWSER_ARGS);
        // 仅调试构建：允许通过环境变量追加 WebView2 启动参数（例如 CDP 远程调试端口），
        // 发布构建不读取该变量，防止运行环境注入额外参数削弱 WebView 安全策略。
        #[cfg(debug_assertions)]
        if let Ok(extra) = std::env::var("EP_WEBVIEW2_EXTRA_ARGS") {
            let extra = extra.trim();
            if !extra.is_empty() {
                args.push(' ');
                args.push_str(extra);
            }
        }
        std::env::set_var("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS", args);
    }
}

/// 非 Windows 桌面 / 移动端：没有 WebView2，不需要做任何事。
#[cfg(not(all(desktop, target_os = "windows")))]
fn apply_webview2_browser_args() {}

/// 官方鹰角 PC 游戏客户端的 WebView UA（与 `arknights_gacha_service.rs` 的
/// `AK_GACHA_USER_AGENT` 同源，取自抓包）。
///
/// 用途：游戏内公告官方页（`ak-webview.hypergryph.com/gameBulletin`）的关闭按钮 /
/// Escape / 外链走 `@hg/game-js-bridge-sdk`，它按 UA 判定宿主——UA 含 `hgwebpc`
/// 时视为游戏客户端，改走 WVSDK；配合 iframe 参数 `hg_iframe=1`，WVSDK 会把这些
/// 动作以 `{type: "close" | "openExternalBrowser", ...}` postMessage 给父窗口，
/// 官方关闭按钮才能被主窗口接管。UA 不含 `hgwebpc` 时页面视为普通浏览器环境，
/// 关闭按钮点击是无副作用的 no-op。
///
/// 影响面：`user_agent` 是**逐 webview** 的（wry 每个 webview 可独立设置），只有
/// 主窗口及其 iframe 生效；tray-panel 与 in-app browser 子 webview 保持默认 UA。
/// 页面只在公告弹窗与数据页图片等处依赖 UA，GitHub API / 二维码服务 / 森空岛
/// 站内链接均不受影响。
const HG_GAME_CLIENT_USER_AGENT: &str = "Mozilla/5.0 (Windows NT 6.2; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) QtWebEngine/5.15.8 Chrome/87.0.4280.144 Safari/537.36 PC/WIN/HGSDK HGWebPC/1.40.3";

/// 主窗口创建（仅桌面用动态建窗；移动端由 tauri.android.conf.json 静态创建）。
///
/// `create_full_windows` / `tray::show_main_window_focus` 在移动端仍会调用本函数
/// 兜底（托盘唤回路径），但移动端主窗口由平台配置静态建立、必然已存在，函数会在
/// 第一个 `get_window("main")` 命中后直接返回，不会走到建窗代码。
///
/// 注意：**建窗分支必须整体 `#[cfg(desktop)]`** —— `WebviewWindowBuilder` 的
/// `center` / `decorations` / `transparent` / `effects` 等方法都在
/// `#[cfg(desktop)]` 的 impl 块里，移动端编译时不存在。
pub(crate) fn create_main_window<R: Runtime>(
    app: &tauri::AppHandle<R>,
) -> Result<tauri::Window<R>, String> {
    // 注意：这里不能用 `get_webview_window("main")` 判断窗口是否已存在——它要求窗口下
    // 所有 webview 的 label 都等于窗口 label，in-app browser 的子 webview
    // （`inapp-browser-N`）会让它返回 None，进而重复创建主窗口。
    if let Some(window) = app.get_window("main") {
        return Ok(window);
    }

    #[cfg(desktop)]
    {
        let mut window_builder =
            WebviewWindowBuilder::new(app, "main", app_webview_url(app, "index.html")?)
                .title("endprotocol")
                .inner_size(1200.0, 700.0)
                // 最小尺寸：标题栏（品牌区 + 模式拨杆 + 铃铛 + 三个窗口按钮）
                // 大约要 400px 才能排得下，再窄就会把窗口按钮挤出可视区 ——
                // 表现为「窗口关不掉、也拖不动」。这**与窄屏模式无关**：
                // 窄屏模式只看操作系统（`isNarrowLayout()`，仅 Android），
                // 桌面窗口再窄也保持桌面版式，所以这里只需要保证版式本身不塌。
                .min_inner_size(640.0, 480.0)
                .resizable(true)
                .center()
                .decorations(false)
                // 关掉 tao 的「无边框 + 系统投影」模拟：这条路径会保留
                // WS_CAPTION|WS_THICKFRAME 并在 WM_NCCALCSIZE 里挖掉外沿 7px
                // 帧带 + 顶端 1px，那圈非客户区由 DWM 绘制，正是残留边框的来源。
                .shadow(false)
                .transparent(true)
                .effects(
                    tauri::window::EffectsBuilder::new()
                        .effect(tauri::window::Effect::Acrylic)
                        .color(tauri::window::Color(18, 18, 20, 30))
                        .build(),
                )
                // 官方游戏客户端 UA：让明日方舟游戏内公告页（ak-webview）认为宿主
                // 是游戏客户端，其自带关闭按钮/Escape/外链经 WVSDK iframe 桥回传
                // 主窗口（见 `HG_GAME_CLIENT_USER_AGENT` 注释）。
                .user_agent(HG_GAME_CLIENT_USER_AGENT);
        // 注意：WebView2 的启动参数**不在这里传**。逐窗口传会让主窗口、tray-panel、
        // in-app browser 的子 webview 参数不一致，而它们共用同一个 data directory，
        // WebView2 会直接拒绝创建（HRESULT 0x8007139F）。改由 `run()` 起点的
        // `apply_webview2_browser_args()` 写进程级环境变量，所有 webview 共享一套。

        // 窗口图标必须显式挂上：`bundle.icon` 只把图标编进 exe 的 RT_GROUP_ICON
        // 资源，那决定的是 Explorer 里的文件图标；而**任务栏、Alt+Tab、窗口左上角**
        // （无边框时由 DWM 绘制的缩略图）读的是窗口自己的 WM_SETICON。
        // 不调用 `.icon()` 时 Tauri 不会自动填，窗口图标就是空白的那一项。
        // 这里复用 Tauri 从 `bundle.icon` 解析出的 `default_window_icon`
        // （托盘用的也是它），保证三处图标同源。
        if let Some(icon) = app.default_window_icon() {
            window_builder = window_builder
                .icon(icon.clone())
                .map_err(|error| error.to_string())?;
        }

        let webview_window = window_builder.build().map_err(|error| error.to_string())?;

        // 无边框窗口上的那圈 Windows 11 系统描边 + 补回 DWM 圆角（见两个函数的注释）。
        // `.shadow(false)` 去掉了帧带，描边与圆角都要在这里显式收敛。
        suppress_window_border(&webview_window);
        apply_rounded_window_corners(&webview_window);

        if let Some(config) = app.try_state::<Arc<StdMutex<ConfigService>>>() {
            let config = config.inner().clone();
            let window_for_close = webview_window.clone();
            webview_window.on_window_event(move |event| {
                if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                    let action = config
                        .lock()
                        .ok()
                        .and_then(|config| config.get::<String>("close_action"))
                        .unwrap_or_else(|| "ask".to_string());

                    if action == "ask" {
                        api.prevent_close();
                        if let Err(error) = window_for_close
                            .app_handle()
                            .emit("window-close-requested", ())
                        {
                            log_warn!(
                                "[window] failed to notify frontend about close request: {}",
                                error
                            );
                        }
                        return;
                    }

                    // 没有系统托盘时不允许隐藏驻留：窗口一藏，普通用户既找不到入口也
                    // 退不掉进程（单实例插件还会让之后启动的新实例顶到旧实例上）。
                    // 此时「关闭」必须真的等于退出。
                    if !crate::tray::is_tray_available() {
                        api.prevent_close();
                        window_for_close.app_handle().exit(0);
                        return;
                    }

                    if action != "close" {
                        api.prevent_close();
                        let _ = window_for_close.hide();
                    }
                }
            });
        }
    }

    app.get_window("main")
        .ok_or_else(|| "main window was not registered after creation".to_string())
}

/// 解析主窗口/托盘面板要加载的 URL（含 debug 下 Vite dev server 探测与自定义协议回退）。
///
/// 仅桌面使用：移动端主窗口由 `tauri.android.conf.json` 静态创建，不做运行时建窗，
/// 因此移动端不引用本函数（加 `cfg(desktop)` 避免 dead_code 告警）。
#[cfg(desktop)]
fn app_webview_url<R: Runtime>(
    #[cfg_attr(not(debug_assertions), allow(unused_variables))] app: &tauri::AppHandle<R>,
    asset_path: &str,
) -> Result<WebviewUrl, String> {
    #[cfg(debug_assertions)]
    {
        let dev_url = app.config().build.dev_url.as_ref();
        let dev_server_available = dev_url.is_some_and(|url| {
            let (Some(host), Some(port)) = (url.host_str(), url.port_or_known_default()) else {
                return false;
            };
            (host, port)
                .to_socket_addrs()
                .map(|addresses| {
                    addresses.into_iter().any(|address| {
                        TcpStream::connect_timeout(&address, std::time::Duration::from_millis(250))
                            .is_ok()
                    })
                })
                .unwrap_or(false)
        });

        if !dev_server_available {
            if app.asset_resolver().get(asset_path.to_string()).is_none() {
                return Err(format!(
                    "The frontend dev server is unavailable and the built asset '{asset_path}' is missing. Run `npm run dev` or `npm run build`."
                ));
            }

            log_info!(
                "Frontend dev server is unavailable; serving built asset '{asset_path}' over the '{DEV_ASSET_SCHEME}' protocol."
            );
            return dev_asset_url(asset_path);
        }
    }

    Ok(WebviewUrl::App(asset_path.into()))
}

// 开发构建下，Vite dev server 不可用时（例如被游戏以 `--silent` 拉起、再经托盘唤醒的
// 进程），Tauri 自身不会内嵌任何前端资源：tauri-codegen 在 dev + devUrl 存在时使用空资源，
// 而 `tauri://localhost` / `http://tauri.localhost` 协议处理器只查这些空资源，于是报
// "asset not found: index.html"。这里的自定义协议改为通过 `asset_resolver()` 读取
// frontendDist（dev 下 `AssetResolver::get` 会回退到磁盘），从而与 release 行为一致。
/// 自定义协议名（桌面 debug 专用：Vite dev server 不可用时提供构建产物）。
#[cfg(all(desktop, debug_assertions))]
const DEV_ASSET_SCHEME: &str = "endprotocol";

/// 构造自定义协议 URL（`dev_asset_url` 的调用方 `app_webview_url` 仅桌面存在）。
#[cfg(all(desktop, debug_assertions))]
fn dev_asset_url(asset_path: &str) -> Result<WebviewUrl, String> {
    #[cfg(target_os = "windows")]
    let asset_url = format!("http://{DEV_ASSET_SCHEME}.localhost/{asset_path}");
    #[cfg(not(target_os = "windows"))]
    let asset_url = format!("{DEV_ASSET_SCHEME}://localhost/{asset_path}");
    asset_url
        .parse()
        .map(WebviewUrl::External)
        .map_err(|error| format!("Could not construct frontend asset URL: {error}"))
}

#[cfg(all(desktop, debug_assertions))]
fn register_dev_asset_protocol<R: Runtime>(builder: tauri::Builder<R>) -> tauri::Builder<R> {
    builder.register_uri_scheme_protocol(DEV_ASSET_SCHEME, |context, request| {
        let resolver = context.app_handle().asset_resolver();
        let requested = request.uri().path().trim_start_matches('/').to_string();

        // 与生产环境 tauri 协议一致：优先精确匹配，其次补 `.html`，再尝试目录
        // index.html，最后回退到入口 index.html（前端使用 BrowserRouter）。
        let asset = if requested.is_empty() {
            resolver.get("index.html".to_string())
        } else {
            resolver
                .get(requested.clone())
                .or_else(|| resolver.get(format!("{requested}.html")))
                .or_else(|| resolver.get(format!("{requested}/index.html")))
                .or_else(|| resolver.get("index.html".to_string()))
        };

        match asset {
            Some(asset) => http::Response::builder()
                .status(http::StatusCode::OK)
                .header(http::header::CONTENT_TYPE, asset.mime_type.to_string())
                .body(asset.bytes)
                .unwrap_or_else(|_| dev_asset_error_response("invalid asset response")),
            None => dev_asset_error_response(&format!("asset not found: {requested}")),
        }
    })
}

#[cfg(debug_assertions)]
fn dev_asset_error_response(message: &str) -> http::Response<Vec<u8>> {
    http::Response::builder()
        .status(http::StatusCode::NOT_FOUND)
        .header(http::header::CONTENT_TYPE, "text/plain; charset=utf-8")
        .body(message.as_bytes().to_vec())
        .unwrap_or_else(|_| http::Response::new(Vec::new()))
}
