import { useLayoutEffect, useRef, useState } from "react";

/** 计算好的 FLIP `from` 变换。 */
interface FlipFrom {
  x: number;
  y: number;
  /** 非等比缩放：起点与目标的宽高比常常不同（卡片 cover vs 舞台 contain） */
  scaleX: number;
  scaleY: number;
}

/**
 * 共享元素打开动画（FLIP）。
 *
 * # 要解决什么
 *
 * 「点卡片 → 内容整窗打开」如果只是淡入，视线会丢掉「我是从哪张卡片进来的」
 * 这条线索 —— 满屏内容里用户得重新找位置。这里让目标元素从**被点击的那个
 * 矩形**出发（卡片封面 / 小头像），位移 + 缩放落到它在目标布局里的位置。
 *
 * # 为什么是 FLIP 而不是真的搬运 DOM
 *
 * 真正把卡片 DOM 搬进详情视图会打断两边的 React 树（卡片有 ref、有滚动容器、
 * 有缓存引用计数），代价远大于收益。FLIP 只算「起点与终点的差」，把差写进
 * `--flip-from-*` 变量，由 CSS 关键帧从该变量过渡到 identity ——
 * 元素自始至终在它该在的位置，只是**第一帧被画在起点**。
 *
 * # 起点由调用方在点击那一刻量
 *
 * `originRect` 必须是 `getBoundingClientRect()` 的**即时结果**：点击之后列表
 * 可能重排、卡片可能被滚走，事后再量就不准了。所以外层在 onClick 里量好，
 * 再随视图栈传给本 hook。
 *
 * # 没有起点时返回 `undefined`
 *
 * 连播切下一条、键盘直接打开等场景没有可参考的矩形 —— 此时返回 `undefined`，
 * 调用方退化成 `flip-in-fallback` 的轻量淡入，不能硬闪。
 *
 * @param active  是否处于「刚打开」状态（关掉时应传 `false` 以便下次重播）
 * @param originRect 起点矩形；`null` / `undefined` 表示没有起点
 */
export function useSharedElementFlip(
  active: boolean,
  originRect: DOMRect | null | undefined,
) {
  const [from, setFrom] = useState<FlipFrom | null>(null);
  /** 目标元素的 ref（挂到真正做动画的那个节点上） */
  const targetRef = useRef<HTMLElement | null>(null);
  /** 已经算过的起点 + 目标尺寸，用于避免重渲染反复重播 */
  const computedRef = useRef<string | null>(null);

  /**
   * 用 `useLayoutEffect`（不是 rAF / useEffect）：它在 DOM 挂载后、
   * **浏览器绘制前**同步跑完，此时目标元素已是最终布局，量到的尺寸准确；
   * 算完立刻 setState 触发同步重渲染 —— 第一帧画出来时 `--flip-from-*`
   * 已经是起点，不会先按默认位置闪一下再跳。
   */
  useLayoutEffect(() => {
    if (!active) {
      setFrom(null);
      computedRef.current = null;
      return;
    }
    const target = targetRef.current;
    const origin = originRect;
    // 没有起点或目标还没挂上 → 交给 CSS 的 fallback 关键帧
    if (!origin || !target) {
      setFrom(null);
      return;
    }

    const targetRect = target.getBoundingClientRect();
    // 零尺寸（display:none / 还没布局）会把 scale 算成 0/Infinity
    if (
      targetRect.width <= 0 ||
      targetRect.height <= 0 ||
      origin.width <= 0 ||
      origin.height <= 0
    ) {
      setFrom(null);
      return;
    }

    /*
     * 同一个「起点 + 目标尺寸」只算一次。
     *
     * 用字符串 key 而不是比较对象引用：`DOMRect` 每次 `getBoundingClientRect()`
     * 都是新对象，比引用永远不相等；而比数值又能让「列表滚动后重新打开」
     * 这种真正变了的情况重新触发。
     */
    const key = `${origin.left},${origin.top},${origin.width},${origin.height}|${targetRect.width},${targetRect.height}`;
    if (computedRef.current === key) return;
    computedRef.current = key;

    const scaleX = origin.width / targetRect.width;
    const scaleY = origin.height / targetRect.height;

    // 起始矩形中心 → 目标中心 的位移（都是视口坐标，可直接给 translate3d）
    const originCx = origin.left + origin.width / 2;
    const originCy = origin.top + origin.height / 2;
    const targetCx = targetRect.left + targetRect.width / 2;
    const targetCy = targetRect.top + targetRect.height / 2;

    setFrom({
      x: originCx - targetCx,
      y: originCy - targetCy,
      scaleX,
      scaleY,
    });
  }, [active, originRect]);

  /**
   * 结果写成内联 CSS 变量。
   *
   * 用变量而不是直接写 `transform`：`transform` 在多个组件里已被占用
   * （查看器的缩放/拖拽、卡片的 hover 位移），内联写死会互相覆盖。
   * 变量只被 `@keyframes` 读取，动画结束即失效（`animation-fill-mode: backwards`）。
   */
  const style = from
    ? ({
        "--flip-from-x": `${from.x}px`,
        "--flip-from-y": `${from.y}px`,
        "--flip-from-scale-x": String(from.scaleX),
        "--flip-from-scale-y": String(from.scaleY),
      } as React.CSSProperties)
    : undefined;

  return { targetRef, style, hasOrigin: Boolean(from) };
}
