import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { GlassButton, GlassSelect } from "@/components/ui/glass";
import { EmptyState } from "@/components/ui/empty-state";
import { MediaPager } from "@/components/ui/media-pager";
import { ImageViewer } from "@/components/ui/image-viewer";
import { LoadingBlock } from "@/components/ui/loading-block";
import { PageHeader } from "@/components/ui/page-header";
import { RemoteThumb } from "@/components/ui/remote-thumb";
import { GlassModalCompound as GlassModal } from "@/components/ui/modal";
import { RefreshIcon, CommentIcon } from "@/components/ui/app-icon";
import { BookmarkIcon, HeartIcon } from "@/components/icons";
import { getSklandAccounts, type SklandAccount } from "@/utils/accountService";
import {
  collectSklandFeedItem,
  fetchSklandFeed,
  fetchSklandFeedComments,
  fetchSklandFeedItem,
  likeSklandFeedItem,
  submitSklandFeedComment,
  type FeedSort,
} from "@/utils/feedService";
import {
  commentBodyText,
  documentParagraphs,
  FEED_GAME_LABEL_KEY,
  feedThumbnailUrl,
  toCount,
  toMillis,
  type FeedCommentEntry,
  type FeedCommentPage,
  type FeedEntry,
  type FeedItemDetail,
} from "@/types/feed";
import { buildMediaItems, viewerImages } from "@/utils/feedMedia";
import { logError } from "@/utils/logger";

/** 首页推荐流「全部游戏」 */
const GAME_ALL = 0;

/**
 * 互动状态变更补丁。
 *
 * toggle 类接口只回 `{code:0}`，所以本地必须自己维护状态；这个补丁是
 * 「详情弹窗 → 列表」的回写通道，保证两处显示一致。
 */
interface EntryPatch {
  like?: boolean;
  collect?: boolean;
  /** 新增评论时让列表里的评论数 +1 */
  commentDelta?: number;
}

/**
 * 每次「下拉刷新」新生成的会话 ID（`list_id`），翻页时必须复用同一个。
 *
 * 见 `docs/feed_api.md` §2.1：`list_id` 标识「一次推荐会话」，
 * 翻页换新 ID 会被服务端当成新会话。
 */
function newSessionId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  // 极老内核的兜底：足够随机即可，服务端只当作会话标识
  return `xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx`.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === "x" ? r : (r & 0x3) | 0x8).toString(16);
  });
}

/** 相对时间（与 App 语言无关，用 i18n 文案拼） */
function useRelativeTime() {
  const { t } = useTranslation();
  return useCallback(
    (ts: string) => {
      const ms = toMillis(ts);
      if (!ms) return "";
      const diff = Date.now() - ms;
      if (diff < 0) return t("media_feed_page.time_just_now");
      const minutes = Math.floor(diff / 60_000);
      if (minutes < 1) return t("media_feed_page.time_just_now");
      if (minutes < 60)
        return t("media_feed_page.time_minutes_ago", { count: minutes });
      const hours = Math.floor(minutes / 60);
      if (hours < 24)
        return t("media_feed_page.time_hours_ago", { count: hours });
      const days = Math.floor(hours / 24);
      if (days < 30)
        return t("media_feed_page.time_days_ago", { count: days });
      return new Date(ms).toLocaleDateString();
    },
    [t],
  );
}

/** 数字缩写：19248 → 1.9万（跟随语言） */
function useCompactCount() {
  const { i18n } = useTranslation();
  return useCallback(
    (value: string | number) => {
      const n = toCount(value);
      if (n < 10_000) return String(n);
      const zh = i18n.language.startsWith("zh");
      if (zh) {
        const w = n / 10_000;
        return `${w >= 10 ? Math.round(w) : w.toFixed(1).replace(/\.0$/, "")}万`;
      }
      const k = n / 1000;
      return `${k >= 10 ? Math.round(k) : k.toFixed(1).replace(/\.0$/, "")}k`;
    },
    [i18n.language],
  );
}

/** 图片角上的小徽标 —— 刻意**不用**玻璃。
 *
 * 两条硬约束（见 `styles/globals.css` 与 `ui/badge.tsx` 的注释）：
 * 1. `backdrop-filter` 元素互为祖先不得超过一层。卡片是 `.lg-material`
 *    （自带 ::before 模糊），徽标再叠 `.lg-media-chip` 就是第二层。
 * 2. 小面积模糊无收益（HIG 克制原则），chip 一律纯色。
 *
 * 所以这里保留半透明实色底：视觉上是「压在图上的一小块」，符合设计系统。
 */
const MEDIA_BADGE_CLASS =
  "pointer-events-none absolute rounded-md bg-black/55 px-1.5 py-0.5 text-[10px] font-semibold leading-none text-white backdrop-blur-none";

/**
 * 互动按钮（点赞 / 收藏）。
 *
 * 与卡片主体分开渲染：卡片整体是 `<div>`（不再是 `<button>`），因为
 * **`<button>` 里不能嵌 `<button>`** —— 点赞/收藏本身就是按钮，
 * 套在按钮里会是非法 HTML，点击还会冒泡触发「打开详情」。
 */
function ActionButton({
  active,
  onClick,
  disabled,
  label,
  children,
}: {
  active: boolean;
  onClick: () => void;
  disabled?: boolean;
  label: string;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={(event) => {
        // 阻止冒泡：card 根是 div，但仍可能被外层可点击区域捕获
        event.stopPropagation();
        onClick();
      }}
      className={[
        "inline-flex items-center gap-0.5 rounded-md px-1 py-0.5 text-[10px]",
        "[transition:color_var(--lg-dur-fast)_var(--lg-ease-standard),background-color_var(--lg-dur-fast)_var(--lg-ease-standard)]",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50",
        "disabled:opacity-50 disabled:pointer-events-none",
        active ? "text-primary" : "text-muted hover:text-foreground",
      ].join(" ")}
    >
      {children}
    </button>
  );
}

/**
 * 一条内容（**左右结构**）：左图，右侧文字 + 互动 + 评论摘要。
 *
 * 从「上图下文」的竖卡改成横向条，是为了在同样宽度里塞更多信息：
 * 四列网格下竖卡的文字区只有 ~150px 宽，标题稍微长一点就折成三行；
 * 横向条把图固定成方形，文字区拿到剩余的全部宽度。
 *
 * 根元素是 `<div role="button">` 而不是 `<button>` —— 里面有点赞/收藏
 * 两个真按钮，`<button>` 嵌套 `<button>` 是非法 HTML。
 */
function FeedCard({
  entry,
  onOpen,
  gameLabel,
  onToggleLike,
  onToggleCollect,
  busy,
}: {
  entry: FeedEntry;
  onOpen: (entry: FeedEntry) => void;
  gameLabel: string;
  onToggleLike: (entry: FeedEntry) => void;
  onToggleCollect: (entry: FeedEntry) => void;
  busy: boolean;
}) {
  const { t } = useTranslation();
  const relative = useRelativeTime();
  const compact = useCompactCount();

  const item = entry.item;
  const thumb = feedThumbnailUrl(item);
  const isVideo = item.viewKind === 1 || item.videoList.length > 0;
  const imageCount = item.imageList.length;
  const author = entry.user?.nickname ?? "";
  const liked = entry.itemRel.like;
  const collected = entry.itemRel.collect;
  /** 评论摘要：取详情里已有的热评文本（列表页没有，所以这里只显示条数） */
  const commentCount = compact(entry.itemRts.commented);

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={() => onOpen(entry)}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onOpen(entry);
        }
      }}
      className={[
        "group relative flex w-full cursor-pointer flex-col overflow-hidden rounded-xl border border-separator/60 lg-material text-left",
        "[transition:transform_var(--lg-dur-press)_var(--lg-ease-glide),box-shadow_var(--lg-dur-base)_var(--lg-ease-standard),border-color_var(--lg-dur-base)_var(--lg-ease-standard)]",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50",
        "wide:hover:-translate-y-0.5 wide:hover:border-primary/40 wide:hover:shadow-lg",
        "active:scale-[0.995]",
      ].join(" ")}
    >
      {/* 上：封面（4:5，保证同一行等高） */}
      <div className="relative aspect-[4/5] w-full overflow-hidden bg-default-200/30">
        {thumb ? (
          <RemoteThumb
            src={thumb}
            alt={item.title || author || "media"}
            className="h-full w-full object-cover transition-transform duration-300 wide:group-hover:scale-[1.04]"
            fallbackClassName="h-full w-full"
          />
        ) : (
          <div className="flex h-full w-full items-center justify-center px-1 text-center text-[10px] leading-tight text-muted">
            {t("media_feed_page.no_cover")}
          </div>
        )}

        {isVideo ? (
          <span className={`${MEDIA_BADGE_CLASS} bottom-1 left-1`}>
            {t("media_feed_page.badge_video")}
          </span>
        ) : imageCount > 1 ? (
          <span className={`${MEDIA_BADGE_CLASS} right-1 bottom-1`}>
            {t("media_feed_page.badge_images", { count: imageCount })}
          </span>
        ) : null}
      </div>

      {/* 下：文字 + 互动 */}
      <div className="flex min-w-0 flex-1 flex-col gap-1 p-2">
        {item.title ? (
          <p className="line-clamp-2 text-[12px] font-medium leading-snug text-foreground">
            {item.title}
          </p>
        ) : (
          /* 无标题（纯图/视频帖）时用作者占首行，避免右上留白 */
          <p className="line-clamp-1 text-[12px] font-medium leading-snug text-muted">
            {author}
          </p>
        )}

        {/* 作者 + 游戏标签 */}
        <div className="flex min-w-0 items-center gap-1">
          {entry.user?.avatar ? (
            <RemoteThumb
              src={entry.user.avatar}
              alt={author}
              className="h-3.5 w-3.5 rounded-full"
              fallbackClassName="h-3.5 w-3.5 rounded-full"
            />
          ) : null}
          <span className="truncate text-[10px] text-muted">{author}</span>
          <span className="ml-auto shrink-0 truncate text-[10px] text-muted/70">
            {gameLabel}
          </span>
        </div>

        {/* 互动行：点赞（可点）/ 收藏（可点）/ 评论数 / 时间 */}
        <div className="mt-auto flex min-w-0 items-center gap-1.5 text-[10px] text-muted">
          <ActionButton
            active={liked}
            disabled={busy}
            onClick={() => onToggleLike(entry)}
            label={
              liked
                ? t("media_feed_page.unlike_action")
                : t("media_feed_page.like_action")
            }
          >
            <HeartIcon
              className={liked ? "h-2.5 w-2.5 fill-current" : "h-2.5 w-2.5"}
            />
            {compact(entry.itemRts.liked)}
          </ActionButton>

          <ActionButton
            active={collected}
            disabled={busy}
            onClick={() => onToggleCollect(entry)}
            label={
              collected
                ? t("media_feed_page.uncollect_action")
                : t("media_feed_page.collect_action")
            }
          >
            <BookmarkIcon
              className={
                collected ? "h-2.5 w-2.5 fill-current" : "h-2.5 w-2.5"
              }
            />
            {compact(entry.itemRts.collected)}
          </ActionButton>

          <span className="inline-flex shrink-0 items-center gap-0.5">
            <CommentIcon className="h-2.5 w-2.5" />
            {commentCount}
          </span>

          <span className="ml-auto shrink-0 truncate text-[10px] text-muted/70">
            {relative(item.createdAtTs)}
          </span>
        </div>
      </div>
    </div>
  );
}

/** 详情弹窗：正文 + 互动（点赞/收藏/评论） */
function FeedDetailModal({
  entry,
  userId,
  onClose,
  onEntryChanged,
}: {
  entry: FeedEntry | null;
  userId: string;
  onClose: () => void;
  /** 互动状态变化后通知外层同步列表里的那一项 */
  onEntryChanged: (itemId: string, patch: EntryPatch) => void;
}) {
  const { t } = useTranslation();
  const relative = useRelativeTime();
  const compact = useCompactCount();

  const [detail, setDetail] = useState<FeedItemDetail | null>(null);
  const [comments, setComments] = useState<FeedCommentEntry[]>([]);
  const [commentPage, setCommentPage] = useState<FeedCommentPage | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState(false);
  /** 点赞/收藏请求进行中（防连点） */
  const [actionBusy, setActionBusy] = useState(false);
  /** 评论输入与提交状态 */
  const [commentText, setCommentText] = useState("");
  const [commentBusy, setCommentBusy] = useState(false);
  const [commentError, setCommentError] = useState(false);
  /** 大图查看器当前索引；null 表示关闭 */
  const [viewerIndex, setViewerIndex] = useState<number | null>(null);
  /**
   * 打开查看器时被点击那张图的屏幕矩形（入场动画的起点）。
   *
   * 与 `viewerIndex` 一起设置：查看器挂载后 `originRect` 必须是**点击那一刻**
   * 的量值，晚一点量就可能因为背景图加载完成、布局变化而错位。
   */
  const [viewerOrigin, setViewerOrigin] = useState<DOMRect | null>(null);
  /**
   * 本地互动状态。
   *
   * 为什么不直接用 `entry.itemRel`：详情接口返回的是**服务端快照**，
   * 用户点赞后不会自动变；而 toggle 接口只回 `{code:0}` 不回新状态。
   * 所以这里维护一份可写的本地副本，成功后再用 `onEntryChanged` 回写列表。
   */
  const [liked, setLiked] = useState(false);
  const [collected, setCollected] = useState(false);
  /** 同一次「进入详情页」内翻页必须复用同一个 listId */
  const listIdRef = useRef<string>("");

  const itemId = entry?.item.id ?? "";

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
    listIdRef.current = newSessionId();
    setDetail(null);
    setComments([]);
    setCommentPage(null);
    setError(false);
    setLoading(true);
    setCommentText("");
    setCommentError(false);
    setViewerIndex(null);
    setViewerOrigin(null);
    // 先用列表项带过来的状态铺底，详情回来后再以服务端快照为准
    setLiked(Boolean(initial?.itemRel.like));
    setCollected(Boolean(initial?.itemRel.collect));

    void (async () => {
      const [detailResult, commentResult] = await Promise.all([
        fetchSklandFeedItem(userId, itemId),
        fetchSklandFeedComments({
          userId,
          itemId,
          listId: listIdRef.current,
        }),
      ]);
      if (cancelled) return;
      if (!detailResult) setError(true);
      setDetail(detailResult);
      if (detailResult) {
        // 详情带的是**最新**的服务端状态，覆盖列表项那份可能已过期的快照
        setLiked(Boolean(detailResult.itemRel.like));
        setCollected(Boolean(detailResult.itemRel.collect));
      }
      if (commentResult) {
        setComments(commentResult.list);
        setCommentPage(commentResult);
      }
      setLoading(false);
    })();

    return () => {
      cancelled = true;
    };
  }, [itemId, userId]);

  const loadMoreComments = useCallback(async () => {
    if (!commentPage?.hasMore || !commentPage.pageToken || loadingMore) return;
    setLoadingMore(true);
    const next = await fetchSklandFeedComments({
      userId,
      itemId,
      pageToken: commentPage.pageToken,
      listId: listIdRef.current,
    });
    if (next) {
      setComments((prev) => [...prev, ...next.list]);
      setCommentPage(next);
    } else {
      logError("Failed to load more comments", null, "MediaFeed");
    }
    setLoadingMore(false);
  }, [commentPage, itemId, loadingMore, userId]);

  /**
   * 点赞 / 取消点赞。
   *
   * 接口是 **toggle**（同一个 itemId 再调一次就是取消），所以这里先按
   * 「取反后的预期状态」乐观更新，失败再回滚 —— 比等接口回来再变灰白
   * 更跟手，且失败时状态一定回到原样，不会出现「显示已赞但服务端未赞」。
   */
  const handleToggleLike = useCallback(async () => {
    if (actionBusy || !itemId) return;
    const next = !liked;
    setActionBusy(true);
    setLiked(next);
    const ok = await likeSklandFeedItem(userId, itemId);
    if (!ok) {
      setLiked(!next);
    } else {
      onEntryChanged(itemId, { like: next });
    }
    setActionBusy(false);
  }, [actionBusy, itemId, liked, onEntryChanged, userId]);

  /** 收藏 / 取消收藏（同 [`handleToggleLike`]，也是 toggle）。 */
  const handleToggleCollect = useCallback(async () => {
    if (actionBusy || !itemId) return;
    const next = !collected;
    setActionBusy(true);
    setCollected(next);
    const ok = await collectSklandFeedItem(userId, itemId);
    if (!ok) {
      setCollected(!next);
    } else {
      onEntryChanged(itemId, { collect: next });
    }
    setActionBusy(false);
  }, [actionBusy, collected, itemId, onEntryChanged, userId]);

  /**
   * 发表评论。
   *
   * 成功后把新评论插到列表顶部，并把 `total` +1 —— 不整页重拉（重拉会丢掉
   * 用户已经翻到的位置，且多一次请求）。文本会立刻公开可见，所以按钮在
   * 提交期间禁用、失败时保留输入内容让用户重试。
   */
  const handleSubmitComment = useCallback(async () => {
    const text = commentText.trim();
    if (!text || commentBusy || !itemId) return;
    setCommentBusy(true);
    setCommentError(false);

    const created = await submitSklandFeedComment(userId, itemId, text);
    if (!created) {
      setCommentError(true);
      setCommentBusy(false);
      return;
    }

    // 后端返回的只有 comment 本体，user 用当前登录者信息补不上（没拉过），
    // 因此这里不伪造 user —— 直接把服务端返回的评论拼进去，用户信息缺失时
    // 显示为「我」，避免出现空白昵称。
    setComments((prev) => [
      {
        comment: created,
        user: prev[0]?.user ?? ({
          id: "",
          nickname: t("media_feed_page.me"),
          profile: "",
          avatarCode: 0,
          avatar: "",
          backgroundCode: 0,
          isCreator: false,
          status: 1,
          operationStatus: 30,
          identity: 1,
          kind: 1,
          latestIpLocation: "",
          moderatorStatus: 4,
          gender: 0,
          birthday: "0",
          hgId: "",
          creatorIdentifiers: [],
          scoreInfoList: [],
        } as FeedCommentEntry["user"]),
        commentRts: { liked: "0", commented: "0" },
        commentRelation: { like: false, collect: false },
        userRelation: {
          follow: false,
          fans: false,
          black: false,
          blacked: false,
          blocked: false,
          fansAtTs: 0,
        },
        relatedItemState: { first: false, pinned: false },
        relatedItemUserState: { like: false },
        subComments: [],
      },
      ...prev,
    ]);
    setCommentPage((prev) =>
      prev ? { ...prev, total: prev.total + 1 } : prev,
    );
    onEntryChanged(itemId, { commentDelta: 1 });
    setCommentText("");
    setCommentBusy(false);
  }, [commentBusy, commentText, itemId, onEntryChanged, t, userId]);

  const rts = detail?.itemRts ?? entry?.itemRts;
  const paragraphs = useMemo(
    () => documentParagraphs(detail?.item.document),
    [detail],
  );
  const hotComment = detail?.hotComment;

  /**
   * 图片 + 视频合并成一条翻页序列。
   *
   * 详情回来之前先用列表项的数据铺，避免弹出瞬间左侧空白。
   */
  const sourceItem = detail?.item ?? entry?.item;
  const mediaItems = useMemo(
    () => buildMediaItems(sourceItem?.imageList, sourceItem?.videoList),
    [sourceItem?.imageList, sourceItem?.videoList],
  );
  /**
   * 大图查看器用的图片序列。
   *
   * 必须与翻页器同源（`viewerImages`）：翻页器给的 `imageIndex` 就是它的下标。
   */
  const galleryImages = useMemo(
    () => viewerImages(sourceItem?.imageList, sourceItem?.videoList),
    [sourceItem?.imageList, sourceItem?.videoList],
  );

  return (
    <GlassModal
      isOpen={Boolean(entry)}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <GlassModal.Backdrop variant="blur" className="z-[10010]">
        <GlassModal.Container size="xl" placement="center" scroll="outside">
          <GlassModal.Dialog className="border border-separator/60 p-0">
            <GlassModal.Header className="relative px-6 pt-5 pb-3">
              <GlassModal.CloseTrigger className="absolute right-3 top-3" />
              <GlassModal.Heading>
                {entry?.item.title || t("media_feed_page.detail_title")}
              </GlassModal.Heading>
            </GlassModal.Header>
            {/*
             * 左右两栏：左 = 媒体（图集翻页 / 视频），右 = 文字与评论。
             *
             * 改成左右而不是上下堆叠：图片数量多时纵向会被撑得很长，
             * 正文和评论被挤到视口外；左右分栏后左栏宽度固定、右栏独立滚动，
             * 两者互不影响，也不会因图片切换而跳动。
             *
             * 窄屏（narrow:）退回上下堆叠 —— 400px 宽放不下两栏。
             *
             * ⚠️ Body 本身带 `overflow-y-auto`（modal.tsx），这里必须用
             * `wide:overflow-visible` 关掉：两层 overflow-auto 嵌套时，
             * 外层会先按内容高度撑开并裁剪，内层的 `flex-1` 拿不到受限高度，
             * 导致固定在底部的评论输入框被裁掉一半（踩过）。
             */}
            <GlassModal.Body className="px-6 pb-5 wide:overflow-visible">
              {entry ? (
                <div className="flex flex-col gap-4 narrow:gap-3 wide:flex-row wide:items-start wide:gap-5">
                  {/* ---------- 左：媒体 ---------- */}
                  <div className="flex min-w-0 shrink-0 flex-col gap-3 wide:w-[46%]">
                    {/* 图片与视频**合并到同一个翻页器**：共享舞台与翻页控件，
                        不再让视频单独占一块（否则视频帖的左栏会明显更高、
                        弹窗高度随内容跳动）。 */}
                    {mediaItems.length > 0 ? (
                      <MediaPager
                        items={mediaItems}
                        alt={entry.item.title}
                        onOpenImage={(imageIndex, originRect) => {
                          // 两者必须一起设置：查看器用 originRect 当入场动画起点
                          setViewerOrigin(originRect ?? null);
                          setViewerIndex(imageIndex);
                        }}
                      />
                    ) : null}

                    {/* 态度点赞细分（跟媒体同栏，不占右栏纵向空间） */}
                    {rts && rts.attitudes.length > 0 ? (
                      <div className="flex flex-wrap gap-1.5">
                        {rts.attitudes
                          .filter((attitude) => toCount(attitude.count) > 0)
                          .map((attitude) => (
                            <span
                              key={attitude.id}
                              className="lg-tag inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium"
                            >
                              {t(
                                `media_feed_page.attitude_${attitude.id}`,
                                attitude.id,
                              )}
                              <span className="font-semibold">
                                {compact(attitude.count)}
                              </span>
                            </span>
                          ))}
                      </div>
                    ) : null}
                  </div>

                  {/* ---------- 右：作者 / 正文 / 互动 / 评论 ---------- */}
                  {/*
                   * 右栏独立滚动：评论可能几十条，不能把左栏的图片顶出视口。
                   * `wide:max-h` 只在宽屏生效；窄屏走整页滚动（上下堆叠）。
                   */}
                  <div className="flex min-w-0 flex-1 flex-col gap-3 wide:max-h-[64vh] wide:overflow-hidden">
                    {/* 可滚动区：作者 / 正文 / 互动 / 热评 / 评论列表。
                        评论输入固定在它下方（不随评论滚走），否则评论一多
                        输入框就被推到看不见的地方。 */}
                    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 wide:overflow-y-auto wide:pr-1 wide:scroll-touch">
                    {/* 作者 */}
                    <div className="flex items-center gap-2">
                      <RemoteThumb
                        src={entry.user?.avatar}
                        alt={entry.user?.nickname ?? ""}
                        className="h-8 w-8 rounded-full"
                        fallbackClassName="h-8 w-8 rounded-full"
                      />
                      <div className="min-w-0">
                        <p className="truncate text-sm font-semibold text-foreground">
                          {entry.user?.nickname}
                        </p>
                        <p className="truncate text-xs text-muted">
                          {relative(entry.item.createdAtTs)}
                          {entry.item.latestIpLocation
                            ? ` · ${entry.item.latestIpLocation}`
                            : ""}
                        </p>
                      </div>
                    </div>

                    {/* 正文 */}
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
                      <div className="flex flex-col gap-1.5">
                        {paragraphs.map((line, index) => (
                          <p
                            key={index}
                            className="whitespace-pre-wrap text-sm leading-relaxed text-foreground"
                          >
                            {line}
                          </p>
                        ))}
                      </div>
                    ) : null}

                  {/* 【点赞 / 收藏 / 评论】—— 点赞与收藏是真按钮，由用户显式点击 */}
                  <div className="lg-material-row flex items-center gap-2 rounded-lg border border-separator/60 px-2 py-1.5 text-sm">
                    <button
                      type="button"
                      aria-pressed={liked}
                      disabled={actionBusy}
                      onClick={() => void handleToggleLike()}
                      className={[
                        "lg-control inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-sm",
                        "[transition:color_var(--lg-dur-fast)_var(--lg-ease-standard)]",
                        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50",
                        "disabled:opacity-50 disabled:pointer-events-none",
                        liked
                          ? "lg-solid bg-primary/15 text-primary"
                          : "lg-glass-interactive text-foreground",
                      ].join(" ")}
                    >
                      <HeartIcon
                        className={
                          liked ? "h-4 w-4 fill-current" : "h-4 w-4"
                        }
                      />
                      <span className="font-semibold">
                        {compact(rts?.liked ?? "0")}
                      </span>
                      <span className="text-xs text-muted">
                        {t("media_feed_page.label_likes")}
                      </span>
                    </button>

                    <button
                      type="button"
                      aria-pressed={collected}
                      disabled={actionBusy}
                      onClick={() => void handleToggleCollect()}
                      className={[
                        "lg-control inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-sm",
                        "[transition:color_var(--lg-dur-fast)_var(--lg-ease-standard)]",
                        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50",
                        "disabled:opacity-50 disabled:pointer-events-none",
                        collected
                          ? "lg-solid bg-primary/15 text-primary"
                          : "lg-glass-interactive text-foreground",
                      ].join(" ")}
                    >
                      <BookmarkIcon
                        className={
                          collected ? "h-4 w-4 fill-current" : "h-4 w-4"
                        }
                      />
                      <span className="font-semibold">
                        {compact(rts?.collected ?? "0")}
                      </span>
                      <span className="text-xs text-muted">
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

                  {/* 态度点赞细分已移到左栏（跟媒体一起），此处不再重复 */}

                  {/* 热门评论 */}
                  {hotComment ? (
                    <div className="rounded-lg border border-primary/25 bg-primary/5 px-3 py-2">
                      <p className="mb-1 text-[11px] font-semibold text-primary">
                        {t("media_feed_page.hot_comment")}
                      </p>
                      <p className="text-sm text-foreground">
                        <span className="font-medium">
                          {hotComment.user.nickname}
                        </span>
                        <span className="ml-2 inline-flex items-center gap-1 text-xs text-muted">
                          <HeartIcon className="h-3 w-3" />
                          {compact(hotComment.commentRts.liked)}
                        </span>
                      </p>
                      <p className="mt-0.5 whitespace-pre-wrap text-sm text-foreground/90">
                        {commentBodyText(hotComment.comment)}
                      </p>
                    </div>
                  ) : null}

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
                      {commentPage?.hasMore ? (
                        <GlassButton
                          size="sm"
                          variant="ghost"
                          onClick={() => void loadMoreComments()}
                          disabled={loadingMore}
                        >
                          {loadingMore
                            ? t("media_feed_page.loading")
                            : t("media_feed_page.load_more")}
                        </GlassButton>
                      ) : null}
                    </div>

                    {comments.length === 0 ? (
                      <p className="text-xs text-muted">
                        {loading
                          ? t("media_feed_page.loading_comments")
                          : t("media_feed_page.no_comments")}
                      </p>
                    ) : (
                      comments.map((comment) => (
                        <div
                          key={comment.comment.id}
                          className="lg-material-row flex gap-2 rounded-lg border border-separator/40 px-3 py-2"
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
                              <span className="ml-auto shrink-0 text-[10px] text-muted/70">
                                {relative(comment.comment.createdAtTs)}
                              </span>
                            </div>
                            <p className="mt-0.5 whitespace-pre-wrap text-sm text-foreground/90">
                              {commentBodyText(comment.comment)}
                            </p>
                            <div className="mt-1 flex items-center gap-3 text-[11px] text-muted">
                              <span className="inline-flex items-center gap-1">
                                <HeartIcon className="h-3 w-3" />
                                {compact(comment.commentRts.liked)}
                              </span>
                            </div>
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                    {/* /评论列表 */}
                  </div>
                  {/* /可滚动区 */}

                  {/* 评论输入：固定在右栏底部，公开发言，提交期间禁用 */}
                  <div className="flex shrink-0 flex-col gap-1.5">
                    <textarea
                      value={commentText}
                      onChange={(event) => {
                        setCommentText(event.target.value);
                        if (commentError) setCommentError(false);
                      }}
                      placeholder={t("media_feed_page.comment_placeholder")}
                      rows={2}
                      maxLength={500}
                      disabled={commentBusy}
                      className={[
                        "lg-field w-full resize-none rounded-lg px-2.5 py-2 text-sm text-foreground",
                        "placeholder:text-muted/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50",
                        "disabled:opacity-60",
                      ].join(" ")}
                    />
                    <div className="flex items-center gap-2">
                      {commentError ? (
                        <span className="text-[11px] text-danger">
                          {t("media_feed_page.comment_failed")}
                        </span>
                      ) : (
                        <span className="text-[11px] text-muted/70">
                          {t("media_feed_page.comment_public_notice")}
                        </span>
                      )}
                      <span className="ml-auto text-[11px] text-muted/70">
                        {commentText.length}/500
                      </span>
                      <GlassButton
                        size="sm"
                        variant="primary"
                        isDisabled={commentBusy || !commentText.trim()}
                        onPress={() => void handleSubmitComment()}
                      >
                        {commentBusy
                          ? t("media_feed_page.comment_submitting")
                          : t("media_feed_page.comment_submit")}
                      </GlassButton>
                    </div>
                  </div>
                  </div>
                  {/* /右栏 */}
                </div>
              ) : null}
            </GlassModal.Body>
          </GlassModal.Dialog>
        </GlassModal.Container>
      </GlassModal.Backdrop>
      {/* 大图查看器：portal 到 body，层级高于详情弹窗。
          放在 GlassModal 外面是为了避免被 Backdrop 的点击关闭逻辑吞掉事件。

          ⚠️ 传进去的必须是**和翻页器同一份** `imageList`：翻页器会给每个
          图片项带上它在原始数组里的下标（`imageIndex`），查看器按下标取图。
          两处用不同来源（列表项 / 详情项）时，视频封面被剔除后的下标就会错位
          —— 表现是「点第二张，放大的是第一张」。

          查看器里用**原图**（不取 CDN 的 fullScreen 档位）：它是用来放大看
          细节的，缩到 1404 宽再放到 8x 会糊。 */}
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
    </GlassModal>
  );
}

export default function MediaFeedPage() {
  const { t } = useTranslation();

  const [accounts, setAccounts] = useState<SklandAccount[]>([]);
  const [userId, setUserId] = useState<string>("");
  const [gameId, setGameId] = useState<number>(GAME_ALL);

  const [entries, setEntries] = useState<FeedEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [failed, setFailed] = useState(false);
  const [hasMore, setHasMore] = useState(false);

  const [activeEntry, setActiveEntry] = useState<FeedEntry | null>(null);
  /** 正在提交互动的那一项（禁用其按钮，防连点） */
  const [busyItemId, setBusyItemId] = useState<string | null>(null);

  /** 翻页游标 + 会话 ID：同一会话内翻页必须复用 listId */
  const pageTokenRef = useRef<string>("");
  const listIdRef = useRef<string>(newSessionId());
  const sentinelRef = useRef<HTMLDivElement | null>(null);

  /**
   * 更新列表里某一项的互动状态。
   *
   * 详情弹窗里的点赞/收藏/评论成功后调它回写，避免「弹窗里显示已赞、
   * 关掉后列表还是未赞」。
   */
  const handleEntryChanged = useCallback((itemId: string, patch: EntryPatch) => {
    setEntries((prev) =>
      prev.map((entry) => {
        if (entry.item.id !== itemId) return entry;
        const next: FeedEntry = {
          ...entry,
          itemRel: {
            like: patch.like ?? entry.itemRel.like,
            collect: patch.collect ?? entry.itemRel.collect,
          },
        };
        // 计数只在真正变化时调整（toggle 方向已由调用方确认）
        if (patch.like !== undefined) {
          next.itemRts = {
            ...entry.itemRts,
            liked: String(
              Math.max(0, toCount(entry.itemRts.liked) + (patch.like ? 1 : -1)),
            ),
          };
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
      }),
    );
    // 详情弹窗开着时同步它自己那份 entry，否则关掉再开还是旧状态
    setActiveEntry((prev) =>
      prev && prev.item.id === itemId
        ? {
            ...prev,
            itemRel: {
              like: patch.like ?? prev.itemRel.like,
              collect: patch.collect ?? prev.itemRel.collect,
            },
          }
        : prev,
    );
  }, []);

  /**
   * 列表内直接点赞 / 取消点赞（不进详情）。
   *
   * 乐观更新：先翻转本地状态，失败再回滚。toggle 接口不回新状态，
   * 所以「显示的状态」完全靠这里维护 —— 失败必须严格还原。
   */
  const handleToggleLike = useCallback(
    async (entry: FeedEntry) => {
      const itemId = entry.item.id;
      if (busyItemId) return;
      const next = !entry.itemRel.like;
      setBusyItemId(itemId);
      handleEntryChanged(itemId, { like: next });
      const ok = await likeSklandFeedItem(userId, itemId);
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
      const ok = await collectSklandFeedItem(userId, itemId);
      if (!ok) {
        handleEntryChanged(itemId, { collect: !next });
      }
      setBusyItemId(null);
    },
    [busyItemId, handleEntryChanged, userId],
  );

  // 选账户：默认第一个森空岛账户
  useEffect(() => {
    void (async () => {
      const list = await getSklandAccounts();
      setAccounts(list);
      setUserId((current) => current || list[0]?.userId || "");
    })();
  }, []);

  /** 首屏 / 刷新：新会话（换 listId），清空旧数据 */
  const loadFirstPage = useCallback(
    async (targetGameId: number, targetUserId: string) => {
      if (!targetUserId) return;
      setLoading(true);
      setFailed(false);
      listIdRef.current = newSessionId();
      pageTokenRef.current = "";

      const page = await fetchSklandFeed({
        userId: targetUserId,
        gameId: targetGameId,
        sort: "recommend" satisfies FeedSort,
        listId: listIdRef.current,
      });

      if (page) {
        setEntries(page.list);
        setHasMore(page.hasMore);
        pageTokenRef.current = page.pageToken;
      } else {
        setEntries([]);
        setHasMore(false);
        setFailed(true);
      }
      setLoading(false);
    },
    [],
  );

  /** 继续加载：沿用同一会话的 listId 与 pageToken */
  const loadMore = useCallback(async () => {
    if (!userId || loadingMore || loading || !hasMore) return;
    setLoadingMore(true);
    const page = await fetchSklandFeed({
      userId,
      gameId,
      listId: listIdRef.current,
      pageToken: pageTokenRef.current,
    });
    if (page) {
      // 去重：服务端偶尔会重复塞同一条运营内容
      setEntries((prev) => {
        const seen = new Set(prev.map((entry) => entry.item.id));
        return [...prev, ...page.list.filter((e) => !seen.has(e.item.id))];
      });
      setHasMore(page.hasMore);
      pageTokenRef.current = page.pageToken;
    } else {
      setHasMore(false);
    }
    setLoadingMore(false);
  }, [gameId, hasMore, loading, loadingMore, userId]);

  // 账户 / 游戏变化 → 重新拉首屏
  useEffect(() => {
    if (!userId) return;
    void loadFirstPage(gameId, userId);
  }, [gameId, loadFirstPage, userId]);

  // 触底自动加载
  useEffect(() => {
    const sentinel = sentinelRef.current;
    if (!sentinel) return;
    const observer = new IntersectionObserver(
      (records) => {
        if (records.some((record) => record.isIntersecting)) {
          void loadMore();
        }
      },
      { rootMargin: "600px" },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [loadMore]);

  const gameLabel = useCallback(
    (id: number) => {
      const key = FEED_GAME_LABEL_KEY[id];
      return key ? t(key) : String(id);
    },
    [t],
  );

  const gameOptions = useMemo(() => [GAME_ALL, 1, 2, 3, 4, 100, 101], []);

  const accountOptions = useMemo(
    () =>
      accounts.map((account) => ({
        value: account.userId,
        label: account.nickname || account.userId,
      })),
    [accounts],
  );

  const title = t("media_feed_page.title", "森空岛");
  const subtitle = t("media_feed_page.subtitle", "首页媒体推送（推荐流）");

  if (accounts.length === 0) {
    return (
      <div className="flex flex-col">
        <PageHeader title={title} description={subtitle} className="mb-4" />
        <EmptyState
          title={t("media_feed_page.no_account_title")}
          description={t("media_feed_page.no_account_desc")}
        />
      </div>
    );
  }

  return (
    <div className="flex flex-col">
      {/*
       * 标题 / 副标题 / 筛选条与内容**一起滚动** —— 刻意不做固定头部。
       *
       * 早期写法是「外层 `flex h-full flex-col` + 头部固定 + 内层
       * `flex-1 overflow-y-auto`」：标题永远压在顶上、内容区只剩半屏，而且
       * 标题下方的游戏筛选条也跟着被钉住。图片流本来就该让位给内容。
       *
       * ⚠️ 这里**不要再套一层 `overflow-y-auto`**：外层布局的 `<main>`
       * （`layouts/dashboard.tsx`）本身就是滚动容器。两层嵌套时外层先按内容
       * 高度撑开并裁剪，内层的 `flex-1` 拿不到受限高度，底部内容会被切掉，
       * 还会出现两条滚动条。
       */}
      <PageHeader
        title={title}
        description={subtitle}
        className="mb-3"
        actions={
          <div className="flex items-center gap-2">
            {accounts.length > 1 ? (
              <GlassSelect
                size="sm"
                value={userId}
                options={accountOptions}
                onChange={setUserId}
              />
            ) : null}
            <GlassButton
              size="sm"
              variant="secondary"
              isDisabled={loading}
              onPress={() => void loadFirstPage(gameId, userId)}
            >
              <RefreshIcon className={loading ? "lg-spin h-4 w-4" : "h-4 w-4"} />
              {t("media_feed_page.refresh")}
            </GlassButton>
          </div>
        }
      />

      {/* 游戏筛选：玻璃分段胶囊（`lg-control` + 玻璃层提亮走 ::before） */}
      <div className="mb-3 flex flex-wrap items-center gap-1.5">
        {gameOptions.map((id) => {
          const active = gameId === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => setGameId(id)}
              aria-pressed={active}
              className={[
                "relative z-0 inline-flex shrink-0 items-center rounded-full border px-2.5 py-1 text-[11px] font-medium",
                "[transition:color_var(--lg-dur-fast)_var(--lg-ease-standard),border-color_var(--lg-dur-fast)_var(--lg-ease-standard)]",
                "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50",
                active
                  ? // 选中：实底主色，玻璃层只留边缘高光（lg-solid 语义），
                    // 否则 ::before 的 tint 会把主色压成灰紫
                    "lg-control lg-solid border-primary/60 bg-primary text-primary-foreground shadow-[inset_0_1px_1px_var(--lg-edge-glint)]"
                  : "lg-control lg-glass-interactive border-separator/70 text-muted hover:text-foreground",
              ].join(" ")}
            >
              {gameLabel(id)}
            </button>
          );
        })}
      </div>

      {loading && entries.length === 0 ? (
        <LoadingBlock label={t("media_feed_page.loading")} />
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
          title={t("media_feed_page.empty_title")}
          description={t("media_feed_page.empty_desc")}
        />
      ) : (
        <>
          {/*
           * 四列网格（`sm:` / `lg:` 只用于页面内容密度，见 globals.css 的说明：
           * 骨架层才用 narrow:/wide:）。窄屏两列、中屏三列、桌面四列。
           *
           * 断点定在 `lg`（1024px）而不是 `xl`（1280px）：桌面窗口 1280 时
           * 内容区只剩 ~1000px，用 `xl` 会在常见尺寸下退回三列。用 `lg`
           * 才能稳定「一行四个」。
           *
           * 用 grid 而不是 CSS columns：翻页追加时不会整列重排、位置稳定，
           * 卡片靠固定 `aspect-[4/5]` 保证同行等高。
           */}
          <div className="grid grid-cols-2 gap-2.5 pb-4 sm:grid-cols-3 lg:grid-cols-4">
            {entries.map((entry) => (
              <FeedCard
                key={entry.item.id}
                entry={entry}
                onOpen={setActiveEntry}
                gameLabel={gameLabel(entry.item.gameId)}
                onToggleLike={handleToggleLike}
                onToggleCollect={handleToggleCollect}
                busy={busyItemId === entry.item.id}
              />
            ))}
          </div>

          <div ref={sentinelRef} className="h-8" />
          {loadingMore ? (
            <p className="py-3 text-center text-xs text-muted">
              {t("media_feed_page.loading_more")}
            </p>
          ) : !hasMore ? (
            <p className="pb-3 text-center text-xs text-muted/70">
              {t("media_feed_page.no_more")}
            </p>
          ) : null}
        </>
      )}

      <FeedDetailModal
        entry={activeEntry}
        userId={userId}
        onClose={() => setActiveEntry(null)}
        onEntryChanged={handleEntryChanged}
      />
    </div>
  );
}
