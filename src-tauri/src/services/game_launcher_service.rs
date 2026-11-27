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

/// å…¨å±€ä¸‹è½½å–æ¶ˆæ ‡å¿—
static DOWNLOAD_CANCELLED: AtomicBool = AtomicBool::new(false);
static SWITCH_CANCELLED: AtomicBool = AtomicBool::new(false);
/// æœ¬æ¬¡å–æ¶ˆæ˜¯å¦åŒæ—¶åˆ é™¤ä¸‹è½½ç¼“å­˜ï¼ˆç”± launcher_cancel_download å¸¦ install_path æ—¶ç½®ä½ï¼‰
static CANCEL_CLEANUP_REQUESTED: AtomicBool = AtomicBool::new(false);

/// å®‰è£…æš‚å­˜ç›®å½•åŽç¼€ï¼šå›ºå®šåç§°ï¼Œä¿è¯å–æ¶ˆ/å¤±è´¥åŽä¸‹æ¬¡è¿è¡Œä»èƒ½ç»­ä¼
const INSTALL_STAGING_SUFFIX: &str = ".staging.resume";
/// å®‰è£…æš‚å­˜ç›®å½•å¯¹åº”çš„ç‰ˆæœ¬æ ‡è®°æ–‡ä»¶åŽç¼€ï¼ˆä¸Žæš‚å­˜ç›®å½•åŒçº§ï¼Œé¿å…è¢«å½“ä½œæ¸¸æˆæ–‡ä»¶åº”ç”¨ï¼‰
const INSTALL_STAGING_VERSION_SUFFIX: &str = ".staging.resume.version";
/// å°æ–‡ä»¶å¤ç”¨å‰é‡æ–°æ ¡éªŒ MD5 çš„å°ºå¯¸ä¸Šé™ï¼ˆå¤§æ–‡ä»¶ä¸‹è½½å®Œæˆæ—¶å·²æ ¡éªŒï¼‰
const STAGED_REUSE_HASH_LIMIT: u64 = 16 * 1024 * 1024;
/// é¢„ä¸‹è½½åˆ†å·æš‚å­˜ç›®å½•çš„ç‰ˆæœ¬æ ‡è®°æ–‡ä»¶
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

/// è¡¥ä¸ / é¢„ä¸‹è½½åŒ…å†…çš„**æŽ§åˆ¶æ–‡ä»¶**ï¼šå®ƒä»¬ä¸æ˜¯æ¸¸æˆæ–‡ä»¶ï¼Œä¸èƒ½é“ºè¿›å®‰è£…ç›®å½•ã€‚
///
/// é€†å‘ä¾æ®ï¼ˆGames.exeï¼‰ï¼š
/// - `CCopyGameFile` æž„é€ å‡½æ•°ç”¨ `package_files` / `delete_files.txt` / `patch.json` ä¸‰ä¸ªåå­—
///   å»ºç«‹"è·³è¿‡åå•"ï¼ˆRVA `0x00278dc0`ï¼Œç´§é‚» RVA `0x00277c50` çš„ `delete_files.txt` è·¯å¾„æž„é€ ï¼‰ï¼›
/// - æœ¬æœºå®˜æ–¹å®‰è£…ç›®å½• `E:\Endfield Game` å®žæµ‹åªæœ‰ `game_files`ï¼Œæ²¡æœ‰ `package_files` /
///   `delete_files.txt` / `patch.json`ã€‚
///
/// `game_files` **ä¸åœ¨**æŽ’é™¤ä¹‹åˆ—ï¼šå®ƒæ˜¯æ¸¸æˆå®‰è£…ç›®å½•å†…çš„æ­£å¼æ–‡ä»¶ï¼ˆå®˜æ–¹å®žæµ‹ä¿ç•™ï¼‰ã€‚
const ARCHIVE_CONTROL_FILES: [&str; 3] = ["package_files", "delete_files.txt", "patch.json"];
/// åŒ…å†…"éœ€è¦åˆ é™¤çš„æ—§æ–‡ä»¶"æ¸…å•
const ARCHIVE_DELETE_LIST: &str = "delete_files.txt";
/// å·®é‡è¡¥ä¸åŒ…ï¼ˆå« hpatch `_patch` æ¡ç›®ï¼‰çš„é”™è¯¯å‰ç¼€ï¼šè°ƒç”¨æ–¹æ®æ­¤å›žé€€åˆ°æ¸…å•é€æ–‡ä»¶ä¸‹è½½
const ERR_DELTA_ARCHIVE: &str = "DELTA_ARCHIVE:";

/// åˆ¤æ–­è§£åŽ‹äº§ç‰©ä¸­çš„ç›¸å¯¹è·¯å¾„æ˜¯å¦ä¸ºåŒ…å†…æŽ§åˆ¶æ–‡ä»¶ï¼ˆåªåŒ¹é…åŒ…æ ¹ä¸‹çš„é‚£å‡ ä¸ªåå­—ï¼‰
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

/// ä¸€æ¬¡å…¬å‘Šç±»è¯·æ±‚è§£æžå‡ºæ¥çš„ä¸‰é¡¹å†…å®¹ï¼ˆBanner / å…¬å‘Š / å³ä¾§æ ï¼‰ã€‚
///
/// å•ç‹¬æˆç»“æž„æ˜¯ä¸ºäº†è®© `get_banners` / `get_announcements` / `get_notice_content`
/// å…±ç”¨åŒä¸€å¥—è§£æžä¸Žå›žè½é€»è¾‘ï¼šè°ç¼ºå“ªé¡¹å°±è¡¥å“ªé¡¹ï¼Œä¸å¿…æ•´ä»½æ¢æŽ‰ã€‚
#[derive(Debug, Default)]
struct NoticeParts {
    banners: Vec<BannerItem>,
    announcements: Vec<AnnouncementItem>,
    sidebars: Vec<SidebarItem>,
}

/// è¯»å– `delete_files.txt` å†…å®¹ï¼šå®˜æ–¹æ˜¯"æ¯è¡Œä¸€ä¸ªç›¸å¯¹è·¯å¾„"çš„æ¸…å•ï¼›
/// è¿™é‡ŒåŒæ—¶å…¼å®¹ JSON æ•°ç»„ï¼ˆ`["a","b"]` æˆ– `[{"path":"a"}]`ï¼‰ï¼Œä¸¤ç§éƒ½å½’ä¸€åŒ–ä¸ºç›¸å¯¹è·¯å¾„åˆ—è¡¨ã€‚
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

/// æ ‡è®°æœ¬æ¬¡å–æ¶ˆéœ€è¦è¿žå¸¦åˆ é™¤ç¼“å­˜æ–‡ä»¶ï¼ˆå¿…é¡»åœ¨ cancel_download ä¹‹å‰è°ƒç”¨ï¼‰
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

/// æ¸…ç†æŒ‡å®šå®‰è£…è·¯å¾„ä¸‹çš„æ‰€æœ‰æš‚å­˜ç›®å½•å’Œ .download ç¼“å­˜æ–‡ä»¶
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
    // åˆ é™¤æ—§æ ¼å¼ staging ç›®å½•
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
    // åˆ é™¤å®‰è£…ç›®å½•å†…çš„ .download æ–‡ä»¶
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

/// ç›®å½•å†…æ˜¯å¦å­˜åœ¨ä»»æ„æ–‡ä»¶ï¼ˆç”¨äºŽåˆ¤æ–­æš‚å­˜åŒºæ˜¯å¦å€¼å¾—ä¿ç•™ï¼‰
fn dir_has_files(dir: &Path) -> bool {
    WalkDir::new(dir)
        .into_iter()
        .flatten()
        .any(|entry| entry.file_type().is_file())
}

/// æ£€æŸ¥æŒ‡å®šå®‰è£…è·¯å¾„ä¸‹æ˜¯å¦å­˜åœ¨ä¸‹è½½ç¼“å­˜ï¼ˆæš‚å­˜ç›®å½•æˆ– .download æ–‡ä»¶ï¼‰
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
    // æ£€æŸ¥å®‰è£…ç›®å½•å†…çš„ .download æ–‡ä»¶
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
#[derive(Debug, Clone, Copy)]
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
/// 上限 64 与下载保持一致，但默认值低得多（见前端设置项）。
pub const MAX_DEPLOY_WORKERS: usize = 64;

/// 大文件阈值：低于它的文件不分片（切了只多几次握手）。
pub const SLICE_THRESHOLD: u64 = 16 * 1024 * 1024;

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
    /// åªä¸²è¡ŒåŒ–ã€Œä¼šå†™å®‰è£…ç›®å½•ã€çš„é•¿ä»»åŠ¡ï¼ˆå®‰è£…/æ›´æ–°ã€æ ¡éªŒä¿®å¤ã€é¢„ä¸‹è½½ã€åˆ‡æœï¼‰ã€‚
    /// æ•´ä¸ªæœåŠ¡æ­¤å‰è¢« `Arc<Mutex<GameLauncherService>>` åŒ…ç€ï¼Œè€Œå®‰è£…ä¸€è·‘å°±æ˜¯å‡ ååˆ†é’Ÿï¼Œ
    /// æœŸé—´å…¬å‘Šã€èƒŒæ™¯å›¾ã€çŠ¶æ€æŸ¥è¯¢å…¨éƒ¨æŽ’é˜Ÿç­‰é”â€”â€”å‰ç«¯åˆ·æ–°åŽå¯åŠ¨æµç¨‹çš„ä»»åŠ¡é‡Œå°±æœ‰
    /// å…¬å‘Šå’ŒèƒŒæ™¯å›¾ï¼ŒäºŽæ˜¯å¡æ­»åœ¨ã€Œæ­£åœ¨åŠ è½½åˆå§‹æ•°æ®â€¦ã€ã€‚
    write_gate: Arc<Semaphore>,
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
            // å•æ–‡ä»¶å¯èƒ½ä¸‹è½½æ•°ååˆ†é’Ÿï¼Œè¿™é‡Œåªé™åˆ¶è¯»è¶…æ—¶ï¼Œé¿å…å¤§æ–‡ä»¶è¢«æ€»è¶…æ—¶ä¸­æ–­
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
        }
    }

    /// å–ã€Œä¼šå†™å®‰è£…ç›®å½•ã€çš„é•¿ä»»åŠ¡é—¸é—¨ï¼ˆå®¹é‡ 1ï¼‰ã€‚å‘½ä»¤å±‚å…ˆ acquire åˆ° permit å†æ‰§è¡Œï¼Œ
    /// ä¿è¯å®‰è£…/æ ¡éªŒ/é¢„ä¸‹è½½/åˆ‡æœå½¼æ­¤ä¸å¹¶å‘ï¼ŒåŒæ—¶ä¸å†å µä½åªè¯»å‘½ä»¤ã€‚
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

    // ========== ç‰ˆæœ¬æ£€æŸ¥ ==========

    /// ä»Ž launcher API èŽ·å–æœ€æ–°ç‰ˆæœ¬å’Œèµ„æºåœ°å€
    ///
    /// `local_version` ä¼šä½œä¸º `version` å­—æ®µå‘ç»™å®˜æ–¹æŽ¥å£ï¼š
    /// - å®˜æ–¹å®¢æˆ·ç«¯å§‹ç»ˆä¸ŠæŠ¥æœ¬åœ°ç‰ˆæœ¬ï¼›åªæœ‰åœ¨å¸¦ä¸Šç‰ˆæœ¬æ—¶æŽ¥å£æ‰ä¼šè¿”å›ž `pre_patch`ï¼ˆé¢„ä¸‹è½½è¡¥ä¸åŒ…ï¼‰ã€‚
    /// - å…¨æ–°å®‰è£…ï¼ˆæ— æœ¬åœ°ç‰ˆæœ¬ï¼‰ä¼  `None`ï¼Œæ­¤æ—¶è¿”å›žçš„ `pkg.packs` ä¸ºå®Œæ•´å®‰è£…åŒ…åˆ†å·åˆ—è¡¨ã€‚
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

        // é¢„ä¸‹è½½è¡¥ä¸åŒ…ï¼ˆpre_patchï¼‰ï¼šå®˜æ–¹åœ¨æ­£å¼å‘ç‰ˆå‰æä¾›çš„åˆ†å·åŽ‹ç¼©åŒ…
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

        // ç‰ˆæœ¬è¡¥ä¸åŒ…ï¼ˆpatchï¼‰ï¼šå®˜æ–¹å¸¸è§„æ›´æ–°çš„ä¸»é€šé“ã€‚
        // patch.patches æ˜¯ WinZip AES-256 åŠ å¯†åˆ†å·ï¼Œå¯†ç  = patch.cd_keyï¼›patch.url æ˜¯æœªåŠ å¯†æ•´åŒ…ã€‚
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

        // è§£å¯†å¯†é’¥ï¼šå®˜æ–¹çœŸå€¼åœ¨ patch.cd_keyï¼ˆ`pkg` é‡Œæ²¡æœ‰è¯¥é”®ï¼Œè§ Games.exe ParseLatestGameJsonï¼‰ã€‚
        // ä¿ç•™ pkg.cd_key ä½œä¸ºåŽ†å²å½¢æ€å…œåº•ã€‚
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

    /// æ£€æŸ¥æ¸¸æˆå®‰è£…çŠ¶æ€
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
        // å¸¦ä¸Šæœ¬åœ°ç‰ˆæœ¬ï¼šå®˜æ–¹æŽ¥å£åªåœ¨è¿™ç§æƒ…å†µä¸‹è¿”å›ž pre_patchï¼ˆé¢„ä¸‹è½½è¡¥ä¸åŒ…ï¼‰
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

        // é¢„ä¸‹è½½å¯ç”¨æ¡ä»¶ï¼šå·²å®‰è£… + å®˜æ–¹æä¾›é¢„ä¸‹è½½è¡¥ä¸åŒ… + æœ¬åœ°ç‰ˆæœ¬ä¸æ˜¯é¢„ä¸‹è½½ç›®æ ‡ç‰ˆæœ¬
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

    /// æ‰«æå®‰è£…ç›®å½•ï¼Œæ£€æŸ¥å·²æœ‰æ–‡ä»¶çš„å®Œæ•´æ€§
    pub async fn scan_install_dir(
        &self,
        channel: &GameChannel,
        install_path: &str,
    ) -> Result<FileScanResult, String> {
        let path = Path::new(install_path);

        // æ£€æŸ¥æ ¸å¿ƒæ–‡ä»¶
        let has_exe = path.join(channel.executable_name()).exists();
        let has_data = path.join(channel.data_dir_name()).is_dir();
        let has_config = path.join("config.ini").exists();
        let channel_detected = has_exe && has_data && has_config;

        // èŽ·å–è¿œç¨‹æ¸…å•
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
                        // å¤§å°ä¸åŒ¹é…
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

            // å¤§å°åŒ¹é…ï¼Œæ£€æŸ¥ MD5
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

    /// è¯»å–æœ¬åœ° config.ini ä¸­çš„ç‰ˆæœ¬å·
    fn read_local_version(&self, install_path: &str) -> Result<String, String> {
        let config_path = Path::new(install_path).join("config.ini");
        let content =
            hg_crypto::decrypt_file_to_string(config_path.to_str().ok_or("Invalid config path")?)?;

        // è§£æžç‰ˆæœ¬å·ï¼Œæ ¼å¼ç±»ä¼¼ "game_version = x.y.z"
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

    /// æ¯”è¾ƒç‰ˆæœ¬å·æ˜¯å¦ç›¸ç­‰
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

    // ========== æ¸…å•ä¸‹è½½ä¸Žè§£æž ==========

    /// ä¸‹è½½å¹¶è§£å¯†æ¸¸æˆæ–‡ä»¶æ¸…å•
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

        // è®¡ç®—åŠ å¯†å­—èŠ‚çš„ SHA-256 ç”¨äºŽçŠ¶æ€è·Ÿè¸ª
        let manifest_sha256 = hg_crypto::sha256_hex(&encrypted);
        tracing::debug!("[manifest] SHA-256: {}", manifest_sha256);

        // AES-256-CBC è§£å¯†
        let decrypted = hg_crypto::decrypt_bytes_to_string(&encrypted)?;
        tracing::debug!("[manifest] Decrypted size: {} bytes", decrypted.len());

        // è§£æž NDJSONï¼ˆæ¯è¡Œä¸€ä¸ª JSON å¯¹è±¡ï¼‰
        let files = Self::parse_manifest(&decrypted)?;
        tracing::info!("[manifest] Parsed {} files", files.len());

        Ok((files, manifest_sha256))
    }

    /// è§£æžè§£å¯†åŽçš„æ¸…å•æ–‡æœ¬ï¼ˆNDJSON æ ¼å¼ï¼‰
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

            // éªŒè¯è·¯å¾„å®‰å…¨æ€§
            Self::validate_path(&entry.path)?;

            // éªŒè¯ MD5 æ ¼å¼ï¼ˆ32 ä½åå…­è¿›åˆ¶ï¼‰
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

            // æ£€æŸ¥é‡å¤è·¯å¾„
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

    /// éªŒè¯è·¯å¾„å®‰å…¨æ€§ï¼ˆé˜²æ­¢è·¯å¾„ç©¿è¶Šï¼‰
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

    // ========== æ–‡ä»¶æ¯”è¾ƒä¸Žè®¡åˆ’ ==========

    /// æ¯”è¾ƒæœ¬åœ°æ–‡ä»¶ä¸Žæ¸…å•ï¼Œç”Ÿæˆæ›´æ–°è®¡åˆ’ã€‚
    ///
    /// å…ˆæŒ‰ã€Œæ˜¯å¦å­˜åœ¨ + å¤§å°æ˜¯å¦ä¸€è‡´ã€åˆ¤æ–­ï¼›å¯¹å…¶ä¸­**å¤§å°ä¸€è‡´ä¸”ä¸è¶…è¿‡é˜ˆå€¼**çš„æ–‡ä»¶å†è®¡ç®—
    /// MD5ï¼Œä»¥è¯†åˆ«ã€Œå†…å®¹å˜åŒ–ä½†å¤§å°ä¸å˜ã€çš„æ–‡ä»¶â€”â€”æœ€å…¸åž‹çš„æ˜¯ `config.ini` çš„ç‰ˆæœ¬å·ï¼ˆå®ƒå†³å®š
    /// æœ¬åœ°ç‰ˆæœ¬ï¼Œè‹¥ä¸æ›´æ–°åˆ™æ°¸è¿œæç¤ºå¯æ›´æ–°ï¼‰ã€‚å¤§æ–‡ä»¶åªæŒ‰å¤§å°åˆ¤æ–­ï¼šæ¸¸æˆå¤§èµ„æºå¤šä¸ºå†…å®¹å¯»å€ï¼Œ
    /// å†…å®¹å˜åŒ–ä¼šæ”¹å˜æ–‡ä»¶åæˆ–å¤§å°ã€‚ç”±æ­¤æ—¢é¿å…å¯¹æ•° 10GB æœ¬åœ°æ–‡ä»¶åšå…¨é‡å“ˆå¸Œï¼Œåˆèƒ½æ­£ç¡®æŽ¢æµ‹
    /// ç‰ˆæœ¬å·ç­‰å°æ–‡ä»¶çš„å˜åŒ–ã€‚ä¸‹è½½å¾—åˆ°çš„æ–‡ä»¶ä»ä¼šåœ¨å†™å…¥æ—¶æ ¡éªŒ MD5ã€‚
    async fn plan_updates(
        &self,
        manifest: &[ManifestFile],
        install_path: &str,
        max_concurrent: usize,
    ) -> Vec<FilePlan> {
        /// è¶…è¿‡è¯¥å¤§å°çš„æ–‡ä»¶ä¸å†è®¡ç®— MD5ï¼ˆåªæŒ‰å¤§å°åˆ¤æ–­ï¼‰ã€‚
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
                // ç¼ºå¤±æˆ–å¤§å°ä¸ç¬¦ â†’ éœ€è¦ä¸‹è½½
                need_download += 1;
                continue;
            }
            if entry.size <= HASH_MAX_SIZE {
                // å°æ–‡ä»¶ï¼šéœ€ MD5 ç¡®è®¤å†…å®¹æ˜¯å¦å˜åŒ–
                to_hash.push(idx);
            } else {
                // å¤§æ–‡ä»¶ï¼šæŒ‰å¤§å°å¤ç”¨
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

    // ========== ä¸‹è½½ ==========

    /// ä¸‹è½½å•ä¸ªæ–‡ä»¶ï¼Œæ”¯æŒæ–­ç‚¹ç»­ä¼ å’Œé‡è¯•
    pub async fn download_file_with_resume(
        &self,
        url: &str,
        dest_path: &str,
        progress_callback: &(dyn Fn(u64, u64) + Send + Sync),
    ) -> Result<(), String> {
        let download_path = format!("{}.download", dest_path);
        let download_file = Path::new(&download_path);

        // ç¡®ä¿ç›®æ ‡ç›®å½•å­˜åœ¨
        if let Some(parent) = Path::new(dest_path).parent() {
            fs::create_dir_all(parent).map_err(|e| format!("Failed to create directory: {}", e))?;
        }

        let mut start_byte: u64 = 0;

        // æ£€æŸ¥æ˜¯å¦æœ‰æœªå®Œæˆçš„ä¸‹è½½ï¼ˆæ–­ç‚¹ç»­ä¼ ï¼‰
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
                // æŒ‡æ•°é€€é¿
                let delay = Duration::from_secs(attempt as u64);
                tokio::time::sleep(delay).await;
                start_byte = 0; // é‡è¯•æ—¶ä»Žå¤´ä¸‹è½½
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

                    // å¦‚æžœæœåŠ¡å™¨ä¸æ”¯æŒ Rangeï¼Œä»Žå¤´å¼€å§‹
                    if is_ok && start_byte > 0 {
                        start_byte = 0;
                    }

                    let total = resp.content_length().unwrap_or(0) + start_byte;

                    let mut file = if start_byte > 0 && is_partial {
                        // è¿½åŠ æ¨¡å¼
                        fs::OpenOptions::new()
                            .create(true)
                            .append(true)
                            .open(&download_path)
                            .map_err(|e| format!("Failed to open file for append: {}", e))?
                    } else {
                        // æ–°å»ºæ–‡ä»¶
                        fs::File::create(&download_path)
                            .map_err(|e| format!("Failed to create file: {}", e))?
                    };

                    let mut stream = resp.bytes_stream();
                    let mut downloaded = start_byte;
                    let mut last_emit = start_byte;

                    while let Some(chunk) = stream.next().await {
                        // æ£€æŸ¥å–æ¶ˆæ ‡å¿—
                        if DOWNLOAD_CANCELLED.load(Ordering::SeqCst) {
                            drop(file);
                            let _ = fs::remove_file(&download_path);
                            return Err("Download cancelled".to_string());
                        }

                        let chunk = chunk.map_err(|e| format!("Stream error: {}", e))?;
                        file.write_all(&chunk)
                            .map_err(|e| format!("Write error: {}", e))?;
                        downloaded += chunk.len() as u64;

                        // æ¯ 256KB æŠ¥å‘Šä¸€æ¬¡è¿›åº¦
                        if downloaded - last_emit >= 256 * 1024 || downloaded == total {
                            progress_callback(downloaded, total);
                            last_emit = downloaded;
                        }
                    }

                    file.flush().map_err(|e| format!("Flush error: {}", e))?;
                    drop(file);

                    // MD5 æ ¡éªŒ
                    if !hg_crypto::verify_md5(
                        &download_path,
                        &hg_crypto::md5_hex(&fs::read(&download_path).unwrap_or_default()),
                    )? {
                        // ä»Žæ¸…å• URL ä¸­æ— æ³•èŽ·å–é¢„æœŸ MD5ï¼Œè·³è¿‡æ­¤å¤„æ ¡éªŒ
                        // æ¸…å•æ ¡éªŒåœ¨æ‰¹é‡å®ŒæˆåŽç»Ÿä¸€è¿›è¡Œ
                    }

                    // é‡å‘½åä¸ºæœ€ç»ˆæ–‡ä»¶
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

    /// ä¸‹è½½æ–‡ä»¶å¹¶éªŒè¯ MD5
    pub async fn download_and_verify(
        &self,
        url: &str,
        dest_path: &str,
        expected_md5: &str,
        progress_callback: &(dyn Fn(u64, u64) + Send + Sync),
    ) -> Result<(), String> {
        self.download_file_with_resume(url, dest_path, progress_callback)
            .await?;

        // ä¸‹è½½åŽéªŒè¯ MD5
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

    // ========== å®Œæ•´å®‰è£…/æ›´æ–°æµç¨‹ ==========

    /// æ‰§è¡Œå®Œæ•´çš„å®‰è£…æˆ–æ›´æ–°æµç¨‹
    /// è¿”å›žä¸‹è½½çš„æ€»å­—èŠ‚æ•°
    ///
    /// `max_concurrent` ä¸ºåŒæ—¶ä¸‹è½½çš„æ–‡ä»¶æ•°ï¼Œ`resume` æŽ§åˆ¶ä¸­æ–­åŽæ˜¯å¦ä¿ç•™åˆ†ç‰‡ä»¥ä¾¿ç»­ä¼ ã€‚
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
        let deploy_concurrent = deploy_concurrent.clamp(1, MAX_DEPLOY_WORKERS);
        CANCEL_CLEANUP_REQUESTED.store(false, Ordering::SeqCst);
        if self.has_active_operation().await {
            return Err("Another operation is in progress".to_string());
        }
        // 1. æ£€æŸ¥é˜¶æ®µ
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

        // å®˜æ–¹å®¢æˆ·ç«¯å§‹ç»ˆä¸ŠæŠ¥æœ¬åœ°ç‰ˆæœ¬ï¼šåªæœ‰å¸¦ä¸Šç‰ˆæœ¬æ—¶æœåŠ¡ç«¯æ‰ä¼šè¿”å›ž `patch`ï¼ˆå« cd_keyï¼‰
        // ä¸Ž `pre_patch`ã€‚å…¨æ–°å®‰è£…ï¼ˆæ— æœ¬åœ°ç‰ˆæœ¬ï¼‰æ—¶ `patch` ä¸º nullï¼Œè‡ªåŠ¨èµ°æ¸…å•é€æ–‡ä»¶è·¯å¾„ã€‚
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
                    let (estimate, files) =
                        Self::estimate_delta_download_bytes(&index, install_path);
                    tracing::info!(
                        "[install] Using V2 delta patch archive: {} parts ({} bytes), {} file(s) to change (~{} bytes of new content)",
                        remote.patch_parts.len(),
                        remote.patch_total_bytes,
                        files,
                        estimate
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

        // 1.5 è¡¥ä¸åŒ…ä¼˜å…ˆï¼šå®˜æ–¹å¸¸è§„æ›´æ–°èµ°"ä¸‹è½½åŠ å¯†åˆ†å· â†’ 7zg è§£åŽ‹ â†’ è¦†ç›–/åˆ é™¤"ï¼Œæ¯”æŒ‰æ¸…å•é€æ–‡ä»¶
        // ä¸‹è½½çœå¾—å¤šï¼ˆå®žæµ‹ç»ˆæœ«åœ° 1.6.3â†’1.6.4 åªéœ€ 3 MB è¡¥ä¸åŒ…ï¼Œè€Œæ¸…å•å·®å¼‚å¯è¾¾ GB çº§ï¼‰ã€‚
        //
        // ä½†**å·®é‡å½¢æ€**ï¼ˆV2 ç´¢å¼•éžç©ºï¼ŒåŒ…å†…æ˜¯ `vfs_files/vfs_patch/â€¦_patch`ï¼‰å¿…é¡»ç”± hpatch
        // ç»“åˆæœ¬åœ° base æ–‡ä»¶ç”Ÿæˆæ–°æ–‡ä»¶ï¼Œæœ¬å®žçŽ°ä¸å« hpatchï¼Œæ‰€ä»¥æå‰åˆ¤æŽ‰ã€ç›´æŽ¥èµ°æ¸…å•é€æ–‡ä»¶ï¼Œ
        // ä¸åŽ»ç™½ä¸‹å‡  GB åˆ†å·å†å¤±è´¥ã€‚æ˜Žæ—¥æ–¹èˆŸçš„è¡¥ä¸ç›®å‰éƒ½æ˜¯è¿™ç§å·®é‡åŒ…ã€‚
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

        // 1.6 **å·®é‡åŒ…å…œåº•**ï¼šæ˜Žæ—¥æ–¹èˆŸçš„è¡¥ä¸æ˜¯ V2 å·®é‡åŒ…ï¼ˆ`vfs_files/vfs_patch/â€¦_patch`ï¼‰ï¼Œ
        // å¿…é¡»ç”± hpatch ç»“åˆæœ¬åœ° base ç”Ÿæˆæ–°æ–‡ä»¶ï¼›æœ¬å®žçŽ°ä¸å« hpatchã€‚ä½†æœåŠ¡ç«¯åŒæ—¶æä¾›
        // `patch.url` â€”â€” ä¸€ä¸ª**æœªåŠ å¯†çš„æ•´è¡¥ä¸ zipï¼Œæ¡ç›®å°±æ˜¯æœ€ç»ˆæ¸¸æˆæ–‡ä»¶**ï¼ˆå®žæµ‹æ˜Žæ—¥æ–¹èˆŸ
        // 79.0.0 è¿™ä»½ 3,518,344,483 B / 3616 æ¡ï¼ŒæŠ½æ · md5 ä¸Žæ¸…å•ä¸€è‡´ï¼Œä¸”æ—  `_patch` æ¡ç›®ï¼‰ã€‚
        // æ‰€ä»¥å·®é‡åŒ…è¿™æ¡è·¯ä¸Šï¼Œç”¨æ•´è¡¥ä¸ zip é“ºç›˜ï¼Œæ¯”æŒ‰æ¸…å•é€æ–‡ä»¶é‡ä¸‹çœå¾—å¤šã€‚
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

        // 2. ä¸‹è½½å¹¶è§£å¯†æ¸…å•
        tracing::info!("[install] Fetching manifest...");
        let (manifest, manifest_sha256) = self.fetch_manifest(&remote.resource_base_url).await?;
        tracing::info!("[install] Manifest loaded: {} files", manifest.len());

        // 3. æ¯”è¾ƒé˜¶æ®µ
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
            // å·²ç»æ˜¯æœ€æ–°ç‰ˆæœ¬ï¼šæ¸…ç†å¯èƒ½æ®‹ç•™çš„ç»­ä¼ æš‚å­˜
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

        // 4. åˆ›å»º/å¤ç”¨å›ºå®šæš‚å­˜ç›®å½•ï¼ˆå›ºå®šåç§°è®©å–æ¶ˆæˆ–å¤±è´¥åŽçš„åˆ†ç‰‡åœ¨ä¸‹æ¬¡ç»§ç»­ä½¿ç”¨ï¼‰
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
            // 5. åªæš‚å­˜éœ€è¦æ›´æ–°çš„æ–‡ä»¶ï¼šæœ¬åœ°å·²å­˜åœ¨ä¸” MD5 åŒ¹é…çš„æ–‡ä»¶ä¿æŒåŽŸæ ·ï¼Œ
            //    ä¸å†æ•´ç›®å½•æ‹·è´åˆ°æš‚å­˜åŒºï¼Œæ›´æ–°æ—¶åªéœ€ä¸‹è½½/åº”ç”¨å˜æ›´æ–‡ä»¶ã€‚
            // 6. ä¸‹è½½ç¼ºå¤±/å¼‚å¸¸æ–‡ä»¶ï¼ˆå¹¶å‘ä¸‹è½½ï¼‰ â€” ä¼˜å…ˆä½¿ç”¨é¢„ä¸‹è½½æ–‡ä»¶
            let total_bytes: u64 = files_to_download
                .iter()
                .map(|p| p.manifest.size.max(0) as u64)
                .sum();

            // é¢„ä¸‹è½½çš„äº§ç‰©æ˜¯**åŠ å¯†åˆ†å· zip**ï¼ˆå®˜æ–¹ `predownload` ç›®å½•åŒç†ï¼‰ï¼Œä¸æ˜¯æ¸…å•é‡Œçš„
            // æ¸¸æˆæ–‡ä»¶ï¼Œå› æ­¤ä¸èƒ½æŒ‰ `manifest.path` åŽ»å¤ç”¨ï¼ˆæ—§å®žçŽ°å°±æ˜¯åœ¨è¿™é‡Œæ’ä¸å‘½ä¸­ï¼Œå¯¼è‡´
            // é¢„ä¸‹è½½æµé‡ç™½è´¹ï¼‰ã€‚åˆ†å·çš„å¤ç”¨å‘ç”Ÿåœ¨è¡¥ä¸åŒ…è·¯å¾„ï¼šæŒ‰"åŒå + MD5 ä¸€è‡´"ç›´æŽ¥ä»Ž
            // é¢„ä¸‹è½½æš‚å­˜æ¬åˆ°è¡¥ä¸æš‚å­˜ï¼ˆè§ download_parts_to_staging / bUsePreDownloadZip ç­‰ä»·é€»è¾‘ï¼‰ã€‚
            let reused_bytes = 0u64;

            // å¤ç”¨ä¸Šæ¬¡ä¸­æ–­æ—¶å·²ä¸‹è½½å®Œæˆçš„æš‚å­˜æ–‡ä»¶ï¼›æœªå®Œæˆçš„åˆ†ç‰‡è®¡å…¥å·²å®Œæˆå­—èŠ‚ï¼Œ
            // ä¸‹è½½æ—¶ç”± download_single_file æŒ‰ Range ç»­ä¼ ã€‚å…³é—­ç»­ä¼ æ—¶ä¸å¤ç”¨ã€‚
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
                    // å°æ–‡ä»¶é‡æ–°æ ¡éªŒ MD5ï¼ˆå¤§æ–‡ä»¶ä¸‹è½½å®Œæˆæ—¶å·²ç»æ ¡éªŒè¿‡ï¼‰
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

            // 7. è·³è¿‡å…¨é‡æ ¡éªŒï¼šä¸‹è½½æ–‡ä»¶åœ¨ download_single_file ä¸­å·²æŒ‰ MD5 æ ¡éªŒï¼Œ
            //    æœ¬åœ°æ–‡ä»¶åœ¨ plan_updates ä¸­å·²æŒ‰å¤§å°åŒ¹é…ï¼›å®‰è£…å®ŒæˆåŽç”±å‰ç«¯è§¦å‘å¿«é€Ÿæ ¡éªŒã€‚

            // 8. åº”ç”¨é˜¶æ®µï¼šåŽŸå­æ›¿æ¢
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

            // 9. ä¿å­˜çŠ¶æ€
            tracing::info!("[install] Saving payload state...");
            self.save_payload_state(channel, &remote.version, &manifest_sha256, &manifest)?;

            tracing::info!("[install] Install complete! Version: {}", remote.version);
            Ok::<String, String>(remote.version)
        }
        .await;

        // æˆåŠŸæ—¶æ¸…ç†æš‚å­˜ï¼›å¤±è´¥/å–æ¶ˆä¸”å¯ç”¨ç»­ä¼ æ—¶ä¿ç•™ï¼Œä¾›ä¸‹æ¬¡å®‰è£…å¤ç”¨ä¸Žç»­ä¼ ã€‚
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

    /// åŽŸå­æ›¿æ¢ï¼šå°†æš‚å­˜ç›®å½•ä¸­çš„æ–‡ä»¶ç§»åŠ¨åˆ°å®‰è£…ç›®å½•
    fn apply_staged_files(&self, staging: &Path, target: &Path) -> Result<(), String> {
        // å¯¹äºŽæš‚å­˜ç›®å½•ä¸­çš„æ¯ä¸ªæ–‡ä»¶ï¼Œç›´æŽ¥å¤åˆ¶/è¦†ç›–åˆ°ç›®æ ‡
        for entry in WalkDir::new(staging) {
            let entry = entry.map_err(|e| format!("Walk error: {}", e))?;
            if entry.file_type().is_file() {
                let relative = entry
                    .path()
                    .strip_prefix(staging)
                    .map_err(|e| format!("Strip prefix error: {}", e))?;
                let dest = target.join(relative);

                if let Some(parent) = dest.parent() {
                    fs::create_dir_all(parent).map_err(|e| format!("Create dir error: {}", e))?;
                }

                fs::copy(entry.path(), &dest)
                    .map_err(|e| format!("Copy error {}: {}", relative.display(), e))?;
            }
        }

        Ok(())
    }
    // ========== å®Œæ•´æ€§ä¿®å¤ ==========

    /// éªŒè¯æ¸¸æˆæ–‡ä»¶å®Œæ•´æ€§å¹¶ä¿®å¤ï¼ˆå¤šçº¿ç¨‹æ ¡éªŒ + å³æ—¶ä¿®å¤ï¼‰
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

        // 1. èŽ·å–è¿œç¨‹æ¸…å•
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

        // æ£€æŸ¥å®‰è£…ç›®å½•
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

        // ==================== Phase 1: æ£€æŸ¥æ‰€æœ‰æ–‡ä»¶ ====================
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

        // éœ€è¦ä¿®å¤çš„æ–‡ä»¶æ¸…å•
        let repair_list: Arc<Mutex<Vec<(ManifestFile, String)>>> = Arc::new(Mutex::new(Vec::new()));

        // åŽå°è¿›åº¦å‘å°„å™¨ï¼ˆæ£€æŸ¥é˜¶æ®µï¼‰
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
                if vb >= total_bg && total_bg > 0 {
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
                let _permit = sem.acquire().await.unwrap();

                if DOWNLOAD_CANCELLED.load(Ordering::Relaxed) {
                    tracing::debug!("[verify] Cancelled, skipping {}", entry_path);
                    vb.fetch_add(entry_size, Ordering::Relaxed);
                    cc.fetch_add(1, Ordering::Relaxed);
                    return;
                }

                // æ£€æŸ¥æ–‡ä»¶æ˜¯å¦å­˜åœ¨ + å¤§å°ï¼ˆå¿«é€Ÿæ¨¡å¼è·³è¿‡ MD5ï¼‰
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
                    true // å¿«é€Ÿæ¨¡å¼è·³è¿‡ MD5
                } else {
                    let hash_path = local_path.clone();
                    let hash_expected = entry_md5.clone();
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

        // ç­‰å¾…æ‰€æœ‰æ£€æŸ¥ä»»åŠ¡å®Œæˆ
        tracing::info!("[verify] Waiting for all check tasks to complete...");
        while let Some(result) = check_set.join_next().await {
            if let Err(e) = result {
                tracing::error!("[verify] Check task panicked: {}", e);
            }
        }
        let _ = check_progress_handle.await;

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

        // ==================== Phase 2: ä¿®å¤æœ‰é—®é¢˜çš„æ–‡ä»¶ ====================
        // åœ¨ drop å‰æ”¶é›†æŸåæ–‡ä»¶ååˆ—è¡¨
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

        // åŽå°è¿›åº¦å‘å°„å™¨ï¼ˆä¿®å¤é˜¶æ®µï¼‰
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
                let _permit = sem.acquire().await.unwrap();

                if DOWNLOAD_CANCELLED.load(Ordering::Relaxed) {
                    tracing::debug!("[verify] Repair cancelled, skipping {}", entry_path);
                    rb.fetch_add(entry_size, Ordering::Relaxed);
                    rc.fetch_add(1, Ordering::Relaxed);
                    return;
                }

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

        // ç­‰å¾…æ‰€æœ‰ä¿®å¤ä»»åŠ¡å®Œæˆ
        tracing::info!("[verify] Waiting for all repair tasks to complete...");
        while let Some(result) = repair_set.join_next().await {
            if let Err(e) = result {
                tracing::error!("[verify] Repair task panicked: {}", e);
            }
        }
        let _ = repair_progress_handle.await;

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

        // æœ€ç»ˆè¿›åº¦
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

        // æž„å»ºç»“æžœï¼šè¿”å›ž JSON ç»“æž„æ•°æ®ï¼Œç”±å‰ç«¯åšæœ¬åœ°åŒ–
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

    // ========== é¢„ä¸‹è½½ ==========

    /// é¢„ä¸‹è½½æ¸¸æˆæ›´æ–°èµ„æº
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
        // 1. è¯»å–æœ¬åœ°ç‰ˆæœ¬ï¼ˆæŽ¥å£åªåœ¨ä¸ŠæŠ¥æœ¬åœ°ç‰ˆæœ¬æ—¶è¿”å›ž pre_patchï¼‰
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

        // 3. å¼€å§‹ä¸‹è½½é˜¶æ®µï¼šå¤ç”¨åŒç‰ˆæœ¬æš‚å­˜ä»¥æ”¯æŒç»­ä¼ ã€‚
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
        // 5. å¹¶å‘ä¸‹è½½æ‰€æœ‰åˆ†å·ï¼ˆdownload_single_file å†…éƒ¨å®Œæˆå•å· MD5 æ ¡éªŒä¸Žæ–­ç‚¹ç»­ä¼ ï¼‰
        let downloaded_bytes = Arc::new(AtomicU64::new(0));
        let finished_parts = Arc::new(AtomicUsize::new(0));
        let semaphore = Arc::new(Semaphore::new(max_concurrent.clamp(1, MAX_CONCURRENCY)));
        let mut join_set = tokio::task::JoinSet::new();

        // åŽå°è¿›åº¦å‘å°„å™¨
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

        // ç­‰å¾…æ‰€æœ‰åˆ†å·ä¸‹è½½å®Œæˆ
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
            // å¯ç”¨ç»­ä¼ ä¸”æœªè¦æ±‚æ¸…ç†æ—¶ä¿ç•™å·²ä¸‹è½½åˆ†å·ï¼Œä¸‹æ¬¡é¢„ä¸‹è½½å¯ç»§ç»­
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

        // 6. æœ‰åˆ†å·ä¸‹è½½/æ ¡éªŒå¤±è´¥ï¼šä¿ç•™å·²ä¸‹è½½åˆ†å·ä»¥å¤‡ç»­ä¼ ï¼Œä½†ä¸æ ‡è®°ä¸ºå·²å®Œæˆ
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

        // 7. ä¿å­˜é¢„ä¸‹è½½çŠ¶æ€
        self.save_preload_state(channel, &preload_version, true)?;

        // æœ€ç»ˆè¿›åº¦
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

    /// å®‰è£…å®˜æ–¹é¢„ä¸‹è½½è¡¥ä¸ï¼šä¸‹è½½ `pre_patch` åˆ†å·ã€è§£å¯†è§£åŽ‹å¹¶åº”ç”¨åˆ°å®‰è£…ç›®å½•ã€‚
    ///
    /// ä¸Žå®˜æ–¹ï¼ˆGames.exeï¼‰ä¸€è‡´ï¼š`pre_patch` åªè´Ÿè´£**æå‰ä¸‹è½½åˆ†å·**ï¼›çœŸæ­£"åº”ç”¨"å¿…é¡»æ‹¿åˆ°
    /// `patch.cd_key`ï¼ˆ`pre_patch` å¯¹è±¡é‡Œæ²¡æœ‰å¯†é’¥å­—æ®µï¼‰ï¼Œå› æ­¤è¿™é‡Œè¦æ±‚å¯†é’¥éžç©ºã€‚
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

        // ä¼˜å…ˆç”¨ pre_patch åˆ†å·ï¼›æ­£å¼å‘ç‰ˆåŽ pre_patch ä¼šè¢«æ’¤ä¸‹ï¼Œæ­¤æ—¶é€€å›ž patch åˆ†å·
        // ï¼ˆä¸¤è€…åœ¨å®˜æ–¹å®¢æˆ·ç«¯é‡Œèµ°çš„æ˜¯åŒä¸€æ¡"ä¸‹è½½åˆ†å·â†’7zg è§£åŽ‹"é“¾è·¯ï¼‰ã€‚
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

        // é¢„ä¸‹è½½é˜¶æ®µä¸è¦æå‰æŠŠ"å®Œæˆ"æ€æŠ›ç»™å‰ç«¯ï¼Œç­‰æ•´ä½“åº”ç”¨æˆåŠŸåŽå†å‘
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
            // å·®é‡é¢„ä¸‹è½½åŒ…ï¼ˆV2ï¼‰ï¼šåŒ…å†…æ˜¯ hpatch ç”¨çš„ `_patch` æ•°æ®ï¼Œä¸èƒ½ç›´æŽ¥é“ºè¿›æ¸¸æˆç›®å½•ã€‚
            // åˆ†å·å·²ç»ç•™å¥½ï¼Œç­‰æ­£å¼å‘ç‰ˆåŽèµ°ã€Œæ›´æ–°ã€æŒ‰æ¸…å•é€æ–‡ä»¶ä¸‹è½½å³å¯ï¼Œè¿™é‡Œç»™å‡ºå¯è¯»æç¤º
            // è€Œä¸æ˜¯æŠŠå†…éƒ¨å‰ç¼€ `DELTA_ARCHIVE:` æ³„æ¼åˆ°ç•Œé¢ä¸Šã€‚
            Err(error) if error.starts_with(ERR_DELTA_ARCHIVE) => {
                progress_callback(DownloadProgress {
                    stage: InstallStage::Error.as_str().to_string(),
                    ..Default::default()
                });
                tracing::warn!("[preload] delta archive cannot be applied directly: {error}");
                Err(
                    "This preload package is a V2 delta patch (hpatch-based) and cannot be applied directly; use Update instead"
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

    /// æ ¸å¿ƒé“¾è·¯ï¼š**åŠ å¯†åˆ†å· â†’ è§£å¯†è§£åŽ‹ â†’ åº”ç”¨**ï¼ˆé¢„ä¸‹è½½å®‰è£…ä¸Žç‰ˆæœ¬è¡¥ä¸å…±ç”¨ï¼‰ã€‚
    ///
    /// å¤çŽ°çš„å®˜æ–¹è¡Œä¸ºï¼š
    /// - åˆ†å·ä¸‹è½½åŽé€å· MD5 æ ¡éªŒï¼ˆå®˜æ–¹ `Retry times` / å¤±è´¥æ•´å·é‡ä¸‹ï¼‰ï¼›
    /// - ç”¨ `7zg.exe x -y -o"â€¦" "<åˆ†å·>" -p"<cd_key>"` ç­‰ä»·çš„è§£å¯†è§£åŽ‹ï¼ˆGames.exe `CDecompressAssist::Start`ï¼‰ï¼›
    /// - è§£åŽ‹äº§ç‰©å…ˆè½æš‚å­˜ï¼Œå†æŒ‰"æŽ§åˆ¶æ–‡ä»¶ä¸è½ç›˜ + delete_files.txt åˆ é™¤æ—§æ–‡ä»¶ + åŽŸå­æ›¿æ¢"åº”ç”¨ï¼›
    /// - æ­£å¼æ›´æ–°æ—¶ä¼šä¼˜å…ˆå¤ç”¨é¢„ä¸‹è½½æš‚å­˜é‡ŒåŒååŒ MD5 çš„åˆ†å·ï¼ˆç­‰ä»·å®˜æ–¹ `bUsePreDownloadZip`ï¼‰ã€‚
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

        // å¯å¤ç”¨çš„åˆ†å·æ¥æºï¼šæ‰€æœ‰é¢„ä¸‹è½½æš‚å­˜ç›®å½•ï¼ˆå®˜æ–¹"é¢„ä¸‹è½½äº§ç‰©åœ¨æ­£å¼æ›´æ–°æ—¶ç›´æŽ¥æ¶ˆè´¹"ï¼‰
        let reuse_dirs = self.preload_staging_dirs(install_path);

        let total_bytes: u64 = parts.iter().map(|part| part.size()).sum();
        progress_callback(DownloadProgress {
            downloaded: 0,
            total: total_bytes,
            stage: InstallStage::Downloading.as_str().to_string(),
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

        // è§£åŽ‹ï¼ˆè§£å¯†åœ¨ zip æ¡ç›®å±‚å®Œæˆï¼‰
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
            // å·®é‡åŒ…ï¼šä¿ç•™åˆ†å·ï¼ˆä¸‹æ¬¡ä»éœ€å¤ç”¨ï¼‰ï¼Œäº¤ç»™è°ƒç”¨æ–¹å›žé€€
            if !error.starts_with(ERR_DELTA_ARCHIVE) {
                let _ = fs::remove_dir_all(&staging_path);
            }
            return Err(error);
        }

        // è§£åŽ‹äº§ç‰©è‡ªæ£€ï¼šåŒ…å†… `package_files` æ˜¯å®˜æ–¹çš„"æœ¬åŒ…æ–‡ä»¶æ¸…å•"ï¼Œç”¨å®ƒå µä½"ååŒ…é“ºè¿›æ¸¸æˆç›®å½•"
        match Self::verify_archive_package_files(&extracted_dir) {
            Ok(0) => {}
            Ok(checked) => tracing::info!(
                "[archive] package_files self-check passed for {} file(s)",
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

        // åº”ç”¨ï¼ˆæŽ§åˆ¶æ–‡ä»¶ä¸è½ç›˜ + delete_files.txt + åŽŸå­æ›¿æ¢ï¼‰
        let apply_result =
            self.apply_extracted_files(&extracted_dir, Path::new(install_path), &progress_callback);
        if let Err(error) = apply_result {
            let cleanup_requested = CANCEL_CLEANUP_REQUESTED.load(Ordering::SeqCst);
            if !resume || cleanup_requested {
                let _ = fs::remove_dir_all(&staging_path);
            }
            return Err(error);
        }

        // ç”¨æœ€æ–°çš„æœåŠ¡ç«¯æ¸…å•è½ç›˜çŠ¶æ€ã€‚å®˜æ–¹è¡¥ä¸/é¢„ä¸‹è½½åŒ…å†…è‡ªå¸¦ `game_files`ï¼ˆæ–°ç‰ˆåŠ å¯†æ¸…å•ï¼Œ
        // å®žæµ‹ md5 ä¸Žè¿œç«¯ `files/game_files` ä¸€è‡´ï¼‰ï¼Œä¼˜å…ˆç”¨å®ƒï¼Œçœä¸€æ¬¡æ¸…å•ä¸‹è½½ã€‚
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

        // æˆåŠŸï¼šæ¸…æŽ‰è¡¥ä¸æš‚å­˜ä¸Žé¢„ä¸‹è½½æš‚å­˜ï¼Œå¹¶æŠŠ"é¢„ä¸‹è½½å®Œæˆ"æ ‡è®°å¤ä½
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
    /// 本地文件是否已经是该索引条目的目标状态。
    ///
    /// 判定强度按「重写代价」分档，目标是在**不牺牲正确性**的前提下少读：
    /// - **`local_path` 条目**（包内以整文件提供）：必须比 MD5。这类条目里有
    ///   实测的坑——`*.blc` 等文件跨版本**长度完全相同但内容变了**，
    ///   只比长度会把它们判成"已满足"，于是跳过搬入、留下旧文件。
    ///   这类文件通常很小（几百字节~几十 KB），全量比 MD5 的代价可以忽略。
    /// - **其它条目**：只比长度。它们的正确性由两条兜底——
    ///   补丁产物在写盘时顺带算出 MD5 与索引比对；更新后的
    ///   `verify_and_repair` 还会做一次完整校验。
    fn delta_entry_satisfied_locally(entry: &V2PatchEntry, install_dir: &Path) -> bool {
        let local = install_dir.join(&entry.name);
        let Ok(meta) = fs::metadata(&local) else {
            return false;
        };
        if meta.len() as i64 != entry.size {
            return false;
        }
        if !entry.local_path.is_empty() && !entry.md5.trim().is_empty() {
            return hg_crypto::verify_md5(&local.to_string_lossy(), &entry.md5).unwrap_or(false);
        }
        true
    }

    /// 用补丁索引估算**真正需要下载的字节数**，供进度条与界面展示使用。
    ///
    /// 只统计「本地确实缺、且本地生成不出来」的部分：能从 base + hpatch 生成的
    /// 计数是补丁自身字节数，而不是整目标文件大小。
    fn estimate_delta_download_bytes(index: &V2PatchIndex, install_path: &str) -> (u64, usize) {
        let install_dir = Path::new(install_path);
        let mut bytes = 0u64;
        let mut files = 0usize;

        for entry in &index.files {
            if Self::delta_entry_satisfied_locally(entry, install_dir) {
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

    /// 顺序拼接分卷、按需解密解出 `wanted` 里的条目（**并行**解压）。
    ///
    /// 只解出需要的条目，避免把整个包（实测 8 GiB）摊到磁盘。
    /// 并行依据：zip 各条目压缩流彼此独立，每个 worker 各自打开一份
    /// `MultipartZipReader`（`File::try_clone` 语义）+ `ZipArchive`，
    /// 因此没有共享游标。条目数量级在 500 上下、单条目最大约 300 MB。
    /// 返回 (条目数, 解出字节数)。
    fn extract_delta_entries(
        part_paths: &[PathBuf],
        cd_key: &str,
        output_dir: &Path,
        wanted: &HashSet<String>,
        deploy_workers: usize,
        progress_callback: Arc<dyn Fn(DownloadProgress) + Send + Sync>,
    ) -> Result<(usize, u64), String> {
        // 先建一次 archive，拿到索引与计划字节数
        let (indices, planned) = {
            let reader = MultipartZipReader::new(part_paths)
                .map_err(|e| format!("Open archive parts: {}", e))?;
            let mut archive =
                zip::ZipArchive::new(reader).map_err(|e| format!("Open delta archive: {}", e))?;
            let mut indices = Vec::new();
            let mut planned = 0u64;
            for i in 0..archive.len() {
                let name = archive
                    .name_for_index(i)
                    .and_then(|r| r.ok())
                    .map(|c| c.to_string())
                    .unwrap_or_default();
                if !wanted.contains(&name) {
                    continue;
                }
                // **必须用 `by_index_raw`**：补丁分卷是 WinZip AES 加密的，
                // 不带密码的 `by_index` 会直接失败，`planned` 就永远累加不上去
                // ——进度分母于是恒为 0，前端进度条卡在 0% 不动，
                // 而后台其实一直在正常解包（日志狂刷文件名）。
                // `by_index_raw` 只读中央目录里的大小，不需要解密。
                match archive.by_index_raw(i) {
                    Ok(entry) => planned = planned.saturating_add(entry.size()),
                    Err(e) => tracing::warn!(
                        "[v2] could not size archive entry {}: {}",
                        name,
                        e
                    ),
                }
                indices.push(i);
            }
            (indices, planned)
        };

        tracing::info!(
            "[v2] extracting {} entr(ies), {} bytes planned",
            indices.len(),
            planned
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
        let first_error: std::sync::Mutex<Option<String>> = std::sync::Mutex::new(None);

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
                        if first_error.lock().map(|e| e.is_some()).unwrap_or(true) {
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
                            let destination = output_dir.join(&relative);
                            if let Some(parent) = destination.parent() {
                                fs::create_dir_all(parent)
                                    .map_err(|e| format!("Create delta output dir: {}", e))?;
                            }
                            let mut out = File::create(&destination).map_err(|e| {
                                format!("Create delta output {}: {}", relative.display(), e)
                            })?;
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
                                let total_now =
                                    done.fetch_add(read as u64, Ordering::Relaxed) + read as u64;
                                progress_callback(DownloadProgress {
                                    // 解包阶段按**字节**报进度（file_count=0 让前端走
                                    // 字节分支）；随后的部署阶段才按**条目数**报。
                                    downloaded: total_now,
                                    total: planned,
                                    stage: InstallStage::Applying.as_str().to_string(),
                                    current_file: Some(name.clone()),
                                    file_index: 0,
                                    file_count: 0,
                                    verified_bytes: 0,
                                });
                            }
                            Ok(written)
                        })() {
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

        Ok((
            count.load(Ordering::Relaxed),
            done.load(Ordering::Relaxed),
        ))
    }

    /// 把解出的条目**并行**部署到安装目录。
    ///
    /// 并发安全性依据：
    /// - 每个条目写自己的 `entry.name`，互不重叠（索引内路径唯一）；
    /// - 补丁的 base 从不出现在目标集合里（实测 295 个补丁、283 个 base，
    ///   与目标集合交集为空），所以不会出现「A 正在读的 base 正被 B 覆盖」；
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
    ) -> Result<DeltaApplyStats, String> {
        let total = index.files.len();
        let workers = deploy_workers.max(1);

        // base 引用计数：同一个 base 可能被多个目标复用，归零才能删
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
        let stats = std::sync::Mutex::new(DeltaApplyStats {
            unchanged: satisfied.len(),
            ..Default::default()
        });
        let first_error: std::sync::Mutex<Option<String>> = std::sync::Mutex::new(None);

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

        std::thread::scope(|scope| {
            for _ in 0..workers {
                scope.spawn(|| loop {
                    if DOWNLOAD_CANCELLED.load(Ordering::Relaxed) {
                        return;
                    }
                    if first_error.lock().map(|e| e.is_some()).unwrap_or(true) {
                        return;
                    }
                    let position = next.fetch_add(1, Ordering::Relaxed);
                    let Some(entry) = index.files.get(position) else {
                        return;
                    };
                    // 探测阶段已确认满足，直接跳过（不再重复哈希大文件）
                    if satisfied.contains(&position) {
                        continue;
                    }

                    let outcome = Self::apply_delta_entry(entry, extract_dir, install_dir);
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
                                        if let Ok(mut s) = stats.lock() {
                                            s.reclaimed = s.reclaimed.saturating_add(reclaimed);
                                        }
                                    }
                                }
                            }
                            if let Ok(mut s) = stats.lock() {
                                match kind {
                                    DeltaEntryKind::Patched => s.patched += 1,
                                    DeltaEntryKind::Verbatim => s.verbatim += 1,
                                    DeltaEntryKind::Unchanged => s.unchanged += 1,
                                    DeltaEntryKind::Pending => s.pending += 1,
                                }
                            }
                            let completed = done.fetch_add(1, Ordering::Relaxed) + 1;
                            progress_callback(DownloadProgress {
                                downloaded: completed as u64,
                                total: total as u64,
                                stage: InstallStage::Applying.as_str().to_string(),
                                current_file: Some(entry.name.clone()),
                                file_index: completed,
                                file_count: total,
                                verified_bytes: 0,
                            });
                        }
                        Err(error) => {
                            // 只保留第一个错误，其余 worker 立刻收工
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

        let mut stats = stats.into_inner().unwrap_or_default();
        stats.deleted = Self::remove_delta_deleted_files(extract_dir, install_dir)?;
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

    /// 处理单个索引条目（并行 worker 的最小工作单元）。
    fn apply_delta_entry(
        entry: &V2PatchEntry,
        extract_dir: &Path,
        install_dir: &Path,
    ) -> Result<DeltaEntryKind, String> {
        Self::validate_path(&entry.name)?;
        let destination = install_dir.join(&entry.name);

        // 已经是目标状态：不必动它
        if Self::delta_entry_satisfied_locally(entry, install_dir) {
            return Ok(DeltaEntryKind::Unchanged);
        }

        if let Some(part) = entry.patch.first() {
            Self::apply_one_delta(entry, part, extract_dir, install_dir, &destination)?;
            return Ok(DeltaEntryKind::Patched);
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
    ) -> Result<(), String> {
        let base_path = install_dir.join(&part.base_file);
        let patch_path = extract_dir.join("vfs_files/vfs_patch").join(&part.patch);

        if !base_path.is_file() {
            return Err(format!(
                "hpatch base missing for {}: {}",
                entry.name, part.base_file
            ));
        }
        if !patch_path.is_file() {
            return Err(format!(
                "hpatch patch missing for {}: {}",
                entry.name, part.patch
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

        // hpatch 在写盘的同时算出产物 MD5，省掉再整读一遍刚写好的文件
        let (_written, actual_md5) =
            crate::utils::hpatch::apply_patch_files(&base_path, &patch_path, &temp_path)
                .map_err(|e| format!("hpatch failed for {}: {}", entry.name, e))?;

        if !entry.md5.trim().is_empty() && !actual_md5.eq_ignore_ascii_case(entry.md5.trim()) {
            let size = fs::metadata(&temp_path).map(|m| m.len()).unwrap_or(0);
            let _ = fs::remove_file(&temp_path);
            return Err(format!(
                "hpatch output md5 mismatch for {} (size {}, got {}, expected {})",
                entry.name, size, actual_md5, entry.md5
            ));
        }
        fs::rename(&temp_path, destination)
            .map_err(|e| format!("Replace patched file {}: {}", entry.name, e))?;
        Ok(())
    }

    /// 把暂存区里的整文件**搬到**目标（同卷时用 `rename`，零数据搬运）。
    ///
    /// 与 [`Self::copy_verified`] 的区别：解包产物就落在安装目录内的
    /// `launcher_tmp\<UUID>\decompress\.delta`，与最终位置**同一个卷**，
    /// 因此可以直接 `rename`——不再把这份数据整读一遍再整写一遍。
    /// 实测部署阶段要写 10.4 GiB 的「包内整文件」，逐字节复制是纯浪费；
    /// 跨卷（用户把 launcher_tmp 放到别的盘）时才回退到复制。
    ///
    /// 校验放在搬运之后做一次：`rename` 不改变内容，校验目标即可；
    /// 跨卷回退路径同样只校验最终文件，避免读两遍。
    fn move_verified(source: &Path, destination: &Path, expected_md5: &str) -> Result<(), String> {
        if !source.is_file() {
            return Err(format!("Missing archive file: {}", source.display()));
        }
        if let Some(parent) = destination.parent() {
            fs::create_dir_all(parent)
                .map_err(|e| format!("Create install dir {}: {}", parent.display(), e))?;
        }
        let temp_path = PathBuf::from(format!("{}.hgtmp", destination.display()));
        let _ = fs::remove_file(&temp_path);

        // 同卷 rename 是原子的且不搬数据；跨卷会返回错误，此时退回复制
        if fs::rename(source, &temp_path).is_err() {
            fs::copy(source, &temp_path).map_err(|e| format!("Copy {}: {}", source.display(), e))?;
            let _ = fs::remove_file(source);
        }

        let expected_len = fs::metadata(&temp_path)
            .map_err(|e| format!("Stat {}: {}", temp_path.display(), e))?
            .len();
        if !expected_md5.trim().is_empty()
            && !hg_crypto::verify_md5(&temp_path.to_string_lossy(), expected_md5).unwrap_or(false)
        {
            let _ = fs::remove_file(&temp_path);
            return Err(format!(
                "Moved file failed md5 check: {} (expected {}, got {} bytes)",
                destination.display(),
                expected_md5,
                expected_len
            ));
        }
        fs::rename(&temp_path, destination)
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
        fs::rename(&temp_path, destination)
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
            let target = install_dir.join(relative);
            if target.is_file() && fs::remove_file(&target).is_ok() {
                removed += 1;
            }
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
        let satisfied = tokio::task::spawn_blocking(move || {
            let mut set = HashSet::new();
            for (position, entry) in index_probe.files.iter().enumerate() {
                if Self::delta_entry_satisfied_locally(entry, &install_probe) {
                    set.insert(position);
                }
                // 每 64 个报一次，别把事件通道灌满
                if position % 64 == 0 {
                    probe_progress(DownloadProgress {
                        downloaded: 0,
                        total: probe_total as u64,
                        stage: InstallStage::Verifying.as_str().to_string(),
                        current_file: None,
                        file_index: position,
                        file_count: probe_total,
                        verified_bytes: position as u64,
                    });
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
        let extract_dir_task = extract_dir.clone();
        let key_task = cd_key.to_string();
        let extract_progress = progress_callback.clone();
        let extracted = tokio::task::spawn_blocking(move || {
            Self::extract_delta_entries(
                &part_paths,
                &key_task,
                &extract_dir_task,
                &wanted,
                deploy_workers,
                extract_progress,
            )
        })
        .await
        .map_err(|e| format!("Delta extraction task failed: {}", e))??;

        if DOWNLOAD_CANCELLED.load(Ordering::Relaxed) {
            let _ = fs::remove_dir_all(&staging_path);
            return Err("Download cancelled".to_string());
        }
        tracing::info!(
            "[v2] extracted {} entries ({} bytes)",
            extracted.0,
            extracted.1
        );

        // 4) 并行部署
        let apply_progress = progress_callback.clone();
        let install_for_task = install_dir.clone();
        let extract_for_task = extract_dir.clone();
        let index_for_task = index.clone();
        let stats = tokio::task::spawn_blocking(move || {
            Self::apply_delta_entries(
                &index_for_task,
                &extract_for_task,
                &install_for_task,
                &satisfied,
                deploy_workers,
                &apply_progress,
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
        let mut pending: Vec<&ManifestFile> = Vec::new();
        for entry in manifest {
            let local = install_dir.join(&entry.path);
            let Ok(meta) = fs::metadata(&local) else {
                pending.push(entry);
                continue;
            };
            if meta.len() as i64 != entry.size {
                pending.push(entry);
                continue;
            }
            let archived = extract_dir.join(&entry.path);
            if archived.is_file()
                && !hg_crypto::verify_md5(&local.to_string_lossy(), &entry.md5).unwrap_or(false)
            {
                pending.push(entry);
            }
        }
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

        for entry in &pending {
            // 先从已解出的包里拿（省流量），没有再去 CDN 取
            let archived = extract_dir.join(&entry.path);
            if archived.is_file()
                && hg_crypto::verify_md5(&archived.to_string_lossy(), &entry.md5).unwrap_or(false)
            {
                Self::copy_verified(&archived, &install_dir.join(&entry.path), &entry.md5)?;
                from_archive += 1;
                continue;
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

            join_set.spawn(async move {
                let _permit = sem
                    .acquire()
                    .await
                    .map_err(|e| format!("Semaphore: {}", e))?;
                download_single_file(&client, &url, &dest_str, &expected, counter_task, size, true)
                    .await?;
                progress_cb(DownloadProgress {
                    downloaded: 0,
                    total: total_bytes,
                    stage: InstallStage::Downloading.as_str().to_string(),
                    current_file: Some(name),
                    file_index: 0,
                    file_count: 0,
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
        Ok(pending.len())
    }

    /// ç”¨**æœªåŠ å¯†æ•´è¡¥ä¸ zip**ï¼ˆ`patch.url`ï¼‰æ›´æ–°ï¼šå·®é‡åŒ…ï¼ˆV2ï¼‰èµ°ä¸é€šæ—¶çš„å®˜æ–¹å›žé€€å½¢æ€ã€‚
    ///
    /// å®žæµ‹ä¾æ®ï¼ˆæ˜Žæ—¥æ–¹èˆŸ 79.0.0ï¼Œ`patch.url` æŒ‡å‘ 3,518,344,483 B çš„ zipï¼‰ï¼š
    /// - 3616 ä¸ªæ¡ç›®ã€**0 ä¸ªåŠ å¯†æ¡ç›®**ã€**0 ä¸ª `_patch` æ¡ç›®**ï¼Œæ¡ç›®åå°±æ˜¯æœ€ç»ˆæ¸¸æˆæ–‡ä»¶è·¯å¾„ï¼›
    /// - æŠ½æ · `config.ini` / `WebviewConfig/WebPortalSign.gryph` çš„ MD5 ä¸Žè¿œç«¯æ¸…å•é€æ¡ä¸€è‡´ï¼›
    /// - åŒ…å†…åŒæ ·å¸¦ `game_files`ï¼ˆ16 Bï¼‰ä¸Ž `package_files` ç­‰æŽ§åˆ¶æ–‡ä»¶ã€‚
    /// æ‰€ä»¥è¿™æ¡è·¯ä¸Ž"åˆ†å·è§£å¯†è§£åŽ‹"å…±ç”¨åŽåŠæ®µï¼ˆè‡ªæ£€ + æŽ§åˆ¶æ–‡ä»¶è¿‡æ»¤ + delete æ¸…å• + åŽŸå­æ›¿æ¢ï¼‰ï¼Œ
    /// åªæ˜¯å‰åŠæ®µæ¢æˆ"ä¸‹è½½ä¸€ä¸ªæ˜Žæ–‡ zip å†æ™®é€šè§£åŽ‹"ã€‚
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

        // 1) ä¸‹è½½æ•´åŒ…ï¼ˆæ–­ç‚¹ç»­ä¼  + MD5ï¼‰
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

        // 2) è§£åŽ‹ï¼ˆæ˜Žæ–‡ zipï¼Œä¸éœ€è¦å¯†ç ï¼‰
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

        // 3) è‡ªæ£€ + 4) åº”ç”¨ï¼ˆä¸Žåˆ†å·è·¯å¾„å…±ç”¨åŒä¸€å¥—é€»è¾‘ï¼‰
        match Self::verify_archive_package_files(&extracted_dir) {
            Ok(0) => {}
            Ok(checked) => tracing::info!(
                "[wholepatch] package_files self-check passed for {} file(s)",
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

        // 5) è½çŠ¶æ€ï¼ˆä¼˜å…ˆç”¨åŒ…å†… game_filesï¼‰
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

    /// è§£åŽ‹**æœªåŠ å¯†**çš„æ•´è¡¥ä¸ zipï¼ˆ`patch.url`ï¼‰ã€‚ä¸Ž `extract_encrypted_archive` çš„åŒºåˆ«åªæœ‰
    /// ä¸€å¤„ï¼šæ¡ç›®ä¸éœ€è¦å¯†ç ï¼Œä½†ä»ç„¶ä¼šæ‹’ç»å·®é‡æ¡ç›®ï¼Œé¿å…æŠŠ `_patch` æ•°æ®é“ºè¿›æ¸¸æˆç›®å½•ã€‚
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
            // zip 9ï¼š`name_for_index` è¿”å›ž `Option<ZipResult<Cow<str>>>`ï¼ˆåŒå±‚ï¼‰ã€‚
            // è¿™é‡Œåªåšå·®é‡å½¢æ€é¢„æ£€ï¼Œå¤±è´¥æ—¶ç”¨ç©ºåè·³è¿‡å³å¯ã€‚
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

    /// ä¸‹è½½åˆ†å·åˆ°æŒ‡å®šæš‚å­˜ç›®å½•ï¼šå·²å­˜åœ¨ä¸” MD5 ä¸€è‡´çš„è·³è¿‡ï¼Œèƒ½æŒ‰"åŒå + MD5"å‘½ä¸­å¤ç”¨ç›®å½•æ—¶ç›´æŽ¥æ¬è¿‡æ¥ã€‚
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

        let progress_cb_bg = progress_callback.clone();
        let db_bg = downloaded_bytes.clone();
        let fp_bg = finished_parts.clone();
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
                progress_cb_bg(DownloadProgress {
                    downloaded: db,
                    total: total_bytes,
                    stage: InstallStage::Downloading.as_str().to_string(),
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

    /// è§£åŽ‹ WinZip AES åŠ å¯†çš„åˆ†å· zipï¼ˆé¡ºåºæ‹¼æŽ¥åŽè§£å¯†ï¼‰ï¼Œäº§ç‰©è½åˆ° `output_dir`ã€‚
    ///
    /// å·®é‡å½¢æ€æ£€æµ‹ï¼šå®˜æ–¹è¡¥ä¸åŒ…æœ‰ä¸¤ç§å†…å®¹å½¢æ€â€”â€”"æœ€ç»ˆæ–‡ä»¶åŒ…"ï¼ˆè§£åŽ‹å³ç”¨ï¼‰ä¸Ž"å·®é‡åŒ…"
    /// ï¼ˆæ¡ç›®å½¢å¦‚ `vfs_files/vfs_patch/diff_<a>_<b>/xxx_patch`ï¼Œå¿…é¡»ç”± hpatch ç»“åˆæœ¬åœ° base
    /// æ–‡ä»¶æ‰“è¡¥ä¸ï¼Œè§ Patch.exe / `CPatchCotroller::DoPatch`ï¼‰ã€‚æœ¬å®žçŽ°ä¸åŒ…å« hpatchï¼Œ
    /// å› æ­¤ä¸€æ—¦å‘çŽ°å·®é‡æ¡ç›®å°±è¿”å›ž `ERR_DELTA_ARCHIVE` å‰ç¼€çš„é”™è¯¯ï¼Œäº¤ç”±è°ƒç”¨æ–¹å›žé€€åˆ°
    /// "æ¸…å•é€æ–‡ä»¶ä¸‹è½½"è·¯å¾„ï¼Œç»ä¸æŠŠ `_patch` å½“æ¸¸æˆæ–‡ä»¶é“ºè¿›å®‰è£…ç›®å½•ã€‚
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

        // ç¬¬ä¸€éï¼šç»Ÿè®¡è§£åŽ‹æ€»é‡ + å·®é‡å½¢æ€æ£€æµ‹
        let mut total_bytes = 0u64;
        let mut delta_entries = Vec::new();
        for index in 0..file_count {
            // zip 9ï¼š`name_for_index` è¿”å›ž `Option<ZipResult<Cow<str>>>`ï¼ˆåŒå±‚ï¼‰ã€‚
            // è¿™é‡Œåªåšå·®é‡å½¢æ€é¢„æ£€ï¼Œå¤±è´¥æ—¶ç”¨ç©ºåè·³è¿‡å³å¯ã€‚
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
        // `total_size` åªæ˜¯æœåŠ¡ç«¯çš„"é¢„ç•™ç©ºé—´ä¼°è®¡"ï¼ˆå®žæµ‹ 1.66Ã—~2.5Ã—ï¼‰ï¼Œä»…åœ¨æ²¡æœ‰å®žé™…æ¡ç›®æ—¶å…œåº•ï¼Œ
        // é¿å…è¿›åº¦æ¡åˆ†æ¯è™šé«˜ï¼ˆè§é€†å‘æ–‡æ¡£ Â§6.3ï¼‰ã€‚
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

    /// æŠŠè§£åŽ‹äº§ç‰©åº”ç”¨åˆ°æ¸¸æˆå®‰è£…ç›®å½•ã€‚
    ///
    /// ä¸Žå®˜æ–¹ï¼ˆGames.exe `CCopyGameFile`ï¼ŒRVA `0x00277c50` / `0x00278dc0`ï¼‰å¯¹é½çš„ä¸‰æ¡è§„åˆ™ï¼š
    /// 1. **åŒ…å†…æŽ§åˆ¶æ–‡ä»¶ä¸è½ç›˜**ï¼š`package_files` / `delete_files.txt` / `patch.json` åªç”¨äºŽé©±åŠ¨æµç¨‹ï¼Œ
    ///    å®žæµ‹å®˜æ–¹å®‰è£…ç›®å½•é‡Œä¸å­˜åœ¨å®ƒä»¬ï¼ˆ`game_files` æ˜¯æ­£å¼æ–‡ä»¶ï¼Œç…§å¸¸åº”ç”¨ï¼‰ï¼›
    /// 2. **æŒ‰ `delete_files.txt` åˆ é™¤æ—§æ–‡ä»¶**ï¼šå®˜æ–¹ä¼šæ‹¼å‡º `<ç›®å½•>\delete_files.txt` å¹¶é€æ¡åˆ é™¤ï¼›
    /// 3. **åŽŸå­æ›¿æ¢**ï¼šå…ˆå†™ `<ç›®æ ‡>.hgtmp`ï¼Œæ ¡éªŒé•¿åº¦åŽå† rename è¦†ç›–ï¼Œé¿å…åŠå†™æ–‡ä»¶ã€‚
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
        let mut copied_bytes = 0u64;
        let mut buffer = vec![0u8; 1024 * 1024];

        for (index, (relative, source_path, size)) in files.iter().enumerate() {
            if DOWNLOAD_CANCELLED.load(Ordering::Relaxed) {
                return Err("Archive installation cancelled".to_string());
            }
            let destination = install_dir.join(relative);
            if let Some(parent) = destination.parent() {
                fs::create_dir_all(parent)
                    .map_err(|e| format!("Create install directory: {}", e))?;
            }
            // åŽŸå­æ›¿æ¢ï¼šå…ˆå†™ä¸´æ—¶æ–‡ä»¶ï¼Œè½ç›˜åŽ rename è¦†ç›–ç›®æ ‡
            let temp_path = PathBuf::from(format!("{}.hgtmp", destination.display()));
            let _ = fs::remove_file(&temp_path);

            let mut source =
                File::open(source_path).map_err(|e| format!("Open extracted file: {}", e))?;
            {
                let mut output = File::create(&temp_path)
                    .map_err(|e| format!("Create install temp file: {}", e))?;
                loop {
                    if DOWNLOAD_CANCELLED.load(Ordering::Relaxed) {
                        drop(output);
                        let _ = fs::remove_file(&temp_path);
                        return Err("Archive installation cancelled".to_string());
                    }
                    let read = source
                        .read(&mut buffer)
                        .map_err(|e| format!("Read extracted file: {}", e))?;
                    if read == 0 {
                        break;
                    }
                    output
                        .write_all(&buffer[..read])
                        .map_err(|e| format!("Write installed file: {}", e))?;
                    copied_bytes = copied_bytes.saturating_add(read as u64);
                    progress_callback(DownloadProgress {
                        downloaded: copied_bytes,
                        total: total_bytes,
                        stage: InstallStage::Applying.as_str().to_string(),
                        current_file: Some(relative.to_string_lossy().to_string()),
                        file_index: index,
                        file_count: files.len(),
                        verified_bytes: 0,
                    });
                }
                output
                    .flush()
                    .map_err(|e| format!("Flush installed file: {}", e))?;
            }

            let written = fs::metadata(&temp_path)
                .map(|m| m.len())
                .unwrap_or(u64::MAX);
            if written != *size {
                let _ = fs::remove_file(&temp_path);
                return Err(format!(
                    "Applied file size mismatch for {}: expected {}, got {}",
                    relative.display(),
                    size,
                    written
                ));
            }
            fs::rename(&temp_path, &destination)
                .map_err(|e| format!("Replace installed file {}: {}", relative.display(), e))?;
        }

        self.remove_deleted_files(extracted_dir, install_dir)?;
        Ok(())
    }

    /// æŒ‰åŒ…å†… `delete_files.txt` åˆ é™¤å®‰è£…ç›®å½•é‡Œçš„æ—§æ–‡ä»¶ï¼ˆå®˜æ–¹ `CCopyGameFile` çš„è¡Œä¸ºï¼‰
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
            let target = install_dir.join(relative);
            if target.is_file() {
                match fs::remove_file(&target) {
                    Ok(()) => removed += 1,
                    Err(e) => {
                        tracing::warn!("[apply] Failed to delete {}: {}", target.display(), e)
                    }
                }
            } else if target.is_dir() {
                skipped += 1;
            }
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

    /// è¯»å–åŒ…å†…è‡ªå¸¦çš„æ–°ç‰ˆæ¸…å•ï¼ˆ`game_files`ï¼Œå›ºå®š AES-256-CBC åŠ å¯†çš„ NDJSONï¼‰ã€‚
    ///
    /// å®˜æ–¹è¡¥ä¸/é¢„ä¸‹è½½åŒ…éƒ½ä¼šå¸¦ä¸Šå®ƒï¼ˆä¸Žè¿œç«¯ `files/game_files` å†…å®¹ä¸€è‡´ï¼‰ï¼›è§£ä¸å¼€æˆ–è§£æžå¤±è´¥æ—¶
    /// è¿”å›ž `None`ï¼Œç”±è°ƒç”¨æ–¹å›žé€€åˆ°è¿œç«¯æ¸…å•ã€‚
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

    /// ç”¨åŒ…å†… `package_files` æ ¡éªŒè§£åŽ‹äº§ç‰©ã€‚
    ///
    /// é€†å‘ä¾æ®ï¼šå®˜æ–¹è¡¥ä¸/é¢„ä¸‹è½½åŒ…å†…åŒæ—¶å¸¦ `game_files`ï¼ˆæ–°ç‰ˆæ¸…å•ï¼‰ä¸Ž `package_files`
    /// ï¼ˆ**æœ¬åŒ…æ–‡ä»¶æ¸…å•**ï¼ŒåŒæ ·æ˜¯"å›ºå®š AES-256-CBC åŠ å¯†çš„ NDJSON"ï¼›å®žæµ‹æœ¬æœºé˜¿ç±³å¨…å®‰è£…ç›®å½•
    /// é‡Œé‚£ä»½ 510,176 å­—èŠ‚ / 3115 æ¡ï¼Œè§£å¯†åŽå³ `{"path","md5","size"}` è¡Œï¼‰ã€‚
    /// è¿™é‡Œåªæ ¡éªŒ"è§£åŽ‹ç›®å½•é‡Œç¡®å®žå­˜åœ¨"çš„æ¡ç›®ï¼šä¸åŒ¹é…è¯´æ˜ŽåŒ…æœ¬èº«æŸåï¼Œå®å¯ä¸é“ºï¼›
    /// ä¸åœ¨åŒ…å†…çš„æ¡ç›®ï¼ˆå±žå…¶å®ƒåˆ†å·ï¼‰ç›´æŽ¥è·³è¿‡ï¼Œé¿å…è¯¯æŠ¥ã€‚
    fn verify_archive_package_files(extracted_dir: &Path) -> Result<usize, String> {
        let path = extracted_dir.join("package_files");
        if !path.is_file() {
            return Ok(0);
        }
        let bytes = fs::read(&path).map_err(|e| format!("Read package_files: {}", e))?;
        let text = match hg_crypto::decrypt_bytes_to_string(&bytes) {
            Ok(text) => text,
            // å°‘æ•°å½¢æ€å¯èƒ½æ˜¯æ˜Žæ–‡æ¸…å•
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

    /// ä»Žåˆ†å· URL æŽ¨æ–­æœ¬åœ°æ–‡ä»¶åï¼ˆåŽ»æŽ‰æŸ¥è¯¢ä¸²ï¼‰ï¼›æ–‡ä»¶åéžæ³•æ—¶å›žé€€ä¸º part_###.zip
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

    /// æ¸…ç†å…¨éƒ¨é¢„ä¸‹è½½ staging ç›®å½•
    fn cleanup_preload_staging(&self, install_path: &str) {
        for dir in self.preload_staging_dirs(install_path) {
            let _ = fs::remove_dir_all(dir);
        }
    }

    /// ä¿å­˜ payload çŠ¶æ€åˆ°æ–‡ä»¶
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

        // åŽŸå­å†™å…¥ï¼šå…ˆå†™ä¸´æ—¶æ–‡ä»¶ï¼Œå†é‡å‘½å
        let tmp_file = state_file.with_extension("json.tmp");
        fs::write(&tmp_file, &json).map_err(|e| format!("Write state: {}", e))?;
        fs::rename(&tmp_file, &state_file).map_err(|e| format!("Rename state: {}", e))?;

        Ok(())
    }

    /// è¯»å– payload çŠ¶æ€ï¼ˆåŒæ­¥ç‰ˆæœ¬ï¼Œä¾›å†…éƒ¨ä½¿ç”¨ï¼‰
    fn load_payload_state(&self, channel: &GameChannel) -> Option<PayloadState> {
        let state_dir = crate::utils::paths::app_data_dir().ok()?.join("game_state");
        let state_file = state_dir.join(format!("{}.json", channel.as_str()));
        let content = fs::read_to_string(&state_file).ok()?;
        serde_json::from_str(&content).ok()
    }

    /// è¯»å– payload çŠ¶æ€ï¼ˆå¼‚æ­¥ç‰ˆæœ¬ï¼Œä¾›å¤–éƒ¨ä½¿ç”¨ï¼‰
    pub async fn get_payload_state(&self, channel: &GameChannel) -> Option<PayloadState> {
        self.load_payload_state(channel)
    }

    /// ä¿å­˜é¢„ä¸‹è½½çŠ¶æ€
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

    /// é€šç”¨ batch_proxy è¯·æ±‚ï¼ˆweb APIï¼‰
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

    /// èŽ·å– Banner åˆ—è¡¨
    pub async fn get_banners(&self, channel: &GameChannel) -> Result<Vec<BannerItem>, String> {
        let mut parts = self.fetch_notice_parts(channel, &["get_banner"]).await?;

        // è¯¥æ¸ é“æ²¡æœ‰ Banner æ—¶ç”¨å›žè½æ¸ é“ï¼ˆå®˜æœ / å›½é™…æœï¼‰çš„è¡¥ä¸Šã€‚
        if parts.banners.is_empty() {
            if let Some(fallback) = channel.notice_fallback_channel() {
                if let Ok(fb) = self.fetch_notice_parts(&fallback, &["get_banner"]).await {
                    parts.banners = fb.banners;
                }
            }
        }

        Ok(parts.banners)
    }

    /// èŽ·å–å…¬å‘Šåˆ—è¡¨
    pub async fn get_announcements(
        &self,
        channel: &GameChannel,
    ) -> Result<Vec<AnnouncementItem>, String> {
        let mut parts = self
            .fetch_notice_parts(channel, &["get_announcement"])
            .await?;

        // è¯¥æ¸ é“æ²¡æœ‰å…¬å‘Šæ—¶ç”¨å›žè½æ¸ é“ï¼ˆå®˜æœ / å›½é™…æœï¼‰çš„è¡¥ä¸Šã€‚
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

    /// èŽ·å–å¯åŠ¨å™¨å…¬å‘Šå†…å®¹ï¼ˆBanner + å…¬å‘Šåˆå¹¶è¿”å›žï¼‰
    async fn batch_proxy_web_raw(
        &self,
        channel: &GameChannel,
        proxy_reqs: serde_json::Value,
    ) -> Result<serde_json::Value, String> {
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

        let raw: serde_json::Value = serde_json::from_str(&text)
            .map_err(|e| format!("Failed to parse web API response: {}", e))?;

        Ok(raw)
    }

    /// èŽ·å–å¯åŠ¨å™¨å…¬å‘Šå†…å®¹ï¼ˆBanner + å…¬å‘Š + å³ä¾§æ ï¼‰
    ///
    /// ä¸‰é¡¹å†…å®¹å„è‡ªç‹¬ç«‹å›žè½ï¼šæŸæ¸ é“æ‹¿ä¸åˆ°å…¬å‘Šå°±ç”¨å®˜æœï¼ˆå›½é™…æœæ¸ é“ç”¨ Globalï¼‰çš„ï¼Œ
    /// æ‹¿ä¸åˆ°å³ä¾§æ åŒç†â€”â€”çº¿ä¸Š B æœä¸‰é¡¹å…¨ç©ºã€å®˜æœä¸‰é¡¹é½å…¨ã€‚
    pub async fn get_notice_content(
        &self,
        channel: &GameChannel,
    ) -> Result<LauncherNoticeContent, String> {
        let mut parts = self
            .fetch_notice_parts(channel, &["get_banner", "get_announcement", "get_sidebar"])
            .await?;

        // è¯¥æ¸ é“ç¼ºå“ªä¸€é¡¹ï¼Œå°±ç”¨å›žè½æ¸ é“è¡¥å“ªä¸€é¡¹ã€‚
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

    /// ä¸€æ¬¡ `web/batch_proxy` è¯·æ±‚æ‹‰å–æŒ‡å®šçš„å…¬å‘Šç±»å†…å®¹ã€‚
    ///
    /// `kinds` å–æŽ¥å£çš„å®Œæ•´ kind åï¼ˆ`get_banner` / `get_announcement` / `get_sidebar`ï¼‰ï¼Œ
    /// è¯·æ±‚ä½“é‡Œçš„é”®æ˜¯ `<kind>_req`ï¼ˆå¦‚ `get_banner_req`ï¼‰ã€‚
    ///
    /// å‚æ•°ç›´æŽ¥ç”¨æ¸ é“è‡ªå·±çš„ appcode/channel/sub_channelï¼Œ**ä¸åš**ä»»ä½•é¢„å…ˆæ›¿æ¢ï¼š
    /// å›žè½ç”±è°ƒç”¨æ–¹åœ¨æ‹¿åˆ°ç©ºç»“æžœåŽå†³å®šï¼Œé¿å…"B æœ"è¿™ç§ç¡¬æ›¿æ¢æŠŠå®˜æœå†…å®¹åŽŸæ ·é¡¶æŽ‰
    /// ï¼ˆå®˜æ–¹ B æœæœ¬æ¥å°±ä¸Žå®˜æœåŒå†…å®¹ï¼Œè¡Œä¸ºä¸€è‡´ï¼›ä½†æ˜Žæ—¥æ–¹èˆŸ B æœ appcode ç›¸åŒã€
    /// channel ä¸åŒï¼Œç¡¬æ›¿æ¢ä¼šä¸¢æŽ‰è¯¥æ¸ é“çœŸæ­£ç‹¬æœ‰çš„æ•°æ®ï¼‰ã€‚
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

    /// ä»Ž `batch_proxy` çš„åŽŸå§‹å“åº”é‡Œè§£æžå‡º Banner / å…¬å‘Š / å³ä¾§æ ä¸‰é¡¹ã€‚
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

    /// è§£æž `get_sidebar_rsp`ï¼šæŠŠã€Œæ¡ç›®è‡ªèº«ã€ä¸Žã€Œsidebar_labels[0]ã€ä¸¤å¤„é“¾æŽ¥åˆå¹¶æˆæ‰å¹³åˆ—è¡¨ã€‚
    ///
    /// å®˜æ–¹æ•°æ®ä¸ä¸€è‡´ï¼šç¤¾åª’æ¡ç›®æŠŠåœ°å€æ”¾åœ¨ `pic.url`ï¼ˆäºŒç»´ç ï¼‰+ `jump_url`ï¼Œ
    /// è€Œ `CS` è¿™ç±»æ¡ç›® `pic` ä¸º nullã€åœ°å€åªåœ¨ `sidebar_labels[0].jump_url`ã€‚
    /// ä¾§è¾¹æ è§£æžå¤±è´¥ä¸å½±å“å…¬å‘Šä¸»æµç¨‹ï¼Œæ•…æ•´ä½“å¤±è´¥æ—¶è¿”å›žç©ºåˆ—è¡¨ã€‚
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

                // é“¾æŽ¥ã€äºŒç»´ç ä¸Žæ–‡æ¡ˆéƒ½ä¼˜å…ˆå–æ¡ç›®è‡ªèº«ï¼Œç¼ºå¤±æ—¶å›žé€€åˆ°ç¬¬ä¸€æ¡ labelï¼ˆCS å³å±žæ­¤ç±»ï¼‰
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

    /// èŽ·å–å¯åŠ¨å™¨èƒŒæ™¯åª’ä½“ï¼ˆå›¾ç‰‡æˆ–è§†é¢‘ï¼‰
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

                    // æŽ¥å£æŠŠå›¾ç‰‡å’Œè§†é¢‘æ”¾åœ¨åŒä¸€æ¡å“åº”é‡Œï¼Œä¸¤è€…éƒ½è¿”å›žç»™å‰ç«¯ï¼Œ
                    // ç”±å‰ç«¯æ ¹æ®ç”¨æˆ·è®¾ç½®é€‰æ‹©å±•ç¤ºå›¾ç‰‡è¿˜æ˜¯è§†é¢‘
                    let (image_url, video_url) = if url_is_video {
                        // url æœ¬èº«å°±æ˜¯è§†é¢‘ï¼Œå¦ä¸€ä¸ªå­—æ®µè‹¥æ˜¯å›¾ç‰‡åˆ™ä½œä¸ºå›¾ç‰‡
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

    /// åˆ¤æ–­ URL çš„åª’ä½“ç±»åž‹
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

    /// åˆ‡æ¢æ¸¸æˆæ¸ é“ï¼ˆ5é˜¶æ®µæµç¨‹ï¼‰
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

        // å¤±è´¥/å–æ¶ˆçš„**ç»ˆæ€äº‹ä»¶**ï¼šå‰ç«¯é  `phase === "error"` æ‰ä¼šæŠŠæŒ‰é’®ä»Žã€Œåˆ‡æ¢ä¸­ã€
        // å¤ä½ï¼ˆ`localActiveOp` åªåœ¨æ”¶åˆ°ç»ˆæ€æˆ–ç»„ä»¶é‡æŒ‚æ—¶æ¸…ç©ºï¼‰ï¼Œåªè¿”å›ž `Err` ä¼šè®©
        // ç•Œé¢æ°¸è¿œå¡åœ¨åˆ‡æ¢ä¸­ã€‚æ‰€æœ‰å¤±è´¥è·¯å¾„å¿…é¡»å…ˆèµ°è¿™é‡Œå† `return Err`ã€‚
        // è¿›ç¨‹é¢„æ£€ï¼ˆPhase 0ï¼‰å‘ç”Ÿåœ¨ `set_active_operation` ä¹‹å‰ï¼Œå‰ç«¯è¿˜æ²¡è¿›åˆ‡æ¢æ€ï¼Œ
        // ä¸éœ€è¦å‘ç»ˆæ€ã€‚
        let emit_terminal = |phase: &str| {
            emit(phase, 0, 0, None, 0, 0);
        };

        // ===== Phase 0: æ¸¸æˆè¿›ç¨‹é¢„æ£€ =====
        // ä¸¤ä¸ªæ¸ é“çš„æ¸¸æˆè¿›ç¨‹åŒåï¼ˆ`Arknights.exe` / `Endfield.exe`ï¼‰ï¼Œæ¸ é“å‚æ•°å–å“ªä¸ª
        // éƒ½ä¸€æ ·ã€‚æ–‡ä»¶è¢«æ¸¸æˆæˆ–å…¶ä¼´ç”Ÿç»„ä»¶ï¼ˆAntiCheatExpertã€å¯åŠ¨å™¨ WebView ç­‰ï¼‰å ç”¨æ—¶
        // Phase 4 çš„è¦†ç›–å†™å…¥ä¼šæ‹¿åˆ° os error 32ï¼Œæ‰€ä»¥è¿›ä»»ä½•é˜¶æ®µå‰å…ˆæ‹¦ä½ã€‚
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

        // å¤‡ä»½èŒƒå›´ = å°†è¢«åˆ é™¤çš„æ–‡ä»¶ + å°†è¢«è¦†ç›–ä¸”æœ¬åœ°å­˜åœ¨çš„ MD5 å·®å¼‚æ–‡ä»¶ã€‚
        // åŽè€…è®©åå‘åˆ‡æ¢èƒ½å‘½ä¸­ Phase 2 çš„ã€ŒReusing backupã€å¿«é€Ÿè·¯å¾„ï¼š
        // å®˜â†”B æ¥å›žåˆ‡æ—¶ï¼Œ520 MB çš„å…±æœ‰å·®å¼‚æ–‡ä»¶ä¸å†éœ€è¦é‡æ–°ä¸‹è½½ã€‚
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

/// åŽŸå­åœ°å›žé€€å·²ç´¯è®¡çš„ä¸‹è½½è¿›åº¦ï¼ˆé¿å…å¹¶å‘ä»»åŠ¡ä¸‹æº¢ï¼‰ã€‚
/// Rust 1.99 èµ· `fetch_update` å¼ƒç”¨ï¼Œæ›´å `try_update`ã€‚
fn subtract_download_progress(counter: &AtomicU64, bytes: u64) {
    let _ = counter.try_update(Ordering::Relaxed, Ordering::Relaxed, |value| {
        Some(value.saturating_sub(bytes))
    });
}

/// å•æ–‡ä»¶ä¸‹è½½+éªŒè¯ï¼ˆä¾›å¹¶å‘ä¸‹è½½ä½¿ç”¨ï¼‰
/// - æµå¼ MD5 æ ¡éªŒï¼Œé¿å…æŠŠå¤§æ–‡ä»¶æ•´ä½“è¯»å…¥å†…å­˜
/// - æ–­ç‚¹ç»­ä¼ ï¼š`resume` ä¸ºçœŸæ—¶ä¿ç•™ `.download` åˆ†ç‰‡å¹¶æŒ‰ Range ç»§ç»­
/// - æœ€å¤šé‡è¯• 3 æ¬¡ï¼ŒæœŸé—´ä¿ç•™å·²å†™å…¥çš„åˆ†ç‰‡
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
        // ä¸Šæ¬¡å·²å®Œæ•´ä¸‹è½½ä½†æœªåŠé‡å‘½åï¼šæ ¡éªŒé€šè¿‡åŽç›´æŽ¥æ”¹åï¼Œä¸å†é‡æ–°ä¸‹è½½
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
        // é•¿åº¦è¶…è¿‡é¢„æœŸè¯´æ˜Žæ˜¯æ—§æ•°æ®çš„æ®‹ç•™ï¼Œç›´æŽ¥ä¸¢å¼ƒ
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
            Ok(Some(bytes)) => {
                // 分片已写盘并改名，仍需做最终 MD5 校验
                let verified = expected_md5.is_empty()
                    || hg_crypto::verify_md5(dest_path, expected_md5).unwrap_or(false);
                if verified {
                    tracing::info!("[slice] OK: {} ({} bytes)", dest_path, bytes);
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
    // æœ¬æ¬¡è°ƒç”¨ç´¯è®¡å†™å…¥ dl_bytes çš„å­—èŠ‚æ•°ï¼Œé‡è¯•å‰å›žé€€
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
                    // æœåŠ¡ç«¯å¿½ç•¥ Rangeï¼šä¸¢å¼ƒæ—§å‰ç¼€ï¼Œé¿å…è¿›åº¦é‡å¤ç´¯è®¡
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

                // æµå¼ MD5 æ ¡éªŒï¼Œé¿å…å¤§æ–‡ä»¶å ç”¨å¤§é‡å†…å­˜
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

    /// å›žè½æ¸ é“çš„æ˜ å°„å…³ç³»ï¼ˆB æœ â†’ å®˜æœã€GooglePlay â†’ Globalï¼Œä¸»æ¸ é“ä¸å›žè½ï¼‰ã€‚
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

    /// çœŸå®žæŽ¥å£è”è°ƒï¼šB æœå…¬å‘Šä¸‰é¡¹å…¨ç©ºï¼Œå›žè½åŽåº”æ‹¿åˆ°å®˜æœå†…å®¹ã€‚
    ///
    /// è¿™æ¡æµ‹è¯•æ‰“çš„æ˜¯çº¿ä¸Š `web/batch_proxy`ï¼ŒéªŒè¯ã€ŒB æœ â†’ å®˜æœã€çš„å›žè½çœŸçš„ç”Ÿæ•ˆã€‚
    #[tokio::test]
    async fn bilibili_channel_falls_back_to_official() {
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
            "å®˜æœå…¬å‘Šä¸åº”ä¸ºç©ºï¼Œå¦åˆ™æ— æ³•éªŒè¯å›žè½"
        );
        assert!(
            !official.sidebars.is_empty(),
            "å®˜æœå³ä¾§æ ä¸åº”ä¸ºç©ºï¼Œå¦åˆ™æ— æ³•éªŒè¯å›žè½"
        );
        assert_eq!(
            bili.announcements.len(),
            official.announcements.len(),
            "B æœå…¬å‘Šåº”å›žè½åˆ°å®˜æœ"
        );
        assert_eq!(
            bili.sidebars.len(),
            official.sidebars.len(),
            "B æœå³ä¾§æ åº”å›žè½åˆ°å®˜æœ"
        );
        assert_eq!(
            bili.banners.len(),
            official.banners.len(),
            "B æœ Banner åº”å›žè½åˆ°å®˜æœ"
        );
    }

    /// çœŸå®žæŽ¥å£è”è°ƒï¼š`get_banners` / `get_announcements` å•ç‹¬èµ°æ—¶ä¹Ÿè¦èƒ½å›žè½ã€‚
    #[tokio::test]
    async fn single_kind_endpoints_fall_back() {
        let svc = GameLauncherService::new();

        let bili_banners = svc
            .get_banners(&GameChannel::ArknightsBilibili)
            .await
            .expect("bilibili banners");
        let official_banners = svc
            .get_banners(&GameChannel::Arknights)
            .await
            .expect("official banners");

        assert!(!bili_banners.is_empty(), "B æœ Banner åº”å›žè½åˆ°å®˜æœ");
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
            "ç»ˆæœ«åœ° B æœå…¬å‘Šåº”å›žè½åˆ°å®˜æœ"
        );
        assert_eq!(bili_ann.len(), official_ann.len());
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
    #[test]
    fn official_paths_layout() {
        let base = r"E:\Endfield Game";
        let uuid = "24dab91fe61d1e55938b25b74963cbc5";
        assert_eq!(
            launcher_tmp_root(base),
            PathBuf::from(r"E:\Endfield Game\launcher_tmp")
        );
        assert_eq!(
            official_preload_dir(base, uuid),
            PathBuf::from(
                r"E:\Endfield Game\launcher_tmp\24dab91fe61d1e55938b25b74963cbc5\preload"
            )
        );
        assert_eq!(
            official_decompress_dir(base, uuid),
            PathBuf::from(
                r"E:\Endfield Game\launcher_tmp\24dab91fe61d1e55938b25b74963cbc5\decompress"
            )
        );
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
