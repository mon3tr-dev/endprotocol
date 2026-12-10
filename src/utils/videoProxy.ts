import { isAndroidApp, isWindowsPlatform } from "@/utils/platform";

/**
 * 森空岛视频（HLS）代理工具。
 *
 * # 为什么视频必须走代理、图片不用
 *
 * 实测 `skland-vod.hycdn.cn` 的 CORS 只对 `https://game.skland.com` 回
 * `Access-Control-Allow-Origin`，对本应用的 WebView origin 一律不回。
 * 而 hls.js 是用 **XHR** 拉 m3u8 与分片的 —— 没有 CORS 头就被浏览器拦下，
 * 表现是「视频加载出错」。图片走 `<img>` 的 no-cors 资源加载，不受这条限制，
 * 所以只给视频地址套代理。
 *
 * Rust 侧协议实现见 `src-tauri/src/utils/media_proxy.rs`：它转发请求、
 * 并重写 m3u8 里的分片/密钥地址，让它们也走同一协议。
 *
 * # 为什么单独抽成模块
 *
 * 详情里的 `HlsVideo` 与网格里的悬停预览（`HoverVideoPreview`）都要挂 HLS，
 * 两者必须用**完全一致**的代理地址形态与 hls.js 参数 —— 一份写错就是
 * 「详情能播、网格预览黑屏」这种极难排查的差异。
 */

/** 媒体代理协议名（与 Rust 侧 `utils/media_proxy.rs` 的 `MEDIA_SCHEME` 一致）。 */
const MEDIA_SCHEME = "skland-media";

/**
 * 自定义协议在 WebView 里的**真实 URL 形态**。
 *
 * WebView2 不支持非标准协议，wry 会把自定义协议包成 http：
 * `http://<scheme>.localhost/<path>`；Android WebView 同理。
 * macOS / Linux(WebKitGTK) 才是 `<scheme>://localhost/<path>`。
 *
 * ⚠️ 必须与平台一致。写成 `skland-media://…` 时 WebView2 根本不拦截，
 * 请求直接失败 —— 表现就是「视频永远不播，后端连一条 [media-proxy] 日志都没有」。
 */
const PROXY_ORIGIN =
  isWindowsPlatform() || isAndroidApp()
    ? `http://${MEDIA_SCHEME}.localhost/fetch`
    : `${MEDIA_SCHEME}://localhost/fetch`;

/** 把森空岛 CDN 的视频地址改写成代理地址。 */
export function toProxyUrl(url: string): string {
  return `${PROXY_ORIGIN}?u=${encodeURIComponent(url)}`;
}

/** 是否为需要代理的森空岛视频地址。 */
export function needsVideoProxy(url: string): boolean {
  return (
    url.startsWith("https://skland-vod.hycdn.cn/") ||
    url.startsWith("http://skland-vod.hycdn.cn/")
  );
}

/** 需要时套上代理，否则原样返回。 */
export function playableVideoUrl(url: string): string {
  return needsVideoProxy(url) ? toProxyUrl(url) : url;
}

/**
 * 创建 hls.js 实例（参数已按本应用的 WebView 环境调好）。
 *
 * 抽出来是为了让详情播放器与网格悬停预览共用同一套参数 —— 尤其是
 * `enableWorker: false`：自定义协议 + worker 的组合在部分 WebView 版本上
 * 取不到数据（worker 内的 fetch 不受页面协议注册影响），表现为"能加载
 * 但永远没有画面"。
 */
export function createHlsConfig() {
  return {
    /** 点播：给足缓冲，避免拖进度条时反复重新请求 */
    maxBufferLength: 24,
    /**
     * 关闭 worker：自定义协议 + worker 的组合在部分 WebView 版本上取不到
     * 数据（worker 内的 fetch 不受页面协议注册影响）。
     */
    enableWorker: false,
    lowLatencyMode: false,
    /** 走代理时不带 credentials：自定义协议没有 cookie 语义 */
    xhrSetup: (xhr: XMLHttpRequest) => {
      xhr.withCredentials = false;
    },
  };
}
