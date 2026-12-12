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
/**
 * 松手后停靠动画时长（ms），与 `transition` 里写的必须一致。
 *
 * 用 320ms 而不是 `--lg-dur-base`（260ms）：这是一整屏画面的横向位移，
 * 260ms 在宽窗口里会读成「被拽过去」；420ms（抽屉档）又太黏。
 */
const SETTLE_MS = 320;
/** 甩动判定速度（px/ms）：超过它就不再只看落点，按甩动方向直接翻一页 */
const FLING_VX = 0.5;
/** 松手时至少拖过舞台宽度的这个比例才算「要翻页」 */
const ADVANCE_RATIO = 0.2;
/**
 * 越界拖动时位置超出多少（0.3 = 拖 100px 只走 30px），松手弹回。
 *
 * 只在**不循环**时用得上（项数 < 3，见 `loop`）。
 */
const RUBBER_BAND = 0.3;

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
 *
 * ⚠️ 这里**不做**任何跟手位移 —— 位移由外层「页容器」整体负责（见
 * `renderPane`）。早先在这一层按 `dragDx * 0.22` 做视差，翻页时图片只挪
 * 一小段就整体换掉，看起来像「闪一下」而不是「翻过去」。
 */
function PagerImage({
  item,
  alt,
}: {
  item: Extract<MediaItem, { kind: "image" }>;
  alt: string;
}) {
  const { t } = useTranslation();
  // 展示用档位：原图 4000×6000 在弹窗里既慢又没必要，优先 CDN 的 fullScreen
  const url = preferredImageUrl(item.image);
  const cached = useCachedImage(url);

  if (cached.loading) {
    return (
      <div
        className="flex h-full w-full flex-col items-center justify-center gap-2"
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
      <div className="flex h-full w-full items-center justify-center px-3">
        <span className="text-center text-xs text-muted">
          {t("media_feed_page.image_failed", "图片加载失败")}
        </span>
      </div>
    );
  }

  return (
    <div className="flex h-full w-full items-center justify-center">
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

/**
 * 视频项的**非当前**形态：只画封面，不建播放器。
 *
 * 翻页窗口里会同时存在前后各一项，若给它们也挂 `HlsVideo`，一次滑动就会
 * 建起三路 HLS（几百 KB 的分片请求 + 三个解码器），而它们此刻根本不可见。
 */
function PagerPoster({
  item,
  alt,
}: {
  item: Extract<MediaItem, { kind: "video" }>;
  alt: string;
}) {
  const cover = item.video.cover;
  const cached = useCachedImage(cover ? preferredImageUrl(cover) : undefined);

  return (
    <div className="flex h-full w-full items-center justify-center bg-black">
      {cached.resolved ? (
        <img
          src={cached.resolved}
          alt={cover?.description || alt}
          draggable={false}
          decoding="async"
          className="max-h-full max-w-full object-contain"
        />
      ) : null}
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
 * # 翻页动画：连续位置模型
 *
 * 翻页的**唯一真值**是连续位置 `pos`（单位是「第几项」，可以是 2.37），不是
 * 一个整数下标。每个可见项按自己与 `pos` 的差 `d = 该项位置 - pos` 摆位：
 * 横向平移 `d * 100%`（`d = 0` 正好居中）。
 *
 * 于是三种操作天然是同一套动画：
 *
 * - **拖动**：`pos` 跟着手指实时变化，当前页滑出、邻页滑入，1:1 跟手；
 * - **松手**：把 `pos` 动画到目标整数（松手前给 `transition`），落点由位移
 *   与甩动速度共同决定；
 * - **箭头**：同样只是「把 `pos` 动画到相邻整数」，天然就是一段横移；
 * - **圆点**：跨多页时中间几页根本没渲染，横移会露出空舞台，改用交叉淡出
 *   （见 `ghost`）。
 *
 * 早先只有整数 `index`：拖动时给图片加一点 `dragDx * 0.22` 的视差，松手直接
 * 改下标 —— 画面只在原地蹭了一下就整体换掉，没有「翻过去」的过程。
 *
 * # 循环与「虚拟位置」
 *
 * 首尾相接时不能用 0..n-1 的下标直接算距离：从第 1 张往回滑，邻页是最后
 * 一张，它的下标是 n-1，按差值摆位会跑到屏幕外几屏远。所以每项的实际位置
 * 取**与 `pos` 同余的最近整数**（`nearestCongruent`），`pos` 本身也就允许
 * 取任意整数（第一次落点之后可以越滑越大），不需要做取模归一。
 *
 * # 只渲染窗口内的项
 *
 * 只在 `|d| < 1.2` 的项才渲染（最多三项）。全部渲染会把九宫格里的原图一次
 * 全下载下来；而窗口渲染顺带解决了「滑到下一张时它还没加载」——邻页在滑过
 * 来之前就已经在下载了。
 *
 * # 视频
 *
 * 只有**当前**视频项挂 `HlsVideo`；邻页里的视频只画封面（`PagerPoster`）。
 * 否则一次滑动会同时建起多路 HLS 播放器。当前项是视频时**不接管指针**，
 * 否则点播放条、拖进度条都会被当成翻页手势。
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
  const total = items.length;

  const rootRef = useRef<HTMLDivElement | null>(null);

  /**
   * 连续位置（见组件注释的「虚拟位置」）。
   *
   * 初始直接落在 `initialIndex`，之后只 ±1 地增减，不做归一 —— 数值变大
   * 无害，`nearestCongruent` 会把它折回最近的同余位置。
   */
  const [pos, setPos] = useState(initialIndex);
  const posRef = useRef(initialIndex);
  /** `none` = 静止（transform 不加过渡）；`drag` = 跟手；`settle` = 正在停靠 */
  const [phase, setPhase] = useState<"none" | "drag" | "settle">("none");

  /**
   * 跨多页跳转时留在屏幕上淡出的**上一项**。
   *
   * 滑动模型只渲染当前页前后一屏内的画面。点圆点从第 1 张直接跳到第 6 张时，
   * 中间那几张根本没渲染，若照搬「整体横移」就会露出空舞台。这种跳转既不是
   * 「翻过去」也不是「滑过去」，用一次交叉淡出更贴近实际发生的事情。
   */
  const [ghost, setGhost] = useState<MediaItem | null>(null);
  const [ghostOut, setGhostOut] = useState(false);

  const settleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** 让 `ghost` 淡出前先挂载一帧的 rAF 句柄（连跳两次时要能取消上一帧） */
  const ghostFrameRef = useRef<number | null>(null);
  const dragRef = useRef({
    active: false,
    startX: 0,
    startY: 0,
    startPos: 0,
    moved: false,
    /**
     * 这次按下发生在停靠动画途中 → 不跟手（两段过渡叠加会抖），
     * 但仍然当「点击」处理，否则顺手动一下就会丢掉一次开大图的机会。
     */
    locked: false,
  });
  /** 最近一次指针采样，用于算甩动速度（px/ms） */
  const lastRef = useRef({ x: 0, t: 0, vx: 0 });

  const clearSettleTimer = () => {
    if (settleTimerRef.current) {
      clearTimeout(settleTimerRef.current);
      settleTimerRef.current = null;
    }
  };
  const clearGhostFrame = () => {
    if (ghostFrameRef.current !== null) {
      cancelAnimationFrame(ghostFrameRef.current);
      ghostFrameRef.current = null;
    }
  };
  useEffect(
    () => () => {
      clearSettleTimer();
      clearGhostFrame();
    },
    [],
  );

  // 内容变化（换了另一条帖子、详情返回后序列重建）时回到初始项
  useEffect(() => {
    clearSettleTimer();
    clearGhostFrame();
    dragRef.current.active = false;
    posRef.current = initialIndex;
    setPos(initialIndex);
    setPhase("none");
    setGhost(null);
    setGhostOut(false);
  }, [items, initialIndex]);

  const wrap = useCallback(
    (i: number) => (total > 0 ? ((i % total) + total) % total : 0),
    [total],
  );

  /**
   * 是否首尾循环。
   *
   * 只有 3 项以上才循环：两项时「左边邻页」和「右边邻页」是同一张图，
   * 循环模型会让它同时出现在两侧（同一 key 渲染两次），从第 2 张往回滑
   * 还会看到自己滑出去又从右边进来。两项就老老实实夹在 0..1 之间。
   */
  const loop = total > 2;

  /** 与 `index` 同余、且离 `ref` 最近的整数位置（不循环时就是 `index`） */
  const nearestCongruent = useCallback(
    (index: number, ref: number) =>
      loop && total > 0 ? index + total * Math.round((ref - index) / total) : index,
    [loop, total],
  );

  /** 当前显示的是第几项（静止时才有意义） */
  const index = wrap(Math.round(pos));
  const current = items[index];

  /** 合法的位置区间（不循环时不能滑出 0..total-1） */
  const clampPos = useCallback(
    (value: number) => {
      if (loop) return value;
      // 不循环：两端各留一点橡皮筋余量，松手弹回
      const max = Math.max(0, total - 1);
      if (value < 0) return value * RUBBER_BAND;
      if (value > max) return max + (value - max) * RUBBER_BAND;
      return value;
    },
    [loop, total],
  );

  /**
   * 把 `pos` 平滑地挪到 `index`（同余的最近位置）。
   *
   * 箭头、圆点、松手都用它 —— 三种操作只是「目标位置」的来源不同。
   *
   * 跨度超过一屏（点圆点跳远）时改走交叉淡出：中间那几页没渲染，横移会
   * 露出空舞台（见 `ghost`）。
   */
  const goTo = useCallback(
    (target: number) => {
      if (total === 0) return;
      clearSettleTimer();
      const next = nearestCongruent(target, posRef.current);
      const span = Math.abs(next - posRef.current);

      if (span > 1.001) {
        const leaving = items[wrap(Math.round(posRef.current))];
        // 上一次跳页的淡出还没播完就又跳了：取消它的 rAF，否则那一帧会把
        // 新 ghost 直接置成「已淡出」，新画面一闪就没了
        clearGhostFrame();
        if (leaving) {
          setGhost(leaving);
          setGhostOut(false);
        }
        // 新页直接摆到位（无位移过渡），只在淡入里出现
        posRef.current = next;
        setPos(next);
        setPhase("none");
        // 下一帧再让旧页开始淡出，否则它一挂上就是「已淡出」状态
        ghostFrameRef.current = requestAnimationFrame(() => {
          ghostFrameRef.current = null;
          setGhostOut(true);
        });
        settleTimerRef.current = setTimeout(() => {
          settleTimerRef.current = null;
          setGhost(null);
          setGhostOut(false);
        }, SETTLE_MS);
        return;
      }

      setPhase("settle");
      posRef.current = next;
      setPos(next);
      settleTimerRef.current = setTimeout(() => {
        settleTimerRef.current = null;
        setPhase("none");
      }, SETTLE_MS);
    },
    [items, nearestCongruent, total, wrap],
  );

  /**
   * 松手：按位移与甩动速度决定翻不翻。
   *
   * 甩动（速度过阈值）用**方向**决定去哪页：即便只拖了 3px，快速一甩也算数。
   * 否则看落点是否超过 `ADVANCE_RATIO`，不到就弹回原页。
   *
   * `upTime` 是抬起时的事件时间戳，用来判断「速度是不是已经过期」：
   * 快速拖一把再停住不动，`onPointerMove` 就不再送事件，`lastRef.vx`
   * 会一直停在那个大值上 —— 不做过期判断的话，停手半天再松手也会被当成甩动。
   */
  const endDrag = useCallback(
    (upTime?: number) => {
      const drag = dragRef.current;
      if (!drag.active) return;
      drag.active = false;

    if (!drag.moved) {
      // 未滑动 = 点击。只有图片项进查看器；视频项交给播放器自己的控件
      // `locked` 表示这次按下发生在停靠途中：停靠动画要继续跑完，不能在这里
      // 把 phase 改回 `none`，否则过渡被中途掐断、画面直接跳到终点
      if (!drag.locked) setPhase("none");
      if (current?.kind === "image") {
        /*
         * 量「屏幕上真正显示的那张图」的矩形，作为查看器入场动画的起点。
         *
         * 取舞台里的 `<img>` 而不是外层容器：容器是整块黑底舞台，小图在
         * 里面只占中间一小块，用容器矩形会让动画从一个远比图片大的范围
         * 缩过来。图片本体没有 ref（它是 `PagerImage` 内部渲染的），
         * 所以从根节点向下找 `<img>` 最稳妥。
         *
         * ⚠️ 必须限定在**当前页**里找：翻页窗口会同时渲染前后邻页，而它们
         * 按 `|d|` 降序排、当前页在 DOM 最后，直接 `querySelector("img")`
         * 拿到的是邻页那张图，展开动画会从屏幕外的错误位置缩过来。
         */
        const originRect =
          rootRef.current
            ?.querySelector<HTMLElement>('[data-pager-active="true"]')
            ?.querySelector<HTMLImageElement>("img")
            ?.getBoundingClientRect() ?? null;
        onOpenImage(current.imageIndex, originRect);
      }
      return;
    }

    /*
     * 停靠途中 / 单页里横向划了一下：位置没有跟着动，不该触发任何翻页，
     * 更不能在这里重新启动一次停靠把正跑着的过渡打断。
     */
    if (drag.locked) return;

    const width = rootRef.current?.clientWidth ?? 0;
    // 宽度拿不到（舞台刚挂载/被隐藏）：无从换算位移，原样停回整数位置
    if (width <= 0) {
      goTo(wrap(Math.round(drag.startPos)));
      return;
    }

    const delta = posRef.current - drag.startPos; // 正 = 往后翻
    // 超过 120ms 没有新的移动采样 → 视为已停手，速度不再代表「甩」
    const stale = upTime !== undefined && upTime - lastRef.current.t > 120;
    const fling = !stale && Math.abs(lastRef.current.vx) > FLING_VX;
    const advance =
      fling || Math.abs(delta) >= ADVANCE_RATIO
        ? Math.sign(delta) || 0
        : 0;

    const base = Math.round(drag.startPos);
    const target = advance === 0 ? base : base + advance;

    /*
     * 不循环时不能翻出边界：第一张再往右滑、最后一张再往左滑，都停在原地。
     * 用 `goTo` 而不是 `setPos`，这样橡皮筋拉出去的那点偏移也会平滑弹回。
     */
    const max = Math.max(0, total - 1);
    goTo(wrap(loop ? target : Math.min(max, Math.max(0, target))));
  }, [current, goTo, loop, onOpenImage, total, wrap]);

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

  /** 当前页的 transform 过渡：只有停靠时才有过渡，跟手时必须逐帧直给 */
  const transition =
    phase === "settle" ? `transform ${SETTLE_MS}ms var(--lg-ease-emphasized)` : "none";

  /**
   * 窗口内要渲染的项。
   *
   * 每项取离 `pos` 最近的同余整数位置；`|d|` 超过 1.2 的不渲染（已在屏外
   * 一屏多，留着只会多下载图片、多挂解码器）。
   */
  const panes = items
    .map((item, itemIndex) => {
      const itemPos = nearestCongruent(itemIndex, pos);
      const d = itemPos - pos;
      return { item, itemIndex, d, key: `${item.key}` };
    })
    .filter((pane) => Math.abs(pane.d) < 1.2)
    // 居中的画在最上层：拖动时邻页不会盖住当前页的边缘
    .sort((a, b) => Math.abs(b.d) - Math.abs(a.d));

  /**
   * 渲染一项。
   *
   * `active` 为真才允许挂播放器：窗口里的非当前视频项只画封面
   * （见 `PagerPoster`）。
   */
  const renderPane = (item: MediaItem, active: boolean) => {
    if (item.kind === "image") {
      return <PagerImage item={item} alt={alt || ""} />;
    }
    if (!active) {
      return <PagerPoster item={item} alt={alt || ""} />;
    }
    /*
     * 视频舞台铺满整块（`object-contain` 由播放器内部的 `<video>` 负责，
     * 所以横屏视频在竖长舞台上会上下留黑边，而不是被裁掉）。
     */
    return (
      <div
        className="h-full w-full overflow-hidden bg-black"
        style={{ aspectRatio: videoAspect }}
      >
        <HlsVideo
          src={preferredVideoInfo(item.video)?.url}
          poster={item.video.cover?.url}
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
    );
  };

  return (
    <div
      ref={rootRef}
      className="relative h-full w-full select-none overflow-hidden bg-black/85"
      style={{ touchAction: "pan-y" }}
      onPointerDown={(event) => {
        if (event.button !== 0 && event.pointerType === "mouse") return;
        // 视频项不接管指针：否则点播放条、拖进度条都会被当成翻页手势
        if (current?.kind === "video") return;

        /*
         * 单页内容也要接管：此时拖动无意义（只会让唯一画面晃一下再弹回），
         * 但**点击必须照旧**进大图 —— 大多数图片帖只有一张图。
         */
        const canDrag = total > 1 && phase !== "settle";

        event.currentTarget.setPointerCapture?.(event.pointerId);
        dragRef.current = {
          active: true,
          startX: event.clientX,
          startY: event.clientY,
          startPos: posRef.current,
          moved: false,
          locked: !canDrag,
        };
        lastRef.current = { x: event.clientX, t: event.timeStamp, vx: 0 };
        if (canDrag) setPhase("drag");
      }}
      onPointerMove={(event) => {
        const drag = dragRef.current;
        if (!drag.active) return;

        const dx = event.clientX - drag.startX;
        const dy = event.clientY - drag.startY;

        if (!drag.moved) {
          if (Math.abs(dx) < SWIPE_SLOP && Math.abs(dy) < SWIPE_SLOP) return;
          /*
           * 纵向为主 → 让给页面滚动。
           *
           * `locked`（单页 / 停靠途中按下）也要走这一步：不加就把「在视频
           * 或单图舞台上上下滑了一下」记成了点击，一松手就弹出大图。
           */
          if (Math.abs(dy) > Math.abs(dx)) {
            drag.active = false;
            if (!drag.locked) setPhase("none");
            return;
          }
          drag.moved = true;
        }

        // 停靠途中按下 / 单页：只当作潜在的点击，不跟手
        if (drag.locked) return;

        // 速度按最近两次采样的位移算（px/ms）
        const dt = event.timeStamp - lastRef.current.t;
        if (dt > 0) {
          const vx = (event.clientX - lastRef.current.x) / dt;
          // 轻量平滑：甩动速度抖动大，直接用最后一帧容易误判
          lastRef.current = {
            x: event.clientX,
            t: event.timeStamp,
            vx: lastRef.current.vx * 0.4 + vx * 0.6,
          };
        }

        const width = rootRef.current?.clientWidth ?? 0;
        if (width <= 0) return;
        // 手指往左（dx < 0）→ 看下一页 → pos 变大
        const next = clampPos(drag.startPos - dx / width);
        posRef.current = next;
        setPos(next);
      }}
      onPointerUp={(event) => {
        try {
          event.currentTarget.releasePointerCapture?.(event.pointerId);
        } catch {
          /* 已释放 */
        }
        endDrag(event.timeStamp);
      }}
      onPointerCancel={(event) => endDrag(event.timeStamp)}
    >
      {/*
       * 页面轨道：每项自己按 `d * 100%` 横移，所以「当前页 + 左右邻页」这
       * 三块拼起来正好是连续的一条带子。轨道本身不做位移 —— 位移分摊到
       * 每一项上，循环翻页时（邻页是同余的远端项）才不会错位。
       */}
      <div className="relative h-full w-full">
        {panes.map((pane) => {
          const active = Math.abs(pane.d) < 0.5;
          return (
            <div
              key={pane.key}
              className="absolute inset-0"
              data-pager-active={active ? "true" : undefined}
              style={{
                transform: `translate3d(${pane.d * 100}%, 0, 0)`,
                transition,
                // 非当前页不接受指针：它们只是滑进来的画面，不该拦点击
                pointerEvents: active ? "auto" : "none",
                visibility: Math.abs(pane.d) > 1.05 ? "hidden" : "visible",
              }}
              aria-hidden={!active}
            >
              {renderPane(pane.item, active)}
            </div>
          );
        })}

        {/*
         * 跳页时正在淡出的旧画面（见 `ghost`）。压在轨道之上、指针之下：
         * 它已经「不存在」了，不该拦任何点击。
         *
         * ⚠️ 层级要在底部圆点栏（`z-[1]`）**之下**：淡出的是一整块黑底舞台，
         * 压在圆点上面会连页码一起盖住，跳页瞬间控件跟着闪一下。
         */}
        {ghost ? (
          <div
            className="pointer-events-none absolute inset-0 z-0"
            style={{
              opacity: ghostOut ? 0 : 1,
              transition: `opacity ${SETTLE_MS}ms var(--lg-ease-standard)`,
            }}
            aria-hidden
          >
            {renderPane(ghost, false)}
          </div>
        ) : null}
      </div>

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
            disabled={!loop && index <= 0}
            onClick={(event) => {
              event.stopPropagation();
              goTo(loop ? index - 1 : Math.max(0, index - 1));
            }}
            onPointerDown={(event) => event.stopPropagation()}
            className="absolute left-1.5 top-1/2 inline-flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-full bg-black/45 text-white/90 transition-colors hover:bg-black/65 disabled:pointer-events-none disabled:opacity-30"
          >
            <ChevronLeftIcon size={16} />
          </button>
          <button
            type="button"
            aria-label={t("media_feed_page.next_item", "下一项")}
            disabled={!loop && index >= total - 1}
            onClick={(event) => {
              event.stopPropagation();
              goTo(loop ? index + 1 : Math.min(total - 1, index + 1));
            }}
            onPointerDown={(event) => event.stopPropagation()}
            className="absolute right-1.5 top-1/2 inline-flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-full bg-black/45 text-white/90 transition-colors hover:bg-black/65 disabled:pointer-events-none disabled:opacity-30"
          >
            <ChevronRightIcon size={16} />
          </button>
        </>
      ) : null}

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
                    goTo(i);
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
