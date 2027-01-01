#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;
use std::sync::Arc;
use std::sync::Mutex as StdMutex;
use std::time::{Duration, Instant};
use tauri::Emitter;

use crate::models::game::*;
use crate::services::config_service::ConfigService;
use crate::services::game_launcher_service::GameLauncherService;
use crate::utils::game_playtime::GamePlaytime;
use crate::utils::official_launcher::{LaunchError, LaunchToken};

/// 启用 DX11 时附加给游戏的命令行参数。
const DX11_GAME_ARG: &str = "-force-d3d11";
const DX11_CONFIG_KEY: &str = "launcher_dx11";

/// Steam 启动游戏时写入的环境变量（非 Steam 快捷方式同样适用）。
/// 任一项存在即可认为当前进程由 Steam 拉起。
#[cfg(target_os = "windows")]
const STEAM_LAUNCH_MARKERS: [&str; 4] = [
    "SteamClientLaunch",
    "SteamAppId",
    "SteamGameId",
    "SteamOverlayGameId",
];

#[cfg(target_os = "windows")]
fn launched_by_steam() -> bool {
    STEAM_LAUNCH_MARKERS
        .iter()
        .any(|name| std::env::var_os(name).is_some())
}

/// 长任务写闸：安装/更新、校验修复、预下载、切服执行前都要先拿到它。
///
/// 启动器服务不再被一把外层 `Mutex<GameLauncherService>` 锁住——那把锁会让一次
/// 几十分钟的下载把公告、背景图、状态查询全部堵死（前端刷新后启动流程正好要取
/// 公告和背景图，于是卡在「正在加载初始数据…」）。这里用容量 1 的信号量，只保证
/// 「会写安装目录」的任务彼此不并发，permit 随函数结束自动释放。
async fn acquire_write_gate(
    svc: &Arc<GameLauncherService>,
) -> Result<tokio::sync::OwnedSemaphorePermit, String> {
    svc.write_gate()
        .acquire_owned()
        .await
        .map_err(|e| format!("launcher write gate unavailable: {e}"))
}

/// 进度事件最小发送间隔。见 [`throttled_progress`]。
const PROGRESS_EMIT_INTERVAL: Duration = Duration::from_millis(120);

/// 把「逐块回调」的进度压成「最长每 [`PROGRESS_EMIT_INTERVAL`] 一条」再交给前端。
///
/// **为什么必须节流**：Tauri 的 `emit` 每调一次就是一次 webview 的
/// `evaluate_script` —— 序列化整个 payload，投递到 **webview 的单一线程**上求值。
/// 而解包 / 部署 / 整包铺盘这几条链路的热点循环是「每读 1 MiB 回调一次」，
/// 一次十几 GB 的差量更新会产生上百万次脚本求值，UI 线程全在跑这些脚本，
/// 渲染被彻底挤干 —— 用户看到的就是「后端一开始部署，前端界面整个卡死」。
///
/// 实测依据：线上日志同一分钟内出现过 283,418 条 `stage=applying` 进度
/// （≈4,700 条/秒），前端一帧都来不及画。下载链路本来有 500ms 的后台发射器兜底，
/// 但解包 / 部署 / 校验修复是同步循环直接逐块回调，绕过了那层节流；
/// 这里在**唯一的事件出口**统一收口，所有长任务一起受益。
///
/// 不会被合并掉的事件：
/// - **阶段变化**（checking → downloading → applying → …）立即发送；
/// - **终态**（`completed` / `error`）立即发送，界面不会卡在中间态；
/// - **阶段完成**（`total > 0 && downloaded >= total`）立即发送，进度条能收到 100%。
///
/// 只有同一阶段内的中间值会被时间窗口合并。前端百分比本来就按帧渲染，肉眼无差别。
fn throttled_progress<F>(emit: F) -> impl Fn(DownloadProgress) + Send + Sync + 'static
where
    F: Fn(DownloadProgress) + Send + Sync + 'static,
{
    // (上次放行时刻, 上次放行的阶段)；初值 None 保证第一条立刻放行。
    let last: StdMutex<Option<(Instant, String)>> = StdMutex::new(None);
    move |progress: DownloadProgress| {
        let stage = progress.stage.clone();
        let terminal = stage == "completed" || stage == "error";
        let stage_done = progress.total > 0 && progress.downloaded >= progress.total;

        let allow = terminal
            || stage_done
            || match last.lock() {
                Ok(guard) => match guard.as_ref() {
                    None => true,
                    Some((at, last_stage)) => {
                        last_stage != &stage || at.elapsed() >= PROGRESS_EMIT_INTERVAL
                    }
                },
                // 锁中毒时宁可多发，也不要吞掉进度
                Err(_) => true,
            };

        if !allow {
            return;
        }
        if let Ok(mut guard) = last.lock() {
            *guard = Some((Instant::now(), stage));
        }
        emit(progress);
    }
}

/// 构造某个命令专属的、已节流的 `launcher-progress` 发送器。
fn progress_emitter(app: tauri::AppHandle) -> impl Fn(DownloadProgress) + Send + Sync + 'static {
    throttled_progress(move |progress| {
        let _ = app.emit("launcher-progress", &progress);
    })
}

/// 写目录任务开跑前的**占用检测 + 持有锁**（同步实现，调用方包在 spawn_blocking 里）。
///
/// 1. 用 Restart Manager 检测关键文件（exe + 核心运行时）当前被谁锁着——被占用时
///    返回带 `LOCKED_BY:` 前缀的错误，内容是「进程名 (PID n)|进程名 (PID n)…」，
///    前端解析后用 message 展示给用户。
/// 2. 没被占用就**我们先独占打开**这些文件并持有到任务结束：任务进行中任何后来者
///    （用户又点开游戏、杀软重扫描）都打不开关键文件，不会再产生新占用。
async fn check_and_lock_install_dir(
    install_path: String,
    ch: GameChannel,
) -> Result<crate::utils::dir_lock::DirLock, String> {
    // RM 查询与独占打开都是原生调用，放阻塞线程避免占住 tokio 工作线程；
    // 返回的 DirLock 已做成 Send（owned HANDLE 无线程亲和性），可安全移出。
    tokio::task::spawn_blocking(move || check_and_lock_install_dir_sync(&install_path, &ch))
        .await
        .map_err(|e| format!("dir lock task join failed: {e}"))?
}

fn check_and_lock_install_dir_sync(
    install_path: &str,
    ch: &GameChannel,
) -> Result<crate::utils::dir_lock::DirLock, String> {
    use crate::utils::dir_lock::{
        acquire_lock, check_files, locked_by_message, sample_critical_files,
    };

    let files = sample_critical_files(install_path, ch.executable_name(), ch.data_dir_name());
    let files_ref: Vec<&std::path::Path> = files.iter().map(|p| p.as_path()).collect();
    let occupancy = check_files(&files_ref);
    if occupancy.locked {
        let listed = locked_by_message(&occupancy.processes);
        tracing::warn!("[dirlock] install dir {install_path} is locked by: {listed}");
        return Err(listed);
    }

    // 锁的是目录根下的专用锁文件，不是 exe/DLL：任务自己也要覆盖这些文件，
    // 用它们做独占句柄会让 Phase 3/4 的 copy/rename 拿到 os error 32。
    acquire_lock(std::path::Path::new(install_path))
}

/// Return the process-level bytes read counter used by Task Manager's disk rate.
#[tauri::command]
pub fn launcher_get_process_read_bytes() -> Result<u64, String> {
    #[cfg(target_os = "windows")]
    unsafe {
        let mut counters = std::mem::zeroed::<windows_sys::Win32::System::Threading::IO_COUNTERS>();
        let process = windows_sys::Win32::System::Threading::GetCurrentProcess();
        if windows_sys::Win32::System::Threading::GetProcessIoCounters(process, &mut counters) == 0
        {
            return Err("Failed to read process I/O counters".to_string());
        }
        return Ok(counters.ReadTransferCount);
    }

    #[cfg(not(target_os = "windows"))]
    Ok(0)
}

/// 获取游戏安装状态
#[tauri::command]
pub async fn launcher_check_status(
    service: tauri::State<'_, Arc<GameLauncherService>>,
    channel: String,
    install_path: String,
) -> Result<GameStatus, String> {
    tracing::info!(
        "[cmd] launcher_check_status: channel={}, path={}",
        channel,
        install_path
    );
    let ch = parse_channel(&channel)?;
    tracing::info!("[cmd] check_status acquiring lock...");
    let svc = service.inner();
    tracing::info!("[cmd] check_status lock acquired, calling check_status...");
    let result = svc.check_status(&ch, &install_path).await;
    tracing::info!("[cmd] check_status returned: {:?}", result.is_ok());
    result
}

/// 安装或更新游戏
#[tauri::command]
pub async fn launcher_install_or_update(
    app: tauri::AppHandle,
    service: tauri::State<'_, Arc<GameLauncherService>>,
    channel: String,
    install_path: String,
    max_concurrent: Option<usize>,
    deploy_concurrent: Option<usize>,
    resume: Option<bool>,
) -> Result<LauncherResult, String> {
    tracing::info!(
        "[cmd] launcher_install_or_update: channel={}, install_path={}",
        channel,
        install_path
    );
    let ch = parse_channel(&channel)?;
    let svc = service.inner();
    let _write = acquire_write_gate(svc).await?;
    // 写安装目录前：检测占用（被锁则报出占用进程）并持有目录锁到任务结束
    let _dir_lock = check_and_lock_install_dir(install_path.clone(), ch.clone()).await?;

    // 进度事件密度极高（每个分片一次，部署阶段上千次），逐条打 DEBUG 会把日志
    // 灌爆并挤掉真正有用的行。这里按「阶段变化 + 每 N 秒一条」节流，
    // 并且不打文件路径——完整路径对排障没用，却占了大部分字节。
    let progress_log_at = Arc::new(StdMutex::new((String::new(), Instant::now())));
    // 交给服务的是**已节流**的发射器：解包/部署的热点循环每 1 MiB 回调一次，
    // 直接 emit 会让 webview 线程跑上百万次脚本求值，界面整个卡死。
    let emit_progress = progress_emitter(app.clone());    let progress_cb = Arc::new(move |progress: DownloadProgress| {
        if let Ok(mut guard) = progress_log_at.lock() {
            let stage_changed = guard.0 != progress.stage;
            if stage_changed || guard.1.elapsed() >= Duration::from_secs(5) {
                tracing::info!(
                    "[progress] stage={}, downloaded={}, total={}, files={}/{}",
                    progress.stage,
                    progress.downloaded,
                    progress.total,
                    progress.file_index,
                    progress.file_count
                );
                *guard = (progress.stage.clone(), Instant::now());
            }
        }
        emit_progress(progress);
    });

    match svc
        .install_or_update(
            &ch,
            &install_path,
            progress_cb,
            max_concurrent.unwrap_or(crate::services::game_launcher_service::MAX_CONCURRENCY),
            deploy_concurrent.unwrap_or(crate::services::game_launcher_service::MAX_DEPLOY_WORKERS),
            resume.unwrap_or(true),
        )
        .await
    {
        Ok(version) => {
            tracing::info!("[cmd] Install OK: version={}", version);
            Ok(LauncherResult {
                success: true,
                message: format!("Update to {} completed", version),
                version: Some(version),
                warning: None,
            })
        }
        Err(e) => {
            tracing::error!("[cmd] Install FAILED: {}", e);
            Ok(LauncherResult {
                success: false,
                message: e,
                version: None,
                warning: None,
            })
        }
    }
}

/// 验证游戏文件完整性并修复
#[tauri::command]
pub async fn launcher_verify_and_repair(
    app: tauri::AppHandle,
    service: tauri::State<'_, Arc<GameLauncherService>>,
    channel: String,
    install_path: String,
    max_concurrent: Option<usize>,
    quick: Option<bool>,
    resume: Option<bool>,
) -> Result<LauncherResult, String> {
    let ch = parse_channel(&channel)?;
    let svc = service.inner();
    let _write = acquire_write_gate(svc).await?;
    // 写安装目录前：检测占用（被锁则报出占用进程）并持有目录锁到任务结束
    let _dir_lock = check_and_lock_install_dir(install_path.clone(), ch.clone()).await?;

    tracing::info!(
        "[launcher] verify_and_repair called: channel={:?}, max_concurrent={:?}, quick={:?}, install_path={}",
        ch, max_concurrent, quick, install_path
    );

    let progress_cb = Arc::new(progress_emitter(app.clone()));

    match svc
        .verify_and_repair(
            &ch,
            &install_path,
            progress_cb,
            max_concurrent.unwrap_or(crate::services::game_launcher_service::MAX_CONCURRENCY),
            quick.unwrap_or(false),
            resume.unwrap_or(true),
        )
        .await
    {
        Ok(msg) => Ok(LauncherResult {
            success: true,
            message: msg,
            version: None,
            warning: None,
        }),
        Err(e) => {
            let _ = app.emit(
                "launcher-progress",
                &DownloadProgress {
                    stage: InstallStage::Error.as_str().to_string(),
                    ..Default::default()
                },
            );
            Ok(LauncherResult {
                success: false,
                message: e,
                version: None,
                warning: None,
            })
        }
    }
}

/// 获取远程版本信息
#[tauri::command]
pub async fn launcher_get_remote_version(
    service: tauri::State<'_, Arc<GameLauncherService>>,
    channel: String,
) -> Result<RemotePackage, String> {
    let ch = parse_channel(&channel)?;
    let svc = service.inner();
    svc.get_latest_package(&ch, None).await
}

/// 预下载游戏更新资源
#[tauri::command]
pub async fn launcher_preload_download(
    app: tauri::AppHandle,
    service: tauri::State<'_, Arc<GameLauncherService>>,
    channel: String,
    install_path: String,
    max_concurrent: Option<usize>,
    resume: Option<bool>,
) -> Result<LauncherResult, String> {
    let ch = parse_channel(&channel)?;
    let svc = service.inner();
    let _write = acquire_write_gate(svc).await?;
    // 预下载只写独立暂存目录（.staging.preload.*），不覆盖任何游戏文件，
    // 因此不做占用检测、不上目录锁——游戏照常可玩，下载照常进行。

    let progress_cb = Arc::new(progress_emitter(app.clone()));

    match svc
        .preload_download(
            &ch,
            &install_path,
            progress_cb,
            max_concurrent.unwrap_or(crate::services::game_launcher_service::MAX_CONCURRENCY),
            resume.unwrap_or(true),
            None,
        )
        .await
    {
        Ok(msg) => Ok(LauncherResult {
            success: true,
            message: msg,
            version: None,
            warning: None,
        }),
        Err(e) => Ok(LauncherResult {
            success: false,
            message: e,
            version: None,
            warning: None,
        }),
    }
}

/// 安装可解密的官方预下载补丁
#[tauri::command]
pub async fn launcher_install_preload(
    app: tauri::AppHandle,
    service: tauri::State<'_, Arc<GameLauncherService>>,
    channel: String,
    install_path: String,
    max_concurrent: Option<usize>,
    resume: Option<bool>,
) -> Result<LauncherResult, String> {
    let ch = parse_channel(&channel)?;
    let svc = service.inner();
    let _write = acquire_write_gate(svc).await?;
    // 安装预下载会覆盖游戏文件：与安装/校验同一套占用检测 + 目录锁
    let _dir_lock = check_and_lock_install_dir(install_path.clone(), ch.clone()).await?;

    let progress_cb = Arc::new(progress_emitter(app.clone()));

    match svc
        .install_preload(
            &ch,
            &install_path,
            progress_cb,
            max_concurrent.unwrap_or(crate::services::game_launcher_service::MAX_CONCURRENCY),
            resume.unwrap_or(true),
        )
        .await
    {
        Ok(version) => Ok(LauncherResult {
            success: true,
            message: format!("Preload installed: {}", version),
            version: Some(version),
            warning: None,
        }),
        Err(error) => Ok(LauncherResult {
            success: false,
            message: error,
            version: None,
            warning: None,
        }),
    }
}

/// 获取 payload 状态（上次安装/更新的版本信息）
#[tauri::command]
pub async fn launcher_get_payload_state(
    service: tauri::State<'_, Arc<GameLauncherService>>,
    channel: String,
) -> Result<Option<PayloadState>, String> {
    let ch = parse_channel(&channel)?;
    let svc = service.inner();
    Ok(svc.get_payload_state(&ch).await)
}

/// 取消正在进行的下载并清理缓存文件
#[tauri::command]
pub async fn launcher_cancel_download(install_path: Option<String>) -> Result<(), String> {
    // 先记录清理意图再取消，避免后台任务先退出导致缓存被保留
    if let Some(path) = install_path.as_deref() {
        if !path.is_empty() {
            crate::services::game_launcher_service::request_cancel_cleanup();
        }
    }
    crate::services::game_launcher_service::cancel_download();
    if let Some(path) = install_path {
        if !path.is_empty() {
            tracing::info!("[cmd] cancel_download: cleaning staging files for {}", path);
            crate::services::game_launcher_service::cleanup_staging_files(&path);
        }
    }
    Ok(())
}

/// 检查是否存在下载缓存（暂存目录或 .download 文件）
#[tauri::command]
pub async fn launcher_has_download_cache(install_path: String) -> Result<bool, String> {
    Ok(crate::services::game_launcher_service::has_download_cache(
        &install_path,
    ))
}

/// 读取**官方启动器**的更新断点状态（`launcher_tmp\<GameUUID>\update_state.data`）。
///
/// 该文件是明文 JSON（`uuid` / `dest_version` / `step` / `state`）。本软件**只读不写**：
/// 官方在文件缺失时视为干净状态，写入若字段语义有偏差反而会让官方误判"更新中断"。
///
/// 返回 `None` 表示：没有官方断点（文件不存在或无法解析），调用方按干净状态处理即可。
#[tauri::command]
pub async fn launcher_read_official_update_state(
    channel: crate::models::game::GameChannel,
    install_path: String,
) -> Result<Option<crate::services::game_launcher_service::OfficialUpdateState>, String> {
    let uuid =
        crate::services::game_launcher_service::resolve_game_uuid(&channel, Some(&install_path));
    Ok(crate::services::game_launcher_service::read_official_update_state(&install_path, &uuid))
}

/// 重置下载取消标志
#[tauri::command]
pub async fn launcher_reset_download_cancel() -> Result<(), String> {
    crate::services::game_launcher_service::reset_download_cancel();
    Ok(())
}

#[tauri::command]
pub async fn launcher_cancel_switch() -> Result<(), String> {
    crate::services::game_launcher_service::cancel_switch();
    Ok(())
}

#[tauri::command]
pub async fn launcher_cancel_all() -> Result<(), String> {
    crate::services::game_launcher_service::cancel_download();
    crate::services::game_launcher_service::cancel_switch();
    Ok(())
}

#[tauri::command]
pub async fn launcher_decrypt_file(file_path: String) -> Result<String, String> {
    crate::utils::hg_crypto::decrypt_file_to_string(&file_path)
}

/// 获取 Banner 列表
#[tauri::command]
pub async fn launcher_get_banners(
    service: tauri::State<'_, Arc<GameLauncherService>>,
    channel: String,
) -> Result<Vec<BannerItem>, String> {
    let ch = parse_channel(&channel)?;
    let svc = service.inner();
    svc.get_banners(&ch).await
}

/// 获取公告列表
#[tauri::command]
pub async fn launcher_get_announcements(
    service: tauri::State<'_, Arc<GameLauncherService>>,
    channel: String,
) -> Result<Vec<AnnouncementItem>, String> {
    let ch = parse_channel(&channel)?;
    let svc = service.inner();
    svc.get_announcements(&ch).await
}

/// 获取启动器公告内容（Banner + 公告 + 右侧栏合并）
#[tauri::command]
pub async fn launcher_get_notice_content(
    service: tauri::State<'_, Arc<GameLauncherService>>,
    channel: String,
) -> Result<LauncherNoticeContent, String> {
    let ch = parse_channel(&channel)?;
    let svc = service.inner();
    svc.get_notice_content(&ch).await
}

/// 获取终末地游戏内公告列表（game-hub bulletin，聚合 type=0 与 type=1）
#[tauri::command]
pub async fn launcher_get_game_bulletins(
    service: tauri::State<'_, Arc<GameLauncherService>>,
    channel: String,
) -> Result<Vec<GameBulletinItem>, String> {
    let ch = parse_channel(&channel)?;
    service.get_game_bulletins(&ch).await
}

/// 获取终末地游戏内公告详情（正文 HTML 已由后端清洗）
#[tauri::command]
pub async fn launcher_get_game_bulletin_detail(
    service: tauri::State<'_, Arc<GameLauncherService>>,
    cid: String,
    channel: String,
) -> Result<GameBulletinDetail, String> {
    let ch = parse_channel(&channel)?;
    service.get_game_bulletin_detail(&cid, &ch).await
}

/// 获取启动器背景媒体 URL
#[tauri::command]
pub async fn launcher_get_background_image(
    service: tauri::State<'_, Arc<GameLauncherService>>,
    channel: String,
) -> Result<Option<BackgroundMedia>, String> {
    let ch = parse_channel(&channel)?;
    let svc = service.inner();
    svc.get_background_image(&ch).await
}

/// 组装给前端的失败消息：`<token>: <detail>`（见 utils/official_launcher.rs 的契约）。
fn launch_message(token: LaunchToken, detail: impl Into<String>) -> String {
    LaunchError::new(token, detail).message()
}

/// 同一时刻只允许一次启动：避免重复点击弹出两次 UAC、留下两套挂起的官方父进程。
#[cfg(target_os = "windows")]
static LAUNCH_IN_FLIGHT: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// 直接启动游戏（旧行为）：交给 shell，靠 exe 自身的 manifest 自动提权。
/// 只在找不到签名有效的官方启动器时作为回退使用。
#[cfg(target_os = "windows")]
fn direct_launch(
    exe_path: &std::path::Path,
    arguments: &[String],
) -> Result<LauncherResult, String> {
    let exe_name = exe_path
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default();
    match crate::utils::official_launcher::shell_execute_game(exe_path, arguments) {
        Ok(()) => Ok(LauncherResult {
            success: true,
            message: format!("{exe_name} launched"),
            version: None,
            warning: None,
        }),
        Err(detail) => Ok(LauncherResult {
            success: false,
            message: launch_message(LaunchToken::Create, detail),
            version: None,
            warning: None,
        }),
    }
}

/// 启动游戏。
///
/// 游戏会校验自己的**直接父进程**必须是签名有效的官方 `Games.exe`，因此这里优先走
/// 「官方启动器父进程伪造」（见 `utils/official_launcher.rs`）：以提权 helper 创建一个
/// 挂起且永不运行的官方启动器，再把它指定为游戏的父进程。找不到签名有效的官方启动器时
/// 回退到直接启动（旧行为），并通过 `warning` 让界面提示原因。
///
/// `dx11` ä¸º `None` æ—¶è¯»å–é…ç½®é”® `launcher_dx11`ï¼ˆé»˜è®¤ falseï¼‰ï¼›ä¸º true æ—¶ç»™æ¸¸æˆé™„åŠ
/// `-force-d3d11`。静默启动的 `--dx11` 参数在 `lib.rs` 中解析后通过内部 `launch_game` 传入。
#[tauri::command]
pub async fn launcher_start_game(
    config_service: tauri::State<'_, Arc<StdMutex<ConfigService>>>,
    install_path: String,
    channel: String,
    dx11: Option<bool>,
) -> Result<LauncherResult, String> {
    let dx11 = dx11.unwrap_or_else(|| {
        config_service
            .lock()
            .map(|config| config.get::<bool>(DX11_CONFIG_KEY).unwrap_or(false))
            .unwrap_or(false)
    });
    launch_game(install_path, channel, dx11).await
}

/// `launcher_start_game` 的实际实现；静默模式没有 Tauri State，直接调用本函数。
pub(crate) async fn launch_game(
    install_path: String,
    channel: String,
    dx11: bool,
) -> Result<LauncherResult, String> {
    let ch = parse_channel(&channel)?;
    let exe_name = ch.executable_name();
    let exe_path = std::path::Path::new(&install_path).join(exe_name);
    let game_arguments: Vec<String> = if dx11 {
        vec![DX11_GAME_ARG.to_string()]
    } else {
        Vec::new()
    };

    // 安装/校验/切服正在写这个目录时不要启动游戏：游戏进程会锁住 exe/DLL，
    // 与写任务争用同一批文件。操作锁由写任务持有，drop 即释放。
    if crate::utils::dir_lock::is_locked(std::path::Path::new(&install_path)) {
        return Ok(LauncherResult {
            success: false,
            message: launch_message(
                LaunchToken::Unknown,
                "a launcher operation is writing this installation; wait for it to finish before starting the game",
            ),
            version: None,
            warning: None,
        });
    }

    if !exe_path.exists() {
        return Ok(LauncherResult {
            success: false,
            message: launch_message(
                LaunchToken::NotFound,
                format!("{exe_name} not found in {install_path}"),
            ),
            version: None,
            warning: None,
        });
    }

    // 明日方舟不做父进程校验：实测 `Arknights.exe`（只导入 `ArknightsBase.dll` 一个模块）、
    // `ArknightsBase.dll`、`GameAssembly.dll` 里都不存在 `Games.exe` / `WinVerifyTrust`
    // 相关字符串，直接启动即可。终末地会校验自己的直接父进程必须是签名有效的官方启动器，
    // 所以只有终末地需要走「官方父进程伪造」那条路。
    //
    // 注意两个游戏的 exe manifest 都是 `requireAdministrator`（实测 RT_MANIFEST），
    // 所以 `direct_launch` 的 ShellExecute 仍会弹 UAC —— 与「找不到官方启动器时终末地的
    // 回退路径」完全一致。
    // 分支里用到的 `direct_launch` / `launched_by_steam` / `process_is_elevated` 都是 Windows 专属，
    // 非 Windows 平台跳过这条快路径，落到下方通用 spawn 逻辑。
    #[cfg(target_os = "windows")]
    if ch.is_arknights() {
        let _ = crate::utils::process::terminate_processes(exe_name);
        tracing::info!("[launcher] {exe_name} launched directly (no parent-process check)");
        return direct_launch(&exe_path, &game_arguments).map(|mut result| {
            // 与终末地分支同一套判断：游戏经 UAC 以管理员运行、Steam 未提权时 overlay 注入不进去
            if result.success
                && launched_by_steam()
                && !crate::utils::official_launcher::process_is_elevated()
            {
                result.warning = Some(
                    LaunchError::new(
                        LaunchToken::OverlayUnavailable,
                        "the game runs elevated while Steam does not; run Steam as administrator for the overlay",
                    )
                    .message(),
                );
            }
            result
        });
    }

    // Kill existing game processes first（原生快照，含子进程树；无残留时立刻返回）
    let _ = crate::utils::process::terminate_processes(exe_name);

    #[cfg(target_os = "windows")]
    {
        use std::sync::atomic::Ordering;

        if LAUNCH_IN_FLIGHT.swap(true, Ordering::SeqCst) {
            return Ok(LauncherResult {
                success: false,
                message: launch_message(LaunchToken::Unknown, "a launch is already in progress"),
                version: None,
                warning: None,
            });
        }

        let game = exe_path.clone();
        let launch_arguments = game_arguments.clone();
        // 状态文件用于区分「helper 在启动阶段就失败了」与「游戏创建成功但很快退出」。
        let status_file = crate::utils::paths::app_data_dir()
            .ok()
            .map(|dir| dir.join("launcher_helper_status"));
        // 查找、WinVerifyTrust 与进程创建都是阻塞调用，不占用 tokio 工作线程。
        let attempt = tokio::task::spawn_blocking(move || {
            crate::utils::official_launcher::launch_via_official_parent(
                &game,
                None,
                &launch_arguments,
                status_file.as_deref(),
            )
        })
        .await;
        LAUNCH_IN_FLIGHT.store(false, Ordering::SeqCst);

        match attempt {
            Err(join_error) => Ok(LauncherResult {
                success: false,
                message: launch_message(
                    LaunchToken::Unknown,
                    format!("launch task failed: {join_error}"),
                ),
                version: None,
                warning: None,
            }),
            // 没有签名有效的官方启动器：回退到直接启动，并让界面说明为什么可能失败。
            Ok(Err(error)) if error.token == LaunchToken::NoLauncher => {
                tracing::warn!(
                    "[launcher] {} â€” falling back to a direct launch",
                    error.message()
                );
                direct_launch(&exe_path, &game_arguments).map(|mut result| {
                    // 用 `fallback` token 而不是原错误：前端据此显示「已直接启动」的提示，
                    // 而不是把它当成启动失败。
                    result.warning = Some(
                        LaunchError::new(LaunchToken::Fallback, error.detail.clone()).message(),
                    );
                    result
                })
            }
            Ok(Err(error)) => {
                tracing::error!("[launcher] {}", error.message());
                Ok(LauncherResult {
                    success: false,
                    message: error.message(),
                    version: None,
                    warning: None,
                })
            }
            Ok(Ok(elevated)) => {
                match elevated.helper_pid {
                    Some(pid) => tracing::info!(
                        "[launcher] game created through the official launcher parent (helper pid {pid})"
                    ),
                    None => tracing::info!(
                        "[launcher] game created through the official launcher parent (in-process)"
                    ),
                }
                // Steam 只能把 overlay 注入到与自己同权限级别的进程。游戏 manifest 要求
                // 管理员；本进程未提权时只能经 runas helper 创建游戏，overlay 无法越过
                // 这条完整性级别边界。提权后（Steam 以管理员运行）游戏由本进程直接创建，
                // 注入链得以保留。
                let warning = (launched_by_steam()
                    && !crate::utils::official_launcher::process_is_elevated())
                .then(|| {
                    LaunchError::new(
                        LaunchToken::OverlayUnavailable,
                        "the game runs elevated while Steam does not; run Steam as administrator for the overlay",
                    )
                    .message()
                });
                Ok(LauncherResult {
                    success: true,
                    message: format!("{exe_name} launched"),
                    version: None,
                    warning,
                })
            }
        }
    }

    #[cfg(not(target_os = "windows"))]
    {
        let mut command = std::process::Command::new(&exe_path);
        command.current_dir(&install_path).args(&game_arguments);
        match command.spawn() {
            Ok(_) => Ok(LauncherResult {
                success: true,
                message: format!("{} launched", exe_name),
                version: None,
                warning: None,
            }),
            Err(e) => Ok(LauncherResult {
                success: false,
                message: launch_message(
                    LaunchToken::Unknown,
                    format!("failed to launch {exe_name}: {e}"),
                ),
                version: None,
                warning: None,
            }),
        }
    }
}

/// 浏览文件夹
/// 浏览文件夹（桌面：rfd 原生对话框；移动端 rfd 无法编译，返回明确错误）。
#[cfg(desktop)]
#[tauri::command]
pub fn launcher_browse_folder() -> Result<Option<String>, String> {
    let dialog = rfd::FileDialog::new().set_title("Select Game Directory");

    Ok(dialog
        .pick_folder()
        .map(|p| p.to_string_lossy().to_string()))
}

/// 移动端 stub：无原生文件夹选择对话框。
#[cfg(not(desktop))]
#[tauri::command]
pub fn launcher_browse_folder() -> Result<Option<String>, String> {
    Err("Folder selection is not available on this platform".to_string())
}

/// 磁盘空间信息
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct DiskSpace {
    pub total: u64,
    pub free: u64,
}

/// 获取指定路径所在磁盘的总空间和可用空间（字节）
#[tauri::command]
pub async fn launcher_get_disk_space(path: String) -> Result<DiskSpace, String> {
    let p = std::path::Path::new(&path);
    let root = if let Some(root) = p.ancestors().find(|a| a.exists()) {
        root.to_path_buf()
    } else {
        p.to_path_buf()
    };

    #[cfg(target_os = "windows")]
    {
        use std::process::Command;
        let root_str = root.to_str().unwrap_or("C:\\");
        let mut command = Command::new("powershell");
        command.creation_flags(windows_sys::Win32::System::Threading::CREATE_NO_WINDOW);
        let output = command
            .args([
                "-NoProfile",
                "-Command",
                &format!(
                    "$d = Get-PSDrive -Name (Get-Item '{}').PSDrive.Name; \"$($d.Used)|$($d.Free)\"",
                    root_str
                ),
            ])
            .output()
            .map_err(|e| format!("Failed to get disk space: {}", e))?;

        if output.status.success() {
            let s = String::from_utf8_lossy(&output.stdout).trim().to_string();
            let parts: Vec<&str> = s.split('|').collect();
            if parts.len() == 2 {
                let used = parts[0]
                    .parse::<u64>()
                    .map_err(|_| format!("Invalid used value: {}", parts[0]))?;
                let free = parts[1]
                    .parse::<u64>()
                    .map_err(|_| format!("Invalid free value: {}", parts[1]))?;
                Ok(DiskSpace {
                    total: used + free,
                    free,
                })
            } else {
                Err(format!("Unexpected output format: {}", s))
            }
        } else {
            Err(String::from_utf8_lossy(&output.stderr).to_string())
        }
    }

    #[cfg(not(target_os = "windows"))]
    {
        Ok(DiskSpace {
            total: u64::MAX,
            free: u64::MAX,
        })
    }
}

/// 扫描安装目录，检查已有文件的完整性
#[tauri::command]
pub async fn launcher_scan_install_dir(
    service: tauri::State<'_, Arc<GameLauncherService>>,
    channel: String,
    install_path: String,
) -> Result<FileScanResult, String> {
    let ch = parse_channel(&channel)?;
    let svc = service.inner();
    svc.scan_install_dir(&ch, &install_path).await
}

/// 解密 `config.ini` 并取出 `appcode` 与 `channel` 两个字段。
///
/// `config.ini` 是官方客户端自己写入的渠道档案（固定 AES-256-CBC 加密，与 `game_files`
/// 同一套密钥），比靠特征 DLL 猜渠道更权威：终末地官服与 B 服、明日方舟官服与 B 服都是
/// 同一个游戏 exe，只有 `config.ini` 里的 `channel` 能区分。
fn read_config_profile(install_dir: &std::path::Path) -> Option<(String, String)> {
    let config_path = install_dir.join("config.ini");
    let text =
        crate::utils::hg_crypto::decrypt_file_to_string(&config_path.to_string_lossy()).ok()?;

    let value_of = |key: &str| -> Option<String> {
        text.lines().find_map(|line| {
            let line = line.trim();
            let rest = line.strip_prefix(key)?;
            let rest = rest.trim_start();
            let rest = rest.strip_prefix('=')?.trim();
            let value = rest.trim_matches('"').trim();
            (!value.is_empty()).then(|| value.to_string())
        })
    };

    Some((value_of("appcode")?, value_of("channel")?))
}

/// 根据目录下的文件特征与 `config.ini` 档案自动识别游戏渠道
#[tauri::command]
pub async fn launcher_detect_channel(install_path: String) -> Result<Option<String>, String> {
    let path = std::path::Path::new(&install_path);

    // 检查基本游戏文件是否存在
    let has_endfield = path.join("Endfield.exe").exists() && path.join("Endfield_Data").is_dir();
    let has_arknights = path.join("Arknights.exe").exists() && path.join("Arknights_Data").is_dir();
    let has_config = path.join("config.ini").exists();

    if (!has_endfield && !has_arknights) || !has_config {
        // 游戏未安装或目录无效
        return Ok(None);
    }

    let profile = read_config_profile(path);

    // 明日方舟：appcode `GzD1CpaWgmSq1wew`，渠道靠 channel=1（官服）/ channel=2（B 服）区分
    if has_arknights {
        let channel = profile.as_ref().map(|(_, channel)| channel.as_str());
        return Ok(Some(
            match channel {
                Some("2") => "arknights_bilibili",
                _ => "arknights",
            }
            .to_string(),
        ));
    }

    // 终末地：先按渠道特征库判定（原有逻辑），识别不出时回退到 config.ini 的 channel
    let has_hgsdk = path.join("hgsdk.dll").exists();
    let has_pc_sdk = path.join("PCGameSDK.dll").exists();
    let has_gfsdk = path.join("gfsdk.dll").exists();
    let has_gl_foundation = path.join("glfoundation.dll").exists();
    let has_gl_extra = path.join("glextra.dll").exists();
    let has_play_pc_sdk = path.join("play_pc_sdk.dll").exists();
    let has_manifest_xml = path.join("manifest.xml").exists();

    // 渠道识别逻辑：
    // Google Play: glextra.dll + play_pc_sdk.dll + manifest.xml
    // Global: gfsdk.dll + glfoundation.dll (无 PCGameSDK)
    // B服: PCGameSDK.dll
    // 官服: hgsdk.dll (无 PCGameSDK)

    if has_gl_extra && has_play_pc_sdk && has_manifest_xml {
        return Ok(Some("google_play".to_string()));
    }

    if has_gfsdk && has_gl_foundation {
        return Ok(Some("global".to_string()));
    }

    if has_pc_sdk {
        return Ok(Some("bilibili".to_string()));
    }

    if has_hgsdk {
        return Ok(Some("official".to_string()));
    }

    // 特征库认不出来时，用 config.ini 里的 channel 兜底（国服两渠道都能认）
    if let Some((app_code, channel)) = profile {
        let endfield_app_code = crate::models::game::GameChannel::Official.app_code();
        if app_code == endfield_app_code {
            return Ok(Some(
                if channel == "2" {
                    "bilibili"
                } else {
                    "official"
                }
                .to_string(),
            ));
        }
    }

    // 无法识别渠道
    Ok(None)
}

/// 检查可执行文件是否存在
#[tauri::command]
pub fn launcher_check_executable(install_path: String, channel: String) -> Result<bool, String> {
    let ch = parse_channel(&channel)?;
    let exe_name = ch.executable_name();
    let exe_path = std::path::Path::new(&install_path).join(exe_name);
    Ok(exe_path.exists())
}

#[tauri::command]
pub async fn launcher_check_game_running(
    channel: String,
    install_path: Option<String>,
) -> Result<bool, String> {
    let ch = parse_channel(&channel)?;
    let process_name = ch.process_name();

    // 没给安装目录时维持旧行为：只按进程名判断。
    let Some(install_path) = install_path.filter(|path| !path.trim().is_empty()) else {
        return Ok(crate::utils::process::is_process_running(process_name).await);
    };

    // 同一款游戏的进程名在所有目录里都一样。先按名字确认「有实例在跑」，
    // 再取那个实例的真实 exe 路径，只有落在所选目录里才算「本目录的游戏在运行」。
    // 取不到路径（权限受限等）时保守地回退到旧行为，避免误判成「没在运行」
    // 而在更新时撞上文件占用。
    if !crate::utils::process::is_process_running(process_name).await {
        return Ok(false);
    }

    match crate::utils::process::running_exe_path(process_name).await {
        Some(exe_path) => Ok(same_install_root(&exe_path, &install_path)),
        None => Ok(true),
    }
}

/// 判断正在运行的 exe 是否属于所选安装目录。
///
/// 比较的是**规范化后的祖先目录**（exe 可能在 `<install>\bin\` 之类的子目录里），
/// 并且大小写不敏感——Windows 路径本身不区分大小写。
fn same_install_root(exe_path: &std::path::Path, install_path: &str) -> bool {
    let Some(exe_dir) = exe_path.parent() else {
        return false;
    };
    let install_dir = std::path::Path::new(install_path);

    let normalize = |path: &std::path::Path| -> String {
        let canonical = path.canonicalize().unwrap_or_else(|_| path.to_path_buf());
        let text = canonical.to_string_lossy().replace('/', "\\");
        text.trim_end_matches('\\').to_lowercase()
    };

    let install_norm = normalize(install_dir);
    if install_norm.is_empty() {
        return false;
    }

    // exe 自身或它的任一祖先等于安装目录，即视为同一份安装
    let mut cursor = Some(exe_dir);
    while let Some(dir) = cursor {
        if normalize(dir) == install_norm {
            return true;
        }
        cursor = dir.parent();
    }
    false
}

/// 获取某个游戏的累计运行时长快照（仅统计本软件运行期间）。
///
/// `game` 取 `endfield` / `arknights`（缺省或非法一律按终末地处理）。两个游戏
/// **各计各的**：各自的进程探测、各自的会话、各自的总时长键，所以必须带上游戏名，
/// 不能像旧实现那样返回一个「本机游戏时长合计」。
#[tauri::command]
pub fn launcher_get_game_playtime(game: Option<String>) -> GamePlaytime {
    let game = game
        .as_deref()
        .and_then(crate::utils::game_playtime::PlaytimeGame::parse)
        .unwrap_or(crate::utils::game_playtime::PlaytimeGame::Endfield);
    crate::utils::game_playtime::snapshot(game)
}

/// 结束游戏进程。
///
/// 游戏由**提权** helper 创建（见 `utils/official_launcher.rs`），所以未提权的本进程执行
/// `TerminateProcess` 只会拿到 `ERROR_ACCESS_DENIED` —— 这正是「停止」点了没反应
/// 的原因。这里先就地试一次（本进程已提权时不必弹 UAC），仍有残留则经 UAC 以管理员权限
/// 重试同一个动作，并把最终存活状态回给界面。
///
/// 返回 `true` = 进程已结束；返回 `false` 且无错误 = 本来就没有同名进程。
#[tauri::command]
pub async fn launcher_kill_game(channel: String) -> Result<bool, String> {
    let ch = parse_channel(&channel)?;
    let process_name = ch.process_name();

    #[cfg(target_os = "windows")]
    {
        let name = process_name.to_string();
        // 进程快照 / TerminateProcess 与 UAC 等待都是阻塞调用，不占用 tokio 工作线程。
        let outcome = tokio::task::spawn_blocking(move || {
            // 单次快照预检：本来就没有残留时直接返回，连终止调用都不必发起。
            if !crate::utils::process::exists_once(&name) {
                return Ok(false);
            }
            crate::utils::official_launcher::kill_game_process(&name)
        })
        .await
        .map_err(|error| format!("kill task failed: {error}"))?;

        return match outcome {
            Ok(terminated) => {
                tracing::info!("[launcher] {process_name} terminated={terminated}");
                Ok(terminated)
            }
            Err(error) => {
                tracing::error!("[launcher] {}", error.message());
                Err(error.message())
            }
        };
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = process_name;
        Ok(false)
    }
}

/// 切换游戏渠道
#[tauri::command]
pub async fn launcher_switch_channel(
    service: tauri::State<'_, Arc<GameLauncherService>>,
    from_channel: String,
    to_channel: String,
    install_path: String,
    app: tauri::AppHandle,
) -> Result<String, String> {
    tracing::info!(
        "[cmd] launcher_switch_channel: {} -> {}, path={}",
        from_channel,
        to_channel,
        install_path
    );
    let from = parse_channel(&from_channel)?;
    let to = parse_channel(&to_channel)?;
    let svc = service.inner();
    let _write = acquire_write_gate(svc).await?;
    // 切服会覆盖游戏文件：占用检测（报出占用进程）+ 目录锁到切换结束。
    // Phase 0 的进程预检仍在服务里保留——双保险，且它挡的是「游戏在跑」这一
    // 最常见场景，这里挡的是杀软/索引服务等其它占用者。
    let _dir_lock = check_and_lock_install_dir(install_path.clone(), to.clone()).await?;
    svc.switch_channel(&from, &to, &install_path, app).await
}

fn parse_channel(s: &str) -> Result<GameChannel, String> {
    match s.to_lowercase().as_str() {
        "official" | "cn" => Ok(GameChannel::Official),
        "bilibili" | "b服" | "bili" => Ok(GameChannel::Bilibili),
        "global" | "国际服" => Ok(GameChannel::Global),
        "google_play" | "play" | "gp" => Ok(GameChannel::GooglePlay),
        // 明日方舟（官服）与明日方舟 B 服
        "arknights" | "ak" | "明日方舟" | "舟" => Ok(GameChannel::Arknights),
        "arknights_bilibili" | "ak_bili" | "ak_b" | "明日方舟b服" => {
            Ok(GameChannel::ArknightsBilibili)
        }
        _ => Err(format!(
            "Unknown channel: '{}'. Use: official, bilibili, global, google_play, arknights, arknights_bilibili",
            s
        )),
    }
}

/// 渠道对应的游戏进程名；渠道串不认识时返回 `None`。
///
/// `lib.rs` 的驻守实例（`--silent --launch-game`）要在启动后等待游戏结束，
/// 需要知道该等 `Endfield.exe` 还是 `Arknights.exe`。
pub(crate) fn channel_process_name(channel: &str) -> Option<String> {
    parse_channel(channel)
        .ok()
        .map(|ch| ch.process_name().to_string())
}

#[cfg(test)]
mod throttle_tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    fn prog(stage: &str, downloaded: u64, total: u64) -> DownloadProgress {
        DownloadProgress {
            downloaded,
            total,
            stage: stage.to_string(),
            current_file: None,
            file_index: 0,
            file_count: 0,
            verified_bytes: 0,
        }
    }

    /// 复现线上那次「一分钟 283,418 条」的突发：热循环每 1 MiB 回调一次。
    #[test]
    fn throttles_hot_loop_burst() {
        let sent = Arc::new(AtomicUsize::new(0));
        let counter = sent.clone();
        let emit = throttled_progress(move |_p: DownloadProgress| {
            counter.fetch_add(1, Ordering::Relaxed);
        });
        // 20 万次回调，同一阶段内连续推进：必须被压到极少量
        for i in 0..200_000u64 {
            emit(prog("applying", i, 200_000));
        }
        let n = sent.load(Ordering::Relaxed);
        assert!(n < 200, "expected heavy throttling, got {n} emits for 200k callbacks");
    }

    /// 阶段变化与终态永不被合并，界面不会卡在中间态。
    #[test]
    fn never_drops_stage_changes_or_terminal() {
        let stages: Arc<StdMutex<Vec<String>>> = Arc::new(StdMutex::new(Vec::new()));
        let sink = stages.clone();
        let emit = throttled_progress(move |p: DownloadProgress| {
            sink.lock().unwrap().push(p.stage);
        });
        emit(prog("checking", 0, 0));
        emit(prog("comparing", 0, 0));
        emit(prog("downloading", 1, 10));
        emit(prog("applying", 1, 10));
        emit(prog("completed", 0, 0));
        let got = stages.lock().unwrap().clone();
        assert_eq!(
            got,
            vec!["checking", "comparing", "downloading", "applying", "completed"]
        );
    }

    /// error 终态即使紧跟在同阶段事件后也要立刻发出。
    #[test]
    fn always_emits_error_terminal() {
        let stages: Arc<StdMutex<Vec<String>>> = Arc::new(StdMutex::new(Vec::new()));
        let sink = stages.clone();
        let emit = throttled_progress(move |p: DownloadProgress| {
            sink.lock().unwrap().push(p.stage);
        });
        emit(prog("applying", 5, 10));
        emit(prog("error", 0, 0));
        let got = stages.lock().unwrap().clone();
        assert_eq!(got, vec!["applying", "error"]);
    }

    /// 阶段完成（downloaded >= total）必须放行，进度条要能收到 100%。
    #[test]
    fn emits_stage_completion() {
        let dl: Arc<StdMutex<Vec<u64>>> = Arc::new(StdMutex::new(Vec::new()));
        let sink = dl.clone();
        let emit = throttled_progress(move |p: DownloadProgress| {
            sink.lock().unwrap().push(p.downloaded);
        });
        emit(prog("applying", 1, 10));
        emit(prog("applying", 10, 10));
        let got = dl.lock().unwrap().clone();
        assert!(got.contains(&10), "stage completion must be emitted, got {got:?}");
    }
}
