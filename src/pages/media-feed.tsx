import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { useTranslation } from "react-i18next";

import { GlassButton, SelectAvatar } from "@/components/ui/glass";
import { EmptyState } from "@/components/ui/empty-state";
import { LoadingBlock } from "@/components/ui/loading-block";
import { PageHeader } from "@/components/ui/page-header";
import { ChevronDownIcon, ChevronRightIcon, RefreshIcon } from "@/components/ui/app-icon";
import { BellIcon, BookmarkIcon, EditIcon, SearchIcon, UsersIcon } from "@/components/icons";
import { FeedWebComments } from "@/components/feed/feed-web-comments";
import { FeedCard } from "@/components/feed/feed-card";
import { FeedDetailView, type EntryPatch } from "@/components/feed/feed-detail-view";
import { FeedSearchView } from "@/components/feed/feed-search-view";
import { FeedUserProfileView } from "@/components/feed/feed-user-profile-view";
import {
  FeedNotificationsView,
  parseNotificationLink,
} from "@/components/feed/feed-notifications-view";
import { FeedCollectionView } from "@/components/feed/feed-collection-view";
import { FeedVolumeView } from "@/components/feed/feed-volume-view";
import { FeedRelationView } from "@/components/feed/feed-relation-view";
import { FeedSegmented } from "@/components/feed/feed-segmented";
import { FeedComposeView, FeedCreationsView } from "@/components/feed/feed-discovery-views";
import { FeedDiscoveryView, LiveBanner } from "@/components/feed/feed-boards-view";
import {
  fetchSklandWebBoards,
  fetchSklandLiveNav,
  fetchSklandBulletins,
  fetchSklandAttitudeConfig,
} from "@/utils/feedWebService";
import type {
  FeedAttitudeOption,
  FeedBoard,
  FeedBulletin,
} from "@/types/feedWeb";
import { openInAppBrowser } from "@/stores/inAppBrowser";
import { getSklandAccounts, type SklandAccount } from "@/utils/accountService";
import {
  getFeedPinnedAccount,
  resolveFeedAccount,
  setFeedPinnedAccount,
} from "@/utils/feedAccountService";
import {
  FOLLOW_FEED_PAGE_SIZE,
  fetchSklandFeedItem,
  fetchSklandFollowFeed,
  fetchSklandUnreadCount,
  fetchSklandVideoFeed,
  fetchSklandFeed,
  newSessionId,
  setSklandFeedCollect,
  setSklandFeedLike,
  type FeedSort,
} from "@/utils/feedService";
import {
  FEED_GAME_LABEL_KEY,
  toCount,
  unreadTotalCount,
  type FeedEntry,
  type FeedView,
} from "@/types/feed";
import { cacheManager } from "@/utils/imageCacheManager";
import {
  deleteFeedViewCache,
  mutateCachedFeedEntries,
  removeCachedFeedEntry,
} from "@/utils/feedViewCache";

/** 首页推荐流「全部游戏」 */
const GAME_ALL = 0;

/**
 * 首屏与翻页的每页条数。
 *
 * 服务端上限是 20（后端 `MAX_PAGE_SIZE`，超了会被截断）。官方客户端用 10，
 * 竖向图文流保留服务端允许的页大小；虚拟列表只挂载视口附近的卡片，
 * 不再因为一页很长而把整页节点与图片同时留在 WebView 里。
 */
const FEED_PAGE_SIZE = 20;
const PULL_TO_REFRESH_THRESHOLD = 72;
const PULL_TO_REFRESH_MAX = 96;

/**
 * 距离列表底部还剩多少页时开始预取（按内容高度折算，不是按次数）。
 *
 * # 为什么不再用「触底哨兵 + rootMargin」
 *
 * 旧实现靠 `IntersectionObserver` 在哨兵进入「1.5 屏」时拉一页。它有个结构性
 * 缺陷：**IO 只在进出边界的那一瞬回调**。数据一追加，哨兵被推到边界之外 →
 * 触发一次 `false`；用户再往下滚才重新 `true`。如果追加的内容不够高、哨兵没有
 * 真的移出去，就**一次事件都不会再来**，于是「拉到底什么都不发生」。
 *
 * 现在改成**缓冲水位**模型：直接用哨兵到滚动视口底部的距离除以「一页的高度」，
 * 算出还剩多少页没看到。只保留 1 页缓冲，避免首屏或尺寸变化时连续拉取多页。
 */
const PREFETCH_AHEAD_PAGES = 1;

/**
 * 补页失败后隔多久才允许再自动补（ms）。
 *
 * 失败多半是熔断/断网，立刻重试只会把失败次数继续堆上去。期间用户仍可手动
 * 「重试」，所以这里只做退避，**不把 `hasMore` 关掉** —— 旧实现在失败时
 * `setHasMore(false)`，一次瞬时故障就把列表永久变成「没有更多了」。
 */
const LOAD_MORE_RETRY_DELAY = 5000;

/**
 * 把「还差多少页到底」换算出来 —— 缓冲水位模型的核心。
 *
 * # 为什么不用 `IntersectionObserver`
 *
 * IO 只在元素**跨过边界的那一瞬**回调。用它做「无限滚动」时，每次追加内容都会
 * 把哨兵推到边界外（一次 `false`），用户继续滚才再进一次（一次 `true`）。
 * 一旦追加的高度不足以让哨兵真正离开边界，就再也不会回调 —— 列表看起来
 * 「卡住不动」。这条依赖链太脆：内容和触发条件互相影响。
 *
 * # 现在的算法
 *
 * 直接量几何关系，每帧都能算：
 * - `remainingPx` = 哨兵到**滚动容器可视底边**的距离（负数 = 已经到底）
 * - `pageHeight` = 实测「一页内容」的高度（用虚拟列表总高 ÷ 已加载页数，
 *   比按固定条数估更准：图集数量和正文会让纵向卡片高度不同）
 *
 * 两者相除就是「还剩几页」。低于 `PREFETCH_AHEAD_PAGES` 就补一页。
 * 这套判据与「IO 有没有触发」彻底解耦，反复观测也不会失效。
 *
 * # 滚动容器是 Feed 列表，不是 window
 *
 * 首页工具栏固定在外层 `<main>` 中，虚拟 Feed 列表单独滚动。
 * `getBoundingClientRect()` 给的是**视口**坐标，
 * 所以必须显式找那个滚动祖先，否则「视口底」会算成窗口底边 ——
 * 有标题栏时两者差几十像素，够把余量算错一整行。
 */
/**
 * 找到最近的滚动祖先（首页 Feed 列表，或其他视图的滚动区）。
 *
 * # 只看 CSS `overflow`，不看「当前能不能滚」
 *
 * 早期版本还要求 `scrollHeight > clientHeight`（「此刻确实能滚」）才算，
 * 那是个陷阱：**内容还没撑满时不满足这个条件**，函数就会一路往上找到
 * `html`/`body`，于是算出来的都是错的，水位判断跟着失准。
 *
 * 滚动容器是**结构性**的（`<main>` 的样式决定），与「现在内容够不够高」无关。
 * 所以这里只认 `overflow-y: auto|scroll|overlay`，找到即返回 —— 内容撑不撑满
 * 由调用方自己去算（`scrollHeight - clientHeight - scrollTop` 负值就是没撑满）。
 */
function readScrollAncestor(element: HTMLElement | null): HTMLElement | null {
  let node = element?.parentElement ?? null;
  while (node) {
    const overflowY = window.getComputedStyle(node).overflowY;
    if (/(auto|scroll|overlay)/.test(overflowY)) return node;
    node = node.parentElement;
  }
  return null;
}

/**
 * 把滚动容器拉回指定位置，并在高度还没结算完时补两帧。
 *
 * # 为什么要补帧
 *
 * 写入发生在「首页虚拟列表刚重新挂上」的那一帧：估算高度与首批行已就位，
 * 但虚拟器测量与字体结算可能晚一帧。高度若还没撑开，
 * `scrollTop = target` 会被浏览器**夹到**当前能滚到的最大值，落在一个偏上的
 * 位置上。
 *
 * 所以补两帧重试，并且**只在还没到位时**补：到位就立刻停，用户随手滚动
 * 不会被反复纠正（窗口只有两帧，约 32ms）。
 */
function settleScrollTop(scroller: HTMLElement, target: number) {
  scroller.scrollTop = target;
  let frames = 0;
  const step = () => {
    frames += 1;
    if (frames > 2 || Math.abs(scroller.scrollTop - target) < 1) return;
    scroller.scrollTop = target;
    window.requestAnimationFrame(step);
  };
  window.requestAnimationFrame(step);
}

/**
 * 当前「还剩多少页没看到」（`Infinity` = 还没量出页高）。
 *
 * # 为什么不用 `offsetTop` / `getBoundingClientRect().top`
 *
 * 那些是**视口**坐标或相对 `offsetParent` 的坐标，会把标题栏、页头、筛选条
 * 乃至窗口滚动偏移都算进去。用它估水位，首屏就偏得离谱（明明快见底却不补页）。
 *
 * 改用滚动容器的纯几何：
 * - `scrollHeight - clientHeight - scrollTop` = **还能往下滚多少像素**，
 *   这就是「用户身边还剩多少内容」的准确度量，与页头/坐标原点完全无关；
 * - 负数 = 内容还没撑满可视区（短列表）→ 一定低于阈值 → 继续补页，正是想要的行为；
 * - 再除以实测页高 = 还剩几页。
 */
function measureRemainingPages(
  sentinel: HTMLElement,
  pageHeightPx: number,
): number {
  if (!(pageHeightPx > 0)) return Number.POSITIVE_INFINITY;

  const scroller = readScrollAncestor(sentinel);
  if (scroller) {
    const remainingPx =
      scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop;
    return remainingPx / pageHeightPx;
  }

  /*
   * 理论上找不到滚动祖先（比如页面被塞进别的容器）：退化成「哨兵到窗口底」。
   * 同样返回**负值**表示内容还没撑满，保证补页逻辑不会在这里停住。
   */
  const remainingPx = sentinel.getBoundingClientRect().top - window.innerHeight;
  return remainingPx / pageHeightPx;
}

/**
 * 「一页内容有多高」的当前位置（px）。
 *
 * 模块级 ref 而不是 hook 返回值：测量函数与回调都只需要**读**它，而它的更新
 * 发生在渲染之后（内容高度只有渲染完才知道）。放进 state 会触发一轮多余的
 * 渲染，而它每帧都在变 —— 值不值得渲染由上层的水位判断决定。
 */
const pageHeightRef = { current: 0 };

/**
 * 内容总高（px）。
 *
 * 有滚动容器时取 `scrollHeight`（含页头等全部内容）；没有时退到内容容器自身，
 * 保证「短列表」阶段也能算出页高 —— 否则会一直停在「量不出来」的状态。
 */
function measureContentHeight(sentinel: HTMLElement): number {
  const scroller = readScrollAncestor(sentinel);
  if (scroller) return scroller.scrollHeight;
  return sentinel.parentElement?.scrollHeight ?? 0;
}

/**
 * 刷新「一页多高」的估计。
 *
 * # 为什么在测量回调里做，而不是在 `handleWatermark` 里
 *
 * 水位是**用页高算出来的**。若先拿到 `remainingPages`（用的是旧页高）再更新页高，
 * 同一帧里两者不一致：补完一页后水位判据会晚一帧才生效，观感是「补页有一次
 * 的延迟」。所以固定顺序：**先刷新页高 → 再算水位 → 再交给回调判断**。
 *
 * # 为什么用「总高 ÷ 页数」
 *
 * 纵向卡片高度由图集数量和标题决定，固定条数不对应固定高度，只能实测。
 * 总高里含虚拟行的测量误差，首屏可能略偏大 —— 偏差方向是「水位偏保守、
 * 宁可早补」，安全。
 * 页数越多，固定开销摊得越薄，估计越准。
 */
function refreshPageHeight(sentinel: HTMLElement, pagesLoaded: number) {
  if (pagesLoaded <= 0) return;
  const measured = measureContentHeight(sentinel) / pagesLoaded;
  if (measured > 0) pageHeightRef.current = measured;
}

/**
 * 观测滚动位置，把「还剩几页」交给回调。
 *
 * 用 `scroll` 事件 + `rAF` 节流，而不是 `IntersectionObserver`：
 * 需要的是**连续的距离**，而 IO 天生只报「进/出边界」这种离散状态。
 * 滚动监听挂在真正的滚动容器上（见 [`readScrollAncestor`]），
 * 并且无依赖地常驻 —— 中途追加内容/换账户都不需要重建。
 *
 * # 三种触发源，缺一不可
 *
 * 1. **scroll**（容器 + window，capture）：用户滚动时重算；
 * 2. **resize**：窗口尺寸变化改变可视高度；
 * 3. **ResizeObserver 盯内容容器**：翻页追加、图片解码完成都会改变内容高度，
 *    而这两种情况下**不会有 scroll 事件**（滚动位置没变）。如果不观察，
 *    补了一页之后水位就不会被重新评估 —— 表现为「只补了一页就停」。
 *
 * ⚠️ 不能观察滚动容器自身：它的尺寸被父级 flex 固定住，内容变多时**它不变**，
 * 只有 `scrollHeight` 变 —— `ResizeObserver` 只看 border-box，永远不触发。
 * 所以要观察内容容器（哨兵的父节点）。
 */
function useScrollWatermark(
  sentinelRef: React.RefObject<HTMLDivElement | null>,
  enabled: boolean,
  getPagesLoaded: () => number,
  onWatermark: (remainingPages: number) => void,
): { kick: () => void } {
  // 回调走 ref：滚动监听只该建一次，不能因为回调换引用就重绑
  const callbackRef = useRef(onWatermark);
  callbackRef.current = onWatermark;
  const pagesLoadedRef = useRef(getPagesLoaded);
  pagesLoadedRef.current = getPagesLoaded;
  /**
   * 「立刻重新量一次」的入口。
   *
   * 补页失败退避到点、或别处需要主动重估时调用。默认装一个空实现 ——
   * 监听还没建好（首屏、空列表）时调用它不会有副作用。
   */
  const kickRef = useRef<() => void>(() => {});

  useEffect(() => {
    if (!enabled) return;
    /*
     * `enabled` 从 false 变 true 时哨兵**一定**已经渲染出来了（它由
     * `entries.length > 0` 驱动，与哨兵在同一个渲染里出现）。effect 在
     * 绘制后同步执行，这里拿得到节点。
     */
    const sentinel = sentinelRef.current;
    if (!sentinel) return;

    const scroller = readScrollAncestor(sentinel);
    /** 内容容器：哨兵的父节点。它的高度会随翻页/图片加载而变 */
    const content = sentinel.parentElement;
    let frame = 0;

    const report = () => {
      frame = 0;
      // 顺序固定：先刷新页高 → 再算水位（见 refreshPageHeight 的注释）
      refreshPageHeight(sentinel, pagesLoadedRef.current());
      callbackRef.current(measureRemainingPages(sentinel, pageHeightRef.current));
    };

    const schedule = () => {
      if (frame) return;
      frame = window.requestAnimationFrame(report);
    };

    // 对外暴露「立刻重估」入口（补页退避到点后用它踢一脚）
    kickRef.current = schedule;

    // 首帧先报一次：从详情返回 / 换分区后哨兵可能已经在缓冲区内
    schedule();

    window.addEventListener("scroll", schedule, { passive: true, capture: true });
    window.addEventListener("resize", schedule);
    scroller?.addEventListener("scroll", schedule, { passive: true });

    const observer =
      typeof ResizeObserver !== "undefined" && content
        ? new ResizeObserver(schedule)
        : null;
    if (observer && content) observer.observe(content);

    return () => {
      if (frame) cancelAnimationFrame(frame);
      kickRef.current = () => {};
      window.removeEventListener("scroll", schedule, { capture: true });
      window.removeEventListener("resize", schedule);
      scroller?.removeEventListener("scroll", schedule);
      observer?.disconnect();
    };
  }, [enabled, sentinelRef]);

  return {
    kick: useCallback(() => kickRef.current(), []),
  };
}

/**
 * 连播队列里至少要有几条才开启「播完自动下一条」。
 *
 * 只有一条视频时不连播 —— 否则播完会「切到下一条」而队列里没有下一条，
 * 表现成停住不动，用户会以为播放器坏了。
 */
const VIDEO_QUEUE_MIN = 2;

/**
 * 内容视图栈里的一层。
 *
 * - `detail`：一条内容的详情（视频/图文/纯文字三种形态内部自适应）
 * - `search`：搜索视图
 * - `profile`：作者主页
 * - `notifications`：消息中心（互动提醒 + 活动中心）
 * - `collection`：我的收藏
 * - `volume`：合集详情
 * - `relations`：关注 / 粉丝用户列表
 *
 * 栈里只存「看什么」，不存「从哪来」——返回键弹栈即回到上一层，
 * 来源天然由栈顺序表达。
 */
/** 把详情回写的互动增量合并到一条列表/缓存条目上。 */
function applyEntryPatch(entry: FeedEntry, patch: EntryPatch): FeedEntry {
  const next: FeedEntry = {
    ...entry,
    itemRel: {
      like: patch.like ?? entry.itemRel.like,
      collect: patch.collect ?? entry.itemRel.collect,
    },
  };
  if (patch.like !== undefined) {
    next.itemRts = {
      ...next.itemRts,
      liked: String(
        Math.max(0, toCount(entry.itemRts.liked) + (patch.like ? 1 : -1)),
      ),
    };
  }
  if (patch.attitudeId !== undefined) {
    next.itemRel = { ...next.itemRel, like: true };
    next.itemRts = {
      ...next.itemRts,
      liked: String(Math.max(0, toCount(entry.itemRts.liked) + (entry.itemRel.like ? 0 : 1))),
      attitudes: (next.itemRts.attitudes ?? []).map((a) => ({ ...a, count: String(Math.max(0, Number(a.count) - (entry.itemRel.like && patch.oldAttitudeId === a.id ? 1 : 0) + (a.id === patch.attitudeId ? 1 : 0))) })),
    };
  }
  if (patch.unlike) {
    next.itemRel = { ...next.itemRel, like: false };
    next.itemRts = { ...next.itemRts, liked: String(Math.max(0, toCount(entry.itemRts.liked) - (entry.itemRel.like ? 1 : 0))), attitudes: (next.itemRts.attitudes ?? []).map((a) => ({ ...a, count: String(Math.max(0, Number(a.count) - (a.id === patch.oldAttitudeId ? 1 : 0))) })) };
  }
  if (patch.collect !== undefined) {
    next.itemRts = {
      ...next.itemRts,
      collected: String(
        Math.max(
          0,
          toCount(entry.itemRts.collected) + (patch.collect ? 1 : -1),
        ),
      ),
    };
  }
  if (patch.commentDelta) {
    next.itemRts = {
      ...next.itemRts,
      commented: String(
        Math.max(0, toCount(entry.itemRts.commented) + patch.commentDelta),
      ),
    };
  }
  return next;
}

/**
 * 森空岛首页媒体推送（推荐流）。
 *
 * # 版面
 *
 * 首页采用官方网页的**纵向帖子流**：作者/时间、图集预览、标题和互动纵向排列。
 * 每帖最多挂载 4 张缩略图，长列表由 TanStack Virtual 只渲染视口附近的行；
 * 滚出区域的卡片卸载后会释放 `RemoteThumb` 引用与解码位图。
 *
 * # 三个内容视图都是**整窗页面**，不是弹窗
 *
 * 详情（`FeedDetailView`）、搜索（`FeedSearchView`）、作者主页
 * （`FeedUserProfileView`）都不走 `GlassModal`，而是**替换掉首页 Feed 列表**、
 * 占满窗口，左上角统一一个返回键。
 *
 * 这样做的三个理由：
 * 1. 内容浏览本质是「进入一个页面」，弹窗需要 Esc / 点遮罩 / 右上角 × 三种
 *    退出方式，与应用的页面语义不一致；
 * 2. 弹窗把可用画面压进一个框里 —— 视频尤其浪费，因为视频是横屏而窗口通常
 *    也是横向的，弹窗把两边都切掉了；
 * 3. 玻璃弹窗叠玻璃弹窗会违反「`backdrop-filter` 互为祖先不得超过一层」的
 *    约束（见 `styles/globals.css`），早先靠「一次只开一个」的规矩规避，
 *    改成视图栈之后这个问题从结构上消失了。
 *
 * # 视图栈
 *
 * `view` 是一个**栈**而不是三个互斥布尔：从首页 Feed 进详情、详情里点作者进主页、
 * 主页里再点作品进详情 …… 每一层都记得来源，返回键按栈逐层回退，最后回到
 * 首页 Feed。用互斥布尔做不到「主页 → 详情 → 返回回到主页」。
 */
export default function MediaFeedPage() {
  const { t } = useTranslation();

  const [accounts, setAccounts] = useState<SklandAccount[]>([]);
  const [userId, setUserId] = useState<string>("");
  const [gameId, setGameId] = useState<number>(GAME_ALL);
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const [attitudeOptions, setAttitudeOptions] = useState<FeedAttitudeOption[]>([]);

  useEffect(() => {
    if (!userId) {
      setAttitudeOptions([]);
      return;
    }

    let active = true;
    setAttitudeOptions([]);
    void fetchSklandAttitudeConfig(userId).then((options) => {
      if (active) setAttitudeOptions(options);
    });
    return () => {
      active = false;
    };
  }, [userId]);

  /**
   * 首页 Tab：**推荐** / **关注**。版区入口打开独立发现页，不在首页复用
   * 推荐流列表状态。
   *
   * 「关注」走的是**另一个端点**（`/api/v2/feed/index`），参数也完全不同
   * （没有 `gameId` / `cateId` / `sortType` / `list_id`），所以它是一个
   * 独立的视图而不是「推荐流换个参数」—— 见 `FeedFollowView` 的注释。
   */
  const [feedTab, setFeedTab] = useState<"recommend" | "follow">("recommend");
  const [boards, setBoards] = useState<FeedBoard[]>([]);
  const [boardsLoaded, setBoardsLoaded] = useState(false);
  const [boardsFailed, setBoardsFailed] = useState(false);
  const [boardsTick, setBoardsTick] = useState(0);
  const [liveNav, setLiveNav] = useState<{ liveId: string; name: string } | null>(null);
  /** 首页直播条在向下滚动时收起（见下方 scroll-listen effect） */
  const [liveHidden, setLiveHidden] = useState(false);
  const [bulletins, setBulletins] = useState<FeedBulletin[]>([]);
  useEffect(() => {
    if (!userId) return;
    let alive = true;
    setBoardsLoaded(false);
    setBoardsFailed(false);
    void fetchSklandWebBoards(userId).then((list) => {
      if (!alive) return;
      setBoards(list);
      setBoardsFailed(list.length === 0);
      setBoardsLoaded(true);
    });
    return () => {
      alive = false;
    };
  }, [userId, boardsTick]);
  useEffect(() => {
    if (!userId) return;
    let alive = true;
    void fetchSklandLiveNav(userId).then((nav) => { if (alive && nav?.visible) setLiveNav({ liveId: nav.liveId, name: nav.name }); });
    void fetchSklandBulletins(userId, gameId, 0).then((list) => { if (alive) setBulletins(list); });
    return () => { alive = false; };
  }, [userId, gameId]);

  const [entries, setEntries] = useState<FeedEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [pullDistance, setPullDistance] = useState(0);
  const [pullRefreshing, setPullRefreshing] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [failed, setFailed] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  /**
   * 用户是否已经滚进「缓冲区」（还剩 `PREFETCH_AHEAD_PAGES` 页以内）。
   *
   * 它只决定底部那个「正在加载」提示要不要显示：`hasMore` 为真时底部不该
   * 一直挂着转圈。真正的补页由水位驱动，不依赖这个状态。
   */
  const [nearBottom, setNearBottom] = useState(false);
  /** 已成功加载的页数 —— 用来把「总高度 ÷ 页数」折算成「一页多高」 */
  const pagesLoadedRef = useRef(0);

  /**
   * 内容视图栈（空 = 首页帖子流）。
   *
   * 只存「栈」，当前视图 = 栈顶。`pushView` / `popView` 是唯一的两个操作，
   * 避免各处自己拼 `setActiveEntry(null); setProfileAuthorId(x)` 这种互相
   * 打架的组合。
   */
  const [viewStack, setViewStack] = useState<FeedView[]>([]);
  const currentView = viewStack[viewStack.length - 1];
  /**
   * 顶层详情正在播关闭动画。
   *
   * 详情淡出期间仍留在栈顶（定时器到点才 `onBack` 出栈），但外层需要提前
   * 把它下面那一层挂到背后一起淡入，否则淡出时只露出空背景，看起来像卡了一下。
   */
  const [closingDetail, setClosingDetail] = useState(false);
  const isDetailCrossfading = closingDetail && currentView?.kind === "detail";
  /** 底层正在显示的视图（详情交叉淡出时是它的上一层，否则就是当前栈顶） */
  const baseView = isDetailCrossfading
    ? viewStack[viewStack.length - 2]
    : currentView;
  /** 详情单独占一层：关闭动画期间它留在原位，避免重挂载导致淡出被打断 */
  const detailView = currentView?.kind === "detail" ? currentView : undefined;
  /** 正在提交互动的那一项（禁用其按钮，防连点） */
  const [busyItemId, setBusyItemId] = useState<string | null>(null);
  /**
   * 视频连播队列。
   *
   * 与 `entries` 分开持有：队列里**只放视频帖**、且顺序是播放顺序。
   * 推荐流里图文与视频混排，直接拿 `entries` 当队列会让「播完下一条」跳到
   * 一条图文贴上 —— 那不是连播。
   */
  const [videoQueue, setVideoQueue] = useState<FeedEntry[]>([]);
  const videoListIdRef = useRef<string>("");

  /**
   * 未读总数（消息中心按钮上的角标）。
   *
   * `null` = 还没拿到 / 拿不到。**失败不报错**：未读数是锦上添花的信息，
   * 一次接口抖动不该在首页弹错误提示，也不该把 `failed` 点亮（那会让用户
   * 以为推荐流失效了）。拿不到就干脆不显示角标。
   */
  const [unreadTotal, setUnreadTotal] = useState<number | null>(null);

  /**
   * 未读请求的会话序号（每次切换账户 +1）。
   *
   * ⚠️ 与 [`sessionSeqRef`] **分开**：那个管的是推荐流列表，这里管的是角标。
   * 两者生命周期不同 —— 角标在「进出内容视图」时也要重拉，而列表不必重来，
   * 共用一个计数器会让进一次详情就把列表会话顶掉。
   *
   * 没有它就会串号：快速切换账户时 A 的慢响应可能晚于 B 落地，角标显示成
   * A 的未读数；反过来 B 先回来、A 后回来更糟 —— A 的响应会把 B 的角标
   * **清成空**（失败分支写 `null`）。
   */
  const unreadSeqRef = useRef(0);
  /**
   * 当前角标属于哪个账户。
   *
   * 用来判断「账户真的换了」—— 只有换了才把旧角标清空，避免从内容视图退回
   * 首页时闪一下（那一路 `userId` 没变，只是 effect 重跑）。
   */
  const unreadOwnerRef = useRef("");

  /** 翻页游标 + 会话 ID：同一会话内翻页必须复用 listId */
  const pageTokenRef = useRef<string>("");
  const listIdRef = useRef<string>(newSessionId());
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const feedScrollerRef = useRef<HTMLDivElement | null>(null);
  const accountMenuRef = useRef<HTMLDivElement | null>(null);
  const accountMenuTriggerRef = useRef<HTMLButtonElement | null>(null);
  /**
   * 会话序号（每次刷新/切账户/切分区 +1）。
   *
   * 用它当异步栅栏：`loadFirstPage` 发出请求后若序号变了，说明用户已经切走，
   * 这次返回的数据属于旧会话，必须整个丢弃。
   */
  const sessionSeqRef = useRef(0);

  /**
   * 首页帖子流的滚动位置（进入内容视图时记下，退回来时还原）。
   *
   * # 为什么必须自己记
   *
   * 内容视图是**整窗页面**（见文件头 §三个内容视图），它一挂上，虚拟列表就被卸载。
   * 滚动容器是首页自己的列表滚动区，它不卸载 —— 但内容一矮，浏览器会把
   * `scrollTop` **夹到**新的最大值（≈0）。
   * 等退回首页帖子流时列表重新挂载，`scrollTop` 已经变成 0，于是「从详情退出
   * 会跳回最上方」。
   *
   * 所以退出前把位置量下来，重新挂上后写回去。只记**最底层**那一次：
   * 详情 → 主页 → 详情这种多级压栈期间首页列表始终不在场，中途再记会记成 0。
   */
  const feedScrollRef = useRef<number | null>(null);
  /**
   * 上一次渲染时的视图（`undefined` = 首页帖子流），由下面的 layout effect 维护。
   *
   * 它有两个用处，都不引新状态：
   * 1. 判定「**这一帧才刚刚**回到首页帖子流」（上一帧有视图、这一帧空了）；
   * 2. `pushView` 判定「现在是不是正从首页帖子流离开」。
   *
   * 比在 `setViewStack` 的 updater 里写标记干净得多：updater 在并发渲染下
   * 可能被重放或丢弃，标记写歪就会在无关时刻把页面拽走。这里只在状态
   * **真的提交了**之后才成立；而事件回调（点击）永远发生在提交之后，读到的
   * 一定是当前值 —— 顺带让 `pushView` 的引用保持稳定，不必依赖
   * `viewStack.length`。
   */
  const prevViewRef = useRef<FeedView | undefined>(undefined);
  /**
   * 每一层内容视图离开时被临时按住、不许回收的封面（栈，与 `viewStack` 深度对齐）：
   * 压栈时记录当前视图视口附近的封面，回退到该层时才放开。
   *
   * 数组**存在 ref 里**而不是 state 里：它不参与渲染，改它不该触发重渲染；
   * 用 ref 而不是 effect 局部变量，是因为卸载时（组件被销毁）也要能 unpin。
   * 每层只装「本次由 `holdReferenced` 新按下的」路径（已被人 pin 的会被跳过），
   * 这样 `unpin` 时不会误放开头像、卡面之类本该常驻的图。
   */
  const heldImagesStackRef = useRef<string[][]>([]);
  /** 压入一层内容视图（首页帖子流 → 详情 / 搜索 / 主页，或主页 → 详情）。 */
  const pushView = useCallback((view: FeedView) => {
    /*
     * 只在「从首页帖子流离开」的这一下记位置：之后的压栈（主页 → 详情）不许
     * 覆盖它。滚动位置必须在这里**同步**读 —— 栈一变，帖子流会在
     * 这一帧之后卸载，届时 `<main>` 的 `scrollTop` 已被夹到 0。
     *
     * `isConnected` 是第二道保险：若连点/连播在 layout effect 跑之前又压了
     * 一层，`prevViewRef` 还是上一笔的 `undefined`，而哨兵**已经脱离文档**
     * （`sentinelRef.current` 被清空或指向失联节点）。此时若照记，会把一份
     * 有效的位置覆盖成 `null`，退出就再也还原不回来了。
     */
    const sentinel = sentinelRef.current;
    if (prevViewRef.current === undefined && sentinel?.isConnected) {
      const scroller = readScrollAncestor(sentinel);
      feedScrollRef.current = scroller ? scroller.scrollTop : null;
    }
    /*
     * 按住眼前这一层正在引用的封面（见 `holdReferenced`）：读长帖/翻主页往往
     * 超过缓存的 20 秒延迟回收窗口，否则退出时第一屏全是被回收过的空块、得重下。
     * 每层各记一份，回退到哪一层就放开哪一层对应的那份。
     */
    heldImagesStackRef.current.push(cacheManager.holdReferenced());
    setViewStack((prev) => [...prev, view]);
  }, []);

  /**
   * 弹出一层，回到上一个视图。
   *
   * 连播会话要一并重置：`listId` 是「一次连播会话」的标识，离开详情再进来
   * 应该是**新会话**，沿用旧的会让服务端接着上次的位置推。
   *
   * 滚动位置不需要在这里处理 —— 退回首页帖子流时由下面的 layout effect 统一
   * 还原。那一刻帖子流还没重新挂上，在这里写 `scrollTop` 会被夹到 0。
   */
  const popView = useCallback(() => {
    setClosingDetail(false);
    setViewStack((prev) => prev.slice(0, -1));
    videoListIdRef.current = "";
  }, []);

  /*
   * 回退时放开已经回到的那一层不再需要的封面（组件卸载时清空整栈）。
   *
   * `unpin` 只是把条目从 `pinned` 里摘掉；对「已经没有引用」的条目它会顺手
   * 排一个 20 秒后的回收（见 `imageCacheManager.unpin`），这是正确的 ——
   * 该由正常的 LRU 接管了。这个 20 秒不会被浪费在多等上：
   * - 回来这一帧的渲染里，`RemoteThumb` 的惰性初值就 `peek` 过一遍，
   *   `peek` 内部 `cancelEviction`（渲染早于 layout effect，所以是**先**
   *   取消、这里**后**排）；
   * - 紧接着的子组件 effect 建立 `IntersectionObserver`，视口内那些图马上
   *   `request` 把引用加回来，`request` 里 `prev === 0` 分支又会
   *   `cancelEviction`。
   * 两条路任一生效就够，且都在下一帧内完成，远早于 20 秒。
   */
  useLayoutEffect(() => {
    const stack = heldImagesStackRef.current;
    while (stack.length > viewStack.length) {
      const released = stack.pop();
      if (released && released.length) cacheManager.unpin(released);
    }
  }, [viewStack.length]);

  /* 组件被销毁时（切页、热更新）也要放开，否则这些条目会一直被保护 */
  useEffect(() => {
    return () => {
      const stack = heldImagesStackRef.current;
      heldImagesStackRef.current = [];
      for (const held of stack) {
        if (held.length) cacheManager.unpin(held);
      }
    };
  }, []);

  /*
   * 退回首页帖子流后把滚动位置写回去。
   *
   * # 触发条件
   *
   * 「上一帧栈顶有视图、这一帧空了」= 刚刚从内容视图回到首页帖子流。首次挂载
   * （上一帧也是空）和多级回退的中间步（这一帧仍有视图）都不会进来。
   *
   * # 为什么是 `useLayoutEffect`
   *
   * 它在 DOM 提交之后、浏览器**绘制之前**同步执行。放在这里恢复，用户看到的
   * 第一帧就已经在原来的位置上；换成 `useEffect`（绘制后）会先闪一下顶部再
   * 跳回来，正是要修的那个观感。
   *
   * # 为什么这里能量准
   *
   * 虚拟器在页面隐藏期间仍保留已测行高，列表重新挂载时可直接用此前的总高定位。
   * 重新布局或字体结算仍可能改变行高，因此由 [`settleScrollTop`] 补两帧。
   */
  useLayoutEffect(() => {
    const prevView = prevViewRef.current;
    prevViewRef.current = baseView;

    if (baseView) return; // 仍在内容视图里
    if (!prevView) return; // 本来就在首页帖子流
    /* 记到的是 0（离开时就在顶部）或压根没记过：没什么可还原的 */
    const target = feedScrollRef.current;
    if (target == null || target <= 0) return;
    /*
     * 走到这里首页帖子流已经渲染并提交了，哨兵一定在文档里。取不到滚动
     * 祖先只可能是页面被塞进了别的容器（理论上不存在），静默放弃即可。
     */
    const scroller = readScrollAncestor(sentinelRef.current);
    if (!scroller) return;
    settleScrollTop(scroller, target);
  }, [baseView]);

  /**
   * 打开某条内容（详情）。
   *
   * `origin` 是可选的打开动画起点（被点卡片的封面矩形）。有起点时详情里的
   * 媒体舞台会从那个矩形缩放到位（FLIP）；没有则退化成轻量淡入。
   */
  const openEntry = useCallback(
    (entry: FeedEntry, origin?: DOMRect | null) =>
      pushView({ kind: "detail", entry, origin }),
    [pushView],
  );

  /** 打开作者主页（`origin` = 被点头像/昵称的矩形）。 */
  const openAuthor = useCallback(
    (authorId: string, origin?: DOMRect | null) =>
      pushView({ kind: "profile", authorId, origin }),
    [pushView],
  );

  /** 打开合集详情（从作者主页的「合集」Tab 里点进来）。 */
  const openVolume = useCallback(
    (volumeId: string) => pushView({ kind: "volume", volumeId }),
    [pushView],
  );

  /**
   * 刷新未读角标。
   *
   * ⚠️ 用的是 [`unreadTotalCount`] 而不是服务端的 `total` —— 那个字段只统计
   * 互动提醒（赞/收藏/回复/粉丝/@），系统消息与活动通知一条都不算，导致
   * 「有未读但角标不亮」。详见 `types/feed.ts` 里该函数的注释。
   *
   * 失败**静默**（见 `unreadTotal` 的注释）：`fetchSklandUnreadCount` 失败时
   * 返回 `null`，这里保持「没有角标」而不是把旧数字留在那儿 —— 留着一个
   * 过期的数字比没有更糟（用户点进去发现是空的）。
   *
   * ⚠️ **带会话栅栏**（[`unreadSeqRef`]）：请求发出前取号，回来时号变了说明
   * 用户已经切了账户，这次的数字属于上一个账号，必须整个丢弃 —— 包括**失败
   * 分支**。早期版本没有栅栏，切换账户时旧响应晚到会把新账号的角标清空。
   */
  const refreshUnread = useCallback(async (targetUserId: string) => {
    if (!targetUserId) {
      // 没有账户：作废任何在飞的请求，并把角标清掉
      unreadSeqRef.current += 1;
      setUnreadTotal(null);
      return;
    }
    unreadSeqRef.current += 1;
    const seq = unreadSeqRef.current;
    const count = await fetchSklandUnreadCount(targetUserId);
    // 期间又切了账户：这次结果作废，别写进新账号的状态里
    if (seq !== unreadSeqRef.current) return;
    setUnreadTotal(count ? Math.max(0, unreadTotalCount(count)) : null);
  }, []);

  /**
   * 账户就绪 / 切换账户时拉一次未读角标。
   *
   * 只在**首页帖子流**刷新：进消息中心 / 收藏 / 合集时不必重复打这个
   * 请求（它们自己会拉真实数据）。但**从消息中心退回首页时要重拉** ——
   * 用户在那边可能已读过一部分，角标要跟上。
   *
   * ⚠️ **切换账户时先把角标清空**再发请求。不清的话，在新账号的数字回来
   * 之前，标题栏上挂的是**上一个账号**的未读数 —— 用户切过去第一眼看到的
   * 是别人的数字，这正是「消息和账号对不上」。
   *
   * 只在 `userId` **真的变了**时清：从消息中心退回首页也会重跑这个 effect，
   * 那时账户没变，闪一下再回来是没必要的抖动。
   */
  useEffect(() => {
    if (!userId) return;
    if (currentView) return;
    if (unreadOwnerRef.current !== userId) {
      unreadOwnerRef.current = userId;
      setUnreadTotal(null);
    }
    void refreshUnread(userId);
  }, [currentView, refreshUnread, userId]);

  /**
   * 活动 / 通知里的 `link` → 本应用能打开的目标。
   *
   * 两类链接（见 `parseNotificationLink`）：
   * - `skland://detail?id=<itemId>` → 社区帖子。活动接口**只给 id 不给内容**，
   *   所以先用 `fetchSklandFeedItem` 换回完整条目再压栈 —— `FeedItemDetail`
   *   是 `FeedEntry` 的超集（同样的 `item` / `user` / `itemRts` / `itemRel`），
   *   能直接喂给详情视图。取详情失败（帖子被删、无权限）时退回网页版，
   *   而不是弹一个空壳详情。
   * - `skland://web?url=...` / 裸 http(s) → 交给内置浏览器。
   */
  const openNotificationLink = useCallback(
    async (link: string) => {
      const parsed = parseNotificationLink(link);
      if (!parsed) return;

      if ("url" in parsed) {
        openInAppBrowser(parsed.url);
        return;
      }
      if ("tagId" in parsed) {
        pushView({ kind: "tag", tagId: parsed.tagId, origin: null });
        return;
      }

      const detail = await fetchSklandFeedItem(userId, parsed.itemId);
      if (detail) {
        // 从消息里点进来没有卡片可量 → 不传起点，退化成轻量淡入
        pushView({ kind: "detail", entry: detail, origin: null });
        return;
      }
      openInAppBrowser(`https://www.skland.com/article?id=${parsed.itemId}`);
    },
    [pushView, userId],
  );

  /**
   * 在点击时把一个元素量成起点矩形。
   *
   * 优先取**卡片封面图**（视觉主体），退到整张卡片 —— 卡片整体含标题/按钮，
   * 从它缩放会带上一堆不该放大的小字。
   */
  const captureCardOrigin = useCallback(
    (target: EventTarget | null): DOMRect | null => {
      const el = target instanceof Element ? target : null;
      if (!el) return null;
      // 卡片根带 data-feed-card；从点击点向上找它，再取里面的封面图
      const card = el.closest<HTMLElement>("[data-feed-card]");
      const cover = card?.querySelector<HTMLElement>("[data-feed-cover]");
      const rect = (cover ?? card)?.getBoundingClientRect();
      if (!rect || rect.width <= 0 || rect.height <= 0) return null;
      return rect;
    },
    [],
  );

  /**
   * 更新列表里某一项的互动状态。
   *
   * 详情视图里的点赞/收藏/评论成功后调它回写，避免「详情里显示已赞、
   * 返回后列表还是未赞」。
   */
  const handleEntryChanged = useCallback((itemId: string, patch: EntryPatch) => {
    setEntries((prev) =>
      prev.map((entry) =>
        entry.item.id === itemId ? applyEntryPatch(entry, patch) : entry,
      ),
    );
    // 离开后会被恢复的瀑布流快照也要同步回写，避免返回时显示旧状态
    mutateCachedFeedEntries(itemId, (entry) => applyEntryPatch(entry, patch));
    // 函数式更新取最新快照：连续回写时不会用旧闭包覆盖外层状态。
    setViewStack((prev) => prev.map((view) => {
        if (view.kind !== "detail" || view.entry.item.id !== itemId) return view;
        const current = view.entry;
        const nextRts = { ...current.itemRts };
        if (patch.like !== undefined) nextRts.liked = String(Math.max(0, toCount(nextRts.liked) + (current.itemRel.like === patch.like ? 0 : patch.like ? 1 : -1)));
        if (patch.collect !== undefined) nextRts.collected = String(Math.max(0, toCount(nextRts.collected) + (current.itemRel.collect === patch.collect ? 0 : patch.collect ? 1 : -1)));
        if (patch.attitudeId !== undefined) {
          if (!current.itemRel.like) nextRts.liked = String(toCount(nextRts.liked) + 1);
          nextRts.attitudes = (nextRts.attitudes ?? []).map((a) => ({ ...a, count: String(Math.max(0, toCount(a.count) + (a.id === patch.attitudeId ? 1 : 0) - (current.itemRel.like && patch.oldAttitudeId === a.id && patch.oldAttitudeId !== patch.attitudeId ? 1 : 0))) }));
        }
        if (patch.unlike) {
          if (current.itemRel.like) nextRts.liked = String(Math.max(0, toCount(nextRts.liked) - 1));
          nextRts.attitudes = (nextRts.attitudes ?? []).map((a) => ({ ...a, count: String(Math.max(0, toCount(a.count) - (patch.oldAttitudeId === a.id ? 1 : 0))) }));
        }
        if (patch.commentDelta) nextRts.commented = String(Math.max(0, toCount(nextRts.commented) + patch.commentDelta));
        return { ...view, entry: { ...current, itemRts: nextRts, itemRel: { ...current.itemRel, like: patch.unlike ? false : patch.attitudeId ? true : patch.like ?? current.itemRel.like, collect: patch.collect ?? current.itemRel.collect } } };
      }));
    // 连播队列也要跟着改，否则播到那条时显示的还是旧状态
    setVideoQueue((prev) => prev.map((entry) => entry.item.id === itemId ? { ...entry, itemRel: { like: patch.unlike ? false : patch.attitudeId ? true : patch.like ?? entry.itemRel.like, collect: patch.collect ?? entry.itemRel.collect } } : entry));
  }, []);

  /**
   * 列表内直接点赞 / 取消点赞（不进详情）。
   *
   * 乐观更新：先按「目标状态」改本地，失败再严格回滚。后端是**显式定向**
   * （`on=true` 打 `like`、`false` 打 `cancel-like`），不是 toggle ——
   * 所以传的是 `next` 本身，而不是把它当 toggle 开关。
   */
  const handleToggleLike = useCallback(
    async (entry: FeedEntry) => {
      const itemId = entry.item.id;
      if (busyItemId) return;
      const next = !entry.itemRel.like;
      setBusyItemId(itemId);
      handleEntryChanged(itemId, { like: next });
      const ok = await setSklandFeedLike(userId, itemId, next);
      if (!ok) {
        handleEntryChanged(itemId, { like: !next });
      }
      setBusyItemId(null);
    },
    [busyItemId, handleEntryChanged, userId],
  );

  /** 列表内直接收藏 / 取消收藏（同 [`handleToggleLike`]）。 */
  const handleToggleCollect = useCallback(
    async (entry: FeedEntry) => {
      const itemId = entry.item.id;
      if (busyItemId) return;
      const next = !entry.itemRel.collect;
      setBusyItemId(itemId);
      handleEntryChanged(itemId, { collect: next });
      const ok = await setSklandFeedCollect(userId, itemId, next);
      if (!ok) {
        handleEntryChanged(itemId, { collect: !next });
      }
      setBusyItemId(null);
    },
    [busyItemId, handleEntryChanged, userId],
  );

  /**
   * 固定的 Feed 账户（设置项「Feed 固定账户」）。
   *
   * 空串 = 不固定，按普通逻辑选第一个可用账户。
   */
  const [pinnedUserId, setPinnedUserId] = useState<string>("");

  /**
   * 选账户：优先用**固定的**账户，否则用第一个森空岛账户。
   *
   * # 为什么要有一个「固定账户」设置项
   *
   * Feed 页的内容（点赞/收藏/关注态、关注流、消息中心）全是**账户相关**的。
   * 多账户用户每次进 Feed 都要先确认下拉框里是不是自己的常用号 —— 一旦
   * 选错，点赞会落到别的账号上，而且**没有任何提示**（服务端不会告诉你
   * 「这条是另一个号点的」）。固定之后就不会再错。
   *
   * # 固定账户不在列表里时怎么办
   *
   * 账户可能被删除。这时退回第一个可用账户（见
   * [`resolveFeedAccount`]），并把失效的固定记录清掉 —— 页面不能因为
   * 一个陈旧的 id 就显示「还没有森空岛账户」。
   */
  useEffect(() => {
    void (async () => {
      const list = await getSklandAccounts();
      setAccounts(list);
      const pinned = await getFeedPinnedAccount();
      setPinnedUserId(pinned);
      const ids = list.map((account) => account.userId);
      /*
       * 固定的那个账户**已经不在列表里**（被删除了 / 换了 cred）。
       *
       * 这时把配置里的陈旧 id 清掉 —— 留着它的话，账户哪天回来了又会被
       * 自动选中，而用户早就以为「取消固定了」。
       */
      if (pinned && !ids.includes(pinned)) {
        await setFeedPinnedAccount("");
        setPinnedUserId("");
      }
      setUserId((current) =>
        resolveFeedAccount(pinned, ids) || current || ids[0] || "",
      );
    })();
  }, []);

  /** 首屏 / 刷新：新会话（换 listId），清空旧数据 */
  const loadFirstPage = useCallback(
    async (targetGameId: number, targetUserId: string) => {
      if (!targetUserId) return;
      setLoading(true);
      setFailed(false);
      /*
       * 切换账户 / 分区 / 刷新时，可能正有一次 `loadMore` 在飞。它回来的数据
       * 属于**旧会话**（旧 listId、旧 pageToken），直接追加会让新列表混进
       * 一堆不相关内容，还会把 `pageTokenRef` 写成旧游标 —— 后续翻页就断了。
       *
       * 用会话序号做栅栏：请求发出前取号，回来时号变了就整个丢弃。
       */
      sessionSeqRef.current += 1;
      const seq = sessionSeqRef.current;
      listIdRef.current = newSessionId();
      pageTokenRef.current = "";
      pagesLoadedRef.current = 0;
      pageHeightRef.current = 0;
      /*
       * 新会话 = 新列表，旧的滚动位置对新内容没有意义（甚至可能超出新的
       * 内容高度）。不清掉的话「刷新 / 换分区后再进出一次详情」会把用户
       * 拽到一个随机的位置上。
       */
      feedScrollRef.current = null;
      // 清掉退避计时，否则刷新后要干等上一次失败的 5 秒
      if (retryTimerRef.current) {
        clearTimeout(retryTimerRef.current);
        retryTimerRef.current = null;
      }

      /*
       * 关注流走的是**另一个端点**（`/api/v2/feed/index`），参数完全不同：
       * 没有 `gameId` / `cateId` / `sortType` / `list_id`，只有 `pageSize` 与
       * `pageToken`。服务端也不接受 `list_id` —— 传了不会报错，但那一页的
       * 会话标识就没意义了。
       */
      const page =
        feedTab === "follow"
          ? await fetchSklandFollowFeed(
              targetUserId,
              "",
              FOLLOW_FEED_PAGE_SIZE,
            )
          : await fetchSklandFeed({
              userId: targetUserId,
              gameId: targetGameId,
              sort: "recommend" satisfies FeedSort,
              listId: listIdRef.current,
              pageSize: FEED_PAGE_SIZE,
            });

      // 期间又切了账户/分区：这次结果作废
      if (seq !== sessionSeqRef.current) return;

      if (page) {
        setEntries(page.list);
        setHasMore(page.hasMore);
        pageTokenRef.current = page.pageToken;
        pagesLoadedRef.current = 1;
        // 连播队列从同一批数据里筛视频帖：首屏就有内容可连播，不必再等一次请求
        setVideoQueue(page.list.filter((entry) => entry.item.viewKind === 1));
      } else {
        setEntries([]);
        setHasMore(false);
        setVideoQueue([]);
        setFailed(true);
      }
      setLoading(false);
    },
    [feedTab],
  );

  const beginFeedSwitch = useCallback(() => {
    sessionSeqRef.current += 1;
    setEntries([]);
    setVideoQueue([]);
    setHasMore(false);
    setLoading(true);
  }, []);

  const handleFeedTabChange = useCallback(
    (nextFeedTab: "recommend" | "follow") => {
      if (nextFeedTab === feedTab) return;
      beginFeedSwitch();
      setFeedTab(nextFeedTab);
    },
    [beginFeedSwitch, feedTab],
  );

  const handleGameFilterChange = useCallback(
    (nextGameId: number) => {
      if (nextGameId === gameId) return;
      beginFeedSwitch();
      setGameId(nextGameId);
    },
    [beginFeedSwitch, gameId],
  );

  useEffect(() => {
    const scroller = feedScrollerRef.current;
    if (!scroller || entries.length === 0) return;

    let startY: number | null = null;
    let distance = 0;
    const resetPull = () => {
      startY = null;
      distance = 0;
      setPullDistance(0);
    };
    const handleTouchStart = (event: TouchEvent) => {
      if (scroller.scrollTop > 0 || loading) {
        startY = null;
        return;
      }
      startY = event.touches.item(0)?.clientY ?? null;
    };
    const handleTouchMove = (event: TouchEvent) => {
      if (startY === null) return;
      if (scroller.scrollTop > 0) {
        resetPull();
        return;
      }

      const currentY = event.touches.item(0)?.clientY;
      if (currentY === undefined) return;
      const rawDistance = currentY - startY;
      if (rawDistance <= 0) {
        distance = 0;
        setPullDistance(0);
        return;
      }

      if (event.cancelable) event.preventDefault();
      distance = Math.min(rawDistance, PULL_TO_REFRESH_MAX);
      setPullDistance(distance);
    };
    const handleTouchEnd = () => {
      const shouldRefresh = distance >= PULL_TO_REFRESH_THRESHOLD && !loading;
      resetPull();
      if (!shouldRefresh) return;

      setPullRefreshing(true);
      void loadFirstPage(gameId, userId).finally(() =>
        setPullRefreshing(false),
      );
    };

    scroller.addEventListener("touchstart", handleTouchStart, {
      passive: true,
    });
    scroller.addEventListener("touchmove", handleTouchMove, {
      passive: false,
    });
    scroller.addEventListener("touchend", handleTouchEnd, { passive: true });
    scroller.addEventListener("touchcancel", resetPull, { passive: true });

    return () => {
      scroller.removeEventListener("touchstart", handleTouchStart);
      scroller.removeEventListener("touchmove", handleTouchMove);
      scroller.removeEventListener("touchend", handleTouchEnd);
      scroller.removeEventListener("touchcancel", resetPull);
    };
  }, [entries.length, gameId, loading, loadFirstPage, userId]);

  /*
   * 直播条随滚动收起：向下滚隐藏，向上滚或回到顶部再出现。
   *
   * 直播条是帖子流滚动容器的兄弟节点（在滚动区之外），固定占一条高度。
   * 向下浏览时把它收起来，把空间让给帖子；监听挂在真正的滚动容器上，
   * `entries.length > 0` 让列表重挂载（刷新 / 切分区 / 从内容视图返回）后
   * 能重新绑到新节点上，同时把收起状态复位。
   */
  const liveVisible = feedTab !== "follow" && Boolean(liveNav?.liveId);
  const liveHideEnabled = liveVisible && !currentView;
  const hasEntries = entries.length > 0;
  useEffect(() => {
    setLiveHidden(false);
    if (!liveHideEnabled) return;
    const scroller = feedScrollerRef.current;
    if (!scroller) return;
    let lastTop = scroller.scrollTop;
    let frame = 0;
    const update = () => {
      frame = 0;
      const top = scroller.scrollTop;
      const delta = top - lastTop;
      lastTop = top;
      if (top <= 8) {
        setLiveHidden(false);
      } else if (delta > 4) {
        setLiveHidden(true);
      } else if (delta < -4) {
        setLiveHidden(false);
      }
    };
    const schedule = () => {
      if (!frame) frame = window.requestAnimationFrame(update);
    };
    scroller.addEventListener("scroll", schedule, { passive: true });
    return () => {
      if (frame) cancelAnimationFrame(frame);
      scroller.removeEventListener("scroll", schedule);
    };
  }, [liveHideEnabled, feedTab, userId, gameId, hasEntries]);

  /**
   * 补一页：沿用同一会话的 listId 与 pageToken。
   *
   * # 「静默」的含义
   *
   * 默认 `silent = true`：正常补页**不点亮** `loadingMore`，底部状态条不闪。
   * 只有水位已经见底（再等就真要看到空白了）时才传 `silent = false`，
   * 那时给一个明确的「正在加载」。
   *
   * # 失败不关 `hasMore`
   *
   * 旧实现在失败时 `setHasMore(false)` —— 一次瞬时故障（熔断、断网、代理没起来）
   * 就把列表**永久**变成「没有更多了」，只能整页刷新才能恢复。这正是
   * 「拉到底没加载新的」的主要来源。现在失败只做退避（`LOAD_MORE_RETRY_DELAY`），
   * `hasMore` 保持原样，继续滚会再试。
   */
  const fetchInFlightRef = useRef(false);
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /**
   * 「立刻重估水位」的入口（由 [`useScrollWatermark`] 填进来）。
   *
   * 补页失败退避到点后要主动踢一脚：那时用户可能停在底部没动，不会有新的
   * scroll / resize 事件，光清掉退避标志没人会再来问 —— 表现是「等 5 秒后
   * 仍然不加载」。
   */
  const watermarkKickRef = useRef<() => void>(() => {});
  const loadMore = useCallback(
    async (silent = true, pageSize: number = FEED_PAGE_SIZE): Promise<FeedEntry[]> => {
      if (!userId || fetchInFlightRef.current || loading || !hasMore) return [];
      // 退避期内不自动补（用户手动刷新会重新走 loadFirstPage，不受影响）
      if (retryTimerRef.current) return [];

      fetchInFlightRef.current = true;
      const seq = sessionSeqRef.current;
      if (!silent) setLoadingMore(true);

      // 关注流走另一个端点（参数只有 pageSize / pageToken），见 loadFirstPage。
      const page =
        feedTab === "follow"
          ? await fetchSklandFollowFeed(
              userId,
              pageTokenRef.current,
              FOLLOW_FEED_PAGE_SIZE,
            )
          : await fetchSklandFeed({
              userId,
              gameId,
              listId: listIdRef.current,
              pageToken: pageTokenRef.current,
              pageSize,
            });

      // 期间刷新/切分区了：这一页属于旧会话，丢弃
      if (seq !== sessionSeqRef.current) {
        fetchInFlightRef.current = false;
        if (!silent) setLoadingMore(false);
        return [];
      }

      const knownIds = new Set(entries.map((entry) => entry.item.id));
      const freshEntries = page?.list.filter((e) => !knownIds.has(e.item.id)) ?? [];
      if (page) {
        // 去重：服务端偶尔会重复塞同一条运营内容
        setEntries((prev) => {
          const seen = new Set(prev.map((entry) => entry.item.id));
          return [...prev, ...page.list.filter((e) => !seen.has(e.item.id))];
        });
        // 新拉到的视频帖接着进连播队列（去重，避免同一条被排两次）
        setVideoQueue((prev) => {
          const known = new Set(prev.map((entry) => entry.item.id));
          const fresh = page.list.filter(
            (entry) => entry.item.viewKind === 1 && !known.has(entry.item.id),
          );
          return fresh.length > 0 ? [...prev, ...fresh] : prev;
        });
        setHasMore(page.hasMore);
        pageTokenRef.current = page.pageToken;
        pagesLoadedRef.current += 1;
        /*
         * 空页但 `hasMore` 仍为真：服务端偶尔这么回。此时水位永远补不满，
         * 会变成「一直请求、一直不增加内容」的死循环，直接当成到底。
         */
        if (page.list.length === 0) setHasMore(false);
      } else {
        /*
         * 失败：**保持** `hasMore`，只做退避。一次瞬时失败不该让列表
         * 永久变成「没有更多了」。
         *
         * 退避到点后主动敲一次水位：失败期间用户可能一直停在底部没动过，
         * 不会有新的 scroll / resize 事件，光「清掉 ref」没人会再来问 ——
         * 表现是「等 5 秒后仍然不加载」，必须自己踢一脚。
         */
        if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
        retryTimerRef.current = setTimeout(() => {
          retryTimerRef.current = null;
          watermarkKickRef.current();
        }, LOAD_MORE_RETRY_DELAY);
      }

      if (!silent) setLoadingMore(false);
      fetchInFlightRef.current = false;
      return freshEntries;
    },
    [entries, feedTab, gameId, hasMore, loading, userId],
  );

  /**
   * 指向最新 `loadMore` 的 ref。
   *
   * 水位回调只建一次（不随 `loadMore` 换引用重建），也不必把它塞进依赖里。
   */
  const loadMoreRef = useRef(loadMore);
  loadMoreRef.current = loadMore;

  /**
   * 账户 / 游戏 / Tab 变化 → 重新拉首屏。
   *
   * `feedTab` 必须在依赖里：切到「关注」是换**端点**，不复用推荐流的
   * 任何状态（`list_id` / `pageToken` 都属于另一套游标）。
   */
  useEffect(() => {
    if (!userId) return;
    void loadFirstPage(gameId, userId);
  }, [feedTab, gameId, loadFirstPage, userId]);

  /**
   * 维护「1 页缓冲」的水位。
   *
   * # 模型
   *
   * 只保留 `PREFETCH_AHEAD_PAGES` 页缓冲。列表较长时不靠 ResizeObserver
   * 一路预取，只有接近底部才会继续请求下一页。
   *
   * 这样做的两个直接好处（对比旧的「触底哨兵 + rootMargin」）：
   * 1. **不会卡住**：旧实现依赖 `IntersectionObserver` 的进/出边沿，追加内容后
   *    哨兵若没真正离开边界，就再也不会有下一次 `true`，表现为「拉到底没反应」。
   *    水位是每次滚动/尺寸变化都重算的，不存在「错过一次就永久失效」。
   * 2. **不用怕一次失败**：`loadMore` 失败不再关掉 `hasMore`，退避 5 秒后
   *    水位判断会自然再触发一次。
   *
   * # 为什么先算「一页多高」
   *
   * 纵向卡片的高度随图集数量和标题变化，固定条数不对应固定高度。所以
   * `pageHeight` 必须是**实测**的：
   * 已渲染内容总高 ÷ 已成功加载的页数。内容还在加载、页数未知时返回 0，
   * 此时按「至少一屏」兜底，避免把还没量准的高度当成「已经到底」。
   */
  const handleWatermark = useCallback(
    (remainingPages: number) => {
      if (!hasMore || loading) return;

      setNearBottom(remainingPages <= PREFETCH_AHEAD_PAGES);
      // `remainingPages` 是 `Infinity`（还没量出页高）时，这个比较天然为 false，
      // 走不到下面的补页分支 —— 但首屏只有一页、页高还没算出来时又必须补，
      // 所以下面单独处理。
      if (remainingPages === Number.POSITIVE_INFINITY) return;

      if (remainingPages <= PREFETCH_AHEAD_PAGES) {
        /*
         * 还剩不到 1 页 → 静默补一页。
         * 已经见底（≤ 0.5 页）时不再静默 —— 那时用户就在边界上等着，
         * 该给一个明确的「正在加载」，否则看起来像没反应。
         */
        void loadMoreRef.current(remainingPages > 0.5);
      }
    },
    [hasMore, loading],
  );

  const { kick: kickWatermark } = useScrollWatermark(
    sentinelRef,
    /*
     * 进内容视图后虚拟列表被卸载（哨兵不在文档里），但 `entries` 还在 ——
     * 只用 `entries.length > 0` 的话这个 effect 不会重跑，监听仍挂在已卸载的
     * 列表滚动区上并可能凭空补页。
     *
     * 把「虚拟列表在场」并进开关，退出时清理、回来时重建（重建那一帧正好接上
     * 已经还原好的滚动位置）。
     */
    entries.length > 0 && !currentView,
    () => pagesLoadedRef.current,
    handleWatermark,
  );
  // 接到 ref 上供 `loadMore` 的退避回调使用（loadMore 是早期声明的，拿不到它）
  watermarkKickRef.current = kickWatermark;

  /*
   * ⚠️ 这里**故意没有**「整份 `entries` 图片预热」effect（2026-12 移除）。
   *
   * 旧实现把列表里全部封面一次性塞进 `cacheManager.prefetch`，有两个致命放大：
   * 1. **随页数增长**：每补一页多 20 条，effect 重跑就把整份列表再排一遍，
   *    加载 10 页之后每次触发要伺候 200 张图；
   * 2. **绕过可见性**：预热不看卡片在不在视口，连没渲染到的封面也照样下载、
   *    照样被 `RemoteThumb` 的 decode 探针解码成完整位图（`halfScreen`
   *    580×871 解码后约 2MB，200 张就 400MB+），而 `SMART_MAX_SIZE_MB`
   *    只统计**编码后**字节，根本拦不住。
   *
   * 预热职责现在在 `RemoteThumb` 内部（`rootMargin: 400px` 的
   * `IntersectionObserver`，滑出缓冲带即释放）：范围与「用户眼前看到什么」
   * 挂钩，而不是与「后台已经拉了多少页」挂钩。搜索页与作者主页同理。
   */

  /**
   * 连播队列补货：当前视频播完，队列里没有下一条时，用**视频流**再拉一页。
   *
   * # 为什么不能直接复用 `loadMore`
   *
   * 推荐流的游标是 `pageToken`（数字串），视频流的游标是 `startId`（内容 id），
   * 两者不是一套东西。这里用独立的会话（`videoListIdRef`）与独立游标，
   * 起点是当前队列**最后一条**的 `item.id`。
   *
   * 拉回来的条目**也**并入主列表（用同一个去重规则），这样用户关掉详情回到
   * 首页帖子流时能看到刚连播过的那些视频 —— 否则会「播了一堆，列表里一条都没有」。
   */
  const videoLoadingRef = useRef(false);
  const handleVideoQueueExhausted = useCallback(async () => {
    if (!userId || videoLoadingRef.current) return;
    videoLoadingRef.current = true;

    if (!videoListIdRef.current) videoListIdRef.current = newSessionId();
    const last = videoQueue[videoQueue.length - 1];
    if (!last) {
      videoLoadingRef.current = false;
      return;
    }

    const page = await fetchSklandVideoFeed({
      userId,
      startId: last.item.id,
      pageSize: FEED_PAGE_SIZE,
      listId: videoListIdRef.current,
    });

    if (page) {
      const known = new Set(videoQueue.map((entry) => entry.item.id));
      const fresh = page.list.filter(
        (entry) => !known.has(entry.item.id) && entry.item.viewKind === 1,
      );
      if (fresh.length > 0) {
        setVideoQueue((prev) => [...prev, ...fresh]);
        // 并入主列表（用户回到首页帖子流时也看得到）
        setEntries((prev) => {
          const seen = new Set(prev.map((entry) => entry.item.id));
          return [...prev, ...page.list.filter((entry) => !seen.has(entry.item.id))];
        });
      }
    }
    videoLoadingRef.current = false;
  }, [userId, videoQueue]);

  /**
   * 从详情 / 搜索里点作者、点内容 —— 一律**压栈**。
   *
   * 不再有「先关上一层」这一步：这些视图是页面而不是弹窗，两层同时在场
   * 不违反任何玻璃约束，返回键弹栈就回到了上一层。
   * （早先弹窗时代必须互斥，理由见文件头 §三个内容视图。）
   */
  const handleOpenAuthorFromDetail = openAuthor;
  const handleOpenEntryFromSearch = openEntry;

  const gameLabel = useCallback(
    (id: number) => {
      const key = FEED_GAME_LABEL_KEY[id];
      return key ? t(key) : String(id);
    },
    [t],
  );

  const gameOptions = useMemo(() => [GAME_ALL, 1, 2, 3, 4, 100, 101], []);

  /**
   * 游戏分区筛选的胶囊选项。
   *
   * 单独 `useMemo`：工具条每次渲染都会重建 `options` 数组的话，
   * `FeedSegmented` 的每一项都会重新渲染（七个按钮 × 每次滚动/点赞）。
   */
  const gameFilterOptions = useMemo(
    () =>
      gameOptions.map((id) => ({ value: id, label: gameLabel(id) })),
    [gameLabel, gameOptions],
  );

  /**
   * 账户下拉选项：带头像。
   *
   * 头像与昵称分开传（`icon` / `label`）而不是拼进 `label`：`GlassSelect`
   * 内部据此把两者放进同一条 `items-center` 的 flex 行，触发器与菜单项共用
   * 同一段对齐逻辑，昵称不会再比头像低半行（那是文字默认行高 1.5 造成的）。
   *
   * 头像缺失时走 `SelectAvatar` 的首字兜底 —— 老账户没缓存过用户资料时
   * `account.avatar` 是空的，直接给 `<img src="">` 会是一块裂图占位。
   */
  const accountOptions = useMemo(() => {
    // 昵称重复时才在右侧补 userId 尾号：多服小号常同名，不补就分不清；
    // 昵称唯一时补上只是噪音。
    const nameCount = new Map<string, number>();
    for (const account of accounts) {
      const name = account.nickname || account.userId;
      nameCount.set(name, (nameCount.get(name) ?? 0) + 1);
    }
    return accounts.map((account) => {
      const name = account.nickname || account.userId;
      const duplicated = (nameCount.get(name) ?? 0) > 1;
      /*
       * 被固定的账户在右侧标一下（`hint` 只在菜单行内显示，触发器里不显示）。
       *
       * 固定的意义就是「每次进来都用它」—— 用户从下拉里挑别的号时，
       * 看到「已固定」标记才知道自己偏离了设置。昵称重复时 userId 尾号
       * 已经占了 `hint` 的位置，那种情况下用固定标记覆盖它（固定比
       * 「分清同名」更重要 —— 同名的号靠头像也能分）。
       */
      const pinned = account.userId === pinnedUserId;
      return {
        value: account.userId,
        label: name,
        icon: <SelectAvatar src={account.avatar} name={name} />,
        hint: pinned
          ? t("media_feed_page.account_pinned_hint")
          : duplicated
            ? account.userId
            : undefined,
      };
    });
  }, [accounts, pinnedUserId, t]);

  const activeAccount = accounts.find((account) => account.userId === userId);
  const activeAccountName =
    activeAccount?.nickname || activeAccount?.userId || userId;

  useEffect(() => {
    if (!accountMenuOpen) return;

    const dismissOutside = (event: PointerEvent) => {
      if (
        event.target instanceof Node &&
        !accountMenuRef.current?.contains(event.target)
      ) {
        setAccountMenuOpen(false);
      }
    };
    const dismissOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setAccountMenuOpen(false);
      accountMenuTriggerRef.current?.focus();
    };

    document.addEventListener("pointerdown", dismissOutside);
    document.addEventListener("keydown", dismissOnEscape);
    return () => {
      document.removeEventListener("pointerdown", dismissOutside);
      document.removeEventListener("keydown", dismissOnEscape);
    };
  }, [accountMenuOpen]);

  /*
   * Stream cards each own one live material blur layer. Keep overscan at 1 so
   * the mounted glass surfaces stay bounded; discovery grids remain flat.
   */
  const listVirtualizer = useVirtualizer({
    count: entries.length + 1,
    getScrollElement: () => feedScrollerRef.current,
    estimateSize: (index) => (index === entries.length ? 56 : 520),
    getItemKey: (index) => entries[index]?.item.id ?? "__feed-footer__",
    overscan: 1,
  });
  const virtualRows = listVirtualizer.getVirtualItems();

  /** 连播是否启用：队列里至少两条视频才值得自动切下一条 */
  const autoAdvanceQueue =
    videoQueue.length >= VIDEO_QUEUE_MIN ? videoQueue : undefined;

  const title = t("media_feed_page.title", "森空岛");
  const subtitle = t("media_feed_page.subtitle", "首页媒体推送（推荐流）");

  /**
   * 把栈顶换成另一条内容（视频连播「播完自动下一条」/「上滑下一条」用）。
   *
   * 不能 `push`：连播一整串视频会在栈里堆出几十层，用户按返回要按几十次。
   * 连播在语义上是「同一个详情视图换了个内容」，所以原地替换栈顶。
   *
   * `animateIn: false` 是必须的：切条那一帧，上一条的**上滑/甩出动画**已经把
   * 画面推到了这个位置，新实例若再播一次打开动画（没起点时是淡入），
   * 观感就是「刚滑到位又闪一下」。可见的只有「新的一条已经就位」。
   */
  const replaceTopEntry = useCallback((entry: FeedEntry, switchDir?: "next" | "prev") => {
    setViewStack((prev) =>
      prev.length === 0
        ? [{ kind: "detail", entry, animateIn: false, switchDir }]
        : [
            ...prev.slice(0, -1),
            { kind: "detail", entry, animateIn: false, switchDir },
          ],
    );
  }, []);

  /** 详情页已加载列表到底时：按 10 条拉下一页并直接切到第一条新内容 */
  const [postNextLoading, setPostNextLoading] = useState(false);
  const handlePostLoadNext = useCallback(async () => {
    if (postNextLoading || !hasMore) return;
    setPostNextLoading(true);
    try {
      const fresh = await loadMoreRef.current(true, 10);
      if (fresh.length > 0) replaceTopEntry(fresh[0], "next");
    } finally {
      setPostNextLoading(false);
    }
  }, [hasMore, postNextLoading, replaceTopEntry]);

  /**
   * 右下角刷新 FAB：一键「回到顶部 + 强制刷新」。
   *
   * # 为什么先回顶再刷新
   *
   * `loadFirstPage` 换新会话后整份列表会被替换，旧滚动位置对新内容没有意义
   * （它自己也会把 `feedScrollRef` 清成 `null`）。如果用户滚到很深的位置才点
   * 刷新，新列表到达时虚拟列表按新内容重新布局，`scrollTop` 会被夹到一个
   * 不可预测的中间位置 —— 看起来像「刷新完落在了半截」。先把滚动容器归零，
   * 新内容到达时自然从最上方开始展示，语义与官方客户端的刷新 FAB 一致。
   *
   * # 与下拉刷新的关系
   *
   * 下拉刷新只在 `scrollTop === 0` 时识别（触摸手势，窄屏专属）；这个 FAB 是
   * 宽屏唯一的显式刷新入口（滚在深处时无需先滚回顶部），两者都走
   * `loadFirstPage` —— 同一条「换新会话 listId」的链路，不引入第二套刷新逻辑。
   */
  const handleFabRefresh = useCallback(() => {
    if (loading) return;
    const scroller = feedScrollerRef.current;
    if (scroller) scroller.scrollTop = 0;
    void loadFirstPage(gameId, userId);
  }, [gameId, loading, loadFirstPage, userId]);

  if (accounts.length === 0) {
    return (
      <div className="flex flex-col pb-28 wide:pb-8 narrow:px-4 narrow:pt-[calc(var(--safe-area-top)_+_1rem)]">
        <PageHeader title={title} description={subtitle} className="mb-4" />
        <EmptyState
          title={t("media_feed_page.no_account_title")}
          description={t("media_feed_page.no_account_desc")}
        />
      </div>
    );
  }

  /*
   * ---------- 内容视图（整窗，替换掉首页帖子流） ----------
   *
   * 三个视图都撑满 `<main>` 的内容区（`<main>` 已去掉内边距，见
   * `layouts/dashboard.tsx`），各自管理内部滚动；首页帖子流由自己的滚动区承载，
   * 在这里不适用，因为视图是「页面级」的定高布局。
   *
   * 高度用 `flex-1 min-h-0` 而不是 `h-full` / `h-dvh`：
   * - `<main>` 是 `flex-1 overflow-y-auto`，它的高度由 flex 分配得到，
   *   但**子元素的 `height:100%` 在滚动容器里解析不稳定**（规范上相对
   *   内容盒，实测会拿到内容高度导致整页一起滚）；
   * - `h-dvh` 又锁到视口高度，会把标题栏那 40 多像素也算进来，底部被裁。
   * `flex-1 min-h-0` 由父级 flex 直接给出精确高度，是唯一稳的解。
   */
  const renderView = (currentView: FeedView) => (
    <>
        {currentView.kind === "detail" ? (
          <FeedDetailView
            /*
             * key 用「内容 id + 账户」：切到另一条时整块重挂载，评论/滚动位置/
             * 播放器全部重置；换账户也要重挂载 —— 详情里的 `itemRel`
             * （我点没点过赞/收藏）与关注态都是**账户相关**的，沿用上一个账号
             * 的实例会把别人的互动状态画在这条内容上。
             */
            key={`${currentView.entry.item.id}:${userId}`}
            entry={currentView.entry}
            userId={userId}
            onBack={popView}
            onCloseStart={() => setClosingDetail(true)}
            onEntryChanged={handleEntryChanged}
            onOpenAuthor={handleOpenAuthorFromDetail}
            /* 正文 / 评论里的站内帖子链接 → 应用内详情，其余走内置浏览器 */
            onOpenLink={openNotificationLink}
            /* 共享元素打开动画的起点（点击那一刻量好的卡片封面矩形） */
            origin={currentView.origin ?? null}
            /* 连播切过来的那一条不再播打开动画（见 FeedView.animateIn） */
            animateIn={currentView.animateIn ?? true}
            /* 连播队列：只在有 2 条以上视频时启用（见 autoAdvanceQueue） */
            videoQueue={autoAdvanceQueue}
            onVideoQueueAdvance={replaceTopEntry}
            onVideoQueueExhausted={() => void handleVideoQueueExhausted()}
            switchDirection={currentView.switchDir}
            postQueue={entries}
            onPostNavigate={(target, dir) => replaceTopEntry(target, dir)}
            postHasMore={hasMore}
            postNextLoading={postNextLoading}
            onPostLoadNext={() => void handlePostLoadNext()}
            onEditItem={() => pushView({ kind: "compose", editingId: currentView.entry.item.id, initial: null })}
            onDeletedItem={(deletedId) => {
              sessionSeqRef.current += 1;
              removeCachedFeedEntry(deletedId);
              setEntries((list) => list.filter((e) => e.item.id !== deletedId));
              setVideoQueue((list) => list.filter((e) => e.item.id !== deletedId));
              setViewStack((stack) => stack.filter((v) => v.kind !== "detail" || v.entry.item.id !== deletedId));
            }}
          />
        ) : null}
        {currentView.kind === "boards" ? (
          <FeedDiscoveryView key={`boards:${userId}`} userId={userId} boards={boards} boardsLoading={!boardsLoaded} boardsFailed={boardsFailed} onReloadBoards={() => setBoardsTick((tick) => tick + 1)} onBack={popView} onOpenEntry={openEntry} onOpenAuthor={(id, avatar) => { const rect = avatar?.getBoundingClientRect(); openAuthor(id, rect && rect.width > 0 ? rect : null); }} onOpenLink={openNotificationLink} pushView={pushView} startTagId={currentView.startTagId} initialSort={currentView.initialSort} initialGameId={currentView.initialGameId} />
        ) : currentView.kind === "tag" ? (
          <FeedDiscoveryView key={`tag:${currentView.tagId}:${userId}`} userId={userId} boards={boards} onBack={popView} onOpenEntry={openEntry} onOpenAuthor={(id, avatar) => { const rect = avatar?.getBoundingClientRect(); openAuthor(id, rect && rect.width > 0 ? rect : null); }} onOpenLink={openNotificationLink} pushView={pushView} startTagId={currentView.tagId} />
        ) : currentView.kind === "web-comments" ? (
          <FeedWebComments key={`comments:${currentView.entry.item.id}:${userId}`} userId={userId} itemId={currentView.entry.item.id} authorId={currentView.entry.item.userId} onBack={popView} onOpenLink={openNotificationLink} onChanged={(delta) => { if (delta) handleEntryChanged(currentView.entry.item.id, { commentDelta: delta }); }} />
        ) : currentView.kind === "compose" ? (
          <FeedComposeView key={`compose:${currentView.editingId ?? "new"}:${userId}`} userId={userId} boards={boards} editingId={currentView.editingId} initial={currentView.initial ?? null} onBack={popView} />
        ) : currentView.kind === "creations" ? (
          <FeedCreationsView key={`creations:${userId}`} userId={userId} boards={boards} onBack={popView} onOpenEntry={openEntry} pushView={pushView} />
        ) : currentView.kind === "search" ? (
          <FeedSearchView
            /*
             * key 带 `userId`：切换账户时整块重挂载。
             *
             * 这些视图内部全是「按某次请求的结果铺开」的 state（搜索结果、
             * 搜索聚合区 `head`、未读消息、收藏列表与筛选条件），只靠 effect
             * 重跑去覆盖的话，在新数据回来之前屏幕上挂的仍是**上一个账号**的
             * 内容 —— 搜索结果、甚至别人的私信标题。重挂载是唯一能保证一次
             * 清干净的写法，也不必给每个新增 state 补一条清空逻辑（漏一条就是
             * 一个新的串号点）。
             */
            key={`search:${userId}`}
            userId={userId}
            onBack={() => {
              // 从搜索页返回首页时清掉快照：下次打开搜索仍从热词页开始
              deleteFeedViewCache(`feed:search:${userId}`);
              popView();
            }}
            onOpenEntry={handleOpenEntryFromSearch}
            /* 搜索视图交来的是头像**元素**，这里量成矩形（视图内部不关心动画实现） */
            onOpenAuthor={(authorId, avatar) => {
              const rect = avatar?.getBoundingClientRect();
              openAuthor(authorId, rect && rect.width > 0 ? rect : null);
            }}
          />
        ) : currentView.kind === "notifications" ? (
          <FeedNotificationsView
            key={`notifications:${userId}`}
            userId={userId}
            onBack={popView}
            onOpenLink={openNotificationLink}
          />
        ) : currentView.kind === "collection" ? (
          <FeedCollectionView
            key={`collection:${userId}`}
            userId={userId}
            onBack={popView}
            onOpenEntry={openEntry}
            onOpenAuthor={(authorId, avatar) => {
              const rect = avatar?.getBoundingClientRect();
              openAuthor(authorId, rect && rect.width > 0 ? rect : null);
            }}
          />
        ) : currentView.kind === "volume" ? (
          <FeedVolumeView
            key={`${currentView.volumeId}:${userId}`}
            userId={userId}
            volumeId={currentView.volumeId}
            onBack={popView}
            onOpenEntry={openEntry}
            onOpenAuthor={(authorId, avatar) => {
              const rect = avatar?.getBoundingClientRect();
              openAuthor(authorId, rect && rect.width > 0 ? rect : null);
            }}
            /* 简介里的站内帖子链接 → 应用内详情，其余走内置浏览器 */
            onOpenLink={openNotificationLink}
          />
        ) : currentView.kind === "relations" ? (
          <FeedRelationView
            key={`relations:${userId}`}
            userId={userId}
            onBack={popView}
            onOpenAuthor={(authorId, avatar) => {
              const rect = avatar?.getBoundingClientRect();
              openAuthor(authorId, rect && rect.width > 0 ? rect : null);
            }}
          />
        ) : currentView.kind === "profile" ? (
          <FeedUserProfileView
            /*
             * key 也带账户：作者主页里有**关注态与粉丝数**，那是「当前登录的
             * 我」与这个作者的关系，换账户后必须重新取，不能沿用。
             */
            key={`${currentView.authorId}:${userId}`}
            authorId={currentView.authorId}
            userId={userId}
            onBack={popView}
            onOpenEntry={openEntry}
            /* 从被点的头像/昵称缩放到主页大头像 */
            origin={currentView.origin ?? null}
            /* 主页里的「合集」Tab 点进去 → 压入合集详情 */
            onOpenVolume={openVolume}
            onOpenLink={openNotificationLink}
          />
        ) : null}
    </>
  );

  const homeStream = (
    /* 宽屏：左栏导航/筛选 + 右侧帖子流；窄屏：顶部紧凑工具区 + 全宽帖子流（同一份 DOM 切 flex 方向）。 */
    <div className="flex min-h-0 flex-1 flex-col gap-3 p-3 pb-28 sm:gap-4 sm:p-4 lg:p-6 wide:flex-row wide:pb-8 narrow:gap-0 narrow:p-0 narrow:pb-0">
      <aside className="flex min-h-0 w-56 shrink-0 flex-col gap-2 overflow-y-auto sm:w-60 lg:w-60 xl:w-64 narrow:w-full narrow:overflow-visible narrow:px-3 narrow:pt-2">
        <header className="shrink-0 px-2 pt-2 narrow:hidden">
          <img
            src="/assets/skland-logo.svg"
            alt="森空岛"
            decoding="async"
            className="h-auto w-full max-w-[138px]"
          />
        </header>

        {/*
         * 第一行工具条：窄屏下账号胶囊在左（order-1）、搜索/消息/发帖图标按钮在右；
         * 宽屏下 `contents` 消除本层盒子，子元素直接回到 `<aside>` 纵向流，桌面排布不变。
         */}
        <div className="contents narrow:flex narrow:items-center narrow:gap-2">
        <button
          type="button"
          aria-label={t("media_feed_page.search_action")}
          title={t("media_feed_page.search_action")}
          onClick={() => pushView({ kind: "search" })}
          className="lg-material feed-sidebar-panel lg-glass-interactive flex h-11 w-full shrink-0 items-center gap-3 rounded-2xl px-4 text-left text-sm font-medium text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 narrow:order-2 narrow:h-11 narrow:w-11 narrow:justify-center narrow:gap-0 narrow:px-0 narrow:rounded-xl"
        >
          <SearchIcon className="h-5 w-5 shrink-0" />
          <span className="narrow:hidden">{t("media_feed_page.search_action")}</span>
        </button>

        <div
          ref={accountMenuRef}
          className="lg-material feed-sidebar-panel relative z-20 shrink-0 rounded-2xl p-1.5 narrow:order-1 narrow:min-w-0 narrow:flex-1 narrow:p-1"
        >
          <button
            ref={accountMenuTriggerRef}
            type="button"
            aria-expanded={accountMenuOpen}
            aria-controls="feed-account-actions"
            onClick={() => setAccountMenuOpen((open) => !open)}
            className="lg-glass-interactive relative z-0 flex w-full items-center gap-2 rounded-xl px-2 py-1.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 narrow:min-h-9 narrow:px-1.5 narrow:py-1"
          >
            <span className="block h-8 w-8 shrink-0 overflow-hidden rounded-full wide:h-10 wide:w-10">
              <SelectAvatar
                src={activeAccount?.avatar}
                name={activeAccountName || t("media_feed_page.title")}
              />
            </span>
            <span className="min-w-0 flex-1 truncate text-sm font-semibold text-foreground">
              {activeAccountName || t("media_feed_page.title")}
            </span>
            <ChevronDownIcon
              size={14}
              className={[
                "shrink-0 text-muted transition-transform",
                accountMenuOpen ? "rotate-180" : "",
              ].join(" ")}
            />
          </button>

          {accountMenuOpen ? (
            <div
              id="feed-account-actions"
              aria-label={activeAccountName}
              className="lg-material absolute left-0 right-0 top-full z-30 mt-2 overflow-hidden rounded-xl border border-separator/70 shadow-xl narrow:left-0 narrow:right-auto narrow:w-[min(20rem,calc(100vw-1.5rem))]"
            >
              <div className="max-h-[70vh] overflow-y-auto p-2 narrow:[&_button]:py-2.5">
                {accounts.length > 1 ? (
                  <>
                    <div className="mb-2 space-y-1">
                      {accountOptions.map((option) => (
                        <button
                          key={option.value}
                          type="button"
                          aria-current={
                            option.value === userId ? "true" : undefined
                          }
                          onClick={() => {
                            if (option.value !== userId) beginFeedSwitch();
                            setUserId(option.value);
                            setAccountMenuOpen(false);
                          }}
                          className={[
                            "flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-sm hover:bg-foreground/[0.06] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50",
                            option.value === userId
                              ? "bg-primary/10 text-primary"
                              : "text-foreground",
                          ].join(" ")}
                        >
                          <span className="block h-10 w-10 shrink-0 overflow-hidden rounded-full">
                            {option.icon}
                          </span>
                          <span className="min-w-0 flex-1 truncate">
                            {option.label}
                          </span>
                          {option.hint ? (
                            <span className="shrink-0 text-[10px] text-muted">
                              {option.hint}
                            </span>
                          ) : null}
                        </button>
                      ))}
                    </div>
                    <div className="mb-2 border-t border-separator/60" />
                  </>
                ) : null}

                <div className="space-y-1">
                  <button
                    type="button"
                    onClick={() => {
                      setAccountMenuOpen(false);
                      pushView({
                        kind: "compose",
                        editingId: null,
                        initial: null,
                      });
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-sm text-foreground hover:bg-foreground/[0.06] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
                  >
                    <EditIcon className="h-4 w-4" />
                    {t("media_feed_page.compose_title")}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setAccountMenuOpen(false);
                      pushView({ kind: "creations" });
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-sm text-foreground hover:bg-foreground/[0.06] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
                  >
                    <BookmarkIcon className="h-4 w-4" />
                    {t("media_feed_page.creations_title")}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setAccountMenuOpen(false);
                      pushView({ kind: "boards" });
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-sm text-foreground hover:bg-foreground/[0.06] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
                  >
                    <UsersIcon className="h-4 w-4" />
                    {t("media_feed_page.boards_title")}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setAccountMenuOpen(false);
                      pushView({ kind: "notifications" });
                    }}
                    className="relative flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-sm text-foreground hover:bg-foreground/[0.06] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
                  >
                    <BellIcon className="h-4 w-4" />
                    {t("media_feed_page.notifications_action")}
                    {unreadTotal !== null && unreadTotal > 0 ? (
                      <span className="ml-auto inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-danger px-1 text-[9px] font-bold leading-none text-danger-foreground">
                        {unreadTotal > 99 ? "99+" : unreadTotal}
                      </span>
                    ) : null}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setAccountMenuOpen(false);
                      pushView({ kind: "collection" });
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-sm text-foreground hover:bg-foreground/[0.06] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
                  >
                    <BookmarkIcon className="h-4 w-4" />
                    {t("media_feed_page.collection_action")}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setAccountMenuOpen(false);
                      pushView({ kind: "relations" });
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-sm text-foreground hover:bg-foreground/[0.06] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
                  >
                    <UsersIcon className="h-4 w-4" />
                    {t("media_feed_page.relations_action")}
                  </button>
                </div>
              </div>
            </div>
          ) : null}
        </div>

        {/* 窄屏专属快捷入口：森空岛消息（带未读角标）与发帖；走现有视图栈，复用现有状态。 */}
        <button
          type="button"
          onClick={() => pushView({ kind: "notifications" })}
          aria-label={t("media_feed_page.notifications_action")}
          title={t("media_feed_page.notifications_action")}
          className="lg-material-flat lg-glass-interactive relative hidden h-11 w-11 shrink-0 items-center justify-center rounded-xl text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 narrow:flex narrow:order-3"
        >
          <BellIcon className="h-5 w-5" />
          {unreadTotal !== null && unreadTotal > 0 ? (
            <span className="absolute -right-1 -top-1 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-danger px-1 text-[9px] font-bold leading-none text-danger-foreground">
              {unreadTotal > 99 ? "99+" : unreadTotal}
            </span>
          ) : null}
        </button>
        <button
          type="button"
          onClick={() => pushView({ kind: "compose", editingId: null, initial: null })}
          aria-label={t("media_feed_page.compose_title")}
          title={t("media_feed_page.compose_title")}
          className="lg-material-flat lg-glass-interactive hidden h-11 w-11 shrink-0 items-center justify-center rounded-xl text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 narrow:flex narrow:order-4"
        >
          <EditIcon className="h-5 w-5" />
        </button>
        </div>

        <section className="lg-material feed-sidebar-panel shrink-0 space-y-2 rounded-2xl p-2 narrow:flex narrow:w-full narrow:flex-row narrow:items-center narrow:gap-2 narrow:space-y-0 narrow:rounded-xl narrow:p-1.5">
          <h2 className="px-2 text-[10px] font-semibold uppercase tracking-wide text-muted narrow:hidden">
            {t("media_feed_page.feed_tabs_label")}
          </h2>
          <FeedSegmented
            ariaLabel={t("media_feed_page.feed_tabs_label")}
            variant="subtle"
            className="w-full flex-row flex-nowrap items-stretch gap-1 [&>button]:flex-1 [&>button]:px-3 [&>button]:py-1.5 narrow:w-auto narrow:flex-1 wide:flex-col wide:gap-2 wide:[&>button]:px-2.5 wide:[&>button]:py-1"
            value={feedTab}
            onChange={handleFeedTabChange}
            options={[
              {
                value: "recommend" as const,
                label: t("media_feed_page.tab_recommend"),
              },
              {
                value: "follow" as const,
                label: t("media_feed_page.tab_follow"),
              },
            ]}
          />
          <button
            type="button"
            onClick={() => pushView({ kind: "boards" })}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium text-muted transition-colors hover:bg-foreground/[0.06] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 narrow:w-auto narrow:shrink-0"
          >
            <UsersIcon className="h-3.5 w-3.5" />
            <span className="min-w-0 flex-1 truncate narrow:flex-none">{t("media_feed_page.tab_boards")}</span>
            <ChevronRightIcon className="h-3.5 w-3.5 opacity-70 narrow:hidden" />
          </button>
        </section>

        {feedTab === "recommend" ? (
          <section className="lg-material feed-sidebar-panel shrink-0 space-y-2 rounded-2xl p-2 narrow:w-full narrow:space-y-0 narrow:rounded-xl narrow:px-2 narrow:py-1">
            <h2 className="px-2 text-[10px] font-semibold uppercase tracking-wide text-muted narrow:hidden">
              {t("media_feed_page.game_filter_label")}
            </h2>
            <FeedSegmented
              ariaLabel={t("media_feed_page.game_filter_label")}
              variant="subtle"
              className="w-full flex-row flex-nowrap items-center gap-1.5 overflow-x-auto [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden [&>button]:px-3 [&>button]:py-1.5 narrow:w-full wide:flex-col wide:items-stretch wide:gap-2 wide:overflow-visible wide:[&>button]:px-2.5 wide:[&>button]:py-1"
              value={gameId}
              onChange={handleGameFilterChange}
              options={gameFilterOptions}
            />
          </section>
        ) : null}
      </aside>

      <section className="relative flex min-h-0 min-w-0 flex-1 flex-col">
      {feedTab !== "follow" && liveNav?.liveId ? (
        <div
          aria-hidden={liveHidden}
          inert={liveHidden}
          className={`mx-auto grid w-full max-w-4xl shrink-0 px-3 transition-[grid-template-rows,opacity] duration-300 ease-out ${
            liveHidden ? "grid-rows-[0fr] opacity-0" : "grid-rows-[1fr] opacity-100"
          }`}
        >
          <div className="min-h-0">
            <div
              className={`pb-3 pt-1 transition-transform duration-300 ease-out ${
                liveHidden ? "-translate-y-2" : "translate-y-0"
              }`}
            >
              <LiveBanner live={liveNav} />
            </div>
          </div>
        </div>
      ) : null}
      {feedTab !== "follow" && bulletins.length > 0 ? <div className="mb-3 flex shrink-0 flex-wrap gap-1.5 narrow:px-3 narrow:pt-1">{bulletins.slice(0, 3).map((item) => <button type="button" key={item.id} onClick={() => void openNotificationLink(item.link)} className="max-w-full truncate rounded-lg border border-separator/50 bg-foreground/[0.035] px-2.5 py-1.5 text-xs text-foreground hover:border-primary/40">{item.content?.title || `#${item.id}`}</button>)}</div> : null}

      <div className="relative min-h-0 flex-1">
        {entries.length > 0 && (pullDistance > 0 || pullRefreshing) ? (
          <div
            className="pointer-events-none absolute inset-x-0 top-2 z-20 flex justify-center"
            style={{ top: 8 + Math.min(pullDistance * 0.25, 24) }}
            role="status"
          >
            <div className="lg-control inline-flex items-center gap-2 rounded-full border border-separator/60 px-3 py-2 text-xs font-medium text-foreground">
              {pullRefreshing ? (
                <RefreshIcon className="lg-spin h-3.5 w-3.5 text-primary" />
              ) : null}
              {pullRefreshing
                ? t("media_feed_page.refreshing")
                : pullDistance >= PULL_TO_REFRESH_THRESHOLD
                  ? t("media_feed_page.release_to_refresh")
                  : t("media_feed_page.pull_to_refresh")}
            </div>
          </div>
        ) : null}

      {loading && entries.length === 0 ? (
        <LoadingBlock
          label={t("media_feed_page.loading")}
          minHeight="100%"
          className="h-full"
        />
      ) : failed ? (
        <EmptyState
          title={t("media_feed_page.load_failed")}
          description={t("media_feed_page.load_failed_desc")}
          action={
            <GlassButton
              size="sm"
              onPress={() => void loadFirstPage(gameId, userId)}
            >
              {t("media_feed_page.retry")}
            </GlassButton>
          }
        />
      ) : entries.length === 0 ? (
        <EmptyState
          title={
            feedTab === "follow"
              ? t("media_feed_page.follow_feed_empty")
              : t("media_feed_page.empty_title")
          }
          description={
            feedTab === "follow"
              ? t("media_feed_page.follow_feed_empty_desc")
              : t("media_feed_page.empty_desc")
          }
          action={
            feedTab === "follow" ? (
              <GlassButton
                size="sm"
                onPress={() => pushView({ kind: "relations" })}
              >
                {t("media_feed_page.following_tab")}
              </GlassButton>
            ) : undefined
          }
        />
      ) : (
        <div
          ref={feedScrollerRef}
          className="min-h-0 h-full overflow-y-auto overscroll-y-contain scroll-touch"
        >
          <div
            className="relative mx-auto w-full max-w-4xl"
            style={{ height: listVirtualizer.getTotalSize() }}
          >
            {virtualRows.map((virtualRow) => {
              const isFooter = virtualRow.index === entries.length;
              if (isFooter) {
                return (
                  <div
                    key={virtualRow.key}
                    data-index={virtualRow.index}
                    ref={listVirtualizer.measureElement}
                    className="absolute top-0 flex min-h-14 w-full justify-center px-2 pb-4 pt-2"
                    style={{ transform: `translateY(${virtualRow.start}px)` }}
                  >
                    {loadingMore ? (
                      <div
                        className="lg-control inline-flex h-fit items-center gap-2 rounded-full border border-separator/60 px-4 py-2"
                        role="status"
                        aria-live="polite"
                      >
                        <RefreshIcon className="lg-spin h-4 w-4 text-primary" />
                        <span className="text-sm font-medium text-foreground">
                          {t("media_feed_page.loading_more")}
                        </span>
                      </div>
                    ) : !hasMore ? (
                      <p className="text-center text-xs text-muted/70">
                        {t("media_feed_page.no_more")}
                      </p>
                    ) : nearBottom ? (
                      <span
                        className="inline-flex h-fit items-center gap-2 rounded-full border border-separator/40 bg-default-200/30 px-3 py-1.5 text-xs font-medium text-muted"
                        role="status"
                        aria-live="polite"
                      >
                        <span
                          aria-hidden
                          className="h-3 w-3 animate-spin rounded-full border-2 border-foreground/15 border-t-foreground/50"
                        />
                        {t("media_feed_page.loading")}
                      </span>
                    ) : null}
                  </div>
                );
              }

              const entry = entries[virtualRow.index];
              if (!entry) return null;

              return (
                <div
                  key={virtualRow.key}
                  data-index={virtualRow.index}
                  ref={listVirtualizer.measureElement}
                  className="absolute top-0 w-full px-3 pt-3 pb-3 narrow:px-2.5 narrow:pt-1.5 narrow:pb-1.5"
                  style={{ transform: `translateY(${virtualRow.start}px)` }}
                >
                  <FeedCard
                    layout="stream"
                    entry={entry}
                    attitudeOptions={attitudeOptions}
                    onOpen={(openedEntry, card) =>
                      openEntry(openedEntry, captureCardOrigin(card))
                    }
                    gameLabel={gameLabel(entry.item.gameId)}
                    onToggleLike={handleToggleLike}
                    onToggleCollect={handleToggleCollect}
                    onOpenAuthor={(authorId, avatar) => {
                      const rect = avatar?.getBoundingClientRect();
                      openAuthor(
                        authorId,
                        rect && rect.width > 0 ? rect : null,
                      );
                    }}
                    busy={busyItemId === entry.item.id}
                  />
                </div>
              );
            })}
            <div
              ref={sentinelRef}
              aria-hidden
              className="pointer-events-none absolute bottom-0 left-0 h-px w-px"
            />
          </div>
          {/* 窄屏让位：滚到底时最后一帖与「没有更多」提示能完整停在悬浮底部导航上方 */}
          <div aria-hidden className="shrink-0 narrow:h-24 wide:h-4" />
        </div>
      )}
      </div>

      {/*
       * 右下角刷新 FAB：滚在帖子流深处时唯一的显式刷新入口。
       * 只在首页帖子流（`homeStream` 仅在无内容视图时挂载）且有内容时出现；
       * 点击先归零滚动容器再走 `loadFirstPage` 换新会话（见 handleFabRefresh）。
       * 刷新进行中（`loading` 且列表未被清空）图标自转给出反馈；`lg-material`
       * 圆钮内只有图标、无 blur 子件，不违反玻璃嵌套约束。
       */}
      {entries.length > 0 ? (
        <button
          type="button"
          aria-label={t("media_feed_page.refresh")}
          title={t("media_feed_page.refresh")}
          onClick={handleFabRefresh}
          className="lg-material lg-glass-interactive absolute bottom-5 right-5 z-20 flex h-12 w-12 items-center justify-center rounded-full text-foreground shadow-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 narrow:bottom-[calc(5.5rem_+_var(--safe-area-bottom))] narrow:right-4"
        >
          <RefreshIcon
            className={`h-5 w-5 ${loading ? "lg-spin text-primary" : ""}`}
          />
        </button>
      ) : null}
      </section>
    </div>
  );

  /**
   * 主层内容：非详情时是当前视图 / 首页；详情打开时主层卸载节省资源，
   * 直到关闭动画开始才挂载上一层并淡入。
   */
  const mainContent = detailView
    ? isDetailCrossfading
      ? baseView
        ? renderView(baseView)
        : homeStream
      : null
    : currentView
      ? renderView(currentView)
      : homeStream;

  /*
   * 悬浮底部导航胶囊高 62px、底边距安全区 8px：子视图统一在「安全区 + 76px」上方收口，
   * 保证末尾评论、输入框与操作条不被胶囊盖住。首页列表自己在滚动区末尾放 spacer。
   */
  const narrowSubViewBottomPad =
    "narrow:pb-[calc(4.75rem_+_var(--safe-area-bottom))]";

  return (
    <div className="relative flex min-h-0 flex-1 flex-col narrow:pt-[var(--safe-area-top)]">
      {mainContent ? (
        <div
          key="feed-main-layer"
          className={[
            "flex min-h-0 min-w-0 flex-1 flex-col",
            detailView || currentView ? narrowSubViewBottomPad : "",
            isDetailCrossfading ? "feed-view-enter" : "",
          ].join(" ")}
        >
          {mainContent}
        </div>
      ) : null}
      {detailView ? (
        <div
          key="feed-detail-layer"
          className={[
            "flex min-h-0 min-w-0 flex-1 flex-col",
            narrowSubViewBottomPad,
            isDetailCrossfading ? "absolute inset-0 z-10" : "",
          ].join(" ")}
        >
          {renderView(detailView)}
        </div>
      ) : null}
    </div>
  );
}
