/**
 * 内置浏览器打开森空岛网页时的登录态注入。
 *
 * 站点（www / game / act / wiki 共用同一套前端 SDK）用 js-cookie 读 `.skland.com`
 * 上的凭证键，读到就把它塞进后续请求的 `cred` 头。所以我们不必伪造任何请求头、
 * 也不必在页面加载后再注入脚本：只要在创建子 Webview **之前**把 cred 写成
 * `.skland.com` 的会话 cookie，首屏就已经是登录态，且站内跳转到任何森空岛子域
 * 都继续有效。写哪把键、为什么不是「正常登录」那把，见
 * `src-tauri/src/commands/browser.rs` 的 `SKLAND_CRED_COOKIE`。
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
 * 打开森空岛网页前写入登录凭证。
 *
 * 永不抛出：拿不到账户、cred 续期失败、平台不支持写 cookie 时只记日志，
 * 页面照旧以未登录状态打开 —— 注入是便利特性，不能变成打不开网页的理由。
 */
export async function ensureSklandWebSession(url: string): Promise<void> {
  if (!isSklandWebUrl(url) || isGuidePreviewActive()) return;
  try {
    const userId = await resolveDefaultSklandUserId();
    if (!userId) {
      logger.info("[browser] no Skland account available, opening logged out");
      return;
    }
    await invoke("browser_set_skland_session", { userId });
    logger.info(`[browser] Skland web session ready for ${userId}`);
  } catch (error) {
    logger.warn(
      "[browser] Skland web session injection failed, opening logged out",
      String(error),
    );
  }
}
