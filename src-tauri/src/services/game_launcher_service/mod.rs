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
}

mod manifest;
mod download;
mod verify;
mod preload;
mod patch;
mod archive;
mod notice;
mod switch;
#[cfg(test)]
mod tests;
