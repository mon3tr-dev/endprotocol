use chrono::Local;
use serde::Serialize;
use std::collections::VecDeque;
use std::fs::{File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, AtomicU8, Ordering};
use std::sync::Mutex;
use std::time::SystemTime;

use super::paths;

/// 调试日志单条上限：避免超长 payload 拖慢日志面板与文件写入。
const MAX_DEBUG_MESSAGE_CHARS: usize = 800;

/// 日志目录总配额（`app-*.log`、`startup.log` 等，不含 `crashes/` 子目录——
/// 崩溃报告在 `crash.rs` 里有独立的 50MB 配额）。
/// 历史上日志按天 append 且从不清理，实测膨胀到 2GB；超出配额的部分按最旧优先“覆盖”删除。
const MAX_LOG_TOTAL_BYTES: u64 = 150 * 1024 * 1024;

/// 单个日志文件的轮转阈值：达到后把当前文件改名归档（`.rN.log`），重新开新文件。
/// 没有这一层的话，DEBUG 长跑一天内就能写出一个远超配额的巨型文件，
/// 配额清扫时只能整文件截断，滚动窗口完全失效。
const MAX_LOG_FILE_BYTES: u64 = 32 * 1024 * 1024;

/// 累计写入多少字节后做一次配额维护（轮转 + 目录清扫）。
/// 不做逐条 `stat`——每 512KB 才看一次目录，开销可忽略。
const MAINTENANCE_INTERVAL_BYTES: u64 = 512 * 1024;

/// 当前进程是否持有可用的控制台（GUI 子系统启动且未 AttachConsole 时为 false）。
/// std 的 `eprintln!` 在 stderr 句柄不可用时会 panic，控制台写入前必须先检查。
#[cfg(target_os = "windows")]
pub fn console_available() -> bool {
    use windows_sys::Win32::System::Console::GetConsoleWindow;
    unsafe { !GetConsoleWindow().is_null() }
}

#[cfg(not(target_os = "windows"))]
pub fn console_available() -> bool {
    true
}

/// 写入 stderr，但仅在存在可用控制台时执行。
pub fn eprint_console(fmt: std::fmt::Arguments) {
    if console_available() {
        eprintln!("{}", fmt);
    }
}

#[macro_export]
macro_rules! safe_eprintln {
    ($($arg:tt)*) => {
        $crate::utils::logger::eprint_console(format_args!($($arg)*))
    };
}

/// 日志级别
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[repr(u8)]
pub enum LogLevel {
    Debug = 0,
    Info = 1,
    Warn = 2,
    Error = 3,
}

impl LogLevel {
    pub fn as_str(&self) -> &'static str {
        match self {
            LogLevel::Debug => "DEBUG",
            LogLevel::Info => "INFO",
            LogLevel::Warn => "WARN",
            LogLevel::Error => "ERROR",
        }
    }

    /// 解析配置中的级别字符串（大小写不敏感）。
    pub fn parse(value: &str) -> Option<Self> {
        match value.trim().to_ascii_lowercase().as_str() {
            "debug" => Some(LogLevel::Debug),
            "info" => Some(LogLevel::Info),
            "warn" | "warning" => Some(LogLevel::Warn),
            "error" => Some(LogLevel::Error),
            _ => None,
        }
    }

    fn from_u8(value: u8) -> Self {
        match value {
            0 => LogLevel::Debug,
            1 => LogLevel::Info,
            2 => LogLevel::Warn,
            _ => LogLevel::Error,
        }
    }

    fn color_code(&self) -> &'static str {
        match self {
            LogLevel::Debug => "\x1b[36m",
            LogLevel::Info => "\x1b[32m",
            LogLevel::Warn => "\x1b[33m",
            LogLevel::Error => "\x1b[31m",
        }
    }
}

/// 统一的日志条目（可序列化给前端）
#[derive(Debug, Clone, Serialize)]
pub struct LogEntry {
    pub timestamp: String,
    pub level: LogLevel,
    pub module: String,
    pub message: String,
    pub source: String,
}

/// 日志配置
pub struct LoggerConfig {
    pub log_to_console: bool,
    pub log_to_file: bool,
    pub log_level: LogLevel,
    pub log_dir: PathBuf,
    pub max_memory_entries: usize,
}

impl Default for LoggerConfig {
    fn default() -> Self {
        Self {
            log_to_console: true,
            log_to_file: true,
            // 默认 INFO：未开启开发者模式时不记录 DEBUG。
            log_level: LogLevel::Info,
            // 兜底不再 `unwrap()`：Android 上 `paths::log_dir()` 在数据目录覆盖值
            // 注入前会失败，而 `std::env::current_dir()` 也可能不可用；此时依次退回
            // 当前工作目录、系统临时目录。create_dir_all 仍失败时该次文件日志被跳过，
            // 内存缓冲与控制台输出照常工作。
            log_dir: paths::log_dir()
                .map_err(|error| error.to_string())
                .or_else(|_| {
                    std::env::current_dir()
                        .map(|dir| dir.join("logs"))
                        .map_err(|error| error.to_string())
                })
                .unwrap_or_else(|_| std::env::temp_dir().join("endprotocol-logs")),
            max_memory_entries: 5000,
        }
    }
}

/// 统一日志管理器
pub struct Logger {
    config: LoggerConfig,
    /// 运行时可调的日志级别（原子存储，避免在每条日志上取锁）。
    level: AtomicU8,
    log_file: Mutex<Option<File>>,
    memory_buffer: Mutex<VecDeque<LogEntry>>,
    /// 当前正在写入的日志文件路径（轮转时需要先关句柄再改名，必须知道路径）。
    current_log_path: Mutex<Option<PathBuf>>,
    /// 距上次配额维护累计写入的字节数（达到阈值触发轮转/清扫）。
    pending_maintenance: AtomicU64,
}

impl Logger {
    pub fn new(config: LoggerConfig) -> Result<Self, Box<dyn std::error::Error>> {
        let level = AtomicU8::new(config.log_level as u8);
        let mut logger = Self {
            config,
            level,
            log_file: Mutex::new(None),
            memory_buffer: Mutex::new(VecDeque::new()),
            current_log_path: Mutex::new(None),
            pending_maintenance: AtomicU64::new(0),
        };

        if logger.config.log_to_file {
            logger.init_log_file()?;
        }

        Ok(logger)
    }

    fn init_log_file(&mut self) -> Result<(), Box<dyn std::error::Error>> {
        std::fs::create_dir_all(&self.config.log_dir)?;
        // 启动时先把存量日志压回配额（此时还没有“正在写的文件”，全部可删）。
        // 老版本从未清理日志目录，实测膨胀到 2GB；这一步在首次升级启动时一次性回收。
        enforce_dir_quota(&self.config.log_dir, None);
        let date = Local::now().format("%Y-%m-%d");
        let log_file_path = self.config.log_dir.join(format!("app-{}.log", date));
        let file = OpenOptions::new()
            .create(true)
            .append(true)
            .open(&log_file_path)?;
        *self
            .current_log_path
            .lock()
            .unwrap_or_else(|e| e.into_inner()) = Some(log_file_path);
        *self.log_file.lock().unwrap_or_else(|e| e.into_inner()) = Some(file);
        Ok(())
    }

    fn format_timestamp() -> String {
        Local::now().format("%Y-%m-%d %H:%M:%S%.3f").to_string()
    }

    pub fn level(&self) -> LogLevel {
        LogLevel::from_u8(self.level.load(Ordering::Relaxed))
    }

    pub fn set_level(&self, level: LogLevel) {
        self.level.store(level as u8, Ordering::Relaxed);
    }

    pub fn is_enabled(&self, level: LogLevel) -> bool {
        level >= self.level()
    }

    fn truncate_debug(message: &str) -> String {
        let length = message.chars().count();
        if length <= MAX_DEBUG_MESSAGE_CHARS {
            return message.to_string();
        }
        let truncated: String = message.chars().take(MAX_DEBUG_MESSAGE_CHARS).collect();
        format!("{}… ({} chars)", truncated, length)
    }

    fn write_log(&self, level: LogLevel, module: &str, message: &str) {
        // 低于当前级别的日志不进入内存/文件，避免无意义的 DEBUG 累积。
        if !self.is_enabled(level) {
            return;
        }

        let message = if level == LogLevel::Debug {
            Self::truncate_debug(message)
        } else {
            message.to_string()
        };

        let entry = LogEntry {
            timestamp: Self::format_timestamp(),
            level,
            module: module.to_string(),
            message,
            source: "backend".to_string(),
        };

        // 内存缓冲区
        {
            let mut buf = self.memory_buffer.lock().unwrap_or_else(|e| e.into_inner());
            buf.push_back(entry.clone());
            if buf.len() > self.config.max_memory_entries {
                buf.pop_front();
            }
        }

        let formatted = format!(
            "[{}] [{}] [{}] {}",
            entry.timestamp,
            level.as_str(),
            module,
            entry.message
        );

        // 控制台输出（带颜色）。GUI 子系统下没有可用的控制台，
        // 直接写 stderr 会导致 std panic，必须先确认有控制台。
        if self.config.log_to_console {
            if console_available() {
                let color = level.color_code();
                let reset = "\x1b[0m";
                eprintln!("{}{}{}", color, formatted, reset);
            }
        }

        // 文件输出（无颜色）
        if self.config.log_to_file {
            if let Ok(mut file_guard) = self.log_file.lock() {
                let needs_maintenance = {
                    let bytes_written = formatted.len() as u64 + 1;
                    let mut triggered = false;
                    if let Some(file) = file_guard.as_mut() {
                        let _ = writeln!(file, "{}", formatted);
                        let _ = file.flush();
                        triggered = self
                            .pending_maintenance
                            .fetch_add(bytes_written, Ordering::Relaxed)
                            + bytes_written
                            >= MAINTENANCE_INTERVAL_BYTES;
                    }
                    triggered
                };
                // 配额维护放在锁内做：轮转需要先关句柄（Windows 不允许改名打开中的文件）。
                if needs_maintenance {
                    self.run_maintenance(&mut file_guard);
                }
            }
        }
    }

    /// 配额维护：单文件超阈值先轮转，再把整个目录压回总配额。
    /// 由 `write_log` 在累计写入量达到 [`MAINTENANCE_INTERVAL_BYTES`] 后调用。
    fn run_maintenance(&self, file_guard: &mut Option<File>) {
        self.pending_maintenance.store(0, Ordering::Relaxed);
        let active = self
            .current_log_path
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        let Some(active) = active else {
            return;
        };
        let oversized = std::fs::metadata(&active)
            .map(|meta| meta.len() >= MAX_LOG_FILE_BYTES)
            .unwrap_or(false);
        if oversized {
            self.rotate_log_file(file_guard);
        }
        enforce_dir_quota(&self.config.log_dir, Some(&active));
    }

    /// 轮转当前日志文件：关句柄 → 改名归档为 `.rN.log` → 重新打开同名新文件。
    ///
    /// Windows 上打开中的文件不能改名，必须先 drop 掉 `File` 句柄；
    /// 因此本函数要求调用方持有 `log_file` 锁并直接传入槽位。
    fn rotate_log_file(&self, file_guard: &mut Option<File>) {
        let path = self
            .current_log_path
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        let Some(path) = path else {
            return;
        };
        *file_guard = None;
        let archived = next_rotation_path(&path);
        if std::fs::rename(&path, &archived).is_err() {
            // 改名失败（文件被杀毒软件/编辑器等外部占用）：退化为截断覆盖，保证不超限。
            if let Ok(file) = OpenOptions::new().write(true).open(&path) {
                let _ = file.set_len(0);
            }
        }
        match OpenOptions::new()
            .create(true)
            .append(true)
            .open(&path)
        {
            Ok(file) => *file_guard = Some(file),
            Err(_) => {
                // 重开失败：之后的所有文件写入静默跳过（内存缓冲照常），下次维护重试。
                *self
                    .current_log_path
                    .lock()
                    .unwrap_or_else(|e| e.into_inner()) = None;
            }
        }
    }

    /// 获取当前内存中的所有日志
    pub fn get_recent_logs(&self) -> Vec<LogEntry> {
        let buf = self.memory_buffer.lock().unwrap_or_else(|e| e.into_inner());
        buf.iter().cloned().collect()
    }

    pub fn info(&self, message: &str) {
        self.write_log(LogLevel::Info, "backend", message);
    }

    pub fn debug_fmt(&self, fmt: std::fmt::Arguments) {
        self.write_log(LogLevel::Debug, "backend", &fmt.to_string());
    }

    pub fn info_fmt(&self, fmt: std::fmt::Arguments) {
        self.write_log(LogLevel::Info, "backend", &fmt.to_string());
    }

    pub fn warn_fmt(&self, fmt: std::fmt::Arguments) {
        self.write_log(LogLevel::Warn, "backend", &fmt.to_string());
    }

    pub fn error_fmt(&self, fmt: std::fmt::Arguments) {
        self.write_log(LogLevel::Error, "backend", &fmt.to_string());
    }

    /// 带模块名的调试日志
    pub fn debug_with_module(&self, module: &str, message: &str) {
        self.write_log(LogLevel::Debug, module, message);
    }

    pub fn info_with_module(&self, module: &str, message: &str) {
        self.write_log(LogLevel::Info, module, message);
    }

    pub fn warn_with_module(&self, module: &str, message: &str) {
        self.write_log(LogLevel::Warn, module, message);
    }

    pub fn error_with_module(&self, module: &str, message: &str) {
        self.write_log(LogLevel::Error, module, message);
    }
}

/// 列出日志目录中受配额管理的文件（`app-*.log`、`startup.log`），返回
/// `(路径, 修改时间, 大小)`，只看根目录文件，不递归子目录（`crashes/` 有独立配额）。
fn collect_quota_files(dir: &Path) -> Vec<(PathBuf, SystemTime, u64)> {
    let mut files = Vec::new();
    let Ok(entries) = std::fs::read_dir(dir) else {
        return files;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let Some(name) = entry.file_name().to_str().map(str::to_string) else {
            continue;
        };
        let managed =
            name == "startup.log" || (name.starts_with("app-") && name.ends_with(".log"));
        if !managed {
            continue;
        }
        let Ok(metadata) = entry.metadata() else {
            continue;
        };
        let modified = metadata
            .modified()
            .unwrap_or(SystemTime::UNIX_EPOCH);
        files.push((path, modified, metadata.len()));
    }
    files
}

/// 把日志目录压回总配额：从最旧开始删除，超出的部分全部“覆盖”；
/// `protected` 是当前正在写的活跃文件，删除阶段跳过它——若删完其余文件后
/// 仍超限（只剩活跃文件且它自身巨大），则直接截断覆盖。
fn enforce_dir_quota(dir: &Path, protected: Option<&Path>) {
    let mut files = collect_quota_files(dir);
    let total: u64 = files.iter().map(|(_, _, size)| size).sum();
    if total <= MAX_LOG_TOTAL_BYTES {
        return;
    }
    // 修改时间升序：最旧的先删。
    files.sort_by_key(|(_, modified, _)| *modified);
    let mut remaining = total;
    for (path, _, size) in &files {
        if remaining <= MAX_LOG_TOTAL_BYTES {
            break;
        }
        if protected.map(|active| path.as_path() == active).unwrap_or(false) {
            continue;
        }
        if std::fs::remove_file(path).is_ok() {
            remaining = remaining.saturating_sub(*size);
        }
    }
    if remaining > MAX_LOG_TOTAL_BYTES {
        if let Some(active) = protected {
            if let Ok(file) = OpenOptions::new().write(true).open(active) {
                let _ = file.set_len(0);
            }
        }
    }
}

/// 为轮转生成归档文件名：`app-2027-01-01.log` → `app-2027-01-01.r1.log`、`.r2.log`…
fn next_rotation_path(path: &Path) -> PathBuf {
    let stem = path
        .file_stem()
        .and_then(|stem| stem.to_str())
        .unwrap_or("app");
    for sequence in 1..1000u32 {
        let candidate = path.with_file_name(format!("{stem}.r{sequence}.log"));
        if !candidate.exists() {
            return candidate;
        }
    }
    path.with_file_name(format!("{stem}.r-{}.log", std::process::id()))
}

/// 全局日志实例
static GLOBAL_LOGGER: std::sync::OnceLock<Logger> = std::sync::OnceLock::new();

/// logger 尚未初始化时使用的降级实例（丢弃所有日志，不写文件也不占内存）。
///
/// 存在的意义：`log_*!` 宏在 logger 未初始化时不应 panic —— 早期启动路径
/// （配置服务初始化、崩溃捕获钩子）与单元测试都可能先于 `init_logger()` 打日志。
static FALLBACK_LOGGER: std::sync::OnceLock<Logger> = std::sync::OnceLock::new();

fn fallback_logger() -> &'static Logger {
    FALLBACK_LOGGER.get_or_init(|| Logger {
        config: LoggerConfig {
            log_to_console: false,
            log_to_file: false,
            log_level: LogLevel::Info,
            log_dir: PathBuf::new(),
            max_memory_entries: 0,
        },
        level: AtomicU8::new(LogLevel::Info as u8),
        log_file: Mutex::new(None),
        memory_buffer: Mutex::new(VecDeque::new()),
        current_log_path: Mutex::new(None),
        pending_maintenance: AtomicU64::new(0),
    })
}

pub fn init_logger() -> Result<(), Box<dyn std::error::Error>> {
    let config = LoggerConfig::default();
    let logger = Logger::new(config)?;
    GLOBAL_LOGGER
        .set(logger)
        .map_err(|_| -> Box<dyn std::error::Error> { "Logger already initialized".into() })?;
    get_logger().info("Logger initialized successfully");
    Ok(())
}

/// 获取全局 logger。
///
/// 若尚未调用 [`init_logger`]，返回一个丢弃全部输出的降级实例（而非 panic）——
/// 早期启动路径与单元测试会在 logger 就绪前打日志。
pub fn get_logger() -> &'static Logger {
    GLOBAL_LOGGER.get().unwrap_or_else(|| fallback_logger())
}

/// 在 panic hook 等日志系统可能尚未初始化的场景下安全获取 logger。
pub fn try_get_logger() -> Option<&'static Logger> {
    GLOBAL_LOGGER.get()
}

/// 运行时切换全局日志级别（前端开发者设置调用）。
pub fn set_log_level(level: LogLevel) {
    if let Some(logger) = try_get_logger() {
        logger.set_level(level);
    }
}

/// 第三方网络栈在 DEBUG 级别会输出海量内部事件（h2 的帧读写、hyper 的连接状态、
/// reqwest 的连接池/重试、rustls 的握手细节…）。reqwest 0.13 起其依赖启用了
/// tracing，这些事件会灌进日志（实测约 50 KB/s 落盘，并在终端刷屏），因此按
/// target 前缀降噪：这些模块只保留 INFO/WARN/ERROR，DEBUG/TRACE 直接丢弃。
const NOISY_TARGETS: &[&str] = &[
    "h2",
    "hyper",
    "hyper_util",
    "reqwest",
    "rustls",
    "mio",
    "tower",
    "tokio_util",
    "want",
    "hickory_proto",
    "hickory_resolver",
    "zbus",
    "zvariant",
];

/// module_path 是否命中降噪前缀（按 `::` 边界匹配，避免误伤同名前缀的自家模块）。
fn is_noisy_target(module_path: &str) -> bool {
    NOISY_TARGETS.iter().any(|prefix| {
        module_path.starts_with(prefix)
            && (module_path.len() == prefix.len() || module_path.as_bytes()[prefix.len()] == b':')
    })
}

/// tracing 层：将 tracing 事件桥接到自定义 Logger
struct TracingBridgeLayer;

fn map_tracing_level(level: tracing::Level) -> LogLevel {
    match level {
        tracing::Level::ERROR => LogLevel::Error,
        tracing::Level::WARN => LogLevel::Warn,
        tracing::Level::INFO => LogLevel::Info,
        tracing::Level::DEBUG | tracing::Level::TRACE => LogLevel::Debug,
    }
}

impl<S> tracing_subscriber::Layer<S> for TracingBridgeLayer
where
    S: tracing::Subscriber,
{
    /// 让 tracing 宏在级别被禁用时直接短路，不构造字段。
    fn enabled(
        &self,
        metadata: &tracing::Metadata<'_>,
        _ctx: tracing_subscriber::layer::Context<'_, S>,
    ) -> bool {
        let mapped_level = map_tracing_level(*metadata.level());
        let enabled = try_get_logger()
            .map(|logger| logger.is_enabled(mapped_level))
            .unwrap_or(false);
        if !enabled {
            return false;
        }

        // 第三方网络栈的 DEBUG/TRACE（map 后都是 LogLevel::Debug）丢弃，避免刷屏。
        // 用 `target()` 而非 `module_path()`：后者可能为 None（`log` crate 桥接的事件
        // 就没有 module_path），而 target 始终存在且对 h2/hyper/reqwest 就是模块路径。
        if mapped_level == LogLevel::Debug && is_noisy_target(metadata.target()) {
            return false;
        }

        true
    }

    fn on_event(
        &self,
        event: &tracing::Event<'_>,
        _ctx: tracing_subscriber::layer::Context<'_, S>,
    ) {
        let logger = get_logger();
        let mapped_level = map_tracing_level(*event.metadata().level());

        // 在收集字段前就按级别丢弃，避免 DEBUG 日志的格式化开销。
        if !logger.is_enabled(mapped_level) {
            return;
        }

        // 先收集字段，再决定模块名。
        // 不再拼接 `[target]` 前缀：module 已单独展示，去掉重复的完整 crate 路径可显著缩短日志。
        let mut visitor = TracingVisitor(String::new());
        event.record(&mut visitor);

        // 模块名：优先 `module_path()`；经 `log` crate 桥接的事件（如
        // tauri_plugin_updater）没有 module_path，其真实来源在 `log.target=...`
        // 字段里，取它作为模块名，避免整类日志都显示成 `[unknown]` / `[log]`。
        let metadata = event.metadata();
        let module_path = metadata.module_path().map(str::to_string).or_else(|| {
            visitor
                .0
                .split_whitespace()
                .find_map(|part| part.strip_prefix("log.target=").map(str::to_string))
        });
        let module = module_path
            .as_deref()
            .unwrap_or(metadata.target())
            .rsplit("::")
            .next()
            .unwrap_or("unknown");

        match mapped_level {
            LogLevel::Error => logger.error_with_module(module, &visitor.0),
            LogLevel::Warn => logger.warn_with_module(module, &visitor.0),
            LogLevel::Info => logger.info_with_module(module, &visitor.0),
            LogLevel::Debug => logger.debug_with_module(module, &visitor.0),
        }
    }
}

struct TracingVisitor(String);

impl TracingVisitor {
    fn push(&mut self, field: &tracing::field::Field, value: String) {
        if !self.0.is_empty() {
            self.0.push(' ');
        }
        // tracing 的格式化字符串就是 `message` 字段，去掉 `message=` 前缀。
        if field.name() == "message" {
            self.0.push_str(&value);
        } else {
            self.0.push_str(field.name());
            self.0.push('=');
            self.0.push_str(&value);
        }
    }
}

impl tracing::field::Visit for TracingVisitor {
    fn record_debug(&mut self, field: &tracing::field::Field, value: &dyn std::fmt::Debug) {
        self.push(field, format!("{:?}", value));
    }

    fn record_str(&mut self, field: &tracing::field::Field, value: &str) {
        self.push(field, value.to_string());
    }

    fn record_i64(&mut self, field: &tracing::field::Field, value: i64) {
        self.push(field, value.to_string());
    }

    fn record_u64(&mut self, field: &tracing::field::Field, value: u64) {
        self.push(field, value.to_string());
    }

    fn record_bool(&mut self, field: &tracing::field::Field, value: bool) {
        self.push(field, value.to_string());
    }
}

/// 初始化 tracing subscriber，桥接到自定义 Logger
pub fn init_tracing_subscriber() {
    use tracing_subscriber::layer::SubscriberExt;
    use tracing_subscriber::util::SubscriberInitExt;

    tracing_subscriber::registry()
        .with(TracingBridgeLayer)
        .try_init()
        .ok(); // ignore if already initialized
}

/// 便捷宏
#[macro_export]
macro_rules! log_debug {
    ($($arg:tt)*) => {
        $crate::utils::logger::get_logger().debug_fmt(format_args!($($arg)*))
    };
}

#[macro_export]
macro_rules! log_info {
    ($($arg:tt)*) => {
        $crate::utils::logger::get_logger().info_fmt(format_args!($($arg)*))
    };
}

#[macro_export]
macro_rules! log_warn {
    ($($arg:tt)*) => {
        $crate::utils::logger::get_logger().warn_fmt(format_args!($($arg)*))
    };
}

#[macro_export]
macro_rules! log_error {
    ($($arg:tt)*) => {
        $crate::utils::logger::get_logger().error_fmt(format_args!($($arg)*))
    };
}

/// 带模块名的宏
#[macro_export]
macro_rules! log_debug_module {
    ($module:expr, $($arg:tt)*) => {
        $crate::utils::logger::get_logger().debug_with_module($module, &format_args!($($arg)*).to_string())
    };
}

#[macro_export]
macro_rules! log_info_module {
    ($module:expr, $($arg:tt)*) => {
        $crate::utils::logger::get_logger().info_with_module($module, &format_args!($($arg)*).to_string())
    };
}

#[macro_export]
macro_rules! log_warn_module {
    ($module:expr, $($arg:tt)*) => {
        $crate::utils::logger::get_logger().warn_with_module($module, &format_args!($($arg)*).to_string())
    };
}

#[macro_export]
macro_rules! log_error_module {
    ($module:expr, $($arg:tt)*) => {
        $crate::utils::logger::get_logger().error_with_module($module, &format_args!($($arg)*).to_string())
    };
}
