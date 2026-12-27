//! 插件系统 IPC 命令：扫描 / 读取 / 安装 / 卸载 / 资源 / HTTP 代理。

use crate::services::plugin_service::{
    self, PluginHttpRequest, PluginHttpResponse, PluginManifest, PluginScanResult,
};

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
pub fn plugin_uninstall(plugin_id: String) -> Result<(), String> {
    plugin_service::uninstall_plugin(&plugin_id)
}

#[tauri::command]
pub fn plugin_dir() -> Result<String, String> {
    plugin_service::ensure_plugins_dir()
}

#[tauri::command]
pub async fn plugin_http_request(request: PluginHttpRequest) -> Result<PluginHttpResponse, String> {
    plugin_service::plugin_http_request(request).await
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
