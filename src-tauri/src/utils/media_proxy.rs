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

    // 其余分片/密钥：原样透传字节，加 CORS 头让 hls.js 能读
    let mut out_headers: Vec<(&'static str, String)> = vec![
        ("Access-Control-Allow-Origin", "*".to_string()),
        ("Access-Control-Allow-Headers", "*".to_string()),
        // `<video>` 拖进度条 / 按 Range 取分片时，WebView 要求服务端显式声明
        // 这几个头，并且 206 响应必须带回 `Content-Range`，否则会直接报错放弃播放。
        ("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS".to_string()),
        ("Access-Control-Expose-Headers", "Content-Length, Content-Range, Accept-Ranges".to_string()),
    ];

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
        (status, out_headers, body)
    } else {
        let body = match response.bytes().await {
            Ok(b) => b.to_vec(),
            Err(_) => return (StatusCode::BAD_GATEWAY, vec![], Vec::new()),
        };
        out_headers.push(("Content-Type", content_type));
        (status, out_headers, body)
    }
}

/// HLS 播放地址是否需要经代理。
///
/// 图片走 `<img>`（no-cors）不需要；只有 XHR 拉取的 m3u8/分片需要。
pub fn needs_proxy(url: &str) -> bool {
    is_allowed(url)
}

#[cfg(test)]
mod tests {
    use super::*;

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
