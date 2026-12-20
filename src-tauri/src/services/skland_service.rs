use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use chrono::Utc;
use digest::Digest;
use hmac::{Hmac, Mac};
use md5::Md5;
use rsa::pkcs8::DecodePublicKey;
use rsa::PublicKey;
use serde_json::json;
use sha2::Sha256;
use uuid::Uuid;

use crate::models::account::{
    SklandBackground, SklandGameInfo, SklandPendant, SklandUserInfo, SklandUserStats,
};
use crate::models::char_detail::CharDetailResponse;
use crate::models::role::{
    BindingResponse, GameBinding, GameRoleBinding, GAME_ARKNIGHTS, GAME_ENDFIELD,
};
use crate::services::config_service::ConfigService;
use crate::utils::{api_health, capture, http_client, AppError, SESSION_INVALID_MARKER};
use crate::{log_debug, log_error, log_info, log_warn};

type HmacSha256 = Hmac<Sha256>;

/// 解析 HTTP `Date` 响应头（RFC 7231 使用 GMT 格式）。
fn parse_http_date(value: &str) -> Option<chrono::DateTime<Utc>> {
    chrono::DateTime::parse_from_rfc2822(value)
        .map(|time| time.with_timezone(&Utc))
        .or_else(|_| {
            chrono::DateTime::parse_from_str(value, "%a, %d %b %Y %H:%M:%S GMT")
                .map(|time| time.with_timezone(&Utc))
        })
        .ok()
}

const ORG: &str = "UWXspnCCJN4sfYlNfqps";

/// 抽卡域 OAuth grant 的 appCode（`type: 1`）。与换 skland cred 的 `4ca99fa6b56cc2ba`
/// （`type: 0`）不是同一个，混用会直接拿不到 token。
const U8_GRANT_APP_CODE: &str = "be36d44aa36bfb5b";

/// 账号绑定域名（`binding_list` / `u8_token_by_uid`）。
const BINDING_API_HOST: &str = "binding-api-account-prod.hypergryph.com";
const PUB_KEY_DER: &str = "MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQCmxMNr7n8ZeT0tE1R9j/mPixoinPkeM+k4VGIn/s0k7N5rJAfnZ0eMER+QhwFvshzo0LNmeUkpR8uIlU/GEVr8mN28sKmwd2gpygqj0ePnBmOW4v0ZVwbSYK+izkhVFk2V/doLoMbWy6b+UnA8mkjvg0iYWRByfRsK2gdl7llqCwIDAQAB";

/// Skland 服务
pub struct SklandService {
    config_service: std::sync::Arc<std::sync::Mutex<ConfigService>>,
}

impl SklandService {
    pub fn new(config_service: std::sync::Arc<std::sync::Mutex<ConfigService>>) -> Self {
        Self { config_service }
    }

    /// 获取或缓存的 dId
    pub(crate) async fn get_or_refresh_did(&self) -> Result<String, AppError> {
        // 尝试从配置中获取缓存的 dId
        let cached_did: Option<String> = {
            let config = self
                .config_service
                .lock()
                .map_err(|e| AppError::ConfigError {
                    message: format!("Lock failed: {}", e),
                })?;
            config.get("did_cache")
        };

        if let Some(did) = cached_did {
            return Ok(did);
        }

        // 缓存不存在，获取新的 dId
        let new_did = self.fetch_new_did().await?;

        // 保存到配置
        {
            let mut config = self
                .config_service
                .lock()
                .map_err(|e| AppError::ConfigError {
                    message: format!("Lock failed: {}", e),
                })?;
            config.set("did_cache".to_string(), json!(new_did))?;
        }

        Ok(new_did)
    }

    /// 获取新的 dId - 1:1 复刻 Python 脚本
    ///
    /// 数美设备指纹接口（`fp-it.portal101.cn`）失败时会按
    /// [`api_health::ApiFailureKind::DeviceFingerprint`] 计数：连续失败达到阈值后
    /// 判定为设备指纹环境异常，前端据此提示用户重启电脑并同步时区。
    async fn fetch_new_did(&self) -> Result<String, AppError> {
        api_health::ensure_available()?;
        let result = self.fetch_new_did_inner().await;
        if let Err(error) = &result {
            api_health::record_failure(
                api_health::ApiFailureKind::DeviceFingerprint,
                &format!("数美设备指纹接口请求失败: {}", error),
                None,
            );
        }
        result
    }

    async fn fetch_new_did_inner(&self) -> Result<String, AppError> {
        // 生成 uid 和 pri_id
        let uid = Uuid::new_v4().to_string();
        let uid_bytes = uid.as_bytes();
        let pri_id = hex::encode(md5::Md5::digest(uid_bytes))[..16].to_string();

        let client = crate::utils::http_client::default_client();

        // RSA 加密 uid 得到 ep
        let pub_key_bytes = BASE64
            .decode(PUB_KEY_DER)
            .map_err(|e| AppError::AuthError {
                message: format!("Failed to decode public key: {}", e),
            })?;
        let rsa_pub_key =
            PublicKey::from_public_key_der(&pub_key_bytes).map_err(|e| AppError::AuthError {
                message: format!("Failed to parse public key: {}", e),
            })?;
        let ep = {
            // rsa 0.10 的 `pkcs1v15_encrypt` 在 `getrandom` feature（默认开启）下
            // 直接使用操作系统熵源（内部是 `SysRng`），无需再传 `OsRng`；
            // 旧版的 `rsa::rand_core::OsRng` 已被移除。
            let ep_bytes = rsa_pub_key
                .pkcs1v15_encrypt(uid.as_bytes())
                .map_err(|e| AppError::AuthError {
                    message: format!("RSA encryption failed: {}", e),
                })?;
            BASE64.encode(ep_bytes)
        };

        log_debug!("=== STEP 2: RSA Encryption ===");
        log_debug!("EP_BASE64: {}", ep);
        log_debug!("EP_LENGTH: {}", ep.len());

        // 构造指纹数据（与 Python 完全一致）
        let curr_ms = Utc::now().timestamp_millis();
        let smid_hash = hex::encode(md5::Md5::digest(Uuid::new_v4().to_string().as_bytes()));
        let smid = format!("{}{}00", Utc::now().format("%Y%m%d%H%M%S"), smid_hash);
        let vpw = Uuid::new_v4().to_string();
        let trees = Uuid::new_v4().to_string();

        log_debug!("=== STEP 3: Target Data ===");
        log_debug!("  curr_ms: {}", curr_ms);
        log_debug!("  smid: {}", smid);
        log_debug!("  vpw: {}", vpw);
        log_debug!("  trees: {}", trees);

        // 所有需要混淆的字段
        let mut target = serde_json::Map::new();
        target.insert("ua".to_string(), json!("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0.0.0 Safari/537.36 Edg/129.0.0.0"));
        target.insert("platform".to_string(), json!("Win32"));
        target.insert("url".to_string(), json!("https://www.skland.com/"));
        target.insert("os".to_string(), json!("web"));
        target.insert("rtype".to_string(), json!("all"));
        target.insert("smid".to_string(), json!(smid));
        target.insert("vpw".to_string(), json!(vpw));
        target.insert("svm".to_string(), json!(curr_ms));
        target.insert("trees".to_string(), json!(trees));
        target.insert("pm_f".to_string(), json!(curr_ms));
        target.insert("appId".to_string(), json!("default"));
        target.insert("organization".to_string(), json!(ORG));
        target.insert("protocol".to_string(), json!(102));
        target.insert("version".to_string(), json!("3.0.0"));

        // DES 加密规则（从 Python 代码提取）
        let des_rules = vec![
            ("appId", "uy7mzc4h", "xx"),
            ("box", "", "jf"),
            ("canvas", "snrn887t", "yk"),
            ("clientSize", "cpmjjgsu", "zx"),
            ("organization", "78moqjfc", "dp"),
            ("os", "je6vk6t4", "pj"),
            ("platform", "pakxhcd2", "gm"),
            ("plugins", "v51m3pzl", "kq"),
            ("pmf", "2mdeslu3", "vw"),
            ("protocol", "", "protocol"),
            ("referer", "y7bmrjlc", "ab"),
            ("res", "whxqm2a7", "hf"),
            ("rtype", "x8o2h2bl", "lo"),
            ("sdkver", "9q3dcxp2", "sc"),
            ("status", "2jbrxxw4", "an"),
            ("subVersion", "eo3i2puh", "ns"),
            ("svm", "fzj3kaeh", "qr"),
            ("time", "q2t3odsk", "nb"),
            ("timezone", "1uv05lj5", "as"),
            ("tn", "x9nzj1bp", "py"),
            ("trees", "acfs0xo4", "pi"),
            ("ua", "k92crp1t", "bj"),
            ("url", "y95hjkoo", "cf"),
            ("version", "", "version"),
            ("vpw", "r9924ab5", "ca"),
        ];

        // 对每个字段进行 DES 加密或保持原样
        let mut obfuscated = serde_json::Map::new();
        log_debug!("=== STEP 4: DES Obfuscation Details ===");

        // 创建 des_rules 的查找表
        let des_rules_map: std::collections::HashMap<&str, (&str, &str)> = des_rules
            .iter()
            .map(|(field, key, obf)| (*field, (*key, *obf)))
            .collect();

        // 明确按照 Python target 的字段顺序插入，以保证 JSON 键顺序一致
        let field_order = [
            "ua",
            "platform",
            "url",
            "os",
            "rtype",
            "smid",
            "vpw",
            "svm",
            "trees",
            "pm_f",
            "appId",
            "organization",
            "protocol",
            "version",
        ];

        for &field_name in &field_order {
            if let Some(value) = target.get(field_name) {
                if let Some(&(key, obf_name)) = des_rules_map.get(field_name) {
                    if !key.is_empty() {
                        // 需要 DES 加密，转换为字符串后加密
                        let value_str = if value.is_string() {
                            value.as_str().unwrap().to_string()
                        } else {
                            value.to_string()
                        };

                        let enc = des_encrypt_3des(key, &value_str)?;
                        log_debug!(
                            "DES Encrypt - Field: {}, Key: {}, ObfName: {}",
                            field_name,
                            key,
                            obf_name
                        );
                        log_debug!("  Original: {}", value_str);
                        log_debug!("  Encrypted: {}", enc);

                        obfuscated.insert(obf_name.to_string(), serde_json::Value::String(enc));
                    } else {
                        // 不需要加密，保持原始类型
                        log_debug!(
                            "Keep Original - Field: {}, ObfName: {}, Value: {}",
                            field_name,
                            obf_name,
                            value
                        );

                        obfuscated.insert(obf_name.to_string(), value.clone());
                    }
                }
            }
        }

        // 手动根据 field_order 构建 JSON 字符串以确保键顺序与 Python 完全一致
        let mut parts: Vec<String> = Vec::new();
        for &field_name in &field_order {
            if let Some(&(_key, obf_name)) = des_rules_map.get(field_name) {
                if let Some(val) = obfuscated.get(obf_name) {
                    let val_json = serde_json::to_string(val)?;
                    parts.push(format!("\"{}\":{}", obf_name, val_json));
                }
            }
        }
        let obfuscated_json = format!("{{{}}}", parts.join(","));

        log_debug!("=== STEP 5: JSON Serialization ===");
        log_debug!("JSON_LENGTH: {}", obfuscated_json.len());
        log_debug!("JSON_HEX: {}", hex::encode(obfuscated_json.as_bytes()));

        // Gzip 压缩，使用 GzBuilder 并固定 mtime=0，匹配 Python gzip.compress(..., mtime=0)
        use flate2::Compression;
        use flate2::GzBuilder;
        use std::io::Write;

        let mut encoder = GzBuilder::new()
            .mtime(0)
            .write(Vec::new(), Compression::best());
        encoder.write_all(obfuscated_json.as_bytes())?;
        let compressed = encoder.finish()?;
        let base64_gzip = BASE64.encode(&compressed);

        log_debug!("=== STEP 6: Gzip Compression ===");
        log_debug!("GZIP_LENGTH: {}", compressed.len());
        log_debug!("GZIP_BASE64_LENGTH: {}", base64_gzip.len());

        // AES-128-CBC 加密（特殊填充：先加 \x00，再补到16字节倍数）
        // cipher 0.5：`BlockEncrypt` 更名 `BlockCipherEncrypt`；`generic_array`
        // 模块更名 `array`（hybrid-array，`Array` 类型 + `From<&[u8; N]>`）。
        use aes::cipher::{BlockCipherEncrypt, KeyInit};

        let mut data = base64_gzip.as_bytes().to_vec();
        data.push(0x00); // 关键点：先添加一个 \x00
        let pad_len = 16 - (data.len() % 16);
        if pad_len < 16 {
            data.extend(vec![0u8; pad_len]);
        }

        let aes_key = pri_id.as_bytes();
        let iv = b"0102030405060708";
        let cipher = aes::Aes128::new_from_slice(aes_key).map_err(|e| AppError::AuthError {
            message: format!("AES key error: {}", e),
        })?;

        // 手动实现 CBC 模式（与 Python 和测试代码一致）
        let mut prev_block = *iv;
        let mut result = Vec::new();

        for chunk in data.chunks(16) {
            let mut block = [0u8; 16];
            block.copy_from_slice(chunk);

            // XOR with previous ciphertext
            for i in 0..16 {
                block[i] ^= prev_block[i];
            }

            let mut encrypted: aes::cipher::array::Array<u8, _> = block.into();
            cipher.encrypt_block(&mut encrypted);

            result.extend_from_slice(&encrypted);
            prev_block = encrypted.into();
        }

        let aes_data = hex::encode(result);
        log_debug!("AES data length: {}", aes_data.len());

        // 请求数美接口
        let payload = json!({
            "appId": "default",
            "compress": 2,
            "data": aes_data,
            "encode": 5,
            "ep": ep,
            "organization": ORG,
            "os": "web"
        });

        log_info!("=== HTTP REQUEST: 数美设备指纹 ===");
        log_info!("Method: POST");
        log_info!("URL: https://fp-it.portal101.cn/deviceprofile/v4");

        let start_time = std::time::Instant::now();
        let resp = capture::send(
            &client,
            client
                .post("https://fp-it.portal101.cn/deviceprofile/v4")
                .json(&payload),
        )
        .await?;
        let elapsed = start_time.elapsed();

        let status = resp.status();
        let resp_headers = resp.headers().clone();
        let resp_text = resp.text().await?;

        log_info!("=== HTTP RESPONSE: 数美设备指纹 ===");
        log_info!("Status: {}", status);
        log_info!("Time: {:?}", elapsed);
        log_debug!("Response Headers:");
        for (name, value) in resp_headers.iter() {
            if let Ok(value_str) = value.to_str() {
                log_debug!("  {}: {}", name, value_str);
            }
        }
        log_debug!("Response Body: {}", resp_text);

        let resp_json: serde_json::Value =
            serde_json::from_str(&resp_text).map_err(|e| AppError::AuthError {
                message: format!("Failed to parse response as JSON: {}", e),
            })?;

        // 打印完整的响应用于调试
        log_debug!("数美接口完整响应: {}", resp_text);

        // 检查是否有错误码（注意：数美接口某些非0码也可能成功，如1100）
        // 只有当没有deviceId字段时才认为失败
        let has_device_id = resp_json
            .get("detail")
            .and_then(|d| d.get("deviceId").or_else(|| d.get("device_id")))
            .or_else(|| {
                resp_json
                    .get("data")
                    .and_then(|d| d.get("deviceId").or_else(|| d.get("device_id")))
            })
            .or_else(|| {
                resp_json
                    .get("deviceId")
                    .or_else(|| resp_json.get("device_id"))
            })
            .is_some();

        if !has_device_id {
            // 如果没有deviceId，才检查错误码
            if let Some(code) = resp_json.get("code").and_then(|c| c.as_i64()) {
                return Err(AppError::AuthError {
                    message: format!("数美接口返回错误码 {}: {}", code, resp_text),
                });
            }
        }

        // 尝试多种可能的响应结构
        let device_id = resp_json
            .get("detail")
            .and_then(|d| d.get("deviceId").or_else(|| d.get("device_id")))
            .or_else(|| {
                resp_json
                    .get("data")
                    .and_then(|d| d.get("deviceId").or_else(|| d.get("device_id")))
            })
            .or_else(|| {
                resp_json
                    .get("deviceId")
                    .or_else(|| resp_json.get("device_id"))
            })
            .and_then(|id| id.as_str())
            .ok_or_else(|| AppError::AuthError {
                message: format!("deviceId not found in response. Response: {}", resp_text),
            })?;

        Ok(format!("B{}", device_id))
    }

    /// 计算森空岛特定的 Sign
    pub(crate) fn calculate_sign(&self, path: &str, body: &str, ts: &str, did: &str, token: &str) -> String {
        // 构造 header JSON 字符串（按 Python 的键顺序和紧凑格式）
        let h_ca_str = format!(
            "{{\"platform\":\"1\",\"timestamp\":\"{}\",\"dId\":\"{}\",\"vName\":\"1.45.1\"}}",
            ts, did
        );

        // 1. 拼接原始字符串: path + body + ts + header_json
        let raw_data = format!("{}{}{}{}", path, body, ts, h_ca_str);

        // Debug: print the exact inputs used to compute the sign
        log_debug!("calculate_sign header_json: {}", h_ca_str);
        log_debug!("calculate_sign raw: {}", raw_data);

        // 2. HMAC-SHA256（digest 0.11：`KeyInit` 需显式导入）
        use hmac::KeyInit as _;
        let mut mac = HmacSha256::new_from_slice(token.as_bytes()).expect("HMAC key error");
        mac.update(raw_data.as_bytes());
        let hmac_res = hex::encode(mac.finalize().into_bytes());

        log_debug!("calculate_sign hex_hmac: {}", hmac_res);

        // 3. MD5（digest 0.11 的输出为 hybrid-array，不实现 LowerHex，改用 hex::encode）
        let digest = Md5::digest(hmac_res.as_bytes());
        let md5_hex = hex::encode(digest);
        log_debug!("calculate_sign md5: {}", md5_hex);

        md5_hex
    }

    /// 构建通用的 Skland HTTP 请求
    fn build_skland_request(
        &self,
        client: &reqwest::Client,
        method: &str,
        url: &str,
        cred: &str,
        did: &str,
        sign: &str,
        ts: &str,
    ) -> reqwest::RequestBuilder {
        let request = if method == "GET" {
            client.get(url)
        } else {
            client.post(url)
        };

        request
            .header("cred", cred)
            .header("dId", did)
            .header("sign", sign)
            .header("timestamp", ts)
            .header("platform", "1")
            .header("vName", "1.45.1")
            .header("Content-Type", "application/json")
            .header("Origin", "https://game.skland.com")
            .header("Referer", "https://game.skland.com/")
            .header("X-Requested-With", "com.hypergryph.skland")
            .header(
                "User-Agent",
                "Mozilla/5.0 (Linux; Android 12; PHY110 Build/V417IR; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/110.0.5481.154 Safari/537.36; SKLand/1.54.0",
            )
    }

    /// 重新申请 dId 并**写回缓存**。
    ///
    /// 旧实现（`config.remove("did_cache")` + `fetch_new_did`）只换了本次请求用的
    /// dId，却没有写回缓存 —— 于是下一次调用又读不到缓存、又去数美换一把新的。
    /// 结果是一次 401 之后**每次请求都要多付一次指纹申请**，且 dId 永不稳定。
    async fn rotate_did(&self) -> Result<String, AppError> {
        {
            let mut config = self
                .config_service
                .lock()
                .map_err(|e| AppError::ConfigError {
                    message: format!("Lock failed: {}", e),
                })?;
            config.remove("did_cache");
        }
        let new_did = self.fetch_new_did().await?;
        {
            let mut config = self
                .config_service
                .lock()
                .map_err(|e| AppError::ConfigError {
                    message: format!("Lock failed: {}", e),
                })?;
            config.set("did_cache".to_string(), json!(new_did))?;
        }
        Ok(new_did)
    }

    /// 统一的 Skland API 调用入口
    ///
    /// 自动处理：
    /// - dId 获取/缓存/失效轮换（**轮换后写回缓存**，避免每次请求都重申请指纹）
    /// - timestamp 生成
    /// - sign 计算（HMAC-SHA256 + MD5）
    /// - 认证 header 注入（cred、dId、sign、timestamp、User-Agent 等）
    /// - 请求日志记录
    /// - JSON 解析 + code != 0 错误检查（已知幂等结果如「请勿重复签到」除外）
    /// - **会话失效自愈**：数据接口返回 `code=10000 请求异常` 时，就地用该账号的
    ///   `hytoken` 换一把新 cred（见 [`crate::services::cred_recovery`]）再重试一次
    ///
    /// # 为什么需要会话自愈
    ///
    /// 服务端轮换会话后，`/api/v1/user/check` 依旧返回 `code=0`，只有数据接口拒绝。
    /// 因此 `check_and_refresh_user_cred` 永远判定「cred 有效」、永不刷新；随后每个
    /// 角色都撞 401 → 连续失败浇满熔断计数 → 所有账号一起变「账号不可用」。
    /// 用户唯有重新登录才能恢复，因为只有那条路径真的重走了
    /// `hytoken → generate_cred_by_code`。这里把同一个动作做进请求层，故障窗口
    /// 从「必须重新登录」收敛成「一次额外请求」。
    ///
    /// # 参数
    /// - `method` - "GET" 或 "POST"
    /// - `path` - API 路径（如 `/api/v1/game/endfield/card/detail`）
    /// - `query` - GET 请求的 query string（如 `"roleId=xxx&serverId=yyy"`），POST 传 `None`
    /// - `body` - POST 请求的 JSON body，GET 传 `None`
    /// - `cred` - 认证凭证
    /// - `token` - 签名 token
    ///
    /// # 返回
    /// 解析后的完整 JSON 响应（`code == 0`；或 [`api_health::is_benign_business_error`]
    /// 判定为幂等成功的业务码，此时调用方需自行识别 `code`）
    pub async fn call_skland_api(
        &self,
        method: &str,
        path: &str,
        query: Option<&str>,
        body: Option<serde_json::Value>,
        cred: &str,
        token: &str,
        extra_headers: Vec<(String, String)>,
    ) -> Result<serde_json::Value, AppError> {
        let client = http_client::create_client();
        let mut last_err: Option<AppError> = None;

        // 本次调用实际使用的凭据：会话失效时会就地换成新的一对。
        let mut cred = cred.to_string();
        let mut token = token.to_string();
        // 已经用过「换 cred」这条修复路径，不再重复触发（避免换出一堆凭据）。
        let mut cred_refreshed = false;
        // 是否轮换 dId。**只在与设备指纹/签名相关的失败后轮换**：
        // 会话失效与 dId 无关，为它多申请一次指纹毫无意义，还会白白消耗数美接口
        // （那条链路有自己的熔断阈值 3）。
        let mut need_did_rotation = false;
        // 传输层失败（断网 / DNS 解析失败 / 连接被拒）最多补一次 500ms 后的重试：
        // 这类失败在同一毫秒里连发三次毫无意义，只会把熔断计数一次打满，
        // 真正的解药是等网络恢复（下一轮定时刷新会再来）。
        let mut transport_retried = false;

        // 最多 3 轮：
        // 0) 缓存 dId + 原 cred —— 正常路径
        // 1) 轮换 dId —— dId 被服务器判无效
        // 2) 会话已失效时已换成新 cred —— 用新凭据再试一次
        for attempt in 0..3 {
            // 熔断守卫：若本次调用已经拿到过具体错误（例如刚刚换 cred 失败后的
            // SESSION_INVALID），优先把那个原因返回给上层 —— 否则恢复失败的真正
            // 原因会被 "API requests are paused" 覆盖，日志里只剩下一句笼统的熔断。
            if let Err(paused) = api_health::ensure_available() {
                return Err(last_err.unwrap_or(paused));
            }

            let did = if attempt == 0 {
                match self.get_or_refresh_did().await {
                    Ok(d) => d,
                    Err(e) => {
                        // 数美设备指纹失败已在 fetch_new_did 内按 DeviceFingerprint 计数，
                        // 这里不再重复计入 Network。
                        last_err = Some(e);
                        continue;
                    }
                }
            } else if need_did_rotation {
                need_did_rotation = false;
                match self.rotate_did().await {
                    Ok(d) => d,
                    Err(e) => {
                        last_err = Some(e);
                        continue;
                    }
                }
            } else {
                // 会话失效重试：dId 没坏，继续用缓存那把（取不到才现申请）。
                match self.get_or_refresh_did().await {
                    Ok(d) => d,
                    Err(e) => {
                        last_err = Some(e);
                        continue;
                    }
                }
            };

            let ts = Utc::now().timestamp().to_string();
            let body_str = body.as_ref().map(|b| b.to_string()).unwrap_or_default();
            let sign_input = query.unwrap_or(&body_str);
            let sign = self.calculate_sign(path, sign_input, &ts, &did, &token);

            let url = if let Some(q) = query {
                format!("https://zonai.skland.com{}?{}", path, q)
            } else {
                format!("https://zonai.skland.com{}", path)
            };

            log_info!("=== Skland API Request (attempt {}) ===", attempt + 1);
            log_info!(
                "Method: {}, URL: {}",
                method,
                crate::utils::redact::redact_url(&url)
            );

            let mut req = self.build_skland_request(&client, method, &url, &cred, &did, &sign, &ts);
            if let Some(ref b) = body {
                req = req.json(b);
            }
            for (key, value) in &extra_headers {
                // 换过 cred 时 `token` 头必须跟着换 —— 它和 cred 是一对，
                // 沿用旧 token 会让重试继续被判会话失效。
                if key.eq_ignore_ascii_case("token") {
                    req = req.header(key.as_str(), token.as_str());
                } else {
                    req = req.header(key.as_str(), value.as_str());
                }
            }

            let start_time = std::time::Instant::now();
            let response = match capture::send(&client, req).await {
                Ok(r) => r,
                Err(e) => {
                    let message =
                        format!("HTTP request failed: {}", http_client::describe_error(&e));
                    if !transport_retried && (e.is_connect() || e.is_timeout()) {
                        transport_retried = true;
                        log_warn!(
                            "Skland API transport failure (retrying once in 500ms): {}",
                            message
                        );
                        tokio::time::sleep(std::time::Duration::from_millis(500)).await;
                        last_err = Some(AppError::NetworkError { message });
                        continue;
                    }
                    // 一次调用的传输失败只计一次，且立刻返回：继续在同一个循环里
                    // 重试只会把「连续失败 5 次」在一毫秒内填满。
                    api_health::record_failure(
                        api_health::ApiFailureKind::Network,
                        &message,
                        None,
                    );
                    return Err(AppError::NetworkError { message });
                }
            };

            let elapsed = start_time.elapsed();
            let status = response.status();
            let clock_skew_seconds = response
                .headers()
                .get(reqwest::header::DATE)
                .and_then(|value| value.to_str().ok())
                .and_then(parse_http_date)
                .map(|server_time| Utc::now().signed_duration_since(server_time).num_seconds());
            if let Some(skew) = clock_skew_seconds {
                if skew.abs() >= api_health::CLOCK_SKEW_THRESHOLD_SECONDS {
                    log_warn!(
                        "Local clock differs from server time by {} seconds; signed requests may be rejected",
                        skew
                    );
                }
            }
            let resp_text = match response.text().await {
                Ok(text) => text,
                Err(e) => {
                    let message = format!("Failed to read response text: {}", e);
                    api_health::record_failure(
                        api_health::ApiFailureKind::Parse,
                        &message,
                        clock_skew_seconds,
                    );
                    last_err = Some(AppError::AuthError { message });
                    continue;
                }
            };

            log_info!("=== Skland API Response ===");
            log_info!("Status: {}, Time: {:?}", status, elapsed);

            match serde_json::from_str::<serde_json::Value>(&resp_text) {
                Ok(json) => {
                    let code = json.get("code").and_then(|c| c.as_i64()).unwrap_or(-1);
                    if code == 0 {
                        api_health::record_success();
                        return Ok(json);
                    }
                    let api_message = json
                        .get("message")
                        .and_then(|m| m.as_str())
                        .unwrap_or("unknown");
                    // 「请勿重复签到」等可预期结果表示目标状态已达成，属于正常响应：
                    // 既不计入 API 失败、也不重试，原样返回由调用方按幂等成功处理。
                    if api_health::is_benign_business_error(code, api_message) {
                        api_health::record_success();
                        log_info!(
                            "Skland API benign business result: code={}, message={}",
                            code,
                            api_message
                        );
                        return Ok(json);
                    }
                    let message = format!("API error: code={}, message={}", code, api_message);
                    let kind = api_health::classify_error(code, api_message, clock_skew_seconds);

                    // ---- 参数错误：确定性失败，立刻返回，不再重试 ----
                    //
                    // 同样的参数再发三轮还是同一个错误，重试只会多三次往返；
                    // 更糟的是它**不是**凭证问题，若落进 Auth 分支还会去换 cred、
                    // 并计入熔断，把一个拼错的查询参数升级成「全应用 API 暂停」。
                    // 所以这里直接返回 `ApiError`，让调用方看到真实业务码。
                    if matches!(kind, api_health::ApiFailureKind::BadRequest) {
                        log_warn!(
                            "Skland API rejected request parameters for {}: {}",
                            crate::utils::redact::redact_url(path),
                            message
                        );
                        api_health::record_failure(kind, &message, clock_skew_seconds);
                        return Err(AppError::ApiError {
                            code: code as i32,
                            message,
                        });
                    }

                    // 签名/时间类失败才值得换 dId：dId 参与签名的 header JSON，
                    // 一旦被服务器判为无效，换新 dId 是唯一可能的修复动作。
                    if matches!(
                        kind,
                        api_health::ApiFailureKind::Signature
                            | api_health::ApiFailureKind::ClockSkew
                    ) {
                        need_did_rotation = true;
                    }

                    // ---- 会话失效自愈（本文件最关键的修复点）----
                    //
                    // 服务端轮换会话后，数据接口回 `401 code=10000 请求异常`，而
                    // `/api/v1/user/check` 依旧 `code=0`，所以上层永远认为「cred 有效」、
                    // 永不刷新；随后每个角色都撞 401，连续失败把熔断打满，**所有账号一起**
                    // 变「账号不可用」，只有重新登录才能恢复。
                    //
                    // 这里就地补上「重新登录」做过的那一步：用该账号的 hytoken 换一把
                    // 新 cred，然后继续下一轮重试。只做一次，且失败时不吞掉原因。
                    if api_health::is_session_invalid(code, api_message) && !cred_refreshed {
                        cred_refreshed = true;
                        log_warn!(
                            "Skland API session invalid (code={}); attempting credential recovery: {}",
                            code,
                            crate::utils::redact::redact_url(path)
                        );
                        match crate::services::cred_recovery::refresh_for_cred(&cred).await {
                            Some((new_cred, new_token)) => {
                                log_info!(
                                    "Credential recovery succeeded for {} (new_cred_len={}), retrying",
                                    crate::utils::redact::redact_url(path),
                                    new_cred.len()
                                );
                                cred = new_cred;
                                token = new_token;
                                // 修复成功：解除熔断，否则下一轮会被 ensure_available 直接拒掉
                                api_health::clear_after_repair(
                                    "credential rotated after session-invalid",
                                );
                                last_err = Some(AppError::AuthError { message });
                                continue;
                            }
                            None => {
                                log_warn!(
                                    "Credential recovery unavailable (no hytoken or refresh failed) for {}",
                                    crate::utils::redact::redact_url(path)
                                );
                            }
                        }
                    }

                    if api_health::is_session_invalid(code, api_message) {
                        // 打上固定标记，让上层（AccountService / 前端）能识别出
                        // 「该走刷新或重新登录」而不是「该重试网络」。
                        last_err = Some(AppError::AuthError {
                            message: format!("{SESSION_INVALID_MARKER} {message}"),
                        });
                    } else {
                        last_err = Some(AppError::AuthError {
                            message: message.clone(),
                        });
                    }
                    api_health::record_failure(kind, &message, clock_skew_seconds);
                    continue;
                }
                Err(e) => {
                    let message = format!("Failed to parse JSON: {}. Response: {}", e, resp_text);
                    api_health::record_failure(
                        api_health::ApiFailureKind::Parse,
                        &message,
                        clock_skew_seconds,
                    );
                    last_err = Some(AppError::AuthError { message });
                    continue;
                }
            }
        }

        Err(last_err.unwrap_or(AppError::AuthError {
            message: "Unknown error in call_skland_api".to_string(),
        }))
    }

    /// 获取森空岛用户资料（昵称、头像、各游戏等级/积分、社区互动数据）
    ///
    /// 对应抓包请求：
    /// ```text
    /// GET /web/v1/user HTTP/2
    /// host: zonai.skland.com
    /// cred / timestamp / sign / vName / dId / platform: 3 ...
    /// ```
    /// 无查询参数与请求体，认证 header 由 [`Self::call_skland_api`] 统一注入
    /// （cred、dId、sign、timestamp、platform、vName），签名算法与其余接口一致。
    pub async fn get_user_info(&self, cred: &str, token: &str) -> Result<SklandUserInfo, AppError> {
        let path = "/web/v1/user";
        let json = self
            .call_skland_api("GET", path, None, None, cred, token, vec![])
            .await?;

        let info = Self::parse_user_info_response(&json)?;

        log_info!(
            "Skland user info loaded: id={}, nickname={}, games={}",
            info.id,
            info.nickname,
            info.score_info_list.len()
        );
        Ok(info)
    }

    /// 获取森空岛**社区用户 id**（`GET /api/v1/user` 的 `data.user.id`）。
    ///
    /// # 为什么不能直接用 `get_user_info` 的 `id`
    ///
    /// `/web/v1/user` 返回的 `data.user.id` 是 **imUid**（IM 通道的用户 id，
    /// 实测 `7345042541775`），而社区接口（`user/center`、`relation/list`、
    /// `user/item/list-v2` …）要的是**社区用户 id**（实测 `4718764`）。
    ///
    /// 两者对**同一个账号**来说恰好可能相同，也可能不同 —— 不能互相假设：
    /// 实测把 imUid 传给 `relation/list` 会拿到 `code=10001`。
    ///
    /// 而 `generate_cred_by_code` 返回的 `userId` 是**社区用户 id** ——
    /// 所以本应用账户列表里的 `userId`（即凭据的存储键）本来就是社区 id。
    ///
    /// # 用途
    ///
    /// 关系列表（关注 / 粉丝）必须按**社区 id** 查询，所以需要这个独立的
    /// 入口；`/web/v1/user` 的资料（昵称 / 头像 / 等级）另走
    /// [`Self::get_user_info`]。
    pub async fn get_community_user_id(
        &self,
        cred: &str,
        token: &str,
    ) -> Result<String, AppError> {
        let path = "/api/v1/user";
        let json = self
            .call_skland_api("GET", path, None, None, cred, token, vec![])
            .await?;

        let code = json.get("code").and_then(|c| c.as_i64()).unwrap_or(-1);
        if code != 0 {
            let message = json
                .get("message")
                .and_then(|m| m.as_str())
                .unwrap_or("unknown error");
            return Err(AppError::ApiError {
                code: code as i32,
                message: format!("api/v1/user failed: {}", message),
            });
        }

        let id = json
            .get("data")
            .and_then(|data| data.get("user"))
            .and_then(|user| user.get("id"))
            .map(|value| match value {
                serde_json::Value::String(text) => text.clone(),
                serde_json::Value::Number(number) => number.to_string(),
                _ => String::new(),
            })
            .filter(|text| !text.is_empty())
            .ok_or_else(|| AppError::AuthError {
                message: "community user id not found in /api/v1/user response".to_string(),
            })?;

        log_info!("Skland community user id loaded: {}", id);
        Ok(id)
    }

    /// 解析 `GET /web/v1/user` 的响应体
    ///
    /// - `data.user` → [`SklandUserInfo`] 主体
    /// - `data.userRts` / `data.background` → 社区互动数据与主页背景（解析失败非致命）
    /// - `data.pendant` 优先于 `data.user.pendant`
    pub fn parse_user_info_response(json: &serde_json::Value) -> Result<SklandUserInfo, AppError> {
        let data = json.get("data").ok_or_else(|| AppError::AuthError {
            message: "data not found in user info response".to_string(),
        })?;
        let user = data.get("user").ok_or_else(|| AppError::AuthError {
            message: "data.user not found in user info response".to_string(),
        })?;

        let mut info: SklandUserInfo =
            serde_json::from_value(user.clone()).map_err(|e| AppError::AuthError {
                message: format!("Failed to parse SklandUserInfo: {}", e),
            })?;

        // data.userRts / data.background 与 user 同级，解析失败时保持为空（非致命）
        info.stats = data
            .get("userRts")
            .and_then(|value| serde_json::from_value::<SklandUserStats>(value.clone()).ok());
        info.background = data
            .get("background")
            .and_then(|value| serde_json::from_value::<SklandBackground>(value.clone()).ok());
        // 顶层 pendant 优先，缺失时沿用 user.pendant
        if let Some(pendant) = data
            .get("pendant")
            .and_then(|value| serde_json::from_value::<SklandPendant>(value.clone()).ok())
        {
            info.pendant = Some(pendant);
        }

        Ok(info)
    }

    /// 获取森空岛游戏列表（用于账号资料中的游戏图标）
    ///
    /// 对应抓包请求 `GET /web/v1/game`（host: zonai.skland.com），
    /// 无查询参数与请求体，header 与签名同样由 [`Self::call_skland_api`] 处理。
    pub async fn get_game_list(
        &self,
        cred: &str,
        token: &str,
    ) -> Result<Vec<SklandGameInfo>, AppError> {
        let path = "/web/v1/game";
        let json = self
            .call_skland_api("GET", path, None, None, cred, token, vec![])
            .await?;
        let games = Self::parse_game_list_response(&json)?;
        log_info!("Skland game list loaded: {} games", games.len());
        Ok(games)
    }

    /// 解析 `GET /web/v1/game` 的响应体，提取 `data.list[].game`
    pub fn parse_game_list_response(
        json: &serde_json::Value,
    ) -> Result<Vec<SklandGameInfo>, AppError> {
        let list = json
            .get("data")
            .and_then(|data| data.get("list"))
            .and_then(|list| list.as_array())
            .ok_or_else(|| AppError::AuthError {
                message: "data.list not found in game list response".to_string(),
            })?;

        Ok(list
            .iter()
            .filter_map(|entry| entry.get("game"))
            .filter_map(|game| serde_json::from_value::<SklandGameInfo>(game.clone()).ok())
            .collect())
    }

    /// 获取玩家绑定列表
    pub async fn get_player_binding(
        &self,
        cred: &str,
        token: &str,
    ) -> Result<Vec<GameBinding>, AppError> {
        let path = "/api/v1/game/player/binding";
        let json = self
            .call_skland_api("GET", path, None, None, cred, token, vec![])
            .await?;
        let response: BindingResponse =
            serde_json::from_value(json).map_err(|e| AppError::AuthError {
                message: format!("Failed to parse BindingResponse: {}", e),
            })?;
        log_info!(
            "Binding list parsed, returning {} games",
            response.data.list.len()
        );
        Ok(response.data.list)
    }

    /// 获取角色详情
    pub async fn get_role_detail(
        &self,
        cred: &str,
        token: &str,
        role_id: &str,
        server_id: &str,
        user_id: &str,
    ) -> Result<CharDetailResponse, AppError> {
        let path = "/api/v1/game/endfield/card/detail";
        let query = format!(
            "roleId={}&serverId={}&userId={}",
            role_id, server_id, user_id
        );
        let json = self
            .call_skland_api("GET", path, Some(&query), None, cred, token, vec![])
            .await?;
        let response: CharDetailResponse =
            serde_json::from_value(json).map_err(|e| AppError::AuthError {
                message: format!("Failed to parse CharDetailResponse: {}", e),
            })?;
        log_info!(
            "Char detail loaded: name={}, level={}",
            response.data.detail.base.name,
            response.data.detail.base.level
        );
        Ok(response)
    }

    /// 检查 cred 是否有效
    ///
    /// ⚠️ **只代表「这个 cred 还能通过身份校验」，不代表数据接口可用。**
    /// 服务端轮换会话后本接口仍返回 `code=0`，而数据接口已经 401 + `code=10000`；
    /// 因此调用方不能只凭 `Ok(true)` 就认定会话健康 —— 数据接口的会话失效由
    /// [`Self::call_skland_api`] 内的自愈逻辑单独处理。
    pub async fn check_cred(&self, cred: &str) -> Result<bool, AppError> {
        // 注意：这里刻意**不**调 `ensure_available()`。本接口是身份校验探针，
        // 而熔断往往正是由「数据接口 10000」造成的误判 —— 让探针也被自己挡住，
        // 就会把「能不能自我修复」也一并挡掉（原先的日志就是
        // `check_cred API call failed: API requests are paused ...`ï¼‰ã€‚
        let client = http_client::create_client();

        let start_time = std::time::Instant::now();
        log_info!("=== HTTP REQUEST: 检查Cred ===");
        log_info!("Method: GET");
        log_info!("URL: https://zonai.skland.com/api/v1/user/check");
        log_debug!("Request Headers: cred=***");

        let response = capture::send(
            &client,
            client
                .get("https://zonai.skland.com/api/v1/user/check")
                .header("cred", cred)
                .header("Content-Type", "application/json"),
        )
        .await
        .map_err(|e| AppError::network("HTTP request failed", &e))?;

        let elapsed = start_time.elapsed();
        let status = response.status();
        let resp_headers = response.headers().clone();

        let json: serde_json::Value = response.json().await.map_err(|e| AppError::AuthError {
            message: format!("Failed to parse response: {}", e),
        })?;

        log_info!("=== HTTP RESPONSE: 检查Cred ===");
        log_info!("Status: {}", status);
        log_info!("Time: {:?}", elapsed);
        log_debug!("Response Headers:");
        for (name, value) in resp_headers.iter() {
            if let Ok(value_str) = value.to_str() {
                log_debug!("  {}: {}", name, value_str);
            }
        }
        // code 为 0 表示 cred 有效
        let is_valid = json.get("code").and_then(|c| c.as_i64()) == Some(0);
        Ok(is_valid)
    }

    /// 使用 hytoken 重新换取 cred 与 token
    ///
    /// 只换森空岛凭据，**不碰 u8token** —— 抽卡令牌按角色单独授权，
    /// 入口是 [`crate::services::account_service::AccountService::authorize_role_u8token`]。
    ///
    /// ⚠️ **不经过熔断守卫**：这条链路是熔断的「解药」而不是「病因」。它既不依赖
    /// dId/签名，也不依赖那把已经失效的 cred（只依赖 hytoken）。旧实现在这里调
    /// `ensure_available()`，于是熔断一旦触发，唯一的修复路径也被自己锁死 ——
    /// 这正是「必须手动重新登录才能恢复」的机制性根因（重新登录之所以有效，是因为
    /// 它走的是登录链路，并顺手 `reset_api_health`）。
    pub async fn refresh_cred_by_hytoken(
        &self,
        hytoken: &str,
        _device_token: Option<&str>,
    ) -> Result<(String, String, String), AppError> {
        // Step 1: OAuth grantï¼ˆhytoken â†’ skland sk_codeï¼‰
        let sk_code = self.oauth_grant_to_sk_code(hytoken).await?;

        // 注意：这里**不再**顺带获取 u8token。u8token 已改为按角色单独授权
        // （见 AccountService::authorize_role_u8token），令牌由用户显式授权才获取，
        // 避免「刷新一次 cred 就把用户刚取消的授权又悄悄装回去」。
        // `device_token` 形参保留是为了不动调用方签名，换 cred 本身不需要它。

        // Step 2: 使用 sk_code 换取新的 cred 和 token
        let client = http_client::create_client();
        let start_time = std::time::Instant::now();
        let payload2 = serde_json::json!({
            "kind": 1,
            "code": sk_code
        });
        log_info!("=== HTTP REQUEST: Generate Cred (Step 2) ===");
        log_info!("Method: POST");
        log_info!("URL: https://zonai.skland.com/api/v1/user/auth/generate_cred_by_code");

        let response = capture::send(
            &client,
            client
                .post("https://zonai.skland.com/api/v1/user/auth/generate_cred_by_code")
                .json(&payload2),
        )
        .await
        .map_err(|e| AppError::network("Step 2 (generate cred) failed", &e))?;

        let elapsed = start_time.elapsed();
        let status = response.status();
        let resp_headers = response.headers().clone();

        let json: serde_json::Value = response.json().await.map_err(|e| AppError::AuthError {
            message: format!("Failed to parse cred response: {}", e),
        })?;

        log_info!("=== HTTP RESPONSE: Generate Cred (Step 2) ===");
        log_info!("Status: {}", status);
        log_info!("Time: {:?}", elapsed);
        log_debug!("Response Headers:");
        for (name, value) in resp_headers.iter() {
            if let Ok(value_str) = value.to_str() {
                log_debug!("  {}: {}", name, value_str);
            }
        }
        if json.get("code").and_then(|v| v.as_i64()) != Some(0) {
            let msg = json
                .get("message")
                .and_then(|v| v.as_str())
                .unwrap_or("Unknown error");
            return Err(AppError::AuthError {
                message: format!("Generate cred failed: {}", msg),
            });
        }

        let data = json.get("data").ok_or_else(|| AppError::AuthError {
            message: "Data not found in cred response".to_string(),
        })?;

        let cred = data
            .get("cred")
            .and_then(|v| v.as_str())
            .ok_or_else(|| AppError::AuthError {
                message: "Cred not found".to_string(),
            })?
            .to_string();

        let token = data
            .get("token")
            .and_then(|v| v.as_str())
            .ok_or_else(|| AppError::AuthError {
                message: "Token not found".to_string(),
            })?
            .to_string();

        let user_id = data
            .get("userId")
            .and_then(|v| v.as_str())
            .ok_or_else(|| AppError::AuthError {
                message: "UserId not found".to_string(),
            })?
            .to_string();

        Ok((cred, token, user_id))
    }

    /// 换取抽卡接口（`ef-webview`）使用的 u8 token。
    ///
    /// 走鹰角通行证链路，一条 hytoken 可为该通行证下**每一个已绑定的渠道 uid** 各换一把：
    ///
    /// 1. `POST https://as.hypergryph.com/user/oauth2/v2/grant`
    ///    body `{ type: 1, appCode: "be36d44aa36bfb5b", token: hytoken }` â†’ `data.token`ï¼ˆL2ï¼‰
    /// 2. `POST https://binding-api-account-prod.hypergryph.com/account/binding/v1/u8_token_by_uid`
    ///    body `{ uid, token: L2 }` â†’ `data.token`ï¼ˆu8 tokenï¼‰
    ///
    /// **不需要 device token**，也**不需要渠道参数**：官服与 B 服的差异完全落在 `uid` 上
    /// （同一个通行证换出的多把 token 值不同，各自只能读自己那个 uid 的记录）。
    /// u8 token 生命周期很短，调用方不应持久化，每次同步现换。
    pub async fn get_u8_token_by_uid(
        &self,
        hytoken: &str,
        binding_uid: &str,
    ) -> Result<String, AppError> {
        let oauth_token = self.u8_oauth_token(hytoken).await?;
        self.u8_token_by_uid(&oauth_token, binding_uid).await
    }

    /// 一步：hytoken → 抽卡域 OAuth token（type=1，与换 cred 的 type=0 不同）
    pub async fn u8_oauth_token(&self, hytoken: &str) -> Result<String, AppError> {
        let client = http_client::create_client();
        let payload = serde_json::json!({
            "type": 1,
            "appCode": U8_GRANT_APP_CODE,
            "token": hytoken,
        });

        log_info!("=== HTTP REQUEST: 抽卡 OAuth Grant (type=1) ===");
        let response = capture::send(
            &client,
            client
                .post("https://as.hypergryph.com/user/oauth2/v2/grant")
                .json(&payload),
        )
        .await
        .map_err(|e| AppError::network("Gacha OAuth grant failed", &e))?;

        let json: serde_json::Value = response.json().await.map_err(|e| AppError::AuthError {
            message: format!("Failed to parse gacha OAuth response: {}", e),
        })?;

        if json.get("status").and_then(|v| v.as_i64()) != Some(0) {
            let msg = json
                .get("msg")
                .and_then(|v| v.as_str())
                .unwrap_or("Unknown error");
            // appCode 失效与 token 过期都会走到这里，日志里保留原始 msg 便于排查
            log_error!("u8_oauth_token: grant rejected: {}", msg);
            return Err(AppError::AuthError {
                message: format!("Gacha OAuth grant failed: {}", msg),
            });
        }

        json.get("data")
            .and_then(|d| d.get("token"))
            .and_then(|c| c.as_str())
            .filter(|s| !s.is_empty())
            .map(|s| s.to_string())
            .ok_or_else(|| AppError::AuthError {
                message: "OAuth token not found in grant response".to_string(),
            })
    }

    /// 二步：OAuth token + 绑定 uid → u8 token
    ///
    /// 官服与 B 服各用自己的 `uid` 换，换出来的值不同、互不通用 —— 这是国服多渠道的
    /// 唯一差异点，因此这里**不接受任何渠道参数**。
    pub async fn u8_token_by_uid(
        &self,
        oauth_token: &str,
        binding_uid: &str,
    ) -> Result<String, AppError> {
        let client = http_client::create_client();
        let payload = serde_json::json!({
            "uid": binding_uid,
            "token": oauth_token,
        });

        log_info!(
            "=== HTTP REQUEST: u8_token_by_uid (uid_len={}) ===",
            binding_uid.len()
        );
        let response = capture::send(
            &client,
            client
                .post(format!(
                    "https://{}/account/binding/v1/u8_token_by_uid",
                    BINDING_API_HOST
                ))
                .json(&payload),
        )
        .await
        .map_err(|e| AppError::network("u8_token_by_uid request failed", &e))?;

        let json: serde_json::Value = response.json().await.map_err(|e| AppError::AuthError {
            message: format!("Failed to parse u8_token_by_uid response: {}", e),
        })?;

        let token = json
            .get("data")
            .and_then(|d| d.get("token"))
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .ok_or_else(|| {
                let msg = json
                    .get("msg")
                    .and_then(|v| v.as_str())
                    .unwrap_or("no token in response");
                log_error!(
                    "u8_token_by_uid: no token for uid (len={}), msg={}",
                    binding_uid.len(),
                    msg
                );
                AppError::AuthError {
                    message: format!(
                        "u8_token_by_uid failed for binding uid ({}). The account may not be bound \
                         to this channel: {}",
                        binding_uid, msg
                    ),
                }
            })?;

        log_debug!("u8_token_by_uid: SUCCESS (token_len={})", token.len());
        Ok(token.to_string())
    }

    /// OAuth grantï¼šhytoken â†’ sk_code
    async fn oauth_grant_to_sk_code(&self, hytoken: &str) -> Result<String, AppError> {
        let client = http_client::create_client();

        let start_time = std::time::Instant::now();
        let payload = serde_json::json!({
            "token": hytoken,
            "appCode": "4ca99fa6b56cc2ba",
            "type": 0
        });
        log_info!("=== HTTP REQUEST: OAuth Grant (Step 1) ===");
        log_info!("Method: POST");
        log_info!("URL: https://as.hypergryph.com/user/oauth2/v2/grant");

        let response = capture::send(
            &client,
            client
                .post("https://as.hypergryph.com/user/oauth2/v2/grant")
                .json(&payload),
        )
        .await
        .map_err(|e| AppError::network("Step 1 (OAuth grant) failed", &e))?;

        let elapsed = start_time.elapsed();
        let status = response.status();
        let resp_headers = response.headers().clone();

        let json: serde_json::Value = response.json().await.map_err(|e| AppError::AuthError {
            message: format!("Failed to parse OAuth response: {}", e),
        })?;

        log_info!("=== HTTP RESPONSE: OAuth Grant (Step 1) ===");
        log_info!("Status: {}", status);
        log_info!("Time: {:?}", elapsed);
        log_debug!("Response Headers:");
        for (name, value) in resp_headers.iter() {
            if let Ok(value_str) = value.to_str() {
                log_debug!("  {}: {}", name, value_str);
            }
        }
        if json.get("status").and_then(|v| v.as_i64()) != Some(0) {
            let msg = json
                .get("msg")
                .and_then(|v| v.as_str())
                .unwrap_or("Unknown error");
            return Err(AppError::AuthError {
                message: format!("OAuth grant failed: {}", msg),
            });
        }

        json.get("data")
            .and_then(|d| d.get("code"))
            .and_then(|c| c.as_str())
            .ok_or_else(|| AppError::AuthError {
                message: "Code not found in OAuth response".to_string(),
            })
            .map(|s| s.to_string())
    }

    /// 展平绑定列表里的游戏角色（终末地 + 明日方舟）
    ///
    /// 返回 [`GameRoleBinding`]（含 `game` / 渠道 uid / 服务器 / 昵称 / 等级）。
    /// 第一条记录的 `binding_uid` 是**换 u8token 必须的键** —— 同一个通行证下官服与
    /// B 服各有一条绑定记录、各有一个 uid，绝不能丢。
    ///
    /// 只保留 `app_code` 能识别的游戏：`endfield`（终末地）与 `arknights`（明日方舟）。
    /// 其余应用（未知 `app_code`）直接跳过，避免把不认识的角色混进列表。
    ///
    /// # ⚠️ 两个游戏的角色躺在不同层级
    ///
    /// - **终末地**：角色在 `bindingList[].roles[]` 里（每项有自己的 `roleId` / `serverId`）
    /// - **明日方舟**：`bindingList[].roles` 是**空数组**！角色信息就在 `bindingList`
    ///   这一层 —— `uid` 即角色标识（一个 uid = 一个角色，实测官服/B服各有独立 uid
    ///   且不会碰撞），`nickName` 是昵称，`channelMasterId` 对应服务器（1=官服 2=B服）
    ///
    /// 早先只遍历 `roles` 的写法会**完全漏掉明日方舟角色**（前端表现为「找不到可绑定的
    /// 明日方舟角色」），因此这里对明日方舟走单独分支：`roles` 非空就照常展开，
    /// 为空则用绑定条目本身合成一条。
    pub fn extract_game_roles(bindings: &[GameBinding]) -> Vec<GameRoleBinding> {
        let mut roles = Vec::new();

        for binding in bindings {
            let game = match binding.app_code.as_str() {
                GAME_ENDFIELD => GAME_ENDFIELD,
                GAME_ARKNIGHTS => GAME_ARKNIGHTS,
                other => {
                    log_debug!("extract_game_roles: skip unknown app_code '{}'", other);
                    continue;
                }
            };

            for role_info in &binding.binding_list {
                // 已被删除的渠道绑定不再提供角色
                if role_info.is_delete {
                    log_debug!(
                        "extract_game_roles: skip deleted binding for game={}, uid_len={}",
                        game,
                        role_info.uid.len()
                    );
                    continue;
                }

                // ---- 明日方舟：roles[] 为空，用绑定条目本身当角色 ----
                if game == GAME_ARKNIGHTS && role_info.roles.is_empty() {
                    if role_info.uid.is_empty() {
                        log_debug!("extract_game_roles: skip arknights binding without uid");
                        continue;
                    }
                    log_debug!(
                        "extract_game_roles: arknights binding uid={}, channel={}, nickname={:?}",
                        role_info.uid,
                        role_info.channel_name,
                        role_info.nick_name
                    );
                    roles.push(GameRoleBinding {
                        game: game.to_string(),
                        binding_uid: role_info.uid.clone(),
                        channel_master_id: role_info.channel_master_id.clone(),
                        channel_name: role_info.channel_name.clone(),
                        // 渠道主 ID 同时就是服务器标识：`resolveServerLabel` 认 "1"=官服 / "2"=B服
                        server_id: role_info.channel_master_id.clone(),
                        server_name: role_info.channel_name.clone(),
                        // ★ 明日方舟没有 roleId，**uid 即角色标识**。
                        // 已用真实账号验证 `player/info.status.uid == 绑定 uid`。
                        role_id: role_info.uid.clone(),
                        nickname: role_info.nick_name.clone(),
                        // 等级只能从 `player/info.status.level` 拿（绑定接口不给）
                        level: 0,
                    });
                    continue;
                }

                for role in &role_info.roles {
                    roles.push(GameRoleBinding {
                        game: game.to_string(),
                        binding_uid: role_info.uid.clone(),
                        channel_master_id: role_info.channel_master_id.clone(),
                        channel_name: role_info.channel_name.clone(),
                        server_id: role.server_id.clone(),
                        server_name: role.server_name.clone(),
                        role_id: role.role_id.clone(),
                        nickname: role.nickname.clone(),
                        level: role.level,
                    });
                }
            }
        }

        roles
    }
}

/// DES 3DES 加密函数（ECB 模式，Zero Padding）
fn des_encrypt_3des(key: &str, data: &str) -> Result<String, AppError> {
    // cipher 0.5：`BlockEncrypt` 更名 `BlockCipherEncrypt`，`encrypt_block_b2b`
    // 由 trait 方法变为固有方法（见 des 0.9）。
    use des::cipher::{BlockCipherEncrypt, KeyInit};
    use des::Des;

    let mut data_bytes = data.as_bytes().to_vec();

    // Zero Padding: 填充到8字节的倍数
    let pad_len = 8 - (data_bytes.len() % 8);
    if pad_len < 8 {
        data_bytes.extend(vec![0u8; pad_len]);
    }

    // 使用单 DES（与 Python 行为一致）
    let cipher = Des::new_from_slice(key.as_bytes()).map_err(|e| AppError::AuthError {
        message: format!("DES key error: {}", e),
    })?;

    let mut out = vec![0u8; data_bytes.len()];

    for i in (0..data_bytes.len()).step_by(8) {
        // cipher 0.5 的 Block 是 hybrid-array：&[u8] 不再直接 Into，需定长切片。
        let in_block: &[u8; 8] = (&data_bytes[i..i + 8]).try_into().expect("DES block size");
        let out_block: &mut [u8; 8] = (&mut out[i..i + 8]).try_into().expect("DES block size");
        cipher.encrypt_block_b2b(in_block.into(), out_block.into());
    }

    Ok(BASE64.encode(out))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn test_fetch_did_format() {
        // 创建一个临时的 ConfigService
        let config_service =
            std::sync::Arc::new(std::sync::Mutex::new(ConfigService::new().unwrap()));
        let service = SklandService::new(config_service);

        // 获取 dId
        let did = service.fetch_new_did().await.unwrap();

        // 验证 dId 格式
        assert!(did.starts_with("B"), "dId should start with 'B'");
        println!("Generated dId: {}", did);
        println!("dId length: {}", did.len());
        println!("dId ends with '==': {}", did.ends_with("=="));

        // dId 应该是以 == 结尾的 Base64 字符串
        assert!(did.ends_with("=="), "dId should end with '=='");
    }

    /// 抓包样本：`GET /web/v1/user` 响应体（节选自真实返回）
    const USER_INFO_RESPONSE: &str = r#"{
      "code": 0,
      "message": "OK",
      "timestamp": "1790924989",
      "data": {
        "user": {
          "id": "7345042541775",
          "nickname": "sciencekill",
          "profile": "",
          "avatarCode": 200092,
          "avatar": "https://bbs.hycdn.cn/image/2025/04/07/9638ca2e1ff259e6a9d39f856645e41e.png",
          "backgroundCode": 1,
          "isCreator": false,
          "status": 1,
          "operationStatus": 30,
          "identity": 1,
          "kind": 1,
          "latestIpLocation": "中国",
          "moderatorStatus": 4,
          "moderatorChangeTime": 0,
          "gender": 0,
          "birthday": "1267891200",
          "hgId": "1333697894290",
          "creatorIdentifiers": [],
          "scoreInfoList": [
            {
              "gameId": 1,
              "level": 1,
              "iconUrl": "https://bbs.hycdn.cn/asset/score/level-icon/Lv1.webp",
              "darkModeIconUrl": "",
              "checkedDays": 0,
              "score": 14,
              "gameName": "明日方舟",
              "levelUrl": "https://bbs.hycdn.cn/asset/score/level-name-thin/Lv1.webp"
            },
            {
              "gameId": 3,
              "level": 1,
              "iconUrl": "https://bbs.hycdn.cn/asset/score/level-icon/Lv1.webp",
              "darkModeIconUrl": "",
              "checkedDays": 0,
              "score": 138,
              "gameName": "明日方舟：终末地",
              "levelUrl": "https://bbs.hycdn.cn/asset/score/level-name-thin/Lv1.webp"
            }
          ],
          "pendant": {
            "id": 60,
            "iconUrl": "https://bbs.hycdn.cn/image/2026/01/14/f8123f455ec880c750efc0b93bdf5e00.webp",
            "title": "佩丽卡主题",
            "description": "参与森空岛明日方舟：终末地全球公测开启活动获取"
          },
          "showId": "7345042541775"
        },
        "userRts": {
          "liked": "0",
          "collect": "0",
          "comment": "1",
          "follow": "3",
          "fans": "0",
          "black": "0",
          "pub": "0"
        },
        "moderator": {
          "isModerator": false,
          "operations": [],
          "role": "ROLE_UNSPECIFIED",
          "since": "0",
          "status": 0,
          "gameOperations": {}
        },
        "pendant": {
          "id": 60,
          "iconUrl": "https://bbs.hycdn.cn/image/2026/01/14/f8123f455ec880c750efc0b93bdf5e00.webp",
          "title": "佩丽卡主题",
          "description": "参与森空岛明日方舟：终末地全球公测开启活动获取"
        },
        "background": {
          "id": 3,
          "url": "https://bbs.hycdn.cn/image/2024/12/27/f087e6b13b2d28815c70d8de0b004e1c.png",
          "resourceKind": 1
        },
        "userSanctionList": [],
        "userInfoApply": {
          "nickname": "",
          "profile": ""
        }
      }
    }"#;

    #[test]
    fn test_parse_user_info_response() {
        let json: serde_json::Value = serde_json::from_str(USER_INFO_RESPONSE).unwrap();
        let info = SklandService::parse_user_info_response(&json).unwrap();

        assert_eq!(info.id, "7345042541775");
        assert_eq!(info.nickname, "sciencekill");
        assert_eq!(info.show_id, "7345042541775");
        assert_eq!(info.avatar_code, 200092);
        assert_eq!(info.latest_ip_location, "中国");
        assert!(!info.is_creator);
        assert_eq!(info.score_info_list.len(), 2);
        assert_eq!(info.score_info_list[0].game_name, "明日方舟");
        assert_eq!(info.score_info_list[1].level, 1);
        assert_eq!(info.score_info_list[1].score, 138);
        assert_eq!(
            info.pendant.as_ref().map(|p| p.title.as_str()),
            Some("佩丽卡主题")
        );

        let stats = info.stats.expect("userRts should be parsed");
        assert_eq!(stats.follow, "3");
        assert_eq!(stats.comment, "1");
        assert_eq!(stats.published, "0");

        let background = info.background.expect("background should be parsed");
        assert_eq!(background.id, 3);
        assert_eq!(background.resource_kind, 1);
    }

    #[test]
    fn test_parse_user_info_response_requires_data_user() {
        let json: serde_json::Value = serde_json::json!({ "code": 0, "message": "OK" });
        assert!(SklandService::parse_user_info_response(&json).is_err());
    }

    /// 抓包样本：`GET /web/v1/game` 响应体（节选自真实返回）
    const GAME_LIST_RESPONSE: &str = r#"{
      "code": 0,
      "message": "OK",
      "data": {
        "list": [
          {
            "game": {
              "gameId": 1,
              "name": "明日方舟",
              "iconUrl": "https://bbs.hycdn.cn/asset/rhodes_island.png",
              "backgroundUrl": "https://bbs.hycdn.cn/asset/arknights_bg.png",
              "pcIconUrl": "https://bbs.hycdn.cn/asset/rhodes_island.png",
              "backgroundStyle": 1,
              "description": "明日方舟游戏相关讨论区",
              "checkinIcon": { "key": "gameId1" }
            },
            "cates": [{ "id": 14, "gameId": 1, "name": "推荐" }]
          },
          {
            "game": {
              "gameId": 3,
              "name": "明日方舟：终末地",
              "iconUrl": "https://bbs.hycdn.cn/asset/endfield.png",
              "backgroundUrl": "https://bbs.hycdn.cn/asset/endfield_bg.png",
              "backgroundStyle": 1
            },
            "cates": []
          }
        ],
        "homeTabs": [{ "name": "关注", "kind": "FOLLOW" }]
      }
    }"#;

    #[test]
    fn test_parse_game_list_response() {
        let json: serde_json::Value = serde_json::from_str(GAME_LIST_RESPONSE).unwrap();
        let games = SklandService::parse_game_list_response(&json).unwrap();

        assert_eq!(games.len(), 2);
        assert_eq!(games[0].game_id, 1);
        assert_eq!(games[0].name, "明日方舟");
        assert_eq!(
            games[0].icon_url,
            "https://bbs.hycdn.cn/asset/rhodes_island.png"
        );
        assert_eq!(games[1].game_id, 3);
        assert_eq!(games[1].name, "明日方舟：终末地");
        assert_eq!(games[1].icon_url, "https://bbs.hycdn.cn/asset/endfield.png");
    }

    #[test]
    fn test_parse_game_list_response_requires_data_list() {
        let json: serde_json::Value = serde_json::json!({ "code": 0, "data": {} });
        assert!(SklandService::parse_game_list_response(&json).is_err());
    }

    /// 绑定列表样本（**结构照真实返回**）：一个通行证同时绑定了终末地与明日方舟。
    ///
    /// ⚠️ 关键差异：**明日方舟的 `roles` 是空数组**，角色信息在 `bindingList` 这一层
    /// （`uid` / `nickName` / `channelMasterId`）；终末地才把角色放进 `roles[]`。
    const BINDING_RESPONSE: &str = r#"{
      "code": 0,
      "message": "OK",
      "timestamp": "1790924989",
      "data": {
        "list": [
          {
            "appCode": "arknights",
            "appName": "明日方舟",
            "bindingList": [
              {
                "uid": "700000011",
                "isOfficial": false,
                "isDefault": true,
                "channelMasterId": "2",
                "channelName": "bilibili服",
                "nickName": "Doctor#1234",
                "isDelete": false,
                "gameName": "明日方舟",
                "gameId": 1,
                "roles": [],
                "defaultRole": null
              },
              {
                "uid": "700000022",
                "isOfficial": true,
                "isDefault": false,
                "channelMasterId": "1",
                "channelName": "官服",
                "nickName": "Doctor#1234",
                "isDelete": false,
                "gameName": "明日方舟",
                "gameId": 1,
                "roles": [],
                "defaultRole": null
              },
              {
                "uid": "700000033",
                "isOfficial": false,
                "isDefault": false,
                "channelMasterId": "2",
                "channelName": "bilibili服",
                "nickName": "Doctor#1234",
                "isDelete": true,
                "gameName": "明日方舟",
                "gameId": 1,
                "roles": [],
                "defaultRole": null
              }
            ],
            "defaultUid": "700000022"
          },
          {
            "appCode": "endfield",
            "appName": "明日方舟：终末地",
            "bindingList": [
              {
                "uid": "3000000000000000",
                "isOfficial": true,
                "isDefault": true,
                "channelMasterId": "1",
                "channelName": "官服",
                "nickName": "",
                "isDelete": false,
                "gameName": "明日方舟：终末地",
                "gameId": 3,
                "roles": [
                  {
                    "serverId": "1",
                    "roleId": "20000000001",
                    "nickname": "管理员",
                    "level": 42,
                    "isDefault": true,
                    "isBanned": false,
                    "serverType": "cn",
                    "serverName": "国服"
                  }
                ],
                "defaultRole": null
              }
            ],
            "defaultUid": "3000000000000000"
          }
        ],
        "serverDefaultBinding": {}
      }
    }"#;

    #[test]
    fn test_extract_game_roles_covers_both_games() {
        let bindings: crate::models::role::BindingResponse =
            serde_json::from_str(BINDING_RESPONSE).unwrap();
        let roles = SklandService::extract_game_roles(&bindings.data.list);

        // 终末地 1 个（走 roles[]）+ 明日方舟 2 个（走 bindingList 层，已删渠道被跳过）
        assert_eq!(roles.len(), 3, "roles={:?}", roles);

        // ---- 终末地：角色来自 roles[] ----
        let endfield = roles.iter().find(|r| r.game == GAME_ENDFIELD).unwrap();
        assert_eq!(endfield.role_id, "20000000001");
        assert_eq!(endfield.nickname, "管理员");
        assert_eq!(endfield.level, 42);
        assert_eq!(endfield.server_id, "1");
        assert_eq!(endfield.binding_uid, "3000000000000000");

        // ---- 明日方舟：roles 为空，角色标识就是 uid ----
        let ak_roles: Vec<_> = roles.iter().filter(|r| r.game == GAME_ARKNIGHTS).collect();
        assert_eq!(
            ak_roles.len(),
            2,
            "明日方舟角色没被识别出来: {:?}",
            ak_roles
        );

        let official = ak_roles
            .iter()
            .find(|r| r.channel_master_id == "1")
            .expect("缺少官服角色");
        assert_eq!(official.binding_uid, "700000022");
        // ★ 没有 roleId，uid 即角色标识（`player/info` 靠它寻址）
        assert_eq!(official.role_id, "700000022");
        assert_eq!(official.nickname, "Doctor#1234");
        // 等级只能由 player/info 补，绑定接口不给
        assert_eq!(official.level, 0);
        // 渠道主 ID 同时作为 server_id，前端 resolveServerLabel 认 "1"=官服
        assert_eq!(official.server_id, "1");
        assert_eq!(official.server_name, "官服");

        let bilibili = ak_roles
            .iter()
            .find(|r| r.channel_master_id == "2")
            .expect("缺少 B 服角色");
        assert_eq!(bilibili.binding_uid, "700000011");
        assert_eq!(bilibili.role_id, "700000011");
        assert_eq!(bilibili.server_id, "2");

        // 已删渠道（uid 700000033）必须被跳过
        assert!(
            !ak_roles.iter().any(|r| r.role_id == "700000033"),
            "isDelete=true 的渠道绑定不应产出角色"
        );
    }

    #[test]
    fn test_extract_game_roles_arknights_with_roles_still_works() {
        // 万一将来接口改成把明日方舟角色放进 roles[]，也要能正常展开（向前兼容）：
        // roles 非空时走通用分支，roleId 取 roles 里的值而不是 uid。
        let json = r#"{
          "code": 0,
          "message": "OK",
          "timestamp": "1790924989",
          "data": {
            "list": [
              {
                "appCode": "arknights",
                "appName": "明日方舟",
                "bindingList": [
                  {
                    "uid": "700000022",
                    "isOfficial": true,
                    "isDefault": true,
                    "channelMasterId": "1",
                    "channelName": "官服",
                    "nickName": "Doctor#1234",
                    "isDelete": false,
                    "gameName": "明日方舟",
                    "gameId": 1,
                    "roles": [
                      {
                        "serverId": "1",
                        "roleId": "10000000001",
                        "nickname": "刀客塔",
                        "level": 120,
                        "isDefault": true,
                        "isBanned": false,
                        "serverType": "cn",
                        "serverName": "官服"
                      }
                    ],
                    "defaultRole": null
                  }
                ],
                "defaultUid": "700000022"
              }
            ],
            "serverDefaultBinding": {}
          }
        }"#;
        let bindings: crate::models::role::BindingResponse = serde_json::from_str(json).unwrap();
        let roles = SklandService::extract_game_roles(&bindings.data.list);

        assert_eq!(roles.len(), 1);
        let official = &roles[0];
        assert_eq!(official.game, GAME_ARKNIGHTS);
        assert_eq!(official.role_id, "10000000001");
        assert_eq!(official.nickname, "刀客塔");
        assert_eq!(official.level, 120);
        assert_eq!(official.binding_uid, "700000022");
    }

    #[test]
    fn test_extract_game_roles_skips_unknown_app() {
        let bindings: crate::models::role::BindingResponse = serde_json::from_str(
            r#"{
              "code": 0,
              "message": "OK",
              "timestamp": "1790924989",
              "data": {
                "list": [
                  {
                    "appCode": "unknown_game",
                    "appName": "未知游戏",
                    "bindingList": [
                      {
                        "uid": "1",
                        "isOfficial": true,
                        "isDefault": true,
                        "channelMasterId": "1",
                        "channelName": "官服",
                        "nickName": "x",
                        "isDelete": false,
                        "gameName": "未知游戏",
                        "gameId": 99,
                        "roles": [
                          {
                            "serverId": "1",
                            "roleId": "9",
                            "nickname": "y",
                            "level": 1,
                            "isDefault": false,
                            "isBanned": false,
                            "serverType": "cn",
                            "serverName": "官服"
                          }
                        ],
                        "defaultRole": null
                      }
                    ],
                    "defaultUid": "1"
                  }
                ],
                "serverDefaultBinding": {}
              }
            }"#,
        )
        .unwrap();

        assert!(SklandService::extract_game_roles(&bindings.data.list).is_empty());
    }
}
