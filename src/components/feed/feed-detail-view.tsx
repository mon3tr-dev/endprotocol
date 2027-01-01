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
import { ImageDownloadButton } from "@/components/ui/image-download-button";
import { ImageViewer } from "@/components/ui/image-viewer";
import { LoadingBlock } from "@/components/ui/loading-block";
import { MediaPager } from "@/components/ui/media-pager";
import { RemoteThumb } from "@/components/ui/remote-thumb";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { ChevronLeftIcon, ChevronRightIcon, CommentIcon, DownloadIcon, LoadingIcon } from "@/components/ui/app-icon";
import { pushGlobalAlert } from "@/components/ui/global-alert";
import { addMessage } from "@/utils/messageStore";
import { downloadImagesBatchToFolder } from "@/utils/imageDownloadService";
import { FeedViewHeader } from "@/components/feed/feed-view-header";
import { FeedRichParagraphs } from "@/components/feed/feed-rich-text";
import { FeedCommentImages } from "@/components/feed/feed-comment-images";
import { FeedCommentComposer } from "@/components/feed/feed-comment-composer";
import { BookmarkIcon, CheckIcon, HeartIcon, PlusIcon } from "@/components/icons";
import { useCompactCount, useRelativeTime } from "@/hooks/useFeedFormat";
import { useStageBackdrop } from "@/hooks/useStageBackdrop";
import {
  actionIconClass,
  useActionFeedback,
} from "@/hooks/useActionFeedback";
import {
  FEED_SWIPE_VAR,
  useFeedSwipeAdvance,
} from "@/hooks/useFeedSwipeAdvance";
import { useSharedElementFlip } from "@/hooks/useSharedElementFlip";
import {
  fetchSklandFeedCommentReplies,
  fetchSklandFeedComments,
  fetchSklandFeedItem,
  newSessionId,
  setSklandFeedCollect,
  setSklandUserFollow,
} from "@/utils/feedService";
import {
  deleteSklandItem,
  fetchSklandAttitudeConfig,
  setSklandCommentLike,
  setSklandFeedAttitude,
} from "@/utils/feedWebService";
import type { FeedAttitudeOption, FeedCommentMention } from "@/types/feedWeb";
import {
  commentBodyRuns,
  commentEntries,
  documentRuns,
  feedThumbnailUrl,
  type FeedInlineRun,
  type FeedCommentEntry,
  type FeedCommentPage,
  type FeedCommentSort,
  type FeedEntry,
  type FeedTag,
  type FeedItemDetail,
  type FeedItemRts,
  type FeedImage,
} from "@/types/feed";
import {
  buildDetailMediaItems,
  isFeedImagePost,
  preferredImageUrl,
  viewerImages,
} from "@/utils/feedMedia";
import { cacheManager } from "@/utils/imageCacheManager";
import { logError } from "@/utils/logger";

/** 互动状态变更补丁（详情弹窗 → 列表的回写通道）。 */
export interface EntryPatch {
  like?: boolean;
  collect?: boolean;
  /** 新增评论时让列表里的评论数 +1 */
  commentDelta?: number;
  attitudeId?: string;
  oldAttitudeId?: string;
  unlike?: boolean;
}

/**
 * 详情视图 —— 内容页（**不是弹窗**），占满整个窗口。
 *
 * # 为什么是整页而不是弹窗
 *
 * 早期详情是固定尺寸的玻璃弹窗（`min(78vh,720px)`）。但浏览一条内容本质上是
 * 「进入一个页面看内容」，弹窗会：
 * - 把可用的画面压到弹窗框内（视频尤其难受，四周一圈暗背景全浪费）；
 * - 需要 `Esc` / 点遮罩 / 右上角 `×` 三种退出方式，且与应用的页面导航语义不一致。
 *
 * 现在它就是一个**整窗内容页**：占满父容器（高度由 `media-feed.tsx` 的视图栈
 * 给出），左上角是统一的**返回键**（`FeedViewHeader`），不再有遮罩与尺寸边框。
 * 媒体舞台因此能吃到整个窗口，图文帖的正文/评论区也更宽。
 *
 * # 视频帖：**只有视频**
 *
 * 视频是横屏内容，一左一右两栏会把画面压成一小块。视频帖因此走「沉浸式」：
 * 媒体铺满整个页面，点赞 / 收藏 / 评论做成浮在画面上的按钮列，
 * 评论面板默认收起、点评论按钮从右侧滑出（同样自带返回键）。
 *
 * 图文帖仍是左媒体 / 右信息两栏 —— 图文的主体是文字，评论需要常驻可见。
 * 两种形态**外层容器完全一致**，只有内部排布不同。
 */

/**
 * 浮在媒体画面上的「浮层按钮」——纯色，不用玻璃。
 *
 * 视频画面是任意颜色，玻璃按钮在上面会糊成一块（且小面积模糊无收益，
 * 见 globals.css 的设计约束），所以一律半透明实色圆底。 */
const OVERLAY_ACTION_CLASS =
  "inline-flex h-10 w-10 items-center justify-center rounded-full bg-black/55 text-white transition-colors hover:bg-black/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60";

/**
 * 浮层按钮的「已点赞 / 已收藏」态。
 *
 * 与信息栏那套 [`ACTIVE_ACTION_CLASS`] 保持同一观感（实底主色 + 反色图标），
 * 只是浮在视频画面上、没有玻璃层可叠，所以直接换圆底的填充色。原来是
 * `text-primary` 描在 `bg-black/55` 上 —— 深紫压在深黑上半透明底，暗场景
 * 的视频里几乎看不出激活了。
 */
const OVERLAY_ACTION_ACTIVE_CLASS =
  "inline-flex h-10 w-10 items-center justify-center rounded-full bg-primary text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60";

/**
 * 互动条的「已点赞 / 已收藏」态：**实底主色 + 白字**。
 *
 * # 为什么不能只是 `bg-primary/15 text-primary`
 *
 * 那套写法（紫字压 15% 紫底）在亮色封面上透出的背景里对比度不到 2:1 ——
 * 数字（`compact(rts.liked)`）正好继承按钮的 `text-primary`，是浅紫叠浅紫，
 * 用户在亮封面上根本读不出数字。改成实底后前景是 `--primary-foreground`
 * （亮色主题白字 / 暗色主题近黑字，见 `globals.css` 的令牌定义），与
 * `bg-danger text-danger-foreground` 是同一套语义配对，两种主题下都稳过 4.5:1。
 *
 * `lg-solid` 仍然要带：它负责撤掉 `.lg-control::before` 那层把主色压暗成灰紫
 * 的玻璃填充（见 `globals.css` L745-753 的说明），否则实底会被二次着色。
 */
const ACTIVE_ACTION_CLASS = "lg-solid bg-primary text-primary-foreground";

/** 互动条的未激活态：玻璃填充 + 常规前景。 */
const IDLE_ACTION_CLASS = "lg-glass-interactive text-foreground";

/**
 * 鼠标静止多久后收起视频帖的悬浮标题栏（ms）。
 *
 * 与 `HlsVideo` 收起控制条的节奏（2400ms）错开一点：两者同时消失会让画面
 * 一下子「全空」，先收标题栏、再收控制条，观感更连贯。
 */
const CHROME_HIDE_DELAY = 2000;

/**
 * 关闭动画的时长（ms）—— 必须与 `.flip-out` 的 `animation-duration` 一致。
 *
 * 用「定时器到点再出栈」而不是 `onAnimationEnd`：`animationend` 在元素
 * 被外层连带卸载、或动画被 `prefers-reduced-motion` 压成 80ms 时的时序
 * 都不可靠，一旦它不来，视图就永远关不掉。定时器不会漏。
 */
const CLOSE_ANIM_MS = 260;

/**
 * 评论卡按**是否在视口内**分档：视口内给真模糊（`.lg-material`），视口外
 * 一律 `.lg-material-flat`（零 backdrop-filter）。
 *
 * # 为什么不再按「前 N 条」分档
 *
 * 之前用固定 `LEAD_GLASS_COMMENTS = 2`，结果首屏只要露出第三条评论，就会
 * 出现「前两张毛玻璃、后面半透明纸片」的断层 —— 同一屏里两种材质并排，
 * 用户一眼就能看出后半截没生效。
 *
 * # 为什么不能在视口内全给玻璃
 *
 * 评论条数**没有上限**：`loadMoreComments` 只追加、永不卸载，翻十页就是几百
 * 条。全量挂 `.lg-material` 就是几百个活的 `backdrop-filter` 合成层，
 * WebView2 每帧都要重采样背景 —— 推荐流瀑布流当初就是这样把内存顶到数百 MB
 * 的（见 `globals.css` 里 `.lg-material-flat` 的注释）。
 *
 * 视口判定与关注列表（`feed-relation-view.tsx`）同一套做法：IntersectionObserver
 * 只管当前看得见的评论，切走即退回 `-flat`。视口内（含 20% 余量）的每一条
 * 都是真玻璃，不会出现一屏之内材质断层；同时活着的模糊层数只跟视口容量有关，
 * 不随翻页增长。
 */
const COMMENT_VISIBILITY_MARGIN = "20% 0px";

/** 系统是否要求「减少动效」。取不到（无 matchMedia）就当没有要求。 */
function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true
  );
}

/**
 * 「下一条」的轻量预览层 —— 只画封面 + 一句提示，**不挂播放器**。
 *
 * # 为什么不直接渲染下一个 `FeedDetailView`
 *
 * 那会立刻为下一条拉详情接口、拉第一页评论、创建一路 HLS、再解码一张大图：
 * 用户可能只是想滑一下试试、松手就弹回去了，这些全是白烧的。预览层只要一张
 * 封面（走缓存，多半已经在瀑布流里下过了）+ 标题，就足够表达「下面是这一条」。
 *
 * # 为什么它必须是纯 transform 层
 *
 * 舞台在滑动中是逐帧变的，这一层跟着 `--feed-swipe-y` 走。任何 `useState`
 * 驱动的布局变化都会掉帧；这里连 `loading` 都不做动画，只用 `RemoteThumb`
 * 自己的转圈。
 */
function FeedNextPreview({
  entry,
  className,
}: {
  entry: FeedEntry;
  className?: string;
}) {
  const relative = useRelativeTime();
  const compact = useCompactCount();
  const cover = feedThumbnailUrl(entry.item);

  return (
    <div
      className={[
        /*
         * 底色跟着舞台的 mica 走（自定义属性从详情舞台继承下来），
         * 而不是写死一块黑：预览层滑上来时露出的边角必须和舞台同色，
         * 否则拖动途中会看到一条明显的分界。
         */
        "lg-stage-mica absolute inset-0 flex flex-col items-center justify-center gap-3 overflow-hidden",
        className ?? "",
      ].join(" ")}
      aria-hidden
    >
      <RemoteThumb
        src={cover}
        alt={entry.item.title || entry.user?.nickname || ""}
        className="max-h-[72%] w-auto max-w-[86%] rounded-lg object-contain"
        fallbackClassName="h-40 w-40 rounded-lg"
        showLoadingText
      />
      <div className="flex max-w-[86%] flex-col items-center gap-1 px-3 text-center">
        <p className="line-clamp-2 text-sm font-semibold text-[color:var(--stage-fg-soft)]">
          {entry.item.title || entry.user?.nickname || ""}
        </p>
        <p className="inline-flex items-center gap-1.5 text-[11px] text-[color:var(--stage-fg-muted)]">
          <span>{entry.user?.nickname}</span>
          <span aria-hidden>·</span>
          <span className="inline-flex items-center gap-0.5">
            <HeartIcon className="h-3 w-3" />
            {compact(entry.itemRts.liked)}
          </span>
          <span aria-hidden>·</span>
          <span>{relative(entry.item.createdAtTs)}</span>
        </p>
      </div>
    </div>
  );
}

/**
 * 信息面板：作者 / 正文 / 互动 / 热评 / 评论 / 输入框。
 *
 * 图文帖放在右栏常驻，视频帖放在右侧滑出面板里 —— **同一份内容渲染两次的
 * 成本**换成「一处实现、两种容器」，两边不会出现「图文能显示态度标签、
 * 视频不能」这种漂移。
 *
 * 内部只有一个可滚动区：作者 → 正文 → 互动 → 热评 → 评论输入框 → 评论列表。
 * 输入框随内容滚动，紧贴在评论区上方。
 */
function FeedInfoPanel({
  entry,
  rts,
  loading,
  error,
  paragraphs,
  bodyCollapsible,
  splitBody = false,
  hotComment,
  liked,
  collected,
  actionBusy,
  onToggleLike,
  onToggleCollect,
  onOpenAuthor,
  following,
  followBusy,
  onToggleFollow,
  comments,
  commentPage,
  loadingMore,
  onLoadMore,
  tags,
  userId,
  itemId,
  onCommentPosted,
  onReplyPosted,
  onOpenLink,
  onOpenImage,
  commentSort,
  onCommentSortChange,
  commentLoadFailed,
  repliesByParent,
  repliesLoading,
  expandedThreads,
  onToggleThread,
  showActions,
  attitudeOptions,
  selectedAttitude,
  attitudeOpen,
  onAttitudeOpenChange,
  onSelectAttitude,
  onEditItem,
  onDeleteItem,
  actionError,
  className,
}: {
  entry: FeedEntry;
  rts: FeedItemRts | undefined;
  loading: boolean;
  error: boolean;
  paragraphs: FeedInlineRun[][];
  /** 正文超长时是否折叠；文字帖（`viewKind=3`）一律不折叠。 */
  bodyCollapsible: boolean;
  /** 纯文字帖：左栏正文与互动、右栏作者与评论区（窄屏上下分栏）。 */
  splitBody?: boolean;
  hotComment: FeedCommentEntry | undefined;
  liked: boolean;
  collected: boolean;
  actionBusy: boolean;
  onToggleLike: () => void;
  onToggleCollect: () => void;
  /** 点作者 → 打开作者主页（不传则是纯展示） */
  onOpenAuthor?: (authorId: string) => void;
  /** 我是否已关注作者（详情页自己维护的本地副本） */
  following: boolean;
  /** 关注请求进行中（防连点） */
  followBusy: boolean;
  /**
   * 关注 / 取关。
   *
   * 不传 = 不显示关注按钮（三种情况：作者就是我自己、`userId` 缺失、
   * 外层没有提供关注能力）。
   */
  onToggleFollow?: () => void;
  comments: FeedCommentEntry[];
  commentPage: FeedCommentPage | null;
  loadingMore: boolean;
  onLoadMore: () => void;
  /** 话题 / 活动标签（官方页面在正文末尾以小胶囊列出） */
  tags: FeedTag[];
  userId: string;
  itemId: string;
  onCommentPosted: () => void;
  /**
   * 楼中楼回复提交成功。`commentId` 是楼主评论 id —— 本组件只回总数 +
   * 计数，楼中楼明细由外层强刷（只有它持有 `repliesByParent`）。
   */
  onReplyPosted: (commentId: string) => void | Promise<void>;
  onOpenImage?: (image: FeedImage, origin?: DOMRect) => void;
  commentSort: FeedCommentSort;
  onCommentSortChange: (sort: FeedCommentSort) => void;
  /** 翻页失败（网络/凭证问题），列表里给出重试提示 */
  commentLoadFailed: boolean;
  /** 楼中楼：父评论 id → 回复列表 */
  repliesByParent: Record<string, FeedCommentEntry[]>;
  /** 正在拉取楼中楼的父评论 id */
  repliesLoading: Set<string>;
  /** 已展开楼中楼的父评论 id（与 `onToggleThread` 同源，不能各存一份） */
  expandedThreads: Set<string>;
  /** 点开/收起某条评论的楼中楼 */
  onToggleThread: (commentId: string) => void;
  /**
   * 正文 / 评论里行内链接的落点。
   *
   * 不传 = 内置浏览器。传了则由页面层决定 —— 正文里贴的站内帖子地址
   * （`https://www.skland.com/article?id=<itemId>`）要换成应用内详情。
   */
  onOpenLink?: (href: string) => void;
  /** 视频浮层模式：互动按钮已在画面上，这里不再重复一行 */
  showActions: boolean;
  attitudeOptions: FeedAttitudeOption[];
  selectedAttitude: string;
  attitudeOpen: boolean;
  onAttitudeOpenChange: (open: boolean) => void;
  onSelectAttitude: (option: FeedAttitudeOption) => void;
  onEditItem?: () => void;
  onDeleteItem?: () => void;
  actionError?: string;
  className?: string;
}) {
  const { t } = useTranslation();
  const relative = useRelativeTime();
  const compact = useCompactCount();
  const authorId = entry.user?.id ?? entry.item.userId;

  /*
   * ---------- 评论的点赞与回复 ----------
   *
   * 与官方网页版一致：点赞走 `web/v1/action/trigger|cancel`（action=11），
   * 回复走 `web/v1/comment/post`（level=2，挂在楼主评论下）。
   *
   * `comments` / `repliesByParent` 都在外层持有，这里只维护一份**本地覆盖表**：
   * 点赞乐观更新写覆盖表，失败回滚；不改外层的列表快照。
   */
  const [commentLikeBusy, setCommentLikeBusy] = useState("");
  const [commentActionError, setCommentActionError] = useState("");
  const [commentLikeOverrides, setCommentLikeOverrides] = useState<
    Record<string, { liked: boolean; delta: number }>
  >({});
  /** 回复目标：null = 直接评论内容；给出时以 level=2 提交 */
  const [replyTarget, setReplyTarget] = useState<{
    parentId: string;
    nickname: string;
    mention?: FeedCommentMention | null;
  } | null>(null);

  // 换内容时清掉上一条帖子的覆盖表与回复模式（评论区本身由外层重置）
  useEffect(() => {
    setCommentLikeOverrides({});
    setCommentActionError("");
    setCommentLikeBusy("");
    setReplyTarget(null);
  }, [itemId]);

  const commentLikeState = (row: FeedCommentEntry) => {
    const override = commentLikeOverrides[row.comment.id];
    if (override) return override;
    return { liked: Boolean(row.commentRelation?.like), delta: 0 };
  };
  const commentLikeCount = (row: FeedCommentEntry) =>
    Math.max(0, (Number(row.commentRts.liked) || 0) + commentLikeState(row).delta);

  /** 评论点赞：乐观更新 + 失败严格回滚（`relation` 只在列表快照里，接口不回新状态）。 */
  const toggleCommentLike = async (row: FeedCommentEntry) => {
    const id = row.comment.id;
    if (commentLikeBusy) return;
    const current = commentLikeState(row);
    const next = !current.liked;
    setCommentLikeBusy(id);
    setCommentActionError("");
    setCommentLikeOverrides((prev) => ({
      ...prev,
      [id]: { liked: next, delta: current.delta + (next ? 1 : -1) },
    }));
    const result = await setSklandCommentLike(userId, id, next);
    if (!result.ok) {
      setCommentLikeOverrides((prev) => ({
        ...prev,
        [id]: { liked: !next, delta: current.delta },
      }));
      setCommentActionError(`${t("media_feed_page.web_action_failed")} ${result.message}`);
    }
    setCommentLikeBusy("");
  };

  /**
   * 进入回复模式。
   *
   * `root` 是楼主评论：回复楼主本身时 `parentId` = 楼主、不需要 @ 提及；
   * 回复楼中楼里的子回复时 `parentId` 仍指楼主（网页版 level=2 一律挂在
   * 楼主下），被回复人经 @ 提及表达 —— 与独立评论页同一套约定。
   */
  const startReply = (row: FeedCommentEntry, root?: FeedCommentEntry) => {
    const rootId = root?.comment.id;
    const nested = Boolean(rootId) && rootId !== row.comment.id;
    setReplyTarget({
      parentId: rootId ?? row.comment.id,
      nickname: row.user.nickname,
      mention: nested
        ? { uid: row.comment.userId || row.user.id, nickname: row.user.nickname }
        : null,
    });
    setCommentActionError("");
  };


  /**
   * 评论卡的视口可见性判定（见 `COMMENT_VISIBILITY_MARGIN` 的注释）。
   *
   * 滚动容器是下面那层 `overflow-y-auto`，所以观察器的 root 必须指向它；
   * 观察器只建一次，行元素按 `data-feed-comment` 登记。
   */
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const commentObserverRef = useRef<IntersectionObserver | null>(null);
  const observedCommentsRef = useRef<Set<string>>(new Set());
  const [visibleCommentIds, setVisibleCommentIds] = useState<Set<string>>(
    () => new Set(),
  );
  const visibleCommentIdsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    const observer = new IntersectionObserver(
      (records) => {
        const next = new Set(visibleCommentIdsRef.current);
        for (const record of records) {
          const id = (record.target as HTMLElement).dataset.feedComment;
          if (!id) continue;
          if (record.isIntersecting) next.add(id);
          else next.delete(id);
        }
        visibleCommentIdsRef.current = next;
        setVisibleCommentIds(next);
      },
      {
        root: scrollRef.current,
        rootMargin: COMMENT_VISIBILITY_MARGIN,
        threshold: 0,
      },
    );
    commentObserverRef.current = observer;
    return () => {
      observer.disconnect();
      commentObserverRef.current = null;
      observedCommentsRef.current.clear();
    };
  }, []);

  /*
   * 渲染后把新出现的评论登记进观察器，并清掉已经不在列表里的评论。
   *
   * 用 `useLayoutEffect` + 按 data 属性查 DOM，而不是 ref 回调：ref 回调
   * 每次渲染都是新函数，会被反复注销再登记，滚动时材质来回闪。
   */
  useLayoutEffect(() => {
    const observer = commentObserverRef.current;
    const root = scrollRef.current;
    if (!observer || !root) return;

    const alive = new Set(comments.map((comment) => comment.comment.id));
    for (const id of Array.from(observedCommentsRef.current)) {
      if (alive.has(id)) continue;
      observedCommentsRef.current.delete(id);
    }
    for (const id of Array.from(visibleCommentIdsRef.current)) {
      if (alive.has(id)) continue;
      visibleCommentIdsRef.current.delete(id);
    }

    const cards = root.querySelectorAll<HTMLElement>("[data-feed-comment]");
    for (const card of cards) {
      const id = card.dataset.feedComment;
      if (!id || observedCommentsRef.current.has(id)) continue;
      observedCommentsRef.current.add(id);
      observer.observe(card);
    }
  }, [comments]);

  /*
   * 三个互动按钮的点击反馈。
   *
   * 只挂在这一层（信息栏），视频浮层那几个按钮**复用同一份 phase** —— 移动端
   * 浮层与信息栏是同一个状态的两种呈现，用户不可能同时看到，共用一份即可；
   * 分成两套反而会出现「浮层点了、切回信息栏没有动画」的错位。
   */
  const likeFeedback = useActionFeedback(liked);
  const collectFeedback = useActionFeedback(collected);
  const followFeedback = useActionFeedback(following);
  /**
   * 「编辑于」的时间（作者最后一次改正文）。
   *
   * 用 `latestEditAtTs`（作者最后一次编辑），**不是** `updatedAtTs` —— 后者
   * 含审核 / 置顶等任何更新。与 `createdAtTs` 相等（从没编辑过）时不显示。
   */
  const editedAt = useMemo(() => {
    const latest = Number(entry.item.latestEditAtTs ?? 0);
    const created = Number(entry.item.createdAtTs ?? 0);
    if (!latest || latest <= created) return "";
    return relative(entry.item.latestEditAtTs as string);
  }, [entry.item.createdAtTs, entry.item.latestEditAtTs, relative]);

  const authorSection = (
    <>
        {/* 作者 —— 整块可点，进作者主页 */}
        {/*
         * # 作者行是真玻璃（`.lg-material`）
         *
         * 两条判据（见 globals.css 末尾的性能预算）：① 同屏实例数有没有上限；
         * ② 卡内有没有 backdrop-filter 子件。作者行 ① 恒为一块、② 现在也
         * 成立 —— 右边的关注按钮改成了**无玻璃底**的变体（见下面那段注释），
         * 卡内不再有第二层 backdrop-filter。
         *
         * 这曾经是 `-flat`：当时关注按钮是 `primary` / `secondary`，两者都带
         * `.lg-control`，它的 `::before` 自带一层模糊，卡片再叠一层就是「模糊
         * 的模糊」（globals.css 的嵌套禁令），边缘高光也会叠成两条。宁可让
         * 按钮换变体，也不让作者行退回无模糊 —— 用户最先看到的就是这一行，
         * 它看起来像半透明纸片，整页的玻璃基调就垮了。
         */}
        <div className="lg-material flex items-center gap-2 rounded-xl border border-separator px-3 py-2.5">
          {/*
           * 头像也是入口。
           *
           * 用 `<button>` 包住 `RemoteThumb` 而不是给缩略图加 onClick：
           * 后者是个 `<img>`/`<div>`，键盘用户按不到、屏幕阅读器也读不出
           * 「这里是作者主页」。⚠️ 不能把它嵌进昵称那个 `<button>` 里 ——
           * 按钮不能嵌套按钮，浏览器会替你拆掉其中一个，布局跟着塌。
           */}
          {onOpenAuthor && authorId ? (
            <button
              type="button"
              onClick={() => onOpenAuthor(authorId)}
              title={t("media_feed_page.open_author")}
              aria-label={t("media_feed_page.open_author")}
              className="shrink-0 rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
            >
              <RemoteThumb
                src={entry.user?.avatar}
                alt={entry.user?.nickname ?? ""}
                className="h-8 w-8 rounded-full"
                fallbackClassName="h-8 w-8 rounded-full"
              />
            </button>
          ) : (
            <RemoteThumb
              src={entry.user?.avatar}
              alt={entry.user?.nickname ?? ""}
              className="h-8 w-8 rounded-full"
              fallbackClassName="h-8 w-8 rounded-full"
            />
          )}
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-semibold text-foreground">
              {onOpenAuthor && authorId ? (
                <button
                  type="button"
                  onClick={() => onOpenAuthor(authorId)}
                  title={t("media_feed_page.open_author")}
                  className="max-w-full truncate rounded text-left [transition:color_var(--lg-dur-fast)_var(--lg-ease-standard)] hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
                >
                  {entry.user?.nickname}
                </button>
              ) : (
                entry.user?.nickname
              )}
            </p>
            <p className="truncate text-xs text-muted">
              {relative(entry.item.createdAtTs)}
              {/*
               * 「编辑于」：作者改正文的时间。官方页面显示的是
               * `latestEditAtTs`（作者最后一次编辑），**不是** `updatedAtTs`
               * —— 后者含审核/置顶等任何更新，拿它当「编辑于」会显示一个
               * 作者从没做过的时间。与 `createdAtTs` 相等时不显示。
               */}
              {editedAt ? ` · ${t("media_feed_page.edited_at", { time: editedAt })}` : ""}
              {entry.item.latestIpLocation
                ? ` · ${entry.item.latestIpLocation}`
                : ""}
            </p>
          </div>
          {/*
           * 关注 / 已关注。
           *
           * 这里原来是一个「主页」按钮 —— 但用户点开详情页之后最想做的
           * 是把这个人关注上，而「进主页」已经由头像和昵称承担了，重复
           * 放一个按钮等于白占位置。
           *
           * # 为什么是 `ghost`（无玻璃底）而不是 `primary` / `secondary`
           *
           * 作者行现在是真玻璃 `.lg-material`，而 `primary` / `secondary` 都
           * 带 `.lg-control`——它的 `::before` 自带 backdrop-filter。两个都
           * 挂上去就是卡片里再套一层模糊（违反 globals.css 的嵌套禁令），
           * 观感是「糊上再糊一遍」、边缘高光叠成两条。
           *
           * `ghost` / `tertiary` 是唯二不带 `.lg-control` 的变体。⚠️ 必须
           * **显式**写 `variant="ghost"`：`defaultVariants.variant` 就是
           * `secondary`，省略等于又把玻璃底挂回来。
           *
           * 强调靠文字色而不是底色：未关注 `text-primary`（这是本页唯一
           * 「拉新」动作），已关注退回 `text-muted`（关注是**低频、可逆**的
           * 状态，成功后不该继续抢眼）。
           */}
          {onToggleFollow ? (
            <GlassButton
              size="sm"
              variant="ghost"
              className={`shrink-0 disabled:opacity-100 ${
                following ? "text-muted" : "text-primary"
              }`}
              /*
               * `disabled:opacity-100` 覆盖基础类的 `disabled:opacity-50`。
               *
               * 关注是乐观更新的：点下去 `following` 立刻翻 true、按钮当场换成
               * 已关注样式，同时 `followBusy` 把按钮置为 disabled。若不覆盖，
               * 这两件事会在同一帧生效 —— 用户看到的是「刚变过去的已关注按钮
               * 立刻被压成半透明」，等接口回来才恢复。拦连点仍然靠 `isDisabled`
               * 给出的原生 `disabled`，只是不去改它的外观。
               */
              isDisabled={followBusy}
              onPress={onToggleFollow}
              aria-pressed={following}
              /*
               * 加号 ↔ 对勾。
               *
               * 两端都保留图标，不写成「未关注才有加号」：那样点下去时加号会
               * 被**卸载**，`key` 连同元素一起没了，scaling 动画根本没有机会
               * 播出来 —— 表现就是「点关注，按钮瞬间换了文字，什么也没动」。
               * 换成两个不同的 `key`，React 会重建图标元素，新元素一挂载就
               * 带着动画类跑一遍，正好是想要的「加进去 → 打上勾」。
               *
               * 加号承担「这是可以添加的动作」的提示：按钮是实底主色时，光看
               * 「关注」二字容易被当成跳转链接。已关注态配对勾则是「已生效」，
               * 比纯文字更快读。
               */
              startContent={
                following ? (
                  <CheckIcon
                    key="following"
                    className={`h-3.5 w-3.5 ${actionIconClass(followFeedback.phase)}`}
                  />
                ) : (
                  <PlusIcon
                    key="follow"
                    className={`h-3.5 w-3.5 ${actionIconClass(followFeedback.phase)}`}
                  />
                )
              }
            >
              {following
                ? t("media_feed_page.following")
                : t("media_feed_page.follow")}
            </GlassButton>
          ) : null}
        </div>
    </>
  );

  const bodySection = (
    <>
        {/*
         * 正文卡 —— 这一张用**真模糊** `.lg-material`。
         *
         * 卡内只有富文本段落（纯 DOM，不带 backdrop-filter），所以不构成
         * 嵌套。一屏只有这一块正文，实例数恒定，正是 `.lg-material` 的适用
         * 位置（与数据面板的卡片同一档）。
         *
         * 这里曾经还有一行态度 chip（`.lg-tag` 胶囊，点赞 / 爱你 / 加油……）。
         * 已删除：那是把互动数据里的 `attitudes` 六项细分摊在正文下面，而
         * 「这条被赞了多少」下面的互动条已经给了 —— 同一件事在一屏里说两遍，
         * 还把正文卡撑高了一行。接口仍会回 `attitudes`（见 `types/feed.ts`），
         * 只是不再展示。
         */}
        {loading || error || paragraphs.length > 0 || entry.item.title?.trim() ? (
          <div className="lg-material rounded-xl border border-separator px-3 py-2.5">
            {!loading && !error && entry.item.title?.trim() ? (
              <>
                <h1 className="pb-3 text-xl font-semibold leading-snug text-foreground">
                  {entry.item.title}
                </h1>
                <div className="mb-3 border-t border-separator/50" />
              </>
            ) : null}
            {loading ? (
              <LoadingBlock
                label={t("media_feed_page.loading_detail")}
                minHeight={80}
              />
            ) : error ? (
              <p className="text-sm text-danger">
                {t("media_feed_page.load_failed")}
              </p>
            ) : paragraphs.length > 0 ? (
              <FeedRichParagraphs
                paragraphs={paragraphs}
                onOpenLink={onOpenLink}
                className="flex flex-col gap-1.5"
                paragraphClassName="text-sm leading-relaxed text-foreground"
                collapsible={bodyCollapsible}
                onOpenImage={onOpenImage}
              />
            ) : null}
          </div>
        ) : null}

        {/*
         * 话题 / 活动标签。
         *
         * 官方页面在正文末尾用小胶囊列出（该帖是「明日方舟终末地创作者激励」
         * 与「向渊行干员头像征集」两个）。数据在 `item.tags` 里一直有，
         * 但客户端详情页从来没渲染过 —— 少了活动入口，读者不知道这篇是
         * 哪个活动的一部分。
         *
         * 放在**正文卡之外**（不是卡内）：标签是「这条内容的属性」，
         * 与作者行同级；塞进正文卡会让玻璃卡里再嵌一层带底色的元素。
         */}
        {tags.length ? (
          <div className="flex flex-wrap items-center gap-1.5">
            {tags.map((tag) => (
              <span
                key={tag.id}
                title={tag.description || tag.name}
                className="lg-material relative rounded-full px-2.5 py-1 text-[11px] text-foreground/75 shadow-none"
              >
                {tag.name}
              </span>
            ))}
          </div>
        ) : null}
    </>
  );

  const actionsSection = (
    <>
        {/* 【点赞 / 收藏 / 评论】—— 点赞与收藏是真按钮，由用户显式点击 */}
        {actionError ? <p role="alert" className="rounded-lg bg-danger/10 px-2.5 py-1.5 text-xs text-danger">{actionError}</p> : null}
        {attitudeOpen ? <div role="group" aria-label={t("media_feed_page.attitude_picker_label")} className="lg-material flex flex-wrap items-center gap-1 rounded-xl border border-separator/60 p-2">{attitudeOptions.map((option) => <button key={option.id} type="button" aria-pressed={liked && selectedAttitude === option.id} disabled={actionBusy} onClick={() => onSelectAttitude(option)} className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs transition-colors ${liked && selectedAttitude === option.id ? "bg-primary text-primary-foreground" : "bg-foreground/[0.05] text-foreground hover:bg-primary/15"}`}><span>{option.static ? <RemoteThumb src={option.static} alt="" className="h-6 w-6 object-contain" fallbackClassName="h-6 w-6" /> : null}</span>{option.name}{liked && selectedAttitude === option.id ? " ✓" : ""}</button>)}</div> : null}
        <div className="flex flex-wrap items-center gap-1.5">
          <button type="button" title={t("media_feed_page.more_actions")} aria-label={t("media_feed_page.more_actions")} aria-expanded={attitudeOpen} onClick={() => onAttitudeOpenChange(!attitudeOpen)} className="rounded-lg px-2 py-1 text-xs text-muted hover:bg-foreground/[0.06] hover:text-foreground">＋</button>
          {onEditItem ? <button type="button" onClick={onEditItem} className="rounded-lg px-2 py-1 text-xs text-muted hover:bg-foreground/[0.06] hover:text-foreground">{t("media_feed_page.edit_action")}</button> : null}
          {onDeleteItem ? <button type="button" onClick={onDeleteItem} className="rounded-lg px-2 py-1 text-xs text-danger/80 hover:bg-danger/10">{t("media_feed_page.delete_action")}</button> : null}
        </div>
        {showActions ? (
          /*
           * `-flat`：卡内是两个 `.lg-control`（点赞 / 收藏），它们各自的
           * `::before` 已经带一层 backdrop-filter。这里再挂 `.lg-material`
           * 就是「模糊里套模糊」，同时违反 nesting 禁令。
           *
           * 原来这一条是 `.lg-material-row`（30% 实度的纯色条），语义是
           * 「总在 `.lg-material` 外壳内部」；外壳撤掉之后它就没有底可叠了，
           * 悬在壁纸上会整条看不见，所以升成一张真正的卡片。
           */
          <div className="lg-material-flat flex items-center gap-2 rounded-xl border border-separator px-2.5 py-1.5 text-sm">
            <button
              type="button"
              aria-pressed={liked}
              /*
               * 请求期间照常 `disabled`（挡住连点、从 Tab 序列里摘掉、读屏器
               * 会念「不可用」），但**不降透明度**。
               *
               * 原本这里挂着 `disabled:opacity-50`：点下去的一瞬间 `actionBusy`
               * 变 true，按钮整块被压成半透明，几百毫秒后恢复 —— 而这一下正好
               * 叠在**乐观更新已经生效**的画面上（图标已实心、底色已转主色），
               * 看起来像「点坏了」，透明度一闪一闪。
               *
               * 单击反馈已经由底色切换 + 图标弹跳给出，busy 期不需要再靠变暗
               * 表达「处理中」；防连点也不依赖外观，`handleToggleLike` 开头的
               * `if (actionBusy || !itemId) return` 会让重复点击直接早退。
               */
              disabled={actionBusy}
              onClick={onToggleLike}
              className={[
                "lg-control inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-sm",
                "[transition:color_var(--lg-dur-fast)_var(--lg-ease-standard)]",
                "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50",
                liked ? ACTIVE_ACTION_CLASS : IDLE_ACTION_CLASS,
              ].join(" ")}
            >
              {/*
               * 这里只有图标缩放，**不加光环**：这条按钮是「图标 + 数字 +
               * 文字」的长条，光环铺满它只会变成一道横扫的光斑。光环留给
               * 视频浮层那种 40×40 的圆底按钮。
               */}
              <HeartIcon
                className={`h-4 w-4 ${actionIconClass(likeFeedback.phase)} ${
                  liked ? "fill-current" : ""
                }`}
              />
              <span className="font-semibold">{compact(rts?.liked ?? "0")}</span>
              <span
                className={`text-xs ${
                  liked ? "text-primary-foreground/80" : "text-muted"
                }`}
              >
                {t("media_feed_page.label_likes")}
              </span>
            </button>

            <button
              type="button"
              aria-pressed={collected}
              /* 同上：拦连点靠 `disabled`，视觉不降透明度，避免点下去闪一下灰。 */
              disabled={actionBusy}
              onClick={onToggleCollect}
              className={[
                "lg-control inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-sm",
                "[transition:color_var(--lg-dur-fast)_var(--lg-ease-standard)]",
                "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50",
                collected ? ACTIVE_ACTION_CLASS : IDLE_ACTION_CLASS,
              ].join(" ")}
            >
              <BookmarkIcon
                className={`h-4 w-4 ${actionIconClass(collectFeedback.phase)} ${
                  collected ? "fill-current" : ""
                }`}
              />
              <span className="font-semibold">
                {compact(rts?.collected ?? "0")}
              </span>
              <span
                className={`text-xs ${
                  collected ? "text-primary-foreground/80" : "text-muted"
                }`}
              >
                {t("media_feed_page.label_collects")}
              </span>
            </button>

            <span className="ml-auto inline-flex items-center gap-1.5 pr-1">
              <CommentIcon className="h-4 w-4" />
              <span className="font-semibold text-foreground">
                {compact(rts?.commented ?? "0")}
              </span>
              <span className="text-xs text-muted">
                {t("media_feed_page.label_comments")}
              </span>
            </span>
          </div>
        ) : null}
    </>
  );

  const commentsSection = (
    <>
        {/*
         * 热门评论 —— 与正文同一档的真模糊卡（`.lg-material`）。
         *
         * 一屏恒为一条，且卡内没有玻璃子件（只有富文本），是本页最值得给
         * 模糊的两个位置之一。主色描边把它和正文卡、「普通评论」区分开。
         *
         * 底色不再用 `.lg-material-comment`（那是「叠在外壳玻璃上的纯色层」，
         * 外壳已经撤掉了）；卡片自己的填充由材质提供。
         */}
        {hotComment ? (
          <div className="lg-material rounded-xl border border-primary/25 px-3 py-2.5">
            <p className="mb-1 text-[11px] font-semibold text-primary">
              {t("media_feed_page.hot_comment")}
            </p>
            <p className="text-sm text-foreground">
              <span className="font-medium">{hotComment.user.nickname}</span>
              <span className="ml-2 inline-flex items-center gap-1 text-xs text-muted">
                <HeartIcon className="h-3 w-3" />
                {compact(hotComment.commentRts.liked)}
              </span>
            </p>
            <FeedRichParagraphs
              paragraphs={commentBodyRuns(hotComment.comment)}
              onOpenLink={onOpenLink}
              className="mt-0.5 flex flex-col gap-1"
              paragraphClassName="text-sm text-foreground/90"
            />
            <FeedCommentImages comment={hotComment.comment} />
          </div>
        ) : null}

        {/* 评论输入：随内容滚动，位于评论区上方；支持表情、图片与 @ 提及；点评论的「回复」进入楼中楼回复模式 */}
        <FeedCommentComposer
          key={itemId}
          userId={userId}
          itemId={itemId}
          replyTarget={replyTarget}
          onCancelReply={() => setReplyTarget(null)}
          onPosted={(replyParentId) =>
            replyParentId ? onReplyPosted(replyParentId) : onCommentPosted()
          }
        />

        {/* 评论列表 */}
        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between">
            <p className="text-sm font-semibold text-foreground">
              {t("media_feed_page.comments_title")}
              {commentPage ? (
                <span className="ml-1.5 text-xs font-normal text-muted">
                  {t("media_feed_page.comments_total", {
                    count: commentPage.total,
                  })}
                </span>
              ) : null}
            </p>
            <div className="ml-auto flex items-center gap-0.5" role="group" aria-label={t("media_feed_page.comment_sort_label")}>
              {(["hot", "new"] as const).map((sort) => (
                <button
                  key={sort}
                  type="button"
                  aria-pressed={commentSort === sort}
                  onClick={() => onCommentSortChange(sort)}
                  className={`cursor-pointer rounded px-1.5 py-1 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 ${commentSort === sort ? "font-medium text-primary" : "text-muted hover:text-foreground"}`}
                >
                  {t(sort === "hot" ? "media_feed_page.comment_sort_hot" : "media_feed_page.comment_sort_new")}
                </button>
              ))}
            </div>
          </div>
          {commentActionError ? (
            <p role="alert" className="rounded-lg bg-danger/10 px-2.5 py-1.5 text-xs text-danger">
              {commentActionError}
            </p>
          ) : null}
          {commentPage?.hasMore ? (
            <div className="flex justify-center">
              <GlassButton
                size="sm"
                variant="ghost"
                onClick={onLoadMore}
                disabled={loadingMore}
              >
                {loadingMore
                  ? t("media_feed_page.loading")
                  : t("media_feed_page.load_more")}
              </GlassButton>
            </div>
          ) : null}
          {commentLoadFailed ? (
            <p className="text-center text-[11px] text-danger">
              {t("media_feed_page.load_more_failed")}
            </p>
          ) : null}

          {comments.length === 0 ? (
            <p className="text-xs text-muted">
              {/*
               * 切换排序时评论列表会先清空 —— 这段时间要显示「正在加载评论」，
               * 不能显示「还没有评论」（后者会让用户以为帖子真的没评论）。
               */}
              {loading || loadingMore
                ? t("media_feed_page.loading_comments")
                : t("media_feed_page.no_comments")}
            </p>
          ) : (
            comments.map((comment) => (
              /*
               * 单条评论 = 一张卡片，材质按**是否在视口内**分档：
               *   视口内（含 20% 余量） → `.lg-material`（真模糊）
               *   视口外                → `.lg-material-flat`（同族观感，无 blur）
               *
               * 分档理由见 `COMMENT_VISIBILITY_MARGIN` 的注释：评论条数**没有
               * 上限**（翻页越翻越多、永不卸载），全给真模糊就是几百个活的
               * 合成层；而按「前 N 条」分档会让同一屏里的评论一部分是玻璃、
               * 一部分是半透明纸片。
               *
               * 用 `-flat` 而不是原来的 `.lg-material-comment` 纯色条，是因为
               * 外壳的玻璃已经撤掉了：纯色叠加离开玻璃底就只剩一层几乎看不
               * 见的薄色，评论文本直接压在壁纸上，长评论区会整片糊在一起。
               *
               * ⚠️ 这里只有纯色/模糊两档，卡内**不要**再放 `.lg-control` 按钮
               * 或 `GlassButton`（非 ghost）：视口内的卡片本身已是玻璃宿主，
               * 卡内再挂 blur 就是嵌套。评论的「点赞/回复」按钮用**实色/ghost
               * 小按钮**（hover 才上底色），与独立评论页（`feed-web-comments`）
               * 同一套观感。
               */
              <div
                key={comment.comment.id}
                data-feed-comment={comment.comment.id}
                className={`${
                  visibleCommentIds.has(comment.comment.id)
                    ? "lg-material"
                    : "lg-material-flat"
                } flex gap-2 rounded-xl border border-separator px-3 py-2.5`}
              >
                <RemoteThumb
                  src={comment.user.avatar}
                  alt={comment.user.nickname}
                  className="h-6 w-6 rounded-full"
                  fallbackClassName="h-6 w-6 rounded-full"
                />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-xs font-semibold text-foreground">
                      {comment.user.nickname}
                    </span>
                    {comment.relatedItemState.pinned ? (
                      <span className="rounded bg-primary/15 px-1 text-[10px] text-primary">
                        {t("media_feed_page.pinned")}
                      </span>
                    ) : null}
                    {/*
                     * 「首评」标记：官方页面给最早那条评论打这个标
                     * （`relatedItemState.first`）。数据一直有，只是没渲染。
                     */}
                    {comment.relatedItemState.first ? (
                      <span className="rounded bg-foreground/[0.08] px-1 text-[10px] text-foreground/70">
                        {t("media_feed_page.first_comment")}
                      </span>
                    ) : null}
                    <span className="ml-auto shrink-0 text-[10px] text-muted/70">
                      {relative(comment.comment.createdAtTs)}
                    </span>
                  </div>
                  <FeedRichParagraphs
                    paragraphs={commentBodyRuns(comment.comment)}
                    onOpenLink={onOpenLink}
                    className="mt-0.5 flex flex-col gap-1"
                    paragraphClassName="text-sm text-foreground/90"
                  />
                  <FeedCommentImages comment={comment.comment} />
                  {expandedThreads.has(comment.comment.id) && repliesByParent[comment.comment.id]?.length ? (
                    <div className="mt-2 flex flex-col gap-1.5 border-l border-separator/70 pl-2.5">
                      {repliesByParent[comment.comment.id].map((reply) => (
                        <div key={reply.comment.id}>
                          <p className="text-xs font-medium text-foreground/80">
                            {reply.user.nickname}
                            {reply.replyToUser ? (
                              <span className="ml-1 font-normal text-muted">
                                @{reply.replyToUser.nickname}
                              </span>
                            ) : null}
                          </p>
                          <FeedRichParagraphs
                            paragraphs={commentBodyRuns(reply.comment)}
                            onOpenLink={onOpenLink}
                            className="flex flex-col gap-1"
                            paragraphClassName="text-sm text-foreground/90"
                          />
                          <FeedCommentImages comment={reply.comment} />
                          <div className="mt-0.5 flex items-center gap-1 text-[11px] text-muted">
                            <button
                              type="button"
                              aria-pressed={commentLikeState(reply).liked}
                              aria-label={t("media_feed_page.comment_like_action")}
                              disabled={commentLikeBusy === reply.comment.id}
                              onClick={() => void toggleCommentLike(reply)}
                              className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 transition-colors hover:bg-foreground/[0.06] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 disabled:opacity-50 ${
                                commentLikeState(reply).liked ? "text-primary" : ""
                              }`}
                            >
                              <HeartIcon
                                className={`h-3 w-3 ${
                                  commentLikeState(reply).liked ? "fill-current" : ""
                                }`}
                              />
                              {compact(commentLikeCount(reply))}
                            </button>
                            <button
                              type="button"
                              aria-label={t("media_feed_page.reply_action")}
                              onClick={() => startReply(reply, comment)}
                              className="rounded-md px-1.5 py-0.5 transition-colors hover:bg-foreground/[0.06] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
                            >
                              {t("media_feed_page.reply_action")}
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : null}
                  {comment.commentRts.commented && comment.commentRts.commented !== "0" ? (
                    <button
                      type="button"
                      aria-expanded={expandedThreads.has(comment.comment.id)}
                      onClick={() => onToggleThread(comment.comment.id)}
                      className="mt-1 flex cursor-pointer items-center gap-1 rounded text-[11px] text-muted transition-colors hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
                    >
                      {expandedThreads.has(comment.comment.id)
                        ? t("media_feed_page.hide_replies")
                        : t("media_feed_page.reply_count", { count: comment.commentRts.commented })}
                    </button>
                  ) : null}
                  {repliesLoading.has(comment.comment.id) ? (
                    <p className="mt-1 text-[11px] text-muted/70">
                      {t("media_feed_page.loading_comments")}
                    </p>
                  ) : null}
                  <div className="mt-1 flex items-center gap-1 text-[11px] text-muted">
                    <button
                      type="button"
                      aria-pressed={commentLikeState(comment).liked}
                      aria-label={t("media_feed_page.comment_like_action")}
                      title={t("media_feed_page.comment_like_action")}
                      disabled={commentLikeBusy === comment.comment.id}
                      onClick={() => void toggleCommentLike(comment)}
                      className={`inline-flex items-center gap-1 rounded-md px-1.5 py-1 transition-colors hover:bg-foreground/[0.06] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 disabled:opacity-50 ${
                        commentLikeState(comment).liked ? "text-primary" : ""
                      }`}
                    >
                      <HeartIcon
                        className={`h-3.5 w-3.5 ${
                          commentLikeState(comment).liked ? "fill-current" : ""
                        }`}
                      />
                      {compact(commentLikeCount(comment))}
                    </button>
                    <button
                      type="button"
                      aria-label={t("media_feed_page.reply_action")}
                      onClick={() => startReply(comment)}
                      className="rounded-md px-1.5 py-1 transition-colors hover:bg-foreground/[0.06] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
                    >
                      {t("media_feed_page.reply_action")}
                    </button>
                    {/*
                     * 评论的 IP 属地。官方页面在时间后面显示（「广西」「中国」…），
                     * 数据是 `comment.firstIpLocation`。
                     */}
                    {comment.comment.firstIpLocation ? (
                      <span className="ml-auto truncate">{comment.comment.firstIpLocation}</span>
                    ) : null}
                  </div>
                </div>
              </div>
            ))
          )}
        </div>
    </>
  );

  const scrollClass =
    "flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-y-auto scroll-touch px-4 py-3";

  if (splitBody) {
    return (
      <div className={`flex min-h-0 min-w-0 flex-1 flex-col wide:flex-row ${className ?? ""}`}>
        <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-y-auto scroll-touch px-4 py-4">
          {bodySection}
          {actionsSection}
        </div>
        <div className="flex min-h-0 min-w-0 flex-1 flex-col border-separator/50 wide:w-[380px] wide:flex-none wide:border-l">
          <div ref={scrollRef} className={scrollClass}>
            {authorSection}
            {commentsSection}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className={`flex min-h-0 min-w-0 flex-col ${className ?? ""}`}>
      <div ref={scrollRef} className={scrollClass}>
        {authorSection}
        {bodySection}
        {actionsSection}
        {commentsSection}
      </div>
    </div>
  );
}

export interface FeedDetailViewProps {
  /** 要看的内容（视图栈保证非空） */
  entry: FeedEntry;
  userId: string;
  onBack: () => void;
  /** 关闭动画开始时通知外层：让上一层视图在详情淡出的同时挂载并淡入 */
  onCloseStart?: () => void;
  /** 互动状态变化后通知外层同步列表里的那一项 */
  onEntryChanged: (itemId: string, patch: EntryPatch) => void;
  /**
   * 正文 / 评论里行内链接的落点。
   *
   * 不传 = 内置浏览器（`FeedRichParagraphs` 内部默认）。传了则由页面层决定 ——
   * 正文里贴的站内帖子地址（`https://www.skland.com/article?id=<itemId>`）要
   * 换成**应用内详情**，与消息中心、简介里的同一类链接保持同一个落点。
   */
  onOpenLink?: (href: string) => void;
  /**
   * 点作者 → 打开作者主页。不传则不显示「查看主页」入口（主页自己的作品
   * 详情就用不上 —— 免得「我自己」的主页又被自己的作品点进去）。
   */
  onOpenAuthor?: (authorId: string) => void;
  /**
   * 视频条目的**连播队列**（按播放顺序排好的视频帖子）。
   *
   * 传了就启用连播：当前视频播完自动切到下一位；`undefined` 则是单条播放
   * （播完停在最后一帧，与旧行为一致）。
   *
   * ⚠️ 队列里应当**包含当前这条**，`entry` 的 `item.id` 用来定位起点。
   */
  videoQueue?: FeedEntry[];
  /** 连播切到下一条时回调（外层用它把详情换成新内容 / 预取下一页） */
  onVideoQueueAdvance?: (entry: FeedEntry) => void;
  /** 连播切到队列末尾时回调（外层据此再拉一页视频流） */
  onVideoQueueExhausted?: () => void;
  /** 当前首页帖子流（不限视频）：用于详情页内手动切换上一条 / 下一条 */
  postQueue?: FeedEntry[];
  /** 手动切到上一条 / 下一条帖子时回调（外层替换栈顶，不压栈） */
  onPostNavigate?: (entry: FeedEntry, direction: "next" | "prev") => void;
  /** 手动切条的方向：用于入场滑移方向；自动连播/手势切条不传 */
  switchDirection?: "next" | "prev";
  /** 当前推荐流是否还有下一页（决定末条时「下一篇」是否仍可点） */
  postHasMore?: boolean;
  /** 正在拉取下一页时禁用「下一篇」并显示加载态 */
  postNextLoading?: boolean;
  /** 已加载列表到底时点击「下一篇」：外层拉取下一页（10 条）并直接切过去 */
  onPostLoadNext?: () => void;
  /**
   * 打开动画的起点（被点击卡片的封面矩形）。
   *
   * 由外层在 onClick 那一刻量好传进来 —— 视图自己不可能知道「我从哪来」。
   * 不传（连播切下一条、直接进入）则退化成轻量淡入。
   */
  origin?: DOMRect | null;
  /**
   * 是否播「打开动画」（默认 `true`）。
   *
   * **滑动联播 / 播完切下一条时必须传 `false`**：那一帧的画面已经被上一条
   * 的滑动/切条动画带到了最终位置，再叠一次淡入就是「刚滑到位又闪一下」。
   * 打开动画只在**从列表点进来**时有意义。
   */
  animateIn?: boolean;
  onEditItem?: () => void;
  onDeletedItem?: (itemId: string) => void;
}

/**
 * 详情弹窗入口：负责取数（详情 + 第一页评论）、维护可写的本地互动状态，
 * 以及「视频帖 / 图文帖」两套排布之间的切换。
 */
export function FeedDetailView({
  entry,
  userId,
  onBack,
  onCloseStart,
  onEntryChanged,
  onOpenLink,
  onOpenAuthor,
  videoQueue,
  onVideoQueueAdvance,
  onVideoQueueExhausted,
  switchDirection,
  postQueue,
  onPostNavigate,
  postHasMore,
  postNextLoading,
  onPostLoadNext,
  origin,
  animateIn = true,
  onEditItem,
  onDeletedItem,
}: FeedDetailViewProps) {
  const { t } = useTranslation();
  const compact = useCompactCount();
  const canManagePost =
    Boolean(userId) && (entry.item.userId || entry.user?.id) === userId;

  /*
   * 共享元素打开动画：媒体舞台从被点的卡片封面缩放到最终位置。
   *
   * `origin` 由外层在点击那一刻量好；这里只把它换算成 CSS 变量。
   * 没有 `origin`（连播切下一条）时 `flipStyle` 为 `undefined`，
   * 元素退化成 `flip-in-fallback` 的轻量淡入 —— 所以**连播切过来的那一条
   * 必须传 `animateIn={false}`**，否则会「刚滑到位又淡入一次」。
   */
  const flip = useSharedElementFlip(animateIn, animateIn ? origin : null);
  const flipStyle = flip.style;

  const [attitudes, setAttitudes] = useState<FeedAttitudeOption[]>([]);
  const [selectedAttitude, setSelectedAttitude] = useState("default");
  const [attitudeOpen, setAttitudeOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [actionError, setActionError] = useState("");

  useEffect(() => {
    if (!userId) return;
    let alive = true;
    void fetchSklandAttitudeConfig(userId).then((list) => { if (alive) setAttitudes(list); });
    return () => { alive = false; };
  }, [userId]);

  const [detail, setDetail] = useState<FeedItemDetail | null>(null);
  const [comments, setComments] = useState<FeedCommentEntry[]>([]);
  const [commentPage, setCommentPage] = useState<FeedCommentPage | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState(false);
  /** 点赞/收藏请求进行中（防连点） */
  const [actionBusy, setActionBusy] = useState(false);
  /** 评论输入与提交状态由 [FeedCommentComposer](@/components/feed/feed-comment-composer) 自管 */
  /** 视频帖：评论面板（右侧滑出）是否展开 */
  const [commentsOpen, setCommentsOpen] = useState(false);
  /** 视频帖：悬浮标题栏是否可见（鼠标静止后收起） */
  const [chromeVisible, setChromeVisible] = useState(true);
  /** 大图查看器当前索引；null 表示关闭 */
  const [viewerIndex, setViewerIndex] = useState<number | null>(null);
  /** 舞台上当前显示的图片（用于右下角的快速下载按钮）；视频项为 null */
  const [stageImage, setStageImage] = useState<FeedImage | null>(null);
  /**
   * 打开查看器时被点击那张图的屏幕矩形（入场动画的起点）。
   *
   * 与 `viewerIndex` 一起设置：查看器挂载后 `originRect` 必须是**点击那一刻**
   * 的量值，晚一点量就可能因为背景图加载完成、布局变化而错位。
   */
  const [viewerOrigin, setViewerOrigin] = useState<DOMRect | null>(null);
  /** 正文或评论自己的图片序列；不要拿它替换帖子主图集或顶层的下标。 */
  const [contentViewer, setContentViewer] = useState<{
    images: FeedImage[];
    index: number;
    origin?: DOMRect;
    loose?: boolean;
  } | null>(null);
  const [commentSort, setCommentSort] = useState<FeedCommentSort>("hot");
  /** 翻页失败标记（网络/凭证问题） */
  const [commentLoadFailed, setCommentLoadFailed] = useState(false);
  /** 已展开楼中楼的父评论 id */
  const [expandedThreads, setExpandedThreads] = useState<Set<string>>(() => new Set());
  /** 楼中楼：父评论 id → 回复列表（懒加载，点开时才去取） */
  const [repliesByParent, setRepliesByParent] = useState<
    Record<string, FeedCommentEntry[]>
  >({});
  const [repliesLoading, setRepliesLoading] = useState<Set<string>>(() => new Set());
  /** 点开某条评论的楼中楼 */
  const toggleThread = useCallback(
    async (commentId: string) => {
      const open = expandedThreads.has(commentId);
      setExpandedThreads((current) => {
        const next = new Set(current);
        if (next.has(commentId)) next.delete(commentId);
        else next.add(commentId);
        return next;
      });
      if (open) return;
      /*
       * 回复明细要单独取：评论列表接口只给计数（`commentRts.commented`），
       * `subComments` 恒为空。已取过就不再重复请求。
       */
      if (repliesByParent[commentId]) return;
      setRepliesLoading((current) => new Set(current).add(commentId));
      const page = await fetchSklandFeedCommentReplies({
        userId,
        commentId,
      });
      const entries = page ? commentEntries(page.list) : [];
      setRepliesByParent((current) => ({
        ...current,
        [commentId]: entries,
      }));
      setRepliesLoading((current) => {
        const next = new Set(current);
        next.delete(commentId);
        return next;
      });
    },
    [expandedThreads, repliesByParent, userId],
  );
  const commentRequestRef = useRef(0);
  const commentListIdRef = useRef("");
  /**
   * 本地互动状态。
   *
   * 为什么不直接用 `entry.itemRel`：详情接口返回的是**服务端快照**，
   * 用户点赞后不会自动变；而 toggle 接口只回 `{code:0}` 不回新状态。
   * 所以这里维护一份可写的本地副本，成功后再用 `onEntryChanged` 回写列表。
   */
  const [liked, setLiked] = useState(false);
  const [collected, setCollected] = useState(false);
  /**
   * 我是否已关注作者。
   *
   * 与 `liked` / `collected` 同样的道理：`entry.userRel.follow` 是列表快照，
   * 点完关注不会自动变，而 `relation/change` 只回 `{code:0}` 不回新状态。
   * 所以本地维护一份可写副本。
   */
  const [following, setFollowing] = useState(false);
  /** 关注请求进行中（防连点） */
  const [followBusy, setFollowBusy] = useState(false);
  /*
   * 视频浮层那组按钮的点击反馈，与 `FeedInfoPanel` 里那份是**两套独立状态**。
   *
   * 两处渲染的是同一个 `liked`，但组件位置上互不相干（浮层在媒体舞台上、
   * 信息栏在另一棵子树里），而 `FeedInfoPanel` 是本组件的子节点。若共用一个
   * phase，就得把状态提到本组件再往下传，浮层点赞会连带信息栏的图标一起弹 ——
   * 用户只点了一处，屏幕上却动了两处。各自持有，各自只对自己那次点击负责。
   */
  const overlayLikeFeedback = useActionFeedback(liked);
  const overlayCollectFeedback = useActionFeedback(collected);
  /** 是否正在播关闭动画（此时整层挂 `.flip-out` 并忽略交互） */
  const [closing, setClosing] = useState(false);

  const itemId = entry?.item.id ?? "";

  /** 隐藏或取消表态：成功后同步当前表态与条目计数，失败回滚。 */
  const handleAttitude = useCallback(async (option: FeedAttitudeOption) => {
    if (actionBusy || !itemId) return;
    setAttitudeOpen(false);
    const wasLiked = liked;
    const oldId = selectedAttitude;
    const remove = wasLiked && oldId === option.id;
    setActionBusy(true);
    if (remove) {
      setLiked(false);
      setSelectedAttitude("default");
      const result = await setSklandFeedAttitude(userId, itemId, option.id, false);
      if (result.ok) onEntryChanged(itemId, { unlike: true, oldAttitudeId: option.id });
      else { setLiked(true); setSelectedAttitude(oldId); }
    } else {
      setLiked(true);
      setSelectedAttitude(option.id);
      const result = await setSklandFeedAttitude(userId, itemId, option.id, true);
      if (result.ok) onEntryChanged(itemId, { attitudeId: option.id, oldAttitudeId: oldId });
      else { setLiked(wasLiked); setSelectedAttitude(oldId); }
    }
    setActionBusy(false);
  }, [actionBusy, itemId, liked, onEntryChanged, selectedAttitude, userId]);

  const handleDeleteItem = useCallback(async () => {
    if (!canManagePost || deleteBusy || !itemId) return;
    setDeleteBusy(true);
    const result = await deleteSklandItem(userId, itemId);
    if (result.ok) {
      setConfirmDelete(false);
      onDeletedItem?.(itemId);
    } else {
      setActionError(`${t("media_feed_page.web_action_failed")} ${result.message}`);
    }
    setDeleteBusy(false);
  }, [canManagePost, deleteBusy, itemId, onDeletedItem, t, userId]);
  /** 悬浮标题栏的收起定时器（鼠标移动时重置） */
  const chromeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** 关闭动画结束后出栈的定时器 */
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** 关闭动画是否已经启动（同步量，挡住同一帧内的连点） */
  const closingRef = useRef(false);

  /**
   * 让悬浮标题栏出现，并在静止一段时间后收起。
   *
   * 只在视频帖用（图文帖的标题栏是常驻的、占版面）。鼠标移动、指针进入弹窗
   * 都会调用它 —— 「鼠标一动就回来」是这类播放器壳层的通行手势。
   */
  const revealChrome = useCallback(() => {
    setChromeVisible(true);
    if (chromeTimerRef.current) clearTimeout(chromeTimerRef.current);
    chromeTimerRef.current = setTimeout(() => setChromeVisible(false), CHROME_HIDE_DELAY);
  }, []);

  useEffect(() => {
    return () => {
      if (chromeTimerRef.current) clearTimeout(chromeTimerRef.current);
      if (closeTimerRef.current) clearTimeout(closeTimerRef.current);
    };
  }, []);

  /**
   * 关闭弹窗前的收尾。
   *
   * 有评论面板展开时，「点视频 / 点空白」的第一下只收起面板（见
   * [`handleVideoTap`]）；真正要关弹窗时统一走这里，避免各处各写一遍。
   *
   * 关得不干脆会「闪」：直接出栈是硬切，画面一帧消失。所以先给整层挂
   * `.flip-out`（淡出 + 微缩），等它播完再真正出栈。
   */
  const handleClose = useCallback(() => {
    if (chromeTimerRef.current) clearTimeout(chromeTimerRef.current);
    // 连点/重复触发：动画已经在播，别再排一个定时器（会提前把视图卸掉）
    if (closingRef.current) return;
    // 减少动效：全局规则会把动画压到 80ms，260ms 的定时器会剩下一段
    // 已经完全透明、却还挂在屏幕上的死等 —— 直接出栈。
    if (!prefersReducedMotion()) {
      closingRef.current = true;
      setClosing(true);
      /*
       * 先让外层把上一层视图挂到背后并开始淡入，再等本层淡出播完才出栈。
       * 两层同帧开始，淡出淡入重叠，避免中间露出空背景。
       */
      onCloseStart?.();
      closeTimerRef.current = setTimeout(() => {
        closeTimerRef.current = null;
        onBack();
      }, CLOSE_ANIM_MS);
      return;
    }
    onBack();
  }, [onBack, onCloseStart]);

  /**
   * 视频画面被点击：**评论区开着时只关评论区**，不暂停视频。
   *
   * 返回 `true` 表示这次点击已被消费（`HlsVideo` 不再切换播放/暂停）。
   * 这与「点画面暂停」并不冲突 —— 面板收起后，再点画面照常暂停。
   */
  const handleVideoTap = useCallback(() => {
    if (!commentsOpen) return false;
    setCommentsOpen(false);
    return true;
  }, [commentsOpen]);

  /**
   * 打开新内容时重置所有状态并拉取详情。
   *
   * ⚠️ 依赖里**只能有 `itemId`**，不能放 `entry` 对象。
   * 点赞/收藏会更新列表（`setEntries`），于是传进来的 `entry` 换了新引用，
   * 但内容根本没变。若把 `entry` 放进依赖，点个赞就会重跑本 effect：
   * 正文被清空 → 显示「加载正文」→ 重新请求详情。用户看到的就是
   * 「点赞时闪一下加载正文」。
   *
   * 打开时的初始 like/collect 状态在这里只需读一次（服务端快照随后覆盖），
   * 所以用 ref 捕获首帧的 `entry` 即可，不必进依赖。
   */
  const initialEntryRef = useRef(entry);
  initialEntryRef.current = entry;

  useEffect(() => {
    if (!itemId) return;
    let cancelled = false;
    const initial = initialEntryRef.current;
    setDetail(null);
    setComments([]);
    setCommentPage(null);
    // 换内容时清掉上一条帖子的楼中楼缓存（否则展开态会指向别的帖子的评论）。
    setRepliesByParent({});
    setExpandedThreads(new Set());
    setError(false);
    setLoading(true);
    setCommentsOpen(false);
    setChromeVisible(true);
    setViewerIndex(null);
    setViewerOrigin(null);
    setContentViewer(null);
    // 先用列表项带过来的状态铺底，详情回来后再以服务端快照为准
    setLiked(Boolean(initial?.itemRel.like));
    setCollected(Boolean(initial?.itemRel.collect));
    setFollowing(Boolean(initial?.userRel?.follow));

    void (async () => {
      setCommentSort("hot");
      commentRequestRef.current += 1;
      const requestId = commentRequestRef.current;
      commentListIdRef.current = newSessionId();
      const [detailResult, commentResult] = await Promise.all([
        fetchSklandFeedItem(userId, itemId),
        fetchSklandFeedComments({
          userId,
          itemId,
          sort: "hot",
          listId: commentListIdRef.current,
        }),
      ]);
      if (cancelled) return;
      if (!detailResult) setError(true);
      setDetail(detailResult);
      if (detailResult) {
        // 详情带的是**最新**的服务端状态，覆盖列表项那份可能已过期的快照
        setLiked(Boolean(detailResult.itemRel.like));
        setCollected(Boolean(detailResult.itemRel.collect));
        setFollowing(Boolean(detailResult.userRel?.follow));
      }
      if (commentResult && requestId === commentRequestRef.current) {
        const entries = commentEntries(commentResult);
        setComments(entries);
        setCommentPage({ ...commentResult, list: [] });
      }
      setLoading(false);
    })();

    return () => {
      cancelled = true;
    };
  }, [itemId, userId]);

  const loadMoreComments = useCallback(async () => {
    if (!commentPage?.hasMore || !commentPage.pageToken || loadingMore) return;
    const requestId = commentRequestRef.current;
    setLoadingMore(true);
    setCommentLoadFailed(false);
    const next = await fetchSklandFeedComments({
      userId,
      itemId,
      sort: commentSort,
      pageToken: commentPage.pageToken,
      listId: commentListIdRef.current,
    });
    if (requestId !== commentRequestRef.current) return;
    if (next) {
      const incoming = commentEntries(next);
      setComments((prev) => {
        const seen = new Set(prev.map((entry) => entry.comment.id));
        return [...prev, ...incoming.filter((entry) => !seen.has(entry.comment.id))];
      });
      setCommentPage({ ...next, list: [] });
    } else {
      logError("Failed to load more comments", null, "MediaFeed");
      setCommentLoadFailed(true);
    }
    setLoadingMore(false);
  }, [commentPage, commentSort, itemId, loadingMore, userId]);

  const changeCommentSort = useCallback(async (sort: FeedCommentSort) => {
    if (!itemId || sort === commentSort) return;
    const requestId = ++commentRequestRef.current;
    commentListIdRef.current = newSessionId();
    setCommentSort(sort);
    setComments([]);
    setCommentPage(null);
    setCommentLoadFailed(false);
    setLoadingMore(true);
    const next = await fetchSklandFeedComments({
      userId,
      itemId,
      sort,
      listId: commentListIdRef.current,
    });
    if (requestId !== commentRequestRef.current) return;
    setComments(next ? commentEntries(next) : []);
    setCommentPage(next ? { ...next, list: [] } : null);
    setCommentLoadFailed(!next);
    setLoadingMore(false);
  }, [commentSort, itemId, userId]);

  /** 收藏 / 取消收藏（同 [`handleToggleLike`]，也是显式定向）。 */
  const handleToggleCollect = useCallback(async () => {
    if (actionBusy || !itemId) return;
    const next = !collected;
    setActionBusy(true);
    setCollected(next);
    const ok = await setSklandFeedCollect(userId, itemId, next);
    if (!ok) {
      setCollected(!next);
    } else {
      onEntryChanged(itemId, { collect: next });
    }
    setActionBusy(false);
  }, [actionBusy, collected, itemId, onEntryChanged, userId]);

  /**
   * 关注 / 取关作者。
   *
   * 与点赞收藏同一套：**乐观更新 + 失败严格回滚**。`relation/change` 只回
   * `{code:0}`，既不回新关注状态也不回新粉丝数，所以本地翻转就是唯一真相，
   * 失败必须翻回去 —— 否则按钮会显示「已关注」而服务端其实没记上。
   *
   * 关注对象是**作者**，不是内容，所以这里不回写列表（`onEntryChanged` 只
   * 管 `itemRel` / `itemRts`）；同一个作者的另一条内容是否要同步关注态，交
   * 给下次进详情时以服务端快照为准。
   */
  const handleToggleFollow = useCallback(async () => {
    const authorId = entry?.user?.id ?? entry?.item.userId ?? "";
    // 自己关注自己：服务端会拒；信息栏也不会渲染这个按钮（见下方 `onToggleFollow`）
    if (!authorId || followBusy || authorId === userId) return;
    const next = !following;
    setFollowBusy(true);
    setFollowing(next);
    const ok = await setSklandUserFollow(userId, authorId, next);
    if (!ok) setFollowing(!next);
    setFollowBusy(false);
  }, [entry, followBusy, following, userId]);

  /**
   * 评论提交成功后的刷新。
   *
   * 网页写接口只回 `{code:0}`（不回新评论本体），因此按当前排序静默重拉第一页，
   * 换回服务端真实 id / 文档；重拉失败时至少把总数 +1，不让评论按钮看起来没反应。
   */
  const handleCommentPosted = useCallback(async () => {
    if (!itemId) return;
    const requestId = commentRequestRef.current;
    const next = await fetchSklandFeedComments({
      userId,
      itemId,
      sort: commentSort,
      listId: commentListIdRef.current,
    });
    if (next && requestId === commentRequestRef.current) {
      setComments(commentEntries(next));
      setCommentPage({ ...next, list: [] });
    } else if (!next) {
      setCommentPage((prev) => (prev ? { ...prev, total: prev.total + 1 } : prev));
    }
    onEntryChanged(itemId, { commentDelta: 1 });
  }, [commentSort, itemId, onEntryChanged, userId]);

  /**
   * 楼中楼回复提交成功后的刷新（与 [`handleCommentPosted`] 同源，但不重拉
   * 整个评论列表 —— 网页写接口只回 `{code:0}`，这里只做三件本地可验证的事：
   * 总数 +1、楼主评论的回复计数 +1，以及**强刷**那条楼中楼（网页版
   * `comment/list-by-topic`，`parentKind=comment`）。
   */
  const handleReplyPosted = useCallback(
    async (commentId: string) => {
      if (!itemId) return;
      onEntryChanged(itemId, { commentDelta: 1 });
      setComments((prev) =>
        prev.map((entry) =>
          entry.comment.id === commentId
            ? {
                ...entry,
                commentRts: {
                  ...entry.commentRts,
                  commented: String((Number(entry.commentRts.commented) || 0) + 1),
                },
              }
            : entry,
        ),
      );
      setCommentPage((prev) => (prev ? { ...prev, total: prev.total + 1 } : prev));
      setExpandedThreads((current) => {
        const next = new Set(current);
        next.add(commentId);
        return next;
      });
      setRepliesLoading((current) => new Set(current).add(commentId));
      const page = await fetchSklandFeedCommentReplies({ userId, commentId });
      const entries = page ? commentEntries(page.list) : [];
      setRepliesByParent((current) => ({ ...current, [commentId]: entries }));
      setRepliesLoading((current) => {
        const next = new Set(current);
        next.delete(commentId);
        return next;
      });
    },
    [itemId, onEntryChanged, userId],
  );

  const rts = detail?.itemRts ?? entry?.itemRts;
  const paragraphs = useMemo(
    () => documentRuns(detail?.item.document, detail?.item.imageList),
    [detail],
  );
  const hotComment = detail?.hotComment;

  /**
   * 图片 + 视频合并成一条翻页序列。
   *
   * 详情回来之前先用列表项的数据铺，避免弹出瞬间左侧空白。
   *
   * ⚠️ 用 `buildDetailMediaItems` 而不是 `buildMediaItems`：**有视频就只留视频**。
   * 视频帖的 `imageList` 里常夹着配图，串成一条序列会变成「先翻几张图才到
   * 视频」+ 角落里一个 `2 / 2` 页码；视频是主体，详情里就该只显示视频。
   */
  const sourceItem = detail?.item ?? entry?.item;
  const gallerySourceImages = isFeedImagePost(sourceItem)
    ? sourceItem?.imageList
    : undefined;
  const mediaItems = useMemo(
    () => buildDetailMediaItems(gallerySourceImages, sourceItem?.videoList),
    [gallerySourceImages, sourceItem?.videoList],
  );

  /**
   * 打开详情时预热图集。
   *
   * 详情里的图是**原图档位之外的 `fullScreen`**（见 `preferredImageUrl`），
   * 这张图通常和网格里的 `thirdScreen` 缩略图不是同一个文件 —— 不预热的话，
   * 弹窗一打开就是一段空白等下载。这里在媒体序列确定后立刻把当前这张（以及
   * 相邻一张）排队，用户翻到下一张时多半已经好了。
   *
   * 只预取**前两张**：详情里一次只显示一张，把 9 张全下下来纯属浪费带宽与
   * 缓存配额（翻页时会由 `PagerImage` 自己按需取后面的）。
   */
  useEffect(() => {
    const images = mediaItems
      .filter((item): item is Extract<typeof item, { kind: "image" }> => item.kind === "image")
      .slice(0, 2)
      .map((item) => preferredImageUrl(item.image));
    if (images.length > 0) cacheManager.prefetch(images);
  }, [mediaItems]);

  /**
   * 大图查看器用的图片序列。
   *
   * 必须与翻页器同源（`viewerImages`）：翻页器给的 `imageIndex` 就是它的下标。
   */
  const galleryImages = useMemo(
    () => viewerImages(gallerySourceImages, sourceItem?.videoList),
    [gallerySourceImages, sourceItem?.videoList],
  );

  /** 本帖可下载的原图地址：图集 + 正文内嵌图片块（按 URL 初筛，后端再按文件名去重） */
  const postImageUrls = useMemo(() => {
    const urls: string[] = [];
    for (const image of gallerySourceImages ?? []) {
      if (image.url) urls.push(image.url);
    }
    for (const paragraph of paragraphs) {
      for (const run of paragraph) {
        if (run.kind === "image" && run.image?.url) urls.push(run.image.url);
      }
    }
    return Array.from(new Set(urls));
  }, [gallerySourceImages, paragraphs]);

  const [downloadingAllImages, setDownloadingAllImages] = useState(false);
  const handleDownloadAllImages = useCallback(async () => {
    if (downloadingAllImages || !postImageUrls.length) return;
    setDownloadingAllImages(true);
    try {
      const result = await downloadImagesBatchToFolder(postImageUrls);
      if (!result.ok) {
        pushGlobalAlert(
          "danger",
          t("media_feed_page.download_failed", { message: result.message }),
        );
        return;
      }
      if (result.downloaded === 0 && result.failed > 0) {
        pushGlobalAlert(
          "danger",
          t("media_feed_page.download_all_failed", { count: result.failed }),
        );
        return;
      }
      addMessage({
        type: result.failed > 0 ? "warn" : "info",
        title: t("media_feed_page.download_all_title"),
        body: `${t("media_feed_page.download_all_summary", {
          downloaded: result.downloaded,
          skipped: result.skipped,
          failed: result.failed,
        })}\n${result.directory}`,
        actions: [
          {
            label: t("media_feed_page.download_open_folder"),
            variant: "secondary",
            onClick: async () => {
              try {
                await revealItemInDir(result.directory);
              } catch (error) {
                logError(`Failed to reveal ${result.directory}`, error);
              }
            },
          },
        ],
      });
    } finally {
      setDownloadingAllImages(false);
    }
  }, [downloadingAllImages, postImageUrls, t]);

  /** 第一条视频在序列里的位置；视频帖打开时直接落在这里 */
  const videoIndex = useMemo(() => {
    const idx = mediaItems.findIndex((item) => item.kind === "video");
    return idx >= 0 ? idx : 0;
  }, [mediaItems]);
  /** 是否视频帖（决定「沉浸式」还是「左右两栏」） */
  const isVideo = mediaItems.some((item) => item.kind === "video");

  /**
   * 舞台的 mica 底色（近黑/近白 + 边缘主题色）。
   *
   * 在**详情这一层**也算一份（而不仅是 `MediaPager` 内部）：舞台本身、
   * 「下一条」预览层都要用同一组自定义属性 —— 预览层靠 `translateY(100%)`
   * 滑上来，它露出的边角必须与舞台同色，否则拖动途中能看到一条分界线。
   *
   * 取第一张图（或第一条视频的封面）：这一层只需要「大概什么颜色」，
   * 翻页时 `MediaPager` 内部会按当前项再算一份更准的。
   */
  const stageBackdrop = useStageBackdrop(
    mediaItems.length > 0
      ? mediaItems[0].kind === "image"
        ? preferredImageUrl(mediaItems[0].image)
        : (mediaItems[0].video.cover
            ? preferredImageUrl(mediaItems[0].video.cover)
            : "") || undefined
      : undefined,
    undefined,
    isVideo,
  );

  /**
   * 连播是否可用。
   *
   * 三个条件缺一不可：当前是视频帖、外层给了队列、队列里排得出下一位。
   * 队列只有一条时也关掉 —— 否则「播完切到下一条」会切回自己，无限循环。
   */
  const queueIndex = useMemo(() => {
    if (!videoQueue?.length) return -1;
    return videoQueue.findIndex((candidate) => candidate.item.id === itemId);
  }, [itemId, videoQueue]);
  const canAutoAdvance = isVideo && queueIndex >= 0;

  /**
   * 视频播完 → 播下一条。
   *
   * 队列走完时先通知外层补一页（视频流的游标是 `startId`，见
   * `fetchSklandVideoFeed`），然后再决定要不要停 —— 外层补到数据后会
   * 重设 `videoQueue`，下一次播完自然还能继续。
   *
   * 用 ref 保存最新闭包：`MediaPager` 传给 `HlsVideo` 的 `onEnded` 会在
   * 播放器挂载期间一直持有首帧那份引用，直接传内联函数会拿到过期队列。
   */
  const advanceRef = useRef<() => void>(() => {});
  advanceRef.current = () => {
    if (!canAutoAdvance) return;
    const next = videoQueue?.[queueIndex + 1];
    if (next) {
      onVideoQueueAdvance?.(next);
      return;
    }
    // 队列到底：请求外层续一页。若外层也没有了，就停在这里。
    onVideoQueueExhausted?.();
  };
  const handleVideoEnded = useCallback(() => {
    advanceRef.current();
  }, []);

  /** 「下一条」：滑动手势的目标（与播完自动连播用同一套推进逻辑） */
  const nextEntry = canAutoAdvance ? videoQueue?.[queueIndex + 1] : undefined;

  const postIndex = useMemo(() => {
    if (!postQueue?.length) return -1;
    return postQueue.findIndex((candidate) => candidate.item.id === itemId);
  }, [itemId, postQueue]);
  const prevPost = postIndex > 0 ? postQueue?.[postIndex - 1] : undefined;
  const nextPost = postIndex >= 0 ? postQueue?.[postIndex + 1] : undefined;

  const renderPostNavActions = (tone: "default" | "onMedia") => {
    if (!onPostNavigate || postIndex < 0) return undefined;
    const onMedia = tone === "onMedia";
    const btnClass = onMedia
      ? "rounded-full bg-black/45 text-white hover:bg-black/70"
      : undefined;
    const canGoNext = Boolean(nextPost) || (Boolean(postHasMore) && Boolean(onPostLoadNext));
    return (
      <>
        <GlassButton
          isIconOnly
          variant="ghost"
          size="sm"
          isDisabled={!prevPost}
          onPress={() => prevPost && onPostNavigate(prevPost, "prev")}
          aria-label={t("media_feed_page.prev_post")}
          title={t("media_feed_page.prev_post")}
          className={btnClass}
        >
          <ChevronLeftIcon size={16} />
        </GlassButton>
        <GlassButton
          isIconOnly
          variant="ghost"
          size="sm"
          isDisabled={!canGoNext || Boolean(postNextLoading)}
          onPress={() => {
            if (nextPost) onPostNavigate(nextPost, "next");
            else onPostLoadNext?.();
          }}
          aria-label={t("media_feed_page.next_post")}
          title={t("media_feed_page.next_post")}
          className={btnClass}
        >
          {postNextLoading
            ? <LoadingIcon size={16} className="animate-spin" />
            : <ChevronRightIcon size={16} />}
        </GlassButton>
      </>
    );
  };

  /**
   * 上滑 / 向下滚滚轮 → 下一条。
   *
   * 与「播完自动连播」走同一个 `advanceRef`：两者只是**触发方式**不同，
   * 推进一步以后的回落路径（替换栈顶、队列到底补货）必须完全一致，
   * 否则会出现「滑过去的没有补货、播完的才有」这种两套行为。
   *
   * 手势的启用条件比连播更严格：必须是视频帖、**且确实有下一条**。
   * 队列到底时不做「滑一下先等接口」—— 那一秒里画面已经滑出去一半，
   * 拿不到内容就只能弹回来，观感比「滑不动」更糟。
   */
  const swipe = useFeedSwipeAdvance({
    enabled: canAutoAdvance && Boolean(nextEntry) && !commentsOpen,
    onAdvance: () => advanceRef.current(),
  });

  /**
   * 打开视频帖后，悬浮顶栏先亮着、静止一会儿再收起。
   *
   * 只靠 `onPointerMove` 触发是不够的：用户点开卡片后如果鼠标不动，顶栏会
   * 一直挂在那里（明明没在操作）。这里在打开/切换内容时起一次定时器，
   * 保证「没人动就收起」。
   */
  useEffect(() => {
    if (!itemId || !isVideo) return;
    revealChrome();
    // 依赖 `itemId` 而不是 `entry`：点赞/收藏会换 `entry` 引用，用对象当依赖
    // 会让顶栏在每次点赞时又亮一遍。
  }, [isVideo, itemId, revealChrome]);
  /**
   * 是否有任何媒体。
   *
   * 文字帖（`viewKind=3`）的 `imageList` 不作为图集；正文里的 image 块仍在信息栏
   * 内展示。没有视频或图文图集时，媒体舞台不渲染，信息栏吃满宽度。
   * 详情还没回来时先用列表项判断，避免弹出瞬间闪一下黑板再消失。
   */
  const hasMedia = mediaItems.length > 0;

  /** 作者 id：`user.id` 优先，退回内容自带的 `userId`（与信息栏里的算法一致）。 */
  const entryAuthorId = entry?.user?.id ?? entry?.item.userId ?? "";

  const infoPanel = entry ? (
    <FeedInfoPanel
      entry={entry}
      rts={rts}
      loading={loading}
      error={error}
      paragraphs={paragraphs}
      bodyCollapsible={Number(sourceItem?.viewKind) !== 3}
      splitBody={!hasMedia}
      hotComment={hotComment}
      liked={liked}
      collected={collected}
      actionBusy={actionBusy}
      onToggleLike={() => {
        if (!liked) {
          setSelectedAttitude("default");
          void handleAttitude({ id: "default", name: t("media_feed_page.label_likes"), static: "", default: true, weight: 6, duration: 0 });
        } else { void handleAttitude({ id: selectedAttitude as FeedAttitudeOption["id"], name: selectedAttitude, static: "", default: selectedAttitude === "default", weight: 0, duration: 0 }); }
      }}
      attitudeOptions={attitudes}
      selectedAttitude={selectedAttitude}
      attitudeOpen={attitudeOpen}
      onAttitudeOpenChange={setAttitudeOpen}
      onSelectAttitude={(option) => void handleAttitude(option)}
      onEditItem={canManagePost ? onEditItem : undefined}
      onDeleteItem={canManagePost ? () => setConfirmDelete(true) : undefined}
      actionError={actionError}
      onToggleCollect={() => void handleToggleCollect()}
      onOpenAuthor={onOpenAuthor}
      following={following}
      followBusy={followBusy}
      /*
       * 三个条件缺一不可：
       * - `userId` 为空 → 没有凭据，点了也只会失败；
       * - 作者就是我自己 → 服务端会拒（自己不能关注自己）；
       * - 作者 id 缺失 → 没有目标。
       */
      onToggleFollow={
        entryAuthorId && entryAuthorId !== userId
          ? () => void handleToggleFollow()
          : undefined
      }
      comments={comments}
      commentPage={commentPage}
      tags={detail?.tags ?? entry?.tags ?? []}
      loadingMore={loadingMore}
      onLoadMore={() => void loadMoreComments()}
      onOpenLink={onOpenLink}
      onOpenImage={(image) => {
        const match = galleryImages.find((candidate) => candidate.id === image.id);
        if (match) {
          setViewerOrigin(null);
          setViewerIndex(galleryImages.indexOf(match));
        } else {
          setContentViewer({ images: [image], index: 0 });
        }
      }}
      commentSort={commentSort}
      onCommentSortChange={(sort) => void changeCommentSort(sort)}
      commentLoadFailed={commentLoadFailed}
      repliesByParent={repliesByParent}
      repliesLoading={repliesLoading}
      expandedThreads={expandedThreads}
      onToggleThread={(commentId) => void toggleThread(commentId)}
      userId={userId}
      itemId={itemId}
      onCommentPosted={() => void handleCommentPosted()}
      onReplyPosted={(commentId) => void handleReplyPosted(commentId)}
      showActions={!isVideo}
      className="h-full"
    />
  ) : null;

  return (
    <div
      className={[
        "relative flex h-full w-full flex-col overflow-hidden",
        /* 关闭动画：整层淡出 + 微缩，播完由 `handleClose` 出栈 */
        closing ? "flip-out" : "",
      ].join(" ")}
    >
      {(loading || postNextLoading) ? (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 z-20 h-0.5 overflow-hidden"
        >
          <div className="feed-post-progress-bar h-full w-1/3 rounded-full bg-primary" />
        </div>
      ) : null}
      <div
        /*
         * 舞台变量铺在**这一层**，不是舞台那一层。
         *
         * 视频帖的悬浮顶栏（下面的 `absolute inset-x-0 top-0`）与媒体舞台是
         * **兄弟节点**，媒体舞台自己身上的 `--stage-*` 它一个字都拿不到 ——
         * 于是回落到 `:root` 的浅色兜底（白纱 scrim），在近黑的视频画面上就是
         * 一条刺眼的白渐变条。铺在这一层的共同祖先上，顶栏、舞台、浮层上的
         * 点赞/收藏/评论数字才吃到同一份 `forceDark` 的黑色系。
         */
        style={stageBackdrop}
        className="relative flex min-h-0 flex-1 flex-col overflow-hidden"
        onPointerMove={isVideo ? revealChrome : undefined}
      >
        {/*
         * 顶栏。
         *
         * - **图文帖**：常驻、占版面（`h-12` 带下边框）。图文的主体是正文与
         *   评论，标题栏是信息结构的一部分，返回键也在这里。
         * - **视频帖**：`absolute` 浮在画面上，鼠标移动时出现、静止 2s 后
         *   连背景一起淡出。视频就是要满屏看，一条常驻的 48px 顶栏等于
         *   白白切掉画面。
         *
         * ⚠️ 视频帖的悬浮顶栏**不能**跟着淡出到找不着返回键 —— 鼠标一动就回来，
         * 且画面任意点击也会让它重新出现（`revealChrome`）。
         */}
        {isVideo ? null : (
          <FeedViewHeader
            title={entry?.item.title || t("media_feed_page.detail_title")}
            onBack={handleClose}
            actions={renderPostNavActions("default")}
          />
        )}

        {/*
         * 视频帖的悬浮顶栏：只做位移不做淡入，收放都靠 `opacity` + 上移。
         * 关掉时 `pointer-events-none`，否则一条看不见的条会挡住画面顶部
         * 的全屏/画质按钮。
         */}
        {isVideo ? (
          <div
            className={[
              /*
               * 压暗条走 `--stage-scrim-*`（与翻页器底部那条同一组变量）。
               *
               * ⚠️ 这组变量必须在**父级**（上面那层包住顶栏与舞台的 div）铺开，
               * 不能只铺舞台：`--stage-*` 是按元素继承的，铺在兄弟节点上的
               * 变量这里读不到，会安静地回落到 `:root` 的浅色兜底 ——
               * 表现就是「视频播放时顶部一条白色渐变条」。
               */
              "absolute inset-x-0 top-0 z-[4] flex items-center gap-1.5",
              "[background-image:linear-gradient(to_bottom,var(--stage-scrim-from),var(--stage-scrim-via),transparent)]",
              "[transition:opacity_var(--lg-dur-base)_var(--lg-ease-standard),transform_var(--lg-dur-base)_var(--lg-ease-standard)]",
              chromeVisible
                ? "translate-y-0 opacity-100"
                : "pointer-events-none -translate-y-1 opacity-0",
            ].join(" ")}
          >
            <FeedViewHeader
              tone="onMedia"
              title={entry?.item.title || t("media_feed_page.detail_title")}
              onBack={handleClose}
              actions={renderPostNavActions("onMedia")}
            />
          </div>
        ) : null}

        {/* ---------- 主体：左媒体舞台 / 右信息（视频帖则是沉浸式浮层） ---------- */}
        {/*
         * 窄屏（Android）：媒体在上、信息在下（手机没有横向空间开两栏）；
         * 宽屏：左媒体 flex-1、右信息固定 360px。
         * ⚠️ 两套排布用**同一份 DOM**（同一组 flex 类切换），不要写
         * `wide:hidden` / `wide:flex` 两份兄弟节点 —— 那会把信息面板
         * 和评论列表渲染两次（DOM 翻倍、详情里两份头像各下载一次）。
         */}
        <div
          className={[
            "flex min-h-0 flex-1 flex-col wide:flex-row",
            switchDirection && !closing
              ? switchDirection === "next"
                ? "feed-post-switch-next"
                : "feed-post-switch-prev"
              : "",
          ].join(" ")}
        >
          {/*
           * 媒体舞台。
           *
           * - 视频帖：吃满整块（下面没有信息栏，钉成 38dvh 会留一大片空白）
           * - 图文帖：窄屏固定 38dvh、宽屏 flex-1（信息栏让出右侧 360px）
           * - **纯文字帖（没有图片也没有视频）**：媒体舞台不渲染，下面的信息栏
           *   通过 `splitBody` 切成「左正文 / 右作者与评论」两栏。
           */}
          {hasMedia ? (
            <div
              ref={swipe.setRoot as React.Ref<HTMLDivElement>}
              /*
               * 媒体舞台 —— 负责**布局**（比例 / 裁切 / 背景），同时是
               * **滑动联播的手势面**：手势位移（`--feed-swipe-y`）与原生
               * `pointerdown` / `wheel` 监听都绑在它身上。
               *
               * 共享元素动画**不挂在这一层**：这一层带 `overflow-hidden`，
               * 而 FLIP 的第一帧是「缩小并移回卡片位置」，裁切会让动画在
               * 卡片那儿只剩一个空洞（看起来像根本没播）。
               * 动画挂在内层的 `.flip-stage`（绝对定位铺满、不被裁切）。
               *
               * 舞台是滑动的**视口**：里面的两层（当前条 + 下一条预览）
               * 各自整体位移，越界部分在这里被裁掉。
               */
              className={[
                /*
                 * 底色是 mica（`lg-stage-mica`，见 hooks/useStageBackdrop）：
                 * 近黑/近白的底 + 图片边缘主题色，不再是纯黑。
                 *
                 * 同一组自定义属性上面那层父级也铺了一份 —— 那是给**兄弟节点**
                 * 用的（视频悬浮顶栏、浮层上的互动数字）。这一层再写一遍是为了
                 * 兜住「舞台不在那个父级下」的情况（大图查看器等），值完全一样。
                 */
                "lg-stage-mica relative min-h-0 w-full overflow-hidden",
                isVideo
                  ? "flex-1"
                  : "h-[38dvh] shrink-0 wide:h-auto wide:flex-1 wide:shrink",
                "wide:min-w-0",
              ].join(" ")}
              /*
               * 上层「当前条」与下层「下一条预览」各自位移；两者的 transform
               * 都读同一个 `--feed-swipe-y`，所以拖动时是**一块整体**在动
               * （当前条滑出多少，预览就顶上来多少，中间不会露出缝隙）。
               *
               * `overflow-hidden` 在这里只当遮罩用：越界的部分本来就该看不见。
               * 注意它**不能**挪到下面那两层上，否则 FLIP 的第一帧（缩小并
               * 移回卡片位置）会被按最终盒子裁掉，看起来像动画没播。
               *
               * `touchAction: none` 只在手势生效时给：不这样的话 WebView 会先
               * 把纵向拖动当成滚动/下拉刷新吃掉，我们只拿到残帧。手势不生效
               * （图文帖 / 没有下一条 / 评论面板展开）时保持默认，纵向拖动仍
               * 交给外层滚动；也不能常驻 `pan-x` —— 它和翻页器自己的 `pan-y`
               * 在祖先链上取交集后变成 `none`，图文帖横滑翻页会跟着变钝。
               */
              style={{
                ...stageBackdrop,
                ...(isVideo && nextEntry && !commentsOpen
                  ? { touchAction: "none" as const }
                  : {}),
              }}
            >
              {/*
               * 「下一条」预览层：垫在当前条**下面**，靠 `translateY(100%)`
               * 让出位置；当前条往上滑时它从底部顶上来。
               *
               * 只渲染一份、只在视频帖有下一条时存在 —— 见 `FeedNextPreview`
               * 的注释（不预热播放器，避免「划一下试试」也去建一路 HLS）。
               */}
              {isVideo && nextEntry ? (
                <div
                  className="pointer-events-none absolute inset-0"
                  style={{
                    transform: `translate3d(0, calc(100% + var(${FEED_SWIPE_VAR}, 0px)), 0)`,
                  }}
                >
                  <FeedNextPreview
                    entry={nextEntry}
                    /*
                     * 跟手期间给满亮度、平时压暗一档：拖动中它是「马上要看的那条」，
                     * 静止时它只是垫在下面的底 —— 亮度差就是「现在归谁」的提示。
                     */
                    className={
                      swipe.dragging
                        ? "opacity-100"
                        : "opacity-75 transition-opacity duration-200"
                    }
                  />
                </div>
              ) : null}

              {/*
               * 当前条：**滑动层**，整体跟着手势位移。
               *
               * 为什么单独一层、而不是把位移写进下面的 FLIP 层：FLIP 的关键帧
               * 也占用 `transform`，两个挤在同一个元素上会互相覆盖（一拖动，
               * 打开动画的 transform 就把手势位移盖掉了）。拆成两层之后，
               * 「从卡片长出来」与「往上滑走」各管各的，互不干扰。
               */}
              <div
                className="absolute inset-0"
                style={{
                  transform: `translate3d(0, var(${FEED_SWIPE_VAR}, 0px), 0)`,
                }}
              >
                {/*
                 * 动画层：绝对定位铺满舞台，自己不带裁切。
                 * 有精确起点 → 从卡片封面缩放而来；没有起点且允许入场
                 * （连播切下一条 / 键盘直接进入）→ 轻量淡入；
                 * `animateIn={false}`（滑动联播）→ 完全不加动画类。
                 */}
                <div
                  ref={flip.targetRef as React.Ref<HTMLDivElement>}
                  className={[
                    "absolute inset-0",
                    !animateIn
                      ? ""
                      : flipStyle
                        ? "flip-in-shared"
                        : "flip-in-fallback",
                  ].join(" ")}
                  style={flipStyle}
                >
                  <MediaPager
                    items={mediaItems}
                    alt={entry?.item.title}
                    initialIndex={videoIndex}
                    autoPlayVideo
                    /* 视频帖：不显示页码/箭头/圆点/档位角标 —— 有视频一律只显示视频 */
                    hideChrome={isVideo}
                    /* 评论区开着时点画面 = 收起评论区（不暂停视频） */
                    onVideoTap={handleVideoTap}
                    /* 连播：播完自动切队列里的下一位（不传则单条循环播放） */
                    onVideoEnded={canAutoAdvance ? handleVideoEnded : undefined}
                    onOpenImage={(imageIndex, originRect) => {
                      // 两者必须一起设置：查看器用 originRect 当入场动画起点
                      setViewerOrigin(originRect ?? null);
                      setViewerIndex(imageIndex);
                    }}
                    onActiveImageChange={setStageImage}
                  />

                  {/*
                   * 快速下载：浮在当前图片右下角（避开右上角的页码徽标与底部居中的圆点）。
                   * 背景透明的纯图标，点击直接保存原图到设置里指定的文件夹。
                   */}
                  {!isVideo && (stageImage || postImageUrls.length > 1) ? (
                    <div className="absolute bottom-2 right-2 z-[2] flex items-center gap-1.5">
                      {postImageUrls.length > 1 ? (
                        <button
                          type="button"
                          disabled={downloadingAllImages}
                          onClick={() => void handleDownloadAllImages()}
                          className="inline-flex h-8 items-center gap-1 rounded-full bg-[color:var(--stage-arrow-bg)] px-2.5 text-xs font-medium text-[color:var(--stage-fg-soft)] transition-colors hover:bg-[color:var(--stage-arrow-bg-hover)] hover:text-[color:var(--stage-fg)] disabled:opacity-60"
                        >
                          {downloadingAllImages ? (
                            <LoadingIcon size={14} className="animate-spin" />
                          ) : (
                            <DownloadIcon size={14} />
                          )}
                          <span>
                            {downloadingAllImages
                              ? t("media_feed_page.downloading")
                              : t("media_feed_page.download_all_images", {
                                  count: postImageUrls.length,
                                })}
                          </span>
                        </button>
                      ) : null}
                      {stageImage ? <ImageDownloadButton url={stageImage.url} /> : null}
                    </div>
                  ) : null}

                  {/*
                   * 视频帖的浮层控件：点赞 / 收藏 / 评论，竖排在右侧。
                   *
                   * ⚠️ 垂直位置要**同时**避开两样东西：播放器自己的控制条
                   * （贴底 ~48px：进度条 / 时间 / 音量 / 全屏），以及翻页器
                   * 浮在画面上方的圆点行（也是贴底一带）。所以抬到 `bottom-24`
                   * 之上，两者都不会被挡住；顶部再让开悬浮返回栏（`top-14` 起）。
                   */}
                  {isVideo ? (
                    <div className="absolute bottom-24 right-2 z-[2] flex flex-col items-center gap-2.5 wide:right-3">
                      <button
                        type="button"
                        aria-pressed={liked}
                        disabled={actionBusy}
                        onClick={() => void handleAttitude(liked ? (attitudes.find((option) => option.id === selectedAttitude) ?? { id: "default" as const, name: selectedAttitude, static: "", default: true, weight: 6, duration: 0 }) : { id: "default", name: t("media_feed_page.label_likes"), static: "", default: true, weight: 6, duration: 0 })}
                        title={t("media_feed_page.like_action")}
                        className={
                          liked
                            ? `${OVERLAY_ACTION_ACTIVE_CLASS} relative`
                            : `${OVERLAY_ACTION_CLASS} relative`
                        }
                      >
                        {overlayLikeFeedback.burstKey > 0 && liked ? (
                          <span
                            key={overlayLikeFeedback.burstKey}
                            aria-hidden="true"
                            className="lg-action-burst"
                          />
                        ) : null}
                        <HeartIcon
                          className={`h-5 w-5 ${actionIconClass(overlayLikeFeedback.phase)} ${
                            liked ? "fill-current" : ""
                          }`}
                        />
                      </button>
                      <span className="-mt-1.5 text-[10px] font-semibold text-[color:var(--stage-fg-soft)]">
                        {compact(rts?.liked ?? "0")}
                      </span>

                      <button
                        type="button"
                        aria-pressed={collected}
                        disabled={actionBusy}
                        onClick={() => void handleToggleCollect()}
                        title={t("media_feed_page.collect_action")}
                        className={
                          collected
                            ? `${OVERLAY_ACTION_ACTIVE_CLASS} relative`
                            : `${OVERLAY_ACTION_CLASS} relative`
                        }
                      >
                        {overlayCollectFeedback.burstKey > 0 && collected ? (
                          <span
                            key={overlayCollectFeedback.burstKey}
                            aria-hidden="true"
                            className="lg-action-burst"
                          />
                        ) : null}
                        <BookmarkIcon
                          className={`h-5 w-5 ${actionIconClass(
                            overlayCollectFeedback.phase,
                          )} ${collected ? "fill-current" : ""}`}
                        />
                      </button>
                      <span className="-mt-1.5 text-[10px] font-semibold text-[color:var(--stage-fg-soft)]">
                        {compact(rts?.collected ?? "0")}
                      </span>

                      <button
                        type="button"
                        aria-expanded={commentsOpen}
                        onClick={() => setCommentsOpen((open) => !open)}
                        title={t("media_feed_page.comments_title")}
                        className={OVERLAY_ACTION_CLASS}
                      >
                        <CommentIcon className="h-5 w-5" />
                      </button>
                      <span className="-mt-1.5 text-[10px] font-semibold text-[color:var(--stage-fg-soft)]">
                        {compact(rts?.commented ?? "0")}
                      </span>
                    </div>
                  ) : null}
                </div>
              </div>
            </div>
          ) : null}

          {/* 图文帖：右侧（窄屏在下方）常驻信息栏。
              视频帖不渲染它 —— 那份信息放进下面滑出的评论面板。
              纯文字帖（`hasMedia` 为假）时外层吃满宽度，内部由 `splitBody` 分栏。

              # 材质在卡片上，不在这层外壳上

              这一层**故意没有材质**，只是一块透明的版面目：它负责宽度、边框和
              flex 分栏，玻璃下沉到 `FeedInfoPanel` 里的每一张卡片（作者行 / 正文 /
              热评各一张 `.lg-material`，视口内的评论也是，视口外的评论与互动条
              是 `-flat`）。

              早先的做法是反过来——外壳挂一层 `.lg-material`，内层全做纯色叠加
              （`-row` / `-comment`）。那样确实省实例数，但代价是整块面板变成
              一片连续的模糊底：正文、点赞数、评论全糊在同一张玻璃上，没有卡片
              边界，跟数据页那种「一叠玻璃卡」完全是两种语言。用户要的是后者。

              # 实例数怎么控住

              外壳撤掉模糊之后，唯一会随内容增长的是**评论条**：按是否在视口内
              分档（见 `COMMENT_VISIBILITY_MARGIN`），视口内的给真模糊、视口外
              一律 `-flat`（零 backdrop-filter），所以模糊实例数**不随翻页增长**，
              只与当前视口能看到几条评论有关。
              固定支出是作者行 / 正文 / 热评三张卡 + 视频面板的返回按钮等零散
              控件，与「同屏 ≤ 8」的预算相符。

              ⚠️ 这里不能写 `overflow-*` 滚动：滚动容器是信息栏**内部**那一层
              （`FeedInfoPanel` 的 `overflow-y-auto`）。`-flat` 的描边 `::before`
              是宿主的 `inset:0` 子元素，跟着宿主走而不跟内容滚。 */}
          {!isVideo ? (
            <div
              className={[
                "flex min-h-0 flex-1 flex-col border-separator/50",
                hasMedia
                  ? "border-t wide:w-[380px] wide:flex-none wide:border-l wide:border-t-0"
                  : "",
              ].join(" ")}
            >
              {infoPanel}
            </div>
          ) : null}
        </div>

        {/* ---------- 视频帖：信息 + 评论面板（右侧滑出，默认收起） ---------- */}
        {isVideo ? (
          <>
            {/*
             * 面板滑出动画。
             *
             * 同时过渡 `transform` + `opacity`，时长用 `--lg-dur-slow`
             * （420ms）+ `emphasized` 曲线，是抽屉这一层级的统一节奏。
             *
             * # 面板底用 `-flat`，真玻璃在里面的卡片上
             *
             * 面板必须自带一层**不透明底**：右手边就是视频画面，没有底的话正文
             * 直接压在视频上，什么都读不出来。但它不能挂 `.lg-material` ——
             * 面板里有 `GlassButton` 返回键（`::before` 自带 backdrop-filter）和
             * 正文/热评两张 `.lg-material` 卡，任一种组合都构成嵌套模糊。
             * `-flat` 无模糊、实度更高，与 `FeedInfoPanel` 里那几张 `-flat` 卡
             * 同族，视觉上是同一层材质。
             *
             * # `opacity` 与里面的玻璃卡
             *
             * `opacity < 1` 的元素会按 CSS Filter Effects 成为 backdrop root：
             * **里面的 `.lg-material` 卡**在那段时间里采样不到背后的视频，退化
             * 成一层半透明色（见 `globals.css` 里 `screenshot-preview-zoom-in`
             * 上方的说明）。这条过渡仍然留着的理由是**两个稳态都安全**：
             *   - 展开态恒为 `opacity-100`（= 1，不建 backdrop root）→ 玻璃全程有效；
             *   - 收起态恒为 `opacity-0` → 此时面板 `inert` + `pointer-events-none`，
             *     屏幕上根本看不见它，退化无从观察（与 `.flip-out` 的豁免同理）。
             * 只有滑出的那 200ms 里玻璃是「退化」的，而那一瞬面板正在从无到有地
             * 出现，还没有可参照的落位形态，观感上察觉不到。
             *
             * ⚠️ 反过来说：若哪天给面板加一个「常驻可见的半透明态」，这条过渡
             * 立刻变成缺陷源 —— 那时必须把 opacity 从过渡里拿掉、只留 transform。
             */}
            <div
              className={[
                // 面板贴满整个高度（视频帖的顶栏是悬浮的、会淡出，不需要让位）。
                // 底色是 `-flat`（见上方注释）：面板里既有 `GlassButton`，又有
                // 两张 `.lg-material` 卡，再挂真玻璃就是嵌套。
                // `z-[3]` 工具类会覆盖 `.lg-material-flat` 在 @layer components 里的
                // `z-index: 0`；`absolute` 同理覆盖它的 `position: relative`。
                "lg-material-flat absolute inset-y-0 right-0 z-[3] flex w-[min(400px,100%)] flex-col border-l border-separator/60",
                "[transition:transform_var(--lg-dur-slow)_var(--lg-ease-emphasized),opacity_var(--lg-dur-base)_var(--lg-ease-standard)]",
                commentsOpen
                  ? "translate-x-0 opacity-100"
                  : "pointer-events-none translate-x-6 opacity-0",
              ].join(" ")}
              /* 收起时整块不可聚焦：面板里有 textarea 和大量按钮，
                 `aria-hidden` 挡不住 Tab —— 必须配 `inert`，
                 否则 Tab 会跑进屏幕外的评论面板里。 */
              inert={!commentsOpen}
              aria-hidden={!commentsOpen}
            >
              <div className="flex h-12 shrink-0 items-center gap-2 border-b border-separator/50 px-3 narrow:h-14">
                <GlassButton
                  isIconOnly
                  variant="tertiary"
                  size="sm"
                  onPress={() => setCommentsOpen(false)}
                  aria-label={t("media_feed_page.back")}
                  title={t("media_feed_page.back")}
                  className="shrink-0 narrow:h-11 narrow:w-11"
                >
                  <ChevronLeftIcon size={18} />
                </GlassButton>
                <span className="truncate text-sm font-semibold text-foreground">
                  {t("media_feed_page.comments_title")}
                </span>
                <span className="shrink-0 text-[11px] text-muted">
                  {commentPage
                    ? t("media_feed_page.comments_total", {
                        count: commentPage.total,
                      })
                    : ""}
                </span>
              </div>
              <div className="min-h-0 flex-1">{infoPanel}</div>
            </div>
          </>
        ) : null}
      </div>

      {/* 大图查看器：portal 到 body，层级高于详情视图。

        ⚠️ 传进去的必须是**和翻页器同一份** `imageList`：翻页器会给每个
        图片项带上它在原始数组里的下标（`imageIndex`），查看器按下标取图。
        两处用不同来源（列表项 / 详情项）时，视频封面被剔除后的下标就会错位
        —— 表现是「点第二张，放大的是第一张」。

        查看器里用**原图**（不取 CDN 的 fullScreen 档位）：它是用来放大看
        细节的，缩到 1404 宽再放到 8x 会糊。 */}
      {confirmDelete ? <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/45 p-4"><div role="alertdialog" aria-modal="true" aria-label={t("media_feed_page.compose_delete_title")} className="w-full max-w-sm rounded-2xl border border-separator bg-background p-4 shadow-xl"><h3 className="text-base font-semibold">{t("media_feed_page.compose_delete_title")}</h3><p className="mt-2 text-sm text-muted">{t("media_feed_page.compose_delete_desc")}</p><div className="mt-4 flex justify-end gap-2"><GlassButton size="sm" variant="ghost" onPress={() => setConfirmDelete(false)}>{t("common.cancel")}</GlassButton><GlassButton size="sm" variant="danger" isLoading={deleteBusy} onPress={() => void handleDeleteItem()}>{t("media_feed_page.delete_action")}</GlassButton></div></div></div> : null}
      {entry ? (
        <ImageViewer
          images={galleryImages.map((image) => ({
            url: image.url,
            width: image.width,
            height: image.height,
          }))}
          index={viewerIndex}
          onIndexChange={setViewerIndex}
          onClose={() => {
            setViewerIndex(null);
            setViewerOrigin(null);
          }}
          originRect={viewerOrigin}
          alt={entry.item.title}
        />
      ) : null}
      {contentViewer ? (
        <ImageViewer
          images={contentViewer.images.map((image) => ({ url: image.url, width: image.width, height: image.height }))}
          index={contentViewer.index}
          onIndexChange={(index) => setContentViewer((current) => current ? { ...current, index, origin: undefined } : null)}
          onClose={() => setContentViewer(null)}
          originRect={contentViewer.origin}
          alt={entry?.item.title}
        />
      ) : null}
    </div>
  );
}
