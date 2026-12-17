import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { CommentIcon, PlayIcon } from "@/components/ui/app-icon";
import { RemoteThumb } from "@/components/ui/remote-thumb";
import { BookmarkIcon, HeartIcon } from "@/components/icons";
import { HoverVideoPreview } from "@/components/feed/hover-video-preview";
import { useCompactCount, useRelativeTime } from "@/hooks/useFeedFormat";
import { coverAspect, preferredVideoInfo } from "@/utils/feedMedia";
import { supportsHover } from "@/utils/platform";
import { feedThumbnailUrl, type FeedEntry } from "@/types/feed";

/**
 * 森空岛网格里的一张卡片（错落瀑布流单元）。
 *
 * # 为什么封面比例是算出来的
 *
 * 官方是**错落**的：竖图占一列高、横图矮一块。早期这里写死 `aspect-[4/5]`，
 * 所有卡片一样高，看起来像规整表格。现在比例来自 [`coverAspect`]
 * （夹紧到 0.6~1.25），由 `useMasonryColumns` 据此把卡片分到最矮的一列。
 *
 * # 根元素是 div 而不是 button
 *
 * 卡片里有点赞 / 收藏两个真按钮，`<button>` 里嵌 `<button>` 是非法 HTML，
 * 点击还会冒泡触发「打开详情」。所以用 `role="button"` 的 div，并自己处理
 * Enter / Space。
 */

/** 图片角上的小徽标 —— 刻意**不用**玻璃。
 *
 * 两条硬约束（见 `styles/globals.css` 与 `ui/badge.tsx` 的注释）：
 * 1. 卡片是 `.lg-material-flat`（**无模糊**的内容材质，理由见该类的注释）。
 *    徽标若改用玻璃 chip，就会成为这张卡片里**唯一**的 `backdrop-filter`
 *    层 —— 而瀑布流不虚拟化、卡片永不卸载，几百张卡一起就是几百个实时
 *    模糊层，正是这轮内存问题要消掉的那笔开销。
 * 2. 小面积模糊无收益（HIG 克制原则），chip 一律纯色。
 *
 * 所以这里保留半透明实色底：视觉上是「压在图上的一小块」，符合设计系统。
 * 多写一句 `backdrop-blur-none` 是明示意图——徽标永远不引入模糊。 */
const MEDIA_BADGE_CLASS =
  "pointer-events-none absolute inline-flex items-center gap-0.5 rounded-md bg-black/55 px-1.5 py-0.5 text-[10px] font-semibold leading-none text-white backdrop-blur-none";

/**
 * 互动按钮（点赞 / 收藏）。
 *
 * 与卡片主体分开渲染：卡片整体是 `<div>`，因为点赞/收藏本身就是按钮，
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

export interface FeedCardProps {
  entry: FeedEntry;
  /**
   * 打开详情。
   *
   * 第二个参数是**被点击的卡片根元素**（不是 React 事件）：调用方据此量出
   * 卡片封面矩形，作为共享元素打开动画的起点。写成元素而不是事件，是为了
   * 让键盘触发的打开也能走同一条路径（`KeyboardEvent` 没有有意义的 target 矩形）。
   */
  onOpen: (entry: FeedEntry, card: HTMLElement) => void;
  gameLabel: string;
  onToggleLike: (entry: FeedEntry) => void;
  onToggleCollect: (entry: FeedEntry) => void;
  busy: boolean;
  /**
   * 点作者头像 / 昵称 → 打开作者主页。
   *
   * 不传时头像与昵称是纯展示（主页作品列表里的卡片也会传，但那是指向
   * 「同一个人的主页」—— 由调用方决定要不要传，避免自引用）。
   */
  /** 点作者头像 / 昵称 → 打开作者主页（第二参数是头像元素，用于共享元素动画） */
  onOpenAuthor?: (authorId: string, avatar?: HTMLElement) => void;
}

/**
 * 一条内容卡片：上封面（比例随原图变化）+ 下标题/作者/互动。
 *
 * 收藏/点赞状态由调用方持有（列表是唯一真相），这里只负责展示与转发点击。
 */
export function FeedCard({
  entry,
  onOpen,
  gameLabel,
  onToggleLike,
  onToggleCollect,
  busy,
  onOpenAuthor,
}: FeedCardProps) {
  const { t } = useTranslation();
  const relative = useRelativeTime();
  const compact = useCompactCount();

  const item = entry.item;
  const thumb = feedThumbnailUrl(item);
  const isVideo = item.viewKind === 1 || item.videoList.length > 0;
  const imageCount = item.imageList.length;
  const author = entry.user?.nickname ?? "";
  const authorId = entry.user?.id ?? item.userId;
  const liked = entry.itemRel.like;
  const collected = entry.itemRel.collect;
  const likedCount = compact(entry.itemRts.liked);
  const collectedCount = compact(entry.itemRts.collected);
  const commentCount = compact(entry.itemRts.commented);
  /** 封面比例（夹紧后的宽高比），决定这一格在瀑布流里占多高 */
  const aspect = coverAspect(item);

  /**
   * 视频悬停预览。
   *
   * 只在**能悬停的设备**（鼠标/触控板）上启用 —— 触屏没有 hover 概念，
   * 手指按住卡片会直接触发点击打开详情，装了预览反而会白拉一路 HLS。
   * 用 state 而不是直接读 `supportsHover()`：它在渲染期读 `matchMedia`，
   * 每次重渲染都查一次没必要，且 SSR/首帧行为要稳定。
   */
  const [hoverable, setHoverable] = useState(false);
  useEffect(() => {
    setHoverable(supportsHover());
  }, []);
  const [hovered, setHovered] = useState(false);

  /**
   * 预览用的播放地址：优先 720P（体积/清晰度折中，与详情同口径）。
   *
   * ⚠️ `videoList[0]` 可能不存在（`viewKind===1` 但列表为空的服务端脏数据），
   * `preferredVideoInfo` 要求非空入参，所以先取到再判空。
   */
  const firstVideo = item.videoList[0];
  const previewSrc = isVideo && firstVideo
    ? preferredVideoInfo(firstVideo)?.url
    : undefined;
  /**
   * 是否**挂载**预览组件。
   *
   * 与 `hovered` 分开：`hovered` 一离开就变 false，但挂载/卸载组件需要一次
   * 渲染过渡（封面淡出与视频淡入要同时发生）。用「有 hover 过 + 有地址」
   * 决定挂载，交给 `HoverVideoPreview` 自己处理 `active=false` 时的防抖与销毁。
   */
  const armPreview = hoverable && isVideo && Boolean(previewSrc);

  return (
    <div
      role="button"
      tabIndex={0}
      /* `data-feed-card` 供外层在点击时定位卡片（量共享元素动画的起点） */
      data-feed-card
      onClick={(event) => onOpen(entry, event.currentTarget)}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onOpen(entry, event.currentTarget);
        }
      }}
      /*
       * 视频悬停预览：只有「能悬停的设备 + 这是视频帖」才挂这两个处理器。
       * 触屏上挂 `onMouseEnter` 会在点按时闪一下预览，纯属噪音。
       *
       * 用 `mouseenter/leave` 而不是 `mouseover/out`：后者在卡片内部的
       * 子元素之间移动也会反复触发（冒泡），会把预览不停重建。
       */
      onMouseEnter={
        hoverable && isVideo ? () => setHovered(true) : undefined
      }
      onMouseLeave={
        hoverable && isVideo ? () => setHovered(false) : undefined
      }
      className={[
        /*
         * `.lg-material-flat` 而不是 `.lg-material`：推荐流不虚拟化、卡片
         * 永不卸载，滚几页就是几百张卡同时挂着；每张一个活的
         * `backdrop-filter` 合成层会把滚动时的内存推到数百 MB。
         * flat 变体观感同族（噪点 + 边缘高光 + 阴影 + 同档染色），只是
         * 用更高实度代替「透出壁纸」。理由见 `globals.css` 该类的注释。
         */
        "group relative flex w-full cursor-pointer flex-col overflow-hidden rounded-xl border border-separator/60 lg-material-flat text-left",
        "[transition:transform_var(--lg-dur-press)_var(--lg-ease-glide),box-shadow_var(--lg-dur-base)_var(--lg-ease-standard),border-color_var(--lg-dur-base)_var(--lg-ease-standard)]",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50",
        "wide:hover:-translate-y-0.5 wide:hover:border-primary/40 wide:hover:shadow-lg",
        "active:scale-[0.995]",
      ].join(" ")}
    >
      {/* 上：封面。高度由原图比例决定（夹紧后），这就是「错落」的来源 */}
      <div
        /* `data-feed-cover` 是打开动画真正用来取起点的元素：从封面缩放才自然，
           从整张卡片（含标题与按钮）缩放会把小字一起放大 */
        data-feed-cover
        className="relative w-full overflow-hidden bg-default-200/30"
        style={{ aspectRatio: String(aspect) }}
      >
        {thumb ? (
          <RemoteThumb
            src={thumb}
            alt={item.title || author || "media"}
            className="absolute inset-0 h-full w-full object-cover transition-transform duration-300 wide:group-hover:scale-[1.04]"
            fallbackClassName="absolute inset-0 h-full w-full"
            /* 封面是大块空白：等的时候要让人看见「正在加载…」，不是一个转圈 */
            showLoadingText
          />
        ) : (
          <div className="flex h-full w-full items-center justify-center px-1 text-center text-[10px] leading-tight text-muted">
            {t("media_feed_page.no_cover")}
          </div>
        )}

        {/*
         * 视频悬停预览：静音循环、无控件。
         * 盖在封面上方、徽标下方 —— 徽标（「视频」角标）要在预览期间继续可见，
         * 否则用户会忘记这是视频、以为卡片变成了 GIF。
         */}
        {armPreview ? (
          <HoverVideoPreview
            src={previewSrc}
            poster={thumb}
            active={hovered}
          />
        ) : null}

        {isVideo ? (
          <span className={`${MEDIA_BADGE_CLASS} bottom-1 left-1`}>
            <PlayIcon size={9} />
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

        {/* 作者 + 游戏标签。
            ⚠️ 整行是「进作者主页」的按钮（不是嵌套在卡片 button 里 —— 卡片根是
            div，所以合法）。没有 `onOpenAuthor` 时退化成纯展示行，保持主页里
            「看自己的作品」不会自己套自己。 */}
        <div className="flex min-w-0 items-center gap-1">
          {onOpenAuthor ? (
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                // 第二参数是头像元素：主页打开时从这张小头像缩放到大头像
                if (authorId) onOpenAuthor(authorId, event.currentTarget);
              }}
              title={t("media_feed_page.open_author")}
              className={[
                "inline-flex min-w-0 items-center gap-1 rounded-md px-0.5 -mx-0.5",
                "[transition:color_var(--lg-dur-fast)_var(--lg-ease-standard)]",
                "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50",
                "text-muted hover:text-foreground",
              ].join(" ")}
            >
              {entry.user?.avatar ? (
                <RemoteThumb
                  src={entry.user.avatar}
                  alt={author}
                  className="h-3.5 w-3.5 rounded-full"
                  fallbackClassName="h-3.5 w-3.5 rounded-full"
                />
              ) : null}
              <span className="truncate text-[10px]">{author}</span>
            </button>
          ) : (
            <>
              {entry.user?.avatar ? (
                <RemoteThumb
                  src={entry.user.avatar}
                  alt={author}
                  className="h-3.5 w-3.5 rounded-full"
                  fallbackClassName="h-3.5 w-3.5 rounded-full"
                />
              ) : null}
              <span className="truncate text-[10px] text-muted">{author}</span>
            </>
          )}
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
