/**
 * 森空岛首页媒体推送（推荐流）的类型
 *
 * 与后端 `src-tauri/src/models/feed.rs` 一一对应（serde `camelCase`）。
 * 字段来源见 `docs/feed_api.md`。
 *
 * # 注意服务端的「字符串数字」
 *
 * 森空岛的 ID / 计数 / 时间戳几乎都是**字符串**（`"liked": "19248"`、
 * `"createdAtTs": "1796378027"`），而 `gameId` / `cateId` / `viewKind` 又是数字。
 * 这里刻意保留原始类型，不在这里做转换 —— 需要数字时用 `toCount()` 显式转，
 * 避免 `"19248" > "10000"` 这种字符串比较的坑。
 */

/** 图片的一个 CDN 缩放档位 */
export interface FeedImageInfo {
  url: string;
  width: string;
  height: string;
  format: string;
  kind: string;
  /** `origin` / `halfScreen` / `fullScreen` / `thirdScreen` / `fullScreenLandscape` */
  style: string;
}

/** 图片（cover / imageList / video.cover） */
export interface FeedImage {
  id: string;
  url: string;
  /** 字符串形式的宽/高/字节数 */
  width: string;
  height: string;
  size: string;
  format: string;
  kind: string;
  description: string;
  infos: FeedImageInfo[];
  isAIGC: boolean;
}

/** 视频的一档清晰度 */
export interface FeedVideoInfo {
  url: string;
  /** 毫秒字符串 */
  duration: string;
  width: string;
  height: string;
  size: string;
  format: string;
  /** `1080P` / `720P` / `480P` */
  resolution: string;
}

/** 视频。播放地址是带 auth_key 的 HLS（m3u8），会过期。 */
export interface FeedVideo {
  id: string;
  cover?: FeedImage;
  description: string;
  status: string;
  infos: FeedVideoInfo[];
  isAIGC: boolean;
}

/**
 * 表情 / 贴纸 / @提及 的行内载荷。
 *
 * 三者形状一致（`id` + `text`），但用途不同：
 * - `emoji` / `sticker`：`id` 是贴纸清单里的资源标识
 *   （`skland_emoji__Wupa_call`、`cls&skd-1__cls&skd-1_13`），`text` 是它的
 *   **文案兜底**（「加油」「干杯」）。真实图片地址要靠
 *   [`stickerAssets.ts`](@/utils/stickerAssets) 拉 `GET /api/v1/sticker-category/list`
 *   才能拼出来（`cdn + "/" + path`），拼不到时才退回 `text` 画胶囊。
 * - `at`：`id` 是被提及者的 uid，`text` 是昵称，没有图片资源。
 */
export interface FeedInlineAsset {
  id: string;
  text: string;
}

/** 链接的行内载荷。`link` 是目标地址（`https://…` 或 `skland://…`）。 */
export interface FeedInlineLink {
  link: string;
  text: string;
}

/**
 * 富文本行内元素。
 *
 * ⚠️ **除 `kind` 外全部字段都可能缺失**。这不是偷懒的宽松定义，而是实测结论：
 * 抓包语料里 `text` 元素出现过的键组合有 9 种（`kind,text` 最简；带样式的
 * 从 `bold,kind,text` 到 `bold,color,italic,kind,strikeThrough,text,underline`
 * 都有），`link` / `emoji` / `sticker` / `at` 则**完全没有** `text` 载荷。
 *
 * 早期把样式键写成必填，导致渲染层只认 `el.text.text`：表情、贴纸、链接、
 * @提及 一律取到 `undefined` → 整条评论渲染成空行（这正是「有特殊字符或
 * 活动链接就显示不了」的原因）。
 */
export interface FeedInlineElement {
  /** `text` / `emoji` / `sticker` / `link` / `at` */
  kind: string;
  /** `text` 元素的正文载荷；其它 kind 不带 */
  text?: { text: string };
  /** `kind === "link"` 时的链接载荷 */
  link?: FeedInlineLink;
  /** `kind === "emoji"` 时的表情载荷 */
  emoji?: FeedInlineAsset;
  /** `kind === "sticker"` 时的贴纸载荷 */
  sticker?: FeedInlineAsset;
  /** `kind === "at"` 时的 @提及载荷 */
  at?: FeedInlineAsset;
  /** `kind === "image"` 时的图片载荷（网页版旧格式里的行内图片） */
  image?: FeedImage;
  /** 以下样式键全部可选（服务端只在非默认值时才下发） */
  bold?: boolean;
  italic?: boolean;
  strikeThrough?: boolean;
  underline?: boolean;
  /** 十六进制色值，如 `#FA6E5A`；缺省表示用正文色 */
  color?: string;
}

/** 富文本块内文本 */
export interface FeedText {
  inlineElements?: FeedInlineElement[];
  /** `body` / `title` / `quote` … */
  kind: string;
}

/**
 * 富文本块。
 *
 * 实测语料里出现过三种 `kind`，载荷各不相同：
 * - `text` → `text.inlineElements`
 * - `image` → `image`（形状与 `FeedImage` 完全一致）
 * - `horizontalLine` → `horizontalLine`（`{ kind: "4" }`，仅作分隔线）
 */
export interface FeedBlock {
  id: string;
  parentId: string;
  /** `left` / `center` …；`image` 块偶尔不下发 */
  align?: string;
  /** `text` / `image` / `horizontalLine` */
  kind: string;
  text?: FeedText;
  image?: FeedImage;
  horizontalLine?: { kind: string };
}

/** 正文富文本（类 Notion 块结构） */
export interface FeedDocument {
  id: string;
  blockIds: string[];
  blockMap: Record<string, FeedBlock>;
  authorMap: unknown;
  version: string;
}

/** 创作者身份标签 */
export interface FeedCreatorIdentifier {
  id: number;
  name: string;
  description: string;
  status: number;
}

/** 分版区等级/积分 */
export interface FeedScoreInfo {
  gameId: number;
  level: number;
  iconUrl: string;
  darkModeIconUrl: string;
  checkedDays: number;
  score: number;
  gameName: string;
  levelUrl: string;
}

/** 头像挂件 */
export interface FeedPendant {
  id: number;
  iconUrl: string;
  title: string;
  description: string;
}

/** 作者 */
export interface FeedUser {
  id: string;
  nickname: string;
  profile: string;
  avatarCode: number;
  avatar: string;
  backgroundCode: number;
  isCreator: boolean;
  status: number;
  operationStatus: number;
  identity: number;
  kind: number;
  latestIpLocation: string;
  moderatorStatus: number;
  gender: number;
  birthday: string;
  hgId: string;
  showId?: string;
  creatorIdentifiers: FeedCreatorIdentifier[];
  scoreInfoList: FeedScoreInfo[];
  pendant?: FeedPendant;
  isModerator?: boolean;
}

/** 话题 / 活动标签 */
export interface FeedTag {
  id: number;
  name: string;
  description: string;
  status: number;
  cover: string;
  publishAtTs: number;
  createdAtTs: number;
  updatedAtTs: number;
  /** 1=游戏 2=活动 3=SideStory 4=干员 */
  kind: number;
  bulletinStatus: number;
  isGameEvent: boolean;
  defaultViewKind: number;
}

/** 内容主体 */
export interface FeedItem {
  id: string;
  userId: string;
  /** 数字：1=明日方舟 3=终末地 100/101=社区 */
  gameId: number;
  cateId: number;
  /** 1=视频 2=图片帖（图集） 3=文字帖（正文可以包含 image 块） */
  viewKind: number;
  origin: number;
  repost: number;
  source: string;
  title: string;
  cover?: FeedImage;
  /** 图片帖的图集；首页列表可预览文字帖的 imageList，详情正文图片仍按 `document` 顺序渲染 */
  imageList: FeedImage[];
  videoList: FeedVideo[];
  /** 正文富文本（列表页通常为空，详情页才有） */
  document?: FeedDocument;
  /** Feed card preview runs (`text` / `newline`); some API responses leave this empty. */
  caption: unknown[];
  tagIds: number[];
  status: number;
  operationStatus: number;
  auditStatus: number;
  modifiable: number;
  /** 秒级时间戳（字符串） */
  createdAtTs: string;
  updatedAtTs: string;
  /**
   * 最后一次编辑的时间（秒级时间戳，字符串）。
   *
   * ⚠️ 与 `updatedAtTs` **不是一回事**：`updatedAtTs` 是服务端记录的任意更新
   * （含审核、置顶等），`latestEditAtTs` 才是「作者最后一次改正文」的时间 ——
   * 官方页面显示的「编辑于 09-08」用的是它。
   */
  latestEditAtTs?: string;
  latestReplyAtTs: string;
  firstIpLocation: string;
  latestIpLocation: string;
  moderatorRecommend: number;
  downloadEnable: number;
  publishedAtTs: string;
  prePublishOn: boolean;
  thumbnail: string;
  isAIGCStatementOn: boolean;
  contentCategoryId: number;
}

/** 我对内容的操作状态 */
export interface FeedItemRel {
  like: boolean;
  collect: boolean;
}

/** 我与作者的关系 */
export interface FeedUserRel {
  follow: boolean;
  fans: boolean;
  black: boolean;
  blacked: boolean;
  blocked: boolean;
  fansAtTs: number;
}

/** 一种「态度点赞」的计数 */
export interface FeedAttitude {
  /** `default` / `kiss` / `call` / `agree` / `cry` / `shock` */
  id: string;
  count: string;
  weight: number;
}

/**
 * 【点赞 / 收藏 / 评论 的计数】
 *
 * `liked` / `collected` / `commented` 都是字符串形式的数字。
 * `liked` **不等于** `attitudes` 求和（实测 19248 vs 19243），两者独立统计。
 */
export interface FeedItemRts {
  liked: string;
  collected: string;
  reposted: string;
  commented: string;
  attitudes: FeedAttitude[];
}

/** 内容可见性 / 评论开关 */
export interface FeedItemConfig {
  itemVisibility: number;
  commentSubmission: number;
}

/** 推荐会话标识（埋点关联 ID） */
export interface FeedTrack {
  requestId: string;
}

/** 推荐流里的一条 */
export interface FeedEntry {
  item: FeedItem;
  user: FeedUser;
  tags: FeedTag[];
  /** 我是否点过赞 / 收藏 */
  itemRel: FeedItemRel;
  userRel: FeedUserRel;
  /** 互动计数 */
  itemRts: FeedItemRts;
  itemConfig: FeedItemConfig;
  recommendationLabels?: unknown[];
  nameCardsInfo?: unknown;
  /** 所属游戏 —— **只有**作者作品列表（`user/item/list-v2`）的条目带这个字段 */
  game?: FeedGameRef;
  /** 所属分区 —— 同上，只有作者作品列表带 */
  cate?: FeedCateRef;
  /** 热门评论 —— **只有**视频连播流（`video/rec/index`）的条目带这个字段 */
  hotComment?: FeedCommentEntry;
}

/** 条目里内联的「游戏」引用 */
export interface FeedGameRef {
  gameId: number;
  name: string;
}

export type FeedView =
  | { kind: "detail"; entry: FeedEntry; origin?: DOMRect | null; animateIn?: boolean; switchDir?: "next" | "prev" }
  | { kind: "search" }
  | { kind: "profile"; authorId: string; origin?: DOMRect | null }
  | { kind: "notifications" }
  | { kind: "collection" }
  | { kind: "volume"; volumeId: string }
  | { kind: "relations" }
  | { kind: "boards"; startTagId?: number | null; initialSort?: 1 | 2 | 4; initialGameId?: number }
  | { kind: "tag"; tagId: number; origin?: DOMRect | null }
  | { kind: "compose"; editingId?: string | null; initial?: import("@/types/feedWeb").FeedDraft | Record<string, unknown> | null }
  | { kind: "creations" }
  | { kind: "web-comments"; entry: FeedEntry };

/** 条目里内联的「分区」引用 */
export interface FeedCateRef {
  id: number;
  name: string;
}

/** `get_skland_feed` 的返回 */
export interface FeedPage {
  list: FeedEntry[];
  /** 下一页游标；空串表示没有下一页 */
  pageToken: string;
  pageSize: number;
  hasMore: boolean;
  track?: FeedTrack;
}

/** 评论的互动计数 */
export interface FeedCommentRts {
  liked: string;
  commented: string;
}

/** 我对评论的操作状态 */
export interface FeedCommentRelation {
  like: boolean;
  collect: boolean;
}

/** 评论主体 */
export interface FeedComment {
  id: string;
  userId: string;
  level: number;
  itemId: string;
  itemUserId: string;
  parentId: string;
  parentUserId: string;
  replyToSubCommentId: string;
  replyToSubCommentUserId: string;
  document: FeedDocument;
  caption: unknown[];
  images: FeedImage[];
  status: number;
  operationStatus: number;
  auditStatus: number;
  sortWeight: number;
  createdAtTs: string;
  firstIp: string;
  firstIpLocation: string;
  firstLocale: string;
}

/** 评论列表里的一条 */
export interface FeedCommentEntry {
  comment: FeedComment;
  /** 楼中楼里「回复给谁」（网页版 `meta.replyToUser`） */
  replyToUser?: FeedUser;
  user: FeedUser;
  commentRts: FeedCommentRts;
  commentRelation: FeedCommentRelation;
  userRelation: FeedUserRel;
  relatedItemState: { first: boolean; pinned: boolean };
  relatedItemUserState: { like: boolean };
  /** 服务端内联的回复预览（没有预览不代表没有回复，见 `commentRts.commented`） */
  subComments: FeedCommentEntry[];
}

/** `get_skland_feed_comments` 的返回 */
export interface FeedCommentPage {
  list: FeedCommentEntry[];
  pageToken: string;
  pageSize: number;
  hasMore: boolean;
  /** 评论总数（仅评论列表有） */
  total: number;
}

export type FeedCommentSort = "hot" | "new";

/**
 * 网页版评论回包的一条楼中楼：`{ meta, subMetas }`。
 *
 * 与 App 的 `FeedCommentEntry`（平铺 `comment` / `user`）不是同一形状：
 * `meta` 里装着评论本体、作者与计数，`subMetas` 是子回复。整体按 `unknown`
 * 透传给前端解析（后端不复制一套解析口径）。
 */
export interface FeedReplyEntry {
  meta: FeedCommentEntry & { replyToUser?: FeedUser };
  subMetas: FeedReplyEntry[];
}

/** `get_skland_feed_comment_replies` 的返回 */
export interface FeedReplyPage {
  list: FeedReplyEntry[];
  pageToken: string;
  pageSize: number;
  hasMore: boolean;
  header: unknown;
}

/**
 * 一条评论在两种信封里的共同正文：App 是 `comment.document` + `comment.images`；
 * Web 是 `meta.comment` + `meta.commentRts` + 兄弟字段 `subMetas`。统一成 App 形状，
 * 以免只取 Web 的 `textSlice` 让表情消失、或只认 `format` 丢掉图片评论。
 * `textSlice` 是纯文案兜底，不能把 `format` 里的富文本行内样式覆盖掉。
 */
export function commentDocument(comment: FeedComment): FeedDocument {
  const raw = comment as FeedComment & {
    format?: string | { data?: LegacyCommentBlock[] };
    textSlice?: { id: string; c: string }[];
    linkSlice?: { id: string; c: string }[];
    atSlice?: { id: string; c: string; u?: string }[];
    /** Web 回包的附件切片（按 `contentId` 引用） */
    imageListSlice?: FeedImage[];
  };
  if (comment.document?.blockIds?.length) return comment.document;
  const id = comment.id || "comment";
  const blockMap: Record<string, FeedBlock> = {};
  const blockIds: string[] = [];
  const push = (text: FeedText) => {
    const key = `${id}-${blockIds.length}`;
    blockIds.push(key);
    blockMap[key] = { id: key, parentId: id, kind: "text", text };
  };
  const slices = new Map((raw.textSlice ?? []).map((x) => [x.id, x.c]));
  const links = new Map((raw.linkSlice ?? []).map((x) => [x.id, x.c]));
  const ats = new Map((raw.atSlice ?? []).map((x) => [x.id, x]));
  const images = new Map((raw.imageListSlice ?? []).map((image) => [image.id, image]));
  let legacy = raw.format;
  if (typeof legacy === "string" && legacy.trim()) {
    try { legacy = JSON.parse(legacy) as typeof legacy; } catch { legacy = undefined; }
  }
  const blocks: LegacyCommentBlock[] = typeof legacy === "object" && Array.isArray(legacy?.data) ? legacy.data : [];
  for (const block of blocks) {
    const runs: FeedInlineElement[] = [];
    for (const part of block.contents ?? []) {
      const contentId = String(part.contentId ?? "");
      const text = slices.get(contentId) ?? "";
      /*
       * 旧版 `format` 的行内类型是**字符串**（`"text"` / `"link"` / `"mention"` /
       * `"emoji"` / `"sticker"` / `"image"`），不是数字枚举 —— 早先按数字解析会把
       * 整条回复解析成空白。实测楼中楼回包：`{"type":"text","contentId":"0"}`，
       * 表情以 `[爱你]` 的形式落在 `textSlice[].c` 里（带零宽字符）。
       */
      switch (part.type) {
        case "link": {
          const link = links.get(String(part.linkId ?? contentId)) ?? "";
          if (text) runs.push({ kind: "link", link: { link, text } });
          break;
        }
        case "mention": {
          const at = ats.get(contentId);
          if (at?.c) runs.push({ kind: "at", at: { id: at.u ?? "", text: at.c } });
          else if (text) runs.push({ kind: "text", text: { text } });
          break;
        }
        case "at": {
          const at = ats.get(contentId);
          if (at?.c) runs.push({ kind: "at", at: { id: at.u ?? "", text: at.c } });
          else if (text) runs.push({ kind: "text", text: { text } });
          break;
        }
        case "emoji": {
          const asset = String(part.id ?? "");
          if (asset) { runs.push({ kind: "sticker", sticker: { id: asset, text: asset.split("__").pop() || asset } }); break; }
          const name = String(part.name ?? "");
          if (name) runs.push({ kind: "emoji", emoji: { id: `skland_emoji__${name}`, text: name } });
          else if (text) runs.push({ kind: "text", text: { text } });
          break;
        }
        case "small_emoji": {
          const name = text.replace(/[\u200b\s]/g, "");
          if (name) runs.push({ kind: "emoji", emoji: { id: `skland_emoji__${name}`, text: name } });
          break;
        }
        case "sticker": {
          const asset = String(part.id ?? "");
          if (asset) runs.push({ kind: "sticker", sticker: { id: asset, text: asset } });
          break;
        }
        case "image": {
          const image = images.get(contentId) ?? images.get(String(part.imageId ?? ""));
          if (image) {
            runs.push({
              kind: "image",
              text: { text: image.description || "image" },
              image,
            });
          }
          break;
        }
        default: {
          if (!text) break;
          /*
           * 表情在旧格式里就是 `textSlice[].c` 里的「[爱你]」占位（零宽字符 +
           * 方括号 + 文案）。渲染层已能按 `emoji` 显示真图，但清单 id 无法从这段
           * 文案反推，所以这里保留为普通文本 —— 至少字还在，不会整条回复空白。
           */
          runs.push({ kind: "text", text: { text }, ...(part.bold ? { bold: true } : {}) });
        }
      }
    }
    if (runs.length) push({ inlineElements: runs, kind: "body" });
  }
  if (blockIds.length) return { id, blockIds, blockMap, authorMap: {}, version: "legacy" };
  /*
   * Web 回包可能只剩 `textSlice` 的纯文案（没有 `format`）。拿它兜底，
   * 至少比一条空卡片强。
   */
  const fallback = raw.textSlice?.map((x) => x.c).join("") || "";
  if (fallback) push({ inlineElements: [{ kind: "text", text: { text: fallback } }], kind: "body" });
  return { id, blockIds, blockMap, authorMap: {}, version: "" };
}
interface LegacyCommentBlock {
  contents?: {
    type?: string;
    contentId?: string | number;
    name?: string;
    id?: string;
    linkId?: string | number;
    imageId?: string;
    bold?: boolean;
    foregroundColor?: string;
  }[];
}

/** 评论正文（Web 回包里的 `meta.comment` 经此即可交给原生文档解析）。 */
export function commentBodyRuns(comment?: FeedComment | null): FeedInlineRun[][] {
  return documentRuns(comment ? commentDocument(comment) : null);
}

export function commentEntries(
  page:
    | FeedCommentEntry[]
    | FeedReplyEntry[]
    | { list: FeedCommentEntry[] | FeedReplyEntry[] },
): FeedCommentEntry[] {
  const list = (Array.isArray(page) ? page : page.list ?? []) as (
    | FeedCommentEntry
    | FeedReplyEntry
  )[];
  return list.map((raw) => {
    const entry = raw as FeedCommentEntry & { meta?: FeedCommentEntry };
    /*
     * 网页版的条目**没有** `comment` 字段（正文在 `meta.comment` 里），
     * 所以这里必须用可选链 —— 否则读 `entry.comment.document` 会直接抛
     * `Cannot read properties of undefined`，整个楼中楼列表渲染不出来。
     */
    if (entry.comment?.document?.blockIds?.length) return entry;
    const wire = entry as unknown as FeedCommentEntry & {
      meta?: FeedCommentEntry;
      subMetas?: FeedReplyEntry[];
      subComments?: FeedCommentEntry[];
    };
    const meta = wire.meta ?? entry;
    if (!meta.comment) return entry;
    return {
      ...meta,
      replyToUser: (meta as FeedCommentEntry & { replyToUser?: FeedUser })
        .replyToUser,
      comment: {
        ...meta.comment,
        document: commentDocument(meta.comment),
        images: meta.comment.images?.length
          ? meta.comment.images
          : ((meta.comment as FeedComment & { imageListSlice?: FeedImage[] }).imageListSlice ?? []),
      },
      /*
       * 楼中楼里的子回复还是网页版信封（`meta` / `subMetas`），要**递归**
       * 归一化 —— 否则子回复的正文仍是未解析的旧格式，渲染成空白。
       */
      commentRelation:
        meta.commentRelation ?? (meta as FeedCommentEntry & { state?: { like?: boolean; collect?: boolean } }).state ?? { like: false, collect: false },
      subComments: wire.subMetas
        ? commentEntries(wire.subMetas)
        : (wire.subComments ?? []),
    };
  });
}

/** 内容详情（比列表项多 document 与 hotComment） */
export interface FeedItemDetail {
  item: FeedItem;
  user: FeedUser;
  tags: FeedTag[];
  itemRel: FeedItemRel;
  userRel: FeedUserRel;
  itemRts: FeedItemRts;
  itemConfig: FeedItemConfig;
  hotComment?: FeedCommentEntry;
}

/** 游戏基础信息 */
export interface FeedGame {
  gameId: number;
  name: string;
  iconUrl: string;
  backgroundUrl: string;
  description: string;
}

/** 游戏列表项 */
export interface FeedGameEntry {
  game: FeedGame;
}

/* ---------- 工具函数 ---------- */

/**
 * 字符串计数 → 数字。解析失败按 0 处理。
 *
 * 服务端返回的 `"19248"` 不能直接参与数值比较/格式化的混合运算。
 */
export function toCount(value: string | number | null | undefined): number {
  if (typeof value === "number") return Number.isFinite(value) ? value : 0;
  const parsed = Number.parseInt(String(value ?? "").trim(), 10);
  return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * 字符串时间戳（秒）→ 毫秒。
 *
 * 服务端的 `createdAtTs` 是**秒**，`Date` 要毫秒。
 */
export function toMillis(ts: string | number | null | undefined): number {
  const seconds = toCount(ts);
  return seconds > 0 ? seconds * 1000 : 0;
}

/**
 * 推荐流里要展示的缩略图 URL：优先小尺寸档位，避免拉原图。
 *
 * 视频帖常常**没有 `imageList`**（只有 `videoList[].cover`），所以最后回退到
 * 视频封面 —— 否则卡片上会是一块「暂无封面」，而 `coverAspect` 却按视频封面
 * 算出了比例，两者对不上。
 */
export function feedThumbnailUrl(item: FeedItem): string {
  const image =
    item.cover ?? item.imageList[0] ?? item.videoList[0]?.cover;
  return image ? feedImageThumbnailUrl(image) : "";
}

/** 缩略图优先用小尺寸 CDN 档，避免信息流一次加载多张原图。 */
export function feedImageThumbnailUrl(image: FeedImage): string {
  for (const style of ["thirdScreen", "halfScreen"]) {
    const info = image.infos?.find((i) => i.style === style && i.url);
    if (info) return info.url;
  }
  return image.url;
}

/**
 * 富文本行内片段：可直接渲染的一段文字 + 它的样式与目标。
 *
 * 与 `FeedInlineElement` 的区别是「已经归一化」：四种非 `text` 的 kind 都变成
 * 普通可显示文本（`text` 字段一定有值），链接额外带 `href`，样式键都落到
 * 明确的布尔/字符串上。渲染层不需要再关心服务端到底下发了哪几个键。
 */
export interface FeedInlineRun {
  /**
   * `rule` 不是服务端的行内元素，而是 `horizontalLine` **块**在段落流里的
   * 占位（见 `documentRuns`）。分隔线在正文里是「独立一行、没有文字」，
   * 用扁平化的 `FeedInlineRun[][]` 表达时只能这么做；渲染层见到它就画
   * `<hr>`，不要去找 `text` 的内容。
   */
  kind: "text" | "emoji" | "sticker" | "link" | "at" | "rule" | "image";
  /** 必非空（空片段在生成时就被丢掉）；`rule` 是空串 */
  text: string;
  /**
   * 仅 `emoji` / `sticker` 存在：贴纸清单里的资源 id，交给
   * [`stickerAssets.ts`](@/utils/stickerAssets) 换成图片。
   *
   * 与 `text` 是**并列**关系而不是取代关系 —— 图没下来（离线、清单里没有
   * 这个 id）时仍要用 `text` 画文字胶囊，两者缺一不可。
   */
  assetId?: string;
  /** 仅 `kind === "link"` 且服务端给了地址时存在 */
  href?: string;
  color?: string;
  bold?: boolean;
  italic?: boolean;
  strikeThrough?: boolean;
  underline?: boolean;
  /** `image` 块保留原图尺寸与 CDN 图片；不是 item.imageList 的缩略图。 */
  image?: FeedImage;
  /** `text` 块的语义级别（body / heading1 / heading2） */
  textKind?: string;
  /** `image` 块的排版对齐 */
  align?: string;
}

/**
 * 单个行内元素 → 渲染片段。载荷缺失（服务端字段不全）时返回 `null` 而不是
 * 空串，避免在段落里留下无意义的占位。
 */
function inlineRun(el: FeedInlineElement): FeedInlineRun | null {
  const kind =
    el.kind === "emoji" ||
    el.kind === "sticker" ||
    el.kind === "link" ||
    el.kind === "at" ||
    el.kind === "image"
      ? el.kind
      : "text";

  const text =
    kind === "emoji"
      ? el.emoji?.text ?? ""
      : kind === "sticker"
        ? el.sticker?.text ?? ""
        : kind === "link"
          ? el.link?.text ?? ""
      : kind === "at"
        ? el.at?.text ?? ""
        : kind === "image"
          ? el.text?.text ?? ""
        : el.text?.text ?? "";

  if (!text) return null;

  const run: FeedInlineRun = { kind, text };
  if (kind === "link" && el.link?.link) run.href = el.link.link;
  if (kind === "emoji" && el.emoji?.id) run.assetId = el.emoji.id;
  if (kind === "sticker" && el.sticker?.id) run.assetId = el.sticker.id;
  if (kind === "image" && el.image?.url) run.image = el.image;
  if (el.color) run.color = el.color;
  if (el.bold) run.bold = true;
  if (el.italic) run.italic = true;
  if (el.strikeThrough) run.strikeThrough = true;
  if (el.underline) run.underline = true;
  return run;
}

/**
 * 富文本 → 段落数组，每段是一串带样式的行内片段。
 *
 * 处理三种块：
 * - `text` 块 → 行内片段；`text.kind` 是 `heading1` / `heading2` 时把级别挂到
 *   本段第一个片段上（渲染层据此加粗放大）。
 * - `image` 块 → **保留**，按块顺序插在正文里。
 *   `item.imageList` 不能替代正文块：文字帖（`viewKind=3`）的图片只在正文中显示，
 *   不作为卡片/详情图集；图片帖是否显示图集由 `viewKind=2` 决定。
 *   活动帖「结果公示」里的三张获奖名单图只出现在 `image` 块中，跳过它们会让
 *   整个「结果公示」在正文里**整段消失**。
 * - `horizontalLine` 是正文作者手插的分隔线（抓包里 4 处，`{"kind":"2"}` /
 *   `{"kind":"4"}` 是样式档位，语义相同），用一条 `kind: "rule"` 的空片段表示。
 *
 * 拼接后整段为空白的部分会被丢掉 —— 服务端会下发只有换行符的块，留着会
 * 在正文里变成一片空行。
 */
export function documentRuns(
  doc?: FeedDocument | null,
  images?: FeedImage[],
): FeedInlineRun[][] {
  if (!doc?.blockIds?.length) return [];
  const paragraphs: FeedInlineRun[][] = [];
  /*
   * 正文块里的图与 `item.imageList` 是**同一批图**（id 相同），但两处的元数据
   * 完整度不同：块里的 `image.infos` **实测为空数组**，而 `imageList` 里那份
   * 带齐 5 档 CDN 尺寸（origin / halfScreen / fullScreen / …）。
   *
   * 少了这一步，渲染层只能拿到原图地址（4000×6000 级别的原图，600KB+），
   * 既慢又大；补上之后就能选 `fullScreen` 档（1404 宽），与图集里已有的
   * `preferredImageUrl` 口径一致。
   */
  const byId = new Map((images ?? []).map((image) => [image.id, image]));
  for (const id of doc.blockIds) {
    const block = doc.blockMap?.[id];
    if (!block) continue;
    if (block.kind === "image" && block.image?.url) {
      const richer = byId.get(block.image.id);
      const image =
        richer && !block.image.infos?.length
          ? { ...block.image, infos: richer.infos }
          : block.image;
      paragraphs.push([
        { kind: "image", text: image.description || "image", image, align: block.align },
      ]);
      continue;
    }
    if (block.kind === "horizontalLine") {
      paragraphs.push([{ kind: "rule", text: "" }]);
      continue;
    }
    if (block.kind !== "text") continue;
    const runs = (block.text?.inlineElements ?? [])
      .map(inlineRun)
      .filter((run): run is FeedInlineRun => run !== null);
    if (runs.length === 0) continue;
    if (runs.every((run) => !run.text.trim())) continue;
    /*
     * 标题块（`text.kind` 为 `heading1` / `heading2`）在渲染层要更粗一号。
     * 这里把级别挂到**本段第一个片段**上，而不是另插一个零宽字符占位 ——
     * 占位片段会让「本段是不是标题」只能靠比对那个魔法字符来判断，
     * 而片段自身已经带着 `textKind`，渲染层读第一段就够了。
     */
    const headingKind = block.text?.kind;
    if (headingKind && /^heading[1-6]$/.test(headingKind)) {
      runs[0] = { ...runs[0], textKind: headingKind };
    }
    paragraphs.push(runs);
  }
  return paragraphs;
}

/**
 * 取富文本纯文本（段落数组）。
 *
 * 只保留 `kind === "text"` 的片段 —— 用于**搜索**（`feed-collection-view`
 * 把正文拼进 haystack）。表情 / 贴纸 / @提及 的文案不参与匹配，否则搜「加油」
 * 会命中一堆只发了个表情的帖子。显示请用 `documentRuns`。
 */
export function documentParagraphs(doc?: FeedDocument | null): string[] {
  if (!doc?.blockIds?.length) return [];
  return doc.blockIds
    .map((id) => doc.blockMap?.[id])
    .filter((block): block is FeedBlock => Boolean(block) && block!.kind === "text")
    .map((block) =>
      (block.text?.inlineElements ?? [])
        .filter((el) => el.kind === "text")
        .map((el) => el.text?.text ?? "")
        .join(""),
    )
    .filter((line) => line.trim().length > 0);
}

/** `gameId` → i18n key 后缀（0=全部, 1=明日方舟, 3=终末地, 100/101=社区）。 */
export const FEED_GAME_LABEL_KEY: Record<number, string> = {
  0: "media_feed_page.game_all",
  1: "media_feed_page.game_arknights",
  2: "media_feed_page.game_exastris",
  3: "media_feed_page.game_endfield",
  4: "media_feed_page.game_popucom",
  100: "media_feed_page.game_nast",
  101: "media_feed_page.game_openup",
};

/* ---------- 作者主页 ---------- */

/**
 * 作者的社区计数。
 *
 * ⚠️ 字段名与内容的 `FeedItemRts` **不同**（这里是 `collect` / `comment`，
 * 内容是 `collected` / `commented`），值同样都是字符串数字。
 */
export interface FeedUserRts {
  liked: string;
  collect: string;
  comment: string;
  follow: string;
  fans: string;
  black: string;
  /** 发布数。服务端字段名就是 `pub` */
  pub: string;
}

/** 主页背景图 */
export interface FeedBackground {
  id: number;
  url: string;
  resourceKind: number;
}

/** 分享信息 */
export interface FeedShare {
  link: string;
}

/** `userInfo` 这一层（`GET /api/v1/user/center` 的 `data.userInfo`） */
export interface FeedUserInfoBlock {
  user: FeedUser;
  userRts: FeedUserRts;
  relation: FeedUserRel;
  background?: FeedBackground;
  share?: FeedShare;
}

/** `GET /api/v1/user/center` 的 `data` */
export interface FeedUserCenter {
  userInfo: FeedUserInfoBlock;
}

/* ---------- 关注 / 粉丝列表（`GET /api/v1/relation/list`） ---------- */

/**
 * 关系列表里的用户计数。
 *
 * ⚠️ 与 {@link FeedUserRts} **不是同一个结构**：这里只有 `follow` / `fans`
 * 两个键（字符串数字），`user/center` 的那份有 7 个键。混用会静默拿到 0。
 */
export interface FeedRelationUserRts {
  follow: string;
  fans: string;
}

/** IM 通道信息（本应用暂不使用） */
export interface FeedRelationIm {
  /** IM 通道的用户 id（不是社区用户 id） */
  imUid: string;
  noReminder: boolean;
}

/**
 * 关系列表里的一项（一个用户）。
 *
 * `user` 与内容列表里的 `user` **完全同构**，可直接复用 `FeedUser`。
 */
export interface FeedRelationEntry {
  user: FeedUser;
  /** 我（当前账号）与该用户的关系 */
  relation: FeedUserRel;
  /** 该用户自己的关注数 / 粉丝数 */
  userRts: FeedRelationUserRts;
  im?: FeedRelationIm;
}

/**
 * `GET /api/v1/relation/list` 的 `data`。
 *
 * ⚠️ `pageToken` 是 base64 字符串（实测 `MTI0NzE2MDE=`），**原样回传**。
 */
export interface FeedRelationPage {
  list: FeedRelationEntry[];
  pageToken: string;
  pageSize: number;
  hasMore: boolean;
}

/* ---------- 搜索 ---------- */

/** 搜索热词的一项 */
export interface FeedHotKeyword {
  keyword: string;
  /** 1 = 普通热词，2 = 活动/专题 */
  icon: number;
}

/**
 * 角色卡横幅（干员立绘）。
 *
 * 实测 `width` / `height` 是**数字**（1841 × 546），比普通封面宽得多，
 * 所以展示时要显式给宽高比，不能直接用 `coverAspect` 那套封面比例。
 */
export interface FeedCharacterKv {
  url: string;
  width: string | number;
  height: string | number;
  format: string;
}

/** 干员 / 角色基础信息（`head.characterList[].character`）。 */
export interface FeedSearchCharacter {
  id: string;
  name: string;
  /** 英文名，可能为空串 */
  subName?: string;
  /** 星级（0–6） */
  rarity: number;
  professionIcon?: string;
  darkProfessionIcon?: string;
  /** 子职业名（「中坚术师」这种） */
  subProfessionName?: string;
  characterKv?: FeedCharacterKv | null;
  /** 干员详情页（`https://game.skland.com/...`） */
  link?: string;
}

/** 一张角色聚合卡（`head.characterList` 的一项）。 */
export interface FeedSearchCharacterCard {
  cardId: number;
  /** `"arknightsCharacter"` 之类，用于区分卡片形态 */
  kind?: string;
  character?: FeedSearchCharacter | null;
  /**
   * 同一份数据的另一个键名（与 `character` 逐字段相同）。
   *
   * 抓包里两个键同时存在，内容是同一份 —— 读的时候优先 `character`，
   * 取不到再退到这里，免得服务端哪天只留一个。
   */
  arknightsCharacter?: FeedSearchCharacter | null;
  /** 卡片附带的资源分组（工具 / 内容 / 合集），结构多变，前端暂不展开 */
  list?: unknown[];
}

/** 顶部聚合区里的一条话题。 */
export interface FeedSearchTagCard {
  tag: FeedTag;
  tagRts?: unknown;
  relation?: FeedUserRel;
}

/**
 * `GET /api/v2/search/item` 的 `data`。
 *
 * ⚠️ `head` 里的字段**数量与内容随关键词变化**：搜「刻俄柏」时只有
 * `characterList` 非空（`tagList` / `activityList` / `bannerList` 全是空数组）。
 * 所以前端必须逐个判空，不能假设某个字段一定存在或一定非空。
 */
export interface FeedSearchPage {
  list: FeedEntry[];
  pageToken: string;
  pageSize: number;
  hasMore: boolean;
  /** 顶部聚合区（角色 / 话题 / 横幅 / 活动 / 用户） */
  head?: {
    headlineList?: unknown[];
    bannerList?: unknown[];
    tagList?: FeedSearchTagCard[];
    userList?: unknown[];
    characterList?: FeedSearchCharacterCard[];
    activityList?: unknown[];
  };
}

/* ---------- 视频连播 ---------- */

/**
 * 一条「连播队列」条目 = 普通推荐条目 + 视频条目必然存在的那条视频。
 *
 * 前端不另建类型：连播流返回的就是 [`FeedPage`]（条目多带 `hotComment`）。
 * 这里只是把「播到队尾就再拉一页」所需的状态收敛成一个可读的名字。
 */
export interface VideoFeedCursor {
  /** 会话 ID（`listId`，驼峰 —— 与推荐流的 `list_id` 不同） */
  listId: string;
  /** 下一次请求的游标：**队尾那条内容的 id** */
  startId: string;
  hasMore: boolean;
}

/* ---------- 消息中心 ---------- */

/**
 * 通知 cover。
 *
 * ⚠️ 与内容的 [`FeedImage`] **不是同一个结构**：没有 `infos` / `kind` / `isAIGC`，
 * 宽高与字节数是数字。活动封面还会多带 `link` / 时间窗字段。
 */
export interface FeedNotificationCover {
  url: string;
  width: string | number;
  height: string | number;
  size: string | number;
  format: string;
  /** 以下只有活动封面才有 */
  link?: string;
  startAtTs?: string | number;
  timingStatus?: number;
  kind?: string;
  gameId?: number;
  activityStartAtTs?: string | number;
  activityEndAtTs?: string | number;
  activityTimingStatus?: number;
  createdAtTs?: string | number;
  updatedAtTs?: string | number;
}

/**
 * 通知中心的一条消息（`latestMessage` / `notification`）。
 *
 * ⚠️ `kind` 是「数字 1」或「字符串 `"activity"` / `"newsCenter"`」二选一，
 * 所以这里保留原始联合类型，取值请走 {@link notificationKind}。
 */
export interface FeedUnreadMessage {
  id: string;
  kind?: string | number | null;
  recipientKind?: number;
  recipientIds?: string[];
  assistantId?: string;
  title: string;
  content: string;
  cover?: FeedNotificationCover | null;
  buttonName?: string;
  buttonLink?: string;
  link?: string;
  timingStatus?: number;
  relevantObjectId?: string;
  relevantObjectType?: number;
  appeal?: number;
  startAtTs?: string | number;
  createdAtTs?: string | number;
  updatedAtTs?: string | number;
  recipientUrl?: string;
  gameId?: number;
  activityStartAtTs?: string | number;
  activityEndAtTs?: string | number;
  activityTimingStatus?: number;
}

/**
 * `kind` 归一化成字符串：数字 → `"1"`，字符串原样，缺失 → 空串。
 *
 * 用它可以 `switch` 出 `"activity"` / `"newsCenter"` / 系统消息，而不用在
 * 每个调用点各写一遍 `typeof === "number"` 的分支。
 */
export function notificationKind(message: FeedUnreadMessage): string {
  const { kind } = message;
  if (typeof kind === "number") return String(kind);
  if (typeof kind === "string") return kind;
  return "";
}

/** 只关心「有没有更多」的分组（系统消息 / 通知 / 创作消息 / 收益…）。 */
export interface FeedUnreadBucket {
  hasMore: boolean;
  /** 只有 `unread/latest` 才带 */
  latestMessage?: FeedUnreadMessage | null;
}

/** `GET /api/v1/unread/count` 与 `/unread/latest` 的 `data`（两者同构）。 */
export interface FeedUnreadCount {
  reminderUnreadCount: { liked: string; collected: string; replied: string };
  systemMessageUnreadCount: FeedUnreadBucket;
  notificationUnreadCount: FeedUnreadBucket;
  creatorMessageCount: FeedUnreadBucket;
  relationUnreadCount: { fans: string };
  atUnreadCount: { at: string };
  incomeMessageUnreadCount: FeedUnreadBucket;
  notificationActivityUnreadCount: FeedUnreadBucket;
  notificationNewsCenterUnreadCount: FeedUnreadBucket;
  /** 未读总数（字符串数字） */
  total: string;
}

/**
 * 「有未读」的通栏总数 —— **不要直接用 `total` 字段**。
 *
 * 抓包（`F:\catch2` seq 183 / 277 / 289 / 303 / 309 / 321 / 322 / 324）显示
 * 服务端的 `total` **只统计互动提醒**（赞/收藏/回复/粉丝/@），五个
 * `latestMessage` 分组一条都不算。结果是：一个只有系统消息和活动通知的新账号
 * 拿到的 `total` 是 `"0"`，顶部铃铛永远不亮，用户以为消息中心是空的
 * （这正是「消息中心空白没有获取到消息」的直接成因）。
 *
 * 所以角标改由这里算：互动 5 项之和 + **有 `hasMore` 的分组数**。分组不带
 * 条数（只有一个 `hasMore`），按 1 计就够表达「那边还有东西没读」。
 */
export function unreadTotalCount(count: FeedUnreadCount | null): number {
  if (!count) return 0;
  const interactions =
    toCount(count.reminderUnreadCount?.liked) +
    toCount(count.reminderUnreadCount?.collected) +
    toCount(count.reminderUnreadCount?.replied) +
    toCount(count.relationUnreadCount?.fans) +
    toCount(count.atUnreadCount?.at);
  const buckets = [
    count.systemMessageUnreadCount,
    count.notificationUnreadCount,
    count.creatorMessageCount,
    count.incomeMessageUnreadCount,
    count.notificationActivityUnreadCount,
    count.notificationNewsCenterUnreadCount,
  ].filter((bucket) => bucket?.hasMore).length;
  return interactions + buckets;
}

/** 发布通知的运营/机器人账号（`assistant`）。 */
export interface FeedAssistant {
  id: string;
  nickname: string;
  profile: string;
  avatarUrl: string;
  /** 官方账号是 `"0"` */
  userId: string;
}

/** 活动列表项：一条通知 + 发布它的运营账号。 */
export interface FeedNotificationActivity {
  notification: FeedUnreadMessage;
  assistant: FeedAssistant;
}

/** `GET /api/v1/notification/activity/list` 的 `data`。 */
export interface FeedNotificationActivityPage {
  list: FeedNotificationActivity[];
  /** base64 游标，原样回传 */
  pageToken: string;
  pageSize: number;
  hasMore: boolean;
}

/* ---------- 合集（Volume） ---------- */

/** 合集封面（没有 `size` / `format` / `infos`，宽高是数字）。 */
export interface FeedVolumeCover {
  id: string;
  url: string;
  width: string | number;
  height: string | number;
}

/** 合集内的条目引用（只有 id + 加入时间）。 */
export interface FeedVolumeItemRef {
  itemId: string;
  createdAt: string | number;
}

/** 合集的历史版本快照（服务端字段名是 **`Snapshots`**，大写 S）。 */
export interface FeedVolumeSnapshot {
  title: string;
  content: string;
  cover?: FeedVolumeCover | null;
  avgHue: string;
  version: number;
  createdAtTs: string | number;
  ipLocation: string;
}

/** 合集主体。 */
export interface FeedVolume {
  id: string;
  title: string;
  content: string;
  cover?: FeedVolumeCover | null;
  avgHue: string;
  auditStatus: number;
  status: number;
  createdAtTs: string | number;
  updatedAtTs: string | number;
  userId: string;
  items: FeedVolumeItemRef[];
  operationStatus: number;
  /** ⚠️ 后端用 `#[serde(rename = "Snapshots")]` 显式对齐 */
  snapshots?: FeedVolumeSnapshot[];
  version: number;
  editVersion: number;
}

/** 合集的互动计数（全是字符串数字）。 */
export interface FeedVolumeRts {
  collected: string;
  viewed: string;
  itemNumber: string;
}

/** 我与合集的关系。 */
export interface FeedVolumeRel {
  collect: boolean;
}

/** 合集列表里的一项。 */
export interface FeedVolumeEntry {
  volume: FeedVolume;
  user: FeedUser;
  volumeRts: FeedVolumeRts;
  volumeRel: FeedVolumeRel;
  /** 抓包里是空数组，保留原始结构 */
  topItems?: unknown;
}

/** `GET /api/v2/item/volume/list` 的 `data`。 */
export interface FeedVolumePage {
  list: FeedVolumeEntry[];
  pageToken: string;
  pageSize: number;
  hasMore: boolean;
}

/** `GET /api/v2/item/volume/info` 的 `data`（没有 `list` 包装）。 */
export interface FeedVolumeDetail {
  volume: FeedVolume;
  user: FeedUser;
  volumeRts: FeedVolumeRts;
  volumeRel: FeedVolumeRel;
}
