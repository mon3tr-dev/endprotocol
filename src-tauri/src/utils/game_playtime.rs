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
    /// 所属游戏：`endfield` / `arknights`
    pub game: &'static str,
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

struct Inner {
    /// 按 [`PlaytimeGame::index`] 排列，两个游戏互不影响。
    trackers: [Tracker; 2],
    app_start: u64,
}

static STATE: OnceLock<StdMutex<Inner>> = OnceLock::new();
static CONFIG: OnceLock<Arc<StdMutex<ConfigService>>> = OnceLock::new();

fn state() -> &'static StdMutex<Inner> {
    STATE.get_or_init(|| {
        StdMutex::new(Inner {
            trackers: [Tracker::new(), Tracker::new()],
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
        tokio::time::sleep(Duration::from_secs(POLL_SECONDS)).await;
    }
}

/// 推进**单个游戏**的计时状态。
///
/// 需要落盘时返回该游戏的新总数；调用方在**释放状态锁之后**再 [`persist`]，
/// 否则一次写 `app_config.json` 的磁盘 I/O 会卡住另一个游戏的 `snapshot`（IPC 查询）。
fn update(game: PlaytimeGame, running: bool) -> Option<u64> {
    let now = now_secs();
    let mut inner = state().lock().unwrap_or_else(|e| e.into_inner());
    let app_start = inner.app_start;
    let tracker = &mut inner.trackers[game.index()];
    advance(game, tracker, running, now, app_start)
}

/// 单步推进的纯函数：`now` / `app_start` 由调用方给出，便于测试。
fn advance(
    game: PlaytimeGame,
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
        tracing::info!("[playtime] {} session started", game.id());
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
            game.id(),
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
    snapshot_of(game, &inner.trackers[game.index()], now)
}

fn snapshot_of(game: PlaytimeGame, tracker: &Tracker, now: u64) -> GamePlaytime {
    let session_seconds = if tracker.running {
        tracker
            .session_start
            .map(|start| now.saturating_sub(start))
            .unwrap_or(0)
    } else {
        0
    };
    GamePlaytime {
        game: game.id(),
        total_seconds: tracker.total_seconds,
        session_seconds,
        running: tracker.running,
    }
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
    drop(inner);
    for game in GAMES {
        persist(game, pending[game.index()]);
    }
}

fn persist(game: PlaytimeGame, total_seconds: u64) {
    let Some(config) = CONFIG.get() else {
        return;
    };
    let Ok(mut config) = config.lock() else {
        return;
    };
    if let Err(error) = config.set(game.total_key().to_string(), serde_json::Value::from(total_seconds))
    {
        tracing::warn!("[playtime] failed to persist {} total: {error}", game.id());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 首次探测到游戏已在运行：从应用启动时刻算起。
    #[test]
    fn first_poll_running_counts_from_app_start() {
        let mut tracker = Tracker::new();
        assert_eq!(advance(PlaytimeGame::Endfield, &mut tracker, true, 1_000, 940), None);
        assert!(tracker.running);

        let snapshot = snapshot_of(PlaytimeGame::Endfield, &tracker, 1_060);
        assert_eq!(snapshot.session_seconds, 120);
        assert_eq!(snapshot.total_seconds, 0);
    }

    /// 会话结束后累加总数并给出需要落盘的新值。
    #[test]
    fn session_end_folds_elapsed_into_total() {
        let mut tracker = Tracker::new();
        advance(PlaytimeGame::Arknights, &mut tracker, true, 1_000, 1_000);
        // 60 秒后仍在运行 → 触发折叠并落盘
        assert_eq!(
            advance(PlaytimeGame::Arknights, &mut tracker, true, 1_060, 1_000),
            Some(60)
        );
        // 再 30 秒后游戏退出 → 剩余时长并入总数
        assert_eq!(
            advance(PlaytimeGame::Arknights, &mut tracker, false, 1_090, 1_000),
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
        advance(PlaytimeGame::Endfield, &mut endfield, true, 0, 0);
        advance(PlaytimeGame::Arknights, &mut arknights, true, 0, 0);

        // 终末地先退出，累计 100s
        advance(PlaytimeGame::Endfield, &mut endfield, false, 100, 0);
        // 明日方舟仍在运行，会话不受影响
        let snapshot = snapshot_of(PlaytimeGame::Arknights, &arknights, 100);
        assert!(snapshot.running);
        assert_eq!(snapshot.session_seconds, 100);
        assert_eq!(snapshot.total_seconds, 0);

        // 明日方舟再跑到 200s 退出，累计 200s（不是 100s）
        advance(PlaytimeGame::Arknights, &mut arknights, false, 200, 0);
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
}
