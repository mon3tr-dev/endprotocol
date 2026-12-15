import { useEffect, useRef, useState } from "react";

/**
 * 互动按钮（点赞 / 收藏 / 关注）的点击反馈。
 *
 * # 为什么不用 `onAnimationEnd` 清标记
 *
 * 动画元素的父级随时可能因为列表更新而卸载，`animationend` 不一定来；一旦漏了
 * 这个事件，`phase` 就永远停在动画态上，下一次点击不会再触发（CSS 动画只在
 * 类名**变化**时重播，加一个已经存在的类名是空操作）。用定时器清标记不会漏。
 *
 * # 为什么光环用「序号 + key」而不是布尔
 *
 * 连点时希望每次都重播。布尔只能表达「有没有」，从 `true` 再点一次还是
 * `true`，类名没变、动画不重播。把序号拼进 `key` —— React 因 key 变化重建
 * 那个元素，动画必然从头开始。这是唯一能可靠重播同一个 CSS 动画的写法
 * （另一条路「移除类名 → 强制 reflow → 加回类名」在 React 里既丑又容易和
 * 并发渲染打架）。
 */
export type ActionPhase = "pop" | "unpop" | null;

/** `.lg-action-pop` 的时长（ms），必须与 `globals.css` 里的 `animation-duration` 一致 */
const POP_MS = 420;
/** `.lg-action-unpop` 的时长（ms） */
const UNPOP_MS = 280;

export function useActionFeedback(value: boolean): {
  /** 决定图标加哪个类名：`pop` 激活 / `unpop` 取消 / `null` 静止 */
  phase: ActionPhase;
  /** 每次**激活**自增，用作光环元素的 `key`（变化即重播动画） */
  burstKey: number;
} {
  const [phase, setPhase] = useState<ActionPhase>(null);
  const [burstKey, setBurstKey] = useState(0);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /**
   * 上一次看到的 `value`。
   *
   * 初值是 `null` 而不是 `value` —— 首次挂载是「把已有状态加载出来」，不是
   * 「用户点了一下」，不该播动画。若初值取 `value`，打开一条**已经点过赞**的
   * 帖子会先播一次点赞动画，看起来像刚被人点了一下。
   */
  const previousRef = useRef<boolean | null>(null);

  useEffect(() => {
    const previous = previousRef.current;
    previousRef.current = value;
    // 首次挂载 / 状态没变：不动
    if (previous === null || previous === value) return;

    if (timerRef.current) clearTimeout(timerRef.current);
    if (value) {
      setPhase("pop");
      setBurstKey((key) => key + 1);
      timerRef.current = setTimeout(() => setPhase(null), POP_MS);
    } else {
      setPhase("unpop");
      timerRef.current = setTimeout(() => setPhase(null), UNPOP_MS);
    }
  }, [value]);

  // 卸载时清掉未到点的定时器，免得在已卸载的组件上 setState
  useEffect(
    () => () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    },
    [],
  );

  return { phase, burstKey };
}

/**
 * 图标动画类名。
 *
 * `lg-action-icon` 常驻（提供 `inline-block` + `transform-origin`），
 * 动画类只在那一小段时间里挂着。
 */
export function actionIconClass(phase: ActionPhase): string {
  if (phase === "pop") return "lg-action-icon lg-action-pop";
  if (phase === "unpop") return "lg-action-icon lg-action-unpop";
  return "lg-action-icon";
}
