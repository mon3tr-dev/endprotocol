use crate::utils::api_health::{self, ApiHealthSnapshot};
use crate::utils::crash::{self, CrashReportInfo};
use crate::utils::diagnostics::{self, FrontendLogEntry};

/// 返回应用日志目录（用于“打开日志目录”操作）。
#[tauri::command]
pub fn get_log_dir() -> Result<String, String> {
    crate::utils::paths::log_dir()
        .map(|dir| dir.to_string_lossy().to_string())
        .map_err(|error| error.to_string())
}

/// 打包前端日志、后端日志、崩溃报告与系统信息为 zip，返回文件路径。
///
/// 桌面端先弹出原生“另存为”对话框，由用户自选保存位置；用户取消对话框时
/// 返回 `Ok(None)`（前端静默中止）。移动端没有保存对话框，回落到旧版
/// `logs/exports/` 目录。zip 打包放进 `spawn_blocking`，不阻塞异步运行时。
#[tauri::command]
pub async fn export_diagnostics(
    app: tauri::AppHandle,
    frontend_logs: Vec<FrontendLogEntry>,
    context: Option<String>,
) -> Result<Option<String>, String> {
    let target = pick_export_target(&app).await?;
    let export_app = app.clone();
    let export = tauri::async_runtime::spawn_blocking(move || {
        diagnostics::export(&export_app, frontend_logs, context, target.as_deref())
    });
    export
        .await
        .map_err(|error| error.to_string())?
        .map(Some)
}

/// 弹出原生保存对话框，返回用户选择的目标文件路径；取消返回 `None`。
#[cfg(desktop)]
async fn pick_export_target(app: &tauri::AppHandle) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;

    let (sender, receiver) = tokio::sync::oneshot::channel::<Option<std::path::PathBuf>>();
    let file_name = format!(
        "endprotocol-diagnostics-{}.zip",
        chrono::Local::now().format("%Y%m%d-%H%M%S")
    );
    app.dialog()
        .file()
        .set_file_name(&file_name)
        .add_filter("Zip", &["zip"])
        .save_file(move |path| {
            // simplified() 把 Windows UNC 前缀规整掉；into_path() 兼容 file:// 形态。
            let picked = path.and_then(|file_path| file_path.simplified().into_path().ok());
            let _ = sender.send(picked);
        });
    match receiver.await {
        Ok(Some(path)) => Ok(Some(path.to_string_lossy().into_owned())),
        Ok(None) => Ok(None),
        Err(_) => Err("Save dialog channel dropped".to_string()),
    }
}

/// 移动端没有保存对话框：返回 None 让导出回落到旧版 `logs/exports/` 目录。
#[cfg(mobile)]
async fn pick_export_target(_app: &tauri::AppHandle) -> Result<Option<String>, String> {
    Ok(None)
}

/// 上次运行留下的未读崩溃报告。
#[tauri::command]
pub fn get_pending_crash_reports() -> Vec<CrashReportInfo> {
    crash::pending_reports()
}

/// 标记崩溃报告为已读。
#[tauri::command]
pub fn ack_crash_reports(paths: Vec<String>) -> Result<(), String> {
    crash::acknowledge(&paths)
}

/// 当前 API 健康状态（供启动阶段轮询兜底）。
#[tauri::command]
pub fn get_api_health() -> ApiHealthSnapshot {
    api_health::snapshot()
}

/// 用户修复问题后恢复 API 请求。
#[tauri::command]
pub fn reset_api_health() {
    api_health::reset()
}
