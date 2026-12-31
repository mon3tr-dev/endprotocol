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

/// 为内置浏览器写入森空岛网页会话凭证。
///
/// 打开 `*.skland.com` 页面前调用：把 `user_id` 这把森空岛账号的 cred 写成
/// `.skland.com` 的会话 cookie，网页端自己的 SDK 读到它即视为已登录，免去在
/// 网页里重新走一遍扫码/短信登录。
///
/// 写在哪由站点决定，不由我们决定：cookie 作用域是 `.skland.com`，所以一次写入
/// 覆盖站内全部子域与后续跳转；生命周期是会话级（不落盘），随应用退出消失。
/// WebView2 的 CookieManager 属于 profile 而非单个 webview，因此用主 webview 写入
/// 即可对随后创建的子 webview 生效。
///
/// 失败（无该账号、cred 过期且无法用 hytoken 续、平台不支持写 cookie）返回可读
/// 错误，由前端降级为「不注入直接打开」，不阻塞浏览。
#[tauri::command]
pub async fn browser_set_skland_session<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, Arc<Mutex<AccountService>>>,
    user_id: String,
) -> Result<(), String> {
    let cred = {
        let service = state.lock().await;
        // 与 Feed 同一条凭据链路：先按需要用 hytoken 续期，再读出 cred/token。
        let (cred, _token) = service
            .skland_credentials_for_feed(&user_id)
            .await
            .map_err(|error| error.to_string())?;
        cred
    };

    let webview = app
        .get_webview("main")
        .ok_or_else(|| "main webview not found".to_string())?;

    let cookie = tauri::webview::cookie::Cookie::build((SKLAND_CRED_COOKIE, cred))
        .domain(SKLAND_COOKIE_DOMAIN)
        .path("/")
        // 网页端用 js-cookie 读，必须能被脚本看到
        .http_only(false)
        .secure(true)
        .same_site(tauri::webview::cookie::SameSite::Strict)
        .build();

    webview.set_cookie(cookie).map_err(|error| error.to_string())?;

    // 回读确认：WebView2 写 cookie 失败是静默的（profile 共享、线程模型都可能让它不落地），
    // 而前端只能观察到「页面仍未登录」这种没有信息量的现象，所以在这里把结果坐实成日志。
    // 回读本身失败不作为错误（它只用于诊断，不能反过来否定一次成功的写入）。
    match Url::parse("https://www.skland.com/")
        .map_err(|error| error.to_string())
        .and_then(|probe| {
            webview
                .cookies_for_url(probe)
                .map_err(|error| error.to_string())
        }) {
        Ok(cookies) => {
            let injected = cookies
                .iter()
                .any(|cookie| cookie.name() == SKLAND_CRED_COOKIE);
            if !injected {
                return Err(format!(
                    "cookie {} written but not visible in the profile cookie jar ({} cookies for skland.com)",
                    SKLAND_CRED_COOKIE,
                    cookies.len()
                ));
            }
            crate::log_info!("[browser] Skland web session injected for {user_id}");
        }
        Err(error) => {
            crate::log_warn!("[browser] Skland cookie read-back failed (ignored): {error}");
        }
    }

    Ok(())
}
