use std::fs;
use std::io::Write;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use tauri::Emitter;
#[cfg(target_os = "android")]
use tauri::Manager;
// updater æ’ä»¶åªåœ¨æ¡Œé¢ç›®æ ‡ç¼–è¯‘ï¼ˆè§ Cargo.tomlï¼‰ï¼›ç§»åŠ¨ç«¯ç›¸å…³å‘½ä»¤è¿”å›žæ˜Žç¡®é”™è¯¯ã€‚
#[cfg(desktop)]
use tauri_plugin_updater::{Updater, UpdaterExt};

use crate::utils::capture;

static DOWNLOAD_CANCELLED: AtomicBool = AtomicBool::new(false);

/// 应用更新包固定按 **8 片并行**下载，不提供配置项。
///
/// 单连接往往跑不满带宽（更新包动辄几十到上百 MB），切成字节区间并行拉取能把
/// 空闲带宽吃满。这里刻意常量化为 8：调用方、设置页、配置键都不暴露它，
/// 避免「某台机器上一组数字」的调参负担。服务端不支持 `Range` 时引擎会自动
/// 退回顺序单连接（见 `utils::slice_download`）。
const UPDATE_SLICE_COUNT: usize = 8;

/// 供分片引擎查询「本次更新下载是否已被取消」。
fn update_download_cancelled() -> bool {
    DOWNLOAD_CANCELLED.load(Ordering::SeqCst)
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateEndpointInfo {
    version: String,
    date: Option<String>,
    body: Option<String>,
}

/// åº”ç”¨è‡ªæ›´æ–°ï¼ˆä»…æ¡Œé¢ï¼‰ï¼šç§»åŠ¨ç«¯åˆ†å‘æ¸ é“ä¸èµ° updater æ’ä»¶ã€‚
#[cfg(desktop)]
fn updater_for_endpoint(app: &tauri::AppHandle, endpoint: &str) -> Result<Updater, String> {
    const MIRROR_STABLE: &str = "https://updates.msk-network.cn/stable/latest.json";
    const MIRROR_PREVIEW: &str = "https://updates.msk-network.cn/preview/latest.json";
    const GITHUB_LATEST: &str =
        "https://github.com/mon3tr-dev/endprotocol/releases/latest/download/latest.json";
    const GITHUB_RELEASE_PREFIX: &str =
        "https://github.com/mon3tr-dev/endprotocol/releases/download/";

    let is_github_release = endpoint
        .strip_prefix(GITHUB_RELEASE_PREFIX)
        .and_then(|release| release.strip_suffix("/latest.json"))
        .and_then(|tag| tag.strip_prefix('v'))
        .is_some_and(|version| {
            version.starts_with(|c: char| c.is_ascii_digit())
                && version
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '+'))
        });

    if endpoint != MIRROR_STABLE
        && endpoint != MIRROR_PREVIEW
        && endpoint != GITHUB_LATEST
        && !is_github_release
    {
        return Err("Unsupported updater endpoint".to_string());
    }

    let endpoint = endpoint
        .parse()
        .map_err(|error| format!("Invalid updater endpoint: {error}"))?;
    app.updater_builder()
        .endpoints(vec![endpoint])
        .map_err(|error| format!("Invalid updater endpoint: {error}"))?
        .build()
        .map_err(|error| error.to_string())
}

/// æ£€æŸ¥æŒ‡å®šæ›´æ–°æºæ˜¯å¦æœ‰æ–°ç‰ˆæœ¬ï¼ˆä»…æ¡Œé¢ï¼‰ã€‚
#[cfg(desktop)]
#[tauri::command]
pub async fn check_update_endpoint(
    app: tauri::AppHandle,
    endpoint: String,
) -> Result<Option<UpdateEndpointInfo>, String> {
    let updater = updater_for_endpoint(&app, &endpoint)?;
    let update = updater.check().await.map_err(|error| error.to_string())?;

    Ok(update.map(|update| UpdateEndpointInfo {
        version: update.version.to_string(),
        // `OffsetDateTime::to_string()` äº§å‡º "2026-11-01 10:09:39.585 +00:00:00"ï¼ˆç©ºæ ¼åˆ†éš”ã€
        // å…¨é‡åç§»ï¼‰ï¼ŒJS çš„ `new Date()` è§£æžä¸äº†ï¼Œå‰ç«¯ä¼šæ˜¾ç¤º Invalid Dateã€‚
        // åºåˆ—åŒ–ä¸º RFC 3339ï¼ˆ"...T...Z"ï¼‰ï¼Œä¸Ž latest.json çš„ pub_date æ ¼å¼ä¸€è‡´ã€‚
        date: update.date.map(|date| {
            date.format(&time::format_description::well_known::Rfc3339)
                .unwrap_or_else(|_| date.to_string())
        }),
        body: update.body,
    }))
}

/// ä¸‹è½½å¹¶å®‰è£…æŒ‡å®šæ›´æ–°æºçš„æ›´æ–°åŒ…ï¼ˆä»…æ¡Œé¢ï¼‰ã€‚
#[cfg(desktop)]
#[tauri::command]
pub async fn install_update_endpoint(
    app: tauri::AppHandle,
    endpoint: String,
) -> Result<(), String> {
    // Reset cancellation flag at start so a previously cancelled download
    // does not block a new one.
    DOWNLOAD_CANCELLED.store(false, Ordering::SeqCst);

    let updater = updater_for_endpoint(&app, &endpoint)?;
    let update = updater
        .check()
        .await
        .map_err(|error| error.to_string())?
        .ok_or_else(|| "No compatible update is available".to_string())?;

    // Stream the update package to a temp file so we can honour user
    // cancellation mid-download. The file is removed on cancel or failure.
    let download_url = update.download_url.clone();
    let version = update.version.clone();
    let temp_path = std::env::temp_dir().join(format!("endprotocol-update-{version}"));

    let client = crate::utils::http_client::default_client();

    // ---- 8 片并行下载 ----------------------------------------------------
    // 分片任务把真实新增字节累加进这个共享计数器；UI 进度由一个轮询任务统一
    // emit（250ms 一次），避免 8 个分片各自高频 emit 造成事件风暴。
    let downloaded_counter = Arc::new(AtomicU64::new(0));
    let total_counter = Arc::new(AtomicU64::new(0));

    let progress_handle = {
        let app = app.clone();
        let counter = downloaded_counter.clone();
        let totals = total_counter.clone();
        tokio::spawn(async move {
            loop {
                let _ = app.emit(
                    "download-progress",
                    serde_json::json!({
                        "downloaded": counter.load(Ordering::Relaxed),
                        "total": totals.load(Ordering::Relaxed),
                    }),
                );
                tokio::time::sleep(std::time::Duration::from_millis(250)).await;
            }
        })
    };

    let url_str = download_url.to_string();
    let temp_str = temp_path.to_string_lossy().into_owned();

    let slice_result = crate::utils::slice_download::download_sliced_with(
        &client,
        &url_str,
        &temp_str,
        0, // 长度交给引擎探测（`Content-Range`）
        downloaded_counter.clone(),
        &DOWNLOAD_CANCELLED,
        update_download_cancelled,
        crate::utils::slice_download::SliceOptions {
            slices_per_file: UPDATE_SLICE_COUNT,
            // 更新包是一次性的临时文件，续传没有意义（且新版本号会换文件名）。
            resume: false,
            // 下调到 1 MiB：单包通常几十 MB，按默认 4 MiB 起步凑不满 8 片。
            min_slice_bytes: 1024 * 1024,
        },
    )
    .await;

    // 停掉轮询任务，并补发一次终值
    progress_handle.abort();

    let sliced_ok = match &slice_result {
        Ok(Some(outcome)) => {
            total_counter.store(outcome.total, Ordering::SeqCst);
            downloaded_counter.store(outcome.written, Ordering::SeqCst);
            let _ = app.emit(
                "download-progress",
                serde_json::json!({
                    "downloaded": outcome.written,
                    "total": outcome.total,
                }),
            );
            true
        }
        // Ok(None) = 不具备分片条件（不支持 Range / 太小），退回顺序下载。
        Ok(None) => false,
        Err(error) => {
            // 取消要如实上报；其它错误退回顺序下载再试一次。
            if error.contains("cancelled") {
                let _ = fs::remove_file(&temp_path);
                return Err(error.clone());
            }
            crate::log_warn!(
                "[updater] sliced download failed ({}), falling back to sequential",
                error
            );
            false
        }
    };

    if !sliced_ok {
        // 分片失败可能留下部分分片文件，清掉再走顺序下载。
        for index in 0..crate::utils::slice_download::MAX_PART_INDEX {
            let part = format!(
                "{}{}{}",
                temp_str,
                crate::utils::slice_download::PART_SUFFIX,
                index
            );
            let _ = fs::remove_file(part);
        }
        downloaded_counter.store(0, Ordering::SeqCst);
        sequential_download_update(
            &app,
            &client,
            &url_str,
            &temp_path,
            downloaded_counter.clone(),
            total_counter.clone(),
        )
        .await?;
    }

    let bytes =
        fs::read(&temp_path).map_err(|e| format!("Failed to read downloaded update: {}", e))?;
    let _ = fs::remove_file(&temp_path);

    update.install(bytes).map_err(|error| error.to_string())
}

/// 顺序（单连接）下载更新包：分片不可用时的退路。
///
/// `progress` 传入 `(已下载, 总长)` 的共享计数器，与分片路径共用一条进度通道，
/// 因此前端无需区分本次走的是哪条路径。
async fn sequential_download_update(
    app: &tauri::AppHandle,
    client: &reqwest::Client,
    download_url: &str,
    temp_path: &std::path::Path,
    downloaded_counter: Arc<AtomicU64>,
    total_counter: Arc<AtomicU64>,
) -> Result<(), String> {
    use futures_util::StreamExt;

    let resp = capture::send_stream(client, client.get(download_url))
        .await
        .map_err(|e| format!("Failed to start download from '{}': {}", download_url, e))?;

    let total = resp.content_length().unwrap_or(0);
    total_counter.store(total, Ordering::SeqCst);

    let mut file = fs::File::create(temp_path).map_err(|e| {
        format!(
            "Failed to create temp file '{}': {}",
            temp_path.display(),
            e
        )
    })?;

    let mut stream = resp.bytes_stream();
    let mut downloaded: u64 = 0;
    let mut last_emit: u64 = 0;

    while let Some(chunk) = stream.next().await {
        // Honour cancellation requested via the `cancel_download` command.
        if DOWNLOAD_CANCELLED.load(Ordering::SeqCst) {
            drop(file);
            let _ = fs::remove_file(temp_path);
            return Err("Download cancelled".into());
        }

        let chunk = chunk.map_err(|e| format!("Download stream error: {}", e))?;
        file.write_all(&chunk)
            .map_err(|e| format!("Failed to write to file: {}", e))?;
        downloaded += chunk.len() as u64;

        // Emit progress every ~256KB
        if downloaded - last_emit >= 256 * 1024 || downloaded == total {
            downloaded_counter.store(downloaded, Ordering::SeqCst);
            let _ = app.emit(
                "download-progress",
                serde_json::json!({
                    "downloaded": downloaded,
                    "total": total,
                }),
            );
            last_emit = downloaded;
        }
    }

    file.flush()
        .map_err(|e| format!("Failed to flush file: {}", e))?;
    Ok(())
}

/// ç§»åŠ¨ç«¯ stubï¼šè‡ªæ›´æ–°ä¸å¯ç”¨ï¼Œè¿”å›žæ˜Žç¡®é”™è¯¯ï¼ˆå‰ç«¯åœ¨ç§»åŠ¨ç«¯ä¸ä¼šå±•ç¤ºæ›´æ–°å…¥å£ï¼‰ã€‚
#[cfg(not(desktop))]
#[tauri::command]
pub async fn check_update_endpoint(
    _app: tauri::AppHandle,
    _endpoint: String,
) -> Result<Option<UpdateEndpointInfo>, String> {
    Err("Application updates are not available on this platform".to_string())
}

/// ç§»åŠ¨ç«¯ stubï¼šè‡ªæ›´æ–°ä¸å¯ç”¨ï¼Œè¿”å›žæ˜Žç¡®é”™è¯¯ã€‚
#[cfg(not(desktop))]
#[tauri::command]
pub async fn install_update_endpoint(
    _app: tauri::AppHandle,
    _endpoint: String,
) -> Result<(), String> {
    Err("Application updates are not available on this platform".to_string())
}

/// Write binary data to a file at the specified path.
#[tauri::command]
pub fn write_file(path: String, data: Vec<u8>) -> Result<(), String> {
    let file_path = PathBuf::from(&path);
    if let Some(parent) = file_path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create directory '{}': {}", parent.display(), e))?;
    }
    fs::write(&file_path, data).map_err(|e| format!("Failed to write file '{}': {}", path, e))
}

/// Get the system temporary directory path
#[tauri::command]
pub fn get_temp_dir() -> Result<String, String> {
    Ok(std::env::temp_dir().to_string_lossy().into_owned())
}

/// Fetch a URL and return the response body as a string.
#[tauri::command]
pub async fn fetch_url(url: String) -> Result<String, String> {
    let client = crate::utils::http_client::default_client();
    let resp = capture::send(&client, client.get(&url))
        .await
        .map_err(|e| format!("Failed to fetch '{}': {}", url, e))?;

    resp.text()
        .await
        .map_err(|e| format!("Failed to read response from '{}': {}", url, e))
}

/// Signal cancellation for the current download. The next progress check in
/// the download loop will break out.
#[tauri::command]
pub fn cancel_download() {
    DOWNLOAD_CANCELLED.store(true, Ordering::SeqCst);
}

/// Reset the cancellation flag (call before starting a new download).
#[tauri::command]
pub fn reset_download_cancel() {
    DOWNLOAD_CANCELLED.store(false, Ordering::SeqCst);
}

/// Download a file from a URL to a local path, emitting progress events.
/// Supports cancellation via the cancel_download command.
/// Returns the total bytes written, or an error if cancelled or failed.
#[tauri::command]
pub async fn download_file(
    app: tauri::AppHandle,
    url: String,
    path: String,
) -> Result<u64, String> {
    // Reset cancellation flag at start
    DOWNLOAD_CANCELLED.store(false, Ordering::SeqCst);

    let client = crate::utils::http_client::default_client();
    let resp = capture::send_stream(&client, client.get(&url))
        .await
        .map_err(|e| format!("Failed to start download from '{}': {}", url, e))?;

    let total = resp.content_length().unwrap_or(0);

    let file_path = PathBuf::from(&path);
    if let Some(parent) = file_path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create directory '{}': {}", parent.display(), e))?;
    }

    let mut file = fs::File::create(&file_path)
        .map_err(|e| format!("Failed to create file '{}': {}", path, e))?;

    let mut stream = resp.bytes_stream();
    use futures_util::StreamExt;
    let mut downloaded: u64 = 0;
    let mut last_emit: u64 = 0;

    while let Some(chunk) = stream.next().await {
        // Check cancellation flag
        if DOWNLOAD_CANCELLED.load(Ordering::SeqCst) {
            // Clean up partial file
            drop(file);
            let _ = fs::remove_file(&file_path);
            return Err("Download cancelled".into());
        }

        let chunk = chunk.map_err(|e| format!("Download stream error: {}", e))?;
        file.write_all(&chunk)
            .map_err(|e| format!("Failed to write to file: {}", e))?;
        downloaded += chunk.len() as u64;

        // Emit progress every ~256KB
        if downloaded - last_emit >= 256 * 1024 || downloaded == total {
            let _ = app.emit(
                "download-progress",
                serde_json::json!({
                    "downloaded": downloaded,
                    "total": total,
                }),
            );
            last_emit = downloaded;
        }
    }

    file.flush()
        .map_err(|e| format!("Failed to flush file: {}", e))?;
    Ok(downloaded)
}

/// ABI of the running Android package, as the Android ABI name (`arm64-v8a`, …).
///
/// Android releases ship one APK per ABI, so the update check has to know which
/// split was installed. `std::env::consts::ARCH` is the triple the binary was
/// compiled for, which is exactly the ABI of the installed APK, and it needs no
/// JNI/`Build` bridge. Returns `None` off Android so the single command name can
/// stay registered on every platform.
#[tauri::command]
pub fn get_android_abi() -> Option<String> {
    #[cfg(target_os = "android")]
    {
        return Some(
            match std::env::consts::ARCH {
                "aarch64" => "arm64-v8a",
                "arm" => "armeabi-v7a",
                "x86" => "x86",
                "x86_64" => "x86_64",
                other => other,
            }
            .to_string(),
        );
    }
    #[cfg(not(target_os = "android"))]
    {
        None
    }
}

/// Whether `url` points at an APK this app is willing to hand to the installer.
///
/// Two origins are accepted: this repository's GitHub Release downloads, and the
/// mirror (`updates.msk-network.cn`) that fronts those same release assets. The
/// mirror was previously rejected here, which is why Android could not install
/// an update fetched from it.
#[cfg(target_os = "android")]
fn is_allowed_apk_url(url: &reqwest::Url) -> bool {
    if url.scheme() != "https" {
        return false;
    }
    let path = url.path();
    if !path.to_ascii_lowercase().ends_with(".apk") {
        return false;
    }

    match url.host_str() {
        Some("github.com") => path.starts_with("/mon3tr-dev/endprotocol/releases/download/"),
        Some("updates.msk-network.cn") => {
            path.starts_with("/stable/") || path.starts_with("/preview/")
        }
        _ => false,
    }
}

/// Download a GitHub Release (or mirror) APK into app-private cache for Android's package installer.
#[cfg(target_os = "android")]
#[tauri::command]
pub async fn download_android_apk(app: tauri::AppHandle, url: String) -> Result<String, String> {
    let parsed_url =
        reqwest::Url::parse(&url).map_err(|error| format!("Invalid APK download URL: {error}"))?;
    if !is_allowed_apk_url(&parsed_url) {
        return Err("Unsupported APK download URL".to_string());
    }

    let update_dir = app
        .path()
        .app_cache_dir()
        .map_err(|error| format!("Failed to resolve app cache directory: {error}"))?
        .join("updates");
    fs::create_dir_all(&update_dir)
        .map_err(|error| format!("Failed to create APK cache directory: {error}"))?;

    let partial_path = update_dir.join("endprotocol-update.apk.part");
    let apk_path = update_dir.join("endprotocol-update.apk");
    let _ = fs::remove_file(&partial_path);

    let client = crate::utils::http_client::default_client();
    let response = capture::send_stream(&client, client.get(&url))
        .await
        .map_err(|error| format!("Failed to start APK download: {error}"))?;
    if !response.status().is_success() {
        return Err(format!(
            "APK download failed with HTTP {}",
            response.status()
        ));
    }

    let total = response.content_length().unwrap_or(0);
    let download_result: Result<u64, String> = async {
        let mut file = fs::File::create(&partial_path)
            .map_err(|error| format!("Failed to create APK file: {error}"))?;
        let mut stream = response.bytes_stream();
        use futures_util::StreamExt;
        let mut downloaded = 0u64;
        let mut last_emit = 0u64;

        while let Some(chunk) = stream.next().await {
            if DOWNLOAD_CANCELLED.load(Ordering::SeqCst) {
                return Err("Download cancelled".to_string());
            }

            let chunk = chunk.map_err(|error| format!("APK download stream error: {error}"))?;
            file.write_all(&chunk)
                .map_err(|error| format!("Failed to write APK: {error}"))?;
            downloaded += chunk.len() as u64;

            if downloaded - last_emit >= 256 * 1024 {
                let _ = app.emit(
                    "download-progress",
                    serde_json::json!({ "downloaded": downloaded, "total": total }),
                );
                last_emit = downloaded;
            }
        }

        if DOWNLOAD_CANCELLED.load(Ordering::SeqCst) {
            return Err("Download cancelled".to_string());
        }
        if downloaded == 0 {
            return Err("The downloaded APK is empty".to_string());
        }

        file.flush()
            .map_err(|error| format!("Failed to flush APK file: {error}"))?;
        drop(file);
        let _ = app.emit(
            "download-progress",
            serde_json::json!({ "downloaded": downloaded, "total": total }),
        );
        Ok(downloaded)
    }
    .await;

    if let Err(error) = download_result {
        let _ = fs::remove_file(&partial_path);
        return Err(error);
    }

    let _ = fs::remove_file(&apk_path);
    if let Err(error) = fs::rename(&partial_path, &apk_path) {
        let _ = fs::remove_file(&partial_path);
        return Err(format!("Failed to finalize APK download: {error}"));
    }

    Ok(apk_path.to_string_lossy().into_owned())
}

#[cfg(not(target_os = "android"))]
#[tauri::command]
pub async fn download_android_apk(_app: tauri::AppHandle, _url: String) -> Result<String, String> {
    Err("APK updates are only available on Android".to_string())
}

/// Spawn an installer file silently (NSIS /S flag) and exit the app.
/// The installer will replace files and restart the app.
#[cfg(windows)]
#[tauri::command]
pub async fn run_installer(app: tauri::AppHandle, path: String) -> Result<(), String> {
    use std::os::windows::process::CommandExt;

    const CREATE_NO_WINDOW: u32 = 0x08000000;

    std::process::Command::new(&path)
        .args(["/S"])
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
        .map_err(|e| format!("Failed to run installer '{}': {}", path, e))?;

    // Give the installer a moment to start, then exit the app so it can replace files.
    // The installer will restart the app after installation.
    std::thread::sleep(std::time::Duration::from_secs(2));
    app.exit(0);
    Ok(())
}

#[cfg(not(windows))]
#[tauri::command]
pub async fn run_installer(app: tauri::AppHandle, path: String) -> Result<(), String> {
    let _ = (app, path);
    Err("Running downloaded installers is only supported on Windows".to_string())
}
