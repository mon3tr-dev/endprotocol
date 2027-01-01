use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tauri::{Emitter, Manager, Runtime};
// `tauri::tray`（TrayIconBuilder 等）只在桌面 + tray-icon feature 下存在；
// 移动端编译时整个托盘构建路径被 cfg(desktop) 排除，只保留 no-op stub。
#[cfg(desktop)]
use tauri::tray::{MouseButton, TrayIconBuilder, TrayIconEvent};

use crate::services::config_service::ConfigService;

/// 系统托盘 ID（`app.tray_by_id` 用），仅桌面使用。
#[cfg(desktop)]
const TRAY_ID: &str = "main-tray";
/// 托盘面板窗口 label，与动态创建的托盘面板窗口对应。
const TRAY_PANEL_LABEL: &str = "tray-panel";

/// 托盘面板回退尺寸（逻辑像素，仅用于取不到真实窗口尺寸时定位）；
/// 实际窗口尺寸以 `lib.rs::create_full_windows` 为准。仅桌面使用。
#[cfg(desktop)]
const PANEL_WIDTH: f64 = 288.0;
#[cfg(desktop)]
const PANEL_HEIGHT: f64 = 376.0;

/// 系统托盘是否可用。
///
/// Windows/macOS 恒为 true；Linux 上还要求会话总线里存在 StatusNotifier 宿主，
/// 否则图标注册成功却没有任何面板显示它（GNOME 默认即如此）。托盘不可用时必须
/// 禁止「最小化到托盘」式的隐藏驻留：窗口一藏，普通用户既找不到入口也杀不掉进程。
static TRAY_AVAILABLE: AtomicBool = AtomicBool::new(false);

/// 返回系统托盘当前是否可用。
pub fn is_tray_available() -> bool {
    TRAY_AVAILABLE.load(Ordering::Relaxed)
}

/// Tray user info stored in config
#[derive(serde::Serialize, serde::Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct TrayUserInfo {
    pub role_id: Option<String>,
    pub nickname: Option<String>,
    pub avatar: Option<String>,
    /// 游戏账号等级（char_detail 的 base.level），与主界面各处的 `Lv.xx` 同源
    pub account_level: Option<i32>,
    pub cur_stamina: Option<i64>,
    pub max_stamina: Option<i64>,
    pub max_ts: Option<i64>,
    pub daily_activation: Option<i32>,
    pub max_daily_activation: Option<i32>,
    pub weekly_score: Option<i32>,
    pub weekly_total: Option<i32>,
    pub bp_cur_level: Option<i32>,
    pub bp_max_level: Option<i32>,
}

/// Show the main window and bring it to focus (cross-desktop on Windows)
///
/// 取窗口用 `Manager::get_window` 而非 `get_webview_window`：后者要求窗口下所有
/// webview 的 label 都等于窗口 label，in-app browser 的子 webview（`inapp-browser-N`）
/// 会让它返回 `None`，导致浏览器打开时托盘唤不回主窗口。
///
/// `unminimize()` 与 `set_focus()` 的平台差异：`set_focus` / `show` 跨平台可用，
/// 而 `unminimize` 在 `#[cfg(desktop)]` 的 impl 块里，移动端不存在（移动端也没有
/// 最小化语义，应用切后台由系统管理）。
pub fn show_main_window_focus<R: Runtime>(app: &tauri::AppHandle<R>) {
    if let Some(window) = app
        .get_window("main")
        .or_else(|| crate::create_main_window(app).ok())
    {
        #[cfg(desktop)]
        let _ = window.unminimize();
        let _ = window.show();

        #[cfg(target_os = "windows")]
        {
            use windows_sys::Win32::UI::WindowsAndMessaging::{
                SetForegroundWindow, ShowWindow, SW_SHOW,
            };

            if let Ok(hwnd) = window.hwnd() {
                unsafe {
                    ShowWindow(hwnd.0, SW_SHOW);
                    SetForegroundWindow(hwnd.0);
                }
            }
        }

        #[cfg(not(target_os = "windows"))]
        {
            let _ = window.set_focus();
        }
    }
}

/// Position and show the tray panel near the tray icon（仅桌面）
#[cfg(desktop)]
fn show_panel_at_position<R: Runtime>(
    app: &tauri::AppHandle<R>,
    tray_pos: tauri::PhysicalPosition<f64>,
) {
    if let Some(panel) = app.get_webview_window(TRAY_PANEL_LABEL) {
        if panel.is_visible().unwrap_or(false) {
            let _ = panel.hide();
            return;
        }

        // 用窗口真实的物理尺寸定位：inner_size 是逻辑单位，在 125%/150% 缩放下
        // 若按 PANEL_WIDTH/PANEL_HEIGHT 计算会明显偏移。
        let (panel_w, panel_h) = panel
            .outer_size()
            .map(|size| (size.width as f64, size.height as f64))
            .unwrap_or((PANEL_WIDTH, PANEL_HEIGHT));

        let gap = 8.0;
        let mut x = tray_pos.x - panel_w / 2.0;
        let mut y = tray_pos.y - panel_h - gap;

        // 夹紧到托盘图标所在显示器的工作区，避免面板跑出屏幕边缘。
        if let Ok(Some(monitor)) = app.monitor_from_point(tray_pos.x, tray_pos.y) {
            let area = monitor.work_area();
            let left = area.position.x as f64;
            let top = area.position.y as f64;
            let right = left + area.size.width as f64;
            let bottom = top + area.size.height as f64;

            x = x.clamp(left, (right - panel_w).max(left));
            y = y.clamp(top, (bottom - panel_h).max(top));
        }

        let _ = panel.set_position(tauri::Position::Physical(tauri::PhysicalPosition {
            x: x as i32,
            y: y as i32,
        }));
        let _ = panel.show();
        let _ = panel.set_focus();
    }
}

/// Setup the system tray（仅桌面；移动端没有系统托盘，直接 no-op 成功）
#[cfg(desktop)]
pub fn setup_tray<R: Runtime>(
    app: &tauri::AppHandle<R>,
    config_service: Arc<std::sync::Mutex<ConfigService>>,
) -> Result<(), Box<dyn std::error::Error>> {
    let user_info = {
        let config = config_service.lock().map_err(|e| e.to_string())?;
        config
            .get::<TrayUserInfo>("tray_user_info")
            .unwrap_or_default()
    };

    let tooltip = user_info.nickname.as_deref().unwrap_or("EndProtocol");

    match build_tray(app, tooltip) {
        Ok(()) => {
            TRAY_AVAILABLE.store(tray_effectively_available(), Ordering::Relaxed);
            Ok(())
        }
        Err(error) => {
            TRAY_AVAILABLE.store(false, Ordering::Relaxed);
            Err(error)
        }
    }
}

/// 移动端：不创建托盘，`is_tray_available()` 恒为 false（关闭行为退化为退出应用）。
#[cfg(not(desktop))]
pub fn setup_tray<R: Runtime>(
    _app: &tauri::AppHandle<R>,
    _config_service: Arc<std::sync::Mutex<ConfigService>>,
) -> Result<(), Box<dyn std::error::Error>> {
    Ok(())
}

/// 构建 tray 图标（仅桌面）。
#[cfg(desktop)]
fn build_tray<R: Runtime>(
    app: &tauri::AppHandle<R>,
    tooltip: &str,
) -> Result<(), Box<dyn std::error::Error>> {
    let mut builder = TrayIconBuilder::with_id(TRAY_ID)
        .tooltip(tooltip)
        .show_menu_on_left_click(false)
        .on_tray_icon_event(move |tray, event| {
            let app = tray.app_handle();
            match event {
                TrayIconEvent::DoubleClick {
                    button: MouseButton::Left,
                    ..
                } => {
                    show_main_window_focus(app);
                    let _ = hide_tray_panel(app);
                }
                TrayIconEvent::Click {
                    button: MouseButton::Right,
                    button_state: tauri::tray::MouseButtonState::Up,
                    position,
                    ..
                } => {
                    // Right click → show tray panel
                    show_panel_at_position(app, position);
                }
                _ => {}
            }
        });

    // 未配置默认窗口图标（或平台返回 None）时跳过图标设置，避免托盘初始化直接 panic。
    match app.default_window_icon() {
        Some(icon) => {
            builder = builder.icon(icon.clone());
        }
        None => {
            crate::log_warn!("[tray] default_window_icon unavailable, building tray without icon");
        }
    }

    let _tray = builder.build(app)?;

    Ok(())
}

/// Update the tray tooltip and notify the tray panel
///
/// 移动端：托盘不存在（tray_by_id 段被 cfg 排除），托盘面板窗口也不存在，
/// `get_webview_window` 返回 None → 整个函数退化为 no-op Ok。
pub fn update_tray_menu<R: Runtime>(
    app: &tauri::AppHandle<R>,
    user_info: &TrayUserInfo,
) -> Result<(), Box<dyn std::error::Error>> {
    #[cfg(desktop)]
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        let tooltip = user_info.nickname.as_deref().unwrap_or("EndProtocol");
        let _ = tray.set_tooltip(Some(tooltip));
    }

    if let Some(panel) = app.get_webview_window(TRAY_PANEL_LABEL) {
        let _ = panel.emit("tray-user-info-updated", user_info);
    }

    Ok(())
}

/// Show the tray panel (called from commands)
pub fn show_tray_panel<R: Runtime>(app: &tauri::AppHandle<R>) -> Result<(), String> {
    if let Some(panel) = app.get_webview_window(TRAY_PANEL_LABEL) {
        if panel.is_visible().unwrap_or(false) {
            panel.hide().map_err(|e| e.to_string())?;
        } else {
            panel.show().map_err(|e| e.to_string())?;
            panel.set_focus().map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

/// Hide the tray panel
pub fn hide_tray_panel<R: Runtime>(app: &tauri::AppHandle<R>) -> Result<(), String> {
    if let Some(panel) = app.get_webview_window(TRAY_PANEL_LABEL) {
        panel.hide().map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// 托盘是否真的能显示给用户。
#[cfg(all(desktop, not(target_os = "linux")))]
fn tray_effectively_available() -> bool {
    true
}

#[cfg(all(desktop, target_os = "linux"))]
fn tray_effectively_available() -> bool {
    status_notifier_host_available()
}

/// Linux 上托盘图标走 StatusNotifierItem 协议，libappindicator 只负责把图标注册到
/// 会话总线；没有宿主（`org.kde.StatusNotifierWatcher`）时 `TrayIconBuilder::build()`
/// 照样返回 Ok，但图标不会出现在任何面板上。GNOME 默认就是这种状态，所以必须探测。
///
/// 探测命令优先 `gdbus`（glib2，输出 `(true,)`），退回 `dbus-send`（dbus，输出
/// `boolean true`）。两者都不可用时按「没有托盘」处理——宁可关闭时退出，也不能
/// 把用户藏进一个没有入口的后台进程。
#[cfg(all(desktop, target_os = "linux"))]
fn status_notifier_host_available() -> bool {
    use std::process::Command;

    let checks: [(&str, &[&str]); 2] = [
        (
            "gdbus",
            &[
                "call",
                "--session",
                "--dest",
                "org.freedesktop.DBus",
                "--object-path",
                "/org/freedesktop/DBus",
                "--method",
                "org.freedesktop.DBus.NameHasOwner",
                "org.kde.StatusNotifierWatcher",
            ],
        ),
        (
            "dbus-send",
            &[
                "--session",
                "--dest=org.freedesktop.DBus",
                "--type=method_call",
                "--print-reply",
                "/org/freedesktop/DBus",
                "org.freedesktop.DBus.NameHasOwner",
                "string:org.kde.StatusNotifierWatcher",
            ],
        ),
    ];

    for (program, args) in checks {
        let Ok(output) = Command::new(program).args(args).output() else {
            continue;
        };
        if !output.status.success() {
            continue;
        }
        let stdout = String::from_utf8_lossy(&output.stdout);
        return stdout.contains("true");
    }

    false
}
