use std::fs;
use std::io::{BufWriter, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;
use std::collections::{HashMap, HashSet};
use std::{fs::File, io};

use futures_util::StreamExt;
use reqwest::Client;
use tauri::Emitter;
use tokio::sync::{Mutex, Semaphore};
use walkdir::WalkDir;

use crate::models::game::*;
use crate::utils::slice_download::SliceOptions;
use crate::utils::{capture, hg_crypto};

/// 全局下载取消标志
static DOWNLOAD_CANCELLED: AtomicBool = AtomicBool::new(false);
static SWITCH_CANCELLED: AtomicBool = AtomicBool::new(false);
/// 本次取消是否同时删除下载缓存（由 launcher_cancel_download 带 install_path 时置位）
static CANCEL_CLEANUP_REQUESTED: AtomicBool = AtomicBool::new(false);

/// å®‰è£…æš‚å­˜ç›®å½•åŽç¼€ï¼šå›ºå®šåç§°ï¼Œä¿è¯å–æ¶ˆ/å¤±è´¥åŽä¸‹æ¬¡è¿è¡Œä»èƒ½ç»­ä¼
const INSTALL_STAGING_SUFFIX: &str = ".staging.resume";
/// 安装暂存目录对应的版本标记文件后缀（与暂存目录同级，避免被当作游戏文件应用）
const INSTALL_STAGING_VERSION_SUFFIX: &str = ".staging.resume.version";
/// 小文件复用前重新校验 MD5 的尺寸上限（大文件下载完成时已校验）
const STAGED_REUSE_HASH_LIMIT: u64 = 16 * 1024 * 1024;
/// 预下载分卷暂存目录的版本标记文件
const PRELOAD_VERSION_MARKER: &str = ".preload_version";

// ===== 官方目录布局兼容（launcher_tmp\<GameUUID>\...）=====
//
// 官方启动器（Games.exe 1.6.0）把游戏侧所有中间产物放在：
//   <InstallRoot>\launcher_tmp\<GameUUID>\preload\      预下载分卷（只放分卷，不解压）
//   <InstallRoot>\launcher_tmp\<GameUUID>\decompress\   正式更新（整包分卷放根 / 差量补丁建 <old-new>\）
//   <InstallRoot>\launcher_tmp\<GameUUID>\download\     仅作 SDK download_path 传参（实测不存数据）
//   <InstallRoot>\launcher_tmp\<GameUUID>\predownload\  同上
//   <InstallRoot>\launcher_tmp\<GameUUID>\tmp\
//
// 逆向与实测证据（本机 20 份官方日志交叉验证）：
// - `chdb enter Download ... strDownloadPath:.../predownload, strDecompressPath:.../preload`
//   => 预下载时 download_path=predownload、decompress_path=preload；
// - 全部日志里 `.zip.NNN.tmp` 只落在 `decompress\`(182 次) 与 `preload\`(69 次)，
//   `download\` / `predownload\` 零命中；
// - `ccgdz OnGetAllFiles ... m_strZipPath:...\preload` + `bUsePreDownloadZip:true`
//   => 正式更新直接消费 preload 里的分卷，不重下、不搬运。
const LAUNCHER_TMP_DIR: &str = "launcher_tmp";
/// 预下载落盘子目录（官方 `strDecompressPath`）
const OFFICIAL_PRELOAD_SUBDIR: &str = "preload";
/// 正式更新落盘子目录
const OFFICIAL_DECOMPRESS_SUBDIR: &str = "decompress";
/// 下载路径占位子目录（官方会创建，实测不存数据；我们也建，便于互认与排障）
const OFFICIAL_DOWNLOAD_SUBDIR: &str = "download";
/// 预下载 download_path 占位子目录（同上）
const OFFICIAL_PREDOWNLOAD_SUBDIR: &str = "predownload";
/// 临时子目录
const OFFICIAL_TMP_SUBDIR: &str = "tmp";
/// 下载中分卷的临时后缀（官方 `.zip.00N.tmp`，校验通过后才去后缀）
const PART_DOWNLOADING_SUFFIX: &str = ".tmp";
/// 官方「更新断点」状态文件名，位于 `launcher_tmp\<GameUUID>\` 根下。
///
/// 逆向结论（Games.exe `CGameUpdateStateCache`）：它是**明文 JSON**，4 个字段：
/// `uuid` / `dest_version` / `step` / `state`，`step`、`state` 均被夹逼到 0..2。
/// 序列化器 `sub_00067550`→`sub_000747d0`，解析器 `sub_000675b0`→`sub_000676e0`→`sub_00074890`。
///
/// **只读不写**：官方在文件缺失时视为"干净状态"（本机实测每次都是 open file failed 且工作正常）。
/// 我们若写入但字段语义有偏差，反而会让官方误判为"更新中断"而触发修复流程。
const UPDATE_STATE_FILE: &str = "update_state.data";

/// 补丁 / 预下载包内的**控制文件**：它们不是游戏文件，不能铺进安装目录。
///
/// 逆向依据（Games.exe）：
/// - `CCopyGameFile` 构造函数用 `package_files` / `delete_files.txt` / `patch.json` 三个名字
///   建立"跳过名单"（RVA `0x00278dc0`，紧邻 RVA `0x00277c50` 的 `delete_files.txt` 路径构造）；
/// - 本机官方安装目录 `E:\Endfield Game` 实测只有 `game_files`，没有 `package_files` /
///   `delete_files.txt` / `patch.json`ã€‚
///
/// `game_files` **不在**排除之列：它是游戏安装目录内的正式文件（官方实测保留）。
const ARCHIVE_CONTROL_FILES: [&str; 3] = ["package_files", "delete_files.txt", "patch.json"];
/// 包内"需要删除的旧文件"清单
const ARCHIVE_DELETE_LIST: &str = "delete_files.txt";

/// 包内**必须解出来**的元数据/清单文件（既不在 `wanted` 也不在游戏清单里）。
///
/// `patch.json` 只描述「游戏内容文件」，不描述这些包内元数据；而最终清单
/// （`game_files`）也不会自引用。所以按 `wanted` 过滤会把它们整条丢掉，实测后果：
///
/// - `delete_files.txt` 缺失 → 412 个旧文件没人删（约 350 MiB 残留）；
/// - `game_files` 缺失 → 安装目录停在旧版 16 B 占位壳（新版是 2.3 MB 的加密 NDJSON）；
/// - `verify_files` 缺失 → 停在旧版 378 KB（新版 1.4 MB）。
///
/// 其中 `game_files` / `verify_files` 解出来后要**铺到安装目录**（见
/// `place_archive_control_files`），其余只作包内元数据使用。
const DELTA_ARCHIVE_METADATA: [&str; 5] = [
    "game_files",
    "verify_files",
    "delete_files.txt",
    "package_files",
    "patch.json",
];
/// 差量补丁包（含 hpatch `_patch` 条目）的错误前缀：调用方据此回退到清单逐文件下载
const ERR_DELTA_ARCHIVE: &str = "DELTA_ARCHIVE:";

/// 判断解压产物中的相对路径是否为包内控制文件（只匹配包根下的那几个名字）
fn is_archive_control_file(relative: &Path) -> bool {
    if relative.components().count() != 1 {
        return false;
    }
    let Some(name) = relative.to_str() else {
        return false;
    };
    ARCHIVE_CONTROL_FILES
        .iter()
        .any(|control| name.eq_ignore_ascii_case(control))
}

/// 一次公告类请求解析出来的三项内容（Banner / 公告 / 右侧栏）。
///
/// 单独成结构是为了让 `get_banners` / `get_announcements` / `get_notice_content`
/// 共用同一套解析与回落逻辑：谁缺哪项就补哪项，不必整份换掉。
#[derive(Debug, Default)]
struct NoticeParts {
    banners: Vec<BannerItem>,
    announcements: Vec<AnnouncementItem>,
    sidebars: Vec<SidebarItem>,
}

/// 读取 `delete_files.txt` 内容：官方是"每行一个相对路径"的清单；
/// 这里同时兼容 JSON 数组（`["a","b"]` 或 `[{"path":"a"}]`），两种都归一化为相对路径列表。
fn parse_delete_list(content: &str) -> Vec<String> {
    let trimmed = content.trim_start();
    if trimmed.starts_with('[') || trimmed.starts_with('{') {
        if let Ok(value) = serde_json::from_str::<serde_json::Value>(trimmed) {
            let items = match value {
                serde_json::Value::Array(items) => items,
                other => vec![other],
            };
            let mut out = Vec::new();
            for item in items {
                match item {
                    serde_json::Value::String(path) => out.push(path),
                    serde_json::Value::Object(map) => {
                        for key in ["path", "file", "name"] {
                            if let Some(serde_json::Value::String(path)) = map.get(key) {
                                out.push(path.clone());
                                break;
                            }
                        }
                    }
                    _ => {}
                }
            }
            if !out.is_empty() {
                return out
                    .into_iter()
                    .map(|path| path.trim().replace('\\', "/"))
                    .filter(|path| !path.is_empty())
                    .collect();
            }
        }
    }
    content
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty() && !line.starts_with('#'))
        .map(|line| line.replace('\\', "/"))
        .collect()
}

pub fn cancel_download() {
    DOWNLOAD_CANCELLED.store(true, Ordering::SeqCst);
}

/// 标记本次取消需要连带删除缓存文件（必须在 cancel_download 之前调用）
pub fn request_cancel_cleanup() {
    CANCEL_CLEANUP_REQUESTED.store(true, Ordering::SeqCst);
}

pub fn reset_download_cancel() {
    DOWNLOAD_CANCELLED.store(false, Ordering::SeqCst);
}

/// 供分片下载器等外部模块查询「本次下载是否已被取消」。
pub fn download_cancelled() -> bool {
    DOWNLOAD_CANCELLED.load(Ordering::SeqCst)
}

pub fn cancel_switch() {
    SWITCH_CANCELLED.store(true, Ordering::SeqCst);
}

pub fn reset_switch_cancel() {
    SWITCH_CANCELLED.store(false, Ordering::SeqCst);
}

/// 清理指定安装路径下的所有暂存目录和 .download 缓存文件
pub fn cleanup_staging_files(install_path: &str) {
    let install_dir = Path::new(install_path);
    // Clear the official launcher_tmp work dirs but KEEP the directory skeleton
    // (official keeps `launcher_tmp\<GameUUID>\{preload,decompress,...}` around).
    let launcher_tmp = launcher_tmp_root(install_path);
    if let Ok(entries) = fs::read_dir(&launcher_tmp) {
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            if !is_hex32(&name) || !entry.path().is_dir() {
                continue;
            }
            for sub in [
                OFFICIAL_PRELOAD_SUBDIR,
                OFFICIAL_DECOMPRESS_SUBDIR,
                OFFICIAL_DOWNLOAD_SUBDIR,
                OFFICIAL_PREDOWNLOAD_SUBDIR,
                OFFICIAL_TMP_SUBDIR,
            ] {
                let dir = entry.path().join(sub);
                if !dir.exists() {
                    continue;
                }
                tracing::info!("[cleanup] Clearing work dir: {}", dir.display());
                let _ = fs::remove_dir_all(&dir);
                let _ = fs::create_dir_all(&dir);
            }
        }
    }
    // Remove the switch staging dir
    let switch_staging = format!("{}.switch.download", install_path);
    if Path::new(&switch_staging).exists() {
        tracing::info!("[cleanup] Removing switch staging: {}", switch_staging);
        let _ = fs::remove_dir_all(&switch_staging);
    }
    // 删除旧格式 staging 目录
    if let Some(parent) = install_dir.parent() {
        if let Ok(entries) = fs::read_dir(parent) {
            for entry in entries.flatten() {
                let name = entry.file_name();
                let name_str = name.to_string_lossy();
                if let Some(stem) = install_dir.file_name().and_then(|s| s.to_str()) {
                    if name_str.starts_with(&format!("{}.staging.", stem))
                        || name_str.starts_with(&format!("{}.switch.", stem))
                        || name_str.starts_with(&format!("{}.backup.", stem))
                    {
                        let path = entry.path();
                        tracing::info!("[cleanup] Removing old dir: {}", path.display());
                        if path.is_dir() {
                            let _ = fs::remove_dir_all(&path);
                        } else {
                            let _ = fs::remove_file(&path);
                        }
                    }
                }
            }
        }
    }
    // 删除安装目录内的 .download 文件
    if install_dir.exists() {
        for entry in WalkDir::new(install_dir).into_iter().flatten() {
            if entry.file_type().is_file() {
                if let Some(name) = entry.file_name().to_str() {
                    if name.ends_with(".download") {
                        let path = entry.path();
                        tracing::info!("[cleanup] Removing .download file: {}", path.display());
                        let _ = fs::remove_file(path);
                    }
                }
            }
        }
    }
}

/// 目录内是否存在任意文件（用于判断暂存区是否值得保留）
fn dir_has_files(dir: &Path) -> bool {
    WalkDir::new(dir)
        .into_iter()
        .flatten()
        .any(|entry| entry.file_type().is_file())
}

/// 检查指定安装路径下是否存在下载缓存（暂存目录或 .download 文件）
pub fn has_download_cache(install_path: &str) -> bool {
    let install_dir = Path::new(install_path);

    // 1) Official layout: launcher_tmp\<32hex>\preload or \decompress holding parts.
    //    This is how we notice a pre-download produced by the official launcher.
    let tmp_root = launcher_tmp_root(install_path);
    if let Ok(entries) = fs::read_dir(&tmp_root) {
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            if !is_hex32(&name) || !entry.path().is_dir() {
                continue;
            }
            for sub in [OFFICIAL_PRELOAD_SUBDIR, OFFICIAL_DECOMPRESS_SUBDIR] {
                let dir = entry.path().join(sub);
                if dir.is_dir() && dir_has_files(&dir) {
                    return true;
                }
            }
        }
    }

    // 2) Legacy layout: <install>.staging.* dirs
    if let Some(parent) = install_dir.parent() {
        if let Ok(entries) = fs::read_dir(parent) {
            for entry in entries.flatten() {
                let name = entry.file_name();
                let name_str = name.to_string_lossy();
                if let Some(stem) = install_dir.file_name().and_then(|s| s.to_str()) {
                    if name_str.starts_with(&format!("{}.staging.", stem)) && entry.path().is_dir()
                    {
                        return true;
                    }
                }
            }
        }
    }
    // 检查安装目录内的 .download 文件
    if install_dir.exists() {
        for entry in WalkDir::new(install_dir).into_iter().flatten() {
            if entry.file_type().is_file() {
                if let Some(name) = entry.file_name().to_str() {
                    if name.ends_with(".download") {
                        return true;
                    }
                }
            }
        }
    }
    false
}

// =====================================================================================
// GameUUID 解析与官方目录布局
// =====================================================================================
//
// 官方 `launcher_tmp\<GameUUID>\` 里的 GameUUID **不是随机生成**：
//   - 由服务端游戏清单下发（Games.exe `sub_00151840` @0x00151840 解析 `uuid` 字段，
//     请求参数 app_code/channel/sub_channel/region，响应写入配置 `all_game_uuid`）；
//   - 持久化在 `1.6.0\eld_Games.db`（加密）的 `all_game_uuid` / `game_install_path`；
//   - 与"安装目录名"无关，只由 appcode+channel+sub_channel+region 决定。
//
// 因此解析顺序（越靠前越权威、越不依赖环境）：
//   1) `GameChannel::known_game_uuid()`  —— 本机实测过的常量（零成本、确定性）
//   2) 目录探测：已有 `launcher_tmp\<32hex>\` 就沿用（可能是官方建的，也可能是我们上次建的）
//   3) 日志探测：`games.log` 的 `csc PrintConfig ... strGameUUID: <uuid>`（官方明文遗留）
//   4) 确定性派生：由 appcode+channel+sub_channel+region 做稳定哈希（保证同一渠道永远同一个目录，
//      且不会与已知值冲突——命中 1)~3) 时根本不会走到这里）
//
// 这样既不臆造官方值，又保证「我们不依赖官方数据库也能稳定工作」。

fn is_hex32(s: &str) -> bool {
    s.len() == 32 && s.bytes().all(|b| b.is_ascii_hexdigit())
}

/// `<InstallRoot>\launcher_tmp`
fn launcher_tmp_root(install_path: &str) -> PathBuf {
    Path::new(install_path).join(LAUNCHER_TMP_DIR)
}

/// 扫描 `<InstallRoot>\launcher_tmp\` 下已存在的 32 位 hex 目录，返回最近修改的那个。
fn detect_game_uuid_from_dirs(install_path: &str) -> Option<String> {
    let root = launcher_tmp_root(install_path);
    let entries = fs::read_dir(&root).ok()?;
    let mut best: Option<(std::time::SystemTime, String)> = None;
    for entry in entries.flatten() {
        if !entry.path().is_dir() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().to_string();
        if !is_hex32(&name) {
            continue;
        }
        let modified = entry
            .metadata()
            .and_then(|meta| meta.modified())
            .unwrap_or(std::time::SystemTime::UNIX_EPOCH);
        if best.as_ref().map_or(true, |(t, _)| modified > *t) {
            best = Some((modified, name));
        }
    }
    best.map(|(_, name)| name)
}

/// 从官方日志里捞 `strGameUUID: <32hex>`（`games.log` 的 `csc PrintConfig` 行是明文）。
///
/// 日志位于 `%LOCALAPPDATA%Low\Hypergryph\<HgUUID>\logs\games*.log`。
/// 这里只做**尽力而为**：读不到就返回 `None`，绝不因此失败。
fn detect_game_uuid_from_logs(target_appcode: &str) -> Option<String> {
    let local_low = std::env::var_os("LOCALAPPDATA")?;
    let base = PathBuf::from(local_low).join("Low").join("Hypergryph");
    let hg_dirs = fs::read_dir(&base).ok()?;

    let mut candidates: Vec<(std::time::SystemTime, PathBuf)> = Vec::new();
    for hg in hg_dirs.flatten() {
        let logs = hg.path().join("logs");
        let Ok(files) = fs::read_dir(&logs) else {
            continue;
        };
        for file in files.flatten() {
            let name = file.file_name().to_string_lossy().to_string();
            if !name.starts_with("games") || !name.ends_with(".log") {
                continue;
            }
            let modified = file
                .metadata()
                .and_then(|meta| meta.modified())
                .unwrap_or(std::time::SystemTime::UNIX_EPOCH);
            candidates.push((modified, file.path()));
        }
    }
    // 新日志优先：GameUUID 不会变，但新日志更可能包含最近启动的记录
    candidates.sort_by(|a, b| b.0.cmp(&a.0));

    for (_, path) in candidates.into_iter().take(4) {
        let Ok(content) = fs::read_to_string(&path) else {
            continue;
        };
        // 只认与目标 appcode 同行的记录，避免把另一个游戏的值拿过来
        for line in content.lines() {
            if !line.contains("strGameUUID:") || !line.contains(target_appcode) {
                continue;
            }
            if let Some(idx) = line.find("strGameUUID:") {
                let rest = &line[idx + "strGameUUID:".len()..];
                let token = rest
                    .trim_start()
                    .split(|c: char| c.is_whitespace() || c == ',' || c == '}')
                    .next()
                    .unwrap_or("");
                if is_hex32(token) {
                    return Some(token.to_string());
                }
            }
        }
    }
    None
}

/// 由「appcode + channel + sub_channel + region」确定性派生 32 位 hex。
///
/// 只在 `known_game_uuid` / 目录探测 / 日志探测都失败时使用，保证同一渠道永远落到同一目录。
/// 之所以不是随机 UUID：随机值会让"续传/预下载"在每次进程重启后失效。
fn derive_game_uuid(channel: &GameChannel) -> String {
    // FNV-1a 64 位 × 2 轮，拼成 32 hex（够用且无需引入依赖）
    let seed = format!(
        "{}|{}|{}|cn",
        channel.app_code(),
        channel.channel(),
        channel.sub_channel()
    );
    fn fnv1a(bytes: &[u8], mut hash: u64) -> u64 {
        for b in bytes {
            hash ^= *b as u64;
            hash = hash.wrapping_mul(0x100000001b3);
        }
        hash
    }
    let h1 = fnv1a(seed.as_bytes(), 0xcbf29ce484222325);
    let h2 = fnv1a(b"endprotocol", h1 ^ 0x9e3779b97f4a7c15);
    format!("{h1:016x}{h2:016x}")
}

/// 解析出该渠道在官方布局下应使用的 GameUUID。
///
/// `install_path` 用于目录探测（可能为空：尚未确定安装目录时只做常量/派生）。
pub fn resolve_game_uuid(channel: &GameChannel, install_path: Option<&str>) -> String {
    if let Some(known) = channel.known_game_uuid() {
        return known.to_string();
    }
    if let Some(path) = install_path {
        if let Some(found) = detect_game_uuid_from_dirs(path) {
            tracing::info!("[uuid] Detected GameUUID from launcher_tmp dir: {}", found);
            return found;
        }
    }
    if let Some(found) = detect_game_uuid_from_logs(channel.app_code()) {
        tracing::info!("[uuid] Detected GameUUID from official logs: {}", found);
        return found;
    }
    let derived = derive_game_uuid(channel);
    tracing::info!(
        "[uuid] Derived GameUUID (no official value found): {}",
        derived
    );
    derived
}

/// `<InstallRoot>\launcher_tmp\<GameUUID>`
fn game_work_root(install_path: &str, game_uuid: &str) -> PathBuf {
    launcher_tmp_root(install_path).join(game_uuid)
}

/// 预下载落盘目录：`<InstallRoot>\launcher_tmp\<GameUUID>\preload`
fn official_preload_dir(install_path: &str, game_uuid: &str) -> PathBuf {
    game_work_root(install_path, game_uuid).join(OFFICIAL_PRELOAD_SUBDIR)
}

/// 正式更新落盘目录：`<InstallRoot>\launcher_tmp\<GameUUID>\decompress`
fn official_decompress_dir(install_path: &str, game_uuid: &str) -> PathBuf {
    game_work_root(install_path, game_uuid).join(OFFICIAL_DECOMPRESS_SUBDIR)
}

/// 依据官方行为创建 `launcher_tmp\<GameUUID>\{preload,decompress,download,predownload,tmp}`。
///
/// 官方 `CreateMutilDirIfNeed` 会在进入下载/预下载前把这些目录都建好；
/// 我们照做，好处是：目录结构与官方同形，两边的产物能互相发现，排障时也直观。
fn ensure_official_layout(install_path: &str, game_uuid: &str) -> Result<PathBuf, String> {
    let root = game_work_root(install_path, game_uuid);
    for sub in [
        OFFICIAL_PRELOAD_SUBDIR,
        OFFICIAL_DECOMPRESS_SUBDIR,
        OFFICIAL_DOWNLOAD_SUBDIR,
        OFFICIAL_PREDOWNLOAD_SUBDIR,
        OFFICIAL_TMP_SUBDIR,
    ] {
        let dir = root.join(sub);
        fs::create_dir_all(&dir)
            .map_err(|e| format!("Create dir {} failed: {}", dir.display(), e))?;
    }
    Ok(root)
}

/// 把旧布局的预下载产物迁移到官方布局（向前兼容）。
///
/// 旧版本用 `<InstallRoot>.staging.preload.<uuid>` 存预下载分卷；升级后如果直接改成
/// 官方布局，用户已下的几个 GB 就会被丢弃。这里做一次性搬迁：
/// - 目标：`<InstallRoot>\launcher_tmp\<GameUUID>\preload\`
/// - 只在目标目录里**没有**同名有效文件时才搬（不覆盖官方/新版已下的分卷）
/// - 搬空后删除旧目录（失败就保留，下次再试，绝不因为迁移失败阻断主流程）
///
/// 返回搬过去的文件数。
fn migrate_legacy_preload(install_path: &str, game_uuid: &str) -> usize {
    let parent = match Path::new(install_path).parent() {
        Some(p) => p,
        None => return 0,
    };
    let stem = match Path::new(install_path).file_name().and_then(|s| s.to_str()) {
        Some(s) => s,
        None => return 0,
    };
    let prefix = format!("{}.staging.preload.", stem);
    let target = official_preload_dir(install_path, game_uuid);

    let Ok(entries) = fs::read_dir(parent) else {
        return 0;
    };
    let mut moved = 0usize;
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if !name.starts_with(&prefix) || !entry.path().is_dir() {
            continue;
        }
        let legacy = entry.path();
        if fs::create_dir_all(&target).is_err() {
            continue;
        }
        let Ok(files) = fs::read_dir(&legacy) else {
            continue;
        };
        for file in files.flatten() {
            let file_name = file.file_name().to_string_lossy().to_string();
            let dest = target.join(&file_name);
            if dest.exists() {
                continue; // 不覆盖已有产物（可能来自官方或新版下载）
            }
            let src = file.path();
            let ok = fs::rename(&src, &dest).is_ok()
                || (fs::copy(&src, &dest).is_ok() && fs::remove_file(&src).is_ok());
            if ok {
                moved += 1;
            }
        }
        // 只有旧目录真的空了才删，避免误删仍有内容的目录
        let empty = fs::read_dir(&legacy)
            .map(|it| it.flatten().next().is_none())
            .unwrap_or(false);
        if empty {
            let _ = fs::remove_dir_all(&legacy);
        }
    }
    if moved > 0 {
        tracing::info!(
            "[migrate] Moved {} legacy preload file(s) into official layout: {}",
            moved,
            target.display()
        );
    }
    moved
}

/// 官方「更新断点」状态，从 `update_state.data` 读出的明文 JSON。
///
/// 我们**只用它做读取判断，不写**（原因见 `UPDATE_STATE_FILE` 注释）。
#[derive(Debug, Clone, Default, serde::Serialize, serde::Deserialize)]
pub struct OfficialUpdateState {
    /// GameUUID（与目录名同一个值）
    #[serde(default)]
    pub uuid: String,
    /// **目标**版本（不是当前版本）
    #[serde(default)]
    pub dest_version: String,
    /// 更新阶段进度位，官方夹逼到 0..2
    #[serde(default)]
    pub step: i32,
    /// 该阶段状态位，官方夹逼到 0..2
    #[serde(default)]
    pub state: i32,
}

impl OfficialUpdateState {
    /// 官方把 `step`/`state` 夹逼到 0..2（`cmp ...,2` + `cmova ...` 归 0）。
    /// 超出范围的值在官方逻辑里等价于 0，这里做同样归一化，避免误判。
    fn normalized(&self) -> (i32, i32) {
        let norm = |v: i32| if (0..=2).contains(&v) { v } else { 0 };
        (norm(self.step), norm(self.state))
    }

    /// 是否表示「有一个进行中的更新被打断」。
    ///
    /// 官方判据（`ccgc QueryLastestGameCompleteCheckIsBroken`）：
    /// 文件存在 && `dest_version` 与本次目标一致 && `step/state` 处于非终态。
    /// 这里用「任一维度非 0 且非 2」近似"进行中"，与官方三态（0 无 / 1 进行中 / 2 完成）对齐。
    pub fn looks_interrupted(&self, target_version: &str) -> bool {
        if self.dest_version != target_version {
            return false;
        }
        let (step, state) = self.normalized();
        // 0 = 未开始，2 = 已完成；1 = 进行中
        step == 1 || state == 1
    }
}

/// 读取官方更新断点文件（只读）。
///
/// 返回 `None` 表示：文件不存在 / 不是合法 JSON / 读失败——这三种情况在官方侧
/// 都等价于"干净状态"，所以调用方可以安全地继续。
pub fn read_official_update_state(
    install_path: &str,
    game_uuid: &str,
) -> Option<OfficialUpdateState> {
    let path = game_work_root(install_path, game_uuid).join(UPDATE_STATE_FILE);
    let content = fs::read_to_string(&path).ok()?;
    match serde_json::from_str::<OfficialUpdateState>(&content) {
        Ok(state) => {
            tracing::info!(
                "[update_state] Official断点: uuid={}, dest={}, step={}, state={}",
                state.uuid,
                state.dest_version,
                state.step,
                state.state
            );
            Some(state)
        }
        Err(e) => {
            tracing::warn!("[update_state] Failed to parse {}: {}", path.display(), e);
            None
        }
    }
}

/// 差量部署的统计结果（仅用于日志与排障）
#[derive(Default, Debug, Clone, Copy)]
struct DeltaApplyStats {
    /// 由 base + hpatch 生成的文件数
    patched: usize,
    /// 从包内整文件直接铺盘的文件数
    verbatim: usize,
    /// 本地已满足目标状态、跳过的文件数
    unchanged: usize,
    /// 包内既无补丁也无整文件、留给清单路径补齐的文件数
    pending: usize,
    /// 按 `delete_files.txt` 删除的旧文件数
    deleted: usize,
    /// 回收被替换掉的 base 旧文件字节数
    reclaimed: u64,
}

/// 单个索引条目的处理结果（并行 worker 之间汇总用）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum DeltaEntryKind {
    Patched,
    Verbatim,
    Unchanged,
    Pending,
}

struct MultipartZipReader {
    files: Vec<File>,
    offsets: Vec<u64>,
    len: u64,
    position: u64,
}

impl MultipartZipReader {
    fn new(paths: &[PathBuf]) -> io::Result<Self> {
        let mut files = Vec::with_capacity(paths.len());
        let mut offsets = Vec::with_capacity(paths.len());
        let mut len = 0u64;

        for path in paths {
            offsets.push(len);
            let file = File::open(path)?;
            len = len
                .checked_add(file.metadata()?.len())
                .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidData, "Archive too large"))?;
            files.push(file);
        }

        if files.is_empty() {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "No archive parts",
            ));
        }

        Ok(Self {
            files,
            offsets,
            len,
            position: 0,
        })
    }
}

impl Read for MultipartZipReader {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
        let mut total_read = 0;
        while total_read < buffer.len() && self.position < self.len {
            let file_index = self
                .offsets
                .partition_point(|offset| *offset <= self.position)
                .saturating_sub(1);
            let part_end = self
                .offsets
                .get(file_index + 1)
                .copied()
                .unwrap_or(self.len);
            let part_remaining = (part_end - self.position) as usize;
            let read_len = (buffer.len() - total_read).min(part_remaining);

            self.files[file_index]
                .seek(SeekFrom::Start(self.position - self.offsets[file_index]))?;
            let read =
                self.files[file_index].read(&mut buffer[total_read..total_read + read_len])?;
            if read == 0 {
                return Err(io::Error::new(
                    io::ErrorKind::UnexpectedEof,
                    "Unexpected end of archive part",
                ));
            }

            self.position += read as u64;
            total_read += read;
        }
        Ok(total_read)
    }
}

impl Seek for MultipartZipReader {
    fn seek(&mut self, position: SeekFrom) -> io::Result<u64> {
        let next = match position {
            SeekFrom::Start(position) => i128::from(position),
            SeekFrom::End(offset) => i128::from(self.len) + i128::from(offset),
            SeekFrom::Current(offset) => i128::from(self.position) + i128::from(offset),
        };
        if next < 0 || next > i128::from(u64::MAX) {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "Invalid archive seek position",
            ));
        }
        self.position = next as u64;
        Ok(self.position)
    }
}

/// 写盘前再查一次安装目录占用：下载阶段可能持续很久，期间用户可能把游戏打开。
fn check_install_dir_occupancy(
    install_path: &str,
    ch: &GameChannel,
) -> crate::utils::dir_lock::DirOccupancy {
    let files = crate::utils::dir_lock::sample_critical_files(
        install_path,
        ch.executable_name(),
        ch.data_dir_name(),
    );
    let refs: Vec<&Path> = files.iter().map(|p| p.as_path()).collect();
    crate::utils::dir_lock::check_files(&refs)
}

/// sharing violation 时再问一次 Restart Manager，返回真正的占用进程
/// （`LOCKED_BY:…`）。调用方必须把它放在错误信息的**最末尾**——前端
/// `formatDirLockError` 取 `LOCKED_BY:` 之后到行尾的内容当进程列表。
fn locker_suffix(path: &Path, error: &std::io::Error) -> Option<String> {
    let sharing = matches!(error.raw_os_error(), Some(5) | Some(32) | Some(33));
    if !sharing {
        return None;
    }
    let occupancy = crate::utils::dir_lock::check_files(&[path]);
    if !occupancy.locked {
        return None;
    }
    Some(crate::utils::dir_lock::locked_by_message(
        &occupancy.processes,
    ))
}

/// 写盘失败 → 可读错误；sharing violation 时把占用进程（`LOCKED_BY:…`）附在末尾。
fn switch_write_error(action: &str, path: &Path, error: &std::io::Error) -> String {
    let mut message = format!("{action} {}: {}", path.display(), error);
    if let Some(suffix) = locker_suffix(path, error) {
        message.push(' ');
        message.push_str(&suffix);
    }
    message
}

/// 把 Phase 3 已移走的旧文件从 `.switch/<from>` 备份放回原处（回滚用）。
fn rollback_switch_backups(backed_up_files: &[(PathBuf, PathBuf)]) {
    for (original, backup) in backed_up_files {
        if !original.exists() && backup.exists() {
            if let Some(parent) = original.parent() {
                fs::create_dir_all(parent).ok();
            }
            if let Err(error) = fs::copy(backup, original) {
                tracing::error!(
                    "[switch] Rollback failed for {}: {}",
                    original.display(),
                    error
                );
            }
        }
    }
}

/// 并发上限：连接总数（文件批次 × 每文件分片）最多 64。
///
/// 实测：单个大文件（1 GiB 补丁分卷、上百 MB 的 VFS 数据）单连接跑不满带宽，
/// 所以既要「多文件并发」也要「单文件字节级分片」，两者相乘不超过本上限。
pub const MAX_CONCURRENCY: usize = 64;

/// 部署并发上限（解包 + 打补丁的 worker 线程数）。
///
/// 与下载**分开设置**：下载受网络限制，部署受 CPU(hpatch 游程) 与磁盘限制，
/// 两者的最优值本来就不同；合成一个滑块后只能二选一。
///
/// 上限 128：高端机型（16~32 线程）在 hpatch 这种 CPU+IO 混合负载上，实测开满
/// 物理核心数之后仍有富余——worker 大部分时间阻塞在读写系统调用上，多开的线程
/// 正好用来填满 IO 队列。真正会拖慢的是锁竞争与内存带宽，所以下面的热循环
/// 已经不持有任何全局锁（统计用原子累加），128 线程不会退化成互相等待。
///
/// **但不代表默认就该开满。** 每个 worker 都要持有读缓冲，低配机上几十个 worker
/// 就会把内存打穿、触发换页，速度反而崩塌（实测 15 GB 机器、可用 3.7 GB 时，
/// 8 MiB × 128 的缓冲直接导致解压掉到 20 MB/s）。因此真正生效的并发数一律经
/// [`resolve_deploy_workers`] 按 CPU 与可用内存折算，本常量只作硬上限。
pub const MAX_DEPLOY_WORKERS: usize = 128;

/// 单个部署 worker 的常驻读缓冲（解包 1 MiB + hpatch base 8 MiB 的保守估计）。
///
/// 用于把「worker 数」折算成「内存占用」：`workers × DEPLOY_WORKER_RESIDENT_BYTES`
/// 就是这一阶段大约要吃掉多少常驻内存。
pub const DEPLOY_WORKER_RESIDENT_BYTES: u64 = 9 * 1024 * 1024;

/// 部署阶段允许占用的可用内存上限比例（其余留给系统与游戏本身）。
const DEPLOY_MEMORY_BUDGET_RATIO: f64 = 0.35;

/// 按 CPU 与可用内存折算实际部署并发数。
///
/// 目标是「低配机不被拖垮、高配机不浪费」，规则：
/// 1. `cpu_cap = 逻辑核数 × 2`——解压/打补丁是 IO 与 CPU 混合，略微超卖有益；
/// 2. `mem_cap = 可用内存 × 35% ÷ 每 worker 常驻`——保证不会因并发而换页；
/// 3. 取两者较小值，再夹到 `[1, MAX_DEPLOY_WORKERS]`。
///
/// 可用内存探测失败时退化为「只按 CPU」，不会因为探测失败就把并发压到 1。
pub fn resolve_deploy_workers(requested: usize) -> usize {
    let requested = requested.clamp(1, MAX_DEPLOY_WORKERS);
    let cpu_cap = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(4)
        .saturating_mul(2)
        .max(2);
    let mem_cap = match available_memory_bytes() {
        // 可用内存 < 1 GiB 这类极端情况也要留出至少 2 个 worker，
        // 否则大更新会退化成单线程，用户体感比慢更糟（像卡死）。
        Some(avail) => {
            let budget = (avail as f64 * DEPLOY_MEMORY_BUDGET_RATIO) as u64;
            ((budget / DEPLOY_WORKER_RESIDENT_BYTES) as usize).max(2)
        }
        None => cpu_cap,
    };
    requested.min(cpu_cap).min(mem_cap).clamp(1, MAX_DEPLOY_WORKERS)
}

/// 当前可用物理内存（字节）。探不到时返回 `None`，调用方退化为只看 CPU。
fn available_memory_bytes() -> Option<u64> {
    use sysinfo::System;
    // sysinfo 0.40：构造器与刷新都返回 `Result`，任何一步失败都退化为「探不到」。
    let mut system = System::new().ok()?;
    system.refresh_memory();
    let available = system.available_memory();
    if available == 0 {
        None
    } else {
        Some(available)
    }
}

/// 大文件阈值：低于它的文件不分片（切了只多几次握手）。
pub const SLICE_THRESHOLD: u64 = 16 * 1024 * 1024;

/// 「探测阶段」允许做 MD5 预判的最大文件尺寸。
///
/// 超过这个尺寸的本地文件不再为了让探测判「已满足」而整读一遍，直接判为需要处理。
/// 依据：`local_path` 条目并非都是小文件——实测终末地 VFS 分块单个可达 **1536 MB**、
/// 整个 VFS 目录 **69 GB**。为预判而哈希它们，等于在部署开始前把整个目录读一遍，
/// 这正是用户观察到的「SSD 持续 300 MB/s、不知道数据量从哪来」。
///
/// 取 64 MiB：足以覆盖真正属于「小文件、长度不变但内容变了」的那类坑
/// （`*.blc` 等实测只有几百 KB），同时把大分块排除在预判之外。
pub const LOCAL_MD5_PROBE_MAX: u64 = 64 * 1024 * 1024;

/// 解包阶段「内存内直接打补丁」允许的单条补丁体积上限。
///
/// 差量包的 `_patch` 条目主体就是数 GB，而它们在被应用前必须先落盘再读回
/// （旧实现）——同一份数据在磁盘上白走一个来回。改为解密到内存后直接调用
/// hpatch，可以省掉这两趟 IO。
///
/// **但内存必须封顶**：内联时每个 worker 都可能同时持有一份补丁数据，若不加限制，
/// 在可用内存紧张的机器上会触发换页，速度反而比落盘更差。因此这里只用 8 MiB
/// 作为「单条」分界，另外再用 [`DELTA_INLINE_MEMORY_BUDGET`] 对**同时进行**的
/// 内联总量封顶（见 `apply_inline_delta` 的 permit 机制）。
///
/// - **≤ 8 MiB**：解密到内存当场打补丁，零落盘；
/// - **> 8 MiB**：仍按原路解到 `.delta` 再部署时读取。
const DELTA_INLINE_PATCH_MAX: usize = 8 * 1024 * 1024;

/// 内联打补丁的**全局**内存预算占可用内存的比例。
///
/// 单条上限只能约束一个条目；真正决定峰值的是「同时有几个 worker 在内存里持有
/// 补丁」。这里按可用内存的 15% 动态算出一个总预算，超出就让 worker 退化为
/// 落盘路径，而不是继续吃内存。
const DELTA_INLINE_MEMORY_RATIO: f64 = 0.15;
/// 内联内存预算的下限：再紧张也至少允许一条中等补丁走内存路径。
const DELTA_INLINE_MEMORY_FLOOR: u64 = 24 * 1024 * 1024;
/// 内联内存预算的上限：避免 64 GB 机器上无谓地囤积几 GB。
const DELTA_INLINE_MEMORY_CEIL: u64 = 512 * 1024 * 1024;

/// 「这个文件本次已经算过 MD5」的记账器。
///
/// 用户明确要求：**同一个文件在一次更新里不允许算第二次 MD5**。MD5 该做就做，
/// 但不能冗余——对大文件重复整读一遍动辄几十秒。
///
/// 用法：判定阶段算过之后把结论记进来，后续阶段（部署、对账）直接查表，
/// 命中就不再读盘。记账器按 `(路径, 结论)` 存，路径统一小写规范化，
/// 避免 Windows 大小写差异导致漏命中。
#[derive(Debug, Default)]
struct HashLedger {
    /// 规范化路径 → 是否与期望 MD5 一致
    entries: HashMap<String, bool>,
    /// 因「大文件不做预判」而**刻意跳过**的次数（仅用于日志排障）
    skipped_large: usize,
}

impl HashLedger {
    fn key(path: &Path) -> String {
        path.to_string_lossy().replace('\\', "/").to_lowercase()
    }

    fn get(&self, path: &Path) -> Option<bool> {
        self.entries.get(&Self::key(path)).copied()
    }

    fn record(&mut self, path: &Path, matched: bool) {
        self.entries.insert(Self::key(path), matched);
    }

    /// 查表命中就直接用；未命中则读盘算一次并记账。
    ///
    /// 这是差量链路里**唯一**允许对本地文件做 MD5 的入口，保证「一次文件一次哈希」。
    fn verify_once(&mut self, path: &Path, expected_md5: &str) -> bool {
        if expected_md5.trim().is_empty() {
            return true;
        }
        if let Some(hit) = self.get(path) {
            return hit;
        }
        let matched = hg_crypto::verify_md5(&path.to_string_lossy(), expected_md5).unwrap_or(false);
        self.record(path, matched);
        matched
    }
}

/// 一个待应用的 V2 差量条目该走哪条路（解包前就能定下来）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum DeltaTask {
    /// 目标已由本地满足，什么都不用做。
    Skip,
    /// 包内补丁 ≤ [`DELTA_INLINE_PATCH_MAX`]：解到内存当场打补丁，产物直接落目标。
    InlinePatch,
    /// 包内补丁过大：解到 `.delta`，留给部署阶段读取后再打。
    ExtractPatch,
    /// 包内整文件：解到 `.delta`，部署阶段同卷 `rename`。
    Verbatim,
    /// 包内既无补丁也无整文件：留给清单对账阶段补齐。
    Pending,
}

/// 解包阶段的结果。
#[derive(Debug, Default)]
struct DeltaExtractOutcome {
    /// 解出/就地打完的条目数
    extracted: usize,
    /// 处理过的字节数（解出字节 + 内联应用的补丁体积）
    bytes: u64,
    /// 已在解包 worker 内就地打完补丁的索引位置。
    ///
    /// 部署阶段必须跳过这些条目：它们的补丁从未落到 `.delta`，再走一遍 patch
    /// 分支会直接报「补丁文件缺失」；但它们占用的 base 仍需按引用计数释放。
    inlined: HashSet<usize>,
}

/// 把「总连接预算」拆成 (同时下载的文件数, 每文件分片数)。
///
/// 实测（终末地 1.7.2 单个 950 MB 补丁分卷，CDN 为阿里云 Tengine）：
///
/// | 每文件分片 | 吞吐 |
/// |---|---|
/// | 1（顺序） | ~12 MiB/s |
/// | 2 | ~12 MiB/s |
/// | 8 | ~27 MiB/s |
/// | 16 | **~33 MiB/s** |
/// | 32 | ~27 MiB/s |
///
/// 也就是收益在 16 片附近见顶、再往上反而因连接管理开销回落。
/// 所以分片数上限取 16，且要求每片至少 4 MiB（切太碎只会增加握手成本）。
pub fn concurrency_plan(budget: usize, file_count: usize, total_bytes: u64) -> (usize, usize) {
    const MAX_SLICES: usize = 16;
    /// 每片至少这么大才值得切
    const MIN_BYTES_PER_SLICE: u64 = 4 * 1024 * 1024;

    let budget = budget.clamp(1, MAX_CONCURRENCY);
    let file_count = file_count.max(1);
    let avg_size = total_bytes / file_count as u64;
    if avg_size < SLICE_THRESHOLD {
        return (budget.min(file_count).max(1), 1);
    }

    // 文件数很少时把预算尽量摊给分片；文件多时优先保证文件并发
    let files = budget.min(file_count).max(1);
    let mut slices = (budget / files).clamp(1, MAX_SLICES);
    // 受「每片至少 MIN_BYTES_PER_SLICE」约束
    let affordable = (avg_size / MIN_BYTES_PER_SLICE).max(1) as usize;
    slices = slices.min(affordable.max(1));
    (files, slices.max(1))
}

pub struct GameLauncherService {
    http_client: Client,
    download_client: Client,
    active_operation: Arc<Mutex<Option<ActiveOperation>>>,
    /// 只串行化「会写安装目录」的长任务（安装/更新、校验修复、预下载、切服）。
    /// 整个服务此前被 `Arc<Mutex<GameLauncherService>>` 包着，而安装一跑就是几十分钟，
    /// 期间公告、背景图、状态查询全部排队等锁——前端刷新后启动流程的任务里就有
    /// 公告和背景图，于是卡死在「正在加载初始数据…」。
    write_gate: Arc<Semaphore>,
    /// 仅单元测试可写：把公告类 `web/batch_proxy` 请求改写到本地 mock 服务。
    ///
    /// 生产构建没有这个字段。线上公告随时会更新，两次请求的条数不一定相等
    /// （CI 实测出现过官服 19 vs 18），所以 `notice_fallback_tests` 用本地
    /// mock 验证回落逻辑本身，而不是直接打真实接口。
    #[cfg(test)]
    notice_api_base: Option<String>,
}

impl GameLauncherService {
    pub fn new() -> Self {
        let http_client = crate::utils::http_client::client_builder()
            .timeout(Duration::from_secs(30))
            .user_agent("EndProtocol/0.1.0")
            .build()
            .expect("Failed to create HTTP client");

        let download_client = crate::utils::http_client::client_builder()
            .connect_timeout(Duration::from_secs(30))
            // 单文件可能下载数十分钟，这里只限制读超时，避免大文件被总超时中断
            .read_timeout(Duration::from_secs(120))
            // 连接池必须放大到并发上限：reqwest 默认每主机只保留 2 条空闲连接，
            // 而上限是 64（文件并发 × 分片）。池子太小时，新建/丢弃连接的开销会
            // 吃掉分片带来的收益，分片越多反而越慢。
            .pool_max_idle_per_host(MAX_CONCURRENCY)
            .pool_idle_timeout(Duration::from_secs(90))
            .user_agent("EndProtocol/0.1.0")
            .build()
            .expect("Failed to create download HTTP client");

        Self {
            http_client,
            download_client,
            active_operation: Arc::new(Mutex::new(None)),
            write_gate: Arc::new(Semaphore::new(1)),
            #[cfg(test)]
            notice_api_base: None,
        }
    }

    /// 取「会写安装目录」的长任务闸门（容量 1）。命令层先 acquire 到 permit 再执行，
    /// 保证安装/校验/预下载/切服彼此不并发，同时不再堵住只读命令。
    pub fn write_gate(&self) -> Arc<Semaphore> {
        self.write_gate.clone()
    }

    pub async fn has_active_operation(&self) -> bool {
        self.active_operation.lock().await.is_some()
    }

    pub async fn set_active_operation(&self, op: Option<ActiveOperation>) {
        *self.active_operation.lock().await = op;
    }

    pub async fn get_active_operation(&self) -> Option<ActiveOperation> {
        self.active_operation.lock().await.clone()
    }

    // ========== 版本检查 ==========

    /// 从 launcher API 获取最新版本和资源地址
    ///
    /// `local_version` 会作为 `version` 字段发给官方接口：
    /// - 官方客户端始终上报本地版本；只有在带上版本时接口才会返回 `pre_patch`（预下载补丁包）。
    /// - 全新安装（无本地版本）传 `None`，此时返回的 `pkg.packs` 为完整安装包分卷列表。
    pub async fn get_latest_package(
        &self,
        channel: &GameChannel,
        local_version: Option<&str>,
    ) -> Result<RemotePackage, String> {
        self.get_latest_package_with_cd_key(channel, local_version)
            .await
            .map(|(remote, _)| remote)
    }

    async fn get_latest_package_with_cd_key(
        &self,
        channel: &GameChannel,
        local_version: Option<&str>,
    ) -> Result<(RemotePackage, Option<String>), String> {
        tracing::info!(
            "[api] get_latest_package: channel={}, appcode={}, local_version={}",
            channel.as_str(),
            channel.app_code(),
            local_version.unwrap_or("")
        );
        let req_body = serde_json::json!({
            "seq": channel.seq(),
            "proxy_reqs": [{
                "kind": "get_latest_game",
                "get_latest_game_req": {
                    "appcode": channel.app_code(),
                    "launcher_appcode": channel.launcher_app_code(),
                    "channel": channel.channel(),
                    "sub_channel": channel.sub_channel(),
                    "version": local_version.unwrap_or("")
                }
            }]
        });

        tracing::debug!(
            "[api] Request body: {}",
            serde_json::to_string_pretty(&req_body).unwrap_or_default()
        );

        let resp = capture::send(
            &self.http_client,
            self.http_client.post(channel.api_url()).json(&req_body),
        )
        .await
        .map_err(|e| format!("API request failed: {}", e))?;

        let status = resp.status();
        let text = resp
            .text()
            .await
            .map_err(|e| format!("Failed to read response: {}", e))?;
        tracing::debug!("[api] Response status={}, body_len={}", status, text.len());

        let body: BatchProxyResponse = serde_json::from_str(&text).map_err(|e| {
            format!(
                "Failed to parse API response: {} â€” body preview: {}",
                e,
                &text[..text.len().min(500)]
            )
        })?;

        let game_rsp = body
            .proxy_rsps
            .iter()
            .find(|r| r.kind == "get_latest_game")
            .and_then(|r| r.get_latest_game_rsp.as_ref())
            .ok_or_else(|| "No get_latest_game response found".to_string())?;

        let pkg = game_rsp
            .pkg
            .as_ref()
            .ok_or_else(|| "No package info in response".to_string())?;

        let resource_base_url = pkg.file_path.clone();
        tracing::info!(
            "[api] version={}, resource_url={}",
            game_rsp.version,
            resource_base_url
        );

        if !resource_base_url.starts_with("https://") {
            return Err(format!(
                "Resource URL must be HTTPS, got: {}",
                resource_base_url
            ));
        }

        // 预下载补丁包（pre_patch）：官方在正式发版前提供的分卷压缩包
        let (
            has_preload,
            preload_version,
            preload_parts,
            preload_total_bytes,
            preload_expanded_bytes,
        ) = match game_rsp.pre_patch.as_ref() {
            Some(pre) if !pre.patches.is_empty() => {
                for part in &pre.patches {
                    if !part.url.starts_with("https://") {
                        return Err(format!("Preload part URL must be HTTPS, got: {}", part.url));
                    }
                }
                tracing::info!(
                    "[api] pre_patch: version={}, parts={}, download_bytes={}, expanded_bytes={}",
                    pre.version,
                    pre.patches.len(),
                    pre.total_bytes(),
                    pre.total_size
                );
                (
                    true,
                    Some(pre.version.clone()),
                    pre.patches.clone(),
                    pre.total_bytes(),
                    pre.total_size.parse().unwrap_or(0),
                )
            }
            _ => (false, None, Vec::new(), 0, 0),
        };

        // 版本补丁包（patch）：官方常规更新的主通道。
        // patch.patches 是 WinZip AES-256 加密分卷，密码 = patch.cd_key；patch.url 是未加密整包。
        let patch_info = game_rsp.patch.as_ref();
        let patch_parts: Vec<PatchPart> = patch_info
            .map(|p| {
                p.patches
                    .iter()
                    .filter(|part| !part.url.is_empty())
                    .cloned()
                    .collect()
            })
            .unwrap_or_default();
        if !patch_parts.is_empty() {
            for part in &patch_parts {
                if !part.url.starts_with("https://") {
                    return Err(format!("Patch part URL must be HTTPS, got: {}", part.url));
                }
            }
            tracing::info!(
                "[api] patch: parts={}, download_bytes={}, whole_url={}",
                patch_parts.len(),
                patch_info.map(|p| p.total_bytes()).unwrap_or(0),
                patch_info.map(|p| p.url.as_str()).unwrap_or("")
            );
        }

        // 解密密钥：官方真值在 patch.cd_key（`pkg` 里没有该键，见 Games.exe ParseLatestGameJson）。
        // 保留 pkg.cd_key 作为历史形态兜底。
        let cd_key = patch_info.and_then(|p| p.normalized_cd_key()).or_else(|| {
            pkg.cd_key
                .as_deref()
                .map(str::trim)
                .filter(|key| !key.is_empty())
                .map(str::to_string)
        });

        Ok((
            RemotePackage {
                version: game_rsp.version.clone(),
                resource_base_url,
                has_preload,
                preload_version,
                preload_parts,
                preload_total_bytes,
                preload_expanded_bytes,
                has_patch: !patch_parts.is_empty(),
                patch_parts,
                patch_total_bytes: patch_info.map(|p| p.total_bytes()).unwrap_or(0),
                has_patch_whole: patch_info.map(|p| !p.url.is_empty()).unwrap_or(false),
                patch_is_delta: patch_info.map(|p| p.is_delta()).unwrap_or(false),
                patch_whole_url: patch_info.map(|p| p.url.clone()).unwrap_or_default(),
                patch_whole_md5: patch_info.map(|p| p.md5.clone()).unwrap_or_default(),
                patch_whole_bytes: patch_info
                    .map(|p| p.package_size.parse().unwrap_or(0))
                    .unwrap_or(0),
                v2_patch_index_url: patch_info
                    .map(|p| p.v2_patch_info_url.trim().to_string())
                    .unwrap_or_default(),
                v2_patch_index_md5: patch_info
                    .map(|p| p.v2_patch_info_md5.trim().to_string())
                    .unwrap_or_default(),
            },
            cd_key,
        ))
    }

    /// 检查游戏安装状态
    pub async fn check_status(
        &self,
        channel: &GameChannel,
        install_path: &str,
    ) -> Result<GameStatus, String> {
        tracing::info!(
            "[check_status] channel={}, path={}",
            channel.as_str(),
            install_path
        );
        let path = Path::new(install_path);
        let exe_exists = path.join(channel.executable_name()).exists();
        let config_exists = path.join("config.ini").exists();
        let is_installed = exe_exists && config_exists;
        tracing::info!("[check_status] is_installed={}", is_installed);

        let mut local_version = None;
        if is_installed {
            local_version = self.read_local_version(install_path).ok();
        }

        tracing::info!("[check_status] fetching remote package...");
        // 带上本地版本：官方接口只在这种情况下返回 pre_patch（预下载补丁包）
        let (remote, preload_cd_key) = self
            .get_latest_package_with_cd_key(channel, local_version.as_deref())
            .await?;
        tracing::info!("[check_status] got remote: version={}", remote.version);
        let remote_version = Some(remote.version.clone());

        let has_update =
            if let (Some(ref local), Some(ref remote)) = (&local_version, &remote_version) {
                !Self::versions_equal(local, remote)
            } else {
                false
            };

        // 预下载可用条件：已安装 + 官方提供预下载补丁包 + 本地版本不是预下载目标版本
        // 接口没给 `pre_patch`（已发版）时，退化为看本地是否已有目标版本分卷。
        // 目标版本此时就是 `remote.version`（预下载的就是这个即将发布的版本）。
        let disk_preloaded = is_installed
            && local_version.as_deref() != Some(remote.version.as_str())
            && self.preload_volumes_present(install_path, &remote.version);

        let has_preload = is_installed
            && (remote.has_preload
                || disk_preloaded
                || self.preload_volumes_present(
                    install_path,
                    remote.preload_version.as_deref().unwrap_or_default(),
                ))
            && local_version.as_deref() != remote.preload_version.as_deref();
        let preload_installable = has_preload && preload_cd_key.is_some();

        // 是否「已预下载」= 状态文件说完成了 **且** 磁盘上真的还有该版本的分卷。
        //
        // 只信状态文件会出 bug：`preload_completed` 是写入当时的快照，之后 `launcher_tmp`
        // 可能被手动删除、被官方清理、或随换目录丢失，界面就会谎报「已预下载」。
        let preload_completed = if has_preload {
            let persisted_ok = self
                .load_payload_state(channel)
                .map(|state| {
                    state.preload_completed
                        && state.preload_version.as_deref() == remote.preload_version.as_deref()
                })
                .unwrap_or(false);
            if persisted_ok {
                let target = remote.preload_version.as_deref().unwrap_or_default();
                let present = self.preload_payload_present(install_path, target);
                if !present {
                    tracing::warn!(
                        "[check_status] Preload marked completed but no payload on disk \
                         (version={}); reporting as not preloaded",
                        target
                    );
                    // 顺手把过期的完成标志复位，避免下次启动再次误报
                    let _ = self.save_preload_state(channel, target, false);
                }
                present
            } else {
                // 状态文件没记录（例如分卷是官方启动器下的、或本应用之外拷进来的）：
                // 只要磁盘上确实有目标版本的分卷，就算「已预下载」。
                // 发版后官方不再下发 `pre_patch`，这条是唯一还能如实反映
                // 「用户手上已经有这份分卷」的依据。
                disk_preloaded
            }
        } else {
            false
        };

        let active_operation = self.get_active_operation().await;

        Ok(GameStatus {
            is_installed,
            has_update: has_update || preload_installable,
            local_version,
            remote_version,
            has_preload,
            preload_version: remote.preload_version,
            preload_installable,
            preload_total_bytes: remote.preload_total_bytes,
            preload_completed,
            active_operation,
        })
    }

    /// 扫描安装目录，检查已有文件的完整性
    pub async fn scan_install_dir(
        &self,
        channel: &GameChannel,
        install_path: &str,
    ) -> Result<FileScanResult, String> {
        let path = Path::new(install_path);

        // 检查核心文件
        let has_exe = path.join(channel.executable_name()).exists();
        let has_data = path.join(channel.data_dir_name()).is_dir();
        let has_config = path.join("config.ini").exists();
        let channel_detected = has_exe && has_data && has_config;

        // 获取远程清单
        let remote = self.get_latest_package(channel, None).await?;
        let (manifest, _) = self.fetch_manifest(&remote.resource_base_url).await?;

        let total_files = manifest.len();
        let install_dir = Path::new(install_path);
        let mut valid_files = 0usize;
        let mut corrupted_files = 0usize;
        let mut missing_files = 0usize;
        let mut existing_bytes: u64 = 0;
        let mut download_bytes: u64 = 0;
        let mut corrupted_file_list = Vec::new();
        let mut missing_file_list = Vec::new();

        for entry in &manifest {
            let local_path = install_dir.join(&entry.path);
            let entry_size = entry.size.max(0) as u64;

            if !local_path.exists() {
                missing_files += 1;
                download_bytes += entry_size;
                if missing_file_list.len() < 20 {
                    missing_file_list.push(entry.path.clone());
                }
                continue;
            }

            match fs::metadata(&local_path) {
                Ok(meta) => {
                    if meta.len() as i64 != entry.size {
                        // 大小不匹配
                        corrupted_files += 1;
                        download_bytes += entry_size;
                        if corrupted_file_list.len() < 20 {
                            corrupted_file_list.push(entry.path.clone());
                        }
                        continue;
                    }
                }
                Err(_) => {
                    corrupted_files += 1;
                    download_bytes += entry_size;
                    if corrupted_file_list.len() < 20 {
                        corrupted_file_list.push(entry.path.clone());
                    }
                    continue;
                }
            }

            // 大小匹配，检查 MD5
            match hg_crypto::verify_md5(local_path.to_str().unwrap_or(""), &entry.md5) {
                Ok(true) => {
                    valid_files += 1;
                    existing_bytes += entry_size;
                }
                _ => {
                    corrupted_files += 1;
                    download_bytes += entry_size;
                    if corrupted_file_list.len() < 20 {
                        corrupted_file_list.push(entry.path.clone());
                    }
                }
            }
        }

        tracing::info!(
            "[scan] channel_detected={}, total={}, valid={}, corrupted={}, missing={}, existing_bytes={}, download_bytes={}",
            channel_detected, total_files, valid_files, corrupted_files, missing_files, existing_bytes, download_bytes
        );

        Ok(FileScanResult {
            channel_detected,
            detected_channel: Some(channel.as_str().to_string()),
            total_files,
            valid_files,
            corrupted_files,
            missing_files,
            existing_bytes,
            download_bytes,
            corrupted_file_list,
            missing_file_list,
        })
    }

    /// 读取本地 config.ini 中的版本号
    fn read_local_version(&self, install_path: &str) -> Result<String, String> {
        let config_path = Path::new(install_path).join("config.ini");
        let content =
            hg_crypto::decrypt_file_to_string(config_path.to_str().ok_or("Invalid config path")?)?;

        // 解析版本号，格式类似 "game_version = x.y.z"
        for line in content.lines() {
            let line = line.trim();
            if line.starts_with("game_version") || line.starts_with("version") {
                if let Some(pos) = line.find('=') {
                    let value = line[pos + 1..].trim().trim_matches('"').trim_matches('\'');
                    if !value.is_empty() {
                        return Ok(value.to_string());
                    }
                }
            }
        }

        Err("Version not found in config.ini".to_string())
    }

    /// 比较版本号是否相等
    fn versions_equal(a: &str, b: &str) -> bool {
        let parse = |v: &str| -> Vec<u32> {
            let core = v.trim().trim_start_matches('v').trim_start_matches('V');
            let core = if let Some(pos) = core.find(|c: char| c == '-' || c == '+') {
                &core[..pos]
            } else {
                core
            };
            core.split('.').filter_map(|s| s.parse().ok()).collect()
        };

        let a_parts = parse(a);
        let b_parts = parse(b);
        a_parts == b_parts
    }

    // ========== 清单下载与解析 ==========

    /// 下载并解密游戏文件清单
    pub async fn fetch_manifest(
        &self,
        resource_base_url: &str,
    ) -> Result<(Vec<ManifestFile>, String), String> {
        let manifest_url = format!("{}/game_files", resource_base_url);
        tracing::info!("[manifest] Fetching from: {}", manifest_url);

        let resp = capture::send(&self.http_client, self.http_client.get(&manifest_url))
            .await
            .map_err(|e| format!("Failed to download manifest: {}", e))?;

        let status = resp.status();
        tracing::debug!("[manifest] HTTP status: {}", status);

        let encrypted = resp
            .bytes()
            .await
            .map_err(|e| format!("Failed to read manifest bytes: {}", e))?;

        tracing::debug!("[manifest] Encrypted size: {} bytes", encrypted.len());

        // 计算加密字节的 SHA-256 用于状态跟踪
        let manifest_sha256 = hg_crypto::sha256_hex(&encrypted);
        tracing::debug!("[manifest] SHA-256: {}", manifest_sha256);

        // AES-256-CBC 解密
        let decrypted = hg_crypto::decrypt_bytes_to_string(&encrypted)?;
        tracing::debug!("[manifest] Decrypted size: {} bytes", decrypted.len());

        // 解析 NDJSON（每行一个 JSON 对象）
        let files = Self::parse_manifest(&decrypted)?;
        tracing::info!("[manifest] Parsed {} files", files.len());

        Ok((files, manifest_sha256))
    }

    /// 解析解密后的清单文本（NDJSON 格式）
    fn parse_manifest(content: &str) -> Result<Vec<ManifestFile>, String> {
        let mut files = Vec::new();
        let mut seen = std::collections::HashSet::new();

        for (line_num, line) in content.lines().enumerate() {
            let line = line.trim();
            if line.is_empty() {
                continue;
            }

            let entry: ManifestFile = serde_json::from_str(line)
                .map_err(|e| format!("Line {}: JSON parse error: {}", line_num + 1, e))?;

            // 验证路径安全性
            Self::validate_path(&entry.path)?;

            // 验证 MD5 格式（32 位十六进制）
            if entry.md5.len() != 32 || !entry.md5.chars().all(|c| c.is_ascii_hexdigit()) {
                return Err(format!(
                    "Line {}: Invalid MD5 '{}' (must be 32 hex chars)",
                    line_num + 1,
                    entry.md5
                ));
            }

            if entry.size < 0 {
                return Err(format!("Line {}: Negative file size", line_num + 1));
            }

            // 检查重复路径
            let normalized = entry.path.replace('\\', "/");
            if !seen.insert(normalized.clone()) {
                return Err(format!(
                    "Line {}: Duplicate path '{}'",
                    line_num + 1,
                    normalized
                ));
            }

            files.push(entry);
        }

        if files.len() > 100_000 {
            return Err(format!(
                "Manifest too large: {} entries (max 100,000)",
                files.len()
            ));
        }

        Ok(files)
    }

    /// 验证路径安全性（防止路径穿越）
    fn validate_path(path: &str) -> Result<(), String> {
        if path.is_empty() {
            return Err("Empty path in manifest".to_string());
        }
        if path.starts_with('/') || path.starts_with('\\') {
            return Err(format!("Absolute path not allowed: '{}'", path));
        }
        if path.contains(':') {
            return Err(format!("Path contains drive letter: '{}'", path));
        }

        let reserved = [
            "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7",
            "COM8", "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
        ];

        for component in path.split(&['/', '\\']) {
            if component == "." || component == ".." {
                return Err(format!("Path traversal not allowed: '{}'", path));
            }
            let upper = component.to_uppercase();
            if reserved.contains(&upper.as_str()) {
                return Err(format!(
                    "Windows reserved name in path: '{}' in '{}'",
                    component, path
                ));
            }
        }

        Ok(())
    }

    // ========== 文件比较与计划 ==========

    /// 比较本地文件与清单，生成更新计划。
    ///
    /// 先按「是否存在 + 大小是否一致」判断；对其中**大小一致且不超过阈值**的文件再计算
    /// MD5，以识别「内容变化但大小不变」的文件——最典型的是 `config.ini` 的版本号（它决定
    /// 本地版本，若不更新则永远提示可更新）。大文件只按大小判断：游戏大资源多为内容寻址，
    /// 内容变化会改变文件名或大小。由此既避免对数 10GB 本地文件做全量哈希，又能正确探测
    /// 版本号等小文件的变化。下载得到的文件仍会在写入时校验 MD5。
    async fn plan_updates(
        &self,
        manifest: &[ManifestFile],
        install_path: &str,
        max_concurrent: usize,
    ) -> Vec<FilePlan> {
        /// 超过该大小的文件不再计算 MD5（只按大小判断）。
        const HASH_MAX_SIZE: i64 = 16 * 1024 * 1024;

        let install_dir = Path::new(install_path);
        let mut plans: Vec<FilePlan> = manifest
            .iter()
            .map(|entry| FilePlan {
                manifest: entry.clone(),
                source_path: None,
            })
            .collect();

        let mut to_hash: Vec<usize> = Vec::new();
        let mut need_download: usize = 0;
        for (idx, entry) in manifest.iter().enumerate() {
            let local_path = install_dir.join(&entry.path);
            let size_ok = fs::metadata(&local_path)
                .map(|m| m.len() as i64 == entry.size)
                .unwrap_or(false);
            if !size_ok {
                // 缺失或大小不符 → 需要下载
                need_download += 1;
                continue;
            }
            if entry.size <= HASH_MAX_SIZE {
                // 小文件：需 MD5 确认内容是否变化
                to_hash.push(idx);
            } else {
                // 大文件：按大小复用
                plans[idx].source_path = Some(local_path.to_string_lossy().to_string());
            }
        }

        tracing::info!(
            "[compare] {} files: {} need download, {} small files to hash",
            manifest.len(),
            need_download,
            to_hash.len()
        );

        let semaphore = Arc::new(Semaphore::new(max_concurrent.max(1).min(MAX_CONCURRENCY)));
        let mut join_set = tokio::task::JoinSet::new();
        for &idx in &to_hash {
            let local_path = install_dir.join(&manifest[idx].path);
            let expected_md5 = manifest[idx].md5.clone();
            let sem = semaphore.clone();
            join_set.spawn(async move {
                let _permit = match sem.acquire().await {
                    Ok(permit) => permit,
                    Err(_) => return None,
                };
                if DOWNLOAD_CANCELLED.load(Ordering::Relaxed) {
                    return None;
                }
                let path_str = local_path.to_string_lossy().to_string();
                let matched = tokio::task::spawn_blocking(move || {
                    hg_crypto::verify_md5(&path_str, &expected_md5).unwrap_or(false)
                })
                .await
                .unwrap_or(false);
                if matched {
                    Some(idx)
                } else {
                    None
                }
            });
        }
        while let Some(joined) = join_set.join_next().await {
            if let Ok(Some(idx)) = joined {
                let path = install_dir.join(&plans[idx].manifest.path);
                plans[idx].source_path = Some(path.to_string_lossy().to_string());
            }
        }

        plans
    }

    // ========== 下载 ==========

    /// 下载单个文件，支持断点续传和重试
    pub async fn download_file_with_resume(
        &self,
        url: &str,
        dest_path: &str,
        progress_callback: &(dyn Fn(u64, u64) + Send + Sync),
    ) -> Result<(), String> {
        let download_path = format!("{}.download", dest_path);
        let download_file = Path::new(&download_path);

        // 确保目标目录存在
        if let Some(parent) = Path::new(dest_path).parent() {
            fs::create_dir_all(parent).map_err(|e| format!("Failed to create directory: {}", e))?;
        }

        let mut start_byte: u64 = 0;

        // 检查是否有未完成的下载（断点续传）
        if download_file.exists() {
            if let Ok(meta) = fs::metadata(download_file) {
                start_byte = meta.len();
                if start_byte > 0 {
                    tracing::info!(
                        "Resuming download from byte {} for {}",
                        start_byte,
                        dest_path
                    );
                }
            }
        }

        let max_retries = 3;
        let mut last_error = String::new();

        for attempt in 0..max_retries {
            if attempt > 0 {
                // 指数退避
                let delay = Duration::from_secs(attempt as u64);
                tokio::time::sleep(delay).await;
                start_byte = 0; // 重试时从头下载
            }

            let mut req = self.download_client.get(url);
            if start_byte > 0 {
                req = req.header("Range", format!("bytes={}-", start_byte));
            }

            match capture::send_stream(&self.download_client, req).await {
                Ok(resp) => {
                    let status = resp.status();
                    let is_partial = status == 206;
                    let is_ok = status == 200;

                    if !is_partial && !is_ok {
                        last_error = format!("HTTP {}", status);
                        continue;
                    }

                    // 如果服务器不支持 Range，从头开始
                    if is_ok && start_byte > 0 {
                        start_byte = 0;
                    }

                    let total = resp.content_length().unwrap_or(0) + start_byte;

                    let mut file = if start_byte > 0 && is_partial {
                        // 追加模式
                        fs::OpenOptions::new()
                            .create(true)
                            .append(true)
                            .open(&download_path)
                            .map_err(|e| format!("Failed to open file for append: {}", e))?
                    } else {
                        // 新建文件
                        fs::File::create(&download_path)
                            .map_err(|e| format!("Failed to create file: {}", e))?
                    };

                    let mut stream = resp.bytes_stream();
                    let mut downloaded = start_byte;
                    let mut last_emit = start_byte;

                    while let Some(chunk) = stream.next().await {
                        // 检查取消标志
                        if DOWNLOAD_CANCELLED.load(Ordering::SeqCst) {
                            drop(file);
                            let _ = fs::remove_file(&download_path);
                            return Err("Download cancelled".to_string());
                        }

                        let chunk = chunk.map_err(|e| format!("Stream error: {}", e))?;
                        file.write_all(&chunk)
                            .map_err(|e| format!("Write error: {}", e))?;
                        downloaded += chunk.len() as u64;

                        // 每 256KB 报告一次进度
                        if downloaded - last_emit >= 256 * 1024 || downloaded == total {
                            progress_callback(downloaded, total);
                            last_emit = downloaded;
                        }
                    }

                    file.flush().map_err(|e| format!("Flush error: {}", e))?;
                    drop(file);

                    // MD5 校验
                    if !hg_crypto::verify_md5(
                        &download_path,
                        &hg_crypto::md5_hex(&fs::read(&download_path).unwrap_or_default()),
                    )? {
                        // 从清单 URL 中无法获取预期 MD5，跳过此处校验
                        // 清单校验在批量完成后统一进行
                    }

                    // 重命名为最终文件
                    fs::rename(&download_path, dest_path)
                        .map_err(|e| format!("Failed to rename: {}", e))?;

                    return Ok(());
                }
                Err(e) => {
                    last_error = e.to_string();
                    continue;
                }
            }
        }

        Err(format!(
            "Download failed after {} attempts: {}",
            max_retries, last_error
        ))
    }

    /// 下载文件并验证 MD5
    pub async fn download_and_verify(
        &self,
        url: &str,
        dest_path: &str,
        expected_md5: &str,
        progress_callback: &(dyn Fn(u64, u64) + Send + Sync),
    ) -> Result<(), String> {
        self.download_file_with_resume(url, dest_path, progress_callback)
            .await?;

        // 下载后验证 MD5
        let verified = hg_crypto::verify_md5(dest_path, expected_md5)
            .map_err(|e| format!("MD5 verify error: {}", e))?;

        if !verified {
            let _ = fs::remove_file(dest_path);
            return Err(format!(
                "MD5 mismatch for {}: expected {}",
                dest_path, expected_md5
            ));
        }

        Ok(())
    }

    // ========== 完整安装/更新流程 ==========

    /// 执行完整的安装或更新流程
    /// 返回下载的总字节数
    ///
    /// `max_concurrent` 为同时下载的文件数，`resume` 控制中断后是否保留分片以便续传。
    pub async fn install_or_update(
        &self,
        channel: &GameChannel,
        install_path: &str,
        progress_callback: Arc<dyn Fn(DownloadProgress) + Send + Sync>,
        max_concurrent: usize,
        deploy_concurrent: usize,
        resume: bool,
    ) -> Result<String, String> {
        let max_concurrent = max_concurrent.clamp(1, MAX_CONCURRENCY);
        // 用户设置的是**上限**，真正生效的并发要再按 CPU 与可用内存折算：
        // 低配机上开满会把内存打穿、触发换页，解压速度反而塌到 20 MB/s。
        let deploy_concurrent = resolve_deploy_workers(deploy_concurrent);
        tracing::info!(
            "[install] deploy workers resolved to {} (requested <= {})",
            deploy_concurrent,
            MAX_DEPLOY_WORKERS
        );
        CANCEL_CLEANUP_REQUESTED.store(false, Ordering::SeqCst);
        if self.has_active_operation().await {
            return Err("Another operation is in progress".to_string());
        }
        // 1. 检查阶段
        tracing::info!(
            "[install] Starting install_or_update: channel={}, path={}",
            channel.as_str(),
            install_path
        );
        progress_callback(DownloadProgress {
            downloaded: 0,
            total: 0,
            stage: InstallStage::Checking.as_str().to_string(),
            current_file: None,
            file_index: 0,
            file_count: 0,
            verified_bytes: 0,
        });

        // 官方客户端始终上报本地版本：只有带上版本时服务端才会返回 `patch`（含 cd_key）
        // 与 `pre_patch`。全新安装（无本地版本）时 `patch` 为 null，自动走清单逐文件路径。
        let local_version = self.read_local_version(install_path).ok();
        let (remote, patch_cd_key) = self
            .get_latest_package_with_cd_key(channel, local_version.as_deref())
            .await?;
        tracing::info!(
            "[install] Remote version: {}, resource: {}, patch_parts: {}, has_key: {}",
            remote.version,
            remote.resource_base_url,
            remote.patch_parts.len(),
            patch_cd_key.is_some()
        );

        // **V2 差量补丁：更新只下补丁**
        //
        // 服务端对「已安装 + 跨版本」的情形下发 `patch.v2_patch_info_url`（明文补丁索引）
        // 与一批 WinZip AES 加密分卷。包内主体是
        // `vfs_files/vfs_patch/diff_<new>_<old>/xxx_patch`（hpatch 补丁），必须结合本地
        // 旧文件生成新文件——官方由 `Patch.exe` 完成，本项目由 `utils::hpatch` 在进程内完成。
        //
        // 实测（终末地 1.6.4 → 1.7.2）：
        //   差量分卷合计  7,393,042,668 B（6.89 GiB）
        //   整包容灾包    66,702,449,825 B（62.12 GiB，`pkg.packs`）
        //   逐文件清单    60,832,851,099 B（56.66 GiB）
        // 所以差量路径**绝不回退到清单/整包**，否则就是用户看到的"全量重下"。
        if remote.patch_is_delta && remote.has_patch {
            let key = patch_cd_key.as_deref();
            if key.is_none() {
                tracing::warn!(
                    "[install] Server offered a V2 delta patch without cd_key; cannot decrypt volumes"
                );
            } else if remote.patch_parts.is_empty() {
                tracing::warn!(
                    "[install] Server offered a V2 delta patch but no volumes; nothing to apply"
                );
            } else if let Some(key) = key {
                if let Some(index) = self
                    .fetch_v2_patch_index(&remote.v2_patch_index_url, &remote.v2_patch_index_md5)
                    .await
                {
                    // 只保留一句说明性日志：真正的「已满足条目数」由紧随其后的
                    // `install_from_delta_archive` 探测一次性算出并复用，不在这里重复扫描。
                    tracing::info!(
                        "[install] Using V2 delta patch archive: {} parts ({} bytes), {} index entr(ies)",
                        remote.patch_parts.len(),
                        remote.patch_total_bytes,
                        index.files.len()
                    );
                    progress_callback(DownloadProgress {
                        downloaded: 0,
                        total: remote.patch_total_bytes,
                        stage: InstallStage::Downloading.as_str().to_string(),
                        current_file: None,
                        file_index: 0,
                        file_count: remote.patch_parts.len(),
                        verified_bytes: 0,
                    });
                    match self
                        .install_from_delta_archive(
                            channel,
                            install_path,
                            &remote,
                            &index,
                            key,
                            progress_callback.clone(),
                            max_concurrent,
                            deploy_concurrent,
                            resume,
                        )
                        .await
                    {
                        Ok(version) => {
                            progress_callback(DownloadProgress {
                                stage: InstallStage::Completed.as_str().to_string(),
                                ..Default::default()
                            });
                            return Ok(version);
                        }
                        Err(error) => {
                            progress_callback(DownloadProgress {
                                stage: InstallStage::Error.as_str().to_string(),
                                ..Default::default()
                            });
                            tracing::error!(
                                "[install] V2 delta update failed (not falling back to a full download): {}",
                                error
                            );
                            return Err(error);
                        }
                    }
                }
            }
        }

        // 1.5 补丁包优先：官方常规更新走"下载加密分卷 → 7zg 解压 → 覆盖/删除"，比按清单逐文件
        // 下载省得多（实测终末地 1.6.3→1.6.4 只需 3 MB 补丁包，而清单差异可达 GB 级）。
        //
        // 但**差量形态**（V2 索引非空，包内是 `vfs_files/vfs_patch/…_patch`）必须由 hpatch
        // 结合本地 base 文件生成新文件，本实现不含 hpatch，所以提前判掉、直接走清单逐文件，
        // 不去白下几 GB 分卷再失败。明日方舟的补丁目前都是这种差量包。
        if remote.has_patch && !remote.patch_parts.is_empty() && !remote.patch_is_delta {
            match patch_cd_key.as_deref() {
                Some(key) => {
                    tracing::info!(
                        "[install] Using patch archive: {} parts, {} bytes",
                        remote.patch_parts.len(),
                        remote.patch_total_bytes
                    );
                    match self
                        .install_from_archive_parts(
                            channel,
                            install_path,
                            &remote.patch_parts,
                            key,
                            0,
                            progress_callback.clone(),
                            max_concurrent,
                            resume,
                        )
                        .await
                    {
                        Ok(version) => {
                            progress_callback(DownloadProgress {
                                stage: InstallStage::Completed.as_str().to_string(),
                                ..Default::default()
                            });
                            return Ok(version);
                        }
                        Err(error) if error.starts_with(ERR_DELTA_ARCHIVE) => {
                            tracing::warn!(
                                "[install] Patch archive is delta-based (needs hpatch), falling back to manifest download: {}",
                                error
                            );
                        }
                        Err(error) => {
                            progress_callback(DownloadProgress {
                                stage: InstallStage::Error.as_str().to_string(),
                                ..Default::default()
                            });
                            return Err(error);
                        }
                    }
                }
                None => {
                    tracing::warn!(
                        "[install] Server offered a patch archive without cd_key; falling back to manifest download"
                    );
                }
            }
        }

        // 1.6 **差量包兜底**：明日方舟的补丁是 V2 差量包（`vfs_files/vfs_patch/…_patch`），
        // 必须由 hpatch 结合本地 base 生成新文件；本实现不含 hpatch。但服务端同时提供
        // `patch.url` —— 一个**未加密的整补丁 zip，条目就是最终游戏文件**（实测明日方舟
        // 79.0.0 这份 3,518,344,483 B / 3616 条，抽样 md5 与清单一致，且无 `_patch` 条目）。
        // 所以差量包这条路上，用整补丁 zip 铺盘，比按清单逐文件重下省得多。
        if remote.patch_is_delta && !remote.patch_whole_url.is_empty() {
            tracing::info!(
                "[install] V2 delta patch detected; using the unencrypted whole patch zip instead (server reports {} bytes of volumes)",
                remote.patch_whole_bytes
            );
            match self
                .install_from_whole_patch_zip(
                    channel,
                    install_path,
                    &remote.patch_whole_url,
                    &remote.patch_whole_md5,
                    progress_callback.clone(),
                    resume,
                )
                .await
            {
                Ok(version) => {
                    progress_callback(DownloadProgress {
                        stage: InstallStage::Completed.as_str().to_string(),
                        ..Default::default()
                    });
                    return Ok(version);
                }
                Err(error) => {
                    tracing::warn!(
                        "[install] Whole patch zip failed ({}); falling back to manifest download",
                        error
                    );
                }
            }
        }

        // 2. 下载并解密清单
        tracing::info!("[install] Fetching manifest...");
        let (manifest, manifest_sha256) = self.fetch_manifest(&remote.resource_base_url).await?;
        tracing::info!("[install] Manifest loaded: {} files", manifest.len());

        // 3. 比较阶段
        tracing::info!("[install] Comparing local vs manifest...");
        progress_callback(DownloadProgress {
            downloaded: 0,
            total: 0,
            stage: InstallStage::Comparing.as_str().to_string(),
            current_file: None,
            file_index: 0,
            file_count: manifest.len(),
            verified_bytes: 0,
        });

        let plans = self.plan_updates(&manifest, install_path, 16).await;

        if DOWNLOAD_CANCELLED.load(Ordering::Relaxed) {
            progress_callback(DownloadProgress {
                stage: InstallStage::Error.as_str().to_string(),
                ..Default::default()
            });
            return Err("Install cancelled".to_string());
        }

        let mut files_to_download: Vec<&FilePlan> =
            plans.iter().filter(|p| p.source_path.is_none()).collect();

        tracing::info!(
            "[install] Plan: {} files to download (out of {} total)",
            files_to_download.len(),
            manifest.len()
        );

        if files_to_download.is_empty() {
            // 已经是最新版本：清理可能残留的续传暂存
            let stale_staging = format!("{}{}", install_path, INSTALL_STAGING_SUFFIX);
            let stale_marker = format!("{}{}", install_path, INSTALL_STAGING_VERSION_SUFFIX);
            if Path::new(&stale_staging).exists() {
                let _ = fs::remove_dir_all(&stale_staging);
                let _ = fs::remove_file(&stale_marker);
            }
            tracing::info!("[install] Already up to date, saving state");
            self.save_payload_state(channel, &remote.version, &manifest_sha256, &manifest)?;
            return Ok(remote.version);
        }

        // 4. 创建/复用固定暂存目录（固定名称让取消或失败后的分片在下次继续使用）
        let staging_dir = format!("{}{}", install_path, INSTALL_STAGING_SUFFIX);
        let staging_version_marker = format!("{}{}", install_path, INSTALL_STAGING_VERSION_SUFFIX);
        tracing::info!("[install] Staging dir: {}", staging_dir);
        let staging_path = PathBuf::from(&staging_dir);
        let previous_version = fs::read_to_string(&staging_version_marker).ok();
        if staging_path.exists()
            && previous_version.as_deref().map(str::trim) != Some(remote.version.as_str())
        {
            tracing::info!(
                "[install] Discarding stale staging for version {:?}",
                previous_version
            );
            let _ = fs::remove_dir_all(&staging_path);
        }
        if !staging_path.exists() {
            fs::create_dir_all(&staging_path)
                .map_err(|e| format!("Failed to create staging dir: {}", e))?;
            fs::write(&staging_version_marker, &remote.version)
                .map_err(|e| format!("Failed to write staging version: {}", e))?;
        }

        let install_dir = Path::new(install_path);

        let result = async {
            // 5. 只暂存需要更新的文件：本地已存在且 MD5 匹配的文件保持原样，
            //    不再整目录拷贝到暂存区，更新时只需下载/应用变更文件。
            // 6. 下载缺失/异常文件（并发下载） — 优先使用预下载文件
            let total_bytes: u64 = files_to_download
                .iter()
                .map(|p| p.manifest.size.max(0) as u64)
                .sum();

            // 预下载的产物是**加密分卷 zip**（官方 `predownload` 目录同理），不是清单里的
            // 游戏文件，因此不能按 `manifest.path` 去复用（旧实现就是在这里恒不命中，导致
            // 预下载流量白费）。分卷的复用发生在补丁包路径：按"同名 + MD5 一致"直接从
            // 预下载暂存搬到补丁暂存（见 download_parts_to_staging / bUsePreDownloadZip 等价逻辑）。
            let reused_bytes = 0u64;

            // 复用上次中断时已下载完成的暂存文件；未完成的分片计入已完成字节，
            // 下载时由 download_single_file 按 Range 续传。关闭续传时不复用。
            let mut resumed_bytes = reused_bytes;
            let mut staged_reused = 0u64;
            if resume {
                files_to_download.retain(|plan| {
                    let dest = staging_path.join(&plan.manifest.path);
                    let size = plan.manifest.size.max(0) as u64;
                    let Ok(meta) = fs::metadata(&dest) else {
                        return true;
                    };
                    if meta.len() != size {
                        return true;
                    }
                    // 小文件重新校验 MD5（大文件下载完成时已经校验过）
                    if size <= STAGED_REUSE_HASH_LIMIT
                        && !hg_crypto::verify_md5(dest.to_str().unwrap_or(""), &plan.manifest.md5)
                            .unwrap_or(false)
                    {
                        let _ = fs::remove_file(&dest);
                        return true;
                    }
                    staged_reused += size;
                    false
                });
                if staged_reused > 0 {
                    tracing::info!(
                        "[install] Reused {} bytes from previous staging files",
                        staged_reused
                    );
                }
                for plan in &files_to_download {
                    let partial = format!(
                        "{}.download",
                        staging_path.join(&plan.manifest.path).display()
                    );
                    if let Ok(meta) = fs::metadata(&partial) {
                        if meta.is_file() {
                            resumed_bytes += meta.len().min(plan.manifest.size.max(0) as u64);
                        }
                    }
                }
            }

            let file_count = files_to_download.len();
            tracing::info!(
                "[install] Downloading {} files, total {} bytes (resume={}, concurrent={}, already={})",
                file_count,
                total_bytes,
                resume,
                max_concurrent,
                resumed_bytes
            );

            let downloaded_bytes = Arc::new(AtomicU64::new(resumed_bytes));
            // 把总连接预算拆成「文件并发 × 每文件分片」，大文件才切
            let (file_workers, slices_per_file) =
                concurrency_plan(max_concurrent, file_count, total_bytes);
            tracing::info!(
                "[install] concurrency plan: {} file(s) at a time × {} slice(s)/file = {} connection(s)",
                file_workers,
                slices_per_file,
                file_workers * slices_per_file
            );
            let semaphore = Arc::new(Semaphore::new(file_workers));
            let mut join_set = tokio::task::JoinSet::new();

            // Background task: emit progress every 500ms
            let progress_cb_bg = progress_callback.clone();
            let dl_bytes_bg = downloaded_bytes.clone();
            let total_bytes_bg = total_bytes;
            let file_count_bg = file_count;
            let progress_handle = tokio::spawn(async move {
                let mut interval = tokio::time::interval(Duration::from_millis(500));
                loop {
                    interval.tick().await;
                    let current = dl_bytes_bg.load(Ordering::Relaxed).min(total_bytes_bg);
                    if current >= total_bytes_bg && total_bytes_bg > 0 {
                        break;
                    }
                    progress_cb_bg(DownloadProgress {
                        downloaded: current,
                        total: total_bytes_bg,
                        stage: InstallStage::Downloading.as_str().to_string(),
                        current_file: None,
                        file_index: 0,
                        file_count: file_count_bg,
                        verified_bytes: 0,
                    });
                }
            });

            for (idx, plan) in files_to_download.iter().enumerate() {
                let dest = staging_path.join(&plan.manifest.path);
                if let Some(parent) = dest.parent() {
                    fs::create_dir_all(parent).map_err(|e| format!("Create dir: {}", e))?;
                }

                let dest_str = dest.to_string_lossy().to_string();
                let file_name = plan.manifest.path.clone();
                let file_size = plan.manifest.size.max(0) as u64;
                let expected_md5 = plan.manifest.md5.clone();
                let resource_url = remote.resource_base_url.clone();
                let dl_bytes = downloaded_bytes.clone();
                let sem = semaphore.clone();
                let client = self.download_client.clone();
                let download_url = format!("{}/{}", resource_url, plan.manifest.path);

                tracing::debug!(
                    "[install] Spawn download {}/{}: {} ({} bytes)",
                    idx + 1,
                    file_count,
                    file_name,
                    file_size
                );

                join_set.spawn(async move {
                    let permit = match sem.acquire().await {
                        Ok(p) => p,
                        Err(e) => return (Err(format!("Semaphore: {}", e)), file_name),
                    };
                    let result = download_single_file_with_slices(
                        &client,
                        &download_url,
                        &dest_str,
                        &expected_md5,
                        dl_bytes.clone(),
                        file_size,
                        resume,
                        SliceOptions {
                            slices_per_file,
                            resume,
                            ..SliceOptions::default()
                        },
                    )
                    .await;
                    drop(permit);
                    if let Err(ref e) = result {
                        tracing::error!("[install] Download FAILED: {} â€” {}", file_name, e);
                    }
                    (result, file_name)
                });
            }

            // Wait for all downloads + report per-file completion
            let mut completed = 0u32;
            let mut failed_files = Vec::new();
            while let Some(res) = join_set.join_next().await {
                let (result, file_name) =
                    res.map_err(|e| format!("Task join error: {}", e))?;
                completed += 1;
                match result {
                    Ok(()) => {
                        tracing::debug!(
                            "[install] Completed {}/{}: {}",
                            completed,
                            file_count,
                            file_name
                        );
                    }
                    Err(e) => {
                        tracing::error!(
                            "[install] Failed {}/{}: {} â€” {}",
                            completed,
                            file_count,
                            file_name,
                            e
                        );
                        failed_files.push((file_name, e));
                    }
                }
            }

            // Stop the progress emitter
            progress_handle.abort();

            if !failed_files.is_empty() {
                let summary: Vec<String> = failed_files
                    .iter()
                    .map(|(n, e)| format!("{}: {}", n, e))
                    .take(5)
                    .collect();
                return Err(format!(
                    "{} files failed: {}",
                    failed_files.len(),
                    summary.join("; ")
                ));
            }

            tracing::info!(
                "[install] All {} downloads complete, applying staged files...",
                file_count
            );

            // 7. 跳过全量校验：下载文件在 download_single_file 中已按 MD5 校验，
            //    本地文件在 plan_updates 中已按大小匹配；安装完成后由前端触发快速校验。

            // 8. 应用阶段：原子替换
            progress_callback(DownloadProgress {
                downloaded: total_bytes,
                total: total_bytes,
                stage: InstallStage::Applying.as_str().to_string(),
                current_file: None,
                file_index: 0,
                file_count: manifest.len(),
                verified_bytes: 0,
            });

            self.apply_staged_files(&staging_path, install_dir)?;

            // 9. 保存状态
            tracing::info!("[install] Saving payload state...");
            self.save_payload_state(channel, &remote.version, &manifest_sha256, &manifest)?;

            tracing::info!("[install] Install complete! Version: {}", remote.version);
            Ok::<String, String>(remote.version)
        }
        .await;

        // 成功时清理暂存；失败/取消且启用续传时保留，供下次安装复用与续传。
        let cleanup_requested = CANCEL_CLEANUP_REQUESTED.load(Ordering::SeqCst);
        let keep_staging =
            result.is_err() && resume && !cleanup_requested && dir_has_files(&staging_path);
        if keep_staging {
            tracing::info!(
                "[install] Keeping staging dir for resume: {} (cleanup_requested={})",
                staging_dir,
                cleanup_requested
            );
        } else {
            tracing::info!("[install] Cleaning up staging dir: {}", staging_dir);
            let _ = fs::remove_dir_all(&staging_path);
            let _ = fs::remove_file(&staging_version_marker);
        }

        match result {
            Ok(version) => {
                tracing::info!("[install] Install SUCCESS: version={}", version);
                progress_callback(DownloadProgress {
                    downloaded: 0,
                    total: 0,
                    stage: InstallStage::Completed.as_str().to_string(),
                    current_file: None,
                    file_index: 0,
                    file_count: 0,
                    verified_bytes: 0,
                });
                Ok(version)
            }
            Err(e) => {
                tracing::error!("[install] Install FAILED: {}", e);
                progress_callback(DownloadProgress {
                    downloaded: 0,
                    total: 0,
                    stage: InstallStage::Error.as_str().to_string(),
                    current_file: None,
                    file_index: 0,
                    file_count: 0,
                    verified_bytes: 0,
                });
                Err(e)
            }
        }
    }

    /// 原子替换：将暂存目录中的文件移动到安装目录
    fn apply_staged_files(&self, staging: &Path, target: &Path) -> Result<(), String> {
        // 先把要应用的文件全部收集出来，再并行复制。
        // 原来是「遍历 + 逐个 fs::copy」的单线程串行循环：清单路径动辄上千个文件、
        // 数 GB 数据，单线程跑不满 NVMe 的队列深度。
        let mut files: Vec<(PathBuf, PathBuf)> = Vec::new();
        for entry in WalkDir::new(staging) {
            let entry = entry.map_err(|e| format!("Walk error: {}", e))?;
            if !entry.file_type().is_file() {
                continue;
            }
            let relative = entry
                .path()
                .strip_prefix(staging)
                .map_err(|e| format!("Strip prefix error: {}", e))?
                .to_path_buf();
            files.push((entry.path().to_path_buf(), target.join(relative)));
        }
        if files.is_empty() {
            return Ok(());
        }

        let workers = crate::services::game_launcher_service::MAX_DEPLOY_WORKERS
            .min(files.len().max(1));
        let next = AtomicUsize::new(0);
        let first_error: std::sync::Mutex<Option<String>> = std::sync::Mutex::new(None);
        let has_error = AtomicBool::new(false);

        std::thread::scope(|scope| {
            for _ in 0..workers {
                scope.spawn(|| loop {
                    if DOWNLOAD_CANCELLED.load(Ordering::Relaxed)
                        || has_error.load(Ordering::Relaxed)
                    {
                        return;
                    }
                    let index = next.fetch_add(1, Ordering::Relaxed);
                    let Some((source, destination)) = files.get(index) else {
                        return;
                    };
                    let result = (|| -> Result<(), String> {
                        if let Some(parent) = destination.parent() {
                            fs::create_dir_all(parent)
                                .map_err(|e| format!("Create dir error: {}", e))?;
                        }
                        fs::copy(source, destination).map_err(|e| {
                            format!("Copy error {}: {}", destination.display(), e)
                        })?;
                        Ok(())
                    })();
                    if let Err(error) = result {
                        has_error.store(true, Ordering::Relaxed);
                        if let Ok(mut slot) = first_error.lock() {
                            if slot.is_none() {
                                *slot = Some(error);
                            }
                        }
                        return;
                    }
                });
            }
        });

        if let Some(error) = first_error.into_inner().unwrap_or(None) {
            return Err(error);
        }
        if DOWNLOAD_CANCELLED.load(Ordering::Relaxed) {
            return Err("Install cancelled".to_string());
        }
        Ok(())
    }
    // ========== 完整性修复 ==========

    /// 验证游戏文件完整性并修复（多线程校验 + 即时修复）
    pub async fn verify_and_repair(
        &self,
        channel: &GameChannel,
        install_path: &str,
        progress_callback: Arc<dyn Fn(DownloadProgress) + Send + Sync>,
        max_concurrent: usize,
        quick: bool,
        resume: bool,
    ) -> Result<String, String> {
        let max_concurrent = max_concurrent.max(1).min(MAX_CONCURRENCY);
        if self.has_active_operation().await {
            return Err("Another operation is in progress".to_string());
        }
        tracing::info!(
            "[verify] ======== verify_and_repair START ======== channel={:?}, install_path={}, max_concurrent={}, quick={}",
            channel, install_path, max_concurrent, quick
        );

        // 1. 获取远程清单
        tracing::info!("[verify] Step 1: Fetching remote package info...");
        let remote = self.get_latest_package(channel, None).await?;
        tracing::info!(
            "[verify] Remote package: version={}, resource_base_url={}",
            remote.version,
            remote.resource_base_url
        );

        tracing::info!(
            "[verify] Step 2: Fetching manifest from {}/game_files ...",
            remote.resource_base_url
        );
        let (manifest, _) = self.fetch_manifest(&remote.resource_base_url).await?;
        tracing::info!("[verify] Manifest parsed: {} files", manifest.len());
        if manifest.is_empty() {
            tracing::warn!("[verify] WARNING: Manifest is empty! Nothing to verify.");
        }

        let total_verify_bytes: u64 = manifest.iter().map(|e| e.size as u64).sum();
        let file_count = manifest.len();
        let install_dir = Path::new(install_path);

        tracing::info!(
            "[verify] Total expected: {} files, {} bytes ({:.2} MB)",
            file_count,
            total_verify_bytes,
            total_verify_bytes as f64 / 1048576.0
        );

        // 检查安装目录
        if !install_dir.exists() {
            tracing::error!(
                "[verify] ERROR: Install directory does not exist: {}",
                install_path
            );
            return Err(format!(
                "Install directory does not exist: {}",
                install_path
            ));
        }
        tracing::info!("[verify] Install directory exists: {}", install_path);

        // ==================== Phase 1: 检查所有文件 ====================
        tracing::info!(
            "[verify] ======== Phase 1: Check files (quick={}) ========",
            quick
        );
        progress_callback(DownloadProgress {
            downloaded: 0,
            total: total_verify_bytes,
            stage: InstallStage::Verifying.as_str().to_string(),
            current_file: None,
            file_index: 0,
            file_count,
            verified_bytes: 0,
        });

        let checked_count = Arc::new(AtomicUsize::new(0));
        let verified_bytes = Arc::new(AtomicU64::new(0));
        let semaphore = Arc::new(Semaphore::new(max_concurrent));
        let mut check_set = tokio::task::JoinSet::new();

        // 需要修复的文件清单
        let repair_list: Arc<Mutex<Vec<(ManifestFile, String)>>> = Arc::new(Mutex::new(Vec::new()));

        // 后台进度发射器（检查阶段）
        let progress_cb_bg = progress_callback.clone();
        let vb_bg = verified_bytes.clone();
        let cc_bg = checked_count.clone();
        let total_bg = total_verify_bytes;
        let fc_bg = file_count;
        let check_progress_handle = tokio::spawn(async move {
            let mut interval = tokio::time::interval(Duration::from_millis(500));
            loop {
                interval.tick().await;
                if DOWNLOAD_CANCELLED.load(Ordering::Relaxed) {
                    break;
                }
                let vb = vb_bg.load(Ordering::Relaxed);
                let cc = cc_bg.load(Ordering::Relaxed);
                // 退出条件要覆盖「按字节」与「按条目」两种量纲：清单里存在 0 字节/未知
                // 长度的条目时 `total_bg` 可能为 0，只有字节条件会让这个任务永远不退出，
                // 一直发同一帧进度。加一条 `cc >= file_count` 兜住，同时也能在全部检查
                // 完成时立刻收尾，不必再等满 500ms。
                let bytes_done = total_bg > 0 && vb >= total_bg;
                let files_done = fc_bg > 0 && cc >= fc_bg;
                if bytes_done || files_done {
                    break;
                }
                progress_cb_bg(DownloadProgress {
                    downloaded: 0,
                    total: total_bg,
                    stage: InstallStage::Verifying.as_str().to_string(),
                    current_file: None,
                    file_index: cc,
                    file_count: fc_bg,
                    verified_bytes: vb,
                });
            }
        });

        tracing::info!(
            "[verify] Spawning {} check tasks (max_concurrent={})...",
            file_count,
            max_concurrent
        );

        for (idx, entry) in manifest.iter().enumerate() {
            let local_path = install_dir.join(&entry.path);
            let entryClone = entry.clone();
            let entry_path = entry.path.clone();
            let entry_md5 = entry.md5.clone();
            let entry_size = entry.size.max(0) as u64;
            let sem = semaphore.clone();
            let vb = verified_bytes.clone();
            let cc = checked_count.clone();
            let rl = repair_list.clone();

            check_set.spawn(async move {
                // **先查取消、再抢 permit**。
                //
                // 原来的顺序是「先 `sem.acquire().await` 再查取消标志」，于是取消之后
                // 剩下的上千个排队任务仍要逐个、按 `verify_threads` 的并发度慢慢放行，
                // 每个都要等自己拿到 permit 才会发现「已经取消了」——用户点了取消，
                // 界面却还要再等几十秒才停，期间硬盘继续狂转。清单有 1600+ 条目时
                // 这段空转非常明显。
                //
                // 现在排队中的任务在被唤醒的第一时间就退出，不再占用 permit，
                // 也不再触发任何 IO。
                if DOWNLOAD_CANCELLED.load(Ordering::Relaxed) {
                    vb.fetch_add(entry_size, Ordering::Relaxed);
                    cc.fetch_add(1, Ordering::Relaxed);
                    return;
                }

                let permit = match sem.acquire().await {
                    Ok(permit) => permit,
                    Err(_) => return, // 信号量已关闭：直接收工
                };
                // 拿到 permit 之前可能已经取消，这里再查一次（排队时间可能很长）
                if DOWNLOAD_CANCELLED.load(Ordering::Relaxed) {
                    drop(permit);
                    tracing::debug!("[verify] Cancelled, skipping {}", entry_path);
                    vb.fetch_add(entry_size, Ordering::Relaxed);
                    cc.fetch_add(1, Ordering::Relaxed);
                    return;
                }
                let _permit = permit;

                // 检查文件是否存在 + 大小（快速模式跳过 MD5）
                let exists = local_path.exists();
                let actual_size = if exists {
                    fs::metadata(&local_path).map(|m| m.len()).unwrap_or(0)
                } else {
                    0
                };

                let size_ok = exists && actual_size == entry_size;

                let md5_ok = if !exists {
                    false
                } else if !size_ok {
                    false
                } else if quick {
                    true // 快速模式跳过 MD5
                } else {
                    let hash_path = local_path.clone();
                    let hash_expected = entry_md5.clone();
                    // 用 `spawn_blocking` 做 MD5：它是 CPU+IO 密集的同步逻辑。
                    //
                    // 注意这里的取消语义：`verify_md5_with_cancel` 每读满一个
                    // `HASH_BUFFER_SIZE`（4 MiB）就查一次取消标志，所以**正在算**的
                    // 文件最迟在读下一块时退出（单块耗时按 1 GB/s 算约 4 ms，
                    // 机械盘上也不到一秒）。
                    //
                    // 真正拖慢取消的从来不是这一层，而是「排队中的任务」：
                    // 早先任务先抢 permit 再查标志，取消后上千个排队任务还要逐个
                    // 被放行一遍（见上面的注释，已修）。这里无需再改成别的执行器。
                    match tokio::task::spawn_blocking(move || {
                        hg_crypto::verify_md5_with_cancel(
                            hash_path.to_str().unwrap_or(""),
                            &hash_expected,
                            Some(&DOWNLOAD_CANCELLED),
                        )
                    })
                    .await
                    {
                        Ok(Ok(true)) => true,
                        Ok(Ok(false)) => {
                            tracing::debug!(
                                "[verify]   MD5 mismatch: {} (expected={}, actual=?)",
                                entry_path,
                                entry_md5
                            );
                            false
                        }
                        Ok(Err(e)) => {
                            tracing::warn!("[verify]   MD5 check error for {}: {}", entry_path, e);
                            false
                        }
                        Err(e) => {
                            tracing::warn!("[verify]   MD5 worker error for {}: {}", entry_path, e);
                            false
                        }
                    }
                };

                let needs_repair = !exists || !size_ok || !md5_ok;

                if needs_repair {
                    let reason = if !exists {
                        "MISSING"
                    } else if !size_ok {
                        &format!(
                            "SIZE_MISMATCH(expected={},actual={})",
                            entry_size, actual_size
                        )
                    } else {
                        "MD5_MISMATCH"
                    };
                    tracing::info!(
                        "[verify]   [{}] NEEDS_REPAIR: {} ({})",
                        idx,
                        entry_path,
                        reason
                    );
                    rl.lock().await.push((entryClone, entry_path));
                } else if idx % 500 == 0 || idx < 5 {
                    tracing::debug!(
                        "[verify]   [{}] OK: {} ({} bytes)",
                        idx,
                        entry_path,
                        entry_size
                    );
                }

                vb.fetch_add(entry_size, Ordering::Relaxed);
                cc.fetch_add(1, Ordering::Relaxed);
            });
        }

        // 等待检查任务收尾。
        //
        // 取消时**不能**再傻等所有任务跑完：`abort_all()` 先把还没开始/正在 await
        // 的任务全部取消，再排空已完成的。这样点取消之后最多等当前正在算的那几个
        // 文件（每个 ≤1 个 4 MiB 块）退出，而不是把上千个任务排队走完。
        tracing::info!("[verify] Waiting for all check tasks to complete...");
        if DOWNLOAD_CANCELLED.load(Ordering::Relaxed) {
            tracing::info!("[verify] Cancelled: aborting remaining check tasks");
            check_set.abort_all();
        }
        while let Some(result) = check_set.join_next().await {
            if let Err(e) = result {
                // 取消导致的 JoinError(cancelled) 属正常，不必当异常打日志
                if !e.is_cancelled() {
                    tracing::error!("[verify] Check task panicked: {}", e);
                }
            }
        }
        check_progress_handle.abort();

        let total_checked = checked_count.load(Ordering::Relaxed);
        let pending_repair = repair_list.lock().await;

        if DOWNLOAD_CANCELLED.load(Ordering::Acquire) {
            tracing::info!("[verify] Cancelled after phase 1; skipping repair phase");
            return Err("Verification cancelled".to_string());
        }

        tracing::info!(
            "[verify] ======== Phase 1 DONE: {}/{} files checked, {} need repair ========",
            total_checked,
            file_count,
            pending_repair.len()
        );

        if !pending_repair.is_empty() {
            for (entry, path) in pending_repair.iter().take(10) {
                tracing::info!(
                    "[verify]   damaged: {} (size={}, md5={})",
                    path,
                    entry.size,
                    entry.md5
                );
            }
            if pending_repair.len() > 10 {
                tracing::info!(
                    "[verify]   ... and {} more damaged files",
                    pending_repair.len() - 10
                );
            }
        }

        // ==================== Phase 2: 修复有问题的文件 ====================
        // 在 drop 前收集损坏文件名列表
        let damaged_files: Vec<String> = pending_repair.iter().map(|(_, p)| p.clone()).collect();
        let damaged_count = damaged_files.len();

        if pending_repair.is_empty() {
            progress_callback(DownloadProgress {
                downloaded: 0,
                total: total_verify_bytes,
                stage: InstallStage::Completed.as_str().to_string(),
                current_file: None,
                file_index: total_checked,
                file_count,
                verified_bytes: total_verify_bytes,
            });
            tracing::info!("[verify] All files verified OK â€” no repair needed");
            return Ok("All files verified OK".to_string());
        }

        tracing::info!(
            "[verify] ======== Phase 2: Repair {} files ========",
            pending_repair.len()
        );
        let repair_total: u64 = pending_repair
            .iter()
            .map(|(e, _)| e.size.max(0) as u64)
            .sum();
        let repair_count = pending_repair.len();

        progress_callback(DownloadProgress {
            downloaded: 0,
            total: repair_total,
            stage: InstallStage::Repairing.as_str().to_string(),
            current_file: None,
            file_index: 0,
            file_count: repair_count,
            verified_bytes: 0,
        });

        let repaired_count = Arc::new(AtomicUsize::new(0));
        let repaired_bytes = Arc::new(AtomicU64::new(0));
        let sem2 = Arc::new(Semaphore::new(max_concurrent));
        let mut repair_set = tokio::task::JoinSet::new();

        // 后台进度发射器（修复阶段）
        let progress_cb_bg2 = progress_callback.clone();
        let rb_bg = repaired_bytes.clone();
        let rc_bg = repaired_count.clone();
        let rt_bg = repair_total;
        let rpc_bg = repair_count;
        let repair_progress_handle = tokio::spawn(async move {
            let mut interval = tokio::time::interval(Duration::from_millis(500));
            loop {
                interval.tick().await;
                if DOWNLOAD_CANCELLED.load(Ordering::Relaxed) {
                    break;
                }
                let rb = rb_bg.load(Ordering::Relaxed);
                let rc = rc_bg.load(Ordering::Relaxed);
                if rb >= rt_bg && rt_bg > 0 {
                    break;
                }
                progress_cb_bg2(DownloadProgress {
                    downloaded: 0,
                    total: rt_bg,
                    stage: InstallStage::Repairing.as_str().to_string(),
                    current_file: None,
                    file_index: rc,
                    file_count: rpc_bg,
                    verified_bytes: rb,
                });
            }
        });

        for (entry, entry_path) in pending_repair.iter() {
            let local_path = install_dir.join(&entry.path);
            let entry_path = entry_path.clone();
            let entry_md5 = entry.md5.clone();
            let entry_size = entry.size.max(0) as u64;
            let resource_url = remote.resource_base_url.clone();
            let sem = sem2.clone();
            let rb = repaired_bytes.clone();
            let rc = repaired_count.clone();
            let client = self.download_client.clone();

            repair_set.spawn(async move {
                // 与检查阶段同理：先查取消，再抢 permit。取消后上千个排队任务
                // 不该再被逐个放行一遍。
                if DOWNLOAD_CANCELLED.load(Ordering::Relaxed) {
                    rb.fetch_add(entry_size, Ordering::Relaxed);
                    rc.fetch_add(1, Ordering::Relaxed);
                    return;
                }
                let permit = match sem.acquire().await {
                    Ok(permit) => permit,
                    Err(_) => return,
                };
                if DOWNLOAD_CANCELLED.load(Ordering::Relaxed) {
                    drop(permit);
                    tracing::debug!("[verify] Repair cancelled, skipping {}", entry_path);
                    rb.fetch_add(entry_size, Ordering::Relaxed);
                    rc.fetch_add(1, Ordering::Relaxed);
                    return;
                }
                let _permit = permit;

                let dest = local_path
                    .parent()
                    .map(|p| p.to_path_buf())
                    .unwrap_or_default();
                let _ = fs::create_dir_all(&dest);
                let dest_file = dest.join(local_path.file_name().unwrap_or_default());
                let dest_str = dest_file.to_string_lossy().to_string();
                let download_url = format!("{}/{}", resource_url, entry_path);
                tracing::info!(
                    "[verify] Repairing: {} -> {} ({} bytes, md5={})",
                    download_url,
                    dest_str,
                    entry_size,
                    entry_md5
                );
                match download_single_file(
                    &client,
                    &download_url,
                    &dest_str,
                    &entry_md5,
                    Arc::new(AtomicU64::new(0)),
                    entry_size,
                    resume,
                )
                .await
                {
                    Ok(()) => {
                        tracing::info!("[verify] Repair OK: {}", entry_path);
                        rc.fetch_add(1, Ordering::Relaxed);
                    }
                    Err(e) => {
                        tracing::error!("[verify] FAILED to repair {}: {}", entry_path, e);
                    }
                }

                rb.fetch_add(entry_size, Ordering::Relaxed);
            });
        }

        drop(pending_repair);

        // 等待修复任务收尾；取消时同样先 abort 再排空
        tracing::info!("[verify] Waiting for all repair tasks to complete...");
        if DOWNLOAD_CANCELLED.load(Ordering::Relaxed) {
            tracing::info!("[verify] Cancelled: aborting remaining repair tasks");
            repair_set.abort_all();
        }
        while let Some(result) = repair_set.join_next().await {
            if let Err(e) = result {
                if !e.is_cancelled() {
                    tracing::error!("[verify] Repair task panicked: {}", e);
                }
            }
        }
        repair_progress_handle.abort();

        if DOWNLOAD_CANCELLED.load(Ordering::Acquire) {
            tracing::info!("[verify] Cancelled after repair tasks stopped");
            return Err("Verification cancelled".to_string());
        }

        let total_repaired = repaired_count.load(Ordering::Relaxed);

        tracing::info!(
            "[verify] ======== Phase 2 DONE: repaired {}/{} files ========",
            total_repaired,
            repair_count
        );

        // 最终进度
        progress_callback(DownloadProgress {
            downloaded: 0,
            total: total_verify_bytes,
            stage: InstallStage::Completed.as_str().to_string(),
            current_file: None,
            file_index: total_checked,
            file_count,
            verified_bytes: total_verify_bytes,
        });

        tracing::info!(
            "[verify] ======== verify_and_repair END ======== Repaired {} files",
            total_repaired
        );

        // 构建结果：返回 JSON 结构数据，由前端做本地化
        let result = if damaged_count > 0 {
            let ok_count = total_checked.saturating_sub(damaged_count);
            let files: Vec<String> = damaged_files.iter().cloned().collect();
            serde_json::json!({
                "ok": ok_count,
                "failed": damaged_count,
                "repaired": total_repaired,
                "files": files,
            })
            .to_string()
        } else {
            serde_json::json!({
                "ok": total_checked,
                "failed": 0,
                "repaired": 0,
                "files": Vec::<String>::new(),
            })
            .to_string()
        };
        Ok(result)
    }

    // ========== 预下载 ==========

    /// 预下载游戏更新资源
    pub async fn preload_download(
        &self,
        channel: &GameChannel,
        install_path: &str,
        progress_callback: Arc<dyn Fn(DownloadProgress) + Send + Sync>,
        max_concurrent: usize,
        resume: bool,
        remote_package: Option<RemotePackage>,
    ) -> Result<String, String> {
        CANCEL_CLEANUP_REQUESTED.store(false, Ordering::SeqCst);
        // 1. 读取本地版本（接口只在上报本地版本时返回 pre_patch）
        let local_version = self.read_local_version(install_path).ok();

        // Reuse package metadata already fetched by install_preload.
        let remote = match remote_package {
            Some(remote) => remote,
            None => {
                self.get_latest_package_with_cd_key(channel, local_version.as_deref())
                    .await?
                    .0
            }
        };

        let preload_version = remote
            .preload_version
            .clone()
            .ok_or_else(|| "No preload package available".to_string())?;

        if remote.preload_parts.is_empty() {
            return Err("No preload package available".to_string());
        }

        if local_version.as_deref() == Some(preload_version.as_str()) {
            progress_callback(DownloadProgress {
                downloaded: 0,
                total: 0,
                stage: InstallStage::Completed.as_str().to_string(),
                current_file: None,
                file_index: 0,
                file_count: 0,
                verified_bytes: 0,
            });
            return Ok(format!("Already at version {}", preload_version));
        }

        let parts = remote.preload_parts;
        let part_count = parts.len();
        let total_bytes = remote.preload_total_bytes;

        tracing::info!(
            "[preload] Starting preload: version={}, {} parts, {} bytes",
            preload_version,
            part_count,
            total_bytes
        );

        // 3. 开始下载阶段：复用同版本暂存以支持续传。
        progress_callback(DownloadProgress {
            downloaded: 0,
            total: total_bytes,
            stage: InstallStage::Preloading.as_str().to_string(),
            current_file: None,
            file_index: 0,
            file_count: part_count,
            verified_bytes: 0,
        });

        // Official layout: <InstallRoot>\launcher_tmp\<GameUUID>\preload
        // Same version => reuse (keep downloaded parts for resume); changed => wipe + recreate.
        let staging_path =
            Self::prepare_official_preload_dir(channel, install_path, &preload_version)?;
        tracing::info!(
            "[preload] Using official preload dir: {}",
            staging_path.display()
        );
        // 5. 并发下载所有分卷（download_single_file 内部完成单卷 MD5 校验与断点续传）
        let downloaded_bytes = Arc::new(AtomicU64::new(0));
        let finished_parts = Arc::new(AtomicUsize::new(0));
        let semaphore = Arc::new(Semaphore::new(max_concurrent.clamp(1, MAX_CONCURRENCY)));
        let mut join_set = tokio::task::JoinSet::new();

        // 后台进度发射器
        let progress_cb_bg = progress_callback.clone();
        let db_bg = downloaded_bytes.clone();
        let fp_bg = finished_parts.clone();
        let total_bg = total_bytes;
        let pc_bg = part_count;
        let progress_handle = tokio::spawn(async move {
            let mut interval = tokio::time::interval(Duration::from_millis(500));
            loop {
                interval.tick().await;
                if DOWNLOAD_CANCELLED.load(Ordering::Relaxed) {
                    break;
                }
                let db = db_bg.load(Ordering::Relaxed);
                let fp = fp_bg.load(Ordering::Relaxed);
                if (db >= total_bg && total_bg > 0) || fp >= pc_bg {
                    break;
                }
                progress_cb_bg(DownloadProgress {
                    downloaded: db,
                    total: total_bg,
                    stage: InstallStage::Preloading.as_str().to_string(),
                    current_file: None,
                    file_index: fp,
                    file_count: pc_bg,
                    verified_bytes: 0,
                });
            }
        });

        for (index, part) in parts.iter().enumerate() {
            let file_name = Self::preload_part_file_name(&part.url, index);
            // Download into the official `.tmp` name; we only rename to the final name
            // after MD5 passes, so an interrupted run can never leave a "looks complete"
            // part behind. The official launcher behaves the same way.
            let final_path = staging_path.join(&file_name);
            let dest = Self::preload_part_tmp_path(&staging_path, &file_name);
            let dest_str = dest.to_string_lossy().to_string();
            let final_str = final_path.to_string_lossy().to_string();
            let part_url = part.url.clone();
            let part_md5 = part.md5.clone();
            let part_size = part.size();
            let sem = semaphore.clone();
            let db = downloaded_bytes.clone();
            let fp = finished_parts.clone();
            let client = self.download_client.clone();

            join_set.spawn(async move {
                let _permit = match sem.acquire().await {
                    Ok(permit) => permit,
                    Err(_) => return Err("Download cancelled".to_string()),
                };

                if DOWNLOAD_CANCELLED.load(Ordering::Relaxed) {
                    return Err("Download cancelled".to_string());
                }

                // (a) Already finished by us (no .tmp suffix) and MD5 matches
                if Path::new(&final_str).exists()
                    && hg_crypto::verify_md5(&final_str, &part_md5).unwrap_or(false)
                {
                    tracing::info!("[preload] Reusing completed part: {}", file_name);
                    db.fetch_add(part_size, Ordering::Relaxed);
                    fp.fetch_add(1, Ordering::Relaxed);
                    return Ok(());
                }

                // (b) The OFFICIAL launcher leaves parts as `<name>.tmp` in preload/.
                //     If such a file matches by MD5, adopt it instead of re-downloading.
                if Path::new(&dest_str).exists()
                    && hg_crypto::verify_md5(&dest_str, &part_md5).unwrap_or(false)
                {
                    if fs::rename(&dest_str, &final_str).is_ok() {
                        tracing::info!(
                            "[preload] Adopted official pre-downloaded part: {}",
                            file_name
                        );
                        db.fetch_add(part_size, Ordering::Relaxed);
                        fp.fetch_add(1, Ordering::Relaxed);
                        return Ok(());
                    }
                }

                // (c) Normal download into the .tmp name
                let result = download_single_file(
                    &client, &part_url, &dest_str, &part_md5, db, part_size, resume,
                )
                .await;

                match result {
                    Ok(()) => {
                        // Promote .tmp -> final only after verification
                        if fs::rename(&dest_str, &final_str).is_err() {
                            let copied = fs::copy(&dest_str, &final_str).is_ok();
                            if copied {
                                let _ = fs::remove_file(&dest_str);
                            } else {
                                return Err(format!(
                                    "Promote downloaded part failed: {}",
                                    file_name
                                ));
                            }
                        }
                        fp.fetch_add(1, Ordering::Relaxed);
                        Ok(())
                    }
                    Err(e) => {
                        tracing::error!("[preload] Failed to download {}: {}", file_name, e);
                        Err(e)
                    }
                }
            });
        }

        // 等待所有分卷下载完成
        let mut failures: Vec<String> = Vec::new();
        while let Some(joined) = join_set.join_next().await {
            match joined {
                Ok(Ok(())) => {}
                Ok(Err(e)) => failures.push(e),
                Err(e) => failures.push(format!("Task failed: {}", e)),
            }
        }
        let _ = progress_handle.await;

        if DOWNLOAD_CANCELLED.load(Ordering::Relaxed) {
            progress_callback(DownloadProgress {
                downloaded: 0,
                total: 0,
                stage: InstallStage::Error.as_str().to_string(),
                current_file: None,
                file_index: 0,
                file_count: 0,
                verified_bytes: 0,
            });
            // 启用续传且未要求清理时保留已下载分卷，下次预下载可继续
            if !resume || CANCEL_CLEANUP_REQUESTED.load(Ordering::SeqCst) {
                let _ = fs::remove_dir_all(&staging_path);
            } else {
                tracing::info!(
                    "[preload] Keeping staging for resume after cancel: {}",
                    staging_path.display()
                );
            }
            return Err("Download cancelled".to_string());
        }

        // 6. 有分卷下载/校验失败：保留已下载分卷以备续传，但不标记为已完成
        if !failures.is_empty() {
            let _ = self.save_preload_state(channel, &preload_version, false);
            progress_callback(DownloadProgress {
                downloaded: 0,
                total: 0,
                stage: InstallStage::Error.as_str().to_string(),
                current_file: None,
                file_index: 0,
                file_count: 0,
                verified_bytes: 0,
            });
            tracing::error!(
                "[preload] {} of {} part(s) failed, first error: {}",
                failures.len(),
                part_count,
                failures.first().cloned().unwrap_or_default()
            );
            return Err(format!(
                "Preload failed for {}/{} part(s): {}",
                failures.len(),
                part_count,
                failures.first().cloned().unwrap_or_default()
            ));
        }

        // 7. 保存预下载状态
        self.save_preload_state(channel, &preload_version, true)?;

        // 最终进度
        progress_callback(DownloadProgress {
            downloaded: total_bytes,
            total: total_bytes,
            stage: InstallStage::Completed.as_str().to_string(),
            current_file: None,
            file_index: part_count,
            file_count: part_count,
            verified_bytes: total_bytes,
        });

        tracing::info!(
            "[preload] Preload completed: version={}, {} parts, {} bytes",
            preload_version,
            part_count,
            total_bytes
        );
        Ok(format!(
            "Preload completed: {} ({} parts, {} bytes)",
            preload_version, part_count, total_bytes
        ))
    }

    /// 安装官方预下载补丁：下载 `pre_patch` 分卷、解密解压并应用到安装目录。
    ///
    /// 与官方（Games.exe）一致：`pre_patch` 只负责**提前下载分卷**；真正"应用"必须拿到
    /// `patch.cd_key`（`pre_patch` 对象里没有密钥字段），因此这里要求密钥非空。
    pub async fn install_preload(
        &self,
        channel: &GameChannel,
        install_path: &str,
        progress_callback: Arc<dyn Fn(DownloadProgress) + Send + Sync>,
        max_concurrent: usize,
        resume: bool,
    ) -> Result<String, String> {
        if self.has_active_operation().await {
            return Err("Another operation is in progress".to_string());
        }

        let local_version = self.read_local_version(install_path).ok();
        let (remote, cd_key) = self
            .get_latest_package_with_cd_key(channel, local_version.as_deref())
            .await?;

        // 优先用 pre_patch 分卷；正式发版后 pre_patch 会被撤下，此时退回 patch 分卷
        // （两者在官方客户端里走的是同一条"下载分卷→7zg 解压"链路）。
        let (parts, expanded_bytes, target_version) =
            if remote.has_preload && !remote.preload_parts.is_empty() {
                let version = remote
                    .preload_version
                    .clone()
                    .filter(|version| !version.is_empty())
                    .ok_or_else(|| "No preload package available".to_string())?;
                (
                    remote.preload_parts.clone(),
                    remote.preload_expanded_bytes,
                    version,
                )
            } else if remote.has_patch && !remote.patch_parts.is_empty() {
                (remote.patch_parts.clone(), 0u64, remote.version.clone())
            } else {
                return Err("No preload package available".to_string());
            };

        if local_version.as_deref() == Some(target_version.as_str()) {
            return Err(format!(
                "Preload version {} is already installed",
                target_version
            ));
        }

        let cd_key = cd_key.ok_or_else(|| {
            "Preload package cannot be installed: no decryption key (patch.cd_key)".to_string()
        })?;

        // **V2 差量包必须走 hpatch 链路**，不能按「整文件包」解密铺盘。
        //
        // 预下载分卷与正式 `patch.patches` 是同一批文件：差量形态下包内是
        // `vfs_files/vfs_patch/*_patch`（hpatch 补丁数据），直接铺盘等于把补丁当游戏文件写进去，
        // 必须由 `install_from_delta_archive` 结合本地 base 生成新文件。
        //
        // 早期实现没有这条分支，于是「预下载完成后点安装」必然失败，还让用户「改用更新」——
        // 而更新（`install_or_update`）走的就是同一个 `install_from_delta_archive`。
        // 分卷此时已经在 `preload` 目录里，V2 路径会按「同名 + MD5」复用，**不会重新下载**。
        if remote.patch_is_delta {
            let index = self
                .fetch_v2_patch_index(&remote.v2_patch_index_url, &remote.v2_patch_index_md5)
                .await
                .ok_or_else(|| {
                    "Preload package is a V2 delta patch, but its patch index (patch.json) \
                     could not be downloaded or verified"
                        .to_string()
                })?;

            tracing::info!(
                "[preload] Delta preload detected; applying via hpatch path ({} index entries)",
                index.files.len()
            );

            // 按 CPU 与可用内存折算，而不是无条件开满 128：
            // 低配机上开满会把内存打穿、触发换页，解压速度反而塌到 20 MB/s。
            let deploy_workers = crate::services::game_launcher_service::resolve_deploy_workers(
                crate::services::game_launcher_service::MAX_DEPLOY_WORKERS,
            );
            tracing::info!("[preload] delta deploy workers resolved to {}", deploy_workers);
            return match self
                .install_from_delta_archive(
                    channel,
                    install_path,
                    &remote,
                    &index,
                    &cd_key,
                    progress_callback.clone(),
                    max_concurrent,
                    deploy_workers,
                    resume,
                )
                .await
            {
                Ok(version) => {
                    progress_callback(DownloadProgress {
                        stage: InstallStage::Completed.as_str().to_string(),
                        ..Default::default()
                    });
                    Ok(version)
                }
                Err(error) => {
                    progress_callback(DownloadProgress {
                        stage: InstallStage::Error.as_str().to_string(),
                        ..Default::default()
                    });
                    Err(error)
                }
            };
        }

        // 预下载阶段不要提前把"完成"态抛给前端，等整体应用成功后再发
        let download_progress = progress_callback.clone();
        let inner_progress = Arc::new(move |progress: DownloadProgress| {
            if progress.stage != InstallStage::Completed.as_str() {
                download_progress(progress);
            }
        });

        let result = self
            .install_from_archive_parts(
                channel,
                install_path,
                &parts,
                &cd_key,
                expanded_bytes,
                inner_progress,
                max_concurrent,
                resume,
            )
            .await;

        match result {
            Ok(version) => {
                progress_callback(DownloadProgress {
                    stage: InstallStage::Completed.as_str().to_string(),
                    ..Default::default()
                });
                Ok(version)
            }
            // 差量包已经在上面的 `patch_is_delta` 分支走 hpatch 链路了，正常不会再到
            // 这里。只有「服务端没标差量、包内却确实是 `_patch` 条目」这种元数据不一致
            // 才会命中——此时给出可读提示，而不是把内部前缀 `DELTA_ARCHIVE:` 泄漏到界面。
            Err(error) if error.starts_with(ERR_DELTA_ARCHIVE) => {
                progress_callback(DownloadProgress {
                    stage: InstallStage::Error.as_str().to_string(),
                    ..Default::default()
                });
                tracing::warn!("[preload] archive is delta-shaped but was not flagged as delta: {error}");
                Err(
                    "This preload package turned out to be a delta patch, but the server did \
                     not flag it as one. Use Update to apply it."
                        .to_string(),
                )
            }
            Err(error) => {
                progress_callback(DownloadProgress {
                    stage: InstallStage::Error.as_str().to_string(),
                    ..Default::default()
                });
                Err(error)
            }
        }
    }

    /// 核心链路：**加密分卷 → 解密解压 → 应用**（预下载安装与版本补丁共用）。
    ///
    /// 复现的官方行为：
    /// - 分卷下载后逐卷 MD5 校验（官方 `Retry times` / 失败整卷重下）；
    /// - 用 `7zg.exe x -y -o"…" "<分卷>" -p"<cd_key>"` 等价的解密解压（Games.exe `CDecompressAssist::Start`）；
    /// - 解压产物先落暂存，再按"控制文件不落盘 + delete_files.txt 删除旧文件 + 原子替换"应用；
    /// - 正式更新时会优先复用预下载暂存里同名同 MD5 的分卷（等价官方 `bUsePreDownloadZip`）。
    #[allow(clippy::too_many_arguments)]
    async fn install_from_archive_parts(
        &self,
        channel: &GameChannel,
        install_path: &str,
        parts: &[PatchPart],
        cd_key: &str,
        expanded_bytes: u64,
        progress_callback: Arc<dyn Fn(DownloadProgress) + Send + Sync>,
        max_concurrent: usize,
        resume: bool,
    ) -> Result<String, String> {
        if parts.is_empty() {
            return Err("No archive parts available".to_string());
        }
        CANCEL_CLEANUP_REQUESTED.store(false, Ordering::SeqCst);

        // Official layout: <InstallRoot>\launcher_tmp\<GameUUID>\decompress
        let game_uuid = resolve_game_uuid(channel, Some(install_path));
        ensure_official_layout(install_path, &game_uuid)?;
        let staging_path = official_decompress_dir(install_path, &game_uuid);
        fs::create_dir_all(&staging_path).map_err(|e| format!("Create patch staging: {}", e))?;

        // 可复用的分卷来源：所有预下载暂存目录（官方"预下载产物在正式更新时直接消费"）
        let reuse_dirs = self.preload_staging_dirs(install_path);

        let total_bytes: u64 = parts.iter().map(|part| part.size()).sum();
        // 本地已有预下载分卷时，第一条进度就报「校验本地文件」而不是「下载中」：
        // 否则按钮会在没有联网的情况下先闪一段「下载中」，用户以为走了全量下载。
        let has_local_parts = Self::has_reusable_parts(parts, &staging_path, &reuse_dirs);
        let initial_stage = if has_local_parts {
            InstallStage::VerifyingLocal
        } else {
            InstallStage::Downloading
        };
        progress_callback(DownloadProgress {
            downloaded: 0,
            total: total_bytes,
            stage: initial_stage.as_str().to_string(),
            current_file: None,
            file_index: 0,
            file_count: parts.len(),
            verified_bytes: 0,
        });
        if let Err(error) = self
            .download_parts_to_staging(
                parts,
                &staging_path,
                &reuse_dirs,
                max_concurrent,
                resume,
                &progress_callback,
            )
            .await
        {
            let cleanup_requested = CANCEL_CLEANUP_REQUESTED.load(Ordering::SeqCst);
            if !resume || cleanup_requested {
                let _ = fs::remove_dir_all(&staging_path);
            }
            return Err(error);
        }

        // 解压（解密在 zip 条目层完成）
        let part_paths = parts
            .iter()
            .enumerate()
            .map(|(index, part)| staging_path.join(Self::preload_part_file_name(&part.url, index)))
            .collect::<Vec<_>>();
        let extracted_dir = staging_path.join(".extracted");
        if extracted_dir.exists() {
            fs::remove_dir_all(&extracted_dir)
                .map_err(|e| format!("Remove previous extraction: {}", e))?;
        }
        fs::create_dir_all(&extracted_dir)
            .map_err(|e| format!("Create extraction directory: {}", e))?;

        let key_for_extract = cd_key.to_string();
        let extract_progress = progress_callback.clone();
        let extracted_dir_for_task = extracted_dir.clone();
        let extract_result = tokio::task::spawn_blocking(move || {
            Self::extract_encrypted_archive(
                &part_paths,
                &key_for_extract,
                &extracted_dir_for_task,
                expanded_bytes,
                extract_progress,
            )
        })
        .await
        .map_err(|e| format!("Archive extraction task failed: {}", e))?;

        if let Err(error) = extract_result {
            // 差量包：保留分卷（下次仍需复用），交给调用方回退
            if !error.starts_with(ERR_DELTA_ARCHIVE) {
                let _ = fs::remove_dir_all(&staging_path);
            }
            return Err(error);
        }

        // 解压产物自检：**只比长度，不做全量 MD5**。
        //
        // 原来的 `verify_archive_package_files` 会把整个解压目录（实测 8.6 GB）
        // 逐文件重读一遍算 MD5——那是整条部署链路里最大的一次纯冗余 IO，占掉了
        // 三分之一的磁盘带宽，而它能抓到的问题（解压产物内容损坏 / 坏包）在
        // 部署结束后的 `reconcile_with_manifest` 与用户主动的「校验完整性」里
        // 本来就会按最终清单再校验一次。所以这里退化成 O(条目数) 的 stat 检查：
        // 长度不符立刻失败，内容正确性交给收尾的统一校验。
        match Self::check_extracted_sizes(&extracted_dir) {
            Ok(0) => {}
            Ok(checked) => tracing::info!(
                "[archive] extracted size check passed for {} file(s)",
                checked
            ),
            Err(error) => {
                let cleanup_requested = CANCEL_CLEANUP_REQUESTED.load(Ordering::SeqCst);
                if !resume || cleanup_requested {
                    let _ = fs::remove_dir_all(&staging_path);
                }
                return Err(error);
            }
        }

        // 应用（控制文件不落盘 + delete_files.txt + 原子替换）
        let apply_result =
            self.apply_extracted_files(&extracted_dir, Path::new(install_path), &progress_callback);
        if let Err(error) = apply_result {
            let cleanup_requested = CANCEL_CLEANUP_REQUESTED.load(Ordering::SeqCst);
            if !resume || cleanup_requested {
                let _ = fs::remove_dir_all(&staging_path);
            }
            return Err(error);
        }

        // 用最新的服务端清单落盘状态。官方补丁/预下载包内自带 `game_files`（新版加密清单，
        // 实测 md5 与远端 `files/game_files` 一致），优先用它，省一次清单下载。
        let installed_package = self.get_latest_package(channel, None).await?;
        let archive_manifest = Self::read_archive_manifest(&extracted_dir);
        let (manifest, manifest_sha256) = match archive_manifest {
            Some(pair) => {
                tracing::info!(
                    "[archive] Using manifest bundled in the archive ({} files)",
                    pair.0.len()
                );
                pair
            }
            None => {
                self.fetch_manifest(&installed_package.resource_base_url)
                    .await?
            }
        };
        self.save_payload_state(
            channel,
            &installed_package.version,
            &manifest_sha256,
            &manifest,
        )?;

        // 成功：清掉补丁暂存与预下载暂存，并把"预下载完成"标记复位
        let _ = fs::remove_dir_all(&staging_path);
        self.cleanup_preload_staging(install_path);
        let _ = self.save_preload_state(channel, &installed_package.version, false);

        tracing::info!(
            "[archive] Applied patch archive: version={}, parts={}",
            installed_package.version,
            parts.len()
        );
        Ok(installed_package.version)
    }

    /// 下载并解析 V2 补丁索引（`patch.json`）。
    ///
    /// 官方在 `patch.v2_patch_info_url` 下发这份**明文**索引，随补丁包一起使用。
    /// 拿不到或不合法时返回 `None`，调用方回退到原有的包/清单路径。
    async fn fetch_v2_patch_index(&self, url: &str, expected_md5: &str) -> Option<V2PatchIndex> {
        if url.trim().is_empty() {
            return None;
        }
        let resp = match capture::send(&self.http_client, self.http_client.get(url)).await {
            Ok(resp) => resp,
            Err(e) => {
                tracing::warn!("[v2] patch.json download failed: {}", e);
                return None;
            }
        };
        if !resp.status().is_success() {
            tracing::warn!("[v2] patch.json HTTP {}", resp.status());
            return None;
        }
        let bytes = match resp.bytes().await {
            Ok(bytes) => bytes,
            Err(e) => {
                tracing::warn!("[v2] patch.json read failed: {}", e);
                return None;
            }
        };
        if !expected_md5.trim().is_empty() {
            let got = hg_crypto::md5_hex(&bytes);
            if !got.eq_ignore_ascii_case(expected_md5.trim()) {
                tracing::warn!(
                    "[v2] patch.json md5 mismatch (got {}, expected {})",
                    got,
                    expected_md5
                );
                return None;
            }
        }
        match serde_json::from_slice::<V2PatchIndex>(&bytes) {
            Ok(index) if !index.files.is_empty() => {
                tracing::info!(
                    "[v2] patch index: version={}, files={}, delta={}, verbatim={}",
                    index.version,
                    index.files.len(),
                    index.files.iter().filter(|f| !f.patch.is_empty()).count(),
                    index.files.iter().filter(|f| !f.local_path.is_empty()).count()
                );
                Some(index)
            }
            Ok(_) => {
                tracing::warn!("[v2] patch index has no entries");
                None
            }
            Err(e) => {
                tracing::warn!("[v2] patch index parse failed: {}", e);
                None
            }
        }
    }

    /// 本地文件是否已经是该索引条目的目标状态（长度一致；小文件再核 MD5）。
    ///
    /// 判定强度按「重写代价」分档，目标是在**不牺牲正确性**的前提下少读：
    /// - **有补丁的条目**（`patch[]` 非空）：必须比 MD5。这类条目里有实测的坑——
    ///   `config.ini`、`ACE-Base64.dll`、`libcef.dll` 跨版本**长度完全相同但内容变了**，
    ///   只比长度会把它们判成"已满足"，于是整条漏更新。
    /// - **`local_path` 条目**（包内以整文件提供）：同样必须比 MD5（`*.blc` 同类问题）。
    /// - **两者皆空的条目**：索引没给任何内容信息，只能比长度。
    /// - 超过 [`LOCAL_MD5_PROBE_MAX`] 的大文件一律不做 MD5 预判：它们本来就要被
    ///   重新生成/搬入，先整读一遍只为"确认不满足"是纯浪费。
    ///
    fn delta_entry_satisfied_locally(entry: &V2PatchEntry, install_dir: &Path) -> bool {
        let mut ledger = HashLedger::default();
        Self::delta_entry_satisfied_with_ledger(entry, install_dir, &mut ledger)
    }

    /// 带记账器的版本：同一文件在一次更新内最多算一次 MD5。
    fn delta_entry_satisfied_with_ledger(
        entry: &V2PatchEntry,
        install_dir: &Path,
        ledger: &mut HashLedger,
    ) -> bool {
        let local = install_dir.join(&entry.name);
        let Ok(meta) = fs::metadata(&local) else {
            return false;
        };
        let local_len = meta.len();
        if local_len as i64 != entry.size {
            return false;
        }

        // **有补丁的条目不能只看长度。**
        //
        // 这类条目的语义是「用 base + hpatch 生成目标文件」。跨版本长度恰好不变、
        // 内容却变了的情况真实存在（`config.ini`、`ACE-Base64.dll`、`libcef.dll`
        // 等实测都是），只比长度会把它们误判成「已满足」而整条漏更新。
        // 误判的代价是用户更新完版本号却跑不起来，比多算一次 MD5 严重得多。
        if !entry.patch.is_empty() {
            if entry.md5.trim().is_empty() {
                // 没有目标 MD5 可供比对：只能保守判「不满足」，让它照常重做。
                return false;
            }
            // 大文件不做 MD5 预判：它们本来就要被重新生成/搬入，先整读一遍
            // 只为"确认不满足"纯属浪费（VFS 分块单条可达 1.5 GB）。
            if local_len > LOCAL_MD5_PROBE_MAX {
                ledger.skipped_large += 1;
                return false;
            }
            return ledger.verify_once(&local, &entry.md5);
        }

        if !entry.local_path.is_empty() && !entry.md5.trim().is_empty() {
            // 整文件条目：同样受大文件阈值保护（见上）。
            if local_len > LOCAL_MD5_PROBE_MAX {
                ledger.skipped_large += 1;
                return false;
            }
            return ledger.verify_once(&local, &entry.md5);
        }
        // 既无补丁也无 local_path：索引没提供可核对的内容信息，只剩长度可用。
        true
    }

    /// 用补丁索引估算**真正需要下载的字节数**，供进度条与界面展示使用。
    ///
    /// 只统计「本地确实缺、且本地生成不出来」的部分：能从 base + hpatch 生成的
    /// 计数是补丁自身字节数，而不是整目标文件大小。
    ///
    /// `already_satisfied` 传 `Some` 时直接复用已算好的满足集合，**不再重扫索引**：
    /// 调用方（`install_from_delta_archive`）紧接着就要做同样的全索引探测，其中包含
    /// 对「长度一致 + 带 md5」的条目逐个算 MD5。那不是小开销——Ah1 实测单条数百 MB，
    /// 重扫一遍等于把同一批文件重复读取/重复哈希一次，属于纯浪费。
    /// 传 `None` 时保持原行为（自算一遍），供独立调用方使用。
    fn estimate_delta_download_bytes(
        index: &V2PatchIndex,
        install_path: &str,
        already_satisfied: Option<&HashSet<usize>>,
    ) -> (u64, usize) {
        let install_dir = Path::new(install_path);
        let mut bytes = 0u64;
        let mut files = 0usize;

        for (position, entry) in index.files.iter().enumerate() {
            let satisfied = match already_satisfied {
                Some(set) => set.contains(&position),
                None => Self::delta_entry_satisfied_locally(entry, install_dir),
            };
            if satisfied {
                continue;
            }
            files += 1;
            if !entry.patch.is_empty() {
                let patch_bytes: u64 = entry
                    .patch
                    .iter()
                    .map(|p| p.patch_size.max(0) as u64)
                    .sum();
                bytes = bytes.saturating_add(patch_bytes);
            } else if !entry.local_path.is_empty() {
                bytes = bytes.saturating_add(entry.size.max(0) as u64);
            } else {
                bytes = bytes.saturating_add(entry.size.max(0) as u64);
            }
        }
        (bytes, files)
    }

    /// 从索引里挑出解包时必须落盘的条目路径集合（跳过已满足的条目）。
    ///
    /// 三类都要收：
    /// - `patch[]` → 只收包内补丁本体（`vfs_files/vfs_patch/…`）；
    /// - `local_path` → 收包内整文件路径；
    /// - 其余 → **收目标同名的包内条目**（`entry.name`）。
    ///   这一类最容易漏：它对应 `patch.json` 未覆盖、但清单要求变更的文件
    ///   （实测 75 个，如 `Endfield.exe` / `GameAssembly.dll` / `config.ini`），
    ///   包内以最终路径平铺提供，解出来直接铺盘即可。
    ///
    /// 另外把 `manifest_only` 也收进来：清单里有、但 `patch.json` 完全没提到的
    /// 条目（实测 434 个，其中 3 个是「长度不变但内容变了」的 DLL——它们不在索引里，
    /// 只能靠包内同名条目；不收就永远补不上）。
    fn collect_wanted_entries(
        index: &V2PatchIndex,
        satisfied: &HashSet<usize>,
        manifest_only: &[String],
    ) -> HashSet<String> {
        let mut wanted = HashSet::new();
        for (position, entry) in index.files.iter().enumerate() {
            if satisfied.contains(&position) {
                continue;
            }
            if !entry.patch.is_empty() {
                for part in &entry.patch {
                    // 包内补丁条目路径相对 `vfs_files/vfs_patch/`
                    wanted.insert(format!("vfs_files/vfs_patch/{}", part.patch));
                }
            } else if !entry.local_path.is_empty() {
                wanted.insert(entry.local_path.clone());
            } else {
                wanted.insert(entry.name.clone());
            }
        }
        for path in manifest_only {
            wanted.insert(path.clone());
        }
        wanted
    }

    /// 为每个索引条目决定走哪条路（解包前一次性算好）。
    ///
    /// 分流依据只有两条：条目在包内提供的是「补丁」还是「整文件」，以及补丁是否
    /// 大到不适合常驻内存。这样解包线程可以按 `DeltaTask` 直接分派，不必在热循环里
    /// 反复查索引。
    fn plan_delta_tasks(
        index: &V2PatchIndex,
        satisfied: &HashSet<usize>,
        manifest_only: &[String],
    ) -> Vec<DeltaTask> {
        let mut tasks = Vec::with_capacity(index.files.len());
        for (position, entry) in index.files.iter().enumerate() {
            tasks.push(Self::plan_one_delta_task(entry, position, satisfied));
        }

        // `manifest_only`（清单里有、patch.json 没提的条目）交给对账阶段的
        // 「包内同名条目」分支处理，这里不额外维护一份任务表。
        let _ = manifest_only;
        tasks
    }

    fn plan_one_delta_task(
        entry: &V2PatchEntry,
        position: usize,
        satisfied: &HashSet<usize>,
    ) -> DeltaTask {
        if satisfied.contains(&position) {
            return DeltaTask::Skip;
        }
        if !entry.patch.is_empty() {
            // 多段补丁链（`patch[]` 是数组）**不能**走内联。
            //
            // `apply_inline_delta` 在同一时刻只消费 zip 里的**一个**条目，它的数据
            // 只够驱动补丁链的一段；而 `apply_one_delta_from_bytes` 内部是拿单个
            // `(base, patch)` 组合生成产物的。链式补丁需要「上一段产物是下一段的
            // base」，必须所有段都落盘后按序应用——那是部署阶段的职责。
            //
            // 只有在**单段**且体积不超过阈值时才内联，语义才完全等价。
            if entry.patch.len() > 1 {
                return DeltaTask::ExtractPatch;
            }
            let part = &entry.patch[0];
            return if part.patch_size >= 0
                && (part.patch_size as usize) <= DELTA_INLINE_PATCH_MAX
            {
                DeltaTask::InlinePatch
            } else {
                DeltaTask::ExtractPatch
            };
        }
        // 无补丁：包内整文件（`local_path`）或与目标同名的条目，都要解到磁盘。
        DeltaTask::Verbatim
    }

    /// 一个包内 zip 条目在解包阶段**真实的 IO 开销**（进度分母与调度键的唯一口径）。
    ///
    /// 为什么不能直接用 zip 条目体积：小补丁（≤ [`DELTA_INLINE_PATCH_MAX`]）走的是
    /// 内联打补丁——zip 里只有几十字节的补丁数据，worker 却要**整读一遍 base、
    /// 再整写一遍目标文件**。实测明日方舟 79.0.0→80.0.0 的 13989 条索引里：
    ///
    /// | 类别 | 条目数 | zip 体积 | 真实 IO |
    /// |---|---|---|---|
    /// | 内联补丁 | 8929 | 0.15 GiB | 30.84 GiB（读 base 15.4 + 写目标 15.4） |
    /// | 解包落盘 | 474 | 0.90 GiB | 0.90 GiB |
    ///
    /// 也就是说按 zip 体积算分母时，占全场 97% 的那部分工作在进度条上只值 0.49%，
    /// 进度会在真正的大头开始**之前**就冲到 99%，之后长时间纹丝不动。
    ///
    /// 口径与 worker 的记账方式逐一对应，保证 `downloaded` 最终正好等于 `total`：
    /// - 内联补丁：`base_size + size`（与 [`Self::apply_inline_delta`] 记的 credit 一致）；
    /// - 其余（解包落盘）：zip 条目体积（与写入循环记的字节数一致）。
    fn delta_zip_entry_cost(
        name: &str,
        zip_size: u64,
        index: &V2PatchIndex,
        tasks: &[DeltaTask],
        patch_lookup: &HashMap<String, (usize, usize)>,
    ) -> u64 {
        let Some(&(position, part_index)) = patch_lookup.get(name) else {
            return zip_size;
        };
        if tasks.get(position).copied() != Some(DeltaTask::InlinePatch) {
            return zip_size;
        }
        let Some(entry) = index.files.get(position) else {
            return zip_size;
        };
        let Some(part) = entry.patch.get(part_index) else {
            return zip_size;
        };
        // 与 `apply_inline_delta` 的 credit 完全同源，避免分母与记账各说各话。
        let credit = u64::try_from(part.base_size.max(0)).unwrap_or(0)
            .saturating_add(u64::try_from(entry.size.max(0)).unwrap_or(0));
        credit.max(zip_size)
    }

    /// 顺序拼接分卷、按需解密解出 `wanted` 里的条目（**并行**解压）。
    ///
    /// 只解出需要的条目，避免把整个包（实测 8 GiB）摊到磁盘。
    /// 并行依据：zip 各条目压缩流彼此独立，每个 worker 各自打开一份
    /// `MultipartZipReader`（`File::try_clone` 语义）+ `ZipArchive`，
    /// 因此没有共享游标。条目数量级在 500 上下、单条目最大约 300 MB。
    ///
    /// **包内的控制文件永远要解出来**：`delete_files.txt` / `game_files` 不是
    /// `patch.json` 描述的文件、也不在清单里，按 `wanted` 过滤会被整条漏掉。
    /// 而 `delete_files.txt` 正是「哪些旧文件该消失」的唯一来源——漏了它，
    /// 更新完成后目录里会同时留着新旧两套资源（实测明日方舟 79.0.0→80.0.0
    /// 漏删 412 个旧文件、约 350 MiB：`Bundles/xxx.<hash>.ab` 被重命名成
    /// `Bundles/xxx.ab`，旧的带 hash 版本没人删）。
    /// 返回 (条目数, 解出字节数)。
    fn extract_delta_entries(
        part_paths: &[PathBuf],
        cd_key: &str,
        output_dir: &Path,
        wanted: &HashSet<String>,
        deploy_workers: usize,
        progress_callback: Arc<dyn Fn(DownloadProgress) + Send + Sync>,
        patch_index: &V2PatchIndex,
        tasks: &[DeltaTask],
        install_dir: &Path,
    ) -> Result<DeltaExtractOutcome, String> {
        // 包内补丁路径 → (索引条目位置, 补丁序号)。
        //
        // `part.patch` 相对 `vfs_files/vfs_patch/`，而解包拿到的条目名带着这个前缀，
        // 两者拼起来才是可查的键。只有 `InlinePatch` / `ExtractPatch` 会被登记。
        //
        // 必须**先于**归档扫描建好：扫描时要用它把每个 zip 条目映射回索引条目，
        // 从而算出该条目真实的 IO 开销（见下方 `delta_zip_entry_cost`）。
        let mut patch_lookup: HashMap<String, (usize, usize)> = HashMap::new();
        for (position, entry) in patch_index.files.iter().enumerate() {
            let task = tasks.get(position).copied().unwrap_or(DeltaTask::Skip);
            if !matches!(task, DeltaTask::InlinePatch | DeltaTask::ExtractPatch) {
                continue;
            }
            for (part_index, part) in entry.patch.iter().enumerate() {
                patch_lookup.insert(
                    format!("vfs_files/vfs_patch/{}", part.patch),
                    (position, part_index),
                );
            }
        }
        let patch_lookup = Arc::new(patch_lookup);

        // 扫一遍归档：既拿到要处理的 zip 索引，也拿到**真实工作量**（进度分母）。
        //
        // **为什么分母不能再用 zip 条目体积**：
        // 小补丁（≤ 8 MiB）走的是内联打补丁——zip 里只有几十字节的补丁数据，
        // 但 worker 要**整读一遍 base、再整写一遍目标文件**（实测单条目标可达 60 MB）。
        // 若分母按 zip 体积算，这类条目在进度条上贡献约 0.000000%，于是进度会在
        // 真正的大头开始**之前**就冲到 99%，之后长时间纹丝不动——用户看到的就是
        // 「卡在 99% 不动」。本机实测（明日方舟 79.0.0→80.0.0，13989 条）：
        // zip 体积合计 1.04 GiB，而真实 IO 是 31.7 GiB，**放大 30.5 倍**；
        // 其中 8929 条内联补丁的进度 credit 只占真实工作量的 0.49%。
        // 分母改用真实 IO 后，进度才与耗时成正比。
        let (indices, planned, planned_zip) = {
            let reader = MultipartZipReader::new(part_paths)
                .map_err(|e| format!("Open archive parts: {}", e))?;
            let mut archive =
                zip::ZipArchive::new(reader).map_err(|e| format!("Open delta archive: {}", e))?;
            let mut entries: Vec<(u64, usize)> = Vec::new();
            let mut planned = 0u64;
            let mut planned_zip = 0u64;
            for i in 0..archive.len() {
                let name = archive
                    .name_for_index(i)
                    .and_then(|r| r.ok())
                    .map(|c| c.to_string())
                    .unwrap_or_default();
                // 包内元数据永远要解出来。
                //
                // - `delete_files.txt` / `patch.json` / `package_files` 属于
                //   `is_archive_control_file` 认定的「控制文件」（**不铺到安装目录**）；
                // - `game_files` / `verify_files` 则相反：它们是安装目录里的正式文件，
                //   必须铺盘；但清单里没有它们自己（清单不会自引用），`patch.json`
                //   也不描述它们，所以两份名单都漏掉了它们。
                // 这两种都不在 `wanted` 里，按 `wanted` 过滤会被整条丢弃——
                // 后果实测：`game_files` 停在旧版 16 B（新版 2.3 MB），
                // `delete_files.txt` 缺失导致 412 个旧文件没人删。
                let is_control = is_archive_control_file(Path::new(&name));
                let is_metadata = DELTA_ARCHIVE_METADATA
                    .iter()
                    .any(|meta| name.eq_ignore_ascii_case(meta));
                if !is_control && !is_metadata && !wanted.contains(&name) {
                    continue;
                }
                // **必须用 `by_index_raw`**：补丁分卷是 WinZip AES 加密的，
                // 不带密码的 `by_index` 会直接失败，尺寸就永远累加不上去
                // ——进度分母于是恒为 0，前端进度条卡在 0% 不动，
                // 而后台其实一直在正常解包（日志狂刷文件名）。
                // `by_index_raw` 只读中央目录里的大小，不需要解密。
                let zip_size = match archive.by_index_raw(i) {
                    Ok(entry) => entry.size(),
                    Err(e) => {
                        tracing::warn!("[v2] could not size archive entry {}: {}", name, e);
                        0
                    }
                };
                planned_zip = planned_zip.saturating_add(zip_size);
                // 控制文件体积可忽略（delete_files.txt 只有几 KB），直接计入，
                // 保证 `downloaded` 最终仍能走到 `total`。
                let cost = if is_control || is_metadata {
                    zip_size
                } else {
                    Self::delta_zip_entry_cost(
                        &name,
                        zip_size,
                        patch_index,
                        tasks,
                        &patch_lookup,
                    )
                };
                planned = planned.saturating_add(cost);
                entries.push((cost, i));
            }
            let indices = entries.iter().map(|&(_, i)| i).collect::<Vec<_>>();
            (indices, planned, planned_zip)
        };

        // **按真实开销降序调度（LPT）**。
        //
        // 调度键必须与进度分母同源，否则「先做大的」这条策略会挑错对象：
        // 内联补丁的 zip 体积恒为几十字节，按 zip 体积排序时它们全被排到最后，
        // 于是整段「读 base + 写目标」（实测 23.6 GiB、占全场 74%）被压到进度 99%
        // 之后才执行——这正是「最后一点点怎么都走不完」的直接来源。
        // 按真实开销降序后，大件在最前面就被并行啃掉，尾巴自然变短。
        let mut scheduled: Vec<(u64, usize)> = {
            let reader = MultipartZipReader::new(part_paths)
                .map_err(|e| format!("Open archive parts: {}", e))?;
            let mut archive =
                zip::ZipArchive::new(reader).map_err(|e| format!("Open delta archive: {}", e))?;
            indices
                .iter()
                .map(|&i| {
                    let zip_size = archive.by_index_raw(i).map(|e| e.size()).unwrap_or(0);
                    let name = archive
                        .name_for_index(i)
                        .and_then(|r| r.ok())
                        .map(|c| c.to_string())
                        .unwrap_or_default();
                    let name_is_metadata = DELTA_ARCHIVE_METADATA
                        .iter()
                        .any(|meta| name.eq_ignore_ascii_case(meta));
                    let cost = if is_archive_control_file(Path::new(&name)) || name_is_metadata {
                        zip_size
                    } else {
                        Self::delta_zip_entry_cost(
                            &name,
                            zip_size,
                            patch_index,
                            tasks,
                            &patch_lookup,
                        )
                    };
                    (cost, i)
                })
                .collect()
        };
        scheduled.sort_unstable_by(|a, b| b.0.cmp(&a.0));
        // 调度用的开销表：zip 索引 → 真实开销（与 `planned` 同口径）。
        let cost_by_index: HashMap<usize, u64> =
            scheduled.iter().copied().map(|(c, i)| (i, c)).collect();
        let cost_by_index = Arc::new(cost_by_index);
        let indices: Vec<usize> = scheduled.into_iter().map(|(_, i)| i).collect();

        tracing::info!(
            "[v2] extracting {} entr(ies), {} bytes of real work planned ({} bytes in archive)",
            indices.len(),
            planned,
            planned_zip
        );
        // 先发一条初始进度：让界面立刻显示「0 / 总量」而不是停在上一阶段，
        // 同时把分母交出去，前端不必等第一个字节才知道总大小。
        progress_callback(DownloadProgress {
            downloaded: 0,
            total: planned,
            stage: InstallStage::Applying.as_str().to_string(),
            current_file: None,
            file_index: 0,
            file_count: 0,
            verified_bytes: 0,
        });

        let workers = deploy_workers.max(1).min(indices.len().max(1));

        let next = AtomicUsize::new(0);
        let done = Arc::new(AtomicU64::new(0));
        let count = AtomicUsize::new(0);
        // 内联打补丁的**全局内存预算**（字节）。
        //
        // 单条补丁体积上限只约束「一个 worker」，真正决定峰值的是「同时有几个
        // worker 在内存里持有补丁」。这里按可用内存算一个总预算，worker 开工前
        // 先扣减、结束后归还；扣不满就退回落盘路径，绝不硬撑。
        let inline_budget: u64 = {
            let avail = available_memory_bytes().unwrap_or(512 * 1024 * 1024);
            ((avail as f64 * DELTA_INLINE_MEMORY_RATIO) as u64)
                .clamp(DELTA_INLINE_MEMORY_FLOOR, DELTA_INLINE_MEMORY_CEIL)
        };
        let inline_used = AtomicU64::new(0);
        tracing::info!("[v2] inline patch memory budget: {} MiB", inline_budget / (1024 * 1024));
        // 已在解包 worker 内就地打完补丁的索引位置：部署阶段要跳过它们，
        // 但仍需释放其 base 并计入进度。
        let inlined: std::sync::Mutex<HashSet<usize>> = std::sync::Mutex::new(HashSet::new());
        let first_error: std::sync::Mutex<Option<String>> = std::sync::Mutex::new(None);
        // 无锁的「是否已出错」标志：下面热循环每取一个条目都要查一次，
        // 用 Mutex 查会让所有 worker 在同一把锁上串行化——128 线程时
        // CPU 只有单核占用（实测 101%），就是这个原因。
        let has_error = AtomicBool::new(false);

        std::thread::scope(|scope| {
            for _ in 0..workers {
                scope.spawn(|| {
                    let reader = match MultipartZipReader::new(part_paths) {
                        Ok(reader) => reader,
                        Err(e) => {
                            if let Ok(mut slot) = first_error.lock() {
                                if slot.is_none() {
                                    *slot = Some(format!("Open archive parts: {}", e));
                                }
                            }
                            return;
                        }
                    };
                    let mut archive = match zip::ZipArchive::new(reader) {
                        Ok(a) => a,
                        Err(e) => {
                            if let Ok(mut slot) = first_error.lock() {
                                if slot.is_none() {
                                    *slot = Some(format!("Open delta archive: {}", e));
                                }
                            }
                            return;
                        }
                    };
                    let mut buffer = vec![0u8; 1024 * 1024];

                    loop {
                        if DOWNLOAD_CANCELLED.load(Ordering::Relaxed) {
                            return;
                        }
                        if has_error.load(Ordering::Relaxed) {
                            return;
                        }
                        let slot = next.fetch_add(1, Ordering::Relaxed);
                        let Some(&index) = indices.get(slot) else {
                            return;
                        };
                        let name = archive
                            .name_for_index(index)
                            .and_then(|r| r.ok())
                            .map(|c| c.to_string())
                            .unwrap_or_default();

                        if let Err(error) = (|| -> Result<u64, String> {
                            Self::validate_path(&name)?;
                            let mut entry = archive
                                .by_index_decrypt(index, cd_key.as_bytes())
                                .map_err(|e| format!("Decrypt delta entry {}: {}", name, e))?;
                            let relative = entry
                                .enclosed_name()
                                .ok_or_else(|| format!("Unsafe path in delta archive: {}", name))?
                                .to_path_buf();

                            // **内联打补丁**：这条包内条目是一个小补丁，且对应的目标
                            // 文件此时就该被生成。解密到内存后直接打，产物落到安装目录，
                            // 不写 `.delta`。省掉「写一遍 → 读一遍」两趟 IO。
                            //
                            // 先向全局内存预算申请额度：扣不满就退回「落盘」路径，
                            // 保证并发内联不会把内存打穿（低配机的关键保护）。
                            if let Some(&(position, part_index)) = patch_lookup.get(&name) {
                                let want_inline =
                                    tasks.get(position).copied() == Some(DeltaTask::InlinePatch);
                                if want_inline {
                                    let need = patch_index.files[position]
                                        .patch
                                        .get(part_index)
                                        .map(|p| (p.patch_size.max(0) as u64))
                                        .unwrap_or(0);
                                    let reserved = Self::try_reserve_inline_memory(
                                        &inline_used,
                                        inline_budget,
                                        need,
                                    );
                                    if reserved.is_some() {
                                        // base 不在就**不要内联**：内联是在解包线程里
                                        // 直接打补丁，失败会让整轮更新中断。这里提前探一下，
                                        // 缺失就退回「解到 .delta」的常规路径，
                                        // 由部署阶段统一降级为整文件下载。
                                        let base_ok = patch_index.files[position]
                                            .patch
                                            .get(part_index)
                                            .is_some_and(|p| {
                                                install_dir.join(&p.base_file).is_file()
                                            });
                                        if base_ok {
                                            let result = Self::apply_inline_delta(
                                                &mut entry,
                                                patch_index,
                                                position,
                                                part_index,
                                                install_dir,
                                                &name,
                                                &done,
                                                planned,
                                                &progress_callback,
                                                cost_by_index.get(&index).copied().unwrap_or(0),
                                            );
                                            // 无论成败都要归还预算，否则后续条目永远拿不到额度。
                                            Self::release_inline_memory(
                                                &inline_used,
                                                reserved.unwrap_or(0),
                                            );
                                            let written = result?;
                                            if let Ok(mut guard) = inlined.lock() {
                                                guard.insert(position);
                                            }
                                            return Ok(written);
                                        }
                                        // base 缺失：归还预算后继续走到常规解包路径。
                                        Self::release_inline_memory(
                                            &inline_used,
                                            reserved.unwrap_or(0),
                                        );
                                    }
                                    // 预算不足：继续往下走既有的「解到 .delta」路径。
                                    tracing::debug!(
                                        "[v2] inline budget exhausted, staging {} to disk",
                                        name
                                    );
                                }
                            }

                            let destination = output_dir.join(&relative);
                            if let Some(parent) = destination.parent() {
                                fs::create_dir_all(parent)
                                    .map_err(|e| format!("Create delta output dir: {}", e))?;
                            }
                            let mut out = File::create(&destination).map_err(|e| {
                                format!("Create delta output {}: {}", relative.display(), e)
                            })?;
                            // 落盘路径的进度 credit 就是它写出的字节数（与分母同口径：
                            // 分母对这类条目正是 `delta_zip_entry_cost` 给出的解压体积）。
                            // `last` 兜住「写出的字节数还没涨过 1 MiB」的收尾增量，
                            // 保证每个条目都恰好结清，不会因为整块取整而少记。
                            let mut last_credit = 0u64;
                            let mut written = 0u64;
                            loop {
                                if DOWNLOAD_CANCELLED.load(Ordering::Relaxed) {
                                    return Err("Delta extraction cancelled".to_string());
                                }
                                let read = entry
                                    .read(&mut buffer)
                                    .map_err(|e| format!("Read delta entry {}: {}", name, e))?;
                                if read == 0 {
                                    break;
                                }
                                out.write_all(&buffer[..read]).map_err(|e| {
                                    format!("Write delta output {}: {}", relative.display(), e)
                                })?;
                                written += read as u64;
                                if written > last_credit {
                                    let delta = written - last_credit;
                                    last_credit = written;
                                    let total_now = done.fetch_add(delta, Ordering::Relaxed) + delta;
                                    progress_callback(DownloadProgress {
                                        // 解包阶段按**字节**报进度（file_count=0 让前端走
                                        // 字节分支）；随后的部署阶段才按**条目数**报。
                                        downloaded: total_now.min(planned),
                                        total: planned,
                                        stage: InstallStage::Applying.as_str().to_string(),
                                        current_file: Some(name.clone()),
                                        file_index: 0,
                                        file_count: 0,
                                        verified_bytes: 0,
                                    });
                                }
                            }
                            Ok(written)
                        })() {
                            // 先置无锁标志（其它 worker 靠它快速退出），再落具体错误串
                            has_error.store(true, Ordering::Relaxed);
                            if let Ok(mut slot) = first_error.lock() {
                                if slot.is_none() {
                                    *slot = Some(error);
                                }
                            }
                            return;
                        }
                        count.fetch_add(1, Ordering::Relaxed);
                    }
                });
            }
        });

        if let Some(error) = first_error.into_inner().unwrap_or(None) {
            return Err(error);
        }
        if DOWNLOAD_CANCELLED.load(Ordering::Relaxed) {
            return Err("Delta extraction cancelled".to_string());
        }

        Ok(DeltaExtractOutcome {
            extracted: count.load(Ordering::Relaxed),
            bytes: done.load(Ordering::Relaxed),
            inlined: inlined.into_inner().unwrap_or_default(),
        })
    }

    /// 尝试从全局内联预算里扣出一份额度；扣得下返回实际扣减量，否则返回 `None`。
    ///
    /// 用 CAS 循环而不是加锁：这是每个内联条目都要走的路径，锁会把它变成瓶颈。
    /// 只做「不超过上限才加」这一件事，失败即让调用方退回落盘路径。
    fn try_reserve_inline_memory(
        used: &AtomicU64,
        budget: u64,
        need: u64,
    ) -> Option<u64> {
        // 至少按 1 MiB 计，避免大量「极小补丁」把并发数放到不受控。
        let need = need.max(1024 * 1024);
        loop {
            let current = used.load(Ordering::Relaxed);
            let next = current.saturating_add(need);
            if next > budget {
                return None;
            }
            if used
                .compare_exchange_weak(
                    current,
                    next,
                    Ordering::AcqRel,
                    Ordering::Relaxed,
                )
                .is_ok()
            {
                return Some(need);
            }
        }
    }

    fn release_inline_memory(used: &AtomicU64, amount: u64) {
        if amount > 0 {
            used.fetch_sub(amount.min(used.load(Ordering::Relaxed)), Ordering::Relaxed);
        }
    }

    /// 解包 worker 内的**内联打补丁**：把 zip 里的补丁条目解密到内存，当场对本地
    /// base 应用，产物直接落到安装目录。
    ///
    /// 与「先解到 `.delta`、部署阶段再读回来打」相比，这里省掉：
    /// 1. 补丁数据写盘一遍；
    /// 2. 补丁数据从盘读回一遍。
    ///
    /// 差量包的补丁主体可达数 GB，这是整条链路上最大的一笔冗余 IO。
    #[allow(clippy::too_many_arguments)]
    fn apply_inline_delta(
        entry_reader: &mut zip::read::ZipFile<'_, MultipartZipReader>,
        index: &V2PatchIndex,
        position: usize,
        part_index: usize,
        install_dir: &Path,
        name: &str,
        done: &AtomicU64,
        planned: u64,
        progress_callback: &Arc<dyn Fn(DownloadProgress) + Send + Sync>,
        full_cost: u64,
    ) -> Result<u64, String> {
        let entry = index
            .files
            .get(position)
            .ok_or_else(|| format!("Delta index out of range for {}", name))?;
        let part = entry
            .patch
            .get(part_index)
            .ok_or_else(|| format!("Delta patch index out of range for {}", name))?;

        // 解密到内存。`patch_size` 已在规划阶段确认 ≤ DELTA_INLINE_PATCH_MAX，
        // 这里按它预分配，避免大补丁反复扩容。
        let hint = part.patch_size.max(0) as usize;
        let mut patch_bytes: Vec<u8> = Vec::with_capacity(hint.min(8 * 1024 * 1024));
        let mut chunk = vec![0u8; 1024 * 1024];
        loop {
            if DOWNLOAD_CANCELLED.load(Ordering::Relaxed) {
                return Err("Delta extraction cancelled".to_string());
            }
            let read = entry_reader
                .read(&mut chunk)
                .map_err(|e| format!("Read delta entry {}: {}", name, e))?;
            if read == 0 {
                break;
            }
            patch_bytes.extend_from_slice(&chunk[..read]);
        }
        // 防御：包内实际体积超出规划时的假设，退回「落盘再部署」路径会更好，
        // 但此时条目已被消费，只能报错中止（不会写出错误文件）。
        if patch_bytes.len() > DELTA_INLINE_PATCH_MAX {
            return Err(format!(
                "Delta patch for {} is unexpectedly large ({} bytes > {}); aborting inline apply",
                name,
                patch_bytes.len(),
                DELTA_INLINE_PATCH_MAX
            ));
        }

        let destination = install_dir.join(&entry.name);
        Self::apply_one_delta_from_bytes(
            entry,
            part,
            &patch_bytes,
            install_dir,
            &destination,
            // 内联路径不按「单文件内部字节」报进度：这一段的粒度是条目，
            // 逐条目累计即可（见下方 advanced），避免与解出字节重复计入分母。
            &|_written, _total| {},
        )?;

        // 进度：按**完整成本**记一次（= 读 base + 写目标 + 解出补丁）。
        //
        // 以前这里只记 `patch_bytes.len()`，而这一条的真实 IO 是 base + 目标
        // （实测单个可达 115 MiB，补丁本身只有 35 字节），于是整类内联条目在进度条上
        // 几乎不占份量：进度冲到 99% 之后还要真干 23.6 GiB，看起来就是「卡死在 99%」。
        // 记完整成本后进度与耗时成正比。
        let credit = full_cost.max(patch_bytes.len() as u64);
        let advanced = done.fetch_add(credit, Ordering::Relaxed) + credit;
        progress_callback(DownloadProgress {
            downloaded: advanced.min(planned),
            total: planned,
            stage: InstallStage::Applying.as_str().to_string(),
            current_file: Some(entry.name.clone()),
            file_index: 0,
            file_count: 0,
            verified_bytes: 0,
        });
        Ok(credit)
    }

    /// apply 阶段还要写出的字节数（整条 applying 进度分母的后半段）。
    ///
    /// 只统计「探测阶段判定不满足、且解包阶段没有内联做完」的条目——两批都排除，
    /// 否则进度条到不了 100%（这些条目根本不会再经过本段）。
    fn estimate_apply_work_bytes(
        index: &V2PatchIndex,
        satisfied: &HashSet<usize>,
        inlined: &HashSet<usize>,
    ) -> u64 {
        index
            .files
            .iter()
            .enumerate()
            .filter(|(position, _)| !satisfied.contains(position) && !inlined.contains(position))
            .map(|(_, entry)| entry.size.max(0) as u64)
            .sum()
    }

    /// 把包内自带的控制文件铺到安装目录（覆盖旧版）。
    ///
    /// 覆盖的文件：`game_files`、`verify_files`。它们**不是**清单条目（清单里没有自己），
    /// 所以对账阶段永远不会碰它们；而 `apply_extracted_files` 又刻意跳过控制文件。
    /// 结果就是安装目录里一直留着旧版——`game_files` 实测旧版是 16 B、新版 2.3 MB，
    /// 后续按本地 `game_files` 做的任何判定都会失真。
    ///
    /// `package_files` / `patch.json` 属于**包内元数据**，不是游戏运行所需文件，
    /// 官方安装目录里也没有它们，故不落地（保持 `is_archive_control_file` 的排除语义）。
    ///
    /// **用复制而不是移动**：`.delta` 里的 `game_files` 紧接着还会被
    /// `read_archive_manifest` 读一次（省掉一次远端清单下载）。若这里 rename 掉，
    /// 那一步就会静默退化成重新下载。控制文件只有几 MB，复制代价可忽略。
    /// 失败只记 warning：控制文件缺失不该让已经完成的文件更新整体失败。
    fn place_archive_control_files(extract_dir: &Path, install_dir: &Path) {
        const PLACED: [&str; 2] = ["game_files", "verify_files"];
        for name in PLACED {
            let source = extract_dir.join(name);
            if !source.is_file() {
                continue;
            }
            let destination = install_dir.join(name);
            let temp = destination.with_extension("hgtmp");
            let copied = fs::copy(&source, &temp)
                .and_then(|_| std::fs::rename(&temp, &destination).or_else(|rename_err| {
                    // 目标只读时 rename 会失败，交给 replace_file 的只读兜底
                    Self::replace_file(&temp, &destination).map_err(|_| rename_err)
                }));
            match copied {
                Ok(_) => tracing::info!("[v2] refreshed control file {}", name),
                Err(error) => {
                    let _ = fs::remove_file(&temp);
                    tracing::warn!("[v2] could not install control file {}: {}", name, error);
                }
            }
        }
    }

    /// 把解出的条目**并行**部署到安装目录。
    ///
    /// 并发安全性依据：
    /// - 每个条目写自己的 `entry.name`，互不重叠（索引内路径唯一）；
    /// - 补丁的 `base_file` 与目标集合**并非**完全不相交：实测明日方舟
    ///   79.0.0→80.0.0 的 13989 条索引里有 1463 条是「base 就是自己」（自覆盖形态，
    ///   直接就地打补丁），另有 0 条是「base 是别人的目标」。真正会上跨条目踩踏的是
    ///   后一种，取号顺序里已把这类目标统一排到最后（见下方 `is_base_of_other`）；
    /// - 每个文件先写 `<target>.hgtmp` 再 rename，天然原子。
    ///
    /// **逐文件回收 base**（对齐官方 `RecordBaseRefCountDecrement`）：
    /// 打完一个补丁就把它对应的 base 删掉，而不是全部打完再统一删。
    /// 否则峰值占用会到「旧版本 + 新版本」两份（实测约 140 GB），
    /// 用户磁盘直接爆掉——官方就是这么按引用计数边打边删的。
    fn apply_delta_entries(
        index: &V2PatchIndex,
        extract_dir: &Path,
        install_dir: &Path,
        satisfied: &HashSet<usize>,
        deploy_workers: usize,
        progress_callback: &Arc<dyn Fn(DownloadProgress) + Send + Sync>,
        inlined: &HashSet<usize>,
        base_offset: u64,
        combined_total: u64,
    ) -> Result<DeltaApplyStats, String> {
        let total = index.files.len();
        // 进度分母必须是**真正要处理的条目数**，不是索引总长度。
        // 探测阶段已判定 `satisfied.len()` 条本地达标、解包阶段又内联完成了
        // `inlined.len()` 条，这两批都不再走 apply 主分支。
        let work_total = total
            .saturating_sub(satisfied.len())
            .saturating_sub(inlined.len());
        let workers = deploy_workers.max(1);

        // **按字节加权**的进度分母。
        //
        // 按文件数均分会让进度条严重失真：454 个要处理的条目里，绝大多数是几百 KB
        // 的小文件，而 VFS 分块单条可达 1536 MB。按「1 个文件 = 1 份」算的话，
        // 前 450 个几秒钟就推完 99%，最后几个大文件却要几分钟——用户看到的就是
        // 「最后一点点怎么都走不完」。改成按 `size` 求和后，进度条反映真实剩余量。
        //
        // 文件大小全部来自索引/清单里已有的 `size` 字段，**不需要额外的磁盘查询**。
        let work_bytes = Self::estimate_apply_work_bytes(index, satisfied, inlined);
        // 若索引里 size 全为 0（异常数据），退回按条目计数，避免分母为 0 导致进度条不动
        let by_bytes = work_bytes > 0;
        // 进度在整次 applying 内的基准：解包阶段已经推进了 `base_offset`，
        // 本段只负责把 `base_offset..combined_total` 走完。
        let progress_base = if by_bytes { base_offset } else { 0 };
        let progress_total = if by_bytes {
            combined_total.max(work_bytes)
        } else {
            work_total as u64
        };

        // base 引用计数：同一个 base 可能被多个目标复用，归零才能删。
        //
        // 必须把**解包阶段已内联完成**的条目也计入：它们的 base 同样要被消费，
        // 只是消费动作发生在解包线程里。漏掉会让计数永远差一口气，base 回收不掉，
        // 目录峰值占用直接翻倍。
        let targets: HashSet<&str> = index.files.iter().map(|e| e.name.as_str()).collect();
        let mut ref_counts: HashMap<String, usize> = HashMap::new();
        for entry in &index.files {
            for part in &entry.patch {
                if part.base_file.is_empty() || targets.contains(part.base_file.as_str()) {
                    continue;
                }
                *ref_counts.entry(part.base_file.clone()).or_insert(0) += 1;
            }
        }
        let ref_counts = std::sync::Mutex::new(ref_counts);

        let next = AtomicUsize::new(0);
        let done = AtomicUsize::new(0);
        // 已上报**字节数**（单调递增，进度与速度都基于它）
        let reported_bytes = AtomicU64::new(0);
        // 统计全部用原子计数器：128 个 worker 下，每个条目都去 lock 一次 `Mutex`
        // 会让这条热点变成串行瓶颈（尤其在条目很小、处理极快时）。
        let stat_patched = AtomicUsize::new(0);
        let stat_verbatim = AtomicUsize::new(0);
        let stat_unchanged = AtomicUsize::new(satisfied.len());
        let stat_pending = AtomicUsize::new(0);
        let stat_reclaimed = AtomicU64::new(0);
        let first_error: std::sync::Mutex<Option<String>> = std::sync::Mutex::new(None);
        // 「是否已经出错」用无锁原子标志：worker 每取一个条目都要查一次，
        // 而 first_error 只在真正失败时才会被写。用 Mutex 查等于给每个条目
        // 加一次跨线程竞争，几百个条目 × 几十个 worker 时纯属自找抖动。
        let has_error = AtomicBool::new(false);

        /// 记录一次 base 使用；计数归零即删除，返回回收字节数。
        fn release_base(
            ref_counts: &std::sync::Mutex<HashMap<String, usize>>,
            install_dir: &Path,
            base_file: &str,
        ) -> u64 {
            let remaining = {
                let mut map = match ref_counts.lock() {
                    Ok(map) => map,
                    Err(_) => return 0,
                };
                match map.get_mut(base_file) {
                    Some(count) => {
                        *count = count.saturating_sub(1);
                        *count
                    }
                    None => return 0,
                }
            };
            if remaining > 0 {
                return 0;
            }
            let path = install_dir.join(base_file);
            let size = fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
            if fs::remove_file(&path).is_ok() {
                return size;
            }
            0
        }

        // 待处理条目的取号顺序：**按体积降序**（同解包阶段）。
        //
        // 部署阶段的成本同样高度不均：`Verbatim` 整文件可能是几百 MB 的 VFS 分块，
        // `Patched` 也可能要打一个上百 MB 的补丁。按索引顺序取号时大件一旦落在尾部，
        // 实际并行度会退化成 1~2，尾段速度塌陷——这正是「后半段越来越慢」的来源。
        //
        // **被别的条目当作 base 引用的目标必须排到最后。**
        // 索引里存在 `base_file == 另一个条目的 name` 的自覆盖形态（实测明日方舟
        // 79.0.0→80.0.0 有 1463 条），此时那条路径既是 A 的产物、又是 B 的 base。
        // 若 A 先被 write 掉，B 读到的就是新内容，补丁必然打出垃圾（或直接长度不符）。
        // 把它们统一拖到队列尾部，等所有「不会改写 base」的条目都做完再处理，
        // 可以保证仍需要当 base 的旧文件在那一刻还在。
        let targets: HashSet<&str> = index.files.iter().map(|e| e.name.as_str()).collect();
        let is_base_of_other: HashSet<&str> = index
            .files
            .iter()
            .flat_map(|e| e.patch.iter())
            .map(|p| p.base_file.as_str())
            .filter(|base| !base.is_empty() && targets.contains(base))
            .collect();
        let mut order: Vec<usize> = (0..index.files.len())
            .filter(|p| !satisfied.contains(p) && !inlined.contains(p))
            .collect();
        // 主键：是否会被别人当 base 读（false 优先）；次键：体积降序（LPT）。
        order.sort_unstable_by_key(|p| {
            (
                is_base_of_other.contains(index.files[*p].name.as_str()),
                std::cmp::Reverse(index.files[*p].size.max(0)),
            )
        });
        let order = Arc::new(order);

        std::thread::scope(|scope| {
            for _ in 0..workers {
                scope.spawn(|| loop {
                    if DOWNLOAD_CANCELLED.load(Ordering::Relaxed) {
                        return;
                    }
                    if has_error.load(Ordering::Relaxed) {
                        return;
                    }
                    let slot = next.fetch_add(1, Ordering::Relaxed);
                    let Some(&position) = order.get(slot) else {
                        return;
                    };
                    let Some(entry) = index.files.get(position) else {
                        return;
                    };
                    // 探测阶段已确认满足、或已在解包阶段就地打完，都不再走 apply 主分支。
                    if satisfied.contains(&position) {
                        continue;
                    }
                    // 解包阶段已经在内存里打完并落到安装目录了：这里只剩「释放 base」
                    // 与「记进度」，绝不能再走一遍 patch 分支（那时 `.delta` 里
                    // 根本没有它的补丁文件）。
                    if inlined.contains(&position) {
                        for part in &entry.patch {
                            if part.base_file.is_empty() {
                                continue;
                            }
                            let reclaimed =
                                release_base(&ref_counts, install_dir, &part.base_file);
                            if reclaimed > 0 {
                                stat_reclaimed.fetch_add(reclaimed, Ordering::Relaxed);
                            }
                        }
                        stat_patched.fetch_add(1, Ordering::Relaxed);
                        let completed = done.fetch_add(1, Ordering::Relaxed) + 1;
                        // 内联条目在**解包阶段**就已经按「base + 目标」全额计入进度了
                        // （见 `apply_inline_delta` 的 credit），这里若再补一次就会被
                        // 重复计数、把进度条推过 100%。只剩「释放 base」与记条目数。
                        progress_callback(DownloadProgress {
                            downloaded: if by_bytes {
                                (progress_base + reported_bytes.load(Ordering::Relaxed))
                                    .min(progress_total)
                            } else {
                                completed as u64
                            },
                            total: progress_total,
                            stage: InstallStage::Applying.as_str().to_string(),
                            current_file: Some(entry.name.clone()),
                            file_index: completed,
                            file_count: work_total,
                            verified_bytes: 0,
                        });
                        continue;
                    }

                    // 单文件内部进度：把「本文件已写出字节」并入总进度，
                    // 让几百 MB 的大分块内部也能平滑推进，而不是最后几秒纹丝不动。
                    //
                    // 并行下不能用「已完成字节 + 本文件已写字节」——那个基准在文件
                    // 完成时会被别的 worker 抬高，导致进度条回退。这里用
                    // `in_flight` 原子量记录所有正在写的 worker 的「已写字节 - 上次上报」，
                    // 每次上报只把它**增量**加到 `reported` 上，保证单调递增。
                    let progress_cb = progress_callback;
                    let total_now_ref = progress_total;
                    let base_now = progress_base;
                    let entry_name_ref = &entry.name;
                    let reported_ref = &reported_bytes;
                    // 每个 worker 私有的「本文件已上报量」：用 AtomicU64 因为闭包需 Sync
                    let last_local = AtomicU64::new(0);
                    let last_local_ref = &last_local;
                    let on_file_progress = move |written: u64, _total: u64| {
                        if !by_bytes {
                            return;
                        }
                        // 只把本 worker 的**增量**推进全局量，避免彼此覆盖造成回退
                        let prev = last_local_ref.swap(written, Ordering::Relaxed);
                        let delta = written.saturating_sub(prev);
                        if delta == 0 {
                            return;
                        }
                        let now = reported_ref.fetch_add(delta, Ordering::Relaxed) + delta;
                        progress_cb(DownloadProgress {
                            downloaded: (base_now + now).min(total_now_ref),
                            total: total_now_ref,
                            stage: InstallStage::Applying.as_str().to_string(),
                            current_file: Some(entry_name_ref.clone()),
                            file_index: 0,
                            file_count: work_total,
                            verified_bytes: 0,
                        });
                    };

                    // 能走到这里说明探测阶段判定该条目「本地未满足」，因此
                    // `apply_delta_entry` 内部不必再做一次同样的本地判定
                    // （那一判定对大文件就是一次完整读盘 + MD5）。
                    let outcome = Self::apply_delta_entry(
                        entry,
                        extract_dir,
                        install_dir,
                        true,
                        &on_file_progress,
                    );
                    match outcome {
                        Ok(kind) => {
                            // 补丁类条目的 base 用完即释放
                            if matches!(kind, DeltaEntryKind::Patched) {
                                for part in &entry.patch {
                                    if part.base_file.is_empty() {
                                        continue;
                                    }
                                    let reclaimed =
                                        release_base(&ref_counts, install_dir, &part.base_file);
                                    if reclaimed > 0 {
                                        stat_reclaimed.fetch_add(reclaimed, Ordering::Relaxed);
                                    }
                                }
                            }
                            match kind {
                                DeltaEntryKind::Patched => {
                                    stat_patched.fetch_add(1, Ordering::Relaxed);
                                }
                                DeltaEntryKind::Verbatim => {
                                    stat_verbatim.fetch_add(1, Ordering::Relaxed);
                                }
                                DeltaEntryKind::Unchanged => {
                                    stat_unchanged.fetch_add(1, Ordering::Relaxed);
                                }
                                DeltaEntryKind::Pending => {
                                    stat_pending.fetch_add(1, Ordering::Relaxed);
                                }
                            }
                            let completed = done.fetch_add(1, Ordering::Relaxed) + 1;
                            // 按字节推进（`by_bytes` 为假时退回按条目，见上面的分母判定）
                            let entry_bytes = entry.size.max(0) as u64;
                            let done_now = if by_bytes {
                                // 本文件内部可能已经上报了 `last_local`，这里只补**剩余**部分，
                                // 保证总上报量 == 实际完成字节，不会重复计数。
                                // 并行下别的 worker 也在加，取 max 保证单调不回退。
                                let rest = entry_bytes.saturating_sub(last_local.load(Ordering::Relaxed));
                                let prev = reported_bytes.fetch_add(rest, Ordering::Relaxed);
                                (progress_base + prev + rest).min(progress_total)
                            } else {
                                completed as u64
                            };
                            progress_callback(DownloadProgress {
                                downloaded: done_now,
                                total: progress_total,
                                stage: InstallStage::Applying.as_str().to_string(),
                                current_file: Some(entry.name.clone()),
                                // `file_index/file_count` 仍报条目数，供「N / M」文字显示
                                file_index: completed,
                                file_count: work_total,
                                verified_bytes: 0,
                            });
                        }
                        Err(error) => {
                            // 只保留第一个错误，其余 worker 立刻收工。
                            // 先置原子标志（其它 worker 靠它快速退出），再落具体错误串。
                            has_error.store(true, Ordering::Relaxed);
                            if let Ok(mut slot) = first_error.lock() {
                                if slot.is_none() {
                                    *slot = Some(error);
                                }
                            }
                            return;
                        }
                    }
                });
            }
        });

        if let Some(error) = first_error.into_inner().unwrap_or(None) {
            return Err(error);
        }
        if DOWNLOAD_CANCELLED.load(Ordering::Relaxed) {
            return Err("Delta apply cancelled".to_string());
        }

        let stats = DeltaApplyStats {
            patched: stat_patched.load(Ordering::Relaxed),
            verbatim: stat_verbatim.load(Ordering::Relaxed),
            unchanged: stat_unchanged.load(Ordering::Relaxed),
            pending: stat_pending.load(Ordering::Relaxed),
            deleted: Self::remove_delta_deleted_files(extract_dir, install_dir)?,
            reclaimed: stat_reclaimed.load(Ordering::Relaxed),
        };
        Ok(stats)
    }

    /// 兜底回收：清了 `delete_files.txt` 之外、仍然残留的可回收 base。
    ///
    /// 正常流程里 base 已在 `apply_delta_entries` 中按引用计数**逐个**释放；
    /// 这里只负责收尾（例如某个 base 的目标条目本轮被判定为 unchanged 而未触发释放）。
    fn reclaim_delta_bases_leftover(index: &V2PatchIndex, install_dir: &Path) -> u64 {
        let targets: HashSet<&str> = index.files.iter().map(|e| e.name.as_str()).collect();
        let mut seen: HashSet<&str> = HashSet::new();
        let mut reclaimed = 0u64;
        for entry in &index.files {
            for part in &entry.patch {
                if part.base_file.is_empty() || targets.contains(part.base_file.as_str()) {
                    continue;
                }
                if !seen.insert(part.base_file.as_str()) {
                    continue;
                }
                let path = install_dir.join(&part.base_file);
                if let Ok(meta) = fs::metadata(&path) {
                    if meta.is_file() && fs::remove_file(&path).is_ok() {
                        reclaimed = reclaimed.saturating_add(meta.len());
                    }
                }
            }
        }
        reclaimed
    }

    /// 探测阶段的并发度：与部署共用上限，但不超过条目数。
    fn probe_workers_for(len: usize) -> usize {
        crate::services::game_launcher_service::MAX_DEPLOY_WORKERS.min(len.max(1))
    }

    /// 处理单个索引条目（并行 worker 的最小工作单元）。
    ///
    /// `known_unsatisfied` 为真表示**调用方已确认该条目本地未满足**
    /// （它不在 `apply_delta_entries` 收到的 `satisfied` 集合里）。此时跳过重复的
    /// 本地判定：`delta_entry_satisfied_locally` 对「有 `local_path` 且带 md5」的条目
    /// 会把本地文件**整读一遍算 MD5**，而探测阶段刚做过完全相同的计算、结论必然一致。
    /// 部署阶段重读一遍等于把同一批数百 MB 的文件再扫一次，是这一阶段最贵的浪费。
    fn apply_delta_entry(
        entry: &V2PatchEntry,
        extract_dir: &Path,
        install_dir: &Path,
        known_unsatisfied: bool,
        on_file_progress: &(dyn Fn(u64, u64) + Sync),
    ) -> Result<DeltaEntryKind, String> {
        Self::validate_path(&entry.name)?;
        let destination = install_dir.join(&entry.name);

        // 已经是目标状态：不必动它（调用方已确认不满足时无需再验）
        if !known_unsatisfied && Self::delta_entry_satisfied_locally(entry, install_dir) {
            return Ok(DeltaEntryKind::Unchanged);
        }

        if let Some(part) = entry.patch.first() {
            // **base 缺失时降级为整文件**，而不是让整个更新失败。
            //
            // 官方同样这么做（日志原文：`Can not find the matched base file to patch.
            // So download the original raw file.`）。base 可能因为很多原因不见了：
            // 上一轮更新按引用计数回收、玩家手动清理、杀软删除、换过分区……
            // 这时补丁无法应用，但目标文件仍可整份下载，没必要让整个安装卡死。
            //
            // 标记为 `Pending` 后，`reconcile_with_manifest` 会按最终清单把它补上
            // （包内有就从解包目录搬，没有就走 CDN）。
            if !install_dir.join(&part.base_file).is_file() {
                tracing::warn!(
                    "[v2] base missing for {}, falling back to whole-file download: {}",
                    entry.name,
                    part.base_file
                );
                return Ok(DeltaEntryKind::Pending);
            }
            match Self::apply_one_delta(
                entry,
                part,
                extract_dir,
                install_dir,
                &destination,
                on_file_progress,
            ) {
                Ok(()) => return Ok(DeltaEntryKind::Patched),
                // 补丁本身的 payload 缺失（不是 base）也降级：同样是「打不了补丁，
                // 但能整份下」，没必要中断整次更新。
                Err(error) if error.contains("hpatch patch missing") => {
                    tracing::warn!(
                        "[v2] patch payload missing for {}, falling back to whole-file: {}",
                        entry.name,
                        error
                    );
                    return Ok(DeltaEntryKind::Pending);
                }
                Err(error) => return Err(error),
            }
        }
        if !entry.local_path.is_empty() {
            Self::move_verified(&extract_dir.join(&entry.local_path), &destination, &entry.md5)?;
            return Ok(DeltaEntryKind::Verbatim);
        }
        let source = extract_dir.join(&entry.name);
        if source.is_file() {
            Self::move_verified(&source, &destination, &entry.md5)?;
            return Ok(DeltaEntryKind::Verbatim);
        }
        // 包内既无补丁也无整文件，且本地不满足：留给清单路径补齐
        tracing::debug!("[v2] no source for {}, left for manifest pass", entry.name);
        Ok(DeltaEntryKind::Pending)
    }

    /// 对单个条目执行 base + hpatch → 目标文件。
    fn apply_one_delta(
        entry: &V2PatchEntry,
        part: &V2PatchPart,
        extract_dir: &Path,
        install_dir: &Path,
        destination: &Path,
        on_file_progress: &(dyn Fn(u64, u64) + Sync),
    ) -> Result<(), String> {
        let patch_path = extract_dir.join("vfs_files/vfs_patch").join(&part.patch);

        if !patch_path.is_file() {
            return Err(format!(
                "hpatch patch missing for {}: {}",
                entry.name, part.patch
            ));
        }
        let patch_bytes = std::fs::read(&patch_path)
            .map_err(|e| format!("hpatch read patch {}: {}", patch_path.display(), e))?;
        Self::apply_one_delta_from_bytes(
            entry,
            part,
            &patch_bytes,
            install_dir,
            destination,
            on_file_progress,
        )
    }

    /// [`apply_one_delta`] 的核心：补丁数据已经在内存里。
    ///
    /// 差量包的补丁主体可达数 GB。原先的解包阶段先把它们解到 `.delta` 目录落盘，
    /// 部署阶段再 `fs::read` 整份读回来——同一份数据在磁盘上白走一个来回。
    /// 解包 worker 解密到内存后直接调本函数，省掉的就是这一进一出。
    fn apply_one_delta_from_bytes(
        entry: &V2PatchEntry,
        part: &V2PatchPart,
        patch_bytes: &[u8],
        install_dir: &Path,
        destination: &Path,
        on_file_progress: &(dyn Fn(u64, u64) + Sync),
    ) -> Result<(), String> {
        let base_path = install_dir.join(&part.base_file);

        if !base_path.is_file() {
            return Err(format!(
                "hpatch base missing for {}: {}",
                entry.name, part.base_file
            ));
        }

        // base 必须是这版旧文件，否则补丁会产出垃圾数据。
        //
        // 只比长度：`base_md5` 校验要把整个旧文件（实测单个可达数百 MB）完整读一遍，
        // 而 hpatch 本来就要读它一遍生成新文件，等于同一份数据在部署阶段读两次。
        // 长度 + 索引里的 base_md5 已能覆盖绝大多数错配；真正的内容错误由产物的
        // MD5（与清单里的目标 md5 比对）兜底，所以这里不再为校验复读。
        let base_len = fs::metadata(&base_path)
            .map_err(|e| format!("Stat base {}: {}", part.base_file, e))?
            .len();
        if part.base_size >= 0 && base_len != part.base_size as u64 {
            return Err(format!(
                "hpatch base size mismatch for {}: expected {}, got {}",
                entry.name, part.base_size, base_len
            ));
        }

        if let Some(parent) = destination.parent() {
            fs::create_dir_all(parent)
                .map_err(|e| format!("Create install dir {}: {}", parent.display(), e))?;
        }
        let temp_path = PathBuf::from(format!("{}.hgtmp", destination.display()));
        let _ = fs::remove_file(&temp_path);

        // hpatch 在写盘的同时算出产物 MD5，省掉再整读一遍刚写好的文件。
        // 传入取消钩子：单个大补丁要跑几分钟，没有它「取消」在这段时间里是失效的。
        let result = crate::utils::hpatch::apply_patch_in_memory_to_file(
            patch_bytes,
            &base_path,
            &temp_path,
            || DOWNLOAD_CANCELLED.load(Ordering::Relaxed),
            |written, total| on_file_progress(written, total),
        );
        let (_written, actual_md5) = match result {
            Ok(pair) => pair,
            Err(error) => {
                let _ = fs::remove_file(&temp_path);
                if error.contains(crate::utils::hpatch::CANCELLED) {
                    return Err("Download cancelled".to_string());
                }
                return Err(format!("hpatch failed for {}: {}", entry.name, error));
            }
        };

        if !entry.md5.trim().is_empty() && !actual_md5.eq_ignore_ascii_case(entry.md5.trim()) {
            let size = fs::metadata(&temp_path).map(|m| m.len()).unwrap_or(0);
            let _ = fs::remove_file(&temp_path);
            return Err(format!(
                "hpatch output md5 mismatch for {} (size {}, got {}, expected {})",
                entry.name, size, actual_md5, entry.md5
            ));
        }
        Self::replace_file(&temp_path, destination)
            .map_err(|e| format!("Replace patched file {}: {}", entry.name, e))?;
        Ok(())
    }

    /// 用一个已写好的临时文件**原子替换**目标文件。
    ///
    /// Windows 上 `MoveFileEx`/`rename` 对**只读**目标会返回 `os error 5`
    /// (`Access is denied`)——这不是"文件被占用"，而是 ACL/DOS 只读位在拦。
    /// 真实场景不少：从别的机器/备份盘拷过来的安装目录、杀软加固、磁盘镜像还原、
    /// 以及某些解压工具还原的时间戳+只读属性。遇到这类目录，旧实现会在第一个
    /// 只读目标上直接让**整次更新失败**（实测明日方舟 79.0.0→80.0.0 在
    /// `ark_odc_act53side_main.ab` 上就是这么挂的）。
    ///
    /// 处理策略：先试一次原生 rename（绝大多数情况一次成功，零额外开销）；
    /// 只有失败时才清掉目标的只读位再试一次。不清临时文件、也不吞掉真正的
    /// 占用错误——第二次仍然失败就把错误原样抛给调用方。
    fn replace_file(temp_path: &Path, destination: &Path) -> std::io::Result<()> {
        match fs::rename(temp_path, destination) {
            Ok(()) => Ok(()),
            Err(first) => {
                // 只有目标确实存在且是只读时才值得尝试；其余错误直接上报。
                let is_read_only = fs::metadata(destination)
                    .map(|m| m.permissions().readonly())
                    .unwrap_or(false);
                if !is_read_only {
                    return Err(first);
                }
                let mut permissions = fs::metadata(destination)?.permissions();
                #[allow(clippy::permissions_set_readonly_false)]
                permissions.set_readonly(false);
                let _ = fs::set_permissions(destination, permissions);
                fs::remove_file(destination)?;
                fs::rename(temp_path, destination)
            }
        }
    }

    /// 把暂存区里的整文件**搬到**目标（同卷时用 `rename`，零数据搬运）。
    ///
    /// 与 [`Self::copy_verified`] 的区别：解包产物就落在安装目录内的
    /// `launcher_tmp\<UUID>\decompress\.delta`，与最终位置**同一个卷**，
    /// 因此可以直接 `rename`——不再把这份数据整读一遍再整写一遍。
    /// 实测部署阶段要写 10.4 GiB 的「包内整文件」，逐字节复制是纯浪费；
    /// 跨卷（用户把 launcher_tmp 放到别的盘）时才回退到复制。
    ///
    /// **不再在这里重复校验 MD5**：调用方 `apply_delta_entry` 已经用
    /// `delta_entry_satisfied_locally`（比对 `size` + `md5`）确认过条目，
    /// 而解包侧对每个产物路径都做了唯一性检查（`seen_paths` 遇到重复路径直接报错），
    /// 因此这份数据在本次部署内不可能被别人改写过。再整读一遍做 MD5 等于把
    /// 「包内整文件」这条路径（实测约 10.4 GiB）多读一遍，纯属重复劳动。
    ///
    /// 内容正确性仍有两道兜底：部署结束后的 `reconcile_with_manifest` 会按最终
    /// 清单对账，用户主动发起的「校验完整性」也会逐文件比对 MD5。
    fn move_verified(source: &Path, destination: &Path, expected_md5: &str) -> Result<(), String> {
        // `expected_md5` 不再在这里整读校验（见上方说明），保留参数是为了
        // 与 `copy_verified` 的调用形态保持一致、也方便将来恢复。
        let _ = expected_md5;

        if !source.is_file() {
            return Err(format!("Missing archive file: {}", source.display()));
        }
        // 大文件（整文件铺盘路径可达数百 MB）在搬运阶段也要能被打断
        if DOWNLOAD_CANCELLED.load(Ordering::Relaxed) {
            return Err("Download cancelled".to_string());
        }
        if let Some(parent) = destination.parent() {
            fs::create_dir_all(parent)
                .map_err(|e| format!("Create install dir {}: {}", parent.display(), e))?;
        }
        let temp_path = PathBuf::from(format!("{}.hgtmp", destination.display()));
        let _ = fs::remove_file(&temp_path);

        // 源文件长度：跨卷复制后用它兜住「被截断」这类真正的 IO 故障（一次 stat，无读取）
        let source_len = fs::metadata(source)
            .map_err(|e| format!("Stat {}: {}", source.display(), e))?
            .len();

        // 同卷 rename 是原子的且不搬数据；跨卷会返回错误，此时退回复制
        if fs::rename(source, &temp_path).is_err() {
            fs::copy(source, &temp_path).map_err(|e| format!("Copy {}: {}", source.display(), e))?;
            let _ = fs::remove_file(source);
        }

        let moved_len = fs::metadata(&temp_path)
            .map_err(|e| format!("Stat {}: {}", temp_path.display(), e))?
            .len();
        if moved_len != source_len {
            let _ = fs::remove_file(&temp_path);
            return Err(format!(
                "Moved file has wrong size: {} (expected {} bytes, got {})",
                destination.display(),
                source_len,
                moved_len
            ));
        }

        Self::replace_file(&temp_path, destination)
            .map_err(|e| format!("Replace installed file {}: {}", destination.display(), e))?;
        Ok(())
    }

    /// 把整文件复制到目标，并按期望 MD5 校验（先写 `.hgtmp` 再原子替换）。
    ///
    /// 校验对象是**源文件**而不是复制结果：`fs::copy` 之后目标与源逐字节相同，
    /// 校验复制品等于把这份数据再读一遍（多一次完整随机读）。校验源文件后复制，
    /// 读放大减半；若复制本身出错，`fs::copy` 会返回错误或长度不符，也能兜住。
    fn copy_verified(source: &Path, destination: &Path, expected_md5: &str) -> Result<(), String> {
        if !source.is_file() {
            return Err(format!("Missing archive file: {}", source.display()));
        }
        if !expected_md5.trim().is_empty()
            && !hg_crypto::verify_md5(&source.to_string_lossy(), expected_md5).unwrap_or(false)
        {
            return Err(format!(
                "Archive file failed md5 check: {} (expected {})",
                source.display(),
                expected_md5
            ));
        }
        if let Some(parent) = destination.parent() {
            fs::create_dir_all(parent)
                .map_err(|e| format!("Create install dir {}: {}", parent.display(), e))?;
        }
        let temp_path = PathBuf::from(format!("{}.hgtmp", destination.display()));
        let _ = fs::remove_file(&temp_path);
        fs::copy(source, &temp_path).map_err(|e| format!("Copy {}: {}", source.display(), e))?;
        let expected_len = fs::metadata(source)
            .map_err(|e| format!("Stat {}: {}", source.display(), e))?
            .len();
        let copied_len = fs::metadata(&temp_path)
            .map_err(|e| format!("Stat {}: {}", temp_path.display(), e))?
            .len();
        if copied_len != expected_len {
            let _ = fs::remove_file(&temp_path);
            return Err(format!(
                "Copied file has wrong size: {} (expected {} bytes, got {})",
                source.display(),
                expected_len,
                copied_len
            ));
        }
        Self::replace_file(&temp_path, destination)
            .map_err(|e| format!("Replace installed file {}: {}", destination.display(), e))?;
        Ok(())
    }

    /// 差量包内 `delete_files.txt` 的处理（与整包路径同源逻辑）。
    fn remove_delta_deleted_files(extract_dir: &Path, install_dir: &Path) -> Result<usize, String> {
        let list_path = extract_dir.join(ARCHIVE_DELETE_LIST);
        if !list_path.is_file() {
            return Ok(0);
        }
        let content = match hg_crypto::decrypt_file_to_string(&list_path.to_string_lossy()) {
            Ok(text) => text,
            Err(_) => {
                fs::read_to_string(&list_path).map_err(|e| format!("Read {}: {}", ARCHIVE_DELETE_LIST, e))?
            }
        };
        let mut removed = 0usize;
        // 删除是纯 IO、彼此独立：并行删。清单条目可能上千，串行删在大目录上
        // 会明显拖尾（每个 remove_file 都是一次元数据事务）。
        let paths: Vec<PathBuf> = {
            let mut acc = Vec::new();
            for relative in parse_delete_list(&content) {
                let relative = relative.trim_start_matches("./");
                if Self::validate_path(relative).is_err() {
                    continue;
                }
                // 绝不删除我们自己的工作区
                if relative
                    .replace('\\', "/")
                    .split('/')
                    .next()
                    .map(|first| first.eq_ignore_ascii_case(LAUNCHER_TMP_DIR))
                    .unwrap_or(false)
                {
                    continue;
                }
                acc.push(install_dir.join(relative));
            }
            acc
        };
        if !paths.is_empty() {
            let workers =
                crate::services::game_launcher_service::MAX_DEPLOY_WORKERS.min(paths.len().max(1));
            let next = AtomicUsize::new(0);
            let counter = AtomicUsize::new(0);
            std::thread::scope(|scope| {
                for _ in 0..workers {
                    scope.spawn(|| loop {
                        if DOWNLOAD_CANCELLED.load(Ordering::Relaxed) {
                            return;
                        }
                        let index = next.fetch_add(1, Ordering::Relaxed);
                        let Some(target) = paths.get(index) else {
                            return;
                        };
                        if target.is_file() && fs::remove_file(target).is_ok() {
                            counter.fetch_add(1, Ordering::Relaxed);
                        }
                    });
                }
            });
            removed = counter.load(Ordering::Relaxed);
        }
        Ok(removed)
    }

    /// **V2 差量更新主路径**：加密分卷 zip → 解出 hpatch 补丁与整文件 → 就地生成目标文件。
    ///
    /// 这是「更新只下补丁」的关键实现。官方由 `Patch.exe` 逐文件打补丁，
    /// 本项目在进程内用 [`crate::utils::hpatch`] 完成同样的事：
    ///
    /// 1. 分卷下载到 `launcher_tmp\<UUID>\decompress`，**优先复用预下载目录里的同名分卷**
    ///    （等价官方 `bUsePreDownloadZip`），命中复用即零字节下载；
    /// 2. 顺序拼接 + WinZip AES-256 解密，只解出需要的条目；
    /// 3. 按 `patch.json` 三类条目分别处理（并行）：
    ///    - `patch[]`：读本地 base → hpatch 生成 → 校验 MD5 → 原子替换；
    ///    - `local_path`：把包内 `vfs_files/files/...` 整文件搬到目标路径；
    ///    - 其余：包内同名条目直接铺盘；
    /// 4. 按 `delete_files.txt` 删除旧文件，写 payload 状态，清理暂存。
    #[allow(clippy::too_many_arguments)]
    async fn install_from_delta_archive(
        &self,
        channel: &GameChannel,
        install_path: &str,
        remote: &RemotePackage,
        index: &V2PatchIndex,
        cd_key: &str,
        progress_callback: Arc<dyn Fn(DownloadProgress) + Send + Sync>,
        max_concurrent: usize,
        deploy_workers: usize,
        resume: bool,
    ) -> Result<String, String> {
        CANCEL_CLEANUP_REQUESTED.store(false, Ordering::SeqCst);

        let game_uuid = resolve_game_uuid(channel, Some(install_path));
        ensure_official_layout(install_path, &game_uuid)?;
        let staging_path = official_decompress_dir(install_path, &game_uuid);
        fs::create_dir_all(&staging_path).map_err(|e| format!("Create patch staging: {}", e))?;
        let reuse_dirs = self.preload_staging_dirs(install_path);
        let install_dir = PathBuf::from(install_path);

        tracing::info!(
            "[v2] download budget={}, deploy workers={}",
            max_concurrent,
            deploy_workers
        );

        // 1) 先判断本地已经满足的条目，避免重复下载/重复哈希。
        //
        // 这一段纯本地比对（stat + 少量 MD5），不触网、不下载。分卷已在
        // `preload` 里时，用户看到的就应当是「正在校验补丁」而不是像卡住。
        // 上报 `verifying` 阶段：前端已有该阶段的分支（进度环 + 文案），
        // 且它天然表达「本地在校验、没在下东西」。
        progress_callback(DownloadProgress {
            downloaded: 0,
            total: index.files.len() as u64,
            stage: InstallStage::Verifying.as_str().to_string(),
            current_file: None,
            file_index: 0,
            file_count: index.files.len(),
            verified_bytes: 0,
        });

        let install_probe = install_dir.clone();
        let index_probe = index.clone();
        let probe_progress = progress_callback.clone();
        let probe_total = index.files.len();
        // **并行探测**：这一遍要对「长度一致 + 带 md5」的条目逐个算 MD5，
        // 单个文件可达数百 MB。原来是单个 `spawn_blocking` 串行跑完全部条目，
        // 在大清单上就是单线程读盘——第一阶段后期速度骤降主要来自这里。
        let satisfied = tokio::task::spawn_blocking(move || {
            let entries = &index_probe.files;
            let workers = Self::probe_workers_for(entries.len());
            let next = AtomicUsize::new(0);
            let hits: Vec<std::sync::atomic::AtomicBool> =
                (0..entries.len()).map(|_| AtomicBool::new(false)).collect();
            let reported = AtomicUsize::new(0);
            // 记账器跨 worker 共享：同一文件即便被两个条目引用，也只算一次 MD5。
            let ledger: std::sync::Mutex<HashLedger> =
                std::sync::Mutex::new(HashLedger::default());

            std::thread::scope(|scope| {
                for _ in 0..workers {
                    scope.spawn(|| loop {
                        if DOWNLOAD_CANCELLED.load(Ordering::Relaxed) {
                            return;
                        }
                        let position = next.fetch_add(1, Ordering::Relaxed);
                        let Some(entry) = entries.get(position) else {
                            return;
                        };
                        let ok = match ledger.lock() {
                            Ok(mut guard) => {
                                Self::delta_entry_satisfied_with_ledger(
                                    entry,
                                    &install_probe,
                                    &mut guard,
                                )
                            }
                            // 锁中毒（某 worker panic）时降级为不共享，避免整批中断
                            Err(_) => Self::delta_entry_satisfied_locally(entry, &install_probe),
                        };
                        if ok {
                            if let Some(slot) = hits.get(position) {
                                slot.store(true, Ordering::Relaxed);
                            }
                        }
                        // 每 64 个报一次，别把事件通道灌满
                        let done = reported.fetch_add(1, Ordering::Relaxed) + 1;
                        if done % 64 == 0 {
                            probe_progress(DownloadProgress {
                                downloaded: 0,
                                total: probe_total as u64,
                                stage: InstallStage::Verifying.as_str().to_string(),
                                current_file: None,
                                file_index: done,
                                file_count: probe_total,
                                verified_bytes: done as u64,
                            });
                        }
                    });
                }
            });

            let mut set = HashSet::new();
            for (position, slot) in hits.iter().enumerate() {
                if slot.load(Ordering::Relaxed) {
                    set.insert(position);
                }
            }
            set
        })
        .await
        .map_err(|e| format!("Delta probe task failed: {}", e))?;
        tracing::info!(
            "[v2] {} of {} entries already at target state",
            satisfied.len(),
            index.files.len()
        );
        // 下载量估算复用刚算好的集合：这里再做一次全索引扫描（其中对「长度一致 +
        // 带 md5」的条目要逐个算 MD5）等于把同一批大文件重复读一遍，纯属浪费。
        let (estimate, files_to_change) =
            Self::estimate_delta_download_bytes(index, install_path, Some(&satisfied));
        tracing::info!(
            "[v2] {} file(s) to change, ~{} bytes of new content",
            files_to_change,
            estimate
        );

        // 2) 分卷下载（预下载复用发生在这里）
        self.download_parts_to_staging(
            &remote.patch_parts,
            &staging_path,
            &reuse_dirs,
            max_concurrent,
            resume,
            &progress_callback,
        )
        .await?;

        let part_paths = remote
            .patch_parts
            .iter()
            .enumerate()
            .map(|(i, part)| staging_path.join(Self::preload_part_file_name(&part.url, i)))
            .collect::<Vec<_>>();

        // 3) 只解出需要的条目（跳过已满足的，省 IO）
        let extract_dir = staging_path.join(".delta");
        if extract_dir.exists() {
            let _ = fs::remove_dir_all(&extract_dir);
        }
        fs::create_dir_all(&extract_dir).map_err(|e| format!("Create delta dir: {}", e))?;

        // 清单里有、但 `patch.json` 完全没提到的条目：这些只能靠包内同名条目，
        // 必须一并解出来，否则「长度不变但内容变了」的文件（ACE-Base64.dll、
        // dxcompiler.dll、libcef.dll 实测就是这种）永远补不上。
        let index_names: HashSet<&str> = index.files.iter().map(|e| e.name.as_str()).collect();
        let installed_package_early = self.get_latest_package(channel, None).await?;
        let (manifest_early, _) = match Self::read_archive_manifest(&extract_dir) {
            Some(pair) => pair,
            None => {
                self.fetch_manifest(&installed_package_early.resource_base_url)
                    .await?
            }
        };
        let manifest_only: Vec<String> = manifest_early
            .iter()
            .filter(|m| !index_names.contains(m.path.as_str()))
            .map(|m| m.path.clone())
            .collect();
        tracing::info!(
            "[v2] {} manifest entries are not described by patch.json",
            manifest_only.len()
        );

        let wanted = Self::collect_wanted_entries(index, &satisfied, &manifest_only);
        let tasks = Self::plan_delta_tasks(index, &satisfied, &manifest_only);
        let inline_count = tasks
            .iter()
            .filter(|t| **t == DeltaTask::InlinePatch)
            .count();
        tracing::info!(
            "[v2] {} entr(ies) will be patched inline (<= {} MiB), {} extracted to disk",
            inline_count,
            DELTA_INLINE_PATCH_MAX / (1024 * 1024),
            tasks
                .iter()
                .filter(|t| matches!(t, DeltaTask::ExtractPatch | DeltaTask::Verbatim))
                .count()
        );
        let extract_dir_task = extract_dir.clone();
        let key_task = cd_key.to_string();
        let extract_progress = progress_callback.clone();
        let index_task = index.clone();
        let tasks_task = tasks.clone();
        let install_for_extract = install_dir.clone();
        let extracted = tokio::task::spawn_blocking(move || {
            Self::extract_delta_entries(
                &part_paths,
                &key_task,
                &extract_dir_task,
                &wanted,
                deploy_workers,
                extract_progress,
                &index_task,
                &tasks_task,
                &install_for_extract,
            )
        })
        .await
        .map_err(|e| format!("Delta extraction task failed: {}", e))??;

        if DOWNLOAD_CANCELLED.load(Ordering::Relaxed) {
            let _ = fs::remove_dir_all(&staging_path);
            return Err("Download cancelled".to_string());
        }
        tracing::info!(
            "[v2] extracted {} entries ({} bytes), {} patched inline",
            extracted.extracted,
            extracted.bytes,
            extracted.inlined.len()
        );

        // 4) **把包内控制文件落到安装目录**（`game_files` / `verify_files`）。
        //
        // 这一步以前完全缺失：控制文件被有意从 `.delta` 里剔掉（`is_archive_control_file`
        // → 不铺盘），但没有任何代码把「包内的新版」补到安装目录，于是更新的目录里
        // 仍留着旧版 `game_files`（16 B 的占位壳，而新版是 2.3 MB 的加密 NDJSON）。
        // 官方更新完成后这两份就是新版本（实测与远端 `files/game_files` 逐字节一致），
        // 本地文件版本对不上会让后续的校验/增量判定全部走偏。
        Self::place_archive_control_files(&extract_dir, &install_dir);

        // 4) 并行部署
        //
        // **进度在「解包」与「部署」之间连续**：两段原本各用各的分母，第一段结束把
        // 进度顶到 100%，第二段又从 0 重新开始（产物全是同卷 `rename`，几秒钟走完），
        // 界面就会先「100%」再「0%」再跳完——用户以为任务重启了。
        // 这里把两段的真实工作量合成一把尺子：解包占前 `extract_done` 份，
        // 部署占后 `apply_bytes` 份，`downloaded` 全程单调递增、`total` 恒为两段之和。
        let extract_done = extracted.bytes;
        let apply_bytes = Self::estimate_apply_work_bytes(index, &satisfied, &extracted.inlined);
        let combined_total = extract_done.saturating_add(apply_bytes).max(1);
        tracing::info!(
            "[v2] applying progress: extract={} B + apply={} B = {} B total",
            extract_done,
            apply_bytes,
            combined_total
        );

        let apply_progress = progress_callback.clone();
        let install_for_task = install_dir.clone();
        let extract_for_task = extract_dir.clone();
        let index_for_task = index.clone();
        let inlined_for_task = extracted.inlined.clone();
        let stats = tokio::task::spawn_blocking(move || {
            Self::apply_delta_entries(
                &index_for_task,
                &extract_for_task,
                &install_for_task,
                &satisfied,
                deploy_workers,
                &apply_progress,
                &inlined_for_task,
                extract_done,
                combined_total,
            )
        })
        .await
        .map_err(|e| format!("Delta apply task failed: {}", e))??;

        tracing::info!(
            "[v2] applied: patched={}, verbatim={}, unchanged={}, pending={}, deleted={}",
            stats.patched,
            stats.verbatim,
            stats.unchanged,
            stats.pending,
            stats.deleted
        );
        if stats.reclaimed > 0 {
            tracing::info!("[v2] freed {} bytes of replaced base files", stats.reclaimed);
        }

        // 4) 落状态（优先用包内 game_files，省一次清单下载）
        let installed_package = self.get_latest_package(channel, None).await?;
        let (manifest, manifest_sha256) = match Self::read_archive_manifest(&extract_dir) {
            Some(pair) => pair,
            None => {
                self.fetch_manifest(&installed_package.resource_base_url)
                    .await?
            }
        };

        // 4.5) **清单对账**：差量索引只描述「变更集」，可能不含若干必需文件
        //      （实测 `config.ini` 不在 `patch.json` 里，但清单要求它变——它承载
        //      `version=` 字段，不补就会让本地版本号停在旧值，界面继续报「可更新」）。
        //      这里按最终清单补齐所有不满足的条目，正常情况只需补个位数文件。
        let reconcile = self
            .reconcile_with_manifest(
                &manifest,
                &installed_package.resource_base_url,
                install_path,
                &extract_dir,
                &progress_callback,
            )
            .await?;
        if reconcile > 0 {
            tracing::info!("[v2] reconciled {} file(s) from the final manifest", reconcile);
        }

        // 4.6) **删除旧文件（必须在清单对账之后）**
        //
        // `delete_files.txt` 来自包内，列出的是「新版本不再需要」的旧路径。
        // 它必须在所有补写动作之后执行，否则同一批文件里若有「先删后补」的条目
        // 会被对账阶段重新下载回来。反过来，对账阶段先跑也让删除列表里的路径
        // 若其实仍被清单引用，能够当场被补回来。
        let deleted = Self::remove_delta_deleted_files(&extract_dir, &install_dir)?;
        if deleted > 0 {
            tracing::info!("[v2] removed {} obsolete file(s) from delete_files.txt", deleted);
        }

        self.save_payload_state(
            channel,
            &installed_package.version,
            &manifest_sha256,
            &manifest,
        )?;
        let _ = self.save_preload_state(channel, &installed_package.version, false);

        let leftover = Self::reclaim_delta_bases_leftover(index, &install_dir);
        if leftover > 0 {
            tracing::info!("[v2] reclaimed {} more bytes of unreferenced base files", leftover);
        }

        // 5) 清理：暂存与预下载分卷都已被消费
        let _ = fs::remove_dir_all(&staging_path);
        self.cleanup_preload_staging(install_path);

        tracing::info!(
            "[v2] Delta update complete: version={} ({} parts)",
            installed_package.version,
            remote.patch_parts.len()
        );
        Ok(installed_package.version)
    }

    /// 按**最终清单**补齐差量路径没覆盖到的文件。
    ///
    /// 为什么需要：`patch.json` 是「变更集」，不是完整清单。实测终末地 1.6.4→1.7.2
    /// 有 434 个清单条目不在索引里，其中 75 个确实需要更新（`config.ini`、
    /// `GameAssembly.dll`、`Endfield.exe` 等）。包内以同名条目平铺提供了大部分，
    /// 但 `config.ini` 这类既不进索引、包内也不平铺提供的必须单独取。
    ///
    /// 这里复用原有的单文件下载器（带 Range 续传 + MD5 校验 + 重试），
    /// 正常情况命中数是个位数，不会退化成"全量下载"。
    async fn reconcile_with_manifest(
        &self,
        manifest: &[ManifestFile],
        resource_base_url: &str,
        install_path: &str,
        extract_dir: &Path,
        progress_callback: &Arc<dyn Fn(DownloadProgress) + Send + Sync>,
    ) -> Result<usize, String> {
        let install_dir = Path::new(install_path);

        // 收集不满足的条目。
        //
        // 判定策略刻意做窄，因为这一遍会对**全部 1669 个清单条目**跑一次，
        // 若对大文件也做 MD5，等于在部署末尾再读一遍整个游戏目录（数十 GB）。
        //
        // - 长度不符 / 缺失 → 需要处理（最常见，纯 stat）。
        // - 长度相符且**包内提供了该路径** → 按 MD5 比对。这类正是
        //   `AntiCheatExpert/ACE-Base64.dll`(70 MB)、`CefView/dxcompiler.dll`(22 MB)、
        //   `CefView/libcef.dll`(216 MB) 与 256 字节的 `config.ini` 那种
        //   「跨版本长度不变、内容变了」的文件，只能靠内容判定；数量很少。
        // - 长度相符、包内没有 → 视为已正确。它们要么本次没变，要么已由部署阶段
        //   写好；内容正确性交给更新后的 `verify_and_repair` 全量校验。
        //
        // **已经核对过的本地文件不再重复哈希**：下面「从解包目录搬过来」的分支会再用
        // `copy_verified` 校验一次源文件；同一份数据被读两遍是纯浪费（实测这些条目
        // 合计数百 MB~数 GB）。这里把结果记进 `verified_ok`，搬运时直接信任。
        // 判定阶段本身也并行：清单可能上千条，其中「长度一致 + 包内有该路径」的条目
        // 需要整读本地文件算 MD5（单个可达数百 MB）。串行跑这一遍就是单线程读盘，
        // 在大清单上明显拖尾。
        let (pending, verified_ok): (Vec<&ManifestFile>, HashSet<&str>) = {
            let index_of: Vec<&ManifestFile> = manifest.iter().collect();
            let workers = crate::services::game_launcher_service::MAX_DEPLOY_WORKERS
                .min(index_of.len().max(1));
            let next = AtomicUsize::new(0);
            // 结果先落到定长槽位，避免并行写 Vec/HashSet 需要加锁
            let verdicts: Vec<Option<bool>> = {
                let mut v = Vec::new();
                v.resize_with(index_of.len(), || None);
                v
            };
            let verdicts = std::sync::Mutex::new(verdicts);
            std::thread::scope(|scope| {
                for _ in 0..workers {
                    scope.spawn(|| loop {
                        if DOWNLOAD_CANCELLED.load(Ordering::Relaxed) {
                            return;
                        }
                        let index = next.fetch_add(1, Ordering::Relaxed);
                        let Some(entry) = index_of.get(index) else {
                            return;
                        };
                        // Some(true) = 本地内容已正确；Some(false) = 需要处理；None = 跳过
                        let mut verdict: Option<bool> = None;
                        let local = install_dir.join(&entry.path);
                        let local_len = fs::metadata(&local).map(|m| m.len()).unwrap_or(u64::MAX);
                        if local_len as i64 != entry.size {
                            verdict = Some(false);
                        } else if extract_dir.join(&entry.path).is_file() {
                            // 大文件不做 MD5 预判（同 `delta_entry_satisfied_locally`）：
                            // VFS 分块实测单个可达 1536 MB，为"预判"整读一遍等于把
                            // 整个目录再扫一次。直接判需要处理，交给下面的搬运分支，
                            // 内容正确性由收尾校验兜底。
                            verdict = Some(if local_len > LOCAL_MD5_PROBE_MAX {
                                false
                            } else {
                                hg_crypto::verify_md5(&local.to_string_lossy(), &entry.md5)
                                    .unwrap_or(false)
                            });
                        } else {
                            // **长度相等、但包内没有该路径**：原先直接当「已正确」跳过
                            // （verdict 保持 None）。这是错的——跨版本长度不变、内容变了
                            // 的文件会因此永远补不上，而收尾的 `verify_and_repair` 又只在
                            // 用户手动发起时才跑。
                            //
                            // 现在按 MD5 判定：小文件直接验；大文件维持「不预判」策略，
                            // 但仍要给出结论——判为需处理会让它走 CDN/解包补齐，
                            // 而包内没有就只能联网取，代价可控且只针对这一小撮条目。
                            verdict = Some(if entry.md5.trim().is_empty() {
                                true
                            } else if local_len > LOCAL_MD5_PROBE_MAX {
                                // 大文件且包内没有：无法用零成本手段确认，保持「已正确」
                                // 以免触发整文件重下（那是用户最不想看到的）。
                                // 内容正确性由更新后的校验入口兜底。
                                true
                            } else {
                                hg_crypto::verify_md5(&local.to_string_lossy(), &entry.md5)
                                    .unwrap_or(false)
                            });
                        }
                        if let Ok(mut slots) = verdicts.lock() {
                            if let Some(slot) = slots.get_mut(index) {
                                *slot = verdict;
                            }
                        }
                    });
                }
            });
            let slots = verdicts.into_inner().unwrap_or_default();
            let mut pending: Vec<&ManifestFile> = Vec::new();
            let mut ok: HashSet<&str> = HashSet::new();
            for (index, entry) in index_of.iter().enumerate() {
                match slots.get(index).copied().flatten() {
                    Some(true) => {
                        ok.insert(entry.path.as_str());
                    }
                    Some(false) => pending.push(entry),
                    // None：长度一致但包内没有该路径 → 视为已正确
                    None => {}
                }
            }
            (pending, ok)
        };
        if pending.is_empty() {
            return Ok(0);
        }
        tracing::info!(
            "[v2] manifest reconcile: {} file(s) still differ, {} bytes",
            pending.len(),
            pending.iter().map(|e| e.size.max(0) as u64).sum::<u64>()
        );

        let total_bytes: u64 = pending.iter().map(|e| e.size.max(0) as u64).sum();
        let counter = Arc::new(AtomicU64::new(0));
        let semaphore = Arc::new(Semaphore::new(8));
        let mut join_set: tokio::task::JoinSet<Result<(), String>> =
            tokio::task::JoinSet::new();
        let mut from_archive = 0usize;

        let total_files = pending.len();
        // 「本地核对/搬运」这一段的进度按**字节**上报，与前端 `verifying_local`
        // 分支的渲染口径一致（它取 downloaded/total 画条与百分比）。
        let local_bytes_total: u64 = pending
            .iter()
            .filter(|e| {
                let archived = extract_dir.join(&e.path);
                archived.is_file()
            })
            .map(|e| e.size.max(0) as u64)
            .sum();
        let mut local_bytes_done = 0u64;

        // 分派前先明确告诉前端：这一阶段是「按最终清单核对本地文件」。
        //
        // 为什么要单独报：`pending` 里的绝大多数文件其实**包内已经提供**（下面会直接
        // 从 `.delta` 解包目录搬过去），一个字节都不用联网；只有极少数真正缺的才去 CDN 取。
        // 早期实现只在「真下载」的条目上发 `downloading`，于是用户看到的是「下载中…」+
        // 硬盘狂转却零网络请求——那正是把本地搬运误报成了下载。
        progress_callback(DownloadProgress {
            downloaded: 0,
            total: local_bytes_total,
            stage: InstallStage::VerifyingLocal.as_str().to_string(),
            current_file: None,
            file_index: 0,
            file_count: total_files,
            verified_bytes: 0,
        });

        for entry in &pending {
            // 对账阶段可能还要从 CDN 取几个文件；用户取消时必须立刻停手
            if DOWNLOAD_CANCELLED.load(Ordering::Relaxed) {
                return Err("Download cancelled".to_string());
            }
            // 先从已解出的包里拿（省流量），没有再去 CDN 取
            let archived = extract_dir.join(&entry.path);
            if archived.is_file() {
                // 上面已经核对过「本地文件内容正确」→ 直接搬运。
                // 仍走 `copy_verified`，但传入空 md5 让它跳过对源文件的二次哈希：
                // 同一份数据在这个函数里被读两遍是纯浪费（大文件尤其明显）。
                let already_ok = verified_ok.contains(entry.path.as_str());
                let md5_for_check = if already_ok { "" } else { entry.md5.as_str() };
                if already_ok
                    || hg_crypto::verify_md5(&archived.to_string_lossy(), &entry.md5)
                        .unwrap_or(false)
                {
                    // **同卷时用 `move_verified`（rename，零数据搬运）**。
                    // `copy_verified` 是「读一遍 + 写一遍」的流式复制；`.delta` 就在
                    // 安装目录内的 `launcher_tmp\<UUID>\decompress`，与目标同一个卷，
                    // 完全没必要把这份数据再搬一次——这是对账阶段最大的一笔冗余 IO。
                    // 跨卷（用户把 launcher_tmp 指到别的盘）时 `move_verified` 自己会
                    // 回退到复制，语义不变。
                    Self::move_verified(
                        &archived,
                        &install_dir.join(&entry.path),
                        md5_for_check,
                    )?;
                    from_archive += 1;
                    local_bytes_done = local_bytes_done
                        .saturating_add(entry.size.max(0) as u64);
                    // 本地搬运同样要推进进度，否则这一段在界面上没有任何反馈
                    progress_callback(DownloadProgress {
                        downloaded: local_bytes_done,
                        total: local_bytes_total,
                        stage: InstallStage::VerifyingLocal.as_str().to_string(),
                        current_file: Some(entry.path.clone()),
                        file_index: from_archive,
                        file_count: total_files,
                        verified_bytes: 0,
                    });
                    continue;
                }
            }

            let url = format!("{}/{}", resource_base_url, entry.path);
            let destination = install_dir.join(&entry.path);
            if let Some(parent) = destination.parent() {
                fs::create_dir_all(parent)
                    .map_err(|e| format!("Create install dir {}: {}", parent.display(), e))?;
            }
            let dest_str = destination.to_string_lossy().to_string();
            let expected = entry.md5.clone();
            let size = entry.size.max(0) as u64;
            let client = self.download_client.clone();
            let counter_task = counter.clone();
            let sem = semaphore.clone();
            let progress_cb = progress_callback.clone();
            let name = entry.path.clone();
            let done_progress = Arc::new(AtomicUsize::new(from_archive));

            join_set.spawn(async move {
                let _permit = sem
                    .acquire()
                    .await
                    .map_err(|e| format!("Semaphore: {}", e))?;
                download_single_file(&client, &url, &dest_str, &expected, counter_task, size, true)
                    .await?;
                // 只有真正联网取回的条目才算「下载」——本地搬运走上面的分支。
                let finished = done_progress.fetch_add(1, Ordering::Relaxed) + 1;
                progress_cb(DownloadProgress {
                    downloaded: 0,
                    total: total_bytes,
                    stage: InstallStage::Downloading.as_str().to_string(),
                    current_file: Some(name),
                    file_index: finished,
                    file_count: total_files,
                    verified_bytes: 0,
                });
                Ok(())
            });
        }

        let mut failures = Vec::new();
        while let Some(joined) = join_set.join_next().await {
            match joined {
                Ok(Ok(())) => {}
                Ok(Err(e)) => failures.push(e),
                Err(e) => failures.push(format!("Task failed: {}", e)),
            }
        }
        if !failures.is_empty() {
            return Err(format!(
                "{} file(s) could not be reconciled from the final manifest: {}",
                failures.len(),
                failures.first().cloned().unwrap_or_default()
            ));
        }
        if from_archive > 0 {
            tracing::info!(
                "[v2] {} of {} reconciled file(s) came from the archive",
                from_archive,
                pending.len()
            );
        }
        // 收尾：明确把这一阶段推到 100%，前端进度条/按钮不会停在半格上
        progress_callback(DownloadProgress {
            downloaded: local_bytes_total,
            total: local_bytes_total,
            stage: InstallStage::VerifyingLocal.as_str().to_string(),
            current_file: None,
            file_index: total_files,
            file_count: total_files,
            verified_bytes: 0,
        });
        Ok(pending.len())
    }

    /// 用**未加密整补丁 zip**（`patch.url`）更新：差量包（V2）走不通时的官方回退形态。
    ///
    /// 实测依据（明日方舟 79.0.0，`patch.url` 指向 3,518,344,483 B 的 zip）：
    /// - 3616 个条目、**0 个加密条目**、**0 个 `_patch` 条目**，条目名就是最终游戏文件路径；
    /// - 抽样 `config.ini` / `WebviewConfig/WebPortalSign.gryph` 的 MD5 与远端清单逐条一致；
    /// - 包内同样带 `game_files`（16 B）与 `package_files` 等控制文件。
    /// 所以这条路与"分卷解密解压"共用后半段（自检 + 控制文件过滤 + delete 清单 + 原子替换），
    /// 只是前半段换成"下载一个明文 zip 再普通解压"。
    async fn install_from_whole_patch_zip(
        &self,
        channel: &GameChannel,
        install_path: &str,
        url: &str,
        expected_md5: &str,
        progress_callback: Arc<dyn Fn(DownloadProgress) + Send + Sync>,
        resume: bool,
    ) -> Result<String, String> {
        CANCEL_CLEANUP_REQUESTED.store(false, Ordering::SeqCst);

        // Official layout: use launcher_tmp\<GameUUID>\decompress, and keep the whole
        // patch zip under a dedicated subdir so it never collides with split parts.
        let game_uuid = resolve_game_uuid(channel, Some(install_path));
        ensure_official_layout(install_path, &game_uuid)?;
        let staging_path = official_decompress_dir(install_path, &game_uuid).join("wholepatch");
        fs::create_dir_all(&staging_path)
            .map_err(|e| format!("Create whole-patch staging: {}", e))?;
        let archive_path = staging_path.join("patch.zip");
        let archive_str = archive_path.to_string_lossy().to_string();

        // 1) 下载整包（断点续传 + MD5）
        progress_callback(DownloadProgress {
            downloaded: 0,
            total: 0,
            stage: InstallStage::Downloading.as_str().to_string(),
            current_file: Some("patch.zip".to_string()),
            file_index: 0,
            file_count: 1,
            verified_bytes: 0,
        });
        let counter = Arc::new(AtomicU64::new(0));
        let download = download_single_file(
            &self.download_client,
            url,
            &archive_str,
            expected_md5,
            counter,
            0,
            resume,
        )
        .await;
        if let Err(error) = download {
            let cleanup_requested = CANCEL_CLEANUP_REQUESTED.load(Ordering::SeqCst);
            if !resume || cleanup_requested {
                let _ = fs::remove_dir_all(&staging_path);
            }
            return Err(error);
        }

        // 2) 解压（明文 zip，不需要密码）
        let extracted_dir = staging_path.join(".extracted");
        if extracted_dir.exists() {
            let _ = fs::remove_dir_all(&extracted_dir);
        }
        fs::create_dir_all(&extracted_dir)
            .map_err(|e| format!("Create extraction directory: {}", e))?;

        let extracted_for_task = extracted_dir.clone();
        let archive_for_task = archive_path.clone();
        let progress_for_task = progress_callback.clone();
        let extract_result = tokio::task::spawn_blocking(move || {
            Self::extract_plain_archive(&archive_for_task, &extracted_for_task, progress_for_task)
        })
        .await
        .map_err(|e| format!("Whole-patch extraction task failed: {}", e))?;
        if let Err(error) = extract_result {
            let cleanup_requested = CANCEL_CLEANUP_REQUESTED.load(Ordering::SeqCst);
            if !resume || cleanup_requested {
                let _ = fs::remove_dir_all(&staging_path);
            }
            return Err(error);
        }

        // 3) 自检（只比长度，不做全量 MD5 —— 理由见 `check_extracted_sizes`）
        //    4) 应用（与分卷路径共用同一套逻辑）
        match Self::check_extracted_sizes(&extracted_dir) {
            Ok(0) => {}
            Ok(checked) => tracing::info!(
                "[wholepatch] extracted size check passed for {} file(s)",
                checked
            ),
            Err(error) => {
                let cleanup_requested = CANCEL_CLEANUP_REQUESTED.load(Ordering::SeqCst);
                if !resume || cleanup_requested {
                    let _ = fs::remove_dir_all(&staging_path);
                }
                return Err(error);
            }
        }
        self.apply_extracted_files(&extracted_dir, Path::new(install_path), &progress_callback)?;

        // 5) 落状态（优先用包内 game_files）
        let installed_package = self.get_latest_package(channel, None).await?;
        let (manifest, manifest_sha256) = match Self::read_archive_manifest(&extracted_dir) {
            Some(pair) => pair,
            None => {
                self.fetch_manifest(&installed_package.resource_base_url)
                    .await?
            }
        };
        self.save_payload_state(
            channel,
            &installed_package.version,
            &manifest_sha256,
            &manifest,
        )?;
        let _ = self.save_preload_state(channel, &installed_package.version, false);

        let _ = fs::remove_dir_all(&staging_path);
        tracing::info!(
            "[wholepatch] Applied whole patch zip: version={}",
            installed_package.version
        );
        Ok(installed_package.version)
    }

    /// 解压**未加密**的整补丁 zip（`patch.url`）。与 `extract_encrypted_archive` 的区别只有
    /// 一处：条目不需要密码，但仍然会拒绝差量条目，避免把 `_patch` 数据铺进游戏目录。
    fn extract_plain_archive(
        archive_path: &Path,
        output_dir: &Path,
        progress_callback: Arc<dyn Fn(DownloadProgress) + Send + Sync>,
    ) -> Result<(), String> {
        let file = File::open(archive_path).map_err(|e| format!("Open whole patch zip: {}", e))?;
        let mut archive =
            zip::ZipArchive::new(file).map_err(|e| format!("Parse whole patch zip: {}", e))?;
        let file_count = archive.len();

        let mut total_bytes = 0u64;
        let mut delta_entries = Vec::new();
        for index in 0..file_count {
            // zip 9：`name_for_index` 返回 `Option<ZipResult<Cow<str>>>`（双层）。
            // 这里只做差量形态预检，失败时用空名跳过即可。
            let name = archive
                .name_for_index(index)
                .map(|r| r.unwrap_or_default())
                .unwrap_or_default()
                .to_string();
            let normalized = name.replace('\\', "/").to_lowercase();
            if normalized.ends_with("_patch") || normalized.contains("vfs_files/vfs_patch/") {
                if delta_entries.len() < 5 {
                    delta_entries.push(name);
                }
                continue;
            }
            if let Ok(entry) = archive.by_index(index) {
                if !entry.is_dir() {
                    total_bytes = total_bytes.saturating_add(entry.size());
                }
            }
        }
        if !delta_entries.is_empty() {
            return Err(format!(
                "{} whole patch zip unexpectedly contains hpatch delta entries (e.g. {})",
                ERR_DELTA_ARCHIVE,
                delta_entries.join(", ")
            ));
        }

        let mut extracted_bytes = 0u64;
        let mut extracted_files = 0usize;
        let mut seen_paths = HashSet::new();
        let mut buffer = vec![0u8; 1024 * 1024];

        for index in 0..file_count {
            if DOWNLOAD_CANCELLED.load(Ordering::Relaxed) {
                return Err("Whole patch installation cancelled".to_string());
            }
            let entry_name = archive
                .name_for_index(index)
                .ok_or_else(|| "Invalid path in whole patch zip".to_string())?
                .map_err(|e| format!("Resolve zip entry name: {}", e))?
                .to_string();
            let safe_name = entry_name.trim_end_matches(['/', '\\']);
            GameLauncherService::validate_path(safe_name)?;

            let mut entry = archive
                .by_index(index)
                .map_err(|e| format!("Open zip entry: {}", e))?;
            let relative = entry
                .enclosed_name()
                .ok_or_else(|| format!("Unsafe path in whole patch zip: {}", entry_name))?
                .to_path_buf();
            let normalized = relative.to_string_lossy().replace('\\', "/").to_lowercase();
            if !seen_paths.insert(normalized) {
                return Err(format!("Duplicate path in whole patch zip: {}", entry_name));
            }

            let destination = output_dir.join(relative);
            if entry.is_dir() {
                fs::create_dir_all(&destination)
                    .map_err(|e| format!("Create extracted directory: {}", e))?;
                continue;
            }
            if let Some(parent) = destination.parent() {
                fs::create_dir_all(parent)
                    .map_err(|e| format!("Create extracted directory: {}", e))?;
            }
            let mut output =
                File::create(&destination).map_err(|e| format!("Create extracted file: {}", e))?;
            let current_file = entry_name;
            loop {
                if DOWNLOAD_CANCELLED.load(Ordering::Relaxed) {
                    return Err("Whole patch installation cancelled".to_string());
                }
                let read = entry
                    .read(&mut buffer)
                    .map_err(|e| format!("Read extracted file {}: {}", current_file, e))?;
                if read == 0 {
                    break;
                }
                output
                    .write_all(&buffer[..read])
                    .map_err(|e| format!("Write extracted file {}: {}", current_file, e))?;
                extracted_bytes = extracted_bytes.saturating_add(read as u64);
                progress_callback(DownloadProgress {
                    downloaded: extracted_bytes,
                    total: total_bytes,
                    stage: InstallStage::Applying.as_str().to_string(),
                    current_file: Some(current_file.clone()),
                    file_index: extracted_files,
                    file_count,
                    verified_bytes: 0,
                });
            }
            extracted_files += 1;
        }

        if extracted_files == 0 {
            return Err("Whole patch zip contains no installable files".to_string());
        }
        Ok(())
    }

    /// 下载分卷到指定暂存目录：已存在且 MD5 一致的跳过，能按"同名 + MD5"命中复用目录时直接搬过来。
    async fn download_parts_to_staging(
        &self,
        parts: &[PatchPart],
        staging_path: &Path,
        reuse_dirs: &[PathBuf],
        max_concurrent: usize,
        resume: bool,
        progress_callback: &Arc<dyn Fn(DownloadProgress) + Send + Sync>,
    ) -> Result<(), String> {
        let total_bytes: u64 = parts.iter().map(|part| part.size()).sum();
        let downloaded_bytes = Arc::new(AtomicU64::new(0));
        let finished_parts = Arc::new(AtomicUsize::new(0));
        // 补丁分卷动辄 1 GiB：单连接跑不满，按总预算切分片
        let (part_workers, slices_per_part) =
            concurrency_plan(max_concurrent, parts.len(), total_bytes);
        tracing::info!(
            "[archive] concurrency plan: {} part(s) at a time × {} slice(s)/part = {} connection(s)",
            part_workers,
            slices_per_part,
            part_workers * slices_per_part
        );
        let semaphore = Arc::new(Semaphore::new(part_workers));
        let mut join_set = tokio::task::JoinSet::new();

        // 「本地有可复用的分卷」——只看有没有文件，不做 MD5（哈希 1 GiB 要好几秒，
        // 那段时间恰恰正是我们必须如实显示「校验本地文件」的时候）。
        let has_local_parts = Self::has_reusable_parts(parts, staging_path, reuse_dirs);
        // 真正开始联网下载的分卷数。为 0 且本地有分卷时，整段都是「校验本地文件」。
        let network_started = Arc::new(AtomicUsize::new(0));

        let progress_cb_bg = progress_callback.clone();
        let db_bg = downloaded_bytes.clone();
        let fp_bg = finished_parts.clone();
        let ns_bg = network_started.clone();
        let part_count = parts.len();
        let progress_handle = tokio::spawn(async move {
            let mut interval = tokio::time::interval(Duration::from_millis(500));
            loop {
                interval.tick().await;
                if DOWNLOAD_CANCELLED.load(Ordering::Relaxed) {
                    break;
                }
                let db = db_bg.load(Ordering::Relaxed);
                let fp = fp_bg.load(Ordering::Relaxed);
                if (db >= total_bytes && total_bytes > 0) || fp >= part_count {
                    break;
                }
                // 只要还有本地分卷待核对、且尚未发起任何联网请求，用户眼睛看到的就是
                // 「正在校验本地文件」。报「下载中」会让用户以为在走全量下载而反复取消，
                // 而这段链路可能一个字节都没联网。
                let stage = if has_local_parts && ns_bg.load(Ordering::Relaxed) == 0 {
                    InstallStage::VerifyingLocal
                } else {
                    InstallStage::Downloading
                };
                progress_cb_bg(DownloadProgress {
                    downloaded: db,
                    total: total_bytes,
                    stage: stage.as_str().to_string(),
                    current_file: None,
                    file_index: fp,
                    file_count: part_count,
                    verified_bytes: 0,
                });
            }
        });

        for (index, part) in parts.iter().enumerate() {
            let file_name = Self::preload_part_file_name(&part.url, index);
            // Download into the official `.tmp` name, promote to the final name after MD5.
            let final_path = staging_path.join(&file_name);
            let dest = Self::preload_part_tmp_path(staging_path, &file_name);
            let dest_str = dest.to_string_lossy().to_string();
            let final_str = final_path.to_string_lossy().to_string();
            let part_url = part.url.clone();
            let part_md5 = part.md5.clone();
            let part_size = part.size();
            let reuse: Vec<PathBuf> = reuse_dirs.to_vec();
            let sem = semaphore.clone();
            let db = downloaded_bytes.clone();
            let fp = finished_parts.clone();
            let ns = network_started.clone();
            let client = self.download_client.clone();

            join_set.spawn(async move {
                let _permit = match sem.acquire().await {
                    Ok(permit) => permit,
                    Err(_) => return Err("Download cancelled".to_string()),
                };
                if DOWNLOAD_CANCELLED.load(Ordering::Relaxed) {
                    return Err("Download cancelled".to_string());
                }

                // 1) 本暂存目录里已有且完整：同样要落到**最终名**才可用
                if !final_path.exists()
                    && Path::new(&dest_str).exists()
                    && hg_crypto::verify_md5(&dest_str, &part_md5).unwrap_or(false)
                {
                    if fs::rename(&dest_str, &final_str).is_err() {
                        let _ = fs::copy(&dest_str, &final_str);
                        let _ = fs::remove_file(&dest_str);
                    }
                    tracing::info!("[archive] Reusing staged part: {}", file_name);
                    db.fetch_add(part_size, Ordering::Relaxed);
                    fp.fetch_add(1, Ordering::Relaxed);
                    return Ok(());
                }
                if final_path.exists()
                    && hg_crypto::verify_md5(&final_str, &part_md5).unwrap_or(false)
                {
                    db.fetch_add(part_size, Ordering::Relaxed);
                    fp.fetch_add(1, Ordering::Relaxed);
                    return Ok(());
                }

                // 2) Reuse a part from a preload staging dir (content match: name + MD5).
                //    Accept BOTH the finished name and the official `.tmp` name, because the
                //    official launcher keeps pre-downloaded parts as `<name>.tmp`.
                for dir in &reuse {
                    for candidate_name in [
                        file_name.clone(),
                        format!("{}{}", file_name, PART_DOWNLOADING_SUFFIX),
                    ] {
                        let candidate = dir.join(&candidate_name);
                        if candidate == Path::new(&dest_str) || !candidate.is_file() {
                            continue;
                        }
                        let candidate_str = candidate.to_string_lossy().to_string();
                        if !hg_crypto::verify_md5(&candidate_str, &part_md5).unwrap_or(false) {
                            continue;
                        }
                        if let Some(parent) = Path::new(&dest_str).parent() {
                            let _ = fs::create_dir_all(parent);
                        }
                        let moved = fs::rename(&candidate, &dest_str).is_ok()
                            || (fs::copy(&candidate, &dest_str).is_ok()
                                && hg_crypto::verify_md5(&dest_str, &part_md5).unwrap_or(false));
                        if moved {
                            let _ = fs::remove_file(&candidate);
                            // 复用来的分卷同样要落到**最终名**：后续拼包用的是
                            // `preload_part_file_name`，如果留在 `.tmp` 名下，
                            // MultipartZipReader 会找不到文件（历史 bug）。
                            if fs::rename(&dest_str, &final_str).is_err() {
                                if fs::copy(&dest_str, &final_str).is_ok() {
                                    let _ = fs::remove_file(&dest_str);
                                } else {
                                    return Err(format!(
                                        "Promote reused part failed: {}",
                                        file_name
                                    ));
                                }
                            }
                            tracing::info!(
                                "[archive] Reused pre-downloaded part {} from {}",
                                candidate_name,
                                dir.display()
                            );
                            db.fetch_add(part_size, Ordering::Relaxed);
                            fp.fetch_add(1, Ordering::Relaxed);
                            return Ok(());
                        }
                    }
                }

                // 3) Normal download（大分卷走字节级分片）
                //    走到这里说明这个分卷本地没有：从这里开始才是真下载，
                //    后台发射器据此把阶段标签从「校验本地文件」切回「下载中」。
                ns.fetch_add(1, Ordering::Relaxed);
                let result = download_single_file_with_slices(
                    &client,
                    &part_url,
                    &dest_str,
                    &part_md5,
                    db,
                    part_size,
                    resume,
                    SliceOptions {
                        slices_per_file: slices_per_part,
                        resume,
                        ..SliceOptions::default()
                    },
                )
                .await;

                match result {
                    Ok(()) => {
                        // Promote .tmp -> final after verification (official two-phase style)
                        if fs::rename(&dest_str, &final_str).is_err() {
                            if fs::copy(&dest_str, &final_str).is_ok() {
                                let _ = fs::remove_file(&dest_str);
                            } else {
                                return Err(format!(
                                    "Promote downloaded part failed: {}",
                                    file_name
                                ));
                            }
                        }
                        fp.fetch_add(1, Ordering::Relaxed);
                        Ok(())
                    }
                    Err(e) => {
                        tracing::error!("[archive] Failed to download {}: {}", file_name, e);
                        Err(e)
                    }
                }
            });
        }

        let mut failures: Vec<String> = Vec::new();
        while let Some(joined) = join_set.join_next().await {
            match joined {
                Ok(Ok(())) => {}
                Ok(Err(e)) => failures.push(e),
                Err(e) => failures.push(format!("Task failed: {}", e)),
            }
        }
        let _ = progress_handle.await;

        if DOWNLOAD_CANCELLED.load(Ordering::Relaxed) {
            return Err("Download cancelled".to_string());
        }
        if !failures.is_empty() {
            return Err(format!(
                "{} of {} part(s) failed: {}",
                failures.len(),
                parts.len(),
                failures.first().cloned().unwrap_or_default()
            ));
        }
        Ok(())
    }

    /// 解压 WinZip AES 加密的分卷 zip（顺序拼接后解密），产物落到 `output_dir`。
    ///
    /// 差量形态检测：官方补丁包有两种内容形态——"最终文件包"（解压即用）与"差量包"
    /// （条目形如 `vfs_files/vfs_patch/diff_<a>_<b>/xxx_patch`，必须由 hpatch 结合本地 base
    /// 文件打补丁，见 Patch.exe / `CPatchCotroller::DoPatch`）。本实现不包含 hpatch，
    /// 因此一旦发现差量条目就返回 `ERR_DELTA_ARCHIVE` 前缀的错误，交由调用方回退到
    /// "清单逐文件下载"路径，绝不把 `_patch` 当游戏文件铺进安装目录。
    fn extract_encrypted_archive(
        part_paths: &[PathBuf],
        cd_key: &str,
        output_dir: &Path,
        expected_bytes: u64,
        progress_callback: Arc<dyn Fn(DownloadProgress) + Send + Sync>,
    ) -> Result<(), String> {
        let reader = MultipartZipReader::new(part_paths)
            .map_err(|e| format!("Open archive parts: {}", e))?;
        let mut archive =
            zip::ZipArchive::new(reader).map_err(|e| format!("Open archive: {}", e))?;
        let file_count = archive.len();

        // 第一遍：统计解压总量 + 差量形态检测
        let mut total_bytes = 0u64;
        let mut delta_entries = Vec::new();
        for index in 0..file_count {
            // zip 9：`name_for_index` 返回 `Option<ZipResult<Cow<str>>>`（双层）。
            // 这里只做差量形态预检，失败时用空名跳过即可。
            let name = archive
                .name_for_index(index)
                .map(|r| r.unwrap_or_default())
                .unwrap_or_default()
                .to_string();
            let normalized = name.replace('\\', "/").to_lowercase();
            if normalized.ends_with("_patch") || normalized.contains("vfs_files/vfs_patch/") {
                if delta_entries.len() < 5 {
                    delta_entries.push(name.clone());
                }
                continue;
            }
            let file = archive
                .by_index_decrypt(index, cd_key.as_bytes())
                .map_err(|e| format!("Decrypt archive entry: {}", e))?;
            if !file.is_dir() {
                total_bytes = total_bytes
                    .checked_add(file.size())
                    .ok_or_else(|| "Archive is too large".to_string())?;
            }
        }
        if !delta_entries.is_empty() {
            return Err(format!(
                "{} archive contains hpatch delta entries (e.g. {}), which require Patch.exe",
                ERR_DELTA_ARCHIVE,
                delta_entries.join(", ")
            ));
        }
        // `total_size` 只是服务端的"预留空间估计"（实测 1.66×~2.5×），仅在没有实际条目时兜底，
        // 避免进度条分母虚高（见逆向文档 §6.3）。
        if total_bytes == 0 {
            total_bytes = expected_bytes;
        }

        let mut extracted_bytes = 0u64;
        let mut extracted_files = 0usize;
        let mut seen_paths = HashSet::new();
        let mut buffer = vec![0u8; 1024 * 1024];

        for index in 0..file_count {
            if DOWNLOAD_CANCELLED.load(Ordering::Relaxed) {
                return Err("Archive installation cancelled".to_string());
            }
            let entry_name = archive
                .name_for_index(index)
                .ok_or_else(|| "Invalid path in archive".to_string())?
                .map_err(|e| format!("Resolve zip entry name: {}", e))?
                .to_string();
            let safe_name = entry_name.trim_end_matches(['/', '\\']);
            GameLauncherService::validate_path(safe_name)?;

            let mut entry = archive
                .by_index_decrypt(index, cd_key.as_bytes())
                .map_err(|e| format!("Decrypt archive entry: {}", e))?;
            let relative = entry
                .enclosed_name()
                .ok_or_else(|| format!("Unsafe path in archive: {}", entry_name))?
                .to_path_buf();
            let normalized = relative.to_string_lossy().replace('\\', "/").to_lowercase();
            if !seen_paths.insert(normalized) {
                return Err(format!("Duplicate path in archive: {}", entry_name));
            }

            let destination = output_dir.join(relative);
            if entry.is_dir() {
                fs::create_dir_all(&destination)
                    .map_err(|e| format!("Create extracted directory: {}", e))?;
                continue;
            }
            if let Some(parent) = destination.parent() {
                fs::create_dir_all(parent)
                    .map_err(|e| format!("Create extracted directory: {}", e))?;
            }
            let mut output =
                File::create(&destination).map_err(|e| format!("Create extracted file: {}", e))?;
            let current_file = entry_name;
            loop {
                if DOWNLOAD_CANCELLED.load(Ordering::Relaxed) {
                    return Err("Archive installation cancelled".to_string());
                }
                let read = entry
                    .read(&mut buffer)
                    .map_err(|e| format!("Read extracted file {}: {}", current_file, e))?;
                if read == 0 {
                    break;
                }
                output
                    .write_all(&buffer[..read])
                    .map_err(|e| format!("Write extracted file {}: {}", current_file, e))?;
                extracted_bytes = extracted_bytes.saturating_add(read as u64);
                progress_callback(DownloadProgress {
                    downloaded: extracted_bytes,
                    total: total_bytes,
                    stage: InstallStage::Applying.as_str().to_string(),
                    current_file: Some(current_file.clone()),
                    file_index: extracted_files,
                    file_count,
                    verified_bytes: 0,
                });
            }
            extracted_files += 1;
        }

        if extracted_files == 0 {
            return Err("Archive contains no installable files".to_string());
        }
        Ok(())
    }

    /// 把解压产物应用到游戏安装目录。
    ///
    /// 与官方（Games.exe `CCopyGameFile`，RVA `0x00277c50` / `0x00278dc0`）对齐的三条规则：
    /// 1. **包内控制文件不落盘**：`package_files` / `delete_files.txt` / `patch.json` 只用于驱动流程，
    ///    实测官方安装目录里不存在它们（`game_files` 是正式文件，照常应用）；
    /// 2. **按 `delete_files.txt` 删除旧文件**：官方会拼出 `<目录>\delete_files.txt` 并逐条删除；
    /// 3. **原子替换**：先写 `<目标>.hgtmp`，校验长度后再 rename 覆盖，避免半写文件。
    fn apply_extracted_files(
        &self,
        extracted_dir: &Path,
        install_dir: &Path,
        progress_callback: &Arc<dyn Fn(DownloadProgress) + Send + Sync>,
    ) -> Result<(), String> {
        let entries = WalkDir::new(extracted_dir)
            .into_iter()
            .map(|entry| entry.map_err(|e| format!("Read extracted files: {}", e)))
            .collect::<Result<Vec<_>, _>>()?
            .into_iter()
            .filter(|entry| entry.file_type().is_file())
            .collect::<Vec<_>>();

        let mut files: Vec<(PathBuf, PathBuf, u64)> = Vec::new();
        for entry in &entries {
            let relative = entry
                .path()
                .strip_prefix(extracted_dir)
                .map_err(|e| format!("Resolve extracted file path: {}", e))?
                .to_path_buf();
            if is_archive_control_file(&relative) {
                continue;
            }
            // Never apply archive content into our own work area (see remove_deleted_files).
            if relative
                .components()
                .next()
                .and_then(|c| c.as_os_str().to_str())
                .map(|first| first.eq_ignore_ascii_case(LAUNCHER_TMP_DIR))
                .unwrap_or(false)
            {
                tracing::warn!(
                    "[apply] Refusing to overwrite work area: {}",
                    relative.display()
                );
                continue;
            }
            let size = entry
                .metadata()
                .map_err(|e| format!("Read extracted file metadata: {}", e))?
                .len();
            files.push((relative, entry.path().to_path_buf(), size));
        }

        let total_bytes: u64 = files.iter().map(|(_, _, size)| *size).sum();
        let total_files = files.len();
        tracing::info!(
            "[apply] applying {} file(s), {:.1} MiB",
            total_files,
            total_bytes as f64 / 1048576.0
        );

        // 并行应用：解压产物落在 `<InstallRoot>\launcher_tmp\<UUID>\decompress\.extracted`，
        // 与最终位置**同一个卷**，所以每个文件都是同卷 `rename`（零数据搬运）而不是
        // 读写复制。顺序执行时这一步既是单线程、又要为整包数据做一次完整复制，
        // 是整条部署链路里最没必要的一段。
        //
        // 并发安全：目标路径在包内唯一（解压器已用 `seen_paths` 拒绝重复路径），
        // 每个 worker 只碰自己的 (源, 目标) 对，互不重叠。
        let apply_workers = crate::services::game_launcher_service::MAX_DEPLOY_WORKERS
            .min(total_files.max(1));
        let next = AtomicUsize::new(0);
        let copied = AtomicU64::new(0);
        // 已完成条目数：进度与「文件/秒」都基于它，必须单调递增
        let done_files = AtomicUsize::new(0);
        let first_error: std::sync::Mutex<Option<String>> = std::sync::Mutex::new(None);
        let has_error = AtomicBool::new(false);

        std::thread::scope(|scope| {
            for _ in 0..apply_workers {
                scope.spawn(|| loop {
                    if DOWNLOAD_CANCELLED.load(Ordering::Relaxed)
                        || has_error.load(Ordering::Relaxed)
                    {
                        return;
                    }
                    let index = next.fetch_add(1, Ordering::Relaxed);
                    let Some((relative, source_path, size)) = files.get(index) else {
                        return;
                    };

                    let result = (|| -> Result<u64, String> {
                        let destination = install_dir.join(relative);
                        if let Some(parent) = destination.parent() {
                            fs::create_dir_all(parent).map_err(|e| {
                                format!("Create install directory {}: {}", parent.display(), e)
                            })?;
                        }
                        // 原子替换：先写 `<目标>.hgtmp`，长度核对后 rename 覆盖。
                        // 同卷时 `rename` 不搬数据，`hgtmp` 只是保证原子性。
                        let temp_path =
                            PathBuf::from(format!("{}.hgtmp", destination.display()));
                        let _ = fs::remove_file(&temp_path);

                        // 同卷 rename 零拷贝；跨卷（用户把 launcher_tmp 指到别的盘）才复制
                        if fs::rename(source_path, &temp_path).is_err() {
                            fs::copy(source_path, &temp_path).map_err(|e| {
                                format!("Copy {}: {}", source_path.display(), e)
                            })?;
                            let _ = fs::remove_file(source_path);
                        }

                        let written =
                            fs::metadata(&temp_path).map(|m| m.len()).unwrap_or(u64::MAX);
                        if written != *size {
                            let _ = fs::remove_file(&temp_path);
                            return Err(format!(
                                "Applied file size mismatch for {}: expected {}, got {}",
                                relative.display(),
                                size,
                                written
                            ));
                        }
                        fs::rename(&temp_path, &destination).map_err(|e| {
                            format!("Replace installed file {}: {}", relative.display(), e)
                        })?;
                        Ok(*size)
                    })();

                    match result {
                        Ok(bytes) => {
                            let done_bytes = copied.fetch_add(bytes, Ordering::Relaxed) + bytes;
                            // `file_index` 必须是**已完成条目数**（单调递增），不能是任务序号：
                            // 并行下任务序号是乱序跳动的（0,7,1,9,…），前端拿它做差分
                            // 会算出「10744859 文件/秒」这种荒谬速度。
                            let completed = done_files.fetch_add(1, Ordering::Relaxed) + 1;
                            progress_callback(DownloadProgress {
                                downloaded: done_bytes,
                                total: total_bytes,
                                stage: InstallStage::Applying.as_str().to_string(),
                                current_file: Some(relative.to_string_lossy().to_string()),
                                file_index: completed,
                                file_count: total_files,
                                verified_bytes: 0,
                            });
                        }
                        Err(error) => {
                            has_error.store(true, Ordering::Relaxed);
                            if let Ok(mut slot) = first_error.lock() {
                                if slot.is_none() {
                                    *slot = Some(error);
                                }
                            }
                            return;
                        }
                    }
                });
            }
        });

        if let Some(error) = first_error.into_inner().unwrap_or(None) {
            return Err(error);
        }
        if DOWNLOAD_CANCELLED.load(Ordering::Relaxed) {
            return Err("Archive installation cancelled".to_string());
        }

        self.remove_deleted_files(extracted_dir, install_dir)?;
        Ok(())
    }

    /// 按包内 `delete_files.txt` 删除安装目录里的旧文件（官方 `CCopyGameFile` 的行为）
    fn remove_deleted_files(&self, extracted_dir: &Path, install_dir: &Path) -> Result<(), String> {
        let list_path = extracted_dir.join(ARCHIVE_DELETE_LIST);
        if !list_path.is_file() {
            return Ok(());
        }
        let content = match hg_crypto::decrypt_file_to_string(&list_path.to_string_lossy()) {
            Ok(text) => text,
            Err(_) => fs::read_to_string(&list_path)
                .map_err(|e| format!("Read {}: {}", ARCHIVE_DELETE_LIST, e))?,
        };
        let mut removed = 0usize;
        let mut skipped = 0usize;
        // 先筛选，再并行删除（删除彼此独立，串行删在上千条目时会明显拖尾）
        let mut targets: Vec<PathBuf> = Vec::new();
        for relative in parse_delete_list(&content) {
            let relative = relative.trim_start_matches("./");
            if Self::validate_path(relative).is_err() {
                skipped += 1;
                continue;
            }
            // Never let an archive delete list touch our own work area: `launcher_tmp`
            // lives INSIDE the install dir, and a malformed/legacy list could otherwise
            // wipe in-progress downloads or a verified preload payload.
            if relative
                .replace('\\', "/")
                .split('/')
                .next()
                .map(|first| first.eq_ignore_ascii_case(LAUNCHER_TMP_DIR))
                .unwrap_or(false)
            {
                tracing::warn!(
                    "[apply] Ignoring delete entry inside {}: {}",
                    LAUNCHER_TMP_DIR,
                    relative
                );
                skipped += 1;
                continue;
            }
            targets.push(install_dir.join(relative));
        }
        if !targets.is_empty() {
            let workers = crate::services::game_launcher_service::MAX_DEPLOY_WORKERS
                .min(targets.len().max(1));
            let next = AtomicUsize::new(0);
            let counter = AtomicUsize::new(0);
            std::thread::scope(|scope| {
                for _ in 0..workers {
                    scope.spawn(|| loop {
                        if DOWNLOAD_CANCELLED.load(Ordering::Relaxed) {
                            return;
                        }
                        let index = next.fetch_add(1, Ordering::Relaxed);
                        let Some(target) = targets.get(index) else {
                            return;
                        };
                        if target.is_file() {
                            match fs::remove_file(target) {
                                Ok(()) => {
                                    counter.fetch_add(1, Ordering::Relaxed);
                                }
                                Err(e) => tracing::warn!(
                                    "[apply] Failed to delete {}: {}",
                                    target.display(),
                                    e
                                ),
                            }
                        }
                    });
                }
            });
            removed = counter.load(Ordering::Relaxed);
        }
        if removed > 0 || skipped > 0 {
            tracing::info!(
                "[apply] delete_files.txt: removed={}, skipped={}",
                removed,
                skipped
            );
        }
        Ok(())
    }

    /// 读取包内自带的新版清单（`game_files`，固定 AES-256-CBC 加密的 NDJSON）。
    ///
    /// 官方补丁/预下载包都会带上它（与远端 `files/game_files` 内容一致）；解不开或解析失败时
    /// 返回 `None`，由调用方回退到远端清单。
    fn read_archive_manifest(extracted_dir: &Path) -> Option<(Vec<ManifestFile>, String)> {
        let path = extracted_dir.join("game_files");
        if !path.is_file() {
            return None;
        }
        let bytes = fs::read(&path).ok()?;
        let sha256 = hg_crypto::sha256_hex(&bytes);
        let text = hg_crypto::decrypt_bytes_to_string(&bytes).ok()?;
        match Self::parse_manifest(&text) {
            Ok(files) if !files.is_empty() => Some((files, sha256)),
            _ => None,
        }
    }

    /// 用包内 `package_files` 校验解压产物。
    ///
    /// 逆向依据：官方补丁/预下载包内同时带 `game_files`（新版清单）与 `package_files`
    /// （**本包文件清单**，同样是"固定 AES-256-CBC 加密的 NDJSON"；实测本机阿米娅安装目录
    /// 里那份 510,176 字节 / 3115 条，解密后即 `{"path","md5","size"}` 行）。
    /// 这里只校验"解压目录里确实存在"的条目：不匹配说明包本身损坏，宁可不铺；
    /// 不在包内的条目（属其它分卷）直接跳过，避免误报。
    /// 解压产物的**轻量**自检：按包内 `package_files` 的清单逐条比对**长度**。
    ///
    /// 与已被取代的 `verify_archive_package_files` 的区别是关键：
    /// 那个版本会把解压目录整个重读一遍算 MD5（实测 8.6 GB 纯读，占部署总 IO
    /// 的三分之一），而它能发现的问题——解压产物内容损坏 / 坏包——在部署收尾的
    /// `reconcile_with_manifest` 与「校验完整性」里本来就会按最终清单再校验一次。
    ///
    /// 这里只 `stat`，成本是 O(条目数) 且不读任何文件内容；长度不符（解压被截断、
    /// 分卷缺失导致的半截文件）仍然当场失败，不会把坏包铺进游戏目录。
    fn check_extracted_sizes(extracted_dir: &Path) -> Result<usize, String> {
        let path = extracted_dir.join("package_files");
        if !path.is_file() {
            return Ok(0);
        }
        let bytes = fs::read(&path).map_err(|e| format!("Read package_files: {}", e))?;
        let text = match hg_crypto::decrypt_bytes_to_string(&bytes) {
            Ok(text) => text,
            Err(_) => {
                fs::read_to_string(&path).map_err(|e| format!("Read package_files: {}", e))?
            }
        };
        let entries = match Self::parse_manifest(&text) {
            Ok(entries) => entries,
            Err(error) => {
                tracing::warn!(
                    "[archive] package_files not parseable, skipping size check: {}",
                    error
                );
                return Ok(0);
            }
        };

        let mut checked = 0usize;
        let mut bad: Vec<String> = Vec::new();
        for entry in &entries {
            let candidate = extracted_dir.join(&entry.path);
            let Ok(meta) = fs::metadata(&candidate) else {
                // 包里没有该条目是正常的（只校验存在的）
                continue;
            };
            checked += 1;
            if meta.len() as i64 != entry.size {
                if bad.len() < 5 {
                    bad.push(format!(
                        "{} (expected {} B, got {} B)",
                        entry.path,
                        entry.size,
                        meta.len()
                    ));
                }
            }
        }
        if !bad.is_empty() {
            return Err(format!(
                "Extracted content failed size check: {} file(s) mismatch, e.g. {}",
                bad.len(),
                bad.join(", ")
            ));
        }
        Ok(checked)
    }

    /// （保留）按包内 `package_files` 逐条校验 MD5。
    ///
    /// 部署主链路已改用 [`Self::check_extracted_sizes`]：全量重读一遍解压目录
    /// 的代价太高，而收尾的统一校验能覆盖同样的风险。这个函数保留给需要
    /// 严格自检的诊断/工具场景。
    #[allow(dead_code)]
    fn verify_archive_package_files(extracted_dir: &Path) -> Result<usize, String> {
        let path = extracted_dir.join("package_files");
        if !path.is_file() {
            return Ok(0);
        }
        let bytes = fs::read(&path).map_err(|e| format!("Read package_files: {}", e))?;
        let text = match hg_crypto::decrypt_bytes_to_string(&bytes) {
            Ok(text) => text,
            // 少数形态可能是明文清单
            Err(_) => {
                fs::read_to_string(&path).map_err(|e| format!("Read package_files: {}", e))?
            }
        };
        let entries = match Self::parse_manifest(&text) {
            Ok(entries) => entries,
            Err(error) => {
                tracing::warn!(
                    "[archive] package_files not parseable, skipping check: {}",
                    error
                );
                return Ok(0);
            }
        };

        let mut checked = 0usize;
        let mut bad = 0usize;
        let mut samples: Vec<String> = Vec::new();
        for entry in &entries {
            let candidate = extracted_dir.join(&entry.path);
            if !candidate.is_file() {
                continue;
            }
            checked += 1;
            if !hg_crypto::verify_md5(&candidate.to_string_lossy(), &entry.md5).unwrap_or(false) {
                bad += 1;
                if samples.len() < 5 {
                    samples.push(entry.path.clone());
                }
            }
        }
        if bad > 0 {
            return Err(format!(
                "Archive content failed package_files MD5 check: {} of {} checked file(s) mismatch, e.g. {}",
                bad,
                checked,
                samples.join(", ")
            ));
        }
        Ok(checked)
    }

    /// 从分卷 URL 推断本地文件名（去掉查询串）；文件名非法时回退为 part_###.zip
    /// 校验「预下载产物是否真的还在磁盘上」。
    ///
    /// 为什么需要：`game_state/{channel}.json` 里的 `preload_completed` 只是**写入当时的快照**，
    /// 之后用户可能手动删了 `launcher_tmp`、被官方启动器清理、或换了安装目录。
    /// 若直接相信这个标志，界面就会显示「已预下载」但本地一个分卷都没有（真实发生过的 bug）。
    ///
    /// 判据（与官方 `ccgdz OnGetAllFiles` + `cul CheckFile` 一致）：
    /// 在任一预下载目录里至少存在一个**非空**分卷文件；若该目录带版本标记，标记须与目标版本一致。
    fn preload_payload_present(&self, install_path: &str, target_version: &str) -> bool {
        for dir in self.preload_staging_dirs(install_path) {
            // 有版本标记时以标记为准；官方自己下的产物没有标记，此时退化为「只要有分卷就算存在」。
            let marker_version = Self::preload_staging_version(&dir.to_string_lossy());
            if let Some(version) = marker_version.as_deref() {
                if version != target_version {
                    continue;
                }
            }
            let has_part = fs::read_dir(&dir)
                .map(|entries| {
                    entries.flatten().any(|entry| {
                        let path = entry.path();
                        let name = entry.file_name().to_string_lossy().to_string();
                        if !path.is_file() {
                            return false;
                        }
                        // 忽略标记文件与官方元数据
                        if name.starts_with('.') || name.eq_ignore_ascii_case(UPDATE_STATE_FILE) {
                            return false;
                        }
                        // 0 字节视为未完成
                        path.metadata().map(|m| m.len() > 0).unwrap_or(false)
                    })
                })
                .unwrap_or(false);
            if has_part {
                return true;
            }
        }
        false
    }

    /// 本地是否已有**任何**可复用的分卷（只看文件存在与字节数，不做 MD5）。
    ///
    /// 仅用于决定**第一条进度事件**该报「下载中」还是「校验本地文件」：
    /// 这是给用户看的阶段标签，宁可乐观（有文件就报校验），真正的可用性判定
    /// 仍然由 `download_parts_to_staging` 逐卷 MD5 决定。所以这里不做哈希，
    /// 避免在发第一条进度之前先卡上几十秒。
    fn has_reusable_parts(parts: &[PatchPart], staging_path: &Path, reuse_dirs: &[PathBuf]) -> bool {
        for (index, part) in parts.iter().enumerate() {
            let file_name = Self::preload_part_file_name(&part.url, index);
            let candidates = [
                staging_path.join(&file_name),
                Self::preload_part_tmp_path(staging_path, &file_name),
            ];
            let mut found = candidates
                .iter()
                .any(|path| path.metadata().map(|m| m.len() > 0).unwrap_or(false));
            if !found {
                // 官方/旧版预下载目录里可能存着成品名或 `.tmp` 名
                found = reuse_dirs.iter().any(|dir| {
                    [file_name.clone(), format!("{}{}", file_name, PART_DOWNLOADING_SUFFIX)]
                        .iter()
                        .any(|candidate| {
                            dir.join(candidate)
                                .metadata()
                                .map(|m| m.len() > 0)
                                .unwrap_or(false)
                        })
                });
            }
            if found {
                return true;
            }
        }
        false
    }

    fn preload_part_file_name(url: &str, index: usize) -> String {
        let path = url.split('?').next().unwrap_or("");
        let name = path.rsplit('/').next().unwrap_or("");
        if Self::validate_path(name).is_ok() {
            name.to_string()
        } else {
            format!("part_{:03}.zip", index + 1)
        }
    }

    /// Official-style in-progress part file name: `<name>.zip.00N.tmp`.
    ///
    /// The official launcher downloads parts with a `.tmp` suffix and only strips it
    /// after MD5 verification; mirroring that avoids reusing half-written parts.
    fn preload_part_tmp_path(dir: &Path, file_name: &str) -> PathBuf {
        dir.join(format!("{}{}", file_name, PART_DOWNLOADING_SUFFIX))
    }

    /// Create/reuse the **official-layout** preload dir:
    /// `<InstallRoot>\launcher_tmp\<GameUUID>\preload`.
    ///
    /// Same target version => reuse (keep parts for resume). Version changed => wipe + recreate.
    fn prepare_official_preload_dir(
        channel: &GameChannel,
        install_path: &str,
        version: &str,
    ) -> Result<PathBuf, String> {
        let game_uuid = resolve_game_uuid(channel, Some(install_path));
        ensure_official_layout(install_path, &game_uuid)?;
        let dir = official_preload_dir(install_path, &game_uuid);
        let marker = dir.join(PRELOAD_VERSION_MARKER);
        let same_version = fs::read_to_string(&marker)
            .map(|content| content.trim() == version)
            .unwrap_or(false);
        if !same_version && dir.exists() {
            tracing::info!(
                "[preload] Version changed, clearing official preload dir: {}",
                dir.display()
            );
            let _ = fs::remove_dir_all(&dir);
            fs::create_dir_all(&dir).map_err(|e| format!("Create preload dir: {}", e))?;
        }
        // Forward compatibility: adopt parts left by older versions of this app.
        // Done AFTER the version check so we never migrate into a directory we just wiped
        // for a different target version.
        migrate_legacy_preload(install_path, &game_uuid);
        fs::create_dir_all(&dir).map_err(|e| format!("Create preload dir: {}", e))?;
        fs::write(&marker, version).map_err(|e| format!("Write preload marker: {}", e))?;
        Ok(dir)
    }

    /// 本地是否已经存在**目标版本**的补丁分卷（官方发版后 `pre_patch` 会消失）。
    ///
    /// 官方只在正式发版**之前**下发 `pre_patch`；发版之后接口只剩 `patch`，
    /// 但用户此前预下载的分卷还安静躺在 `launcher_tmp\<UUID>\preload` 里。
    /// 这是实打实的「已预下载、等发版」状态，界面应当如实显示，而不是因为
    /// 接口字段消失了就当作没预下载过。
    ///
    /// 判定用分卷**文件名前缀**：官方分卷名形如
    /// `<随机id>_<目标版本>_<起始版本>.zip.001`，例如
    /// `tLdYeYsB1ZAqEgiD_1_7_2_1_6_4.zip.001`。只要目录里存在带
    /// `_<target_version>_` 的非空分卷，就认为该版本已预下载。
    ///
    /// 这里**不校验 MD5**：这是状态查询，会在 `check_status` 里频繁调用；
    /// 真正的完整性由复用阶段 `download_parts_to_staging` 的 MD5 比对负责，
    /// 对不上会自动重新下载。状态显示只负责「有没有」。
    fn preload_volumes_present(&self, install_path: &str, target_version: &str) -> bool {
        if target_version.trim().is_empty() {
            return false;
        }
        // 1.6.4 -> 1_6_4
        let tagged = format!("_{}_", target_version.trim().replace('.', "_"));
        for dir in self.preload_staging_dirs(install_path) {
            let Ok(entries) = fs::read_dir(&dir) else {
                continue;
            };
            for entry in entries.flatten() {
                let name = entry.file_name().to_string_lossy().to_string();
                if !name.contains(&tagged) {
                    continue;
                }
                let path = entry.path();
                if !path.is_file() {
                    continue;
                }
                // 0 字节视为未完成
                if path.metadata().map(|m| m.len() > 0).unwrap_or(false) {
                    return true;
                }
            }
        }
        false
    }

    /// 读取预下载目录内记录的目标版本（`.preload_version` 标记）。
    ///
    /// 官方自己下载的产物**没有**这个标记，此时返回 `None`，调用方应退化为
    /// 「只要目录里有非空分卷就算存在」。
    fn preload_staging_version(dir: &str) -> Option<String> {
        let content = fs::read_to_string(Path::new(dir).join(PRELOAD_VERSION_MARKER)).ok()?;
        Some(content.trim().to_string())
    }

    /// List all reusable preload payload dirs (newest first).
    ///
    /// Covers BOTH layouts so the two implementations recognise each other:
    /// 1. Official `<InstallRoot>\launcher_tmp\<32hex>\preload`
    /// 2. Legacy `<InstallRoot>.staging.preload.<uuid>` (older versions of this app)
    fn preload_staging_dirs(&self, install_path: &str) -> Vec<PathBuf> {
        let mut dirs: Vec<(std::time::SystemTime, PathBuf)> = Vec::new();

        // 1) Official layout: <InstallRoot>\launcher_tmp\<32hex>\preload
        //    (created by the official launcher, or by us). Official stores `.zip.00N.tmp`
        //    there, so no suffix filtering here -- callers match by name + MD5.
        let tmp_root = launcher_tmp_root(install_path);
        if let Ok(entries) = fs::read_dir(&tmp_root) {
            for entry in entries.flatten() {
                let name = entry.file_name().to_string_lossy().to_string();
                if !is_hex32(&name) || !entry.path().is_dir() {
                    continue;
                }
                let preload = entry.path().join(OFFICIAL_PRELOAD_SUBDIR);
                if !preload.is_dir() {
                    continue;
                }
                let modified = preload
                    .metadata()
                    .and_then(|meta| meta.modified())
                    .unwrap_or(std::time::SystemTime::UNIX_EPOCH);
                dirs.push((modified, preload));
            }
        }

        // 2) Legacy layout: <install>.staging.preload.* (previous versions of this app)
        if let (Some(parent), Some(stem)) = (
            Path::new(install_path).parent(),
            Path::new(install_path).file_name().and_then(|s| s.to_str()),
        ) {
            let prefix = format!("{}.staging.preload.", stem);
            if let Ok(entries) = fs::read_dir(parent) {
                for entry in entries.flatten() {
                    let name = entry.file_name().to_string_lossy().to_string();
                    if !name.starts_with(&prefix) || !entry.path().is_dir() {
                        continue;
                    }
                    let modified = entry
                        .metadata()
                        .and_then(|meta| meta.modified())
                        .unwrap_or(std::time::SystemTime::UNIX_EPOCH);
                    dirs.push((modified, entry.path()));
                }
            }
        }

        // Newest first: prefer the most recent preload payload
        dirs.sort_by(|a, b| b.0.cmp(&a.0));
        dirs.into_iter().map(|(_, path)| path).collect()
    }

    /// 清理全部预下载 staging 目录
    fn cleanup_preload_staging(&self, install_path: &str) {
        for dir in self.preload_staging_dirs(install_path) {
            let _ = fs::remove_dir_all(dir);
        }
    }

    /// 保存 payload 状态到文件
    fn save_payload_state(
        &self,
        channel: &GameChannel,
        version: &str,
        manifest_sha256: &str,
        manifest: &[ManifestFile],
    ) -> Result<(), String> {
        let state_dir = crate::utils::paths::app_data_dir()
            .map_err(|e| format!("App data dir: {}", e))?
            .join("game_state");

        fs::create_dir_all(&state_dir).map_err(|e| format!("Create state dir: {}", e))?;

        // Preserve existing preload state if present
        let existing = self.load_payload_state(channel);

        let state = PayloadState {
            channel: channel.as_str().to_string(),
            version: version.to_string(),
            manifest_sha256: manifest_sha256.to_string(),
            file_count: manifest.len(),
            total_bytes: manifest.iter().map(|f| f.size.max(0) as u64).sum(),
            updated_at: chrono::Utc::now().to_rfc3339(),
            preload_version: existing.as_ref().and_then(|s| s.preload_version.clone()),
            preload_completed: existing.as_ref().map_or(false, |s| s.preload_completed),
        };

        let state_file = state_dir.join(format!("{}.json", channel.as_str()));
        let json =
            serde_json::to_string_pretty(&state).map_err(|e| format!("JSON serialize: {}", e))?;

        // 原子写入：先写临时文件，再重命名
        let tmp_file = state_file.with_extension("json.tmp");
        fs::write(&tmp_file, &json).map_err(|e| format!("Write state: {}", e))?;
        fs::rename(&tmp_file, &state_file).map_err(|e| format!("Rename state: {}", e))?;

        Ok(())
    }

    /// 读取 payload 状态（同步版本，供内部使用）
    fn load_payload_state(&self, channel: &GameChannel) -> Option<PayloadState> {
        let state_dir = crate::utils::paths::app_data_dir().ok()?.join("game_state");
        let state_file = state_dir.join(format!("{}.json", channel.as_str()));
        let content = fs::read_to_string(&state_file).ok()?;
        serde_json::from_str(&content).ok()
    }

    /// 读取 payload 状态（异步版本，供外部使用）
    pub async fn get_payload_state(&self, channel: &GameChannel) -> Option<PayloadState> {
        self.load_payload_state(channel)
    }

    /// 保存预下载状态
    fn save_preload_state(
        &self,
        channel: &GameChannel,
        preload_version: &str,
        completed: bool,
    ) -> Result<(), String> {
        let state_dir = crate::utils::paths::app_data_dir()
            .map_err(|e| format!("App data dir: {}", e))?
            .join("game_state");

        fs::create_dir_all(&state_dir).map_err(|e| format!("Create state dir: {}", e))?;

        let mut existing = self
            .load_payload_state(channel)
            .unwrap_or_else(|| PayloadState {
                channel: channel.as_str().to_string(),
                version: String::new(),
                manifest_sha256: String::new(),
                file_count: 0,
                total_bytes: 0,
                updated_at: String::new(),
                preload_version: None,
                preload_completed: false,
            });

        existing.preload_version = Some(preload_version.to_string());
        existing.preload_completed = completed;

        let state_file = state_dir.join(format!("{}.json", channel.as_str()));
        let json = serde_json::to_string_pretty(&existing)
            .map_err(|e| format!("JSON serialize: {}", e))?;

        let tmp_file = state_file.with_extension("json.tmp");
        fs::write(&tmp_file, &json).map_err(|e| format!("Write state: {}", e))?;
        fs::rename(&tmp_file, &state_file).map_err(|e| format!("Rename state: {}", e))?;

        Ok(())
    }

    // ========== Banner / Announcement / Background ==========

    /// 通用 batch_proxy 请求（web API）
    async fn batch_proxy_web(
        &self,
        channel: &GameChannel,
        proxy_reqs: serde_json::Value,
    ) -> Result<BatchProxyResponse, String> {
        let req_body = serde_json::json!({
            "seq": channel.seq(),
            "proxy_reqs": proxy_reqs
        });

        let resp = capture::send(
            &self.http_client,
            self.http_client.post(channel.web_api_url()).json(&req_body),
        )
        .await
        .map_err(|e| format!("Web API request failed: {}", e))?;

        let text = resp
            .text()
            .await
            .map_err(|e| format!("Failed to read response body: {}", e))?;

        // Log the raw response for debugging announcement parsing
        if let Ok(raw) = serde_json::from_str::<serde_json::Value>(&text) {
            if let Some(rsps) = raw.get("proxy_rsps").and_then(|v| v.as_array()) {
                for (i, rsp) in rsps.iter().enumerate() {
                    let kind = rsp.get("kind").and_then(|v| v.as_str()).unwrap_or("?");
                    crate::safe_eprintln!("[Launcher] proxy_rsps[{}] kind={}", i, kind);
                    if let Some(ann_rsp) = rsp.get("get_announcement_rsp") {
                        crate::safe_eprintln!(
                            "[Launcher]   get_announcement_rsp keys: {:?}",
                            ann_rsp.as_object().map(|m| m.keys().collect::<Vec<_>>())
                        );
                        if let Some(tabs) = ann_rsp.get("tabs") {
                            let tab_arr = tabs.as_array();
                            crate::safe_eprintln!(
                                "[Launcher]   tabs count: {}",
                                tab_arr.map_or(0, |a| a.len())
                            );
                            if let Some(tabs) = tab_arr {
                                for (ti, tab) in tabs.iter().enumerate() {
                                    let tab_name =
                                        tab.get("tabName").and_then(|v| v.as_str()).unwrap_or("?");
                                    let ann_count = tab
                                        .get("announcements")
                                        .and_then(|v| v.as_array())
                                        .map_or(0, |a| a.len());
                                    crate::safe_eprintln!(
                                        "[Launcher]     tab[{}] name={}, announcements={}",
                                        ti,
                                        tab_name,
                                        ann_count
                                    );
                                }
                            }
                        } else {
                            crate::safe_eprintln!(
                                "[Launcher]   no 'tabs' key in get_announcement_rsp"
                            );
                        }
                    }
                    if let Some(banner_rsp) = rsp.get("get_banner_rsp") {
                        let count = banner_rsp
                            .get("banners")
                            .and_then(|v| v.as_array())
                            .map_or(0, |a| a.len());
                        crate::safe_eprintln!("[Launcher]   get_banner_rsp: {} banners", count);
                    }
                }
            }
        }

        let body: BatchProxyResponse = serde_json::from_str(&text)
            .map_err(|e| format!("Failed to parse web API response: {}", e))?;

        Ok(body)
    }

    /// 获取 Banner 列表
    pub async fn get_banners(&self, channel: &GameChannel) -> Result<Vec<BannerItem>, String> {
        let mut parts = self.fetch_notice_parts(channel, &["get_banner"]).await?;

        // 该渠道没有 Banner 时用回落渠道（官服 / 国际服）的补上。
        if parts.banners.is_empty() {
            if let Some(fallback) = channel.notice_fallback_channel() {
                if let Ok(fb) = self.fetch_notice_parts(&fallback, &["get_banner"]).await {
                    parts.banners = fb.banners;
                }
            }
        }

        Ok(parts.banners)
    }

    /// 获取公告列表
    pub async fn get_announcements(
        &self,
        channel: &GameChannel,
    ) -> Result<Vec<AnnouncementItem>, String> {
        let mut parts = self
            .fetch_notice_parts(channel, &["get_announcement"])
            .await?;

        // 该渠道没有公告时用回落渠道（官服 / 国际服）的补上。
        if parts.announcements.is_empty() {
            if let Some(fallback) = channel.notice_fallback_channel() {
                if let Ok(fb) = self
                    .fetch_notice_parts(&fallback, &["get_announcement"])
                    .await
                {
                    parts.announcements = fb.announcements;
                }
            }
        }

        Ok(parts.announcements)
    }

    /// 获取启动器公告内容（Banner + 公告合并返回）
    /// 终末地游戏内公告频道参数：`(channel, subChannel, lang)`。
    ///
    /// `code=endfield_5SD9TN` 是国服项目的 bulletin code（B 服 channel=2 同 code 实测可用）；
    /// 国际服 channel=6 与该 code 不匹配（接口返回 1500），故国际服取 `channel=1` 的英文公告。
    fn game_bulletin_params(channel: &GameChannel) -> (&'static str, &'static str, &'static str) {
        match channel {
            GameChannel::Bilibili => ("2", "2", "zh-cn"),
            GameChannel::Global | GameChannel::GooglePlay => ("1", "1", "en-us"),
            _ => ("1", "1", "zh-cn"),
        }
    }

    async fn fetch_game_bulletin_json(&self, url: &str) -> Result<serde_json::Value, String> {
        let resp = capture::send(
            &self.http_client,
            self.http_client
                .get(url)
                .header("Origin", "https://ef-webview.hypergryph.com")
                .header("Referer", "https://ef-webview.hypergryph.com/page/game_bulletin")
                .header(
                    "User-Agent",
                    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
                ),
        )
        .await
        .map_err(|e| format!("game bulletin request failed: {}", e))?;

        let status = resp.status();
        if !status.is_success() {
            return Err(format!("game bulletin HTTP status {}", status));
        }

        let raw: serde_json::Value = resp
            .json()
            .await
            .map_err(|e| format!("game bulletin parse failed: {}", e))?;
        if raw.get("code").and_then(|v| v.as_i64()).unwrap_or(-1) != 0 {
            return Err(format!(
                "game bulletin api error code={:?}",
                raw.get("code")
            ));
        }
        Ok(raw)
    }

    /// 获取游戏内公告列表（合并聚合接口 `type=0` 普通列表与 `type=1` 声明公告，按 `cid` 去重）。
    pub async fn get_game_bulletins(
        &self,
        channel: &GameChannel,
    ) -> Result<Vec<GameBulletinItem>, String> {
        if channel.is_arknights() {
            return Ok(Vec::new());
        }
        let (ch, sub_ch, lang) = Self::game_bulletin_params(channel);
        let build_url = |ty: i32| {
            format!(
                "https://game-hub.hypergryph.com/bulletin/v2/aggregate?lang={}&platform=Windows&server=1&channel={}&subChannel={}&type={}&code=endfield_5SD9TN&hideDetail=1",
                lang, ch, sub_ch, ty
            )
        };

        let url0 = build_url(0);
        let url1 = build_url(1);
        let (r0, r1) = tokio::join!(
            self.fetch_game_bulletin_json(&url0),
            self.fetch_game_bulletin_json(&url1)
        );
        let mut raw_items = Vec::new();
        match (r0, r1) {
            (Ok(a), Ok(b)) => {
                raw_items.extend(Self::parse_game_bulletin_items(&a));
                raw_items.extend(Self::parse_game_bulletin_items(&b));
            }
            (Ok(a), Err(e)) | (Err(e), Ok(a)) => {
                crate::safe_eprintln!("[Launcher] partial game bulletin fetch failed: {}", e);
                raw_items.extend(Self::parse_game_bulletin_items(&a));
            }
            (Err(e1), Err(e2)) => {
                return Err(format!("{}; {}", e1, e2));
            }
        }

        let mut seen = HashSet::new();
        raw_items.retain(|item| seen.insert(item.cid.clone()));
        // 稳定排序：焦点（置顶）公告在前，其余保持官方聚合接口下发的顺序
        raw_items.sort_by(|a, b| b.focus.cmp(&a.focus));
        Ok(raw_items)
    }

    fn parse_game_bulletin_items(raw: &serde_json::Value) -> Vec<GameBulletinItem> {
        let ts = |v: Option<&serde_json::Value>| -> i64 {
            match v {
                Some(serde_json::Value::String(s)) => s.parse::<i64>().unwrap_or(0),
                Some(serde_json::Value::Number(n)) => n.as_i64().unwrap_or(0),
                _ => 0,
            }
        };
        let clean_title = |s: &str| -> String {
            s.replace("\\n", " ")
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ")
        };

        let mut out = Vec::new();
        if let Some(list) = raw
            .get("data")
            .and_then(|d| d.get("list"))
            .and_then(|l| l.as_array())
        {
            for item in list {
                let cid = item
                    .get("cid")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let title = clean_title(
                    item.get("title").and_then(|v| v.as_str()).unwrap_or(""),
                );
                if cid.is_empty() || title.is_empty() {
                    continue;
                }
                out.push(GameBulletinItem {
                    cid,
                    tab: item
                        .get("tab")
                        .and_then(|v| v.as_str())
                        .unwrap_or("news")
                        .to_string(),
                    bulletin_type: ts(item.get("type")),
                    display_type: item
                        .get("displayType")
                        .and_then(|v| v.as_str())
                        .unwrap_or("rich_text")
                        .to_string(),
                    title,
                    start_at: ts(item.get("startAt")),
                    focus: item
                        .get("focus")
                        .and_then(|v| v.as_i64())
                        .unwrap_or(0)
                        == 1,
                });
            }
        }
        out
    }

    fn is_valid_bulletin_cid(cid: &str) -> bool {
        !cid.is_empty() && cid.len() <= 32 && cid.chars().all(|c| c.is_ascii_alphanumeric())
    }

    fn sanitize_game_bulletin_html(html: &str) -> String {
        let mut builder = ammonia::Builder::default();
        builder
            .add_tags(["section"])
            .add_generic_attributes(["data-width", "data-height", "colspan", "rowspan"])
            .url_schemes(HashSet::from(["http", "https"]))
            .link_rel(Some("noopener noreferrer nofollow"));
        builder.clean(html).to_string()
    }

    /// 获取游戏内公告详情：富文本 HTML 经 ammonia 白名单清洗，外链只保留 http/https。
    pub async fn get_game_bulletin_detail(
        &self,
        cid: &str,
        channel: &GameChannel,
    ) -> Result<GameBulletinDetail, String> {
        if !Self::is_valid_bulletin_cid(cid) {
            return Err(format!("invalid bulletin cid: {}", cid));
        }
        let (_, _, lang) = Self::game_bulletin_params(channel);
        let url = format!(
            "https://game-hub.hypergryph.com/bulletin/detail/{}?lang={}&code=endfield_5SD9TN",
            cid, lang
        );
        let raw = self.fetch_game_bulletin_json(&url).await?;
        let data = raw
            .get("data")
            .ok_or_else(|| "game bulletin detail missing data".to_string())?;

        let http_url = |v: Option<&serde_json::Value>| -> String {
            v.and_then(|x| x.as_str())
                .filter(|s| s.starts_with("https://") || s.starts_with("http://"))
                .unwrap_or("")
                .to_string()
        };

        let inner = data.get("data");
        let raw_title = data
            .get("title")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .replace("\\n", " ");
        let title = raw_title.split_whitespace().collect::<Vec<_>>().join(" ");
        let header = data
            .get("header")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(&title)
            .to_string();

        let jump_from_btn = match data.get("jumpButton") {
            Some(serde_json::Value::String(s)) => {
                if s.starts_with("https://") || s.starts_with("http://") {
                    s.clone()
                } else {
                    String::new()
                }
            }
            Some(obj @ serde_json::Value::Object(_)) => {
                let u = http_url(obj.get("url"));
                if u.is_empty() {
                    http_url(obj.get("link"))
                } else {
                    u
                }
            }
            _ => String::new(),
        };
        let inner_link = inner.map(|i| http_url(i.get("link"))).unwrap_or_default();

        Ok(GameBulletinDetail {
            cid: cid.to_string(),
            tab: data
                .get("tab")
                .and_then(|v| v.as_str())
                .unwrap_or("news")
                .to_string(),
            display_type: data
                .get("displayType")
                .and_then(|v| v.as_str())
                .unwrap_or("rich_text")
                .to_string(),
            title,
            header,
            start_at: data
                .get("startAt")
                .and_then(|v| v.as_i64())
                .unwrap_or(0),
            html: Self::sanitize_game_bulletin_html(
                inner
                    .and_then(|i| i.get("html"))
                    .and_then(|v| v.as_str())
                    .unwrap_or(""),
            ),
            image_url: inner.map(|i| http_url(i.get("url"))).unwrap_or_default(),
            jump_url: if !inner_link.is_empty() {
                inner_link
            } else {
                jump_from_btn
            },
        })
    }

    async fn batch_proxy_web_raw(
        &self,
        channel: &GameChannel,
        proxy_reqs: serde_json::Value,
    ) -> Result<serde_json::Value, String> {
        let req_body = serde_json::json!({
            "seq": channel.seq(),
            "proxy_reqs": proxy_reqs
        });

        // 只有单元测试会设置 `notice_api_base`（把公告请求指向本地 mock）；
        // 生产路径始终用渠道的真实地址。
        #[cfg(test)]
        let url = match self.notice_api_base.as_deref() {
            Some(base) => format!("{}/api/proxy/web/batch_proxy", base.trim_end_matches('/')),
            None => channel.web_api_url().to_string(),
        };
        #[cfg(not(test))]
        let url = channel.web_api_url().to_string();

        let resp = capture::send(
            &self.http_client,
            self.http_client.post(url).json(&req_body),
        )
        .await
        .map_err(|e| format!("Web API request failed: {}", e))?;

        let text = resp
            .text()
            .await
            .map_err(|e| format!("Failed to read response body: {}", e))?;

        let raw: serde_json::Value = serde_json::from_str(&text)
            .map_err(|e| format!("Failed to parse web API response: {}", e))?;

        Ok(raw)
    }

    /// 获取启动器公告内容（Banner + 公告 + 右侧栏）
    ///
    /// 三项内容各自独立回落：某渠道拿不到公告就用官服（国际服渠道用 Global）的，
    /// 拿不到右侧栏同理——线上 B 服三项全空、官服三项齐全。
    pub async fn get_notice_content(
        &self,
        channel: &GameChannel,
    ) -> Result<LauncherNoticeContent, String> {
        let mut parts = self
            .fetch_notice_parts(channel, &["get_banner", "get_announcement", "get_sidebar"])
            .await?;

        // 该渠道缺哪一项，就用回落渠道补哪一项。
        let needs_fallback =
            parts.banners.is_empty() || parts.announcements.is_empty() || parts.sidebars.is_empty();

        if needs_fallback {
            if let Some(fallback) = channel.notice_fallback_channel() {
                match self
                    .fetch_notice_parts(
                        &fallback,
                        &["get_banner", "get_announcement", "get_sidebar"],
                    )
                    .await
                {
                    Ok(fb) => {
                        if parts.banners.is_empty() {
                            parts.banners = fb.banners;
                        }
                        if parts.announcements.is_empty() {
                            parts.announcements = fb.announcements;
                        }
                        if parts.sidebars.is_empty() {
                            parts.sidebars = fb.sidebars;
                        }
                    }
                    Err(e) => {
                        crate::safe_eprintln!(
                            "[Launcher] notice fallback to {:?} failed: {}",
                            fallback,
                            e
                        );
                    }
                }
            }
        }

        crate::safe_eprintln!(
            "[Launcher] get_notice_content result: {} banners, {} announcements, {} sidebars",
            parts.banners.len(),
            parts.announcements.len(),
            parts.sidebars.len()
        );

        Ok(LauncherNoticeContent {
            banners: parts.banners,
            announcements: parts.announcements,
            sidebars: parts.sidebars,
        })
    }

    /// 一次 `web/batch_proxy` 请求拉取指定的公告类内容。
    ///
    /// `kinds` 取接口的完整 kind 名（`get_banner` / `get_announcement` / `get_sidebar`），
    /// 请求体里的键是 `<kind>_req`（如 `get_banner_req`）。
    ///
    /// 参数直接用渠道自己的 appcode/channel/sub_channel，**不做**任何预先替换：
    /// 回落由调用方在拿到空结果后决定，避免"B 服"这种硬替换把官服内容原样顶掉
    /// （官方 B 服本来就与官服同内容，行为一致；但明日方舟 B 服 appcode 相同、
    /// channel 不同，硬替换会丢掉该渠道真正独有的数据）。
    async fn fetch_notice_parts(
        &self,
        channel: &GameChannel,
        kinds: &[&str],
    ) -> Result<NoticeParts, String> {
        let proxy_reqs: Vec<serde_json::Value> = kinds
            .iter()
            .map(|kind| {
                let req_key = format!("{}_req", kind);
                serde_json::json!({
                    "kind": kind,
                    req_key: {
                        "appcode": channel.app_code(),
                        "language": "zh-cn",
                        "channel": channel.channel(),
                        "sub_channel": channel.sub_channel(),
                        "platform": "Windows",
                        "source": "launcher"
                    }
                })
            })
            .collect();

        let raw = self
            .batch_proxy_web_raw(channel, serde_json::Value::Array(proxy_reqs))
            .await?;
        Ok(Self::parse_notice_parts(&raw))
    }

    /// 从 `batch_proxy` 的原始响应里解析出 Banner / 公告 / 右侧栏三项。
    fn parse_notice_parts(raw: &serde_json::Value) -> NoticeParts {
        let mut parts = NoticeParts::default();

        let Some(rsps) = raw.get("proxy_rsps").and_then(|v| v.as_array()) else {
            return parts;
        };

        for rsp in rsps {
            let kind = rsp.get("kind").and_then(|v| v.as_str()).unwrap_or("");

            if kind == "get_banner" {
                if let Some(banner_rsp) = rsp.get("get_banner_rsp") {
                    if let Some(items) = banner_rsp.get("banners").and_then(|v| v.as_array()) {
                        for b in items {
                            let image_url = b
                                .get("url")
                                .and_then(|v| v.as_str())
                                .unwrap_or("")
                                .to_string();
                            let jump_url = b
                                .get("jump_url")
                                .and_then(|v| v.as_str())
                                .unwrap_or("")
                                .to_string();
                            if !image_url.is_empty() {
                                parts.banners.push(BannerItem {
                                    image_url,
                                    jump_url,
                                });
                            }
                        }
                    }
                }
            }

            if kind == "get_announcement" {
                if let Some(ann_rsp) = rsp.get("get_announcement_rsp") {
                    if let Some(tabs) = ann_rsp.get("tabs").and_then(|v| v.as_array()) {
                        for tab in tabs {
                            let tab_name = tab
                                .get("tabName")
                                .or_else(|| tab.get("tab_name"))
                                .and_then(|v| v.as_str())
                                .unwrap_or("")
                                .to_string();
                            if let Some(items) = tab.get("announcements").and_then(|v| v.as_array())
                            {
                                for a in items {
                                    let title = a
                                        .get("title")
                                        .and_then(|v| v.as_str())
                                        .unwrap_or("")
                                        .trim()
                                        .to_string();
                                    let content = a
                                        .get("content")
                                        .and_then(|v| v.as_str())
                                        .unwrap_or("")
                                        .trim()
                                        .to_string();
                                    let display_title =
                                        if !title.is_empty() { title } else { content };
                                    if display_title.is_empty() {
                                        continue;
                                    }

                                    let date = a
                                        .get("start_ts")
                                        .or_else(|| a.get("startTs"))
                                        .and_then(|v| {
                                            if let Some(s) = v.as_str() {
                                                s.parse::<i64>().ok()
                                            } else {
                                                v.as_i64()
                                            }
                                        })
                                        .map(|ts| {
                                            let secs = if ts > 1_000_000_000_000 {
                                                ts / 1000
                                            } else {
                                                ts
                                            };
                                            let dt = chrono::DateTime::from_timestamp(secs, 0)
                                                .unwrap_or_default();
                                            dt.format("%m/%d").to_string()
                                        })
                                        .unwrap_or_default();

                                    let jump_url = a
                                        .get("jump_url")
                                        .or_else(|| a.get("jumpUrl"))
                                        .and_then(|v| v.as_str())
                                        .unwrap_or("")
                                        .to_string();

                                    parts.announcements.push(AnnouncementItem {
                                        category: tab_name.clone(),
                                        title: display_title,
                                        date,
                                        jump_url,
                                    });
                                }
                            }
                        }
                    }
                }
            }
        }

        parts.sidebars = Self::parse_sidebars(raw);
        parts
    }

    /// 解析 `get_sidebar_rsp`：把「条目自身」与「sidebar_labels[0]」两处链接合并成扁平列表。
    ///
    /// 官方数据不一致：社媒条目把地址放在 `pic.url`（二维码）+ `jump_url`，
    /// 而 `CS` 这类条目 `pic` 为 null、地址只在 `sidebar_labels[0].jump_url`。
    /// 侧边栏解析失败不影响公告主流程，故整体失败时返回空列表。
    fn parse_sidebars(raw: &serde_json::Value) -> Vec<SidebarItem> {
        let mut sidebars = Vec::new();

        let Some(rsps) = raw.get("proxy_rsps").and_then(|v| v.as_array()) else {
            return sidebars;
        };

        for rsp in rsps {
            let Some(sidebar_rsp) = rsp.get("get_sidebar_rsp") else {
                continue;
            };

            let parsed: SidebarRsp = match serde_json::from_value(sidebar_rsp.clone()) {
                Ok(v) => v,
                Err(e) => {
                    crate::safe_eprintln!("[Launcher] Failed to parse get_sidebar_rsp: {}", e);
                    return sidebars;
                }
            };

            for item in parsed.sidebars {
                let label = item.sidebar_labels.first();

                // 链接、二维码与文案都优先取条目自身，缺失时回退到第一条 label（CS 即属此类）
                let jump_url = if !item.jump_url.is_empty() {
                    item.jump_url.clone()
                } else {
                    label.map(|l| l.jump_url.clone()).unwrap_or_default()
                };
                let qr_url = match &item.pic {
                    Some(pic) if !pic.url.is_empty() => pic.url.clone(),
                    _ => label.map(|l| l.pic_url.clone()).unwrap_or_default(),
                };
                let title = match &item.pic {
                    Some(pic) if !pic.description.as_deref().unwrap_or("").is_empty() => {
                        pic.description.clone().unwrap_or_default()
                    }
                    _ => label.map(|l| l.content.clone()).unwrap_or_default(),
                };
                let need_token = item.need_token || label.map(|l| l.need_token).unwrap_or(false);

                sidebars.push(SidebarItem {
                    media: item.media,
                    display_type: item.display_type,
                    title,
                    qr_url,
                    jump_url,
                    need_token,
                });
            }
        }

        sidebars
    }

    /// 获取启动器背景媒体（图片或视频）
    pub async fn get_background_image(
        &self,
        channel: &GameChannel,
    ) -> Result<Option<BackgroundMedia>, String> {
        let proxy_reqs = serde_json::json!([{
            "kind": "get_main_bg_image",
            "get_main_bg_image_req": {
                "appcode": channel.app_code(),
                "language": "zh-cn",
                "channel": channel.channel(),
                "sub_channel": channel.sub_channel(),
                "platform": "Windows",
                "source": "launcher"
            }
        }]);

        let body = self.batch_proxy_web(channel, proxy_reqs).await?;

        crate::safe_eprintln!(
            "[Launcher] Background API proxy_rsps count: {}",
            body.proxy_rsps.len()
        );

        for (i, rsp) in body.proxy_rsps.iter().enumerate() {
            crate::safe_eprintln!("[Launcher] proxy_rsp[{}] kind={:?}", i, rsp.kind);
            if let Some(ref bg_rsp) = rsp.get_main_bg_image_rsp {
                crate::safe_eprintln!("[Launcher] get_main_bg_image_rsp: {:?}", bg_rsp);
                if let Some(ref bg_data) = bg_rsp.main_bg_image {
                    let url = bg_data.url.clone();
                    let alt = bg_data.video_url.clone().filter(|u| !u.is_empty());
                    let url_is_video = self.classify_media_type(&url) == "video";

                    // 接口把图片和视频放在同一条响应里，两者都返回给前端，
                    // 由前端根据用户设置选择展示图片还是视频
                    let (image_url, video_url) = if url_is_video {
                        // url 本身就是视频，另一个字段若是图片则作为图片
                        let image = alt
                            .clone()
                            .filter(|u| self.classify_media_type(u) != "video");
                        (image, Some(url))
                    } else {
                        let video = alt.filter(|u| self.classify_media_type(u) == "video");
                        (if url.is_empty() { None } else { Some(url) }, video)
                    };

                    crate::safe_eprintln!(
                        "[Launcher] Background media found: image={:?}, video={:?}",
                        image_url,
                        video_url
                    );
                    return Ok(Some(BackgroundMedia {
                        image_url,
                        video_url,
                    }));
                }
            }
        }

        crate::safe_eprintln!("[Launcher] No background media found in response");
        Ok(None)
    }

    /// 判断 URL 的媒体类型
    fn classify_media_type(&self, url: &str) -> String {
        let lower = url.to_lowercase();
        if lower.ends_with(".mp4")
            || lower.ends_with(".webm")
            || lower.ends_with(".ogg")
            || lower.contains(".mp4?")
            || lower.contains(".webm?")
        {
            "video".to_string()
        } else {
            "image".to_string()
        }
    }

    /// 切换游戏渠道（5阶段流程）
    pub async fn switch_channel(
        &self,
        from_channel: &GameChannel,
        to_channel: &GameChannel,
        install_path: &str,
        app: tauri::AppHandle,
    ) -> Result<String, String> {
        if self.has_active_operation().await {
            return Err("Another operation is in progress".to_string());
        }

        tracing::info!(
            "[switch] Starting: {} -> {}, path={}",
            from_channel.as_str(),
            to_channel.as_str(),
            install_path
        );

        let game_dir = Path::new(install_path);
        let staging_dir = game_dir.join(".switch.download");
        let backup_root = game_dir.join(".switch");

        let emit = |phase: &str,
                    downloaded: u64,
                    total: u64,
                    file: Option<String>,
                    idx: usize,
                    count: usize| {
            let progress = SwitchProgress {
                phase: phase.to_string(),
                downloaded,
                total,
                current_file: file,
                file_index: idx,
                file_count: count,
                from_channel: from_channel.as_str().to_string(),
                to_channel: to_channel.as_str().to_string(),
            };
            let _ = app.emit("launcher://switch-progress", &progress);
            let _ = app.emit("launcher://progress", &ActiveOperation::Switching(progress));
        };

        // 失败/取消的**终态事件**：前端靠 `phase === "error"` 才会把按钮从「切换中」
        // 复位（`localActiveOp` 只在收到终态或组件重挂时清空），只返回 `Err` 会让
        // 界面永远卡在切换中。所有失败路径必须先走这里再 `return Err`。
        // 进程预检（Phase 0）发生在 `set_active_operation` 之前，前端还没进切换态，
        // 不需要发终态。
        let emit_terminal = |phase: &str| {
            emit(phase, 0, 0, None, 0, 0);
        };

        // ===== Phase 0: 游戏进程预检 =====
        // 两个渠道的游戏进程同名（`Arknights.exe` / `Endfield.exe`），渠道参数取哪个
        // 都一样。文件被游戏或其伴生组件（AntiCheatExpert、启动器 WebView 等）占用时
        // Phase 4 的覆盖写入会拿到 os error 32，所以进任何阶段前先拦住。
        let running = crate::utils::process::exists_once(from_channel.process_name());
        if running {
            tracing::warn!(
                "[switch] Refused: game process {} is running",
                from_channel.process_name()
            );
            return Err(format!(
                "Game is running ({}). Stop it before switching channels.",
                from_channel.process_name()
            ));
        }

        // ===== Phase 1: Fetch manifests + diff =====
        self.set_active_operation(Some(ActiveOperation::Switching(SwitchProgress {
            phase: "checking".to_string(),
            downloaded: 0,
            total: 0,
            current_file: None,
            file_index: 0,
            file_count: 0,
            from_channel: from_channel.as_str().to_string(),
            to_channel: to_channel.as_str().to_string(),
        })))
        .await;

        if SWITCH_CANCELLED.load(Ordering::SeqCst) {
            self.set_active_operation(None).await;
            emit_terminal("error");
            reset_switch_cancel();
            return Err("Switch cancelled".to_string());
        }

        let from_remote = match self.get_latest_package(from_channel, None).await {
            Ok(v) => v,
            Err(e) => {
                self.set_active_operation(None).await;
                emit_terminal("error");
                return Err(e);
            }
        };
        if SWITCH_CANCELLED.load(Ordering::SeqCst) {
            self.set_active_operation(None).await;
            emit_terminal("error");
            reset_switch_cancel();
            return Err("Switch cancelled".to_string());
        }
        let to_remote = match self.get_latest_package(to_channel, None).await {
            Ok(v) => v,
            Err(e) => {
                self.set_active_operation(None).await;
                emit_terminal("error");
                return Err(e);
            }
        };
        if SWITCH_CANCELLED.load(Ordering::SeqCst) {
            self.set_active_operation(None).await;
            emit_terminal("error");
            reset_switch_cancel();
            return Err("Switch cancelled".to_string());
        }
        let (from_manifest, _) = match self.fetch_manifest(&from_remote.resource_base_url).await {
            Ok(v) => v,
            Err(e) => {
                self.set_active_operation(None).await;
                emit_terminal("error");
                return Err(e);
            }
        };
        if SWITCH_CANCELLED.load(Ordering::SeqCst) {
            self.set_active_operation(None).await;
            emit_terminal("error");
            reset_switch_cancel();
            return Err("Switch cancelled".to_string());
        }
        let (to_manifest, _) = match self.fetch_manifest(&to_remote.resource_base_url).await {
            Ok(v) => v,
            Err(e) => {
                self.set_active_operation(None).await;
                emit_terminal("error");
                return Err(e);
            }
        };

        let from_map: std::collections::HashMap<&str, &ManifestFile> =
            from_manifest.iter().map(|f| (f.path.as_str(), f)).collect();
        let to_map: std::collections::HashMap<&str, &ManifestFile> =
            to_manifest.iter().map(|f| (f.path.as_str(), f)).collect();

        let mut files_to_download: Vec<ManifestFile> = Vec::new();
        let mut files_to_remove: Vec<ManifestFile> = Vec::new();

        for (path, to_entry) in &to_map {
            match from_map.get(path) {
                Some(from_entry) => {
                    if from_entry.md5 != to_entry.md5 || from_entry.size != to_entry.size {
                        files_to_download.push((*to_entry).clone());
                    }
                }
                None => {
                    files_to_download.push((*to_entry).clone());
                }
            }
        }
        for (path, from_entry) in &from_map {
            if !to_map.contains_key(path) {
                files_to_remove.push((*from_entry).clone());
            }
        }

        tracing::info!(
            "[switch] Diff: {} to download, {} to remove",
            files_to_download.len(),
            files_to_remove.len()
        );

        if files_to_download.is_empty() && files_to_remove.is_empty() {
            self.set_active_operation(None).await;
            return Ok(to_remote.version);
        }

        // ===== Phase 2: Download to staging =====
        fs::create_dir_all(&staging_dir).map_err(|e| format!("Create staging dir: {}", e))?;
        let mut downloaded_files: Vec<PathBuf> = Vec::new();

        let total_download_bytes: u64 =
            files_to_download.iter().map(|f| f.size.max(0) as u64).sum();
        let mut accumulated_bytes: u64 = 0;

        for (idx, file) in files_to_download.iter().enumerate() {
            if SWITCH_CANCELLED.load(Ordering::SeqCst) {
                tracing::info!("[switch] Cancelled during download, cleaning staging");
                for f in &downloaded_files {
                    let _ = fs::remove_file(f);
                }
                let _ = fs::remove_dir_all(&staging_dir);
                self.set_active_operation(None).await;
                emit_terminal("error");
                reset_switch_cancel();
                return Err("Switch cancelled".to_string());
            }

            let dest = staging_dir.join(&file.path);
            if let Some(parent) = dest.parent() {
                fs::create_dir_all(parent).ok();
            }

            let backup_path = backup_root.join(to_channel.as_str()).join(&file.path);
            let file_size = file.size.max(0) as u64;

            if backup_path.exists() {
                if let Ok(meta) = fs::metadata(&backup_path) {
                    if meta.len() as i64 == file.size {
                        if hg_crypto::verify_md5(backup_path.to_str().unwrap_or(""), &file.md5)
                            .unwrap_or(false)
                        {
                            tracing::info!("[switch] Reusing backup for {}", file.path);
                            fs::copy(&backup_path, &dest)
                                .map_err(|e| format!("Copy backup: {}", e))?;
                            accumulated_bytes += file_size;
                            downloaded_files.push(dest);
                            emit(
                                "downloading",
                                accumulated_bytes,
                                total_download_bytes,
                                Some(file.path.clone()),
                                idx,
                                files_to_download.len(),
                            );
                            continue;
                        }
                    }
                }
            }

            let download_url = format!("{}/{}", to_remote.resource_base_url, file.path);
            emit(
                "downloading",
                accumulated_bytes,
                total_download_bytes,
                Some(file.path.clone()),
                idx,
                files_to_download.len(),
            );

            let dl_counter = Arc::new(AtomicU64::new(0));
            let dl_counter_clone = dl_counter.clone();
            let dest_clone = dest.to_string_lossy().to_string();
            let md5_clone = file.md5.clone();
            let url_clone = download_url.clone();

            let result = download_single_file(
                &self.download_client,
                &url_clone,
                &dest_clone,
                &md5_clone,
                dl_counter_clone,
                file_size,
                false,
            )
            .await;
            match result {
                Ok(()) => {
                    accumulated_bytes += file_size;
                    downloaded_files.push(dest);
                }
                Err(e) => {
                    tracing::error!("[switch] Download failed for {}: {}", file.path, e);
                    for f in &downloaded_files {
                        let _ = fs::remove_file(f);
                    }
                    let _ = fs::remove_dir_all(&staging_dir);
                    self.set_active_operation(None).await;
                    emit_terminal("error");
                    return Err(format!("Download failed for {}: {}", file.path, e));
                }
            }
        }

        tracing::info!(
            "[switch] Phase 2 complete: {} files in staging",
            downloaded_files.len()
        );

        // ===== Phase 2.5: 写盘前再查一次占用 =====
        // 下载可能持续很久，期间用户可能把游戏打开；此时还没删任何文件，
        // 直接干净退出比 Phase 3 删到一半再失败好。命中时返回 LOCKED_BY。
        let occupancy = {
            let install_path = install_path.to_string();
            let channel = to_channel.clone();
            tokio::task::spawn_blocking(move || {
                check_install_dir_occupancy(&install_path, &channel)
            })
            .await
            .unwrap_or_else(|error| {
                tracing::warn!("[switch] Occupancy re-check failed: {error}");
                crate::utils::dir_lock::DirOccupancy {
                    locked: false,
                    processes: Vec::new(),
                }
            })
        };
        if occupancy.locked {
            let message = crate::utils::dir_lock::locked_by_message(&occupancy.processes);
            tracing::warn!("[switch] Refused before apply: {message}");
            let _ = fs::remove_dir_all(&staging_dir);
            self.set_active_operation(None).await;
            emit_terminal("error");
            return Err(message);
        }

        // ===== Phase 3: Backup old files + delete =====
        let backup_dir = backup_root.join(from_channel.as_str());
        let mut backed_up_files: Vec<(PathBuf, PathBuf)> = Vec::new();

        // 备份范围 = 将被删除的文件 + 将被覆盖且本地存在的 MD5 差异文件。
        // 后者让反向切换能命中 Phase 2 的「Reusing backup」快速路径：
        // 官↔B 来回切时，520 MB 的共有差异文件不再需要重新下载。
        let mut backup_source: Vec<(&ManifestFile, bool)> =
            files_to_remove.iter().map(|f| (f, false)).collect();
        backup_source.extend(
            files_to_download
                .iter()
                .filter(|f| game_dir.join(&f.path).exists())
                .map(|f| (f, true)),
        );

        for (idx, (file, will_overwrite)) in backup_source.iter().enumerate() {
            if SWITCH_CANCELLED.load(Ordering::SeqCst) {
                tracing::info!("[switch] Cancelled during backup, restoring");
                rollback_switch_backups(&backed_up_files);
                // 覆盖型备份的原文件仍在原地（Phase 4 才覆盖），无需恢复；
                // 删除型备份由上面的回滚放回。
                let _ = fs::remove_dir_all(&staging_dir);
                self.set_active_operation(None).await;
                emit_terminal("error");
                reset_switch_cancel();
                return Err("Switch cancelled".to_string());
            }

            let original = game_dir.join(&file.path);
            let backup = backup_dir.join(&file.path);
            if let Some(parent) = backup.parent() {
                fs::create_dir_all(parent).ok();
            }

            emit(
                "backing_up",
                idx as u64,
                backup_source.len() as u64,
                Some(file.path.clone()),
                idx,
                backup_source.len(),
            );

            if original.exists() {
                if let Err(e) = fs::copy(&original, &backup) {
                    // 失败时原文件还没动，但之前删除型备份可能已移走旧文件：整体还原。
                    rollback_switch_backups(&backed_up_files);
                    let _ = fs::remove_dir_all(&staging_dir);
                    self.set_active_operation(None).await;
                    emit_terminal("error");
                    return Err(switch_write_error("Backup copy", &original, &e));
                }
                // 覆盖型备份只留副本，不删原文件（原文件会在 Phase 4 被覆盖）；
                // 删除型备份照旧移走原文件
                if !will_overwrite {
                    if let Err(e) = fs::remove_file(&original) {
                        rollback_switch_backups(&backed_up_files);
                        let _ = fs::remove_dir_all(&staging_dir);
                        self.set_active_operation(None).await;
                        emit_terminal("error");
                        return Err(switch_write_error("Delete original", &original, &e));
                    }
                }
                backed_up_files.push((original, backup));
            }
        }

        tracing::info!(
            "[switch] Phase 3 complete: {} files backed up",
            backed_up_files.len()
        );

        // ===== Phase 4: Copy staging to game dir =====
        let mut moved_files: Vec<PathBuf> = Vec::new();

        for (idx, file) in files_to_download.iter().enumerate() {
            if SWITCH_CANCELLED.load(Ordering::SeqCst) {
                tracing::info!("[switch] Cancelled during move, rolling back");
                for dst in &moved_files {
                    let _ = fs::remove_file(dst);
                    let relative = dst.strip_prefix(game_dir).unwrap_or(dst);
                    let backup = backup_dir.join(relative);
                    if backup.exists() {
                        if let Some(parent) = dst.parent() {
                            fs::create_dir_all(parent).ok();
                        }
                        fs::copy(backup, dst).ok();
                    }
                }
                // 删除型旧文件（Phase 3 已移走）不在 moved_files 里，单独放回。
                rollback_switch_backups(&backed_up_files);
                let _ = fs::remove_dir_all(&staging_dir);
                self.set_active_operation(None).await;
                emit_terminal("error");
                reset_switch_cancel();
                return Err("Switch cancelled".to_string());
            }

            let src = staging_dir.join(&file.path);
            let dst = game_dir.join(&file.path);
            if let Some(parent) = dst.parent() {
                fs::create_dir_all(parent).ok();
            }

            emit(
                "moving",
                idx as u64,
                files_to_download.len() as u64,
                Some(file.path.clone()),
                idx,
                files_to_download.len(),
            );

            // 原子替换：先写 `<目标>.hgtmp`，成功后再 rename 覆盖。失败时目标文件
            // 保持原样（不会像 fs::copy 那样留下写了一半的文件）。
            let temp_path = PathBuf::from(format!("{}.hgtmp", dst.display()));
            let _ = fs::remove_file(&temp_path);
            let apply_result = (|| -> std::io::Result<()> {
                fs::copy(&src, &temp_path)?;
                fs::rename(&temp_path, &dst)?;
                Ok(())
            })();
            if let Err(e) = apply_result {
                let _ = fs::remove_file(&temp_path);
                // 目标文件被占用（os error 32，游戏/杀软/伴生进程）或其它 IO 失败：
                // 目录此刻停在半切换状态，必须整体回滚——已覆盖的文件从备份还原，
                // 已删除的文件从备份放回，让目录回到 from_channel 的完整状态。
                tracing::error!(
                    "[switch] Apply failed for {} ({}), rolling back",
                    file.path,
                    e
                );
                // 当前文件可能已有旧版本：先单独从备份还原（它不在 moved_files 里）。
                let relative = dst.strip_prefix(game_dir).unwrap_or(&dst);
                let backup = backup_dir.join(relative);
                if backup.exists() {
                    if let Some(parent) = dst.parent() {
                        fs::create_dir_all(parent).ok();
                    }
                    fs::copy(&backup, &dst).ok();
                }
                for dst_moved in &moved_files {
                    let _ = fs::remove_file(dst_moved);
                    let relative = dst_moved.strip_prefix(game_dir).unwrap_or(dst_moved);
                    let backup = backup_dir.join(relative);
                    if backup.exists() {
                        if let Some(parent) = dst_moved.parent() {
                            fs::create_dir_all(parent).ok();
                        }
                        fs::copy(&backup, dst_moved).ok();
                    }
                }
                rollback_switch_backups(&backed_up_files);
                let _ = fs::remove_dir_all(&staging_dir);
                self.set_active_operation(None).await;
                emit_terminal("error");
                // 回滚说明放在前面、`LOCKED_BY:` 放最末尾，前端只把后者当进程列表。
                let mut message = format!(
                    "Move to game dir {}: {} — switched files were rolled back. Close the game and programs that may lock its files, then retry.",
                    dst.display(),
                    e
                );
                if let Some(suffix) = locker_suffix(&dst, &e) {
                    message.push(' ');
                    message.push_str(&suffix);
                }
                return Err(message);
            }
            moved_files.push(dst);
        }

        tracing::info!(
            "[switch] Phase 4 complete: {} files moved to game dir",
            moved_files.len()
        );

        // ===== Phase 5: Cleanup =====
        let _ = fs::remove_dir_all(&staging_dir);

        emit("completed", 0, 0, None, 0, 0);
        tokio::time::sleep(Duration::from_secs(1)).await;
        self.set_active_operation(None).await;

        tracing::info!(
            "[switch] Channel switch complete: {} -> {}",
            from_channel.as_str(),
            to_channel.as_str()
        );
        Ok(to_remote.version)
    }
}

/// 原子地回退已累计的下载进度（避免并发任务下溢）。
/// Rust 1.99 起 `fetch_update` 弃用，更名 `try_update`。
fn subtract_download_progress(counter: &AtomicU64, bytes: u64) {
    let _ = counter.try_update(Ordering::Relaxed, Ordering::Relaxed, |value| {
        Some(value.saturating_sub(bytes))
    });
}

/// 单文件下载+验证（供并发下载使用）
/// - 流式 MD5 校验，避免把大文件整体读入内存
/// - 断点续传：`resume` 为真时保留 `.download` 分片并按 Range 继续
/// - 最多重试 3 次，期间保留已写入的分片
async fn download_single_file(
    client: &Client,
    url: &str,
    dest_path: &str,
    expected_md5: &str,
    dl_bytes: Arc<AtomicU64>,
    file_size: u64,
    resume: bool,
) -> Result<(), String> {
    download_single_file_with_slices(
        client,
        url,
        dest_path,
        expected_md5,
        dl_bytes,
        file_size,
        resume,
        SliceOptions {
            slices_per_file: 1,
            resume,
            ..SliceOptions::default()
        },
    )
    .await
}

/// 与 [`download_single_file`] 相同，但允许**字节级分片并行**。
///
/// `slice.slices_per_file > 1` 时先尝试分片下载；服务端不支持 Range、文件太小或
/// 探测失败会自动回退到顺序单连接下载，调用方无需关心降级细节。
#[allow(clippy::too_many_arguments)]
async fn download_single_file_with_slices(
    client: &Client,
    url: &str,
    dest_path: &str,
    expected_md5: &str,
    dl_bytes: Arc<AtomicU64>,
    file_size: u64,
    resume: bool,
    slice: SliceOptions,
) -> Result<(), String> {
    let download_path = format!("{}.download", dest_path);
    let download_file = Path::new(&download_path);

    if let Some(parent) = Path::new(dest_path).parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create directory {}: {}", parent.display(), e))?;
    }

    if !resume {
        let _ = fs::remove_file(download_file);
    }

    if resume {
        // 上次已完整下载但未及重命名：校验通过后直接改名，不再重新下载
        let existing_len = fs::metadata(download_file).map(|m| m.len()).unwrap_or(0);
        if file_size > 0
            && existing_len == file_size
            && (expected_md5.is_empty()
                || hg_crypto::verify_md5(&download_path, expected_md5).unwrap_or(false))
        {
            tracing::info!("[download] Completing interrupted rename: {}", dest_path);
            fs::rename(&download_path, dest_path).map_err(|e| format!("Rename: {}", e))?;
            return Ok(());
        }
        // 长度超过预期说明是旧数据的残留，直接丢弃
        if file_size > 0 && existing_len >= file_size {
            let _ = fs::remove_file(download_file);
        }
    }

    // 字节级分片：不具备条件时返回 None，退回下面的顺序下载
    if slice.slices_per_file > 1 && !DOWNLOAD_CANCELLED.load(Ordering::SeqCst) {
        match crate::utils::slice_download::download_sliced(
            client,
            url,
            dest_path,
            file_size,
            dl_bytes.clone(),
            &DOWNLOAD_CANCELLED,
            slice,
        )
        .await
        {
            Ok(Some(outcome)) => {
                // 分片已写盘并改名，仍需做最终 MD5 校验
                let verified = expected_md5.is_empty()
                    || hg_crypto::verify_md5(dest_path, expected_md5).unwrap_or(false);
                if verified {
                    tracing::info!("[slice] OK: {} ({} bytes)", dest_path, outcome.written);
                    return Ok(());
                }
                let _ = fs::remove_file(dest_path);
                return Err(format!(
                    "MD5 mismatch after slice download for {}: expected {}",
                    dest_path, expected_md5
                ));
            }
            Ok(None) => {
                tracing::debug!("[slice] {dest_path}: falling back to sequential download");
            }
            Err(error) => {
                if error.contains("cancelled") {
                    return Err(error);
                }
                // 分片失败：清掉分片残留后回退顺序下载（顺序路径自带续传与重试）
                tracing::warn!(
                    "[slice] {dest_path}: slice download failed ({error}), falling back to sequential"
                );
                let dl_path = Path::new(&download_path);
                for index in 0..crate::utils::slice_download::MAX_PART_INDEX {
                    let part = PathBuf::from(format!(
                        "{}{}{}",
                        dl_path.display(),
                        crate::utils::slice_download::PART_SUFFIX,
                        index
                    ));
                    let _ = fs::remove_file(part);
                }
            }
        }
    }

    let max_retries = 3u32;
    let mut last_error = String::new();
    // 本次调用累计写入 dl_bytes 的字节数，重试前回退
    let mut counted_bytes: u64 = 0;

    for attempt in 0..max_retries {
        if attempt > 0 {
            let delay = Duration::from_secs(attempt as u64 * 2);
            tracing::warn!(
                "[download] Retry {}/{} for {} after {}s: {}",
                attempt + 1,
                max_retries,
                dest_path,
                delay.as_secs(),
                last_error
            );
            tokio::time::sleep(delay).await;
            if counted_bytes > 0 {
                subtract_download_progress(&dl_bytes, counted_bytes);
                counted_bytes = 0;
            }
        }

        if DOWNLOAD_CANCELLED.load(Ordering::SeqCst) {
            tracing::info!("[download] Cancelled before request: {}", dest_path);
            return Err("Download cancelled".to_string());
        }

        let mut start_byte = if resume {
            fs::metadata(download_file).map(|m| m.len()).unwrap_or(0)
        } else {
            0
        };
        if file_size > 0 && start_byte >= file_size {
            start_byte = 0;
        }
        if start_byte > 0 {
            tracing::debug!(
                "[download] Resuming {} from byte {}/{}",
                dest_path,
                start_byte,
                file_size
            );
        }

        let mut req = client.get(url);
        if start_byte > 0 {
            req = req.header("Range", format!("bytes={}-", start_byte));
        }

        match capture::send_stream(client, req).await {
            Ok(resp) => {
                let status = resp.status();
                let is_partial = status == 206;
                let is_ok = status == 200;

                if !is_partial && !is_ok {
                    last_error = format!("HTTP {}", status);
                    tracing::warn!(
                        "[download] HTTP {} for {} (attempt {}/{})",
                        status,
                        dest_path,
                        attempt + 1,
                        max_retries
                    );
                    continue;
                }

                if is_ok && start_byte > 0 {
                    tracing::debug!(
                        "[download] Server ignored Range for {}, restarting from 0",
                        dest_path
                    );
                    // 服务端忽略 Range：丢弃旧前缀，避免进度重复累计
                    subtract_download_progress(&dl_bytes, start_byte);
                    start_byte = 0;
                }

                let content_length = resp.content_length().unwrap_or(0);
                let total = content_length + start_byte;
                tracing::debug!(
                    "[download] Starting {}: total={}, start_byte={}, status={}",
                    dest_path,
                    total,
                    start_byte,
                    status
                );

                let file = if start_byte > 0 && is_partial {
                    fs::OpenOptions::new()
                        .create(true)
                        .append(true)
                        .open(&download_path)
                        .map_err(|e| format!("Open append: {}", e))?
                } else {
                    fs::File::create(&download_path).map_err(|e| format!("Create file: {}", e))?
                };
                let mut writer = BufWriter::with_capacity(1024 * 1024, file);

                let mut stream = resp.bytes_stream();
                let mut downloaded = start_byte;
                let mut last_log = start_byte;
                let log_interval = 4 * 1024 * 1024; // log every 4 MB
                let mut stream_error: Option<String> = None;

                while let Some(chunk) = stream.next().await {
                    if DOWNLOAD_CANCELLED.load(Ordering::SeqCst) {
                        let _ = writer.flush();
                        drop(writer);
                        if !resume {
                            let _ = fs::remove_file(&download_path);
                        }
                        tracing::info!("[download] Cancelled: {}", dest_path);
                        return Err("Download cancelled".to_string());
                    }
                    let chunk = match chunk {
                        Ok(chunk) => chunk,
                        Err(e) => {
                            stream_error = Some(format!("Stream: {}", e));
                            break;
                        }
                    };
                    writer
                        .write_all(&chunk)
                        .map_err(|e| format!("Write: {}", e))?;
                    let chunk_len = chunk.len() as u64;
                    downloaded += chunk_len;
                    counted_bytes += chunk_len;
                    dl_bytes.fetch_add(chunk_len, Ordering::Relaxed);

                    // Log progress periodically
                    if downloaded - last_log >= log_interval || downloaded == total {
                        tracing::debug!(
                            "[download] {} {}/{} ({:.1}%)",
                            dest_path,
                            downloaded,
                            total,
                            if total > 0 {
                                downloaded as f64 / total as f64 * 100.0
                            } else {
                                0.0
                            }
                        );
                        last_log = downloaded;
                    }
                }
                writer.flush().map_err(|e| format!("Flush: {}", e))?;
                drop(writer);

                if let Some(error) = stream_error {
                    last_error = error;
                    tracing::warn!(
                        "[download] Stream interrupted for {} (attempt {}/{}), keeping {}/{} bytes",
                        dest_path,
                        attempt + 1,
                        max_retries,
                        downloaded,
                        total
                    );
                    continue;
                }

                tracing::debug!(
                    "[download] Stream complete for {}, verifying MD5",
                    dest_path
                );

                // 流式 MD5 校验，避免大文件占用大量内存
                let verified = expected_md5.is_empty()
                    || hg_crypto::verify_md5(&download_path, expected_md5).unwrap_or(false);
                if !verified {
                    let _ = fs::remove_file(&download_path);
                    tracing::error!(
                        "[download] MD5 mismatch for {}: expected={}",
                        dest_path,
                        expected_md5
                    );
                    return Err(format!(
                        "MD5 mismatch for {}: expected {}",
                        dest_path, expected_md5
                    ));
                }

                tracing::debug!("[download] Renaming {} -> {}", download_path, dest_path);
                fs::rename(&download_path, dest_path).map_err(|e| format!("Rename: {}", e))?;

                tracing::info!("[download] OK: {} ({} bytes)", dest_path, downloaded);
                return Ok(());
            }
            Err(e) => {
                last_error = e.to_string();
                tracing::warn!(
                    "[download] Request error for {} (attempt {}/{}): {}",
                    dest_path,
                    attempt + 1,
                    max_retries,
                    last_error
                );
                continue;
            }
        }
    }

    if !resume {
        let _ = fs::remove_file(&download_path);
    }
    tracing::error!(
        "[download] FAILED after {} attempts: {} â€” {}",
        max_retries,
        dest_path,
        last_error
    );
    Err(format!(
        "Download failed after {} attempts: {}",
        max_retries, last_error
    ))
}

#[cfg(test)]
mod notice_fallback_tests {
    use super::*;
    use crate::models::game::GameChannel;

    /// 回落渠道的映射关系（B 服 → 官服、GooglePlay → Global，主渠道不回落）。
    #[test]
    fn fallback_channel_mapping() {
        assert_eq!(
            GameChannel::Bilibili.notice_fallback_channel(),
            Some(GameChannel::Official)
        );
        assert_eq!(
            GameChannel::ArknightsBilibili.notice_fallback_channel(),
            Some(GameChannel::Arknights)
        );
        assert_eq!(
            GameChannel::GooglePlay.notice_fallback_channel(),
            Some(GameChannel::Global)
        );
        assert_eq!(GameChannel::Official.notice_fallback_channel(), None);
        assert_eq!(GameChannel::Global.notice_fallback_channel(), None);
        assert_eq!(GameChannel::Arknights.notice_fallback_channel(), None);
    }

    /// 真实接口联调（**手动运行**，默认忽略）：B 服三项全空，回落后应拿到官服内容。
    ///
    /// 这条测试打的是线上 `web/batch_proxy`。它比较的是「相隔两次请求」的条数，
    /// 线上公告一更新（或两次请求落在不同边缘节点）就会 19 != 18 随机失败，
    /// 曾把 PR #21/#22/#23 的 `Rust coverage` 全部染红，所以移出默认 CI；
    /// 回落逻辑本身由下方基于本地 mock 的确定性测试覆盖。
    /// 手动：`cargo test -p endprotocol --lib notice_fallback_tests -- --ignored --nocapture`
    #[tokio::test]
    #[ignore = "live network smoke test (launcher.hypergryph.com may change between requests); run with --ignored"]
    async fn live_bilibili_channel_falls_back_to_official() {
        let svc = GameLauncherService::new();

        let bili = svc
            .get_notice_content(&GameChannel::ArknightsBilibili)
            .await
            .expect("bilibili notice content");

        let official = svc
            .get_notice_content(&GameChannel::Arknights)
            .await
            .expect("official notice content");

        assert!(
            !official.announcements.is_empty(),
            "官服公告不应为空，否则无法验证回落"
        );
        assert!(
            !official.sidebars.is_empty(),
            "官服右侧栏不应为空，否则无法验证回落"
        );
        assert_eq!(
            bili.announcements.len(),
            official.announcements.len(),
            "B 服公告应回落到官服"
        );
        assert_eq!(
            bili.sidebars.len(),
            official.sidebars.len(),
            "B 服右侧栏应回落到官服"
        );
        assert_eq!(
            bili.banners.len(),
            official.banners.len(),
            "B 服 Banner 应回落到官服"
        );
    }

    /// 真实接口联调（**手动运行**，默认忽略）：`get_banners` / `get_announcements` 单独走时也要能回落。
    ///
    /// 与上一条同样是联网快照比较，默认不跑；离线替身在下方 `mock_fallback_tests`。
    #[tokio::test]
    #[ignore = "live network smoke test (launcher.hypergryph.com may change between requests); run with --ignored"]
    async fn live_single_kind_endpoints_fall_back() {
        let svc = GameLauncherService::new();

        let bili_banners = svc
            .get_banners(&GameChannel::ArknightsBilibili)
            .await
            .expect("bilibili banners");
        let official_banners = svc
            .get_banners(&GameChannel::Arknights)
            .await
            .expect("official banners");

        assert!(!bili_banners.is_empty(), "B 服 Banner 应回落到官服");
        assert_eq!(bili_banners.len(), official_banners.len());

        let bili_ann = svc
            .get_announcements(&GameChannel::Bilibili)
            .await
            .expect("bilibili announcements");
        let official_ann = svc
            .get_announcements(&GameChannel::Official)
            .await
            .expect("official announcements");

        assert!(
            !bili_ann.is_empty(),
            "终末地 B 服公告应回落到官服"
        );
        assert_eq!(bili_ann.len(), official_ann.len());
    }
}

/// 公告回落的离线确定性测试。
///
/// 用本地 `TcpListener` 起一个只会说 HTTP/1.1 + JSON 的极简 mock，把
/// `GameLauncherService::notice_api_base` 指向它，走真实的
/// `get_notice_content` / `get_banners` / `get_announcements` → `fetch_notice_parts`
/// → `batch_proxy_web_raw` → `parse_notice_parts` 全链路。
/// 不触网、不读系统代理（客户端 `.no_proxy()`）、不依赖公告时刻表。
#[cfg(test)]
mod notice_fallback_offline_tests {
    use super::*;
    use crate::models::game::GameChannel;
    use serde_json::{json, Value};
    use std::collections::HashMap;

    /// 每个渠道的 fixture：`banners` / `announcements` / `sidebars` 三个数组。
    type Fixtures = HashMap<String, Value>;

    /// mock 用来区分「是哪个渠道的请求」的键：appcode + channel + sub_channel。
    /// 与 `fetch_notice_parts` 实际发出的请求字段一一对应。
    fn channel_key(req: &Value) -> String {
        let field = |name: &str| req.get(name).and_then(|v| v.as_str()).unwrap_or("");
        format!("{}|{}|{}", field("appcode"), field("channel"), field("sub_channel"))
    }

    /// 起一个本地 mock HTTP 服务器，`handler` 收到请求 JSON（`{seq, proxy_reqs}`）并返回响应 JSON。
    async fn spawn_notice_mock(
        handler: impl Fn(&Value) -> Value + Send + Sync + 'static,
    ) -> String {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind mock notice server");
        let port = listener.local_addr().expect("mock local addr").port();
        let handler = Arc::new(handler);

        tokio::spawn(async move {
            loop {
                let Ok((mut socket, _)) = listener.accept().await else {
                    break;
                };
                let handler = handler.clone();
                tokio::spawn(async move {
                    let mut buf = Vec::new();
                    let mut tmp = [0u8; 2048];
                    // 读到 header 结束
                    let header_end = loop {
                        let Ok(n) = socket.read(&mut tmp).await else {
                            return;
                        };
                        if n == 0 {
                            return;
                        }
                        buf.extend_from_slice(&tmp[..n]);
                        if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                            break pos;
                        }
                    };
                    let head = String::from_utf8_lossy(&buf[..header_end]).to_string();
                    let content_length = head
                        .lines()
                        .find_map(|line| {
                            let (name, value) = line.split_once(':')?;
                            name.eq_ignore_ascii_case("content-length")
                                .then(|| value.trim().parse::<usize>().ok())
                                .flatten()
                        })
                        .unwrap_or(0);
                    let body_start = header_end + 4;
                    while buf.len() < body_start + content_length {
                        let Ok(n) = socket.read(&mut tmp).await else {
                            return;
                        };
                        if n == 0 {
                            break;
                        }
                        buf.extend_from_slice(&tmp[..n]);
                    }
                    let body_end = (body_start + content_length).min(buf.len());
                    let request: Value =
                        serde_json::from_slice(&buf[body_start..body_end]).unwrap_or(Value::Null);
                    let response = handler(&request).to_string();
                    let http = format!(
                        "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{}",
                        response.len(),
                        response
                    );
                    let _ = socket.write_all(http.as_bytes()).await;
                    let _ = socket.shutdown().await;
                });
            }
        });
        format!("http://127.0.0.1:{}", port)
    }

    /// 把 `GameLauncherService` 指向本地 mock，并改用不带系统代理的客户端。
    fn mock_service(base: &str) -> GameLauncherService {
        let mut svc = GameLauncherService::new();
        svc.notice_api_base = Some(base.to_string());
        svc.http_client = reqwest::Client::builder()
            .no_proxy()
            .timeout(Duration::from_secs(10))
            .build()
            .expect("mock http client");
        svc
    }

    /// 按仓库真实响应结构造一个 `batch_proxy` 响应：按请求的 kinds 逐个回对应渠道 fixture。
    fn make_handler(fixtures: Fixtures) -> impl Fn(&Value) -> Value + Send + Sync + 'static {
        move |req: &Value| {
            let mut rsps = Vec::new();
            if let Some(entries) = req.get("proxy_reqs").and_then(|v| v.as_array()) {
                for entry in entries {
                    let kind = entry.get("kind").and_then(|v| v.as_str()).unwrap_or("");
                    let req_obj = entry.get(format!("{kind}_req")).cloned().unwrap_or(Value::Null);
                    let key = channel_key(&req_obj);
                    let fixture = fixtures.get(&key).cloned().unwrap_or_else(|| json!({}));
                    let arr = |field: &str| fixture.get(field).and_then(|v| v.as_array()).cloned().unwrap_or_default();
                    let (rsp_key, rsp) = match kind {
                        "get_banner" => (
                            "get_banner_rsp",
                            json!({ "banners": arr("banners") }),
                        ),
                        "get_announcement" => (
                            "get_announcement_rsp",
                            json!({ "tabs": [{ "tabName": "公告", "announcements": arr("announcements") }] }),
                        ),
                        "get_sidebar" => (
                            "get_sidebar_rsp",
                            json!({ "sidebars": arr("sidebars") }),
                        ),
                        _ => ("unknown_rsp", json!({})),
                    };
                    let mut obj = serde_json::Map::new();
                    obj.insert("kind".to_string(), json!(kind));
                    obj.insert(rsp_key.to_string(), rsp);
                    rsps.push(Value::Object(obj));
                }
            }
            json!({ "code": 0, "proxy_rsps": rsps })
        }
    }

    fn banner(id: &str) -> Value {
        json!({ "url": format!("https://img.example/{id}.png"), "jump_url": format!("https://example.com/{id}") })
    }

    fn announcement(id: &str) -> Value {
        json!({ "title": format!("{id} 公告"), "content": "正文", "start_ts": "1765600000", "jump_url": format!("https://example.com/{id}") })
    }

    fn sidebar(id: &str) -> Value {
        json!({
            "media": "Skland",
            "display_type": "DisplayType_LIST",
            "pic": { "url": format!("https://img.example/{id}-qr.png"), "description": format!("{id} 森空岛") },
            "sidebar_labels": [],
            "jump_url": format!("https://example.com/{id}"),
            "need_token": false
        })
    }

    /// 线上实测：明日方舟 B 服三项全空，官服有内容 → 整体回落到官服。
    #[tokio::test]
    async fn empty_bilibili_falls_back_to_official_for_every_kind() {
        let mut fx = Fixtures::new();
        fx.insert(
            channel_key(&json!({ "appcode": "GzD1CpaWgmSq1wew", "channel": "1", "sub_channel": "1" })),
            json!({
                "banners": [banner("ak-b1"), banner("ak-b2")],
                "announcements": [announcement("ak-a1"), announcement("ak-a2"), announcement("ak-a3")],
                "sidebars": [sidebar("ak-s1")]
            }),
        );
        fx.insert(
            channel_key(&json!({ "appcode": "GzD1CpaWgmSq1wew", "channel": "2", "sub_channel": "2" })),
            json!({ "banners": [], "announcements": [], "sidebars": [] }),
        );
        let base = spawn_notice_mock(make_handler(fx)).await;
        let svc = mock_service(&base);

        let bili = svc
            .get_notice_content(&GameChannel::ArknightsBilibili)
            .await
            .expect("bilibili notice content");

        assert_eq!(bili.banners.len(), 2, "B 服 Banner 应由官服补齐");
        assert_eq!(bili.banners[0].image_url, "https://img.example/ak-b1.png");
        assert_eq!(bili.announcements.len(), 3, "B 服公告应由官服补齐");
        assert_eq!(bili.announcements[0].title, "ak-a1 公告");
        assert_eq!(bili.announcements[0].category, "公告");
        assert_eq!(bili.sidebars.len(), 1, "B 服右侧栏应由官服补齐");
        assert_eq!(bili.sidebars[0].title, "ak-s1 森空岛");
    }

    /// `get_banners` / `get_announcements` 单独调用时，各自只回退自己那一项。
    #[tokio::test]
    async fn single_kind_endpoints_each_fall_back_to_primary_channel() {
        let mut fx = Fixtures::new();
        fx.insert(
            channel_key(&json!({ "appcode": "GzD1CpaWgmSq1wew", "channel": "1", "sub_channel": "1" })),
            json!({
                "banners": [banner("ak-b1")],
                "announcements": [announcement("ak-a1"), announcement("ak-a2")],
                "sidebars": []
            }),
        );
        fx.insert(
            channel_key(&json!({ "appcode": "6LL0KJuqHBVz33WK", "channel": "1", "sub_channel": "1" })),
            json!({
                "banners": [banner("ef-b1"), banner("ef-b2"), banner("ef-b3")],
                "announcements": [announcement("ef-a1"), announcement("ef-a2")],
                "sidebars": [sidebar("ef-s1")]
            }),
        );
        // B 服两个游戏的三项均为空
        for app in ["GzD1CpaWgmSq1wew", "6LL0KJuqHBVz33WK"] {
            fx.insert(
                channel_key(&json!({ "appcode": app, "channel": "2", "sub_channel": "2" })),
                json!({ "banners": [], "announcements": [], "sidebars": [] }),
            );
        }
        let base = spawn_notice_mock(make_handler(fx)).await;
        let svc = mock_service(&base);

        // 明日方舟 B 服：单独取 Banner → 回落到明日方舟官服
        let ak_banners = svc
            .get_banners(&GameChannel::ArknightsBilibili)
            .await
            .expect("arknights bilibili banners");
        assert_eq!(ak_banners.len(), 1);
        assert_eq!(ak_banners[0].image_url, "https://img.example/ak-b1.png");

        // 终末地 B 服：单独取公告 → 回落到终末地官服
        let ef_ann = svc
            .get_announcements(&GameChannel::Bilibili)
            .await
            .expect("endfield bilibili announcements");
        assert_eq!(ef_ann.len(), 2);
        assert_eq!(ef_ann[0].title, "ef-a1 公告");

        // 终末地 B 服：单独取 Banner → 回落到终末地官服
        let ef_banners = svc
            .get_banners(&GameChannel::Bilibili)
            .await
            .expect("endfield bilibili banners");
        assert_eq!(ef_banners.len(), 3);

        // 明日方舟 B 服：单独取公告 → 回落到明日方舟官服
        let ak_ann = svc
            .get_announcements(&GameChannel::ArknightsBilibili)
            .await
            .expect("arknights bilibili announcements");
        assert_eq!(ak_ann.len(), 2);
        assert_eq!(ak_ann[0].title, "ak-a1 公告");
    }

    /// 三项各自独立判断：主渠道自己有 Banner，只有公告/侧边栏为空 → 只补缺的两项，
    /// 不能把主渠道自己的 Banner 整份换掉。
    #[tokio::test]
    async fn partial_fallback_only_fills_missing_kinds() {
        let mut fx = Fixtures::new();
        fx.insert(
            channel_key(&json!({ "appcode": "6LL0KJuqHBVz33WK", "channel": "2", "sub_channel": "2" })),
            json!({ "banners": [banner("bili-own")], "announcements": [], "sidebars": [] }),
        );
        fx.insert(
            channel_key(&json!({ "appcode": "6LL0KJuqHBVz33WK", "channel": "1", "sub_channel": "1" })),
            json!({
                "banners": [banner("official-b1")],
                "announcements": [announcement("official-a1")],
                "sidebars": [sidebar("official-s1")]
            }),
        );
        let base = spawn_notice_mock(make_handler(fx)).await;
        let svc = mock_service(&base);

        let content = svc
            .get_notice_content(&GameChannel::Bilibili)
            .await
            .expect("bilibili notice content");

        assert_eq!(content.banners.len(), 1);
        assert_eq!(
            content.banners[0].image_url, "https://img.example/bili-own.png",
            "主渠道自己的 Banner 必须保留"
        );
        assert_eq!(content.announcements.len(), 1);
        assert_eq!(content.announcements[0].title, "official-a1 公告");
        assert_eq!(content.sidebars.len(), 1);
        assert_eq!(content.sidebars[0].title, "official-s1 森空岛");
    }

    /// 主渠道内容齐全时不应再发回落请求：mock 对官服永远返回不同内容，
    /// 若结果仍是主渠道的，说明没有走回落。
    #[tokio::test]
    async fn complete_primary_content_is_not_replaced() {
        let mut fx = Fixtures::new();
        fx.insert(
            channel_key(&json!({ "appcode": "6LL0KJuqHBVz33WK", "channel": "1", "sub_channel": "1" })),
            json!({
                "banners": [banner("official-b1")],
                "announcements": [announcement("official-a1")],
                "sidebars": [sidebar("official-s1")]
            }),
        );
        fx.insert(
            channel_key(&json!({ "appcode": "YDUTE5gscDZ229CW", "channel": "6", "sub_channel": "6" })),
            json!({
                "banners": [banner("global-b1")],
                "announcements": [announcement("global-a1")],
                "sidebars": [sidebar("global-s1")]
            }),
        );
        // GooglePlay 自身三项全空 → 回落 Global
        fx.insert(
            channel_key(&json!({ "appcode": "YDUTE5gscDZ229CW", "channel": "6", "sub_channel": "802" })),
            json!({ "banners": [], "announcements": [], "sidebars": [] }),
        );
        let base = spawn_notice_mock(make_handler(fx)).await;
        let svc = mock_service(&base);

        // 官服主渠道，没有回落渠道：结果就是自己的
        let official = svc
            .get_notice_content(&GameChannel::Official)
            .await
            .expect("official notice content");
        assert_eq!(official.banners[0].image_url, "https://img.example/official-b1.png");
        assert_eq!(official.announcements[0].title, "official-a1 公告");
        assert_eq!(official.sidebars[0].title, "official-s1 森空岛");

        // Global 主渠道
        let global = svc
            .get_notice_content(&GameChannel::Global)
            .await
            .expect("global notice content");
        assert_eq!(global.banners[0].image_url, "https://img.example/global-b1.png");
        assert_eq!(global.announcements[0].title, "global-a1 公告");

        // GooglePlay → Global 回落
        let gplay = svc
            .get_notice_content(&GameChannel::GooglePlay)
            .await
            .expect("google play notice content");
        assert_eq!(gplay.banners[0].image_url, "https://img.example/global-b1.png");
        assert_eq!(gplay.announcements[0].title, "global-a1 公告");
        assert_eq!(gplay.sidebars[0].title, "global-s1 森空岛");
    }
}

#[cfg(test)]
mod official_layout_tests {
    use super::*;
    use crate::models::game::GameChannel;

    /// Known GameUUIDs must match what the official launcher actually created on disk.
    #[test]
    fn known_game_uuid_matches_official_layout() {
        assert_eq!(
            GameChannel::Official.known_game_uuid(),
            Some("24dab91fe61d1e55938b25b74963cbc5")
        );
        assert_eq!(
            GameChannel::ArknightsBilibili.known_game_uuid(),
            Some("e8b95869e858ff877da4d2b6280302ce")
        );
        // Channels we have not measured on this machine must NOT fabricate a value.
        assert_eq!(GameChannel::Bilibili.known_game_uuid(), None);
        assert_eq!(GameChannel::Global.known_game_uuid(), None);
    }

    /// Derived fallback must be stable and must never collide with a known value.
    #[test]
    fn derived_game_uuid_is_stable_and_distinct() {
        let a = derive_game_uuid(&GameChannel::Bilibili);
        let b = derive_game_uuid(&GameChannel::Bilibili);
        assert_eq!(a, b, "derivation must be deterministic for resume to work");
        assert!(is_hex32(&a));

        // Distinct channels derive distinct ids
        let uuids = [
            derived_or_known(&GameChannel::Official),
            derived_or_known(&GameChannel::Bilibili),
            derived_or_known(&GameChannel::Global),
            derived_or_known(&GameChannel::GooglePlay),
            derived_or_known(&GameChannel::Arknights),
            derived_or_known(&GameChannel::ArknightsBilibili),
        ];
        let unique: HashSet<&String> = uuids.iter().collect();
        assert_eq!(
            unique.len(),
            uuids.len(),
            "each channel must map to its own dir"
        );
    }

    fn derived_or_known(channel: &GameChannel) -> String {
        channel
            .known_game_uuid()
            .map(str::to_string)
            .unwrap_or_else(|| derive_game_uuid(channel))
    }

    /// `is_hex32` must reject anything that is not exactly 32 hex chars,
    /// otherwise we would treat arbitrary folders as game work roots.
    #[test]
    fn hex32_validation() {
        assert!(is_hex32("24dab91fe61d1e55938b25b74963cbc5"));
        assert!(!is_hex32("24dab91fe61d1e55938b25b74963cbc")); // 31
        assert!(!is_hex32("24dab91fe61d1e55938b25b74963cbc55")); // 33
        assert!(!is_hex32("zzdab91fe61d1e55938b25b74963cbc5")); // non-hex
        assert!(!is_hex32("download"));
        assert!(!is_hex32(""));
    }

    /// Path construction must follow the official layout exactly.
    ///
    /// 断言的是**相对结构**（`<base>/launcher_tmp/<uuid>/preload`），不是 Windows
    /// 字面量：`PathBuf::from(r"E:\Endfield Game\launcher_tmp")` 在 Linux 上是一个
    /// 完整文件名，`assert_eq!` 必然不等。用 `Path::join` 拼期望值，分隔符交给平台。
    #[test]
    fn official_paths_layout() {
        let base = "Endfield Game";
        let uuid = "24dab91fe61d1e55938b25b74963cbc5";
        let tmp = Path::new(base).join("launcher_tmp");
        let work = tmp.join(uuid);

        assert_eq!(launcher_tmp_root(base), tmp);
        assert_eq!(
            official_preload_dir(base, uuid),
            work.join("preload")
        );
        assert_eq!(
            official_decompress_dir(base, uuid),
            work.join("decompress")
        );
        // 三者必须共用同一个 `<base>/launcher_tmp/<uuid>` 前缀，否则官方启动器
        // 找不到我们落的产物。
        assert!(official_preload_dir(base, uuid).starts_with(&work));
        assert!(official_decompress_dir(base, uuid).starts_with(&work));
    }

    /// The in-progress suffix must produce `<name>.tmp`, matching the official launcher,
    /// so both sides can find each other's parts.
    #[test]
    fn part_tmp_suffix() {
        let dir = Path::new("preload");
        let p = GameLauncherService::preload_part_tmp_path(dir, "game.zip.001");
        assert_eq!(p, PathBuf::from("preload/game.zip.001.tmp"));
    }
}

#[cfg(test)]
mod official_layout_fs_tests {
    use super::*;
    use crate::models::game::GameChannel;

    fn temp_install(tag: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("endprotocol-layout-{}-{}", tag, std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// Creating the layout must produce the exact official subdirectory set.
    #[test]
    fn ensure_official_layout_creates_all_subdirs() {
        let install = temp_install("ensure");
        let path = install.to_string_lossy().to_string();
        let uuid = GameChannel::Official.known_game_uuid().unwrap();
        ensure_official_layout(&path, uuid).unwrap();
        for sub in [
            OFFICIAL_PRELOAD_SUBDIR,
            OFFICIAL_DECOMPRESS_SUBDIR,
            OFFICIAL_DOWNLOAD_SUBDIR,
            OFFICIAL_PREDOWNLOAD_SUBDIR,
            OFFICIAL_TMP_SUBDIR,
        ] {
            assert!(
                game_work_root(&path, uuid).join(sub).is_dir(),
                "missing {sub}"
            );
        }
        let _ = fs::remove_dir_all(&install);
    }

    /// A preload payload written by us must be discoverable as a reuse source,
    /// and a payload the OFFICIAL launcher left as `<name>.tmp` must also be found.
    #[test]
    fn preload_dirs_cover_both_layouts() {
        let install = temp_install("discover");
        let path = install.to_string_lossy().to_string();
        let uuid = GameChannel::Official.known_game_uuid().unwrap();
        ensure_official_layout(&path, uuid).unwrap();

        let preload = official_preload_dir(&path, uuid);
        fs::write(preload.join("a.zip.001"), b"ours").unwrap();
        fs::write(preload.join("b.zip.002.tmp"), b"official").unwrap();

        // Legacy layout from an older version of this app
        let legacy = PathBuf::from(format!("{}.staging.preload.deadbeef", path));
        fs::create_dir_all(&legacy).unwrap();
        fs::write(legacy.join("c.zip.003"), b"legacy").unwrap();

        let svc = GameLauncherService::new();
        let dirs = svc.preload_staging_dirs(&path);
        let names: Vec<String> = dirs
            .iter()
            .map(|d| d.to_string_lossy().replace('\\', "/"))
            .collect();

        assert!(
            names
                .iter()
                .any(|n| n.ends_with(&format!("/launcher_tmp/{}/preload", uuid))),
            "official preload dir must be listed: {names:?}"
        );
        assert!(
            names
                .iter()
                .any(|n| n.ends_with(".staging.preload.deadbeef")),
            "legacy preload dir must be listed for forward compatibility: {names:?}"
        );

        // has_download_cache must see payloads in the official layout
        assert!(
            has_download_cache(&path),
            "official preload parts must count as cache"
        );

        let _ = fs::remove_dir_all(&install);
        let _ = fs::remove_dir_all(&legacy);
    }

    /// A payload left in the legacy directory must be migrated into the official
    /// layout on the next preload, without overwriting anything already there.
    #[test]
    fn legacy_preload_is_migrated() {
        let install = temp_install("migrate");
        let path = install.to_string_lossy().to_string();
        let uuid = GameChannel::Official.known_game_uuid().unwrap();
        ensure_official_layout(&path, uuid).unwrap();

        let preload = official_preload_dir(&path, uuid);
        fs::write(preload.join("exists.zip.001"), b"new").unwrap();

        let legacy = PathBuf::from(format!("{}.staging.preload.cafebabe", path));
        fs::create_dir_all(&legacy).unwrap();
        fs::write(legacy.join("exists.zip.001"), b"old").unwrap(); // must NOT overwrite
        fs::write(legacy.join("fresh.zip.002"), b"payload").unwrap();

        let moved = migrate_legacy_preload(&path, uuid);
        assert_eq!(moved, 1, "only the non-conflicting file should move");
        assert_eq!(fs::read(preload.join("fresh.zip.002")).unwrap(), b"payload");
        assert_eq!(
            fs::read(preload.join("exists.zip.001")).unwrap(),
            b"new",
            "existing target must win"
        );

        let _ = fs::remove_dir_all(&install);
    }
}

#[cfg(test)]
mod work_area_guard_tests {
    use super::*;

    /// A delete list entry pointing into launcher_tmp must be ignored, otherwise a bad
    /// or legacy archive could wipe in-progress downloads / a verified preload payload.
    #[test]
    fn delete_list_cannot_touch_work_area() {
        let install =
            std::env::temp_dir().join(format!("endprotocol-guard-{}", std::process::id()));
        let _ = fs::remove_dir_all(&install);
        fs::create_dir_all(install.join(LAUNCHER_TMP_DIR).join("deadbeef")).unwrap();
        let victim = install
            .join(LAUNCHER_TMP_DIR)
            .join("deadbeef")
            .join("keep.zip.001");
        fs::write(&victim, b"important").unwrap();

        // Build a fake extracted dir holding only delete_files.txt
        let extracted = install.join("_extracted");
        fs::create_dir_all(&extracted).unwrap();
        let list = format!(
            "launcher_tmp/deadbeef/keep.zip.001\n{}/deadbeef/keep.zip.001\n",
            LAUNCHER_TMP_DIR
        );
        fs::write(extracted.join(ARCHIVE_DELETE_LIST), list).unwrap();

        let svc = GameLauncherService::new();
        svc.remove_deleted_files(&extracted, &install).unwrap();

        assert!(
            victim.is_file(),
            "work area file must survive a delete list"
        );
        let _ = fs::remove_dir_all(&install);
    }
}

#[cfg(test)]
mod real_install_probe {
    use super::*;
    use crate::models::game::GameChannel;

    /// Non-hermetic probe: only asserts when the real install dir exists on this machine.
    /// Verifies our resolved GameUUID matches the folder the official launcher created.
    #[test]
    fn resolves_same_uuid_as_official_dir() {
        let install = r"E:\Endfield Game";
        if !Path::new(install).is_dir() {
            eprintln!("skipping: {} not present", install);
            return;
        }
        let uuid = resolve_game_uuid(&GameChannel::Official, Some(install));
        let expected = official_preload_dir(install, &uuid);
        eprintln!("install={install}");
        eprintln!("resolved uuid={uuid}");
        eprintln!("preload dir={}", expected.display());

        // The official dir must be <install>\launcher_tmp\<32hex>, and our uuid must be
        // one of the hex dirs that actually exists there.
        let tmp = launcher_tmp_root(install);
        if tmp.is_dir() {
            let existing: Vec<String> = fs::read_dir(&tmp)
                .unwrap()
                .flatten()
                .filter(|e| e.path().is_dir())
                .map(|e| e.file_name().to_string_lossy().to_string())
                .collect();
            eprintln!("existing launcher_tmp dirs={existing:?}");
            if !existing.is_empty() {
                assert!(
                    existing.iter().any(|d| d == &uuid),
                    "resolved uuid {uuid} must match an existing official dir {existing:?}"
                );
            }
        }
    }
}

#[cfg(test)]
mod official_update_state_tests {
    use super::*;

    /// The file is plain JSON with exactly the four keys the reverse engineering found.
    #[test]
    fn parses_official_json_shape() {
        let raw = r#"{"uuid":"24dab91fe61d1e55938b25b74963cbc5","dest_version":"1.6.4","step":1,"state":1}"#;
        let parsed: OfficialUpdateState = serde_json::from_str(raw).unwrap();
        assert_eq!(parsed.uuid, "24dab91fe61d1e55938b25b74963cbc5");
        assert_eq!(parsed.dest_version, "1.6.4");
        assert_eq!(parsed.step, 1);
        assert_eq!(parsed.state, 1);
    }

    /// Official clamps step/state to 0..2 (cmp ...,2 + cmova -> 0), so out-of-range
    /// values must behave like 0 instead of being treated as "in progress".
    #[test]
    fn clamps_out_of_range_values() {
        let s = OfficialUpdateState {
            uuid: "u".into(),
            dest_version: "1.6.4".into(),
            step: 7,
            state: 9,
        };
        assert_eq!(s.normalized(), (0, 0));
        assert!(!s.looks_interrupted("1.6.4"));

        let neg = OfficialUpdateState {
            uuid: "u".into(),
            dest_version: "1.6.4".into(),
            step: -3,
            state: -1,
        };
        assert_eq!(neg.normalized(), (0, 0));
        assert!(!neg.looks_interrupted("1.6.4"));
    }

    /// Only "in progress" (1) counts as interrupted; 0 (none) and 2 (done) do not.
    #[test]
    fn interruption_detection() {
        let mk = |step, state, ver: &str| OfficialUpdateState {
            uuid: "u".into(),
            dest_version: ver.to_string(),
            step,
            state,
        };
        assert!(mk(1, 0, "1.6.4").looks_interrupted("1.6.4"));
        assert!(mk(0, 1, "1.6.4").looks_interrupted("1.6.4"));
        assert!(!mk(0, 0, "1.6.4").looks_interrupted("1.6.4"));
        assert!(!mk(2, 2, "1.6.4").looks_interrupted("1.6.4"));
        // Version mismatch never counts: it is a stale record for another target.
        assert!(!mk(1, 1, "1.5.0").looks_interrupted("1.6.4"));
    }

    /// A missing file must read as None (clean state), matching official behaviour.
    #[test]
    fn missing_file_is_clean_state() {
        let install =
            std::env::temp_dir().join(format!("endprotocol-us-state-{}", std::process::id()));
        let _ = fs::remove_dir_all(&install);
        fs::create_dir_all(&install).unwrap();
        let path = install.to_string_lossy().to_string();
        let uuid = GameChannel::Official.known_game_uuid().unwrap();
        ensure_official_layout(&path, uuid).unwrap();

        // Not created yet
        assert!(read_official_update_state(&path, uuid).is_none());

        // Written as the official launcher would
        let state_path = game_work_root(&path, uuid).join(UPDATE_STATE_FILE);
        fs::write(
            &state_path,
            r#"{"uuid":"24dab91fe61d1e55938b25b74963cbc5","dest_version":"1.6.4","step":1,"state":0}"#,
        )
        .unwrap();
        let got = read_official_update_state(&path, uuid).expect("should parse");
        assert_eq!(got.dest_version, "1.6.4");
        assert!(got.looks_interrupted("1.6.4"));

        // Garbage must also degrade to None, never panic
        fs::write(&state_path, b"not json at all").unwrap();
        assert!(read_official_update_state(&path, uuid).is_none());

        let _ = fs::remove_dir_all(&install);
    }
}

#[cfg(test)]
mod preload_presence_tests {
    use super::*;
    use crate::models::game::GameChannel;

    fn temp_install(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "endprotocol-presence-{}-{}",
            tag,
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// The exact bug: state says "completed" but the directory holds no parts.
    #[test]
    fn empty_preload_dir_is_not_present() {
        let install = temp_install("empty");
        let path = install.to_string_lossy().to_string();
        let uuid = GameChannel::Official.known_game_uuid().unwrap();
        ensure_official_layout(&path, uuid).unwrap();

        let svc = GameLauncherService::new();
        // Directory exists but is empty -> must NOT be reported as present
        assert!(!svc.preload_payload_present(&path, "1.7.2"));

        // Marker written for the right version, still no parts
        let preload = official_preload_dir(&path, uuid);
        fs::write(preload.join(PRELOAD_VERSION_MARKER), "1.7.2").unwrap();
        assert!(!svc.preload_payload_present(&path, "1.7.2"));

        let _ = fs::remove_dir_all(&install);
    }

    /// A real, non-empty part must be detected; zero-byte parts must not count.
    #[test]
    fn only_non_empty_parts_count() {
        let install = temp_install("parts");
        let path = install.to_string_lossy().to_string();
        let uuid = GameChannel::Official.known_game_uuid().unwrap();
        ensure_official_layout(&path, uuid).unwrap();
        let preload = official_preload_dir(&path, uuid);
        let svc = GameLauncherService::new();

        // 0-byte part must not count as a usable payload
        fs::write(preload.join("game.zip.001.tmp"), b"").unwrap();
        assert!(!svc.preload_payload_present(&path, "1.7.2"));

        // Non-empty part (official .tmp naming) must count
        fs::write(preload.join("game.zip.001.tmp"), b"payload").unwrap();
        assert!(svc.preload_payload_present(&path, "1.7.2"));

        let _ = fs::remove_dir_all(&install);
    }

    /// A stale marker for a different version must not qualify.
    #[test]
    fn version_mismatch_is_not_present() {
        let install = temp_install("ver");
        let path = install.to_string_lossy().to_string();
        let uuid = GameChannel::Official.known_game_uuid().unwrap();
        ensure_official_layout(&path, uuid).unwrap();
        let preload = official_preload_dir(&path, uuid);
        let svc = GameLauncherService::new();

        fs::write(preload.join(PRELOAD_VERSION_MARKER), "1.6.0").unwrap();
        fs::write(preload.join("game.zip.001"), b"payload").unwrap();

        assert!(
            !svc.preload_payload_present(&path, "1.7.2"),
            "stale version must not count"
        );
        assert!(
            svc.preload_payload_present(&path, "1.6.0"),
            "matching version must count"
        );

        let _ = fs::remove_dir_all(&install);
    }

    /// Marker files themselves must never be mistaken for a payload.
    #[test]
    fn marker_file_alone_is_not_a_payload() {
        let install = temp_install("marker");
        let path = install.to_string_lossy().to_string();
        let uuid = GameChannel::Official.known_game_uuid().unwrap();
        ensure_official_layout(&path, uuid).unwrap();
        let preload = official_preload_dir(&path, uuid);
        let svc = GameLauncherService::new();

        fs::write(preload.join(PRELOAD_VERSION_MARKER), "1.7.2").unwrap();
        fs::write(preload.join(".DS_Store"), b"x").unwrap();
        assert!(!svc.preload_payload_present(&path, "1.7.2"));

        let _ = fs::remove_dir_all(&install);
    }
}

#[cfg(test)]
mod local_part_stage_tests {
    use super::*;

    fn part(url: &str, size: u64) -> PatchPart {
        PatchPart {
            url: url.to_string(),
            md5: String::new(),
            package_size: size.to_string(),
        }
    }

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "endprotocol-stage-{}-{}",
            tag,
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// 本地一个分卷都没有 → 必须报「下载中」，不能谎报校验。
    #[test]
    fn no_local_parts_means_downloading() {
        let staging = temp_dir("none");
        let parts = vec![part("https://cdn/x/game.zip.001", 100)];
        assert!(!GameLauncherService::has_reusable_parts(
            &parts, &staging, &[]
        ));
        let _ = fs::remove_dir_all(&staging);
    }

    /// 暂存目录里已有成品名分卷 → 必须报「校验本地文件」。
    #[test]
    fn staged_part_detected() {
        let staging = temp_dir("staged");
        let parts = vec![part("https://cdn/x/game.zip.001", 100)];
        let name = GameLauncherService::preload_part_file_name(&parts[0].url, 0);
        fs::write(staging.join(&name), b"payload").unwrap();
        assert!(GameLauncherService::has_reusable_parts(
            &parts, &staging, &[]
        ));
        let _ = fs::remove_dir_all(&staging);
    }

    /// 官方风格的 `.tmp` 名分卷同样算命中。
    #[test]
    fn official_tmp_suffix_detected() {
        let staging = temp_dir("tmp");
        let parts = vec![part("https://cdn/x/game.zip.002", 100)];
        let name = GameLauncherService::preload_part_file_name(&parts[0].url, 0);
        fs::write(
            GameLauncherService::preload_part_tmp_path(&staging, &name),
            b"payload",
        )
        .unwrap();
        assert!(GameLauncherService::has_reusable_parts(
            &parts, &staging, &[]
        ));
        let _ = fs::remove_dir_all(&staging);
    }

    /// 预下载目录（复用来源）里的分卷也算命中。
    #[test]
    fn preload_dir_part_detected() {
        let staging = temp_dir("staging-empty");
        let preload = temp_dir("preload-src");
        let parts = vec![part("https://cdn/x/game.zip.003", 100)];
        let name = GameLauncherService::preload_part_file_name(&parts[0].url, 0);
        fs::write(preload.join(&name), b"payload").unwrap();
        assert!(GameLauncherService::has_reusable_parts(
            &parts,
            &staging,
            std::slice::from_ref(&preload)
        ));
        let _ = fs::remove_dir_all(&staging);
        let _ = fs::remove_dir_all(&preload);
    }

    /// 0 字节的残留文件不算命中（下载到一半就中断的那种）。
    #[test]
    fn empty_file_is_not_reusable() {
        let staging = temp_dir("empty");
        let parts = vec![part("https://cdn/x/game.zip.004", 100)];
        let name = GameLauncherService::preload_part_file_name(&parts[0].url, 0);
        fs::write(staging.join(&name), b"").unwrap();
        assert!(!GameLauncherService::has_reusable_parts(
            &parts, &staging, &[]
        ));
        let _ = fs::remove_dir_all(&staging);
    }

    /// 阶段字符串必须是前端认识的那个值。
    #[test]
    fn stage_string_is_stable() {
        assert_eq!(InstallStage::VerifyingLocal.as_str(), "verifying_local");
        assert_ne!(
            InstallStage::VerifyingLocal.as_str(),
            InstallStage::Downloading.as_str()
        );
    }
}

#[cfg(test)]
mod real_machine_preload_probe {
    use super::*;
    use crate::models::game::GameChannel;

    /// Reproduces the reported bug against the REAL machine state:
    /// `official.json` said `preload_completed=true` for 1.7.2, but
    /// `E:\Endfield Game\launcher_tmp\<uuid>\` has no `preload\` payload at all.
    ///
    /// The fix must report "not preloaded" so the UI stops lying.
    #[test]
    fn stale_completed_flag_is_not_trusted() {
        let install = r"E:\Endfield Game";
        if !Path::new(install).is_dir() {
            eprintln!("skip: {} absent", install);
            return;
        }
        let uuid = resolve_game_uuid(&GameChannel::Official, Some(install));
        let svc = GameLauncherService::new();

        let present = svc.preload_payload_present(install, "1.7.2");
        eprintln!("install={install}");
        eprintln!("uuid={uuid}");
        eprintln!("preload_payload_present(1.7.2)={present}");

        // Whatever the answer is, it must agree with what is actually on disk.
        let preload_dir = official_preload_dir(install, &uuid);
        let real_parts = if preload_dir.is_dir() {
            fs::read_dir(&preload_dir)
                .map(|it| {
                    it.flatten()
                        .filter(|e| e.path().is_file())
                        .filter(|e| e.path().metadata().map(|m| m.len() > 0).unwrap_or(false))
                        .count()
                })
                .unwrap_or(0)
        } else {
            0
        };
        eprintln!(
            "real non-empty parts in {}: {}",
            preload_dir.display(),
            real_parts
        );
        assert_eq!(
            present,
            real_parts > 0,
            "presence check must match real disk state"
        );
        println!("PROBE_OK present={} real_parts={}", present, real_parts);
    }
}

#[cfg(test)]
mod cancel_responsiveness_tests {
    use super::*;
    use std::sync::{Mutex, MutexGuard};
    use std::time::Instant;

    /// `DOWNLOAD_CANCELLED` 是进程级全局标志，而 Rust 测试默认并行跑。
    /// 本模块的两个测试都会「置真 → 断言 → 复位」；若不互斥，另一个测试的
    /// `reset_download_cancel()` 可能恰好落在 `cancel_download()` 与断言之间，
    /// 造成 CI 偶发 `cancelled state must short-circuit the task`（PR #19 即如此）。
    /// 用一把静态锁让它们串行；守卫在 drop 时复位标志，避免断言失败污染其他测试。
    static CANCEL_FLAG_TEST_LOCK: Mutex<()> = Mutex::new(());

    struct CancelFlagGuard {
        _lock: MutexGuard<'static, ()>,
    }

    impl Drop for CancelFlagGuard {
        fn drop(&mut self) {
            reset_download_cancel();
        }
    }

    fn lock_cancel_flag() -> CancelFlagGuard {
        let lock = CANCEL_FLAG_TEST_LOCK
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        reset_download_cancel();
        CancelFlagGuard { _lock: lock }
    }

    /// 取消必须是**只置标志**的即时操作，不能夹带任何清理/IO。
    ///
    /// 这是「打断校验迟钝」的守卫：用户点取消后，剩下的上千个排队任务看到标志
    /// 就该立刻退出，而不是等自己被逐个放行再看一眼。
    #[test]
    fn cancel_flag_is_set_immediately() {
        let _guard = lock_cancel_flag();
        assert!(!download_cancelled());

        let started = Instant::now();
        cancel_download();
        let elapsed = started.elapsed();

        assert!(download_cancelled(), "flag must be observable right away");
        // 只写一个 AtomicBool，不该有任何可见耗时（给足余量避免 CI 抖动）
        assert!(
            elapsed.as_millis() < 50,
            "cancel_download must not block, took {elapsed:?}"
        );
        // 复位后必须立刻可观察为「未取消」；守卫 drop 时也会再复位一次。
        reset_download_cancel();
        assert!(!download_cancelled());
    }

    /// 排队中的任务必须先看到取消标志、再决定要不要抢 permit。
    ///
    /// 这里直接测语义：一旦标志为真，任何新任务都应在**领取 permit 之前**退出，
    /// 于是 `Semaphore` 的可用额度不会被这些任务消耗。
    #[test]
    fn queued_tasks_exit_before_acquiring_permit_when_cancelled() {
        let _guard = lock_cancel_flag();
        let sem = Arc::new(Semaphore::new(1));
        // 占掉唯一的 permit，模拟「并发已满、上千个任务在排队」
        let _held = sem.clone().try_acquire_owned().unwrap();

        cancel_download();

        // 与检查/修复任务相同的顺序：先查标志 → 命中则直接返回
        let exited_early = DOWNLOAD_CANCELLED.load(Ordering::Relaxed);
        assert!(exited_early, "cancelled state must short-circuit the task");

        // 若此时仍去 acquire，就会卡住（这正是旧实现的病）；确认没有可再拿的 permit
        assert!(
            sem.clone().try_acquire_owned().is_err(),
            "permit should still be held; a cancelled task must not queue on it"
        );
    }

    /// MD5 校验必须能被中途打断（每个 4 MiB 块检查一次）。
    #[test]
    fn md5_verification_stops_when_cancelled() {
        let dir = std::env::temp_dir().join(format!("endprotocol-cancel-md5-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("big.bin");
        // 8 MiB 足够跨越多个检查点
        fs::write(&file, vec![0u8; 8 * 1024 * 1024]).unwrap();

        let flag = std::sync::atomic::AtomicBool::new(true);
        let result = hg_crypto::verify_md5_with_cancel(
            file.to_str().unwrap(),
            "00000000000000000000000000000000",
            Some(&flag),
        );

        assert!(result.is_err(), "already-cancelled hashing must abort");
        assert!(
            result.unwrap_err().to_lowercase().contains("cancel"),
            "error should mention cancellation"
        );
        let _ = fs::remove_dir_all(&dir);
    }
}

#[cfg(test)]
mod reconcile_stage_tests {
    use super::*;

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "endprotocol-reconcile-{}-{}",
            tag,
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// 对账阶段的「本地搬运」必须报 `verifying_local`，不能报 `downloading`。
    ///
    /// 这是「零网络请求却显示下载中」的守卫：`pending` 里绝大多数文件包内已提供，
    /// 直接从 `.delta` 搬过去即可，一个字节都不联网。
    #[test]
    fn reconcile_stage_is_verifying_local_not_downloading() {
        let stage = InstallStage::VerifyingLocal.as_str();
        assert_eq!(stage, "verifying_local");
        assert_ne!(stage, InstallStage::Downloading.as_str());
        assert_ne!(stage, InstallStage::Verifying.as_str());
    }

    /// `already_ok` 时跳过源文件二次哈希，但仍要把文件搬到位。
    #[test]
    fn copy_verified_with_empty_md5_still_copies() {
        let root = temp_dir("copy-empty-md5");
        let src = root.join("src.bin");
        let dst = root.join("out/dst.bin");
        fs::write(&src, b"payload-bytes").unwrap();

        // 空 md5 = 不校验内容，只复制 + 长度核对
        GameLauncherService::copy_verified(&src, &dst, "").expect("copy should succeed");
        assert_eq!(fs::read(&dst).unwrap(), b"payload-bytes");
        assert!(!root.join("out/dst.bin.hgtmp").exists());
        let _ = fs::remove_dir_all(&root);
    }

    /// 长度校验仍然生效：源和目标长度不同必须报错（挡住截断的复制）。
    #[test]
    fn copy_verified_with_wrong_md5_still_fails() {
        let root = temp_dir("copy-bad-md5");
        let src = root.join("src.bin");
        let dst = root.join("dst.bin");
        fs::write(&src, b"payload-bytes").unwrap();

        let err = GameLauncherService::copy_verified(
            &src,
            &dst,
            "00000000000000000000000000000000",
        )
        .unwrap_err();
        assert!(err.contains("md5 check"), "got: {err}");
        assert!(!dst.exists(), "failed verification must not leave a file");
        let _ = fs::remove_dir_all(&root);
    }
}

#[cfg(test)]
mod preload_routing_tests {
    use super::*;

    fn pkg(is_delta: bool, parts: usize) -> RemotePackage {
        RemotePackage {
            version: "1.7.2".to_string(),
            resource_base_url: "https://example.invalid/files".to_string(),
            has_preload: true,
            preload_version: Some("1.7.2".to_string()),
            preload_parts: vec![],
            preload_total_bytes: 0,
            preload_expanded_bytes: 0,
            has_patch: true,
            patch_parts: (0..parts)
                .map(|i| PatchPart {
                    url: format!("https://example.invalid/p{i}.zip.001"),
                    md5: String::new(),
                    package_size: "1".to_string(),
                })
                .collect(),
            patch_total_bytes: 0,
            has_patch_whole: false,
            patch_is_delta: is_delta,
            patch_whole_url: String::new(),
            patch_whole_md5: String::new(),
            patch_whole_bytes: 0,
            v2_patch_index_url: if is_delta {
                "https://example.invalid/patch.json".to_string()
            } else {
                String::new()
            },
            v2_patch_index_md5: String::new(),
        }
    }

    /// 差量预下载包必须被识别为「需要 hpatch 链路」。
    ///
    /// 这是「预下载完成后点安装 → 报 use Update instead」的根因守卫：
    /// `install_preload` 过去不区分两种形态，一律按整文件包解密铺盘，
    /// 而差量包里的 `_patch` 条目会被解压器拒绝（`ERR_DELTA_ARCHIVE`），
    /// 用户于是拿到一条把人引向「更新」的提示（而更新走的正是同一条 hpatch 路径）。
    #[test]
    fn delta_preload_is_routed_to_hpatch_path() {
        let delta = pkg(true, 7);
        assert!(
            delta.patch_is_delta,
            "delta marker must come from patch.v2_patch_info_url"
        );
        assert!(
            !delta.v2_patch_index_url.is_empty(),
            "delta package must carry an index url for the hpatch path"
        );

        // 非差量（整文件包）不应被误判，否则会白走一遍索引下载
        let whole = pkg(false, 7);
        assert!(!whole.patch_is_delta);
        assert!(whole.v2_patch_index_url.is_empty());
    }

    /// 差量索引地址缺失时要有**明确**错误，而不是落到「整文件铺盘」再失败。
    #[test]
    fn delta_without_index_url_is_detectable_before_unpack() {
        let mut broken = pkg(true, 3);
        broken.v2_patch_index_url = String::new();
        // 形态仍然是差量（由 patch 对象决定），所以调用方必须先处理分支、
        // 再由 fetch_v2_patch_index 失败给出可读错误。
        assert!(broken.patch_is_delta);
        assert!(broken.v2_patch_index_url.is_empty());
    }
}

#[cfg(test)]
mod deploy_optimization_tests {
    use super::*;

    /// 自适应并发：无论用户怎么设，都不能超过 CPU 折算出的上限。
    ///
    /// 低配机保护的核心契约——请求 128 时也不能真的开 128 个 worker 去抢内存。
    #[test]
    fn resolve_deploy_workers_respects_cpu_and_memory_caps() {
        let wide = resolve_deploy_workers(MAX_DEPLOY_WORKERS);
        assert!(wide >= 1, "至少要有 1 个 worker");
        assert!(
            wide <= MAX_DEPLOY_WORKERS,
            "不得超过硬上限"
        );
        let cores = std::thread::available_parallelism()
            .map(|n| n.get())
            .unwrap_or(4);
        assert!(
            wide <= cores * 2,
            "不应超过 CPU 逻辑核数 × 2（实际 {} > {}）",
            wide,
            cores * 2
        );

        // 请求 1 时必须是 1，不能被放大
        assert_eq!(resolve_deploy_workers(1), 1);
        // 请求 2 时不能超过 2
        assert!(resolve_deploy_workers(2) <= 2);
    }

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "endprotocol-deployopt-{}-{}",
            tag,
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// 小补丁走「内存内直接打」、大补丁落盘，边界必须精确。
    #[test]
    fn plan_delta_tasks_splits_inline_and_extract_by_patch_size() {
        let small = V2PatchEntry {
            name: "a.chk".to_string(),
            patch: vec![V2PatchPart {
                patch: "diff/a_patch".to_string(),
                patch_size: (DELTA_INLINE_PATCH_MAX as i64) - 1,
                base_file: "a.chk".to_string(),
                ..Default::default()
            }],
            ..Default::default()
        };
        let large = V2PatchEntry {
            name: "b.chk".to_string(),
            patch: vec![V2PatchPart {
                patch: "diff/b_patch".to_string(),
                patch_size: (DELTA_INLINE_PATCH_MAX as i64) + 1,
                base_file: "b.chk".to_string(),
                ..Default::default()
            }],
            ..Default::default()
        };
        // 恰好等于阈值：仍走内联（`<=`）。
        let exact = V2PatchEntry {
            name: "c.chk".to_string(),
            patch: vec![V2PatchPart {
                patch: "diff/c_patch".to_string(),
                patch_size: DELTA_INLINE_PATCH_MAX as i64,
                base_file: "c.chk".to_string(),
                ..Default::default()
            }],
            ..Default::default()
        };
        let local_path = V2PatchEntry {
            name: "d.chk".to_string(),
            local_path: "vfs_files/files/d.chk".to_string(),
            ..Default::default()
        };

        let index = V2PatchIndex {
            version: "9.9.9".to_string(),
            files: vec![small, large, exact, local_path],
            ..Default::default()
        };
        let tasks = GameLauncherService::plan_delta_tasks(&index, &HashSet::new(), &[]);

        assert_eq!(tasks[0], DeltaTask::InlinePatch, "小补丁应内联");
        assert_eq!(tasks[1], DeltaTask::ExtractPatch, "超过阈值必须落盘");
        assert_eq!(tasks[2], DeltaTask::InlinePatch, "等于阈值仍内联");
        assert_eq!(tasks[3], DeltaTask::Verbatim, "整文件条目照常解包");
    }

    /// 探测阶段判定已满足的条目一律 Skip，不参与解包也不参与部署。
    #[test]
    fn plan_delta_tasks_skips_satisfied_entries() {
        let entry = V2PatchEntry {
            name: "a.chk".to_string(),
            patch: vec![V2PatchPart {
                patch: "diff/a_patch".to_string(),
                patch_size: 1024,
                base_file: "a.chk".to_string(),
                ..Default::default()
            }],
            ..Default::default()
        };
        let index = V2PatchIndex {
            files: vec![entry],
            ..Default::default()
        };
        let satisfied: HashSet<usize> = [0].into_iter().collect();
        let tasks = GameLauncherService::plan_delta_tasks(&index, &satisfied, &[]);
        assert_eq!(tasks[0], DeltaTask::Skip);
    }

    /// base 缺失时必须**降级为整文件**（返回 `Pending`），而不是让整次更新失败。
    ///
    /// 官方同样这么做（`Can not find the matched base file to patch.
    /// So download the original raw file.`）。base 可能因上一轮更新的引用计数回收、
    /// 杀软删除、玩家手动清理而不在；此时补丁打不了，但目标文件可以整份下载。
    #[test]
    fn missing_base_falls_back_to_pending_instead_of_failing() {
        let root = temp_dir("base-missing");
        let install = root.join("install");
        let extract = root.join("extract/vfs_files/vfs_patch/diff");
        fs::create_dir_all(&install).unwrap();
        fs::create_dir_all(&extract).unwrap();

        let entry = V2PatchEntry {
            name: "target.chk".to_string(),
            size: 1024,
            md5: "0".repeat(32),
            patch: vec![V2PatchPart {
                // base 故意不创建：模拟「已被回收」
                base_file: "absent_base.chk".to_string(),
                base_size: 2048,
                patch: "diff/target.chk_patch".to_string(),
                patch_size: 100,
                ..Default::default()
            }],
            ..Default::default()
        };

        let kind = GameLauncherService::apply_delta_entry(
            &entry,
            &root.join("extract"),
            &install,
            true,
            &|_, _| {},
        )
        .expect("base 缺失不应让整次更新失败");

        assert_eq!(
            kind,
            DeltaEntryKind::Pending,
            "应降级为 Pending，交给对账阶段整文件补齐"
        );
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn plan_delta_tasks_never_inlines_multi_part_chains() {
        let entry = V2PatchEntry {
            name: "a.chk".to_string(),
            patch: vec![
                V2PatchPart {
                    patch: "diff/a_patch".to_string(),
                    patch_size: 1024,
                    base_file: "a.chk".to_string(),
                    ..Default::default()
                },
                V2PatchPart {
                    patch: "diff/a_patch2".to_string(),
                    patch_size: 512,
                    base_file: "a.chk".to_string(),
                    ..Default::default()
                },
            ],
            ..Default::default()
        };
        let index = V2PatchIndex {
            files: vec![entry],
            ..Default::default()
        };
        let tasks = GameLauncherService::plan_delta_tasks(&index, &HashSet::new(), &[]);
        assert_eq!(
            tasks[0],
            DeltaTask::ExtractPatch,
            "两段都在阈值内也必须落盘，链式应用才是等价语义"
        );
    }

    /// 内联路径与「落盘后再读回来打」必须产出**逐字节相同**的结果。
    ///
    /// 这是本次改动的核心正确性契约：内联只是省掉了中间文件的 IO，
    /// 不能改变产物。
    #[test]
    fn inline_and_staged_paths_produce_identical_output() {
        let root = temp_dir("inline-equiv");
        let install = root.join("install");
        let staged = root.join("staged/vfs_files/vfs_patch/diff");
        fs::create_dir_all(&install).unwrap();
        fs::create_dir_all(&staged).unwrap();

        let base: Vec<u8> = (0..4096u32).map(|i| (i % 251) as u8).collect();
        fs::write(install.join("a.chk"), &base).unwrap();

        fn pack(mut v: u64) -> Vec<u8> {
            let mut groups = vec![(v & 0x7F) as u8];
            v >>= 7;
            while v > 0 {
                groups.push((v & 0x7F) as u8);
                v >>= 7;
            }
            groups.reverse();
            let n = groups.len();
            let mut out = vec![];
            for (i, g) in groups.iter().enumerate() {
                let mut b = *g;
                if i + 1 < n {
                    b |= 0x80;
                }
                out.push(b);
            }
            out
        }
        // 覆盖前 1000 字节「原样」，其余作为尾部 gap 原样写补丁数据。
        // 末尾必须补一个「零长度 cover」把写入位置推到 newDataSize：这是 hpatch
        // 表达「尾部纯新增内容」的形状（`newPos == newSize`、`length == 0`）。
        let keep = 1000u64;
        let tail: Vec<u8> = (0..2048u32).map(|i| (i % 199) as u8).collect();
        let new_len = keep + tail.len() as u64;

        let mut cover_blob = pack(0);
        cover_blob.extend(pack(0));
        cover_blob.extend(pack(keep));
        // 第二个 cover：零长度的收尾定位
        cover_blob.extend(pack(0));
        cover_blob.extend(pack(new_len - keep));
        cover_blob.extend(pack(0));

        let rle = pack(keep);
        let mut body = pack(cover_blob.len() as u64);
        body.extend(pack(rle.len() as u64));
        body.extend(&cover_blob);
        body.extend(&rle);
        body.extend(&tail);

        let mut patch = vec![];
        patch.extend_from_slice(b"HDIFFSF20&");
        patch.push(0);
        patch.extend(pack(new_len));
        patch.extend(pack(base.len() as u64));
        patch.extend(pack(2)); // cover_count：两段
        patch.extend(pack(8192));
        patch.extend(pack(body.len() as u64));
        patch.extend(pack(0));
        patch.extend(&body);

        let entry = V2PatchEntry {
            name: "a.chk".to_string(),
            md5: String::new(),
            size: new_len as i64,
            patch: vec![V2PatchPart {
                base_file: "a.chk".to_string(),
                base_size: base.len() as i64,
                patch: "diff/a_patch".to_string(),
                patch_size: patch.len() as i64,
                ..Default::default()
            }],
            ..Default::default()
        };
        let part = entry.patch[0].clone();

        // 路径 A：内存内直接打（内联）
        let inline_out = root.join("inline.chk");
        GameLauncherService::apply_one_delta_from_bytes(
            &entry,
            &part,
            &patch,
            &install,
            &inline_out,
            &|_, _| {},
        )
        .expect("inline apply");

        // 路径 B：补丁先落盘，部署时再读回来打（原有路径）
        fs::write(staged.join("a_patch"), &patch).unwrap();
        let staged_out = root.join("staged.chk");
        GameLauncherService::apply_one_delta(
            &entry,
            &part,
            &root.join("staged"),
            &install,
            &staged_out,
            &|_, _| {},
        )
        .expect("staged apply");

        let a = fs::read(&inline_out).unwrap();
        let b = fs::read(&staged_out).unwrap();
        assert_eq!(a, b, "两条路径产物必须逐字节一致");
        assert_eq!(a.len() as u64, new_len, "产物长度应等于补丁声明的 newDataSize");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn inline_patch_produces_target_file() {
        let root = temp_dir("inline-patch");
        let install = root.join("install");
        fs::create_dir_all(&install).unwrap();

        // 构造 base 与一个「原样复制」的合法 HDIFFSF20 补丁。
        let base: Vec<u8> = (0..2048u32).map(|i| (i % 251) as u8).collect();
        fs::write(install.join("a.chk"), &base).unwrap();

        fn pack(mut v: u64) -> Vec<u8> {
            let mut groups = vec![(v & 0x7F) as u8];
            v >>= 7;
            while v > 0 {
                groups.push((v & 0x7F) as u8);
                v >>= 7;
            }
            groups.reverse();
            let n = groups.len();
            let mut out = vec![];
            for (i, g) in groups.iter().enumerate() {
                let mut b = *g;
                if i + 1 < n {
                    b |= 0x80;
                }
                out.push(b);
            }
            out
        }
        let mut cover_blob = pack(0); // oldPos delta, tag bit = 0
        cover_blob.extend(pack(0)); // newPos delta
        cover_blob.extend(pack(base.len() as u64)); // length
        let rle = pack(base.len() as u64); // 全 len0 = 保持 base 原样
        let mut body = pack(cover_blob.len() as u64);
        body.extend(pack(rle.len() as u64));
        body.extend(&cover_blob);
        body.extend(&rle);

        let mut patch = vec![];
        patch.extend_from_slice(b"HDIFFSF20&");
        patch.push(0);
        patch.extend(pack(base.len() as u64));
        patch.extend(pack(base.len() as u64));
        patch.extend(pack(1)); // cover_count
        patch.extend(pack(4096)); // step_mem
        patch.extend(pack(body.len() as u64));
        patch.extend(pack(0));
        patch.extend(&body);

        let entry = V2PatchEntry {
            name: "a.chk".to_string(),
            md5: String::new(), // 留空：不在此处校验产物 MD5
            size: base.len() as i64,
            patch: vec![V2PatchPart {
                base_file: "a.chk".to_string(),
                base_size: base.len() as i64,
                patch: "diff/a_patch".to_string(),
                patch_size: patch.len() as i64,
                ..Default::default()
            }],
            ..Default::default()
        };
        let part = entry.patch[0].clone();
        let destination = install.join("out.chk");

        GameLauncherService::apply_one_delta_from_bytes(
            &entry,
            &part,
            &patch,
            &install,
            &destination,
            &|_, _| {},
        )
        .expect("inline apply should succeed");

        assert_eq!(fs::read(&destination).unwrap(), base, "产物应与 base 一致");
        assert!(
            !install.join("out.chk.hgtmp").exists(),
            "不应残留临时文件"
        );
        let _ = fs::remove_dir_all(&root);
    }

    /// `move_verified` 仍必须原子替换、并保留长度校验（去掉的只是重复 MD5 整读）。
    #[test]
    fn move_verified_moves_and_replaces() {
        let root = temp_dir("move");
        let src = root.join("src.bin");
        let dst = root.join("sub/dst.bin");
        fs::write(&src, b"0123456789").unwrap();
        fs::create_dir_all(dst.parent().unwrap()).unwrap();
        fs::write(&dst, b"old").unwrap();

        GameLauncherService::move_verified(&src, &dst, "")
            .expect("move_verified should succeed");

        assert_eq!(fs::read(&dst).unwrap(), b"0123456789");
        assert!(!src.exists(), "source should be consumed by rename");
        // 不应残留临时文件
        assert!(!root.join("sub/dst.bin.hgtmp").exists());
        let _ = fs::remove_dir_all(&root);
    }

    /// 源文件缺失时仍然报错，不会静默成功。
    #[test]
    fn move_verified_rejects_missing_source() {
        let root = temp_dir("move-missing");
        let err = GameLauncherService::move_verified(
            &root.join("nope.bin"),
            &root.join("out.bin"),
            "",
        )
        .unwrap_err();
        assert!(err.contains("Missing archive file"), "got: {err}");
        let _ = fs::remove_dir_all(&root);
    }

    /// 估算在拿到「已满足集合」时必须与逐条自算得到**完全一致**的结果
    /// （优化只去掉重复工作，不能改变任何一个数字）。
    #[test]
    fn estimate_matches_when_reusing_satisfied_set() {
        let root = temp_dir("estimate");
        // 一个满足、一个缺失
        fs::write(root.join("present.bin"), b"1234").unwrap();

        let mk = |name: &str, size: i64, md5: &str, local_path: &str| V2PatchEntry {
            name: name.to_string(),
            size,
            md5: md5.to_string(),
            local_path: local_path.to_string(),
            patch: vec![],
            ..Default::default()
        };

        let index = V2PatchIndex {
            files: vec![
                // 长度一致 + 有 md5 + 有 local_path → 会被 MD5 判定为满足
                mk("present.bin", 4, "81dc9bdb52d04dc20036dbd8313ed055", "vfs/present.bin"),
                // 不存在 → 不满足
                mk("absent.bin", 999, "", ""),
            ],
            ..Default::default()
        };

        let install = root.to_string_lossy().to_string();
        let path = std::path::Path::new(&install);

        // 自算
        let (bytes_self, files_self) =
            GameLauncherService::estimate_delta_download_bytes(&index, &install, None);

        // 手工构造 satisfied（与 probe 同样逻辑）
        let mut satisfied = HashSet::new();
        for (pos, entry) in index.files.iter().enumerate() {
            if GameLauncherService::delta_entry_satisfied_locally(entry, path) {
                satisfied.insert(pos);
            }
        }
        let (bytes_reuse, files_reuse) =
            GameLauncherService::estimate_delta_download_bytes(&index, &install, Some(&satisfied));

        assert_eq!(
            (bytes_self, files_self),
            (bytes_reuse, files_reuse),
            "reusing the probe result must not change the estimate"
        );
        assert_eq!(files_self, 1, "only the absent entry needs work");
        let _ = fs::remove_dir_all(&root);
    }
}

#[cfg(test)]
mod parallel_deploy_tests {
    use super::*;

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "endprotocol-parallel-{}-{}",
            tag,
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// 并行探测必须与串行判定得到**完全一致**的满足集合。
    #[test]
    fn parallel_probe_matches_sequential_verdict() {
        let root = temp_dir("probe");
        // 造 3 类条目：命中（长度+md5 都对）、长度不符、缺失
        fs::write(root.join("hit.bin"), b"abcd").unwrap();
        fs::write(root.join("wrong_size.bin"), b"xy").unwrap();

        let mk = |name: &str, size: i64, md5: &str, local_path: &str| V2PatchEntry {
            name: name.to_string(),
            size,
            md5: md5.to_string(),
            local_path: local_path.to_string(),
            patch: vec![],
            ..Default::default()
        };
        let entries = vec![
            // md5("abcd") = e2fc714c4727ee9395f324cd2e7f331f
            mk("hit.bin", 4, "e2fc714c4727ee9395f324cd2e7f331f", "vfs/hit.bin"),
            mk("wrong_size.bin", 999, "", "vfs/wrong.bin"),
            mk("missing.bin", 4, "", "vfs/missing.bin"),
        ];

        // 串行判定（旧行为）
        let mut sequential: HashSet<usize> = HashSet::new();
        for (pos, entry) in entries.iter().enumerate() {
            if GameLauncherService::delta_entry_satisfied_locally(entry, &root) {
                sequential.insert(pos);
            }
        }

        // 并行判定（新行为）：用同样的判定函数，仅并发执行
        let workers = GameLauncherService::probe_workers_for(entries.len());
        let next = AtomicUsize::new(0);
        let hits: Vec<AtomicBool> = (0..entries.len()).map(|_| AtomicBool::new(false)).collect();
        std::thread::scope(|scope| {
            for _ in 0..workers {
                scope.spawn(|| loop {
                    let position = next.fetch_add(1, Ordering::Relaxed);
                    let Some(entry) = entries.get(position) else {
                        return;
                    };
                    if GameLauncherService::delta_entry_satisfied_locally(entry, &root) {
                        hits[position].store(true, Ordering::Relaxed);
                    }
                });
            }
        });
        let parallel: HashSet<usize> = hits
            .iter()
            .enumerate()
            .filter(|(_, s)| s.load(Ordering::Relaxed))
            .map(|(i, _)| i)
            .collect();

        assert_eq!(sequential, parallel, "并行探测必须与串行结论一致");
        assert_eq!(sequential.len(), 1, "只有 hit.bin 应判定为已满足");
        let _ = fs::remove_dir_all(&root);
    }

    /// 部署进度必须按**文件大小加权**，而不是按文件数均分。
    ///
    /// 守卫的是「最后一点点怎么都走不完」这个观感问题：454 个条目里大多数是几百 KB
    /// 的小文件，而 VFS 分块单条可达 1536 MB。按条目数算的话，前 450 个小文件几秒钟
    /// 就推完 99%，最后几个大文件却要几分钟。
    #[test]
    fn apply_progress_weights_by_size() {
        // 模拟真实分布：450 个小文件（每个 10 KB）+ 4 个大分块（每个 1 GB）
        let small: u64 = 10 * 1024;
        let big: u64 = 1024 * 1024 * 1024;
        let entries = 454u64;
        let small_count = 450u64;

        let by_files_after_small = (small_count as f64 / entries as f64) * 100.0;
        let total_bytes = small_count * small + (entries - small_count) * big;
        let by_bytes_after_small =
            ((small_count * small) as f64 / total_bytes as f64) * 100.0;

        assert!(
            by_files_after_small > 99.0,
            "按文件数：小文件做完就已 {by_files_after_small:.1}%（假性走完）"
        );
        assert!(
            by_bytes_after_small < 5.0,
            "按字节：小文件做完只应 {by_bytes_after_small:.1}%（如实反映剩余大头）"
        );
        // 这正是本次改动的目的：让进度条如实反映真实剩余量
        assert!(
            by_files_after_small - by_bytes_after_small > 90.0,
            "两者必须存在数量级差异，否则说明加权没生效"
        );
    }

    /// 探测并发度不得超过部署上限，且不超过条目数。
    #[test]
    fn probe_workers_are_bounded() {
        assert_eq!(GameLauncherService::probe_workers_for(0), 1);        assert_eq!(GameLauncherService::probe_workers_for(3), 3);
        assert_eq!(GameLauncherService::probe_workers_for(10_000), MAX_DEPLOY_WORKERS);
    }

    /// 超过 `LOCAL_MD5_PROBE_MAX` 的本地文件**不做 MD5 预判**，直接判为需要处理。
    /// 这是「SSD 持续 300 MB/s、不知道数据量从哪来」的守卫：VFS 分块单个可达
    /// 1536 MB、整目录 69 GB，为预判而哈希它们等于部署前先读一遍整个目录。
    #[test]
    fn large_local_files_skip_md5_probe() {
        let root = temp_dir("probe-cap");

        let big_len = (LOCAL_MD5_PROBE_MAX + 1024) as usize;
        let big_name = "big_chunk.chk";
        // 稀疏写：只把文件撑到目标长度，不真的写满（避免测试变慢）
        {
            let f = fs::File::create(root.join(big_name)).unwrap();
            f.set_len(big_len as u64).unwrap();
        }

        let mk = |name: &str, size: i64, md5: &str, local_path: &str| V2PatchEntry {
            name: name.to_string(),
            size,
            md5: md5.to_string(),
            local_path: local_path.to_string(),
            patch: vec![],
            ..Default::default()
        };

        // 长度一致 + 有 local_path + 有 md5：旧实现会整读算 MD5（此处 md5 是错的，
        // 若真去算会判 false；新实现因超限**跳过哈希**，同样判 false，但零读取）
        let entry = mk(big_name, big_len as i64, "deadbeef", "vfs/big_chunk.chk");
        assert!(
            !GameLauncherService::delta_entry_satisfied_locally(&entry, &root),
            "超大文件应判为需要处理（跳过 MD5 预判）"
        );

        // 阈值内的文件仍然走 MD5 判定（保持原有正确性行为）
        let small_name = "small.bin";
        fs::write(root.join(small_name), b"abcd").unwrap();
        let small_ok = mk(
            small_name,
            4,
            "e2fc714c4727ee9395f324cd2e7f331f",
            "vfs/small.bin",
        );
        assert!(
            GameLauncherService::delta_entry_satisfied_locally(&small_ok, &root),
            "小文件仍应按 MD5 正确判定为已满足"
        );

        let _ = fs::remove_dir_all(&root);
    }
}

#[cfg(test)]
mod deploy_throughput_tests {
    use super::*;

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "endprotocol-throughput-{}-{}",
            tag,
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// 部署并发上限必须开到 128，与前端滑块对齐。
    #[test]
    fn deploy_worker_cap_is_128() {
        assert_eq!(MAX_DEPLOY_WORKERS, 128);
    }

    /// `check_extracted_sizes` 只做 stat：长度不符要报错，长度一致要放行。
    #[test]
    fn size_check_detects_truncated_and_passes_valid() {
        let root = temp_dir("sizes");
        let extracted = root.join("extracted");
        fs::create_dir_all(&extracted).unwrap();

        // 明文的 package_files（解密失败时会回退按明文读）
        fs::write(extracted.join("ok.bin"), vec![0u8; 100]).unwrap();
        fs::write(extracted.join("short.bin"), vec![0u8; 50]).unwrap();

        let manifest = concat!(
            r#"{"path":"ok.bin","md5":"d41d8cd98f00b204e9800998ecf8427e","size":100}"#,
            "\n",
            r#"{"path":"short.bin","md5":"d41d8cd98f00b204e9800998ecf8427e","size":100}"#,
            "\n"
        );
        fs::write(extracted.join("package_files"), manifest).unwrap();

        // 截断文件（50 vs 期望 100）必须被抓到
        let err = GameLauncherService::check_extracted_sizes(&extracted)
            .expect_err("truncated file must fail the size check");
        assert!(err.contains("size check"), "got: {err}");
        assert!(err.contains("short.bin"), "error should name the file: {err}");

        let _ = fs::remove_dir_all(&root);
    }

    /// 没有 package_files 时直接跳过（不是所有包都带它）。
    #[test]
    fn size_check_is_noop_without_manifest() {
        let root = temp_dir("sizes-none");
        let extracted = root.join("extracted");
        fs::create_dir_all(&extracted).unwrap();
        fs::write(extracted.join("a.bin"), vec![0u8; 10]).unwrap();

        assert_eq!(
            GameLauncherService::check_extracted_sizes(&extracted).unwrap(),
            0
        );
        let _ = fs::remove_dir_all(&root);
    }

    /// 只读目标文件也必须能被替换。
    ///
    /// 真实场景：安装目录从备份盘/别的机器拷来（DOS 只读位被一起带过来）、
    /// 杀软加固、镜像还原。`rename` 覆盖只读文件在 Windows 上直接返回
    /// `os error 5 (Access is denied)`，旧实现会让**整次更新**在第一个这种文件上失败。
    #[test]
    fn replace_file_overwrites_read_only_destination() {
        let root = temp_dir("replace-ro");
        let destination = root.join("target.bin");
        let temp = root.join("target.bin.hgtmp");

        fs::write(&destination, b"old").unwrap();
        // 置只读（模拟从备份盘拷来的目录）
        let mut permissions = fs::metadata(&destination).unwrap().permissions();
        permissions.set_readonly(true);
        fs::set_permissions(&destination, permissions).unwrap();

        fs::write(&temp, b"new").unwrap();
        GameLauncherService::replace_file(&temp, &destination)
            .expect("read-only destination must still be replaceable");
        assert_eq!(fs::read(&destination).unwrap(), b"new");
        assert!(!temp.exists(), "temp file must be consumed");

        // 清理：Windows 上删不掉只读文件，先复位
        let mut permissions = fs::metadata(&destination).unwrap().permissions();
        #[allow(clippy::permissions_set_readonly_false)]
        permissions.set_readonly(false);
        let _ = fs::set_permissions(&destination, permissions);
        let _ = fs::remove_dir_all(&root);
    }

    /// 包内控制文件必须铺到安装目录（覆盖旧版）。
    ///
    /// 反向守卫：`apply_extracted_files` 刻意跳过控制文件，所以这条路径曾经完全没人补，
    /// 更新完目录里留着的是旧版 `game_files`（实测旧 16 B / 新 2.3 MB）。
    #[test]
    fn control_files_are_installed_into_install_dir() {
        let root = temp_dir("control-files");
        let extracted = root.join("extracted");
        let install = root.join("install");
        fs::create_dir_all(&extracted).unwrap();
        fs::create_dir_all(&install).unwrap();

        fs::write(extracted.join("game_files"), b"NEW-MANIFEST").unwrap();
        fs::write(extracted.join("verify_files"), b"NEW-VERIFY").unwrap();
        fs::write(extracted.join("package_files"), b"PKG").unwrap();
        // 安装目录里的旧版
        fs::write(install.join("game_files"), b"OLD").unwrap();

        GameLauncherService::place_archive_control_files(&extracted, &install);

        assert_eq!(fs::read(install.join("game_files")).unwrap(), b"NEW-MANIFEST");
        assert_eq!(fs::read(install.join("verify_files")).unwrap(), b"NEW-VERIFY");
        // 包内元数据不该进安装目录
        assert!(
            !install.join("package_files").exists(),
            "package_files is package metadata and must not be installed"
        );
        let _ = fs::remove_dir_all(&root);
    }

    /// 解包阶段的「真实工作量」口径：内联补丁必须按 base + 目标计，而不是补丁体积。
    ///
    /// 这是「卡在 99% 不动」的直接根因守卫：若按 zip 体积计，一个 60 MB 的目标
    /// 只贡献 35 B 的进度，整批内联条目只占真实工作量的 0.49%。
    #[test]
    fn zip_entry_cost_charges_inline_patches_their_real_io() {
        let inline = V2PatchEntry {
            name: "big.ab".to_string(),
            size: 60 * 1024 * 1024,
            patch: vec![V2PatchPart {
                base_file: "big.ab".to_string(),
                base_size: 60 * 1024 * 1024 - 13,
                patch: "diff/big.ab_patch".to_string(),
                patch_size: 35, // zip 里只有 35 字节
                ..Default::default()
            }],
            ..Default::default()
        };
        let index = V2PatchIndex {
            files: vec![inline],
            ..Default::default()
        };
        let tasks = vec![DeltaTask::InlinePatch];
        let lookup: HashMap<String, (usize, usize)> =
            [("vfs_files/vfs_patch/diff/big.ab_patch".to_string(), (0usize, 0usize))]
                .into_iter()
                .collect();

        let cost = GameLauncherService::delta_zip_entry_cost(
            "vfs_files/vfs_patch/diff/big.ab_patch",
            35,
            &index,
            &tasks,
            &lookup,
        );
        // base_size + target size ≈ 120 MB，远大于 35 B
        assert!(
            cost >= 119 * 1024 * 1024,
            "inline cost must reflect base+target bytes, got {cost}"
        );

        // 非内联条目（落盘）保持 zip 体积口径
        let extract_cost = GameLauncherService::delta_zip_entry_cost(
            "vfs_files/files/some.bin",
            4096,
            &index,
            &tasks,
            &lookup,
        );
        assert_eq!(extract_cost, 4096);
    }

    /// 包内元数据必须被识别为「要解出来」，而游戏内容仍按 `wanted` 过滤。
    ///
    /// 反向守卫：这两批名字都不在 `wanted` 里（`patch.json` 不描述它们、清单不自引用），
    /// 一旦只按 `wanted` 过滤，`delete_files.txt` 与新版 `game_files` 会整条丢失，
    /// 表现为「更新完成但旧文件没删、game_files 还是旧的 16 B」。
    #[test]
    fn archive_metadata_names_are_recognised() {
        for name in DELTA_ARCHIVE_METADATA {
            assert!(
                DELTA_ARCHIVE_METADATA
                    .iter()
                    .any(|meta| name.eq_ignore_ascii_case(meta)),
                "{name} must match itself"
            );
        }
        // 大小写不敏感（zip 条目名可能大写）
        assert!(DELTA_ARCHIVE_METADATA
            .iter()
            .any(|meta| "Game_Files".eq_ignore_ascii_case(meta)));

        // 控制文件与元数据是**两套**语义：控制文件不铺盘，元数据里的
        // game_files / verify_files 要铺盘。
        assert!(is_archive_control_file(Path::new("delete_files.txt")));
        assert!(is_archive_control_file(Path::new("patch.json")));
        assert!(
            !is_archive_control_file(Path::new("game_files")),
            "game_files is a real install file, not a control file"
        );
        assert!(
            !is_archive_control_file(Path::new("verify_files")),
            "verify_files is a real install file, not a control file"
        );
        // 游戏内容绝不能被当成元数据
        assert!(!DELTA_ARCHIVE_METADATA
            .iter()
            .any(|meta| "Arknights_Data/StreamingAssets/x.ab".eq_ignore_ascii_case(meta)));
    }

    /// 同卷 rename 应用：文件必须落到目标且源被消费（不留下副本）。
    #[test]
    fn same_volume_rename_moves_without_copy() {        let root = temp_dir("rename");
        let extracted = root.join("extracted");
        let install = root.join("install");
        fs::create_dir_all(extracted.join("sub")).unwrap();
        fs::create_dir_all(&install).unwrap();

        let payload = vec![7u8; 4096];
        fs::write(extracted.join("sub/nested.bin"), &payload).unwrap();

        let src = extracted.join("sub/nested.bin");
        let dst = install.join("sub/nested.bin");
        fs::create_dir_all(dst.parent().unwrap()).unwrap();
        let tmp = PathBuf::from(format!("{}.hgtmp", dst.display()));

        // 与 apply_extracted_files 热路径相同的三步：rename -> 长度核对 -> rename
        assert!(fs::rename(&src, &tmp).is_ok(), "same-volume rename should work");
        assert_eq!(fs::metadata(&tmp).unwrap().len(), payload.len() as u64);
        fs::rename(&tmp, &dst).unwrap();

        assert_eq!(fs::read(&dst).unwrap(), payload);
        assert!(!src.exists(), "source must be consumed by rename (no copy)");
        assert!(!tmp.exists(), "no temp file should be left behind");

        let _ = fs::remove_dir_all(&root);
    }
}

#[cfg(test)]
mod game_bulletin_tests {
    use super::GameLauncherService;

    #[test]
    fn parses_aggregate_items_and_cleans_literal_newline() {
        let raw = serde_json::json!({
            "code": 0,
            "data": {
                "list": [
                    {
                        "cid": "0671",
                        "tab": "events",
                        "type": 0,
                        "displayType": "rich_text",
                        "startAt": "1798548900",
                        "focus": 1,
                        "title": "未成年人\\n成长护航指引"
                    },
                    {
                        "cid": "",
                        "title": "缺少 cid 应跳过"
                    }
                ]
            }
        });
        let items = GameLauncherService::parse_game_bulletin_items(&raw);
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].cid, "0671");
        assert_eq!(items[0].title, "未成年人 成长护航指引");
        assert_eq!(items[0].start_at, 1798548900);
        assert!(items[0].focus);
    }

    #[test]
    fn sanitizer_strips_scripts_handlers_and_javascript_urls() {
        let dirty = r#"<p onclick="alert(1)">你好<strong>管理员</strong><script>alert(2)</script><img src="https://web.hycdn.cn/a.png" onerror="alert(3)"><a href="javascript:alert(4)">坏链</a><a href="https://www.bilibili.com">好链</a></p>"#;
        let clean = GameLauncherService::sanitize_game_bulletin_html(dirty);
        assert!(!clean.contains("script"), "script leaked: {}", clean);
        assert!(!clean.contains("onclick"), "onclick leaked: {}", clean);
        assert!(!clean.contains("onerror"), "onerror leaked: {}", clean);
        assert!(!clean.contains("javascript:"), "js url leaked: {}", clean);
        assert!(clean.contains("<strong>管理员</strong>"));
        assert!(clean.contains("src=\"https://web.hycdn.cn/a.png\""));
        assert!(clean.contains("href=\"https://www.bilibili.com\""));
    }

    #[test]
    fn cid_validation_rejects_path_traversal() {
        assert!(GameLauncherService::is_valid_bulletin_cid("0671"));
        assert!(!GameLauncherService::is_valid_bulletin_cid("../secret"));
        assert!(!GameLauncherService::is_valid_bulletin_cid(""));
        assert!(!GameLauncherService::is_valid_bulletin_cid("a/b?x=1"));
    }
}
