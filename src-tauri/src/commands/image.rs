use crate::services::avatar_cache_service::{all_sub_dir_names, resolve_url_subdir};
use crate::services::config_service::ConfigService;
use crate::utils::{capture, paths};
use crate::{log_info, log_warn};
use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine as _;
use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::ipc::Response;
use tauri::State;

/// Feed 图片下载文件夹的配置键（`app_config.json`，字符串路径）。
///
/// 空串 / 未设置时使用 [`default_feed_download_dir`] 的默认位置；
/// 在「设置 → 通用 → Feed 图片下载文件夹」里可以改成任意目录。
const FEED_DOWNLOAD_DIR_KEY: &str = "feed_image_download_dir";

const ENDFIELD_SCREENSHOT_EXTENSIONS: &[&str] = &["bmp", "jpeg", "jpg", "png", "webp"];

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EndfieldScreenshot {
    name: String,
    path: String,
    size_bytes: u64,
    modified_at: Option<u64>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EndfieldScreenshotGallery {
    directory: String,
    directory_exists: bool,
    screenshots: Vec<EndfieldScreenshot>,
}

fn endfield_screenshot_dir() -> Result<PathBuf, String> {
    #[cfg(windows)]
    {
        let user_profile = std::env::var_os("USERPROFILE")
            .ok_or_else(|| "The current Windows user profile is unavailable".to_string())?;
        Ok(PathBuf::from(user_profile)
            .join("Pictures")
            .join("ENDFIELD"))
    }

    #[cfg(not(windows))]
    {
        Err("The Endfield screenshot gallery is only available on Windows".to_string())
    }
}

fn is_supported_screenshot(path: &std::path::Path) -> bool {
    path.extension()
        .and_then(|extension| extension.to_str())
        .map(|extension| {
            ENDFIELD_SCREENSHOT_EXTENSIONS
                .iter()
                .any(|supported| extension.eq_ignore_ascii_case(supported))
        })
        .unwrap_or(false)
}

fn is_valid_screenshot_file_name(file_name: &str) -> bool {
    let path = std::path::Path::new(file_name);
    !file_name.is_empty()
        && path.components().count() == 1
        && path
            .file_name()
            .and_then(|name| name.to_str())
            .map(|name| name == file_name)
            .unwrap_or(false)
        && is_supported_screenshot(path)
}

pub(crate) fn resolve_endfield_screenshot_path(file_name: &str) -> Result<PathBuf, String> {
    if !is_valid_screenshot_file_name(file_name) {
        return Err("Invalid Endfield screenshot file name".to_string());
    }

    let directory = endfield_screenshot_dir()?
        .canonicalize()
        .map_err(|error| format!("Failed to resolve Endfield screenshot directory: {error}"))?;
    let candidate = directory.join(file_name);
    let metadata = fs::symlink_metadata(&candidate)
        .map_err(|error| format!("Failed to inspect screenshot '{file_name}': {error}"))?;
    if !metadata.file_type().is_file() {
        return Err("The selected screenshot is not a regular file".to_string());
    }

    let canonical_file = candidate
        .canonicalize()
        .map_err(|error| format!("Failed to resolve screenshot '{file_name}': {error}"))?;
    if canonical_file.parent() != Some(directory.as_path()) {
        return Err(
            "The selected screenshot is outside the Endfield screenshot directory".to_string(),
        );
    }

    Ok(canonical_file)
}

#[tauri::command]
pub fn get_endfield_screenshots() -> Result<EndfieldScreenshotGallery, String> {
    let directory = endfield_screenshot_dir()?;
    if directory.exists() && !directory.is_dir() {
        return Err(format!(
            "Endfield screenshot path is not a directory: '{}'",
            directory.display()
        ));
    }
    let directory_exists = directory.is_dir();
    let mut screenshots = Vec::new();

    if directory_exists {
        let canonical_directory = directory.canonicalize().map_err(|error| {
            format!(
                "Failed to resolve Endfield screenshot directory '{}': {}",
                directory.display(),
                error
            )
        })?;

        for entry in fs::read_dir(&canonical_directory).map_err(|error| {
            format!(
                "Failed to read Endfield screenshot directory '{}': {}",
                canonical_directory.display(),
                error
            )
        })? {
            let entry =
                entry.map_err(|error| format!("Failed to read a screenshot entry: {}", error))?;
            let file_type = entry
                .file_type()
                .map_err(|error| format!("Failed to inspect screenshot entry: {}", error))?;
            if !file_type.is_file() || !is_supported_screenshot(&entry.path()) {
                continue;
            }

            let metadata = entry
                .metadata()
                .map_err(|error| format!("Failed to inspect screenshot metadata: {}", error))?;
            let name = entry.file_name().to_string_lossy().into_owned();
            let modified_at = metadata
                .modified()
                .ok()
                .and_then(|modified| modified.duration_since(UNIX_EPOCH).ok())
                .map(|duration| duration.as_secs());

            screenshots.push(EndfieldScreenshot {
                name,
                path: canonical_directory
                    .join(entry.file_name())
                    .to_string_lossy()
                    .into_owned(),
                size_bytes: metadata.len(),
                modified_at,
            });
        }
    }

    screenshots.sort_by(|left, right| {
        right
            .modified_at
            .unwrap_or_default()
            .cmp(&left.modified_at.unwrap_or_default())
    });

    Ok(EndfieldScreenshotGallery {
        directory: directory.to_string_lossy().into_owned(),
        directory_exists,
        screenshots,
    })
}

#[tauri::command]
pub fn delete_endfield_screenshot(file_name: String) -> Result<(), String> {
    let canonical_file = resolve_endfield_screenshot_path(&file_name)?;

    fs::remove_file(&canonical_file)
        .map_err(|error| format!("Failed to delete screenshot '{}': {}", file_name, error))?;
    log_info!("[image] Deleted Endfield screenshot '{}'", file_name);
    Ok(())
}

/// 明日方舟截图根目录：`%USERPROFILE%\Pictures\Arknights_Screenshots`。
///
/// 与终末地不同，这里**没有 OCR**：目录下的一级子目录名就是游戏账号 id
/// （不是昵称），截图按账号预先归档，前端直接用子目录名筛选。
const ARKNIGHTS_SCREENSHOT_ROOT: &str = "Arknights_Screenshots";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArknightsScreenshot {
    /// 所属账号（子目录名，游戏账号 id）。
    account_id: String,
    name: String,
    path: String,
    size_bytes: u64,
    modified_at: Option<u64>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArknightsScreenshotAccount {
    /// 子目录名，即游戏账号 id。
    account_id: String,
    screenshot_count: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArknightsScreenshotGallery {
    directory: String,
    directory_exists: bool,
    /// 有截图的账号（子目录），按账号 id 排序，供前端筛选下拉直接使用。
    accounts: Vec<ArknightsScreenshotAccount>,
    screenshots: Vec<ArknightsScreenshot>,
}

/// 明日方舟截图根目录（仅 Windows）。
fn arknights_screenshot_root_dir() -> Result<PathBuf, String> {
    #[cfg(windows)]
    {
        let user_profile = std::env::var_os("USERPROFILE")
            .ok_or_else(|| "The current Windows user profile is unavailable".to_string())?;
        Ok(PathBuf::from(user_profile)
            .join("Pictures")
            .join(ARKNIGHTS_SCREENSHOT_ROOT))
    }

    #[cfg(not(windows))]
    {
        let _ = ARKNIGHTS_SCREENSHOT_ROOT;
        Err("The Arknights screenshot gallery is only available on Windows".to_string())
    }
}

/// 单级路径段校验：账号 id 与文件名都必须是单组件、不含目录分隔符。
///
/// 必须同时拒绝 `/` 与 `\`：`Path` 的分隔符语义随平台变化（`\` 在 Linux 上
/// 只是普通字符），只靠 `components()` 会在 Linux 放行含反斜杠的段。
fn is_safe_single_segment(segment: &str) -> bool {
    let path = std::path::Path::new(segment);
    !segment.is_empty()
        && segment != "."
        && segment != ".."
        && !segment.contains('/')
        && !segment.contains('\\')
        && path.components().count() == 1
        && path
            .file_name()
            .and_then(|name| name.to_str())
            .map(|name| name == segment)
            .unwrap_or(false)
}

/// 解析「账号 id / 文件名」到根目录内的规范路径，并校验未越界。
fn resolve_arknights_screenshot_path(account_id: &str, file_name: &str) -> Result<PathBuf, String> {
    if !is_safe_single_segment(account_id) {
        return Err("Invalid Arknights screenshot account id".to_string());
    }
    if !is_valid_screenshot_file_name(file_name) {
        return Err("Invalid Arknights screenshot file name".to_string());
    }

    let root = arknights_screenshot_root_dir()?.canonicalize().map_err(|error| {
        format!("Failed to resolve Arknights screenshot directory: {error}")
    })?;
    let account_dir = root.join(account_id);
    let candidate = account_dir.join(file_name);
    let metadata = fs::symlink_metadata(&candidate)
        .map_err(|error| format!("Failed to inspect screenshot '{file_name}': {error}"))?;
    if !metadata.file_type().is_file() {
        return Err("The selected screenshot is not a regular file".to_string());
    }

    let canonical_file = candidate
        .canonicalize()
        .map_err(|error| format!("Failed to resolve screenshot '{file_name}': {error}"))?;
    if canonical_file.parent() != Some(account_dir.as_path()) {
        return Err(
            "The selected screenshot is outside the Arknights screenshot directory".to_string(),
        );
    }

    Ok(canonical_file)
}

/// 枚举明日方舟截图：一级子目录 = 账号 id，目录内直接放截图文件。
///
/// 根目录散落的文件不属于任何账号，忽略；符号链接子目录不跟随。
#[tauri::command]
pub fn get_arknights_screenshots() -> Result<ArknightsScreenshotGallery, String> {
    let root = arknights_screenshot_root_dir()?;
    if root.exists() && !root.is_dir() {
        return Err(format!(
            "Arknights screenshot path is not a directory: '{}'",
            root.display()
        ));
    }
    let directory_exists = root.is_dir();
    let mut screenshots = Vec::new();
    let mut accounts: Vec<ArknightsScreenshotAccount> = Vec::new();

    if directory_exists {
        let canonical_root = root.canonicalize().map_err(|error| {
            format!(
                "Failed to resolve Arknights screenshot directory '{}': {}",
                root.display(),
                error
            )
        })?;

        let read_dir = fs::read_dir(&canonical_root).map_err(|error| {
            format!(
                "Failed to read Arknights screenshot directory '{}': {}",
                canonical_root.display(),
                error
            )
        })?;
        let mut account_ids: Vec<String> = Vec::new();
        for entry in read_dir {
            let entry =
                entry.map_err(|error| format!("Failed to read a screenshot entry: {}", error))?;
            // 只认一级子目录；散落的文件与符号链接不属于任何账号。
            let file_type = entry
                .file_type()
                .map_err(|error| format!("Failed to inspect screenshot entry: {}", error))?;
            if !file_type.is_dir() {
                continue;
            }
            let account_id = entry.file_name().to_string_lossy().into_owned();
            if !is_safe_single_segment(&account_id) {
                continue;
            }
            account_ids.push(account_id);
        }
        account_ids.sort();

        for account_id in &account_ids {
            let account_dir = canonical_root.join(account_id);
            let mut count: u64 = 0;
            let entries = fs::read_dir(&account_dir).map_err(|error| {
                format!(
                    "Failed to read Arknights screenshot account '{}': {}",
                    account_dir.display(),
                    error
                )
            })?;
            for entry in entries {
                let entry = entry
                    .map_err(|error| format!("Failed to read a screenshot entry: {}", error))?;
                let file_type = entry
                    .file_type()
                    .map_err(|error| format!("Failed to inspect screenshot entry: {}", error))?;
                if !file_type.is_file() || !is_supported_screenshot(&entry.path()) {
                    continue;
                }
                let metadata = entry.metadata().map_err(|error| {
                    format!("Failed to inspect screenshot metadata: {}", error)
                })?;
                let modified_at = metadata
                    .modified()
                    .ok()
                    .and_then(|modified| modified.duration_since(UNIX_EPOCH).ok())
                    .map(|duration| duration.as_secs());
                screenshots.push(ArknightsScreenshot {
                    account_id: account_id.clone(),
                    name: entry.file_name().to_string_lossy().into_owned(),
                    path: account_dir.join(entry.file_name()).to_string_lossy().into_owned(),
                    size_bytes: metadata.len(),
                    modified_at,
                });
                count += 1;
            }
            if count > 0 {
                accounts.push(ArknightsScreenshotAccount {
                    account_id: account_id.clone(),
                    screenshot_count: count,
                });
            }
        }
    }

    screenshots.sort_by(|left, right| {
        right
            .modified_at
            .unwrap_or_default()
            .cmp(&left.modified_at.unwrap_or_default())
    });

    Ok(ArknightsScreenshotGallery {
        directory: root.to_string_lossy().into_owned(),
        directory_exists,
        accounts,
        screenshots,
    })
}

#[tauri::command]
pub fn delete_arknights_screenshot(account_id: String, file_name: String) -> Result<(), String> {
    let canonical_file = resolve_arknights_screenshot_path(&account_id, &file_name)?;

    fs::remove_file(&canonical_file).map_err(|error| {
        format!(
            "Failed to delete screenshot '{}/{}': {}",
            account_id, file_name, error
        )
    })?;
    log_info!(
        "[image] Deleted Arknights screenshot '{}/{}'",
        account_id,
        file_name
    );
    Ok(())
}

/// 读取本地图片文件，以**原始字节**返回。
///
/// 这里刻意返回 `tauri::ipc::Response` 而不是 `Vec<u8>`：`Vec<u8>` 会被序列化成
/// JSON 数字数组——一张 583KB 的图标在 IPC 上膨胀成约 2.3MB 文本，前端
/// `JSON.parse` 后还要再建一个约 4.6MB 的 `number[]`（V8 里 8 字节/元素），
/// 合计约 12 倍于文件本身，在图片密集的页面（干员列表、徽章、角色选择）形成
/// 可观的瞬时峰值与 GC 压力。改用原始字节后前端直接拿到 `ArrayBuffer`。
#[tauri::command]
pub fn read_image_file(path: String) -> Result<Response, String> {
    let bytes =
        fs::read(&path).map_err(|e| format!("Failed to read image file '{}': {}", path, e))?;
    Ok(Response::new(bytes))
}

/// 获取图片缓存目录路径
#[tauri::command]
pub fn get_image_cache_dir() -> Result<String, String> {
    let result = paths::image_cache_dir()
        .map(|p| p.to_string_lossy().to_string())
        .map_err(|e| e.to_string());
    log_info!("[image_cache] get_image_cache_dir: {:?}", result);
    result
}

/// 下载图片到本地缓存目录，返回本地文件路径
/// 如果已缓存则直接返回路径
/// sub_dir 可为空：此时根据 URL 注册表确定子目录，未命中则扫描所有子目录，
/// 仍未命中时下载到默认子目录。
#[tauri::command]
pub async fn download_image(
    url: String,
    cache_dir: String,
    sub_dir: String,
) -> Result<String, String> {
    log_info!(
        "[download_image] url={}, cache_dir={}, sub_dir={}",
        url,
        cache_dir,
        sub_dir
    );

    if url.is_empty() {
        log_warn!("[download_image] Empty URL");
        return Err("Empty URL".to_string());
    }

    // 如果已经是本地路径，直接返回
    if url.starts_with("file://") || url.starts_with("http://asset.localhost") {
        log_info!("[download_image] Already local path: {}", url);
        return Ok(url);
    }

    // 从URL提取文件名
    let filename = extract_filename_from_url(&url).ok_or_else(|| {
        let msg = format!("Invalid image URL: {}", url);
        log_warn!("[download_image] {}", msg);
        msg
    })?;
    log_info!("[download_image] Extracted filename: {}", filename);

    // 空 sub_dir：解析图片类型
    let sub_dir = if sub_dir.is_empty() {
        match resolve_url_subdir(&url) {
            Some(sd) => {
                log_info!("[download_image] Resolved sub_dir from registry: {}", sd);
                sd
            }
            None => {
                // 扫描所有子目录，命中已缓存文件则直接返回
                for name in all_sub_dir_names() {
                    let p = PathBuf::from(&cache_dir).join(name).join(&filename);
                    if p.exists() {
                        log_info!("[download_image] Cache hit in {}: {}", name, p.display());
                        return Ok(p.to_string_lossy().to_string());
                    }
                }
                log_warn!("[download_image] No registry entry, falling back to default sub_dir");
                "misc".to_string()
            }
        }
    } else {
        sub_dir
    };

    // 构建本地路径
    let type_dir = PathBuf::from(&cache_dir).join(&sub_dir);
    log_info!("[download_image] Creating dir: {}", type_dir.display());
    fs::create_dir_all(&type_dir).map_err(|e| {
        let msg = format!("Failed to create cache dir '{}': {}", type_dir.display(), e);
        log_warn!("[download_image] {}", msg);
        msg
    })?;

    let file_path = type_dir.join(&filename);

    // 已缓存则直接返回
    if file_path.exists() {
        log_info!("[download_image] Cache hit: {}", file_path.display());
        return Ok(file_path.to_string_lossy().to_string());
    }

    // 下载图片
    log_info!(
        "[download_image] Downloading from: {}",
        crate::utils::redact::redact_url(&url)
    );
    let client = crate::utils::http_client::create_client();
    let response = capture::send(
        &client,
        client
            .get(&url)
            .header("Referer", "https://game.skland.com/"),
    )
    .await
    .map_err(|e| {
        let msg = format!("Failed to download image '{}': {}", url, e);
        log_warn!("[download_image] {}", msg);
        msg
    })?;

    let status = response.status();
    log_info!("[download_image] Response status: {}", status);

    let bytes = response.bytes().await.map_err(|e| {
        let msg = format!("Failed to read response body: {}", e);
        log_warn!("[download_image] {}", msg);
        msg
    })?;

    log_info!("[download_image] Downloaded {} bytes", bytes.len());

    // 保存到本地
    fs::write(&file_path, &bytes).map_err(|e| {
        let msg = format!("Failed to save image to '{}': {}", file_path.display(), e);
        log_warn!("[download_image] {}", msg);
        msg
    })?;

    log_info!("[download_image] Saved to: {}", file_path.display());
    Ok(file_path.to_string_lossy().to_string())
}

/// Feed 图片下载结果（前端用于提示「已保存到 …」）。
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FeedImageDownload {
    path: String,
    file_name: String,
    directory: String,
    /// 目标目录已有同名文件、本次未重新下载写盘。
    deduplicated: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FeedBatchImageDownload {
    downloaded: Vec<FeedImageDownload>,
    skipped: usize,
    failed: Vec<String>,
    directory: String,
}

/// Feed 图片下载的默认文件夹：`图片/EndProtocol/Feed`。
///
/// 桌面端走系统图片目录（`dirs::picture_dir()`，Windows 上是 `%USERPROFILE%\Pictures`）；
/// 移动端 / 没有图片目录时退回应用数据目录下的 `feed_downloads`。
fn default_feed_download_dir() -> Result<PathBuf, String> {
    if let Some(pictures) = dirs::picture_dir() {
        return Ok(pictures.join("EndProtocol").join("Feed"));
    }
    paths::app_data_dir()
        .map(|dir| dir.join("feed_downloads"))
        .map_err(|error| error.to_string())
}

/// 读取当前生效的 Feed 图片下载文件夹（已配置的优先，否则默认位置）。
fn configured_feed_download_dir(
    state: &State<'_, Arc<Mutex<ConfigService>>>,
) -> Result<PathBuf, String> {
    let configured = {
        let service = state.lock().map_err(|error| error.to_string())?;
        service
            .get::<String>(FEED_DOWNLOAD_DIR_KEY)
            .unwrap_or_default()
    };
    let trimmed = configured.trim();
    if trimmed.is_empty() {
        default_feed_download_dir()
    } else {
        Ok(PathBuf::from(trimmed))
    }
}

/// 获取 Feed 图片下载文件夹（设置页展示 / 下载前预览用）。
#[tauri::command]
pub fn get_feed_download_dir(
    state: State<'_, Arc<Mutex<ConfigService>>>,
) -> Result<String, String> {
    configured_feed_download_dir(&state).map(|dir| dir.to_string_lossy().to_string())
}

/// 选择 Feed 图片下载文件夹（桌面：rfd 原生对话框；移动端返回明确错误）。
#[cfg(desktop)]
#[tauri::command]
pub fn pick_feed_download_dir(
    state: State<'_, Arc<Mutex<ConfigService>>>,
) -> Result<Option<String>, String> {
    let mut dialog = rfd::FileDialog::new().set_title("Select Feed Image Download Folder");
    if let Ok(current) = configured_feed_download_dir(&state) {
        if current.is_dir() {
            dialog = dialog.set_directory(current);
        }
    }
    Ok(dialog
        .pick_folder()
        .map(|path| path.to_string_lossy().to_string()))
}

/// 移动端 stub：无原生文件夹选择对话框。
#[cfg(not(desktop))]
#[tauri::command]
pub fn pick_feed_download_dir(
    state: State<'_, Arc<Mutex<ConfigService>>>,
) -> Result<Option<String>, String> {
    let _ = state;
    Err("Folder selection is not available on this platform".to_string())
}

/// 把 URL 里的文件名清理成合法文件名（去掉路径分隔符 / 控制字符 / 首尾点号）。
fn sanitize_download_file_name(name: &str) -> Option<String> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return None;
    }
    let cleaned: String = trimmed
        .chars()
        .map(|ch| match ch {
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => '_',
            ch if ch.is_control() => '_',
            ch => ch,
        })
        .collect();
    let cleaned = cleaned
        .trim_matches(|ch: char| ch == '.' || ch == ' ')
        .to_string();
    if cleaned.is_empty() || cleaned == "." || cleaned == ".." {
        None
    } else {
        Some(cleaned)
    }
}

fn feed_download_file_name(url: &str, fallback_seed: &str) -> String {
    let raw_name = extract_filename_from_url(url)
        .and_then(|name| sanitize_download_file_name(&name))
        .unwrap_or_else(|| format!("feed_image_{fallback_seed}.webp"));
    if Path::new(&raw_name).extension().is_some() {
        raw_name
    } else {
        format!("{raw_name}.webp")
    }
}

async fn fetch_feed_image_bytes(
    client: &reqwest::Client,
    url: &str,
) -> Result<Vec<u8>, String> {
    let response = capture::send(
        client,
        client
            .get(url)
            .header("Referer", "https://game.skland.com/"),
    )
    .await
    .map_err(|error| format!("Failed to download image: {}", error))?;
    let status = response.status();
    if !status.is_success() {
        return Err(format!("Image server returned HTTP {}", status.as_u16()));
    }
    let bytes = response
        .bytes()
        .await
        .map_err(|error| format!("Failed to read image response: {}", error))?;
    if bytes.is_empty() {
        return Err("Downloaded image is empty".to_string());
    }
    Ok(bytes.to_vec())
}

/// 下载 Feed 图片原图到指定文件夹；目标目录已有同名文件时直接跳过并返回已有文件。
///
/// 与 [`download_image`] 的区别：这里**不写图片缓存目录**，而是按用户配置
/// （`feed_image_download_dir`，默认 `图片/EndProtocol/Feed`）落盘，并把最终
/// 路径回传给前端提示。CDN 需要 `Referer`，与缓存下载保持同一条请求链。
#[tauri::command]
pub async fn download_feed_image(
    state: State<'_, Arc<Mutex<ConfigService>>>,
    url: String,
) -> Result<FeedImageDownload, String> {
    let url = url.trim().to_string();
    if !(url.starts_with("https://") || url.starts_with("http://")) {
        return Err("Invalid image URL".to_string());
    }

    let directory = configured_feed_download_dir(&state)?;
    fs::create_dir_all(&directory).map_err(|error| {
        let msg = format!(
            "Failed to create download directory '{}': {}",
            directory.display(),
            error
        );
        log_warn!("[download_feed_image] {}", msg);
        msg
    })?;

    let seed = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis())
        .unwrap_or(0)
        .to_string();
    let file_name = feed_download_file_name(&url, &seed);

    let target = directory.join(&file_name);
    if target.exists() {
        log_info!(
            "[download_feed_image] Skipped duplicate {} -> {}",
            file_name,
            target.display()
        );
        return Ok(FeedImageDownload {
            path: target.to_string_lossy().to_string(),
            file_name,
            directory: directory.to_string_lossy().to_string(),
            deduplicated: true,
        });
    }

    log_info!(
        "[download_feed_image] Downloading {} -> {}",
        crate::utils::redact::redact_url(&url),
        target.display()
    );
    let client = crate::utils::http_client::create_client();
    let bytes = fetch_feed_image_bytes(&client, &url).await.map_err(|msg| {
        log_warn!("[download_feed_image] {}", msg);
        msg
    })?;

    let destination = target;
    fs::write(&destination, &bytes).map_err(|error| {
        let msg = format!(
            "Failed to save image to '{}': {}",
            destination.display(),
            error
        );
        log_warn!("[download_feed_image] {}", msg);
        msg
    })?;

    let path = destination.to_string_lossy().to_string();
    let saved_name = destination
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or(&file_name)
        .to_string();
    log_info!(
        "[download_feed_image] Saved {} bytes to: {}",
        bytes.len(),
        path
    );
    Ok(FeedImageDownload {
        path,
        file_name: saved_name,
        directory: directory.to_string_lossy().to_string(),
        deduplicated: false,
    })
}

/// 一键下载一帖的全部原图：同批重名（忽略大小写）或目标目录已有同名文件时跳过，
/// 不加 ` (1)` 后缀重复落盘。并发限制为 4，单张失败不影响其余图片。
#[tauri::command]
pub async fn download_feed_images(
    state: State<'_, Arc<Mutex<ConfigService>>>,
    urls: Vec<String>,
) -> Result<FeedBatchImageDownload, String> {
    use futures_util::stream::{self, StreamExt};

    let directory = configured_feed_download_dir(&state)?;
    fs::create_dir_all(&directory).map_err(|error| {
        let msg = format!(
            "Failed to create download directory '{}': {}",
            directory.display(),
            error
        );
        log_warn!("[download_feed_images] {}", msg);
        msg
    })?;

    let mut seen = std::collections::HashSet::new();
    let mut skipped = 0usize;
    let mut pending: Vec<(usize, String, String)> = Vec::new();
    for (index, raw_url) in urls.into_iter().enumerate() {
        let url = raw_url.trim().to_string();
        if !(url.starts_with("https://") || url.starts_with("http://")) {
            skipped += 1;
            continue;
        }
        let file_name = feed_download_file_name(&url, &format!("{}_{}", SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0), index));
        if !seen.insert(file_name.to_lowercase()) || directory.join(&file_name).exists() {
            skipped += 1;
            continue;
        }
        pending.push((index, url, file_name));
    }

    let dir_for_tasks = directory.clone();
    let mut outcomes: Vec<(usize, Result<FeedImageDownload, String>)> = stream::iter(
        pending.into_iter().map(|(index, url, file_name)| {
            let dir = dir_for_tasks.clone();
            async move {
                let result = async {
                    let client = crate::utils::http_client::create_client();
                    let bytes = fetch_feed_image_bytes(&client, &url).await?;
                    let destination = dir.join(&file_name);
                    fs::write(&destination, &bytes).map_err(|error| {
                        format!(
                            "Failed to save image to '{}': {}",
                            destination.display(),
                            error
                        )
                    })?;
                    Ok(FeedImageDownload {
                        path: destination.to_string_lossy().to_string(),
                        file_name: file_name.clone(),
                        directory: dir.to_string_lossy().to_string(),
                        deduplicated: false,
                    })
                }
                .await;
                (index, result)
            }
        }),
    )
    .buffer_unordered(4)
    .collect()
    .await;

    outcomes.sort_by_key(|(index, _)| *index);
    let mut downloaded = Vec::new();
    let mut failed = Vec::new();
    for (_, outcome) in outcomes {
        match outcome {
            Ok(item) => downloaded.push(item),
            Err(message) => {
                log_warn!("[download_feed_images] {}", message);
                failed.push(message);
            }
        }
    }

    log_info!(
        "[download_feed_images] Saved {} images, skipped {}, failed {} -> {}",
        downloaded.len(),
        skipped,
        failed.len(),
        directory.display()
    );
    Ok(FeedBatchImageDownload {
        downloaded,
        skipped,
        failed,
        directory: directory.to_string_lossy().to_string(),
    })
}

/// 获取背景图片目录路径
#[tauri::command]
pub fn get_backgrounds_dir() -> Result<String, String> {
    let result = paths::backgrounds_dir()
        .map(|p| p.to_string_lossy().to_string())
        .map_err(|e| e.to_string());
    log_info!("[background] get_backgrounds_dir: {:?}", result);
    result
}

/// 保存背景图片（base64 WebP 数据）到缓存目录
/// 返回保存后的文件路径
#[tauri::command]
pub fn save_background_image(data: String) -> Result<String, String> {
    let dir = paths::backgrounds_dir().map_err(|e| e.to_string())?;
    fs::create_dir_all(&dir).map_err(|e| format!("Failed to create backgrounds dir: {}", e))?;

    // 清除旧的背景图片
    if dir.exists() {
        for entry in fs::read_dir(&dir).map_err(|e| format!("Failed to read dir: {}", e))? {
            if let Ok(entry) = entry {
                let path = entry.path();
                if path.is_file() {
                    let _ = fs::remove_file(&path);
                }
            }
        }
    }

    // 解码 base64 数据
    let base64_data = if data.starts_with("data:") {
        data.split(',').nth(1).unwrap_or(&data)
    } else {
        &data
    };

    let bytes = BASE64
        .decode(base64_data)
        .map_err(|e| format!("Failed to decode base64: {}", e))?;

    // 保存为 WebP 文件
    let file_path = dir.join("bg.webp");
    fs::write(&file_path, &bytes).map_err(|e| format!("Failed to save background: {}", e))?;

    let path_str = file_path.to_string_lossy().to_string();
    log_info!("[background] Saved to: {}", path_str);
    Ok(path_str)
}

/// 删除背景图片
#[tauri::command]
pub fn delete_background_image() -> Result<(), String> {
    let dir = paths::backgrounds_dir().map_err(|e| e.to_string())?;
    if dir.exists() {
        for entry in fs::read_dir(&dir).map_err(|e| format!("Failed to read dir: {}", e))? {
            if let Ok(entry) = entry {
                let path = entry.path();
                if path.is_file() {
                    fs::remove_file(&path).map_err(|e| format!("Failed to delete: {}", e))?;
                }
            }
        }
    }
    log_info!("[background] Deleted background image");
    Ok(())
}

/// 从URL提取文件名
fn extract_filename_from_url(url: &str) -> Option<String> {
    // 移除查询参数
    let url_without_query = url.split('?').next()?;
    // 获取路径最后一部分作为文件名
    let filename = url_without_query.rsplit('/').next()?;
    if filename.is_empty() {
        return None;
    }
    Some(filename.to_string())
}

#[cfg(test)]
mod tests {
    use super::{is_supported_screenshot, is_valid_screenshot_file_name};
    use std::path::Path;

    #[test]
    fn screenshot_extensions_are_case_insensitive() {
        assert!(is_supported_screenshot(Path::new("capture.PNG")));
        assert!(is_supported_screenshot(Path::new("capture.jpeg")));
        assert!(!is_supported_screenshot(Path::new("capture.txt")));
    }

    #[test]
    fn screenshot_delete_only_accepts_supported_file_names() {
        assert!(is_valid_screenshot_file_name("capture.png"));
        assert!(!is_valid_screenshot_file_name("../capture.png"));
        assert!(!is_valid_screenshot_file_name("nested/capture.png"));
        assert!(!is_valid_screenshot_file_name("capture.exe"));
        assert!(!is_valid_screenshot_file_name(""));
    }

    #[test]
    fn arknights_account_id_must_be_single_segment() {
        use super::is_safe_single_segment;
        assert!(is_safe_single_segment("197154331"));
        assert!(!is_safe_single_segment(""));
        assert!(!is_safe_single_segment("."));
        assert!(!is_safe_single_segment(".."));
        assert!(!is_safe_single_segment("a/b"));
        assert!(!is_safe_single_segment("a\\b"));
    }
}
