//! 官方启动器父进程伪造 —— 不打开官方鹰角启动器界面启动《明日方舟：终末地》。
//!
//! `Endfield.exe` 会校验自己的**直接父进程**：父进程文件必须名为 `Games.exe`、带可信的
//! Authenticode 签名、且签名者组织为官方发行方。直接运行 `Endfield.exe` 会因该校验失败。
//! 本模块在**不注入代码、不修改任何游戏文件**的前提下满足它：
//!
//! 1. 查找并校验官方 `Games.exe`（`hypergryphlauncher*` 注册表协议、卸载项、默认安装位置）；
//! 2. 以 `CREATE_SUSPENDED | CREATE_NO_WINDOW` 创建它，主线程**永不恢复** —— 启动器一行
//!    代码都不会执行（没有界面、没有更新、没有遥测），只有它的映像与签名存在；
//! 3. 用 `PROC_THREAD_ATTRIBUTE_PARENT_PROCESS` 创建游戏进程，使挂起的启动器成为游戏的
//!    直接父进程。内核在创建时写入父子关系，事后与真实父子关系无法区分；
//! 4. 等游戏退出，然后终止这套流程自己创建的挂起父进程，并把游戏的退出码原样转发。
//!
//! ## 提权：helper 模式
//!
//! 游戏与官方启动器都要求管理员权限，未提权的进程创建它们会得到 Win32 740，因此本模块分
//! 两个阶段工作，全程**恰好一次 UAC**：
//!
//! - 未提权的一侧（[`launch_via_official_parent`]，由 `launcher_start_game` 命令调用）先做
//!   「查找 + 验签」。失败时不需要弹 UAC 就能给出结论（调用方据此回退到直接启动）；成功则
//!   用 `ShellExecuteExW("runas")` 带 [`HELPER_FLAG`] 重新启动自身，并以 `SW_HIDE` 启动。
//! - 提权后的**同一个 exe** 在 [`crate::run`] 最开始就被 [`try_run_helper`] 截获（早于
//!   logger/Tauri/窗口初始化），执行完整流程后以游戏退出码退出。所以提权进程没有任何界面。
//!
//! 签名句柄无法跨越提权边界，所以 helper 里会**重新验签**并自己保持 `FILE_SHARE_READ`
//! 句柄直到进程创建完成；未提权那一侧的前置校验只是「不想让用户白弹一次 UAC」的 UX 过滤。
//!
//! ## 会话驻守：应用退出不影响游戏
//!
//! 已提权路径里游戏由应用进程直接创建（保持 Steam overlay 注入链）。若把「终止挂起官方
//! 父进程」的清理 Job 留在应用进程手里，应用一退出 Job 句柄即关闭，内核会立刻终止挂起的
//! `Games.exe` —— 游戏依赖父进程存活，会跟着退出。因此创建完成后把清理职责移交给一个
//! 独立的**会话驻守进程**（[`SESSION_KEEPER_FLAG`]）：它继承「游戏进程 + 挂起官方父进程 +
//! 清理 Job」三个句柄，游戏退出后才收尾并退出。应用进程自此与游戏生命周期彻底解耦——
//! 用户关窗、退出、崩溃、更新重启都不影响正在运行的游戏（helper 路径的提权进程本身就是
//! 驻守进程，无需重复处理）。
//!
//! ## 退出码（与 EndfieldNoLauncher 的约定一致）
//!
//! `2` 参数无效 · `4` 创建进程失败 · `7` 未找到签名有效的官方启动器 · `8` 等待游戏失败 ·
//! 其它值 = 游戏自身的退出码，原样转发。helper 创建游戏成功后会写一个状态文件，使调用方
//! 能区分「helper 在启动阶段就失败了」与「游戏很快退出并带着自己的退出码」。
//!
//! ## 移植来源与许可
//!
//! 本文件逐函数移植自 EndfieldNoLauncher 的 `src/launch.cpp`（AGPL-3.0），后者逐字复制了
//! [Better Endfield Next](https://github.com/Dr-hydra/Better-Endfield) 的
//! `native/loaders/shared/official_launcher.cpp`（commit `514f6d6`，作者 Dr-hydra 及贡献者）。
//! 函数名与结构刻意与 C++ 版本一一对应，便于与上游比对。本仓库同为 AGPL-3.0。
//!
//! 与上游一致的两处**有意为之**的取舍：验签使用 `WTD_CACHE_ONLY_URL_RETRIEVAL |
//! WTD_REVOCATION_CHECK_NONE`（不联网、不查吊销，因此离线可用）；并且只比对签名者证书的
//! 组织名（`O`），不比指纹。

use std::path::{Path, PathBuf};

// ============================ 常量与公共类型 ============================

/// 提权重启自身时使用的私有首参数。helper 模式下本进程不初始化 Tauri。
pub const HELPER_FLAG: &str = "--endfield-launch-helper";

/// 以管理员权限结束游戏的私有首参数（与启动 helper 共用同一个 exe）。
///
/// 未提权的本进程只能结束与它同权限的进程；游戏由提权 helper 创建，因此结束它同样需要
/// 管理员权限，否则 `OpenProcess(PROCESS_TERMINATE)` 只会得到 `ERROR_ACCESS_DENIED`。
pub const KILL_HELPER_FLAG: &str = "--endfield-kill-helper";

/// 会话驻守进程的私有首参数（与其它 helper 共用同一个 exe）。
///
/// 由 [`launch_in_process`](win::launch_in_process) 在游戏创建成功后以子进程方式拉起，
/// 继承「游戏进程 + 挂起官方父进程 + 清理 Job」句柄，游戏退出后收尾。它不初始化任何
/// Tauri/窗口逻辑，退出后 Job 句柄关闭，内核按 `KILL_ON_JOB_CLOSE` 兜底终止挂起启动器。
pub const SESSION_KEEPER_FLAG: &str = "--endfield-session-keeper";

/// 官方发行方组织名，对应签名者证书的 `O` 字段（2.5.4.10）。
const PUBLISHER: &str = "Shanghai Hypergryph Network Technology Co., Ltd.";

/// helper 的进程退出码（与上游 `launch.cpp` / README 一致）。
pub mod exit_code {
    /// 命令行无效。
    pub const INVALID_ARGUMENTS: i32 = 2;
    /// 启动器父进程或游戏进程创建失败。
    pub const CREATE_FAILED: i32 = 4;
    /// 未找到签名有效的官方启动器。
    pub const NO_VALID_LAUNCHER: i32 = 7;
    /// 等待游戏退出或读取其退出码失败。
    pub const WAIT_FAILED: i32 = 8;
}

/// 结束游戏 helper 的退出码。
pub mod kill_exit_code {
    /// 命令行无效。
    pub const INVALID_ARGUMENTS: i32 = 2;
    /// 结束动作执行之后同名进程仍然存活（反作弊/驱动保护，管理员也无法结束）。
    pub const STILL_RUNNING: i32 = 3;
}

/// 失败原因的机器可读标记。前端按它挑 i18n 文案，后端只提供 `token` 与技术细节。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LaunchToken {
    /// 游戏可执行文件不存在。
    NotFound,
    /// 未找到（或校验不通过）官方启动器；调用方应回退到直接启动。
    NoLauncher,
    /// 用户在 UAC 提示上点了「否」。
    Cancelled,
    /// 创建启动器父进程或游戏进程失败。
    Create,
    /// 等待游戏退出失败。
    WaitFailed,
    /// 结束游戏进程失败（提权被拒、或进程被反作弊保护无法终止）。
    KillFailed,
    /// 回退到直接启动（不是失败，是提示）。
    Fallback,
    /// 游戏以管理员运行而 Steam 未提权，Steam overlay 无法注入（不是失败，是提示）。
    OverlayUnavailable,
    /// 其它。
    Unknown,
}

impl LaunchToken {
    pub fn as_str(self) -> &'static str {
        match self {
            LaunchToken::NotFound => "not_found",
            LaunchToken::NoLauncher => "no_launcher",
            LaunchToken::Cancelled => "cancelled",
            LaunchToken::Create => "create",
            LaunchToken::WaitFailed => "wait_failed",
            LaunchToken::KillFailed => "kill_failed",
            LaunchToken::Fallback => "fallback",
            LaunchToken::OverlayUnavailable => "overlay_unavailable",
            LaunchToken::Unknown => "unknown",
        }
    }
}

/// 启动失败。`message()` 的 `"<token>: <detail>"` 形式是给前端的契约。
#[derive(Debug, Clone)]
pub struct LaunchError {
    pub token: LaunchToken,
    pub detail: String,
}

impl LaunchError {
    pub fn new(token: LaunchToken, detail: impl Into<String>) -> Self {
        Self {
            token,
            detail: detail.into(),
        }
    }

    /// 给前端的契约字符串：`token` 供前端选文案，`detail` 是技术细节（英文诊断）。
    pub fn message(&self) -> String {
        format!("{}: {}", self.token.as_str(), self.detail)
    }

    /// helper 以哪个退出码结束（见模块文档的退出码表）。
    fn exit_code(&self) -> i32 {
        match self.token {
            LaunchToken::NotFound => exit_code::INVALID_ARGUMENTS,
            LaunchToken::NoLauncher => exit_code::NO_VALID_LAUNCHER,
            LaunchToken::WaitFailed => exit_code::WAIT_FAILED,
            LaunchToken::Create
            | LaunchToken::Cancelled
            | LaunchToken::Fallback
            | LaunchToken::OverlayUnavailable
            | LaunchToken::KillFailed
            | LaunchToken::Unknown => exit_code::CREATE_FAILED,
        }
    }
}

impl std::fmt::Display for LaunchError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(&self.message())
    }
}

impl std::error::Error for LaunchError {}

/// 启动请求已被接受。
#[derive(Debug, Clone, Copy)]
pub struct ElevatedLaunch {
    /// 提权 helper 的 pid；`None` 表示当前进程已提权并直接创建了游戏。
    pub helper_pid: Option<u32>,
}

// ============================ 可移植的纯逻辑 ============================
// 以下函数不依赖 Win32（只在需要时把字符串编码成 UTF-16），因此任何平台都能编译与单测。

/// 把字符串编码成以 NUL 结尾的 UTF-16，供 Win32 W 系列 API 使用。
pub(crate) fn wide(value: &str) -> Vec<u16> {
    value.encode_utf16().chain(std::iter::once(0)).collect()
}

/// 复刻 `launch.cpp` 的 `QuoteArgument`：按 `CreateProcessW` / `CommandLineToArgvW` 的规则
/// 给单个参数加引号。反斜杠只在「引号之前」与「参数结尾」需要翻倍，其余原样保留。
pub fn quote_argument(value: &str, out: &mut Vec<u16>) {
    const BACKSLASH: u16 = b'\\' as u16;
    const QUOTE: u16 = b'"' as u16;

    out.push(QUOTE);
    let mut slashes = 0usize;
    for character in value.encode_utf16() {
        if character == BACKSLASH {
            slashes += 1;
            continue;
        }
        let count = if character == QUOTE {
            slashes * 2 + 1
        } else {
            slashes
        };
        for _ in 0..count {
            out.push(BACKSLASH);
        }
        out.push(character);
        slashes = 0;
    }
    // 结尾的反斜杠会转义后面的闭引号，必须翻倍。
    for _ in 0..slashes * 2 {
        out.push(BACKSLASH);
    }
    out.push(QUOTE);
}

/// 把「可执行文件 + 参数」拼成一条完整命令行（可变缓冲，`CreateProcessW` 要求可写）。
pub fn quote_command_line(executable: &str, arguments: &[String]) -> Vec<u16> {
    let mut out = Vec::with_capacity(64 + arguments.len() * 16);
    quote_argument(executable, &mut out);
    for argument in arguments {
        out.push(b' ' as u16);
        quote_argument(argument, &mut out);
    }
    out
}

/// 签名者证书的组织名是否为官方发行方（`_wcsicmp` 的等价物：忽略大小写）。
pub fn is_official_publisher(organization: &str) -> bool {
    organization.eq_ignore_ascii_case(PUBLISHER)
}

/// 复刻 `launch.cpp` 的 `Version()`：解析 `…\1.6.0\Games.exe` 这类候选的**父目录名**。
///
/// 返回空 `Vec` 表示「不是点分数字版本目录」，排序时最低（与上游的空 vector 语义一致）。
pub fn version_key(path: &Path) -> Vec<u64> {
    let name = match path.parent().and_then(|parent| parent.file_name()) {
        Some(name) => name.to_string_lossy().into_owned(),
        None => return Vec::new(),
    };
    if name.is_empty() || name.chars().any(|c| !c.is_ascii_digit() && c != '.') {
        return Vec::new();
    }
    // 上游用 stoul 逐段解析并容忍结尾的点（"1.2." → [1, 2]）。
    let trimmed = name.strip_suffix('.').unwrap_or(&name);
    let mut result = Vec::new();
    for part in trimmed.split('.') {
        match part.parse::<u64>() {
            Ok(value) => result.push(value),
            Err(_) => return Vec::new(),
        }
    }
    result
}

/// helper 模式的命令行参数。
#[derive(Debug, Default, Clone)]
pub struct HelperOptions {
    /// `--game`：游戏 `Endfield.exe` 的完整路径。
    pub game: PathBuf,
    /// `--parent`：官方 `Games.exe`；省略时自动查找。
    pub parent: Option<PathBuf>,
    /// `--status`：创建游戏成功后写入 pid 的状态文件（供调用方区分失败与「游戏很快退出」）。
    pub status_file: Option<PathBuf>,
    /// `--` 之后的参数，原样转发给游戏。
    pub arguments: Vec<String>,
    /// `--help` / `-h` / `/?`。
    pub help: bool,
}

/// 会话驻守进程的命令行参数。
#[derive(Debug, Default, Clone)]
pub struct KeeperOptions {
    /// 游戏进程句柄（由应用进程以可继承句柄传入，数值只在驻守进程里有效）。
    pub game_handle: usize,
    /// 挂起官方父进程句柄（同上，游戏退出后由驻守进程显式终止）。
    pub parent_handle: usize,
    /// 清理 Job 句柄（同上；`0` 表示创建 Job 失败、没有兜底 Job）。
    ///
    /// 驻守进程退出时关闭它 —— 这是最后一个句柄，内核按 `KILL_ON_JOB_CLOSE` 终止
    /// 挂起启动器，即使显式 `TerminateProcess` 因权限/时序失败也能兜底。
    pub job_handle: usize,
    /// `--help` / `-h` / `/?`。
    pub help: bool,
}

/// 解析会话驻守进程的命令行。
///
/// 与 [`parse_kill_options`] 一样只做纯字符串校验（句柄数值在本进程才有效），以便单测。
pub fn parse_keeper_options(args: &[String]) -> Result<KeeperOptions, String> {
    let mut options = KeeperOptions::default();
    let mut index = 0usize;
    while index < args.len() {
        match args[index].as_str() {
            "--help" | "-h" | "/?" => {
                options.help = true;
                return Ok(options);
            }
            "--game-handle" if index + 1 < args.len() && options.game_handle == 0 => {
                index += 1;
                options.game_handle = args[index]
                    .parse::<usize>()
                    .map_err(|_| format!("invalid game handle: {}", args[index]))?;
            }
            "--parent-handle" if index + 1 < args.len() && options.parent_handle == 0 => {
                index += 1;
                options.parent_handle = args[index]
                    .parse::<usize>()
                    .map_err(|_| format!("invalid parent handle: {}", args[index]))?;
            }
            "--job-handle" if index + 1 < args.len() && options.job_handle == 0 => {
                index += 1;
                options.job_handle = args[index]
                    .parse::<usize>()
                    .map_err(|_| format!("invalid job handle: {}", args[index]))?;
            }
            other => return Err(format!("invalid keeper option: {other}")),
        }
        index += 1;
    }
    if options.game_handle == 0 || options.parent_handle == 0 {
        return Err("specify --game-handle <n> and --parent-handle <n>".to_string());
    }
    Ok(options)
}

/// 说明文本（`--help`）。
pub fn usage() -> String {
    format!(
        "{HELPER_FLAG} --game <Endfield.exe> [--parent <Games.exe>] [--status <file>] [-- <args>]\n\
         {KILL_HELPER_FLAG} --name <Endfield.exe>\n\
         {SESSION_KEEPER_FLAG} --game-handle <n> --parent-handle <n> [--job-handle <n>]\n\
         由 EndProtocol 内部使用：以官方启动器为父进程启动游戏 / 以管理员权限结束游戏 / \
         驻守游戏会话直至退出。不直接调用。\n"
    )
}

/// `--endfield-kill-helper` 的命令行参数。
#[derive(Debug, Default, Clone)]
pub struct KillOptions {
    /// `--name`：要结束的进程名（`Endfield.exe`）。
    pub process_name: String,
    /// `--help` / `-h` / `/?`。
    pub help: bool,
}

/// 解析结束游戏 helper 的命令行。
///
/// 与 [`parse_helper_options`] 一样只做纯字符串校验（不查进程表），以便单测。
pub fn parse_kill_options(args: &[String]) -> Result<KillOptions, String> {
    let mut options = KillOptions::default();
    let mut index = 0usize;
    while index < args.len() {
        match args[index].as_str() {
            "--help" | "-h" | "/?" => {
                options.help = true;
                return Ok(options);
            }
            "--name" if index + 1 < args.len() && options.process_name.is_empty() => {
                index += 1;
                options.process_name = args[index].clone();
            }
            other => return Err(format!("invalid kill option: {other}")),
        }
        index += 1;
    }
    // 只允许 `<name>.exe`，避免这个提权入口被当作通用进程终止器使用。
    let lower = options.process_name.to_ascii_lowercase();
    if !lower.ends_with(".exe") || lower.contains(|c: char| c == '\\' || c == '/' || c == '"') {
        return Err("specify --name <process.exe>".to_string());
    }
    Ok(options)
}

/// 解析 helper 的命令行。规则与上游 `ParseOptions` 一致：取值选项只能出现一次，
/// 未知选项报错，`--` 之后的参数原样转发。
pub fn parse_helper_options(args: &[String]) -> Result<HelperOptions, String> {
    let mut options = HelperOptions::default();
    let mut game_arguments = false;
    let mut index = 0usize;
    while index < args.len() {
        let option = args[index].as_str();
        if game_arguments {
            options.arguments.push(args[index].clone());
            index += 1;
            continue;
        }
        match option {
            "--help" | "-h" | "/?" => {
                options.help = true;
                return Ok(options);
            }
            "--" => game_arguments = true,
            "--game" if index + 1 < args.len() && options.game.as_os_str().is_empty() => {
                index += 1;
                options.game = PathBuf::from(&args[index]);
            }
            "--parent" if index + 1 < args.len() && options.parent.is_none() => {
                index += 1;
                options.parent = Some(PathBuf::from(&args[index]));
            }
            "--status" if index + 1 < args.len() && options.status_file.is_none() => {
                index += 1;
                options.status_file = Some(PathBuf::from(&args[index]));
            }
            other => return Err(format!("invalid launch option: {other}")),
        }
        index += 1;
    }

    // 只做纯字符串校验，不查文件系统 —— 这样本函数在任何平台都能单测。
    // 「文件是否存在」由 run_helper 在解析之后检查（与上游的退出码一致）。
    let file_name = options
        .game
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default();
    if !file_name.eq_ignore_ascii_case("Endfield.exe") {
        return Err("specify --game <Endfield.exe>".to_string());
    }
    options.game = absolute(&options.game);
    options.parent = options.parent.as_deref().map(absolute);
    options.status_file = options.status_file.as_deref().map(absolute);
    Ok(options)
}

/// 词法绝对化（不解析符号链接），等价于上游的 `absolute().lexically_normal()`。
pub(crate) fn absolute(path: &Path) -> PathBuf {
    std::path::absolute(path).unwrap_or_else(|_| path.to_path_buf())
}

// ============================ Windows 实现 ============================

#[cfg(target_os = "windows")]
mod win {
    use super::*;

    use std::ffi::c_void;
    use std::fs::File;
    use std::os::windows::fs::OpenOptionsExt;
    use std::os::windows::io::AsRawHandle;
    use std::ptr;
    use std::time::Duration;

    use windows_sys::core::{GUID, PCWSTR, PWSTR};
    use windows_sys::Win32::Foundation::{
        CloseHandle, GetLastError, LocalFree, SetHandleInformation, ERROR_CANCELLED,
        ERROR_NO_MORE_ITEMS, ERROR_SUCCESS, HANDLE, HANDLE_FLAG_INHERIT, INVALID_HANDLE_VALUE,
        WAIT_OBJECT_0, WAIT_TIMEOUT,
    };
    use windows_sys::Win32::Security::Cryptography::{
        szOID_ORGANIZATION_NAME, CertGetNameStringW, CERT_NAME_ATTR_TYPE,
    };
    use windows_sys::Win32::Security::WinTrust::{
        WTHelperGetProvSignerFromChain, WTHelperProvDataFromStateData, WinVerifyTrust,
        CRYPT_PROVIDER_SGNR, WINTRUST_ACTION_GENERIC_VERIFY_V2, WINTRUST_DATA, WINTRUST_FILE_INFO,
        WTD_CACHE_ONLY_URL_RETRIEVAL, WTD_CHOICE_FILE, WTD_REVOCATION_CHECK_NONE, WTD_REVOKE_NONE,
        WTD_STATEACTION_CLOSE, WTD_STATEACTION_VERIFY, WTD_UI_NONE,
    };
    use windows_sys::Win32::Security::{
        GetTokenInformation, TokenElevation, TOKEN_ELEVATION, TOKEN_QUERY,
    };
    use windows_sys::Win32::System::Console::GetConsoleWindow;
    use windows_sys::Win32::System::Diagnostics::Debug::{
        FormatMessageW, FORMAT_MESSAGE_ALLOCATE_BUFFER, FORMAT_MESSAGE_FROM_SYSTEM,
        FORMAT_MESSAGE_IGNORE_INSERTS,
    };
    use windows_sys::Win32::System::Environment::{
        ExpandEnvironmentStringsW, GetEnvironmentVariableW,
    };
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
        SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };
    use windows_sys::Win32::System::Registry::{
        RegCloseKey, RegEnumKeyExW, RegOpenKeyExW, RegQueryValueExW, HKEY, HKEY_CLASSES_ROOT,
        HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, KEY_ENUMERATE_SUB_KEYS, KEY_QUERY_VALUE,
        KEY_WOW64_32KEY, KEY_WOW64_64KEY, REG_EXPAND_SZ, REG_SZ,
    };
    use windows_sys::Win32::System::Threading::{
        CreateProcessW, DeleteProcThreadAttributeList, GetCurrentProcess, GetExitCodeProcess,
        GetProcessId, InitializeProcThreadAttributeList, OpenProcessToken, TerminateProcess,
        UpdateProcThreadAttribute, WaitForSingleObject, CREATE_NO_WINDOW, CREATE_SUSPENDED,
        DETACHED_PROCESS, EXTENDED_STARTUPINFO_PRESENT, INFINITE, LPPROC_THREAD_ATTRIBUTE_LIST,
        PROCESS_INFORMATION, PROC_THREAD_ATTRIBUTE_HANDLE_LIST,
        PROC_THREAD_ATTRIBUTE_PARENT_PROCESS, STARTF_USESHOWWINDOW, STARTUPINFOEXW, STARTUPINFOW,
    };
    use windows_sys::Win32::UI::Shell::{
        CommandLineToArgvW, ShellExecuteExW, SEE_MASK_FLAG_NO_UI, SEE_MASK_NOASYNC,
        SEE_MASK_NOCLOSEPROCESS, SEE_MASK_NO_CONSOLE, SHELLEXECUTEINFOW,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{ShowWindow, SW_HIDE, SW_SHOWNORMAL};

    /// `FILE_SHARE_READ`：只允许别人读。没有 WRITE/DELETE 共享，所以该文件在本句柄存活
    /// 期间无法被写入、改名或替换 —— 这正是「验签 → 创建进程」窗口期需要的 TOCTOU 保护。
    const FILE_SHARE_READ: u32 = 0x0000_0001;

    /// 等待 helper 确认「已创建游戏进程」的宽限期。helper 若在此窗口内就退出，说明它没走
    /// 到等待游戏那一步（启动阶段失败），据此把失败原因回传给界面。正常启动耗时远低于此值。
    const HELPER_GRACE: Duration = Duration::from_millis(2500);

    /// 等待结束游戏 helper 的上限。helper 只做一次进程快照 + `TerminateProcess`，随后最多
    /// 等 1.5 秒确认进程消失，因此这个值只需覆盖「UAC 确认之后的那一小段」。
    const KILL_HELPER_TIMEOUT: Duration = Duration::from_secs(10);

    // ---------------------------- 句柄与错误文本 ----------------------------

    /// 拥有一个内核句柄，Drop 时关闭。null 与 `INVALID_HANDLE_VALUE` 视为「无句柄」。
    struct OwnedHandle(HANDLE);

    impl OwnedHandle {
        fn new(value: HANDLE) -> Self {
            Self(value)
        }

        fn get(&self) -> HANDLE {
            self.0
        }

        fn is_valid(&self) -> bool {
            !self.0.is_null() && self.0 != INVALID_HANDLE_VALUE
        }

        /// 取走句柄（调用方负责关闭），使 Drop 不再重复关闭。
        fn take(&mut self) -> HANDLE {
            std::mem::replace(&mut self.0, ptr::null_mut())
        }
    }

    impl Drop for OwnedHandle {
        fn drop(&mut self) {
            if self.is_valid() {
                unsafe { CloseHandle(self.0) };
            }
        }
    }

    // 内核句柄是进程级对象，WaitForSingleObject / TerminateProcess / CloseHandle 都允许
    // 在任意线程调用；直接启动路径需要把游戏与挂起父进程的句柄移交给后台清理线程。
    unsafe impl Send for OwnedHandle {}

    /// 当前进程是否以管理员权限运行（令牌的 `TokenElevation` 为真）。
    ///
    /// 用于决定游戏由谁创建：已提权时直接在本进程创建，未提权时才走 runas helper。
    pub fn process_is_elevated() -> bool {
        unsafe {
            let mut token: HANDLE = ptr::null_mut();
            if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) == 0 {
                return false;
            }
            let mut elevation = TOKEN_ELEVATION { TokenIsElevated: 0 };
            let mut returned = 0u32;
            let read = GetTokenInformation(
                token,
                TokenElevation,
                &mut elevation as *mut TOKEN_ELEVATION as *mut c_void,
                std::mem::size_of::<TOKEN_ELEVATION>() as u32,
                &mut returned,
            );
            CloseHandle(token);
            read != 0 && elevation.TokenIsElevated != 0
        }
    }

    /// 复刻 `WindowsError`：`<操作> (Win32 <码>)` + 系统本地化文本（740 额外给出提权提示）。
    fn windows_error(operation: &str, code: u32) -> String {
        let mut result = format!("{operation} (Win32 {code})");
        let mut message: PWSTR = ptr::null_mut();
        let length = unsafe {
            FormatMessageW(
                FORMAT_MESSAGE_ALLOCATE_BUFFER
                    | FORMAT_MESSAGE_FROM_SYSTEM
                    | FORMAT_MESSAGE_IGNORE_INSERTS,
                ptr::null(),
                code,
                0,
                // 带 ALLOCATE_BUFFER 时该参数是「指向缓冲指针的指针」，类型上看仍是 PWSTR。
                &mut message as *mut PWSTR as PWSTR,
                0,
                ptr::null(),
            )
        };
        if length > 0 && !message.is_null() {
            let text = unsafe { std::slice::from_raw_parts(message, length as usize) };
            let text = String::from_utf16_lossy(text);
            result.push_str(": ");
            result.push_str(text.trim());
            unsafe { LocalFree(message as *mut c_void) };
        }
        if code == windows_sys::Win32::Foundation::ERROR_ELEVATION_REQUIRED {
            result
                .push_str(" — administrator privileges are required; allow the Windows UAC prompt");
        }
        result
    }

    fn last_error() -> u32 {
        unsafe { GetLastError() }
    }

    /// 隐藏控制台窗口（而不是 `FreeConsole`）。
    ///
    /// release 构建是 windows 子系统，本就没有控制台；debug 构建是控制台子系统，跨提权边界
    /// 启动时系统会新建一个控制台。隐藏它即可 —— 不能 `FreeConsole`，因为 `utils::logger`
    /// 每条日志都会 `eprintln!`，而 std 在写标准流失败时会 panic。
    fn ensure_console_hidden() {
        unsafe {
            let window = GetConsoleWindow();
            if !window.is_null() {
                ShowWindow(window, SW_HIDE);
            }
        }
    }

    // ---------------------------- 注册表（发现安装位置） ----------------------------

    /// 拥有一个注册表键，Drop 时关闭。
    struct RegistryKey(HKEY);

    impl Drop for RegistryKey {
        fn drop(&mut self) {
            unsafe { RegCloseKey(self.0) };
        }
    }

    fn open_key(root: HKEY, path: &str, access: u32) -> Option<RegistryKey> {
        let path = wide(path);
        let mut key: HKEY = ptr::null_mut();
        let status = unsafe { RegOpenKeyExW(root, path.as_ptr(), 0, access, &mut key) };
        if status != ERROR_SUCCESS {
            return None;
        }
        Some(RegistryKey(key))
    }

    /// 复刻 `ReadRegistry`：只接受 `REG_SZ` / `REG_EXPAND_SZ`，单次读取上限 64 KiB，
    /// 且对 `REG_EXPAND_SZ` 做环境变量展开（上限 32 KiB）。
    fn read_registry(root: HKEY, path: &str, name: Option<&str>, view: u32) -> Option<String> {
        let key = open_key(root, path, KEY_QUERY_VALUE | view)?;
        let name_wide = name.map(wide);
        let name_ptr: PCWSTR = name_wide.as_ref().map_or(ptr::null(), |name| name.as_ptr());

        let mut kind = 0u32;
        let mut bytes = 0u32;
        let status = unsafe {
            RegQueryValueExW(
                key.0,
                name_ptr,
                ptr::null(),
                &mut kind,
                ptr::null_mut(),
                &mut bytes,
            )
        };
        if status != ERROR_SUCCESS
            || (kind != REG_SZ && kind != REG_EXPAND_SZ)
            || bytes > 65536
            || bytes == 0
        {
            return None;
        }

        let mut buffer = vec![0u16; bytes as usize / 2 + 1];
        let status = unsafe {
            RegQueryValueExW(
                key.0,
                name_ptr,
                ptr::null(),
                ptr::null_mut(),
                buffer.as_mut_ptr() as *mut u8,
                &mut bytes,
            )
        };
        if status != ERROR_SUCCESS {
            return None;
        }
        let text = trim_at_nul(&buffer);

        if kind != REG_EXPAND_SZ {
            return Some(text);
        }
        let source = wide(&text);
        let required = unsafe { ExpandEnvironmentStringsW(source.as_ptr(), ptr::null_mut(), 0) };
        if required == 0 || required > 32768 {
            return None;
        }
        let mut expanded = vec![0u16; required as usize];
        if unsafe { ExpandEnvironmentStringsW(source.as_ptr(), expanded.as_mut_ptr(), required) }
            == 0
        {
            return None;
        }
        Some(trim_at_nul(&expanded))
    }

    /// 复刻 `Subkeys`：枚举子键名。
    fn subkeys(root: HKEY, path: &str, view: u32) -> Vec<String> {
        let mut names = Vec::new();
        let Some(key) = open_key(root, path, KEY_ENUMERATE_SUB_KEYS | view) else {
            return names;
        };
        for index in 0u32.. {
            let mut name = [0u16; 256];
            let mut size = name.len() as u32;
            let status = unsafe {
                RegEnumKeyExW(
                    key.0,
                    index,
                    name.as_mut_ptr(),
                    &mut size,
                    ptr::null(),
                    ptr::null_mut(),
                    ptr::null_mut(),
                    ptr::null_mut(),
                )
            };
            if status == ERROR_NO_MORE_ITEMS {
                break;
            }
            if status == ERROR_SUCCESS {
                names.push(String::from_utf16_lossy(&name[..size as usize]));
            }
        }
        names
    }

    fn trim_at_nul(buffer: &[u16]) -> String {
        let end = buffer.iter().position(|&c| c == 0).unwrap_or(buffer.len());
        String::from_utf16_lossy(&buffer[..end])
    }

    // ---------------------------- 启动器发现 ----------------------------

    fn add_root(roots: &mut Vec<PathBuf>, path: &Path) {
        if path.as_os_str().is_empty() {
            return;
        }
        let mut root = path.to_path_buf();
        if root
            .extension()
            .is_some_and(|extension| extension.to_string_lossy().eq_ignore_ascii_case("exe"))
        {
            root = root.parent().map(Path::to_path_buf).unwrap_or(root);
        }
        let duplicate = roots.iter().any(|existing| {
            existing
                .to_string_lossy()
                .eq_ignore_ascii_case(&root.to_string_lossy())
        });
        if !duplicate {
            roots.push(root);
        }
    }

    /// 复刻 `InstalledRoots`：安装根目录来自「启动器的 URL 协议注册」「卸载项」「默认安装
    /// 位置」三类来源，全部都要试 —— 只有协议键能报告那个**装 Games.exe 的版本目录**。
    fn installed_roots() -> Vec<PathBuf> {
        let mut roots = Vec::new();

        for protocol in subkeys(HKEY_CLASSES_ROOT, "", 0) {
            if !protocol
                .to_ascii_lowercase()
                .starts_with("hypergryphlauncher")
            {
                continue;
            }
            let command_path = format!("{protocol}\\shell\\open\\command");
            let Some(command) = read_registry(HKEY_CLASSES_ROOT, &command_path, None, 0) else {
                continue;
            };
            let command = wide(&command);
            let mut count = 0i32;
            let arguments = unsafe { CommandLineToArgvW(command.as_ptr(), &mut count) };
            if !arguments.is_null() {
                if count > 0 {
                    let first = unsafe { *arguments };
                    if !first.is_null() {
                        let mut length = 0usize;
                        while unsafe { *first.add(length) } != 0 {
                            length += 1;
                        }
                        let text = String::from_utf16_lossy(unsafe {
                            std::slice::from_raw_parts(first, length)
                        });
                        let file_name = Path::new(&text)
                            .file_name()
                            .map(|name| name.to_string_lossy().into_owned())
                            .unwrap_or_default();
                        if file_name.eq_ignore_ascii_case("Launcher.exe") {
                            add_root(&mut roots, Path::new(&text));
                        }
                    }
                }
                unsafe { LocalFree(arguments as *mut c_void) };
            }
        }

        const UNINSTALL: &str = "SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall";
        for hive in [HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE] {
            for view in [KEY_WOW64_64KEY, KEY_WOW64_32KEY] {
                for child in subkeys(hive, UNINSTALL, view) {
                    let key = format!("{UNINSTALL}\\{child}");
                    let name = read_registry(hive, &key, Some("DisplayName"), view);
                    let is_launcher = name.is_some_and(|name| {
                        name == "鹰角启动器" || name.eq_ignore_ascii_case("Hypergryph Launcher")
                    });
                    if !is_launcher {
                        continue;
                    }
                    if let Some(location) = read_registry(hive, &key, Some("InstallLocation"), view)
                    {
                        add_root(&mut roots, Path::new(&location));
                    }
                }
            }
        }

        for variable in ["ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA"] {
            let name = wide(variable);
            let mut value = vec![0u16; 32768];
            let length =
                unsafe { GetEnvironmentVariableW(name.as_ptr(), value.as_mut_ptr(), 32768) };
            if length > 0 && (length as usize) < value.len() {
                let base = trim_at_nul(&value[..length as usize]);
                add_root(&mut roots, &Path::new(&base).join("Hypergryph Launcher"));
            }
        }

        roots
    }

    // ---------------------------- 签名校验 ----------------------------

    /// WinTrust 校验状态。Drop 时用 `WTD_STATEACTION_CLOSE` 释放 provider 状态 ——
    /// 漏掉这一步会泄漏状态，是 `WinVerifyTrust` 的常见误用。
    struct TrustState {
        policy: GUID,
        data: WINTRUST_DATA,
    }

    impl Drop for TrustState {
        fn drop(&mut self) {
            self.data.dwStateAction = WTD_STATEACTION_CLOSE;
            unsafe {
                WinVerifyTrust(
                    ptr::null_mut(),
                    &mut self.policy,
                    &mut self.data as *mut WINTRUST_DATA as *mut c_void,
                );
            }
        }
    }

    /// 已通过校验的官方启动器；`file` 保持打开直到调用方显式释放。
    struct VerifiedLauncher {
        executable: PathBuf,
        file: Option<File>,
    }

    /// 复刻 `VerifyOfficialLauncher`：文件必须名为 `Games.exe`；用**独占只读**句柄交给
    /// WinTrust（校验的就是将要启动的那份字节），再确认签名者组织为官方发行方。
    fn verify_official_launcher(input: &Path) -> Result<VerifiedLauncher, LaunchError> {
        let file_name = input
            .file_name()
            .map(|name| name.to_string_lossy().into_owned())
            .unwrap_or_default();
        if !file_name.eq_ignore_ascii_case("Games.exe") {
            return Err(LaunchError::new(
                LaunchToken::NoLauncher,
                "the official parent must be Games.exe",
            ));
        }

        let path = absolute(input);
        let file = std::fs::OpenOptions::new()
            .read(true)
            .share_mode(FILE_SHARE_READ)
            .open(&path)
            .map_err(|error| {
                LaunchError::new(
                    LaunchToken::NoLauncher,
                    format!("cannot read official launcher {}: {error}", path.display()),
                )
            })?;

        let path_wide = wide(&path.to_string_lossy());
        let mut info = WINTRUST_FILE_INFO::default();
        info.cbStruct = std::mem::size_of::<WINTRUST_FILE_INFO>() as u32;
        info.pcwszFilePath = path_wide.as_ptr();
        // 给句柄而不是只给路径：WinTrust 校验的是这个句柄指向的文件对象。
        info.hFile = file.as_raw_handle() as HANDLE;

        let mut data = WINTRUST_DATA::default();
        data.cbStruct = std::mem::size_of::<WINTRUST_DATA>() as u32;
        data.dwUIChoice = WTD_UI_NONE;
        data.fdwRevocationChecks = WTD_REVOKE_NONE;
        data.dwUnionChoice = WTD_CHOICE_FILE;
        data.Anonymous.pFile = &mut info;
        data.dwStateAction = WTD_STATEACTION_VERIFY;
        data.dwProvFlags = WTD_CACHE_ONLY_URL_RETRIEVAL | WTD_REVOCATION_CHECK_NONE;

        let mut trust = TrustState {
            policy: WINTRUST_ACTION_GENERIC_VERIFY_V2,
            data,
        };
        let status = unsafe {
            WinVerifyTrust(
                ptr::null_mut(),
                &mut trust.policy,
                &mut trust.data as *mut WINTRUST_DATA as *mut c_void,
            )
        };
        if status != ERROR_SUCCESS as i32 {
            return Err(LaunchError::new(
                LaunchToken::NoLauncher,
                format!(
                    "signature verification failed for {} (WinTrust 0x{:08x}); repair the official launcher installation",
                    path.display(),
                    status
                ),
            ));
        }

        // 验签通过只说明「文件没被改、证书链可信」；发行者身份必须另外钉死，
        // 否则任何持有受信任代码签名证书的人签一个叫 Games.exe 的文件都能过关。
        let organization = unsafe { signer_organization(trust.data.hWVTStateData) };
        if !is_official_publisher(&organization) {
            return Err(LaunchError::new(
                LaunchToken::NoLauncher,
                format!(
                    "launcher signer is not the official publisher (organization: \"{organization}\")"
                ),
            ));
        }

        Ok(VerifiedLauncher {
            executable: path,
            file: Some(file),
        })
    }

    /// 从校验状态里取第 0 个签名者（非副署签名者）证书链的**末端实体证书**，读它的 `O` 字段。
    /// 必须在 `TrustState` 存活期间调用 —— 证书内存属于 provider 状态。
    unsafe fn signer_organization(state: HANDLE) -> String {
        if state.is_null() || state == INVALID_HANDLE_VALUE {
            return String::new();
        }
        let provider = WTHelperProvDataFromStateData(state);
        if provider.is_null() {
            return String::new();
        }
        let signer: *mut CRYPT_PROVIDER_SGNR = WTHelperGetProvSignerFromChain(provider, 0, 0, 0);
        if signer.is_null() {
            return String::new();
        }
        let signer = &*signer;
        if signer.csCertChain == 0 || signer.pasCertChain.is_null() {
            return String::new();
        }
        let certificate = (*signer.pasCertChain).pCert;
        if certificate.is_null() {
            return String::new();
        }
        let parameter = szOID_ORGANIZATION_NAME as *const c_void;
        let length = CertGetNameStringW(
            certificate,
            CERT_NAME_ATTR_TYPE,
            0,
            parameter,
            ptr::null_mut(),
            0,
        );
        if length <= 1 {
            return String::new();
        }
        let mut buffer = vec![0u16; length as usize];
        CertGetNameStringW(
            certificate,
            CERT_NAME_ATTR_TYPE,
            0,
            parameter,
            buffer.as_mut_ptr(),
            length,
        );
        buffer.truncate(length as usize - 1); // 去掉结尾 NUL，与上游 resize(length - 1) 一致
        String::from_utf16_lossy(&buffer)
    }

    /// 复刻 `FindOfficialLauncher`：给了 `--parent` 就只校验它，否则枚举候选并按版本降序
    /// （最新优先）逐个校验，返回第一个通过的。
    fn find_official_launcher(requested: Option<&Path>) -> Result<VerifiedLauncher, LaunchError> {
        if let Some(requested) = requested {
            return verify_official_launcher(requested);
        }

        let mut candidates: Vec<PathBuf> = Vec::new();
        for root in installed_roots() {
            let direct = root.join("Games.exe");
            if direct.is_file() {
                candidates.push(direct);
            }
            let Ok(entries) = std::fs::read_dir(&root) else {
                continue;
            };
            for entry in entries.flatten() {
                let candidate = entry.path().join("Games.exe");
                if !version_key(&candidate).is_empty() && candidate.is_file() {
                    candidates.push(candidate);
                }
            }
        }
        // 稳定降序：版本目录名解析失败（空 key）的候选排最后。
        candidates.sort_by(|left, right| version_key(right).cmp(&version_key(left)));

        let mut last: Option<LaunchError> = None;
        for candidate in candidates {
            match verify_official_launcher(&candidate) {
                Ok(launcher) => return Ok(launcher),
                Err(error) => last = Some(error),
            }
        }
        Err(LaunchError::new(
            LaunchToken::NoLauncher,
            last.map(|error| error.detail).unwrap_or_else(|| {
                "no installed official Hypergryph launcher was found".to_string()
            }),
        ))
    }

    // ---------------------------- 挂起的官方父进程 ----------------------------

    /// 拥有那个**挂起的**官方启动器进程，并负责收尾。
    struct OfficialParent {
        process: OwnedHandle,
        pid: u32,
    }

    impl OfficialParent {
        /// 复刻 `OfficialParent::Start`。要求校验时打开的独占句柄仍然有效 ——
        /// 它保证「验签」与「创建进程」之间那个 exe 不可能被替换。
        fn start(launcher: &VerifiedLauncher) -> Result<Self, String> {
            if launcher.file.is_none() {
                return Err(
                    "invalid verified launcher state: file handle released before process creation"
                        .to_string(),
                );
            }
            let executable = launcher.executable.to_string_lossy().into_owned();
            let executable_wide = wide(&executable);
            let mut command = Vec::new();
            quote_argument(&executable, &mut command);
            let directory = launcher
                .executable
                .parent()
                .map(|parent| parent.to_string_lossy().into_owned())
                .unwrap_or_default();
            let directory_wide = wide(&directory);

            let mut startup = STARTUPINFOW::default();
            startup.cb = std::mem::size_of::<STARTUPINFOW>() as u32;
            startup.dwFlags = STARTF_USESHOWWINDOW;
            startup.wShowWindow = SW_HIDE as u16;

            let mut process = PROCESS_INFORMATION::default();
            // CREATE_SUSPENDED 让启动器的主线程永久挂起：它永远不会执行，因此没有界面、
            // 没有启动器逻辑；只有映像与签名留在那里供游戏的父进程检查读取。
            let created = unsafe {
                CreateProcessW(
                    executable_wide.as_ptr(),
                    command.as_mut_ptr(),
                    ptr::null(),
                    ptr::null(),
                    0,
                    CREATE_SUSPENDED | CREATE_NO_WINDOW,
                    ptr::null(),
                    directory_wide.as_ptr(),
                    &startup,
                    &mut process,
                )
            };
            if created == 0 {
                return Err(windows_error(
                    "Create official launcher parent",
                    last_error(),
                ));
            }

            // 线程句柄立即关闭：线程对象由进程持有，没有任何地方会 ResumeThread，
            // 所以主线程依旧永久挂起（关句柄不等于结束线程）。
            unsafe { CloseHandle(process.hThread) };
            Ok(Self {
                process: OwnedHandle::new(process.hProcess),
                pid: process.dwProcessId,
            })
        }

        /// 复刻 `OfficialParent::CreateGame`：用属性列表把挂起的启动器指定为游戏进程的父进程。
        fn create_game(
            &self,
            game: &Path,
            arguments: &[String],
        ) -> Result<(OwnedHandle, u32), String> {
            // 两段式：先问需要多大，再按指针宽度对齐分配，最后初始化。
            let mut size = 0usize;
            unsafe { InitializeProcThreadAttributeList(ptr::null_mut(), 1, 0, &mut size) };
            if size == 0 {
                return Err(windows_error("Prepare parent attributes", last_error()));
            }
            let mut storage = vec![0usize; size.div_ceil(std::mem::size_of::<usize>())];
            let list = storage.as_mut_ptr() as LPPROC_THREAD_ATTRIBUTE_LIST;
            let mut actual = size;
            if unsafe { InitializeProcThreadAttributeList(list, 1, 0, &mut actual) } == 0 {
                return Err(windows_error("Initialize parent attributes", last_error()));
            }

            // 无论从哪条路径返回都会删除属性列表。
            struct AttributeList(LPPROC_THREAD_ATTRIBUTE_LIST);
            impl Drop for AttributeList {
                fn drop(&mut self) {
                    unsafe { DeleteProcThreadAttributeList(self.0) };
                }
            }
            let _attributes = AttributeList(list);
            // `parent` 必须活到 CreateProcessW 返回：属性只保存指向它的指针。
            let parent = self.process.get();
            if unsafe {
                UpdateProcThreadAttribute(
                    list,
                    0,
                    PROC_THREAD_ATTRIBUTE_PARENT_PROCESS as usize,
                    &parent as *const HANDLE as *const c_void,
                    std::mem::size_of::<HANDLE>(),
                    ptr::null_mut(),
                    ptr::null(),
                )
            } == 0
            {
                return Err(windows_error("Set official parent", last_error()));
            }

            let mut startup = STARTUPINFOEXW::default();
            // 用属性列表时 cb 必须是 STARTUPINFOEX 的大小，且要传 &StartupInfo。
            startup.StartupInfo.cb = std::mem::size_of::<STARTUPINFOEXW>() as u32;
            startup.lpAttributeList = list;

            let executable = game.to_string_lossy().into_owned();
            let executable_wide = wide(&executable);
            let mut command = quote_command_line(&executable, arguments);
            let directory = game
                .parent()
                .map(|parent| parent.to_string_lossy().into_owned())
                .unwrap_or_default();
            let directory_wide = wide(&directory);

            let mut process = PROCESS_INFORMATION::default();
            // 游戏自身不挂起：没有任何东西要注入，它拿到官方父进程后就该跑起来。
            let created = unsafe {
                CreateProcessW(
                    executable_wide.as_ptr(),
                    command.as_mut_ptr(),
                    ptr::null(),
                    ptr::null(),
                    0,
                    EXTENDED_STARTUPINFO_PRESENT | CREATE_NO_WINDOW,
                    ptr::null(),
                    directory_wide.as_ptr(),
                    &startup.StartupInfo,
                    &mut process,
                )
            };
            if created == 0 {
                return Err(windows_error("Create game process", last_error()));
            }

            unsafe { CloseHandle(process.hThread) };
            Ok((OwnedHandle::new(process.hProcess), process.dwProcessId))
        }

        /// 移交所有权：关闭本进程持有的父进程句柄，但**不**终止它。
        ///
        /// 直接 `drop` 会触发 `TerminateProcess`；而句柄关闭本身对进程没有任何影响。
        /// 会话驻守进程已继承同一父进程的句柄并接管其生命周期，应用进程这边只须
        /// 关掉自己的副本。
        fn release(&mut self) {
            let handle = self.process.take();
            if !handle.is_null() && handle != INVALID_HANDLE_VALUE {
                unsafe { CloseHandle(handle) };
            }
        }
    }

    impl Drop for OfficialParent {
        fn drop(&mut self) {
            // 只终止本进程创建的启动器，并等它真正消失（上游 ~OfficialParent）。
            if !self.process.is_valid() {
                return;
            }
            let handle = self.process.get();
            unsafe {
                if WaitForSingleObject(handle, 0) == WAIT_TIMEOUT
                    && TerminateProcess(handle, 0) == 0
                {
                    tracing::error!(
                        "[launcher] {}",
                        windows_error("Clean up owned launcher parent", last_error())
                    );
                    return;
                }
                WaitForSingleObject(handle, 5000);
            }
        }
    }

    fn wait_for_game(process: HANDLE) -> Result<u32, String> {
        unsafe {
            if WaitForSingleObject(process, INFINITE) != WAIT_OBJECT_0 {
                return Err(windows_error("Wait for game exit", last_error()));
            }
            let mut code = 0u32;
            if GetExitCodeProcess(process, &mut code) == 0 {
                return Err(windows_error("Read game exit status", last_error()));
            }
            Ok(code)
        }
    }

    /// 创建游戏成功后写入 pid。调用方用它区分「helper 启动阶段失败」与「游戏很快退出」。
    fn write_status_file(path: &Path, game_pid: u32) {
        if let Err(error) = std::fs::write(path, format!("pid={game_pid}\n")) {
            tracing::warn!(
                "[launcher] could not write status file {}: {error}",
                path.display()
            );
        }
    }

    // ---------------------------- 当前进程直接启动（已提权） ----------------------------

    /// 会话清理 Job：句柄由**会话驻守进程**继承并持有，驻守进程退出（= 游戏退出）时关闭
    /// 句柄，内核按 `KILL_ON_JOB_CLOSE` 终止挂起的官方启动器。应用进程在驻守进程拉起后
    /// 就不再持有它 —— 应用退出（含崩溃）因此不会连带结束游戏。
    struct LauncherJob(OwnedHandle);

    impl LauncherJob {
        fn create() -> Result<Self, String> {
            let handle = unsafe { CreateJobObjectW(ptr::null(), ptr::null()) };
            if handle.is_null() {
                return Err(windows_error("Create launcher cleanup job", last_error()));
            }
            let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = unsafe { std::mem::zeroed() };
            info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            let configured = unsafe {
                SetInformationJobObject(
                    handle,
                    JobObjectExtendedLimitInformation,
                    &info as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION as *const c_void,
                    std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
                )
            };
            if configured == 0 {
                let error = windows_error("Configure launcher cleanup job", last_error());
                unsafe { CloseHandle(handle) };
                return Err(error);
            }
            Ok(Self(OwnedHandle::new(handle)))
        }

        fn assign(&self, process: HANDLE) -> Result<(), String> {
            if unsafe { AssignProcessToJobObject(self.0.get(), process) } == 0 {
                return Err(windows_error(
                    "Assign launcher to cleanup job",
                    last_error(),
                ));
            }
            Ok(())
        }
    }

    /// 已提权时在本进程内完成「挂起官方父进程 + 创建游戏」。
    ///
    /// 与 helper 路径的差别只在**由谁创建游戏**：Steam 以非 Steam 游戏方式拉起本应用时，
    /// `gameoverlayrenderer64.dll` 注入的是本进程；保持这条 CreateProcess 链，overlay 才能
    /// 继续注入到游戏。若改由 runas helper 创建，overlay 的注入链会在提权边界处断开。
    ///
    /// 创建完成后立即拉起独立的**会话驻守进程**并移交清理职责（见
    /// [`spawn_session_keeper`]），让游戏进程与应用进程的生命周期彻底解耦：应用退出
    /// （用户关窗、更新重启、崩溃）不再终止挂起的父进程，游戏可以继续运行到自然结束。
    /// 驻守进程拉起失败时回退为旧的进程内等待线程 —— 那时游戏仍随应用退出而结束，
    /// 但不会留下残骸。
    fn launch_in_process(
        mut launcher: VerifiedLauncher,
        game: &Path,
        arguments: &[String],
        status_file: Option<&Path>,
    ) -> Result<ElevatedLaunch, LaunchError> {
        let mut parent = OfficialParent::start(&launcher)
            .map_err(|error| LaunchError::new(LaunchToken::Create, error))?;
        tracing::info!(
            "[launcher] suspended official parent created in-process, pid {}",
            parent.pid
        );
        // 映像已映射、签名已读；释放文件句柄，好让官方更新器能在游戏运行期间替换启动器。
        launcher.file = None;

        let (game_process, game_pid) = parent
            .create_game(game, arguments)
            .map_err(|error| LaunchError::new(LaunchToken::Create, error))?;
        tracing::info!("[launcher] game process created in-process, pid {game_pid}");
        if let Some(status_file) = status_file {
            write_status_file(status_file, game_pid);
        }

        // 清理 Job 失败不影响启动；最坏情况只是没有 Job 兜底，驻守进程仍会显式终止父进程。
        let job = match LauncherJob::create() {
            Ok(job) => {
                if let Err(error) = job.assign(parent.process.get()) {
                    tracing::warn!(
                        "[launcher] {error} — the suspended launcher may outlive this process"
                    );
                }
                Some(job)
            }
            Err(error) => {
                tracing::warn!(
                    "[launcher] {error} — the suspended launcher may outlive this process"
                );
                None
            }
        };

        let keeper = spawn_session_keeper(
            game_process.get(),
            parent.process.get(),
            job.as_ref().map(|job| job.0.get()),
        );
        match keeper {
            Ok(keeper_pid) => {
                tracing::info!("[launcher] session keeper started, pid {keeper_pid}");
                // 移交完成：本进程关掉自己的句柄副本即可（关句柄不会终止任何进程）。
                // 挂起父进程的生命周期由驻守进程持有，游戏退出后才被终止。
                drop(job);
                parent.release();
                drop(game_process);
            }
            Err(error) => {
                tracing::warn!(
                    "[launcher] {error} — falling back to in-process cleanup; \
                     the game will exit together with this process"
                );
                // 游戏退出后终止挂起的官方父进程；应用先退出时由 Job 兜底（旧行为）。
                std::thread::spawn(move || {
                    match wait_for_game(game_process.get()) {
                        Ok(code) => tracing::info!(
                            "[launcher] game exited with code {code}; cleaning up suspended parent"
                        ),
                        Err(error) => tracing::error!("[launcher] {error}"),
                    }
                    // 先让 OfficialParent 主动终止父进程，再关闭 Job（两者都做是幂等的）。
                    drop(parent);
                    drop(job);
                    drop(game_process);
                });
            }
        }

        Ok(ElevatedLaunch { helper_pid: None })
    }

    // ---------------------------- 会话驻守进程 ----------------------------

    /// 当前进程是否由 `launch_in_process` 以会话驻守身份启动；是则驻守游戏会话并返回
    /// 应使用的退出码。与其它 helper 一样由 `lib.rs::run()` 在 logger/Tauri 初始化之前调用。
    pub fn try_run_session_keeper() -> Option<i32> {
        let arguments: Vec<String> = std::env::args_os()
            .map(|argument| argument.to_string_lossy().into_owned())
            .collect();
        if arguments.get(1).map(String::as_str) != Some(SESSION_KEEPER_FLAG) {
            return None;
        }
        // 注意：返回前所有 RAII 对象都要析构完（本函数只是等待，不持有需要清理的资源）。
        Some(run_session_keeper(&arguments[2..]))
    }

    fn run_session_keeper(arguments: &[String]) -> i32 {
        ensure_console_hidden();
        // 与 run_helper 一致：初始化日志便于诊断；驻守进程与提权 helper 一样会持有日志
        // 文件句柄直到游戏退出，logger 以共享写打开，多进程追加没有问题。
        if crate::utils::logger::init_logger().is_ok() {
            crate::utils::logger::init_tracing_subscriber();
            tracing::info!("[launcher] session keeper: {}", arguments.join(" "));
        }

        let options = match parse_keeper_options(arguments) {
            Ok(options) => options,
            Err(error) => {
                tracing::error!("[launcher] invalid session keeper arguments: {error}");
                return exit_code::INVALID_ARGUMENTS;
            }
        };
        if options.help {
            tracing::info!("[launcher] {}", usage());
            return 0;
        }

        // 句柄数值由应用进程经命令行传入，且通过 HANDLE_LIST 只继承这几个句柄，
        // 因此在本进程里直接还原成 HANDLE 使用。
        let game = options.game_handle as HANDLE;
        let parent = options.parent_handle as HANDLE;

        match wait_for_game(game) {
            Ok(code) => tracing::info!(
                "[launcher] session keeper: game exited with code {code}; releasing suspended parent"
            ),
            Err(error) => tracing::error!("[launcher] session keeper: {error}"),
        }

        // 与 OfficialParent::Drop 相同的收尾：显式终止仍在的挂起父进程并等待它消失。
        // 即使下面失败，本进程结束时关闭继承的 Job 句柄，内核仍会按 KILL_ON_JOB_CLOSE
        // 兜底终止。
        unsafe {
            if !parent.is_null() && parent != INVALID_HANDLE_VALUE {
                if WaitForSingleObject(parent, 0) == WAIT_TIMEOUT
                    && TerminateProcess(parent, 0) == 0
                {
                    tracing::error!(
                        "[launcher] session keeper: {}",
                        windows_error("Terminate suspended parent", last_error())
                    );
                }
                WaitForSingleObject(parent, 5000);
            }
        }
        tracing::info!("[launcher] session keeper done");
        0
    }

    /// 拉起会话驻守进程：继承「游戏进程 + 挂起官方父进程 + 清理 Job」句柄，游戏退出后
    /// 才收尾。驻守进程与本进程之间只有普通父子关系 —— Windows 不会随父进程退出级联
    /// 终止子进程，因此应用退出（含崩溃）不影响游戏。
    ///
    /// 句柄通过 `HANDLE_FLAG_INHERIT` + `PROC_THREAD_ATTRIBUTE_HANDLE_LIST` 精确移交：
    /// 只继承这三个句柄，避免把日志/Webview 等无关句柄泄漏给驻守进程。句柄数值随后
    /// 经命令行传给驻守进程（继承的句柄数值不变，可直接还原使用）。
    fn spawn_session_keeper(
        game: HANDLE,
        parent: HANDLE,
        job: Option<HANDLE>,
    ) -> Result<u32, String> {
        let executable = std::env::current_exe()
            .map_err(|error| format!("cannot resolve own executable: {error}"))?;
        let executable_text = executable.to_string_lossy().into_owned();

        let mut inherited: Vec<HANDLE> = vec![game, parent];
        if let Some(job_handle) = job {
            inherited.push(job_handle);
        }
        for &handle in &inherited {
            if unsafe { SetHandleInformation(handle, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT) }
                == 0
            {
                return Err(windows_error(
                    "Prepare session keeper handles",
                    last_error(),
                ));
            }
        }

        // 两段式属性列表（与 OfficialParent::create_game 相同的流程）。
        let mut size = 0usize;
        unsafe { InitializeProcThreadAttributeList(ptr::null_mut(), 1, 0, &mut size) };
        if size == 0 {
            return Err(windows_error(
                "Prepare session keeper attributes",
                last_error(),
            ));
        }
        let mut storage = vec![0usize; size.div_ceil(std::mem::size_of::<usize>())];
        let list = storage.as_mut_ptr() as LPPROC_THREAD_ATTRIBUTE_LIST;
        let mut actual = size;
        if unsafe { InitializeProcThreadAttributeList(list, 1, 0, &mut actual) } == 0 {
            return Err(windows_error(
                "Initialize session keeper attributes",
                last_error(),
            ));
        }
        // 无论从哪条路径返回都会删除属性列表。
        struct KeeperAttributeList(LPPROC_THREAD_ATTRIBUTE_LIST);
        impl Drop for KeeperAttributeList {
            fn drop(&mut self) {
                unsafe { DeleteProcThreadAttributeList(self.0) };
            }
        }
        let _attributes = KeeperAttributeList(list);
        if unsafe {
            UpdateProcThreadAttribute(
                list,
                0,
                PROC_THREAD_ATTRIBUTE_HANDLE_LIST as usize,
                inherited.as_ptr() as *const c_void,
                inherited.len() * std::mem::size_of::<HANDLE>(),
                ptr::null_mut(),
                ptr::null(),
            )
        } == 0
        {
            return Err(windows_error(
                "Set session keeper handle list",
                last_error(),
            ));
        }

        let mut parts: Vec<String> = vec![
            SESSION_KEEPER_FLAG.to_string(),
            "--game-handle".to_string(),
            (game as usize).to_string(),
            "--parent-handle".to_string(),
            (parent as usize).to_string(),
        ];
        if let Some(job_handle) = job {
            parts.push("--job-handle".to_string());
            parts.push((job_handle as usize).to_string());
        }

        let mut command = Vec::new();
        quote_argument(&executable_text, &mut command);
        for part in &parts {
            command.push(b' ' as u16);
            quote_argument(part, &mut command);
        }

        let executable_wide = wide(&executable_text);
        let mut startup = STARTUPINFOEXW::default();
        startup.StartupInfo.cb = std::mem::size_of::<STARTUPINFOEXW>() as u32;
        startup.lpAttributeList = list;

        let mut process = PROCESS_INFORMATION::default();
        // 游戏自身不挂起，驻守进程也不挂起。用 DETACHED_PROCESS 而不是 CREATE_NO_WINDOW：
        // debug 构建是控制台子系统，CREATE_NO_WINDOW 仍会让驻守进程**继承**应用的终端
        // （ensure_console_hidden 会把用户自己的终端藏掉）；DETACHED_PROCESS 则完全不
        // 附着控制台（logger 写 stderr 前有 console_available() 检查，不会 panic）。
        let created = unsafe {
            CreateProcessW(
                executable_wide.as_ptr(),
                command.as_mut_ptr(),
                ptr::null(),
                ptr::null(),
                1, // bInheritHandles：继承范围已被 HANDLE_LIST 钉死在上面几个句柄。
                EXTENDED_STARTUPINFO_PRESENT | DETACHED_PROCESS,
                ptr::null(),
                ptr::null(),
                &startup.StartupInfo,
                &mut process,
            )
        };
        // 无论成败都恢复句柄的非继承标记：应用之后若再用 std::process 起子进程
        // （std 默认 bInheritHandles=TRUE），不应顺带继承这些会话句柄。
        for &handle in &inherited {
            unsafe { SetHandleInformation(handle, HANDLE_FLAG_INHERIT, 0) };
        }
        if created == 0 {
            return Err(windows_error("Start session keeper", last_error()));
        }
        unsafe { CloseHandle(process.hThread) };
        unsafe { CloseHandle(process.hProcess) };
        Ok(process.dwProcessId)
    }

    // ---------------------------- helper：结束游戏 ----------------------------

    /// 当前进程是否由 `launcher_kill_game` 以提权 kill helper 身份启动；是则结束游戏进程
    /// 并返回应使用的退出码。
    ///
    /// 与 [`try_run_helper`] 一样由 `lib.rs::run()` 在 logger/Tauri 初始化之前调用，因此
    /// 这个进程全程没有窗口、没有托盘，唯一副作用就是结束游戏进程。
    pub fn try_run_kill_helper() -> Option<i32> {
        let arguments: Vec<String> = std::env::args_os()
            .map(|argument| argument.to_string_lossy().into_owned())
            .collect();
        if arguments.get(1).map(String::as_str) != Some(KILL_HELPER_FLAG) {
            return None;
        }
        Some(run_kill_helper(&arguments[2..]))
    }

    fn run_kill_helper(arguments: &[String]) -> i32 {
        ensure_console_hidden();
        let options = match parse_kill_options(arguments) {
            Ok(options) => options,
            Err(error) => {
                crate::safe_eprintln!("endfield kill helper: {error}");
                return kill_exit_code::INVALID_ARGUMENTS;
            }
        };
        if options.help {
            crate::safe_eprintln!("{}", usage());
            return 0;
        }

        // 提权进程直接结束同名进程（含子进程树），原生快照 + TerminateProcess。
        use crate::utils::process::TerminateOutcome;
        match crate::utils::process::terminate_processes(&options.process_name) {
            TerminateOutcome::Terminated | TerminateOutcome::Nothing => 0,
            // AccessDenied 在提权上下文里意味着进程受驱动保护，与 StillRunning 同等处理。
            _ => kill_exit_code::STILL_RUNNING,
        }
    }

    // ---------------------------- helper：完整启动流程 ----------------------------

    /// 当前进程是否由 `launcher_start_game` 以提权 helper 身份启动；是则跑完整个流程并
    /// 返回应使用的退出码。`lib.rs::run()` 必须在任何日志/Tauri 初始化之前调用它。
    pub fn try_run_helper() -> Option<i32> {
        let arguments: Vec<String> = std::env::args_os()
            .map(|argument| argument.to_string_lossy().into_owned())
            .collect();
        if arguments.get(1).map(String::as_str) != Some(HELPER_FLAG) {
            return None;
        }
        // 注意：本函数必须先把所有 RAII 对象析构完再返回，外层再 std::process::exit。
        // process::exit 不跑析构函数，若在持有挂起父进程句柄时退出，那个 Games.exe 会永远残留。
        Some(run_helper(&arguments[2..]))
    }

    fn run_helper(arguments: &[String]) -> i32 {
        ensure_console_hidden();
        // 日志失败不致命，但此时**不能**安装 tracing 桥接层：它每条事件都会取全局
        // Logger，而 Logger 未初始化时 `get_logger()` 会 panic（那样游戏就起不来了）。
        // 不装订阅者时所有 tracing 调用天然成为空操作。
        if crate::utils::logger::init_logger().is_ok() {
            crate::utils::logger::init_tracing_subscriber();
            tracing::info!("[launcher] helper: {}", arguments.join(" "));
        }

        let options = match parse_helper_options(arguments) {
            Ok(options) => options,
            Err(error) => {
                tracing::error!("[launcher] invalid arguments: {error}");
                return exit_code::INVALID_ARGUMENTS;
            }
        };
        if options.help {
            tracing::info!("[launcher] {}", usage());
            return 0;
        }
        if !options.game.is_file() {
            tracing::error!(
                "[launcher] game executable not found: {}",
                options.game.display()
            );
            return exit_code::INVALID_ARGUMENTS;
        }

        let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| launch(&options)));
        match outcome {
            Ok(Ok(code)) => code,
            Ok(Err(error)) => {
                tracing::error!("[launcher] {}", error.message());
                tracing::error!("[launcher] helper exiting with code {}", error.exit_code());
                error.exit_code()
            }
            Err(_) => {
                tracing::error!("[launcher] helper panicked; exiting");
                exit_code::CREATE_FAILED
            }
        }
    }

    /// 启动前清理同名旧游戏进程（含崩溃/挂起后残留的提权进程）。
    ///
    /// helper 以管理员权限运行，能终止由它自己创建的游戏进程；应用本身未提权时，
    /// 直接启动路径的结束调用无法结束后者的残留。
    fn kill_existing_game(game: &Path) {
        let Some(file_name) = game.file_name().and_then(|name| name.to_str()) else {
            return;
        };
        use crate::utils::process::TerminateOutcome;

        match crate::utils::process::terminate_processes(file_name) {
            TerminateOutcome::Terminated => {
                tracing::info!("[launcher] terminated existing game processes ({file_name})");
            }
            TerminateOutcome::AccessDenied | TerminateOutcome::StillRunning => {
                tracing::warn!("[launcher] existing {file_name} processes could not be terminated");
            }
            TerminateOutcome::Nothing => {}
        }
    }

    /// 全部 RAII 对象都活在本函数作用域内：返回值先算出来，析构（终止挂起的启动器）
    /// 完成之后调用方才退出进程。
    fn launch(options: &HelperOptions) -> Result<i32, LaunchError> {
        kill_existing_game(&options.game);
        let mut launcher = find_official_launcher(options.parent.as_deref())?;
        tracing::info!(
            "[launcher] official launcher: {}",
            launcher.executable.display()
        );

        let parent = OfficialParent::start(&launcher)
            .map_err(|error| LaunchError::new(LaunchToken::Create, error))?;
        tracing::info!(
            "[launcher] suspended official parent created, pid {}",
            parent.pid
        );
        // 映像已映射、签名已读；释放文件句柄，好让官方更新器能在游戏运行期间替换启动器。
        launcher.file = None;

        let (game, game_pid) = parent
            .create_game(&options.game, &options.arguments)
            .map_err(|error| LaunchError::new(LaunchToken::Create, error))?;
        tracing::info!("[launcher] game process created, pid {game_pid}");
        if let Some(status_file) = &options.status_file {
            write_status_file(status_file, game_pid);
        }

        let code = wait_for_game(game.get())
            .map_err(|error| LaunchError::new(LaunchToken::WaitFailed, error))?;
        tracing::info!("[launcher] game exited with code {code}; cleaning up suspended parent");
        // 作用域结束：OfficialParent 的 Drop 终止挂起的启动器并等待它消失。
        Ok(code as i32)
    }

    // ---------------------------- 未提权一侧：发现 + 提权重启自身 ----------------------------

    /// `ShellExecuteExW` 返回的 helper 进程句柄（唯一能观察提权进程的通道）。
    pub struct HelperProcess {
        handle: Option<OwnedHandle>,
        pid: u32,
    }

    impl HelperProcess {
        pub fn pid(&self) -> u32 {
            self.pid
        }

        /// 宽限期内探测 helper 是否已经退出；`Some(code)` 表示它在启动阶段就结束了。
        fn wait_early_exit(&self, timeout: Duration) -> Option<u32> {
            let handle = self.handle.as_ref()?;
            let milliseconds = timeout.as_millis().min(u32::MAX as u128) as u32;
            unsafe {
                if WaitForSingleObject(handle.get(), milliseconds) != WAIT_OBJECT_0 {
                    return None;
                }
                let mut code = 0u32;
                if GetExitCodeProcess(handle.get(), &mut code) == 0 {
                    return None;
                }
                Some(code)
            }
        }

        /// 阻塞等待 helper 退出并返回退出码；超时返回 `None`。
        ///
        /// 用完即弃，因此不需要 [`Self::watch_to_completion`] 那样的分离线程。
        fn wait_to_exit(&self, timeout: Duration) -> Option<u32> {
            self.wait_early_exit(timeout)
        }

        /// 把句柄交给一个分离线程，等 helper 结束（= 游戏退出）后记录退出码并关闭它。
        /// 这样句柄不会在整个游戏运行期间泄漏，也不必让 Tauri 命令一直挂着。
        fn watch_to_completion(mut self) {
            let raw = self
                .handle
                .as_mut()
                .map(OwnedHandle::take)
                .unwrap_or(ptr::null_mut());
            if raw.is_null() || raw == INVALID_HANDLE_VALUE {
                return;
            }
            // 内核句柄是进程级的，跨线程传递安全；转成 usize 后由后台线程重新接管。
            let bits = raw as usize;
            std::thread::spawn(move || {
                let handle = bits as HANDLE;
                unsafe {
                    WaitForSingleObject(handle, INFINITE);
                    let mut code = 0u32;
                    if GetExitCodeProcess(handle, &mut code) != 0 {
                        tracing::info!("[launcher] elevated helper exited with code {code}");
                    }
                    CloseHandle(handle);
                }
            });
        }
    }

    fn helper_exit_message(code: u32) -> LaunchError {
        let token = match code as i32 {
            exit_code::INVALID_ARGUMENTS => LaunchToken::Create,
            exit_code::NO_VALID_LAUNCHER => LaunchToken::NoLauncher,
            exit_code::WAIT_FAILED => LaunchToken::WaitFailed,
            _ => LaunchToken::Unknown,
        };
        LaunchError::new(
            token,
            format!("elevated launch helper exited early with code {code}"),
        )
    }

    fn shell_execute_elevated(
        executable: &Path,
        parameters: &str,
    ) -> Result<HelperProcess, LaunchError> {
        let verb = wide("runas");
        let file = wide(&executable.to_string_lossy());
        let parameters_wide = wide(parameters);

        let mut info = SHELLEXECUTEINFOW::default();
        info.cbSize = std::mem::size_of::<SHELLEXECUTEINFOW>() as u32;
        info.fMask =
            SEE_MASK_NOCLOSEPROCESS | SEE_MASK_NOASYNC | SEE_MASK_FLAG_NO_UI | SEE_MASK_NO_CONSOLE;
        info.lpVerb = verb.as_ptr();
        info.lpFile = file.as_ptr();
        info.lpParameters = parameters_wide.as_ptr();
        info.nShow = SW_HIDE; // helper 不显示任何界面

        let started = unsafe { ShellExecuteExW(&mut info) };
        if started == 0 {
            let code = last_error();
            let token = if code == ERROR_CANCELLED {
                LaunchToken::Cancelled
            } else {
                LaunchToken::Create
            };
            return Err(LaunchError::new(
                token,
                windows_error("Elevate launcher helper", code),
            ));
        }

        // 提权场景下系统允许 hProcess 为 NULL；此时没有观察通道，只能乐观认为已启动。
        let handle = if info.hProcess.is_null() || info.hProcess == INVALID_HANDLE_VALUE {
            tracing::warn!("[launcher] ShellExecuteExW returned no process handle");
            None
        } else {
            Some(OwnedHandle::new(info.hProcess))
        };
        let pid = handle
            .as_ref()
            .map(|handle| unsafe { GetProcessId(handle.get()) })
            .unwrap_or(0);
        Ok(HelperProcess { handle, pid })
    }

    /// 拼接 helper 的命令行。每个取值都用 [`quote_argument`] 转义，路径含空格也安全。
    fn helper_parameters(
        game: &Path,
        parent: &Path,
        arguments: &[String],
        status_file: Option<&Path>,
    ) -> String {
        let mut parts: Vec<String> = vec![
            HELPER_FLAG.to_string(),
            "--game".to_string(),
            game.to_string_lossy().into_owned(),
            "--parent".to_string(),
            parent.to_string_lossy().into_owned(),
        ];
        if let Some(status_file) = status_file {
            parts.push("--status".to_string());
            parts.push(status_file.to_string_lossy().into_owned());
        }
        if !arguments.is_empty() {
            parts.push("--".to_string());
            parts.extend(arguments.iter().cloned());
        }

        let mut wide_line: Vec<u16> = Vec::new();
        for (index, part) in parts.iter().enumerate() {
            if index > 0 {
                wide_line.push(b' ' as u16);
            }
            quote_argument(part, &mut wide_line);
        }
        // 只可能来自本函数拼接的 ASCII + 路径，回损失败时退回原始串。
        String::from_utf16(&wide_line).unwrap_or_else(|_| parts.join(" "))
    }

    /// 启动入口：先校验官方启动器（失败即 [`LaunchToken::NoLauncher`]，调用方据此回退到
    /// 直接启动）。
    ///
    /// - 当前进程**已提权**：直接在本进程创建挂起父进程与游戏，保持 Steam overlay 的
    ///   `CreateProcess` 注入链（见 [`launch_in_process`]）。
    /// - 当前进程**未提权**：以 runas helper 完成真正的创建（游戏 manifest 要求管理员）。
    pub fn launch_via_official_parent(
        game: &Path,
        parent: Option<&Path>,
        arguments: &[String],
        status_file: Option<&Path>,
    ) -> Result<ElevatedLaunch, LaunchError> {
        let launcher = find_official_launcher(parent)?;
        tracing::info!(
            "[launcher] official launcher verified: {}",
            launcher.executable.display()
        );

        if process_is_elevated() {
            return launch_in_process(launcher, game, arguments, status_file);
        }

        let launcher_path = launcher.executable.clone();
        // 句柄不能跨越提权边界；helper 会重新验签并保持自己的独占只读句柄。
        drop(launcher);

        if let Some(status_file) = status_file {
            // 上一次运行的状态文件必须先删掉，否则无法区分「这次的 helper 创建成功」。
            let _ = std::fs::remove_file(status_file);
        }

        let executable = std::env::current_exe().map_err(|error| {
            LaunchError::new(
                LaunchToken::Unknown,
                format!("cannot resolve own executable: {error}"),
            )
        })?;
        let parameters = helper_parameters(game, &launcher_path, arguments, status_file);
        let helper = shell_execute_elevated(&executable, &parameters)?;
        tracing::info!("[launcher] elevated helper started, pid {}", helper.pid());

        let helper_pid = helper.pid();
        if let Some(code) = helper.wait_early_exit(HELPER_GRACE) {
            let created = status_file.is_some_and(Path::exists);
            if created {
                // 状态文件在 ⇒ 游戏进程确实创建过，这个码是游戏自己的退出码（很快就退出了）。
                tracing::warn!(
                    "[launcher] helper exited with code {code} after creating the game process"
                );
                return Ok(ElevatedLaunch {
                    helper_pid: Some(helper_pid),
                });
            }
            return Err(helper_exit_message(code));
        }

        helper.watch_to_completion();
        Ok(ElevatedLaunch {
            helper_pid: Some(helper_pid),
        })
    }

    // ---------------------------- 结束游戏：提权重启自身 ----------------------------

    /// 结束游戏进程；未提权时经 UAC 以管理员权限重试。
    ///
    /// 游戏由提权 helper 创建，本进程未提权时的 `TerminateProcess` 只会拿到
    /// `ERROR_ACCESS_DENIED`，因此真正的结束动作交给提权后的同一个 exe（`KILL_HELPER_FLAG`）。成功后返回 `Ok(true)`；
    /// 进程在 UAC 之后仍存活（反作弊驱动保护 / 超时）返回 `kill_failed`，用户取消 UAC 返回
    /// `cancelled`，前端据此给出可操作的提示。
    pub fn kill_game_process(process_name: &str) -> Result<bool, LaunchError> {
        // 先就地试一次：游戏由本进程直接创建（本进程已提权）时这一步就成功了，不弹 UAC。
        // 结果是 AccessDenied / StillRunning 才需要提权；Nothing / Terminated 直接返回。
        match crate::utils::process::terminate_processes(process_name) {
            crate::utils::process::TerminateOutcome::Terminated => {
                tracing::info!("[launcher] {process_name} terminated in-process");
                return Ok(true);
            }
            crate::utils::process::TerminateOutcome::Nothing => {
                tracing::info!("[launcher] {process_name} not running");
                return Ok(false);
            }
            crate::utils::process::TerminateOutcome::AccessDenied => {
                tracing::info!("[launcher] {process_name} needs elevation to terminate");
            }
            crate::utils::process::TerminateOutcome::StillRunning => {
                tracing::warn!("[launcher] {process_name} survived in-process terminate");
            }
        }

        let executable = std::env::current_exe().map_err(|error| {
            LaunchError::new(
                LaunchToken::Unknown,
                format!("cannot resolve own executable: {error}"),
            )
        })?;
        let parameters = kill_helper_parameters(process_name);
        tracing::info!("[launcher] escalating to terminate {process_name}: {parameters}");
        let helper = shell_execute_elevated(&executable, &parameters)?;

        // helper 只做一次快照 + TerminateProcess：等它结束（而不是提前返回），调用方拿到的才是最终状态。
        let code = helper.wait_to_exit(KILL_HELPER_TIMEOUT);
        tracing::info!("[launcher] kill helper exited with code {code:?}");
        match code {
            Some(code) if code == 0 => Ok(true),
            Some(code) => Err(LaunchError::new(
                LaunchToken::KillFailed,
                format!("elevated kill helper exited with code {code}"),
            )),
            None => Err(LaunchError::new(
                LaunchToken::KillFailed,
                "timed out waiting for the elevated kill helper",
            )),
        }
    }

    /// 拼接 kill helper 的命令行（单个进程名，仍需转义以保持与启动 helper 一致）。
    fn kill_helper_parameters(process_name: &str) -> String {
        let mut line: Vec<u16> = Vec::new();
        quote_argument(KILL_HELPER_FLAG, &mut line);
        line.push(b' ' as u16);
        quote_argument("--name", &mut line);
        line.push(b' ' as u16);
        quote_argument(process_name, &mut line);
        String::from_utf16(&line)
            .unwrap_or_else(|_| format!("{KILL_HELPER_FLAG} --name {process_name}"))
    }

    /// 直接以 `ShellExecuteW` 启动游戏（回退路径，与旧实现一致：靠 shell 自动提权）。
    pub fn shell_execute_game(game: &Path, arguments: &[String]) -> Result<(), String> {
        let executable = wide(&game.to_string_lossy());
        let directory = game
            .parent()
            .map(|parent| parent.to_string_lossy().into_owned())
            .unwrap_or_default();
        let directory = wide(&directory);
        let mut parameters: Vec<u16> = Vec::new();
        for (index, argument) in arguments.iter().enumerate() {
            if index > 0 {
                parameters.push(b' ' as u16);
            }
            quote_argument(argument, &mut parameters);
        }
        parameters.push(0);
        let result = unsafe {
            windows_sys::Win32::UI::Shell::ShellExecuteW(
                ptr::null_mut(),
                ptr::null(),
                executable.as_ptr(),
                parameters.as_ptr(),
                directory.as_ptr(),
                SW_SHOWNORMAL,
            )
        };
        if result as isize <= 32 {
            Err(windows_error("Launch game directly", result as u32))
        } else {
            Ok(())
        }
    }
}

#[cfg(target_os = "windows")]
pub use win::{
    kill_game_process, launch_via_official_parent, process_is_elevated, shell_execute_game,
    try_run_helper, try_run_kill_helper, try_run_session_keeper,
};

// ============================ 非 Windows 桩 ============================
// 本模块只在 Windows 上有意义；其它平台（CI 也会构建 macOS / Linux）保持可编译。

#[cfg(not(target_os = "windows"))]
pub fn launch_via_official_parent(
    _game: &Path,
    _parent: Option<&Path>,
    _arguments: &[String],
    _status_file: Option<&Path>,
) -> Result<ElevatedLaunch, LaunchError> {
    Err(LaunchError::new(
        LaunchToken::Unknown,
        "the official launcher parent trick is Windows-only",
    ))
}

#[cfg(not(target_os = "windows"))]
pub fn shell_execute_game(_game: &Path, _arguments: &[String]) -> Result<(), String> {
    Err("the official launcher parent trick is Windows-only".to_string())
}

#[cfg(not(target_os = "windows"))]
pub fn try_run_helper() -> Option<i32> {
    None
}

#[cfg(not(target_os = "windows"))]
pub fn try_run_kill_helper() -> Option<i32> {
    None
}

#[cfg(not(target_os = "windows"))]
pub fn try_run_session_keeper() -> Option<i32> {
    None
}

#[cfg(not(target_os = "windows"))]
pub fn kill_game_process(_process_name: &str) -> Result<bool, LaunchError> {
    Ok(false)
}

#[cfg(not(target_os = "windows"))]
pub fn process_is_elevated() -> bool {
    false
}

// ============================ 单元测试 ============================

#[cfg(test)]
mod tests {
    use super::*;

    fn quoted(value: &str) -> String {
        let mut buffer = Vec::new();
        quote_argument(value, &mut buffer);
        String::from_utf16(&buffer).unwrap()
    }

    #[test]
    fn quotes_plain_arguments() {
        assert_eq!(
            quoted(r"C:\Games\Endfield.exe"),
            r#""C:\Games\Endfield.exe""#
        );
    }

    #[test]
    fn doubles_trailing_backslashes() {
        // 结尾反斜杠会转义闭引号，必须翻倍（否则路径会把引号吃掉）。
        assert_eq!(quoted(r"C:\dir with space\"), r#""C:\dir with space\\""#);
    }

    #[test]
    fn escapes_embedded_quotes() {
        assert_eq!(quoted(r#"say "hi""#), r#""say \"hi\"""#);
        // 反斜杠紧邻引号：反斜杠翻倍 + 引号转义。
        assert_eq!(quoted(r#"a\"#), r#""a\\""#);
    }

    #[test]
    fn accepts_only_official_publisher() {
        assert!(is_official_publisher(
            "Shanghai Hypergryph Network Technology Co., Ltd."
        ));
        assert!(is_official_publisher(
            "shanghai hypergryph network technology co., ltd."
        ));
        assert!(!is_official_publisher("Some Other Company"));
        assert!(!is_official_publisher(""));
    }

    /// 构造一个「被测函数真的能解析出父目录」的路径。
    ///
    /// `version_key` 取的是父目录名。Windows 的 `C:\L\1.6.0\Games.exe` 在 Linux 上
    /// 是一个普通文件名：反斜杠不是分隔符，`parent()` 只看到一层，于是整个用例变成
    /// 在测「空的父目录」，Linux CI 必红。这里按平台取真实分隔符。
    fn versioned(version_dir: &str) -> PathBuf {
        Path::new("root").join(version_dir).join("Games.exe")
    }

    /// 无法解析出版本号的输入：保持原样，但同样要跨平台可读。
    fn unversioned(dir: &str) -> PathBuf {
        versioned(dir)
    }

    #[test]
    fn parses_version_directories() {
        assert_eq!(version_key(&versioned("1.6.0")), vec![1, 6, 0]);
        // 上游容忍结尾的点（"1.2." → [1, 2]）。
        assert_eq!(version_key(&versioned("1.2.")), vec![1, 2]);
        // 非版本目录名（含字母）与畸形名字一律最低。
        assert!(version_key(&unversioned("Hypergryph Launcher")).is_empty());
        assert!(version_key(&unversioned("1..2")).is_empty());
        assert!(version_key(&Path::new("root").join("Games.exe")).is_empty());
    }

    #[test]
    fn compares_versions_numerically() {
        // 1.10 必须新于 1.6（字典序比较会错，逐段数值比较才对）。
        let newer = version_key(&versioned("1.10.0"));
        let older = version_key(&versioned("1.6.0"));
        assert!(newer > older);
    }

    /// 用**真实平台分隔符**拼一个路径。
    ///
    /// 被测函数都走 `Path::file_name()` / `Path::parent()`，而反斜杠在非 Windows 上
    /// 不是分隔符：`r"C:\G\Endfield.exe"` 在 Linux 里整串就是一个文件名，`file_name()`
    /// 返回它自己而不是 `Endfield.exe`。直接写字面量会让这些用例只在 Windows 上成立。
    fn native(dir: &str, file: &str) -> String {
        Path::new(dir).join(file).to_string_lossy().into_owned()
    }

    #[test]
    fn parses_helper_options() {
        let game = native("G", "Endfield.exe");
        let parent = native("P", "Games.exe");
        let status = native("S", "status");
        let options = parse_helper_options(&[
            "--game".into(),
            game.clone(),
            "--parent".into(),
            parent.clone(),
            "--status".into(),
            status.clone(),
            "--".into(),
            "-logFile".into(),
            r"D:\my log.txt".into(),
        ])
        .expect("parse");

        // 三个路径都经过 `absolute()`，只断言「被绝对化」与「文件名保留」，
        // 不假设前缀形态（Windows 是盘符，POSIX 是 cwd 前缀）。
        assert!(options.game.is_absolute());
        assert_eq!(options.game.file_name().unwrap(), "Endfield.exe");
        assert!(options.parent.as_ref().is_some_and(|p| p.is_absolute()));
        assert!(options.status_file.as_ref().is_some_and(|p| p.is_absolute()));
        // `--` 之后的参数原样保留（含空格、以 - 开头的参数）。
        assert_eq!(options.arguments, vec!["-logFile", r"D:\my log.txt"]);
    }

    #[test]
    fn rejects_repeated_value_options() {
        // 取值选项只能出现一次（与上游 ParseOptions 一致）。
        let game = native("G", "Endfield.exe");
        assert!(parse_helper_options(&["--game".into(), game.clone(), "--game".into(), game]).is_err());
    }

    #[test]
    fn treats_everything_after_dashdash_as_game_arguments() {
        let options = parse_helper_options(&[
            "--game".into(),
            native("G", "Endfield.exe"),
            "--".into(),
            "--hide-console".into(),
        ])
        .expect("parse");
        assert_eq!(options.arguments, vec!["--hide-console"]);
    }

    #[test]
    fn rejects_invalid_helper_options() {
        assert!(parse_helper_options(&["--nope".into()]).is_err());
        assert!(parse_helper_options(&["--game".into()]).is_err()); // 缺少取值
        // 用真实分隔符拼，否则 Linux 上会因为「整串不是 Endfield.exe」而通过，
        // 测的就不是「文件名不对」这条规则了。
        assert!(parse_helper_options(&["--game".into(), native("G", "NotEndfield.exe")]).is_err());
        assert!(parse_helper_options(&[]).is_err());
    }

    #[test]
    fn help_short_circuits() {
        assert!(parse_helper_options(&["--help".into()]).unwrap().help);
        assert!(parse_helper_options(&["-h".into()]).unwrap().help);
    }

    #[test]
    fn parses_kill_options() {
        let options = parse_kill_options(&["--name".into(), "Endfield.exe".into()]).expect("parse");
        assert_eq!(options.process_name, "Endfield.exe");
        assert!(parse_kill_options(&["--help".into()]).unwrap().help);
    }

    #[test]
    fn rejects_non_executable_kill_targets() {
        // 提权入口只接受 `<name>.exe`，不能变成任意进程终止器。
        assert!(parse_kill_options(&["--name".into(), "explorer".into()]).is_err());
        // 带路径分隔符的一律拒绝。用 `/` 而不是 `\`：POSIX 上 `\` 只是普通字符，
        // 而 `parse_kill_options` 对两者都做了检查，用 `/` 才能表达「拒绝路径」。
        assert!(parse_kill_options(&["--name".into(), native("G", "Endfield.exe")]).is_err());
        assert!(parse_kill_options(&["--name".into()]).is_err());
        assert!(parse_kill_options(&["--nope".into()]).is_err());
        assert!(parse_kill_options(&[]).is_err());
    }

    #[test]
    fn parses_keeper_options() {
        let options = parse_keeper_options(&[
            "--game-handle".into(),
            "1234".into(),
            "--parent-handle".into(),
            "5678".into(),
            "--job-handle".into(),
            "18446744073709551615".into(),
        ])
        .expect("parse");
        assert_eq!(options.game_handle, 1234);
        assert_eq!(options.parent_handle, 5678);
        assert_eq!(options.job_handle, usize::MAX);
    }

    #[test]
    fn keeper_job_handle_is_optional() {
        let options = parse_keeper_options(&[
            "--game-handle".into(),
            "1".into(),
            "--parent-handle".into(),
            "2".into(),
        ])
        .expect("parse");
        assert_eq!(options.job_handle, 0);
    }

    #[test]
    fn rejects_invalid_keeper_options() {
        assert!(parse_keeper_options(&["--game-handle".into(), "abc".into()]).is_err());
        assert!(parse_keeper_options(&[]).is_err());
        assert!(parse_keeper_options(&[
            "--game-handle".into(),
            "1".into(),
            "--parent-handle".into(),
            "2".into(),
            "--nope".into()
        ])
        .is_err());
        assert!(parse_keeper_options(&["--nope".into(), "1".into()]).is_err());
        // help 直接短路，不要求其它参数。
        assert!(parse_keeper_options(&["--help".into()]).unwrap().help);
    }

    #[test]
    fn builds_quoted_command_line() {
        let line = quote_command_line(
            r"C:\Program Files\Games\Endfield.exe",
            &[r"-logFile".to_string(), r"D:\my log.txt".to_string()],
        );
        assert_eq!(
            String::from_utf16(&line).unwrap(),
            r#""C:\Program Files\Games\Endfield.exe" "-logFile" "D:\my log.txt""#
        );
    }
}
