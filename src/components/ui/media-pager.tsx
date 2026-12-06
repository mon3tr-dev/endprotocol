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

/** 舞台的最大高度：超过这个高度的竖图会等比缩到框内，不留黑边。 */
const STAGE_MAX_HEIGHT = "min(56vh, 620px)";
/** 单张图片在舞台里的最大高度（比舞台略小，留出控件位置）。 */
const IMAGE_MAX_HEIGHT = "min(52vh, 580px)";

/** 判定「点击」而非「滑动」的位移阈值（px） */
const SWIPE_SLOP = 8;
/** 触发翻页的最小横向位移（占容器宽度比例） */
const SWIPE_RATIO = 0.16;

/**
 * 单张图片（走缓存）。
 *
 * # 不同尺寸的适配策略
 *
 * 森空岛的图集尺寸跨度极大：从 459×689 的横版缩略到 4000×6000 的原图都有。
 * 统一 `object-cover` 会裁掉内容，统一 `w-full` 又会把小图放大成马赛克或把
 * 竖图拉出容器。这里分三层处理：
 *
 * 1. **加载中**：用服务端给的 `width`/`height` 先算出 `aspect-ratio` 占位，
 *    切换图片时舞台高度不会「先塌再跳」。
 * 2. **小图**（自然尺寸 < 容器）：按原尺寸显示并居中，不硬拉伸；
 *    舞台底垫一层淡淡的棋盘感底色，小图不会孤零零浮在空白里。
 * 3. **大图 / 竖图**：`max-h` + `max-w-full` + `object-contain`，
 *    完整缩放到框内，绝不裁内容（缩略图已经给过裁切版了）。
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
  const { width, height } = imageSize(item.image);

  /** 服务端给了尺寸就用它预留比例，避免加载完成时高度突变 */
  const aspectRatio =
    width > 0 && height > 0 ? `${width} / ${height}` : undefined;

  const frameStyle = {
    aspectRatio: cached.resolved ? undefined : aspectRatio,
    maxHeight: IMAGE_MAX_HEIGHT,
    transform: `translateX(${dragging ? dragDx * 0.22 : 0}px)`,
    transition: dragging ? "none" : "transform 160ms var(--lg-ease-standard)",
  } as React.CSSProperties;

  if (cached.loading) {
    return (
      <div
        className="flex w-full items-center justify-center bg-default-200/30"
        style={{ ...frameStyle, minHeight: aspectRatio ? undefined : 200 }}
        aria-busy="true"
      >
        <div className="h-5 w-5 animate-spin rounded-full border-2 border-foreground/20 border-t-foreground/70" />
      </div>
    );
  }

  if (cached.failed || !cached.resolved) {
    return (
      <div
        className="flex w-full items-center justify-center bg-default-200/30 px-3 py-10"
        style={frameStyle}
      >
        <span className="text-center text-xs text-muted">
          {t("media_feed_page.image_failed", "图片加载失败")}
        </span>
      </div>
    );
  }

  return (
    <div
      className="flex w-full items-center justify-center overflow-hidden"
      style={frameStyle}
    >
      <img
        src={cached.resolved}
        alt={item.image.description || alt}
        draggable={false}
        className="max-w-full object-contain"
        style={{
          maxHeight: IMAGE_MAX_HEIGHT,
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
}

/**
 * 媒体翻页器：图片与视频**共用同一个舞台**，一次只显示一项。
 *
 * # 为什么视频也放进来
 *
 * 之前视频单独占左栏下方一块，导致：视频帖左栏很高、图片帖很矮，弹窗高度
 * 随内容跳动；而且两项媒体同时存在时左栏被撑得更长。合并成一条序列后，
 * 舞台尺寸由容器固定，切图/切视频都不改变布局。
 *
 * # 视频帖不显示封面图
 *
 * `buildMediaItems` 会把「视频自己的封面」从图集里剔除，所以视频帖直接落在
 * 视频项上 —— 点开就是播放器，不需要先翻过一张静态图。
 */
export function MediaPager({ items, onOpenImage, alt }: MediaPagerProps) {
  const { t } = useTranslation();
  const [index, setIndex] = useState(0);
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

  // 内容变化（换了另一条帖子）时回到第一项
  useEffect(() => {
    setIndex(0);
  }, [items]);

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
         * 取舞台里的 `<img>` 而不是外层容器：容器是被 `max-h` 框住的舞台块，
         * 小图在里面只占中间一小块，用容器矩形会让动画从一个远比图片大的
         * 范围缩过来。图片本体没有 ref（它是 `PagerImage` 内部渲染的），
         * 所以从当前指针事件落点向上找最近的那个 `img` 最稳妥。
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
    <div className="flex flex-col gap-2">
      <div
        ref={rootRef}
        className="relative overflow-hidden rounded-lg border border-separator/60 bg-default-200/20"
        style={{ touchAction: "pan-y", maxHeight: STAGE_MAX_HEIGHT }}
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
        {/*
         * 舞台：高度由内容自身比例决定（不同尺寸的图各按自己的比例铺开），
         * 整块受 `maxHeight` 收口，切换时不会把弹窗顶得忽高忽低。
         */}
        <div className="relative flex w-full items-center justify-center">
          {current?.kind === "image" ? (
            <PagerImage
              item={current}
              alt={alt || ""}
              dragging={dragging}
              dragDx={dragDx}
            />
          ) : current?.kind === "video" ? (
            <div
              className="w-full overflow-hidden bg-black"
              style={{ aspectRatio: videoAspect, maxHeight: IMAGE_MAX_HEIGHT }}
            >
              <HlsVideo
                src={preferredVideoInfo(current.video)?.url}
                poster={current.video.cover?.url}
                /*
                 * 播放器自带舞台与控制条，这里只把它铺满外层（外层按视频自身
                 * 比例用 `aspectRatio` + `maxHeight` 预留了高度）。
                 * 不再往这里传 `object-contain` —— 它作用在播放器的外壳 `div`
                 * 上没有任何效果，真正控制画面适配的是播放器内部那个 `<video>`。
                 */
                className="h-full w-full"
                loop
              />
            </div>
          ) : null}

          {/* 计数徽标（纯文本 + morphicons 图标，不用字符画） */}
          {total > 1 ? (
            <span className="pointer-events-none absolute right-2 top-2 inline-flex items-center gap-1 rounded-md bg-black/55 px-1.5 py-0.5 text-[10px] font-semibold leading-none text-white">
              {current?.kind === "video" ? <PlayIcon size={10} /> : null}
              {index + 1} / {total}
            </span>
          ) : null}

          {/* 左右翻页（多媒体时），图标一律 morphicons */}
          {total > 1 ? (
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
      </div>

      {/* 底部：圆点 + 视频信息 */}
      <div className="flex items-center gap-2">
        {total > 1 ? (
          <div className="flex flex-1 items-center gap-1">
            {items.map((item, i) => (
              <button
                key={item.key}
                type="button"
                aria-label={t("media_feed_page.goto_item", "第 {{index}} 项", {
                  index: i + 1,
                })}
                onClick={() => setIndex(i)}
                className={
                  i === index
                    ? "h-1.5 w-4 rounded-full bg-primary transition-all duration-300"
                    : "h-1.5 w-1.5 rounded-full bg-foreground/25 transition-all duration-300"
                }
              />
            ))}
          </div>
        ) : (
          <span className="flex-1" />
        )}

        {/* 视频档位/时长：跟媒体同行，不再单独占一块 */}
        {current?.kind === "video" ? (
          <span className="flex shrink-0 items-center gap-2 text-[11px] text-muted">
            <span className="inline-flex items-center gap-1 font-semibold text-foreground">
              <PlayIcon size={11} />
              {t("media_feed_page.badge_video")}
            </span>
            <span>{preferredVideoInfo(current.video)?.resolution ?? ""}</span>
            <span>
              {(() => {
                const raw = preferredVideoInfo(current.video)?.duration ?? "0";
                const secs = Math.round((Number.parseInt(raw, 10) || 0) / 1000);
                return `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}`;
              })()}
            </span>
          </span>
        ) : null}
      </div>
    </div>
  );
}
