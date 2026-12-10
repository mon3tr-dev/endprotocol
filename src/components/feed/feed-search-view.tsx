import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { GlassButton } from "@/components/ui/glass";
import { EmptyState } from "@/components/ui/empty-state";
import { LoadingBlock } from "@/components/ui/loading-block";
import { ChevronLeftIcon, RefreshIcon } from "@/components/ui/app-icon";
import { SearchIcon } from "@/components/icons";
import { FeedCard } from "@/components/feed/feed-card";
import { useMasonryColumns } from "@/hooks/useMasonryColumns";
import { useMediaQuery } from "@/hooks/useMediaQuery";
import {
  fetchSklandSearchHot,
  fetchSklandSearchSuggestions,
  newSessionId,
  searchSklandFeed,
  setSklandFeedCollect,
  setSklandFeedLike,
} from "@/utils/feedService";
import { coverAspect } from "@/utils/feedMedia";
import { cacheManager } from "@/utils/imageCacheManager";
import {
  FEED_GAME_LABEL_KEY,
  feedThumbnailUrl,
  toCount,
  type FeedEntry,
  type FeedHotKeyword,
} from "@/types/feed";

/**
 * 搜索每页条数。
 *
 * ⚠️ **必须是 10，不是推荐流的 20**。`GET /api/v2/search/item` 传 20 时服务端
 * 回 `code=10001 参数错误`（HTTP 200 但业务错误），而且连续几次就会把整个应用
 * 的 API 熔断 —— 签到、刷新账户、推荐流会一起报「API requests are paused」。
 * 抓包（`F:\catch1` seq 204 / 215）两次都是 `pageSize=10`。
 *
 * 后端 `SearchRequest::to_query` 也会夹到 10（双保险），这里同步写死免得
 * 前端传 20 后端悄悄改成 10、两边对不上「一页到底几条」。
 */
const SEARCH_PAGE_SIZE = 10;
/** 触底提前量。 */
const LOAD_MORE_MARGIN = "600px";
/**
 * 输入后多久发联想请求（ms）。
 *
 * 抓包里官方是「敲一下就发一次」（`wei` 与 `卫戍协议` 各一次），但那是移动端
 * 每输入一个字符发一次的节奏。桌面键盘输入更快，必须防抖，否则每敲一个字都
 * 会打一次签名请求（签名本身就涉及一次设备指纹读取）。
 */
const SUGGEST_DEBOUNCE = 260;

export interface FeedSearchViewProps {
  /** 用于取凭据的森空岛账户 userId */
  userId: string;
  /** 返回上一视图（左上角返回键） */
  onBack: () => void;
  /** 打开某条搜索结果 */
  /** 打开某条搜索结果（第二参数是打开动画起点） */
  onOpenEntry: (entry: FeedEntry, origin?: DOMRect | null) => void;
  /** 点作者 → 打开作者主页（第二参数是头像元素，用作动画起点） */
  onOpenAuthor?: (authorId: string, avatar?: HTMLElement) => void;
}

/**
 * 森空岛搜索（热词 / 联想 / 结果）。
 *
 * # 三段式交互（与官方客户端一致）
 *
 * 1. **未输入**：展示热词（`search/hot`）—— 点一下就填入并搜索；
 * 2. **输入中**：展示联想词（`search/suggestion`，防抖 260ms）；
 * 3. **已提交**：展示结果瀑布流（`search/item`），可继续翻页。
 *
 * # 会话 ID
 *
 * 搜索结果的翻页参数是 `list_id`（下划线，与推荐流一致）。**一次搜索 = 一个
 * 会话**：提交新关键词时必须换新 UUID，翻页复用同一个。换新的时机搞错会
 * 表现成「翻来翻去都是第一页」。
 */
export function FeedSearchView({
  userId,
  onBack,
  onOpenEntry,
  onOpenAuthor,
}: FeedSearchViewProps) {
  const { t } = useTranslation();

  /** 输入框里的文字（未提交） */
  const [query, setQuery] = useState("");
  /** 已提交的关键词；空串表示「还没搜」→ 展示热词/联想 */
  const [submitted, setSubmitted] = useState("");

  const [hot, setHot] = useState<FeedHotKeyword[]>([]);
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [results, setResults] = useState<FeedEntry[]>([]);
  const [searching, setSearching] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [failed, setFailed] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  /** 正在提交互动的那一条（禁用其按钮，防连点） */
  const [busyItemId, setBusyItemId] = useState<string | null>(null);

  const pageTokenRef = useRef("");
  const listIdRef = useRef("");
  const fetchInFlightRef = useRef(false);
  /** 会话栅栏：改名/重搜时丢弃上一次的迟到结果 */
  const sessionRef = useRef(0);
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const loadMoreRef = useRef<() => Promise<void>>(async () => {});

  /**
   * 进视图时拉热词 + 聚焦输入框。
   *
   * 不再有「关闭时清空」的分支 —— 视图是**挂载即打开、卸载即销毁**的整页，
   * 每次进来都是新实例，状态天然是干净的（这也是从弹窗改成页面的一个红利）。
   */
  useEffect(() => {
    if (!userId) return;
    void (async () => {
      const list = await fetchSklandSearchHot(userId);
      setHot(list);
    })();
    // 移动端键盘：延后一拍再 focus，否则视图入场动画期间会被系统收回
    const timer = setTimeout(() => inputRef.current?.focus(), 120);
    return () => clearTimeout(timer);
  }, [userId]);

  /**
   * 联想词（防抖）。
   *
   * 只在「输入了但还没提交」时请求：`query === submitted` 说明用户已经搜过，
   * 这时再拉联想既浪费请求，也会让结果页上方莫名其妙闪出一排建议。
   */
  useEffect(() => {
    const keyword = query.trim();
    if (!userId || !keyword || keyword === submitted) {
      setSuggestions([]);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      void (async () => {
        const list = await fetchSklandSearchSuggestions(userId, keyword);
        if (!cancelled) setSuggestions(list);
      })();
    }, SUGGEST_DEBOUNCE);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query, submitted, userId]);

  /**
   * 提交搜索（新会话）。
   *
   * 每次提交都换 `list_id` —— 换关键词是**另一次搜索**，沿用旧会话会被服务端
   * 当成「上一次搜索的翻页」。
   */
  const runSearch = useCallback(
    async (rawKeyword: string) => {
      const keyword = rawKeyword.trim();
      if (!keyword || !userId) return;
      sessionRef.current += 1;
      const seq = sessionRef.current;
      listIdRef.current = newSessionId();
      pageTokenRef.current = "";

      setQuery(keyword);
      setSubmitted(keyword);
      setSuggestions([]);
      setSearching(true);
      setFailed(false);
      setResults([]);
      setHasMore(false);

      const page = await searchSklandFeed({
        userId,
        keyword,
        listId: listIdRef.current,
        pageSize: SEARCH_PAGE_SIZE,
      });
      if (seq !== sessionRef.current) return;

      if (!page) {
        setFailed(true);
        setSearching(false);
        return;
      }
      setResults(page.list);
      setHasMore(page.hasMore);
      pageTokenRef.current = page.pageToken;
      setSearching(false);
    },
    [userId],
  );

  /** 继续翻页（同一会话）。 */
  const loadMore = useCallback(async () => {
    const keyword = submitted;
    if (!keyword || fetchInFlightRef.current || !hasMore) return;
    fetchInFlightRef.current = true;
    const seq = sessionRef.current;
    setLoadingMore(true);

    const page = await searchSklandFeed({
      userId,
      keyword,
      pageToken: pageTokenRef.current,
      listId: listIdRef.current,
      pageSize: SEARCH_PAGE_SIZE,
    });

    if (seq !== sessionRef.current) {
      fetchInFlightRef.current = false;
      setLoadingMore(false);
      return;
    }
    if (page) {
      setResults((prev) => {
        const known = new Set(prev.map((entry) => entry.item.id));
        return [
          ...prev,
          ...page.list.filter((entry) => !known.has(entry.item.id)),
        ];
      });
      setHasMore(page.hasMore);
      pageTokenRef.current = page.pageToken;
    } else {
      setHasMore(false);
    }
    setLoadingMore(false);
    fetchInFlightRef.current = false;
  }, [hasMore, submitted, userId]);
  loadMoreRef.current = loadMore;

  /** 触底自动翻页。 */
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
  }, [results.length > 0, submitted]);

  /** 预热结果封面。 */
  useEffect(() => {
    if (results.length === 0) return;
    const timer = setTimeout(() => {
      cacheManager.prefetch(results.map((entry) => feedThumbnailUrl(entry.item)));
    }, 50);
    return () => clearTimeout(timer);
  }, [results]);

  /**
   * 就地改一条结果（点赞 / 收藏的乐观更新与回滚共用）。
   *
   * 弹窗内不持有界面级列表，所以这类改动只留在本弹窗里；关掉搜索再进详情
   * 时以服务端为准（`itemRel` 会带回来）。
   */
  const patchEntry = useCallback(
    (itemId: string, apply: (entry: FeedEntry) => FeedEntry) => {
      setResults((prev) =>
        prev.map((entry) => (entry.item.id === itemId ? apply(entry) : entry)),
      );
    },
    [],
  );

  const handleToggleLike = useCallback(
    async (entry: FeedEntry) => {
      if (busyItemId) return;
      const itemId = entry.item.id;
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
      if (busyItemId) return;
      const itemId = entry.item.id;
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

  /* ---------- 布局 ---------- */
  const isLg = useMediaQuery("(min-width: 1100px)");
  const isSm = useMediaQuery("(min-width: 640px)");
  const layoutColumns = isLg ? 3 : isSm ? 2 : 2;
  const gridClass = layoutColumns === 3 ? "grid-cols-3" : "grid-cols-2";

  const masonryItems = useMemo(
    () =>
      results.map((entry) => ({
        key: entry.item.id,
        aspect: coverAspect(entry.item),
        entry,
      })),
    [results],
  );
  const columns = useMasonryColumns(masonryItems, layoutColumns);

  const gameLabel = useCallback(
    (id: number) => {
      const key = FEED_GAME_LABEL_KEY[id];
      return key ? t(key) : String(id);
    },
    [t],
  );

  /** 是否处于「输入中但还没搜」——这时展示热词/联想而不是结果 */
  const browsing = !submitted;
  const showSuggestions = browsing && suggestions.length > 0;

  return (
    <div className="relative flex h-full w-full flex-col overflow-hidden">
      {/* 顶栏：返回键 + 搜索框常驻（结果会滚，输入框不能跟着滚走） */}
      <div className="flex shrink-0 items-center gap-1.5 border-b border-separator/50 px-1.5 py-2 pr-3">
        <GlassButton
          isIconOnly
          variant="tertiary"
          size="sm"
          onPress={onBack}
          aria-label={t("media_feed_page.back")}
          title={t("media_feed_page.back")}
          className="shrink-0"
        >
          <ChevronLeftIcon size={18} />
        </GlassButton>
        <form
          className="flex min-w-0 flex-1 items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            void runSearch(query);
          }}
        >
          <div className="relative flex min-w-0 flex-1 items-center">
            <SearchIcon className="pointer-events-none absolute left-3 h-4 w-4 shrink-0 text-muted" />
            <input
              ref={inputRef}
              type="search"
              value={query}
              onChange={(event) => {
                const value = event.target.value;
                setQuery(value);
                // 清空输入 = 回到热词页（保留 submitted 会让「浏览态」判断失灵）
                if (!value.trim()) setSubmitted("");
              }}
              placeholder={t("media_feed_page.search_placeholder")}
              aria-label={t("media_feed_page.search_placeholder")}
              className="lg-field h-9 w-full min-w-0 rounded-xl pl-9 pr-3 text-sm text-foreground placeholder:text-muted/70 focus:outline-none focus:ring-2 focus:ring-primary/40"
            />
          </div>
          <GlassButton
            size="sm"
            variant="primary"
            type="submit"
            isDisabled={!query.trim() || searching}
          >
            {t("media_feed_page.search_action")}
          </GlassButton>
          {submitted ? (
            <GlassButton
              size="sm"
              variant="ghost"
              onPress={() => {
                // 「回到热词页」：清掉关键词与结果，不关整个搜索视图
                sessionRef.current += 1;
                setQuery("");
                setSubmitted("");
                setResults([]);
                setHasMore(false);
                setFailed(false);
                inputRef.current?.focus();
              }}
            >
              {t("media_feed_page.search_clear")}
            </GlassButton>
          ) : null}
        </form>
      </div>

            <div className="min-h-0 flex-1 overflow-y-auto scroll-touch">
              {/* ---------- 输入中：联想 / 热词 ---------- */}
              {browsing ? (
                <div className="px-4 py-3 wide:px-6">
                  {showSuggestions ? (
                    <>
                      <p className="mb-2 text-xs font-semibold text-muted">
                        {t("media_feed_page.search_suggestions")}
                      </p>
                      <div className="flex flex-col">
                        {suggestions.map((keyword) => (
                          <button
                            key={keyword}
                            type="button"
                            onClick={() => void runSearch(keyword)}
                            className="flex items-center gap-2 rounded-lg px-2 py-2 text-left text-sm text-foreground [transition:background-color_var(--lg-dur-fast)_var(--lg-ease-standard)] hover:bg-foreground/5"
                          >
                            <SearchIcon className="h-3.5 w-3.5 shrink-0 text-muted" />
                            <span className="min-w-0 truncate">{keyword}</span>
                          </button>
                        ))}
                      </div>
                    </>
                  ) : (
                    <>
                      <p className="mb-2 text-xs font-semibold text-muted">
                        {t("media_feed_page.search_hot")}
                      </p>
                      {hot.length === 0 ? (
                        <p className="py-6 text-center text-xs text-muted">
                          {t("media_feed_page.search_hot_empty")}
                        </p>
                      ) : (
                        <div className="flex flex-wrap gap-1.5">
                          {hot.map((item, index) => (
                            <button
                              key={`${item.keyword}-${index}`}
                              type="button"
                              onClick={() => void runSearch(item.keyword)}
                              className={[
                                // 与媒体推送页的游戏筛选同一套玻璃胶囊
                                "lg-control inline-flex shrink-0 items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-medium",
                                "[transition:color_var(--lg-dur-fast)_var(--lg-ease-standard),border-color_var(--lg-dur-fast)_var(--lg-ease-standard)]",
                                "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50",
                                // icon=2 是活动/专题，用主色描边区分（抓包实测值）
                                item.icon === 2
                                  ? "lg-glass-interactive border-primary/50 text-primary"
                                  : "lg-glass-interactive border-separator/70 text-muted hover:text-foreground",
                              ].join(" ")}
                            >
                              <span className="tabular-nums text-muted/60">
                                {index + 1}
                              </span>
                              {item.keyword}
                            </button>
                          ))}
                        </div>
                      )}
                    </>
                  )}
                </div>
              ) : searching ? (
                <LoadingBlock
                  label={t("media_feed_page.searching")}
                  minHeight={320}
                />
              ) : failed ? (
                <EmptyState
                  title={t("media_feed_page.load_failed")}
                  description={t("media_feed_page.load_failed_desc")}
                  action={
                    <GlassButton size="sm" onPress={() => void runSearch(submitted)}>
                      {t("media_feed_page.retry")}
                    </GlassButton>
                  }
                />
              ) : results.length === 0 ? (
                <EmptyState
                  title={t("media_feed_page.search_empty_title")}
                  description={t("media_feed_page.search_empty_desc", {
                    keyword: submitted,
                  })}
                />
              ) : (
                /* ---------- 结果瀑布流 ---------- */
                <div className="px-4 py-3 wide:px-6">
                  <p className="mb-2 text-xs text-muted">
                    {t("media_feed_page.search_results_for", {
                      keyword: submitted,
                    })}
                  </p>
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
                            onOpenAuthor={(authorId, avatar) =>
                              onOpenAuthor?.(authorId, avatar)
                            }
                            /*
                             * 压栈而不是「关搜索再开详情」：搜索是页面不是弹窗，
                             * 两层可以同时在栈里，返回键会回到这页搜索结果。
                             * 起点取被点卡片的封面，详情媒体舞台从那里长出来。
                             */
                            onOpen={(entry, card) => {
                              const cover = card.querySelector<HTMLElement>(
                                "[data-feed-cover]",
                              );
                              const rect = (
                                cover ?? card
                              ).getBoundingClientRect();
                              onOpenEntry(entry, rect);
                            }}
                          />
                        ))}
                      </div>
                    ))}
                  </div>

                  <div ref={sentinelRef} className="h-6" />
                  {loadingMore ? (
                    <p className="pb-4 text-center text-xs text-muted">
                      {t("media_feed_page.loading_more")}
                    </p>
                  ) : !hasMore ? (
                    <p className="pb-4 text-center text-xs text-muted/70">
                      {t("media_feed_page.no_more")}
                    </p>
                  ) : (
                    <div className="flex justify-center pb-4">
                      <GlassButton
                        size="sm"
                        variant="ghost"
                        onPress={() => void loadMore()}
                      >
                        <RefreshIcon className="h-3.5 w-3.5" />
                        {t("media_feed_page.load_more")}
                      </GlassButton>
                    </div>
                  )}
                </div>
              )}
            </div>
    </div>
  );
}
