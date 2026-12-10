import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { HlsVideo } from "@/components/ui/hls-video";
import { useCachedImage } from "@/hooks/useCachedImage";
import {
  imageSize,
  preferredImageUrl,
  preferredVideoInfo,
  videoSize,
  type MediaItem,
} from "@/utils/feedMedia";
import { useTranslation } from "react-i18next";
import { ChevronLeftIcon, ChevronRightIcon, PlayIcon } from "@/components/ui/app-icon";

/** 判定「点击」而非「滑动」的位移阈值（px） */
const SWIPE_SLOP = 8;
/** 触发翻页的最小横向位移（占容器宽度比例） */
const SWIPE_RATIO = 0.16;

/**
 * 单张图片（走缓存）。
 *
 * # 适配策略
 *
 * 舞台尺寸由**容器**给定（详情弹窗里是固定的），图片只负责「完整显示在框内」
 * —— `max-h-full max-w-full object-contain`。这样：
 *
 * - 竖图（4000×6000）等比缩进框内，不裁内容；
 * - 小图（459×689）按自然尺寸居中，不放大成马赛克；
 * - **不同比例的图片不会改变舞台尺寸** —— 这正是「每条内容打开后弹窗一样大」
 *   的前提。旧实现让图片按自身比例撑高舞台、再用 `max-h` 封顶，结果是
 *   竖图帖和横图帖的弹窗高度差出一大截。
 *
 * 与 `ImageViewer` 用同一个 `useCachedImage` 的原因：直接把 CDN 原始 URL
 * 塞给 `<img>` 在部分 WebView 环境加载不出来（查看器曾因此「放大后一片黑」），
 * 而全站图片本来就该经 `download_image` 落盘缓存。两处必须一致。
 */
function PagerImage({
  item,
  alt,
  dragging,
  dragDx,
}: {
  item: Extract<MediaItem, { kind: "image" }>;
  alt: string;
  dragging: boolean;
  dragDx: number;
}) {
  const { t } = useTranslation();
  // 展示用档位：原图 4000×6000 在弹窗里既慢又没必要，优先 CDN 的 fullScreen
  const url = preferredImageUrl(item.image);
  const cached = useCachedImage(url);

  const frameStyle = {
    transform: `translateX(${dragging ? dragDx * 0.22 : 0}px)`,
    transition: dragging ? "none" : "transform 160ms var(--lg-ease-standard)",
  } as React.CSSProperties;

  if (cached.loading) {
    return (
      <div
        className="flex h-full w-full flex-col items-center justify-center gap-2"
        style={frameStyle}
        aria-busy="true"
      >
        <div className="h-6 w-6 animate-spin rounded-full border-2 border-white/25 border-t-white/80" />
        {/* 详情里的画面是整块黑的，只转圈会让人以为播放器挂了 —— 配一行字 */}
        <span className="text-[11px] font-medium text-white/70">
          {t("media_feed_page.loading")}
        </span>
      </div>
    );
  }

  if (cached.failed || !cached.resolved) {
    return (
      <div
        className="flex h-full w-full items-center justify-center px-3"
        style={frameStyle}
      >
        <span className="text-center text-xs text-muted">
          {t("media_feed_page.image_failed", "图片加载失败")}
        </span>
      </div>
    );
  }

  return (
    <div className="flex h-full w-full items-center justify-center" style={frameStyle}>
      <img
        src={cached.resolved}
        alt={item.image.description || alt}
        draggable={false}
        decoding="async"
        className="max-h-full max-w-full object-contain"
        style={{
          // 小图不放大、大图等比缩入：宽度自适应，高度封顶
          width: "auto",
          height: "auto",
        }}
      />
    </div>
  );
}

interface MediaPagerProps {
  /** 图片与视频合并后的序列（见 utils/feedMedia.ts） */
  items: MediaItem[];
  /**
   * 打开大图查看器（仅图片项）。
   *
   * `imageIndex` 是它在**查看器序列**（`viewerImages`）里的下标；
   * `originRect` 是当前舞台上那张图的屏幕矩形，供查看器做「从缩略图展开」
   * 的入场动画（见 `ImageViewer` 的 `originRect` 注释）。
   */
  onOpenImage: (imageIndex: number, originRect?: DOMRect | null) => void;
  alt?: string;
  /** 初始下标。视频帖传视频项的下标，打开即落在播放器上。 */
  initialIndex?: number;
  /** 视频是否自动播放（详情弹窗打开即播；列表里绝不开，多个视频会一起吵） */
  autoPlayVideo?: boolean;
  /**
   * 只显示视频、**不显示任何翻页控件**（页码徽标、左右箭头、底部圆点）。
   *
   * 详情弹窗的视频帖用：视频本身就是内容，角落挂个 `1 / 1` 只会分散注意力；
   * 而且详情里已经用 `buildDetailMediaItems` 把配图摘掉了，翻页也没有意义。
   */
  hideChrome?: boolean;
  /**
   * 视频画面被点击时的回调（用于「评论区开着时点视频 = 关闭评论区」）。
   *
   * 返回 `true` 表示这次点击已被接管，播放器此时不应切换播放/暂停。
   * 不传则点击画面照旧暂停/播放（`HlsVideo` 自己的行为）。
   */
  onVideoTap?: () => boolean;
  /**
   * 视频**播放到结尾**时触发（不循环时）。
   *
   * 详情弹窗的视频连播用它自动切到队列里的下一条。注意与 `loop` 互斥：
   * 连播开着时传 `loop={false}`，否则 `ended` 事件根本不会发生。
   */
  onVideoEnded?: () => void;
}

/**
 * 媒体翻页器：图片与视频**共用同一个舞台**，一次只显示一项。
 *
 * # 舞台由父容器决定（必须给高度）
 *
 * 本组件自己**不定高**：它 `h-full w-full` 铺满父元素，比例适配交给内部的
 * `object-contain`。详情弹窗给的是一块固定尺寸的舞台，所以图片/视频/图文/
 * 纯文字各种内容打开后弹窗大小完全一致 —— 旧实现让媒体按自身比例撑高，
 * 弹窗高度随内容跳。
 *
 * # 为什么视频也放进来
 *
 * 之前视频单独占左栏下方一块，导致：视频帖左栏很高、图片帖很矮，弹窗高度
 * 随内容跳动；而且两项媒体同时存在时左栏被撑得更长。合并成一条序列后，
 * 图与视频共享同一个舞台和同一套翻页控件。
 *
 * # 视频帖不显示封面图
 *
 * `buildMediaItems` 会把「视频自己的封面」从图集里剔除，所以视频帖直接落在
 * 视频项上 —— 点开就是播放器，不需要先翻过一张静态图。
 */
export function MediaPager({
  items,
  onOpenImage,
  alt,
  initialIndex = 0,
  autoPlayVideo = false,
  hideChrome = false,
  onVideoTap,
  onVideoEnded,
}: MediaPagerProps) {
  const { t } = useTranslation();
  const [index, setIndex] = useState(initialIndex);
  const total = items.length;

  const rootRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef({
    active: false,
    startX: 0,
    startY: 0,
    dx: 0,
    moved: false,
  });
  const [dragDx, setDragDx] = useState(0);
  const [dragging, setDragging] = useState(false);

  // 内容变化（换了另一条帖子、详情返回后序列重建）时回到初始项
  useEffect(() => {
    setIndex(initialIndex);
  }, [items, initialIndex]);

  const go = useCallback(
    (next: number) => {
      if (total === 0) return;
      setIndex(((next % total) + total) % total);
    },
    [total],
  );

  const endDrag = useCallback(() => {
    const drag = dragRef.current;
    if (!drag.active) return;
    drag.active = false;
    setDragging(false);

    const width = rootRef.current?.clientWidth ?? 0;
    const threshold = Math.max(24, width * SWIPE_RATIO);

    if (drag.moved) {
      if (drag.dx <= -threshold) go(index + 1);
      else if (drag.dx >= threshold) go(index - 1);
    } else {
      // 未滑动 = 点击。只有图片项进查看器；视频项交给播放器自己的控件
      const current = items[index];
      if (current?.kind === "image") {
        /*
         * 量「屏幕上真正显示的那张图」的矩形，作为查看器入场动画的起点。
         *
         * 取舞台里的 `<img>` 而不是外层容器：容器是整块黑底舞台，小图在
         * 里面只占中间一小块，用容器矩形会让动画从一个远比图片大的范围
         * 缩过来。图片本体没有 ref（它是 `PagerImage` 内部渲染的），
         * 所以从根节点向下找 `<img>` 最稳妥。
         */
        const originRect =
          rootRef.current
            ?.querySelector<HTMLImageElement>("img")
            ?.getBoundingClientRect() ?? null;
        onOpenImage(current.imageIndex, originRect);
      }
    }

    dragRef.current.dx = 0;
    setDragDx(0);
  }, [go, index, items, onOpenImage]);

  const current = items[index];

  /** 视频舞台的比例：用首选档位宽高，没有就用封面，再没有就 16:9 */
  const videoAspect = useMemo(() => {
    if (current?.kind !== "video") return undefined;
    const direct = videoSize(current.video);
    if (direct.width > 0 && direct.height > 0) {
      return `${direct.width} / ${direct.height}`;
    }
    const cover = current.video.cover;
    if (cover) {
      const size = imageSize(cover);
      if (size.width > 0 && size.height > 0) {
        return `${size.width} / ${size.height}`;
      }
    }
    return "16 / 9";
  }, [current]);

  if (total === 0) return null;

  return (
    <div
      ref={rootRef}
      className="relative h-full w-full overflow-hidden bg-black/85"
      style={{ touchAction: "pan-y" }}
      onPointerDown={(event) => {
        if (event.button !== 0 && event.pointerType === "mouse") return;
        // 视频项不接管指针：否则点播放条、拖进度条都会被当成翻页手势
        if (current?.kind === "video") return;
        event.currentTarget.setPointerCapture?.(event.pointerId);
        dragRef.current = {
          active: true,
          startX: event.clientX,
          startY: event.clientY,
          dx: 0,
          moved: false,
        };
        setDragging(true);
      }}
      onPointerMove={(event) => {
        const drag = dragRef.current;
        if (!drag.active) return;
        const dx = event.clientX - drag.startX;
        const dy = event.clientY - drag.startY;

        if (!drag.moved) {
          if (Math.abs(dx) < SWIPE_SLOP && Math.abs(dy) < SWIPE_SLOP) return;
          // 纵向为主 → 让给页面滚动
          if (Math.abs(dy) > Math.abs(dx)) return;
          drag.moved = true;
        }
        drag.dx = dx;
        setDragDx(dx);
      }}
      onPointerUp={(event) => {
        try {
          event.currentTarget.releasePointerCapture?.(event.pointerId);
        } catch {
          /* 已释放 */
        }
        endDrag();
      }}
      onPointerCancel={() => endDrag()}
    >
      <div className="relative flex h-full w-full items-center justify-center">
        {current?.kind === "image" ? (
          <PagerImage
            item={current}
            alt={alt || ""}
            dragging={dragging}
            dragDx={dragDx}
          />
        ) : current?.kind === "video" ? (
          /*
           * 视频舞台铺满整块（`object-contain` 由播放器内部的 `<video>` 负责，
           * 所以横屏视频在竖长舞台上会上下留黑边，而不是被裁掉）。
           */
          <div
            className="h-full w-full overflow-hidden bg-black"
            style={{ aspectRatio: videoAspect }}
          >
            <HlsVideo
              src={preferredVideoInfo(current.video)?.url}
              poster={current.video.cover?.url}
              className="h-full w-full"
              autoPlay={autoPlayVideo}
              /* 自动播放必须静音起播，否则 WebView 会拦下带声音的 play()，
                 表现是「视频帖点开只有封面不动」（见 HlsVideo.defaultMuted） */
              defaultMuted={autoPlayVideo}
              /* 详情里「评论区开着时点画面」要关评论区而不是暂停 —— 由父级裁决 */
              onStageClick={onVideoTap}
              /* 连播：有 onVideoEnded 时不能循环，否则 ended 永远不触发 */
              onEnded={onVideoEnded}
              loop={!onVideoEnded}
            />
          </div>
        ) : null}

        {/* 计数徽标（纯文本 + morphicons 图标，不用字符画） */}
        {!hideChrome && total > 1 ? (
          <span className="pointer-events-none absolute right-2 top-2 inline-flex items-center gap-1 rounded-md bg-black/55 px-1.5 py-0.5 text-[10px] font-semibold leading-none text-white">
            {current?.kind === "video" ? <PlayIcon size={10} /> : null}
            {index + 1} / {total}
          </span>
        ) : null}

        {/* 左右翻页（多媒体时），图标一律 morphicons */}
        {!hideChrome && total > 1 ? (
          <>
            <button
              type="button"
              aria-label={t("media_feed_page.prev_item", "上一项")}
              onClick={(event) => {
                event.stopPropagation();
                go(index - 1);
              }}
              onPointerDown={(event) => event.stopPropagation()}
              className="absolute left-1.5 top-1/2 inline-flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-full bg-black/45 text-white/90 transition-colors hover:bg-black/65"
            >
              <ChevronLeftIcon size={16} />
            </button>
            <button
              type="button"
              aria-label={t("media_feed_page.next_item", "下一项")}
              onClick={(event) => {
                event.stopPropagation();
                go(index + 1);
              }}
              onPointerDown={(event) => event.stopPropagation()}
              className="absolute right-1.5 top-1/2 inline-flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-full bg-black/45 text-white/90 transition-colors hover:bg-black/65"
            >
              <ChevronRightIcon size={16} />
            </button>
          </>
        ) : null}
      </div>

      {/*
       * 圆点 / 视频档位**浮在画面底部**（像故事/短视频播放器），不占额外高度
       * —— 舞台高度是固定的，不能往下再挤一行。
       *
       * ⚠️ 视频项要把这行抬到播放器控制条之上（`bottom-14`）：进度条、
       * 时间、音量、全屏按钮都在贴底那一带，圆点压上去会挡住拖动。
       *
       * `hideChrome`（详情弹窗）：整行不渲染 —— 视频帖里既没有第二项可翻，
       * 右下角那个「▶ 视频 720P」角标在播放器已有清晰度信息时也只是重复。
       */}
      {!hideChrome ? (
        <div
          className={[
            "pointer-events-none absolute inset-x-0 z-[1] flex items-center gap-2 bg-gradient-to-t from-black/75 via-black/35 to-transparent px-2 pb-1.5 pt-8",
            current?.kind === "video" ? "bottom-14" : "bottom-0",
          ].join(" ")}
        >
          {total > 1 ? (
            <div className="pointer-events-auto flex flex-1 items-center gap-1">
              {items.map((item, i) => (
                <button
                  key={item.key}
                  type="button"
                  aria-label={t("media_feed_page.goto_item", "第 {{index}} 项", {
                    index: i + 1,
                  })}
                  onClick={(event) => {
                    event.stopPropagation();
                    setIndex(i);
                  }}
                  onPointerDown={(event) => event.stopPropagation()}
                  className={
                    i === index
                      ? "h-1.5 w-4 rounded-full bg-white transition-all duration-300"
                      : "h-1.5 w-1.5 rounded-full bg-white/40 transition-all duration-300"
                  }
                />
              ))}
            </div>
          ) : (
            <span className="flex-1" />
          )}

          {current?.kind === "video" ? (
            <span className="flex shrink-0 items-center gap-2 text-[11px] text-white/75">
              <span className="inline-flex items-center gap-1 font-semibold text-white">
                <PlayIcon size={11} />
                {t("media_feed_page.badge_video")}
              </span>
              <span>{preferredVideoInfo(current.video)?.resolution ?? ""}</span>
            </span>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
