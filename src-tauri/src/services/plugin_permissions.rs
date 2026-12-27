//! 插件权限模型与强制校验（默认拒绝）。
//!
//! 清单 `plugin.json` 通过 `permissions` 字段声明所需能力，但**声明不等于授权**：
//! - `declared`：插件自身声明的能力上限；
//! - `granted`：用户在授权弹窗中逐项勾选并确认的能力；
//! - `effective` = `declared ∩ granted`，是后端唯一采信的权限集合。
//!
//! 任何权限变更（例如插件更新后声明了新域名 / 新命令）都会改变声明指纹，
//! 使旧授权失效并要求用户重新确认。所有敏感操作（HTTP 代理、配置、账户、
//! IPC 命令、原生 DLL 子进程）都必须在 Rust 侧经过本模块的校验。

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use url::Url;

use crate::services::config_service::ConfigService;

/// 用户授权持久化键（`app_config.json` 中的顶层键）。
const GRANTS_CONFIG_KEY: &str = "plugin_grants";

/// 允许插件通过 `plugin_invoke` 调用的宿主命令白名单（默认拒绝其它所有命令）。
///
/// 扩展时必须在此登记并在 `dispatch_allowed_command` 中实现对应的最小权限处理，
/// 禁止直接转发到 `generate_handler!`——否则插件可绕过权限调用任意 Tauri 命令。
pub const ALLOWED_PLUGIN_COMMANDS: &[&str] = &[
    "get_config",
    "get_accounts",
    "get_selected_account",
];

/// 插件声明 / 授权的能力集合。
///
/// 所有字段默认关闭；`network` 为允许访问的 URL 模式列表（空 = 禁止联网）。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginPermissions {
    /// URL 白名单，如 `["https://api.example.com/v1/*", "https://*.cdn.example.com"]`。
    /// 仅允许 http/https；模式省略路径时匹配该主机的所有路径。
    #[serde(default)]
    pub network: Vec<String>,
    /// 读写插件自己的配置命名空间 `plugin_config.<id>.*`。
    #[serde(default)]
    pub config: bool,
    /// 读取账户摘要（不含 cred / token / 手机号等机密字段）。
    #[serde(default)]
    pub accounts: bool,
    /// 向通知中心写入消息。
    #[serde(default)]
    pub messages: bool,
    /// 在应用内嵌浏览器打开链接。
    #[serde(default)]
    pub browser: bool,
    /// 允许调用的宿主命令（必须同时位于 `ALLOWED_PLUGIN_COMMANDS`）。
    #[serde(default)]
    pub invoke: Vec<String>,
    /// 允许加载经编译的 Rust 原生插件（cdylib / DLL），在独立子进程中运行。
    #[serde(default)]
    pub native: bool,
}

impl PluginPermissions {
    /// 是否声明 / 授予了任意能力。
    pub fn has_any(&self) -> bool {
        !self.network.is_empty()
            || self.config
            || self.accounts
            || self.messages
            || self.browser
            || !self.invoke.is_empty()
            || self.native
    }

    /// 计算 `self ∩ other`（用于 `declared ∩ granted`）。
    pub fn intersect(&self, other: &Self) -> Self {
        Self {
            network: self
                .network
                .iter()
                .filter(|pattern| other.network.contains(pattern))
                .cloned()
                .collect(),
            config: self.config && other.config,
            accounts: self.accounts && other.accounts,
            messages: self.messages && other.messages,
            browser: self.browser && other.browser,
            invoke: self
                .invoke
                .iter()
                .filter(|cmd| other.invoke.contains(cmd))
                .cloned()
                .collect(),
            native: self.native && other.native,
        }
    }

    /// 用户授予的权限不能超出插件声明，且命令必须在宿主白名单内。
    pub fn sanitize_grant(&self, requested: &Self) -> Result<Self, String> {
        for pattern in &requested.network {
            if !self.network.contains(pattern) {
                return Err(format!("Network pattern '{pattern}' was not declared by the plugin"));
            }
        }
        for cmd in &requested.invoke {
            if !self.invoke.contains(cmd) {
                return Err(format!("Command '{cmd}' was not declared by the plugin"));
            }
            if !ALLOWED_PLUGIN_COMMANDS.contains(&cmd.as_str()) {
                return Err(format!("Command '{cmd}' is not in the host allowlist"));
            }
        }
        if requested.config && !self.config {
            return Err("Permission 'config' was not declared by the plugin".to_string());
        }
        if requested.accounts && !self.accounts {
            return Err("Permission 'accounts' was not declared by the plugin".to_string());
        }
        if requested.messages && !self.messages {
            return Err("Permission 'messages' was not declared by the plugin".to_string());
        }
        if requested.browser && !self.browser {
            return Err("Permission 'browser' was not declared by the plugin".to_string());
        }
        if requested.native && !self.native {
            return Err("Permission 'native' was not declared by the plugin".to_string());
        }
        Ok(requested.intersect(self))
    }

    /// 规范化声明：去重、裁剪空白、过滤不合法的 URL 模式与白名单外命令。
    pub fn normalize_declared(&self) -> Self {
        let mut network: Vec<String> = self
            .network
            .iter()
            .map(|s| s.trim().to_string())
            .filter(|s| is_valid_url_pattern(s))
            .collect();
        network.sort();
        network.dedup();
        let mut invoke: Vec<String> = self
            .invoke
            .iter()
            .map(|s| s.trim().to_string())
            .filter(|s| ALLOWED_PLUGIN_COMMANDS.contains(&s.as_str()))
            .collect();
        invoke.sort();
        invoke.dedup();
        Self {
            network,
            config: self.config,
            accounts: self.accounts,
            messages: self.messages,
            browser: self.browser,
            invoke,
            native: self.native,
        }
    }

    /// 校验某个 HTTP 请求 URL 是否被网络白名单允许。
    pub fn allows_url(&self, url: &str) -> bool {
        let Ok(parsed) = url::Url::parse(url) else {
            return false;
        };
        if !matches!(parsed.scheme(), "http" | "https") {
            return false;
        }
        // 不允许 URL 中内嵌凭据，避免凭空外带 host 凭据。
        if !parsed.username().is_empty() || parsed.password().is_some() {
            return false;
        }
        self.network.iter().any(|pattern| matches_url_pattern(pattern, &parsed))
    }

    /// 校验命令是否可调用。
    pub fn allows_command(&self, command: &str) -> bool {
        ALLOWED_PLUGIN_COMMANDS.contains(&command) && self.invoke.iter().any(|c| c == command)
    }
}

/// 授权记录：绑定插件声明的权限指纹，声明变动后自动失效。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PluginGrant {
    pub declared_fingerprint: String,
    pub granted: PluginPermissions,
}

/// 返回给前端的权限状态。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginPermissionStatus {
    pub plugin_id: String,
    pub declared: PluginPermissions,
    pub granted: PluginPermissions,
    pub effective: PluginPermissions,
    /// 用户是否已对当前版本的声明完成授权。
    pub approved: bool,
    /// 是否需要用户重新审批（声明有新增或变更）。
    pub needs_approval: bool,
    pub declared_fingerprint: String,
}

/// 声明指纹：规范化后计算 SHA-256，用于检测权限升级。
pub fn declaration_fingerprint(permissions: &PluginPermissions) -> String {
    let normalized = permissions.normalize_declared();
    let bytes = serde_json::to_vec(&normalized).unwrap_or_default();
    hex::encode(Sha256::digest(bytes))
}

fn is_valid_url_pattern(pattern: &str) -> bool {
    if pattern.is_empty() || pattern.len() > 512 {
        return false;
    }
    // 把通配符 host 替换成合法主机名再做一次 URL 解析校验。
    let normalized_host = pattern.replace("*.", "wildcard.");
    let Ok(parsed) = url::Url::parse(&normalized_host) else {
        return false;
    };
    matches!(parsed.scheme(), "http" | "https")
        && parsed.username().is_empty()
        && parsed.password().is_none()
}

fn glob_match(pattern: &str, text: &str) -> bool {
    let p: Vec<char> = pattern.chars().collect();
    let t: Vec<char> = text.chars().collect();
    let mut dp = vec![false; t.len() + 1];
    dp[0] = true;
    for pc in p {
        let mut next = vec![false; t.len() + 1];
        if pc == '*' {
            next[0] = dp[0];
            for i in 1..=t.len() {
                next[i] = dp[i] || next[i - 1];
            }
        } else {
            for i in 1..=t.len() {
                if t[i - 1] == pc {
                    next[i] = dp[i - 1];
                }
            }
        }
        dp = next;
    }
    dp[t.len()]
}

fn matches_url_pattern(pattern: &str, url: &Url) -> bool {
    // 允许 `https://api.example.com` 简写（省略路径 = 允许该主机的全部路径）。
    let probe = pattern.replace("*.", "wildcard.");
    let Ok(rule) = url::Url::parse(&probe) else {
        return false;
    };
    if rule.scheme() != url.scheme() {
        return false;
    }
    let rule_port = rule.port_or_known_default();
    let url_port = url.port_or_known_default();
    if rule_port != url_port {
        return false;
    }
    let rule_host = rule.host_str().unwrap_or("").to_ascii_lowercase();
    let url_host = url.host_str().unwrap_or("").to_ascii_lowercase();
    let host_ok = if let Some(suffix) = rule_host.strip_prefix("wildcard.") {
        url_host == suffix || url_host.ends_with(&format!(".{suffix}"))
    } else if rule_host.contains('*') {
        glob_match(&rule_host, &url_host)
    } else {
        rule_host == url_host
    };
    if !host_ok {
        return false;
    }
    // 模式路径为 "/" 且模式文本没有以 "/" 结尾的额外路径 → 匹配所有路径。
    let has_explicit_path = pattern
        .split_once("://")
        .and_then(|(_, rest)| rest.find('/'))
        .is_some();
    if !has_explicit_path {
        return true;
    }
    glob_match(rule.path(), url.path())
}

/// 插件授权存储（内存缓存 + `app_config.json` 持久化）。
pub struct PermissionStore {
    config: Arc<Mutex<ConfigService>>,
    grants: Mutex<HashMap<String, PluginGrant>>,
}

impl PermissionStore {
    pub fn new(config: Arc<Mutex<ConfigService>>) -> Self {
        let grants = config
            .lock()
            .ok()
            .and_then(|guard| guard.get::<HashMap<String, PluginGrant>>(GRANTS_CONFIG_KEY))
            .unwrap_or_default();
        Self {
            config,
            grants: Mutex::new(grants),
        }
    }

    pub fn status(&self, plugin_id: &str, declared: &PluginPermissions) -> PluginPermissionStatus {
        let declared = declared.normalize_declared();
        let fingerprint = declaration_fingerprint(&declared);
        let grant = self
            .grants
            .lock()
            .ok()
            .and_then(|map| map.get(plugin_id).cloned());
        let approved = !declared.has_any()
            || grant
                .as_ref()
                .map(|g| g.declared_fingerprint == fingerprint)
                .unwrap_or(false);
        // 声明变化后旧授权整体失效，绝不保留「部分生效」的权限。
        let granted = if approved {
            grant.map(|g| g.granted).unwrap_or_default()
        } else {
            PluginPermissions::default()
        };
        let effective = declared.intersect(&granted);
        PluginPermissionStatus {
            plugin_id: plugin_id.to_string(),
            declared,
            granted,
            effective,
            approved,
            needs_approval: !approved,
            declared_fingerprint: fingerprint,
        }
    }

    /// 返回已授权的有效权限（未授权时全部关闭）。
    pub fn effective(&self, plugin_id: &str, declared: &PluginPermissions) -> PluginPermissions {
        self.status(plugin_id, declared).effective
    }

    /// 保存用户授权；`granted` 必须是 `declared` 的子集。
    pub fn grant(
        &self,
        plugin_id: &str,
        declared: &PluginPermissions,
        requested: PluginPermissions,
    ) -> Result<PluginPermissionStatus, String> {
        let declared = declared.normalize_declared();
        let granted = declared.sanitize_grant(&requested)?;
        let record = PluginGrant {
            declared_fingerprint: declaration_fingerprint(&declared),
            granted,
        };
        {
            let mut map = self
                .grants
                .lock()
                .map_err(|_| "Permission store lock poisoned".to_string())?;
            map.insert(plugin_id.to_string(), record);
        }
        self.persist()?;
        Ok(self.status(plugin_id, &declared))
    }

    /// 撤销某插件的全部授权。
    pub fn revoke(&self, plugin_id: &str) -> Result<(), String> {
        {
            let mut map = self
                .grants
                .lock()
                .map_err(|_| "Permission store lock poisoned".to_string())?;
            map.remove(plugin_id);
        }
        self.persist()
    }

    fn persist(&self) -> Result<(), String> {
        let snapshot = self
            .grants
            .lock()
            .map_err(|_| "Permission store lock poisoned".to_string())?
            .clone();
        let mut config = self
            .config
            .lock()
            .map_err(|_| "Config service lock poisoned".to_string())?;
        config
            .set(
                GRANTS_CONFIG_KEY.to_string(),
                serde_json::to_value(snapshot).map_err(|e| e.to_string())?,
            )
            .map_err(|e| e.to_string())
    }
}

/// 检查网络白名单（便捷函数）。
pub fn url_allowed(permissions: &PluginPermissions, url: &str) -> Result<(), String> {
    if permissions.allows_url(url) {
        Ok(())
    } else {
        Err(format!(
            "Network access to '{url}' is denied by plugin permissions (allowed: {:?})",
            permissions.network
        ))
    }
}

/// 检查 IPC 命令白名单（便捷函数）。
pub fn command_allowed(permissions: &PluginPermissions, command: &str) -> Result<(), String> {
    if permissions.allows_command(command) {
        Ok(())
    } else {
        Err(format!(
            "IPC command '{command}' is denied by plugin permissions"
        ))
    }
}

/// 插件配置键范围校验：只能访问 `plugin_config.<plugin_id>` 命名空间。
pub fn scoped_config_key(plugin_id: &str, key: &str) -> Result<String, String> {
    let prefix = format!("plugin_config.{plugin_id}");
    if key == prefix || key.starts_with(&format!("{prefix}.")) {
        Ok(key.to_string())
    } else {
        Err(format!(
            "Plugin '{plugin_id}' can only access its own config namespace '{prefix}.*'"
        ))
    }
}

/// 把用户输入的 JSON 参数解析为对象。
pub fn as_object(args: Option<Value>) -> Result<HashMap<String, Value>, String> {
    match args {
        None | Some(Value::Null) => Ok(HashMap::new()),
        Some(Value::Object(map)) => Ok(map.into_iter().collect()),
        Some(_) => Err("Plugin command arguments must be an object".to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn network_allowlist_default_deny() {
        let perms = PluginPermissions {
            network: vec![
                "https://api.example.com/v1/*".to_string(),
                "https://*.cdn.example.com".to_string(),
            ],
            ..Default::default()
        };
        assert!(perms.allows_url("https://api.example.com/v1/gacha"));
        assert!(!perms.allows_url("https://api.example.com/v2/gacha"));
        assert!(!perms.allows_url("http://api.example.com/v1/gacha"));
        assert!(perms.allows_url("https://img.cdn.example.com/a.png"));
        assert!(perms.allows_url("https://cdn.example.com/a.png"));
        assert!(!perms.allows_url("https://evil.example.com.attacker.net/"));
        assert!(!perms.allows_url("https://user:pass@api.example.com/v1/x"));
        assert!(!perms.allows_url("file:///C:/Windows/win.ini"));
    }

    #[test]
    fn declaration_fingerprint_changes_on_escalation() {
        let a = PluginPermissions {
            network: vec!["https://a.example.com".to_string()],
            ..Default::default()
        };
        let b = PluginPermissions {
            network: vec!["https://a.example.com".to_string(), "https://b.example.com".to_string()],
            ..Default::default()
        };
        assert_ne!(declaration_fingerprint(&a), declaration_fingerprint(&b));
    }

    #[test]
    fn sanitize_grant_rejects_undeclared() {
        let declared = PluginPermissions {
            config: true,
            invoke: vec!["get_config".to_string(), "delete_account".to_string()],
            ..Default::default()
        };
        assert!(declared
            .sanitize_grant(&PluginPermissions {
                config: true,
                invoke: vec!["get_config".to_string()],
                ..Default::default()
            })
            .is_ok());
        assert!(declared
            .sanitize_grant(&PluginPermissions {
                network: vec!["https://evil.com".to_string()],
                ..Default::default()
            })
            .is_err());
        assert!(declared
            .sanitize_grant(&PluginPermissions {
                invoke: vec!["delete_account".to_string()],
                ..Default::default()
            })
            .is_err());
    }

    #[test]
    fn scoped_config_key_guards_namespace() {
        assert!(scoped_config_key("my-plugin", "plugin_config.my-plugin.notes").is_ok());
        assert!(scoped_config_key("my-plugin", "plugin_config.other-plugin.notes").is_err());
        assert!(scoped_config_key("my-plugin", "account_token_1").is_err());
    }

    #[test]
    fn parsed_manifest_permissions_shape() {
        let value = json!({
            "network": ["https://api.example.com/*"],
            "config": true,
            "invoke": ["get_config"]
        });
        let p: PluginPermissions = serde_json::from_value(value).unwrap();
        assert!(p.config);
        assert!(p.allows_url("https://api.example.com/data"));
        assert!(!p.accounts);
    }
}
