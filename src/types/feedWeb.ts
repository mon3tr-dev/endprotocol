import type { FeedEntry, FeedImage, FeedReplyEntry, FeedUser } from "@/types/feed";

/** 网页版 Feed 扩展类型。字段依据真连返回与官方 bundle。 */
export interface FeedWebImage {
  url?: string;
  darkModeUrl?: string;
  width?: number | string;
  height?: number | string;
  size?: number | string;
  format?: string;
}
export interface FeedContentCategory {
  id: number;
  name: string;
  icon?: FeedWebImage;
}
/** 版区分区。`kind`: 20=普通分区 30=推荐 100=官方。
 *  `bannerOnOff` / `headlineOnOff` / `billboardOnOff` 由后端兼容数字 0/1 与 bool 后统一为 bool。 */
export interface FeedCate {
  id: number;
  gameId?: number;
  name: string;
  description?: string;
  kind: number;
  defaultSortType: number;
  allowedViewKinds: number[];
  contentCategories: FeedContentCategory[];
  nameIcon?: FeedWebImage;
  icon?: FeedWebImage;
  monoIcon?: FeedWebImage;
  bannerOnOff?: boolean;
  headlineOnOff?: boolean;
  billboardOnOff?: boolean;
}
export interface FeedBoardGame {
  gameId: number;
  name: string;
  iconUrl?: string;
  backgroundUrl?: string;
  description?: string;
  pcIconUrl?: string;
  pcBackgroundUrl?: string;
  pcUnderlyingGraphUrl?: string;
  backgroundStyle?: number;
  underlyingGraph?: FeedWebImage;
  tabIconNor?: FeedWebImage;
  tabIconSel?: FeedWebImage;
}
export interface FeedBoard {
  game: FeedBoardGame;
  cates: FeedCate[];
}
export interface FeedBulletin {
  id: string;
  kind: number;
  subkind: number;
  rank: number;
  gameId?: number;
  cateId?: number;
  link: string;
  createdAtTs?: string;
  updatedAtTs?: string;
  content: {
    title: string;
    cover?: FeedWebImage | null;
    appCover?: FeedWebImage | null;
    backgroundColor?: string;
    backgroundImage?: FeedWebImage | null;
    i18nTitle?: unknown;
  };
}
export interface FeedLiveNav {
  visible: boolean;
  liveId: string;
  name: string;
  icon: string;
  startRemainSec: string;
  endRemainSec: string;
}
export interface FeedAttitudeOption {
  id: "default" | "kiss" | "call" | "agree" | "cry" | "shock";
  name: string;
  static: string;
  default: boolean;
  weight: number;
  duration: number;
}
export interface FeedTagStats {
  discussionNum: string;
  publishNum: string;
  viewNum: string;
  newItemNum: string;
}
export interface FeedTagInfo {
  tag: { id: number; name: string; description: string; cover: string };
  tagRts: FeedTagStats;
  relation?: { follow: boolean };
  bulletins?: FeedBulletin | null;
}
export interface FeedTagFeedPage {
  list: FeedEntry[];
  pageToken: string;
  pageSize: number;
  hasMore: boolean;
  tag?: { id: number; name: string; description: string; cover: string };
}
export interface FeedWebCommentPage {
  list: { meta?: Record<string, unknown>; comment?: Record<string, unknown>; user?: FeedUser; commentRts?: { liked?: string; commented?: string }; state?: { like?: boolean }; relatedItemState?: { pinned?: boolean; first?: boolean } }[];
  subMetas?: { comment?: Record<string, unknown>; user?: FeedUser; commentRts?: { liked?: string; commented?: string }; state?: { like?: boolean } }[];
  pageToken: string;
  pageSize: number;
  hasMore: boolean;
  total: number;
  header: unknown;
}
export interface FeedWebUserHit {
  user: FeedUser;
  relation: { follow: boolean };
  userRts: { follow: string; fans: string };
}
export interface FeedWebTagHit extends FeedTagInfo {
  tagRts: FeedTagStats;
}
export interface FeedWebSearchPage<T> {
  list: T[];
  pageToken: string;
  pageSize: number;
  hasMore: boolean;
  head?: { tagList?: { tag: FeedTagInfo["tag"] }[]; characterList?: { character?: Record<string, unknown>; arknightsCharacter?: Record<string, unknown> }[] };
}
export interface FeedUploadedImage {
  id: string;
  url: string;
  width: number | string;
  height: number | string;
  size: number | string;
  format: string;
}
export interface FeedCommentDraft {
  itemId?: string;
  parentId: string;
  level: 1 | 2;
  text: string;
  emojiIds?: string[];
  /** 表情资源 id 与服务端显示文案（顶层由富文本文档原生保留）。 */
  emojis?: { id: string; name: string }[];
  images?: FeedUploadedImage[];
  /** 由 composer 构造的网页旧版 format JSON 字符串与 slices。 */
  format?: string;
  textSlice?: { id: string; c: string }[];
  atSlice?: { id: string; c: string; u?: string }[];
  linkSlice?: { id: string; c: string }[];
}
export type FeedCommentOrder = "hot" | "new" | "old";
export interface FeedDraft {
  title: string;
  gameId: number;
  cateId: number;
  contentCategoryId: number;
  tagIds: number[];
  viewKind: 2 | 3;
  text: string;
  images: FeedUploadedImage[];
  coverImageId: string;
  draftId: string;
  prePublishOn: boolean;
  isAigcStatementOn: boolean;
  downloadEnable: number;
  origin: number;
  publishedAtTs: string;
  volumeId: string;
}
export interface FeedMentionUser {
  id: string;
  nickname: string;
  avatar: string;
}
export interface FeedMentionPage {
  list: FeedMentionUser[];
  pageToken: string;
  hasMore: boolean;
}
/** 评论区表情选择器里已选中的小表情 / 大贴纸。 */
export interface FeedCommentExtra {
  id: string;
  title: string;
  kind: "emoji" | "sticker";
  url?: string;
}
export interface FeedCommentMention {
  uid: string;
  nickname: string;
}

/**
 * 把详情评论输入框的内容序列化成网页版 v1 评论载荷。
 * - 文本按换行拆段落；`@昵称` 命中已选用户时写成 `at` + `atSlice`。
 * - 小表情写成 `text` + `textSlice` 的零宽括号文案（服务端按文案识别表情）。
 * - 大贴纸直接写 `{type:"emoji", id}`，不带 slice。
 * - 图片进 `imageListSlice`（上传结果）。
 */
export function buildWebCommentDraft(options: {
  parentId: string;
  level?: 1 | 2;
  text: string;
  mentions?: FeedCommentMention[];
  extras?: FeedCommentExtra[];
  images?: FeedUploadedImage[];
}): FeedCommentDraft {
  const { parentId, level = 1, text, mentions = [], extras = [], images = [] } = options;
  const data: Record<string, unknown>[] = [];
  const textSlice: { id: string; c: string }[] = [];
  const atSlice: { id: string; c: string; u?: string }[] = [];
  let nextId = 0;
  const next = () => String(nextId++);
  const known = mentions
    .filter((m) => m.uid && m.nickname)
    .sort((a, b) => b.nickname.length - a.nickname.length);

  for (const line of text.split(/\r?\n/)) {
    const contents: Record<string, unknown>[] = [];
    let cursor = 0;
    while (cursor < line.length) {
      let hit: { index: number; token: string; mention: FeedCommentMention } | null = null;
      for (const mention of known) {
        const token = `@${mention.nickname}`;
        const index = line.indexOf(token, cursor);
        if (index < 0) continue;
        if (!hit || index < hit.index || (index === hit.index && token.length > hit.token.length)) {
          hit = { index, token, mention };
        }
      }
      if (!hit) {
        const rest = line.slice(cursor);
        if (rest) {
          const id = next();
          contents.push({ type: "text", contentId: id });
          textSlice.push({ id, c: rest });
        }
        break;
      }
      if (hit.index > cursor) {
        const id = next();
        contents.push({ type: "text", contentId: id });
        textSlice.push({ id, c: line.slice(cursor, hit.index) });
      }
      const id = next();
      contents.push({ type: "at", contentId: id });
      atSlice.push({ id, c: hit.mention.nickname, u: hit.mention.uid });
      cursor = hit.index + hit.token.length;
    }
    data.push({ type: "paragraph", contents });
  }

  for (const extra of extras) {
    if (extra.kind === "emoji") {
      const id = next();
      const name = extra.title.replace(/^skland_emoji__/, "");
      data.push({ type: "paragraph", contents: [{ type: "text", contentId: id }] });
      textSlice.push({ id, c: `[\u200b${name}\u200b]` });
    } else {
      data.push({ type: "paragraph", contents: [{ type: "emoji", id: extra.id }] });
    }
  }
  if (data.length === 0) data.push({ type: "paragraph", contents: [] });

  return {
    parentId,
    level,
    text,
    format: JSON.stringify({ version: 1, data }),
    textSlice,
    atSlice,
    linkSlice: [],
    images,
  };
}

export type FeedReplyRaw = FeedReplyEntry;

/** 将网页评论 meta 映射成统一的评论条目，保留服务端计数与状态。 */
export function webCommentEntries(rows: { meta: Record<string, unknown>; subMetas?: Record<string, unknown>[] }[]): import("@/types/feed").FeedCommentEntry[] {
  return rows.map((row) => {
    const m = row.meta as {
      comment: Record<string, unknown> & { document?: unknown; images?: unknown[] };
      user: FeedUser;
      commentRts?: { liked?: string; commented?: string };
      state?: { like?: boolean; collect?: boolean };
      relatedItemState?: { first?: boolean; pinned?: boolean };
      userRelation?: Record<string, boolean>;
      replyToUser?: FeedUser;
      subMetas?: unknown[];
    };
    return {
      comment: {
        ...m.comment,
        document: m.comment.document ?? { id: "", blockIds: [], blockMap: {}, authorMap: {}, version: "" },
        images: m.comment.images ?? m.comment.imageListSlice ?? [],
      } as import("@/types/feed").FeedComment,
      user: m.user,
      commentRts: { liked: m.commentRts?.liked ?? "0", commented: m.commentRts?.commented ?? "0" },
      commentRelation: { like: Boolean(m.state?.like), collect: Boolean(m.state?.collect) },
      userRelation: { follow: false, fans: false, black: false, blacked: false, blocked: false, fansAtTs: 0, ...m.userRelation } as import("@/types/feed").FeedUserRel,
      relatedItemState: { first: Boolean(m.relatedItemState?.first), pinned: Boolean(m.relatedItemState?.pinned) },
      relatedItemUserState: { like: false },
      replyToUser: m.replyToUser,
      // Web subMetas contain `{comment,...}` directly for children; normalize both shapes.
      subComments: [],
      subMetas: row.subMetas ?? [],
    } as import("@/types/feed").FeedCommentEntry & { subMetas?: Record<string, unknown>[] };
  });
}

/** 最小网页评论格式：把文本 + 表情名称 + 图片汇成官方老版 slices。纯文本保持单段。 */
export function buildWebCommentPayload(parentId: string, level: 1 | 2, text: string, emojis: string[] = [], images: FeedUploadedImage[] = []) {
  const format: Record<string, unknown>[] = [];
  const textSlice: { id: string; c: string }[] = [];
  const caption: { type: string; id?: string }[] = [];
  let nextId = 0;
  const paragraphs = text.split(/\r?\n/);
  for (const line of paragraphs) {
    const contents: Record<string, unknown>[] = [];
    // The official format stores emojis as text with zero-width spaces around names;
    // users may keep emoji as their configured text name on non-emoji-capable surfaces.
    if (line) {
      const id = String(nextId++);
      textSlice.push({ id, c: line });
      caption.push({ type: "text", id });
      contents.push({ type: "text", contentId: id });
    }
    format.push({ type: "paragraph", contents });
    if (line !== paragraphs[paragraphs.length - 1]) caption.push({ type: "newline" });
  }
  // Emoji entries supplied by picker are preserved as native small_emoji references.
  for (const name of emojis) {
    const id = String(nextId++);
    textSlice.push({ id, c: `[\u200b${name}\u200b]` });
    caption.push({ type: "text", id });
    format.push({ type: "paragraph", contents: [{ type: "small_emoji", contentId: id }] });
  }
  return {
    parentId,
    level,
    format: JSON.stringify({ version: 0, data: format }),
    imageListSlice: images,
    textSlice,
    atSlice: [],
    linkSlice: [],
  };
}

/** 富文本编辑器本地图片由 WebView 的 Image/Canvas 读取尺寸；上传在用户选择图片后进行。 */
export async function readLocalImageFile(file: File): Promise<{ dataUrl: string; width: number; height: number; ext: string }> {
  const dataUrl = await new Promise<string>((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.onerror = () => reject(new Error("read failed")); reader.readAsDataURL(file); });
  const dims = await new Promise<{ width: number; height: number }>((resolve, reject) => { const img = new Image(); img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight }); img.onerror = () => reject(new Error("decode failed")); img.src = dataUrl; });
  return { dataUrl, ...dims, ext: file.name.split(".").pop()?.toLowerCase() || "png" };
}
export type { FeedImage };
