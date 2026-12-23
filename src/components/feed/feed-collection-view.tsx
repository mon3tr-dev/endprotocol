import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";

import { EmptyState } from "@/components/ui/empty-state";
import { LoadingBlock } from "@/components/ui/loading-block";
import { SearchIcon, BookmarkIcon } from "@/components/icons";
import { FeedCard } from "@/components/feed/feed-card";
import { FeedSegmented } from "@/components/feed/feed-segmented";
import { FeedViewHeader } from "@/components/feed/feed-view-header";
import { useMasonryColumns } from "@/hooks/useMasonryColumns";
import { useMediaQuery } from "@/hooks/useMediaQuery";
import {
  COLLECTION_PAGE_SIZE,
  fetchSklandCollectedItems,
  setSklandFeedCollect,
  setSklandFeedLike,
} from "@/utils/feedService";
import { coverAspect } from "@/utils/feedMedia";
import {
  FEED_GAME_LABEL_KEY,
  documentParagraphs,
  toCount,
  toMillis,
  type FeedEntry,
} from "@/types/feed";
import {
  readFeedViewCache,
  restoreFeedScrollTop,
  writeFeedViewCache,
} from "@/utils/feedViewCache";

/** 触底提前量（整窗视图内部滚动，与作者主页一致）。 */
const LOAD_MORE_MARGIN = "600px";

interface CollectionSnapshot {
  entries: FeedEntry[];
  hasMore: boolean;
  pageToken: string;
  gameFilter: number;
  sort: CollectionSort;
  keyword: string;
  queryInput: string;
  scrollTop: number;
}

/**
 * 排序方式。
 *
 * 只有两种，且**完全在本地完成**：服务端 `action/list` 在抓包里只出现过
 * `action` / `subjectId` / `pageToken` / `pageSize` 四个参数（seq 235 / 296），
 * 从没带过 `sortType`。擅自加一个没验证过的参数会拿到 `code=10001`，
 * 那会把整个账号的 API 熔断 120 秒 —— 比「本地排一下」昂贵得多。
 */
type CollectionSort = "newest" | "hottest";

/** 收藏游戏的筛选选项。`0` = 全部（本地哨兵值，不下发到接口）。 */
const COLLECTION_GAMES = [0, 1, 2, 3, 4, 100] as const;

export interface FeedCollectionViewProps {
  /** 取凭据用的森空岛账户 userId（同时就是 `subjectId`） */
  userId: string;
  onBack: () => void;
  /** 打开某条收藏内容（第二参数是打开动画起点） */
  onOpenEntry: (entry: FeedEntry, origin?: DOMRect | null) => void;
  /** 点作者 → 打开作者主页（第二参数是头像元素，用作动画起点） */
  onOpenAuthor?: (authorId: string, avatar?: HTMLElement) => void;
}

/**
 * 我的收藏（`GET /api/v2/action/list?action=21`）。
 *
 * # 结构与推荐流完全同构
 *
 * 抓包（`F:\catch2` seq 235 / 296 / 301）显示收藏列表返回的条目与
 * `/api/v2/rec/index` 一模一样，所以卡片、点赞、打开详情、翻页全部复用，
 * 不另写一套「收藏专用卡片」（那只会让两处样式慢慢漂移）。
 *
 * # 为什么取消收藏后要把那一条从列表里移除
 *
 * 这是「我的收藏」的语义本身：用户在这里取消收藏，就是「我不想让它待在这个
 * 列表里」。留在原地并显示成未收藏状态会让人困惑 —— 那一行到底还算不算收藏？
 * 移除时给一行明确的提示（可撤销的错觉比直接消失更糟，所以不做撤销）。
 *
 * # 点赞为什么可以原地更新
 *
 * 点赞不改变「是否属于收藏」的归属，所以只改本地状态即可，不需要重排。
 */
export function FeedCollectionView({
  userId,
  onBack,
  onOpenEntry,
  onOpenAuthor,
}: FeedCollectionViewProps) {
  const { t } = useTranslation();

  const cacheKey = `feed:collection:${userId}`;
  const restoredRef = useRef<CollectionSnapshot | null | undefined>(undefined);
  if (restoredRef.current === undefined) {
    restoredRef.current =
      readFeedViewCache<CollectionSnapshot>(cacheKey) ?? null;
  }
  const restored = restoredRef.current;

  const [items, setItems] = useState<FeedEntry[]>(() => restored?.entries ?? []);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [failed, setFailed] = useState(false);
  const [hasMore, setHasMore] = useState(() => restored?.hasMore ?? false);
  /** 是否已经拿到过一份有效列表（用于避免首屏请求前写入空快照） */
  const [loaded, setLoaded] = useState(() => Boolean(restored));
  /** 正在提交互动的那一条（禁用其按钮，防连点） */
  const [busyItemId, setBusyItemId] = useState<string | null>(null);
  /** 刚被移出列表的条目，用于在底部给一行说明（几秒后自动消失） */
  const [justRemoved, setJustRemoved] = useState(false);

  /* ---------- 筛选 / 排序 / 搜索（全部在本地做） ---------- */
  /** 游戏筛选：`0` = 全部 */
  const [gameFilter, setGameFilter] = useState<number>(
    () => restored?.gameFilter ?? 0,
  );
  /** 排序：最新 / 最热 */
  const [sort, setSort] = useState<CollectionSort>(
    () => restored?.sort ?? "newest",
  );
  /** 关键词（已提交的那份；输入框是 `queryInput`） */
  const [keyword, setKeyword] = useState(() => restored?.keyword ?? "");
  const [queryInput, setQueryInput] = useState(() => restored?.queryInput ?? "");

  const pageTokenRef = useRef(restored?.pageToken ?? "");
  const fetchInFlightRef = useRef(false);
  /** 会话栅栏：刷新时丢弃上一次的迟到响应 */
  const sessionRef = useRef(0);
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const loadMoreRef = useRef<() => Promise<void>>(async () => {});
  const removedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const scrollTopRef = useRef(restored?.scrollTop ?? 0);
  const pendingScrollRef = useRef(restored?.scrollTop ?? 0);
  const restoredUserRef = useRef(restored ? userId : null);

  const loadFirstPage = useCallback(async () => {
    if (!userId) return;
    sessionRef.current += 1;
    const seq = sessionRef.current;
    pageTokenRef.current = "";
    fetchInFlightRef.current = false;

    setLoading(true);
    setFailed(false);
    setHasMore(false);

    const page = await fetchSklandCollectedItems(
      userId,
      "",
      COLLECTION_PAGE_SIZE,
    );
    if (seq !== sessionRef.current) return;

    if (!page) {
      setItems([]);
      setFailed(true);
      setLoading(false);
      return;
    }
    setItems(page.list);
    setHasMore(page.hasMore);
    pageTokenRef.current = page.pageToken;
    setLoaded(true);
    setLoading(false);
  }, [userId]);

  useEffect(() => {
    if (restoredUserRef.current === userId) return;
    restoredUserRef.current = null;
    void loadFirstPage();
  }, [loadFirstPage, userId]);

  useLayoutEffect(() => {
    const target = pendingScrollRef.current;
    if (target <= 0) return;
    const scroller = scrollRef.current;
    if (!scroller) return;
    pendingScrollRef.current = 0;
    restoreFeedScrollTop(scroller, target);
  }, []);

  // 列表/筛选/排序变化时写回快照，从详情返回时同步恢复。
  useEffect(() => {
    if (!loaded || loading || failed) return;
    const snapshot: CollectionSnapshot = {
      entries: items,
      hasMore,
      pageToken: pageTokenRef.current,
      gameFilter,
      sort,
      keyword,
      queryInput,
      scrollTop: scrollTopRef.current,
    };
    writeFeedViewCache(cacheKey, snapshot, items.length);
  }, [
    cacheKey,
    loaded,
    loading,
    failed,
    items,
    hasMore,
    gameFilter,
    sort,
    keyword,
    queryInput,
  ]);

  const loadMore = useCallback(async () => {
    if (!userId || fetchInFlightRef.current || !hasMore) return;
    fetchInFlightRef.current = true;
    const seq = sessionRef.current;
    setLoadingMore(true);

    const page = await fetchSklandCollectedItems(
      userId,
      pageTokenRef.current,
      COLLECTION_PAGE_SIZE,
    );
    if (seq !== sessionRef.current) {
      fetchInFlightRef.current = false;
      setLoadingMore(false);
      return;
    }
    if (page) {
      setItems((prev) => {
        const known = new Set(prev.map((entry) => entry.item.id));
        return [
          ...prev,
          ...page.list.filter((entry) => !known.has(entry.item.id)),
        ];
      });
      setHasMore(page.hasMore);
      // 空页但 hasMore 为真：服务端偶发行为，当成到底，避免无限补页
      if (page.list.length === 0) setHasMore(false);
      pageTokenRef.current = page.pageToken;
    } else {
      setHasMore(false);
    }
    setLoadingMore(false);
    fetchInFlightRef.current = false;
  }, [hasMore, userId]);
  loadMoreRef.current = loadMore;

  /** 触底自动翻页。`items.length > 0` 是依赖：首屏为空时哨兵还没渲染。 */
  useEffect(() => {
    const sentinel = sentinelRef.current;
    if (!sentinel) return;
    const observer = new IntersectionObserver(
      (records) => {
        if (records.some((record) => record.isIntersecting)) {
          void loadMoreRef.current();
        }
      },
      { rootMargin: `${LOAD_MORE_MARGIN} 0px` },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [items.length > 0]);

  /** 展示「已取消收藏」提示，几秒后自动收起。 */
  const flagRemoved = useCallback(() => {
    setJustRemoved(true);
    if (removedTimerRef.current) clearTimeout(removedTimerRef.current);
    removedTimerRef.current = setTimeout(() => {
      removedTimerRef.current = null;
      setJustRemoved(false);
    }, 4000);
  }, []);

  useEffect(
    () => () => {
      if (removedTimerRef.current) clearTimeout(removedTimerRef.current);
    },
    [],
  );

  const patchEntry = useCallback(
    (itemId: string, updater: (entry: FeedEntry) => FeedEntry) => {
      setItems((prev) =>
        prev.map((entry) => (entry.item.id === itemId ? updater(entry) : entry)),
      );
    },
    [],
  );

  /** 收藏列表内点赞（乐观更新 + 失败回滚）。 */
  const handleToggleLike = useCallback(
    async (entry: FeedEntry) => {
      const itemId = entry.item.id;
      if (busyItemId) return;
      const next = !entry.itemRel.like;
      setBusyItemId(itemId);
      patchEntry(itemId, (current) => ({
        ...current,
        itemRel: { ...current.itemRel, like: next },
        itemRts: {
          ...current.itemRts,
          liked: String(
            Math.max(0, toCount(current.itemRts.liked) + (next ? 1 : -1)),
          ),
        },
      }));

      const ok = await setSklandFeedLike(userId, itemId, next);
      if (!ok) {
        patchEntry(itemId, (current) => ({
          ...current,
          itemRel: { ...current.itemRel, like: !next },
          itemRts: {
            ...current.itemRts,
            liked: String(
              Math.max(0, toCount(current.itemRts.liked) + (next ? -1 : 1)),
            ),
          },
        }));
      }
      setBusyItemId(null);
    },
    [busyItemId, patchEntry, userId],
  );

  /**
   * 收藏列表内取消收藏。
   *
   * 与其它视图不同：**成功后才移除**。乐观移除会在失败时把条目「变没了又
   * 变回来」，列表整体重排两次，比等一下更刺眼。失败只回滚按钮状态。
   */
  const handleToggleCollect = useCallback(
    async (entry: FeedEntry) => {
      const itemId = entry.item.id;
      if (busyItemId) return;
      const next = !entry.itemRel.collect;
      setBusyItemId(itemId);

      if (!next) {
        // 取消收藏：等服务端确认后整条移除
        const ok = await setSklandFeedCollect(userId, itemId, false);
        if (ok) {
          setItems((prev) => prev.filter((item) => item.item.id !== itemId));
          flagRemoved();
        }
        setBusyItemId(null);
        return;
      }

      // 重新收藏（理论上不会进这里：列表里都是已收藏的，但保留双向兼容）
      const ok = await setSklandFeedCollect(userId, itemId, true);
      if (!ok) {
        patchEntry(itemId, (current) => ({
          ...current,
          itemRel: { ...current.itemRel, collect: true },
        }));
      }
      setBusyItemId(null);
    },
    [busyItemId, flagRemoved, patchEntry, userId],
  );

  /* ---------- 瀑布流分列 ---------- */
  const isLg = useMediaQuery("(min-width: 1100px)");
  const isSm = useMediaQuery("(min-width: 640px)");
  const layoutColumns = isLg ? 4 : isSm ? 3 : 2;
  const gridClass =
    layoutColumns === 4
      ? "grid-cols-4"
      : layoutColumns === 3
        ? "grid-cols-3"
        : "grid-cols-2";

  /**
   * 筛选 + 排序 + 搜索后的条目。
   *
   * # 为什么全部在本地做
   *
   * `GET /api/v2/action/list` 在抓包里只出现过四个固定参数（见
   * [`COLLECTION_GAMES`] 上方的说明）—— 没有 `gameId` / `sortType` /
   * `keyword` 任何一样。凭空加参数会 `code=10001` 并触发整账号 API 熔断
   * 120 秒，代价远高于「在已加载的几十条里过滤一下」。
   *
   * # 关键词匹配范围
   *
   * 标题 + 正文段落 + 作者昵称 + 话题名。正文列表页通常为空（`document`
   * 只有详情接口才带），所以真实效果以标题和作者为主 —— 这也是收藏内容
   * 最容易被想起来的两样东西。
   */
  const visibleItems = useMemo(() => {
    const needle = keyword.trim().toLowerCase();
    const filtered = items.filter((entry) => {
      if (gameFilter !== 0 && entry.item.gameId !== gameFilter) return false;
      if (!needle) return true;
      const haystack = [
        entry.item.title,
        entry.user?.nickname,
        documentParagraphs(entry.item.document).join(" "),
        entry.tags.map((tag) => tag.name).join(" "),
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return haystack.includes(needle);
    });

    /*
     * 排序在**过滤后的副本**上做：`items` 本身必须保持服务端顺序，
     * 否则取消收藏后的移除、以及「加载更多」追加的新页都会落在错位置。
     */
    const sorted = [...filtered];
    if (sort === "newest") {
      sorted.sort(
        (a, b) => toMillis(b.item.createdAtTs) - toMillis(a.item.createdAtTs),
      );
    } else {
      sorted.sort((a, b) => toCount(b.itemRts.liked) - toCount(a.itemRts.liked));
    }
    return sorted;
  }, [gameFilter, items, keyword, sort]);

  const masonryItems = useMemo(
    () =>
      visibleItems.map((entry) => ({
        key: entry.item.id,
        aspect: coverAspect(entry.item),
        entry,
      })),
    [visibleItems],
  );
  const columns = useMasonryColumns(masonryItems, layoutColumns);

  const gameLabel = useCallback(
    (id: number) => {
      const key = FEED_GAME_LABEL_KEY[id];
      return key ? t(key) : String(id);
    },
    [t],
  );

  return (
    <div className="relative flex h-full w-full flex-col overflow-hidden">
      <FeedViewHeader
        title={t("media_feed_page.collection_title")}
        onBack={onBack}
      />

      {/*
       * 工具条：搜索框 + 游戏筛选 + 排序。
       *
       * 只在**列表有内容**时出现 —— 收藏为空时给一排筛选项，用户点了也
       * 不会有任何变化，只会以为筛选坏了。
       */}
      {!failed && items.length > 0 ? (
        <div className="shrink-0 border-b border-separator/50 px-3 py-2 sm:px-4 wide:px-6">
          <div className="flex items-center gap-1.5">
            <div className="lg-field flex min-w-0 flex-1 items-center gap-1.5 rounded-lg px-2">
              <SearchIcon className="h-3.5 w-3.5 shrink-0 text-muted" />
              <input
                type="search"
                value={queryInput}
                onChange={(event) => {
                  const value = event.target.value;
                  setQueryInput(value);
                  // 清空输入即视为取消搜索（不必等回车）
                  if (!value.trim()) setKeyword("");
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    setKeyword(queryInput);
                  }
                }}
                placeholder={t("media_feed_page.collection_search_placeholder")}
                aria-label={t("media_feed_page.collection_search_placeholder")}
                className="min-w-0 flex-1 bg-transparent py-1.5 text-sm text-foreground placeholder:text-muted/70 focus:outline-none"
              />
              {keyword ? (
                <button
                  type="button"
                  onClick={() => {
                    setQueryInput("");
                    setKeyword("");
                  }}
                  className="shrink-0 rounded px-1 text-xs text-muted hover:text-foreground"
                  aria-label={t("media_feed_page.collection_search_clear")}
                >
                  {t("media_feed_page.collection_search_clear")}
                </button>
              ) : null}
            </div>

            <FeedSegmented
              ariaLabel={t("media_feed_page.collection_sort")}
              className="shrink-0"
              value={sort}
              onChange={setSort}
              options={[
                { value: "newest", label: t("media_feed_page.collection_sort_newest") },
                { value: "hottest", label: t("media_feed_page.collection_sort_hottest") },
              ]}
            />
          </div>

          <FeedSegmented
            ariaLabel={t("media_feed_page.collection_game_filter")}
            className="mt-1.5"
            value={gameFilter}
            onChange={setGameFilter}
            options={COLLECTION_GAMES.map((id) => {
              const key = FEED_GAME_LABEL_KEY[id];
              return { value: id, label: key ? t(key) : String(id) };
            })}
          />

          {/*
           * 筛选后的计数说明。
           *
           * 必须说清「这是从**已加载**的 N 条里筛出来的」—— 收藏是分页的，
           * 用户搜不到某条很可能只是还没翻到那一页。把「已加载」写出来，
           * 比让人以为那条收藏丢了要好。
           */}
          {gameFilter !== 0 || keyword.trim() ? (
            <p role="status" className="mt-1.5 text-[11px] text-muted">
              {t("media_feed_page.collection_filter_hint", {
                shown: visibleItems.length,
                total: items.length,
              })}
            </p>
          ) : null}
        </div>
      ) : null}

      <div
        ref={scrollRef}
        className="min-h-0 flex-1 overflow-y-auto scroll-touch"
        onScroll={(event) => {
          scrollTopRef.current = event.currentTarget.scrollTop;
        }}
      >
        {loading && items.length === 0 ? (
          <LoadingBlock label={t("media_feed_page.loading")} minHeight={320} />
        ) : failed ? (
          <EmptyState
            title={t("media_feed_page.load_failed")}
            description={t("media_feed_page.load_failed_desc")}
            action={
              <button
                type="button"
                onClick={() => void loadFirstPage()}
                className="lg-control lg-glass-interactive rounded-xl border border-separator/70 px-3 py-1.5 text-xs text-foreground"
              >
                {t("media_feed_page.retry")}
              </button>
            }
            minHeight={320}
          />
        ) : items.length === 0 ? (
          <EmptyState
            icon={<BookmarkIcon />}
            title={t("media_feed_page.collection_empty")}
            description={t("media_feed_page.collection_empty_desc")}
            minHeight={320}
          />
        ) : visibleItems.length === 0 ? (
          /*
           * 有收藏、但当前筛选/关键词一条都不匹配。
           *
           * 与上面的「空收藏」分开：这两个状态对用户的含义完全不同，共用
           * 一段文案会让人以为收藏被清空了。
           */
          <EmptyState
            icon={<SearchIcon />}
            title={t("media_feed_page.collection_filter_empty")}
            description={t("media_feed_page.collection_filter_empty_desc")}
            minHeight={280}
            action={
              <button
                type="button"
                onClick={() => {
                  setGameFilter(0);
                  setKeyword("");
                  setQueryInput("");
                }}
                className="lg-control lg-glass-interactive rounded-xl border border-separator/70 px-3 py-1.5 text-xs text-foreground"
              >
                {t("media_feed_page.collection_filter_reset")}
              </button>
            }
          />
        ) : (
          <div className="px-3 py-3 sm:px-4 wide:px-6">
            <div className={`grid items-start gap-2.5 ${gridClass}`}>
              {columns.map((column, columnIndex) => (
                <div key={columnIndex} className="flex min-w-0 flex-col gap-2.5">
                  {column.map((item) => (
                    <FeedCard
                      key={item.key}
                      entry={item.entry}
                      gameLabel={gameLabel(item.entry.item.gameId)}
                      busy={busyItemId === item.entry.item.id}
                      onToggleLike={handleToggleLike}
                      onToggleCollect={handleToggleCollect}
                      onOpen={(entry, card) => {
                        const cover = card.querySelector<HTMLElement>(
                          "[data-feed-cover]",
                        );
                        const rect = (cover ?? card).getBoundingClientRect();
                        onOpenEntry(entry, rect);
                      }}
                      onOpenAuthor={onOpenAuthor}
                    />
                  ))}
                </div>
              ))}
            </div>

            {justRemoved ? (
              <p
                role="status"
                className="pt-3 text-center text-xs text-muted"
              >
                {t("media_feed_page.collection_remove_hint")}
              </p>
            ) : null}

            <div ref={sentinelRef} className="h-6" />
            {loadingMore ? (
              <p className="pb-4 text-center text-xs text-muted">
                {t("media_feed_page.loading_more")}
              </p>
            ) : !hasMore ? (
              <p className="pb-4 text-center text-xs text-muted/70">
                {t("media_feed_page.no_more")}
              </p>
            ) : null}
          </div>
        )}
      </div>
    </div>
  );
}
