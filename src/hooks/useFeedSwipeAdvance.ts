import { useCallback, useEffect, useRef, useState } from "react";

/**
 * 视频帖「上滑 / 向下滚滚轮 → 下一条」的联播手势。
 *
 * # 交互契约
 *
 * - **上滑**（指针向上拖）跟手：媒体舞台跟着往上走，下一条的预览从底部顶上来；
 * - 松手时**没滑过一半** → 带阻尼地弹回原位（回弹会接上松手那一刻的速度，
 *   所以快速一划也会先继续走一段再被拉回来）；
 * - **滑过一半** → 判定切到下一条，舞台继续**加速甩出**，下一条正好落到 0；
 * - **甩动**（松手速度 ≥ `FLING_VELOCITY`）时即便不足一半也切 —— 这是
 *   「快速一划」和「拖到一半又放开」的分界；
 * - **滚轮向下**累积位移，停下 `WHEEL_SETTLE_MS` 后按同样的「过半」规则裁决。
 * - 往下拖 / 往上滚：详情里没有上一条，只给一点阻尼反馈，不切条。
 *
 * # 为什么位移写在 CSS 变量上而不是 React state
 *
 * 拖动期间每帧都要改位移。走 `setState` 会把整个详情视图（评论列表、输入框、
 * 播放器壳）按 60fps 重渲染。这里只在手势面元素上写 `--feed-swipe-y`，
 * 当前层与「下一条」预览层各自用 `transform: translate3d(…)` 消费它 ——
 * 一次样式计算，零 React 渲染（`dragging` 只在起手/收手时变一次）。
 *
 * # 为什么用弹簧而不是 CSS transition
 *
 * 松手那一刻手上有速度。`transition` 只能从 0 速度起步，会先「顿一下」再动；
 * 弹簧把速度当初始条件接力，回弹时还会自然越过零点再回来（`SNAP_SPRING`
 * 略欠阻尼，过冲几像素），这就是「加速度动画」的观感来源。
 * 提交用的是过阻尼参数，保证**不越过** `-height`（越界会露出舞台底色）。
 */

/** 手势位移写在手势面元素上的 CSS 变量名。 */
export const FEED_SWIPE_VAR = "--feed-swipe-y";

/** 判定「滑动」而不是「点击」的位移阈值（px）。 */
const DRAG_SLOP = 8;

/** 提交比例：越过舞台高度的这个比例就切下一条，没到就回弹。 */
export const SWIPE_COMMIT_RATIO = 0.5;

/** 甩动速度阈值（px/s，向上为正）：够快就不必真的拖过一半。 */
const FLING_VELOCITY = 620;

/** 甩动提交也要有最小位移，避免「原地一哆嗦」就跳条。 */
const FLING_MIN_RATIO = 0.12;

/** 往下拖（详情里没有上一条）时的阻尼：只给一点反馈，不允许反向切换。 */
const BACK_RESISTANCE = 0.26;

/** 拖过一整屏之后的强阻尼。 */
const EDGE_RESISTANCE = 0.12;

/** 滚轮累积位移的缩放（Chromium 一个 notch ≈ 100px）。 */
const WHEEL_GAIN = 1.2;

/** 滚轮停下多久后判定「提交 / 回弹」（ms）。 */
const WHEEL_SETTLE_MS = 150;

/** 回弹弹簧：略欠阻尼（ζ≈0.92），末端有一次很轻的回弹。 */
const SNAP_SPRING = { stiffness: 170, damping: 24 };

/** 甩出弹簧：过阻尼（ζ≈1.16），到位即停、不越过 `-height`。 */
const FLY_SPRING = { stiffness: 300, damping: 40 };

/** 松手前静止超过这个时间就认为「停在原地松手」，速度归零。 */
const VELOCITY_STALE_MS = 120;

type Phase = "idle" | "drag" | "settle";

interface Spring {
  stiffness: number;
  damping: number;
}

export interface FeedSwipeAdvanceOptions {
  /** 手势是否生效（非视频 / 没有下一条 / 评论面板展开 → false） */
  enabled: boolean;
  /** 裁决通过：切到下一条 */
  onAdvance: () => void;
}

export interface FeedSwipeAdvanceApi {
  /** 挂到**手势面**（整块媒体舞台）上：位移变量与原生监听都绑在这里 */
  setRoot: (element: HTMLElement | null) => void;
  /** 是否正在跟手（拖动或滚轮累积中） */
  dragging: boolean;
  /** 立即归位（换内容 / 手势关闭时） */
  reset: () => void;
}

/** 带阻尼的位移：正常段 1:1 跟手，反向与超界段压扁。 */
function boundOffset(raw: number, height: number): number {
  if (height <= 0) return 0;
  if (raw > 0) return raw * BACK_RESISTANCE;
  if (raw >= -height) return raw;
  return -(height + (-raw - height) * EDGE_RESISTANCE);
}

export function useFeedSwipeAdvance({
  enabled,
  onAdvance,
}: FeedSwipeAdvanceOptions): FeedSwipeAdvanceApi {
  const rootRef = useRef<HTMLElement | null>(null);
  const [dragging, setDragging] = useState(false);

  /** 逻辑位移（px，向上为负）。展示位移 = `boundOffset(逻辑位移)` */
  const positionRef = useRef(0);
  /** 最近一次纵向速度（px/s，向上为负） */
  const velocityRef = useRef(0);
  const phaseRef = useRef<Phase>("idle");

  const rafRef = useRef<number | null>(null);
  const wheelTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mountedRef = useRef(true);

  const pointerRef = useRef<{
    id: number;
    x: number;
    y: number;
    lastY: number;
    lastT: number;
    /** 起手时已有的位移（可能正在回弹途中被打断） */
    startOffset: number;
    dragging: boolean;
  } | null>(null);

  /** 拖完一次后短时间内吞掉紧随其后的 click（否则松手会顺手暂停视频） */
  const suppressClickRef = useRef<((event: MouseEvent) => void) | null>(null);

  const enabledRef = useRef(enabled);
  const onAdvanceRef = useRef(onAdvance);
  enabledRef.current = enabled;
  onAdvanceRef.current = onAdvance;

  /** 处理器互相引用（pointerdown 要注册它们，它们又要能反注册自己）→ 走 ref 中转 */
  const onPointerMoveRef = useRef<(event: PointerEvent) => void>(() => {});
  const onPointerUpRef = useRef<(event: PointerEvent) => void>(() => {});

  const apply = useCallback((value: number) => {
    rootRef.current?.style.setProperty(FEED_SWIPE_VAR, `${value}px`);
  }, []);

  const stopAnimation = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
  }, []);

  const detachWindow = useCallback(() => {
    /*
     * 第三个参数只需 capture 一致（这里都是默认的冒泡阶段）——
     * `passive` 不参与匹配，所以注册时给的 `{ passive: false }` 不必在移除时重复。
     */
    window.removeEventListener("pointermove", onPointerMoveRef.current);
    window.removeEventListener("pointerup", onPointerUpRef.current);
    window.removeEventListener("pointercancel", onPointerUpRef.current);
  }, []);

  const reset = useCallback(() => {
    stopAnimation();
    if (wheelTimerRef.current) {
      clearTimeout(wheelTimerRef.current);
      wheelTimerRef.current = null;
    }
    // 指针还按着（面板被展开等）时也要把 window 上的临时监听摘掉
    detachWindow();
    pointerRef.current = null;
    positionRef.current = 0;
    velocityRef.current = 0;
    phaseRef.current = "idle";
    setDragging(false);
    apply(0);
  }, [apply, detachWindow, stopAnimation]);

  /**
   * 阻尼弹簧：把位移从**当前值 + 当前速度**收敛到 `target`。
   *
   * 半步积分两遍而不是一大步：刚度高时（`FLY_SPRING`）一大步会过冲甚至发散。
   * `dt` 也夹到 1/30 秒 —— 切走再切回来时 `performance.now()` 的差值可能是几秒，
   * 直接积分会把位移甩到天上去。
   */
  const springTo = useCallback(
    (
      target: number,
      spring: Spring,
      options: { onDone?: () => void; clampToTarget?: boolean } = {},
    ) => {
      stopAnimation();
      phaseRef.current = "settle";

      const height = rootRef.current?.clientHeight ?? 0;
      const reduceMotion =
        typeof window !== "undefined" &&
        typeof window.matchMedia === "function" &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches;

      let x = positionRef.current;
      let v = velocityRef.current;

      const finish = () => {
        stopAnimation();
        positionRef.current = target;
        velocityRef.current = 0;
        apply(boundOffset(target, height));
        phaseRef.current = "idle";
        options.onDone?.();
      };

      // 系统里关了动画：不做弹簧，直接到位（否则与「减少动效」的意图打架）
      if (reduceMotion || height <= 0) {
        finish();
        return;
      }

      let last = performance.now();
      const step = (now: number) => {
        const dt = Math.min(Math.max((now - last) / 1000, 0), 1 / 30);
        last = now;

        for (let i = 0; i < 2; i += 1) {
          const half = dt / 2;
          const acceleration = -spring.stiffness * (x - target) - spring.damping * v;
          v += acceleration * half;
          x += v * half;
        }
        // 甩出不允许越过目标：越过会露出舞台底色
        if (options.clampToTarget && target < 0 && x < target) {
          x = target;
          v = 0;
        }

        positionRef.current = x;
        velocityRef.current = v;
        apply(boundOffset(x, height));

        if (Math.abs(x - target) < 0.5 && Math.abs(v) < 8) {
          finish();
          return;
        }
        rafRef.current = requestAnimationFrame(step);
      };
      rafRef.current = requestAnimationFrame(step);
    },
    [apply, stopAnimation],
  );

  /** 松手 / 滚轮停下后的裁决：过半（或甩得够快）就切，否则回弹。 */
  const decide = useCallback(() => {
    if (phaseRef.current === "settle") return;
    if (wheelTimerRef.current) {
      clearTimeout(wheelTimerRef.current);
      wheelTimerRef.current = null;
    }
    const height = rootRef.current?.clientHeight ?? 0;
    if (height <= 0) {
      reset();
      return;
    }

    const progress = -positionRef.current / height;
    const upSpeed = -velocityRef.current;
    const commit =
      progress >= SWIPE_COMMIT_RATIO ||
      (upSpeed >= FLING_VELOCITY && progress >= FLING_MIN_RATIO);

    if (!commit) {
      setDragging(false);
      springTo(0, SNAP_SPRING);
      return;
    }

    // 甩出去：舞台滑到 `-height`，正好让「下一条」的预览层落到 0
    springTo(-height, FLY_SPRING, {
      clampToTarget: true,
      onDone: () => {
        // 到这一刻「下一条」才是当前条，收掉「跟手中」的标记（预览层恢复常态亮度）
        setDragging(false);
        onAdvanceRef.current();
        /*
         * 兜底：外层理应把内容换成下一条（本实例随之卸载）。万一没换
         * （外层拒绝 / 队列已被重置），别把画面永远停在「下一条的封面」上。
         */
        window.setTimeout(() => {
          if (!mountedRef.current) return;
          if (positionRef.current <= -height + 1) reset();
        }, 0);
      },
    });
  }, [reset, springTo]);

  /**
   * 拖完一次后吞掉紧随其后的 click。
   *
   * 浏览器在 `pointerup` 之后仍会补一个 `click`（起手与松手同在一个元素上时），
   * 而画面点击被 `HlsVideo` 当作「暂停 / 播放」—— 拖动一次就顺手把视频停了，
   * 这是最容易被误当成 bug 的观感问题。
   *
   * 只吞**落在手势面内部**的 click：350ms 内用户真去点右侧点赞/返回键，
   * 那是另一回事，不能被顺手吃掉。
   */
  const suppressNextClick = useCallback(() => {
    if (suppressClickRef.current) return;
    const handler = (event: MouseEvent) => {
      const root = rootRef.current;
      const target = event.target;
      if (!root || !(target instanceof Node) || !root.contains(target)) return;
      event.stopPropagation();
      event.preventDefault();
    };
    suppressClickRef.current = handler;
    window.addEventListener("click", handler, true);
    window.setTimeout(() => {
      window.removeEventListener("click", handler, true);
      suppressClickRef.current = null;
    }, 350);
  }, []);

  const endPointer = useCallback(() => {
    const pointer = pointerRef.current;
    pointerRef.current = null;
    detachWindow();
    if (pointer?.dragging) setDragging(false);
  }, [detachWindow]);

  const onPointerMove = useCallback(
    (event: PointerEvent) => {
      const pointer = pointerRef.current;
      if (!pointer || event.pointerId !== pointer.id) return;
      const height = rootRef.current?.clientHeight ?? 0;
      if (height <= 0) return;

      const dy = event.clientY - pointer.y;
      const dx = event.clientX - pointer.x;

      if (!pointer.dragging) {
        if (Math.abs(dy) < DRAG_SLOP) return;
        // 横向为主 → 这不是本手势（别抢播放器进度条那一类的拖动）
        if (Math.abs(dx) > Math.abs(dy)) {
          endPointer();
          return;
        }
        pointer.dragging = true;
        phaseRef.current = "drag";
        setDragging(true);
      }

      if (event.cancelable) event.preventDefault();

      const now = performance.now();
      const deltaMs = now - pointer.lastT;
      if (deltaMs > 0) {
        const instant = ((event.clientY - pointer.lastY) / deltaMs) * 1000;
        // 指数平滑：瞬时值抖得厉害，直接拿来判「甩没甩」会误判
        velocityRef.current = velocityRef.current * 0.35 + instant * 0.65;
      }
      pointer.lastY = event.clientY;
      pointer.lastT = now;

      // 逻辑位移 = 起手位移 + 拖动距离（不预先夹阻尼，回拖时才能原路返回）
      const logical = Math.max(-height, pointer.startOffset + dy);
      positionRef.current = logical;
      apply(boundOffset(logical, height));
    },
    [apply, endPointer],
  );

  const onPointerUp = useCallback(
    (event: PointerEvent) => {
      const pointer = pointerRef.current;
      if (!pointer || event.pointerId !== pointer.id) return;
      const dragged = pointer.dragging;
      // 松手前已经停住 → 没有甩动动量，别让上一次的速度残留
      if (performance.now() - pointer.lastT > VELOCITY_STALE_MS) {
        velocityRef.current = 0;
      }
      endPointer();
      if (!dragged) return;
      suppressNextClick();
      decide();
    },
    [decide, endPointer, suppressNextClick],
  );

  onPointerMoveRef.current = onPointerMove;
  onPointerUpRef.current = onPointerUp;

  /** 手势面：从播放器控件（进度条 / 按钮 / 输入框）起手的不算滑动 */
  const isFromControl = useCallback((target: EventTarget | null) => {
    const element = target instanceof Element ? target : null;
    if (!element) return false;
    return Boolean(
      element.closest(
        "input, button, textarea, select, a, [role='slider'], [contenteditable='true']",
      ),
    );
  }, []);

  const onPointerDown = useCallback(
    (event: PointerEvent) => {
      if (!enabledRef.current) return;
      // 全屏播放时舞台被提到 top layer，位移看不见却仍会切条 —— 一律不接管
      if (typeof document !== "undefined" && document.fullscreenElement) return;
      if (event.pointerType === "mouse" && event.button !== 0) return;
      if (isFromControl(event.target)) return;
      // 回弹途中再次起手：接住动画，位移留在当前位置
      if (phaseRef.current === "settle") stopAnimation();
      phaseRef.current = "idle";

      pointerRef.current = {
        id: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        lastY: event.clientY,
        lastT: performance.now(),
        // 回弹还没停就再次起手：位移从当前位置接上，不要跳回 0
        startOffset: positionRef.current,
        dragging: false,
      };
      window.addEventListener("pointermove", onPointerMoveRef.current, {
        passive: false,
      });
      window.addEventListener("pointerup", onPointerUpRef.current);
      window.addEventListener("pointercancel", onPointerUpRef.current);
    },
    [isFromControl],
  );

  const onWheel = useCallback(
    (event: WheelEvent) => {
      // 全屏播放时手势不生效：舞台被提到 top layer，位移没有意义
      if (typeof document !== "undefined" && document.fullscreenElement) return;
      if (phaseRef.current === "settle") return;

      const height = rootRef.current?.clientHeight ?? 0;
      if (height <= 0) return;
      /*
       * 手势没启用（没有下一条 / 评论面板展开）时**不拦截滚轮**：
       * 这时舞台上的滚轮该干什么干什么，不能因为挂了监听就把它吃掉。
       */
      if (!enabledRef.current) return;
      if (event.ctrlKey) return; // 触控板捏合 = 缩放，不是滚动
      // 视频舞台上滚轮不滚动别的东西：这个视图本来也没有可滚内容
      event.preventDefault();

      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? height : 1;
      // 向下滚（deltaY > 0）= 上滑 = 切下一条 → 位移往负方向走
      const delta = event.deltaY * unit * WHEEL_GAIN;

      const logical = Math.max(-height, positionRef.current - delta);
      positionRef.current = logical;
      apply(boundOffset(logical, height));

      // 滚轮没有真实的「手速」，用本次增量估一个动量，给甩出动画接力
      velocityRef.current = Math.max(-3200, Math.min(3200, -delta * 6));
      phaseRef.current = "drag";
      setDragging(true);

      if (wheelTimerRef.current) clearTimeout(wheelTimerRef.current);
      wheelTimerRef.current = setTimeout(() => {
        wheelTimerRef.current = null;
        decide();
      }, WHEEL_SETTLE_MS);
    },
    [apply, decide],
  );

  /** 挂到手势面上：位移变量与原生监听都在这里绑定 */
  const setRoot = useCallback(
    (element: HTMLElement | null) => {
      const previous = rootRef.current;
      if (previous === element) return;
      if (previous) {
        previous.removeEventListener("pointerdown", onPointerDown);
        previous.removeEventListener("wheel", onWheel);
        previous.style.removeProperty(FEED_SWIPE_VAR);
      }
      rootRef.current = element;
      if (element) {
        element.addEventListener("pointerdown", onPointerDown);
        // wheel 必须非 passive 才能 preventDefault（React 的 onWheel 是 passive）
        element.addEventListener("wheel", onWheel, { passive: false });
        element.style.setProperty(FEED_SWIPE_VAR, "0px");
      }
    },
    [onPointerDown, onWheel],
  );

  // 手势关闭（评论面板展开 / 没有下一条）时立刻归位，别留一个半开的画面
  useEffect(() => {
    enabledRef.current = enabled;
    if (!enabled && phaseRef.current !== "settle") reset();
  }, [enabled, reset]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      stopAnimation();
      if (wheelTimerRef.current) clearTimeout(wheelTimerRef.current);
      detachWindow();
      if (suppressClickRef.current) {
        window.removeEventListener("click", suppressClickRef.current, true);
        suppressClickRef.current = null;
      }
      const element = rootRef.current;
      if (element) {
        element.removeEventListener("pointerdown", onPointerDown);
        element.removeEventListener("wheel", onWheel);
        element.style.removeProperty(FEED_SWIPE_VAR);
      }
      rootRef.current = null;
    };
  }, [detachWindow, onPointerDown, onWheel, stopAnimation]);

  return { setRoot, dragging, reset };
}
