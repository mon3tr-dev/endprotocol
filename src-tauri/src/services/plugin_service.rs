//! 外部插件存储服务：扫描插件目录、读取插件清单与入口脚本、安装 / 卸载插件。
//!
//! 插件目录布局：`<app_data_dir>/plugins/<plugin-id>/`
//! - `plugin.json`：清单（id / name / version / entry / dependencies …）
//! - 入口脚本等其余文件（由清单 `entry` 指定，默认 `main.js`）
//!
//! 本服务只负责「磁盘上的插件文件」；插件运行时（加载 JS、生命周期、热插拔、
//! 页面 / 游戏注册）由前端 `src/plugins/` 负责。

use std::collections::HashMap;
use std::fs;
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};

use crate::services::plugin_permissions::PluginPermissions;
use crate::utils::http_client;
use crate::utils::paths;

/// 清单里入口脚本的缺省文件名。
fn default_entry() -> String {
    "main.js".to_string()
}

/// 入口脚本大小上限（字节），避免误把大文件当脚本读进内存。
const MAX_SOURCE_BYTES: u64 = 10 * 1024 * 1024;
/// 单个资源文件上限（字节）。
const MAX_ASSET_BYTES: u64 = 8 * 1024 * 1024;
/// HTTP 代理响应体上限（字节）。
const MAX_HTTP_RESPONSE_BYTES: usize = 32 * 1024 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PluginManifest {
    /// 插件唯一标识（同时也是安装目录名）。
    pub id: String,
    /// 展示名称：字符串或 `{ "zh": "...", "en": "..." }`。
    #[serde(default)]
    pub name: Value,
    /// 描述：字符串或 `{ "zh": "...", "en": "..." }`。
    #[serde(default)]
    pub description: Value,
    #[serde(default)]
    pub version: String,
    /// 是否为内置插件（随应用打包；安装在用户插件目录时覆盖内置版本）。
    #[serde(default)]
    pub builtin: bool,
    #[serde(default)]
    pub author: String,
    /// 入口脚本相对路径（默认 `main.js`）。
    #[serde(default = "default_entry")]
    pub entry: String,
    /// 插件图标：外部 URL / data URL，或 `{ "asset": "icon.png" }`。
    #[serde(default)]
    pub icon: Option<Value>,
    /// 依赖的其他插件 id（先加载）。
    #[serde(default)]
    pub dependencies: Vec<String>,
    #[serde(default)]
    pub homepage: Option<String>,
    /// 自动更新配置：`{ "url": "https://…/update.json", "auto": true, "intervalHours": 24 }` 或直接 URL 字符串。
    #[serde(default)]
    pub update: Option<Value>,
    /// 最小权限声明（默认全部拒绝；用户需逐项授权后才生效）。
    #[serde(default)]
    pub permissions: Option<PluginPermissions>,
    /// 编译后的 Rust 原生插件相对路径（如 `native/my_plugin.dll`），
    /// 或按平台映射 `{ "windows": "...", "linux": "...", "macos": "..." }`；
    /// 仅当 `permissions.native` 被授权时由独立子进程加载。
    #[serde(default)]
    pub native: Option<Value>,
}

/// 校验清单中的 native 路径（字符串或平台映射）。
pub fn validate_native_field(native: &Option<Value>) -> Result<(), String> {
    let Some(value) = native else {
        return Ok(());
    };
    match value {
        Value::String(path) => {
            if is_safe_relative(path) {
                Ok(())
            } else {
                Err(format!("Invalid native plugin path '{path}'"))
            }
        }
        Value::Object(map) => {
            for (platform, path) in map {
                if !matches!(platform.as_str(), "windows" | "linux" | "macos") {
                    return Err(format!("Unknown native platform key '{platform}'"));
                }
                let Some(path) = path.as_str() else {
                    return Err(format!("Native path for '{platform}' must be a string"));
                };
                if !is_safe_relative(path) {
                    return Err(format!("Invalid native plugin path '{path}'"));
                }
            }
            Ok(())
        }
        _ => Err("native must be a relative path string or platform map".to_string()),
    }
}

/// 按当前平台解析清单里的原生库路径。
pub fn resolve_native_path(manifest: &PluginManifest) -> Option<String> {
    match &manifest.native {
        Some(Value::String(path)) => Some(path.clone()),
        Some(Value::Object(map)) => {
            let key = if cfg!(windows) {
                "windows"
            } else if cfg!(target_os = "macos") {
                "macos"
            } else {
                "linux"
            };
            map.get(key).and_then(Value::as_str).map(str::to_string)
        }
        _ => None,
    }
}

/// 扫描到的单个插件目录条目（可能清单损坏）。
#[derive(Debug, Clone, Serialize)]
pub struct PluginDirectoryEntry {
    pub dir_name: String,
    pub dir: String,
    pub manifest: Option<PluginManifest>,
    pub entry_exists: bool,
    pub has_readme: bool,
    pub error: Option<String>,
    /// 清单 + 入口文件的修改时间指纹，用于热更新检测。
    pub fingerprint: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct PluginScanResult {
    pub plugins_dir: String,
    pub plugins: Vec<PluginDirectoryEntry>,
}

fn plugins_dir() -> Result<PathBuf, String> {
    let dir = paths::plugins_dir().map_err(|e| e.to_string())?;
    fs::create_dir_all(&dir).map_err(|e| format!("Failed to create plugins dir: {e}"))?;
    Ok(dir)
}

/// 校验插件 id：小写字母 / 数字 / `-` / `_`，长度 1..=64。
pub fn is_valid_plugin_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-' || c == '_')
}

/// 校验相对路径不越界（不允许绝对路径、父目录、前缀组件）。
fn is_safe_relative(path: &str) -> bool {
    if path.is_empty() || path.starts_with('/') || path.starts_with('\\') {
        return false;
    }
    let p = Path::new(path);
    if p.is_absolute() {
        return false;
    }
    p.components().all(|c| matches!(c, Component::Normal(_)))
}

fn normalize_rel(path: &str) -> String {
    path.replace('\\', "/")
}

fn mtime_millis(path: &Path) -> u128 {
    fs::metadata(path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis())
        .unwrap_or(0)
}

fn file_len(path: &Path) -> u64 {
    fs::metadata(path).map(|m| m.len()).unwrap_or(0)
}

fn build_fingerprint(manifest: &PluginManifest, manifest_path: &Path, entry_path: &Path) -> String {
    let permissions = manifest
        .permissions
        .as_ref()
        .and_then(|p| serde_json::to_string(p).ok())
        .unwrap_or_default();
    format!(
        "{}:{}:{}:{}:{}:{}",
        file_len(manifest_path),
        mtime_millis(manifest_path),
        file_len(entry_path),
        mtime_millis(entry_path),
        manifest
            .native
            .as_ref()
            .and_then(|v| serde_json::to_string(v).ok())
            .unwrap_or_default(),
        permissions
    )
}

fn parse_manifest_at(dir: &Path) -> Result<(PluginManifest, bool, String), String> {
    let manifest_path = dir.join("plugin.json");
    let raw = fs::read_to_string(&manifest_path)
        .map_err(|e| format!("Failed to read plugin.json: {e}"))?;
    let manifest: PluginManifest = serde_json::from_str(&raw)
        .map_err(|e| format!("Invalid plugin.json: {e}"))?;
    if !is_valid_plugin_id(&manifest.id) {
        return Err(format!(
            "Invalid plugin id '{}': use lowercase letters, digits, '-' or '_'",
            manifest.id
        ));
    }
    if !is_safe_relative(&manifest.entry) {
        return Err(format!("Invalid plugin entry path '{}'", manifest.entry));
    }
    validate_native_field(&manifest.native)?;
    let entry_path = dir.join(&manifest.entry);
    let entry_exists = entry_path.is_file();
    let fingerprint = build_fingerprint(&manifest, &manifest_path, &entry_path);
    Ok((manifest, entry_exists, fingerprint))
}

/// 扫描 `<plugins_dir>` 下的所有插件目录。
pub fn scan_plugins() -> Result<PluginScanResult, String> {
    let dir = plugins_dir()?;
    let mut entries = Vec::new();

    let read_dir = fs::read_dir(&dir).map_err(|e| format!("Failed to read plugins dir: {e}"))?;
    for entry in read_dir.flatten() {
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let dir_name = entry.file_name().to_string_lossy().to_string();
        if dir_name.starts_with('.') {
            continue;
        }
        let has_readme = path.join("README.md").is_file() || path.join("readme.md").is_file();
        match parse_manifest_at(&path) {
            Ok((manifest, entry_exists, fingerprint)) => {
                let error = if entry_exists {
                    None
                } else {
                    Some(format!("Entry file '{}' not found", manifest.entry))
                };
                entries.push(PluginDirectoryEntry {
                    dir_name,
                    dir: path.to_string_lossy().to_string(),
                    manifest: Some(manifest),
                    entry_exists,
                    has_readme,
                    error,
                    fingerprint,
                });
            }
            Err(error) => entries.push(PluginDirectoryEntry {
                dir_name,
                dir: path.to_string_lossy().to_string(),
                manifest: None,
                entry_exists: false,
                has_readme,
                error: Some(error),
                fingerprint: String::new(),
            }),
        }
    }

    entries.sort_by(|a, b| a.dir_name.cmp(&b.dir_name));
    Ok(PluginScanResult {
        plugins_dir: dir.to_string_lossy().to_string(),
        plugins: entries,
    })
}

/// 按插件 id 找到已安装的目录条目（必须存在合法清单）。
pub fn find_plugin_dir(plugin_id: &str) -> Result<(PathBuf, PluginManifest), String> {
    if !is_valid_plugin_id(plugin_id) {
        return Err(format!("Invalid plugin id '{plugin_id}'"));
    }
    let scan = scan_plugins()?;
    for entry in scan.plugins {
        if let Some(manifest) = entry.manifest {
            if manifest.id == plugin_id {
                return Ok((PathBuf::from(&entry.dir), manifest));
            }
        }
    }
    Err(format!("Plugin '{plugin_id}' is not installed"))
}

/// 读取插件更新 meta：已安装插件使用清单里的 update URL；
/// 随应用分发且尚未被覆盖安装的内置插件使用前端传入的兜底 URL。
pub async fn fetch_update_meta(
    plugin_id: &str,
    fallback_update_url: Option<&str>,
) -> Result<String, String> {
    let manifest_url = find_plugin_dir(plugin_id)
        .ok()
        .and_then(|(_dir, manifest)| {
            manifest.update.as_ref().and_then(|v| {
                v.get("url")
                    .and_then(Value::as_str)
                    .or_else(|| v.as_str())
                    .map(str::to_string)
            })
        });
    let url = match manifest_url {
        Some(url) => url,
        None => fallback_update_url
            .map(str::trim)
            .filter(|url| !url.is_empty())
            .map(str::to_string)
            .ok_or_else(|| format!("Plugin '{plugin_id}' has no update URL"))?,
    };
    if !url.starts_with("https://") {
        return Err("Plugin update URL must use HTTPS".to_string());
    }
    let response = http_client::create_client()
        .get(url)
        .timeout(Duration::from_secs(15))
        .send()
        .await
        .map_err(|e| format!("Fetch update meta failed: {}", http_client::describe_error(&e)))?;
    if !response.status().is_success() {
        return Err(format!("Fetch update meta failed: HTTP {}", response.status().as_u16()));
    }
    let bytes = response
        .bytes()
        .await
        .map_err(|e| format!("Read update meta failed: {}", http_client::describe_error(&e)))?;
    if bytes.len() > 1024 * 1024 {
        return Err("Update meta too large".to_string());
    }
    String::from_utf8(bytes.to_vec()).map_err(|e| format!("Invalid update meta encoding: {e}"))
}

/// 读取插件声明的权限（未声明时为空集 = 默认拒绝）。
pub fn declared_permissions(plugin_id: &str) -> Result<PluginPermissions, String> {
    let (_dir, manifest) = find_plugin_dir(plugin_id)?;
    Ok(manifest
        .permissions
        .clone()
        .unwrap_or_default()
        .normalize_declared())
}

/// 读取插件入口脚本源码。
pub fn read_plugin_source(plugin_id: &str) -> Result<String, String> {
    let (dir, manifest) = find_plugin_dir(plugin_id)?;
    let entry_path = dir.join(&manifest.entry);
    let meta = fs::metadata(&entry_path).map_err(|e| format!("Entry not readable: {e}"))?;
    if meta.len() > MAX_SOURCE_BYTES {
        return Err(format!(
            "Plugin entry '{}' exceeds size limit ({} bytes)",
            manifest.entry, MAX_SOURCE_BYTES
        ));
    }
    fs::read_to_string(&entry_path).map_err(|e| format!("Failed to read plugin source: {e}"))
}

/// 读取插件的 README.md 介绍内容（不存在时返回 None）。
pub fn read_plugin_readme(plugin_id: &str) -> Result<Option<String>, String> {
    let (dir, _manifest) = find_plugin_dir(plugin_id)?;
    let candidate = [dir.join("README.md"), dir.join("readme.md")]
        .into_iter()
        .find(|path| path.is_file());
    let Some(path) = candidate else {
        return Ok(None);
    };
    let meta = fs::metadata(&path).map_err(|e| format!("Read README metadata failed: {e}"))?;
    if meta.len() > 2 * 1024 * 1024 {
        return Err("README.md exceeds size limit (2 MB)".to_string());
    }
    let content = fs::read_to_string(&path).map_err(|e| format!("Read README failed: {e}"))?;
    Ok(Some(content))
}

/// 读取插件目录内的资源文件并转成 data URL（图标等用）。
pub fn read_plugin_asset(plugin_id: &str, asset_path: &str) -> Result<String, String> {
    if !is_safe_relative(asset_path) {
        return Err(format!("Invalid asset path '{asset_path}'"));
    }
    let (dir, _manifest) = find_plugin_dir(plugin_id)?;
    let target = dir.join(asset_path);
    let canonical_dir = fs::canonicalize(&dir).map_err(|e| format!("Resolve plugin dir: {e}"))?;
    let canonical_target =
        fs::canonicalize(&target).map_err(|e| format!("Asset not found: {e}"))?;
    if !canonical_target.starts_with(&canonical_dir) {
        return Err("Asset path escapes plugin directory".to_string());
    }
    let meta = fs::metadata(&canonical_target).map_err(|e| format!("Asset metadata: {e}"))?;
    if meta.len() > MAX_ASSET_BYTES {
        return Err(format!(
            "Asset '{}' exceeds size limit ({} bytes)",
            asset_path, MAX_ASSET_BYTES
        ));
    }
    let bytes = fs::read(&canonical_target).map_err(|e| format!("Read asset: {e}"))?;
    let mime = match Path::new(asset_path)
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .as_deref()
    {
        Some("png") => "image/png",
        Some("jpg") | Some("jpeg") => "image/jpeg",
        Some("webp") => "image/webp",
        Some("gif") => "image/gif",
        Some("svg") => "image/svg+xml",
        Some("ico") => "image/x-icon",
        Some("json") => "application/json",
        Some("css") => "text/css",
        _ => "application/octet-stream",
    };
    Ok(format!("data:{mime};base64,{}", BASE64.encode(bytes)))
}

/// 把目录递归复制到目标目录。
fn copy_dir_recursive(src: &Path, dst: &Path) -> Result<(), String> {
    fs::create_dir_all(dst).map_err(|e| format!("Create dir failed: {e}"))?;
    for entry in walkdir::WalkDir::new(src).follow_links(false) {
        let entry = entry.map_err(|e| format!("Walk source dir: {e}"))?;
        let rel = entry
            .path()
            .strip_prefix(src)
            .map_err(|e| e.to_string())?;
        if rel.as_os_str().is_empty() {
            continue;
        }
        let target = dst.join(rel);
        if entry.file_type().is_dir() {
            fs::create_dir_all(&target).map_err(|e| format!("Create dir failed: {e}"))?;
        } else if entry.file_type().is_file() {
            if let Some(parent) = target.parent() {
                fs::create_dir_all(parent).map_err(|e| format!("Create parent dir: {e}"))?;
            }
            fs::copy(entry.path(), &target).map_err(|e| format!("Copy file failed: {e}"))?;
        }
    }
    Ok(())
}

/// 安装插件并返回清单。目标目录已存在时先清空（覆盖安装 / 热重载）。
fn replace_plugin_dir(manifest: &PluginManifest, stage_dir: &Path) -> Result<PluginManifest, String> {
    let plugins_root = plugins_dir()?;
    let target = plugins_root.join(&manifest.id);
    if target.exists() {
        fs::remove_dir_all(&target).map_err(|e| format!("Remove old plugin failed: {e}"))?;
    }
    fs::rename(stage_dir, &target).map_err(|e| format!("Activate plugin dir failed: {e}"))?;
    Ok(manifest.clone())
}

/// 从本地文件夹安装插件。
pub fn install_plugin_from_folder(source_path: &str) -> Result<PluginManifest, String> {
    let src = Path::new(source_path);
    if !src.is_dir() {
        return Err(format!("Source folder not found: {source_path}"));
    }
    let (manifest, entry_exists, _) = parse_manifest_at(src)?;
    if !entry_exists {
        return Err(format!(
            "Entry file '{}' not found in source folder",
            manifest.entry
        ));
    }
    let plugins_root = plugins_dir()?;
    let stage = plugins_root.join(format!(
        ".installing-{}-{}",
        manifest.id,
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or(0)
    ));
    if stage.exists() {
        let _ = fs::remove_dir_all(&stage);
    }
    if let Err(e) = copy_dir_recursive(src, &stage) {
        let _ = fs::remove_dir_all(&stage);
        return Err(e);
    }
    match replace_plugin_dir(&manifest, &stage) {
        Ok(manifests) => Ok(manifests),
        Err(e) => {
            let _ = fs::remove_dir_all(&stage);
            Err(e)
        }
    }
}

/// 从 zip 压缩包安装插件（支持根目录直接是插件，或包一层顶级目录）。
pub fn install_plugin_from_zip(zip_path: &str) -> Result<PluginManifest, String> {
    install_plugin_from_zip_inner(zip_path, None)
}

fn install_plugin_from_zip_inner(
    zip_path: &str,
    expected_id: Option<&str>,
) -> Result<PluginManifest, String> {
    let file = fs::File::open(zip_path).map_err(|e| format!("Open zip failed: {e}"))?;
    let mut archive =
        zip::ZipArchive::new(file).map_err(|e| format!("Invalid zip archive: {e}"))?;

    // 找到层级最浅的 plugin.json
    let mut manifest_index: Option<(usize, usize, String)> = None;
    for i in 0..archive.len() {
        let name = archive
            .by_index_raw(i)
            .map_err(|e| format!("Read zip index failed: {e}"))?
            .name()
            .map_err(|e| format!("Read zip entry name failed: {e}"))?
            .replace('\\', "/");
        if name == "plugin.json" || name.ends_with("/plugin.json") {
            let depth = name.matches('/').count();
            let better = manifest_index
                .as_ref()
                .map(|(best_depth, _, _)| depth < *best_depth)
                .unwrap_or(true);
            if better {
                manifest_index = Some((depth, i, name));
            }
        }
    }
    let (_, manifest_idx, manifest_name) = manifest_index
        .ok_or_else(|| "Zip does not contain a plugin.json".to_string())?;
    let prefix = manifest_name
        .strip_suffix("plugin.json")
        .unwrap_or("")
        .trim_end_matches('/')
        .to_string();

    let manifest_raw = {
        let mut entry = archive
            .by_index(manifest_idx)
            .map_err(|e| format!("Read plugin.json failed: {e}"))?;
        let mut buf = String::new();
        entry
            .read_to_string(&mut buf)
            .map_err(|e| format!("Read plugin.json failed: {e}"))?;
        buf
    };
    let manifest: PluginManifest =
        serde_json::from_str(&manifest_raw).map_err(|e| format!("Invalid plugin.json: {e}"))?;
    if !is_valid_plugin_id(&manifest.id) {
        return Err(format!(
            "Invalid plugin id '{}': use lowercase letters, digits, '-' or '_'",
            manifest.id
        ));
    }
    if !is_safe_relative(&manifest.entry) {
        return Err(format!("Invalid plugin entry path '{}'", manifest.entry));
    }
    validate_native_field(&manifest.native)?;
    if let Some(expected) = expected_id {
        if manifest.id != expected {
            return Err(format!(
                "Update package id '{}' does not match plugin '{}'",
                manifest.id, expected
            ));
        }
    }

    let plugins_root = plugins_dir()?;
    let stage = plugins_root.join(format!(
        ".installing-{}-{}",
        manifest.id,
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or(0)
    ));
    if stage.exists() {
        let _ = fs::remove_dir_all(&stage);
    }

    let result = (|| -> Result<(), String> {
        for i in 0..archive.len() {
            let mut entry = archive
                .by_index(i)
                .map_err(|e| format!("Read zip entry failed: {e}"))?;
            if entry.is_dir() {
                continue;
            }
            let raw_name = normalize_rel(
                &entry
                    .name()
                    .map_err(|e| format!("Read zip entry name failed: {e}"))?,
            );
            let rel_inside_prefix = if prefix.is_empty() {
                raw_name.clone()
            } else if let Some(rest) = raw_name.strip_prefix(&format!("{prefix}/")) {
                rest.to_string()
            } else {
                continue;
            };
            if rel_inside_prefix.is_empty() || !is_safe_relative(&rel_inside_prefix) {
                continue;
            }
            let target = stage.join(&rel_inside_prefix);
            if let Some(parent) = target.parent() {
                fs::create_dir_all(parent).map_err(|e| format!("Create dir failed: {e}"))?;
            }
            let mut out =
                fs::File::create(&target).map_err(|e| format!("Create file failed: {e}"))?;
            std::io::copy(&mut entry, &mut out).map_err(|e| format!("Extract failed: {e}"))?;
            out.flush().ok();
        }
        if !stage.join(&manifest.entry).is_file() {
            return Err(format!(
                "Entry file '{}' not found in archive",
                manifest.entry
            ));
        }
        Ok(())
    })();

    match result {
        Ok(()) => match replace_plugin_dir(&manifest, &stage) {
            Ok(m) => Ok(m),
            Err(e) => {
                let _ = fs::remove_dir_all(&stage);
                Err(e)
            }
        },
        Err(e) => {
            let _ = fs::remove_dir_all(&stage);
            Err(e)
        }
    }
}

/// 从更新服务器下载 zip 并安装（自动更新用）。
///
/// 可选 `expected_sha256` 校验下载包的 SHA-256；安装前还会校验包内清单 id 与目标插件一致。
pub async fn install_plugin_from_url(
    plugin_id: &str,
    url: &str,
    expected_sha256: Option<&str>,
) -> Result<PluginManifest, String> {
    if !is_valid_plugin_id(plugin_id) {
        return Err(format!("Invalid plugin id '{plugin_id}'"));
    }
    let client = http_client::create_client();
    let response = client
        .get(url)
        .timeout(Duration::from_secs(180))
        .send()
        .await
        .map_err(|e| format!("Download update failed: {}", http_client::describe_error(&e)))?;
    if !response.status().is_success() {
        return Err(format!(
            "Download update failed: HTTP {}",
            response.status().as_u16()
        ));
    }
    let bytes = response
        .bytes()
        .await
        .map_err(|e| format!("Read update package failed: {}", http_client::describe_error(&e)))?;
    if bytes.len() > 100 * 1024 * 1024 {
        return Err("Update package too large (limit 100 MB)".to_string());
    }
    if let Some(expected) = expected_sha256 {
        let expected = expected.trim();
        if !expected.is_empty() {
            let actual = hex::encode(Sha256::digest(&bytes));
            if !actual.eq_ignore_ascii_case(expected) {
                return Err(format!(
                    "Update package checksum mismatch (expected {expected}, got {actual})"
                ));
            }
        }
    }
    let plugins_root = plugins_dir()?;
    let temp_path = plugins_root.join(format!(
        ".download-{}-{}.zip",
        plugin_id,
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or(0)
    ));
    fs::write(&temp_path, &bytes).map_err(|e| format!("Write update package failed: {e}"))?;
    let result = install_plugin_from_zip_inner(
        temp_path.to_string_lossy().as_ref(),
        Some(plugin_id),
    );
    let _ = fs::remove_file(&temp_path);
    result
}

/// 卸载插件（删除插件目录）。
pub fn uninstall_plugin(plugin_id: &str) -> Result<(), String> {
    let (dir, _manifest) = find_plugin_dir(plugin_id)?;
    fs::remove_dir_all(&dir).map_err(|e| format!("Remove plugin failed: {e}"))
}

/// 返回插件目录（不存在则创建）。
pub fn ensure_plugins_dir() -> Result<String, String> {
    Ok(plugins_dir()?.to_string_lossy().to_string())
}

// ========== 插件 HTTP 请求代理 ==========

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginHttpRequest {
    pub url: String,
    #[serde(default = "default_http_method")]
    pub method: String,
    #[serde(default)]
    pub headers: HashMap<String, String>,
    #[serde(default)]
    pub body: Option<String>,
    /// `"text"`（默认）或 `"base64"`。
    #[serde(default)]
    pub response_type: Option<String>,
    #[serde(default)]
    pub timeout_ms: Option<u64>,
}

fn default_http_method() -> String {
    "GET".to_string()
}

#[derive(Debug, Clone, Serialize)]
pub struct PluginHttpResponse {
    pub status: u16,
    pub headers: HashMap<String, String>,
    pub body: String,
    pub encoding: String,
}

/// 由后端代发 HTTP 请求（复用全局代理配置，绕过 WebView CORS）。
///
/// 请求 URL 必须先通过插件的 `network` 白名单校验；未授权域名直接拒绝，
/// 不发出任何网络包。插件的数据逻辑与宿主自身请求走同一套代理与 TLS 配置。
pub async fn plugin_http_request(
    plugin_id: &str,
    request: PluginHttpRequest,
    permissions: &PluginPermissions,
) -> Result<PluginHttpResponse, String> {
    crate::services::plugin_permissions::url_allowed(permissions, &request.url)?;
    crate::log_debug!("[plugin:{plugin_id}] HTTP {} {}", request.method, request.url);
    let method = reqwest::Method::from_bytes(request.method.to_uppercase().as_bytes())
        .map_err(|_| format!("Invalid HTTP method '{}'", request.method))?;
    let client = http_client::create_client();
    let mut builder = client.request(method, &request.url);
    if let Some(timeout) = request.timeout_ms {
        builder = builder.timeout(Duration::from_millis(timeout.clamp(1000, 120_000)));
    }
    for (key, value) in &request.headers {
        builder = builder.header(key, value);
    }
    if let Some(body) = request.body {
        builder = builder.body(body);
    }
    let response = builder
        .send()
        .await
        .map_err(|e| format!("HTTP request failed: {}", http_client::describe_error(&e)))?;
    let status = response.status().as_u16();
    let mut headers = HashMap::new();
    for (key, value) in response.headers() {
        headers.insert(key.as_str().to_string(), value.to_str().unwrap_or("").to_string());
    }
    let bytes = response
        .bytes()
        .await
        .map_err(|e| format!("Read response body failed: {}", http_client::describe_error(&e)))?;
    if bytes.len() > MAX_HTTP_RESPONSE_BYTES {
        return Err(format!(
            "Response body too large ({} bytes, limit {})",
            bytes.len(),
            MAX_HTTP_RESPONSE_BYTES
        ));
    }
    let want_base64 = request
        .response_type
        .as_deref()
        .map(|t| t.eq_ignore_ascii_case("base64"))
        .unwrap_or(false);
    if want_base64 {
        Ok(PluginHttpResponse {
            status,
            headers,
            body: BASE64.encode(&bytes),
            encoding: "base64".to_string(),
        })
    } else {
        Ok(PluginHttpResponse {
            status,
            headers,
            body: String::from_utf8_lossy(&bytes).to_string(),
            encoding: "text".to_string(),
        })
    }
}
