import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, Plus } from "lucide";
import { MorphIcon } from "morphicons/react";

import { GlassButton } from "@/components/ui/glass";
import { EmptyState } from "@/components/ui/empty-state";
import { LoadingBlock } from "@/components/ui/loading-block";
import { RemoteThumb } from "@/components/ui/remote-thumb";
import { UsersIcon } from "@/components/icons";
import { FeedSegmented } from "@/components/feed/feed-segmented";
import { FeedViewHeader } from "@/components/feed/feed-view-header";
import { useCompactCount } from "@/hooks/useFeedFormat";
import {
  RELATION_PAGE_SIZE,
  fetchSklandRelations,
  setSklandUserFollow,
  type FeedRelationKind,
} from "@/utils/feedService";
import type { FeedRelationEntry } from "@/types/feed";

/** 触底提前量（整窗视图内部滚动）。 */
const LOAD_MORE_MARGIN = "600px";

export interface FeedRelationViewProps {
  /** 取凭据用的森空岛账户 userId（**同时**就是关系列表的主体 uid） */
  userId: string;
  /** 打开某位用户的作者主页 */
  onOpenAuthor?: (authorId: string, avatar?: HTMLElement) => void;
  onBack: () => void;
}

/**
 * 关注 / 粉丝**用户列表**（`GET /api/v1/relation/list?kind=<n>&userId=<uid>`）。
 *
 * # 与「关注流」的区别
 *
 * | | 关注流（`feed/index`） | 本视图（`relation/list`） |
 * |---|---|---|
 * | 内容 | **内容**（我关注的人发的帖子） | **用户**（我关注了谁 / 谁关注了我） |
 * | 卡片 | 复用 `FeedCard`（瀑布流） | 自己的用户行 |
 * | 端点 | `/api/v2/feed/index` | `/api/v1/relation/list` |
 *
 * 官方网页版有独立的两个页面（`profile/follows`、`profile/fans`），
 * 本视图把两种关系合并成一段分段胶囊切换 —— 它们只是 `kind` 不同，
 * 行渲染完全一样。
 *
 * # 为什么行内能直接「取关」
 *
 * 列表里的人**当前一定是已关注**（`kind=1`），所以每行都带一个「已关注」
 * 按钮。`relation/change` 只回 `{code:0}` 不带新状态，所以按钮状态是
 * **乐观更新 + 失败严格回滚**（与作者主页同一套约定，见 `docs/feed_api.md` §13.6）。
 *
 * 取关成功后**不把这一行移除** —— 服务端的关系变更不影响「关注列表」这个
 * 快照的语义（官方也不会因为取消关注就把人从列表里删掉），移除会让列表
 * 在用户点一下后整列重排，反而更难确认操作是否生效。改为把按钮翻回
 * 「关注」，让用户看到状态确实变了。
 */
export function FeedRelationView({
  userId,
  onOpenAuthor,
  onBack,
}: FeedRelationViewProps) {
  const { t } = useTranslation();
  const compact = useCompactCount();

  const [kind, setKind] = useState<FeedRelationKind>("follow");
  const [entries, setEntries] = useState<FeedRelationEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [failed, setFailed] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  /** 正在提交关注变更的那一行（禁用其按钮，防连点） */
  const [busyUserId, setBusyUserId] = useState<string | null>(null);

  const pageTokenRef = useRef("");
  const fetchInFlightRef = useRef(false);
  /** 会话栅栏：切换关系类型 / 账户时丢弃上一次的迟到响应 */
  const sessionRef = useRef(0);
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  /** 指向最新 `loadMore` 的 ref：触底 observer 只建一次 */
  const loadMoreRef = useRef<() => Promise<void>>(async () => {});

  /**
   * 每行头像元素的登记表。
   *
   * 打开作者主页时要把**头像元素**交给页面层（它要用这张小头像做共享元素
   * 缩放动画的起点）。用 `data-*` 选择器回头查 DOM 也能拿到，但列表重排后
   * 同一个 `data-relation-avatar` 可能已经指向别的行 —— 这里直接存引用，
   * 拿到的永远是点击时的那一个。
   */
  const avatarRefs = useRef(new Map<string, HTMLElement>());

  const registerAvatar = useCallback((userId: string, element: HTMLElement | null) => {
    if (element) avatarRefs.current.set(userId, element);
    else avatarRefs.current.delete(userId);
  }, []);

  /**
   * 哪些行**当前在视口里**（外加一点余量）。
   *
   * # 为什么需要这个
   *
   * 用户要的是**真毛玻璃**（真 `backdrop-filter`），不是「半透明纸片」。
   * 但这份关注列表能翻页、条目永不卸载 —— 全量挂真玻璃就是几百个活的
   * 合成层，正是推荐流瀑布流当初把合成内存顶到数百 MB 的原因
   * （见 `globals.css` 末尾「性能预算」）。
   *
   * 于是按**是否在视口内**分档：
   *   - 视口内（含 20% 余量）→ `.lg-material`，**真毛玻璃**，用户看得见的
   *     每一条都是真玻璃；
   *   - 视口外 → `.lg-material-flat`，同族观感但零 `backdrop-filter`。
   *
   * # 与数据页的一致性
   *
   * 数据页的卡片（`GlassCard`）也是**真玻璃**，一屏几张到十来张 —— 那就是
   * 「一屏玻璃卡」的正常量级。这里的实例数与它同量级（视口内的行数），
   * 而不是推荐流那种几百个。
   *
   * 滚动时行会进出这个集合，材质随之切换。`rootMargin` 留 20% 是为了让
   * 切换发生在行**还没进入视口**时 —— 否则快速滚动会看到「纸片 → 玻璃」
   * 的突变（那一帧是硬切，看得见）。
   */
  const [visibleIds, setVisibleIds] = useState<Set<string>>(new Set());
  const visibleIdsRef = useRef<Set<string>>(new Set());

  /** 视口判定用的观察器：每个行元素登记一次 */
  const rowObserverRef = useRef<IntersectionObserver | null>(null);
  const observedRowsRef = useRef(new Set<string>());

  /** 列表滚动容器（`overflow-y-auto` 那层） */
  const scrollRef = useRef<HTMLDivElement | null>(null);

  /**
   * 创建观察器。
   *
   * 观察器只创建一次（不随 entries 变化重建）—— 重建会让已登记的行全部
   * 丢失可见状态，列表会先整体退化成纸片再逐条变回玻璃。
   */
  useEffect(() => {
    const observer = new IntersectionObserver(
      (records) => {
        const next = new Set(visibleIdsRef.current);
        for (const record of records) {
          const id = (record.target as HTMLElement).dataset.relationRow;
          if (!id) continue;
          if (record.isIntersecting) next.add(id);
          else next.delete(id);
        }
        visibleIdsRef.current = next;
        setVisibleIds(next);
      },
      {
        root: scrollRef.current,
        rootMargin: "20% 0px",
        threshold: 0,
      },
    );
    rowObserverRef.current = observer;
    return () => {
      observer.disconnect();
      rowObserverRef.current = null;
      observedRowsRef.current.clear();
    };
  }, []);

  /**
   * 把新出现的行登记进观察器，并清掉已消失的行。
   *
   * 用 `useLayoutEffect` 而不是 ref 回调：ref 回调每次渲染都是新函数，React
   * 会先调旧的（传 `null`）再调新的（传元素），于是每渲染一次就把所有行
   * 取消登记再重新登记一遍 —— 观察器反复重算可见性，列表在滚动时闪。
   *
   * 这里改成「渲染后按 `data-relation-row` 找出还没登记的行」，只登记一次；
   * 元素本身因为 key 稳定所以跨渲染不重建，登记不会失效。
   */
  useLayoutEffect(() => {
    const observer = rowObserverRef.current;
    const root = scrollRef.current;
    if (!observer || !root) return;

    // 当前列表里真实存在的行 id
    const alive = new Set(entries.map((entry) => entry.user.id));

    // 换关系类型 / 重新加载后，旧行已经不在 DOM 里：从登记表与可见表里剔除
    for (const id of Array.from(observedRowsRef.current)) {
      if (alive.has(id)) continue;
      observedRowsRef.current.delete(id);
    }
    const nextVisible = new Set(
      Array.from(visibleIdsRef.current).filter((id) => alive.has(id)),
    );
    if (nextVisible.size !== visibleIdsRef.current.size) {
      visibleIdsRef.current = nextVisible;
      setVisibleIds(nextVisible);
    }

    const rows = root.querySelectorAll<HTMLElement>("[data-relation-row]");
    for (const row of rows) {
      const id = row.dataset.relationRow;
      if (!id || observedRowsRef.current.has(id)) continue;
      observedRowsRef.current.add(id);
      observer.observe(row);
    }
  }, [entries]);

  const handleOpenAuthor = useCallback(
    (userId: string) => {
      if (!onOpenAuthor) return;
      onOpenAuthor(userId, avatarRefs.current.get(userId));
    },
    [onOpenAuthor],
  );

  const loadFirstPage = useCallback(async () => {
    if (!userId) return;
    sessionRef.current += 1;
    const seq = sessionRef.current;
    pageTokenRef.current = "";
    fetchInFlightRef.current = false;

    setLoading(true);
    setFailed(false);
    setHasMore(false);

    const page = await fetchSklandRelations(
      userId,
      kind,
      "",
      RELATION_PAGE_SIZE,
    );
    if (seq !== sessionRef.current) return;

    if (!page) {
      setEntries([]);
      setFailed(true);
      setLoading(false);
      return;
    }
    setEntries(page.list);
    setHasMore(page.hasMore);
    pageTokenRef.current = page.pageToken;
    setLoading(false);
  }, [kind, userId]);

  useEffect(() => {
    void loadFirstPage();
  }, [loadFirstPage]);

  const loadMore = useCallback(async () => {
    if (!userId || fetchInFlightRef.current || !hasMore) return;
    fetchInFlightRef.current = true;
    const seq = sessionRef.current;
    setLoadingMore(true);

    const page = await fetchSklandRelations(
      userId,
      kind,
      pageTokenRef.current,
      RELATION_PAGE_SIZE,
    );
    if (seq !== sessionRef.current) {
      fetchInFlightRef.current = false;
      setLoadingMore(false);
      return;
    }
    if (page) {
      setEntries((prev) => {
        const known = new Set(prev.map((entry) => entry.user.id));
        return [
          ...prev,
          ...page.list.filter((entry) => !known.has(entry.user.id)),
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
  }, [hasMore, kind, userId]);
  loadMoreRef.current = loadMore;

  /** 触底自动翻页。`entries.length > 0` 是依赖：首屏为空时哨兵还没渲染。 */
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
  }, [entries.length > 0]);

  /**
   * 关注 / 取关（乐观更新 + 失败严格回滚）。
   *
   * `relation/change` 不返回任何新状态，所以本地翻转就是唯一真相。
   */
  const handleToggleFollow = useCallback(
    async (entry: FeedRelationEntry) => {
      const targetId = entry.user.id;
      if (busyUserId) return;
      const next = !entry.relation.follow;

      const apply = (value: boolean) => {
        setEntries((prev) =>
          prev.map((item) =>
            item.user.id === targetId
              ? { ...item, relation: { ...item.relation, follow: value } }
              : item,
          ),
        );
      };

      setBusyUserId(targetId);
      apply(next);
      const ok = await setSklandUserFollow(userId, targetId, next);
      if (!ok) apply(!next);
      setBusyUserId(null);
    },
    [busyUserId, userId],
  );

  /**
   * 关系类型对应的标题。
   *
   * 用 `useMemo` 而不是直接内联三元：标题只在这一个地方用，但它是**整个
   * 视图的空态文案与分段标签的共同来源** —— 两处必须一致，否则切到「粉丝」
   * 却显示「关注列表为空」。
   */
  const title = useMemo(() => {
    if (kind === "fan") return t("media_feed_page.fans_title");
    if (kind === "mutual") return t("media_feed_page.mutual_title");
    return t("media_feed_page.following_title");
  }, [kind, t]);

  const emptyTitle = useMemo(() => {
    if (kind === "fan") return t("media_feed_page.fans_empty");
    if (kind === "mutual") return t("media_feed_page.mutual_empty");
    return t("media_feed_page.following_empty");
  }, [kind, t]);

  return (
    <div className="relative flex h-full w-full flex-col overflow-hidden">
      <FeedViewHeader title={title} onBack={onBack} />

      {/* 关系类型分段：关注 / 粉丝 / 互相关注 */}
      <div className="shrink-0 border-b border-separator/50 px-3 py-2 sm:px-4 wide:px-6">
        <FeedSegmented
          ariaLabel={title}
          value={kind}
          onChange={setKind}
          options={[
            { value: "follow" as const, label: t("media_feed_page.following_tab") },
            { value: "fan" as const, label: t("media_feed_page.fans_tab") },
            {
              value: "mutual" as const,
              label: t("media_feed_page.mutual_tab"),
            },
          ]}
        />
      </div>

      <div
        ref={scrollRef}
        className="min-h-0 flex-1 overflow-y-auto scroll-touch"
      >
        {loading && entries.length === 0 ? (
          <LoadingBlock label={t("media_feed_page.loading")} minHeight={320} />
        ) : failed ? (
          <EmptyState
            title={t("media_feed_page.load_failed")}
            description={t("media_feed_page.load_failed_desc")}
            action={
              <GlassButton size="sm" onPress={() => void loadFirstPage()}>
                {t("media_feed_page.retry")}
              </GlassButton>
            }
            minHeight={320}
          />
        ) : entries.length === 0 ? (
          <EmptyState
            icon={<UsersIcon />}
            title={emptyTitle}
            description={t("media_feed_page.relation_empty_desc")}
            minHeight={320}
          />
        ) : (
          <ul className="flex flex-col gap-2 px-3 py-3 sm:px-4 wide:px-6">
            {entries.map((entry) => {
              const user = entry.user;
              const following = entry.relation.follow;
              return (
                <li key={user.id}>
                  {/*
                   * 一行 = 一张**真毛玻璃卡片**（`.lg-material`），与数据页的
                   * 卡片（`GlassCard`）、post 页的正文卡/评论卡同一档材质。
                   *
                   * # 为什么是 `.lg-material`（真模糊），不是 `.lg-material-flat`
                   *
                   * `-flat` 是**无模糊的半透明实底** —— 它只是「同族观感」，
                   * 透不出背后的壁纸。用户要的「和数据页 card 背景一样的毛玻璃」
                   * 是真 `backdrop-filter`：壁纸的光斑要**被模糊**后透出来。
                   *
                   * 详情页的作者行踩过同一个坑并已改掉（见
                   * `feed-detail-view.tsx` 的作者行注释）：它曾是 `-flat`，
                   * 改成真玻璃时行内关注按钮从 `primary`/`secondary` 换成了
                   * **无玻璃底的 `ghost`** —— 宁可让按钮换变体，也不让卡片退回
                   * 无模糊，因为「用户最先看到的就是这一行，它看起来像半透明
                   * 纸片，整页的玻璃基调就垮了」。这里是同一个道理。
                   *
                   * # 视口外为什么退回 `-flat`
                   *
                   * 同屏 `backdrop-filter` 实例有上限（≤ 8，见 `globals.css`
                   * 末尾「性能预算」），而这份列表能翻页、条目永不卸载 ——
                   * 全量挂真玻璃就是几百个活的合成层（推荐流瀑布流当初正是
                   * 这样把合成内存顶到数百 MB 的）。
                   *
                   * 所以按 `visibleIds` 分档：**视口内（含一屏余量）给真玻璃**，
                   * 视口外给 `-flat`。用户看得见的每一条都是真毛玻璃；还没滚到
                   * 的那几条此刻不在屏幕上，没有对比就没有破绽。
                   *
                   * 卡内的「关注」按钮用 `variant="ghost"`（不带玻璃底）：卡片
                   * 本身已是玻璃宿主，按钮再挂 `lg-control`（也有
                   * backdrop-filter）就是**嵌套两层模糊** —— globals.css 明令
                   * 禁止（`backdrop-filter` 元素互为祖先不得超过一层）。
                   *
                   * 官方网页版的关注列表也是**卡片网格**（`profile/follows`），
                   * 不是分隔线列表 —— 这里跟着它。
                   */}
                  <div
                    data-relation-row={user.id}
                    className={[
                      visibleIds.has(user.id)
                        ? "lg-material"
                        : "lg-material-flat",
                      "flex items-center gap-3 rounded-xl border border-separator px-3 py-2.5",
                    ].join(" ")}
                  >
                    <button
                      type="button"
                      onClick={() => handleOpenAuthor(user.id)}
                      className="flex min-w-0 flex-1 items-center gap-3 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
                    >
                      <span
                        ref={(element) => registerAvatar(user.id, element)}
                        className="shrink-0"
                      >
                        <RemoteThumb
                          src={user.avatar}
                          alt={user.nickname}
                          className="h-10 w-10 shrink-0 rounded-full"
                          fallbackClassName="h-10 w-10 shrink-0 rounded-full"
                        />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium text-foreground">
                          {user.nickname || user.id}
                        </span>
                        <span className="mt-0.5 flex items-center gap-2 text-[11px] text-muted">
                          {/*
                           * `userRts` 只有 follow / fans 两个键，且是**字符串**
                           * 数字 —— 必须走 `toCount`，直接渲染会显示 "16389" 而
                           * 不是缩写后的 1.6万。
                           */}
                          <span className="tabular-nums">
                            {t("media_feed_page.stat_following")}{" "}
                            {compact(entry.userRts.follow)}
                          </span>
                          <span className="tabular-nums">
                            {t("media_feed_page.stat_fans")}{" "}
                            {compact(entry.userRts.fans)}
                          </span>
                        </span>
                      </span>
                    </button>

                    {/*
                     * 关注 / 已关注按钮。
                     *
                     * 图标是 morphicons 的「加号 ⇄ 勾」形变：两个状态必须共用
                     * **同一个** `<MorphIcon>` 实例、只换 `icon` prop —— 写成
                     * 两个不同元素会让 React 重挂载，形变退化成硬切。
                     *
                     * `variant="ghost"`：**不带玻璃底**。卡片本身就是材质宿主，
                     * 按钮再挂一层 `lg-control`（也有 backdrop-filter）就是
                     * 嵌套两层模糊 —— globals.css 明令禁止
                     * （`backdrop-filter` 元素互为祖先不得超过一层）。
                     */}
                    <GlassButton
                      size="sm"
                      variant="ghost"
                      isDisabled={busyUserId === user.id}
                      className={
                        following
                          ? "shrink-0 text-muted"
                          : "shrink-0 text-primary"
                      }
                      startContent={
                        <MorphIcon
                          icon={following ? Check : Plus}
                          size={16}
                          spring="snappy"
                          aria-hidden
                        />
                      }
                      onPress={() => void handleToggleFollow(entry)}
                    >
                      {following
                        ? t("media_feed_page.following")
                        : t("media_feed_page.follow")}
                    </GlassButton>
                  </div>
                </li>
              );
            })}
          </ul>
        )}

        {entries.length > 0 ? (
          <>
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
        ) : null}
      </div>
    </div>
  );
}
