//! Windows Job Object 限制：原生插件子进程随宿主关闭而终止，无法残留为孤儿进程。
//!
//! 其它平台提供同签名空实现。注意：这是进程生命周期层面的隔离，真正的权限
//! 边界位于主进程的 JSON-RPC 权限校验（`services/native_plugin_runtime.rs`）。

#[cfg(windows)]
pub struct JobGuard {
    handle: windows_sys::Win32::Foundation::HANDLE,
}

// HANDLE 是不透明 OS 句柄，只在 Drop 中关闭；允许随 NativePluginManager 跨线程共享。
#[cfg(windows)]
unsafe impl Send for JobGuard {}
#[cfg(windows)]
unsafe impl Sync for JobGuard {}

#[cfg(windows)]
impl JobGuard {
    /// 创建仅容纳一个进程、且最后一个句柄关闭时立即终止其中进程的 Job。
    pub fn create_kill_on_close() -> Result<Self, String> {
        use windows_sys::Win32::Foundation::{CloseHandle, GetLastError, FALSE};
        use windows_sys::Win32::System::JobObjects::{
            CreateJobObjectW, SetInformationJobObject, JobObjectExtendedLimitInformation,
            JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_ACTIVE_PROCESS,
            JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
        };

        unsafe {
            let handle = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            if handle.is_null() {
                return Err(format!("CreateJobObjectW failed: {}", GetLastError()));
            }
            let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
            info.BasicLimitInformation.LimitFlags =
                JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_ACTIVE_PROCESS;
            info.BasicLimitInformation.ActiveProcessLimit = 1;
            if SetInformationJobObject(
                handle,
                JobObjectExtendedLimitInformation,
                &info as *const _ as *const std::ffi::c_void,
                std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            ) == FALSE
            {
                let err = GetLastError();
                CloseHandle(handle);
                return Err(format!("SetInformationJobObject failed: {err}"));
            }
            Ok(Self { handle })
        }
    }

    /// 将指定 PID 进程加入 Job。
    pub fn assign_pid(&self, pid: u32) -> Result<(), String> {
        use windows_sys::Win32::Foundation::{CloseHandle, GetLastError, FALSE};
        use windows_sys::Win32::System::JobObjects::AssignProcessToJobObject;
        use windows_sys::Win32::System::Threading::{OpenProcess, PROCESS_SET_QUOTA, PROCESS_TERMINATE};

        unsafe {
            let process = OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, FALSE, pid);
            if process.is_null() {
                return Err(format!("OpenProcess({pid}) failed: {}", GetLastError()));
            }
            let ok = AssignProcessToJobObject(self.handle, process) != FALSE;
            let err = GetLastError();
            CloseHandle(process);
            if !ok {
                return Err(format!("AssignProcessToJobObject failed: {err}"));
            }
            Ok(())
        }
    }
}

#[cfg(windows)]
impl Drop for JobGuard {
    fn drop(&mut self) {
        unsafe {
            windows_sys::Win32::Foundation::CloseHandle(self.handle);
        }
    }
}

#[cfg(not(windows))]
pub struct JobGuard;

#[cfg(not(windows))]
impl JobGuard {
    pub fn create_kill_on_close() -> Result<Self, String> {
        Ok(Self)
    }

    pub fn assign_pid(&self, _pid: u32) -> Result<(), String> {
        Ok(())
    }
}
