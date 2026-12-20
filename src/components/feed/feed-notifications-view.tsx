import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { EmptyState } from "@/components/ui/empty-state";
import { LoadingBlock } from "@/components/ui/loading-block";
import { RemoteThumb } from "@/components/ui/remote-thumb";
import { CommentIcon, RefreshIcon } from "@/components/ui/app-icon";
import { BellIcon, BookmarkIcon, HeartIcon, UsersIcon } from "@/components/icons";
import { FeedSegmented } from "@/components/feed/feed-segmented";
import { FeedViewHeader } from "@/components/feed/feed-view-header";
import { useCompactCount, useRelativeTime } from "@/hooks/useFeedFormat";
import {
  fetchSklandNotificationActivities,
  fetchSklandUnreadLatest,
} from "@/utils/feedService";
import { logError } from "@/utils/logger";
import { sklandArticleId } from "@/utils/textLinks";
import {
  FEED_GAME_LABEL_KEY,
  toCount,
  type FeedUnreadBucket,
  type FeedNotificationActivity,
  type FeedUnreadCount,
  type FeedUnreadMessage,
} from "@/types/feed";

/** 活动中心每页条数（抓包实测 20，后端 `NOTIFICATION_PAGE_SIZE_MAX` 也夹到 20）。 */
const ACTIVITY_PAGE_SIZE = 20;
/** 触底提前量：与作者主页一致（整窗视图里滚动，600px 足够宽裕）。 */
const LOAD_MORE_MARGIN = "600px";

/** 活动中心的分段：全部 / 各游戏 */
const ACTIVITY_GAMES = [0, 1, 2, 3] as const;

/**
 * 「最新消息」分组与 `FeedUnreadCount` 字段的对应关系，以及各自的文案 key。
 *
 * 顺序 = 展示顺序：系统消息 → 创作消息 → 活动 → 资讯 → 收益。
 * （资讯与活动在抓包里经常是同一个 `id` 的两份拷贝 —— 见下面的去重。）
 */
const UNREAD_BUCKETS = [
  { key: "system", field: "systemMessageUnreadCount", labelKey: "notifications_bucket_system" },
  { key: "creator", field: "creatorMessageCount", labelKey: "notifications_bucket_creator" },
  {
    key: "activity",
    field: "notificationActivityUnreadCount",
    labelKey: "notifications_bucket_activity",
  },
  {
    key: "news",
    field: "notificationNewsCenterUnreadCount",
    labelKey: "notifications_bucket_news",
  },
  { key: "income", field: "incomeMessageUnreadCount", labelKey: "notifications_bucket_income" },
  {
    key: "notification",
    field: "notificationUnreadCount",
    labelKey: "notifications_bucket_notification",
  },
] as const satisfies ReadonlyArray<{
  key: string;
  field: keyof FeedUnreadCount;
  labelKey: string;
}>;

type Tab = "interactions" | "activity";

export interface FeedNotificationsViewProps {
  /** 取凭据用的森空岛账户 userId */
  userId: string;
  onBack: () => void;
  /**
   * 点活动卡片 → 打开对应内容。
   *
   * 活动里的 `link` 是 `skland://detail?id=<itemId>` 或 `skland://web?url=...`。
   * 前者要把 id 换成完整条目才能打开详情，那一步是异步的 —— 所以允许实现
   * 返回 Promise（本组件不等待，跳转结果由实现方负责）。
   */
  onOpenLink: (link: string) => void | Promise<void>;
}

/**
 * 消息中心（互动提醒 + 活动中心）。
 *
 * # 为什么是整窗视图
 *
 * 与详情 / 搜索 / 作者主页同一套语言：整窗、左上角返回键、自己管滚动。
 * 消息中心本质上是「进入一个页面看列表」，弹窗会把列表压进一个框里。
 *
 * # 为什么拆成两段而不是一长条
 *
 * 抓包（`F:\catch2` seq 309/311）显示这两类数据**来自完全不同的接口与结构**：
 * - 互动提醒：`unread/latest` 给的是**计数**（liked / collected / replied /
 *   fans / at），没有列表、没有分页，点进去是各自的消息页（本应用未实现）；
 * - 活动中心：`notification/activity/list` 给的是**可翻页的列表**，每条带
 *   运营账号与封面。
 *
 * 硬塞进一个列表只会让「一张卡片上既有数字又有消息」的四不像。用分段胶囊
 * 切换，两段各自用最合适的形式：上面是统计小卡，下面是消息流。
 *
 * # 角标数字为什么只在互动段
 *
 * 顶部按钮上的未读角标（`media-feed.tsx`）只显示一个总数。在这里展开时，
 * 互动段给**分项数字**（用户想看「谁点了赞」就得知道有几条），活动段给
 * **列表**（用户想看的是内容本身）。数字与内容不重复展示。
 */
export function FeedNotificationsView({
  userId,
  onBack,
  onOpenLink,
}: FeedNotificationsViewProps) {
  const { t } = useTranslation();
  const compact = useCompactCount();
  const relative = useRelativeTime();

  const [tab, setTab] = useState<Tab>("interactions");

  /* ---------- 互动提醒（计数） ---------- */
  const [unread, setUnread] = useState<FeedUnreadCount | null>(null);
  const [unreadLoading, setUnreadLoading] = useState(false);
  const [unreadFailed, setUnreadFailed] = useState(false);

  /* ---------- 活动中心（列表） ---------- */
  const [gameId, setGameId] = useState<number>(0);
  const [activities, setActivities] = useState<FeedNotificationActivity[]>([]);
  const [activityLoading, setActivityLoading] = useState(false);
  const [activityLoadingMore, setActivityLoadingMore] = useState(false);
  const [activityFailed, setActivityFailed] = useState(false);
  const [activityHasMore, setActivityHasMore] = useState(false);

  const activityTokenRef = useRef("");
  const activityInFlightRef = useRef(false);
  /** 会话栅栏：切游戏/重载时丢弃上一次的迟到响应 */
  const activitySessionRef = useRef(0);
  /**
   * 未读请求的会话栅栏。
   *
   * 与 [`activitySessionRef`] 分开：两者请求不同端点、不同时机（活动段只在
   * 切过去时拉），共用一个计数器会让刷新活动列表把未读的序号顶掉。
   *
   * ⚠️ 没有它会串号：切换账户时 A 的慢响应可能晚于 B 落地，消息中心就显示
   * 成上一个账号的未读与「最新消息」—— 那些是别人的私信标题。
   */
  const unreadSessionRef = useRef(0);
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const loadMoreRef = useRef<() => Promise<void>>(async () => {});

  /**
   * 拉未读计数（含每个分组的最新一条）。
   *
   * 用 `latest` 而不是 `count`：互动段的数字两者都有，但 `latest` 额外带着
   * 系统消息 / 通知的最新一条，未来要在这个页面里展开「最新消息」时不必
   * 再发一次请求。两个接口同构，代价一样。
   */
  const loadUnread = useCallback(async () => {
    if (!userId) return;
    unreadSessionRef.current += 1;
    const seq = unreadSessionRef.current;
    setUnreadLoading(true);
    setUnreadFailed(false);
    const result = await fetchSklandUnreadLatest(userId);
    // 期间切了账户：这次结果属于上一个账号，整个丢弃（含失败分支）
    if (seq !== unreadSessionRef.current) return;
    if (!result) {
      setUnread(null);
      setUnreadFailed(true);
      setUnreadLoading(false);
      return;
    }
    setUnread(result);
    setUnreadLoading(false);
  }, [userId]);

  useEffect(() => {
    void loadUnread();
  }, [loadUnread]);

  /**
   * 拉活动中心第一页。
   *
   * `gameId = 0`（全部）时**不传** `gameId` 参数 —— 抓包里「全部」这个请求
   * 本来就没有该参数，硬塞一个 0 会走进后端的分支判断（有 gameId 时才拼）。
   */
  const loadActivities = useCallback(async () => {
    if (!userId) return;
    activitySessionRef.current += 1;
    const seq = activitySessionRef.current;
    activityTokenRef.current = "";
    activityInFlightRef.current = false;

    setActivityLoading(true);
    setActivityFailed(false);
    setActivityHasMore(false);

    const page = await fetchSklandNotificationActivities({
      userId,
      gameId: gameId === 0 ? undefined : gameId,
      pageSize: ACTIVITY_PAGE_SIZE,
    });
    if (seq !== activitySessionRef.current) return;

    if (!page) {
      setActivities([]);
      setActivityFailed(true);
      setActivityLoading(false);
      return;
    }
    setActivities(page.list);
    setActivityHasMore(page.hasMore);
    activityTokenRef.current = page.pageToken;
    setActivityLoading(false);
  }, [gameId, userId]);

  /**
   * 只在**需要时**才拉活动第一页：
   * - 切到活动段且还没拉过（`tab === "activity"` 才算，默认落在互动段）；
   * - 换了游戏筛选（`gameId` 变了，旧列表已不属于这个筛选）。
   *
   * 用 `userId:gameId` 当「已加载」的标记，而不是每次 `tab` 变化都重拉 ——
   * 否则在「互动 / 活动」之间来回切会把已经翻了几页的列表清空重来。
   * 想强制刷新有顶部的刷新按钮。
   */
  const activityLoadedKeyRef = useRef("");
  useEffect(() => {
    if (tab !== "activity") return;
    const key = `${userId}:${gameId}`;
    if (activityLoadedKeyRef.current === key) return;
    activityLoadedKeyRef.current = key;
    void loadActivities();
  }, [gameId, loadActivities, tab, userId]);

  const loadMore = useCallback(async () => {
    if (!userId || activityInFlightRef.current || !activityHasMore) return;
    activityInFlightRef.current = true;
    const seq = activitySessionRef.current;
    setActivityLoadingMore(true);

    const page = await fetchSklandNotificationActivities({
      userId,
      gameId: gameId === 0 ? undefined : gameId,
      pageToken: activityTokenRef.current,
      pageSize: ACTIVITY_PAGE_SIZE,
    });
    if (seq !== activitySessionRef.current) {
      activityInFlightRef.current = false;
      setActivityLoadingMore(false);
      return;
    }
    if (page) {
      setActivities((prev) => {
        // 去重：服务端偶尔重复塞同一条通知
        const known = new Set(prev.map((entry) => entry.notification.id));
        return [
          ...prev,
          ...page.list.filter((entry) => !known.has(entry.notification.id)),
        ];
      });
      setActivityHasMore(page.hasMore);
      activityTokenRef.current = page.pageToken;
    } else {
      setActivityHasMore(false);
    }
    setActivityLoadingMore(false);
    activityInFlightRef.current = false;
  }, [activityHasMore, gameId, userId]);
  loadMoreRef.current = loadMore;

  /** 触底自动翻页（只在活动段有哨兵）。 */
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
  }, [activities.length > 0, tab]);

  /* ---------- 互动提醒的几张统计卡 ---------- */
  const interactionCards = useMemo(() => {
    if (!unread) return [];
    const liked = toCount(unread.reminderUnreadCount.liked);
    const collected = toCount(unread.reminderUnreadCount.collected);
    const replied = toCount(unread.reminderUnreadCount.replied);
    const fans = toCount(unread.relationUnreadCount.fans);
    const at = toCount(unread.atUnreadCount.at);

    return [
      {
        key: "liked",
        icon: <HeartIcon size={16} aria-hidden />,
        label: t("media_feed_page.notifications_liked"),
        value: liked,
      },
      {
        key: "collected",
        icon: <BookmarkIcon size={16} aria-hidden />,
        label: t("media_feed_page.notifications_collected"),
        value: collected,
      },
      {
        key: "replied",
        icon: <CommentIcon size={16} aria-hidden />,
        label: t("media_feed_page.notifications_replied"),
        value: replied,
      },
      {
        key: "fans",
        icon: <UsersIcon size={16} aria-hidden />,
        label: t("media_feed_page.notifications_fans"),
        value: fans,
      },
      {
        key: "at",
        icon: <BellIcon size={16} aria-hidden />,
        label: t("media_feed_page.notifications_at"),
        value: at,
      },
    ];
  }, [t, unread]);

  const interactionTotal = interactionCards.reduce(
    (sum, card) => sum + card.value,
    0,
  );

  /**
   * 把各分组的 `latestMessage` 摊平成一张「最新消息」列表。
   *
   * # 为什么要去重
   *
   * 抓包（seq 309）里 `notificationUnreadCount` 与
   * `notificationNewsCenterUnreadCount` 是**同一条消息**（`id` 都是 `"1149"`，
   * 标题都是「影拓丰碑：暴君武装」）。不去重就是同一张卡并排出现两次，看起来
   * 像是渲染 bug。
   *
   * # 为什么要看 `hasMore`
   *
   * `hasMore` 是「这一组还有更多未读」的唯一信号 —— 分组本身不带条数。
   * 有 `hasMore` 但没有 `latestMessage`（接口细节变化）时仍然给一行占位，
   * 而不是让整组静默消失。
   */
  const latestMessages = useMemo(() => {
    if (!unread) return [];
    const seen = new Set<string>();
    const rows: {
      key: string;
      labelKey: string;
      message: FeedUnreadMessage;
    }[] = [];
    for (const bucket of UNREAD_BUCKETS) {
      const value = unread[bucket.field] as FeedUnreadBucket | undefined;
      const message = value?.latestMessage;
      if (!message) continue;
      /* 同一条消息同时出现在多个分组：只留第一次（按 UNREAD_BUCKETS 的顺序） */
      if (seen.has(message.id)) continue;
      seen.add(message.id);
      rows.push({
        key: `${bucket.key}-${message.id}`,
        labelKey: bucket.labelKey,
        message,
      });
    }
    return rows;
  }, [unread]);

  const gameOptions = useMemo(
    () =>
      ACTIVITY_GAMES.map((id) => {
        const key = FEED_GAME_LABEL_KEY[id];
        return {
          value: id,
          label: key ? t(key) : String(id),
        };
      }),
    [t],
  );

  const tabOptions = useMemo(
    () => [
      { value: "interactions" as const, label: t("media_feed_page.notifications_interactions") },
      { value: "activity" as const, label: t("media_feed_page.notifications_activity") },
    ],
    [t],
  );

  /** 活动时间窗（有开始/结束时间才显示，例如「12-01 ~ 12-20」） */
  const activityWindow = useCallback((entry: FeedNotificationActivity) => {
    const message = entry.notification;
    const start = toCount(message.activityStartAtTs);
    const end = toCount(message.activityEndAtTs);
    if (!start || !end) return "";
    const format = (seconds: number) => {
      const date = new Date(seconds * 1000);
      const month = String(date.getMonth() + 1).padStart(2, "0");
      const day = String(date.getDate()).padStart(2, "0");
      return `${month}-${day}`;
    };
    return `${format(start)} ~ ${format(end)}`;
  }, []);

  return (
    <div className="relative flex h-full w-full flex-col overflow-hidden">
      <FeedViewHeader
        title={t("media_feed_page.notifications_title")}
        onBack={onBack}
        actions={
          <button
            type="button"
            onClick={() => {
              if (tab === "interactions") {
                void loadUnread();
              } else {
                void loadActivities();
              }
            }}
            aria-label={t("media_feed_page.refresh")}
            title={t("media_feed_page.refresh")}
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
          >
            <RefreshIcon
              className={
                tab === "interactions"
                  ? unreadLoading
                    ? "lg-spin h-4 w-4"
                    : "h-4 w-4"
                  : activityLoading
                    ? "lg-spin h-4 w-4"
                    : "h-4 w-4"
              }
            />
          </button>
        }
      />

      {/* 分段：互动提醒 / 活动中心 */}
      <div className="shrink-0 px-3 pt-2 wide:px-6">
        <FeedSegmented
          ariaLabel={t("media_feed_page.notifications_title")}
          options={tabOptions}
          value={tab}
          onChange={setTab}
        />
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto scroll-touch px-3 py-3 wide:px-6">
        {tab === "interactions" ? (
          unreadLoading && !unread ? (
            <LoadingBlock
              label={t("media_feed_page.loading")}
              minHeight={240}
            />
          ) : unreadFailed || !unread ? (
            <EmptyState
              title={t("media_feed_page.load_failed")}
              description={t("media_feed_page.load_failed_desc")}
              minHeight={240}
            />
          ) : interactionTotal === 0 && latestMessages.length === 0 ? (
            /*
             * ⚠️ 判空必须**两个条件都成立**。
             *
             * 原来只看 `interactionTotal === 0` —— 而服务端的互动计数常年是
             * 全 0（新账号没有赞/收藏/回复），于是整页显示「暂时没有新消息」，
             * 哪怕系统消息和活动通知里明明有新内容。用户的反馈「消息中心空白
             * 没有获取到消息」就是这么来的。
             */
            <EmptyState
              icon={<BellIcon />}
              title={t("media_feed_page.notifications_empty")}
              description={t("media_feed_page.notifications_empty_desc")}
              minHeight={240}
            />
          ) : (
            <div className="flex flex-col gap-3">
              {/*
               * 最新消息排在最上面。
               *
               * 这是用户打开消息中心**真正想看**的东西；下面的互动统计在多数
               * 账号上是五个 0，放在首屏等于拿一屏「暂无」挡在内容前面。
               */}
              {latestMessages.length > 0 ? (
                <div className="flex flex-col gap-1.5">
                  <p className="text-xs font-semibold text-muted">
                    {t("media_feed_page.notifications_latest")}
                  </p>
                  <ul className="flex flex-col gap-2">
                    {latestMessages.map((row) => {
                      const message = row.message;
                      const cover = message.cover?.url ?? "";
                      const link = message.link || message.buttonLink || "";
                      const hasLink = Boolean(parseNotificationLink(link));
                      return (
                        <li key={row.key}>
                          <button
                            type="button"
                            /*
                             * 无法识别的深链（例如 `skland://rn?moduleName=...`
                             * 这类站内功能页）仍然渲染成卡片但禁用 —— 布局一致，
                             * 但不会给用户一个点了没反应的控件。
                             */
                            disabled={!hasLink}
                            onClick={() => {
                              if (hasLink) void onOpenLink(link);
                            }}
                            className={[
                              "lg-material-flat flex w-full items-stretch gap-3 overflow-hidden rounded-xl border border-separator/50 p-2.5 text-left",
                              "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50",
                              "[transition:background-color_var(--lg-dur-fast)_var(--lg-ease-standard)]",
                              hasLink ? "hover:border-separator" : "opacity-90",
                            ].join(" ")}
                          >
                            {cover ? (
                              <RemoteThumb
                                src={cover}
                                alt=""
                                className="h-16 w-24 shrink-0 rounded-lg object-cover"
                                fallbackClassName="h-16 w-24 shrink-0 rounded-lg"
                              />
                            ) : (
                              /* 无封面（系统消息之类）：用分类图标补位，不留空洞 */
                              <span
                                aria-hidden
                                className="flex h-16 w-16 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary"
                              >
                                <BellIcon size={20} />
                              </span>
                            )}

                            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                              <span className="text-[10px] font-semibold uppercase tracking-wide text-primary">
                                {t(`media_feed_page.${row.labelKey}`)}
                              </span>
                              <p className="line-clamp-1 text-[13px] font-semibold text-foreground">
                                {message.title}
                              </p>
                              <p className="line-clamp-2 text-[11px] leading-snug text-muted">
                                {message.content}
                              </p>
                              <span className="mt-auto flex flex-wrap items-center gap-x-2 text-[10px] text-muted/70">
                                {message.buttonName ? (
                                  <span className="truncate">
                                    {message.buttonName}
                                  </span>
                                ) : null}
                                {message.createdAtTs ? (
                                  <span>{relative(message.createdAtTs)}</span>
                                ) : null}
                              </span>
                            </div>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              ) : null}

              {/*
               * 统计小卡：两列（窄屏）/ 五列（桌面）。
               *
               * 互动全 0 时不渲染 —— 五张「暂无」卡片不传递任何信息，只会让
               * 页面显得是空的（这正是用户报的那个「空白」）。
               *
               * 用 `lg-material-flat` 而不是玻璃：这里是**网格里可能有很多个**
               * 的容器（5 个现在够少，但数量随接口变），无模糊变体的观感几乎
               * 一样，却省掉一层 `backdrop-filter`。见 globals.css 该类的注释。
               */}
              {interactionTotal > 0 ? (
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
                  {interactionCards.map((card) => (
                    <div
                      key={card.key}
                      className="lg-material-flat flex flex-col gap-1 rounded-xl border border-separator/50 p-3"
                    >
                      <span className="flex items-center gap-1.5 text-[11px] text-muted">
                        {card.icon}
                        {card.label}
                      </span>
                      <span className="text-xl font-bold tabular-nums text-foreground">
                        {compact(String(card.value))}
                      </span>
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
          )
        ) : (
          <>
            {/* 游戏筛选：不传 = 全部 */}
            <FeedSegmented
              ariaLabel={t("media_feed_page.notifications_game_filter")}
              options={gameOptions}
              value={gameId}
              onChange={setGameId}
              className="mb-3"
            />

            {activityLoading && activities.length === 0 ? (
              <LoadingBlock
                label={t("media_feed_page.loading")}
                minHeight={240}
              />
            ) : activityFailed ? (
              <EmptyState
                title={t("media_feed_page.load_failed")}
                description={t("media_feed_page.load_failed_desc")}
                minHeight={240}
              />
            ) : activities.length === 0 ? (
              <EmptyState
                icon={<BellIcon />}
                title={t("media_feed_page.notifications_empty")}
                description={t("media_feed_page.notifications_empty_desc")}
                minHeight={240}
              />
            ) : (
              <>
                <ul className="flex flex-col gap-2">
                  {activities.map((entry) => {
                    const message = entry.notification;
                    const cover = message.cover?.url ?? "";
                    /* 别叫 `window`：那会遮蔽全局对象，读到 `window` 时容易看错 */
                    const timeWindow = activityWindow(entry);
                    const link = message.link || message.buttonLink || "";
                    return (
                      <li key={`${entry.assistant.id}-${message.id}`}>
                        <button
                          type="button"
                          /*
                           * 没有可跳转链接时**仍然渲染成按钮但禁用**：布局
                           * 一致（都是同一张卡片），但不会给用户一个点了没
                           * 反应的控件。
                           */
                          disabled={!link}
                          onClick={() => {
                            if (link) void onOpenLink(link);
                          }}
                          className={[
                            "lg-material-flat flex w-full items-stretch gap-3 overflow-hidden rounded-xl border border-separator/50 p-2.5 text-left",
                            "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50",
                            "[transition:background-color_var(--lg-dur-fast)_var(--lg-ease-standard)]",
                            link ? "hover:border-separator" : "opacity-90",
                          ].join(" ")}
                        >
                          {cover ? (
                            <RemoteThumb
                              src={cover}
                              alt=""
                              className="h-16 w-24 shrink-0 rounded-lg object-cover"
                              fallbackClassName="h-16 w-24 shrink-0 rounded-lg"
                            />
                          ) : (
                            /* 无封面（系统消息之类）：用运营账号头像补位，不留空洞 */
                            <RemoteThumb
                              src={entry.assistant.avatarUrl}
                              alt={entry.assistant.nickname}
                              className="h-16 w-16 shrink-0 rounded-lg object-cover"
                              fallbackClassName="h-16 w-16 shrink-0 rounded-lg"
                            />
                          )}

                          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                            <p className="line-clamp-1 text-[13px] font-semibold text-foreground">
                              {message.title}
                            </p>
                            <p className="line-clamp-2 text-[11px] leading-snug text-muted">
                              {message.content}
                            </p>
                            <span className="mt-auto flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10px] text-muted/70">
                              <span className="truncate">
                                {entry.assistant.nickname}
                              </span>
                              {timeWindow ? <span>{timeWindow}</span> : null}
                              {message.createdAtTs ? (
                                <span>{relative(message.createdAtTs)}</span>
                              ) : null}
                            </span>
                          </div>
                        </button>
                      </li>
                    );
                  })}
                </ul>

                <div ref={sentinelRef} className="h-6" />
                {activityLoadingMore ? (
                  <p className="pb-4 text-center text-xs text-muted">
                    {t("media_feed_page.loading_more")}
                  </p>
                ) : !activityHasMore ? (
                  <p className="pb-4 text-center text-xs text-muted/70">
                    {t("media_feed_page.no_more")}
                  </p>
                ) : null}
              </>
            )}
          </>
        )}
      </div>
    </div>
  );
}

/**
 * 把活动/通知里的 `link` 归一化成「本应用能打开的形态」。
 *
 * 抓包里三类：
 * - `skland://detail?id=6563603` → 内容是社区帖子，可映射到本应用详情视图；
 * - `skland://web?url=https%3A%2F%2F...` → 网页，只能交给浏览器。
 * - `skland://rn?moduleName=Toolbox&gameId=1` → **站内原生功能页**（工具箱、
 *   头像挂件编辑器、任务中心…）。本应用没有对应的 RN 页面可跳，但其中一部分
 *   有网页版，能换出 URL 就交给内置浏览器；换不出来就当作不可跳转。
 *
 * 另有一类**网页形态的站内帖子**：`https://www.skland.com/article?id=6546879`。
 * 它出现在简介、分享文案这类用户手打的文本里（不是通知的 `link` 字段），
 * 交给浏览器会先加载整站再跳到帖子，能直接映射成详情视图就没有理由绕远路。
 *
 * 返回 `{ itemId }` 或 `{ url }`；都无法识别时返回 `null`（调用方静默忽略）。
 */
export function parseNotificationLink(
  link: string,
): { itemId: string } | { tagId: number } | { url: string } | null {
  const raw = link.trim();
  if (!raw) return null;
  try {
    if (raw.startsWith("skland://detail")) {
      const query = raw.slice(raw.indexOf("?") + 1);
      const params = new URLSearchParams(query);
      const id = params.get("id") ?? "";
      if (id) return { itemId: id };
      return null;
    }
    if (raw.startsWith("skland://web")) {
      const query = raw.slice(raw.indexOf("?") + 1);
      const params = new URLSearchParams(query);
      const url = params.get("url") ?? "";
      if (url) return { url };
      return null;
    }
    if (raw.startsWith("skland://tag") || raw.startsWith("https://www.skland.com/tag")) {
      const tagId = Number(new URL(raw.startsWith("skland://") ? raw.replace("skland://tag", "https://www.skland.com/tag") : raw).searchParams.get("id"));
      if (Number.isSafeInteger(tagId) && tagId > 0) return { tagId };
      return null;
    }
    if (raw.startsWith("skland://rn")) {
      const query = raw.slice(raw.indexOf("?") + 1);
      const params = new URLSearchParams(query);
      /*
       * 站内 RN 模块。目前能查到的对应网页版只有工具箱（`game.skland.com`
       * 的 tools 页）；其余模块（头像挂件编辑器、任务中心）没有公开网页入口，
       * 返回 `null` 让卡片退化成禁用态，而不是打开一个 404。
       */
      const module = params.get("moduleName") ?? "";
      const gameId = params.get("gameId") ?? "1";
      if (module === "Toolbox") {
        return { url: `https://game.skland.com/arknights/tools?header=0&gameId=${gameId}` };
      }
      return null;
    }
    if (raw.startsWith("http://") || raw.startsWith("https://")) {
      // 站内帖子网页版 → 应用内详情（其余 http(s) 仍然交给浏览器）
      const articleId = sklandArticleId(raw);
      if (articleId) return { itemId: articleId };
      return { url: raw };
    }
  } catch (error) {
    // `URLSearchParams` 对畸形 query 不抛，这里只兜底未知异常
    logError("Failed to parse notification link", error, "FeedNotifications");
  }
  return null;
}
