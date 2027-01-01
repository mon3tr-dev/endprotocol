import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { cn } from "@/lib/utils";
import { useSupportsHover } from "@/hooks/useMediaQuery";

export interface GlassTooltipProps extends React.HTMLAttributes<HTMLSpanElement> {
  /** 悬停后延迟多久弹出（毫秒）；默认 120，避免扫过时连闪 */
  delay?: number;
  /**
   * 材质变体：
   * - `glass`（默认）数据页/卡片上的浮层，跟随主题；
   * - `clear`   悬浮在照片/视频上、但内容仍是主题色文字时用
   *   （`.lg-clear`，见 globals.css 的功能层变体表）；
   * - `media`   游戏 HUD 里恒为白字深底的浮层（`.lg-media-chip`）。
   */
  variant?: TooltipVariant;
}

export type TooltipVariant = "glass" | "clear" | "media";

/** 浮层锚点：触发元素在视口里的位置 + 该往上还是往下弹 */
export interface TooltipAnchor {
  left: number;
  top: number;
  placement: "top" | "bottom";
}

interface TooltipApi {
  open: (trigger: Element | null) => void;
  close: () => void;
  anchor: TooltipAnchor | null;
  /** 正在播退出动画（保持挂载约 190ms 再卸载） */
  closing: boolean;
  /** 悬停触发的浮层每次打开都重新挂载，入场动画才会重放 */
  seq: number;
}

const TooltipApiContext = createContext<TooltipApi | null>(null);
const TooltipVariantContext = createContext<TooltipVariant>("glass");

/** 浮层与触发元素之间的间距（等于 --lg-shift-1，与动效令牌同一把尺） */
const GAP = 8;

/** 视口两侧的最小留白 */
const VIEWPORT_PAD = 8;

/**
 * 计算浮层锚点：默认在触发元素上方，上方空间不足时翻到下方。
 *
 * 用 `fixed` + 视口坐标（而不是 `absolute` + 祖先坐标）是因为提示浮层经
 * portal 渲染到 `document.body`：卡片、滚动容器、`overflow-hidden` 的
 * 玻璃宿主都可能把它裁掉，门户 + 视口定位是与全站其他浮层（下拉、右键菜单、
 * 进度浮层）一致的做法。
 *
 * 这里只给**候选**中心点，不做夹取 —— 实际夹取由 `TooltipPanel` 量出真实
 * 宽度后再算（见下方 `useLayoutEffect`）。凭估算的最大宽度提前夹取会把
 * 短文案从触发元素旁边推开，气泡看着就「脱锚」了。
 */
export function anchorOf(trigger: Element): TooltipAnchor {
  const rect = trigger.getBoundingClientRect();
  // 估算高度：浮层多为单行/两行说明，留 96px 判断翻转足够
  const need = 96;
  const above = rect.top > need;
  return {
    left: rect.left + rect.width / 2,
    top: above ? rect.top - GAP : rect.bottom + GAP,
    placement: above ? "top" : "bottom",
  };
}

export const TOOLTIP_EXIT_MS = 190;

function useTooltipApi(): TooltipApi {
  const canHover = useSupportsHover();
  const [anchor, setAnchor] = useState<TooltipAnchor | null>(null);
  const [closing, setClosing] = useState(false);
  const [seq, setSeq] = useState(0);
  const timer = useRef<number | null>(null);
  const exitTimer = useRef<number | null>(null);
  const hasAnchor = useRef(false);

  const clearTimer = useCallback(() => {
    if (timer.current !== null) {
      window.clearTimeout(timer.current);
      timer.current = null;
    }
  }, []);

  const clearExitTimer = useCallback(() => {
    if (exitTimer.current !== null) {
      window.clearTimeout(exitTimer.current);
      exitTimer.current = null;
    }
  }, []);

  const open = useCallback(
    (trigger: Element | null) => {
      if (!canHover || !trigger) return;
      clearTimer();
      clearExitTimer();
      hasAnchor.current = true;
      setClosing(false);
      setAnchor(anchorOf(trigger));
      setSeq((n) => n + 1);
    },
    [canHover, clearTimer, clearExitTimer],
  );

  const close = useCallback(() => {
    clearTimer();
    clearExitTimer();
    if (hasAnchor.current && exitTimer.current === null) {
      setClosing(true);
      exitTimer.current = window.setTimeout(() => {
        exitTimer.current = null;
        hasAnchor.current = false;
        setAnchor(null);
        setClosing(false);
      }, TOOLTIP_EXIT_MS);
    }
  }, [clearTimer, clearExitTimer]);

  // 滚动/缩放时锚点会失效：直接收起，而不是让浮层飘在错误的位置
  useEffect(() => {
    if (!anchor || closing) return;
    const onDismiss = () => close();
    window.addEventListener("scroll", onDismiss, true);
    window.addEventListener("resize", onDismiss);
    return () => {
      window.removeEventListener("scroll", onDismiss, true);
      window.removeEventListener("resize", onDismiss);
    };
  }, [anchor, closing, close]);

  useEffect(
    () => () => {
      clearTimer();
      clearExitTimer();
    },
    [clearTimer, clearExitTimer],
  );

  return useMemo(
    () => ({ open, close, anchor: canHover ? anchor : null, closing, seq }),
    [open, close, anchor, closing, canHover, seq],
  );
}

/**
 * 提示浮层内容。
 *
 * 外观与全站浮层同一套语言：玻璃材质 + `border-separator/60` + `rounded-xl`。
 * 刻意**不用**原生 `title`（那是系统画的黑色方块，与应用风格无关，且无法
 * 换行、无法与主题联动）。
 *
 * 三条硬约束（见 `globals.css` §动效系统）：
 * 1. 入场只做位移/缩放，不做淡入 —— `opacity < 1` 会让玻璃宿主成为
 *    backdrop root，模糊当场失效；
 * 2. 允许换行（`whitespace-normal`），说明文字常常是一两句话；
 * 3. 宽度设上限，长文本不会被拉成一条横贯视口的长带。
 */

/** portal 外壳：只负责视口定位，不承载任何材质（材质在内层面板） */
const TOOLTIP_SHELL = cn("pointer-events-none fixed z-[9000]");

/**
 * 三种材质只换「玻璃类 + 文字色」，其余（圆角、描边、内距、字号）完全共用，
 * 保证数据页与游戏 HUD 的提示气泡看起来是同一个组件的两档。
 *
 * ⚠️ 媒体层（`.lg-media-chip`）**不加 `border`** —— 它的边缘语言只有
 * `--lg-edge-layers` 那条柔光带，多一条 1px 实线就会和游戏 HUD 的胶囊
 * 打成两种风格（globals.css 里有专门的反面案例说明）。
 */
const TOOLTIP_VARIANT: Record<TooltipVariant, string> = {
  glass: "lg-regular border border-separator/60 text-foreground",
  clear: "lg-clear border border-separator/60 text-foreground",
  media: "lg-media-chip text-white",
};

const TOOLTIP_PANEL =
  "rounded-xl px-3 py-2 text-left text-xs leading-relaxed w-max max-w-[min(20rem,calc(100vw-2rem))] whitespace-normal break-words";

export function TooltipPanel({
  anchor,
  seq,
  variant = "glass",
  closing = false,
  className,
  children,
}: {
  anchor: TooltipAnchor;
  seq: number;
  variant?: TooltipVariant;
  closing?: boolean;
  className?: string;
  children?: React.ReactNode;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  // 视口夹取：浮层是 translate(-50%) 居中的，贴边的触发元素会把气泡推出屏幕。
  // 必须量出**真实宽度**再算偏移（估算值会把短文案也推离锚点），且要在
  // 绘制前完成 —— 用 useLayoutEffect，避免先看到错位再跳一下。
  const [shift, setShift] = useState(0);

  useLayoutEffect(() => {
    const node = panelRef.current;
    if (!node) return;
    const half = node.offsetWidth / 2;
    const minCenter = VIEWPORT_PAD + half;
    const maxCenter = window.innerWidth - VIEWPORT_PAD - half;
    // 比视口还宽时 maxCenter < minCenter，此时按左缘对齐，别来回算
    const target =
      maxCenter < minCenter
        ? half
        : Math.min(Math.max(anchor.left, minCenter), maxCenter);
    setShift(target - anchor.left);
  }, [anchor, seq]);

  return createPortal(
    <div
      key={seq}
      role="tooltip"
      className={TOOLTIP_SHELL}
      style={{
        left: anchor.left,
        top: anchor.top,
        transform: `translate(calc(-50% + ${shift}px), ${
          anchor.placement === "top" ? "-100%" : "0"
        })`,
      }}
    >
      <div
        ref={panelRef}
        className={cn(
          TOOLTIP_PANEL,
          TOOLTIP_VARIANT[variant],
          closing ? "lg-float-out-sm" : "lg-float-in-sm",
          className,
        )}
      >
        {children}
      </div>
    </div>,
    document.body,
  );
}

/** 悬停/聚焦触发器：延迟弹出 + 离开即收，卸载时清定时器 */
function useTriggerHandlers(api: TooltipApi, delay: number) {
  const rootRef = useRef<HTMLSpanElement>(null);
  const showTimer = useRef<number | null>(null);

  const enter = useCallback(() => {
    if (showTimer.current !== null) window.clearTimeout(showTimer.current);
    showTimer.current = window.setTimeout(() => {
      showTimer.current = null;
      api.open(rootRef.current);
    }, delay);
  }, [api, delay]);

  const leave = useCallback(() => {
    if (showTimer.current !== null) {
      window.clearTimeout(showTimer.current);
      showTimer.current = null;
    }
    api.close();
  }, [api]);

  useEffect(
    () => () => {
      if (showTimer.current !== null) window.clearTimeout(showTimer.current);
    },
    [],
  );

  return { rootRef, enter, leave };
}

function GlassTooltip({
  className,
  children,
  delay = 120,
  variant = "glass",
  onMouseEnter,
  onMouseLeave,
  ...rest
}: GlassTooltipProps) {
  const api = useTooltipApi();
  const { rootRef, enter, leave } = useTriggerHandlers(api, delay);

  return (
    <TooltipApiContext.Provider value={api}>
      <span
        ref={rootRef}
        className={cn("relative inline-flex", className)}
        {...rest}
        // 先转发调用方的处理器，再执行自己的：调用点还能补自己的副作用
        onMouseEnter={(e) => {
          onMouseEnter?.(e);
          enter();
        }}
        onMouseLeave={(e) => {
          onMouseLeave?.(e);
          leave();
        }}
      >
        {/* variant 随 children 一起下发：Content 自己从 context 里取不到它 */}
        <TooltipVariantContext.Provider value={variant}>
          {children}
        </TooltipVariantContext.Provider>
      </span>
    </TooltipApiContext.Provider>
  );
}

function TooltipContent({
  className,
  children,
}: {
  className?: string;
  children?: React.ReactNode;
}) {
  const api = useContext(TooltipApiContext);
  const variant = useContext(TooltipVariantContext);
  // 触屏上没有悬停，tooltip 永远不显形（`open` 也不会被触发），
  // 这里直接不渲染，省掉一个永远空转的 portal。
  if (!api || !api.anchor) return null;
  return (
    <TooltipPanel
      anchor={api.anchor}
      seq={api.seq}
      variant={variant}
      closing={api.closing}
      className={className}
    >
      {children}
    </TooltipPanel>
  );
}

GlassTooltip.Content = TooltipContent;

interface TooltipProps extends React.HTMLAttributes<HTMLSpanElement> {
  delay?: number;
  variant?: TooltipVariant;
}

/** 键盘也能唤出的变体：除悬停外，焦点进入也弹出 */
function Tooltip({
  className,
  children,
  delay = 120,
  variant = "glass",
  onMouseEnter,
  onMouseLeave,
  onFocusCapture,
  onBlurCapture,
  ...rest
}: TooltipProps) {
  const api = useTooltipApi();
  const { rootRef, enter, leave } = useTriggerHandlers(api, delay);

  return (
    <TooltipApiContext.Provider value={api}>
      <TooltipVariantContext.Provider value={variant}>
        <span
          ref={rootRef}
          className={cn("relative inline-flex", className)}
          {...rest}
          onMouseEnter={(e) => {
            onMouseEnter?.(e);
            enter();
          }}
          onMouseLeave={(e) => {
            onMouseLeave?.(e);
            leave();
          }}
          onFocusCapture={(e) => {
            onFocusCapture?.(e);
            enter();
          }}
          onBlurCapture={(e) => {
            onBlurCapture?.(e);
            leave();
          }}
        >
          {children}
        </span>
      </TooltipVariantContext.Provider>
    </TooltipApiContext.Provider>
  );
}

Tooltip.Content = TooltipContent;

export { Tooltip, GlassTooltip };
