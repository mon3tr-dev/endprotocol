import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { rarityTone, rarityToneClass } from "./constants";

export interface FloatSelectOption {
  value: string;
  label: string;
  tone?: ReturnType<typeof rarityTone>;
}
export function FloatSelect({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: FloatSelectOption[];
  onChange: (v: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);
  // Portal target — the nearest .glass-surface-strong ancestor.
  // This keeps the dropdown inside the modal's overlay tree so React Aria
  // doesn't treat clicks on it as "outside" interactions.
  const portalTargetRef = useRef<HTMLElement | null>(null);
  const [dropdownPos, setDropdownPos] = useState({ top: 0, left: 0, width: 0 });

  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => {
      if (dropdownRef.current?.contains(e.target as Node)) return;
      if (wrapRef.current?.contains(e.target as Node)) return;
      setOpen(false);
    };
    const onScroll = (e: Event) => {
      // Don't close when scrolling inside the dropdown itself.
      if (e.target instanceof Node && dropdownRef.current?.contains(e.target))
        return;
      setOpen(false);
    };
    document.addEventListener("mousedown", onDocClick);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("mousedown", onDocClick);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [open]);

  const current = options.find((o) => o.value === value) ?? options[0];

  const handleToggle = () => {
    const next = !open;
    if (next && btnRef.current) {
      const btnRect = btnRef.current.getBoundingClientRect();
      // Find the modal dialog (glass-surface-strong) to use as both the
      // portal target and the positioning reference. When rendered inside a
      // HeroUI Modal, the dialog's backdrop-filter creates a containing block,
      // so we must position relative to the dialog, not the viewport.
      const dialog = btnRef.current.closest(
        ".glass-surface-strong",
      ) as HTMLElement | null;
      portalTargetRef.current = dialog;
      if (dialog) {
        const dialogRect = dialog.getBoundingClientRect();
        setDropdownPos({
          top: btnRect.bottom - dialogRect.top + 6,
          left: btnRect.left - dialogRect.left,
          width: Math.max(btnRect.width, 120),
        });
      } else {
        // Fallback: no modal dialog found, use viewport coordinates.
        setDropdownPos({
          top: btnRect.bottom + 6,
          left: btnRect.left,
          width: Math.max(btnRect.width, 120),
        });
      }
    }
    setOpen(next);
  };

  return (
    <div ref={wrapRef} className="relative shrink-0">
      <button
        ref={btnRef}
        type="button"
        onClick={handleToggle}
        className={`flex items-center gap-1.5 h-8 pl-2.5 pr-2 rounded-md border text-xs transition-colors cursor-pointer
          ${open ? "border-blue-500 bg-white dark:bg-neutral-800" : "border-separator bg-white dark:bg-neutral-800 hover:border-blue-400/60"}`}
      >
        <span className="text-muted">{label}</span>
        <span
          className={`font-semibold ${current?.tone ? rarityToneClass[current.tone] : "text-foreground"}`}
        >
          {current?.label ?? "—"}
        </span>
        <svg
          xmlns="http://www.w3.org/2000/svg"
          fill="none"
          viewBox="0 0 12 12"
          className={`w-3 h-3 text-default-500 transition-transform ${open ? "rotate-180" : ""}`}
        >
          <path
            fill="currentColor"
            fillRule="evenodd"
            d="M6 8.617 2.04 4.289h7.92z"
            clipRule="evenodd"
          />
        </svg>
      </button>
      {open &&
        createPortal(
          <div
            ref={dropdownRef}
            className="fixed z-[999] min-w-[120px] rounded-xl border border-separator/60 glass-surface-strong animate-scale-in"
            style={{
              top: dropdownPos.top,
              left: dropdownPos.left,
              width: Math.max(120, dropdownPos.width || 0),
            }}
            onClick={(e) => e.stopPropagation()}
            onWheel={(e) => {
              // Block wheel events from propagating to the modal body behind.
              e.stopPropagation();
            }}
          >
            {/* 玻璃宿主与滚动容器分层：::before 材质层是 abspos 子元素，
             * 宿主自己 overflow-y-auto 时会随内容滚走（毛玻璃消失）。 */}
            <div className="max-h-64 overflow-y-auto rounded-xl">
            {options.map((opt) => {
              const active = opt.value === value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => {
                    onChange(opt.value);
                    setOpen(false);
                  }}
                  className={`w-full text-left px-3 py-1.5 text-xs whitespace-nowrap cursor-pointer
                  ${active ? "bg-primary/10 text-primary-text font-semibold" : "text-foreground lg-hoverable"}`}
                >
                  {opt.tone ? (
                    <span className={rarityToneClass[opt.tone]}>
                      {opt.label}
                    </span>
                  ) : (
                    opt.label
                  )}
                </button>
              );
            })}
            </div>
          </div>,
          portalTargetRef.current || document.body,
        )}
    </div>
  );
}

// ====== WIKI OperatorCard ======
