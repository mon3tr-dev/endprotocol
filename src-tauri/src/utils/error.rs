use thiserror::Error;

use super::http_client;

/// 应用错误类型
#[derive(Debug, Error)]
pub enum AppError {
    #[error("HTTP request failed: {0}")]
    HttpError(#[from] reqwest::Error),

    #[error("JSON serialization failed: {0}")]
    JsonError(#[from] serde_json::Error),

    #[error("IO error: {0}")]
    IoError(#[from] std::io::Error),

    #[error("Authentication failed: {message}")]
    AuthError { message: String },

    #[error("Configuration error: {message}")]
    ConfigError { message: String },

    #[error("Network error: {message}")]
    NetworkError { message: String },

    #[error("Invalid input: {message}")]
    ValidationError { message: String },

    #[error("API error (code={code}): {message}")]
    ApiError { code: i32, message: String },
}

impl AppError {
    /// 是否为「会话/凭证对本次请求失效」的错误（森空岛 `code=10000 请求异常`）。
    ///
    /// 这类错误与网络无关：同一条 cred 在 `/api/v1/user/check` 上仍然是有效的，
    /// 只有数据接口拒绝。因此它必须触发**换 cred** 而不是重试或提示网络异常。
    ///
    /// 判定统一走 [`crate::utils::api_health::is_session_invalid`]，避免各处用
    /// `contains("API error")` 这种宽泛匹配（那会把「请勿重复签到」也算成故障）。
    pub fn is_session_invalid(&self) -> bool {
        match self {
            AppError::AuthError { message } => message.contains(SESSION_INVALID_MARKER),
            AppError::ApiError { code, message } => {
                crate::utils::api_health::is_session_invalid(*code as i64, message)
            }
            AppError::HttpError(error) => matches!(
                error.status(),
                Some(reqwest::StatusCode::UNAUTHORIZED) | Some(reqwest::StatusCode::FORBIDDEN)
            ),
            _ => false,
        }
    }

    /// 是否为「请求根本没发到服务端」的传输层失败。
    ///
    /// 与凭证、签名、业务码全都无关：断网、DNS 解析失败、连接被拒、TLS 握手失败、
    /// 超时。调用方据此**不得**去换 cred，更不得提示「请重新登录」——网络恢复后
    /// 原凭据依然有效。
    ///
    /// 回归背景（2026-12-06 19:09）：本机 Wi-Fi 断开 9 分钟，`check_cred` 的
    /// 传输失败被当作「cred 过期」，于是又发了一次 OAuth 换 cred（同样失败），
    /// 最终日志/界面结论是「Please re-login」——把断网误导成了登录失效。
    pub fn is_network(&self) -> bool {
        match self {
            AppError::NetworkError { .. } => true,
            AppError::HttpError(error) => error.is_connect() || error.is_timeout(),
            _ => false,
        }
    }

    /// 构造传输层失败，并保留完整的归因链（DNS / 连接 / TLS / 超时）。
    ///
    /// 直接用 `format!("{}", error)` 只会得到 `error sending request for url (...)`，
    /// 看不到病因；见 [`http_client::describe_error`]。
    pub fn network(context: &str, error: &reqwest::Error) -> Self {
        AppError::NetworkError {
            message: format!("{}: {}", context, http_client::describe_error(error)),
        }
    }
}

/// 获取 `std::sync::Mutex` 锁，中毒（持锁线程 panic）时返回可恢复的 `AppError`。
///
/// 命令层统一用它替代 `mutex.lock().unwrap()`：单个命令出错只会返回错误，
/// 不会因为 Mutex 中毒导致后续所有命令连锁 panic。
pub fn lock_or_err<T>(
    mutex: &std::sync::Mutex<T>,
) -> Result<std::sync::MutexGuard<'_, T>, AppError> {
    mutex.lock().map_err(|_| AppError::ConfigError {
        message: "Mutex lock poisoned (a previous holder panicked)".to_string(),
    })
}

/// 获取 `std::sync::Mutex` 锁并**从中毒状态恢复**（取回内部数据）。
///
/// 适用于返回类型不是 `Result` 的简单读取命令：拿不到锁时宁可继续读
/// 已写入的数据，也不要让整个应用 panic。
pub fn lock_recover<T>(mutex: &std::sync::Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    match mutex.lock() {
        Ok(guard) => guard,
        Err(poisoned) => {
            crate::log_warn!("[lock_recover] Mutex was poisoned, recovering inner data");
            poisoned.into_inner()
        }
    }
}

/// `call_skland_api` 在会话失效时写入错误文案的固定标记。///
/// 用标记而不是解析整段文案：文案里带着服务端原文（中文/乱码/版本差异都可能），
/// 而标记由我们自己拼接，最稳。
pub const SESSION_INVALID_MARKER: &str = "SESSION_INVALID";

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn marker_is_detected() {
        let error = AppError::AuthError {
            message: format!("{SESSION_INVALID_MARKER} API error: code=10000, message=请求异常"),
        };
        assert!(error.is_session_invalid());
    }

    /// 普通鉴权失败（如 hytoken 过期、签名错误）不应被判成「会话失效」——
    /// 前者需要重新登录、后者需要校准时间，修复路径完全不同。
    #[test]
    fn other_auth_errors_are_not_session_invalid() {
        for message in [
            "OAuth grant failed: token expired",
            "Generate cred failed: bad code",
            "sign mismatch",
            "API error: code=10001, message=请勿重复签到！",
        ] {
            let error = AppError::AuthError {
                message: message.to_string(),
            };
            assert!(
                !error.is_session_invalid(),
                "expected {message} not to be session-invalid"
            );
        }
    }

    /// `ApiError` 走 `api_health::is_session_invalid` 的同一判据。
    #[test]
    fn api_error_variant_is_checked_by_code() {
        assert!(AppError::ApiError {
            code: 10000,
            message: "请求异常".to_string(),
        }
        .is_session_invalid());
        assert!(!AppError::ApiError {
            code: 10001,
            message: "请勿重复签到！".to_string(),
        }
        .is_session_invalid());
    }

    #[test]
    fn non_auth_variants_are_not_session_invalid() {
        assert!(!AppError::ConfigError {
            message: "Lock failed".to_string(),
        }
        .is_session_invalid());
        assert!(!AppError::IoError(std::io::Error::other("boom")).is_session_invalid());
    }

    /// 断网/连接失败必须能被上层识别出来，否则会被当成「凭证过期」去换 cred。
    #[test]
    fn network_failures_are_recognized() {
        assert!(AppError::NetworkError {
            message: "HTTP request failed: client error (Connect)".to_string(),
        }
        .is_network());
    }

    /// 会话失效是服务端给的业务结果，不是传输层失败 —— 它必须继续走「换 cred」路径。
    #[test]
    fn auth_failures_are_not_network_failures() {
        assert!(!AppError::AuthError {
            message: format!("{SESSION_INVALID_MARKER} API error: code=10000, message=请求异常"),
        }
        .is_network());
        assert!(!AppError::ApiError {
            code: 10000,
            message: "请求异常".to_string(),
        }
        .is_network());
    }
}
