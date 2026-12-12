import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { GlassButton } from "@/components/ui/glass";
import { EmptyState } from "@/components/ui/empty-state";
import { LoadingBlock } from "@/components/ui/loading-block";
import { RemoteThumb } from "@/components/ui/remote-thumb";
import { RefreshIcon } from "@/components/ui/app-icon";
import { FeedCard } from "@/components/feed/feed-card";
import { FeedViewHeader } from "@/components/feed/feed-view-header";
import { useCompactCount } from "@/hooks/useFeedFormat";
import { useSharedElementFlip } from "@/hooks/useSharedElementFlip";
import { useMasonryColumns } from "@/hooks/useMasonryColumns";
import { useMediaQuery } from "@/hooks/useMediaQuery";
import {
  fetchSklandUserCenter,
  fetchSklandUserItems,
  setSklandFeedCollect,
  setSklandFeedLike,
  setSklandUserFollow,
} from "@/utils/feedService";
import { coverAspect } from "@/utils/feedMedia";
import { cacheManager } from "@/utils/imageCacheManager";
import {
  FEED_GAME_LABEL_KEY,
  feedThumbnailUrl,
  toCount,
  type FeedEntry,
  type FeedUserCenter,
} from "@/types/feed";

/**
 * 作品列表每页条数。
 *
 * ⚠️ **必须是 10**：`GET /api/v2/user/item/list-v2` 传 20 会返回
 * HTTP 400 + `code=10001 参数错误`，作品列表整页全空（资料区正常，
 * 所以当时的表现正是「主页打开了但什么作品都没有」）。抓包
 * （`F:\catch1` seq 164/176）都是 `pageSize=10`；后端
 * `USER_ITEMS_PAGE_SIZE_MAX` 也会夹一道，这里同步写死。
 */
const USER_ITEMS_PAGE_SIZE = 10;
/** 触底提前量。弹窗内滚动，不需要整页那种 1.5 屏余量。 */
const LOAD_MORE_MARGIN = "600px";

export interface FeedUserProfileViewProps {
  /** 打开谁的首页 */
  authorId: string;
  /** 当前用于取凭据的森空岛账户 userId（**不是**被看的作者） */
  userId: string;
  onBack: () => void;
  /** 在主页里点开某条作品 —— 交给外层打开详情视图（压栈，返回回到本页） */
  onOpenEntry: (entry: FeedEntry, origin?: DOMRect | null) => void;
  /**
   * 打开动画的起点（被点头像的矩形，点击那一刻量好）。
   *
   * 主页里的大头像从卡片上那张小头像缩放而来；没有起点（直接进入）时
   * 退化成轻量淡入。
   */
  origin?: DOMRect | null;
}

/**
 * 作者主页（Liquid Glass 弹窗）。
 *
 * # 版面
 *
 * 与官方客户端的个人主页同构，但沿用应用自己的玻璃语言：
 * - 顶部背景图（`userInfo.background`，缺失时用主题色渐变兜底）；
 * - 背景之上是头像 + 昵称 + 创作者标签 + 简介；
 * - 一行计数（获赞 / 收藏 / 评论 / 关注 / 粉丝），数字走 `useCompactCount`；
 * - 右上「关注 / 已关注」—— 本次新增的写操作之一；
 * - 下方是作品瀑布流。
 *
 * # 为什么作品区复用 FeedCard
 *
 * 作者作品列表（`user/item/list-v2`）返回的条目结构与推荐流**完全一致**
 * （只多带 `game` / `cate` 两个内联引用），所以卡片、点赞、收藏、打开详情
 * 都能直接复用。自己再写一套「主页专用卡片」只会让两处样式慢慢漂移。
 *
 * # 点赞 / 收藏为什么也在这里实现
 *
 * 作品列表是**这个弹窗自己的数据**，与页面级列表不是同一份。若只把点击转发
 * 出去，主页里的点赞会对页面那份列表生效、而主页自己不变（用户看到「点了没
 * 反应」）。所以这里维护自己的乐观更新 + 回滚，用的是同一组 service 函数。
 */
export function FeedUserProfileView({
  authorId,
  userId,
  onBack,
  onOpenEntry,
  origin,
}: FeedUserProfileViewProps) {
  const { t } = useTranslation();
  const compact = useCompactCount();

  /*
   * 共享元素打开动画：大头像从卡片上那张小头像缩放而来。
   * 只把这套动画挂在大头像上（不是整页），因为用户的心理锚点是「那张脸」。
   */
  const avatarFlip = useSharedElementFlip(true, origin);

  const [center, setCenter] = useState<FeedUserCenter | null>(null);
  const [items, setItems] = useState<FeedEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [failed, setFailed] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  /** 本地关注状态（服务端快照回来后覆盖） */
  const [following, setFollowing] = useState(false);
  /** 关注请求进行中（防连点） */
  const [followBusy, setFollowBusy] = useState(false);
  /** 正在提交互动的那一条（禁用其按钮，防连点） */
  const [busyItemId, setBusyItemId] = useState<string | null>(null);

  const pageTokenRef = useRef("");
  const fetchInFlightRef = useRef(false);
  /** 会话栅栏：切换作者时丢弃上一次的迟到响应 */
  const sessionRef = useRef(0);
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  /**
   * 最新的 `loadMore` 引用：触底 observer 只建一次（不随 `loadMore` 换引用重建，
   * 否则滚动中重建会漏掉中间的 intersection 事件）。
   */
  const loadMoreRef = useRef<() => Promise<void>>(async () => {});

  /**
   * 拉主页 + 第一页作品。
   *
   * ⚠️ 只有 `authorId` / `userId` 变化时才重跑：点赞会更新 `items`（换新引用），
   * 若把 `items` 放进依赖，点个赞就会把整个主页重拉一遍、滚动位置也丢了。
   */
  const loadProfile = useCallback(async () => {
    const uid = authorId;
    if (!uid) return;
    sessionRef.current += 1;
    const seq = sessionRef.current;
    pageTokenRef.current = "";
    fetchInFlightRef.current = false;

    setLoading(true);
    setFailed(false);
    setHasMore(false);

    const [centerResult, itemsResult] = await Promise.all([
      fetchSklandUserCenter(userId, uid),
      fetchSklandUserItems({ userId, authorId: uid, pageSize: USER_ITEMS_PAGE_SIZE }),
    ]);
    // 期间又换了作者：这次结果作废
    if (seq !== sessionRef.current) return;

    if (!centerResult) {
      setCenter(null);
      setItems([]);
      setFailed(true);
      setLoading(false);
      return;
    }
    setCenter(centerResult);
    setFollowing(Boolean(centerResult.userInfo.relation?.follow));
    if (itemsResult) {
      setItems(itemsResult.list);
      setHasMore(itemsResult.hasMore);
      pageTokenRef.current = itemsResult.pageToken;
    } else {
      setItems([]);
    }
    setLoading(false);
  }, [authorId, userId]);

  useEffect(() => {
    void loadProfile();
  }, [loadProfile]);

  /**
   * 关闭或切换作者时清空。
   *
   * 只在 `authorId` 变成 `null` 时清 —— 否则关掉再打开同一个人会先闪一下
   * 上一位作者的资料。
   */
  useEffect(() => {
    if (authorId) return;
    setCenter(null);
    setItems([]);
    setFailed(false);
    setHasMore(false);
    setFollowing(false);
    pageTokenRef.current = "";
  }, [authorId]);

  /** 继续加载作品列表（沿用同一个不透明 `pageToken`）。 */
  const loadMore = useCallback(async () => {
    if (!authorId || fetchInFlightRef.current || !hasMore) return;
    fetchInFlightRef.current = true;
    const seq = sessionRef.current;
    setLoadingMore(true);

    const page = await fetchSklandUserItems({
      userId,
      authorId,
      pageToken: pageTokenRef.current,
      pageSize: USER_ITEMS_PAGE_SIZE,
    });

    if (seq !== sessionRef.current) {
      fetchInFlightRef.current = false;
      setLoadingMore(false);
      return;
    }
    if (page) {
      // 去重：服务端偶尔会重复塞同一条
      setItems((prev) => {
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
  }, [authorId, hasMore, userId]);
  loadMoreRef.current = loadMore;

  /** 触底自动加载作品。`items.length > 0` 是依赖：首屏为空时哨兵还没渲染。 */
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
  }, [items.length > 0, authorId]);

  /** 预热作品封面（与媒体推送页同样的 50ms 合并，避免逐条 setState）。 */
  useEffect(() => {
    if (items.length === 0) return;
    const timer = setTimeout(() => {
      cacheManager.prefetch(items.map((entry) => feedThumbnailUrl(entry.item)));
    }, 50);
    return () => clearTimeout(timer);
  }, [items]);

  /**
   * 关注 / 取关。
   *
   * 乐观更新：先翻转本地状态，失败再严格回滚。粉丝数同步 ±1 ——
   * `relation/change` 只回 `{code:0}`，不给新计数。
   */
  const handleToggleFollow = useCallback(async () => {
    if (!authorId || followBusy) return;
    const next = !following;

    /** 一把改「关注状态 + 粉丝数」的纯函数，成功/回滚都用它，避免两处算错。 */
    const apply = (value: boolean) => {
      setFollowing(value);
      setCenter((prev) => {
        if (!prev) return prev;
        const info = prev.userInfo;
        const fans = toCount(info.userRts?.fans);
        // 只有方向真的变了才动计数（重复点同一个方向不该 +1）
        const delta = info.relation?.follow === value ? 0 : value ? 1 : -1;
        return {
          ...prev,
          userInfo: {
            ...info,
            relation: { ...info.relation, follow: value },
            userRts: { ...info.userRts, fans: String(Math.max(0, fans + delta)) },
          },
        };
      });
    };

    setFollowBusy(true);
    apply(next);
    const ok = await setSklandUserFollow(userId, authorId, next);
    if (!ok) apply(!next);
    setFollowBusy(false);
  }, [authorId, followBusy, following, userId]);

  /**
   * 就地改作品列表里的一条（点赞 / 收藏乐观更新与回滚共用）。
   */
  const patchEntry = useCallback(
    (itemId: string, apply: (entry: FeedEntry) => FeedEntry) => {
      setItems((prev) =>
        prev.map((entry) => (entry.item.id === itemId ? apply(entry) : entry)),
      );
    },
    [],
  );

  /** 主页内点赞 / 取消点赞（乐观更新，失败严格回滚）。 */
  const handleToggleLike = useCallback(
    async (entry: FeedEntry) => {
      const itemId = entry.item.id;
      if (busyItemId || !authorId) return;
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
    [authorId, busyItemId, patchEntry, userId],
  );

  /** 主页内收藏 / 取消收藏（同 [`handleToggleLike`]）。 */
  const handleToggleCollect = useCallback(
    async (entry: FeedEntry) => {
      const itemId = entry.item.id;
      if (busyItemId || !authorId) return;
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
    [authorId, busyItemId, patchEntry, userId],
  );

  /* ---------- 瀑布流分列 ---------- */
  const isLg = useMediaQuery("(min-width: 1100px)");
  const isSm = useMediaQuery("(min-width: 640px)");
  /** 主页是整窗页面：宽屏 4 列、中屏 3 列、窄屏 2 列（与推流页同款断点） */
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

  const info = center?.userInfo;
  const author = info?.user;
  /** 有等级（>0）的游戏才展示，抓包里 `Lv0` 是「没玩过」 */
  const gameLevels = (author?.scoreInfoList ?? []).filter(
    (score) => score.level > 0,
  );

  return (
    <div className="relative flex h-full w-full flex-col overflow-hidden">
      {/*
       * 顶栏：悬浮在背景图上（视频帖同款做法），背景一直延伸到窗口顶部。
       * 常驻的灰色条会把背景图切成两截，观感像是「页面坏了」。
       *
       * ⚠️ 遮罩自己 `pointer-events-none`（否则这条渐变压暗层会把整条
       * 48px 高度的画面变成死区，底下背景图与内容的滚动都被挡住），但
       * **顶栏那一行必须单独恢复 `pointer-events-auto`**：该属性会继承，
       * 整条设成 `none` 时返回键连 `click` 都收不到 —— 用户看到的就是
       * 「返回键点了没反应」。代价是这一条横带不参与滚轮穿透，与视频帖
       * 悬浮顶栏（同样整条实体）保持一致。
       */}
      <div className="pointer-events-none absolute inset-x-0 top-0 z-10 bg-gradient-to-b from-black/45 to-transparent">
        <div className="pointer-events-auto">
          <FeedViewHeader
            tone="onMedia"
            title={author?.nickname || t("media_feed_page.profile_title")}
            onBack={onBack}
          />
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto scroll-touch">
        {loading ? (
          <LoadingBlock
            label={t("media_feed_page.loading_profile")}
            minHeight={320}
          />
        ) : failed || !info ? (
          <EmptyState
            title={t("media_feed_page.load_failed")}
            description={t("media_feed_page.load_failed_desc")}
            action={
              <GlassButton size="sm" onPress={() => void loadProfile()}>
                {t("media_feed_page.retry")}
              </GlassButton>
            }
          />
        ) : (
          <>
            {/* ---------- 顶部资料区 ---------- */}
            {/*
             * 版面对齐官方客户端：
             * - 背景图高一些（240px 档），头部信息**不压**在图上而是叠在图的下缘
             *   （头像一半探进图里，昵称/简介在图外），文字永远在实底上，不依赖渐变可读性；
             * - 统计行用「数字 + 标签」竖排对齐，中间细分隔线，而不是一行小字挤在一起。
             */}
            <div className="relative">
              {/* 背景图：缺失时退回主题色渐变（纯黑在浅色主题下像加载失败） */}
              {info.background?.url ? (
                <RemoteThumb
                  src={info.background.url}
                  alt=""
                  className="h-52 w-full object-cover sm:h-60 wide:h-72"
                  fallbackClassName="h-52 w-full sm:h-60 wide:h-72"
                />
              ) : (
                <div
                  aria-hidden
                  className="h-52 w-full bg-gradient-to-br from-primary/40 via-primary/15 to-transparent sm:h-60 wide:h-72"
                />
              )}

              {/* 头像行：一半压进背景图，一半落在实底上（官方客户端的构图） */}
              <div className="relative -mt-12 flex items-end gap-4 px-4 pb-3 sm:-mt-14 wide:-mt-16 wide:px-8">
                {/*
                 * 大头像是共享元素动画的载体：从卡片上那张小头像缩放而来。
                 * 包一层 div 是因为 RemoteThumb 自己会渲染 <img> 或占位块，
                 * 两种形态的 transform 都不能被外层覆盖。
                 */}
                <div
                  ref={avatarFlip.targetRef as React.Ref<HTMLDivElement>}
                  className={[
                    "shrink-0",
                    avatarFlip.style ? "flip-in-shared" : "flip-in-fallback",
                  ].join(" ")}
                  style={avatarFlip.style}
                >
                  <RemoteThumb
                    src={author?.avatar}
                    alt={author?.nickname ?? ""}
                    className="h-24 w-24 shrink-0 rounded-2xl border-[3px] border-surface shadow-lg wide:h-28 wide:w-28"
                    fallbackClassName="h-24 w-24 shrink-0 rounded-2xl border-[3px] border-surface wide:h-28 wide:w-28"
                  />
                </div>

                {/* 关注按钮贴着头像右侧、垂直对齐头像中线 */}
                <GlassButton
                  size="sm"
                  variant={following ? "secondary" : "primary"}
                  isDisabled={followBusy}
                  className="mb-1 shrink-0"
                  onPress={() => void handleToggleFollow()}
                >
                  {following
                    ? t("media_feed_page.following")
                    : t("media_feed_page.follow")}
                </GlassButton>
              </div>

              {/* 昵称 / 标签 / 简介：头像下方的实底区 */}
              <div className="flex flex-col gap-1.5 px-4 pb-3 wide:px-8">
                <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                  <p className="truncate text-xl font-bold text-foreground wide:text-2xl">
                    {author?.nickname}
                  </p>
                  {/* 创作者标签（COSER / 攻略作者…）：同一套 lg-tag 胶囊 */}
                  {(author?.creatorIdentifiers ?? []).map((tag) => (
                    <span
                      key={tag.id}
                      className="lg-tag inline-flex shrink-0 items-center whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium"
                      title={tag.description}
                    >
                      {tag.name}
                    </span>
                  ))}
                  {author?.isCreator && (author?.creatorIdentifiers ?? []).length === 0 ? (
                    <span className="shrink-0 rounded-full bg-primary/15 px-2 py-0.5 text-[11px] font-semibold text-primary">
                      {t("media_feed_page.creator_badge")}
                    </span>
                  ) : null}
                </div>
                {author?.profile ? (
                  <p className="max-w-2xl whitespace-pre-wrap text-sm leading-relaxed text-foreground/80">
                    {author.profile}
                  </p>
                ) : null}
                <p className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-muted/80">
                  {author?.latestIpLocation ? (
                    <span>
                      {t("media_feed_page.ip_location", {
                        location: author.latestIpLocation,
                      })}
                    </span>
                  ) : null}
                  {author?.hgId ? <span>HG {author.hgId}</span> : null}
                </p>

                {/*
                 * 游戏等级：图标 + 名称 + Lv 徽标。
                 * 只有 Lv>0 才出现（抓包里 Lv0 是「没玩过」）。
                 */}
                {gameLevels.length > 0 ? (
                  <div className="mt-1 flex flex-wrap items-center gap-2">
                    {gameLevels.map((score) => (
                      <span
                        key={score.gameId}
                        className="lg-tag inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-1 text-[11px]"
                        title={score.gameName}
                      >
                        {score.iconUrl ? (
                          <RemoteThumb
                            src={score.iconUrl}
                            alt={score.gameName}
                            className="h-4 w-4 rounded-[4px]"
                            fallbackClassName="h-4 w-4 rounded-[4px]"
                          />
                        ) : null}
                        <span className="font-medium">{score.gameName}</span>
                        <span className="font-semibold text-foreground">
                          Lv.{score.level}
                        </span>
                      </span>
                    ))}
                  </div>
                ) : null}
              </div>

              {/*
               * 统计行：数字上、标签下（官方构图），中间竖分隔线隔开。
               * 全宽 + 底部描边，视觉上把「资料区」与「作品区」分开。
               *
               * ⚠️ 故意不放「作品」：`userRts.pub` 对官方号和普通号**都是 0**
               * （抓包 seq 162/175 与今日实测 uid=107 均如此），放上去就是
               * 一眼假的「0 作品」。真实数量接口不给，只能翻页探。
               */}
              <div className="border-b border-separator/60 px-4 pb-3 wide:px-8">
                <div className="flex items-stretch gap-0 overflow-x-auto">
                  {(
                    [
                      ["liked", "media_feed_page.stat_likes"],
                      ["collect", "media_feed_page.stat_collects"],
                      ["comment", "media_feed_page.stat_comments"],
                      ["follow", "media_feed_page.stat_following"],
                      ["fans", "media_feed_page.stat_fans"],
                    ] as const
                  ).map(([key, labelKey], index) => (
                    <div
                      key={key}
                      className={[
                        "flex min-w-14 flex-col items-center gap-0.5 px-3",
                        index > 0 ? "border-l border-separator/50" : "",
                      ].join(" ")}
                    >
                      <span className="text-base font-bold tabular-nums text-foreground">
                        {compact(info.userRts?.[key] ?? "0")}
                      </span>
                      <span className="whitespace-nowrap text-[11px] text-muted">
                        {t(labelKey)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            {/* ---------- 作品 ---------- */}
            <div className="px-4 pt-4 wide:px-8">
              <div className="mb-3 flex items-center justify-between gap-2">
                <p className="text-sm font-semibold text-foreground">
                  {t("media_feed_page.profile_items")}
                  {/*
                   * ⚠️ 不显示「共 N 条」：`userRts.pub`（服务端字段名）对**官方账号
                   * 和普通账号都不可靠** —— 实测老黄酥糖（10+ 作品）与官方号
                   * 朝陇山（几十条）的抓包/响应里 `pub` 都是 0。真实数量
                   * `user/item/list-v2` 不给，只能靠 hasMore 翻页。
                   */}
                </p>
                <GlassButton
                  size="sm"
                  variant="ghost"
                  isDisabled={loadingMore || !hasMore}
                  onPress={() => void loadMore()}
                >
                  <RefreshIcon
                    className={
                      loadingMore ? "lg-spin h-3.5 w-3.5" : "h-3.5 w-3.5"
                    }
                  />
                  {t("media_feed_page.load_more")}
                </GlassButton>
              </div>

              {items.length === 0 ? (
                <p className="py-10 text-center text-xs text-muted">
                  {t("media_feed_page.profile_no_items")}
                </p>
              ) : (
                <>
                  <div className={`grid items-start gap-3 ${gridClass}`}>
                    {columns.map((column, columnIndex) => (
                      <div
                        key={columnIndex}
                        className="flex min-w-0 flex-col gap-3"
                      >
                        {column.map((item) => (
                          <FeedCard
                            key={item.key}
                            entry={item.entry}
                            gameLabel={gameLabel(item.entry.item.gameId)}
                            busy={busyItemId === item.entry.item.id}
                            onToggleLike={handleToggleLike}
                            onToggleCollect={handleToggleCollect}
                            /*
                             * 压栈而不是「关主页再开详情」：主页是页面不是弹窗，
                             * 两层可以同时存在于栈里，返回键会回到这张主页。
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
                  ) : null}
                </>
              )}
            </div>
            <div className="h-6" />
          </>
        )}
      </div>
    </div>
  );
}
