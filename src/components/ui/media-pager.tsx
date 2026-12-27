import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { HlsVideo } from "@/components/ui/hls-video";
import { useCachedImage } from "@/hooks/useCachedImage";
import { useStageBackdrop } from "@/hooks/useStageBackdrop";
import {
  imageSize,
  preferredImageUrl,
  preferredVideoInfo,
  videoSize,
  type MediaItem,
} from "@/utils/feedMedia";
import { useTranslation } from "react-i18next";
import { ChevronLeftIcon, ChevronRightIcon, PlayIcon } from "@/components/ui/app-icon";
import type { FeedImage } from "@/types/feed";

/** 判定「点击」而非「滑动」的位移阈值（px） */
const SWIPE_SLOP = 8;
/**
 * 翻页淡入淡出的时长（ms），与 `transition` 里写的必须一致。
 *
 * 取 260ms（= `--lg-dur-base`）。早先这里是横向位移，得用 320ms 才不至于读成
 * 「被拽过去」；单纯的透明度过渡按 tokens 的淡入档走就够，再长就开始黏手。
 */
const SETTLE_MS = 260;
/** 甩动判定速度（px/ms）：超过它就不再只看落点，按甩动方向直接翻一页 */
const FLING_VX = 0.5;
/** 松手时至少拖过舞台宽度的这个比例才算「要翻页」 */
const ADVANCE_RATIO = 0.2;

/**
 * 一张 `object-contain` 图片**真正画出来**的那块矩形（屏幕坐标）。
 *
 * 图片现在撑满整个舞台（`h-full w-full object-contain`），它的**盒子**等于
 * 舞台，但画面只占其中一块：竖图左右留黑、横图上下留黑。查看器的展开动画
 * 要从「屏幕上看得见的那张图」长出来，用盒子矩形会让它从一个远大于画面的
 * 范围缩进来（小图尤其明显，像是凭空放大）。
 *
 * 等比内缩后的宽高比就是图本身的宽高比，所以拿到自然尺寸就能反算 —— 不需要
 * 额外的布局测量，也不会因 `devicePixelRatio` 出错。
 */
function paintedImageRect(image: HTMLImageElement): DOMRect | null {
  const box = image.getBoundingClientRect();
  if (!(box.width > 0) || !(box.height > 0)) return null;

  const naturalW = image.naturalWidth;
  const naturalH = image.naturalHeight;
  // 还没解码完（拿不到自然尺寸）：退回盒子矩形，总比不给起点强
  if (!(naturalW > 0) || !(naturalH > 0)) return box;

  const scale = Math.min(box.width / naturalW, box.height / naturalH);
  const width = naturalW * scale;
  const height = naturalH * scale;
  return new DOMRect(
    box.left + (box.width - width) / 2,
    box.top + (box.height - height) / 2,
    width,
    height,
  );
}

/**
 * 单张图片（走缓存）。
 *
 * # 适配策略
 *
 * 舞台尺寸由**容器**给定（详情弹窗里是固定的），图片用 `h-full w-full
 * object-contain` **撑满舞台再等比内缩**：
 *
 * - 受限的那一边**正好贴住舞台边缘**，另一边居中留黑 —— 也就是在不裁内容
 *   的前提下可能的最大尺寸：横图左右贴边、竖图上下贴边、方图四边贴边；
 * - 小图也会被放大到贴边（早先按自然尺寸居中，459×689 的图在 800px 高的
 *   舞台里只占三分之一，上下大片留白，读图体验很差）；
 * - **不同比例的图片不会改变舞台尺寸** —— 这正是「每条内容打开后弹窗一样大」
 *   的前提。旧实现让图片按自身比例撑高舞台、再用 `max-h` 封顶，结果是
 *   竖图帖和横图帖的弹窗高度差出一大截。
 *
 * 用它而不是 `object-cover`：`cover` 虽然四边都贴边，但要裁掉一部分画面，
 * 九宫格里被裁掉的可能正是细节。`contain` 只在一根轴上留黑边。
 *
 * 与 `ImageViewer` 用同一个 `useCachedImage` 的原因：直接把 CDN 原始 URL
 * 塞给 `<img>` 在部分 WebView 环境加载不出来（查看器曾因此「放大后一片黑」），
 * 而全站图片本来就该经 `download_image` 落盘缓存。两处必须一致。
 *
 * ⚠️ 这里**不做**任何跟手动画 —— 透明度由外层「页容器」整体负责（见
 * `renderPane`）。早先在这一层按 `dragDx * 0.22` 做视差，翻页时图片只挪
 * 一小段就整体换掉，看起来像「闪一下」；改成淡入淡出后这一层更该保持静止，
 * 只让透明度变化，画面本身不位移。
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
        <div className="h-6 w-6 animate-spin rounded-full border-2 border-[color:var(--stage-dot-off)] border-t-[color:var(--stage-fg-soft)]" />
        {/* 舞台底色随主题变化，只转圈会让人以为播放器挂了 —— 配一行字 */}
        <span className="text-[11px] font-medium text-[color:var(--stage-fg-muted)]">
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
        className="h-full w-full object-contain"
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
    /*
     * 不铺底色：外层页容器已经是一整块 `.lg-stage-mica`（不透明的 mica 底
     * + 边缘主题色），封面用 `object-contain` 留出的边它自己会透出来。
     */
    <div className="flex h-full w-full items-center justify-center">
      {cached.resolved ? (
        <img
          src={cached.resolved}
          alt={cover?.description || alt}
          draggable={false}
          decoding="async"
          className="h-full w-full object-contain"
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
   * 详情弹窗的视频连播用它自动切到队列里的下一条。注意与 `<video>` 的
   * `loop` 互斥：传了它就不再循环单条视频，否则 `ended` 事件根本不会发生。
   * （`MediaPager` 自己的媒体翻页始终首尾相接，与此无关。）
   */
  onVideoEnded?: () => void;
  /**
   * 当前舞台上的图片变化时通知父级（视频项 / 没有图片时为 null）。
   *
   * 详情页用它把「下载当前图片」的浮层按钮放在舞台角落：按钮在
   * `MediaPager` 外层，不需要知道内部翻页下标也能拿到当前这张图的原图地址。
   */
  onActiveImageChange?: (image: FeedImage | null) => void;
}

/**
 * 媒体翻页器：图片与视频**共用同一个舞台**，一次只显示一项。
 *
 * # 舞台由父容器决定（必须给高度）
 *
 * 本组件自己**不定高**：它 `h-full w-full` 铺满父元素。详情弹窗给的是一块
 * 固定尺寸的舞台，所以图片/视频/图文/纯文字各种内容打开后弹窗大小完全一致
 * —— 旧实现让媒体按自身比例撑高，弹窗高度随内容跳。
 *
 * 图片在舞台里**尽可能大**：`object-contain` 等比缩放到「正好有一边贴住
 * 舞台边缘」，另一边居中留黑（细节见 `PagerImage`）。不裁画面，也不留大片
 * 空白。
 *
 * # 翻页动画：连续位置模型 + 淡入淡出
 *
 * 翻页的**唯一真值**是连续位置 `pos`（单位是「第几项」，可以是 2.37），不是
 * 一个整数下标。每个可见项按自己与 `pos` 的差 `d = 该项位置 - pos` 算权重：
 * `d = 0` 时完全在台上，`|d| = 1` 时已经出画。画面本身**不位移**，于是
 * 「从哪边翻过来」不再需要判定，也就不存在滑错方向的问题。
 *
 * 权重怎么落到 `opacity` 上有个坑：相邻两页的 `|d|` 加起来正好是 1，看似
 * 直接各给 `1 - |d|` 就是互补的交叉淡出，实际不行 —— 正中时两边都是 0.5，
 * 叠在黑底上总覆盖率只有 0.75，每次翻页都会先暗一下再亮回来。所以把舞台当
 * 一摞纸：位于**后侧**的那张（`d ≤ 0`）恒为不透明垫底，位于前侧的（`d > 0`）
 * 按 `1 - d` 压在上面。底不透明 ⇒ 总覆盖率恒为 1，上层的权重正好就是「后一页
 * 占了多少」，等于按 `pos` 线性混合（细节见轨道 JSX）。
 *
 * 判据是 `d` 的**正负**，不是「谁离得最近」。停靠时 `pos` 是一步跳到目标整数
 * 的，只有不透明度在过渡；要是拿「最近的那张」当底，跳页瞬间新页恰好成了最
 * 近的一张，它的不透明度还得从 0 动画到 1，两层于是同时变 —— 又退回上面那个
 * 0.75 的下陷。
 *
 * 于是几种操作天然是同一套动画：
 *
 * - **拖动**：`pos` 跟着手指实时变化，当前页随手指变淡、邻页随之变浓，1:1 跟手；
 * - **松手**：把 `pos` 动画到目标整数（松手前给 `transition`），落点由位移
 *   与甩动速度共同决定；
 * - **箭头**：同样只是「把 `pos` 动画到相邻整数」，天然就是一次淡入淡出；
 * - **圆点**：跨多页时中间几页根本没渲染，「淡出旧的、淡入新的」已经够用，
 *   另外再叠一层旧画面压在上面淡掉，见 `ghost`。
 *
 * 早先只有整数 `index`：拖动时给图片加一点 `dragDx * 0.22` 的视差，松手直接
 * 改下标 —— 画面只在原地蹭了一下就整体换掉，没有过程。中途还试过整页横移，
 * 但在循环翻页下「往哪边滑」要额外判定（两项图集里左右邻页是同一张），
 * 容易做反；淡入淡出没有这个问题。
 *
 * # 无限循环与「虚拟位置」
 *
 * **始终首尾相接**：最后一张再往后就是第一张，第一张再往前就是最后一张
 * （两项也一样）。不能用 0..n-1 的下标直接算距离：从第 1 张往回滑，邻页是
 * 最后一张，它的下标是 n-1，按差值摆位会跑到屏幕外几屏远。所以每项的实际
 * 位置取**与 `pos` 同余的最近整数**（`nearestCongruent`），`pos` 本身也就
 * 允许取任意整数（越滑越大），不需要做取模归一，也不用在两端垫假页。
 *
 * # 只渲染窗口内的项
 *
 * 只在 `|d| < 1.2` 的项才渲染（最多三项）。全部渲染会把九宫格里的原图一次
 * 全下载下来；而窗口渲染顺带解决了「翻到下一张时它还没加载」——邻页在淡入
 * 之前就已经在下载了。`|d| ≥ 1` 的项不透明度已经是 0，多出来的 0.2 是给
 * 拖动中途缓冲的余量（手指拉到一半停住时，邻页得已经在那儿了）。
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
  onActiveImageChange,
}: MediaPagerProps) {
  const { t } = useTranslation();
  const total = items.length;
  const activeImageChangeRef = useRef(onActiveImageChange);
  activeImageChangeRef.current = onActiveImageChange;

  const rootRef = useRef<HTMLDivElement | null>(null);

  /**
   * 连续位置（见组件注释的「虚拟位置」）。
   *
   * 初始直接落在 `initialIndex`，之后只 ±1 地增减，不做归一 —— 数值变大
   * 无害，`nearestCongruent` 会把它折回最近的同余位置。
   */
  const [pos, setPos] = useState(initialIndex);
  const posRef = useRef(initialIndex);
  /** `none` = 静止（不加过渡）；`drag` = 跟手；`settle` = 正在淡入淡出 */
  const [phase, setPhase] = useState<"none" | "drag" | "settle">("none");

  /**
   * 跨多页跳转时留在屏幕上淡出的**上一项**。
   *
   * 窗口渲染只保证当前页前后一屏内的画面在。点圆点从第 1 张直接跳到第 6 张时，
   * 中间那几张根本没渲染，新页是「凭空出现」的。叠一张旧画面压在上面淡掉，
   * 这一次跳转就有来处了。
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
     * 这次按下不接管翻页（单页图集，没有下一页可翻）。
     *
     * 但仍然当「点击」处理，否则顺手动一下就会丢掉一次开大图的机会。
     * 淡入淡出没有「视觉位置」可言，停靠途中按下也就无从接着画面继续跟手，
     * 一律按 locked 处理：当点击（若它没动）或直接等它淡完。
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
   * 与 `index` 同余、且离 `ref` 最近的整数位置 —— 也就是「这一项此刻在哪一格」。
   *
   * 首尾相接时不能用 0..n-1 的下标直接算距离：从第 1 张往前翻，邻页是最后一张，
   * 它的下标是 n-1，按差值算会跑到好几屏以外。所以位置允许取任意整数，
   * 取**最近的同余值**即可（`pos` 也就不用取模归一）。
   *
   * 这点距离在淡入淡出里只用来算不透明度（`|d|`），而两项图集里那一项落在
   * 前侧还是后侧，`|d|` 完全一样 —— 因此不需要再按翻页方向挑边。
   */
  const nearestCongruent = useCallback(
    (target: number, ref: number) => {
      if (total <= 0) return target;
      const k = (ref - target) / total;
      return target + Math.round(k) * total;
    },
    [total],
  );

  /** 当前显示的是第几项（静止时才有意义） */
  const index = wrap(Math.round(pos));
  const current = items[index];

  useEffect(() => {
    activeImageChangeRef.current?.(
      current?.kind === "image" ? current.image : null,
    );
  }, [current]);

  /**
   * 把 `pos` 平滑地挪到 `target`（同余的最近位置）。
   *
   * 箭头、圆点、松手都用它 —— 三种操作只是「目标位置」的来源不同。
   *
   * 跨度超过一屏（点圆点跳远）时另外压一层旧画面淡掉：中间那几页没渲染，
   * 新页会凭空出现（见 `ghost`）。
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
        // 新页直接落位（不参与那一次过渡），靠叠在上面的旧画面淡掉来收尾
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
        /*
         * 原地按了一下没动。正常就是「点击」；只有一种例外：`pos` 停在两页
         * 之间（比如 1.4，上一次拖动被中途打断），画面正在半淡半显，得先
         * 淡到最近的一页 —— 这时既不能当点击（用户并不是在点图），也不能
         * 就这么停着。
         */
        const settled = Math.round(posRef.current);
        if (Math.abs(posRef.current - settled) > 0.001) {
          goTo(settled);
          return;
        }

        // 未滑动 = 点击。只有图片项进查看器；视频项交给播放器自己的控件
        setPhase("none");
        if (current?.kind === "image") {
          /*
           * 量「屏幕上真正显示的那张图」的矩形，作为查看器入场动画的起点。
           *
           * 图片盒子是满舞台的，画面只占其中一块（见 `paintedImageRect`），
           * 所以不能直接用 `getBoundingClientRect()` 的结果。
           *
           * ⚠️ 必须限定在**当前页**里找：翻页窗口会同时渲染前后邻页，而它们
           * 按 `|d|` 降序排、当前页在 DOM 最后，直接 `querySelector("img")`
           * 拿到的是邻页那张图，展开动画会从屏幕外的错误位置缩过来。
           */
          const image = rootRef.current
            ?.querySelector<HTMLElement>('[data-pager-active="true"]')
            ?.querySelector<HTMLImageElement>("img");
          const originRect = image ? paintedImageRect(image) : null;
          onOpenImage(current.imageIndex, originRect);
        }
        return;
      }

      /*
       * 单页图集里横向划了一下：没有下一页可翻，不该触发任何动画。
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
       * 直接给相邻位置，不需要夹边界：首尾相接，越过去就是绕到另一头。
       * 用 `goTo` 而不是 `setPos`，这样跟手时的一点点零头也会平滑淡到整数。
       */
      goTo(target);
    },
    [current, goTo, onOpenImage, wrap],
  );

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

  /**
   * 当前页的透明度过渡：只有淡入淡出时才挂过渡，跟手时必须逐帧直给，
   * 否则 `pos` 每变一点都去起一段动画，手指会明显脱节。
   */
  const transition =
    phase === "settle" ? `opacity ${SETTLE_MS}ms var(--lg-ease-standard)` : "none";

  /**
   * 舞台底色：从**当前项**的边缘提色，得出近黑/近白的底 + 一层微弱主题色
   * （见 `hooks/useStageBackdrop` 与 `utils/imageTheme`）。
   *
   * 图片取 `preferredImageUrl`（与 `PagerImage` 同一档位），视频取封面 ——
   * 抽色只需要「这块画面大概什么颜色」，封面就够，没必要等视频解码。
   *
   * 只跟 `index` 走、不给窗口里的前后页各算一份：舞台只有一种底色，三种
   * 底色随翻页互相切换会比原来的纯黑更晃眼。
   *
   * 视频项强制近黑底（`forceDark`）：播放器画面外框本身是黑的，留边近白
   * 会在边界留一圈亮边；浮层的白字也需要暗底。
   */
  const stageBackdrop = useStageBackdrop(
    current
      ? current.kind === "image"
        ? preferredImageUrl(current.image)
        : (current.video.cover ? preferredImageUrl(current.video.cover) : "") ||
          preferredVideoInfo(current.video)?.url
      : undefined,
    rootRef,
    current?.kind === "video",
  );

  /**
   * 窗口内要渲染的项。
   *
   * 每项取离 `pos` 最近的同余整数位置，`|d|` 就是它在淡入淡出里的「距离」。
   * `|d| ≥ 1.2` 不渲染 —— 那时早已完全透明，留着只会多下载图片、多挂解码器。
   *
   * 这里**不排序**：绘制顺序在 JSX 里按 `d` 定（见那里的注释）。
   */
  const panes = items
    .map((item, itemIndex) => {
      const itemPos = nearestCongruent(itemIndex, pos);
      const d = itemPos - pos;
      /*
       * key 用 `item.key` 而不是位置：位置会随着绕圈变（同一项从 -0.9
       * 变成 +1.1），拿位置当 key 会在边界上把整块画面卸载重建一次。
       * 每项在任一时刻只有一个同余位置，所以 item.key 本来就唯一。
       */
      return { item, itemIndex, d, key: `${item.key}` };
    })
    .filter((pane) => Math.abs(pane.d) < 1.2);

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
     * 所以横屏视频在竖长舞台上会上下留边，而不是被裁掉）。
     *
     * 这一层**不铺底色**：比例框之外的区域交给外层 `.lg-stage-mica`
     * （近黑/近白 + 视频封面的边缘主题色），框内由 `HlsVideo` 自己铺黑 ——
     * 播放器内部的留边用纯黑是各家播放器的通行做法，不必染色。
     */
    return (
      <div
        className="h-full w-full overflow-hidden"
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
      /*
       * 底色走 `.lg-stage-mica`（近黑/近白 + 边缘主题色），不再是 `bg-black/85`：
       * 纯黑留边在深色图上分不出画面与背景，在亮图上又像垫了块黑板。
       * 颜色由 `useStageBackdrop` 给，见该 hook 与 utils/imageTheme。
       */
      className="lg-stage-mica relative h-full w-full select-none overflow-hidden"
      style={{ touchAction: "pan-y", ...stageBackdrop }}
      onPointerDown={(event) => {
        if (event.button !== 0 && event.pointerType === "mouse") return;
        // 视频项不接管指针：否则点播放条、拖进度条都会被当成翻页手势
        if (current?.kind === "video") return;

        /*
         * 单页内容也要接管：此时拖动无意义（只会让唯一画面变淡一下再回来），
         * 但**点击必须照旧**进大图 —— 大多数图片帖只有一张图。
         */
        const canDrag = total > 1;

        /*
         * 淡入淡出进行到一半又按下：让这段过渡**就此结束**，从终点接着跟手。
         *
         * 位移时代还能靠 `getComputedStyle` 反解出「画面此刻在哪」并把跟手接上，
         * 透明度没有这样的反解：两页都在插值，`posRef` 里早就是终点值。所以
         * 这里直接撤掉过渡（`phase` 转 `drag` 后 `transition` 变成 `none`），
         * 画面一步到位落到终点，然后正常跟手 —— 视觉上就是「这次翻页立刻停住」。
         */
        if (canDrag && phase === "settle") clearSettleTimer();

        const startPos = posRef.current;

        event.currentTarget.setPointerCapture?.(event.pointerId);
        dragRef.current = {
          active: true,
          startX: event.clientX,
          startY: event.clientY,
          startPos,
          moved: false,
          locked: !canDrag,
        };
        posRef.current = startPos;
        setPos(startPos);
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
           * `locked`（单页图集）也要走这一步：不加就把「在单图舞台上上下滑了
           * 一下」记成了点击，一松手就弹出大图。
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
        /*
         * 手指往左（dx < 0）→ 看下一页 → pos 变大。
         *
         * 这里**不夹取范围**：首尾相接，越过去就是绕到另一头，
         * 所以第一张再往右滑、最后一张再往左滑都有画面跟上，不会顶住不动。
         */
        const next = drag.startPos - dx / width;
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
       * 页面轨道：所有页都**叠在同一块舞台**上，谁显谁隐只由不透明度决定
       * （见组件注释的「连续位置模型」）。轨道本身不位移、不裁切。
       */}
      <div className="relative h-full w-full">
        {/*
         * 按 `d` 升序排：后侧（`d ≤ 0`）的先画，因此垫在底下当不透明底；
         * 前侧（`d > 0`）的后画，按权重压在上面淡入。
         *
         * 判据是 `d` 的正负而不是「谁离得最近」：停靠时 `pos` 是一步跳到目标
         * 整数的，若按距离选底，跳页瞬间新页恰好最近，它的不透明度还得从 0
         * 动画到 1，两层同时变就退回 0.75 的下陷了（见组件注释）。
         */}
        {panes
          .slice()
          .sort((a, b) => a.d - b.d)
          .map((pane) => {
            const active = Math.abs(pane.d) < 0.5;
            return (
              <div
                key={pane.key}
                /*
                 * 每页都是**完整的一帧**（画面 + 留边），底色必须是同一块
                 * `.lg-stage-mica`：轨道上层用 `object-contain` 留出的边是
                 * 透明的，静止时底下那一页会从这些边里透出来，比例一换就能
                 * 看到两层画面错位。所以这里不能省底色，只能跟着舞台换成
                 * 同一块 mica 底（同一组 CSS 变量，颜色完全一致）。
                 */
                className="lg-stage-mica absolute inset-0"
                data-pager-active={active ? "true" : undefined}
                style={{
                  /*
                   * 淡入淡出的权重：后侧恒 1 当底，前侧 `1 - d`。
                   *
                   * 直接把两条权重都交给 `opacity` 是不行的：相邻两页的 `|d|`
                   * 加起来是 1，正中的瞬间两边都是 0.5，叠到黑底上总覆盖率只有
                   * 0.75 —— 每次翻页画面会先暗下去再亮回来。
                   *
                   * 底不透明 ⇒ 总覆盖率恒为 1；上层权重正好是「后一页占了多少」，
                   * 等于按 `pos` 线性混合。`d` 跨过 0 时换底，此刻两层都是 1，
                   * 接得上。
                   *
                   * `bg-black` 不能省：每页得是**完整的一帧**（画面 + 黑边），
                   * 否则图片用 `object-contain` 留下的黑边是透明的，静止时垫在
                   * 底下的上一页会从这些黑边里透出来，比例一换就能看到。
                   */
                  opacity: pane.d <= 0 ? 1 : Math.max(0, 1 - pane.d),
                  transition,
                  // 非当前页不接受指针：它们只是淡入的画面，不该拦点击
                  pointerEvents: active ? "auto" : "none",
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
        <span className="pointer-events-none absolute right-2 top-2 inline-flex items-center gap-1 rounded-md bg-[color:var(--stage-chip-bg)] px-1.5 py-0.5 text-[10px] font-semibold leading-none text-[color:var(--stage-fg)]">
          {current?.kind === "video" ? <PlayIcon size={10} /> : null}
          {index + 1} / {total}
        </span>
      ) : null}

      {/*
        左右翻页（多媒体时），图标一律 morphicons。

        永远可点、永不禁用：首尾相接，在第一张点「上一项」就是翻到最后一张。
      */}
      {!hideChrome && total > 1 ? (
        <>
          <button
            type="button"
            aria-label={t("media_feed_page.prev_item", "上一项")}
            onClick={(event) => {
              event.stopPropagation();
              goTo(index - 1);
            }}
            onPointerDown={(event) => event.stopPropagation()}
            className="absolute left-1.5 top-1/2 inline-flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-full bg-[color:var(--stage-arrow-bg)] text-[color:var(--stage-fg-soft)] transition-colors hover:bg-[color:var(--stage-arrow-bg-hover)]"
          >
            <ChevronLeftIcon size={16} />
          </button>
          <button
            type="button"
            aria-label={t("media_feed_page.next_item", "下一项")}
            onClick={(event) => {
              event.stopPropagation();
              goTo(index + 1);
            }}
            onPointerDown={(event) => event.stopPropagation()}
            className="absolute right-1.5 top-1/2 inline-flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-full bg-[color:var(--stage-arrow-bg)] text-[color:var(--stage-fg-soft)] transition-colors hover:bg-[color:var(--stage-arrow-bg-hover)]"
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
            /*
             * 底部压暗层的颜色同样跟着舞台走：浅色主题下舞台是近白的，
             * 一条黑色渐变会变成一道突兀的裂缝，改用白纱。
             */
            "pointer-events-none absolute inset-x-0 z-[1] flex items-center gap-2 px-2 pb-1.5 pt-8",
            "[background-image:linear-gradient(to_top,var(--stage-scrim-from),var(--stage-scrim-via),transparent)]",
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
                      ? "h-1.5 w-4 rounded-full bg-[color:var(--stage-fg)] transition-all duration-300"
                      : "h-1.5 w-1.5 rounded-full bg-[color:var(--stage-dot-off)] transition-all duration-300"
                  }
                />
              ))}
            </div>
          ) : (
            <span className="flex-1" />
          )}

          {current?.kind === "video" ? (
            <span className="flex shrink-0 items-center gap-2 text-[11px] text-[color:var(--stage-fg-muted)]">
              <span className="inline-flex items-center gap-1 font-semibold text-[color:var(--stage-fg)]">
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
