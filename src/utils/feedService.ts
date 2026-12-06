import { invoke } from "@tauri-apps/api/core";

import { logError } from "@/utils/logger";
import type {
  FeedComment,
  FeedCommentPage,
  FeedGameEntry,
  FeedItemDetail,
  FeedPage,
} from "@/types/feed";

/**
 * 森空岛首页媒体推送（推荐流）服务
 *
 * 后端命令见 `src-tauri/src/commands/feed.rs`，端点与字段来源见
 * `docs/feed_api.md`。
 *
 * # 读写分离
 *
 * - **读**（`fetch*`）：推荐流、详情、评论、游戏列表。
 * - **写**（`like*` / `collect*` / `submit*`）：点赞、收藏、发表评论。
 *
 * 写操作在森空岛账号上产生真实副作用，必须由用户显式点击触发。
 * `like` / `collect` 是 toggle 语义，成功后由调用方翻转本地状态。
 *
 * # 失败约定
 *
 * 统一 `try/catch` + `logError`，并明确失败返回值：
 * - 列表类返回 `null`（调用方据此区分「加载失败」与「到底了（hasMore=false）」）
 * - 写操作返回 `false` / `null`
 */

/** 推荐流排序方式。`hot` 未在抓包中验证，按官方客户端取值约定实现。 */
export type FeedSort = "recommend" | "hot";

export interface FetchFeedOptions {
  /** 森空岛账户 userId（用于取该账户的 cred/token） */
  userId: string;
  /** 0 = 全部游戏（首页推荐 Tab）；1=明日方舟；3=终末地 … */
  gameId?: number;
  /** 0 = 全部分区 */
  cateId?: number;
  sort?: FeedSort;
  /** 首屏传 `undefined`；后续把上一页的 `pageToken` 原样回传 */
  pageToken?: string;
  pageSize?: number;
  /**
   * 一次「推荐会话」的随机 UUID。
   *
   * **下拉刷新传 `undefined`**（后端新生成 → 新会话）；
   * **翻页必须复用同一个值**，否则服务端会当成新会话。
   */
  listId?: string;
}

/**
 * 拉取一页推荐流。
 *
 * 失败返回 `null`：调用方据此显示错误态，而不是误判成「到底了」。
 */
export async function fetchSklandFeed(
  options: FetchFeedOptions,
): Promise<FeedPage | null> {
  const {
    userId,
    gameId = 0,
    cateId = 0,
    sort = "recommend",
    pageToken,
    pageSize,
    listId,
  } = options;

  try {
    return await invoke<FeedPage>("get_skland_feed", {
      userId,
      gameId,
      cateId,
      sort,
      pageToken: pageToken ?? "",
      pageSize,
      listId,
    });
  } catch (error) {
    logError("Failed to fetch Skland feed", error, "FeedService");
    return null;
  }
}

/** 拉取内容详情（正文富文本 + 热门评论）。失败返回 `null`。 */
export async function fetchSklandFeedItem(
  userId: string,
  itemId: string,
): Promise<FeedItemDetail | null> {
  try {
    return await invoke<FeedItemDetail>("get_skland_feed_item", {
      userId,
      itemId,
    });
  } catch (error) {
    logError(
      `Failed to fetch Skland feed item ${itemId}`,
      error,
      "FeedService",
    );
    return null;
  }
}

export interface FetchCommentsOptions {
  userId: string;
  itemId: string;
  /** 首屏传 `undefined`；翻页回传上一页的 `pageToken` */
  pageToken?: string;
  pageSize?: number;
  /**
   * 「这次进入详情页」的会话标识。
   *
   * 首屏传 `undefined`（后端新生成），翻页必须复用首屏那次的值 ——
   * 调用方应把首屏拿到的值记住（见页面里的 `commentsListId`）。
   */
  listId?: string;
}

/** 拉取一页评论。失败返回 `null`。 */
export async function fetchSklandFeedComments(
  options: FetchCommentsOptions,
): Promise<FeedCommentPage | null> {
  const { userId, itemId, pageToken, pageSize, listId } = options;
  try {
    return await invoke<FeedCommentPage>("get_skland_feed_comments", {
      userId,
      itemId,
      pageToken: pageToken ?? "",
      pageSize,
      listId,
    });
  } catch (error) {
    logError(
      `Failed to fetch comments for ${itemId}`,
      error,
      "FeedService",
    );
    return null;
  }
}

/** 拉取游戏列表（推荐流筛选用）。失败返回 `[]`。 */
export async function fetchSklandFeedGames(
  userId: string,
): Promise<FeedGameEntry[]> {
  try {
    return await invoke<FeedGameEntry[]>("get_skland_feed_games", { userId });
  } catch (error) {
    logError("Failed to fetch Skland game list", error, "FeedService");
    return [];
  }
}

// ---------------------------------------------------------------------------
// 写操作（点赞 / 收藏 / 评论）
//
// ⚠️ 这三个函数会在森空岛账号上产生**真实且公开可见**的副作用：
// 点赞、收藏、公开发言。必须由用户显式点击触发，不得在加载、滚动、
// 自动刷新时调用。
//
// `like` / `collect` 是 **toggle** 语义（同一个 id 再调一次就是取消），
// 所以没有「是否点赞」参数。成功后由调用方把本地状态取反。
// ---------------------------------------------------------------------------

/** 点赞 / 取消点赞（切换式）。失败返回 `false`。 */
export async function likeSklandFeedItem(
  userId: string,
  itemId: string,
): Promise<boolean> {
  try {
    await invoke("like_skland_feed_item", { userId, itemId });
    return true;
  } catch (error) {
    logError(`Failed to toggle like for ${itemId}`, error, "FeedService");
    return false;
  }
}

/** 收藏 / 取消收藏（切换式）。失败返回 `false`。 */
export async function collectSklandFeedItem(
  userId: string,
  itemId: string,
): Promise<boolean> {
  try {
    await invoke("collect_skland_feed_item", { userId, itemId });
    return true;
  } catch (error) {
    logError(`Failed to toggle collect for ${itemId}`, error, "FeedService");
    return false;
  }
}

/**
 * 发表评论。成功返回新建的评论对象，失败返回 `null`。
 *
 * ⚠️ 公开发言：文本会立刻出现在森空岛并被审核。
 */
export async function submitSklandFeedComment(
  userId: string,
  itemId: string,
  text: string,
): Promise<FeedComment | null> {
  const trimmed = text.trim();
  if (!trimmed) return null;
  try {
    return await invoke<FeedComment>("submit_skland_feed_comment", {
      userId,
      itemId,
      text: trimmed,
    });
  } catch (error) {
    logError(`Failed to submit comment for ${itemId}`, error, "FeedService");
    return null;
  }
}
