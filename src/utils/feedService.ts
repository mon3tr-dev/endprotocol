import { invoke } from "@tauri-apps/api/core";

import { logError } from "@/utils/logger";
import type {
  FeedComment,
  FeedCommentPage,
  FeedGameEntry,
  FeedHotKeyword,
  FeedItemDetail,
  FeedPage,
  FeedSearchPage,
  FeedUserCenter,
} from "@/types/feed";

/**
 * 森空岛首页媒体推送（推荐流）服务
 *
 * 后端命令见 `src-tauri/src/commands/feed.rs`，端点与字段来源见
 * `docs/feed_api.md`。
 *
 * # 读写分离
 *
 * - **读**（`fetch*` / `search*`）：推荐流、视频连播流、详情、评论、游戏列表、
 *   作者主页、作者作品、搜索（热词/联想/结果）。
 * - **写**（`set*` / `follow*` / `submit*`）：点赞、收藏、关注、发表评论。
 *
 * # 写操作是「显式定向」而不是 toggle
 *
 * `F:\catch1`（2026-12-08）抓包证明点赞/收藏/关注**各有独立的正向与取消端点**
 * （见 `docs/feed_api.md` §2）。所以这里每个写函数都收一个 `on: boolean`：
 * 界面显示已赞就传 `true`，显示未赞就传 `false`，服务端状态不会被「重试又
 * 翻一次方向」搞错。**不要**再传「取反后的值」当 toggle 用。
 *
 * # 失败约定
 *
 * 统一 `try/catch` + `logError`，并明确失败返回值：
 * - 列表类返回 `null`（调用方据此区分「加载失败」与「到底了（hasMore=false）」）
 * - 纯列表/字符串列表返回 `[]`
 * - 写操作返回 `false`
 */

/** 推荐流排序方式。`hot` 未在抓包中验证，按官方客户端取值约定实现。 */
export type FeedSort = "recommend" | "hot";

/** 搜索热词的「全部游戏」哨兵值（**不是** 0 —— 抓包实测是 999）。 */
export const SEARCH_ALL_GAMES = 999;

/**
 * 生成一次「会话」ID（`list_id` / `listId`）。
 *
 * 推荐流、视频连播流、评论列表、搜索都用它标识「一次浏览会话」：
 * **刷新/重新进详情换新，翻页必须复用同一个**。换新 ID 会被服务端当成新会话，
 * 表现为「翻来翻去都是第一页」。
 *
 * ⚠️ 参数名各接口不同：推荐流/评论/搜索是 `list_id`，视频连播是 `listId`
 * （驼峰）—— 服务端混用会直接失效，后端已按抓包分别拼好。
 */
export function newSessionId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  // 极老内核的兜底：足够随机即可，服务端只当作会话标识
  return `xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx`.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === "x" ? r : (r & 0x3) | 0x8).toString(16);
  });
}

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

export interface FetchVideoFeedOptions {
  userId: string;
  /**
   * 从哪条内容之后接着推 —— 传**队尾那条的 `item.id`**。
   * 首屏传 `undefined`（后端不带该参数）。
   */
  startId?: string;
  pageSize?: number;
  /** 连播会话 ID（`listId` 驼峰）。首屏传 `undefined`，翻页复用同一个。 */
  listId?: string;
}

/**
 * 拉取一页**视频连播流**（「从一个视频接着往下自动播」）。
 *
 * 注意游标是 `startId`（内容 id），不是 `pageToken`。
 * 失败返回 `null`。
 */
export async function fetchSklandVideoFeed(
  options: FetchVideoFeedOptions,
): Promise<FeedPage | null> {
  const { userId, startId, pageSize, listId } = options;
  try {
    return await invoke<FeedPage>("get_skland_video_feed", {
      userId,
      startId,
      pageSize,
      listId,
    });
  } catch (error) {
    logError("Failed to fetch Skland video feed", error, "FeedService");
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

/* ---------------------------------------------------------------------------
 * 作者主页 / 作者作品
 * ------------------------------------------------------------------------- */

/**
 * 拉取某个森空岛用户的主页。
 *
 * `uid` 是**森空岛社区用户 ID**（即 `FeedUser.id`），不是 `imUid`
 * （抓包里 `share.link` 里的 `id=` 是 `imUid`，两者不同，别混用）。
 *
 * 失败返回 `null`。
 */
export async function fetchSklandUserCenter(
  userId: string,
  uid: string,
): Promise<FeedUserCenter | null> {
  if (!uid.trim()) return null;
  try {
    return await invoke<FeedUserCenter>("get_skland_user_center", {
      userId,
      uid,
    });
  } catch (error) {
    logError(`Failed to fetch user center ${uid}`, error, "FeedService");
    return null;
  }
}

export interface FetchUserItemsOptions {
  userId: string;
  /** 作者的用户 ID */
  authorId: string;
  /** 首屏传 `undefined`；翻页回传上一页的 `pageToken`（不透明字符串） */
  pageToken?: string;
  pageSize?: number;
}

/** 拉取某作者的作品列表（一页）。失败返回 `null`。 */
export async function fetchSklandUserItems(
  options: FetchUserItemsOptions,
): Promise<FeedPage | null> {
  const { userId, authorId, pageToken, pageSize } = options;
  if (!authorId.trim()) return null;
  try {
    return await invoke<FeedPage>("get_skland_user_items", {
      userId,
      authorId,
      pageToken: pageToken ?? "",
      pageSize,
    });
  } catch (error) {
    logError(
      `Failed to fetch items of author ${authorId}`,
      error,
      "FeedService",
    );
    return null;
  }
}

/* ---------------------------------------------------------------------------
 * 搜索
 * ------------------------------------------------------------------------- */

/** 拉取搜索热词。`gameId` 省略表示全部游戏。失败返回 `[]`。 */
export async function fetchSklandSearchHot(
  userId: string,
  gameId?: number,
): Promise<FeedHotKeyword[]> {
  try {
    return await invoke<FeedHotKeyword[]>("get_skland_search_hot", {
      userId,
      gameId: gameId ?? SEARCH_ALL_GAMES,
    });
  } catch (error) {
    logError("Failed to fetch search hot keywords", error, "FeedService");
    return [];
  }
}

/** 拉取搜索联想词。空关键词直接返回 `[]`（不发请求）。失败返回 `[]`。 */
export async function fetchSklandSearchSuggestions(
  userId: string,
  keyword: string,
): Promise<string[]> {
  const trimmed = keyword.trim();
  if (!trimmed) return [];
  try {
    return await invoke<string[]>("get_skland_search_suggestions", {
      userId,
      keyword: trimmed,
    });
  } catch (error) {
    logError("Failed to fetch search suggestions", error, "FeedService");
    return [];
  }
}

export interface SearchFeedOptions {
  userId: string;
  keyword: string;
  /** 0 = 全部游戏 */
  gameId?: number;
  /** 0 = 不限形态；1 视频 / 2 图文 / 3 纯文字 */
  viewKind?: number;
  /** 首屏传 `undefined`；翻页回传上一页的 `pageToken` */
  pageToken?: string;
  pageSize?: number;
  /** 这次搜索会话的 UUID：翻页必须复用同一个 */
  listId?: string;
}

/** 搜索内容（一页）。失败返回 `null`。 */
export async function searchSklandFeed(
  options: SearchFeedOptions,
): Promise<FeedSearchPage | null> {
  const {
    userId,
    keyword,
    gameId = 0,
    viewKind = 0,
    pageToken,
    pageSize,
    listId,
  } = options;
  const trimmed = keyword.trim();
  if (!trimmed) return null;
  try {
    return await invoke<FeedSearchPage>("search_skland_feed", {
      userId,
      keyword: trimmed,
      gameId,
      viewKind,
      pageToken: pageToken ?? "",
      pageSize,
      listId,
    });
  } catch (error) {
    logError(`Failed to search "${trimmed}"`, error, "FeedService");
    return null;
  }
}

/* ---------------------------------------------------------------------------
 * 写操作（点赞 / 收藏 / 关注 / 评论）
 *
 * ⚠️ 这些函数会在森空岛账号上产生**真实且公开可见**的副作用：
 * 点赞、收藏、关注、公开发言。必须由用户显式点击触发，不得在加载、滚动、
 * 自动刷新时调用。
 *
 * 全部是**显式定向**（不是 toggle）：`on` 是「操作完成后的目标状态」。
 * ------------------------------------------------------------------------- */

/**
 * 点赞 / 取消点赞。
 *
 * 后端按 `on` 选端点：`true` → `action/item/like`，
 * `false` → `action/item/cancel-like`。失败返回 `false`。
 */
export async function setSklandFeedLike(
  userId: string,
  itemId: string,
  on: boolean,
): Promise<boolean> {
  try {
    await invoke("like_skland_feed_item", { userId, itemId, on });
    return true;
  } catch (error) {
    logError(
      `Failed to ${on ? "like" : "unlike"} ${itemId}`,
      error,
      "FeedService",
    );
    return false;
  }
}

/**
 * 收藏 / 取消收藏。
 *
 * `true` → `action/trigger`，`false` → `action/cancel`（都是 `action=21`）。
 * 失败返回 `false`。
 */
export async function setSklandFeedCollect(
  userId: string,
  itemId: string,
  on: boolean,
): Promise<boolean> {
  try {
    await invoke("collect_skland_feed_item", { userId, itemId, on });
    return true;
  } catch (error) {
    logError(
      `Failed to ${on ? "collect" : "uncollect"} ${itemId}`,
      error,
      "FeedService",
    );
    return false;
  }
}

/**
 * 关注 / 取关某个森空岛用户（`relation/change`，`kind=1` / `kind=2`）。
 *
 * ⚠️ 公开可见的关系变更：对方会收到关注通知。失败返回 `false`。
 */
export async function setSklandUserFollow(
  userId: string,
  targetUserId: string,
  on: boolean,
): Promise<boolean> {
  if (!targetUserId.trim()) return false;
  try {
    await invoke("follow_skland_user", { userId, targetUserId, on });
    return true;
  } catch (error) {
    logError(
      `Failed to ${on ? "follow" : "unfollow"} ${targetUserId}`,
      error,
      "FeedService",
    );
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
