//! 插件系统 IPC 命令：扫描 / 读取 / 安装 / 卸载 / 资源 / 权限沙箱 / 原生插件运行时。
//!
//! 所有插件能力调用都必须带 `plugin_id`，由 `PermissionStore` 按
//! 「清单声明 ∩ 用户授权」在后端强制校验；前端裁剪只是体验层，不是安全边界。

use std::sync::{Arc, Mutex};

use serde_json::Value;
use tauri::{AppHandle, Manager};

use crate::commands;

use crate::services::account_service::AccountService;
use crate::services::config_service::ConfigService;
use crate::services::plugin_permissions::{
    self, command_allowed, scoped_config_key, PermissionStore, PluginPermissionStatus,
    PluginPermissions,
};
use crate::services::plugin_backend::PluginBackendRegistry;
use crate::services::plugin_service::{
    self, PluginHttpRequest, PluginHttpResponse, PluginManifest, PluginScanResult,
};

#[cfg(desktop)]
use crate::services::native_plugin_runtime::{NativePluginManager, NativePluginStatus};

#[tauri::command]
pub fn plugin_list() -> Result<PluginScanResult, String> {
    plugin_service::scan_plugins()
}

#[tauri::command]
pub fn plugin_get_source(plugin_id: String) -> Result<String, String> {
    plugin_service::read_plugin_source(&plugin_id)
}

#[tauri::command]
pub fn plugin_read_asset(plugin_id: String, asset_path: String) -> Result<String, String> {
    plugin_service::read_plugin_asset(&plugin_id, &asset_path)
}

#[tauri::command]
pub fn plugin_read_readme(plugin_id: String) -> Result<Option<String>, String> {
    plugin_service::read_plugin_readme(&plugin_id)
}

#[tauri::command]
pub fn plugin_install_folder(source_path: String) -> Result<PluginManifest, String> {
    plugin_service::install_plugin_from_folder(&source_path)
}

#[tauri::command]
pub fn plugin_install_zip(zip_path: String) -> Result<PluginManifest, String> {
    plugin_service::install_plugin_from_zip(&zip_path)
}

#[tauri::command]
pub async fn plugin_install_url(
    plugin_id: String,
    url: String,
    sha256: Option<String>,
) -> Result<PluginManifest, String> {
    plugin_service::install_plugin_from_url(&plugin_id, &url, sha256.as_deref()).await
}

#[tauri::command]
pub fn plugin_uninstall(app: AppHandle, plugin_id: String) -> Result<(), String> {
    #[cfg(desktop)]
    if let Some(native) = app.try_state::<Arc<NativePluginManager>>() {
        native.stop(&plugin_id)?;
    }
    if let Some(permissions) = app.try_state::<Arc<PermissionStore>>() {
        permissions.revoke(&plugin_id)?;
    }
    plugin_service::uninstall_plugin(&plugin_id)
}

#[tauri::command]
pub fn plugin_dir() -> Result<String, String> {
    plugin_service::ensure_plugins_dir()
}

// ========== 权限沙箱 ==========

fn permission_store(app: &AppHandle) -> Result<Arc<PermissionStore>, String> {
    app.try_state::<Arc<PermissionStore>>()
        .map(|s| Arc::clone(&s))
        .ok_or_else(|| "PermissionStore is not initialized".to_string())
}

#[tauri::command]
pub fn plugin_get_permissions(
    app: AppHandle,
    plugin_id: String,
) -> Result<PluginPermissionStatus, String> {
    let permissions = permission_store(&app)?;
    let declared = plugin_service::declared_permissions(&plugin_id)?;
    Ok(permissions.status(&plugin_id, &declared))
}

#[tauri::command]
pub fn plugin_grant_permissions(
    app: AppHandle,
    plugin_id: String,
    granted: PluginPermissions,
) -> Result<PluginPermissionStatus, String> {
    let permissions = permission_store(&app)?;
    let declared = plugin_service::declared_permissions(&plugin_id)?;
    permissions.grant(&plugin_id, &declared, granted)
}

#[tauri::command]
pub fn plugin_revoke_permissions(app: AppHandle, plugin_id: String) -> Result<(), String> {
    #[cfg(desktop)]
    if let Some(native) = app.try_state::<Arc<NativePluginManager>>() {
        native.stop(&plugin_id)?;
    }
    permission_store(&app)?.revoke(&plugin_id)
}

/// 插件通过白名单调用宿主命令；不允许直接转发到 `generate_handler!`。
#[tauri::command]
pub async fn plugin_invoke(
    app: AppHandle,
    plugin_id: String,
    command: String,
    args: Option<Value>,
) -> Result<Value, String> {
    let declared = plugin_service::declared_permissions(&plugin_id)?;
    let effective = permission_store(&app)?.effective(&plugin_id, &declared);
    dispatch_allowed_command(&app, &plugin_id, &effective, &command, args).await
}

/// 由后端代发 HTTP 请求：先做网络白名单校验，再复用全局代理。
#[tauri::command]
pub async fn plugin_http_request(
    app: AppHandle,
    plugin_id: String,
    request: PluginHttpRequest,
) -> Result<PluginHttpResponse, String> {
    let declared = plugin_service::declared_permissions(&plugin_id)?;
    let effective = permission_store(&app)?.effective(&plugin_id, &declared);
    plugin_service::plugin_http_request(&plugin_id, request, &effective).await
}

/// 宿主命令白名单的唯一分发点（JS 插件与原生插件共用）。
pub async fn dispatch_allowed_command(
    app: &AppHandle,
    plugin_id: &str,
    effective: &PluginPermissions,
    command: &str,
    args: Option<Value>,
) -> Result<Value, String> {
    command_allowed(effective, command)?;
    let map = plugin_permissions::as_object(args)?;
    match command {
        "get_config" => {
            if !effective.config {
                return Err("config capability is not granted".to_string());
            }
            let key = map
                .get("key")
                .and_then(Value::as_str)
                .ok_or("get_config requires 'key'")?;
            let key = scoped_config_key(plugin_id, key)?;
            let config = app.state::<Arc<Mutex<ConfigService>>>();
            let guard = config.lock().map_err(|_| "config lock poisoned")?;
            let value = guard.get::<Value>(&key).unwrap_or(Value::Null);
            serde_json::to_value(value).map_err(|e| e.to_string())
        }
        "get_selected_account" => {
            if !effective.accounts {
                return Err("accounts capability is not granted".to_string());
            }
            let accounts = app.state::<Arc<tokio::sync::Mutex<AccountService>>>();
            let selected = commands::account::get_selected_account(accounts).await?;
            serde_json::to_value(selected).map_err(|e| e.to_string())
        }
        "get_accounts" => {
            if !effective.accounts {
                return Err("accounts capability is not granted".to_string());
            }
            let accounts = app.state::<Arc<tokio::sync::Mutex<AccountService>>>();
            let list = commands::account::get_accounts(accounts).await?;
            // 只返回脱敏摘要，杜绝 cred / token / 手机号外泄。
            let summaries: Vec<_> = list.iter().map(|a| a.to_summary()).collect();
            serde_json::to_value(summaries).map_err(|e| e.to_string())
        }
        _ => Err(format!("Command '{command}' is not in the host allowlist")),
    }
}

/// 读取插件更新 meta（已安装插件使用清单 URL；内置插件可传入随包清单中的兜底 URL）。
#[tauri::command]
pub async fn plugin_fetch_update_meta(
    plugin_id: String,
    update_url: Option<String>,
) -> Result<String, String> {
    plugin_service::fetch_update_meta(&plugin_id, update_url.as_deref()).await
}

/// 内置插件后端统一入口：`pluginId + method + args`，由宿主注册表路由到对应插件 crate。
#[tauri::command]
pub async fn plugin_backend_call(
    app: AppHandle,
    plugin_id: String,
    method: String,
    args: Option<Value>,
) -> Result<Value, String> {
    let registry = app
        .try_state::<Arc<PluginBackendRegistry>>()
        .ok_or_else(|| "PluginBackendRegistry is not initialized".to_string())?;
    let result = registry.dispatch(&plugin_id, &method, args).await?;
    if plugin_id == "cloud" && method == "syncOverwriteLocal" {
        if let Some(accounts) = app.try_state::<Arc<tokio::sync::Mutex<AccountService>>>() {
            accounts.lock().await.clear_all_account_caches();
        }
    }
    Ok(result)
}

// ========== 原生 Rust 插件（独立子进程沙箱） ==========

#[cfg(desktop)]
fn native_manager(app: &AppHandle) -> Result<Arc<NativePluginManager>, String> {
    app.try_state::<Arc<NativePluginManager>>()
        .map(|s| Arc::clone(&s))
        .ok_or_else(|| "NativePluginManager is not initialized".to_string())
}

#[cfg(desktop)]
#[tauri::command]
pub async fn plugin_native_start(
    app: AppHandle,
    plugin_id: String,
) -> Result<NativePluginStatus, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let native = native_manager(&app)?;
        let (_dir, manifest) = plugin_service::find_plugin_dir(&plugin_id)?;
        let rel = plugin_service::resolve_native_path(&manifest)
            .ok_or_else(|| format!("Plugin '{plugin_id}' did not declare a native library"))?;
        native.start(&plugin_id, &rel)
    })
    .await
    .map_err(|e| format!("plugin_native_start task failed: {e}"))?
}

#[cfg(desktop)]
#[tauri::command]
pub async fn plugin_native_call(
    app: AppHandle,
    plugin_id: String,
    method: String,
    payload: Option<Value>,
    timeout_ms: Option<u64>,
) -> Result<Value, String> {
    let timeout = timeout_ms.map(std::time::Duration::from_millis);
    tauri::async_runtime::spawn_blocking(move || {
        native_manager(&app)?.call(&plugin_id, &method, payload.unwrap_or(Value::Null), timeout)
    })
    .await
    .map_err(|e| format!("plugin_native_call task failed: {e}"))?
}

#[cfg(desktop)]
#[tauri::command]
pub fn plugin_native_stop(app: AppHandle, plugin_id: String) -> Result<(), String> {
    native_manager(&app)?.stop(&plugin_id)
}

#[cfg(desktop)]
#[tauri::command]
pub fn plugin_native_status(
    app: AppHandle,
    plugin_id: String,
) -> Result<NativePluginStatus, String> {
    Ok(native_manager(&app)?.status(&plugin_id))
}

#[cfg(not(desktop))]
#[tauri::command]
pub async fn plugin_native_start(plugin_id: String) -> Result<Value, String> {
    let _ = plugin_id;
    Err("Native plugins are only available on desktop".to_string())
}

#[cfg(not(desktop))]
#[tauri::command]
pub async fn plugin_native_call(
    plugin_id: String,
    method: String,
    payload: Option<Value>,
    timeout_ms: Option<u64>,
) -> Result<Value, String> {
    let _ = (plugin_id, method, payload, timeout_ms);
    Err("Native plugins are only available on desktop".to_string())
}

#[cfg(not(desktop))]
#[tauri::command]
pub fn plugin_native_stop(plugin_id: String) -> Result<(), String> {
    let _ = plugin_id;
    Err("Native plugins are only available on desktop".to_string())
}

#[cfg(not(desktop))]
#[tauri::command]
pub fn plugin_native_status(plugin_id: String) -> Result<Value, String> {
    let _ = plugin_id;
    Err("Native plugins are only available on desktop".to_string())
}

#[cfg(desktop)]
#[tauri::command]
pub fn plugin_pick_folder() -> Result<Option<String>, String> {
    Ok(rfd::FileDialog::new()
        .set_title("Select Plugin Folder")
        .pick_folder()
        .map(|p| p.to_string_lossy().to_string()))
}

#[cfg(not(desktop))]
#[tauri::command]
pub fn plugin_pick_folder() -> Result<Option<String>, String> {
    Err("Folder selection is not available on this platform".to_string())
}

#[cfg(desktop)]
#[tauri::command]
pub fn plugin_pick_zip() -> Result<Option<String>, String> {
    Ok(rfd::FileDialog::new()
        .set_title("Select Plugin Archive")
        .add_filter("Plugin archive", &["zip"])
        .pick_file()
        .map(|p| p.to_string_lossy().to_string()))
}

#[cfg(not(desktop))]
#[tauri::command]
pub fn plugin_pick_zip() -> Result<Option<String>, String> {
    Err("File selection is not available on this platform".to_string())
}
