import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { EditIcon, TrashIcon } from "@/components/icons";

import { EmptyState } from "@/components/ui/empty-state";
import { GlassButton, GlassSelect } from "@/components/ui/glass";
import { LoadingBlock } from "@/components/ui/loading-block";
import { RemoteThumb } from "@/components/ui/remote-thumb";
import { RefreshIcon } from "@/components/ui/app-icon";
import { FeedCard } from "@/components/feed/feed-card";
import { FeedSegmented } from "@/components/feed/feed-segmented";
import { FeedViewHeader } from "@/components/feed/feed-view-header";
import { useMasonryColumns } from "@/hooks/useMasonryColumns";
import { useMediaQuery } from "@/hooks/useMediaQuery";
import { openInAppBrowser } from "@/stores/inAppBrowser";
import { fetchSklandFeed, setSklandFeedCollect, setSklandFeedLike } from "@/utils/feedService";
import {
  EMPTY_FEED_DRAFT, deleteLocalDraft, deleteSklandItem, fetchSklandBulletins, fetchSklandCategoryFeed,
  fetchSklandCreationDetail, fetchSklandCreationItems, fetchSklandHotTags, fetchSklandLiveNav, fetchSklandTag,
  fetchSklandTagFeed, readLocalDrafts, saveLocalDraft, saveSklandCreation, setSklandTagFollow, uploadSklandImage,
} from "@/utils/feedWebService";
import { fetchSklandUserItems } from "@/utils/feedService";
import { coverAspect } from "@/utils/feedMedia";
import type { FeedBoard, FeedBulletin, FeedDraft, FeedTagInfo, FeedUploadedImage } from "@/types/feedWeb";
import { FEED_GAME_LABEL_KEY, type FeedEntry, type FeedView } from "@/types/feed";

interface CommonProps {
  userId: string;
  boards: FeedBoard[];
  onBack: () => void;
  onOpenEntry: (entry: FeedEntry, origin?: DOMRect | null) => void;
  onOpenAuthor: (id: string, avatar?: HTMLElement) => void;
  onOpenLink: (href: string) => void;
  pushView: (view: FeedView) => void;
}
interface LoadOptions {
  pageToken?: string;
  listId?: string;
  append?: boolean;
  gameId?: number;
  cateId?: number;
  sortType?: 1 | 2 | 4;
  subkind?: number;
  tagId?: string;
}
import { readLocalImageFile } from "@/types/feedWeb";
import type { FeedPage } from "@/types/feed";
const gameLabelKey: Record<number, string> = FEED_GAME_LABEL_KEY;

function useDiscovery(userId: string, mode: "category" | "tag" | "hot") {
  const [entries, setEntries] = useState<FeedEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [more, setMore] = useState(false);
  const [failed, setFailed] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [error, setError] = useState("");
  const [busyId, setBusyId] = useState("");
  const [bulletin, setBulletin] = useState<FeedBulletin[]>([]);
  const [live, setLive] = useState<{ liveId: string; name: string } | null>(null);
  const [tags, setTags] = useState<FeedTagInfo[]>([]);
  const token = useRef("");
  const generation = useRef(0);
  const listId = useRef("");

  const readHotTags = async (gameId: number): Promise<FeedTagInfo[]> => {
    const hot = await fetchSklandHotTags(userId, gameId);
    return (hot?.list ?? []).filter((r) => Boolean(r.tag?.id)).map((r) => ({ tag: r.tag, tagRts: r.tagRts, relation: r.relation }));
  };
  const load = useCallback(async (options: LoadOptions = {}) => {
    const seq = ++generation.current;
    const append = Boolean(options.append);
    if (append) setMore(true);
    else { setLoading(true); setFailed(false); setEntries([]); setHasMore(false); setTags([]); setLive(null); setBulletin([]); setError(""); }
    try {
      if (mode === "category") {
        const gameId = options.gameId ?? 1;
        const cateId = options.cateId ?? 0;
        if (!cateId) { setLoading(false); return; }
        if (!append) listId.current = options.listId ?? crypto.randomUUID();
        const sortType = options.sortType ?? 4;
        let page: FeedPage | null = null;
        if (sortType === 1 && !options.subkind) {
          page = await fetchSklandFeed({ userId, gameId, cateId, sort: "recommend", pageToken: options.pageToken ?? "", listId: options.listId ?? listId.current });
        } else {
          page = await fetchSklandCategoryFeed({ userId, gameId, cateId, sortType, subkind: options.subkind, pageToken: options.pageToken ?? "", listId: options.listId ?? listId.current });
        }
        if (seq !== generation.current) return;
        if (!page) { setFailed(true); return; }
        setEntries((old) => append ? [...old, ...page.list.filter((e) => !old.some((v) => v.item.id === e.item.id))] : page.list);
        setHasMore(page.hasMore); token.current = page.pageToken || "";
        if (!append) {
          const [b, nav, hot] = await Promise.all([
            fetchSklandBulletins(userId, gameId, cateId, options.subkind),
            fetchSklandLiveNav(userId),
            gameId === 1 || gameId === 3 ? readHotTags(gameId) : Promise.resolve([] as FeedTagInfo[]),
          ]);
          if (seq !== generation.current) return;
          setBulletin(b.filter((item) => item.link)); setLive(nav?.visible ? { liveId: nav.liveId, name: nav.name } : null); setTags(hot);
        }
      } else if (mode === "tag") {
        if (!append) listId.current = options.listId ?? crypto.randomUUID();
        const tagId = options.tagId ?? "";
        const page = await fetchSklandTagFeed({ userId, tagId, sortType: options.sortType ?? 1, pageToken: options.pageToken ?? "", listId: options.listId ?? listId.current });
        if (seq !== generation.current) return;
        if (!page) { setFailed(true); return; }
        setEntries((old) => append ? [...old, ...page.list.filter((e) => !old.some((v) => v.item.id === e.item.id))] : page.list);
        setHasMore(page.hasMore); token.current = page.pageToken || "";
        if (!append) { const info = await fetchSklandTag(userId, tagId); if (seq === generation.current && info) setTags([info]); }
      } else {
        setTags(await readHotTags(options.gameId ?? 1));
      }
    } catch (cause) { if (seq === generation.current) { setFailed(true); setError(cause instanceof Error ? cause.message : String(cause)); } }
    finally { if (seq === generation.current) { setLoading(false); setMore(false); } }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, userId]);

  const patch = useCallback((id: string, fn: (entry: FeedEntry) => FeedEntry) => setEntries((list) => list.map((e) => e.item.id === id ? fn(e) : e)), []);
  const like = useCallback(async (entry: FeedEntry) => {
    const id = entry.item.id; if (busyId) return;
    const next = !entry.itemRel.like; const delta = next ? 1 : -1; setBusyId(id);
    patch(id, (e) => ({ ...e, itemRel: { ...e.itemRel, like: next }, itemRts: { ...e.itemRts, liked: String(Math.max(0, (Number(e.itemRts.liked) || 0) + delta)) } }));
    const ok = await setSklandFeedLike(userId, id, next);
    if (!ok) patch(id, (e) => ({ ...e, itemRel: { ...e.itemRel, like: !next }, itemRts: { ...e.itemRts, liked: String(Math.max(0, (Number(e.itemRts.liked) || 0) - delta)) } }));
    setBusyId("");
  }, [busyId, patch, userId]);
  const collect = useCallback(async (entry: FeedEntry) => {
    const id = entry.item.id; if (busyId) return;
    const next = !entry.itemRel.collect; setBusyId(id);
    patch(id, (e) => ({ ...e, itemRel: { ...e.itemRel, collect: next }, itemRts: { ...e.itemRts, collected: String(Math.max(0, (Number(e.itemRts.collected) || 0) + (next ? 1 : -1))) } }));
    const ok = await setSklandFeedCollect(userId, id, next);
    if (!ok) patch(id, (e) => ({ ...e, itemRel: { ...e.itemRel, collect: !next }, itemRts: { ...e.itemRts, collected: String(Math.max(0, (Number(e.itemRts.collected) || 0) + (next ? -1 : 1))) } }));
    setBusyId("");
  }, [busyId, patch, userId]);
  return { entries, loading, more, failed, hasMore, error, setError, bulletin, live, tags, token, load, like, collect, busyId };
}
type Discovery = ReturnType<typeof useDiscovery>;

interface CardLayout { columns: { key: string; entry: FeedEntry }[][]; grid: string }
function useCardLayout(entries: FeedEntry[]): CardLayout {
  const isLg = useMediaQuery("(min-width: 1100px)"); const isSm = useMediaQuery("(min-width: 640px)");
  const count = isLg ? 4 : isSm ? 3 : 2;
  const items = useMemo(() => entries.map((entry) => ({ key: entry.item.id, aspect: coverAspect(entry.item), entry })), [entries]);
  const columns = useMasonryColumns(items, count);
  return { columns, grid: count === 4 ? "grid-cols-4" : count === 3 ? "grid-cols-3" : "grid-cols-2" };
}
function CardGrid({ state, layout, onOpenEntry, onOpenAuthor, gameLabel }: { state: Discovery; layout: CardLayout; onOpenEntry: CommonProps["onOpenEntry"]; onOpenAuthor: CommonProps["onOpenAuthor"]; gameLabel: (id: number) => string }) {
  return <div className={`grid items-start gap-2.5 ${layout.grid}`}>{layout.columns.map((column, index) => <div key={index} className="flex min-w-0 flex-col gap-2.5">{column.map(({ key, entry }) => <FeedCard key={key} entry={entry} busy={state.busyId === entry.item.id} gameLabel={gameLabel(entry.item.gameId)} onToggleLike={state.like} onToggleCollect={state.collect} onOpenAuthor={(id, avatar) => onOpenAuthor(id, avatar)} onOpen={(entry, card) => { const cover = card.querySelector<HTMLElement>("[data-feed-cover]"); onOpenEntry(entry, (cover ?? card).getBoundingClientRect()); }} />)}</div>)}</div>;
}

/** 版区：游戏 / 分区 / 分类 / 排序；推荐聚合轮播话题、公告、直播入口。话题共用同一套游标和卡片。 */
export function FeedDiscoveryView({ userId, boards, onBack, onOpenEntry, onOpenAuthor, onOpenLink, startTagId, initialSort }: CommonProps & { startTagId?: number | null; initialSort?: 1 | 2 | 4 }) {
  const { t } = useTranslation();
  const [gameValue, setGameValue] = useState(String(boards[0]?.game.gameId ?? 1));
  const board = boards.find((b) => String(b.game.gameId) === gameValue) ?? boards[0];
  const [cateValue, setCateValue] = useState("");
  const cate = board?.cates.find((c) => String(c.id) === cateValue) ?? board?.cates[0];
  const [sort, setSort] = useState<1 | 2 | 4>(initialSort ?? (startTagId ? 1 : 4));
  const [subkind, setSubkind] = useState(0);
  const [hotGame, setHotGame] = useState(1);
  const state = useDiscovery(userId, startTagId ? "tag" : "category");
  const hot = useDiscovery(userId, "hot");
  const layout = useCardLayout(state.entries);
  const label = useCallback((id: number) => { const key = gameLabelKey[id]; return key ? t(key) : String(id); }, [t]);
  const reset = useCallback(() => { setCateValue(""); setSubkind(0); }, []);
  const gameChanged: typeof setGameValue = (value) => { setGameValue(value); reset(); };
  const cateChanged = (value: string) => { setCateValue(value); const next = board?.cates.find((c) => String(c.id) === value); setSort(next?.defaultSortType === 2 ? 2 : next?.defaultSortType === 1 ? 1 : 4); setSubkind(0); };
  useEffect(() => { if (!board) return; if (!board.cates.some((c) => String(c.id) === cateValue)) { setCateValue(String(board.cates[0]?.id ?? "")); setSort(board.cates[0]?.defaultSortType === 2 ? 2 : board.cates[0]?.defaultSortType === 1 ? 1 : 4); setSubkind(0); } }, [board, cateValue]);
  useEffect(() => { if (board && cate) void state.load({ gameId: board.game.gameId, cateId: cate.id, sortType: sort, subkind: subkind || undefined }); }, [board?.game.gameId, cate?.id, sort, subkind]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (startTagId) void state.load({ tagId: String(startTagId), sortType: sort }); }, [startTagId, sort]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { void hot.load({ gameId: hotGame }); }, [hotGame]); // eslint-disable-line react-hooks/exhaustive-deps
  const refresh = () => { if (startTagId) void state.load({ tagId: String(startTagId), sortType: sort }); else if (board && cate) void state.load({ gameId: board.game.gameId, cateId: cate.id, sortType: sort, subkind: subkind || undefined }); };
  const loadMore = () => { if (startTagId) void state.load({ tagId: String(startTagId), sortType: sort, pageToken: state.token.current, append: true }); else if (board && cate) void state.load({ gameId: board.game.gameId, cateId: cate.id, sortType: sort, subkind: subkind || undefined, pageToken: state.token.current, append: true }); };
  const isGameRecommend = cate?.kind === 30;
  return <div className="flex h-full min-h-0 w-full flex-col overflow-hidden">
    <FeedViewHeader title={startTagId ? t("media_feed_page.tags_title") : t("media_feed_page.boards_title")} onBack={onBack} actions={startTagId ? <button type="button" onClick={() => setSort(sort === 2 ? 1 : 2)} className="rounded-lg px-2 py-1 text-xs text-primary hover:bg-primary/10">{t(sort === 2 ? "media_feed_page.sort_latest_publish" : "media_feed_page.sort_hot")}</button> : undefined} />
    <div className="min-h-0 flex-1 overflow-y-auto scroll-touch p-3 sm:p-4 wide:p-6">
      {!startTagId ? <>
        <div className="mb-3 flex flex-wrap items-center gap-2"><GlassSelect size="sm" value={gameValue} options={boards.map((b) => ({ value: String(b.game.gameId), label: b.game.name }))} onChange={gameChanged} /></div>
        <div className="mb-3 flex flex-wrap gap-1.5">{(board?.cates ?? []).map((c) => <button key={c.id} type="button" aria-pressed={cate?.id === c.id} onClick={() => cateChanged(String(c.id))} className={`rounded-lg border px-2.5 py-1.5 text-xs transition-colors ${cate?.id === c.id ? "border-primary/50 bg-primary/15 font-medium text-primary" : "border-separator/60 text-muted hover:text-foreground"}`}>{c.name}</button>)}</div>
        {cate && !isGameRecommend ? <div className="mb-3 flex flex-wrap items-center gap-2">{cate.contentCategories.length ? <div className="flex flex-wrap gap-1.5">{cate.contentCategories.map((c) => <button key={c.id} type="button" aria-pressed={subkind === c.id} onClick={() => setSubkind(subkind === c.id ? 0 : c.id)} className={`rounded-full px-2.5 py-1 text-xs ${subkind === c.id ? "bg-primary text-primary-foreground" : "bg-foreground/[0.06] text-muted hover:text-foreground"}`}>{c.name}</button>)}</div> : null}<FeedSegmented ariaLabel={t("media_feed_page.board_sort_label")} value={sort} onChange={(value) => setSort(value)} options={[{ value: 4 as const, label: t("media_feed_page.sort_latest_reply") }, { value: 2 as const, label: t("media_feed_page.sort_latest_publish") }, { value: 1 as const, label: t("media_feed_page.sort_default") }]} /></div> : null}
        {isGameRecommend && state.live?.liveId ? <button type="button" onClick={() => openInAppBrowser(`https://act.skland.com/community/live?liveId=${encodeURIComponent(state.live?.liveId ?? "")}`)} className="mb-3 flex w-full items-center gap-3 rounded-xl border border-primary/30 bg-primary/[0.08] p-3 text-left"><span className="rounded-lg bg-primary px-2 py-1 text-[11px] text-primary-foreground">{t("media_feed_page.live_now")}</span><span className="min-w-0 flex-1 truncate text-sm font-medium">{state.live.name || t("media_feed_page.live_title")}</span><span className="text-xs text-primary">{t("media_feed_page.live_open")} →</span></button> : null}
        {isGameRecommend && state.bulletin.length ? <div className="mb-3 flex flex-wrap gap-2">{state.bulletin.map((b) => <button key={b.id} type="button" onClick={() => onOpenLink(b.link)} className="max-w-full truncate rounded-lg border border-separator/50 bg-foreground/[0.035] px-3 py-1.5 text-xs hover:border-primary/40">{b.content?.title || `#${b.id}`}</button>)}</div> : null}
        <div className="mb-3 flex flex-wrap items-center gap-1.5"><span className="text-xs font-semibold text-muted">{t("media_feed_page.hot_tags")}</span>{[1, 3, 2, 4].map((id) => <button type="button" key={id} onClick={() => setHotGame(id)} className={`rounded-full px-2 py-1 text-[11px] ${hotGame === id ? "bg-primary/15 text-primary" : "text-muted hover:text-foreground"}`}>{label(id)}</button>)}</div>
        <div className="mb-4 flex flex-wrap gap-1.5">{hot.tags.slice(0, 18).map((info) => <button type="button" key={info.tag.id} onClick={() => info.tag.id && onOpenLink(`skland://tag?id=${info.tag.id}`)} className="max-w-full truncate rounded-full border border-primary/20 bg-primary/[0.06] px-2.5 py-1 text-xs hover:border-primary/50" title={info.tag.description}>#{info.tag.name}</button>)}</div>
      </> : <TagHeader userId={userId} tagId={startTagId} onOpenLink={onOpenLink} />}
      {state.error ? <p role="alert" className="mb-2 rounded-lg bg-danger/10 px-3 py-2 text-xs text-danger">{state.error}</p> : null}
      {state.loading ? <LoadingBlock label={t("media_feed_page.loading")} minHeight={240} /> : state.failed ? <EmptyState title={t("media_feed_page.load_failed")} description={t("media_feed_page.load_failed_desc")} action={<GlassButton size="sm" onPress={refresh}>{t("media_feed_page.retry")}</GlassButton>} /> : state.entries.length === 0 ? <EmptyState title={t("media_feed_page.empty_title")} description={t("media_feed_page.empty_desc")} /> : <><CardGrid state={state} layout={layout} onOpenEntry={onOpenEntry} onOpenAuthor={onOpenAuthor} gameLabel={label} /><div className="mt-3 flex justify-center">{state.hasMore ? <GlassButton size="sm" variant="ghost" isLoading={state.more} onPress={loadMore}>{t("media_feed_page.load_more")}</GlassButton> : <span className="text-xs text-muted">{t("media_feed_page.no_more")}</span>}</div></>}
    </div>
  </div>;
}

function TagHeader({ userId, tagId, onOpenLink }: { userId: string; tagId: number; onOpenLink: CommonProps["onOpenLink"] }) {
  const { t } = useTranslation();
  const [info, setInfo] = useState<FeedTagInfo | null>(null); const [following, setFollowing] = useState(false); const [busy, setBusy] = useState(false); const [error, setError] = useState("");
  useEffect(() => { let alive = true; void fetchSklandTag(userId, tagId).then((r) => { if (!alive || !r) return; setInfo(r); setFollowing(Boolean(r.relation?.follow)); }); return () => { alive = false; }; }, [tagId, userId]);
  if (!info) return null;
  const rt = info.tagRts ?? ({ discussionNum: "0", publishNum: "0", viewNum: "0", newItemNum: "0" } as FeedTagInfo["tagRts"]);
  return <section className="relative mb-4 overflow-hidden rounded-xl border border-separator/60 p-4">
    <div className="flex items-center gap-3">{info.tag.cover ? <RemoteThumb src={info.tag.cover} alt="" className="h-16 w-16 shrink-0 rounded-xl object-cover" fallbackClassName="h-16 w-16 shrink-0 rounded-xl" /> : null}<div className="min-w-0 flex-1"><h3 className="font-semibold text-foreground">#{info.tag.name}</h3>{info.tag.description ? <p className="mt-1 line-clamp-2 text-xs text-muted">{info.tag.description}</p> : null}<p className="mt-1 flex flex-wrap gap-3 text-[11px] text-muted"><span>{t("media_feed_page.tag_posts", { count: rt.publishNum })}</span><span>{t("media_feed_page.volume_views")} {rt.viewNum}</span></p></div><GlassButton size="sm" variant={following ? "ghost" : "primary"} isLoading={busy} onPress={() => { if (!info.tag.id || busy) return; const next = !following; setBusy(true); setError(""); setFollowing(next); void setSklandTagFollow(userId, info.tag.id, next).then((r) => { if (!r.ok) { setFollowing(!next); setError(r.message); } setBusy(false); }); }}>{following ? t("media_feed_page.following") : t("media_feed_page.follow")}</GlassButton></div>
    {info.bulletins?.link ? <button type="button" onClick={() => onOpenLink(info.bulletins?.link ?? "")} className="mt-3 w-full rounded-lg bg-primary/[0.08] px-3 py-2 text-left text-xs text-foreground hover:bg-primary/15">{info.bulletins.content?.title}</button> : null}{error ? <p className="mt-2 text-xs text-danger">{error}</p> : null}
  </section>;
}

interface ComposeProps { userId: string; boards: FeedBoard[]; editingId?: string | null; initial: FeedDraft | Record<string, unknown> | null; onBack: () => void; }
function isLocalDraft(value: unknown): value is FeedDraft { return Boolean(value && typeof value === "object" && "draftId" in value && typeof value.draftId === "string" && "tagIds" in value); }
function isUploadedArray(value: unknown): value is FeedUploadedImage[] { return Array.isArray(value); }
/** 发布编辑器：图文/纯文字、游戏分区、标题/正文/封面、图片上传、草稿(本地)、编辑与二次确认发布。 */
export function FeedComposeView({ userId, boards, editingId, initial, onBack }: ComposeProps) {
  const { t } = useTranslation();
  const firstBoard = boards.find((b) => b.game.gameId === 1) ?? boards[0];
  const firstCate = firstBoard?.cates.find((c) => c.kind === 20) ?? firstBoard?.cates[0];
  const [draft, setDraft] = useState<FeedDraft>(() => isLocalDraft(initial) ? { ...initial } : { ...EMPTY_FEED_DRAFT, gameId: firstBoard?.game.gameId ?? 1, cateId: firstCate?.id ?? 0, draftId: `local-${Date.now()}` });
  const [busy, setBusy] = useState(false); const [uploading, setUploading] = useState(false); const [error, setError] = useState(""); const [notice, setNotice] = useState(""); const [confirm, setConfirm] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null); const dirty = useRef(false);
  useEffect(() => {
    if (isLocalDraft(initial) || !editingId || !initial) return;
    let alive = true; const item = (initial.item && typeof initial.item === "object" ? initial.item : initial) as Record<string, unknown>;
    const document = (initial.document ?? item.document) as { blockIds?: string[]; blockMap?: Record<string, { kind?: string; text?: { inlineElements?: { kind: string; text?: { text?: string }; emoji?: { id?: string; text?: string }; at?: { id?: string; text?: string }; sticker?: { id?: string; text?: string } }[] } }> } | undefined;
    const e = document?.blockMap ?? {}; const lines: string[] = []; const tags: number[] = [];
    // 读取已有文档只填充编辑器，不自动重发。
    for (const id of document?.blockIds ?? []) { const block = e[id]; if (block?.kind === "text") { const line = (block.text?.inlineElements ?? []).map((run) => run.kind === "text" ? run.text?.text ?? "" : run.kind === "at" ? `@${run.at?.text ?? ""}` : run.kind === "sticker" ? `[${run.sticker?.text ?? ""}]` : `[${run.emoji?.text ?? ""}]`).join(""); if (line) lines.push(line); } }
    void fetchSklandCreationDetail(userId, editingId).then((raw) => { if (!alive || !raw) return; const found = (raw.item && typeof raw.item === "object" ? raw.item : raw) as Record<string, unknown>; setDraft({ ...EMPTY_FEED_DRAFT, draftId: `edit-${editingId}`, title: String(item.title ?? found.title ?? ""), text: lines.join("\n") || (String(item.title ?? "") ? "" : String(found.document ?? "")), gameId: Number(item.gameId ?? found.gameId ?? firstBoard?.game.gameId ?? 1), cateId: Number(item.cateId ?? found.cateId ?? firstCate?.id ?? 0), viewKind: Number(item.viewKind ?? found.viewKind) === 2 ? 2 : 3, images: isUploadedArray(found.imageList) ? found.imageList : [], coverImageId: String(found.coverImageId ?? ""), tagIds: tags }); });
    return () => { alive = false; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const board = boards.find((b) => b.game.gameId === draft.gameId); const cates = (board?.cates ?? []).filter((c) => c.kind === 20); const active = cates.find((c) => c.id === draft.cateId);
  const hasContent = Boolean(draft.title.trim() || draft.text.trim() || draft.images.length);
  const update = (patch: Partial<FeedDraft>) => { dirty.current = true; setDraft((d) => ({ ...d, ...patch })); setError(""); setNotice(""); };
  // 本地自动保存：只在用户编辑并且有内容时触发，不上传草稿；关闭时再落盘一次。
  useEffect(() => { if (!dirty.current || !hasContent || editingId) return; const timer = setTimeout(() => { if (dirty.current) { saveLocalDraft(draft); dirty.current = false; } }, 2500); return () => clearTimeout(timer); }, [draft, editingId, hasContent]);
  const back = () => { if (!editingId && dirty.current && hasContent && saveLocalDraft(draft)) dirty.current = false; onBack(); };
  const canPublish = !busy && !uploading && Boolean(draft.title.trim()) && (draft.viewKind === 3 ? Boolean(draft.text.trim()) : draft.images.length > 0);
  const upload = async (files: FileList | null) => {
    if (!files?.length || uploading) return; setUploading(true); setError("");
    try { for (const file of Array.from(files).slice(0, 20 - draft.images.length)) {
      if (!["image/png", "image/jpeg", "image/webp", "image/gif"].includes(file.type)) throw new Error(t("media_feed_page.web_image_only"));
      if (file.size > 15 * 1024 * 1024) throw new Error(t("media_feed_page.web_image_too_large"));
      const local = await readLocalImageFile(file); const uploaded = await uploadSklandImage(userId, local.dataUrl, file.name); if (!uploaded) throw new Error(t("media_feed_page.web_upload_failed"));
      dirty.current = true; setDraft((d) => ({ ...d, images: [...d.images, { ...uploaded, width: local.width, height: local.height }], coverImageId: d.coverImageId || uploaded.id }));
    } } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    setUploading(false); if (fileRef.current) fileRef.current.value = "";
  };
  const save = async (published: boolean) => {
    if (busy || uploading) return; setBusy(true); setError(""); setNotice("");
    if (!editingId && !published) { if (saveLocalDraft(draft)) { dirty.current = false; setNotice(t("media_feed_page.compose_draft_saved")); } else setError(t("media_feed_page.compose_draft_storage_failed")); setBusy(false); return; }
    const result = await saveSklandCreation(userId, draft, published, editingId ?? undefined);
    if (result.ok) { dirty.current = false; if (editingId) deleteLocalDraft(draft.draftId); if (published) setNotice(t("media_feed_page.compose_published")); else { if (saveLocalDraft(draft)) { dirty.current = false; setNotice(t("media_feed_page.compose_draft_saved")); } else setError(t("media_feed_page.compose_draft_storage_failed")); } }
    else setError(result.message);
    setBusy(false); setConfirm(false);
  };
  return <div className="flex h-full min-h-0 w-full flex-col overflow-hidden">
    <FeedViewHeader title={editingId ? t("media_feed_page.compose_edit_title") : t("media_feed_page.compose_title")} onBack={back} actions={<GlassButton size="sm" variant="ghost" isDisabled={busy || uploading || uploading} onPress={() => void save(false)}>{t("media_feed_page.compose_save_draft")}</GlassButton>} />
    <div className="min-h-0 flex-1 overflow-y-auto scroll-touch"><div className="mx-auto flex w-full max-w-3xl flex-col gap-3 p-4">
      {error ? <p role="alert" className="rounded-lg border border-danger/30 bg-danger/10 px-3 py-2 text-sm text-danger">{error}</p> : null}{notice ? <p role="status" className="rounded-lg bg-primary/10 px-3 py-2 text-sm text-primary">{notice}</p> : null}
      <input aria-label={t("media_feed_page.compose_post_title")} value={draft.title} onChange={(e) => update({ title: e.target.value })} maxLength={100} placeholder={t("media_feed_page.compose_title_placeholder")} className="lg-field w-full rounded-xl px-3 py-2.5 text-base font-semibold text-foreground outline-none placeholder:text-muted/70 focus:ring-2 focus:ring-primary/40" />
      <div className="flex flex-wrap items-center gap-2"><FeedSegmented ariaLabel={t("media_feed_page.compose_kind_label")} value={draft.viewKind} onChange={(value) => update({ viewKind: value })} options={[{ value: 3 as const, label: t("media_feed_page.compose_text") }, { value: 2 as const, label: t("media_feed_page.compose_images") }]} /><GlassSelect size="sm" value={String(draft.gameId)} options={boards.map((b) => ({ value: String(b.game.gameId), label: b.game.name }))} onChange={(value) => { const gameId = Number(value); const next = boards.find((b) => b.game.gameId === gameId)?.cates.find((c) => c.kind === 20); update({ gameId, cateId: next?.id ?? 0, contentCategoryId: 0, tagIds: [], images: [], coverImageId: "" }); }} /><GlassSelect size="sm" value={String(draft.cateId)} options={cates.map((c) => ({ value: String(c.id), label: c.name }))} onChange={(value) => update({ cateId: Number(value) })} /></div>
      {active?.contentCategories?.length ? <div className="flex flex-wrap gap-1.5" role="group" aria-label={t("media_feed_page.compose_category_label")}>{active.contentCategories.map((c) => <button key={c.id} type="button" aria-pressed={draft.contentCategoryId === c.id} onClick={() => update({ contentCategoryId: draft.contentCategoryId === c.id ? 0 : c.id })} className={`rounded-full border px-2.5 py-1 text-xs ${draft.contentCategoryId === c.id ? "border-primary/50 bg-primary/15 text-primary" : "border-separator/60 text-muted hover:text-foreground"}`}>{c.name}</button>)}</div> : null}
      {draft.viewKind === 2 ? <div className="flex flex-col gap-2"><div className="flex items-center gap-2"><GlassButton size="sm" variant="secondary" isDisabled={uploading || draft.images.length >= 20} onPress={() => fileRef.current?.click()}>{uploading ? t("media_feed_page.web_uploading") : t("media_feed_page.web_add_image")}</GlassButton><input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp,image/gif" multiple hidden onChange={(e) => void upload(e.target.files)} /><span className="text-xs text-muted">{draft.images.length}/20</span></div><div className="flex flex-wrap gap-2">{draft.images.map((img, i) => <div key={`${img.id}-${i}`} className="relative h-28 w-28 overflow-hidden rounded-xl border border-separator/60"><RemoteThumb src={img.url} alt={t("media_feed_page.compose_image_alt", { index: i + 1 })} className="h-full w-full object-cover" fallbackClassName="h-full w-full" /><button type="button" aria-label={t("media_feed_page.compose_remove_image")} title={t("media_feed_page.compose_remove_image")} onClick={() => update({ images: draft.images.filter((_, j) => j !== i), coverImageId: draft.coverImageId === img.id ? "" : draft.coverImageId })} className="absolute right-1 top-1 rounded-full bg-black/65 p-1 text-white hover:bg-danger"><TrashIcon className="h-3.5 w-3.5" /></button><button type="button" aria-pressed={draft.coverImageId === img.id || (!draft.coverImageId && i === 0)} onClick={() => update({ coverImageId: img.id })} className={`absolute bottom-0 inset-x-0 py-1 text-[10px] font-semibold ${draft.coverImageId === img.id || (!draft.coverImageId && i === 0) ? "bg-primary text-primary-foreground" : "bg-black/55 text-white"}`}>{t("media_feed_page.compose_set_cover")}</button></div>)}</div></div> : null}
      <textarea aria-label={t("media_feed_page.compose_body_label")} value={draft.text} onChange={(e) => update({ text: e.target.value })} rows={11} maxLength={draft.viewKind === 3 ? 500 : 20000} placeholder={t("media_feed_page.compose_body_placeholder")} className="lg-field w-full resize-y rounded-xl px-3 py-2.5 text-sm leading-relaxed text-foreground outline-none placeholder:text-muted/70 focus:ring-2 focus:ring-primary/40" />
      <div className="flex items-center justify-between text-[11px] text-muted"><span>{draft.viewKind === 3 ? `${draft.text.length}/500` : `${draft.text.length}/20000`}</span><span>{t("media_feed_page.compose_public_hint")}</span></div>
      <label className="flex items-center gap-2 text-xs text-muted"><input type="checkbox" checked={draft.isAigcStatementOn} onChange={(e) => update({ isAigcStatementOn: e.target.checked })} />{t("media_feed_page.compose_aigc")}</label>
      <div className="flex flex-wrap items-center justify-end gap-2 border-t border-separator/50 pt-3"><GlassButton size="sm" variant="ghost" isDisabled={busy || uploading} onPress={back}>{t("common.cancel")}</GlassButton><GlassButton size="sm" variant="primary" isDisabled={!canPublish} isLoading={busy} onPress={() => { if (editingId) void save(true); else setConfirm(true); }}>{editingId ? t("media_feed_page.compose_save_changes") : t("media_feed_page.compose_publish")}</GlassButton></div>
      {confirm ? <div className="rounded-xl border border-primary/30 bg-primary/[0.06] p-3"><p className="text-sm text-foreground">{t("media_feed_page.compose_confirm_publish")}</p><div className="mt-2 flex justify-end gap-2"><GlassButton size="sm" variant="ghost" isDisabled={busy} onPress={() => setConfirm(false)}>{t("common.cancel")}</GlassButton><GlassButton size="sm" variant="primary" isLoading={busy} onPress={() => void save(true)}>{t("media_feed_page.compose_confirm_action")}</GlassButton></div></div> : null}
    </div></div>
  </div>;
}

/** 我的作品：已通过、审核中与本地草稿；远端编辑/删除需确认，失败保留原项，仅在自己的账号可操作。 */
export function FeedCreationsView({ userId, boards, onBack, onOpenEntry, pushView }: Pick<CommonProps, "userId" | "boards" | "onBack" | "onOpenEntry" | "pushView">) {
  const { t } = useTranslation();
  const [tab, setTab] = useState<"pass" | "audit" | "draft">("pass"); const [rows, setRows] = useState<FeedEntry[]>([]); const [loading, setLoading] = useState(false); const [failed, setFailed] = useState(false); const [error, setError] = useState(""); const [local, setLocal] = useState<FeedDraft[]>([]); const [confirm, setConfirm] = useState<FeedEntry | null>(null); const [busyId, setBusyId] = useState(""); const [editing, setEditing] = useState<{ id: string; data: Record<string, unknown> } | null>(null);
  const load = useCallback(async () => { setLocal(readLocalDrafts()); setError(""); if (tab === "draft") { setRows([]); setFailed(false); setLoading(false); return; } setLoading(true); setFailed(false); const found = await fetchSklandCreationItems(userId, tab === "pass" ? 2 : 1); if (!found && tab === "pass") { const fallback = await fetchSklandUserItems({ userId, authorId: userId, pageSize: 10 }); if (fallback?.list.some((e) => e.item.userId === userId)) { setRows(fallback.list.filter((e) => e.item.userId === userId)); setLoading(false); return; } } if (!found) setFailed(true); setRows(found?.list.filter((e) => !e.item.userId || e.item.userId === userId) ?? []); setLoading(false); }, [tab, userId]);
  useEffect(() => { void load(); }, [load]);
  const edit = async (entry: FeedEntry) => { setBusyId(entry.item.id); setError(""); const raw = await fetchSklandCreationDetail(userId, entry.item.id); setBusyId(""); if (!raw) { setError(t("media_feed_page.web_action_failed")); return; } setEditing({ id: entry.item.id, data: { ...raw, item: (raw.item && typeof raw.item === "object" ? raw.item : entry as unknown as Record<string, unknown>) } }); };
  const remove = async () => { if (!confirm || busyId) return; setBusyId(confirm.item.id); setError(""); const result = await deleteSklandItem(userId, confirm.item.id); if (!result.ok) setError(`${t("media_feed_page.web_action_failed")} ${result.message}`); else setRows((list) => list.filter((r) => r.item.id !== confirm.item.id)); setConfirm(null); setBusyId(""); };
  if (editing) return <FeedComposeView userId={userId} boards={boards} editingId={editing.id} initial={editing.data} onBack={() => setEditing(null)} />;
  return <div className="flex h-full min-h-0 w-full flex-col overflow-hidden">
    <FeedViewHeader title={t("media_feed_page.creations_title")} onBack={onBack} actions={<GlassButton size="sm" variant="primary" onPress={() => pushView({ kind: "compose", editingId: null, initial: null })}><EditIcon className="h-3.5 w-3.5" />{t("media_feed_page.compose_title")}</GlassButton>} />
    <div className="min-h-0 flex-1 overflow-y-auto scroll-touch p-4 wide:p-6">
      <div className="mb-4 flex flex-wrap items-center gap-2"><FeedSegmented ariaLabel={t("media_feed_page.creations_title")} value={tab} onChange={(value) => setTab(value)} options={[{ value: "pass" as const, label: t("media_feed_page.creation_published") }, { value: "audit" as const, label: t("media_feed_page.creation_auditing") }, { value: "draft" as const, label: t("media_feed_page.creation_drafts") }]} /><GlassButton size="sm" variant="ghost" isIconOnly aria-label={t("media_feed_page.refresh")} title={t("media_feed_page.refresh")} onPress={() => void load()}><RefreshIcon className={`h-3.5 w-3.5 ${loading ? "lg-spin" : ""}`} /></GlassButton></div>
      {error ? <p role="alert" className="mb-3 rounded-lg border border-danger/30 bg-danger/10 px-3 py-2 text-sm text-danger">{error}</p> : null}
      {tab === "draft" ? local.length === 0 ? <EmptyState title={t("media_feed_page.creation_draft_empty")} description={t("media_feed_page.creation_draft_local_hint")} /> : <div className="flex flex-col gap-2">{local.map((d) => <div key={d.draftId} className="flex items-center gap-3 rounded-xl border border-separator/60 p-3"><button type="button" className="min-w-0 flex-1 text-left" onClick={() => pushView({ kind: "compose", editingId: null, initial: d })}><p className="truncate text-sm font-semibold text-foreground">{d.title || d.text.slice(0, 30) || t("media_feed_page.compose_untitled")}</p><p className="mt-1 text-xs text-muted">{t(d.viewKind === 2 ? "media_feed_page.compose_images" : "media_feed_page.compose_text")} · {boards.find((b) => b.game.gameId === d.gameId)?.game.name ?? d.gameId} · {t("media_feed_page.creation_local_badge")}</p></button><GlassButton size="sm" variant="ghost" onPress={() => pushView({ kind: "compose", editingId: null, initial: d })}><EditIcon className="h-3.5 w-3.5" />{t("media_feed_page.edit_action")}</GlassButton><GlassButton size="sm" variant="ghost" isIconOnly aria-label={t("media_feed_page.delete_action")} title={t("media_feed_page.delete_action")} onPress={() => { deleteLocalDraft(d.draftId); setLocal((list) => list.filter((x) => x.draftId !== d.draftId)); }}><TrashIcon className="h-3.5 w-3.5" /></GlassButton></div>)}</div> : loading ? <LoadingBlock label={t("media_feed_page.loading")} minHeight={220} /> : failed ? <EmptyState title={t("media_feed_page.creations_load_failed")} description={t("media_feed_page.creations_manage_hint")} action={<GlassButton size="sm" onPress={() => void load()}>{t("media_feed_page.retry")}</GlassButton>} /> : rows.length === 0 ? <EmptyState title={t("media_feed_page.creation_empty")} description={t("media_feed_page.creation_empty_desc")} action={<GlassButton size="sm" variant="primary" onPress={() => pushView({ kind: "compose", editingId: null, initial: null })}>{t("media_feed_page.compose_title")}</GlassButton>} /> : <div className="flex flex-col gap-2">{rows.map((entry) => <div key={entry.item.id} className="flex items-center gap-3 rounded-xl border border-separator/60 p-3"><button type="button" onClick={() => onOpenEntry(entry)} className="min-w-0 flex-1 text-left"><p className="truncate text-sm font-semibold text-foreground">{entry.item.title || t("media_feed_page.compose_untitled")}</p><p className="mt-1 text-xs text-muted">{boards.find((b) => b.game.gameId === entry.item.gameId)?.game.name ?? entry.item.gameId} · {t(entry.item.viewKind === 1 ? "media_feed_page.badge_video" : entry.item.viewKind === 2 ? "media_feed_page.badge_images" : "media_feed_page.compose_text")}</p></button><GlassButton size="sm" variant="ghost" isLoading={busyId === entry.item.id} onPress={() => void edit(entry)}><EditIcon className="h-3.5 w-3.5" />{t("media_feed_page.edit_action")}</GlassButton><GlassButton size="sm" variant="ghost" isIconOnly aria-label={t("media_feed_page.delete_action")} title={t("media_feed_page.delete_action")} onPress={() => setConfirm(entry)}><TrashIcon className="h-3.5 w-3.5" /></GlassButton></div>)}</div>}
      {confirm ? <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"><div role="alertdialog" aria-modal="true" aria-label={t("media_feed_page.compose_delete_title")} className="w-full max-w-sm rounded-2xl border border-separator bg-background p-4 shadow-xl"><h3 className="text-base font-semibold text-foreground">{t("media_feed_page.compose_delete_title")}</h3><p className="mt-2 text-sm text-muted">{t("media_feed_page.compose_delete_desc")}</p><p className="mt-2 truncate text-sm font-medium text-foreground">{confirm.item.title}</p><div className="mt-4 flex justify-end gap-2"><GlassButton size="sm" variant="ghost" onPress={() => setConfirm(null)}>{t("common.cancel")}</GlassButton><GlassButton size="sm" variant="danger" isLoading={busyId === confirm.item.id} onPress={() => void remove()}>{t("media_feed_page.delete_action")}</GlassButton></div></div></div> : null}
    </div>
  </div>;
}
