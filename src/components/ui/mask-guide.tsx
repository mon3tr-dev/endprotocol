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

export interface MaskGuideStep {
  id: string;
  target: string | (() => Element | null);
  title: string;
  description: string;
  icon?: ReactNode;
  padding?: number;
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

  let tooltipX = (viewport.width - tooltipWidth) / 2;
  let tooltipY = Math.max(12, (viewport.height - tooltipHeight) / 2);

  if (box) {
    const spaceBelow = viewport.height - (box.top + box.height);
    const spaceAbove = box.top;
    const placeBelow = spaceBelow >= tooltipHeight + gap || spaceBelow >= spaceAbove;
    tooltipY = placeBelow ? box.top + box.height + gap : box.top - gap - tooltipHeight;
    tooltipY = Math.max(12, Math.min(tooltipY, viewport.height - tooltipHeight - 12));
    tooltipX = box.left + box.width / 2 - tooltipWidth / 2;
    tooltipX = Math.max(12, Math.min(tooltipX, viewport.width - tooltipWidth - 12));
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
