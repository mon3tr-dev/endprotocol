import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { EmptyState } from "@/components/ui/empty-state";
import { LoadingBlock } from "@/components/ui/loading-block";
import { BookmarkIcon } from "@/components/icons";
import { FeedCard } from "@/components/feed/feed-card";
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
import { FEED_GAME_LABEL_KEY, toCount, type FeedEntry } from "@/types/feed";

/** 触底提前量（整窗视图内部滚动，与作者主页一致）。 */
const LOAD_MORE_MARGIN = "600px";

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

  const [items, setItems] = useState<FeedEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [failed, setFailed] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  /** 正在提交互动的那一条（禁用其按钮，防连点） */
  const [busyItemId, setBusyItemId] = useState<string | null>(null);
  /** 刚被移出列表的条目，用于在底部给一行说明（几秒后自动消失） */
  const [justRemoved, setJustRemoved] = useState(false);

  const pageTokenRef = useRef("");
  const fetchInFlightRef = useRef(false);
  /** 会话栅栏：刷新时丢弃上一次的迟到响应 */
  const sessionRef = useRef(0);
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const loadMoreRef = useRef<() => Promise<void>>(async () => {});
  const removedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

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
    setLoading(false);
  }, [userId]);

  useEffect(() => {
    void loadFirstPage();
  }, [loadFirstPage]);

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

  return (
    <div className="relative flex h-full w-full flex-col overflow-hidden">
      <FeedViewHeader
        title={t("media_feed_page.collection_title")}
        onBack={onBack}
      />

      <div className="min-h-0 flex-1 overflow-y-auto scroll-touch">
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
