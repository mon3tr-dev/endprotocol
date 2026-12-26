import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";

import { GlassButton } from "@/components/ui/glass";
import { EmptyState } from "@/components/ui/empty-state";
import { LoadingBlock } from "@/components/ui/loading-block";
import { RemoteThumb } from "@/components/ui/remote-thumb";
import { ChevronLeftIcon, RefreshIcon } from "@/components/ui/app-icon";
import { SearchIcon } from "@/components/icons";
import { FeedCard } from "@/components/feed/feed-card";
import { useMasonryColumns } from "@/hooks/useMasonryColumns";
import { useMediaQuery } from "@/hooks/useMediaQuery";
import { openInAppBrowser } from "@/stores/inAppBrowser";
import {
  fetchSklandSearchHot,
  fetchSklandSearchSuggestions,
  newSessionId,
  searchSklandFeed,
  setSklandFeedCollect,
  setSklandFeedLike,
} from "@/utils/feedService";
import { coverAspect } from "@/utils/feedMedia";
import {
  FEED_GAME_LABEL_KEY,
  toCount,
  type FeedEntry,
  type FeedHotKeyword,
  type FeedSearchCharacter,
  type FeedSearchPage,
} from "@/types/feed";
import {
  deleteFeedViewCache,
  readFeedViewCache,
  restoreFeedScrollTop,
  writeFeedViewCache,
} from "@/utils/feedViewCache";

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

interface SearchSnapshot {
  query: string;
  submitted: string;
  entries: FeedEntry[];
  head: FeedSearchPage["head"];
  hasMore: boolean;
  pageToken: string;
  listId: string;
  scrollTop: number;
}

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

  const cacheKey = `feed:search:${userId}`;
  const restoredRef = useRef<SearchSnapshot | null | undefined>(undefined);
  if (restoredRef.current === undefined) {
    restoredRef.current =
      readFeedViewCache<SearchSnapshot>(cacheKey) ?? null;
  }
  const restored = restoredRef.current;

  /** 输入框里的文字（未提交） */
  const [query, setQuery] = useState(() => restored?.query ?? "");
  /** 已提交的关键词；空串表示「还没搜」→ 展示热词/联想 */
  const [submitted, setSubmitted] = useState(() => restored?.submitted ?? "");

  const [hot, setHot] = useState<FeedHotKeyword[]>([]);
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [results, setResults] = useState<FeedEntry[]>(
    () => restored?.entries ?? [],
  );
  /**
   * 顶部聚合区（角色 / 话题 / 横幅）。
   *
   * 只在**第一页**取 —— 翻页请求也带着它，但内容不变，重复渲染没有意义。
   * 换关键词时清空（属于上一次搜索）。见 `runSearch` / `loadMore`。
   */
  const [head, setHead] = useState<FeedSearchPage["head"]>(
    () => restored?.head,
  );
  const [searching, setSearching] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [failed, setFailed] = useState(false);
  const [hasMore, setHasMore] = useState(() => restored?.hasMore ?? false);
  /** 正在提交互动的那一条（禁用其按钮，防连点） */
  const [busyItemId, setBusyItemId] = useState<string | null>(null);

  const pageTokenRef = useRef(restored?.pageToken ?? "");
  const listIdRef = useRef(restored?.listId ?? "");
  const fetchInFlightRef = useRef(false);
  /** 会话栅栏：改名/重搜时丢弃上一次的迟到结果 */
  const sessionRef = useRef(0);
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const loadMoreRef = useRef<() => Promise<void>>(async () => {});
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const scrollTopRef = useRef(restored?.scrollTop ?? 0);
  const pendingScrollRef = useRef(restored?.scrollTop ?? 0);

  useLayoutEffect(() => {
    const target = pendingScrollRef.current;
    if (target <= 0) return;
    const scroller = scrollRef.current;
    if (!scroller) return;
    pendingScrollRef.current = 0;
    restoreFeedScrollTop(scroller, target);
  }, []);

  // 搜索结果/翻页/输入变化时写回快照，从详情返回时同步恢复。
  useEffect(() => {
    if (!submitted) {
      deleteFeedViewCache(cacheKey);
      return;
    }
    if (searching || failed) return;
    const snapshot: SearchSnapshot = {
      query,
      submitted,
      entries: results,
      head,
      hasMore,
      pageToken: pageTokenRef.current,
      listId: listIdRef.current,
      scrollTop: scrollTopRef.current,
    };
    writeFeedViewCache(cacheKey, snapshot, results.length);
  }, [
    cacheKey,
    query,
    submitted,
    results,
    head,
    hasMore,
    searching,
    failed,
  ]);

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

      deleteFeedViewCache(cacheKey);
      scrollTopRef.current = 0;
      scrollRef.current?.scrollTo({ top: 0 });
      setQuery(keyword);
      setSubmitted(keyword);
      setSuggestions([]);
      setSearching(true);
      setFailed(false);
      setResults([]);
      setHead(undefined);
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
      /* 聚合区只在第一页取（翻页也带，但内容重复） */
      setHead(page.head);
      setHasMore(page.hasMore);
      pageTokenRef.current = page.pageToken;
      setSearching(false);
    },
    [cacheKey, userId],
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

  // ⚠️ 刻意不做整份 `results` 的图片预热：可见性判断在 `RemoteThumb` 内部
  // （`rootMargin: 400px` 的 `IntersectionObserver`）。在这里按列表整份
  // `prefetch` 会绕过它，把不在视口里的封面也下载并解码成完整位图 ——
  // 详见 `media-feed.tsx` 顶部关于「后台不再无限缓存」的说明。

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

  /**
   * 聚合区里的角色卡（`head.characterList`）。
   *
   * 抓包（`F:\catch2` seq 286，搜「刻俄柏」）实测结构：每一项同时带
   * `character` 与 `arknightsCharacter`，两份内容逐字段相同；`characterKv`
   * 是 1841×546 的宽幅立绘，适合当横幅而不是方卡。取不到 `character` 的项
   * 直接丢掉 —— 没有名字和立绘的卡片点开也是干员详情页，用户认不出是谁。
   */
  const characterCards = useMemo(() => {
    const list = head?.characterList;
    if (!Array.isArray(list)) return [];
    const seen = new Set<string>();
    const cards: FeedSearchCharacter[] = [];
    for (const raw of list) {
      const character = raw?.character ?? raw?.arknightsCharacter;
      if (!character?.id || !character.name) continue;
      if (seen.has(character.id)) continue;
      seen.add(character.id);
      cards.push(character);
    }
    return cards;
  }, [head]);

  /** 聚合区里的话题卡（`head.tagList`）。抓包里这个字段常是空数组。 */
  const tagCards = useMemo(() => {
    const list = head?.tagList;
    if (!Array.isArray(list)) return [];
    return list.filter((card) => Boolean(card?.tag?.name));
  }, [head]);

  /** 是否处于「输入中但还没搜」——这时展示热词/联想而不是结果 */
  const browsing = !submitted;
  const showSuggestions = browsing && suggestions.length > 0;

  /** 有内容可展示时整块聚合区才出现（三个来源都空就不占一行标题位）。 */
  const hasHead = characterCards.length > 0 || tagCards.length > 0;

  return (
    <div className="relative flex h-full w-full flex-col overflow-hidden">
      {/* 顶栏：返回键 + 搜索框常驻（结果会滚，输入框不能跟着滚走） */}
      <div className="flex shrink-0 items-center gap-1.5 border-b border-separator/50 px-1.5 py-2 pr-3 narrow:gap-2">
        <GlassButton
          isIconOnly
          variant="tertiary"
          size="sm"
          onPress={onBack}
          aria-label={t("media_feed_page.back")}
          title={t("media_feed_page.back")}
          className="shrink-0 narrow:h-11 narrow:w-11"
        >
          <ChevronLeftIcon size={18} />
        </GlassButton>
        <form
          className="flex min-w-0 flex-1 items-center gap-2 narrow:gap-1.5 narrow:[&_button]:min-h-10"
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
              className="lg-field h-9 w-full min-w-0 rounded-xl pl-9 pr-3 text-sm text-foreground placeholder:text-muted/70 focus:outline-none focus:ring-2 focus:ring-primary/40 narrow:h-11"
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

            <div
              ref={scrollRef}
              className="min-h-0 flex-1 overflow-y-auto scroll-touch"
              onScroll={(event) => {
                scrollTopRef.current = event.currentTarget.scrollTop;
              }}
            >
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
                  {/*
                   * 聚合推荐区（`head`）。
                   *
                   * 这是搜索结果**顶部**那块「不只是帖子」的内容：搜「刻俄柏」
                   * 时官方客户端会先给一张干员卡（立绘 + 星级 + 子职业 + 详情
                   * 入口），再往下才是帖子列表。数据一直在响应的 `head` 里，
                   * 但早先前端只读了 `list`，于是整块功能等于不存在——用户看到
                   * 的就是「搜索的推荐没有实现」。
                   *
                   * 放在结果**上方**、且只在有结果时渲染：`head` 是为关键词服务
                   * 的补充信息，关键词没搜到东西时它也不该单独占一屏。
                   */}
                  {hasHead ? (
                    <div className="mb-3 flex flex-col gap-2">
                      {characterCards.length > 0 ? (
                        <div className="flex gap-2 overflow-x-auto pb-1 scroll-touch">
                          {characterCards.map((character) => {
                            const kv = character.characterKv;
                            return (
                              <button
                                key={character.id}
                                type="button"
                                onClick={() => {
                                  if (character.link) openInAppBrowser(character.link);
                                }}
                                title={character.name}
                                className="lg-material-flat relative flex w-64 shrink-0 flex-col justify-end overflow-hidden rounded-xl border border-separator/50 p-2.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
                              >
                                {/* 立绘横幅：铺满卡片当背景，文字压在下缘 */}
                                {kv?.url ? (
                                  <RemoteThumb
                                    src={kv.url}
                                    alt={character.name}
                                    className="absolute inset-0 h-full w-full object-cover opacity-70"
                                    fallbackClassName="absolute inset-0 h-full w-full"
                                  />
                                ) : null}
                                <span
                                  aria-hidden
                                  className="absolute inset-0 bg-gradient-to-t from-black/75 via-black/25 to-transparent"
                                />
                                <span className="relative flex flex-col gap-0.5">
                                  <span className="flex items-center gap-1.5">
                                    <span className="text-sm font-bold text-white">
                                      {character.name}
                                    </span>
                                    {character.subName ? (
                                      <span className="truncate text-[10px] text-white/70">
                                        {character.subName}
                                      </span>
                                    ) : null}
                                  </span>
                                  <span className="flex items-center gap-1.5 text-[10px] text-white/80">
                                    {/*
                                     * 星级用 ★ 重复绘制：抓包里是数字 0–6。
                                     * ⚠️ 必须夹到 `[0, 6]` —— `"★".repeat()`
                                     * 收到负数会抛 RangeError，收到大数会把
                                     * 卡片直接撑成一条。`|| 0` 兜住 `undefined`
                                     * （字段缺失时 JSON 里根本没有这个键）。
                                     *
                                     * 整串 ★ 对读屏器是噪音（会被逐字念成
                                     * 「星星星星星」），所以标 `aria-hidden`，
                                     * 星级改由紧跟其后的 `sr-only` 文本表达。
                                     */}
                                    <span aria-hidden>
                                      {"★".repeat(
                                        Math.max(
                                          0,
                                          Math.min(6, character.rarity || 0),
                                        ),
                                      )}
                                    </span>
                                    <span className="sr-only">
                                      {t("media_feed_page.search_rarity", {
                                        count: character.rarity || 0,
                                      })}
                                    </span>
                                    {character.subProfessionName ? (
                                      <span className="truncate">
                                        {character.subProfessionName}
                                      </span>
                                    ) : null}
                                  </span>
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      ) : null}

                      {tagCards.length > 0 ? (
                        <div className="flex flex-wrap gap-1.5">
                          {tagCards.map((card) => (
                            <button
                              key={card.tag.id}
                              type="button"
                              /* 点话题 = 用话题名再搜一次（与热词胶囊同一行为） */
                              onClick={() => void runSearch(card.tag.name)}
                              className="lg-control lg-glass-interactive inline-flex shrink-0 items-center gap-1 rounded-full border border-separator/70 px-2.5 py-1 text-[11px] font-medium text-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
                            >
                              <span className="text-primary">#</span>
                              {card.tag.name}
                            </button>
                          ))}
                        </div>
                      ) : null}
                    </div>
                  ) : null}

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
