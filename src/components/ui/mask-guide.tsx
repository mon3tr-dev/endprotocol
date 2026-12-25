import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { GlassButton } from "@/components/ui/glass";

export interface MaskGuideLabels {
  stepOf: string;
  skip: string;
  back: string;
  next: string;
  done: string;
}

export type MaskGuidePlacement =
  | "auto"
  | "top"
  | "bottom"
  | "left"
  | "right"
  | "top-left"
  | "top-right"
  | "bottom-left"
  | "bottom-right";

export interface MaskGuideStep {
  id: string;
  target: string | (() => Element | null);
  title: string;
  description: string;
  icon?: ReactNode;
  padding?: number;
  /** 说明浮层相对高亮框的摆放方位；`auto` 自动避让，超大目标默认停靠右下角避免盖住页头。 */
  placement?: MaskGuidePlacement;
}

export interface MaskGuideProps {
  step: MaskGuideStep;
  index: number;
  total: number;
  labels: MaskGuideLabels;
  onBack?: () => void;
  onNext: () => void;
  onSkip: () => void;
}

interface GuideBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

interface ViewportSize {
  width: number;
  height: number;
}

function isVisibleElement(el: Element): el is HTMLElement {
  if (!(el instanceof HTMLElement)) return false;
  const rect = el.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return false;
  const style = window.getComputedStyle(el);
  return style.display !== "none" && style.visibility !== "hidden";
}

function findVisibleTarget(target: MaskGuideStep["target"]): HTMLElement | null {
  if (typeof target === "function") {
    const el = target();
    return el && isVisibleElement(el) ? el : null;
  }
  const nodes = document.querySelectorAll(target);
  for (const node of Array.from(nodes)) {
    if (isVisibleElement(node)) return node;
  }
  return null;
}

function getViewport(): ViewportSize {
  return {
    width: typeof window === "undefined" ? 1280 : window.innerWidth,
    height: typeof window === "undefined" ? 800 : window.innerHeight,
  };
}

function computeBox(el: HTMLElement, padding: number): GuideBox | null {
  const rect = el.getBoundingClientRect();
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const left = Math.max(4, rect.left - padding);
  const top = Math.max(4, rect.top - padding);
  const right = Math.min(vw - 4, rect.right + padding);
  const bottom = Math.min(vh - 4, rect.bottom + padding);
  if (right <= left || bottom <= top) return null;
  return { left, top, width: right - left, height: bottom - top };
}

export function MaskGuide({
  step,
  index,
  total,
  labels,
  onBack,
  onNext,
  onSkip,
}: MaskGuideProps) {
  const tooltipRef = useRef<HTMLDivElement | null>(null);
  const [box, setBox] = useState<GuideBox | null>(null);
  const [viewport, setViewport] = useState<ViewportSize>(getViewport);
  const [tooltipHeight, setTooltipHeight] = useState(176);

  const padding = step.padding ?? 8;

  const update = useCallback(() => {
    const nextViewport = getViewport();
    setViewport((prev) =>
      prev.width === nextViewport.width && prev.height === nextViewport.height
        ? prev
        : nextViewport,
    );
    const el = findVisibleTarget(step.target);
    const nextBox = el ? computeBox(el, padding) : null;
    setBox((prev) => {
      if (
        prev === nextBox ||
        (prev &&
          nextBox &&
          prev.left === nextBox.left &&
          prev.top === nextBox.top &&
          prev.width === nextBox.width &&
          prev.height === nextBox.height)
      ) {
        return prev;
      }
      return nextBox;
    });
  }, [step.target, padding]);

  useEffect(() => {
    update();
    const raf = window.requestAnimationFrame(update);
    const interval = window.setInterval(update, 250);
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    return () => {
      window.cancelAnimationFrame(raf);
      window.clearInterval(interval);
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
    };
  }, [update]);

  useLayoutEffect(() => {
    const height = tooltipRef.current?.offsetHeight;
    if (height && height !== tooltipHeight) setTooltipHeight(height);
  }, [step.id, viewport.width, tooltipHeight]);

  useEffect(() => {
    tooltipRef.current?.focus({ preventScroll: true });
  }, [step.id]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onSkip();
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        onNext();
      } else if (event.key === "ArrowLeft" && onBack) {
        event.preventDefault();
        onBack();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onBack, onNext, onSkip]);

  const tooltipWidth = Math.max(220, Math.min(340, viewport.width - 24));
  const gap = 14;
  const margin = 12;
  const placement: MaskGuidePlacement = step.placement ?? "auto";

  const clampX = (x: number) =>
    Math.max(margin, Math.min(x, viewport.width - tooltipWidth - margin));
  const clampY = (y: number) =>
    Math.max(margin, Math.min(y, viewport.height - tooltipHeight - margin));

  let tooltipX = (viewport.width - tooltipWidth) / 2;
  let tooltipY = Math.max(margin, (viewport.height - tooltipHeight) / 2);

  const placeInsideCorner = (
    corner: "top-left" | "top-right" | "bottom-left" | "bottom-right",
  ) => {
    const base = box ?? {
      left: 0,
      top: 0,
      width: viewport.width,
      height: viewport.height,
    };
    const inset = 20;
    tooltipX =
      corner === "top-left" || corner === "bottom-left"
        ? base.left + inset
        : base.left + base.width - tooltipWidth - inset;
    tooltipY =
      corner === "top-left" || corner === "top-right"
        ? base.top + inset
        : base.top + base.height - tooltipHeight - inset;
    tooltipX = clampX(tooltipX);
    tooltipY = clampY(tooltipY);
  };

  if (placement.includes("-")) {
    placeInsideCorner(
      placement as "top-left" | "top-right" | "bottom-left" | "bottom-right",
    );
  } else if (
    box &&
    (placement === "top" ||
      placement === "bottom" ||
      placement === "left" ||
      placement === "right")
  ) {
    const candidates: Record<
      "top" | "bottom" | "left" | "right",
      { x: number; y: number; fits: boolean }
    > = {
      top: {
        x: box.left + box.width / 2 - tooltipWidth / 2,
        y: box.top - gap - tooltipHeight,
        fits: box.top - gap - tooltipHeight >= margin,
      },
      bottom: {
        x: box.left + box.width / 2 - tooltipWidth / 2,
        y: box.top + box.height + gap,
        fits: box.top + box.height + gap + tooltipHeight <= viewport.height - margin,
      },
      left: {
        x: box.left - gap - tooltipWidth,
        y: box.top + box.height / 2 - tooltipHeight / 2,
        fits: box.left - gap - tooltipWidth >= margin,
      },
      right: {
        x: box.left + box.width + gap,
        y: box.top + box.height / 2 - tooltipHeight / 2,
        fits:
          box.left + box.width + gap + tooltipWidth <=
          viewport.width - margin,
      },
    };
    const order = [
      placement,
      ...(["bottom", "top", "right", "left"].filter((p) => p !== placement) as Array<
        "top" | "bottom" | "left" | "right"
      >),
    ];
    const chosenKey = order.find((k) => candidates[k].fits) ?? "bottom";
    tooltipX = clampX(candidates[chosenKey].x);
    tooltipY = clampY(candidates[chosenKey].y);
  } else if (box) {
    const oversized =
      box.height >= viewport.height * 0.6 ||
      (box.width * box.height) / (viewport.width * viewport.height) >= 0.55;
    if (oversized) {
      // 页面级大区域：停靠右下角，避免压住页头标题与右上角操作按钮。
      placeInsideCorner("bottom-right");
    } else {
      const spaceBelow = viewport.height - (box.top + box.height);
      const spaceAbove = box.top;
      const placeBelow =
        spaceBelow >= tooltipHeight + gap || spaceBelow >= spaceAbove;
      tooltipY = placeBelow
        ? box.top + box.height + gap
        : box.top - gap - tooltipHeight;
      tooltipY = clampY(tooltipY);
      tooltipX = clampX(box.left + box.width / 2 - tooltipWidth / 2);
    }
  }

  const isLast = index >= total - 1;

  return createPortal(
    <div className="fixed inset-0 z-[10040]" aria-hidden={false}>
      <div className="absolute inset-0 z-0" aria-hidden="true" />
      {box ? (
        <div
          aria-hidden="true"
          className="pointer-events-none fixed z-[10041] rounded-2xl border-2 border-primary/80 transition-[left,top,width,height] duration-200 ease-out"
          style={{
            left: box.left,
            top: box.top,
            width: box.width,
            height: box.height,
            boxShadow:
              "0 0 0 9999px rgba(0, 0, 0, 0.58), 0 0 0 4px rgba(255, 255, 255, 0.16)",
          }}
        />
      ) : (
        <div
          aria-hidden="true"
          className="pointer-events-none fixed inset-0 z-[10041] bg-black/55"
        />
      )}
      <div
        ref={tooltipRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={`mask-guide-title-${step.id}`}
        tabIndex={-1}
        className="fixed left-0 top-0 z-[10042] outline-none transition-transform duration-200 ease-out"
        style={{
          width: tooltipWidth,
          transform: `translate3d(${tooltipX}px, ${tooltipY}px, 0)`,
        }}
      >
        <div className="lg-material rounded-2xl border border-separator/60 p-4 shadow-2xl">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-2 text-xs font-medium text-muted">
              {step.icon && (
                <span className="flex h-6 w-6 items-center justify-center rounded-lg bg-primary/10 text-primary-text ring-1 ring-primary/20">
                  {step.icon}
                </span>
              )}
              <span>{labels.stepOf}</span>
            </span>
            <button
              type="button"
              onClick={onSkip}
              className="cursor-pointer rounded-lg px-2 py-1 text-xs text-muted transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
            >
              {labels.skip}
            </button>
          </div>
          <h3
            id={`mask-guide-title-${step.id}`}
            className="mt-3 text-base font-semibold text-foreground"
          >
            {step.title}
          </h3>
          <p className="mt-1.5 text-sm leading-relaxed text-muted">{step.description}</p>
          <div className="mt-4 flex items-center justify-between gap-2">
            <div>
              {onBack && index > 0 && (
                <GlassButton size="sm" variant="tertiary" onPress={onBack}>
                  {labels.back}
                </GlassButton>
              )}
            </div>
            <GlassButton size="sm" variant="primary" onPress={onNext}>
              {isLast ? labels.done : labels.next}
            </GlassButton>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
