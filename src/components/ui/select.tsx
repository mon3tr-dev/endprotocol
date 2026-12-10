import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { cn } from "@/lib/utils";
import { ChevronDownIcon } from "@/components/ui/app-icon";
import { RemoteThumb } from "@/components/ui/remote-thumb";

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
  /**
   * 选项前缀（头像 / 图标）。
   *
   * 与 `label` 分开传而不是塞进 `label` 里的原因：**触发器与菜单项要共用
   * 同一段对齐逻辑**。塞进 `label` 时触发器那侧只有一句 `flex-1 text-left`
   * 的 span，头像与文字的垂直居中/圆角/尺寸全靠调用方各写一遍，两边必然
   * 长得不一样（这就是上一版昵称"歪一点"的来源）。
   */
  icon?: ReactNode;
  /** 选项的次要说明（触发器里不显示，只在菜单行内右侧/下方显示） */
  hint?: string;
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

/**
 * 触发器的高度、字号与左右内边距，按档位分开写，避免覆盖式改类。
 *
 * ⚠️ **字号必须与同档位的 `GlassButton` 一致**，否则并排放在一条工具栏里
 * 会「高度一样、字一大一小」——看起来就是「这个控件大小不对」。
 *
 * | | GlassButton | GlassSelect |
 * |---|---|---|
 * | `sm` | `text-xs`（12px） | 同左 |
 * | `md` | `text-sm`（14px） | 同左 |
 *
 * 早期这里把 `text-sm` 写死在基础类里，导致 `sm` 档的下拉框是 14px 而
 * 旁边按钮是 12px。字号不能放在基础类上，只能跟着档位走。
 *
 * ⚠️ **窄屏（<640px）要一起抬高**：`GlassButton` 的 `sm` 是 `h-9 sm:h-8`
 * （触屏 36px、桌面 32px），而这里早期只有 `h-8`，于是手机上按钮 36px、
 * 下拉框 32px，同一行里高度参差。现在两者用同一套 `h-9 sm:h-8`。
 */
const TRIGGER_SIZE: Record<NonNullable<GlassSelectProps["size"]>, string> = {
  md: "h-10 sm:h-9 pl-3 pr-2.5 text-sm",
  sm: "h-9 sm:h-8 pl-2.5 pr-2 text-xs",
};

/**
 * 带前缀图标时的左内边距。
 *
 * 图标是行内 flex 子元素（不是绝对定位），所以只需要比默认略小一点点的
 * 左内边距留给圆角，不必再为「图标占位」单独留白 —— 这正好避免了
 * 「绝对定位图标 + 额外 padding」那套写法在不同字号下算不准、导致昵称
 * 看起来偏移半个像素的问题。
 */
const TRIGGER_ICON_SIZE: Record<NonNullable<GlassSelectProps["size"]>, string> = {
  md: "h-10 sm:h-9 pl-2 pr-2.5 text-sm",
  sm: "h-9 sm:h-8 pl-1.5 pr-2 text-xs",
};

/**
 * 选项前缀图标的尺寸（与触发器一致，两边才不会一个头像大一个头像小）。
 *
 * 按档位与字号的**视觉比例**取：`md` 是 14px 字配 20px 图标，
 * `sm` 是 12px 字配 16px 图标 —— 保持同样约 1.4 倍的字/图标比。
 */
const ICON_BOX: Record<NonNullable<GlassSelectProps["size"]>, string> = {
  md: "h-5 w-5",
  sm: "h-4 w-4",
};

/**
 * 把选项的 `label` 归一成可安全放进 flex 行的形态。
 *
 * - 纯字符串/数字：包一层带 `truncate` 的 span 才能正确省略；
 * - `ReactNode`：只给 `min-w-0 flex-1`，**不加** `truncate` —— 调用方可能传进来
 *   一整行自己排版的 flex 容器（如截图图库的「昵称 + UID + 数量」），外层再叠
 *   `white-space: nowrap` 会把它的内部换行/省略策略一票否决。
 *
 * ⚠️ 两种情况都加 `leading-tight`：这是**「昵称看起来有点歪」的根因修复**。
 *
 * 触发器和菜单项都是 `items-center` 的 flex 行，`text-sm` 的默认行高是 1.5
 * （20px 行盒），文字在行盒里按字体自身的 ascent/descent 摆放 —— 中日韩
 * 字体的度量常常上下不对称（下沿留得多），于是「行盒居中」在视觉上会偏低
 * 一两像素。把行高收紧到 1.25 之后行盒紧贴字形，flex 居中就等于视觉居中。
 *
 * 不用 `leading-none`（1.0）：虽然更贴合，但 `g` `y` `p` 这类带下伸部的
 * 拉丁字母在中文昵称里也常见（拼音名、英文 ID），1.0 会削掉下伸部。
 */
function SelectLabel({ children }: { children: ReactNode }) {
  if (typeof children === "string" || typeof children === "number") {
    return (
      <span className="min-w-0 flex-1 truncate leading-tight">{children}</span>
    );
  }
  return <span className="min-w-0 flex-1 leading-tight">{children}</span>;
}

/** 选项前缀（头像/图标）的统一容器：固定尺寸 + 不收缩 + 圆角裁切。 */
function SelectIcon({
  icon,
  size,
}: {
  icon: ReactNode;
  size: NonNullable<GlassSelectProps["size"]>;
}) {
  return (
    <span
      className={cn(
        "flex shrink-0 items-center justify-center overflow-hidden rounded-full",
        ICON_BOX[size],
      )}
    >
      {icon}
    </span>
  );
}

/**
 * 头像占位：拿不到头像地址（或加载失败）时显示昵称首字。
 *
 * 用纯色圆底 + 一个字母，而不是 `RemoteThumb` 的加载动画：下拉菜单是弹出层，
 * 每次打开都在等一张小头像转圈会显得整条菜单在「卡」，而头像缺失本身
 * 就是常态（老账户没缓存过资料）。
 *
 * 导出给调用方当 `GlassSelectOption.icon` 用 —— 头像的圆角/裁切/兜底
 * 只在这一处实现，各调用方传 `src` 即可，不必各写一遍。
 */
function SelectAvatar({ src, name }: { src?: string; name: string }) {
  if (src) {
    return (
      <RemoteThumb
        src={src}
        alt={name}
        className="h-full w-full rounded-full"
        fallbackClassName="h-full w-full rounded-full text-[10px]"
      />
    );
  }
  return (
    <span className="flex h-full w-full items-center justify-center rounded-full bg-default-200/70 text-[10px] font-semibold text-muted">
      {name.trim().charAt(0) || "?"}
    </span>
  );
}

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
      {/* 触发器：图标（可选）+ 文案 + 折叠箭头，三者同一条 items-center 基线。
          文案**不**再套一层 flex —— 多一层 `items-center` 就会多一个独立居中
          基准，行高不对称时头像与文字会各自偏一点（这就是「昵称有点歪」）。 */}
      <button
        type="button"
        onClick={handleToggle}
        className={cn(
          // 触屏：高度提到 40px（9→10），下拉更容易点中。
          // ⚠️ 这里**不能**写 `text-sm` —— 字号由 `TRIGGER_SIZE[size]` 给，
          // 写死在这里会让 `sm` 档永远是 14px，与旁边 12px 的按钮不齐。
          "lg-field flex items-center gap-2 rounded-xl cursor-pointer",
          // 有前缀图标时左内边距收一点：图标是真实 flex 子元素，自己占位
          current?.icon ? TRIGGER_ICON_SIZE[size] : TRIGGER_SIZE[size],
          "[transition:transform_var(--lg-dur-press)_var(--lg-ease-spring),translate_var(--lg-dur-press)_var(--lg-ease-spring),scale_var(--lg-dur-press)_var(--lg-ease-spring),box-shadow_var(--lg-dur-fast)_var(--lg-ease-standard)]",
          "active:translate-y-0",
          open && "ring-2 ring-primary/40",
        )}
      >
        {current?.icon ? (
          <SelectIcon icon={current.icon} size={size} />
        ) : null}
        {current ? (
          <SelectLabel>{current.label}</SelectLabel>
        ) : (
          <span className="min-w-0 flex-1 truncate text-left leading-tight text-muted">
            {placeholder}
          </span>
        )}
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
                    "w-full text-left px-3 py-2 sm:py-2 text-sm cursor-pointer min-h-[44px] sm:min-h-0 flex items-center gap-2",
                    "[transition:background-color_var(--lg-dur-fast)_var(--lg-ease-standard)]",
                    active
                      ? highlightSelected
                        ? "bg-primary/10 text-primary-text font-semibold"
                        : "bg-primary/10 text-primary-text"
                      : "text-foreground hover:bg-foreground/5",
                  )}
                >
                  {opt.icon ? <SelectIcon icon={opt.icon} size={size} /> : null}
                  <SelectLabel>{opt.label}</SelectLabel>
                  {opt.hint ? (
                    <span className="shrink-0 text-[11px] tabular-nums leading-tight text-muted">
                      {opt.hint}
                    </span>
                  ) : null}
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

export { Select, GlassSelect, SelectAvatar };
