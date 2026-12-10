//! 森空岛 CDN 的**媒体代理协议**（`skland-media://`）。
//!
//! # 为什么需要它
//!
//! 森空岛的视频是 HLS（`skland-vod.hycdn.cn/…/xxx.m3u8?auth_key=…`），
//! 而 hls.js 是用 **XHR** 拉取 m3u8 与分片的。实测该 CDN 的 CORS 策略：
//!
//! | 请求 Origin | 响应 `Access-Control-Allow-Origin` |
//! |---|---|
//! | `http://tauri.localhost`（本应用 WebView） | **无** |
//! | `https://game.skland.com` | `https://game.skland.com` |
//!
//! 也就是说它只放行自家站点。WebView 里直接 `hls.loadSource(https://…)`
//! 会被浏览器按同源策略拦掉 —— 表现就是「视频加载出错」。
//! `<img>` 不受此限（图片不是 XHR 取的，走的是 no-cors 资源加载），
//! 所以图片能显示、视频不能，这个差异正是根因。
//!
//! 解决办法：把媒体请求转给 Rust 侧发出（没有同源限制），再通过注册一个
//! 自定义协议交给 WebView。协议里的 **m3u8 清单**还要把里面的分片/密钥 URL
//! 重写成同样的协议，否则分片仍会走原域名、重新被 CORS 拦住。
//!
//! # URL 形态（曾经踩过的坑）
//!
//! WebView2 不支持非标准协议，wry 会把自定义协议**包装成 http**：
//! Windows / Android 上真实形态是 `http://<scheme>.localhost/<path>`，
//! macOS / Linux(WebKitGTK) 才是 `<scheme>://localhost/<path>`。
//! 所以前端必须按平台拼出对应的 URL（见 [`proxy_url`]）—— 写成
//! `skland-media://fetch?u=…` 时 WebView2 根本不拦截，请求直接失败，
//! 连这里的日志都打不出来，表现就是「视频一直不播」。
//!
//! # 安全
//!
//! 只允许代理到**白名单域名**（`bbs.hycdn.cn` / `skland-vod.hycdn.cn` 等），
//! 且只允许 http(s)。否则这个协议会变成一个开放的 SSRF 入口。

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use tauri::http::{header, Response, StatusCode};
use tauri::{Runtime, UriSchemeContext};

/// 允许代理的 CDN 域名（精确匹配 host）。
const ALLOWED_HOSTS: &[&str] = &[
    "skland-vod.hycdn.cn",
    "bbs.hycdn.cn",
    "zonai.skland.com",
];

/// 代理协议名。Windows 上以 `http://<scheme>.localhost/` 形式暴露。
pub const MEDIA_SCHEME: &str = "skland-media";

/* ---------------------------------------------------------------------------
 * 内存缓存
 *
 * # 为什么要缓存
 *
 * hls.js 的缓冲只有几十秒；视频 `loop` 播放、用户来回拖进度条、或者退出详情
 * 再点开同一条内容时，同一批分片会被**反复重新请求**。每次请求都要
 * 走一趟「WebView → 自定义协议 → Rust → reqwest → CDN」，视频帖的观感就是
 * 「拖回去又卡一下」。
 *
 * 尤其在弱网/CDN 抖动时，重取分片会直接失败 —— 播放器拿到空 body 就报
 * fatal，回退到封面，看起来像「视频挂了」。
 *
 * # 缓存什么、缓存多久
 *
 * - **m3u8 清单**：体积小（几 KB），但每次都要拉取 + 重写所有 URI。缓存
 *   60 秒；单条视频的清单在播放期间不会变，够用。
 * - **分片（.ts / .m4s / key）**：体积大，只缓存 ≤ 2MB 的单次响应，
 *   总上限 48MB，LRU 淘汰。TTL 120 秒 —— 覆盖一次循环播放与拖动，
 *   又不至于长期占着内存。
 *
 * 键是 `目标 URL + Range`。带 `auth_key` 的地址天然按签名区分：换了签名就是
 * 新键，不会读到过期内容。
 * ------------------------------------------------------------------------- */

/// 分片缓存总字节上限。
const SEGMENT_CACHE_MAX_BYTES: usize = 48 * 1024 * 1024;
/// 单个响应超过这个大小就不进缓存（大分片缓存的价值低于它占的内存）。
const SEGMENT_CACHE_MAX_ENTRY: usize = 2 * 1024 * 1024;
/// 分片缓存 TTL。
const SEGMENT_TTL: Duration = Duration::from_secs(120);
/// 清单缓存 TTL。
const PLAYLIST_TTL: Duration = Duration::from_secs(60);

struct CacheEntry {
    body: Vec<u8>,
    content_type: String,
    status: u16,
    /*
     * 206 响应必须把 `Content-Range` 一起回放。
     *
     * 只缓存 body 而丢掉这个头，命中缓存时播放器会拿到一段「长度对不上」的
     * 数据 —— 表现为命中缓存的那次拖动直接失败，看起来像「缓存反而把播放弄坏了」。
     */
    content_range: Option<String>,
    expires_at: Instant,
}

/// 极简 LRU：`HashMap` + 访问序号。
///
/// 不用 `lru` crate 是为了不新增依赖 —— 这里的规模（最多几十 MB、几十个条目）
/// 完全不需要真正的双向链表，每次访问同步一下 `tick` 就够。
///
/// `max_bytes` 是字段而不是直接读常量：测试要能用小上限验证淘汰，
/// 生产构造时给 [`SEGMENT_CACHE_MAX_BYTES`]。
struct MediaCache {
    entries: HashMap<String, CacheEntry>,
    /// 键 → 最近访问序号
    ticks: HashMap<String, u64>,
    tick: u64,
    total_bytes: usize,
    max_bytes: usize,
}

impl MediaCache {
    fn new(max_bytes: usize) -> Self {
        Self {
            entries: HashMap::new(),
            ticks: HashMap::new(),
            tick: 0,
            total_bytes: 0,
            max_bytes,
        }
    }

    fn get(&mut self, key: &str) -> Option<&CacheEntry> {
        let now = Instant::now();
        let expired = self
            .entries
            .get(key)
            .map(|entry| entry.expires_at <= now)
            .unwrap_or(false);
        if expired {
            self.remove(key);
            return None;
        }
        if !self.entries.contains_key(key) {
            return None;
        }
        self.tick += 1;
        self.ticks.insert(key.to_string(), self.tick);
        self.entries.get(key)
    }

    fn put(&mut self, key: String, entry: CacheEntry) {
        if entry.body.len() > SEGMENT_CACHE_MAX_ENTRY {
            return;
        }
        self.remove(&key);
        self.total_bytes += entry.body.len();
        self.tick += 1;
        self.ticks.insert(key.clone(), self.tick);
        self.entries.insert(key, entry);
        self.evict_to_fit();
    }

    fn remove(&mut self, key: &str) {
        if let Some(entry) = self.entries.remove(key) {
            self.total_bytes = self.total_bytes.saturating_sub(entry.body.len());
        }
        self.ticks.remove(key);
    }

    /// 超限时按访问序号淘汰最旧的，直到装得下。
    fn evict_to_fit(&mut self) {
        while self.total_bytes > self.max_bytes && !self.entries.is_empty() {
            let Some(oldest_key) = self
                .ticks
                .iter()
                .min_by_key(|(_, tick)| **tick)
                .map(|(key, _)| key.clone())
            else {
                break;
            };
            self.remove(&oldest_key);
        }
    }
}

fn cache() -> &'static Mutex<MediaCache> {
    static CACHE: OnceLock<Mutex<MediaCache>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(MediaCache::new(SEGMENT_CACHE_MAX_BYTES)))
}

/// 缓存 `GET` 一次（命中则带出 body / content-type / content-range / status）。
fn cache_get(key: &str) -> Option<(Vec<u8>, String, Option<String>, u16)> {
    let mut guard = cache().lock().ok()?;
    guard.get(key).map(|entry| {
        (
            entry.body.clone(),
            entry.content_type.clone(),
            entry.content_range.clone(),
            entry.status,
        )
    })
}

/// 写入缓存。`ttl` 决定这类响应的存活时间。
fn cache_put(
    key: String,
    body: Vec<u8>,
    content_type: String,
    content_range: Option<String>,
    status: u16,
    ttl: Duration,
) {
    let Ok(mut guard) = cache().lock() else {
        return;
    };
    guard.put(
        key,
        CacheEntry {
            body,
            content_type,
            content_range,
            status,
            expires_at: Instant::now() + ttl,
        },
    );
}

/// 该目标平台是否走 `<scheme>.localhost` 这一层 http 包装。
///
/// wry 只在 **Windows / Android** 上把自定义协议改写成
/// `http(s)://<scheme>.localhost/...`（WebView2 不支持非标准协议，
/// 见 `custom_protocol_workaround`）；在 macOS / Linux(WebKitGTK) 上
/// 协议本身就是 `skland-media://localhost/...`。
///
/// ⚠️ 拼错的后果是**请求根本到不了这里**：WebView2 只拦截 `http://…localhost`
/// 形态的 URL，`skland-media://fetch?u=` 会被当成未知协议直接失败 ——
/// 表现就是「代理没生效、视频依旧不播，而且日志里连一条 [media-proxy] 都没有」。
fn uses_localhost_wrapper() -> bool {
    cfg!(any(target_os = "windows", target_os = "android"))
}

/// 构造一个代理 URL：`http://skland-media.localhost/fetch?u=<urlencoded>`（Windows/Android）
/// 或 `skland-media://localhost/fetch?u=<urlencoded>`（macOS/Linux）。
///
/// 用**查询参数**而不是把 URL 拼进 path，避免 path 里的 `://`、`?`
/// 被 WebView 或 hls.js 二次转义后对不上。
pub fn proxy_url(original: &str) -> String {
    let encoded = urlencoding::encode(original);
    if uses_localhost_wrapper() {
        format!("http://{MEDIA_SCHEME}.localhost/fetch?u={encoded}")
    } else {
        format!("{MEDIA_SCHEME}://localhost/fetch?u={encoded}")
    }
}

/// 是否为本站可代理的 URL。
fn is_allowed(raw: &str) -> bool {
    let Ok(parsed) = url::Url::parse(raw) else {
        return false;
    };
    if !matches!(parsed.scheme(), "http" | "https") {
        return false;
    }
    matches!(parsed.host_str(), Some(host) if ALLOWED_HOSTS.contains(&host))
}

/// 把 m3u8 清单里的相对/绝对地址改写成代理地址。
///
/// HLS 清单里会出现三类行：
/// - `#EXT-X-KEY:…URI="https://…"`（AES 密钥）
/// - `#EXT-X-MAP:…URI="https://…"`（初始化段）
/// - 裸 URI 行（分片 `.ts` / 子清单）
///
/// 分片通常是**相对路径**，必须基于清单的最终 URL 解析成绝对地址，
/// 否则拿到的相对地址没法再判断域名。
fn rewrite_playlist(text: &str, base: &url::Url) -> String {
    let mut out = String::with_capacity(text.len() + 256);

    for line in text.lines() {
        let trimmed = line.trim();

        // 空行 / 普通标签：原样（但 URI="…" 标签要处理）
        if let Some(uri_start) = trimmed.find("URI=\"") {
            if trimmed.starts_with("#EXT-X-KEY") || trimmed.starts_with("#EXT-X-MAP") {
                let after = &trimmed[uri_start + 5..];
                if let Some(end) = after.find('"') {
                    let uri = &after[..end];
                    let abs = base.join(uri).map(|u| u.to_string()).unwrap_or_else(|_| uri.to_string());
                    let replaced = format!(
                        "{}{}{}",
                        &trimmed[..uri_start + 5],
                        proxy_url(&abs),
                        &after[end..]
                    );
                    out.push_str(&replaced);
                    out.push('\n');
                    continue;
                }
            }
        }

        if trimmed.is_empty() || trimmed.starts_with('#') {
            out.push_str(line);
            out.push('\n');
            continue;
        }

        // 裸 URI 行：分片 / 子清单
        let abs = base
            .join(trimmed)
            .map(|u| u.to_string())
            .unwrap_or_else(|_| trimmed.to_string());
        out.push_str(&proxy_url(&abs));
        out.push('\n');
    }

    out
}

/// 注册 `skland-media://` 协议。
pub fn register<R: Runtime>(builder: tauri::Builder<R>) -> tauri::Builder<R> {
    builder.register_asynchronous_uri_scheme_protocol(
        MEDIA_SCHEME,
        |_ctx: UriSchemeContext<'_, R>, request, responder| {
            let uri = request.uri().to_string();
            // 播放器会带 `Range` 来拖进度条；`<video>` 也靠它做分片缓冲。
            // 不透传的话，Rust 侧只能整段拉回来，拖进度会退回从头下载。
            let range = request
                .headers()
                .get(header::RANGE)
                .and_then(|value| value.to_str().ok())
                .map(|value| value.to_string());
            tauri::async_runtime::spawn(async move {
                let (status, headers, body) = handle(&uri, range.as_deref()).await;
                let mut builder = Response::builder().status(status);
                for (name, value) in headers {
                    builder = builder.header(name, value);
                }
                let response = builder.body(body).unwrap_or_else(|_| {
                    Response::builder()
                        .status(StatusCode::INTERNAL_SERVER_ERROR)
                        .body(Vec::new())
                        .unwrap()
                });
                responder.respond(response);
            });
        },
    )
}

/// 从代理 URL 里取出目标地址（`?u=<urlencoded>`）。
///
/// 不走 `split("u=")` 这种字符串找法：目标 URL 本身经编码后虽然不会出现
/// 字面量 `u=`，但 `localhost`、scheme 名之类的前缀里一旦有 `u=` 就会截错。
/// 这里按真正的 URL 结构取查询参数。
fn extract_target(uri: &str) -> Option<String> {
    let parsed = url::Url::parse(uri).ok()?;
    parsed
        .query_pairs()
        .find(|(key, _)| key == "u")
        .map(|(_, value)| value.into_owned())
        .filter(|value| !value.is_empty())
}

/// 处理一次代理请求，返回 (状态码, 响应头, 响应体)。
async fn handle(
    uri: &str,
    range: Option<&str>,
) -> (StatusCode, Vec<(&'static str, String)>, Vec<u8>) {
    // uri 形如 `http://skland-media.localhost/fetch?u=…`（Windows/Android）
    // 或 `skland-media://localhost/fetch?u=…`（macOS/Linux）。
    let Some(target) = extract_target(uri) else {
        crate::log_warn!("[media-proxy] request without a target url: {}", uri);
        return (StatusCode::BAD_REQUEST, vec![], Vec::new());
    };

    if !is_allowed(&target) {
        crate::log_warn!("[media-proxy] blocked non-whitelisted url: {}", target);
        return (StatusCode::FORBIDDEN, vec![], Vec::new());
    }

    /*
     * 缓存键 = 目标 URL + Range。
     *
     * 带 `Range` 的请求和被浏览器整段拉取的请求是不同的字节序列，不能共用一个
     * 键 —— 混了会让播放器拿到一段「看起来长度不对」的数据而报错。
     */
    let cache_key = format!("{}\u{1}{}", target, range.unwrap_or(""));

    if let Some((body, content_type, content_range, status)) = cache_get(&cache_key) {
        crate::log_debug!("[media-proxy] cache hit {}", target);
        let status = StatusCode::from_u16(status).unwrap_or(StatusCode::OK);
        let mut out_headers = cors_headers();
        out_headers.push(("Content-Type", content_type));
        out_headers.push(("Content-Length", body.len().to_string()));
        // 206 必须回放 Content-Range，否则播放器认为这段数据的偏移不对
        if let Some(content_range) = content_range {
            out_headers.push(("Content-Range", content_range));
            out_headers.push(("Accept-Ranges", "bytes".to_string()));
        }
        return (status, out_headers, body);
    }

    let client = crate::utils::http_client::create_client();
    let mut request = client
        .get(&target)
        .header("Referer", "https://game.skland.com/")
        // CDN 只放行自家 Origin；带上它，服务端才会当成正常播放请求
        .header("Origin", "https://game.skland.com");
    if let Some(range) = range {
        request = request.header(header::RANGE, range);
    }

    let response = match request.send().await {
        Ok(r) => r,
        Err(error) => {
            crate::log_warn!("[media-proxy] fetch failed {}: {}", target, error);
            return (StatusCode::BAD_GATEWAY, vec![], Vec::new());
        }
    };

    let status = StatusCode::from_u16(response.status().as_u16())
        .unwrap_or(StatusCode::BAD_GATEWAY);

    let content_type = response
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("application/octet-stream")
        .to_string();

    let is_playlist = content_type.contains("mpegurl")
        || target.split('?').next().unwrap_or("").ends_with(".m3u8");

    // 206 的 Content-Range 要同时用于响应和缓存回放
    let upstream_content_range = response
        .headers()
        .get(header::CONTENT_RANGE)
        .and_then(|v| v.to_str().ok())
        .map(|v| v.to_string());

    // 其余分片/密钥：原样透传字节，加 CORS 头让 hls.js 能读
    let mut out_headers = cors_headers();

    // 透传上游的分段相关头（206 的关键）
    for name in [
        header::CONTENT_RANGE,
        header::ACCEPT_RANGES,
        header::CONTENT_LENGTH,
    ] {
        if let Some(value) = response.headers().get(&name).and_then(|v| v.to_str().ok()) {
            if name == header::CONTENT_RANGE {
                out_headers.push(("Content-Range", value.to_string()));
            } else if name == header::ACCEPT_RANGES {
                out_headers.push(("Accept-Ranges", value.to_string()));
            } else {
                out_headers.push(("Content-Length", value.to_string()));
            }
        }
    }

    if is_playlist {
        let bytes = match response.bytes().await {
            Ok(b) => b,
            Err(_) => return (StatusCode::BAD_GATEWAY, vec![], Vec::new()),
        };
        let text = String::from_utf8_lossy(&bytes).into_owned();
        let base = url::Url::parse(&target).ok();
        let rewritten = match base {
            Some(base) => rewrite_playlist(&text, &base),
            None => text,
        };

        let body = rewritten.into_bytes();
        out_headers.push((
            "Content-Type",
            "application/vnd.apple.mpegurl".to_string(),
        ));
        // 清单被重写过，上游的 Content-Length 已经不对，必须用新的长度。
        out_headers.retain(|(name, _)| *name != "Content-Length");
        out_headers.push(("Content-Length", body.len().to_string()));
        // 清单只缓存 60s：它很小但每次都要重写全部 URI，而播放期间内容不变。
        cache_put(
            cache_key,
            body.clone(),
            "application/vnd.apple.mpegurl".to_string(),
            // 清单不走 Range，景深里没有 Content-Range
            None,
            status.as_u16(),
            PLAYLIST_TTL,
        );
        (status, out_headers, body)
    } else {
        let body = match response.bytes().await {
            Ok(b) => b.to_vec(),
            Err(_) => return (StatusCode::BAD_GATEWAY, vec![], Vec::new()),
        };
        out_headers.push(("Content-Type", content_type.clone()));
        // 分片进缓存：loop 播放、拖进度条、重开详情都靠它少跑几趟 CDN。
        // 只缓存 200/206 —— 4xx/5xx 缓存下来会让播放器一直拿着错误响应。
        if status == StatusCode::OK || status == StatusCode::PARTIAL_CONTENT {
            cache_put(
                cache_key,
                body.clone(),
                content_type,
                upstream_content_range,
                status.as_u16(),
                SEGMENT_TTL,
            );
        }
        (status, out_headers, body)
    }
}

/// HLS 播放地址是否需要经代理。
///
/// 图片走 `<img>`（no-cors）不需要；只有 XHR 拉取的 m3u8/分片需要。
pub fn needs_proxy(url: &str) -> bool {
    is_allowed(url)
}

/// 代理响应必备的 CORS 头。
///
/// `<video>` 拖进度条 / 按 Range 取分片时，WebView 要求服务端显式声明这几个
/// 头，并且 206 响应必须带回 `Content-Range`，否则会直接报错放弃播放。
fn cors_headers() -> Vec<(&'static str, String)> {
    vec![
        ("Access-Control-Allow-Origin", "*".to_string()),
        ("Access-Control-Allow-Headers", "*".to_string()),
        (
            "Access-Control-Allow-Methods",
            "GET, HEAD, OPTIONS".to_string(),
        ),
        (
            "Access-Control-Expose-Headers",
            "Content-Length, Content-Range, Accept-Ranges".to_string(),
        ),
    ]
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 缓存命中要带回 body 与 content-type；过期后必须读不到。
    #[test]
    fn media_cache_returns_entries_until_expiry() {
        let mut cache = MediaCache::new(SEGMENT_CACHE_MAX_BYTES);
        cache.put(
            "k".to_string(),
            CacheEntry {
                body: b"abc".to_vec(),
                content_type: "video/mp2t".to_string(),
                content_range: None,
                status: 200,
                expires_at: Instant::now() + Duration::from_secs(60),
            },
        );
        let hit = cache.get("k").expect("未过期应命中");
        assert_eq!(hit.body, b"abc");
        assert_eq!(hit.content_type, "video/mp2t");

        cache.put(
            "expired".to_string(),
            CacheEntry {
                body: b"x".to_vec(),
                content_type: "video/mp2t".to_string(),
                content_range: None,
                status: 200,
                expires_at: Instant::now() - Duration::from_secs(1),
            },
        );
        assert!(cache.get("expired").is_none(), "过期条目必须驱逐");
        // 过期驱逐也要把字节数扣回去，否则总量只增不减
        assert_eq!(cache.total_bytes, 3);
    }

    /// 超过总量上限时淘汰最久未访问的条目，并且总量不能为负/虚高。
    #[test]
    fn media_cache_evicts_least_recently_used() {
        // 用 4KB 上限 + 1KB 分片：上限比单条大，才真的走到淘汰逻辑
        let mut cache = MediaCache::new(4096);
        let chunk = vec![0u8; 1024];
        for index in 0..5 {
            cache.put(
                format!("k{index}"),
                CacheEntry {
                    body: chunk.clone(),
                    content_type: "video/mp2t".to_string(),
                    content_range: None,
                    status: 200,
                    expires_at: Instant::now() + Duration::from_secs(60),
                },
            );
        }
        assert!(
            cache.total_bytes <= 4096,
            "总量必须被压在 4096 以内，实际 {}",
            cache.total_bytes
        );
        // 最早写进去的 k0 应该是第一个被淘汰的
        assert!(cache.get("k0").is_none(), "最久未使用的条目应先被淘汰");
        assert!(cache.get("k4").is_some(), "最新写入的条目应保留");
    }

    /// 单个超大分片直接不缓存 —— 缓存它的收益低于它占的内存。
    #[test]
    fn media_cache_skips_oversized_entries() {
        let mut cache = MediaCache::new(SEGMENT_CACHE_MAX_BYTES);
        cache.put(
            "big".to_string(),
            CacheEntry {
                body: vec![0u8; SEGMENT_CACHE_MAX_ENTRY + 1],
                content_type: "video/mp2t".to_string(),
                content_range: None,
                status: 200,
                expires_at: Instant::now() + Duration::from_secs(60),
            },
        );
        assert!(cache.get("big").is_none());
        assert_eq!(cache.total_bytes, 0);
    }

    #[test]
    fn allows_only_whitelisted_hosts() {
        assert!(is_allowed("https://skland-vod.hycdn.cn/a/b.m3u8"));
        assert!(is_allowed("https://bbs.hycdn.cn/img.webp"));
        assert!(!is_allowed("https://evil.example.com/x"));
        assert!(!is_allowed("file:///etc/passwd"));
        assert!(!is_allowed("http://127.0.0.1:8080/x"));
        assert!(!is_allowed("not a url"));
    }

    #[test]
    fn proxy_url_roundtrips() {
        let original = "https://skland-vod.hycdn.cn/a/x.m3u8?auth_key=1-2-3";
        let proxied = proxy_url(original);
        // 必须是 WebView2/Android WebView 真的会拦截的那种形态：
        // Windows/Android 是 `http://<scheme>.localhost/…`，其余平台是 `<scheme>://localhost/…`
        if cfg!(any(target_os = "windows", target_os = "android")) {
            assert!(
                proxied.starts_with("http://skland-media.localhost/fetch?u="),
                "代理 URL 形态不对，WebView 不会拦截这条路: {proxied}"
            );
        } else {
            assert!(
                proxied.starts_with("skland-media://localhost/fetch?u="),
                "代理 URL 形态不对: {proxied}"
            );
        }
        let decoded = urlencoding::decode(proxied.split("u=").nth(1).unwrap())
            .unwrap()
            .into_owned();
        assert_eq!(decoded, original);
    }

    /// 分片是相对路径，必须基于清单 URL 解析后再代理。
    #[test]
    fn rewrites_relative_segments_and_keys() {
        let base = url::Url::parse(
            "https://skland-vod.hycdn.cn/abc/def-hd.m3u8?auth_key=111-222-0-333",
        )
        .unwrap();
        let playlist = concat!(
            "#EXTM3U\n",
            "#EXT-X-VERSION:3\n",
            "#EXT-X-KEY:METHOD=AES-128,URI=\"https://skland-vod.hycdn.cn/abc/key.bin\"\n",
            "#EXTINF:9.0,\n",
            "seg-1.ts\n",
            "#EXTINF:9.0,\n",
            "/absolute/path/seg-2.ts\n",
            "#EXT-X-ENDLIST\n",
        );

        let out = rewrite_playlist(playlist, &base);

        // 标签行保留，但 URI 被代理。前缀随平台不同（见 proxy_url），
        // 这里只钉「被改写成了同一条代理前缀」这件事。
        let prefix = proxy_url("https://skland-vod.hycdn.cn/probe");
        let prefix = prefix.split("?u=").next().unwrap().to_string();
        assert!(out.contains("#EXT-X-VERSION:3"));
        assert!(
            out.contains(&format!("URI=\"{prefix}?u=")),
            "清单里的密钥地址没有被代理\n{out}"
        );
        // 相对分片解析成绝对并被代理
        assert!(out.contains("seg-1.ts"));
        assert_eq!(
            out.matches(&format!("{prefix}?u=")).count(),
            3,
            "key + 2 个分片都应被代理\n{out}"
        );
        // 注释与结束标记原样
        assert!(out.contains("#EXT-X-ENDLIST"));
    }

    #[test]
    fn leaves_plain_lines_untouched() {
        let base = url::Url::parse("https://skland-vod.hycdn.cn/a/x.m3u8").unwrap();
        let out = rewrite_playlist("#EXTM3U\n", &base);
        assert_eq!(out.trim(), "#EXTM3U");
    }

    /// 目标地址必须按查询参数取，不能靠字符串 `u=` 截断。
    #[test]
    fn extracts_target_from_proxy_uri() {
        let original = "https://skland-vod.hycdn.cn/a/x.m3u8?auth_key=1-2-3";
        let proxied = proxy_url(original);
        assert_eq!(extract_target(&proxied).as_deref(), Some(original));

        // 没有 u 参数 → None（不能 panic，也不能把整串当目标）
        assert_eq!(extract_target("http://skland-media.localhost/fetch"), None);
        assert_eq!(
            extract_target("http://skland-media.localhost/fetch?u="),
            None
        );
    }
}
