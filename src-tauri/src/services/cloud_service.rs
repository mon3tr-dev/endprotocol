//! EndProtocol 云端签到服务客户端。
//!
//! 负责与可自托管的 EndProtocol Cloud Worker（默认 `cloud.msk-network.cn`）通信：
//! 会话保存在 `ConfigService` 的 `cloud_session` 键中（`token` 子字段登记为机密，
//! 落盘进系统凭据库），服务地址保存在非机密的 `cloud_config.baseUrl`。
//!
//! 数据上传只发生在客户端：`PUT /api/v1/data` 始终附带
//! `X-EndProtocol-Client: endprotocol`，服务端据此拒绝浏览器直接上传。

use std::sync::{Arc, Mutex};
use std::time::Duration;

use reqwest::Method;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::services::cloud_gacha::{
    self, LocalGachaData, LocalRole, RemoteGachaDataset, SyncConflict,
};
use crate::services::config_service::ConfigService;
use crate::utils::{http_client, AppError};
use crate::{log_info, log_warn};

/// 内置托管云服务地址。
pub const DEFAULT_CLOUD_BASE_URL: &str = "https://cloud.msk-network.cn";

const CLOUD_CONFIG_KEY: &str = "cloud_config";
const CLOUD_SESSION_KEY: &str = "cloud_session";
const CLIENT_HEADER_NAME: &str = "X-EndProtocol-Client";
const CLIENT_HEADER_VALUE: &str = "endprotocol";
const ACCOUNT_TOKEN_PREFIX: &str = "account_token_";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CloudConfig {
    #[serde(default)]
    base_url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CloudSession {
    token: String,
    #[serde(default)]
    user: Value,
    #[serde(default)]
    expires_at: Option<String>,
    #[serde(default)]
    base_url: String,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SyncRole {
    #[serde(default)]
    role_id: String,
    #[serde(default)]
    server_id: String,
    #[serde(default)]
    game: String,
    #[serde(default)]
    nickname: String,
    #[serde(default)]
    level: u64,
    #[serde(default)]
    binding_uid: String,
    #[serde(default = "default_true")]
    cloud_sign: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SyncAccount {
    #[serde(default)]
    user_id: String,
    #[serde(default)]
    nickname: String,
    #[serde(default)]
    cred: String,
    #[serde(default)]
    token: String,
    #[serde(default)]
    hytoken: String,
    #[serde(default)]
    roles: Vec<SyncRole>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CloudProfileResponse {
    #[serde(default)]
    uploaded: bool,
    #[serde(default)]
    uploaded_at: Option<String>,
    #[serde(default)]
    revision: u64,
    #[serde(default)]
    accounts: Vec<SyncAccount>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct AccountSyncDiff {
    user_id: String,
    nickname: String,
    state: &'static str,
    credential_changed: bool,
    nickname_changed: bool,
    local_role_count: u64,
    cloud_role_count: u64,
    roles_added: u64,
    roles_removed: u64,
    roles_changed: u64,
}

pub struct CloudService {
    config: Arc<Mutex<ConfigService>>,
}

impl CloudService {
    pub fn new(config: Arc<Mutex<ConfigService>>) -> Self {
        Self { config }
    }

    fn lock_config(&self) -> Result<std::sync::MutexGuard<'_, ConfigService>, AppError> {
        self.config.lock().map_err(|error| AppError::ConfigError {
            message: format!("Lock failed: {error}"),
        })
    }

    fn configured_base_url(&self) -> String {
        let stored = self
            .lock_config()
            .ok()
            .and_then(|config| config.get::<CloudConfig>(CLOUD_CONFIG_KEY))
            .map(|config| config.base_url)
            .unwrap_or_default();
        normalize_base_url(&stored).unwrap_or_else(|_| DEFAULT_CLOUD_BASE_URL.to_string())
    }

    fn load_session(&self) -> Option<CloudSession> {
        let session = self
            .lock_config()
            .ok()
            .and_then(|config| config.get::<CloudSession>(CLOUD_SESSION_KEY))?;
        if session.token.trim().is_empty() || session.base_url != self.configured_base_url() {
            return None;
        }
        Some(session)
    }

    fn require_session(&self) -> Result<CloudSession, AppError> {
        self.load_session().ok_or_else(|| AppError::AuthError {
            message: "请先登录 EndProtocol 云服务".to_string(),
        })
    }

    fn clear_session(&self) {
        if let Ok(mut config) = self.lock_config() {
            config.remove(CLOUD_SESSION_KEY);
        }
    }

    fn save_session(
        &self,
        base_url: &str,
        token: &str,
        user: &Value,
        expires_at: Option<&str>,
    ) -> Result<(), AppError> {
        let session = CloudSession {
            token: token.to_string(),
            user: user.clone(),
            expires_at: expires_at.map(str::to_string),
            base_url: base_url.to_string(),
        };
        let value = serde_json::to_value(&session)?;
        self.lock_config()?.set(CLOUD_SESSION_KEY.to_string(), value)?;
        Ok(())
    }

    fn update_cached_user(&self, user: &Value) {
        let Some(session) = self.load_session() else {
            return;
        };
        let updated = CloudSession {
            user: user.clone(),
            ..session
        };
        if let (Ok(mut config), Ok(value)) = (self.lock_config(), serde_json::to_value(&updated)) {
            if let Err(error) = config.set(CLOUD_SESSION_KEY.to_string(), value) {
                log_warn!("[cloud] failed to refresh cached user: {}", error);
            }
        }
    }

    fn config_payload(&self) -> Value {
        let base_url = self.configured_base_url();
        let session = self.load_session();
        json!({
            "baseUrl": base_url,
            "defaultBaseUrl": DEFAULT_CLOUD_BASE_URL,
            "loggedIn": session.is_some(),
            "user": session.as_ref().map(|s| s.user.clone()).unwrap_or(Value::Null),
            "expiresAt": session.as_ref().and_then(|s| s.expires_at.clone()),
        })
    }

    /// 读取当前云端配置（服务地址 + 本地会话状态，不发起网络请求）。
    pub fn get_config_payload(&self) -> Value {
        self.config_payload()
    }

    /// 修改云服务地址（自托管入口）。更换地址会清除旧地址上的登录会话，
    /// 避免把已有令牌发送到新的服务端。
    pub fn set_base_url(&self, base_url: &str) -> Result<Value, AppError> {
        let normalized = normalize_base_url(base_url)?;
        let previous = self.configured_base_url();
        let mut config = self.lock_config()?;
        config.set(
            CLOUD_CONFIG_KEY.to_string(),
            serde_json::to_value(CloudConfig {
                base_url: normalized.clone(),
            })?,
        )?;
        if previous != normalized {
            config.remove(CLOUD_SESSION_KEY);
        }
        drop(config);
        Ok(self.config_payload())
    }

    /// 探测指定（或当前）云服务是否可用，返回 `/api/v1/health` 内容。
    pub async fn health(&self, base_url: Option<&str>) -> Result<Value, AppError> {
        let target = match base_url {
            Some(value) if !value.trim().is_empty() => normalize_base_url(value)?,
            _ => self.configured_base_url(),
        };
        self.send_json(Method::GET, &target, "/api/v1/health", None, None)
            .await
    }

    pub async fn register(
        &self,
        email: &str,
        password: &str,
        display_name: Option<&str>,
        turnstile_token: Option<&str>,
    ) -> Result<Value, AppError> {
        let base_url = self.configured_base_url();
        let mut body = json!({
            "email": email.trim(),
            "password": password,
        });
        if let Some(name) = display_name.map(str::trim).filter(|name| !name.is_empty()) {
            body["displayName"] = json!(name);
        }
        if let Some(token) = turnstile_token.map(str::trim).filter(|token| !token.is_empty()) {
            body["turnstileToken"] = json!(token);
        }
        let response = self
            .send_json(Method::POST, &base_url, "/api/v1/auth/register", None, Some(body))
            .await?;
        self.store_auth_response(&base_url, &response)?;
        Ok(response)
    }

    pub async fn login(
        &self,
        email: &str,
        password: &str,
        turnstile_token: Option<&str>,
    ) -> Result<Value, AppError> {
        let base_url = self.configured_base_url();
        let mut body = json!({
            "email": email.trim(),
            "password": password,
        });
        if let Some(token) = turnstile_token.map(str::trim).filter(|token| !token.is_empty()) {
            body["turnstileToken"] = json!(token);
        }
        let response = self
            .send_json(Method::POST, &base_url, "/api/v1/auth/login", None, Some(body))
            .await?;
        self.store_auth_response(&base_url, &response)?;
        Ok(response)
    }

    fn store_auth_response(&self, base_url: &str, response: &Value) -> Result<(), AppError> {
        let token = response
            .get("token")
            .and_then(Value::as_str)
            .filter(|token| !token.is_empty())
            .ok_or_else(|| AppError::ApiError {
                code: 500,
                message: "云端登录响应缺少会话令牌".to_string(),
            })?;
        let user = response.get("user").cloned().unwrap_or(Value::Null);
        let expires_at = response.get("expiresAt").and_then(Value::as_str);
        self.save_session(base_url, token, &user, expires_at)?;
        log_info!("[cloud] session established");
        Ok(())
    }

    pub async fn logout(&self) -> Result<Value, AppError> {
        if let Some(session) = self.load_session() {
            let _ = self
                .send_json(
                    Method::POST,
                    &session.base_url,
                    "/api/v1/auth/logout",
                    Some(&session.token),
                    None,
                )
                .await;
        }
        self.clear_session();
        log_info!("[cloud] session cleared");
        Ok(json!({ "ok": true }))
    }

    pub async fn me(&self) -> Result<Value, AppError> {
        let response = self
            .authed_json(Method::GET, "/api/v1/me", None)
            .await?;
        if let Some(user) = response.get("user") {
            self.update_cached_user(user);
        }
        Ok(response)
    }

    /// 当前会话的 Bearer 令牌（未登录返回 `None`）。仅供注入内置浏览器里的
    /// 云端网页（写其 localStorage 会话键）实现免登录，不用于其它链路。
    pub fn session_token(&self) -> Option<String> {
        self.load_session().map(|session| session.token)
    }

    pub async fn update_me(
        &self,
        display_name: Option<&str>,
        cloud_enabled: Option<bool>,
    ) -> Result<Value, AppError> {
        let mut body = serde_json::Map::new();
        if let Some(name) = display_name {
            let trimmed = name.trim();
            body.insert(
                "displayName".to_string(),
                if trimmed.is_empty() {
                    Value::Null
                } else {
                    json!(trimmed)
                },
            );
        }
        if let Some(enabled) = cloud_enabled {
            body.insert("cloudEnabled".to_string(), json!(enabled));
        }
        if body.is_empty() {
            return Err(AppError::ValidationError {
                message: "没有可更新的字段".to_string(),
            });
        }
        let response = self
            .authed_json(Method::PATCH, "/api/v1/me", Some(Value::Object(body)))
            .await?;
        if let Some(user) = response.get("user") {
            self.update_cached_user(user);
        }
        Ok(response)
    }

    /// 上传本地头像：`bytes` 为前端已裁剪压缩的 256×256 JPEG（≤1 MB），
    /// `turnstile_token` 为 Turnstile 动作 `avatar` 的人机验证令牌。
    /// 401 时清除本地会话（与 `authed_json` 一致）。
    pub async fn upload_avatar(
        &self,
        bytes: Vec<u8>,
        turnstile_token: Option<&str>,
    ) -> Result<Value, AppError> {
        if bytes.is_empty() {
            return Err(AppError::ValidationError {
                message: "头像数据为空".to_string(),
            });
        }
        let session = self.require_session()?;
        let size = bytes.len();
        let file = reqwest::multipart::Part::bytes(bytes)
            .file_name("avatar.jpg")
            .mime_str("image/jpeg")
            .map_err(|error| AppError::ApiError {
                code: 500,
                message: format!("构造头像请求失败: {error}"),
            })?;
        let mut form = reqwest::multipart::Form::new().part("file", file);
        if let Some(token) = turnstile_token.map(str::trim).filter(|token| !token.is_empty()) {
            form = form.text("turnstileToken", token.to_string());
        }

        let url = format!("{}/api/v1/me/avatar", session.base_url);
        let client = http_client::create_client();
        let request = client
            .request(Method::PUT, &url)
            .timeout(Duration::from_secs(30))
            .bearer_auth(&session.token)
            .header("Accept", "application/json")
            .header(CLIENT_HEADER_NAME, CLIENT_HEADER_VALUE)
            .header(
                "User-Agent",
                concat!("EndProtocol/", env!("CARGO_PKG_VERSION")),
            )
            .multipart(form);

        let response = request
            .send()
            .await
            .map_err(|error| AppError::network("CloudService", &error))?;
        let status = response.status();
        let text = response
            .text()
            .await
            .map_err(|error| AppError::network("CloudService", &error))?;

        if status == reqwest::StatusCode::UNAUTHORIZED {
            self.clear_session();
            return Err(parse_api_error(401, &text));
        }
        if !status.is_success() {
            return Err(parse_api_error(status.as_u16() as i32, &text));
        }
        let value: Value = serde_json::from_str(&text).map_err(|_| AppError::ApiError {
            code: status.as_u16() as i32,
            message: "云端返回了无法解析的响应".to_string(),
        })?;
        if let Some(user) = value.get("user") {
            self.update_cached_user(user);
        }
        log_info!("[cloud] avatar uploaded ({size} bytes)");
        Ok(value)
    }

    /// 删除云端自定义头像。
    pub async fn delete_avatar(&self) -> Result<Value, AppError> {
        let response = self
            .authed_json(Method::DELETE, "/api/v1/me/avatar", None)
            .await?;
        if let Some(user) = response.get("user") {
            self.update_cached_user(user);
        }
        Ok(response)
    }

    pub async fn get_data(&self) -> Result<Value, AppError> {
        self.authed_json(Method::GET, "/api/v1/data", None).await
    }

    pub async fn delete_data(&self) -> Result<Value, AppError> {
        let response = self
            .authed_json(Method::DELETE, "/api/v1/data", None)
            .await?;
        if let Some(user) = response.get("user") {
            self.update_cached_user(user);
        }
        Ok(response)
    }

    /// 上传本地账号档案。
    /// `preserve_cloud = true`（自动同步场景）：凭据（cred/token/hytoken，服务端签到时会
    /// 自行刷新）与既有角色的 cloudSign（服务端 PATCH 才是权威）按字段回填云端值；
    /// 忽略这些动态字段后若与云端无结构差异，直接跳过上传（返回 `{ skipped: true }`）。
    pub async fn upload_data(
        &self,
        consent: bool,
        consent_version: &str,
        auto_sign_role_ids: Option<Vec<String>>,
        preserve_cloud: bool,
    ) -> Result<Value, AppError> {
        let mut accounts = self.collect_local_accounts()?;
        if accounts.is_empty() {
            return Err(AppError::ValidationError {
                message: "本地没有可上传的账号与角色，请先在 EndProtocol 中登录并选择角色"
                    .to_string(),
            });
        }
        if preserve_cloud {
            let profile = self
                .authed_json(Method::GET, "/api/v1/data/profile", None)
                .await?;
            let cloud_accounts: Vec<Value> = profile
                .get("accounts")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            if profile
                .get("uploaded")
                .and_then(Value::as_bool)
                .unwrap_or(false)
            {
                preserve_cloud_fields(&mut accounts, &cloud_accounts);
                if profile_structurally_equal(&accounts, &cloud_accounts) {
                    log_info!("[cloud] auto upload skipped: profile already in sync");
                    return Ok(json!({ "skipped": true, "accountCount": accounts.len() }));
                }
            }
        }
        let mut body = json!({
            "consent": consent,
            "consentVersion": consent_version.trim(),
            "source": {
                "app": "EndProtocol",
                "appVersion": env!("CARGO_PKG_VERSION"),
            },
            "accounts": accounts,
        });
        if let Some(role_ids) = auto_sign_role_ids {
            body["autoSignRoleIds"] = json!(role_ids);
        }
        let response = self
            .authed_json(Method::PUT, "/api/v1/data", Some(body))
            .await?;
        if let Some(user) = response.get("user") {
            self.update_cached_user(user);
        }
        log_info!(
            "[cloud] data uploaded: accounts={}, roles={}",
            response
                .get("accountCount")
                .and_then(Value::as_u64)
                .unwrap_or(0),
            response
                .get("roleCount")
                .and_then(Value::as_u64)
                .unwrap_or(0)
        );
        Ok(response)
    }

    fn collect_local_accounts(&self) -> Result<Vec<Value>, AppError> {
        let all = self.lock_config()?.get_all();
        let mut entries: Vec<(String, Value)> = all
            .into_iter()
            .filter(|(key, _)| key.starts_with(ACCOUNT_TOKEN_PREFIX))
            .collect();
        entries.sort_by(|(left, _), (right, _)| left.cmp(right));

        let mut accounts = Vec::new();
        for (key, value) in entries {
            let user_id = key.trim_start_matches(ACCOUNT_TOKEN_PREFIX).trim();
            if user_id.is_empty() {
                continue;
            }
            let Some(object) = value.as_object() else {
                continue;
            };
            let cred = json_string(object.get("cred"));
            let token = json_string(object.get("token"));
            let hytoken = json_string(object.get("hytoken"));
            if (cred.is_empty() || token.is_empty()) && hytoken.is_empty() {
                continue;
            }

            let mut roles = Vec::new();
            if let Some(role_array) = object.get("roles").and_then(Value::as_array) {
                for role in role_array {
                    let Some(role_obj) = role.as_object() else {
                        continue;
                    };
                    let role_id = json_string(role_obj.get("roleId"));
                    if role_id.is_empty() {
                        continue;
                    }
                    let game_raw = json_string(role_obj.get("app"));
                    let game_raw = if game_raw.is_empty() {
                        json_string(role_obj.get("game"))
                    } else {
                        game_raw
                    };
                    let game = match game_raw.to_ascii_lowercase().as_str() {
                        "arknights" => "arknights",
                        "endfield" | "" => "endfield",
                        _ => continue,
                    };
                    let server_id = json_string(role_obj.get("serverId"));
                    let binding_uid = json_string(role_obj.get("bindingUid"));
                    if game == "endfield" && server_id.is_empty() {
                        continue;
                    }
                    if game == "arknights" && binding_uid.is_empty() {
                        continue;
                    }
                    let nickname = json_string(role_obj.get("nickname"));
                    let level = role_obj
                        .get("level")
                        .and_then(Value::as_f64)
                        .filter(|level| level.is_finite() && *level >= 0.0 && *level <= 9999.0)
                        .map(|level| level.trunc() as u64)
                        .unwrap_or(0);
                    let cloud_sign = role_obj
                        .get("cloudSign")
                        .and_then(Value::as_bool)
                        .unwrap_or(true);
                    let u8_authorized = role_obj
                        .get("u8Authorized")
                        .and_then(Value::as_bool)
                        .unwrap_or(false);
                    roles.push(json!({
                        "roleId": role_id,
                        "serverId": server_id,
                        "game": game,
                        "nickname": nickname,
                        "level": level,
                        "bindingUid": binding_uid,
                        "cloudSign": cloud_sign,
                        "u8Authorized": u8_authorized,
                    }));
                }
            }
            if roles.is_empty() {
                continue;
            }

            let user_nickname = value
                .pointer("/user_info/nickname")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|name| !name.is_empty())
                .map(str::to_string)
                .or_else(|| {
                    roles
                        .first()
                        .and_then(|role| role.get("nickname"))
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|name| !name.is_empty())
                        .map(str::to_string)
                })
                .unwrap_or_else(|| user_id.to_string());

            // 账号头像（森空岛个人头像 URL）随云端配置一并上传，供网页控制台角色列表展示。
            let user_avatar = value
                .pointer("/user_info/avatar")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|url| {
                    let lower = url.to_ascii_lowercase();
                    lower.starts_with("https://") || lower.starts_with("http://")
                })
                .unwrap_or("");

            accounts.push(json!({
                "userId": user_id,
                "nickname": user_nickname,
                "avatar": user_avatar,
                "cred": cred,
                "token": token,
                "hytoken": hytoken,
                "roles": roles,
            }));
        }
        Ok(accounts)
    }

    pub async fn overview(&self) -> Result<Value, AppError> {
        self.authed_json(Method::GET, "/api/v1/overview", None)
            .await
    }

    pub async fn list_roles(
        &self,
        limit: Option<u32>,
        offset: Option<u32>,
        game: Option<&str>,
        status: Option<&str>,
        cloud_sign: Option<bool>,
        search: Option<&str>,
    ) -> Result<Value, AppError> {
        let limit = limit.map(|v| v.to_string());
        let offset = offset.map(|v| v.to_string());
        let cloud_sign = cloud_sign.map(|v| v.to_string());
        let query = build_query(&[
            ("limit", limit.as_deref()),
            ("offset", offset.as_deref()),
            ("game", game.filter(|v| !v.is_empty())),
            ("status", status.filter(|v| !v.is_empty())),
            ("cloudSign", cloud_sign.as_deref()),
            ("search", search.filter(|v| !v.trim().is_empty())),
        ]);
        let path = if query.is_empty() {
            "/api/v1/roles".to_string()
        } else {
            format!("/api/v1/roles?{query}")
        };
        self.authed_json(Method::GET, &path, None).await
    }

    pub async fn update_role(&self, role_key: &str, cloud_sign: bool) -> Result<Value, AppError> {
        let key = role_key.trim();
        if key.is_empty() {
            return Err(AppError::ValidationError {
                message: "缺少角色标识".to_string(),
            });
        }
        let encoded = urlencoding::encode(key);
        let path = format!("/api/v1/roles/{encoded}");
        self.authed_json(
            Method::PATCH,
            &path,
            Some(json!({ "cloudSign": cloud_sign })),
        )
        .await
    }

    async fn fetch_cloud_profile(&self) -> Result<CloudProfileResponse, AppError> {
        let response = self
            .authed_json(Method::GET, "/api/v1/data/profile", None)
            .await?;
        serde_json::from_value(response).map_err(|_| AppError::ApiError {
            code: 500,
            message: "云端数据格式无法解析".to_string(),
        })
    }

    fn local_sync_accounts(&self) -> Result<Vec<SyncAccount>, AppError> {
        let values = self.collect_local_accounts()?;
        serde_json::from_value(Value::Array(values)).map_err(|error| AppError::ConfigError {
            message: format!("本地账号数据无法解析: {error}"),
        })
    }

    /// 对比本地账号数据与云端账号数据的差异（只返回非敏感摘要）。
    pub async fn sync_status(&self) -> Result<Value, AppError> {
        let cloud = self.fetch_cloud_profile().await?;
        let local = self.local_sync_accounts()?;
        Ok(build_sync_status(&local, &cloud))
    }

    /// 用云端数据覆盖本地账号与角色凭据，保留本地非凭据缓存字段。
    pub async fn sync_overwrite_local(&self) -> Result<Value, AppError> {
        let cloud = self.fetch_cloud_profile().await?;
        if !cloud.uploaded || cloud.accounts.is_empty() {
            return Err(AppError::ValidationError {
                message: "云端没有可同步的数据".to_string(),
            });
        }

        let mut config = self.lock_config()?;
        let existing_all = config.get_all();
        let cloud_ids: std::collections::HashSet<&str> = cloud
            .accounts
            .iter()
            .map(|account| account.user_id.as_str())
            .collect();

        let mut removed_accounts = 0usize;
        let mut removed_keys: Vec<String> = existing_all
            .keys()
            .filter(|key| {
                key.strip_prefix(ACCOUNT_TOKEN_PREFIX)
                    .is_some_and(|user_id| !cloud_ids.contains(user_id.trim()))
            })
            .cloned()
            .collect();
        removed_keys.sort();
        for key in removed_keys {
            if config.remove(&key) {
                removed_accounts += 1;
            }
        }

        let mut restored_roles = 0usize;
        for account in &cloud.accounts {
            let user_id = account.user_id.trim();
            if user_id.is_empty() {
                continue;
            }
            let key = format!("{ACCOUNT_TOKEN_PREFIX}{user_id}");
            let existing = config
                .get::<Value>(&key)
                .filter(Value::is_object)
                .unwrap_or_else(|| json!({}));
            let mut object = existing.as_object().cloned().unwrap_or_default();
            object.insert("cred".to_string(), json!(account.cred));
            object.insert("token".to_string(), json!(account.token));
            object.insert("hytoken".to_string(), json!(account.hytoken));
            object.insert("skland_account_bound".to_string(), json!(true));

            let existing_roles = object
                .get("roles")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            let mut roles = Vec::with_capacity(account.roles.len());
            for role in &account.roles {
                if role.role_id.trim().is_empty() {
                    continue;
                }
                let game = normalize_sync_game(&role.game);
                let matched = existing_roles.iter().find(|existing_role| {
                    let role_id = existing_role.get("roleId").and_then(Value::as_str).unwrap_or("");
                    let existing_game = existing_role
                        .get("app")
                        .and_then(Value::as_str)
                        .or_else(|| existing_role.get("game").and_then(Value::as_str))
                        .unwrap_or("");
                    role_id == role.role_id && normalize_sync_game(existing_game) == game
                });
                let mut role_object = matched
                    .and_then(Value::as_object)
                    .cloned()
                    .unwrap_or_default();
                role_object
                    .entry("userId".to_string())
                    .or_insert_with(|| json!(user_id));
                role_object.insert("roleId".to_string(), json!(role.role_id));
                role_object.insert("serverId".to_string(), json!(role.server_id));
                role_object.insert("app".to_string(), json!(game));
                role_object.insert("nickname".to_string(), json!(role.nickname));
                role_object.insert("level".to_string(), json!(role.level));
                role_object.insert("bindingUid".to_string(), json!(role.binding_uid));
                role_object.insert("cloudSign".to_string(), json!(role.cloud_sign));
                role_object.remove("game");
                roles.push(Value::Object(role_object));
                restored_roles += 1;
            }
            object.insert("roles".to_string(), json!(roles));
            config.set(key, Value::Object(object))?;
        }

        // 重建 account_list，并修正已失效的选中角色。
        let updated_all = config.get_all();
        let mut account_list: Vec<String> = Vec::new();
        for (key, value) in &updated_all {
            if !key.starts_with(ACCOUNT_TOKEN_PREFIX) {
                continue;
            }
            if let Some(roles) = value.get("roles").and_then(Value::as_array) {
                for role in roles {
                    if let Some(role_id) = role.get("roleId").and_then(Value::as_str) {
                        if !role_id.is_empty() && !account_list.iter().any(|id| id == role_id) {
                            account_list.push(role_id.to_string());
                        }
                    }
                }
            }
        }
        config.set("account_list".to_string(), json!(account_list))?;
        if let Some(selected) = config.get::<String>("selected_account_id") {
            if !selected.is_empty() && !account_list.contains(&selected) {
                let next = account_list.first().cloned().unwrap_or_default();
                config.set("selected_account_id".to_string(), json!(next))?;
            }
        }

        log_info!(
            "[cloud] local data overwritten from cloud: accounts={}, roles={}, removed={}",
            cloud.accounts.len(),
            restored_roles,
            removed_accounts
        );
        Ok(json!({
            "overwritten": "local",
            "accounts": cloud.accounts.len(),
            "roles": restored_roles,
            "removedAccounts": removed_accounts,
            "cloudRevision": cloud.revision,
            "uploadedAt": cloud.uploaded_at,
        }))
    }

    pub async fn list_checkins(
        &self,
        limit: Option<u32>,
        offset: Option<u32>,
        kind: Option<&str>,
        status: Option<&str>,
    ) -> Result<Value, AppError> {
        let limit = limit.map(|v| v.to_string());
        let offset = offset.map(|v| v.to_string());
        let query = build_query(&[
            ("limit", limit.as_deref()),
            ("offset", offset.as_deref()),
            ("kind", kind.filter(|v| !v.is_empty())),
            ("status", status.filter(|v| !v.is_empty())),
        ]);
        let path = if query.is_empty() {
            "/api/v1/checkins".to_string()
        } else {
            format!("/api/v1/checkins?{query}")
        };
        self.authed_json(Method::GET, &path, None).await
    }

    pub async fn get_checkin(&self, run_id: &str) -> Result<Value, AppError> {
        let run_id = run_id.trim();
        if run_id.is_empty() {
            return Err(AppError::ValidationError {
                message: "缺少签到记录 ID".to_string(),
            });
        }
        let path = format!("/api/v1/checkins/{}", urlencoding::encode(run_id));
        self.authed_json(Method::GET, &path, None).await
    }

    /* ------------------------------ 抽卡记录同步 ------------------------------ */

    fn local_gacha_role(&self, role_key: &str) -> Result<LocalRole, AppError> {
        let key = role_key.trim();
        if key.is_empty() {
            return Err(AppError::ValidationError {
                message: "缺少角色标识".to_string(),
            });
        }
        let all = self.lock_config()?.get_all();
        cloud_gacha::collect_local_roles(&all)
            .into_iter()
            .find(|role| role.role_key == key)
            .ok_or_else(|| AppError::ValidationError {
                message: format!("本地找不到角色 {key}，请先在 EndProtocol 中登录该角色"),
            })
    }

    fn require_gacha_role(&self, role_key: &str) -> Result<LocalRole, AppError> {
        let role = self.local_gacha_role(role_key)?;
        if !role.authorized {
            return Err(AppError::ValidationError {
                message: "该角色未开启抽卡记录授权，请先在账号管理中开启后再同步".to_string(),
            });
        }
        Ok(role)
    }

    fn gacha_role_path(role_key: &str) -> String {
        format!("/api/v1/gacha/roles/{}", urlencoding::encode(role_key))
    }

    fn parse_remote_dataset(response: &Value) -> Result<Option<RemoteGachaDataset>, AppError> {
        match response.get("dataset") {
            None | Some(Value::Null) => Ok(None),
            Some(value) => serde_json::from_value(value.clone())
                .map(Some)
                .map_err(|error| AppError::ApiError {
                    code: 500,
                    message: format!("云端抽卡数据格式无法解析: {error}"),
                }),
        }
    }

    fn persist_remote_dataset(
        role: &LocalRole,
        dataset: &RemoteGachaDataset,
    ) -> Result<LocalGachaData, AppError> {
        let local = dataset.to_local(&role.game);
        cloud_gacha::save_local(role, &local)?;
        Ok(local)
    }

    /// 列出本地角色与云端抽卡记录摘要（用于客户端同步面板）。
    pub async fn gacha_roles(&self) -> Result<Value, AppError> {
        let all = self.lock_config()?.get_all();
        let local_roles = cloud_gacha::collect_local_roles(&all);
        let cloud_list = self
            .authed_json(Method::GET, "/api/v1/gacha", None)
            .await?;
        let mut cloud_map: std::collections::BTreeMap<String, Value> =
            std::collections::BTreeMap::new();
        if let Some(rows) = cloud_list.get("data").and_then(Value::as_array) {
            for row in rows {
                if let Some(key) = row.get("roleKey").and_then(Value::as_str) {
                    cloud_map.insert(key.to_string(), row.clone());
                }
            }
        }

        let mut seen = std::collections::HashSet::new();
        let mut entries = Vec::new();
        for role in &local_roles {
            seen.insert(role.role_key.clone());
            let local_stats = cloud_gacha::load_local(role).ok();
            let cloud = cloud_map.get(&role.role_key);
            entries.push(json!({
                "roleKey": role.role_key,
                "roleId": role.role_id,
                "game": role.game,
                "nickname": role.nickname,
                "authorized": role.authorized,
                "localAvailable": true,
                "localRecordCount": local_stats.as_ref().map(|d| d.records.len()).unwrap_or(0),
                "localWeaponRecordCount": local_stats.as_ref().map(|d| d.weapon_records.len()).unwrap_or(0),
                "localLastSyncTime": local_stats.as_ref().and_then(|d| d.last_sync_time),
                "cloudRevision": cloud.and_then(|c| c.get("revision")).cloned().unwrap_or(json!(0)),
                "cloudRecordCount": cloud.and_then(|c| c.get("recordCount")).cloned().unwrap_or(json!(0)),
                "cloudWeaponRecordCount": cloud.and_then(|c| c.get("weaponRecordCount")).cloned().unwrap_or(json!(0)),
                "cloudLastSyncTime": cloud.and_then(|c| c.get("lastSyncTime")).cloned().unwrap_or(Value::Null),
                "cloudUpdatedAt": cloud.and_then(|c| c.get("updatedAt")).cloned().unwrap_or(Value::Null),
                "cloudUpdatedBy": cloud.and_then(|c| c.get("updatedBy")).cloned().unwrap_or(Value::Null),
            }));
        }
        // 云端存在但本地配置已不存在的角色也列出来（仅可查看，无法写入本地）。
        for (key, row) in &cloud_map {
            if seen.contains(key) {
                continue;
            }
            entries.push(json!({
                "roleKey": key,
                "roleId": row.get("roleId").cloned().unwrap_or(Value::Null),
                "game": row.get("game").cloned().unwrap_or(Value::Null),
                "nickname": row.get("nickname").cloned().unwrap_or(Value::Null),
                "authorized": false,
                "localAvailable": false,
                "localRecordCount": 0,
                "localWeaponRecordCount": 0,
                "localLastSyncTime": Value::Null,
                "cloudRevision": row.get("revision").cloned().unwrap_or(json!(0)),
                "cloudRecordCount": row.get("recordCount").cloned().unwrap_or(json!(0)),
                "cloudWeaponRecordCount": row.get("weaponRecordCount").cloned().unwrap_or(json!(0)),
                "cloudLastSyncTime": row.get("lastSyncTime").cloned().unwrap_or(Value::Null),
                "cloudUpdatedAt": row.get("updatedAt").cloned().unwrap_or(Value::Null),
                "cloudUpdatedBy": row.get("updatedBy").cloned().unwrap_or(Value::Null),
            }));
        }
        Ok(json!({ "roles": entries }))
    }

    /// 将本地抽卡记录上传到云端（追加上传，不删除云端已有记录）。
    pub async fn gacha_upload(&self, role_key: &str) -> Result<Value, AppError> {
        let role = self.require_gacha_role(role_key)?;
        let local = cloud_gacha::load_local(&role)?;
        if local.total_records() == 0 {
            return Err(AppError::ValidationError {
                message: "本地没有该角色的抽卡记录，请先在客户端同步抽卡记录".to_string(),
            });
        }
        let body = cloud_gacha::upload_payload(&local, "client", false);
        let response = self
            .authed_json(
                Method::PUT,
                &Self::gacha_role_path(&role.role_key),
                Some(body),
            )
            .await?;
        log_info!(
            "[cloud] gacha uploaded: role={}, records={}",
            role.role_key,
            local.total_records()
        );
        Ok(json!({
            "mode": "upload",
            "roleKey": role.role_key,
            "summary": response.get("summary").cloned().unwrap_or(Value::Null),
            "merge": response.get("merge").cloned().unwrap_or(Value::Null),
        }))
    }

    /// 直接下载云端抽卡记录并覆盖本地文件。
    pub async fn gacha_download(&self, role_key: &str) -> Result<Value, AppError> {
        let role = self.local_gacha_role(role_key)?;
        let response = self
            .authed_json(
                Method::GET,
                &Self::gacha_role_path(&role.role_key),
                None,
            )
            .await?;
        let Some(dataset) = Self::parse_remote_dataset(&response)? else {
            return Err(AppError::ValidationError {
                message: "云端还没有该角色的抽卡记录".to_string(),
            });
        };
        let saved = Self::persist_remote_dataset(&role, &dataset)?;
        log_info!(
            "[cloud] gacha downloaded: role={}, records={}",
            role.role_key,
            saved.total_records()
        );
        Ok(json!({
            "mode": "download",
            "roleKey": role.role_key,
            "summary": response.get("summary").cloned().unwrap_or(Value::Null),
            "recordCount": saved.records.len(),
            "weaponRecordCount": saved.weapon_records.len(),
            "lastSyncTime": saved.last_sync_time,
        }))
    }

    /// 双向对比同步：读取本地与远端各一次，判断哪一份更新并覆盖较旧的一方。
    ///
    /// - 本地更新（记录更多或 `lastSyncTime` 更大）：以「并集 + 本地值优先」覆盖云端，
    ///   冲突字段采用本地值（服务端 `merge.conflicts` 标记 `overwritten`）；
    /// - 云端更新且本地无独有记录：直接用云端覆盖本地；
    /// - 云端更新但本地有云端缺失的记录（异常分歧）：补传本地独有记录，云端已有值优先；
    /// - 两侧一致：仅同步卡池表 / `lastSyncTime` 等元数据；
    /// - 任何同 `seqId` 内容不同的记录都会在 `conflicts` 中返回，供调用方提示用户。
    ///
    /// `preference`（`"cloud"` / `"local"`，冲突弹窗裁决后由客户端传入）：
    /// - 某一边**明显更新**（newer 判定不为 equal、无同 seqId 内容冲突、且不是两侧
    ///   各有独有记录的分歧）时以新覆盖旧，**绕过**偏好；
    /// - 存在冲突/分歧且**未传偏好**时不做任何写入，返回 `mode: "conflict"`
    ///   交由用户裁决；传入偏好后由它决定权威侧：`cloud` 用云端整体覆盖本地，
    ///   `local` 以本地值优先合并上传。
    pub async fn gacha_sync(
        &self,
        role_key: &str,
        preference: Option<&str>,
    ) -> Result<Value, AppError> {
        let role = self.require_gacha_role(role_key)?;
        let local = cloud_gacha::load_local(&role)?;
        let path = Self::gacha_role_path(&role.role_key);
        let response = self.authed_json(Method::GET, &path, None).await?;

        // 云端还没有该角色的数据集：把本地作为初始版本上传。
        let Some(remote) = Self::parse_remote_dataset(&response)? else {
            if local.total_records() == 0 {
                return Err(AppError::ValidationError {
                    message: "本地与云端都没有该角色的抽卡记录，请先在客户端同步抽卡记录"
                        .to_string(),
                });
            }
            let body = cloud_gacha::upload_payload(&local, "client", false);
            let uploaded = self
                .authed_json(Method::PUT, &path, Some(body))
                .await?;
            if let Some(dataset) = Self::parse_remote_dataset(&uploaded)? {
                Self::persist_remote_dataset(&role, &dataset)?;
            }
            log_info!("[cloud] gacha sync: initial upload role={}", role.role_key);
            return Ok(json!({
                "mode": "upload",
                "roleKey": role.role_key,
                "newer": "local",
                "summary": uploaded.get("summary").cloned().unwrap_or(Value::Null),
                "merge": uploaded.get("merge").cloned().unwrap_or(Value::Null),
                "conflicts": [],
            }));
        };

        let outcome = cloud_gacha::compare_and_merge(&role.game, &local, &remote);
        let remote_local = remote.to_local(&role.game);
        let local_total = local.total_records();
        let remote_total = remote_local.total_records();
        let local_only = outcome.local_only_records + outcome.local_only_weapon_records;
        let remote_only = outcome.remote_only_records + outcome.remote_only_weapon_records;

        let newer = if local_total > remote_total {
            "local"
        } else if remote_total > local_total {
            "remote"
        } else if local.last_sync_time > remote_local.last_sync_time {
            "local"
        } else if remote_local.last_sync_time > local.last_sync_time {
            "remote"
        } else {
            "equal"
        };

        // 偏好只在「不是明显新旧」时接管：同 seqId 内容冲突，或两侧各自持有独有记录。
        let ambiguous = !outcome.conflicts.is_empty() || (local_only > 0 && remote_only > 0);
        let preference = preference.filter(|p| matches!(*p, "cloud" | "local"));
        let forced = ambiguous && preference.is_some();
        let authority: &str = match preference {
            Some("cloud") if ambiguous => "remote",
            Some("local") if ambiguous => "local",
            _ => newer,
        };

        // 双方分歧/冲突且没有方向偏好（自动同步与手动同步的默认场景）：
        // 不向任何一侧写入，返回 conflict 由调用方弹窗让用户裁决。
        if ambiguous && preference.is_none() {
            log_info!(
                "[cloud] gacha sync: conflict role={}, localOnly={}, remoteOnly={}, conflicts={}",
                role.role_key,
                local_only,
                remote_only,
                outcome.conflicts.len()
            );
            return Ok(json!({
                "mode": "conflict",
                "roleKey": role.role_key,
                "newer": newer,
                "summary": response.get("summary").cloned().unwrap_or(Value::Null),
                "merge": Value::Null,
                "localOnlyRecords": local_only,
                "remoteOnlyRecords": remote_only,
                "conflicts": conflicts_json(&outcome.conflicts, "pending"),
            }));
        }

        // 1) 以本地为权威：用「并集 + 本地值优先」覆盖云端，并写回本地（含云端独有卡池/记录）。
        if authority == "local" {
            let mut body = cloud_gacha::upload_payload(&outcome.merged, "client", true);
            body["conflictPolicy"] = json!("incoming");
            let uploaded = self
                .authed_json(Method::PUT, &path, Some(body))
                .await?;
            if let Some(dataset) = Self::parse_remote_dataset(&uploaded)? {
                Self::persist_remote_dataset(&role, &dataset)?;
            } else {
                cloud_gacha::save_local(&role, &outcome.merged)?;
            }
            log_info!(
                "[cloud] gacha sync: local -> cloud role={}, records={}, conflicts={}, forced={}",
                role.role_key,
                local_total,
                outcome.conflicts.len(),
                forced
            );
            return Ok(json!({
                "mode": "upload",
                "roleKey": role.role_key,
                "newer": newer,
                "authority": authority,
                "summary": uploaded.get("summary").cloned().unwrap_or(Value::Null),
                "merge": uploaded.get("merge").cloned().unwrap_or(Value::Null),
                "conflicts": conflicts_json(&outcome.conflicts, "incoming"),
            }));
        }

        // 2) 以云端为权威
        if authority == "remote" {
            if local_only == 0 || forced {
                // 本地是云端的子集（或偏好强制以云端为准）：直接用云端覆盖本地。
                let saved = Self::persist_remote_dataset(&role, &remote)?;
                log_info!(
                    "[cloud] gacha sync: cloud -> local role={}, records={}, forced={}",
                    role.role_key,
                    saved.total_records(),
                    forced
                );
                return Ok(json!({
                    "mode": "download",
                    "roleKey": role.role_key,
                    "newer": newer,
                    "authority": authority,
                    "summary": response.get("summary").cloned().unwrap_or(Value::Null),
                    "recordCount": saved.records.len(),
                    "weaponRecordCount": saved.weapon_records.len(),
                    "lastSyncTime": saved.last_sync_time,
                    "merge": Value::Null,
                    "conflicts": conflicts_json(&outcome.conflicts, "remote"),
                }));
            }
            // 云端更新但本地仍有云端缺失的记录（异常分歧）：补传本地独有记录，云端已有值优先。
            let body = cloud_gacha::upload_payload(&local, "client", false);
            let uploaded = self
                .authed_json(Method::PUT, &path, Some(body))
                .await?;
            if let Some(dataset) = Self::parse_remote_dataset(&uploaded)? {
                Self::persist_remote_dataset(&role, &dataset)?;
            }
            log_info!(
                "[cloud] gacha sync: merge anomaly role={}, localOnly={}",
                role.role_key,
                local_only
            );
            return Ok(json!({
                "mode": "merged",
                "roleKey": role.role_key,
                "newer": newer,
                "authority": authority,
                "summary": uploaded.get("summary").cloned().unwrap_or(Value::Null),
                "merge": uploaded.get("merge").cloned().unwrap_or(Value::Null),
                "conflicts": conflicts_json(&outcome.conflicts, "existing"),
            }));
        }

        // 3) 记录一致（数量与同步时间相同）：只同步元数据（卡池表 / lastSyncTime）。
        let local_stale = local.pools != outcome.merged.pools
            || local.weapon_pools != outcome.merged.weapon_pools
            || local.last_sync_time != outcome.merged.last_sync_time;
        let upload_needed = outcome.metadata_merged
            || outcome.merged.last_sync_time != remote_local.last_sync_time
            || local_only > 0
            || remote_only > 0;

        if upload_needed {
            let mut body = cloud_gacha::upload_payload(&outcome.merged, "client", false);
            body["conflictPolicy"] = json!("incoming");
            let uploaded = self
                .authed_json(Method::PUT, &path, Some(body))
                .await?;
            if let Some(dataset) = Self::parse_remote_dataset(&uploaded)? {
                Self::persist_remote_dataset(&role, &dataset)?;
            } else if local_stale {
                cloud_gacha::save_local(&role, &outcome.merged)?;
            }
            return Ok(json!({
                "mode": "merged",
                "roleKey": role.role_key,
                "newer": newer,
                "authority": authority,
                "summary": uploaded.get("summary").cloned().unwrap_or(Value::Null),
                "merge": uploaded.get("merge").cloned().unwrap_or(Value::Null),
                "conflicts": conflicts_json(&outcome.conflicts, "incoming"),
            }));
        }
        if local_stale {
            cloud_gacha::save_local(&role, &outcome.merged)?;
        }
        Ok(json!({
            "mode": "upToDate",
            "roleKey": role.role_key,
            "newer": newer,
            "authority": authority,
            "summary": response.get("summary").cloned().unwrap_or(Value::Null),
            "merge": Value::Null,
            "conflicts": [],
        }))
    }

    async fn authed_json(
        &self,
        method: Method,
        path: &str,
        body: Option<Value>,
    ) -> Result<Value, AppError> {
        let session = self.require_session()?;
        match self
            .send_json(
                method,
                &session.base_url,
                path,
                Some(&session.token),
                body,
            )
            .await
        {
            Err(AppError::ApiError { code: 401, message }) => {
                self.clear_session();
                Err(AppError::ApiError { code: 401, message })
            }
            other => other,
        }
    }

    async fn send_json(
        &self,
        method: Method,
        base_url: &str,
        path: &str,
        token: Option<&str>,
        body: Option<Value>,
    ) -> Result<Value, AppError> {
        let url = format!("{}{}", base_url.trim_end_matches('/'), path);
        let client = http_client::create_client();
        let mut request = client
            .request(method.clone(), &url)
            .timeout(Duration::from_secs(30))
            .header("Accept", "application/json")
            .header(CLIENT_HEADER_NAME, CLIENT_HEADER_VALUE)
            .header(
                "User-Agent",
                concat!("EndProtocol/", env!("CARGO_PKG_VERSION")),
            );
        if let Some(token) = token {
            request = request.bearer_auth(token);
        }
        if let Some(body) = body {
            request = request.json(&body);
        }

        let response = request
            .send()
            .await
            .map_err(|error| AppError::network("CloudService", &error))?;
        let status = response.status();
        let text = response
            .text()
            .await
            .map_err(|error| AppError::network("CloudService", &error))?;

        if status.is_success() {
            if text.trim().is_empty() {
                return Ok(json!({}));
            }
            return serde_json::from_str(&text).map_err(|_| AppError::ApiError {
                code: status.as_u16() as i32,
                message: "云端返回了无法解析的响应".to_string(),
            });
        }
        Err(parse_api_error(status.as_u16() as i32, &text))
    }
}

/// 自动上传时把云端档案里的动态字段回填到本地上载负载：
/// 凭据（cred/token/hytoken，服务端签到链路会自行刷新并写回）与既有角色的
/// cloudSign（服务端 PATCH 才是权威），避免自动上传把云端较新的值覆盖回去。
fn preserve_cloud_fields(accounts: &mut [Value], cloud_accounts: &[Value]) {
    for account in accounts.iter_mut() {
        let Some(object) = account.as_object_mut() else {
            continue;
        };
        let user_id = object
            .get("userId")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string();
        let Some(cloud) = cloud_accounts.iter().find(|item| {
            item.get("userId")
                .and_then(Value::as_str)
                .unwrap_or_default()
                == user_id
        }) else {
            continue;
        };
        for field in ["cred", "token", "hytoken"] {
            if let Some(value) = cloud
                .get(field)
                .and_then(Value::as_str)
                .filter(|value| !value.is_empty())
            {
                object.insert(field.to_string(), Value::String(value.to_string()));
            }
        }
        let cloud_signs: Vec<((String, String), bool)> = cloud
            .get("roles")
            .and_then(Value::as_array)
            .map(|roles| {
                roles
                    .iter()
                    .filter_map(|role| {
                        let role_id = role.get("roleId").and_then(Value::as_str)?;
                        let game = role.get("game").and_then(Value::as_str)?;
                        let sign = role.get("cloudSign").and_then(Value::as_bool)?;
                        Some(((game.to_string(), role_id.to_string()), sign))
                    })
                    .collect()
            })
            .unwrap_or_default();
        if let Some(roles) = object.get_mut("roles").and_then(Value::as_array_mut) {
            for role in roles.iter_mut() {
                let Some(role_object) = role.as_object_mut() else {
                    continue;
                };
                let key = (
                    role_object
                        .get("game")
                        .and_then(Value::as_str)
                        .unwrap_or_default()
                        .to_string(),
                    role_object
                        .get("roleId")
                        .and_then(Value::as_str)
                        .unwrap_or_default()
                        .to_string(),
                );
                if let Some((_, sign)) = cloud_signs.iter().find(|(existing, _)| *existing == key) {
                    role_object.insert("cloudSign".to_string(), json!(sign));
                }
            }
        }
    }
}

/// 忽略凭据字段后比较本地负载与云端档案：账号/角色的结构与静态字段全部一致
/// 才视为同步（可跳过上传）。账号与角色顺序不敏感。
fn profile_structurally_equal(local: &[Value], cloud: &[Value]) -> bool {
    fn normalize(accounts: &[Value]) -> Vec<Value> {
        let mut items: Vec<Value> = accounts
            .iter()
            .map(|account| {
                let mut roles: Vec<Value> = account
                    .get("roles")
                    .and_then(Value::as_array)
                    .map(|roles| {
                        roles
                            .iter()
                            .map(|role| {
                                json!({
                                    "roleId": role.get("roleId").and_then(Value::as_str).unwrap_or_default(),
                                    "game": role.get("game").and_then(Value::as_str).unwrap_or_default(),
                                    "serverId": role.get("serverId").and_then(Value::as_str).unwrap_or_default(),
                                    "bindingUid": role.get("bindingUid").and_then(Value::as_str).unwrap_or_default(),
                                    "nickname": role.get("nickname").and_then(Value::as_str).unwrap_or_default(),
                                    "level": role.get("level").and_then(Value::as_u64).unwrap_or(0),
                                    "cloudSign": role.get("cloudSign").and_then(Value::as_bool).unwrap_or(true),
                                    "u8Authorized": role.get("u8Authorized").and_then(Value::as_bool).unwrap_or(false),
                                })
                            })
                            .collect()
                    })
                    .unwrap_or_default();
                roles.sort_by(|left, right| {
                    (
                        left.get("game").and_then(Value::as_str).unwrap_or_default(),
                        left.get("roleId").and_then(Value::as_str).unwrap_or_default(),
                    )
                        .cmp(&(
                            right.get("game").and_then(Value::as_str).unwrap_or_default(),
                            right.get("roleId").and_then(Value::as_str).unwrap_or_default(),
                        ))
                });
                json!({
                    "userId": account.get("userId").and_then(Value::as_str).unwrap_or_default(),
                    "nickname": account.get("nickname").and_then(Value::as_str).unwrap_or_default(),
                    "avatar": account.get("avatar").and_then(Value::as_str).unwrap_or_default(),
                    "roles": roles,
                })
            })
            .collect();
        items.sort_by_key(|account| {
            account
                .get("userId")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_string()
        });
        items
    }
    normalize(local) == normalize(cloud)
}

fn conflicts_json(conflicts: &[SyncConflict], resolution: &str) -> Value {
    Value::Array(
        conflicts
            .iter()
            .map(|conflict| {
                json!({
                    "kind": conflict.kind,
                    "seqId": conflict.seq_id,
                    "fields": conflict.fields,
                    "resolution": resolution,
                })
            })
            .collect(),
    )
}

fn normalize_sync_game(game: &str) -> &'static str {
    if game.eq_ignore_ascii_case("arknights") {
        "arknights"
    } else {
        "endfield"
    }
}

fn role_key(role: &SyncRole) -> String {
    format!("{}:{}", normalize_sync_game(&role.game), role.role_id.trim())
}

fn role_changed(local: &SyncRole, cloud: &SyncRole) -> bool {
    local.server_id != cloud.server_id
        || local.nickname != cloud.nickname
        || local.level != cloud.level
        || local.binding_uid != cloud.binding_uid
        || local.cloud_sign != cloud.cloud_sign
}

fn build_sync_status(local: &[SyncAccount], cloud: &CloudProfileResponse) -> Value {
    use std::collections::BTreeMap;

    let local_map: BTreeMap<&str, &SyncAccount> = local
        .iter()
        .map(|account| (account.user_id.as_str(), account))
        .collect();
    let cloud_map: BTreeMap<&str, &SyncAccount> = cloud
        .accounts
        .iter()
        .map(|account| (account.user_id.as_str(), account))
        .collect();
    let mut ids: Vec<&str> = local_map
        .keys()
        .chain(cloud_map.keys())
        .copied()
        .collect();
    ids.sort_unstable();
    ids.dedup();

    let mut diffs = Vec::new();
    let mut local_roles = 0u64;
    let mut cloud_roles = 0u64;
    for account in local {
        local_roles += account.roles.len() as u64;
    }
    for account in &cloud.accounts {
        cloud_roles += account.roles.len() as u64;
    }

    for id in ids {
        match (local_map.get(id), cloud_map.get(id)) {
            (Some(local_account), None) => {
                diffs.push(AccountSyncDiff {
                    user_id: local_account.user_id.clone(),
                    nickname: local_account.nickname.clone(),
                    state: "localOnly",
                    credential_changed: false,
                    nickname_changed: false,
                    local_role_count: local_account.roles.len() as u64,
                    cloud_role_count: 0,
                    roles_added: local_account.roles.len() as u64,
                    roles_removed: 0,
                    roles_changed: 0,
                });
            }
            (None, Some(cloud_account)) => {
                diffs.push(AccountSyncDiff {
                    user_id: cloud_account.user_id.clone(),
                    nickname: cloud_account.nickname.clone(),
                    state: "cloudOnly",
                    credential_changed: false,
                    nickname_changed: false,
                    local_role_count: 0,
                    cloud_role_count: cloud_account.roles.len() as u64,
                    roles_added: 0,
                    roles_removed: cloud_account.roles.len() as u64,
                    roles_changed: 0,
                });
            }
            (Some(local_account), Some(cloud_account)) => {
                let credential_changed = local_account.cred != cloud_account.cred
                    || local_account.token != cloud_account.token
                    || local_account.hytoken != cloud_account.hytoken;
                let nickname_changed =
                    local_account.nickname.trim() != cloud_account.nickname.trim();
                let local_role_map: BTreeMap<String, &SyncRole> = local_account
                    .roles
                    .iter()
                    .map(|role| (role_key(role), role))
                    .collect();
                let cloud_role_map: BTreeMap<String, &SyncRole> = cloud_account
                    .roles
                    .iter()
                    .map(|role| (role_key(role), role))
                    .collect();
                let roles_added = local_role_map
                    .keys()
                    .filter(|key| !cloud_role_map.contains_key(*key))
                    .count() as u64;
                let roles_removed = cloud_role_map
                    .keys()
                    .filter(|key| !local_role_map.contains_key(*key))
                    .count() as u64;
                let roles_changed = local_role_map
                    .iter()
                    .filter_map(|(key, local_role)| {
                        cloud_role_map
                            .get(key)
                            .filter(|cloud_role| role_changed(local_role, cloud_role))
                    })
                    .count() as u64;
                let changed = credential_changed
                    || nickname_changed
                    || roles_added > 0
                    || roles_removed > 0
                    || roles_changed > 0;
                diffs.push(AccountSyncDiff {
                    user_id: local_account.user_id.clone(),
                    nickname: if !local_account.nickname.trim().is_empty() {
                        local_account.nickname.clone()
                    } else {
                        cloud_account.nickname.clone()
                    },
                    state: if changed { "changed" } else { "same" },
                    credential_changed,
                    nickname_changed,
                    local_role_count: local_account.roles.len() as u64,
                    cloud_role_count: cloud_account.roles.len() as u64,
                    roles_added,
                    roles_removed,
                    roles_changed,
                });
            }
            (None, None) => {}
        }
    }

    let has_differences = diffs.iter().any(|diff| diff.state != "same");
    let local_only_accounts = diffs
        .iter()
        .filter(|diff| diff.state == "localOnly")
        .count() as u64;
    let cloud_only_accounts = diffs
        .iter()
        .filter(|diff| diff.state == "cloudOnly")
        .count() as u64;
    let changed_accounts = diffs
        .iter()
        .filter(|diff| diff.state == "changed")
        .count() as u64;

    json!({
        "cloudUploaded": cloud.uploaded,
        "cloudRevision": cloud.revision,
        "cloudUploadedAt": cloud.uploaded_at,
        "localAccountCount": local.len(),
        "localRoleCount": local_roles,
        "cloudAccountCount": cloud.accounts.len(),
        "cloudRoleCount": cloud_roles,
        "hasDifferences": has_differences,
        "localOnlyAccounts": local_only_accounts,
        "cloudOnlyAccounts": cloud_only_accounts,
        "changedAccounts": changed_accounts,
        "accounts": diffs,
    })
}

fn json_string(value: Option<&Value>) -> String {
    value
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("")
        .to_string()
}

fn normalize_base_url(input: &str) -> Result<String, AppError> {
    let trimmed = input.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        return Err(AppError::ValidationError {
            message: "云服务地址不能为空".to_string(),
        });
    }
    let parsed = url::Url::parse(trimmed).map_err(|_| AppError::ValidationError {
        message: "云服务地址格式不正确，应类似 https://cloud.example.com".to_string(),
    })?;
    if parsed.scheme() != "http" && parsed.scheme() != "https" {
        return Err(AppError::ValidationError {
            message: "云服务地址仅支持 http 或 https".to_string(),
        });
    }
    if parsed.host_str().is_none() {
        return Err(AppError::ValidationError {
            message: "云服务地址缺少主机名".to_string(),
        });
    }
    if parsed.query().is_some() || parsed.fragment().is_some() {
        return Err(AppError::ValidationError {
            message: "云服务地址不能包含查询参数或锚点".to_string(),
        });
    }
    Ok(trimmed.to_string())
}

fn build_query(params: &[(&str, Option<&str>)]) -> String {
    let mut serializer = url::form_urlencoded::Serializer::new(String::new());
    for (key, value) in params {
        if let Some(value) = value {
            serializer.append_pair(key, value);
        }
    }
    serializer.finish()
}

fn parse_api_error(status: i32, text: &str) -> AppError {
    if let Ok(value) = serde_json::from_str::<Value>(text) {
        let message = value
            .get("error")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|message| !message.is_empty())
            .unwrap_or("云端请求失败");
        let mut full = message.to_string();
        if let Some(details) = value.get("details").and_then(Value::as_array) {
            let joined: Vec<String> = details
                .iter()
                .filter_map(|detail| detail.get("message").and_then(Value::as_str))
                .map(str::trim)
                .filter(|detail| !detail.is_empty())
                .map(str::to_string)
                .collect();
            if !joined.is_empty() {
                full = format!("{full}：{}", joined.join("；"));
            }
        }
        return AppError::ApiError {
            code: status,
            message: full,
        };
    }
    let trimmed = text.trim();
    let message = if trimmed.is_empty() {
        format!("云端请求失败（HTTP {status}）")
    } else {
        let clipped: String = trimmed.chars().take(300).collect();
        clipped
    };
    AppError::ApiError {
        code: status,
        message,
    }
}

/// 把云端调用错误转换为适合展示给用户的一行文案。
pub fn error_message(error: &AppError) -> String {
    match error {
        AppError::ApiError { message, .. } => message.clone(),
        other => other.to_string(),
    }
}
