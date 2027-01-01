import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { useCachedImage } from "@/hooks/useCachedImage";
import { ImageDownloadButton } from "@/components/ui/image-download-button";
import { useStageBackdrop } from "@/hooks/useStageBackdrop";
import { logError } from "@/utils/logger";
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  CloseIcon,
  RotateBackIcon,
  RotateIcon,
  ZoomInIcon,
  ZoomOutIcon,
  ResetIcon,
} from "@/components/ui/app-icon";
import { useTranslation } from "react-i18next";

/** 缩放下限 / 上限（相对原始尺寸） */
const MIN_SCALE = 1;
const MAX_SCALE = 8;
/** 每次滚轮 / 双击 / 按钮的缩放倍率 */
const ZOOM_STEP = 1.25;
/** 双击放大的目标倍率 */
const DOUBLE_CLICK_SCALE = 2.5;
/** 每档旋转角度 */
const ROTATE_STEP = 90;
/** 判定「点击」而非「拖拽」的位移阈值（px） */
const CLICK_SLOP = 4;
/** 拖拽结束时吸附回边界的动画时长（ms） */
const SNAP_MS = 180;

export interface ImageViewerImage {
  url: string;
  /** 原图尺寸（字符串形式，服务端给的是字符串）。用于算缩放边界。 */
  width?: string;
  height?: string;
}

interface ImageViewerProps {
  images: ImageViewerImage[];
  /** 当前显示第几张（0 起）。为 null 表示不显示。 */
  index: number | null;
  onIndexChange: (next: number) => void;
  onClose: () => void;
  /** 图片描述（无障碍 / 标题栏） */
  alt?: string;
  /**
   * 被点击的那张缩略图的屏幕矩形（`getBoundingClientRect()`）。
   *
   * 用来做「从缩略图展开」的 FLIP 动画：查看器会把图片先放在这个矩形上，
   * 再放大到最终位置。传 `null` 时退化成从中心轻微放大的默认入场。
   *
   * 必须是**打开那一刻**量出来的值：调用方在 `onPointerUp` / `onClick` 里
   * 直接读 `event.currentTarget.getBoundingClientRect()`，不要等到
   * 查看器挂载后再量（那时背后的自动加载可能已经让布局变了）。
   */
  originRect?: DOMRect | null;
}

/**
 * 图片查看器：缩放 / 拖拽 / 旋转 / 翻页。
 *
 * # 为什么不用 SwipeCarousel
 *
 * `SwipeCarousel` 是**头像专用**的：尺寸写死 80px、槽位间距写死、
 * 渲染窗口按头像数量算，且拖动会切换「当前项」。图片查看器需要的是
 * 「一张填满视口 + 自由缩放/旋转」，两者模型不同，硬套只会互相打架。
 *
 * # 交互模型
 *
 * - 滚轮 / 双指捏合 / 双击 / 按钮：缩放（1x ~ 8x）
 * - 放大后拖拽平移；缩放到 1x 时拖拽不透（图片已贴合视口）
 * - **原地点击图片才切换放大 / 还原**；只要拖过（超过 `CLICK_SLOP`）就一律
 *   保持当前缩放与位置，松手只做边界吸附 —— 拖拽不会改变缩放
 * - 旋转按 90° 步进（照片横竖方向纠正），旋转后**缩放与位移保留**
 * - 左右方向键 / 翻页按钮 / 水平滑动切换上一张下一张
 * - **点空白处关闭**（图片以外的任何位置；点图片本体是缩放，不关闭）。
 *   拖拽松手后浏览器补发的那次 click 会被吞掉，不会误关
 * - Esc 关闭；关闭时重置缩放/旋转，避免下次打开还是歪的
 *
 * # 不同尺寸的图片如何适配
 *
 * 「一张图铺满屏幕」对 4000×6000 的竖图成立，对 459×689 的小图就是把
 * 它糊成一团。所以舞台用 **`object-contain` + 自然尺寸封顶**：
 * 小图保持原尺寸居中显示（不放大），大图等比缩到视口内（不裁切）。
 * 舞台四周留 `padding`，小图不会顶到屏幕边缘，也给「点空白关闭」留出落点。
 *
 * # 边界吸附
 *
 * 放大后拖动的位移会被夹在「图片边缘不进入视口内部」的范围内 ——
 * 否则能把图片拖到完全看不见的位置。缩小回 1x 时位移归零。
 *
 * # 为什么用 portal
 *
 * 查看器必须盖在模态之上（详情弹窗本身已经是 modal）。留在弹窗的
 * DOM 里会被父级的 `overflow-y-auto` 裁剪、也会被父级的 z-index 上下文
 * 限制住。
 */
export function ImageViewer({
  images,
  index,
  onIndexChange,
  onClose,
  alt,
  originRect,
}: ImageViewerProps) {
  const { t } = useTranslation();
  const open = index !== null && images.length > 0;
  const total = images.length;

  const [scale, setScale] = useState(1);
  const [rotation, setRotation] = useState(0);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  /** 拖拽中不设 transition（要跟手）；松手后短暂开启做吸附动画 */
  const [dragging, setDragging] = useState(false);
  const [settling, setSettling] = useState(false);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef({
    active: false,
    startX: 0,
    startY: 0,
    baseX: 0,
    baseY: 0,
    moved: false,
    pointerId: -1,
    /** 按下点是不是图片本体（false = 舞台空白 / 加载态 / 错误文案） */
    onImage: false,
  });
  /**
   * 「这次拖拽松手后补发的那一次 click 要吞掉」。
   *
   * 指针按下与抬起落在同一个元素上时，浏览器**总会**补发一个 click，哪怕
   * 中间拖了很远。这个 click 会冒泡到舞台/居中层/根层上的 `handleBlankClick`，
   * 于是「拖完照片一松手，放大视图就被关掉」。
   *
   * 用「只吞一次」的标记而不是时间窗：`click` 紧跟在 `pointerup` 之后同步派发，
   * 下一个手势的 `pointerdown`（根层的 capture 监听）会清掉残留标记，所以既不会
   * 误吞真正的点击，也不会因为浏览器没派发 click 而永久失效。
   */
  const suppressClickRef = useRef(false);
  /** 双指捏合的上一次间距（null 表示还没开始捏合） */
  const pinchRef = useRef<{ dist: number; scale: number } | null>(null);
  const settleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  /** 切换图片 / 关闭时复位视图 */
  useEffect(() => {
    setScale(1);
    setRotation(0);
    setOffset({ x: 0, y: 0 });
    setDragging(false);
    setSettling(false);
    pinchRef.current = null;
  }, [index]);

  /**
   * 当前这次入场所用的「起点矩形」。
   *
   * 初值是调用方传进来的 `originRect`（点舞台上的那张大图）；点底部缩略图条
   * 时改成本地量到的缩略图矩形，从而**重播**一次入场动画。
   */
  const [activeOrigin, setActiveOrigin] = useState<DOMRect | null>(
    originRect ?? null,
  );
  /** 外部传入的 originRect 变化（换帖子重新打开）时同步 */
  useEffect(() => {
    setActiveOrigin(originRect ?? null);
  }, [originRect]);

  /**
   * 打开动画的起点（FLIP 的 `from`）。
   *
   * 只有**起点变了**才重算：普通左右翻页（index 变化但起点没变）不该重播，
   * 否则每翻一张都「从小图长出来」一次，闪得厉害。
   */
  const [entryFrom, setEntryFrom] = useState<{
    x: number;
    y: number;
    scale: number;
  } | null>(null);
  /**
   * 上一次**已经算过**的起点（按引用比较）。
   *
   * 用「算过哪一份」而不是一个布尔标志：布尔标志在 open ⇄ close 与
   * 「点缩略图重播」之间容易漏清，一旦漏清就成了「只有第一次有动画」；
   * 而比较矩形引用能同时覆盖三种情形 —— 首次打开、关闭后重开、
   * 点缩略图条换图（每次都传一个**新的** DOMRect）。
   */
  const computedOriginRef = useRef<DOMRect | null>(null);

  /*
   * 用 `useLayoutEffect`（不是 rAF、也不是 useEffect）：
   * 它在 DOM 挂载后、**浏览器绘制前**同步跑完，此时 stage 已经有最终尺寸，
   * `getBoundingClientRect()` 拿到的就是准确值。算完立刻 setState 触发一次
   * 同步重渲染 —— 第一帧画出来时 CSS 变量已经是缩略图位置，不会先按默认
   * 缩放进场、再跳到真实起点（那会抖一下）。
   */
  useLayoutEffect(() => {
    if (!open) {
      setEntryFrom(null);
      computedOriginRef.current = null;
      return;
    }
    // 起点没变 → 沿用上次的结果（翻页不重播）
    if (computedOriginRef.current === activeOrigin) return;
    computedOriginRef.current = activeOrigin;

    // 没有缩略图矩形（从缩略图条点开、键盘打开等）→ 交给 CSS 默认值
    const stage = stageRef.current;
    if (!activeOrigin || !stage) {
      setEntryFrom(null);
      return;
    }

    const stageRect = stage.getBoundingClientRect();
    const natW = Number(images[index ?? 0]?.width) || 0;
    const natH = Number(images[index ?? 0]?.height) || 0;

    // 图片在 contain 下最终会占多大（小图不放大，与 clampOffset 同口径）
    const fit =
      natW > 0 && natH > 0
        ? Math.min((stageRect.width - 16) / natW, (stageRect.height - 16) / natH, 1)
        : 1;
    const finalW = natW > 0 ? natW * fit : stageRect.width;
    const finalH = natH > 0 ? natH * fit : stageRect.height;
    if (finalW <= 0 || finalH <= 0) {
      setEntryFrom(null);
      return;
    }

    /*
     * 缩略图是 `object-cover`（裁切），查看器是 `object-contain`（完整）。
     * 直接用矩形的宽高比会让起点变形，所以缩放取两边的**几何平均**，
     * 只用来决定「从多大开始」；位移对准缩略图中心 —— 观感上是「这张小图
     * 被撑开铺到中间」，起点**位置**准确比起点尺寸重要。
     */
    const scaleX = activeOrigin.width / finalW;
    const scaleY = activeOrigin.height / finalH;
    const scale = Math.max(0.2, Math.min(1, Math.sqrt(scaleX * scaleY)));

    // 缩略图中心 → stage 中心 的位移（都是视口坐标，可直接给 translate3d）
    const originCx = activeOrigin.left + activeOrigin.width / 2;
    const originCy = activeOrigin.top + activeOrigin.height / 2;
    const stageCx = stageRect.left + stageRect.width / 2;
    const stageCy = stageRect.top + stageRect.height / 2;

    setEntryFrom({
      x: originCx - stageCx,
      y: originCy - stageCy,
      scale,
    });
  }, [open, activeOrigin]);

  useEffect(() => {
    return () => {
      if (settleTimerRef.current) clearTimeout(settleTimerRef.current);
    };
  }, []);

  /**
   * 把缩放限制在 [MIN, MAX]，并按新缩放重新夹紧位移。
   *
   * 必须用「即将生效的 scale」算边界，不能用旧的 —— 否则放大后再缩回
   * 会把图片留在越界的位置。
   */
  const applyScale = useCallback((next: number) => {
    const clamped = Math.max(MIN_SCALE, Math.min(MAX_SCALE, next));
    setScale(clamped);
    setOffset((prev) => (clamped <= MIN_SCALE ? { x: 0, y: 0 } : prev));
    return clamped;
  }, []);

  /** 当前图片（clampOffset 依赖它的自然宽高比，所以提前取） */
  const image = index === null ? undefined : images[index];
  /** 经后端缓存解析后的可显示 URL（见 useCachedImage 的注释） */
  const cached = useCachedImage(image?.url);

  /**
   * 查看器底色：与翻页器/详情舞台同一套 mica（近黑/近白 + 图片边缘主题色）。
   *
   * 查看器是**全屏浮层**，原来铺 `bg-black/95` —— 用户反馈「图片背景不要用黑色」。
   * 这里传 `image.url`（裸 URL 即可，`extractImageTheme` 内部走 `useCachedImage`
   * 拿到的 blob 地址做采样）与 `stageRef`，让边带权重按真实舞台比例算。
   *
   * ⚠️ 不传 `forceDark`：查看器里图片自己占了绝大部分画面，浅色主题下留白观感
   * 更像相框；顶栏/按钮全部走 `--stage-fg*`，自动反色。
   */
  const stageBackdrop = useStageBackdrop(image?.url, stageRef);

  /**
   * 夹紧位移。
   *
   * 边界按**实际渲染尺寸**算：`stage` 是容器，图片按 `object-contain` 贴合，
   * 所以在 scale=1 时图片最多和 stage 一样大；放大 N 倍后溢出的部分是
   * `(N-1) × 图片边长 / 2`。用图片的自然宽高比换算出它在 stage 内的实际
   * 边长，比直接用 stage 尺寸更准（否则宽图会允许左右拖过头）。
   *
   * 旋转 90/270 时宽高互换，这里把两者按角度折算。
   */
  const clampOffset = useCallback(
    (x: number, y: number, currentScale: number) => {
      const stage = stageRef.current;
      if (!stage || currentScale <= MIN_SCALE) return { x: 0, y: 0 };

      const rect = stage.getBoundingClientRect();
      // 图片在 contain 下的实际显示尺寸
      const natW = Number(image?.width) || 0;
      const natH = Number(image?.height) || 0;
      let baseW = rect.width;
      let baseH = rect.height;
      if (natW > 0 && natH > 0) {
        // contain 不放大：小图按自然尺寸显示，边界也随之变小
        const fit = Math.min(rect.width / natW, rect.height / natH, 1);
        baseW = natW * fit;
        baseH = natH * fit;
      }

      // 旋转 90/270 → 宽高互换
      const quarter = ((rotation % 360) + 360) % 360;
      const swapped = quarter === 90 || quarter === 270;
      const shownW = swapped ? baseH : baseW;
      const shownH = swapped ? baseW : baseH;

      const maxX = Math.max(0, (shownW * currentScale - rect.width) / 2);
      const maxY = Math.max(0, (shownH * currentScale - rect.height) / 2);
      return {
        x: Math.max(-maxX, Math.min(maxX, x)),
        y: Math.max(-maxY, Math.min(maxY, y)),
      };
    },
    [image?.height, image?.width, rotation],
  );

  const zoomBy = useCallback(
    (factor: number) => {
      setScale((prev) => {
        const clamped = Math.max(
          MIN_SCALE,
          Math.min(MAX_SCALE, prev * factor),
        );
        setOffset((o) => clampOffset(o.x, o.y, clamped));
        return clamped;
      });
    },
    [clampOffset],
  );
  const reset = useCallback(() => {
    setScale(1);
    setRotation(0);
    setOffset({ x: 0, y: 0 });
  }, []);

  const goPrev = useCallback(() => {
    if (index === null || total <= 1) return;
    onIndexChange((index - 1 + total) % total);
  }, [index, onIndexChange, total]);

  const goNext = useCallback(() => {
    if (index === null || total <= 1) return;
    onIndexChange((index + 1) % total);
  }, [index, onIndexChange, total]);

  /**
   * 「点空白处关闭」。
   *
   * 查看器有三层：根层（黑底）、舞台、舞台内的居中层。点击落在**任何一层
   * 自身**（而不是图片、按钮这些子元素）上都算点空白。早先只在根层判断，
   * 而舞台和居中层都是 `flex-1 / w-full` 铺满的 —— 点在图片旁边其实命中的
   * 是居中层，`target !== currentTarget` 不成立，于是「点空白没反应」。
   *
   * ⚠️ **拖拽松手后的那次 click 必须忽略**：指针在舞台里按下、拖走、再抬起，
   * 浏览器仍然会补发一个 click；因为舞台做过 `setPointerCapture`，这个 click
   * 的 target 就是舞台本身，正好满足 `target === currentTarget` —— 结果就是
   * 「拖完照片一松手，查看器被关掉」。所以先看 `suppressClickRef`：拖拽过就
   * 跳过这次点击，标记由下一次手势的 `pointerdown` 清掉（见根层的 capture 监听）。
   *
   * 这里**刻意不消费**标记：同一发 click 会依次冒泡过居中层 / 舞台 / 根层三个
   * 处理器，各层都得看到同一个结论，否则最内层吞掉、外层又按 `target` 判关闭。
   */
  const handleBlankClick = useCallback(
    (event: React.MouseEvent<HTMLElement>) => {
      if (suppressClickRef.current) return;
      if (event.target === event.currentTarget) onClose();
    },
    [onClose],
  );

  // 键盘：Esc 关闭、方向键翻页、+/- 缩放、R 旋转、0 复位
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      switch (event.key) {
        case "Escape":
          event.preventDefault();
          onClose();
          break;
        case "ArrowLeft":
          event.preventDefault();
          goPrev();
          break;
        case "ArrowRight":
          event.preventDefault();
          goNext();
          break;
        case "+":
        case "=":
          event.preventDefault();
          zoomBy(ZOOM_STEP);
          break;
        case "-":
        case "_":
          event.preventDefault();
          zoomBy(1 / ZOOM_STEP);
          break;
        case "r":
        case "R":
          event.preventDefault();
          setRotation((prev) => (prev + ROTATE_STEP) % 360);
          break;
        case "0":
          event.preventDefault();
          reset();
          break;
        default:
          break;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [goNext, goPrev, onClose, open, reset, zoomBy]);

  // 打开时锁滚动（查看器铺满全屏，背后不应还能滚）
  useEffect(() => {
    if (!open) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previous;
    };
  }, [open]);

  if (!open) return null;

  const canPan = scale > MIN_SCALE;

  /**
   * 结束一次拖拽 / 点击。
   *
   * 传入松手的坐标，是为了兜住「`pointermove` 被省掉」的情况：某些 WebView 在
   * 快速甩动时只派发极少的 move，甚至一个都没有，此时光靠 `onPointerMove` 置的
   * `moved` 会漏判，于是松手又按「点击」处理、把放大撤掉了。用起止点距离复查一次，
   * 比依赖中间事件可靠。
   */
  const endDrag = (releaseX?: number, releaseY?: number) => {
    const drag = dragRef.current;
    if (!drag.active) return;
    drag.active = false;
    setDragging(false);

    if (
      !drag.moved &&
      releaseX !== undefined &&
      releaseY !== undefined &&
      Math.abs(releaseX - drag.startX) + Math.abs(releaseY - drag.startY) >
        CLICK_SLOP
    ) {
      drag.moved = true;
    }

    /*
     * 没移动过 = 原地点击：放大 / 还原。
     *
     * 只有按在**图片本体**上才算「点图片切换缩放」；按在图片旁边的空白处只留给
     * 「点空白关闭」，不顺手改缩放。
     *
     * 只要真的移动过就**什么都不做** —— 缩放与位移原样保留。用户反馈的就是
     * 「拖完照片，放大被关掉了」，所以这里绝不能在 moved 分支里回退 scale。
     */
    if (!drag.moved) {
      if (!drag.onImage) return;
      // 点图片不是「点空白」，这一发 click 不能走进关闭分支
      suppressClickRef.current = true;
      const next = scale > MIN_SCALE ? 1 : DOUBLE_CLICK_SCALE;
      applyScale(next);
      if (next <= MIN_SCALE) setOffset({ x: 0, y: 0 });
      return;
    }

    // 拖拽过：吞掉松手后浏览器补发的那个 click，否则会命中「点空白关闭」
    suppressClickRef.current = true;

    // 吸附到合法范围（拖拽期间已经实时夹紧，这里只是补一次动画标记）
    setSettling(true);
    if (settleTimerRef.current) clearTimeout(settleTimerRef.current);
    settleTimerRef.current = setTimeout(() => setSettling(false), SNAP_MS);
  };

  /** 手势被打断（pointercancel / 捏合接管）：只复位拖拽状态，不碰缩放 */
  const abortDrag = () => {
    const drag = dragRef.current;
    if (!drag.active) return;
    drag.active = false;
    setDragging(false);
    suppressClickRef.current = true;
  };

  return createPortal(
    <div
      /* 底色是 mica（`lg-stage-mica`）：近黑/近白中性底 + 图片**边缘**主题色，
         不再是纯黑。不加 `backdrop-filter` 把图糊掉。
         `viewer-shell-in` 让底色快速浮现（不做缩放，否则整屏内容一起抖）。 */
      className="viewer-shell-in lg-stage-mica fixed inset-0 z-[10020] flex flex-col"
      style={stageBackdrop}
      role="dialog"
      aria-modal="true"
      aria-label={alt || "image viewer"}
      onClick={handleBlankClick}
      /* 新手势开始 = 上一次「吞 click」标记作废。避免浏览器没补发 click
         （例如触屏手势被取消）时，把下一次真正的空白点击也吞掉。 */
      onPointerDownCapture={() => {
        suppressClickRef.current = false;
      }}
    >
      {/* 顶栏：计数 + 工具。图标一律走 morphicons，不用字符画。 */}
      <div
        className="flex shrink-0 items-center gap-2 px-3 py-2 text-[color:var(--stage-fg-soft)]"
        /* 顶栏自身也算「非图片区域」，点它同样关闭；但按钮上会 stopPropagation */
        onClick={handleBlankClick}
      >
        <span className="text-xs font-medium tabular-nums">
          {index + 1} / {total}
        </span>
        <span className="text-[11px] text-[color:var(--stage-fg-muted)] tabular-nums">
          {Math.round(scale * 100)}%
          {rotation % 360 !== 0 ? ` / ${rotation % 360}°` : ""}
        </span>

        <div className="ml-auto flex items-center gap-1">
          <ToolButton
            label={t("image_viewer.zoom_out", "缩小 (-)")}
            onClick={() => zoomBy(1 / ZOOM_STEP)}
          >
            <ZoomOutIcon size={16} />
          </ToolButton>
          <ToolButton
            label={t("image_viewer.zoom_in", "放大 (+)")}
            onClick={() => zoomBy(ZOOM_STEP)}
          >
            <ZoomInIcon size={16} />
          </ToolButton>
          <ToolButton
            label={t("image_viewer.rotate_left", "向左旋转 (R)")}
            onClick={() => setRotation((prev) => (prev - ROTATE_STEP + 360) % 360)}
          >
            <RotateBackIcon size={16} />
          </ToolButton>
          <ToolButton
            label={t("image_viewer.rotate_right", "向右旋转 (R)")}
            onClick={() => setRotation((prev) => (prev + ROTATE_STEP) % 360)}
          >
            <RotateIcon size={16} />
          </ToolButton>
          <ToolButton
            label={t("image_viewer.reset", "复位 (0)")}
            onClick={reset}
          >
            <ResetIcon size={16} />
          </ToolButton>
          <ImageDownloadButton
            url={image?.url ?? ""}
            size={16}
            className="rounded-lg bg-[color:var(--stage-arrow-bg)] text-[color:var(--stage-fg-soft)] drop-shadow-none transition-colors hover:bg-[color:var(--stage-arrow-bg-hover)] hover:text-[color:var(--stage-fg)]"
          />
          <ToolButton
            label={t("image_viewer.close", "关闭 (Esc)")}
            onClick={onClose}
          >
            <CloseIcon size={16} />
          </ToolButton>
        </div>
      </div>

      {/* 舞台 */}
      <div
        ref={stageRef}
        className="relative min-h-0 flex-1 overflow-hidden p-2"
        style={{
          // 放大后拖拽时禁止浏览器自己做滚动/缩放
          touchAction: "none",
          cursor: canPan ? (dragging ? "grabbing" : "grab") : "zoom-in",
        }}
        onWheel={(event) => {
          // 滚轮缩放：向下缩小、向上放大
          event.preventDefault();
          // 缩放会改变可平移余量，正在拖的那一段基准已失效，直接作废
          abortDrag();
          zoomBy(event.deltaY < 0 ? ZOOM_STEP : 1 / ZOOM_STEP);
        }}
        onPointerDown={(event) => {
          if (event.button !== 0 && event.pointerType === "mouse") return;
          // 双指捏合交给 touch 事件；这里只处理单指/鼠标拖拽
          const el = event.currentTarget;
          el.setPointerCapture?.(event.pointerId);
          /* 记下按在图片上还是空白上：空白处的静止点击只关闭、不切缩放
             （否则点旁边空白会顺手把 1x 拉到 2.5x，关窗动画里还闪一下）。 */
          const target = event.target as HTMLElement | null;
          dragRef.current = {
            active: true,
            startX: event.clientX,
            startY: event.clientY,
            baseX: offset.x,
            baseY: offset.y,
            moved: false,
            pointerId: event.pointerId,
            onImage: target?.tagName === "IMG",
          };
          setDragging(true);
        }}
        onPointerMove={(event) => {
          const drag = dragRef.current;
          if (!drag.active) return;
          const dx = event.clientX - drag.startX;
          const dy = event.clientY - drag.startY;

          /* `moved` 的语义是「指针离开了按下点」，**不是**「图片被移动过」：
             1x 时没有可平移的余量（`canPan` 为 false），但这一下依然属于拖拽
             而不是点击，松手后既不能切换缩放、也不能当成点空白关闭。 */
          if (!drag.moved && Math.abs(dx) + Math.abs(dy) > CLICK_SLOP) {
            drag.moved = true;
          }
          if (!drag.moved || !canPan) return;

          setOffset(clampOffset(drag.baseX + dx, drag.baseY + dy, scale));
        }}
        onPointerUp={(event) => {
          try {
            event.currentTarget.releasePointerCapture?.(event.pointerId);
          } catch {
            /* 已释放 */
          }
          endDrag(event.clientX, event.clientY);
        }}
        /* 手势被系统/浏览器抢走（触屏滑动、来电浮层…）：既不算点击也不算拖拽，
           原样收尾就好，绝不能顺手把缩放切掉。 */
        onPointerCancel={abortDrag}
        /* 双指捏合：用 touch 事件（pointer events 在多指时语义较弱） */
        onTouchStart={(event) => {
          if (event.touches.length !== 2) return;
          // 捏合接管：终止单指拖拽，免得松手时被当成「点击图片」切换缩放
          abortDrag();
          const [a, b] = [event.touches[0], event.touches[1]];
          pinchRef.current = {
            dist: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY),
            scale,
          };
        }}
        onTouchMove={(event) => {
          const pinch = pinchRef.current;
          if (!pinch || event.touches.length !== 2) return;
          event.preventDefault();
          const [a, b] = [event.touches[0], event.touches[1]];
          const dist = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
          if (pinch.dist <= 0) return;
          applyScale(pinch.scale * (dist / pinch.dist));
        }}
        onTouchEnd={() => {
          pinchRef.current = null;
        }}
        onClick={handleBlankClick}
      >
        {/* 居中层：图片之外的地方都是「空白」，点了就关 */}
        <div
          className="flex h-full w-full items-center justify-center"
          onClick={handleBlankClick}
        >
          {cached.loading ? (
            /* 加载态：原图上 600KB+，从 CDN 拉需要时间，给个明确提示
               而不是留一块黑 */
            <div className="flex flex-col items-center gap-2 text-[color:var(--stage-fg-muted)]">
              <div className="h-6 w-6 animate-spin rounded-full border-2 border-[color:var(--stage-dot-off)] border-t-[color:var(--stage-fg-soft)]" />
              <span className="text-xs">
                {t("image_viewer.loading", "加载中…")}
              </span>
            </div>
          ) : cached.failed ? (
            <div className="flex flex-col items-center gap-2 text-[color:var(--stage-fg-muted)]">
              <span className="text-sm">
                {t("image_viewer.failed", "图片加载失败")}
              </span>
              <span className="max-w-[60ch] break-all text-center text-[10px] text-[color:var(--stage-fg-muted)] opacity-70">
                {image?.url}
              </span>
            </div>
          ) : (
            <img
              /*
               * 必须用经后端缓存解析后的 blob URL：
               * 直接把 https://bbs.hycdn.cn/… 塞给 <img> 时，WebView 的
               * 资源加载在部分环境会被 CDN 拒绝（参考 HLS 那条 CORS 限制），
               * 表现就是「放大后看不见图」。cacheManager 走 download_image，
               * 由 Rust 侧带 Referer 抓取并落盘，稳定且能复用缓存。
               */
              src={cached.resolved}
              alt={alt || ""}
              draggable={false}
              /*
               * 不同尺寸统一走「自然尺寸封顶 + contain」：
               * - 小图（459×689）不会被拉伸成马赛克；
               * - 大图（4000×6000）会等比缩到视口内，不裁内容。
               * `max-h-full / max-w-full` 让两个方向同时封顶，比例保持。
               *
               * 打开动画：`viewer-image-in` 从 `--viewer-from-*`（缩略图位置）
               * 放大落位；`backwards` 保证动画开始前就停在起点，不会先闪到
               * 最终位置。翻页时不重播（见 entryFrom 的计算时机）。
               */
              className="viewer-image-in max-h-full max-w-full select-none object-contain"
              style={{
                width: "auto",
                height: "auto",
                "--viewer-from-x": entryFrom ? `${entryFrom.x}px` : undefined,
                "--viewer-from-y": entryFrom ? `${entryFrom.y}px` : undefined,
                "--viewer-from-scale": entryFrom ? entryFrom.scale : undefined,
                transform: `translate3d(${offset.x}px, ${offset.y}px, 0) scale(${scale}) rotate(${rotation}deg)`,
                /*
                 * 拖拽中必须「无过渡」，否则位移会滞后手指一帧以上、感觉发黏。
                 * 滚轮/双击/按钮缩放则要一点过渡，否则缩放是硬跳。
                 * 吸附动画（settling）用 SNAP_MS，让越界的图片滑回边界。
                 */
                transition: dragging
                  ? "none"
                  : settling
                    ? `transform ${SNAP_MS}ms var(--lg-ease-standard)`
                    : "transform 120ms var(--lg-ease-standard)",
                willChange: "transform",
              } as React.CSSProperties}
              onError={() =>
                logError(`Failed to load image ${image?.url}`, null, "ImageViewer")
              }
            />
          )}
        </div>

        {/* 左右翻页 */}
        {total > 1 ? (
          <>
            <button
              type="button"
              aria-label={t("image_viewer.prev", "上一张")}
              onClick={(event) => {
                event.stopPropagation();
                goPrev();
              }}
              className="absolute left-2 top-1/2 inline-flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full bg-[color:var(--stage-arrow-bg)] text-[color:var(--stage-fg-soft)] transition-colors hover:bg-[color:var(--stage-arrow-bg-hover)]"
            >
              <ChevronLeftIcon size={20} />
            </button>
            <button
              type="button"
              aria-label={t("image_viewer.next", "下一张")}
              onClick={(event) => {
                event.stopPropagation();
                goNext();
              }}
              className="absolute right-2 top-1/2 inline-flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full bg-[color:var(--stage-arrow-bg)] text-[color:var(--stage-fg-soft)] transition-colors hover:bg-[color:var(--stage-arrow-bg-hover)]"
            >
              <ChevronRightIcon size={20} />
            </button>
          </>
        ) : null}
      </div>

      {/* 底部缩略图条（多图时） */}
      {total > 1 ? (
        <div
          className="flex shrink-0 items-center justify-center gap-1.5 overflow-x-auto px-3 py-2"
          onClick={handleBlankClick}
        >
          {images.map((entry, i) => (
            <button
              key={`${entry.url}-${i}`}
              type="button"
              aria-label={t("image_viewer.goto", "第 {{index}} 张", {
                index: i + 1,
              })}
              onClick={(event) => {
                event.stopPropagation();
                /*
                 * 从缩略图条直接跳到某一张：把这张缩略图的矩形当成新的入场
                 * 起点，让 FLIP 动画再播一次。否则只有首次打开有动画、
                 * 之后「点缩略图换图」是硬切，观感断层。
                 *
                 * 每次传的都是**新**的 DOMRect：入场效果就是靠「引用变了」
                 * 判断要不要重算（见 `computedOriginRef`）。所以这里不能
                 * 复用旧对象、也不要改成传尺寸之类的原始值。
                 */
                setActiveOrigin(event.currentTarget.getBoundingClientRect());
                onIndexChange(i);
              }}
              className={
                i === index
                  ? "h-10 w-10 shrink-0 overflow-hidden rounded-md ring-2 ring-white/90"
                  : "h-10 w-10 shrink-0 overflow-hidden rounded-md opacity-55 transition-opacity hover:opacity-90"
              }
            >
              <ThumbImage url={entry.url} />
            </button>
          ))}
        </div>
      ) : null}
    </div>,
    document.body,
  );
}

/**
 * 缩略图条里的小图（走缓存）。
 *
 * 与主图用同一条链路：裸 URL 在部分 WebView 环境加载不出来，
 * 否则会出现「主图正常、下方缩略图一排裂图」。
 */
function ThumbImage({ url }: { url: string }) {
  const cached = useCachedImage(url);
  if (!cached.resolved) {
    return <div className="h-full w-full animate-pulse bg-white/10" aria-hidden />;
  }
  return (
    <img
      src={cached.resolved}
      alt=""
      draggable={false}
      className="h-full w-full object-cover"
    />
  );
}

/** 顶栏小工具按钮 */
function ToolButton({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={(event) => {
        // 不要冒泡到「点空白关闭」
        event.stopPropagation();
        onClick();
      }}
      className="inline-flex h-8 min-w-8 items-center justify-center rounded-lg bg-[color:var(--stage-arrow-bg)] px-2 text-[color:var(--stage-fg-soft)] transition-colors hover:bg-[color:var(--stage-arrow-bg-hover)]"
    >
      {children}
    </button>
  );
}
