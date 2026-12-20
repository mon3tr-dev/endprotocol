import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { BookmarkIcon, HeartIcon, PlusIcon, TrashIcon } from "@/components/icons";
import { GlassButton } from "@/components/ui/glass";
import { RemoteThumb } from "@/components/ui/remote-thumb";
import { FeedRichParagraphs } from "@/components/feed/feed-rich-text";
import { FeedViewHeader } from "@/components/feed/feed-view-header";
import { RefreshIcon } from "@/components/ui/app-icon";
import { useRelativeTime } from "@/hooks/useFeedFormat";
import { cachedStickerUrl, loadStickerCatalog } from "@/utils/stickerAssets";
import { deleteSklandComment, fetchSklandWebComments, pinSklandComment, setSklandCommentLike, submitSklandWebComment, uploadSklandImage } from "@/utils/feedWebService";
import { fetchSklandFeedComments, newSessionId } from "@/utils/feedService";
import { readLocalImageFile, type FeedCommentDraft, type FeedCommentOrder, type FeedUploadedImage } from "@/types/feedWeb";
import type { FeedInlineRun } from "@/types/feed";

interface Props {
  userId: string;
  itemId: string;
  authorId: string;
  onBack: () => void;
  onOpenLink?: (href: string) => void;
  onChanged?: (delta?: number) => void;
  embedded?: boolean;
}
interface Row {
  id: string;
  userId: string;
  nickname: string;
  avatar: string;
  level: number;
  runs: FeedInlineRun[][];
  images: FeedUploadedImage[];
  rootId: string;
  time: string;
  location: string;
  liked: boolean;
  likedCount: number;
  pinned: boolean;
  first: boolean;
  replyCount: number;
  replyTo?: string;
}
interface ThreadState {
  open: boolean;
  rows: Row[];
  token: string;
  listId: string;
}
interface CommentPage<T> {
  list: T[];
  pageToken: string;
  hasMore: boolean;
  total: number;
}
type Sticker = { id: string; name: string; thumb?: string };
const ORDER: Record<FeedCommentOrder, { sort: number; label: string }> = {
  hot: { sort: 1, label: "media_feed_page.comment_sort_hot" },
  old: { sort: 3, label: "media_feed_page.comment_sort_old" },
  new: { sort: 2, label: "media_feed_page.comment_sort_new" },
};
const BODY_CLASS = "lg-field w-full resize-none rounded-lg px-2 py-1.5 text-sm text-foreground outline-none placeholder:text-muted/70 disabled:opacity-60";

/** 将旧版 Web format + slices 归一成现有富文本 runs，保留表情资源 id。 */
function parseWebComment(raw: Record<string, unknown>, replyTo?: string): Row | null {
  const meta = (raw.meta ?? raw) as Record<string, unknown>;
  const c = (meta.comment ?? {}) as Record<string, unknown>;
  const user = (meta.user ?? {}) as Record<string, unknown>;
  const state = (meta.state ?? meta.commentRelation ?? {}) as Record<string, unknown>;
  const rts = (meta.commentRts ?? {}) as Record<string, unknown>;
  const related = (meta.relatedItemState ?? {}) as Record<string, unknown>;
  const directed = (meta.replyToUser ?? raw.replyToUser ?? {}) as Record<string, unknown>;
  const subs = (raw.subMetas ?? []) as Record<string, unknown>[];
  const id = String(c.id ?? "");
  if (!id || Number(c.status ?? 1) !== 1) return null;
  const texts = new Map<string, string>();
  const links = new Map<string, string>();
  const ats = new Map<string, { c?: string; u?: string }>();
  for (const p of (c.textSlice ?? []) as { id?: string; c?: string }[]) texts.set(String(p.id), p.c ?? "");
  for (const p of (c.linkSlice ?? []) as { id?: string; c?: string }[]) links.set(String(p.id), p.c ?? "");
  for (const p of (c.atSlice ?? []) as { id?: string; c?: string; u?: string }[]) ats.set(String(p.id), p);
  const runs: FeedInlineRun[][] = [];
  try {
    const legacy = (typeof c.format === "string" ? JSON.parse(c.format) : c.format) as {
      data?: { contents?: { type?: string; contentId?: string; id?: string; linkId?: string; bold?: boolean; italic?: boolean; underline?: number; del?: boolean; foregroundColor?: string }[] }[];
    };
    for (const block of legacy?.data ?? []) {
      const para: FeedInlineRun[] = [];
      for (const part of block.contents ?? []) {
        const cid = String(part.contentId ?? "");
        const text = texts.get(cid) ?? "";
        if (part.type === "text" && text) {
          para.push({ kind: "text", text, bold: Boolean(part.bold), italic: Boolean(part.italic), underline: Boolean(part.underline) || undefined, strikeThrough: Boolean(part.del), color: part.foregroundColor });
        } else if (part.type === "link" || part.type === "at") {
          const at = ats.get(cid);
          const href = links.get(String(part.linkId ?? ""));
          if (part.type === "at" && at) para.push({ kind: "at", text: at.c ?? text, href: at.u });
          else if (text) para.push({ kind: "link", text, href });
        } else if (part.type === "emoji") {
          const sid = String(part.id ?? "");
          if (sid) para.push({ kind: "sticker", text: sid.split("__").pop() ?? sid, assetId: sid });
        } else if (part.type === "small_emoji" && text) {
          const name = text.replace(/[\u200b\s]/g, "");
          if (name) para.push({ kind: "emoji", text: name, assetId: `skland_emoji__${name}` });
        }
      }
      if (para.length) runs.push(para);
    }
  } catch { /* malformed slices fall through to textSlice */ }
  if (!runs.length && texts.size) runs.push([{ kind: "text", text: [...texts.values()].join("").replace(/[\u200b]/g, "") }]);
  const images = ((c.images ?? c.imageListSlice) ?? []) as FeedUploadedImage[];
  return {
    id, userId: String(c.userId ?? user.id ?? ""), nickname: String(user.nickname ?? "—"), avatar: String(user.avatar ?? ""),
    level: Number(c.level ?? 1), runs, images, rootId: String(c.parentId ?? ""), time: String(c.createdAtTs ?? ""), location: String(c.firstIpLocation ?? ""),
    liked: Boolean(state.like), likedCount: Math.max(0, Number(rts.liked ?? 0) || 0), pinned: Boolean(related.pinned), first: Boolean(related.first),
    replyCount: Math.max(subs.length, Number(rts.commented ?? 0) || 0), replyTo: replyTo ?? (directed.nickname ? String(directed.nickname) : undefined),
  };
}
const parseWebRows = (list: Record<string, unknown>[] | undefined): Row[] => list?.map((row) => parseWebComment(row)).filter((row): row is Row => Boolean(row)) ?? [];

function EmojiPicture({ id, name }: { id: string; name: string }) {
  const [url, setUrl] = useState(() => cachedStickerUrl(id) ?? "");
  useEffect(() => { if (!url) void loadStickerCatalog().then((map) => setUrl(map.get(id) ?? "")).catch(() => {}); }, [id, url]);
  if (!url) return <span className="rounded bg-foreground/10 px-1 text-xs">[{name}]</span>;
  return <RemoteThumb src={url} alt={name} className="h-6 w-6 object-contain" fallbackClassName="h-6 w-6" />;
}
function PictureList({ images, remove }: { images: FeedUploadedImage[]; remove?: (index: number) => void }) {
  return <div className="flex flex-wrap gap-1.5">{images.map((img, index) => {
    const thumb = remove ? <button key={`${img.id}-${index}`} type="button" title="×" onClick={() => remove(index)} className="relative h-14 w-14 overflow-hidden rounded-lg"><RemoteThumb src={img.url} alt="" className="h-full w-full object-cover" fallbackClassName="h-full w-full" /><span className="absolute right-0 top-0 bg-black/65 p-0.5 text-white"><PlusIcon className="h-3 w-3 rotate-45" /></span></button> : null;
    return thumb ?? <RemoteThumb key={`${img.url}-${index}`} src={img.url} alt="" className="h-24 w-24 rounded-lg object-cover" fallbackClassName="h-24 w-24" />;
  })}</div>;
}

/** 网页评论：排序、只看楼主、楼中楼回复、表态、置顶/删除、表情与图片。 */
export function FeedWebComments({ userId, itemId, authorId, onBack, onOpenLink, onChanged, embedded }: Props) {
  const { t } = useTranslation();
  const relative = useRelativeTime();
  const [rows, setRows] = useState<Row[]>([]);
  const [order, setOrder] = useState<FeedCommentOrder>("hot");
  const [onlyPoster, setOnlyPoster] = useState(false);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [more, setMore] = useState(false);
  const [moreToken, setMoreToken] = useState("");
  const [hasMore, setHasMore] = useState(false);
  const [total, setTotal] = useState<number | null>(null);
  const seq = useRef(0);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [reply, setReply] = useState<{ id: string; nickname: string; targetId?: string } | null>(null);
  const [threads, setThreads] = useState<Record<string, ThreadState>>({});
  const [confirm, setConfirm] = useState("");
  const [picker, setPicker] = useState(false);
  const [catalog, setCatalog] = useState<Sticker[]>([]);
  const [text, setText] = useState("");
  const [composeSession, setComposeSession] = useState(() => newSessionId().slice(0, 8));
  const [emojis, setEmojis] = useState<Sticker[]>([]);
  const [images, setImages] = useState<FeedUploadedImage[]>([]);
  const [uploading, setUploading] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const session = useMemo(() => newSessionId().slice(0, 8), [itemId, onlyPoster, order]);

  const load = useCallback(async (reset: boolean, token = "") => {
    const id = ++seq.current;
    if (reset) { setLoading(true); setFailed(false); setRows([]); setTotal(null); setMoreToken(""); } else setMore(true);
    let page: CommentPage<Record<string, unknown>> | null = await fetchSklandWebComments({ userId, parentId: itemId, sortType: ORDER[order].sort as 1 | 2 | 3, onlyPosterId: onlyPoster ? authorId : undefined, pageToken: token, listId: session }) as unknown as CommentPage<Record<string, unknown>> | null;
    let fallback = false;
    if (reset && order === "hot" && !onlyPoster && page && page.list.length === 0) {
      const apiPage = await fetchSklandFeedComments({ userId, itemId, sort: "hot", listId: session });
      if (apiPage?.list.length) { page = { list: apiPage.list.map((entry) => ({ meta: entry as unknown as Record<string, unknown> })), pageToken: apiPage.pageToken, hasMore: apiPage.hasMore, total: apiPage.total }; fallback = true; }
    }
    if (id !== seq.current) return;
    if (!page) { setFailed(true); setLoading(false); setMore(false); return; }
    const incoming = parseWebRows(page.list.map((item) => (item as unknown as { meta?: Record<string, unknown> }).meta ?? item as Record<string, unknown>));
    setRows((prev) => reset ? incoming : [...prev, ...incoming.filter((row) => !prev.some((old) => old.id === row.id))]);
    setMoreToken(fallback ? "" : page.pageToken); setHasMore(fallback ? false : page.hasMore); setTotal(page.total > 0 ? page.total : null); setLoading(false); setMore(false);
  }, [authorId, itemId, order, onlyPoster, session, userId]);
  const loadRef = useRef<typeof load>(load);
  loadRef.current = load;
  useEffect(() => { void loadRef.current(true); }, [composeSession, order, onlyPoster, itemId, userId, session]);
  useEffect(() => {
    if (!picker || catalog.length) return;
    void loadStickerCatalog().then((map) => setCatalog(Array.from(map.entries()).slice(0, 140).map(([id, url]) => ({ id, name: id.replace(/^skland_emoji__/, ""), thumb: url })))).catch(() => setError(t("media_feed_page.web_comment_sticker_load_failed")));
  }, [catalog.length, picker, t]);

  const patch = useCallback((id: string, fn: (row: Row) => Row) => {
    setRows((list) => list.map((row) => row.id === id ? fn(row) : row));
    setThreads((map) => Object.fromEntries(Object.entries(map).map(([key, value]) => [key, { ...value, rows: value.rows.map((row) => row.id === id ? fn(row) : row) }])));
  }, []);
  const like = async (row: Row) => {
    if (busy) return;
    const next = !row.liked;
    setBusy(row.id); setError("");
    patch(row.id, (r) => ({ ...r, liked: next, likedCount: Math.max(0, r.likedCount + (next ? 1 : -1)) }));
    const result = await setSklandCommentLike(userId, row.id, next);
    if (!result.ok) { patch(row.id, (r) => ({ ...r, liked: !next, likedCount: Math.max(0, r.likedCount + (next ? -1 : 1)) })); setError(`${t("media_feed_page.web_action_failed")} ${result.message}`); }
    setBusy("");
  };
  const remove = async (row: Row) => {
    if (busy) return;
    setBusy(row.id); setError("");
    const result = await deleteSklandComment(userId, row.id);
    if (result.ok) {
      setRows((list) => list.filter((r) => r.id !== row.id && r.rootId !== row.id));
      setThreads((map) => Object.fromEntries(Object.entries(map).map(([k, v]) => [k, { ...v, rows: v.rows.filter((r) => r.id !== row.id) }])));
      setConfirm(""); onChanged?.(-1);
    } else setError(`${t("media_feed_page.web_action_failed")} ${result.message}`);
    setBusy("");
  };
  const pin = async (row: Row) => {
    if (busy) return;
    setBusy(row.id); setError("");
    const next = !row.pinned;
    const result = await pinSklandComment(userId, row.id, next);
    if (result.ok) { patch(row.id, (r) => ({ ...r, pinned: next })); await load(true); }
    else setError(`${t("media_feed_page.web_action_failed")} ${result.message}`);
    setBusy("");
  };
  const readThread = async (rootId: string, append = false, silent = false) => {
    const listId = append ? threads[rootId]?.listId ?? newSessionId().slice(0, 8) : newSessionId().slice(0, 8);
    const page = await fetchSklandWebComments({ userId, parentId: rootId, parentKind: "comment", sortType: 3, pageToken: append ? threads[rootId]?.token ?? "" : "", listId }) as unknown as CommentPage<Record<string, unknown>> | null;
    if (!page) { if (!silent) setError(t("media_feed_page.web_comment_replies_failed")); return null; }
    const incoming = parseWebRows(page.list.map((entry) => (entry as unknown as { meta?: Record<string, unknown> }).meta ?? entry as Record<string, unknown>));
    setThreads((map) => ({ ...map, [rootId]: { open: true, listId, token: page.pageToken ?? "", rows: append ? [...(map[rootId]?.rows ?? []), ...incoming.filter((row) => !(map[rootId]?.rows ?? []).some((old) => old.id === row.id))] : incoming } }));
    return incoming;
  };
  const openThread = async (rootId: string, append = false) => {
    if (busy) return;
    if (!append && threads[rootId]?.open) { setThreads((map) => ({ ...map, [rootId]: { ...map[rootId], open: false } })); return; }
    setBusy(`thread:${rootId}`); setError("");
    await readThread(rootId, append);
    setBusy("");
  };
  const submit = async () => {
    const trimmed = text.trim();
    if ((!trimmed && images.length === 0 && emojis.length === 0) || busy || uploading) return;
    setBusy("submit"); setError("");
    const parentId = reply?.id ?? itemId;
    const payload: FeedCommentDraft = { parentId, level: reply ? 2 : 1, text: trimmed, emojis, images };
    if (reply) {
      const mentions = Boolean(reply.targetId && reply.targetId !== parentId);
      const paragraphs = [
        ...(trimmed ? [{ type: "paragraph", contents: [{ type: "text", contentId: "1" }] }] : []),
        ...(mentions ? [{ type: "paragraph", contents: [{ type: "at", contentId: "0" }] }] : []),
        ...emojis.map((_emoji, index) => ({ type: "paragraph", contents: [{ type: "text", contentId: String(index + 100) }] })),
      ];
      payload.format = JSON.stringify({ version: 1, data: paragraphs });
      payload.textSlice = [...(trimmed ? [{ id: "1", c: trimmed }] : []), ...emojis.map((emoji, index) => ({ id: String(index + 100), c: `[​${emoji.name.replace(/^skland_emoji__/, "")}​]` }))];
      payload.atSlice = mentions ? [{ id: "0", u: reply.targetId, c: reply.nickname }] : [];
      payload.linkSlice = [];
    }
    const result = await submitSklandWebComment(userId, payload);
    if (!result.ok) { setError(`${t("media_feed_page.web_action_failed")} ${result.message}`); setBusy(""); return; }
    setText(""); setImages([]); setEmojis([]); setConfirm(""); setComposeSession(newSessionId().slice(0, 8));
    if (reply) {
      const added = await readThread(reply.id, false, true);
      setReply(null);
      if (added && added.length > 0) {
        const maxCount = Math.max(rowCount(reply.id), added.length);
        setRows((list) => list.map((row) => row.id === reply.id ? { ...row, replyCount: maxCount } : row));
        onChanged?.(1);
      } else { onChanged?.(1); await load(true); }
    } else { onChanged?.(1); await load(true); }
    setBusy("");
  };
  const upload = async (files: FileList | null) => {
    if (!files?.length || uploading) return;
    setUploading(true); setError("");
    try {
      for (const file of Array.from(files).slice(0, 9 - images.length)) {
        if (!["image/png", "image/jpeg", "image/webp", "image/gif"].includes(file.type)) throw new Error(t("media_feed_page.web_image_only"));
        if (file.size > 15 * 1024 * 1024) throw new Error(t("media_feed_page.web_image_too_large"));
        const local = await readLocalImageFile(file);
        const uploaded = await uploadSklandImage(userId, local.dataUrl, file.name);
        if (!uploaded) throw new Error(t("media_feed_page.web_upload_failed"));
        setImages((prev) => [...prev, { ...uploaded, width: local.width, height: local.height }]);
      }
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    setUploading(false);
    if (fileRef.current) fileRef.current.value = "";
  };

  const rowCount = (id: string) => rows.find((row) => row.id === id)?.replyCount ?? 0;
  const actions = (row: Row, root?: Row) => <div className="mt-1.5 flex flex-wrap items-center gap-1 text-[11px] text-muted">
    <button type="button" aria-pressed={row.liked} aria-label={t("media_feed_page.comment_like_action")} disabled={busy === row.id} onClick={() => void like(row)} className={`inline-flex items-center gap-1 rounded-md px-1.5 py-1 hover:bg-foreground/[0.06] ${row.liked ? "text-primary" : ""}`}><HeartIcon className={`h-3.5 w-3.5 ${row.liked ? "fill-current" : ""}`} />{row.likedCount || ""}</button>
    <button type="button" onClick={() => { setReply({ id: root?.id ?? row.id, nickname: row.nickname, targetId: row.id }); setError(""); }} className="rounded-md px-1.5 py-1 hover:bg-foreground/[0.06] hover:text-foreground">{t("media_feed_page.reply_action")}</button>
    {!root && row.replyCount > 0 ? <button type="button" aria-expanded={Boolean(threads[row.id]?.open)} disabled={busy === `thread:${row.id}`} onClick={() => void openThread(row.id)} className="rounded-md px-1.5 py-1 hover:text-primary">{threads[row.id]?.open ? t("media_feed_page.hide_replies") : t("media_feed_page.reply_count", { count: row.replyCount })}</button> : null}
    {!root && authorId === userId ? <button type="button" aria-pressed={row.pinned} disabled={busy === row.id} onClick={() => void pin(row)} className="rounded-md px-1.5 py-1 hover:text-primary">{row.pinned ? t("media_feed_page.unpin_action") : t("media_feed_page.pin_action")}</button> : null}
    {row.userId === userId ? (confirm === row.id ? <span className="inline-flex items-center gap-1"><button type="button" disabled={busy === row.id} onClick={() => void remove(row)} className="rounded-md bg-danger px-1.5 py-1 text-danger-foreground">{t("media_feed_page.confirm_delete")}</button><button type="button" onClick={() => setConfirm("")} className="rounded-md px-1.5 py-1">{t("common.cancel")}</button></span> : <button type="button" title={t("media_feed_page.delete_comment_action")} aria-label={t("media_feed_page.delete_comment_action")} onClick={() => setConfirm(row.id)} className="rounded-md px-1.5 py-1 hover:text-danger"><TrashIcon className="h-3.5 w-3.5" /></button>) : null}
    {row.location ? <span className="ml-auto">{row.location}</span> : null}
  </div>;
  const renderRow = (row: Row, root?: Row) => <article key={row.id} data-web-comment={row.id} className="rounded-xl border border-separator/50 bg-foreground/[0.025] p-2.5">
    <div className="flex gap-2"><RemoteThumb src={row.avatar} alt={row.nickname} className="h-7 w-7 shrink-0 rounded-full" fallbackClassName="h-7 w-7 shrink-0 rounded-full" /><div className="min-w-0 flex-1">
      <div className="flex flex-wrap items-center gap-1.5"><span className="truncate text-xs font-semibold text-foreground">{row.nickname}</span>{row.level > 1 && row.replyTo ? <span className="text-[11px] text-muted">@{row.replyTo}</span> : null}{row.userId === userId ? <span className="rounded bg-primary/10 px-1 text-[10px] text-primary">{t("media_feed_page.me")}</span> : null}{row.pinned ? <span className="inline-flex items-center gap-0.5 rounded bg-primary/15 px-1 text-[10px] text-primary"><BookmarkIcon className="h-3 w-3" />{t("media_feed_page.pinned")}</span> : null}{row.first ? <span className="rounded bg-foreground/[0.08] px-1 text-[10px] text-foreground/70">{t("media_feed_page.first_comment")}</span> : null}<span className="ml-auto text-[10px] text-muted/70">{relative(row.time)}</span></div>
      {row.runs.length ? <FeedRichParagraphs paragraphs={row.runs} onOpenLink={onOpenLink} className="mt-1 flex flex-col gap-1" paragraphClassName="whitespace-pre-wrap break-words text-sm leading-relaxed text-foreground/90" /> : null}
      {row.images.length ? <div className="mt-1.5"><PictureList images={row.images} /></div> : null}
      {actions(row, root)}
    </div></div>
  </article>;

  return <div className={embedded ? "flex min-h-0 flex-1 flex-col gap-2" : "flex h-full min-h-0 w-full flex-col overflow-hidden"}>
    {!embedded ? <FeedViewHeader title={t("media_feed_page.comments_title")} onBack={onBack} /> : null}
    <div className={`flex min-h-0 flex-1 flex-col gap-2 ${embedded ? "" : "overflow-y-auto scroll-touch p-3"}`}>
      <div className="flex flex-wrap items-center gap-1.5">
        <div className="flex items-center gap-0.5 rounded-lg bg-foreground/[0.04] p-0.5" role="group" aria-label={t("media_feed_page.comment_sort_label")}>{(Object.keys(ORDER) as FeedCommentOrder[]).map((key) => <button key={key} type="button" aria-pressed={order === key} onClick={() => setOrder(key)} className={`rounded-md px-2 py-1 text-xs transition-colors ${order === key ? "bg-primary/15 font-semibold text-primary" : "text-muted hover:text-foreground"}`}>{t(ORDER[key].label)}</button>)}</div>
        <button type="button" aria-pressed={onlyPoster} onClick={() => setOnlyPoster((v) => !v)} className={`rounded-full border px-2.5 py-1 text-xs ${onlyPoster ? "border-primary/40 bg-primary/10 text-primary" : "border-separator/70 text-muted hover:text-foreground"}`}>{t("media_feed_page.comment_only_poster")}</button>
        {!reply && total !== null ? <span className="ml-auto text-xs text-muted">{t("media_feed_page.comments_total", { count: total })}</span> : null}
        <button type="button" onClick={() => void load(true)} disabled={loading} aria-label={t("media_feed_page.refresh")} className="rounded-lg p-1.5 text-muted hover:text-foreground disabled:opacity-40"><RefreshIcon className={`h-3.5 w-3.5 ${loading ? "lg-spin" : ""}`} /></button>
      </div>
      {error ? <p role="alert" className="rounded-lg border border-danger/30 bg-danger/10 px-2.5 py-1.5 text-xs text-danger">{error}</p> : null}
      {loading ? <p className="py-8 text-center text-xs text-muted">{t("media_feed_page.loading_comments")}</p> : failed ? <div className="flex flex-col items-center gap-2 py-6"><span className="text-xs text-muted">{t("media_feed_page.load_failed")}</span><GlassButton size="sm" variant="ghost" onPress={() => void load(true)}>{t("media_feed_page.retry")}</GlassButton></div> : rows.length === 0 ? <p className="py-8 text-center text-xs text-muted">{t("media_feed_page.no_comments")}</p> : <div className="flex flex-col gap-2">
        {rows.map((row) => {
          const thread = threads[row.id];
          const root = row.level > 1 ? rows.find((r) => r.id === row.rootId) ?? row : row;
          return <div key={row.id}>{renderRow(row)}{thread?.open ? <div className="ml-7 mt-2 flex flex-col gap-2 border-l-2 border-separator/50 pl-3">
            {thread.rows.length ? thread.rows.map((child) => renderRow(child, root)) : <p className="text-xs text-muted">{t("media_feed_page.no_comments")}</p>}
            {busy === `thread:${row.id}` ? <span className="text-xs text-muted">{t("media_feed_page.loading")}</span> : thread.token ? <button type="button" onClick={() => void openThread(row.id, true)} className="self-start text-xs text-primary hover:underline">{t("media_feed_page.web_load_replies")}</button> : null}
          </div> : null}</div>;
        })}
        {hasMore ? <GlassButton size="sm" variant="ghost" isLoading={more} onPress={() => void load(false, moreToken)}>{t("media_feed_page.load_more")}</GlassButton> : <p className="py-1 text-center text-[11px] text-muted">{t("media_feed_page.no_more")}</p>}
      </div>}
      <div className="mt-auto flex shrink-0 flex-col gap-1.5 rounded-xl border border-separator/60 bg-foreground/[0.025] p-2.5">
        {reply ? <div className="flex items-center gap-1 text-xs text-muted"><span className="min-w-0 truncate">{t("media_feed_page.web_replying_to", { name: reply.nickname })}</span><button type="button" onClick={() => setReply(null)} aria-label={t("media_feed_page.web_cancel_reply")} className="ml-auto rounded p-0.5 hover:text-foreground"><PlusIcon className="h-3.5 w-3.5 rotate-45" /></button></div> : null}
        {emojis.length > 0 || images.length > 0 ? <div className="flex flex-wrap items-center gap-1.5">{emojis.map((e, i) => <button key={`${e.id}-${i}`} type="button" title={e.name} onClick={() => setEmojis((list) => list.filter((_, j) => i !== j))} className="inline-flex items-center gap-1 rounded-lg bg-foreground/[0.06] p-1"><EmojiPicture id={e.id} name={e.name} /><PlusIcon className="h-3 w-3 rotate-45" /></button>)}<PictureList images={images} remove={(index) => setImages((list) => list.filter((_, j) => j !== index))} /></div> : null}
        {picker ? <div className="max-h-40 overflow-y-auto rounded-lg border border-separator/60 bg-background/80 p-1.5 scroll-touch"><div className="grid grid-cols-7 gap-1 sm:grid-cols-10">{catalog.map((item) => <button key={item.id} type="button" title={item.id} onClick={() => { setEmojis((list) => list.some((e) => e.id === item.id) ? list : [...list, { id: item.id, name: item.id.replace(/^skland_emoji__/, "") }]); setPicker(false); }} className="flex h-9 w-9 items-center justify-center rounded-md hover:bg-foreground/10">{item.thumb ? <RemoteThumb src={item.thumb} alt={item.name} className="h-7 w-7 object-contain" fallbackClassName="h-7 w-7" /> : null}</button>)}</div>{catalog.length === 0 ? <p className="p-2 text-center text-xs text-muted">{t("media_feed_page.loading")}</p> : null}</div> : null}
        {reply && images.length > 0 ? <p className="text-[10px] text-muted">{t("media_feed_page.web_reply_image_notice")}</p> : null}
        <textarea value={text} maxLength={reply ? 500 : undefined} rows={2} disabled={busy === "submit" || uploading} onChange={(e) => setText(e.target.value)} placeholder={reply ? t("media_feed_page.web_reply_placeholder", { name: reply.nickname }) : t("media_feed_page.comment_placeholder")} className={BODY_CLASS} />
        <div className="flex flex-wrap items-center gap-1"><button type="button" aria-expanded={picker} aria-label={t("media_feed_page.web_emoji_picker")} title={t("media_feed_page.web_emoji_picker")} onClick={() => setPicker((v) => !v)} className="rounded-lg px-2 py-1 text-xs text-muted hover:bg-foreground/[0.06] hover:text-foreground">☺</button><input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp,image/gif" multiple hidden onChange={(e) => void upload(e.target.files)} /><button type="button" disabled={uploading || images.length >= 9} onClick={() => fileRef.current?.click()} aria-label={t("media_feed_page.web_add_image")} title={t("media_feed_page.web_add_image")} className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs text-muted hover:bg-foreground/[0.06] hover:text-foreground disabled:opacity-40"><PlusIcon className="h-3.5 w-3.5" />{uploading ? t("media_feed_page.web_uploading") : images.length ? `${images.length}/9` : ""}</button><span className="ml-auto text-[10px] text-muted">{!reply ? `${text.length}/500` : ""}</span><GlassButton size="sm" variant="primary" isDisabled={busy === "submit" || uploading || (!text.trim() && images.length === 0 && emojis.length === 0)} isLoading={busy === "submit"} onPress={() => void submit()}>{t("media_feed_page.comment_submit")}</GlassButton></div>
        <p className="text-[10px] text-muted/75">{t("media_feed_page.comment_public_notice")}</p>
      </div>
    </div>
  </div>;
}
