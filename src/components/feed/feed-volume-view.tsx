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
import { CollapsibleText } from "@/components/ui/collapsible-text";
import { LoadingBlock } from "@/components/ui/loading-block";
import { RemoteThumb } from "@/components/ui/remote-thumb";
import { EyeIcon } from "@/components/ui/app-icon";
import { BookmarkIcon } from "@/components/icons";
import { FeedCard } from "@/components/feed/feed-card";
import { FeedViewHeader } from "@/components/feed/feed-view-header";
import { useCompactCount, useRelativeTime } from "@/hooks/useFeedFormat";
import { useMasonryColumns } from "@/hooks/useMasonryColumns";
import { useMediaQuery } from "@/hooks/useMediaQuery";
import {
  VOLUME_PAGE_SIZE,
  fetchSklandVolumeInfo,
  fetchSklandVolumeItems,
  setSklandFeedCollect,
  setSklandFeedLike,
  setSklandVolumeCollect,
} from "@/utils/feedService";
import { coverAspect } from "@/utils/feedMedia";
import {
  FEED_GAME_LABEL_KEY,
  toCount,
  type FeedEntry,
  type FeedVolumeDetail,
} from "@/types/feed";
import {
  readFeedViewCache,
  restoreFeedScrollTop,
  writeFeedViewCache,
} from "@/utils/feedViewCache";

/** 触底提前量（整窗视图内部滚动）。 */
const LOAD_MORE_MARGIN = "600px";

interface VolumeSnapshot {
  detail: FeedVolumeDetail | null;
  entries: FeedEntry[];
  itemsHasMore: boolean;
  itemsToken: string;
  scrollTop: number;
}

export interface FeedVolumeViewProps {
  /** 取凭据用的森空岛账户 userId */
  userId: string;
  volumeId: string;
  onBack: () => void;
  onOpenEntry: (entry: FeedEntry, origin?: DOMRect | null) => void;
  onOpenAuthor?: (authorId: string, avatar?: HTMLElement) => void;
  /**
   * 合集简介里的链接被点击。
   *
   * 不传时组件内直接开内置浏览器；feed 侧传入以便把站内帖子链接改走应用内详情。
   */
  onOpenLink?: (url: string) => void;
}

/**
 * 合集详情：头部信息 + 合集内条目的瀑布流。
 *
 * # 数据来自两个接口，不能合成一次
 *
 * - `GET /api/v2/item/volume/info?id=`（seq 265）→ 标题 / 简介 / 封面 /
 *   计数 / 我与它的关系，**没有 `list` 包装**（`data` 顶层直接是
 *   `{volume,user,volumeRts,volumeRel}`）；
 * - `GET /api/v2/item/volume/items?volumeId=`（seq 266）→ 条目列表，
 *   与推荐流完全同构。
 *
 * 所以头部先出（快、决定页面骨架），瀑布流随后补 —— 不让用户盯着一个
 * 空白页等列表。
 *
 * # 收藏合集 vs 收藏内容是两个 action 码
 *
 * 合集是 `action=41`，内容是 `action=21`。混用会收藏错对象（而且都返回
 * 成功），所以这里用 `setSklandVolumeCollect`，列表内卡片仍用
 * `setSklandFeedCollect`。
 */
export function FeedVolumeView({
  userId,
  volumeId,
  onBack,
  onOpenEntry,
  onOpenAuthor,
  onOpenLink,
}: FeedVolumeViewProps) {
  const { t } = useTranslation();
  const compact = useCompactCount();
  const relative = useRelativeTime();

  const cacheKey = `feed:volume:${userId}:${volumeId}`;
  const restoredRef = useRef<VolumeSnapshot | null | undefined>(undefined);
  if (restoredRef.current === undefined) {
    restoredRef.current =
      readFeedViewCache<VolumeSnapshot>(cacheKey) ?? null;
  }
  const restored = restoredRef.current;

  const [detail, setDetail] = useState<FeedVolumeDetail | null>(
    () => restored?.detail ?? null,
  );
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailFailed, setDetailFailed] = useState(false);
  /** 合集收藏提交中（禁用按钮防连点） */
  const [collecting, setCollecting] = useState(false);

  const [items, setItems] = useState<FeedEntry[]>(() => restored?.entries ?? []);
  const [itemsLoading, setItemsLoading] = useState(false);
  const [itemsLoadingMore, setItemsLoadingMore] = useState(false);
  const [itemsFailed, setItemsFailed] = useState(false);
  const [itemsHasMore, setItemsHasMore] = useState(
    () => restored?.itemsHasMore ?? false,
  );
  const [busyItemId, setBusyItemId] = useState<string | null>(null);

  const itemsTokenRef = useRef(restored?.itemsToken ?? "");
  const itemsInFlightRef = useRef(false);
  const itemsSessionRef = useRef(0);
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const loadMoreRef = useRef<() => Promise<void>>(async () => {});
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const scrollTopRef = useRef(restored?.scrollTop ?? 0);
  const pendingScrollRef = useRef(restored?.scrollTop ?? 0);
  const restoredKeyRef = useRef(restored ? `${userId}:${volumeId}` : null);
  const currentKey = `${userId}:${volumeId}`;

  /* ---------- 头部 ---------- */
  const loadDetail = useCallback(async () => {
    if (!userId || !volumeId) return;
    setDetailLoading(true);
    setDetailFailed(false);
    const result = await fetchSklandVolumeInfo(userId, volumeId);
    if (!result) {
      setDetail(null);
      setDetailFailed(true);
      setDetailLoading(false);
      return;
    }
    setDetail(result);
    setDetailLoading(false);
  }, [userId, volumeId]);

  useEffect(() => {
    if (restoredKeyRef.current === currentKey) return;
    restoredKeyRef.current = null;
    void loadDetail();
  }, [currentKey, loadDetail]);

  useLayoutEffect(() => {
    const target = pendingScrollRef.current;
    if (target <= 0) return;
    const scroller = scrollRef.current;
    if (!scroller) return;
    pendingScrollRef.current = 0;
    restoreFeedScrollTop(scroller, target);
  }, []);

  // 头部、条目、收藏态变化时写回快照，从详情返回时同步恢复。
  useEffect(() => {
    if (!detail || detailLoading || detailFailed || itemsLoading || itemsFailed) {
      return;
    }
    const snapshot: VolumeSnapshot = {
      detail,
      entries: items,
      itemsHasMore,
      itemsToken: itemsTokenRef.current,
      scrollTop: scrollTopRef.current,
    };
    writeFeedViewCache(cacheKey, snapshot, items.length);
  }, [
    cacheKey,
    detail,
    detailLoading,
    detailFailed,
    items,
    itemsLoading,
    itemsFailed,
    itemsHasMore,
  ]);

  /* ---------- 条目 ---------- */
  const loadItems = useCallback(async () => {
    if (!userId || !volumeId) return;
    itemsSessionRef.current += 1;
    const seq = itemsSessionRef.current;
    itemsTokenRef.current = "";
    itemsInFlightRef.current = false;

    setItemsLoading(true);
    setItemsFailed(false);
    setItemsHasMore(false);

    const page = await fetchSklandVolumeItems(
      userId,
      volumeId,
      "",
      VOLUME_PAGE_SIZE,
    );
    if (seq !== itemsSessionRef.current) return;

    if (!page) {
      setItems([]);
      setItemsFailed(true);
      setItemsLoading(false);
      return;
    }
    setItems(page.list);
    setItemsHasMore(page.hasMore);
    itemsTokenRef.current = page.pageToken;
    setItemsLoading(false);
  }, [userId, volumeId]);

  useEffect(() => {
    if (restoredKeyRef.current === currentKey) return;
    void loadItems();
  }, [currentKey, loadItems]);

  const loadMore = useCallback(async () => {
    if (!userId || !volumeId || itemsInFlightRef.current || !itemsHasMore) {
      return;
    }
    itemsInFlightRef.current = true;
    const seq = itemsSessionRef.current;
    setItemsLoadingMore(true);

    const page = await fetchSklandVolumeItems(
      userId,
      volumeId,
      itemsTokenRef.current,
      VOLUME_PAGE_SIZE,
    );
    if (seq !== itemsSessionRef.current) {
      itemsInFlightRef.current = false;
      setItemsLoadingMore(false);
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
      setItemsHasMore(page.hasMore);
      if (page.list.length === 0) setItemsHasMore(false);
      itemsTokenRef.current = page.pageToken;
    } else {
      setItemsHasMore(false);
    }
    setItemsLoadingMore(false);
    itemsInFlightRef.current = false;
  }, [itemsHasMore, userId, volumeId]);
  loadMoreRef.current = loadMore;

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

  /* ---------- 合集收藏 ---------- */
  const handleToggleCollectVolume = useCallback(async () => {
    if (!detail || collecting) return;
    const next = !detail.volumeRel.collect;
    setCollecting(true);
    // 乐观更新计数与关系；失败整体回滚
    setDetail((prev) =>
      prev
        ? {
            ...prev,
            volumeRel: { collect: next },
            volumeRts: {
              ...prev.volumeRts,
              collected: String(
                Math.max(0, toCount(prev.volumeRts.collected) + (next ? 1 : -1)),
              ),
            },
          }
        : prev,
    );
    const ok = await setSklandVolumeCollect(userId, volumeId, next);
    if (!ok) {
      setDetail((prev) =>
        prev
          ? {
              ...prev,
              volumeRel: { collect: !next },
              volumeRts: {
                ...prev.volumeRts,
                collected: String(
                  Math.max(
                    0,
                    toCount(prev.volumeRts.collected) + (next ? -1 : 1),
                  ),
                ),
              },
            }
          : prev,
      );
    }
    setCollecting(false);
  }, [collecting, detail, userId, volumeId]);

  /* ---------- 列表内互动 ---------- */
  const patchEntry = useCallback(
    (itemId: string, updater: (entry: FeedEntry) => FeedEntry) => {
      setItems((prev) =>
        prev.map((entry) => (entry.item.id === itemId ? updater(entry) : entry)),
      );
    },
    [],
  );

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

  const handleToggleCollect = useCallback(
    async (entry: FeedEntry) => {
      const itemId = entry.item.id;
      if (busyItemId) return;
      const next = !entry.itemRel.collect;
      setBusyItemId(itemId);
      patchEntry(itemId, (current) => ({
        ...current,
        itemRel: { ...current.itemRel, collect: next },
        itemRts: {
          ...current.itemRts,
          collected: String(
            Math.max(0, toCount(current.itemRts.collected) + (next ? 1 : -1)),
          ),
        },
      }));
      const ok = await setSklandFeedCollect(userId, itemId, next);
      if (!ok) {
        patchEntry(itemId, (current) => ({
          ...current,
          itemRel: { ...current.itemRel, collect: !next },
          itemRts: {
            ...current.itemRts,
            collected: String(
              Math.max(0, toCount(current.itemRts.collected) + (next ? -1 : 1)),
            ),
          },
        }));
      }
      setBusyItemId(null);
    },
    [busyItemId, patchEntry, userId],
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

  const masonryItems = useMemo(
    () =>
      items.map((entry) => ({
        key: entry.item.id,
        aspect: coverAspect(entry.item),
        entry,
      })),
    [items],
  );
  const columns = useMasonryColumns(masonryItems, layoutColumns);

  const gameLabel = useCallback(
    (id: number) => {
      const key = FEED_GAME_LABEL_KEY[id];
      return key ? t(key) : String(id);
    },
    [t],
  );

  const volume = detail?.volume;
  const author = detail?.user;

  return (
    <div className="relative flex h-full w-full flex-col overflow-hidden">
      <FeedViewHeader title={t("media_feed_page.volume_title")} onBack={onBack} />

      <div
        ref={scrollRef}
        className="min-h-0 flex-1 overflow-y-auto scroll-touch"
        onScroll={(event) => {
          scrollTopRef.current = event.currentTarget.scrollTop;
        }}
      >
        {detailLoading && !volume ? (
          <LoadingBlock label={t("media_feed_page.loading")} minHeight={280} />
        ) : detailFailed || !volume ? (
          <EmptyState
            title={t("media_feed_page.load_failed")}
            description={t("media_feed_page.load_failed_desc")}
            action={
              <button
                type="button"
                onClick={() => void loadDetail()}
                className="lg-control lg-glass-interactive rounded-xl border border-separator/70 px-3 py-1.5 text-xs text-foreground"
              >
                {t("media_feed_page.retry")}
              </button>
            }
            minHeight={280}
          />
        ) : (
          <>
            {/* ---------- 头部 ---------- */}
            <div className="px-3 pt-3 sm:px-4 wide:px-6">
              {/*
               * 合集头部卡：`-flat`，不是真玻璃。
               *
               * 实例数上它完全够格（整页就这一块，不随翻页增长），否决它的是
               * **子件**：底行的收藏按钮是 `.lg-control`，它的 `::before` 自带
               * 一层 backdrop-filter；宿主再挂 `.lg-material` 就是嵌套两层模糊，
               * 违反 globals.css 的 nesting 禁令，观感也是「糊上再糊一遍」。
               *
               * `-flat` 是同一族材质（同噪点、同边缘柔光、同阴影，实度更高），
               * 少的只是那层实时模糊 —— 这一块本来就盖着封面图与大字号标题，
               * 透不透出壁纸看不出差别。
               *
               * `::before` 相对宿主定位、不随内容滚，所以滚动留在外层 :368，
               * 这里只做裁切用的 `overflow-hidden`（纯裁切不建 backdrop root）。
               *
               * ⚠️ 不要给它挂 `bg-*` 底色：utilities 层排在 components 层之后，
               * 会把材质层的填充覆盖掉，卡片立刻变成一块实色。
               */}
              <div className="lg-material-flat overflow-hidden rounded-2xl border border-separator/50">
                <div className="flex flex-col gap-3 p-3 sm:flex-row sm:gap-4">
                  {/*
                   * 封面：`avgHue` 铺底。`RemoteThumb` 加载前是空框，而没有封面
                   * 的合集（服务端允许）会永远空着 —— 用服务端给的
                   * 主色调兜底，看起来是「有设计感的色块」而不是「图挂了」。
                   */}
                  <div
                    className="relative h-32 w-full shrink-0 overflow-hidden rounded-xl sm:h-36 sm:w-36"
                    style={{ backgroundColor: volume.avgHue || undefined }}
                  >
                    {volume.cover?.url ? (
                      <RemoteThumb
                        src={volume.cover.url}
                        alt={volume.title}
                        className="h-full w-full object-cover"
                        fallbackClassName="h-full w-full"
                      />
                    ) : (
                      <div className="flex h-full w-full items-center justify-center text-[11px] text-white/70">
                        {t("media_feed_page.volume_no_cover")}
                      </div>
                    )}
                  </div>

                  <div className="flex min-w-0 flex-1 flex-col">
                    <h2 className="text-base font-semibold leading-snug text-foreground">
                      {volume.title}
                    </h2>
                    {volume.content ? (
                      <CollapsibleText
                        text={volume.content}
                        lines={3}
                        onOpenLink={onOpenLink}
                        containerClassName="mt-1"
                        className="text-xs leading-relaxed text-muted"
                      />
                    ) : null}

                    {/* 统计：条数 / 浏览 / 收藏 */}
                    <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted">
                      <span className="tabular-nums">
                        {t("media_feed_page.volume_items_count", {
                          count: toCount(detail.volumeRts.itemNumber),
                        })}
                      </span>
                      <span className="tabular-nums">
                        {t("media_feed_page.volume_views", {
                          count: compact(detail.volumeRts.viewed),
                        })}
                      </span>
                      <span className="tabular-nums">
                        {t("media_feed_page.volume_collected", {
                          count: compact(detail.volumeRts.collected),
                        })}
                      </span>
                    </div>

                    <div className="mt-auto flex flex-wrap items-center gap-2 pt-3">
                      {/*
                       * 收藏按钮：写操作，只由点击触发。
                       * 已收藏用实底（与推荐流卡片的收藏态一致），未收藏是玻璃底。
                       */}
                      <button
                        type="button"
                        disabled={collecting}
                        onClick={() => void handleToggleCollectVolume()}
                        aria-pressed={detail.volumeRel.collect}
                        aria-label={
                          detail.volumeRel.collect
                            ? t("media_feed_page.volume_uncollect_action")
                            : t("media_feed_page.volume_collect_action")
                        }
                        className={[
                          "inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-medium",
                          "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50",
                          "disabled:opacity-60",
                          detail.volumeRel.collect
                            ? "lg-control lg-solid border-primary/60 bg-primary text-primary-foreground"
                            : "lg-control lg-glass-interactive border-separator/70 text-foreground",
                        ].join(" ")}
                      >
                        <BookmarkIcon
                          className="h-3.5 w-3.5"
                          fill={detail.volumeRel.collect ? "currentColor" : "none"}
                          aria-hidden
                        />
                        {detail.volumeRel.collect
                          ? t("media_feed_page.volume_uncollect_action")
                          : t("media_feed_page.volume_collect_action")}
                      </button>

                      {/* 作者：点了进主页（作者自己的主页） */}
                      {author ? (
                        <button
                          type="button"
                          onClick={(event) => {
                            /*
                             * 把头像元素交给外层当共享元素起点（点击那一刻取，
                             * 弹栈回来时它还在原位）。取不到就退化成淡入。
                             */
                            const avatar =
                              event.currentTarget.querySelector<HTMLElement>(
                                "img,span",
                              ) ?? undefined;
                            onOpenAuthor?.(author.id, avatar);
                          }}
                          disabled={!onOpenAuthor}
                          className="inline-flex min-w-0 items-center gap-1.5 rounded-xl px-1.5 py-1 text-xs text-muted hover:text-foreground disabled:opacity-100"
                        >
                          <RemoteThumb
                            src={author.avatar}
                            alt={author.nickname}
                            className="h-5 w-5 shrink-0 rounded-full object-cover"
                            fallbackClassName="h-5 w-5 shrink-0 rounded-full"
                          />
                          <span className="truncate">{author.nickname}</span>
                        </button>
                      ) : null}

                      {volume.updatedAtTs ? (
                        <span className="text-[10px] text-muted/70">
                          {relative(volume.updatedAtTs)}
                        </span>
                      ) : null}
                    </div>
                  </div>
                </div>
              </div>

              <h3 className="mb-2 mt-4 flex items-center gap-1.5 text-xs font-semibold text-foreground">
                <EyeIcon className="h-3.5 w-3.5 text-muted" aria-hidden />
                {t("media_feed_page.volume_items_heading")}
              </h3>
            </div>

            {/* ---------- 条目瀑布流 ---------- */}
            <div className="px-3 pb-4 sm:px-4 wide:px-6">
              {itemsLoading && items.length === 0 ? (
                <LoadingBlock
                  label={t("media_feed_page.loading")}
                  minHeight={220}
                />
              ) : itemsFailed ? (
                <EmptyState
                  title={t("media_feed_page.load_failed")}
                  description={t("media_feed_page.load_failed_desc")}
                  action={
                    <button
                      type="button"
                      onClick={() => void loadItems()}
                      className="lg-control lg-glass-interactive rounded-xl border border-separator/70 px-3 py-1.5 text-xs text-foreground"
                    >
                      {t("media_feed_page.retry")}
                    </button>
                  }
                  minHeight={220}
                />
              ) : items.length === 0 ? (
                <EmptyState
                  icon={<BookmarkIcon />}
                  title={t("media_feed_page.volume_items_empty")}
                  description={t("media_feed_page.volume_items_empty_desc")}
                  minHeight={220}
                />
              ) : (
                <>
                  <div className={`grid items-start gap-2.5 ${gridClass}`}>
                    {columns.map((column, columnIndex) => (
                      <div
                        key={columnIndex}
                        className="flex min-w-0 flex-col gap-2.5"
                      >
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

                  <div ref={sentinelRef} className="h-6" />
                  {itemsLoadingMore ? (
                    <p className="pb-4 text-center text-xs text-muted">
                      {t("media_feed_page.loading_more")}
                    </p>
                  ) : !itemsHasMore ? (
                    <p className="pb-4 text-center text-xs text-muted/70">
                      {t("media_feed_page.no_more")}
                    </p>
                  ) : null}
                </>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
