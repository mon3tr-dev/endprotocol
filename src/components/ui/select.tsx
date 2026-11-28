import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { cn } from "@/lib/utils";
import { ChevronDownIcon } from "@/components/ui/app-icon";

export interface GlassSelectOption {
  value: string;
  /**
   * 选项文案。
   *
   * 允许 `ReactNode` 是为了在同一行里放标识类元素（如 `<AccountNameLine>`：
   * 昵称 + 紧跟其后的游戏徽标）。纯字符串场景完全不变
   * （`string` 本身即合法 `ReactNode`），因此是向后兼容的类型放宽。
   */
  label: ReactNode;
}

export interface GlassSelectProps {
  value: string | null;
  options: GlassSelectOption[];
  onChange: (value: string) => void;
  className?: string;
  placeholder?: string;
  maxMenuHeight?: number;
  highlightSelected?: boolean;
  /**
   * 触发器高度档位。
   *
   * `md`（默认）沿用既有的 `h-10 sm:h-9`：触屏 40px、桌面 36px，是全站
   * 设置项与表单的标准高度。`sm` 给「工具栏里的紧凑筛选器」用——这类控件
   * 旁边通常还有开关/图标按钮，用标准高度会把整条栏撑得偏高。
   */
  size?: "sm" | "md";
}

/** 触发器的高度与左右内边距，按档位分开写，避免覆盖式改类。 */
const TRIGGER_SIZE: Record<NonNullable<GlassSelectProps["size"]>, string> = {
  md: "h-10 sm:h-9 pl-3 pr-2.5",
  sm: "h-8 pl-2.5 pr-2",
};

function GlassSelect({
  value,
  options,
  onChange,
  className,
  placeholder,
  maxMenuHeight = 288,
  highlightSelected = false,
  size = "md",
}: GlassSelectProps) {
  const [open, setOpen] = useState(false);
  const [closing, setClosing] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [pos, setPos] = useState({ top: 0, left: 0, width: 0 });

  const closeMenu = () => {
    if (!open || closing) return;
    setClosing(true);
    closeTimerRef.current = setTimeout(() => {
      setOpen(false);
      setClosing(false);
      closeTimerRef.current = null;
    }, 280);
  };

  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => {
      if (menuRef.current?.contains(e.target as Node)) return;
      if (wrapRef.current?.contains(e.target as Node)) return;
      closeMenu();
    };
    const onScroll = () => closeMenu();
    document.addEventListener("mousedown", onDocClick);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("mousedown", onDocClick);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [open]);

  useEffect(
    () => () => {
      if (closeTimerRef.current) clearTimeout(closeTimerRef.current);
    },
    [],
  );

  const normalized = value ?? "";
  const current = options.find((o) => o.value === normalized);

  const handleToggle = () => {
    const next = !open;
    if (!next) {
      closeMenu();
      return;
    }
    if (next && wrapRef.current) {
      const r = wrapRef.current.getBoundingClientRect();
      setPos({ top: r.bottom + 4, left: r.left, width: r.width });
    }
    setOpen(next);
  };

  // 窄屏：菜单不能被推出视口。
  //
  // 触发器在屏幕右侧时，按钮宽度可能大于「到右边缘的距离」，菜单就会
  // 横向溢出（手机上尤其明显：右侧的选择器一打开，菜单有一半在屏幕外，
  // 选不到）。这里在渲染后按实际宽度夹一次：宽度收到视口内，位置靠边对齐。
  useEffect(() => {
    if (!open || !menuRef.current) return;
    const menu = menuRef.current;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const mh = menu.offsetHeight;
    setPos((prev) => {
      let left = prev.left;
      let top = prev.top;
      let width = Math.max(150, prev.width || 0);

      // 宽度超过视口：收到视口宽度（减去两侧各 8px 的余量）
      const maxWidth = vw - 16;
      if (width > maxWidth) width = maxWidth;
      // 位置：右对齐到视口右边，左对齐到视口左边
      if (left + width > vw - 8) left = Math.max(8, vw - width - 8);
      if (left < 8) left = 8;
      // 高度：底部越界时改为向上弹出
      if (top + mh > vh - 8) {
        const wrapRect = wrapRef.current?.getBoundingClientRect();
        const above = wrapRect ? wrapRect.top - mh - 4 : top;
        top = above > 8 ? above : Math.max(8, vh - mh - 8);
      }
      return { top, left, width };
    });
  }, [open]);

  return (
    <div ref={wrapRef} className={cn("relative shrink-0", className)}>
      <button
        type="button"
        onClick={handleToggle}
        className={cn(
          // 触屏：高度提到 40px（9→10），下拉更容易点中。
          "lg-field flex items-center gap-2 rounded-xl text-sm cursor-pointer",
          TRIGGER_SIZE[size],
          "[transition:transform_var(--lg-dur-press)_var(--lg-ease-spring),translate_var(--lg-dur-press)_var(--lg-ease-spring),scale_var(--lg-dur-press)_var(--lg-ease-spring),box-shadow_var(--lg-dur-fast)_var(--lg-ease-standard)]",
          "active:translate-y-0",
          open && "ring-2 ring-primary/40",
        )}
      >
        <span className={cn("min-w-0 flex-1 text-left", current ? "text-foreground" : "text-muted")}>
          {current?.label ?? placeholder}
        </span>
        <ChevronDownIcon
          size={12}
          className={cn(
            "shrink-0 text-muted",
            "[transition:transform_var(--lg-dur-fast)_var(--lg-ease-standard),translate_var(--lg-dur-fast)_var(--lg-ease-standard),scale_var(--lg-dur-fast)_var(--lg-ease-standard)]",
            open && "rotate-180",
          )}
        />
      </button>
      {open &&
        createPortal(
          <div
            ref={menuRef}
            className={cn(
              "lg-regular fixed z-[9999] min-w-[150px] rounded-xl border border-separator/60",
              closing ? "animate-fade-out" : "animate-scale-in",
            )}
            style={{
              top: pos.top,
              left: pos.left,
              width: Math.max(150, pos.width || 0),
              maxWidth: "calc(100vw - 16px)",
            }}
            onClick={(e) => e.stopPropagation()}
          >
            {/* 玻璃宿主与滚动容器分层：::before 材质层随滚动容器一起滚走 */}
            <div
              className="overflow-y-auto overflow-x-hidden rounded-xl"
              style={{ maxHeight: maxMenuHeight }}
            >
            {options.map((opt) => {
              const active = opt.value === normalized;
              return (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => {
                    onChange(opt.value);
                    closeMenu();
                  }}
                  className={cn(
                    // 触屏：选项行高从 36px 提到 44px（可点区域下限）。
                    "w-full text-left px-3 py-2 sm:py-2 text-sm cursor-pointer min-h-[44px] sm:min-h-0 flex items-center",
                    "[transition:background-color_var(--lg-dur-fast)_var(--lg-ease-standard)]",
                    active
                      ? highlightSelected
                        ? "bg-primary/10 text-primary-text font-semibold"
                        : "bg-primary/10 text-primary-text"
                      : "text-foreground hover:bg-foreground/5",
                  )}
                >
                  {opt.label}
                </button>
              );
            })}
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}

interface SelectProps {
  value: string | null;
  options: GlassSelectOption[];
  onValueChange?: (value: string) => void;
  onChange?: (value: string) => void;
  className?: string;
  placeholder?: string;
  maxMenuHeight?: number;
  size?: "sm" | "md";
}

function Select({
  value,
  options,
  onValueChange,
  onChange,
  className,
  placeholder,
  maxMenuHeight = 288,
  size = "md",
}: SelectProps) {
  const handleChange = onValueChange ?? onChange;
  if (!handleChange) return null;
  return (
    <GlassSelect
      value={value}
      options={options}
      onChange={handleChange}
      className={className}
      placeholder={placeholder}
      maxMenuHeight={maxMenuHeight}
      size={size}
    />
  );
}

export { Select, GlassSelect };
