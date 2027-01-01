import { useEffect, useRef, useState } from "react";
import {
  TooltipPanel,
  anchorOf,
  TOOLTIP_EXIT_MS,
  type TooltipAnchor,
  type TooltipVariant,
} from "@/components/ui/tooltip";
import { useSupportsHover } from "@/hooks/useMediaQuery";

/** 首次悬停弹出延迟：比 GlassTooltip 的 120ms 略长，扫过工具栏图标时不连闪 */
const SHOW_DELAY_MS = 260;

const VARIANTS: readonly TooltipVariant[] = ["glass", "clear", "media"];

interface BubbleState {
  anchor: TooltipAnchor;
  seq: number;
  text: string;
  variant: TooltipVariant;
  closing: boolean;
}

function variantOf(el: Element): TooltipVariant {
  const raw = el.getAttribute("data-tooltip-variant");
  return raw && (VARIANTS as readonly string[]).includes(raw)
    ? (raw as TooltipVariant)
    : "glass";
}

/**
 * 全局原生 `title` 气泡拦截器。
 *
 * WebView 无法通过事件取消原生提示框，只能在指针进入时把祖先链上的 `title`
 * 临时摘到 Map 里（离开该元素或窗口失焦时原样写回，不干扰 React 与读屏软件），
 * 并改用与 `GlassTooltip` 相同的玻璃面板渲染。这样无论手写 `title`、第三方
 * 组件透传还是插件动态注入的 DOM 都不会再冒出系统白框黑底气泡，也无需给
 * 每个按钮套一层会改变 flex/grid 布局的包装节点。
 *
 * 额外支持 `data-tooltip`（显式文本）与 `data-tooltip-variant`（glass/clear/media）；
 * `iframe` 的 `title` 是无障碍名称，不摘除。
 */
export function NativeTooltipHost() {
  const canHover = useSupportsHover();
  const [bubble, setBubble] = useState<BubbleState | null>(null);
  const stateRef = useRef({
    stripped: new Map<Element, string>(),
    host: null as Element | null,
    text: "",
    visible: false,
    seq: 0,
    showTimer: null as number | null,
    exitTimer: null as number | null,
  });

  useEffect(() => {
    if (!canHover) return;
    const s = stateRef.current;

    const clearShowTimer = () => {
      if (s.showTimer !== null) {
        window.clearTimeout(s.showTimer);
        s.showTimer = null;
      }
    };
    const clearExitTimer = () => {
      if (s.exitTimer !== null) {
        window.clearTimeout(s.exitTimer);
        s.exitTimer = null;
      }
    };

    const restoreWhereOutside = (target: Element | null) => {
      for (const [el, text] of s.stripped) {
        if (!target || !el.contains(target)) {
          el.setAttribute("title", text);
          s.stripped.delete(el);
        }
      }
    };

    const restoreAll = () => {
      for (const [el, text] of s.stripped) {
        el.setAttribute("title", text);
      }
      s.stripped.clear();
    };

    const hideBubble = (immediate = false) => {
      clearShowTimer();
      s.host = null;
      s.text = "";
      if (!s.visible) {
        setBubble(null);
        return;
      }
      if (immediate) {
        clearExitTimer();
        s.visible = false;
        setBubble(null);
        return;
      }
      if (s.exitTimer !== null) return;
      setBubble((prev) => (prev ? { ...prev, closing: true } : null));
      s.exitTimer = window.setTimeout(() => {
        s.exitTimer = null;
        s.visible = false;
        setBubble(null);
      }, TOOLTIP_EXIT_MS);
    };

    const collectTip = (target: Element) => {
      let host: Element | null = null;
      let text = "";
      let variant: TooltipVariant = "glass";
      let cur: Element | null = target;
      while (cur && cur !== document.body) {
        const explicit = cur.getAttribute("data-tooltip");
        const title = cur.tagName === "IFRAME" ? null : cur.getAttribute("title");
        if (title !== null) {
          if (!s.stripped.has(cur)) s.stripped.set(cur, title);
          cur.removeAttribute("title");
          if (!host && title.trim()) {
            host = cur;
            text = title;
            variant = variantOf(cur);
          }
        } else if (s.stripped.has(cur)) {
          const saved = s.stripped.get(cur)!;
          if (!host && saved.trim()) {
            host = cur;
            text = saved;
            variant = variantOf(cur);
          }
        }
        if (!host && explicit && explicit.trim()) {
          host = cur;
          text = explicit;
          variant = variantOf(cur);
        }
        cur = cur.parentElement;
      }
      return { host, text, variant };
    };

    const onMouseOver = (e: MouseEvent) => {
      const target = e.target instanceof Element ? e.target : null;
      if (!target) return;

      restoreWhereOutside(target);
      const { host, text, variant } = collectTip(target);
      if (!host || !text) {
        if (s.host) hideBubble();
        return;
      }
      if (s.host === host && s.text === text) return;

      clearExitTimer();
      clearShowTimer();
      s.host = host;
      s.text = text;

      if (s.visible) {
        s.seq += 1;
        setBubble({
          anchor: anchorOf(host),
          seq: s.seq,
          text,
          variant,
          closing: false,
        });
      } else {
        s.showTimer = window.setTimeout(() => {
          s.showTimer = null;
          if (s.host !== host) return;
          s.visible = true;
          s.seq += 1;
          setBubble({
            anchor: anchorOf(host),
            seq: s.seq,
            text,
            variant,
            closing: false,
          });
        }, SHOW_DELAY_MS);
      }
    };

    const onMouseOut = (e: MouseEvent) => {
      const next = e.relatedTarget instanceof Element ? e.relatedTarget : null;
      if (!next) {
        restoreAll();
        hideBubble(true);
        return;
      }
      restoreWhereOutside(next);
      if (s.host && !s.host.contains(next)) hideBubble();
    };

    const onWindowBlur = () => {
      restoreAll();
      hideBubble(true);
    };

    const onDismiss = () => hideBubble(true);
    const onPointerDown = () => hideBubble(true);

    document.addEventListener("mouseover", onMouseOver, true);
    document.addEventListener("mouseout", onMouseOut, true);
    document.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("blur", onWindowBlur);
    window.addEventListener("scroll", onDismiss, true);
    window.addEventListener("resize", onDismiss);

    return () => {
      document.removeEventListener("mouseover", onMouseOver, true);
      document.removeEventListener("mouseout", onMouseOut, true);
      document.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("blur", onWindowBlur);
      window.removeEventListener("scroll", onDismiss, true);
      window.removeEventListener("resize", onDismiss);
      clearShowTimer();
      clearExitTimer();
      restoreAll();
    };
  }, [canHover]);

  if (!bubble) return null;
  return (
    <TooltipPanel
      key={bubble.seq}
      anchor={bubble.anchor}
      seq={bubble.seq}
      variant={bubble.variant}
      closing={bubble.closing}
    >
      {bubble.text}
    </TooltipPanel>
  );
}
