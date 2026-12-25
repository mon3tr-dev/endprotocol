import { invoke } from "@tauri-apps/api/core";

import { logError } from "@/utils/logger";
import type {
  FeedComment,
  FeedCommentSort,
  FeedCommentPage,
  FeedGameEntry,
  FeedHotKeyword,
  FeedItemDetail,
  FeedNotificationActivityPage,
  FeedPage,
  FeedRelationPage,
  FeedReplyPage,
  FeedSearchPage,
  FeedUnreadCount,
  FeedUserCenter,
  FeedVolumeDetail,
  FeedVolumePage,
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
 *   作者主页、作者作品、搜索（热词/联想/结果）、未读计数、活动中心、
 *   我的收藏、作者合集。
 * - **写**（`set*` / `follow*` / `submit*`）：点赞、收藏、关注、发表评论、收藏合集。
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
 * **我的收藏**列表每页条数。
 *
 * ⚠️ 不是推荐流的 20：抓包 seq 235/296/301 三次都是 `pageSize=10`，
 * `/api/v2/action/list` 的上限没有单独验证过，保守按实测值来
 * （超限会走参数校验 → `code=10001` → 计入熔断）。
 */
export const COLLECTION_PAGE_SIZE = 10;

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
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  // 极老内核的兜底：用 CSPRNG 生成 UUID v4，服务端只当作会话标识
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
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
  /** `hot`（默认）或 `new`；翻页必须沿用该排序。 */
  sort?: FeedCommentSort;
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
  const { userId, itemId, sort = "hot", pageToken, pageSize, listId } = options;
  try {
    return await invoke<FeedCommentPage>("get_skland_feed_comments", {
      userId,
      itemId,
      sortType: sort,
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

export interface FetchRepliesOptions {
  userId: string;
  /** 父评论 id（不是帖子 id） */
  commentId: string;
  pageToken?: string;
  pageSize?: number;
  listId?: string;
}

/**
 * 拉取一条评论下的**楼中楼**（回复明细）。
 *
 * 评论列表接口只给回复**计数**（`commentRts.commented`），回复正文要走
 * 网页版的 `comment/list-by-topic`（`parentKind=comment`）。失败返回 `null`。
 */
export async function fetchSklandFeedCommentReplies(
  options: FetchRepliesOptions,
): Promise<FeedReplyPage | null> {
  const { userId, commentId, pageToken, pageSize, listId } = options;
  try {
    return await invoke<FeedReplyPage>("get_skland_feed_comment_replies", {
      userId,
      commentId,
      pageToken: pageToken ?? "",
      pageSize,
      listId,
    });
  } catch (error) {
    logError(
      `Failed to fetch replies for comment ${commentId}`,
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
 * 关注流 / 关注列表
 * ------------------------------------------------------------------------- */

/**
 * **关注流**每页条数。
 *
 * ⚠️ 端点是 `GET /api/v2/feed/index`（不是推荐流的 `rec/index`），且
 * **`pageSize` 上限是 10** —— 传 11 服务端回 `code=10001 参数错误`，整页空。
 * 官方网页版的 `getFollowFeedList` 也固定传 10。
 */
export const FOLLOW_FEED_PAGE_SIZE = 10;

/**
 * 拉取一页**关注流**（我关注的人发的内容）。
 *
 * # 与推荐流的差别
 *
 * | | 推荐流 | 关注流 |
 * |---|---|---|
 * | 端点 | `/api/v2/rec/index` | **`/api/v2/feed/index`** |
 * | 参数 | `gameId` / `cateId` / `sortType` / `list_id` | **只有 `pageSize` / `pageToken`** |
 * | 会话 id | 有（`list_id`） | **没有** |
 *
 * 关注流**没有** `list_id` 会话参数，翻页只靠 `pageToken` 原样回传。
 *
 * 失败返回 `null`。
 */
export async function fetchSklandFollowFeed(
  userId: string,
  pageToken = "",
  pageSize = FOLLOW_FEED_PAGE_SIZE,
): Promise<FeedPage | null> {
  if (!userId) return null;
  try {
    return await invoke<FeedPage>("get_skland_follow_feed", {
      userId,
      pageToken,
      pageSize,
    });
  } catch (error) {
    logError("Failed to fetch Skland follow feed", error, "FeedService");
    return null;
  }
}

/**
 * 关系列表的 `kind` 码（`GET /api/v1/relation/list`）。
 *
 * 与 `relation/change` 的「关注 = 1 / 取关 = 2」**不是同一套语义**，
 * 别混用。
 */
export type FeedRelationKind = "follow" | "fan" | "mutual";

/** 关系列表每页条数（⚠️ 上限 10，传 20 会 `code=10001`）。 */
export const RELATION_PAGE_SIZE = 10;

/**
 * 拉取**关注 / 粉丝列表**（一页）。
 *
 * `kind`：
 * - `follow`（1）：我关注的人
 * - `fan`（2）：关注我的人
 * - `mutual`（3）：互相关注
 *
 * ⚠️ `pageToken` 是 base64 字符串，**原样回传**。
 *
 * 失败返回 `null`。
 */
export async function fetchSklandRelations(
  userId: string,
  kind: FeedRelationKind = "follow",
  pageToken = "",
  pageSize = RELATION_PAGE_SIZE,
): Promise<FeedRelationPage | null> {
  if (!userId) return null;
  const kindCode = kind === "fan" ? 2 : kind === "mutual" ? 3 : 1;
  try {
    return await invoke<FeedRelationPage>("get_skland_relations", {
      userId,
      kind: kindCode,
      pageToken,
      pageSize,
    });
  } catch (error) {
    logError(`Failed to fetch Skland relations (${kind})`, error, "FeedService");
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

/* ---------------------------------------------------------------------------
 * 消息中心（未读计数 / 最新消息 / 活动中心）
 *
 * 全是读操作，无副作用。
 * ------------------------------------------------------------------------- */

/**
 * 未读计数（无参数）。
 *
 * 失败返回 `null` —— 调用方据此**静默**处理（首页角标拿不到就不显示，
 * 不要因为收不到未读数就弹错误）。
 */
export async function fetchSklandUnreadCount(
  userId: string,
): Promise<FeedUnreadCount | null> {
  if (!userId) return null;
  try {
    return await invoke<FeedUnreadCount>("get_skland_unread_count", { userId });
  } catch (error) {
    logError("Failed to fetch unread count", error, "FeedService");
    return null;
  }
}

/**
 * 未读计数 + 每个分组的最新一条消息。
 *
 * 与 {@link fetchSklandUnreadCount} 同构，只是分组里多带 `latestMessage`。
 * 失败返回 `null`。
 */
export async function fetchSklandUnreadLatest(
  userId: string,
): Promise<FeedUnreadCount | null> {
  if (!userId) return null;
  try {
    return await invoke<FeedUnreadCount>("get_skland_unread_latest", {
      userId,
    });
  } catch (error) {
    logError("Failed to fetch unread latest", error, "FeedService");
    return null;
  }
}

export interface FetchNotificationActivityOptions {
  userId: string;
  /** 不传 = 全部游戏（抓包里就不带这个参数）；1=明日方舟 2=来自星尘 3=终末地 */
  gameId?: number;
  pageToken?: string;
  pageSize?: number;
}

/**
 * 活动中心列表（一页）。
 *
 * `pageToken` 是 base64 游标，**原样回传**上一页的值。失败返回 `null`。
 */
export async function fetchSklandNotificationActivities(
  options: FetchNotificationActivityOptions,
): Promise<FeedNotificationActivityPage | null> {
  const { userId, gameId, pageToken, pageSize } = options;
  if (!userId) return null;
  try {
    return await invoke<FeedNotificationActivityPage>(
      "get_skland_notification_activities",
      {
        userId,
        gameId: gameId ?? null,
        pageToken: pageToken ?? "",
        pageSize,
      },
    );
  } catch (error) {
    logError("Failed to fetch notification activities", error, "FeedService");
    return null;
  }
}

/* ---------------------------------------------------------------------------
 * 我的收藏 / 合集
 * ------------------------------------------------------------------------- */

/**
 * 我的收藏列表（一页，`action=21`）。
 *
 * 响应与推荐流同构，直接复用 `FeedPage` / `FeedCard` / 瀑布流。
 * ⚠️ 每页按抓包实测固定 10（后端 `COLLECTION_PAGE_SIZE_MAX` 也会夹）。
 * 失败返回 `null`。
 */
export async function fetchSklandCollectedItems(
  userId: string,
  pageToken = "",
  pageSize = COLLECTION_PAGE_SIZE,
): Promise<FeedPage | null> {
  if (!userId) return null;
  try {
    return await invoke<FeedPage>("get_skland_collected_items", {
      userId,
      pageToken,
      pageSize,
    });
  } catch (error) {
    logError("Failed to fetch collected items", error, "FeedService");
    return null;
  }
}

/** 合集列表每页条数（抓包 seq 260/266 都是 20）。 */
export const VOLUME_PAGE_SIZE = 20;

/**
 * 某个用户的合集列表（一页）。失败返回 `null`。
 */
export async function fetchSklandUserVolumes(
  userId: string,
  authorId: string,
  pageToken = "",
  pageSize = VOLUME_PAGE_SIZE,
): Promise<FeedVolumePage | null> {
  if (!userId || !authorId) return null;
  try {
    return await invoke<FeedVolumePage>("get_skland_user_volumes", {
      userId,
      authorId,
      pageToken,
      pageSize,
    });
  } catch (error) {
    logError(`Failed to fetch volumes of ${authorId}`, error, "FeedService");
    return null;
  }
}

/**
 * 合集详情。失败返回 `null`。
 */
export async function fetchSklandVolumeInfo(
  userId: string,
  volumeId: string,
): Promise<FeedVolumeDetail | null> {
  if (!userId || !volumeId) return null;
  try {
    return await invoke<FeedVolumeDetail>("get_skland_volume_info", {
      userId,
      volumeId,
    });
  } catch (error) {
    logError(`Failed to fetch volume ${volumeId}`, error, "FeedService");
    return null;
  }
}

/**
 * 合集内的条目（一页）。结构与推荐流一致。失败返回 `null`。
 */
export async function fetchSklandVolumeItems(
  userId: string,
  volumeId: string,
  pageToken = "",
  pageSize = VOLUME_PAGE_SIZE,
): Promise<FeedPage | null> {
  if (!userId || !volumeId) return null;
  try {
    return await invoke<FeedPage>("get_skland_volume_items", {
      userId,
      volumeId,
      pageToken,
      pageSize,
    });
  } catch (error) {
    logError(
      `Failed to fetch items of volume ${volumeId}`,
      error,
      "FeedService",
    );
    return null;
  }
}

/**
 * 收藏 / 取消收藏**合集**（`action=41`，显式定向）。
 *
 * ⚠️ 与 {@link setSklandFeedCollect} 的 `action=21` **不是同一个码**，
 * 混用会收藏错对象。失败返回 `false`。
 */
export async function setSklandVolumeCollect(
  userId: string,
  volumeId: string,
  on: boolean,
): Promise<boolean> {
  if (!volumeId) return false;
  try {
    await invoke("collect_skland_volume", { userId, volumeId, on });
    return true;
  } catch (error) {
    logError(
      `Failed to ${on ? "collect" : "uncollect"} volume ${volumeId}`,
      error,
      "FeedService",
    );
    return false;
  }
}
