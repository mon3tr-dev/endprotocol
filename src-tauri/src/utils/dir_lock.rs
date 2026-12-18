//! 安装目录占用检测与持有锁。
//!
//! 「写安装目录」的长任务（安装/更新、校验修复、预下载、切服）开始前要回答两个问题：
//! 1. **现在**有没有进程正锁着目录里的文件？（游戏本体、杀软扫描、Everything 索引…）
//!    有的话任务要么直接失败（os error 32），要么写到一半才炸——必须在开始前拦住，
//!    并且告诉用户**是谁**锁的，而不是甩一个 `The process cannot access the file`。
//! 2. 任务进行中怎么保证**不会有两个写任务同时跑**？——写任务在安装目录根下
//!    独占打开一个专用锁文件（[`DirLock`]），持有到任务结束，drop 时释放。
//!    锁文件不属于游戏清单，任务自己的覆盖/删除不会与它冲突。
//!
//!    **不要把游戏本体文件（exe/DLL）当锁**：任务自己也要覆盖/删除它们，独占
//!    句柄会让自己的 `fs::copy` / `fs::rename` 拿到 os error 32，表现为「切服
//!    失败、文件被占用，但任务管理器里看不到占用者」——占用者就是本进程。
//!
//! 占用检测用 **Restart Manager API**（`rstrtmgr`）：资源监视器「哪个进程锁住了
//! 这个文件」同款实现，一次会话能报出锁定某个文件的全部进程（PID + 进程名），
//! 不需要 `handle.exe` 这类外部工具。核心文件取渠道可执行文件与数据目录里
//! 抽样的几个 DLL——锁住目录里**任何一个**被任务要写的文件都算占用。

use serde::Serialize;

/// 锁住文件的进程信息（给前端 message 显示用）。
#[derive(Debug, Clone, Serialize)]
pub struct LockingProcess {
    pub pid: u32,
    pub name: String,
    /// 进程的可执行文件完整路径（拿不到时为空串）。
    #[serde(default)]
    pub path: String,
}

/// 检测结果：`locked = false` 表示抽样的关键文件全部无人占用。
#[derive(Debug, Clone, Serialize)]
pub struct DirOccupancy {
    pub locked: bool,
    pub processes: Vec<LockingProcess>,
}

/// 安装目录根下的操作锁文件名。它不是游戏文件，写任务不会覆盖它。
pub const OPERATION_LOCK_FILE: &str = ".endprotocol.lock";

/// 操作锁文件的完整路径。
pub fn operation_lock_path(install_path: &std::path::Path) -> std::path::PathBuf {
    install_path.join(OPERATION_LOCK_FILE)
}

/// 把占用进程列表格式化成前端可解析的 `LOCKED_BY:` 前缀。
pub fn locked_by_message(processes: &[LockingProcess]) -> String {
    let listed = processes
        .iter()
        .map(|p| format!("{} (PID {})", p.name, p.pid))
        .collect::<Vec<_>>()
        .join("|");
    format!("LOCKED_BY:{listed}")
}

#[cfg(target_os = "windows")]
mod imp {
    use super::{DirOccupancy, LockingProcess};
    use std::path::Path;

    // windows-sys 需要 Win32_System_RestartManager feature（Cargo.toml 已加）。
    use windows_sys::Win32::Foundation::{
        CloseHandle, ERROR_LOCK_VIOLATION, ERROR_MORE_DATA, ERROR_SHARING_VIOLATION, GENERIC_READ,
        GENERIC_WRITE, NO_ERROR,
    };
    use windows_sys::Win32::System::RestartManager::{
        RmEndSession, RmGetList, RmRegisterResources, RmStartSession, CCH_RM_SESSION_KEY,
        RM_PROCESS_INFO,
    };

    /// `RmGetList` 首次调用探测出的进程数上限再放大一档的余量。
    const MAX_PROCESSES: u32 = 64;

    /// 检测哪些进程锁住了 `files` 里的任一文件。
    ///
    /// 返回的进程列表按 PID 去重。会话创建失败（极少数系统状态）返回空结果并记日志——
    /// 调用方对「检测不出来」的兜底是任务开始后真的写失败时再报 os error 32。
    pub fn check_files(files: &[&Path]) -> DirOccupancy {
        if files.is_empty() {
            return DirOccupancy {
                locked: false,
                processes: Vec::new(),
            };
        }

        let mut processes = match query_locking_processes(files) {
            Ok(list) => list,
            Err(error) => {
                tracing::warn!("[dirlock] Restart Manager query failed: {error}");
                Vec::new()
            }
        };
        processes.sort_by(|a, b| a.pid.cmp(&b.pid).then(a.name.cmp(&b.name)));
        processes.dedup_by(|a, b| a.pid == b.pid);
        DirOccupancy {
            locked: !processes.is_empty(),
            processes,
        }
    }

    fn query_locking_processes(files: &[&Path]) -> Result<Vec<LockingProcess>, String> {
        // 1. 开会话
        let mut session: u32 = 0;
        let mut key = [0u16; CCH_RM_SESSION_KEY as usize + 1];
        let status = unsafe { RmStartSession(&mut session, 0, key.as_mut_ptr()) };
        if status != NO_ERROR {
            return Err(format!("RmStartSession: {status}"));
        }

        // 无论后面成败都要收尾关会话
        let result = (|| -> Result<Vec<LockingProcess>, String> {
            // 2. 登记要查的文件（UTF-16、NUL 结尾）
            let wide: Vec<Vec<u16>> = files
                .iter()
                .map(|p| os_str_to_wide_null(p.as_os_str()))
                .collect();
            let ptrs: Vec<*const u16> = wide.iter().map(|w| w.as_ptr()).collect();
            let status = unsafe {
                RmRegisterResources(
                    session,
                    ptrs.len() as u32,
                    ptrs.as_ptr(),
                    0,
                    std::ptr::null(),
                    0,
                    std::ptr::null_mut(),
                )
            };
            if status != NO_ERROR {
                return Err(format!("RmRegisterResources: {status}"));
            }

            // 3. 取列表：先按 MAX_PROCESSES 要，不够就按返回值放大再要一次
            let mut needed: u32 = MAX_PROCESSES;
            loop {
                let mut buffer =
                    vec![unsafe { std::mem::zeroed::<RM_PROCESS_INFO>() }; needed as usize];
                let mut count = needed;
                let mut reboot_reasons: u32 = 0;
                let status = unsafe {
                    RmGetList(
                        session,
                        &mut needed,
                        &mut count,
                        buffer.as_mut_ptr(),
                        &mut reboot_reasons,
                    )
                };
                if status == ERROR_MORE_DATA {
                    needed = needed.saturating_mul(2);
                    continue;
                }
                if status != NO_ERROR {
                    return Err(format!("RmGetList: {status}"));
                }
                buffer.truncate(count as usize);
                return Ok(buffer
                    .iter()
                    .map(|info| {
                        let name = wide_string(&info.strAppName);
                        let path = image_path_of(info.Process.dwProcessId).unwrap_or_default();
                        LockingProcess {
                            pid: info.Process.dwProcessId,
                            name,
                            path,
                        }
                    })
                    .collect());
            }
        })();

        unsafe { RmEndSession(session) };
        result
    }

    fn wide_string(raw: &[u16]) -> String {
        let end = raw.iter().position(|ch| *ch == 0).unwrap_or(raw.len());
        String::from_utf16_lossy(&raw[..end])
    }

    /// `OsStr` → UTF-16 NUL 结尾（std 的 `to_wide_null` 在稳定版不可用，手写等价物）。
    fn os_str_to_wide_null(s: &std::ffi::OsStr) -> Vec<u16> {
        use std::os::windows::ffi::OsStrExt;
        let mut wide: Vec<u16> = s.encode_wide().collect();
        wide.push(0);
        wide
    }

    /// QueryFullProcessImageNameW：PID → exe 完整路径。失败（权限/已退出）返回 None。
    fn image_path_of(pid: u32) -> Option<String> {
        use windows_sys::Win32::Foundation::CloseHandle;
        use windows_sys::Win32::System::Threading::{
            OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
        };

        let handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
        if handle.is_null() {
            return None;
        }
        let mut buffer = [0u16; 1024];
        let mut len = buffer.len() as u32;
        // K32GetProcessImageFileNameW 也可，但 QueryFullProcessImageNameW 给的是
        // Win32 路径（\Device\... 已归一化为 C:\...），直接可展示。
        let ok = unsafe {
            windows_sys::Win32::System::Threading::QueryFullProcessImageNameW(
                handle,
                0,
                buffer.as_mut_ptr(),
                &mut len,
            )
        };
        unsafe { CloseHandle(handle) };
        if ok == 0 {
            return None;
        }
        Some(String::from_utf16_lossy(&buffer[..len as usize]))
    }

    /// 给安装目录上「操作锁」：在目录根下创建/独占打开 `.endprotocol.lock` 并持有。
    ///
    /// 只锁这个专用文件，**不锁游戏文件**。`CreateFileW(dwShareMode = 0)` 让任何
    /// 后来者（另一个实例、启动游戏前的探测）打不开它；而写任务自己覆盖 exe/DLL
    /// 时不会碰到它，因此不会出现「自己的锁把自己要写的文件挡住」的死结。
    ///
    /// 安装目录还不存在（首次安装）时返回空锁——此时没有可串行化的目录，写任务
    /// 会自己创建目录。
    pub fn acquire_lock(install_path: &Path) -> Result<DirLock, String> {
        use windows_sys::Win32::Storage::FileSystem::{
            CreateFileW, FILE_ATTRIBUTE_HIDDEN, FILE_SHARE_MODE, OPEN_ALWAYS,
        };

        if !install_path.is_dir() {
            return Ok(DirLock::acquire_empty());
        }

        let lock_path = super::operation_lock_path(install_path);
        let wide = os_str_to_wide_null(lock_path.as_os_str());
        let handle = unsafe {
            CreateFileW(
                wide.as_ptr(),
                GENERIC_READ | GENERIC_WRITE,
                // 不共享：第二个写任务/启动探测会拿到 sharing violation
                0 as FILE_SHARE_MODE,
                std::ptr::null(),
                OPEN_ALWAYS,
                FILE_ATTRIBUTE_HIDDEN,
                std::ptr::null_mut(),
            )
        };
        if handle as isize == -1 {
            // 先取错误码：后面的调用可能覆盖 GetLastError。
            let error = std::io::Error::last_os_error();
            return Err(format!(
                "Another launcher operation is already running for {}: {}",
                install_path.display(),
                error
            ));
        }
        let handle = core::ptr::NonNull::new(handle).expect("CreateFileW returned non-null handle");
        Ok(DirLock {
            handles: vec![handle],
        })
    }

    /// 安装目录是否正被某个写任务持有操作锁（启动游戏前调用）。
    ///
    /// 锁文件不存在、或能独占打开 → `false`；被占用（sharing / lock violation）→ `true`。
    pub fn is_locked(install_path: &Path) -> bool {
        use windows_sys::Win32::Storage::FileSystem::{
            CreateFileW, FILE_ATTRIBUTE_NORMAL, FILE_SHARE_MODE, OPEN_EXISTING,
        };

        let lock_path = super::operation_lock_path(install_path);
        if !lock_path.is_file() {
            return false;
        }
        let wide = os_str_to_wide_null(lock_path.as_os_str());
        let handle = unsafe {
            CreateFileW(
                wide.as_ptr(),
                GENERIC_READ,
                0 as FILE_SHARE_MODE,
                std::ptr::null(),
                OPEN_EXISTING,
                FILE_ATTRIBUTE_NORMAL,
                std::ptr::null_mut(),
            )
        };
        if handle as isize == -1 {
            let code = std::io::Error::last_os_error().raw_os_error();
            return matches!(
                code,
                Some(c)
                    if c == ERROR_SHARING_VIOLATION as i32
                        || c == ERROR_LOCK_VIOLATION as i32
            );
        }
        unsafe { CloseHandle(handle) };
        false
    }

    /// 持有中的目录锁。drop 时全部关闭句柄，恢复共享。
    pub struct DirLock {
        handles: Vec<core::ptr::NonNull<core::ffi::c_void>>,
    }

    impl DirLock {
        /// 无句柄的空锁（目录还没装出关键文件时占位用，drop 无操作）。
        pub fn acquire_empty() -> Self {
            DirLock {
                handles: Vec::new(),
            }
        }
    }

    // 句柄是本函数自己 CreateFileW 拿到的、无借用的 owned 值，跨线程转移
    // （spawn_blocking → async 上下文）与 CloseHandle 都安全；HANDLE 本身
    // 没有线程亲和性（与 HWND 不同）。
    unsafe impl Send for DirLock {}

    impl Drop for DirLock {
        fn drop(&mut self) {
            for handle in self.handles.drain(..) {
                unsafe { CloseHandle(handle.as_ptr()) };
            }
        }
    }
}

#[cfg(target_os = "windows")]
pub use imp::{acquire_lock, check_files, is_locked, DirLock};

#[cfg(not(target_os = "windows"))]
mod imp_nonwin {
    use super::{DirOccupancy, LockingProcess};
    use std::path::Path;

    pub fn check_files(_files: &[&Path]) -> DirOccupancy {
        DirOccupancy {
            locked: false,
            processes: Vec::new(),
        }
    }

    /// 非 Windows 平台没有独占打开的统一语义，锁退化为空对象。
    pub struct DirLock;

    impl DirLock {
        pub fn acquire_empty() -> Self {
            DirLock
        }
    }

    pub fn acquire_lock(_install_path: &Path) -> Result<DirLock, String> {
        Ok(DirLock)
    }

    pub fn is_locked(_install_path: &Path) -> bool {
        false
    }
}

#[cfg(not(target_os = "windows"))]
pub use imp_nonwin::{acquire_lock, check_files, is_locked, DirLock};

/// 抽样出「代表整个安装目录」的关键文件：可执行文件 + 数据目录里几个大 DLL。
///
/// 写任务会覆盖目录里**几百上千**个文件，逐个检测不现实；游戏运行/杀软扫描锁住的
/// 几乎总是主程序或核心运行时，抽这几个命中率足够高。返回存在的文件路径。
pub fn sample_critical_files(
    install_path: &str,
    exe_name: &str,
    data_dir_name: &str,
) -> Vec<std::path::PathBuf> {
    let root = std::path::Path::new(install_path);
    let mut candidates = vec![root.join(exe_name)];

    // 数据目录下最常被游戏/杀软长期持有的运行时
    for rel in [
        "Plugins/x86_64/xlua.dll",
        "globalgamemanagers",
        "boot.config",
    ] {
        candidates.push(root.join(data_dir_name).join(rel));
    }
    // 渠道 SDK 与下载组件
    for name in ["hgdownloadsdk.dll", "U8SDK.dll", "hgsdk.dll"] {
        candidates.push(root.join(name));
    }

    candidates.into_iter().filter(|p| p.exists()).collect()
}

#[cfg(all(test, target_os = "windows"))]
mod tests {
    use super::*;

    #[test]
    fn detects_a_locking_process_by_name() {
        // 端到端：启动一个长跑进程并让它独占打开一个临时文件，
        // Restart Manager 应当能报出这个进程的名字。
        use std::io::Write;
        use std::os::windows::process::CommandExt;

        let dir = std::env::temp_dir().join(format!("eptest_dirlock_{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let target = dir.join("locked.dat");
        std::fs::File::create(&target)
            .unwrap()
            .write_all(b"x")
            .unwrap();

        // PowerShell 打开独占句柄并持有 60 秒（比下面的轮询上限长，避免锁提前释放）
        let script = format!(
            "$f=[System.IO.File]::Open('{}','Open','Read','None'); Start-Sleep -Seconds 60; $f.Close()",
            target.display()
        );
        let mut child = std::process::Command::new("powershell")
            .args(["-NoProfile", "-Command", &script])
            .creation_flags(0x08000000) // CREATE_NO_WINDOW
            .spawn()
            .expect("spawn locker");

        // 等它真正拿到句柄。不要用固定 sleep：PowerShell 冷启动在负载高的
        // CI runner 上可能超过固定的 2.5s，固定等待会让这个测试偶发变红，而
        // 分支保护已把 windows 测试列为必需检查。改为轮询，最多等 20s。
        let mut occupancy = None;
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(20);
        while std::time::Instant::now() < deadline && occupancy.is_none() {
            let found = check_files(&[target.as_path()]);
            if found.locked {
                occupancy = Some(found);
            } else {
                std::thread::sleep(std::time::Duration::from_millis(250));
            }
        }

        let _ = child.kill();
        let _ = child.wait();

        let occupancy =
            occupancy.expect("the file should be reported as locked within 20s");
        // RM 报的是进程友好名（如 "Windows PowerShell 5.1"），不是 exe 文件名；
        // 路径字段才是可执行的完整路径，用它做幂断言。
        assert!(
            occupancy
                .processes
                .iter()
                .any(|p| p.path.to_lowercase().contains("powershell")),
            "locking process should be powershell, got {:?}",
            occupancy.processes
        );

        // 进程刚退出时句柄可能还没完全释放，等一下再删目录。
        std::thread::sleep(std::time::Duration::from_millis(500));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn unlockable_file_reports_not_locked() {
        let dir = std::env::temp_dir().join(format!("eptest_dirlock_free_{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let target = dir.join("free.dat");
        std::fs::File::create(&target).unwrap();

        let occupancy = check_files(&[target.as_path()]);
        assert!(!occupancy.locked);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn operation_lock_is_exclusive_and_released_on_drop() {
        let dir = std::env::temp_dir().join(format!("eptest_oplock_{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();

        assert!(!is_locked(&dir), "a fresh install dir must not be locked");
        let lock = acquire_lock(&dir).expect("first acquire");
        assert!(is_locked(&dir), "the operation lock must be visible");
        assert!(
            acquire_lock(&dir).is_err(),
            "a second operation must not acquire the same lock"
        );

        drop(lock);
        assert!(!is_locked(&dir), "drop must release the lock");
        let second = acquire_lock(&dir).expect("acquire after release");
        drop(second);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn missing_install_dir_yields_empty_lock() {
        let dir =
            std::env::temp_dir().join(format!("eptest_oplock_missing_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);

        let lock = acquire_lock(&dir).expect("missing install dir must not fail");
        assert!(!is_locked(&dir));

        drop(lock);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
