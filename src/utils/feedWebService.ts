import { invoke } from "@tauri-apps/api/core";
import { logError } from "@/utils/logger";
import type { FeedEntry, FeedPage, FeedReplyEntry } from "@/types/feed";
import type {
  FeedAttitudeOption, FeedBoard, FeedBulletin, FeedCommentDraft, FeedDraft,
  FeedLiveNav, FeedMentionPage, FeedMentionUser, FeedTagFeedPage, FeedTagInfo,
  FeedUploadedImage, FeedWebCommentPage, FeedWebSearchPage, FeedWebTagHit, FeedWebUserHit,
} from "@/types/feedWeb";

/** 网页版 Feed 写读接口封装。读失败返回 null/[]；写经用户确认后返回带原因的失败。 */
export type FeedWriteResult = { ok: true } | { ok: false; message: string };
function reason(error: unknown): string { return typeof error === "string" ? error : error instanceof Error ? error.message : String(error); }
async function write(command: string, args: Record<string, unknown>, label: string): Promise<FeedWriteResult> {
  try { await invoke(command, args); return { ok: true }; }
  catch (error) { logError(`Failed to ${label}`, error, "FeedWebService"); return { ok: false, message: reason(error) }; }
}
async function read<T>(command: string, args: Record<string, unknown>, fallback: T, label: string): Promise<T> {
  try { return await invoke<T>(command, args); }
  catch (error) { logError(`Failed to ${label}`, error, "FeedWebService"); return fallback; }
}

export function fetchSklandWebBoards(userId: string): Promise<FeedBoard[]> { return read("get_skland_web_boards", { userId }, [], "load web boards"); }
export function fetchSklandLiveNav(userId: string): Promise<FeedLiveNav | null> { return read("get_skland_live_nav", { userId }, null, "load live nav"); }
export function fetchSklandBulletins(userId: string, gameId: number, cateId = 0, subkind?: number): Promise<FeedBulletin[]> { return read("get_skland_bulletins", { userId, gameId, cateId, subkind }, [], "load bulletins"); }
export function fetchSklandAttitudeConfig(userId: string): Promise<FeedAttitudeOption[]> { return read("get_skland_attitude_config", { userId }, [], "load attitude config"); }
export interface CategoryFeedOptions { userId: string; gameId: number; cateId: number; sortType?: 1 | 2 | 4; contentCategoryId?: number; pageToken?: string; pageSize?: number; listId?: string; }
export function fetchSklandCategoryFeed(options: CategoryFeedOptions): Promise<FeedPage | null> {
  const { userId, gameId, cateId, sortType = 4, contentCategoryId, pageToken = "", pageSize = 10, listId } = options;
  if (!gameId || !cateId) return Promise.resolve(null);
  return read("get_skland_category_feed", { userId, gameId, cateId, sortType, contentCategoryId, pageToken, pageSize, listId }, null, "load category feed");
}
export interface BoardRecommendFeedOptions { userId: string; gameId: number; pageToken?: string; pageSize?: number; listId?: string; }
export function fetchSklandBoardRecommendFeed(options: BoardRecommendFeedOptions): Promise<FeedPage | null> {
  const { userId, gameId, pageToken = "", pageSize = 10, listId } = options;
  if (!gameId) return Promise.resolve(null);
  return read("get_skland_web_recommend_feed", { userId, gameId, pageToken, pageSize, listId }, null, "load board recommend feed");
}
export async function fetchSklandTag(userId: string, tagId: number | string): Promise<FeedTagInfo | null> { return read("get_skland_tag", { userId, tagId: String(tagId) }, null, "load tag"); }
export async function fetchSklandTagFeed(options: { userId: string; tagId: string; sortType?: 1 | 2 | 4; pageToken?: string; pageSize?: number; listId?: string }): Promise<FeedTagFeedPage | null> {
  return read("get_skland_tag_feed", { userId: options.userId, tagId: options.tagId, sortType: options.sortType ?? 1, pageToken: options.pageToken ?? "", pageSize: options.pageSize ?? 10, listId: options.listId }, null, "load tag feed");
}
export function fetchSklandHotTags(userId: string, gameId = 0): Promise<{ list?: FeedWebTagHit[] } | null> { return read("get_skland_hot_tags", { userId, gameId }, null, "load hot tags"); }
export function setSklandTagFollow(userId: string, tagId: number | string, on: boolean): Promise<FeedWriteResult> { return write("follow_skland_tag", { userId, tagId: String(tagId), on }, "follow tag"); }
export function setSklandFeedAttitude(userId: string, itemId: string, attitudeId: FeedAttitudeOption["id"], on: boolean): Promise<FeedWriteResult> { return write("set_skland_feed_attitude", { userId, itemId, attitudeId, on }, "react to item"); }
export function setSklandCommentLike(userId: string, commentId: string, on: boolean): Promise<FeedWriteResult> { return write("set_skland_comment_like", { userId, commentId, on }, "like comment"); }
export function deleteSklandComment(userId: string, commentId: string): Promise<FeedWriteResult> { return write("delete_skland_feed_comment", { userId, commentId }, "delete comment"); }
export function setSklandUserBlock(userId: string, targetUserId: string, black: boolean): Promise<FeedWriteResult> { return write("block_skland_user", { userId, targetUserId, black }, "block user"); }
export function pinSklandComment(userId: string, commentId: string, pinned: boolean): Promise<FeedWriteResult> { return write("pin_skland_feed_comment", { userId, commentId, pinned }, "pin comment"); }
export function deleteSklandItem(userId: string, itemId: string): Promise<FeedWriteResult> { return write("delete_skland_feed_item", { userId, itemId }, "delete item"); }
export interface WebCommentsOptions { userId: string; parentId: string; parentKind?: "item" | "comment"; sortType?: 1 | 2 | 3; onlyPosterId?: string; pageToken?: string; pageSize?: number; listId?: string; }
export function fetchSklandWebComments(options: WebCommentsOptions): Promise<FeedWebCommentPage | null> {
  const { userId, parentId, parentKind = "item", sortType = 1, onlyPosterId, pageToken = "", pageSize = 10, listId } = options;
  return read("get_skland_web_comments", { userId, parentId, parentKind, sortType, onlyPosterId, pageToken, pageSize, listId }, null, "load web comments");
}
export async function fetchSklandWebReplies(options: WebCommentsOptions): Promise<FeedReplyEntry[]> {
  const page = await fetchSklandWebComments({ ...options, parentKind: "comment" });
  return (page?.list ?? []).map((entry) => ({ meta: (entry.meta ?? entry) as unknown as FeedReplyEntry["meta"], subMetas: [] }));
}
export async function submitSklandWebComment(userId: string, draft: FeedCommentDraft): Promise<FeedWriteResult & { data?: unknown }> {
  try { const data = await invoke("submit_skland_web_comment", { userId, draft }); return { ok: true, data }; }
  catch (error) { logError("Failed to post web comment", error, "FeedWebService"); return { ok: false, message: reason(error) }; }
}
export async function searchSklandWeb(options: { userId: string; tab: "item" | "guide" | "user" | "tag"; keyword: string; sortType?: 1 | 2; viewKind?: number; pageToken?: string; pageSize?: number; listId?: string }): Promise<FeedWebSearchPage<unknown> | null> {
  const { userId, tab, keyword, sortType = 1, viewKind = 0, pageToken = "", pageSize = 10, listId } = options;
  if (!keyword.trim()) return null;
  return read("search_skland_web", { userId, tab, keyword: keyword.trim(), sortType, viewKind, pageToken, pageSize, listId }, null, `search web ${tab}`);
}
export const fetchSklandWebItemSearch = (options: Omit<Parameters<typeof searchSklandWeb>[0], "tab">) => searchSklandWeb({ ...options, tab: "item" }) as Promise<FeedWebSearchPage<FeedEntry> | null>;
export const fetchSklandWebUserSearch = (options: Omit<Parameters<typeof searchSklandWeb>[0], "tab">) => searchSklandWeb({ ...options, tab: "user" }) as Promise<FeedWebSearchPage<FeedWebUserHit> | null>;
export async function uploadSklandImage(userId: string, dataUrl: string, fileName: string): Promise<FeedUploadedImage | null> {
  return read("upload_skland_image", { userId, dataUrl, fileName }, null, "upload image");
}
export const fetchSklandWebTagSearch = (options: Omit<Parameters<typeof searchSklandWeb>[0], "tab">) => searchSklandWeb({ ...options, tab: "tag" }) as Promise<FeedWebSearchPage<FeedWebTagHit> | null>;

export async function searchSklandMentionUsers(userId: string, keyword: string, pageToken = "", pageSize = 10): Promise<FeedMentionPage | null> {
  const data = await read<Record<string, unknown> | null>("search_skland_mention_users", { userId, keyword: keyword.trim(), pageToken, pageSize }, null, "search mention users");
  if (!data) return null;
  const rows = Array.isArray(data.list) ? data.list : [];
  const list: FeedMentionUser[] = rows
    .map((row) => {
      const raw = row as Record<string, unknown>;
      const user = (raw && typeof raw.user === "object" && raw.user ? raw.user : raw) as Record<string, unknown>;
      return { id: String(user.id ?? user.userId ?? ""), nickname: String(user.nickname ?? ""), avatar: String(user.avatar ?? user.avatarUrl ?? "") };
    })
    .filter((user) => user.id && user.nickname);
  return { list, pageToken: String(data.pageToken ?? ""), hasMore: Boolean(data.hasMore) };
}

export function fetchSklandUserCollection(userId: string, ownerId: string, pageToken = "", listId?: string): Promise<FeedPage | null> {
  return read("get_skland_user_collection", { userId, ownerId, pageToken, pageSize: 10, listId }, null, "load user favorite items");
}

/* ---------- 本地草稿：不上传、不自动发表 ---------- */
const DRAFTS_KEY = "feed_local_drafts_v1";
export const EMPTY_FEED_DRAFT: FeedDraft = { title: "", gameId: 1, cateId: 2, contentCategoryId: 0, tagIds: [], viewKind: 3, text: "", images: [], coverImageId: "", draftId: "", prePublishOn: false, isAigcStatementOn: false, downloadEnable: 0, origin: 1, publishedAtTs: "", volumeId: "" };
export function readLocalDrafts(): FeedDraft[] {
  try { const raw = localStorage.getItem(DRAFTS_KEY); const rows: unknown = raw ? JSON.parse(raw) : []; return Array.isArray(rows) ? rows.filter((row): row is FeedDraft => Boolean(row && typeof row === "object" && typeof (row as FeedDraft).draftId === "string" && typeof (row as FeedDraft).title === "string")) : []; }
  catch { return []; }
}
export function saveLocalDraft(draft: FeedDraft): boolean {
  try { const suffix = crypto.getRandomValues(new Uint32Array(1))[0].toString(36).padStart(9, "0").slice(2, 8); const id = draft.draftId || `local-${Date.now()}-${suffix}`; const next = { ...draft, draftId: id, images: draft.images.map((img) => ({ ...img })) }; const rows = readLocalDrafts().filter((item) => item.draftId !== id); rows.unshift(next); localStorage.setItem(DRAFTS_KEY, JSON.stringify(rows.slice(0, 50))); return true; }
  catch (error) { logError("Failed to save local feed draft", error, "FeedWebService"); return false; }
}
export function deleteLocalDraft(draftId: string): void { try { localStorage.setItem(DRAFTS_KEY, JSON.stringify(readLocalDrafts().filter((item) => item.draftId !== draftId))); } catch (error) { logError("Failed to delete local feed draft", error, "FeedWebService"); } }
export async function saveSklandCreation(userId: string, draft: FeedDraft, published: boolean, itemId?: string): Promise<FeedWriteResult & { data?: unknown }> {
  try { const data = await invoke("save_skland_creation", { userId, draft, published, itemId: itemId ?? null }); return { ok: true, data }; }
  catch (error) { logError("Failed to save Skland creation", error, "FeedWebService"); return { ok: false, message: reason(error) }; }
}
export function fetchSklandCreationItems(userId: string, auditStatus: number, pageNumber = 1, viewKind?: number): Promise<FeedPage | null> { return read("get_skland_creation_items", { userId, auditStatus, pageNumber, pageSize: 10, viewKind }, null, "load creations"); }
export function fetchSklandCreationCounts(userId: string, viewKind?: number): Promise<Record<string, unknown> | null> { return read("get_skland_creation_counts", { userId, viewKind }, null, "load creation counts"); }
export function fetchSklandCreationDetail(userId: string, itemId: string): Promise<Record<string, unknown> | null> { return read("get_skland_creation_detail", { userId, itemId }, null, "load creation detail"); }
export type { FeedUploadedImage };
