/**
 * 内置浏览器打开森空岛网页时的登录态注入。
 *
 * 站点（www / game / act / wiki 共用同一套前端 SDK）用 js-cookie 读 `.skland.com`
 * 上的凭证键，读到就把它塞进后续请求的 `cred` 头，并在首个 401 后用
 * `/web/v1/auth/refresh` 自己换取签名用的 token —— 所以我们只需要让那把 cookie
 * 出现在页面的 `document.cookie` 里，不必伪造请求头、也不必替站点管 token。
 *
 * 时机由 WebView2 决定，不由我们决定：原生 `Webview::set_cookie` 只能写「当前页面
 * host 自己」的 cookie，写 `.skland.com` 这类跨子域作用域会被静默丢弃（实测调用返回
 * Ok 但 jar 里没有）。因此注入必须发生在**页面已经站在森空岛上之后**，即首屏加载
 * 完成时在页面里执行 `document.cookie = ...`，再刷新一次；写出来的是域内 cookie，
 * 覆盖全部森空岛子域，所以整个应用会话内只有第一次打开会多一次刷新。
 * 详见 `src-tauri/src/commands/browser.rs` 的 `browser_set_skland_session`。
 *
 * 账号取「动态默认账号」（设置里的固定账户，未固定则为第一个森空岛账户），
 * 与 Feed 用的是同一个概念。
 */

import { invoke } from "@tauri-apps/api/core";
import logger from "@/utils/logger";
import { isGuidePreviewActive } from "@/stores/guidePreview";
import { getSklandAccounts } from "@/utils/accountService";
import { getFeedPinnedAccount, resolveFeedAccount } from "@/utils/feedAccountService";

/** 森空岛网页的根域：`skland.com` 与其全部子域都算「森空岛相关网页」 */
const SKLAND_ROOT_DOMAIN = "skland.com";

/** 该地址是否属于森空岛网页（只有 http/https 才有意义） */
export function isSklandWebUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
    const host = parsed.hostname.toLowerCase();
    return host === SKLAND_ROOT_DOMAIN || host.endsWith(`.${SKLAND_ROOT_DOMAIN}`);
  } catch {
    return false;
  }
}

/** 本次要注入的森空岛账户 id；没有可用账户时为空串 */
async function resolveDefaultSklandUserId(): Promise<string> {
  const accounts = await getSklandAccounts();
  const pinned = await getFeedPinnedAccount();
  return resolveFeedAccount(
    pinned,
    accounts.map((account) => account.userId),
  );
}

/**
 * 在已加载森空岛页面的子 Webview 里写入登录凭证（必要时刷新一次）。
 *
 * 永不抛出：拿不到账户、cred 续期失败、平台不支持时只记日志，页面照旧以未登录状态
 * 展示 —— 注入是便利特性，不能变成打不开网页的理由。
 */
export async function injectSklandWebSession(webviewLabel: string): Promise<void> {
  if (isGuidePreviewActive()) return;
  try {
    const userId = await resolveDefaultSklandUserId();
    if (!userId) {
      logger.info("[browser] no Skland account available, opening logged out");
      return;
    }
    const reloaded = await invoke<boolean>("browser_set_skland_session", {
      webviewLabel,
      userId,
    });
    logger.info(
      reloaded
        ? `[browser] Skland web session injected for ${userId} (page reloaded)`
        : `[browser] Skland web session already present for ${userId}`,
    );
  } catch (error) {
    logger.warn("[browser] Skland web session injection failed", String(error));
  }
}
