//! in-app browser 的原生 Webview 导航能力。
//!
//! 背景：前端 `src/components/in-app-browser.tsx` 用 `@tauri-apps/api/webview` 的
//! `new Webview(window, label, options)` 在主窗口内挂一个「子 Webview」来加载被
//! `X-Frame-Options` / CSP 禁止内嵌的站点。但 JS 侧的 `Webview` 类只有生命周期与
//! 布局方法（`close/setSize/setPosition/show/hide/...`），**没有** `eval`、
//! `navigate`、`reload`、`url`、`onPageLoad`、`onNavigation`（见
//! `node_modules/@tauri-apps/api/webview.d.ts`，@tauri-apps/api 2.12.1）。
//! 这些能力只在 Rust 侧的 `tauri::Webview` 上存在，所以这里用 app command 把它们
//! 暴露给前端；页面加载事件则反向由 `lib.rs` 的 `Builder::on_page_load` 桥接成
//! `browser://page-load` 事件发给主 webview。
//!
//! 安全边界：`webview_label` 只能由主 webview（local origin）指定。子 webview 加载的是
//! 远程站点，属于 remote origin，Tauri 的 ACL 会直接拒绝它调用任何 app command
//! （没有匹配 `remote` context 的 capability），因此远程页面无法用这些命令操纵
//! 自身或其它 webview。

use std::sync::Arc;
use std::time::Duration;

use tauri::{AppHandle, Manager, Runtime, State, Url};
use tokio::sync::Mutex;

use crate::services::account_service::AccountService;

/// 森空岛网页端读取登录凭证的存储键（站点自身写的同名键）。
///
/// 森空岛网页（www / game / act / wiki 各子域共用同一套前端 SDK）按
/// `SK_OAUTH_CRED_KEY` → `SK_ADMIN_CRED_KEY` 的顺序取凭证：
/// - `SK_OAUTH_CRED_KEY` 是「正常登录」那条路，站点拿到它之后**一定**会再向鹰角
///   Passport 做一次 `inheritSession`；我们给不了 Passport 会话，于是站点会判定
///   「Passport 未登录但社区有 cred」，转而调用 `/web/v1/user/auth/logout` 清掉这把
///   cred —— 而 cred 与桌面端是同一把，等于每次开网页就把账号登出、连客户端的
///   数据接口一起废掉。
/// - `SK_ADMIN_CRED_KEY` 是站点自己的「带码免检」入口：读到它就直接把 cred 装进
///   请求头并跳过 Passport 校验，不会触发上面那条登出。
///
/// 因此这里**只**写 `SK_ADMIN_CRED_KEY`。副作用是站点会把这次会话当作官方账号会话
/// （`isAdmin` / `isOfficial`，影响头像角标、分享渠道、图片上传上限提示），
/// 换来的是不会破坏桌面端的登录态。
const SKLAND_CRED_COOKIE: &str = "SK_ADMIN_CRED_KEY";

/// 凭证 cookie 的作用域：森空岛所有网页子域共用（站点自己也是这么写的）。
const SKLAND_COOKIE_DOMAIN: &str = ".skland.com";

/// 改写 `document.cookie` 后等待写入生效的轮询参数。
///
/// `Webview::eval` 是投递即返回的，只能靠回读 cookie jar 判断有没有真的写进去。
const SKLAND_INJECT_POLL_TRIES: usize = 8;
const SKLAND_INJECT_POLL_INTERVAL: Duration = Duration::from_millis(200);

/// 按 label 取子 webview 实例。
///
/// 取不到时返回可读错误：前端会把它降级为日志，不阻塞 UI。
fn get_webview<R: Runtime>(
    app: &AppHandle<R>,
    webview_label: &str,
) -> Result<tauri::Webview<R>, String> {
    app.get_webview(webview_label)
        .ok_or_else(|| format!("webview not found: {webview_label}"))
}

/// 后退回一页。
///
/// Rust 侧没有 `back()`，走 `Webview::eval("history.back()")`；远程页面自身的
/// 同源 history 由它自己的 webview 执行，不受宿主限制（这是 iframe 方案里跨域
/// 静默失败的那部分能力）。
#[tauri::command]
pub async fn browser_go_back<R: Runtime>(
    app: AppHandle<R>,
    webview_label: String,
) -> Result<(), String> {
    let webview = get_webview(&app, &webview_label)?;
    webview
        .eval("window.history.back();")
        .map_err(|error| error.to_string())
}

/// 前进一步。
#[tauri::command]
pub async fn browser_go_forward<R: Runtime>(
    app: AppHandle<R>,
    webview_label: String,
) -> Result<(), String> {
    let webview = get_webview(&app, &webview_label)?;
    webview
        .eval("window.history.forward();")
        .map_err(|error| error.to_string())
}

/// 重新加载当前页面。
///
/// 用 `Webview::reload()` 而不是 `eval("location.reload()")`：前者会重跑 Tauri 注入
/// 的初始化脚本并照常触发 `on_page_load`，loading 状态才能正确回到加载中。
#[tauri::command]
pub async fn browser_reload<R: Runtime>(
    app: AppHandle<R>,
    webview_label: String,
) -> Result<(), String> {
    let webview = get_webview(&app, &webview_label)?;
    webview.reload().map_err(|error| error.to_string())
}

/// 在当前子 webview 内导航到新地址（不销毁重建实例，保留其浏览历史）。
///
/// 地址必须带 `http` / `https` scheme：`WindowConfig.url` 的反序列化会把其它 scheme
/// 当作 `CustomProtocol`，而 `Webview::navigate` 只接受 http/https，否则远程内容会被
/// 引导到自定义协议上。
#[tauri::command]
pub async fn browser_navigate<R: Runtime>(
    app: AppHandle<R>,
    webview_label: String,
    url: String,
) -> Result<(), String> {
    let webview = get_webview(&app, &webview_label)?;
    let parsed = Url::parse(&url).map_err(|error| format!("invalid url: {error}"))?;
    if parsed.scheme() != "http" && parsed.scheme() != "https" {
        return Err(format!("unsupported url scheme: {}", parsed.scheme()));
    }
    webview.navigate(parsed).map_err(|error| error.to_string())
}

/// 在当前子 webview 内注入执行一段脚本。
///
/// 供「打开站点后写入登录态」这类一次性注入使用（见 `src/stores/inAppBrowser.ts`
/// 的 inject 参数）；脚本由受信任的主 webview 组装，远程页面自身无法调用本命令。
#[tauri::command]
pub async fn browser_eval<R: Runtime>(
    app: AppHandle<R>,
    webview_label: String,
    script: String,
) -> Result<(), String> {
    let webview = get_webview(&app, &webview_label)?;
    webview.eval(&script).map_err(|error| error.to_string())
}

/// 读取子 webview 当前地址，用于工具栏地址栏与实际页面同步。
#[tauri::command]
pub async fn browser_current_url<R: Runtime>(
    app: AppHandle<R>,
    webview_label: String,
) -> Result<String, String> {
    let webview = get_webview(&app, &webview_label)?;
    webview
        .url()
        .map(|url| url.to_string())
        .map_err(|error| error.to_string())
}

/// 在已经加载了森空岛页面的子 webview 里写入网页会话凭证。
///
/// 打开 `*.skland.com` 页面**首屏加载完成后**调用（见
/// `src/utils/sklandWebAuthService.ts`）：把 `user_id` 这把森空岛账号的 cred 用
/// `document.cookie` 写成 `domain=.skland.com` 的 cookie，站点自己的 SDK 读到它即
/// 视为已登录，免去在网页里重新走一遍扫码/短信登录。写成功就刷新一次，让首屏那趟
/// 未登录渲染作废。
///
/// 为什么不是 `Webview::set_cookie`：WebView2 的原生 cookie 接口只接受「当前页面 host
/// 自己」的 cookie，写 `.skland.com` 这类跨子域作用域时调用返回 Ok 但 cookie 根本不
/// 进 jar（离线实测：about:blank 与 act.skland.com 两种上下文、host-only 与域内两种
/// 作用域交叉验证，只有页面内 `document.cookie` 能写出域内 cookie）。所以在页面里写
/// 是唯一可行的路，代价是首屏之后多一次刷新；域内 cookie 一旦写出就覆盖全部森空岛子域，
/// 同一应用会话内后续打开不会再刷新。
///
/// 用会话级 cookie（不带 expires/max-age）而不是站点正常登录时的 14 天：桌面端 cred
/// 会轮换，跟着应用生命周期结束才不会被网页拿到一把过期的旧凭证。每次进入森空岛页面
/// 都会比对 jar 里的值与当前 cred，不同就覆写并刷新，所以过期/换账号都能自愈。
///
/// 签名用的 token 与时间偏移（`SK_TOKEN_CACHE_KEY` / `SK_TIME_CACHE_KEY`）**不注入**：
/// 站点在首个 401 后会自己 `POST /web/v1/auth/refresh` 用 cred 换 token，不注入可以
/// 避免 web 与桌面两侧的令牌轮换耦合。
///
/// 返回 `true` 表示写入了新值并触发刷新，`false` 表示 jar 里已经是同一把凭证、无需刷新。
/// 失败（无该账号、cred 续期失败、cookie 没写进去）返回可读错误，由前端降级为
/// 「不注入」，不阻塞浏览。
#[tauri::command]
pub async fn browser_set_skland_session<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, Arc<Mutex<AccountService>>>,
    webview_label: String,
    user_id: String,
) -> Result<bool, String> {
    let cred = {
        let service = state.lock().await;
        // 与 Feed 同一条凭据链路：先按需要用 hytoken 续期，再读出 cred/token。
        let (cred, _token) = service
            .skland_credentials_for_feed(&user_id)
            .await
            .map_err(|error| error.to_string())?;
        cred
    };

    let webview = get_webview(&app, &webview_label)?;
    let url = webview.url().map_err(|error| error.to_string())?;

    // js-cookie 写的时候是 encodeURIComponent 过的，读的时候 decodeURIComponent，
    // 所以这里也要按同一套编码写，否则站点会拿到解码失败的值。
    let encoded = js_encode_uri_component(&cred);
    let cookie_value = |jar: &Vec<tauri::webview::cookie::Cookie<'static>>| {
        jar.iter()
            .find(|cookie| cookie.name() == SKLAND_CRED_COOKIE)
            .map(|cookie| cookie.value().to_string())
    };

    let jar = webview
        .cookies_for_url(url.clone())
        .map_err(|error| error.to_string())?;
    if cookie_value(&jar).as_deref() == Some(encoded.as_str()) {
        return Ok(false);
    }

    // 脚本里唯一的不确定内容是 cred，按 JSON 字符串字面量转义后再拼，避免引号/反斜杠
    // 改变脚本结构（远程页面自身无法调用本命令，见文件头的安全边界）。
    let cookie_line = format!(
        "{SKLAND_CRED_COOKIE}={encoded}; domain={SKLAND_COOKIE_DOMAIN}; path=/; secure; samesite=strict"
    );
    let literal = serde_json::to_string(&cookie_line).map_err(|error| error.to_string())?;
    webview
        .eval(&format!("document.cookie = {literal};"))
        .map_err(|error| error.to_string())?;

    // eval 投递即返回，回读确认；读不到就小步轮询。
    let mut injected = false;
    for attempt in 0..SKLAND_INJECT_POLL_TRIES {
        if attempt > 0 {
            tokio::time::sleep(SKLAND_INJECT_POLL_INTERVAL).await;
        }
        let jar = webview
            .cookies_for_url(url.clone())
            .map_err(|error| error.to_string())?;
        if cookie_value(&jar).as_deref() == Some(encoded.as_str()) {
            injected = true;
            break;
        }
    }
    if !injected {
        return Err(format!(
            "cookie {SKLAND_CRED_COOKIE} was not accepted by the webview for {url}"
        ));
    }

    webview.reload().map_err(|error| error.to_string())?;
    crate::log_info!("[browser] Skland web session injected for {user_id}");
    Ok(true)
}

/// 按 `encodeURIComponent` 的规则编码（保留 A-Za-z0-9 与 `-_.!~*'()`，其余按 UTF-8
/// 逐字节转 `%XX`）。
///
/// 不用 `percent_encoding::NON_ALPHANUMERIC`：它会把 `-_.*!~*'()` 也编掉，与站点的
/// js-cookie 写入结果不一致。
fn js_encode_uri_component(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for byte in value.as_bytes() {
        let ch = *byte as char;
        if ch.is_ascii_alphanumeric()
            || matches!(ch, '-' | '_' | '.' | '!' | '~' | '*' | '\'' | '(' | ')')
        {
            out.push(ch);
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}
