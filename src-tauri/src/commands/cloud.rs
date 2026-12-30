use std::sync::Arc;
use tauri::State;

use crate::services::cloud_service::{error_message, CloudService};
use crate::utils::AppError;

type CloudState<'a> = State<'a, Arc<CloudService>>;

fn map_error(error: AppError) -> String {
    error_message(&error)
}

/// 读取云端配置：当前服务地址、默认地址与本地会话状态。
#[tauri::command]
pub fn cloud_get_config(state: CloudState<'_>) -> serde_json::Value {
    state.get_config_payload()
}

/// 修改云服务地址（自托管）。更换地址会清除旧地址上的会话。
#[tauri::command]
pub fn cloud_set_base_url(
    state: CloudState<'_>,
    base_url: String,
) -> Result<serde_json::Value, String> {
    state.set_base_url(&base_url).map_err(map_error)
}

/// 探测云服务健康状态与 Turnstile / 托管配置。
#[tauri::command]
pub async fn cloud_health(
    state: CloudState<'_>,
    base_url: Option<String>,
) -> Result<serde_json::Value, String> {
    state.health(base_url.as_deref()).await.map_err(map_error)
}

/// 注册云服务账户（需通过 Turnstile 人机验证）。
#[tauri::command]
pub async fn cloud_register(
    state: CloudState<'_>,
    email: String,
    password: String,
    display_name: Option<String>,
    turnstile_token: Option<String>,
) -> Result<serde_json::Value, String> {
    state
        .register(
            &email,
            &password,
            display_name.as_deref(),
            turnstile_token.as_deref(),
        )
        .await
        .map_err(map_error)
}

/// 登录云服务（需通过 Turnstile 人机验证）。
#[tauri::command]
pub async fn cloud_login(
    state: CloudState<'_>,
    email: String,
    password: String,
    turnstile_token: Option<String>,
) -> Result<serde_json::Value, String> {
    state
        .login(&email, &password, turnstile_token.as_deref())
        .await
        .map_err(map_error)
}

/// 退出云服务并清除本地会话。
#[tauri::command]
pub async fn cloud_logout(state: CloudState<'_>) -> Result<serde_json::Value, String> {
    state.logout().await.map_err(map_error)
}

/// 获取当前登录账户信息（同时刷新本地缓存的用户资料）。
#[tauri::command]
pub async fn cloud_me(state: CloudState<'_>) -> Result<serde_json::Value, String> {
    state.me().await.map_err(map_error)
}

/// 读取当前云服务会话令牌（未登录返回 null），供内置浏览器注入云端网页免登录。
#[tauri::command]
pub fn cloud_get_session_token(state: CloudState<'_>) -> Option<String> {
    state.session_token()
}

/// 更新云端账户显示名称或总开关 `cloudEnabled`。
#[tauri::command]
pub async fn cloud_update_me(
    state: CloudState<'_>,
    display_name: Option<String>,
    cloud_enabled: Option<bool>,
) -> Result<serde_json::Value, String> {
    state
        .update_me(display_name.as_deref(), cloud_enabled)
        .await
        .map_err(map_error)
}

/// 上传本地头像。`data_base64` 为前端裁剪压缩后的 256×256 JPEG（标准 base64），
/// `turnstile_token` 为 Turnstile（动作 `avatar`）令牌；服务端未启用 Turnstile 时可省略。
#[tauri::command]
pub async fn cloud_upload_avatar(
    state: CloudState<'_>,
    data_base64: String,
    turnstile_token: Option<String>,
) -> Result<serde_json::Value, String> {
    use base64::Engine as _;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(data_base64.as_bytes())
        .map_err(|_| "头像数据解析失败，请重新选择图片".to_string())?;
    state
        .upload_avatar(bytes, turnstile_token.as_deref())
        .await
        .map_err(map_error)
}

/// 删除云端自定义头像（恢复默认展示）。
#[tauri::command]
pub async fn cloud_remove_avatar(state: CloudState<'_>) -> Result<serde_json::Value, String> {
    state.delete_avatar().await.map_err(map_error)
}

/// 查看云端托管数据摘要（账号、同意状态、上传时间、修订号）。
#[tauri::command]
pub async fn cloud_get_data(state: CloudState<'_>) -> Result<serde_json::Value, String> {
    state.get_data().await.map_err(map_error)
}

/// 把本地账号与角色凭据上传到云端（仅客户端路径，附带客户端标识头）。
/// `auto = true`（后台自动同步）：动态凭据与既有角色的 cloudSign 沿用云端值，
/// 无结构差异时跳过上传（返回 `{ skipped: true }`）。
#[tauri::command]
pub async fn cloud_upload_data(
    state: CloudState<'_>,
    consent: bool,
    consent_version: String,
    auto_sign_role_ids: Option<Vec<String>>,
    auto: Option<bool>,
) -> Result<serde_json::Value, String> {
    state
        .upload_data(consent, &consent_version, auto_sign_role_ids, auto.unwrap_or(false))
        .await
        .map_err(map_error)
}

/// 撤回同意并删除云端托管数据与签到记录。
#[tauri::command]
pub async fn cloud_delete_data(state: CloudState<'_>) -> Result<serde_json::Value, String> {
    state.delete_data().await.map_err(map_error)
}

/// 获取云端签到总览（统计、今日定时任务、最近一次运行）。
#[tauri::command]
pub async fn cloud_get_overview(state: CloudState<'_>) -> Result<serde_json::Value, String> {
    state.overview().await.map_err(map_error)
}

/// 查询云端角色列表，支持分页、游戏、状态、云签到开关与关键字筛选。
#[tauri::command]
pub async fn cloud_list_roles(
    state: CloudState<'_>,
    limit: Option<u32>,
    offset: Option<u32>,
    game: Option<String>,
    status: Option<String>,
    cloud_sign: Option<bool>,
    search: Option<String>,
) -> Result<serde_json::Value, String> {
    state
        .list_roles(
            limit,
            offset,
            game.as_deref(),
            status.as_deref(),
            cloud_sign,
            search.as_deref(),
        )
        .await
        .map_err(map_error)
}

/// 开启或关闭某个角色的云端签到。
#[tauri::command]
pub async fn cloud_update_role(
    state: CloudState<'_>,
    role_key: String,
    cloud_sign: bool,
) -> Result<serde_json::Value, String> {
    state
        .update_role(&role_key, cloud_sign)
        .await
        .map_err(map_error)
}

/// 对比本地与云端账号数据差异（返回非敏感摘要）。
#[tauri::command]
pub async fn cloud_sync_status(state: CloudState<'_>) -> Result<serde_json::Value, String> {
    state.sync_status().await.map_err(map_error)
}

/// 用云端数据覆盖本地账号与角色凭据。
#[tauri::command]
pub async fn cloud_sync_overwrite_local(
    state: CloudState<'_>,
    account_service: tauri::State<'_, Arc<tokio::sync::Mutex<crate::services::account_service::AccountService>>>,
) -> Result<serde_json::Value, String> {
    let result = state.sync_overwrite_local().await.map_err(map_error)?;
    account_service.lock().await.clear_all_account_caches();
    Ok(result)
}

/// 查询云端签到历史（分页，可按类型与状态筛选）。
#[tauri::command]
pub async fn cloud_list_checkins(
    state: CloudState<'_>,
    limit: Option<u32>,
    offset: Option<u32>,
    kind: Option<String>,
    status: Option<String>,
) -> Result<serde_json::Value, String> {
    state
        .list_checkins(limit, offset, kind.as_deref(), status.as_deref())
        .await
        .map_err(map_error)
}

/// 查看某次云端签到运行的详情（逐角色结果）。
#[tauri::command]
pub async fn cloud_get_checkin(
    state: CloudState<'_>,
    run_id: String,
) -> Result<serde_json::Value, String> {
    state.get_checkin(&run_id).await.map_err(map_error)
}

/// 列出本地角色与云端抽卡记录摘要（客户端同步面板使用）。
#[tauri::command]
pub async fn cloud_gacha_roles(state: CloudState<'_>) -> Result<serde_json::Value, String> {
    state.gacha_roles().await.map_err(map_error)
}

/// 上传本地抽卡记录到云端（追加合并，不删除云端已有记录）。
#[tauri::command]
pub async fn cloud_gacha_upload(
    state: CloudState<'_>,
    role_key: String,
) -> Result<serde_json::Value, String> {
    state.gacha_upload(&role_key).await.map_err(map_error)
}

/// 下载云端抽卡记录并覆盖本地文件。
#[tauri::command]
pub async fn cloud_gacha_download(
    state: CloudState<'_>,
    role_key: String,
) -> Result<serde_json::Value, String> {
    state.gacha_download(&role_key).await.map_err(map_error)
}

/// 双向对比同步抽卡记录：比较本地与远端哪一份更新并覆盖较旧的一方。
/// `preference`（`"cloud"`/`"local"`）为冲突裁决方向，仅在双方存在冲突/分歧时
/// 决定权威侧；某一边明显更新时仍以新覆盖旧。分歧且未传偏好时不写入，
/// 返回 `mode: "conflict"` 由前端弹窗让用户选择后重试。
#[tauri::command]
pub async fn cloud_gacha_sync(
    state: CloudState<'_>,
    role_key: String,
    preference: Option<String>,
) -> Result<serde_json::Value, String> {
    state
        .gacha_sync(&role_key, preference.as_deref())
        .await
        .map_err(map_error)
}
