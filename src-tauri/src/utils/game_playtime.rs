//! 游戏运行时长统计。
//!
//! 只在 EndProtocol 自身运行期间统计：后台每 [`POLL_SECONDS`] 秒探测一次游戏进程，
//! 进程出现即开始一段会话，进程消失即把这段时间累加到该游戏的总时长并落盘。
//!
//! **两个游戏各计各的**：终末地（`Endfield.exe`）与明日方舟（`Arknights.exe`）
//! 各自一条会话、各自一个总数键。同时开着两个游戏时分别累加，互不影响；
//! 关掉终末地不会把明日方舟的那段时长截断。
//!
//! 边界约定：
//! - 软件启动时游戏已在运行 → 从软件启动时刻开始计时；
//! - 软件退出时游戏仍在运行 → 计到退出时刻（[`finalize`]）；
//! - 运行中每累积 [`FOLD_SECONDS`] 秒把已过去的时长折入总数并落盘，进程被强杀也只丢少量时长。

use std::collections::BTreeMap;
use std::sync::{Arc, Mutex as StdMutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::Serialize;

use crate::services::config_service::ConfigService;

/// 终末地累计总时长在 `app_config.json` 中的键（单位：秒）。
///
/// 沿用历史键名：升级前的用户把「两个游戏合计」记在这个键下，迁移后归给终末地，
/// 老配置因此不需要额外迁移步骤。
pub const TOTAL_SECONDS_KEY: &str = "game_playtime_total_seconds";

/// 明日方舟累计总时长在 `app_config.json` 中的键（单位：秒）。
pub const ARKNIGHTS_TOTAL_SECONDS_KEY: &str = "game_playtime_total_seconds_arknights";

/// 进程探测间隔（秒）。
const POLL_SECONDS: u64 = 5;

/// 运行中每累积多久把已过去的时长折入总数并落盘（秒）。
const FOLD_SECONDS: u64 = 60;

/// 统计口径里的「游戏」维度：一个游戏一个进程名、一个总时长键。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PlaytimeGame {
    /// 《明日方舟：终末地》
    Endfield,
    /// 《明日方舟》
    Arknights,
}

/// 两个游戏在内部数组里的固定顺序（下标即 [`PlaytimeGame::index`]）。
const GAMES: [PlaytimeGame; 2] = [PlaytimeGame::Endfield, PlaytimeGame::Arknights];

impl PlaytimeGame {
    /// 与前端 `LauncherGame` 一致的游戏标识：`endfield` / `arknights`。
    pub fn id(self) -> &'static str {
        match self {
            PlaytimeGame::Endfield => "endfield",
            PlaytimeGame::Arknights => "arknights",
        }
    }

    /// 解析前端/命令行传来的游戏标识（大小写不敏感）；认不出时返回 `None`。
    pub fn parse(value: &str) -> Option<Self> {
        match value.to_ascii_lowercase().as_str() {
            "endfield" | "终末地" => Some(PlaytimeGame::Endfield),
            "arknights" | "ak" | "明日方舟" => Some(PlaytimeGame::Arknights),
            _ => None,
        }
    }

    /// 该游戏累计总时长在 `app_config.json` 中的键。
    fn total_key(self) -> &'static str {
        match self {
            PlaytimeGame::Endfield => TOTAL_SECONDS_KEY,
            PlaytimeGame::Arknights => ARKNIGHTS_TOTAL_SECONDS_KEY,
        }
    }

    /// 该游戏的进程名（两个游戏不同，这正是必须分开探测的原因）。
    fn process_name(self) -> &'static str {
        match self {
            PlaytimeGame::Endfield => "Endfield.exe",
            PlaytimeGame::Arknights => "Arknights.exe",
        }
    }

    /// 在 `Inner::trackers` 里的下标。
    fn index(self) -> usize {
        match self {
            PlaytimeGame::Endfield => 0,
            PlaytimeGame::Arknights => 1,
        }
    }
}

/// 返回给前端的运行时长快照（**单个游戏**）。
#[derive(Debug, Clone, Serialize)]
pub struct GamePlaytime {
    /// 所属游戏：`endfield` / `arknights` 或插件游戏 id（如 `honkai-star-rail`）
    pub game: String,
    /// 该游戏已累计的总时长（不含当前正在进行的会话），单位秒。
    pub total_seconds: u64,
    /// 该游戏当前会话已运行的时长（未运行时为 0），单位秒。
    pub session_seconds: u64,
    /// 该游戏的进程当前是否在运行。
    pub running: bool,
}

/// 单个游戏的计时状态。
struct Tracker {
    total_seconds: u64,
    session_start: Option<u64>,
    running: bool,
    first_poll: bool,
}

impl Tracker {
    fn new() -> Self {
        Self {
            total_seconds: 0,
            session_start: None,
            running: false,
            first_poll: true,
        }
    }
}

/// 插件注册的动态游戏计时条目（如星穹铁道 `honkai-star-rail` → `StarRail.exe`）。
struct DynamicEntry {
    process_name: String,
    total_key: String,
    tracker: Tracker,
}

/// 动态游戏计时器最多同时注册的条目数，避免异常参数撑大内存与每轮进程枚举。
const MAX_DYNAMIC_GAMES: usize = 32;

struct Inner {
    /// 按 [`PlaytimeGame::index`] 排列，两个游戏互不影响。
    trackers: [Tracker; 2],
    /// 插件游戏动态计时器，按游戏 id 隔离，互不干扰。
    dynamic: BTreeMap<String, DynamicEntry>,
    app_start: u64,
}

static STATE: OnceLock<StdMutex<Inner>> = OnceLock::new();
static CONFIG: OnceLock<Arc<StdMutex<ConfigService>>> = OnceLock::new();

fn state() -> &'static StdMutex<Inner> {
    STATE.get_or_init(|| {
        StdMutex::new(Inner {
            trackers: [Tracker::new(), Tracker::new()],
            dynamic: BTreeMap::new(),
            app_start: 0,
        })
    })
}

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs())
        .unwrap_or(0)
}

/// 载入已保存的两个游戏总时长并启动后台探测。应在应用 setup 阶段调用一次。
pub fn init(config_service: Arc<StdMutex<ConfigService>>) {
    let totals = GAMES.map(|game| {
        config_service
            .lock()
            .ok()
            .and_then(|config| config.get::<u64>(game.total_key()))
            .unwrap_or(0)
    });

    let mut inner = state().lock().unwrap_or_else(|e| e.into_inner());
    for (tracker, total) in inner.trackers.iter_mut().zip(totals) {
        *tracker = Tracker::new();
        tracker.total_seconds = total;
    }
    inner.app_start = now_secs();
    drop(inner);

    let _ = CONFIG.set(config_service);
    tauri::async_runtime::spawn(poll_loop());
}

async fn poll_loop() {
    loop {
        // 逐游戏独立探测：两个进程可以同时在跑，两段会话各自计时。
        // 两次探测并发发出，一轮的总耗时仍是「一次快照」的量级。
        let (endfield, arknights) = tokio::join!(
            crate::utils::process::is_process_running(PlaytimeGame::Endfield.process_name()),
            crate::utils::process::is_process_running(PlaytimeGame::Arknights.process_name()),
        );
        // 锁在 `update` 内释放，落盘放在锁外：写配置文件不得阻塞另一游戏的快照查询。
        for (game, running) in [
            (PlaytimeGame::Endfield, endfield),
            (PlaytimeGame::Arknights, arknights),
        ] {
            if let Some(total) = update(game, running) {
                persist(game, total);
            }
        }

        // 插件游戏：只在有面板查询并注册过进程名后才探测，切换页面不丢会话。
        let dynamic_specs: Vec<(String, String)> = {
            let inner = state().lock().unwrap_or_else(|e| e.into_inner());
            inner
                .dynamic
                .iter()
                .map(|(id, entry)| (id.clone(), entry.process_name.clone()))
                .collect()
        };
        for (id, process_name) in dynamic_specs {
            let running =
                crate::utils::process::is_process_running(&process_name).await;
            if let Some((key, total)) = update_dynamic(&id, running) {
                persist_key(&key, &id, total);
            }
        }
        tokio::time::sleep(Duration::from_secs(POLL_SECONDS)).await;
    }
}

/// 推进**内置单个游戏**的计时状态。
///
/// 需要落盘时返回该游戏的新总数；调用方在**释放状态锁之后**再 [`persist`]，
/// 否则一次写 `app_config.json` 的磁盘 I/O 会卡住另一个游戏的 `snapshot`（IPC 查询）。
fn update(game: PlaytimeGame, running: bool) -> Option<u64> {
    let now = now_secs();
    let mut inner = state().lock().unwrap_or_else(|e| e.into_inner());
    let app_start = inner.app_start;
    let tracker = &mut inner.trackers[game.index()];
    advance(game.id(), tracker, running, now, app_start)
}

/// 推进插件动态游戏计时；返回 `Some((配置键, 新总数))` 供锁外落盘。
fn update_dynamic(id: &str, running: bool) -> Option<(String, u64)> {
    let now = now_secs();
    let mut inner = state().lock().unwrap_or_else(|e| e.into_inner());
    let entry = inner.dynamic.get_mut(id)?;
    advance(id, &mut entry.tracker, running, now, now)
        .map(|total| (entry.total_key.clone(), total))
}

/// 单步推进的纯函数：`now` / `app_start` 由调用方给出，便于测试。
fn advance(
    game_id: &str,
    tracker: &mut Tracker,
    running: bool,
    now: u64,
    app_start: u64,
) -> Option<u64> {
    // 会话开始：首次探测到运行（软件启动时游戏已在运行）从软件启动时刻算起，否则从此刻算起
    if running && !tracker.running {
        tracker.session_start = Some(if tracker.first_poll { app_start } else { now });
        tracker.running = true;
        tracker.first_poll = false;
        tracing::info!("[playtime] {} session started", game_id);
        return None;
    }

    // 会话结束：累加本段时长，交由调用方落盘
    if !running && tracker.running {
        if let Some(start) = tracker.session_start.take() {
            tracker.total_seconds = tracker
                .total_seconds
                .saturating_add(now.saturating_sub(start));
        }
        tracker.running = false;
        tracker.first_poll = false;
        tracing::info!(
            "[playtime] {} session ended, total={}s",
            game_id,
            tracker.total_seconds
        );
        return Some(tracker.total_seconds);
    }

    tracker.first_poll = false;

    // 运行中：定期折叠已过去的时长，避免进程被强杀丢失整段时长
    if running {
        if let Some(start) = tracker.session_start {
            let elapsed = now.saturating_sub(start);
            if elapsed >= FOLD_SECONDS {
                tracker.total_seconds = tracker.total_seconds.saturating_add(elapsed);
                tracker.session_start = Some(now);
                return Some(tracker.total_seconds);
            }
        }
    }
    None
}

/// 返回某个游戏的运行时长快照（供前端展示）。
pub fn snapshot(game: PlaytimeGame) -> GamePlaytime {
    snapshot_at(game, now_secs())
}

fn snapshot_at(game: PlaytimeGame, now: u64) -> GamePlaytime {
    let inner = state().lock().unwrap_or_else(|e| e.into_inner());
    snapshot_of(game.id(), &inner.trackers[game.index()], now)
}

fn snapshot_of(game_id: &str, tracker: &Tracker, now: u64) -> GamePlaytime {
    let session_seconds = if tracker.running {
        tracker
            .session_start
            .map(|start| now.saturating_sub(start))
            .unwrap_or(0)
    } else {
        0
    };
    GamePlaytime {
        game: game_id.to_string(),
        total_seconds: tracker.total_seconds,
        session_seconds,
        running: tracker.running,
    }
}

fn is_valid_plugin_game_id(game_id: &str) -> bool {
    !game_id.is_empty()
        && game_id.len() <= 64
        && game_id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn is_valid_process_name(process_name: &str) -> bool {
    !process_name.is_empty()
        && process_name.len() <= 128
        && !process_name.contains('/')
        && !process_name.contains('\\')
        && !process_name.contains("..")
        && process_name.to_ascii_lowercase().ends_with(".exe")
}

fn dynamic_total_key(game_id: &str) -> String {
    format!("game_playtime_total_seconds_{game_id}")
}

/// 未识别的插件游戏快照（无持久化数据），绝不回退成终末地时长。
pub fn empty_snapshot(game_id: &str) -> GamePlaytime {
    GamePlaytime {
        game: game_id.to_string(),
        total_seconds: 0,
        session_seconds: 0,
        running: false,
    }
}

/// 插件游戏计时快照：首次调用用 `process_name` 注册该游戏的计时条目并从
/// `ConfigService` 读回已累计总数，之后由后台 `poll_loop` 按进程名独立探测计时。
pub fn snapshot_plugin(game_id: &str, process_name: &str) -> GamePlaytime {
    let game_id = game_id.trim();
    let process_name = process_name.trim();
    if !is_valid_plugin_game_id(game_id) || !is_valid_process_name(process_name) {
        return empty_snapshot(game_id);
    }

    let now = now_secs();
    {
        let inner = state().lock().unwrap_or_else(|e| e.into_inner());
        if let Some(entry) = inner.dynamic.get(game_id) {
            return snapshot_of(game_id, &entry.tracker, now);
        }
    }

    // 首次注册：在状态锁外读配置，避免持锁做配置 I/O。
    let total_key = dynamic_total_key(game_id);
    let saved_total = CONFIG
        .get()
        .and_then(|config| config.lock().ok())
        .and_then(|config| config.get::<u64>(&total_key))
        .unwrap_or(0);

    let mut inner = state().lock().unwrap_or_else(|e| e.into_inner());
    if inner.dynamic.len() >= MAX_DYNAMIC_GAMES && !inner.dynamic.contains_key(game_id) {
        return empty_snapshot(game_id);
    }
    let entry = inner.dynamic.entry(game_id.to_string()).or_insert_with(|| {
        let mut tracker = Tracker::new();
        tracker.total_seconds = saved_total;
        // 动态条目在插件面板加载时才注册：首次探测到运行从「此刻」起算而非整个软件启动时刻。
        tracker.first_poll = false;
        DynamicEntry {
            process_name: process_name.to_string(),
            total_key,
            tracker,
        }
    });
    snapshot_of(game_id, &entry.tracker, now)
}

/// 应用退出时收尾：仍在运行的游戏把当前会话计到此刻并落盘。
pub fn finalize() {
    let now = now_secs();
    let mut inner = state().lock().unwrap_or_else(|e| e.into_inner());
    let mut pending = [0u64; 2];
    for game in GAMES {
        let tracker = &mut inner.trackers[game.index()];
        if tracker.running {
            if let Some(start) = tracker.session_start.take() {
                tracker.total_seconds = tracker
                    .total_seconds
                    .saturating_add(now.saturating_sub(start));
            }
            tracker.running = false;
        }
        pending[game.index()] = tracker.total_seconds;
    }
    let mut dynamic_pending: Vec<(String, String, u64)> = Vec::new();
    for (id, entry) in inner.dynamic.iter_mut() {
        if entry.tracker.running {
            if let Some(start) = entry.tracker.session_start.take() {
                entry.tracker.total_seconds = entry
                    .tracker
                    .total_seconds
                    .saturating_add(now.saturating_sub(start));
            }
            entry.tracker.running = false;
        }
        dynamic_pending.push((
            id.clone(),
            entry.total_key.clone(),
            entry.tracker.total_seconds,
        ));
    }
    drop(inner);
    for game in GAMES {
        persist(game, pending[game.index()]);
    }
    for (id, key, total) in dynamic_pending {
        persist_key(&key, &id, total);
    }
}

fn persist(game: PlaytimeGame, total_seconds: u64) {
    persist_key(game.total_key(), game.id(), total_seconds);
}

fn persist_key(key: &str, game_label: &str, total_seconds: u64) {
    let Some(config) = CONFIG.get() else {
        return;
    };
    let Ok(mut config) = config.lock() else {
        return;
    };
    if let Err(error) = config.set(key.to_string(), serde_json::Value::from(total_seconds)) {
        tracing::warn!("[playtime] failed to persist {} total: {error}", game_label);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 首次探测到游戏已在运行：从应用启动时刻算起。
    #[test]
    fn first_poll_running_counts_from_app_start() {
        let mut tracker = Tracker::new();
        assert_eq!(advance("endfield", &mut tracker, true, 1_000, 940), None);
        assert!(tracker.running);

        let snapshot = snapshot_of("endfield", &tracker, 1_060);
        assert_eq!(snapshot.session_seconds, 120);
        assert_eq!(snapshot.total_seconds, 0);
    }

    /// 会话结束后累加总数并给出需要落盘的新值。
    #[test]
    fn session_end_folds_elapsed_into_total() {
        let mut tracker = Tracker::new();
        advance("arknights", &mut tracker, true, 1_000, 1_000);
        // 60 秒后仍在运行 → 触发折叠并落盘
        assert_eq!(
            advance("arknights", &mut tracker, true, 1_060, 1_000),
            Some(60)
        );
        // 再 30 秒后游戏退出 → 剩余时长并入总数
        assert_eq!(
            advance("arknights", &mut tracker, false, 1_090, 1_000),
            Some(90)
        );
        assert!(!tracker.running);
        assert_eq!(tracker.total_seconds, 90);
    }

    /// 两个游戏的计时互相独立：一个退出不影响另一个继续计时。
    #[test]
    fn games_are_tracked_independently() {
        let mut endfield = Tracker::new();
        let mut arknights = Tracker::new();
        advance("endfield", &mut endfield, true, 0, 0);
        advance("arknights", &mut arknights, true, 0, 0);

        // 终末地先退出，累计 100s
        advance("endfield", &mut endfield, false, 100, 0);
        // 明日方舟仍在运行，会话不受影响
        let snapshot = snapshot_of("arknights", &arknights, 100);
        assert!(snapshot.running);
        assert_eq!(snapshot.session_seconds, 100);
        assert_eq!(snapshot.total_seconds, 0);

        // 明日方舟再跑到 200s 退出，累计 200s（不是 100s）
        advance("arknights", &mut arknights, false, 200, 0);
        assert_eq!(arknights.total_seconds, 200);
        assert_eq!(endfield.total_seconds, 100);
    }

    /// 两个游戏的标识、键名与进程名不共用。
    #[test]
    fn games_have_distinct_keys_and_processes() {
        assert_ne!(
            PlaytimeGame::Endfield.total_key(),
            PlaytimeGame::Arknights.total_key()
        );
        assert_ne!(
            PlaytimeGame::Endfield.process_name(),
            PlaytimeGame::Arknights.process_name()
        );
        assert_eq!(PlaytimeGame::parse("arknights"), Some(PlaytimeGame::Arknights));
        assert_eq!(PlaytimeGame::parse("终末地"), Some(PlaytimeGame::Endfield));
        assert_eq!(PlaytimeGame::parse("nope"), None);
        assert_eq!(PlaytimeGame::Endfield.id(), "endfield");
        assert_eq!(PlaytimeGame::Arknights.id(), "arknights");
    }

    /// 插件游戏参数校验：防止把非法键名/路径注入配置键或跨游戏误计。
    #[test]
    fn plugin_game_params_are_validated() {
        assert!(is_valid_plugin_game_id("honkai-star-rail"));
        assert!(!is_valid_plugin_game_id(""));
        assert!(!is_valid_plugin_game_id("a.b"));
        assert!(!is_valid_process_name("StarRail"));
        assert!(is_valid_process_name("StarRail.exe"));
        assert!(!is_valid_process_name("../StarRail.exe"));
        assert!(!is_valid_process_name(r"C:\StarRail.exe"));
        assert_eq!(
            dynamic_total_key("honkai-star-rail"),
            "game_playtime_total_seconds_honkai-star-rail"
        );
        let empty = empty_snapshot("honkai-star-rail");
        assert_eq!(empty.game, "honkai-star-rail");
        assert_eq!(empty.total_seconds, 0);
        assert!(!empty.running);
    }
}
