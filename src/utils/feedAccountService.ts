import { getConfig, removeConfig, setConfig } from "@/utils/configService";

/**
 * Feed「固定账户」设置的配置键。
 *
 * 存的是**森空岛社区用户 id**（`generate_cred_by_code` 返回的 `userId`，
 * 与 `/web/v1/user` 的 `data.user.id` 同值），也就是本应用账户列表里的
 * `SklandAccount.userId`。
 *
 * 空串 = 不固定（跟随全局选中的账户 / 第一个可用账户）。
 */
export const FEED_PINNED_ACCOUNT_KEY = "feed_pinned_account_id";

/**
 * 读取被固定的 Feed 账户 id。
 *
 * @returns 固定账户的 userId；未设置或已失效时返回**空串**（= 不固定）。
 */
export async function getFeedPinnedAccount(): Promise<string> {
  try {
    const value = await getConfig<string>(FEED_PINNED_ACCOUNT_KEY);
    return typeof value === "string" ? value.trim() : "";
  } catch {
    // 读失败按「没固定」处理：页面仍可用，只是回到默认账户。
    return "";
  }
}

/**
 * 固定 Feed 使用的账户。
 *
 * @param userId 森空岛账户 userId；传**空串**表示取消固定。
 */
export async function setFeedPinnedAccount(userId: string): Promise<void> {
  const trimmed = userId.trim();
  if (!trimmed) {
    await removeConfig(FEED_PINNED_ACCOUNT_KEY);
    return;
  }
  await setConfig(FEED_PINNED_ACCOUNT_KEY, trimmed);
}

/**
 * 从候选账户里挑出真正该用的那个。
 *
 * # 优先级
 *
 * 1. **固定的账户**（用户显式指定）；
 * 2. 候选里的第一个（通常是全局选中的账户）；
 * 3. 空串（一个账户都没有）。
 *
 * # 为什么固定账户不在候选里时要退回第一个
 *
 * 账户可能被删除、可能换了 cred —— 配置里的 id 指向一个**已经不存在**的
 * 账户时，若直接返回空串，Feed 页会显示「还没有森空岛账户」，而用户明明
 * 装着一堆可用账户。退回第一个并让设置页把这条失效记录清掉，体验才对。
 */
export function resolveFeedAccount(
  pinnedUserId: string,
  candidates: string[],
): string {
  if (pinnedUserId && candidates.includes(pinnedUserId)) {
    return pinnedUserId;
  }
  return candidates[0] ?? "";
}
