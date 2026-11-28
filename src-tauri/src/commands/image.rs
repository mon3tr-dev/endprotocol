use crate::services::avatar_cache_service::{all_sub_dir_names, resolve_url_subdir};
use crate::utils::{capture, paths};
use crate::{log_info, log_warn};
use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine as _;
use serde::Serialize;
use std::fs;
use std::path::PathBuf;
use std::time::UNIX_EPOCH;
use tauri::ipc::Response;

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
}
