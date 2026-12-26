import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import clsx from "clsx";
import { useTranslation } from "react-i18next";

import { EmptyState } from "@/components/ui/empty-state";
import { GlassButton } from "@/components/ui/glass";
import { LoadingBlock } from "@/components/ui/loading-block";
import { RemoteThumb } from "@/components/ui/remote-thumb";
import { RefreshIcon } from "@/components/ui/app-icon";
import { FeedCard } from "@/components/feed/feed-card";
import { FeedSegmented } from "@/components/feed/feed-segmented";
import { FeedViewHeader } from "@/components/feed/feed-view-header";
import { openInAppBrowser } from "@/stores/inAppBrowser";
import { setSklandFeedCollect, setSklandFeedLike } from "@/utils/feedService";
import {
  fetchSklandAttitudeConfig,
  fetchSklandBoardRecommendFeed,
  fetchSklandBulletins,
  fetchSklandCategoryFeed,
  fetchSklandHotTags,
  fetchSklandLiveNav,
  fetchSklandTag,
  fetchSklandTagFeed,
  setSklandTagFollow,
} from "@/utils/feedWebService";
import type {
  FeedAttitudeOption,
  FeedBoard,
  FeedBulletin,
  FeedCate,
  FeedTagInfo,
  FeedWebImage,
  FeedWebTagHit,
} from "@/types/feedWeb";
import { FEED_GAME_LABEL_KEY, type FeedEntry, type FeedPage, type FeedView } from "@/types/feed";
import {
  readFeedViewCache,
  restoreFeedScrollTop,
  writeFeedViewCache,
} from "@/utils/feedViewCache";

interface CommonProps {
  userId: string;
  boards: FeedBoard[];
  onBack: () => void;
  onOpenEntry: (entry: FeedEntry, origin?: DOMRect | null) => void;
  onOpenAuthor: (id: string, avatar?: HTMLElement) => void;
  onOpenLink: (href: string) => void;
  pushView: (view: FeedView) => void;
}

interface FeedDiscoveryProps extends CommonProps {
  startTagId?: number | null;
  initialSort?: 1 | 2 | 4;
  initialGameId?: number;
  boardsLoading?: boolean;
  boardsFailed?: boolean;
  onReloadBoards?: () => void;
}

const EMPTY_TAG_RTS: FeedTagInfo["tagRts"] = {
  discussionNum: "0",
  publishNum: "0",
  viewNum: "0",
  newItemNum: "0",
};

const gameLabelKey: Record<number, string> = FEED_GAME_LABEL_KEY;

type BoardSort = 1 | 2 | 4;

function normalizeBoardSort(value: number | undefined): BoardSort {
  if (value === 1 || value === 2) return value;
  return 4;
}

function cateDefaultSort(cate: FeedCate | undefined): BoardSort {
  if (!cate) return 4;
  if (cate.kind === 100) return 2;
  return normalizeBoardSort(cate.defaultSortType);
}

function imageUrl(image?: FeedWebImage | null): string {
  return image?.url || image?.darkModeUrl || "";
}

function cateIcon(cate: FeedCate): string {
  return cate.icon?.url || cate.monoIcon?.url || cate.nameIcon?.url || "";
}

function bulletinCover(item: FeedBulletin): string {
  const content = item.content;
  return (
    content?.cover?.url ||
    content?.appCover?.url ||
    content?.backgroundImage?.url ||
    ""
  );
}

function formatBulletinDate(value?: string): string {
  if (!value) return "";
  const numeric = Number(value);
  const date =
    Number.isFinite(numeric) && numeric > 0
      ? new Date(numeric > 1e12 ? numeric : numeric * 1000)
      : new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  const now = new Date();
  return date.getFullYear() === now.getFullYear()
    ? `${month}-${day}`
    : `${date.getFullYear()}-${month}-${day}`;
}

interface LoadOptions {
  pageToken?: string;
  listId?: string;
  append?: boolean;
  gameId?: number;
  cateId?: number;
  cateKind?: number;
  sortType?: BoardSort;
  contentCategoryId?: number;
  tagId?: string;
  requestKey?: string;
}

type DiscoveryPage = Pick<FeedPage, "list" | "pageToken" | "hasMore">;

interface DiscoverySnapshot {
  requestKey: string;
  entries: FeedEntry[];
  hasMore: boolean;
  pageToken: string;
  listId: string;
  bulletins: FeedBulletin[];
  live: { liveId: string; name: string } | null;
  hotTags: FeedTagInfo[];
  tagInfo: FeedTagInfo | null;
  gameId: number;
  cateId: number | null;
  sort: BoardSort;
  tagSort: BoardSort;
  contentCategoryId: number;
  attitudeOptions: FeedAttitudeOption[];
  scrollTop: number;
}

interface DiscoveryInitial {
  requestKey?: string;
  entries?: FeedEntry[];
  hasMore?: boolean;
  pageToken?: string;
  listId?: string;
  bulletins?: FeedBulletin[];
  live?: { liveId: string; name: string } | null;
  hotTags?: FeedTagInfo[];
  tagInfo?: FeedTagInfo | null;
}

function useDiscovery(
  userId: string,
  mode: "category" | "tag",
  initial: DiscoveryInitial = {},
) {
  const [entries, setEntries] = useState<FeedEntry[]>(() => initial.entries ?? []);
  const [loading, setLoading] = useState(false);
  const [more, setMore] = useState(false);
  const [failed, setFailed] = useState(false);
  const [hasMore, setHasMore] = useState(() => initial.hasMore ?? false);
  const [error, setError] = useState("");
  const [busyId, setBusyId] = useState("");
  const [bulletins, setBulletins] = useState<FeedBulletin[]>(() => initial.bulletins ?? []);
  const [live, setLive] = useState<{ liveId: string; name: string } | null>(
    () => initial.live ?? null,
  );
  const [hotTags, setHotTags] = useState<FeedTagInfo[]>(() => initial.hotTags ?? []);
  const [tagInfo, setTagInfo] = useState<FeedTagInfo | null>(() => initial.tagInfo ?? null);
  const [loadedKey, setLoadedKey] = useState(() => initial.requestKey ?? "");
  const token = useRef(initial.pageToken ?? "");
  const generation = useRef(0);
  const listId = useRef(initial.listId ?? "");

  const readHotTags = useCallback(
    async (gameId: number): Promise<FeedTagInfo[]> => {
      const raw = await fetchSklandHotTags(userId, gameId);
      const rows: FeedWebTagHit[] = Array.isArray(raw)
        ? (raw as unknown as FeedWebTagHit[])
        : raw?.list ?? [];
      return rows
        .filter((row) => Boolean(row?.tag?.id))
        .map((row) => ({
          tag: {
            id: Number(row.tag.id),
            name: row.tag.name ?? "",
            description: row.tag.description ?? "",
            cover: row.tag.cover ?? "",
          },
          tagRts: row.tagRts ?? EMPTY_TAG_RTS,
          relation: { follow: Boolean(row.relation?.follow) },
        }));
    },
    [userId],
  );

  const loadCategoryExtras = useCallback(
    async (seq: number, gameId: number, cateId: number, isRecommend: boolean) => {
      try {
        const [listBulletins, nav, tags] = await Promise.all([
          fetchSklandBulletins(userId, gameId, cateId),
          isRecommend ? fetchSklandLiveNav(userId) : Promise.resolve(null),
          isRecommend ? readHotTags(gameId) : Promise.resolve([]),
        ]);
        if (seq !== generation.current) return;
        setBulletins(listBulletins.filter((item) => Boolean(item.link)));
        setLive(
          nav?.visible && nav.liveId
            ? { liveId: nav.liveId, name: nav.name || "" }
            : null,
        );
        setHotTags(tags);
      } catch {
        /* 附加块失败时保留已有/空状态，列表本身不受影响 */
      }
    },
    [readHotTags, userId],
  );

  const loadTagInfo = useCallback(
    async (seq: number, tagId: string) => {
      try {
        const info = await fetchSklandTag(userId, tagId);
        if (seq === generation.current && info) setTagInfo(info);
      } catch {
        /* 话题头部信息属于附加块 */
      }
    },
    [userId],
  );

  const load = useCallback(
    async (options: LoadOptions = {}) => {
      const seq = ++generation.current;
      const append = Boolean(options.append);
      if (append) {
        setMore(true);
      } else {
        setLoading(true);
        setFailed(false);
        setError("");
        setEntries([]);
        setHasMore(false);
        setBulletins([]);
        setLive(null);
        setHotTags([]);
        setTagInfo(null);
        setLoadedKey("");
      }

      try {
        if (mode === "category") {
          const gameId = options.gameId ?? 1;
          const cateId = options.cateId ?? 0;
          if (!cateId) {
            setLoading(false);
            return;
          }
          if (!append) listId.current = options.listId ?? crypto.randomUUID();
          const list = options.listId ?? listId.current;
          const isRecommend = options.cateKind === 30;
          const sortType = options.cateKind === 100 ? 2 : normalizeBoardSort(options.sortType);
          const pageToken = options.pageToken ?? "";

          let page: DiscoveryPage | null = null;
          if (isRecommend) {
            page = await fetchSklandBoardRecommendFeed({
              userId,
              gameId,
              pageToken,
              listId: list,
            });
          } else {
            page = await fetchSklandCategoryFeed({
              userId,
              gameId,
              cateId,
              sortType,
              contentCategoryId:
                options.cateKind === 100 && options.contentCategoryId
                  ? options.contentCategoryId
                  : undefined,
              pageToken,
              listId: list,
            });
          }
          if (seq !== generation.current) return;
          if (!page) {
            setFailed(true);
            return;
          }
          const nextEntries = page.list;
          if (append) {
            setEntries((old) => {
              const seen = new Set(old.map((entry) => entry.item.id));
              return [...old, ...nextEntries.filter((entry) => !seen.has(entry.item.id))];
            });
          } else {
            setEntries(nextEntries);
          }
          setHasMore(page.hasMore);
          token.current = page.pageToken || "";
          if (!append) setLoadedKey(options.requestKey ?? "");

          if (!append) {
            void loadCategoryExtras(seq, gameId, cateId, isRecommend);
          }
        } else if (mode === "tag") {
          if (!append) listId.current = options.listId ?? crypto.randomUUID();
          const tagId = options.tagId ?? "";
          const list = options.listId ?? listId.current;
          const page = await fetchSklandTagFeed({
            userId,
            tagId,
            sortType: normalizeBoardSort(options.sortType ?? 1),
            pageToken: options.pageToken ?? "",
            listId: list,
          });
          if (seq !== generation.current) return;
          if (!page) {
            setFailed(true);
            return;
          }
          if (append) {
            setEntries((old) => {
              const seen = new Set(old.map((entry) => entry.item.id));
              return [...old, ...page.list.filter((entry) => !seen.has(entry.item.id))];
            });
          } else {
            setEntries(page.list);
          }
          setHasMore(page.hasMore);
          token.current = page.pageToken || "";
          if (!append) setLoadedKey(options.requestKey ?? "");

          if (!append) {
            void loadTagInfo(seq, tagId);
          }
        }
      } catch (cause) {
        if (seq === generation.current) {
          setFailed(true);
          setError(cause instanceof Error ? cause.message : String(cause));
        }
      } finally {
        if (seq === generation.current) {
          setLoading(false);
          setMore(false);
        }
      }
    },
    [loadCategoryExtras, loadTagInfo, mode, userId],
  );

  const reloadExtras = useCallback(
    (gameId: number, cateId: number, cateKind: number) => {
      void loadCategoryExtras(generation.current, gameId, cateId, cateKind === 30);
    },
    [loadCategoryExtras],
  );

  const reloadTagInfo = useCallback(
    (tagId: string) => {
      void loadTagInfo(generation.current, tagId);
    },
    [loadTagInfo],
  );

  const patch = useCallback(
    (id: string, fn: (entry: FeedEntry) => FeedEntry) =>
      setEntries((list) => list.map((e) => (e.item.id === id ? fn(e) : e))),
    [],
  );
  const like = useCallback(
    async (entry: FeedEntry) => {
      const id = entry.item.id;
      if (busyId) return;
      const next = !entry.itemRel.like;
      const delta = next ? 1 : -1;
      setBusyId(id);
      patch(id, (e) => ({
        ...e,
        itemRel: { ...e.itemRel, like: next },
        itemRts: {
          ...e.itemRts,
          liked: String(Math.max(0, (Number(e.itemRts.liked) || 0) + delta)),
        },
      }));
      const ok = await setSklandFeedLike(userId, id, next);
      if (!ok) {
        patch(id, (e) => ({
          ...e,
          itemRel: { ...e.itemRel, like: !next },
          itemRts: {
            ...e.itemRts,
            liked: String(Math.max(0, (Number(e.itemRts.liked) || 0) - delta)),
          },
        }));
      }
      setBusyId("");
    },
    [busyId, patch, userId],
  );
  const patchTagInfoFollow = useCallback((follow: boolean) => {
    setTagInfo((prev) =>
      prev
        ? { ...prev, relation: { ...prev.relation, follow } }
        : prev,
    );
  }, []);
  const collect = useCallback(
    async (entry: FeedEntry) => {
      const id = entry.item.id;
      if (busyId) return;
      const next = !entry.itemRel.collect;
      setBusyId(id);
      patch(id, (e) => ({
        ...e,
        itemRel: { ...e.itemRel, collect: next },
        itemRts: {
          ...e.itemRts,
          collected: String(
            Math.max(0, (Number(e.itemRts.collected) || 0) + (next ? 1 : -1)),
          ),
        },
      }));
      const ok = await setSklandFeedCollect(userId, id, next);
      if (!ok) {
        patch(id, (e) => ({
          ...e,
          itemRel: { ...e.itemRel, collect: !next },
          itemRts: {
            ...e.itemRts,
            collected: String(
              Math.max(0, (Number(e.itemRts.collected) || 0) + (next ? -1 : 1)),
            ),
          },
        }));
      }
      setBusyId("");
    },
    [busyId, patch, userId],
  );

  return {
    entries,
    loading,
    more,
    failed,
    hasMore,
    error,
    setError,
    bulletins,
    live,
    hotTags,
    tagInfo,
    token,
    listId,
    loadedKey,
    load,
    reloadExtras,
    reloadTagInfo,
    like,
    collect,
    patchTagInfoFollow,
    busyId,
  };
}

type Discovery = ReturnType<typeof useDiscovery>;

function CardStream({
  entries,
  state,
  attitudeOptions,
  onOpenEntry,
  onOpenAuthor,
  gameLabel,
}: {
  entries: FeedEntry[];
  state: Discovery;
  attitudeOptions: readonly FeedAttitudeOption[];
  onOpenEntry: CommonProps["onOpenEntry"];
  onOpenAuthor: CommonProps["onOpenAuthor"];
  gameLabel: (id: number) => string;
}) {
  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-3">
      {entries.map((entry) => (
        <FeedCard
          key={entry.item.id}
          layout="stream"
          entry={entry}
          attitudeOptions={attitudeOptions}
          busy={state.busyId === entry.item.id}
          gameLabel={gameLabel(entry.item.gameId)}
          onToggleLike={state.like}
          onToggleCollect={state.collect}
          onOpenAuthor={(id, avatar) => onOpenAuthor(id, avatar)}
          onOpen={(target, card) => {
            const cover = card.querySelector<HTMLElement>("[data-feed-cover]");
            onOpenEntry(target, (cover ?? card).getBoundingClientRect());
          }}
        />
      ))}
    </div>
  );
}

function GameRailButton({
  board,
  active,
  onSelect,
}: {
  board: FeedBoard;
  active: boolean;
  onSelect: () => void;
}) {
  const { t } = useTranslation();
  const icon = board.game.iconUrl || board.game.pcIconUrl || "";
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onSelect}
      className={clsx(
        "flex w-full items-center gap-2.5 rounded-xl border px-2.5 py-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50",
        active
          ? "lg-selected border-primary/45 text-foreground"
          : "lg-hoverable border-transparent text-muted hover:text-foreground",
      )}
    >
      {icon ? (
        <RemoteThumb
          src={icon}
          alt={board.game.name}
          className="h-8 w-8 rounded-lg"
          fallbackClassName="lg-inset h-8 w-8 rounded-lg"
        />
      ) : (
        <span className="lg-inset flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-xs font-semibold">
          {board.game.name.charAt(0)}
        </span>
      )}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-semibold">{board.game.name}</span>
        <span className="block truncate text-[10px] text-muted">
          {t("media_feed_page.board_cates_count", { count: board.cates.length })}
        </span>
      </span>
    </button>
  );
}

function MobileGameTabs({
  boards,
  activeGameId,
  onSelect,
}: {
  boards: FeedBoard[];
  activeGameId?: number;
  onSelect: (gameId: number) => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="lg-material rounded-2xl p-1.5 narrow:block md:hidden">
      <div
        role="group"
        aria-label={t("media_feed_page.board_games_label")}
        className="flex gap-1.5 overflow-x-auto [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {boards.map((board) => {
          const active = board.game.gameId === activeGameId;
          const icon = board.game.iconUrl || board.game.pcIconUrl || "";
          return (
            <button
              key={board.game.gameId}
              type="button"
              aria-pressed={active}
              onClick={() => onSelect(board.game.gameId)}
              className={clsx(
                "inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1.5 text-xs font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50",
                active
                  ? "lg-selected border-primary/45 text-primary"
                  : "lg-hoverable border-transparent text-muted hover:text-foreground",
              )}
            >
              {icon ? (
                <RemoteThumb
                  src={icon}
                  alt=""
                  className="h-5 w-5 rounded-full"
                  fallbackClassName="lg-inset h-5 w-5 rounded-full"
                />
              ) : null}
              <span>{board.game.name}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

function GameHero({ board, cate }: { board: FeedBoard; cate?: FeedCate }) {
  const { t } = useTranslation();
  const game = board.game;
  const background =
    game.pcBackgroundUrl ||
    imageUrl(game.underlyingGraph) ||
    game.backgroundUrl ||
    "";
  const icon = game.iconUrl || game.pcIconUrl || "";
  return (
    <section className="lg-material relative overflow-hidden rounded-2xl border border-separator/40">
      {background ? (
        <div className="pointer-events-none absolute inset-y-0 right-0 w-[82%] [mask-image:linear-gradient(to_left,black_30%,transparent)] [-webkit-mask-image:linear-gradient(to_left,black_30%,transparent)] sm:w-[68%]">
          <RemoteThumb
            src={background}
            alt=""
            className="h-full w-full"
            fallbackClassName="h-full w-full"
          />
        </div>
      ) : null}
      <div className="pointer-events-none absolute inset-0 bg-gradient-to-r from-background/90 via-background/45 to-transparent" />
      <div className="relative flex min-h-[132px] flex-col justify-end gap-2 p-4 sm:min-h-[156px] sm:p-5">
        <div className="flex items-center gap-3">
          <div className="lg-inset flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-foreground/10 shadow-sm">
            {icon ? (
              <RemoteThumb
                src={icon}
                alt={game.name}
                className="h-full w-full"
                fallbackClassName="h-full w-full"
              />
            ) : (
              <span className="text-sm font-bold text-foreground">
                {game.name.charAt(0)}
              </span>
            )}
          </div>
          <div className="min-w-0">
            <p className="text-[10px] font-semibold uppercase tracking-[0.18em] text-primary/80">
              {t("media_feed_page.board_eyebrow")}
            </p>
            <h2 className="truncate text-lg font-bold text-foreground sm:text-xl">
              {game.name}
            </h2>
          </div>
        </div>
        <p className="line-clamp-2 max-w-2xl text-xs leading-relaxed text-muted sm:text-sm">
          {game.description || cate?.description || t("media_feed_page.board_hero_fallback")}
        </p>
      </div>
    </section>
  );
}

function CateTabs({
  cates,
  activeId,
  onSelect,
}: {
  cates: FeedCate[];
  activeId?: number;
  onSelect: (id: number) => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="lg-material rounded-2xl p-1.5">
      <div
        role="group"
        aria-label={t("media_feed_page.board_cates_label")}
        className="flex gap-1.5 overflow-x-auto [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {cates.map((cate) => {
          const active = cate.id === activeId;
          const icon = cateIcon(cate);
          return (
            <button
              key={cate.id}
              type="button"
              aria-pressed={active}
              onClick={() => onSelect(cate.id)}
              className={clsx(
                "inline-flex shrink-0 items-center gap-1.5 rounded-xl border px-2.5 py-2 text-xs font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 sm:text-[13px]",
                active
                  ? "lg-selected border-primary/45 font-semibold text-primary"
                  : "lg-hoverable border-transparent text-muted hover:text-foreground",
              )}
            >
              {icon ? (
                <RemoteThumb
                  src={icon}
                  alt=""
                  className="h-5 w-5 rounded-md"
                  fallbackClassName={clsx(
                    "lg-inset h-5 w-5 rounded-md",
                    active && "text-primary",
                  )}
                />
              ) : (
                <span
                  className={clsx(
                    "lg-inset flex h-5 w-5 shrink-0 items-center justify-center rounded-md text-[10px] font-bold",
                    active && "text-primary",
                  )}
                >
                  {cate.name.charAt(0)}
                </span>
              )}
              <span>{cate.name}</span>
              {cate.kind === 100 ? (
                <span className="lg-tag rounded px-1 py-0.5 text-[9px] font-semibold leading-none text-primary">
                  {t("media_feed_page.board_official_badge")}
                </span>
              ) : null}
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function LiveBanner({ live }: { live: { liveId: string; name: string } | null }) {
  const { t } = useTranslation();
  if (!live?.liveId) return null;
  return (
    <button
      type="button"
      onClick={() =>
        openInAppBrowser(
          `https://act.skland.com/community/live?liveId=${encodeURIComponent(live.liveId)}`,
        )
      }
      className="lg-material lg-glass-interactive flex w-full items-center gap-3 rounded-2xl border border-primary/30 px-3.5 py-3 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
    >
      <span className="flex shrink-0 items-center gap-1.5 rounded-full bg-primary px-2 py-1 text-[10px] font-bold text-primary-foreground">
        <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-primary-foreground" />
        {t("media_feed_page.live_now")}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-semibold text-foreground">
          {live.name || t("media_feed_page.live_title")}
        </span>
        <span className="mt-0.5 block truncate text-[11px] text-muted">
          {t("media_feed_page.board_live_desc")}
        </span>
      </span>
      <span className="shrink-0 text-xs font-medium text-primary">
        {t("media_feed_page.live_open")} →
      </span>
    </button>
  );
}

function BulletinList({
  items,
  badge,
  onOpenLink,
}: {
  items: FeedBulletin[];
  badge: string;
  onOpenLink: CommonProps["onOpenLink"];
}) {
  const { t } = useTranslation();
  const rows = items
    .filter((item) => Boolean(item.content?.title))
    .slice()
    .sort((a, b) => a.rank - b.rank);
  if (!rows.length) return null;
  return (
    <section
      aria-label={t("media_feed_page.board_bulletins_label")}
      className="lg-material overflow-hidden rounded-2xl border border-separator/50"
    >
      {rows.map((item, index) => {
        const date = formatBulletinDate(item.createdAtTs || item.updatedAtTs);
        return (
          <button
            key={item.id}
            type="button"
            onClick={() => onOpenLink(item.link)}
            className={clsx(
              "lg-hoverable-soft flex w-full items-center gap-2.5 px-3 py-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary/50",
              index > 0 && "border-t border-separator/40",
            )}
          >
            <span className="lg-tag shrink-0 rounded-md border border-primary/25 px-1.5 py-0.5 text-[10px] font-semibold text-primary">
              {badge}
            </span>
            <span className="min-w-0 flex-1 truncate text-xs font-medium text-foreground sm:text-[13px]">
              {item.content.title}
            </span>
            {date ? (
              <span className="shrink-0 text-[10px] tabular-nums text-muted">{date}</span>
            ) : null}
          </button>
        );
      })}
    </section>
  );
}

function BulletinCoverStrip({
  items,
  onOpenLink,
}: {
  items: FeedBulletin[];
  onOpenLink: CommonProps["onOpenLink"];
}) {
  const { t } = useTranslation();
  const cards = items.filter((item) => !item.content?.title && Boolean(bulletinCover(item)));
  if (!cards.length) return null;
  return (
    <div className="flex gap-2 overflow-x-auto pb-1 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
      {cards
        .slice()
        .sort((a, b) => a.rank - b.rank)
        .map((item) => {
          const cover = bulletinCover(item);
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onOpenLink(item.link)}
              aria-label={item.content?.title || t("media_feed_page.board_bulletin_alt")}
              style={{ backgroundColor: item.content?.backgroundColor || undefined }}
              className="relative h-24 w-64 shrink-0 overflow-hidden rounded-xl border border-separator/40 bg-foreground/[0.04] text-left shadow-sm transition-transform hover:-translate-y-0.5 sm:h-28 sm:w-72"
            >
              <RemoteThumb
                src={cover}
                alt={item.content?.title || t("media_feed_page.board_bulletin_alt")}
                className="h-full w-full"
                fallbackClassName="h-full w-full"
              />
              {item.content?.title ? (
                <span className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/75 to-transparent px-2.5 pb-2 pt-7 text-xs font-semibold text-white">
                  {item.content.title}
                </span>
              ) : null}
            </button>
          );
        })}
    </div>
  );
}

function HotTopics({
  tags,
  onOpenTag,
}: {
  tags: FeedTagInfo[];
  onOpenTag: (tagId: number) => void;
}) {
  const { t } = useTranslation();
  if (!tags.length) return null;
  return (
    <section className="lg-material rounded-2xl border border-separator/50 p-3">
      <h3 className="mb-2 text-xs font-semibold text-foreground">
        {t("media_feed_page.hot_tags")}
      </h3>
      <div className="flex flex-wrap gap-1.5">
        {tags.slice(0, 18).map((info) => (
          <button
            key={info.tag.id}
            type="button"
            title={info.tag.description || undefined}
            onClick={() => info.tag.id && onOpenTag(info.tag.id)}
            className="lg-tag lg-hoverable max-w-full truncate rounded-full border border-primary/20 px-2.5 py-1 text-xs text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
          >
            <span className="mr-0.5 text-primary">#</span>
            {info.tag.name}
          </button>
        ))}
      </div>
    </section>
  );
}

function OfficialFilterBar({
  cate,
  value,
  onChange,
}: {
  cate: FeedCate;
  value: number;
  onChange: (id: number) => void;
}) {
  const { t } = useTranslation();
  return (
    <section
      aria-label={t("media_feed_page.board_filter_label")}
      className="lg-material flex flex-col gap-2 rounded-2xl border border-separator/50 p-2.5 sm:flex-row sm:items-center"
    >
      <span className="shrink-0 px-1 text-xs font-semibold text-foreground">
        {t("media_feed_page.board_filter_label")}
      </span>
      <div role="group" aria-label={t("media_feed_page.board_filter_label")} className="flex flex-wrap gap-1.5">
        <button
          type="button"
          aria-pressed={value === 0}
          onClick={() => onChange(0)}
          className={clsx(
            "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1.5 text-xs font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50",
            value === 0
              ? "lg-selected border-primary/45 text-primary"
              : "lg-hoverable border-transparent text-muted hover:text-foreground",
          )}
        >
          {t("media_feed_page.board_filter_all")}
        </button>
        {cate.contentCategories.map((category) => {
          const active = value === category.id;
          const icon = category.icon?.url || category.icon?.darkModeUrl || "";
          return (
            <button
              key={category.id}
              type="button"
              aria-pressed={active}
              onClick={() => onChange(active ? 0 : category.id)}
              className={clsx(
                "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1.5 text-xs font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50",
                active
                  ? "lg-selected border-primary/45 text-primary"
                  : "lg-hoverable border-transparent text-muted hover:text-foreground",
              )}
            >
              {icon ? (
                <RemoteThumb
                  src={icon}
                  alt=""
                  className="h-5 w-5 rounded-full"
                  fallbackClassName="lg-inset h-5 w-5 rounded-full"
                />
              ) : null}
              {category.name}
            </button>
          );
        })}
      </div>
    </section>
  );
}

function TagHero({
  userId,
  info,
  onOpenLink,
  onFollowingChange,
}: {
  userId: string;
  info: FeedTagInfo | null;
  onOpenLink: CommonProps["onOpenLink"];
  onFollowingChange?: (following: boolean) => void;
}) {
  const { t } = useTranslation();
  const [following, setFollowing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    setFollowing(Boolean(info?.relation?.follow));
    setError("");
  }, [info?.relation?.follow, info?.tag.id]);

  if (!info) return null;
  const stats = info.tagRts ?? EMPTY_TAG_RTS;
  const cover = info.tag.cover || "";
  return (
    <section className="lg-material relative overflow-hidden rounded-2xl border border-separator/50 p-4">
      {cover ? (
        <div className="pointer-events-none absolute inset-y-0 right-0 w-44 opacity-25 [mask-image:linear-gradient(to_left,black_25%,transparent)] [-webkit-mask-image:linear-gradient(to_left,black_25%,transparent)]">
          <RemoteThumb
            src={cover}
            alt=""
            className="h-full w-full"
            fallbackClassName="h-full w-full"
          />
        </div>
      ) : null}
      <div className="relative flex flex-col gap-3 sm:flex-row sm:items-start">
        {cover ? (
          <RemoteThumb
            src={cover}
            alt={info.tag.name}
            className="h-16 w-16 shrink-0 rounded-xl"
            fallbackClassName="h-16 w-16 shrink-0 rounded-xl"
          />
        ) : (
          <span className="flex h-16 w-16 shrink-0 items-center justify-center rounded-xl bg-primary/15 text-xl font-bold text-primary">
            #
          </span>
        )}
        <div className="min-w-0 flex-1">
          <h3 className="truncate text-base font-bold text-foreground">
            #{info.tag.name}
          </h3>
          {info.tag.description ? (
            <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-muted">
              {info.tag.description}
            </p>
          ) : null}
          <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-muted">
            <span>{t("media_feed_page.tag_posts", { count: stats.publishNum })}</span>
            <span>{t("media_feed_page.volume_views", { count: stats.viewNum })}</span>
          </div>
          {error ? (
            <p role="alert" className="mt-2 text-xs text-danger">
              {error}
            </p>
          ) : null}
        </div>
        <GlassButton
          size="sm"
          variant={following ? "ghost" : "primary"}
          isLoading={busy}
          onPress={() => {
            if (!info.tag.id || busy) return;
            const next = !following;
            setBusy(true);
            setError("");
            setFollowing(next);
            onFollowingChange?.(next);
            void setSklandTagFollow(userId, info.tag.id, next).then((result) => {
              if (!result.ok) {
                setFollowing(!next);
                onFollowingChange?.(!next);
                setError(result.message);
              }
              setBusy(false);
            });
          }}
        >
          {following ? t("media_feed_page.following") : t("media_feed_page.follow")}
        </GlassButton>
      </div>
      {info.bulletins?.link ? (
        <button
          type="button"
          onClick={() => onOpenLink(info.bulletins?.link ?? "")}
          className="relative mt-3 w-full rounded-xl border border-primary/20 bg-primary/[0.07] px-3 py-2 text-left text-xs font-medium text-foreground transition-colors hover:bg-primary/[0.12] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
        >
          {info.bulletins.content?.title}
        </button>
      ) : null}
    </section>
  );
}

/** 版区 / 话题视图：游戏侧栏、分区导航、版区头部、官方分类筛选、公告与热门话题、卡片流。 */
export function FeedDiscoveryView({
  userId,
  boards,
  onBack,
  onOpenEntry,
  onOpenAuthor,
  onOpenLink,
  pushView,
  startTagId,
  initialSort,
  initialGameId,
  boardsLoading = false,
  boardsFailed = false,
  onReloadBoards,
}: FeedDiscoveryProps) {
  const { t } = useTranslation();
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const cacheKey = startTagId
    ? `feed:discovery:tag:${userId}:${startTagId}`
    : `feed:discovery:boards:${userId}`;
  const restoredRef = useRef<DiscoverySnapshot | null | undefined>(undefined);
  if (restoredRef.current === undefined) {
    restoredRef.current =
      readFeedViewCache<DiscoverySnapshot>(cacheKey) ?? null;
  }
  const restored = restoredRef.current;
  const [gameId, setGameId] = useState<number>(
    () => restored?.gameId ?? initialGameId ?? boards[0]?.game.gameId ?? 1,
  );
  const [cateId, setCateId] = useState<number | null>(
    () => restored?.cateId ?? null,
  );
  const [sort, setSort] = useState<BoardSort>(() => {
    if (restored) return restored.sort;
    if (startTagId) return initialSort ?? 1;
    const firstGame = boards.find((b) => b.game.gameId === initialGameId) ?? boards[0];
    const firstCate = firstGame?.cates[0];
    return firstCate ? cateDefaultSort(firstCate) : initialSort ?? 4;
  });
  const [tagSort, setTagSort] = useState<BoardSort>(
    () => restored?.tagSort ?? initialSort ?? 1,
  );
  const [contentCategoryId, setContentCategoryId] = useState(
    () => restored?.contentCategoryId ?? 0,
  );

  const board = boards.find((item) => item.game.gameId === gameId) ?? boards[0];
  const cate = board?.cates.find((item) => item.id === cateId) ?? board?.cates[0];
  const state = useDiscovery(userId, startTagId ? "tag" : "category", restored ?? undefined);
  const [attitudeOptions, setAttitudeOptions] = useState<FeedAttitudeOption[]>(
    () => restored?.attitudeOptions ?? [],
  );
  const scrollTopRef = useRef(restored?.scrollTop ?? 0);
  const pendingScrollRef = useRef(restored?.scrollTop ?? 0);
  const skipRequestRef = useRef<string | null>(restored?.requestKey ?? null);

  const requestKey = startTagId
    ? `tag:${startTagId}:${tagSort}`
    : board && cate
      ? `cat:${board.game.gameId}:${cate.id}:${cate.kind === 30 ? 4 : cate.kind === 100 ? 2 : sort}:${cate.kind === 100 ? contentCategoryId : 0}`
      : "";

  useEffect(() => {
    let active = true;
    void fetchSklandAttitudeConfig(userId).then((options) => {
      if (active) setAttitudeOptions(options);
    });
    return () => {
      active = false;
    };
  }, [userId]);

  useLayoutEffect(() => {
    const target = pendingScrollRef.current;
    if (target <= 0) return;
    const scroller = scrollRef.current;
    if (!scroller) return;
    pendingScrollRef.current = 0;
    restoreFeedScrollTop(scroller, target);
  }, [Boolean(board), startTagId]);

  // 内容变化时写回有界快照：返回同一视图时同步恢复首屏/已翻页/滚动位置。
  useEffect(() => {
    if (!state.loadedKey || state.loading || state.failed) return;
    if (state.loadedKey !== requestKey) return;
    const snapshot: DiscoverySnapshot = {
      requestKey,
      entries: state.entries,
      hasMore: state.hasMore,
      pageToken: state.token.current,
      listId: state.listId.current,
      bulletins: state.bulletins,
      live: state.live,
      hotTags: state.hotTags,
      tagInfo: state.tagInfo,
      gameId: board?.game.gameId ?? gameId,
      cateId: cate?.id ?? cateId,
      sort,
      tagSort,
      contentCategoryId,
      attitudeOptions,
      scrollTop: scrollTopRef.current,
    };
    writeFeedViewCache(
      cacheKey,
      snapshot,
      snapshot.entries.length + snapshot.bulletins.length + snapshot.hotTags.length,
    );
  }, [
    state.loadedKey,
    state.loading,
    state.failed,
    state.entries,
    state.hasMore,
    state.bulletins,
    state.live,
    state.hotTags,
    state.tagInfo,
    state.token,
    state.listId,
    requestKey,
    cacheKey,
    board?.game.gameId,
    cate?.id,
    gameId,
    cateId,
    sort,
    tagSort,
    contentCategoryId,
    attitudeOptions,
  ]);

  const gameNames = useMemo(
    () => new Map(boards.map((item) => [item.game.gameId, item.game.name])),
    [boards],
  );
  const gameLabel = useCallback(
    (id: number) => {
      const name = gameNames.get(id);
      if (name) return name;
      const key = gameLabelKey[id];
      return key ? t(key) : String(id);
    },
    [gameNames, t],
  );

  // boards 异步返回后校准当前游戏 / 分区 / 排序。
  useEffect(() => {
    if (!boards.length) return;
    const nextBoard = boards.find((item) => item.game.gameId === gameId) ?? boards[0];
    if (nextBoard.game.gameId !== gameId) setGameId(nextBoard.game.gameId);
    const nextCate =
      nextBoard.cates.find((item) => item.id === cateId) ?? nextBoard.cates[0];
    if (!nextCate) return;
    if (nextCate.id !== cateId) {
      setCateId(nextCate.id);
      setSort(cateDefaultSort(nextCate));
      setContentCategoryId(0);
    }
  }, [boards, cateId, gameId]);

  useEffect(() => {
    if (startTagId || !board || !cate) return;
    if (skipRequestRef.current === requestKey) {
      state.reloadExtras(board.game.gameId, cate.id, cate.kind);
      return;
    }
    skipRequestRef.current = null;
    void state.load({
      gameId: board.game.gameId,
      cateId: cate.id,
      cateKind: cate.kind,
      sortType: cate.kind === 30 ? 4 : cate.kind === 100 ? 2 : sort,
      contentCategoryId:
        cate.kind === 100 && contentCategoryId > 0 ? contentCategoryId : undefined,
      requestKey,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    board?.game.gameId,
    cate?.id,
    cate?.kind,
    cate?.defaultSortType,
    sort,
    contentCategoryId,
    startTagId,
  ]);

  useEffect(() => {
    if (!startTagId) return;
    if (skipRequestRef.current === requestKey) {
      // 快照里已带话题信息就直接用（含关注态），缺失时才补拉
      if (!state.tagInfo) state.reloadTagInfo(String(startTagId));
      return;
    }
    skipRequestRef.current = null;
    void state.load({ tagId: String(startTagId), sortType: tagSort, requestKey });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [startTagId, tagSort]);

  const selectGame = (nextGameId: number) => {
    if (nextGameId === board?.game.gameId) return;
    const nextBoard = boards.find((item) => item.game.gameId === nextGameId);
    const nextCate = nextBoard?.cates[0];
    setGameId(nextGameId);
    setCateId(nextCate?.id ?? null);
    setSort(cateDefaultSort(nextCate));
    setContentCategoryId(0);
    scrollTopRef.current = 0;
    scrollRef.current?.scrollTo({ top: 0 });
  };

  const selectCate = (nextCateId: number) => {
    if (nextCateId === cate?.id) return;
    const nextCate = board?.cates.find((item) => item.id === nextCateId);
    setCateId(nextCateId);
    setSort(cateDefaultSort(nextCate));
    setContentCategoryId(0);
  };

  const refresh = () => {
    if (startTagId) {
      void state.load({ tagId: String(startTagId), sortType: tagSort, requestKey });
      return;
    }
    if (!board || !cate) {
      onReloadBoards?.();
      return;
    }
    void state.load({
      gameId: board.game.gameId,
      cateId: cate.id,
      cateKind: cate.kind,
      sortType: cate.kind === 100 ? 2 : cate.kind === 30 ? 4 : sort,
      contentCategoryId:
        cate.kind === 100 && contentCategoryId > 0 ? contentCategoryId : undefined,
      requestKey,
    });
  };

  const loadMore = () => {
    if (state.more || state.loading || !state.hasMore) return;
    if (startTagId) {
      void state.load({
        tagId: String(startTagId),
        sortType: tagSort,
        pageToken: state.token.current,
        append: true,
      });
      return;
    }
    if (!board || !cate) return;
    void state.load({
      gameId: board.game.gameId,
      cateId: cate.id,
      cateKind: cate.kind,
      sortType: cate.kind === 100 ? 2 : cate.kind === 30 ? 4 : sort,
      contentCategoryId:
        cate.kind === 100 && contentCategoryId > 0 ? contentCategoryId : undefined,
      pageToken: state.token.current,
      append: true,
    });
  };

  const loadMoreRef = useRef(loadMore);
  loadMoreRef.current = loadMore;

  // 版区 / 话题列表与首页推荐流一致：滚到接近底部自动补页，不提供手动按钮。
  useEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    let frame = 0;
    const check = () => {
      frame = 0;
      const remaining =
        scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop;
      if (remaining <= 800) loadMoreRef.current();
    };
    const schedule = () => {
      if (frame) return;
      frame = window.requestAnimationFrame(check);
    };
    schedule();
    scroller.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    const content = scroller.firstElementChild;
    const observer =
      typeof ResizeObserver !== "undefined" && content
        ? new ResizeObserver(schedule)
        : null;
    if (observer && content) observer.observe(content);
    return () => {
      if (frame) cancelAnimationFrame(frame);
      scroller.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      observer?.disconnect();
    };
  }, [Boolean(board), startTagId]);

  const openTag = (tagId: number) => {
    pushView({ kind: "tag", tagId, origin: null });
  };

  const headerTitle = startTagId
    ? state.tagInfo?.tag.name
      ? `#${state.tagInfo.tag.name}`
      : t("media_feed_page.tags_title")
    : t("media_feed_page.boards_title");
  const headerSubtitle = startTagId
    ? t("media_feed_page.tags_title")
    : board
      ? `${board.game.name}${cate ? ` · ${cate.name}` : ""}`
      : undefined;

  const header = (
    <FeedViewHeader
      title={headerTitle}
      subtitle={headerSubtitle}
      onBack={onBack}
      actions={
        <GlassButton
          size="sm"
          variant="ghost"
          isIconOnly
          aria-label={t("media_feed_page.refresh")}
          title={t("media_feed_page.refresh")}
          onPress={refresh}
        >
          <RefreshIcon className={clsx("h-4 w-4", state.loading && "lg-spin")} />
        </GlassButton>
      }
    />
  );

  const feedBody = (
    <>
      {state.error ? (
        <p
          role="alert"
          className="rounded-xl border border-danger/30 bg-danger/10 px-3 py-2 text-xs text-danger"
        >
          {state.error}
        </p>
      ) : null}
      {state.loading && state.entries.length === 0 ? (
        <LoadingBlock label={t("media_feed_page.loading")} minHeight={240} />
      ) : state.failed && state.entries.length === 0 ? (
        <EmptyState
          title={t("media_feed_page.load_failed")}
          description={t("media_feed_page.load_failed_desc")}
          action={
            <GlassButton size="sm" onPress={refresh}>
              {t("media_feed_page.retry")}
            </GlassButton>
          }
        />
      ) : state.entries.length === 0 ? (
        <EmptyState
          title={t(
            startTagId
              ? "media_feed_page.tag_empty_title"
              : "media_feed_page.board_empty_title",
          )}
          description={t(
            startTagId
              ? "media_feed_page.tag_empty_desc"
              : "media_feed_page.board_empty_desc",
          )}
        />
      ) : (
        <>
          <CardStream
            entries={state.entries}
            state={state}
            attitudeOptions={attitudeOptions}
            onOpenEntry={onOpenEntry}
            onOpenAuthor={onOpenAuthor}
            gameLabel={gameLabel}
          />
          <div className="mt-4 flex justify-center pb-2">
            {state.more ? (
              <div
                className="lg-control inline-flex items-center gap-2 rounded-full border border-separator/60 px-4 py-2"
                role="status"
                aria-live="polite"
              >
                <RefreshIcon className="lg-spin h-4 w-4 text-primary" />
                <span className="text-sm font-medium text-foreground">
                  {t("media_feed_page.loading_more")}
                </span>
              </div>
            ) : !state.hasMore ? (
              <span className="text-xs text-muted">{t("media_feed_page.no_more")}</span>
            ) : null}
          </div>
        </>
      )}
    </>
  );

  if (startTagId) {
    return (
      <div className="flex h-full min-h-0 w-full flex-col overflow-hidden">
        {header}
        <div
          ref={scrollRef}
          className="min-h-0 flex-1 overflow-y-auto scroll-touch"
          onScroll={(event) => {
            scrollTopRef.current = event.currentTarget.scrollTop;
          }}
        >
          <div className="mx-auto flex w-full max-w-6xl flex-col gap-3 p-3 sm:p-4 wide:p-6">
            <TagHero
              userId={userId}
              info={state.tagInfo}
              onOpenLink={onOpenLink}
              onFollowingChange={state.patchTagInfoFollow}
            />
            <section className="lg-material flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-separator/50 p-2.5">
              <span className="px-1 text-xs font-semibold text-foreground">
                {t("media_feed_page.tag_sort_label")}
              </span>
              <FeedSegmented
                ariaLabel={t("media_feed_page.tag_sort_label")}
                variant="subtle"
                value={tagSort}
                onChange={(value) => setTagSort(value)}
                options={[
                  { value: 1 as const, label: t("media_feed_page.sort_hot") },
                  {
                    value: 2 as const,
                    label: t("media_feed_page.sort_latest_publish"),
                  },
                ]}
              />
            </section>
            {feedBody}
          </div>
        </div>
      </div>
    );
  }

  if (!board) {
    return (
      <div className="flex h-full min-h-0 w-full flex-col overflow-hidden">
        {header}
        <div className="min-h-0 flex-1 overflow-y-auto scroll-touch p-4">
          {boardsLoading ? (
            <LoadingBlock label={t("media_feed_page.loading")} minHeight={240} />
          ) : boardsFailed ? (
            <EmptyState
              title={t("media_feed_page.load_failed")}
              description={t("media_feed_page.load_failed_desc")}
              action={
                onReloadBoards ? (
                  <GlassButton size="sm" onPress={onReloadBoards}>
                    {t("media_feed_page.retry")}
                  </GlassButton>
                ) : undefined
              }
            />
          ) : (
            <EmptyState
              title={t("media_feed_page.board_empty_title")}
              description={t("media_feed_page.board_empty_desc")}
            />
          )}
        </div>
      </div>
    );
  }

  const isRecommend = cate?.kind === 30;
  const isOfficial = cate?.kind === 100;
  const isNormal = Boolean(cate) && !isRecommend && !isOfficial;
  const bulletinBadge = isRecommend
    ? t("media_feed_page.board_recommend_badge")
    : t("media_feed_page.board_pinned_badge");

  return (
    <div className="flex h-full min-h-0 w-full flex-col overflow-hidden">
      {header}
      <div className="mx-auto flex min-h-0 w-full max-w-[1440px] flex-1 gap-3 p-3 sm:p-4 wide:p-6 md:flex-row md:gap-4 narrow:flex-col">
        <aside className="hidden w-44 shrink-0 md:block narrow:hidden">
          <section className="lg-material space-y-1 rounded-2xl p-2">
            <p className="px-2 pb-1.5 text-[10px] font-semibold uppercase tracking-wide text-muted">
              {t("media_feed_page.board_games_label")}
            </p>
            {boards.map((item) => (
              <GameRailButton
                key={item.game.gameId}
                board={item}
                active={item.game.gameId === board.game.gameId}
                onSelect={() => selectGame(item.game.gameId)}
              />
            ))}
          </section>
        </aside>

        <div
          ref={scrollRef}
          className="min-h-0 min-w-0 flex-1 overflow-y-auto scroll-touch"
          onScroll={(event) => {
            scrollTopRef.current = event.currentTarget.scrollTop;
          }}
        >
          <main className="flex min-w-0 flex-col gap-3">
            <MobileGameTabs
              boards={boards}
              activeGameId={board.game.gameId}
              onSelect={selectGame}
            />
            <GameHero board={board} cate={cate} />
            <CateTabs
              cates={board.cates}
              activeId={cate?.id}
              onSelect={selectCate}
            />

            {cate ? (
              <>
                {cate.description && !isRecommend ? (
                  <p className="px-1 text-xs leading-relaxed text-muted">
                    {cate.description}
                  </p>
                ) : null}

                {isRecommend ? (
                  <>
                    <LiveBanner live={state.live} />
                    <BulletinList
                      items={state.bulletins}
                      badge={bulletinBadge}
                      onOpenLink={onOpenLink}
                    />
                    <BulletinCoverStrip
                      items={state.bulletins}
                      onOpenLink={onOpenLink}
                    />
                    <HotTopics tags={state.hotTags} onOpenTag={openTag} />
                  </>
                ) : (
                  <>
                    {isOfficial ? (
                      <OfficialFilterBar
                        cate={cate}
                        value={contentCategoryId}
                        onChange={setContentCategoryId}
                      />
                    ) : null}
                    {isNormal ? (
                      <section className="lg-material flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-separator/50 p-2.5">
                        <span className="px-1 text-xs font-semibold text-foreground">
                          {t("media_feed_page.board_sort_label")}
                        </span>
                        <FeedSegmented
                          ariaLabel={t("media_feed_page.board_sort_label")}
                          variant="subtle"
                          value={sort}
                          onChange={(value) => setSort(value)}
                          options={[
                            {
                              value: 1 as const,
                              label: t("media_feed_page.sort_default"),
                            },
                            {
                              value: 2 as const,
                              label: t("media_feed_page.sort_latest_publish"),
                            },
                            {
                              value: 4 as const,
                              label: t("media_feed_page.sort_latest_reply"),
                            },
                          ]}
                        />
                      </section>
                    ) : null}
                    <BulletinList
                      items={state.bulletins}
                      badge={bulletinBadge}
                      onOpenLink={onOpenLink}
                    />
                    <BulletinCoverStrip
                      items={state.bulletins}
                      onOpenLink={onOpenLink}
                    />
                  </>
                )}
              </>
            ) : null}

            {feedBody}
          </main>
        </div>
      </div>
    </div>
  );
}
