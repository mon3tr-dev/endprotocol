import { createContext, forwardRef, useContext, useEffect } from "react";
import { createPortal } from "react-dom";
import { cn } from "@/lib/utils";
import { useIsBelowSm } from "@/hooks/useMediaQuery";

/* ======================================================
 * GlassModal — Liquid Glass 模态（功能层 regular + clear 遮罩）
 *
 * HIG 依据：模态属于功能层，用 regular 变体（模糊 + 提亮保证正文
 * 可读）；遮罩用 clear 语义的轻模糊 + 35% 暗化，让内容隐约可感而不
 * 抢焦点。出入场：Dialog 位移 + 淡入 + 阴影扩散同步渐进
 * （--lg-dur-slow 280ms / --lg-ease-emphasized）。
 *
 * Usage (compound API, same as before):
 * <GlassModal isOpen onOpenChange>
 *   <GlassModal.Backdrop isDismissable className="z-[100]">
 *     <GlassModal.Container size="md" placement="center" scroll="inside">
 *       <GlassModal.Dialog className="...">
 *         <GlassModal.Header>...</GlassModal.Header>
 *         <GlassModal.Body>...</GlassModal.Body>
 *         <GlassModal.Footer>...</GlassModal.Footer>
 *       </GlassModal.Dialog>
 *     </GlassModal.Container>
 *   </GlassModal.Backdrop>
 * </GlassModal>
 * ====================================================== */

interface ModalProps {
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
  children?: React.ReactNode;
}

interface ModalBackdropProps {
  isDismissable?: boolean;
  variant?: string;
  className?: string;
  children?: React.ReactNode;
}

interface ModalContainerProps {
  size?: "xs" | "sm" | "md" | "lg" | "xl" | "2xl" | "full";
  placement?: "center" | "top" | "bottom";
  scroll?: "inside" | "outside";
  className?: string;
  children?: React.ReactNode;
}

const ModalCtx = createContext<{ close: () => void }>({ close: () => {} });

/**
 * 「点外部可关闭」的传播上下文。
 *
 * 遮罩（`Backdrop`）负责声明这次弹窗能不能点外部关闭，容器（`Container`）
 * 负责在其**自身留白**区域尊重这个决定 —— 见 `Container` 里的说明：
 * 容器是 `w-full` 铺满的，视觉上的「弹窗外面」其实全在容器里。
 */
const DismissCtx = createContext(true);

const CONTAINER_SIZES: Record<NonNullable<ModalContainerProps["size"]>, string> = {
  xs: "max-w-[360px]",
  sm: "max-w-[400px]",
  md: "max-w-[560px]",
  lg: "max-w-[720px]",
  xl: "max-w-[1100px]",
  "2xl": "max-w-[1000px]",
  full: "max-w-[calc(100vw-2rem)]",
};

function GlassModal({ isOpen, onOpenChange, children }: ModalProps) {
  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onOpenChange(false);
    };
    window.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = prev;
    };
  }, [isOpen, onOpenChange]);

  if (!isOpen) return null;

  return createPortal(
    <ModalCtx.Provider value={{ close: () => onOpenChange(false) }}>{children}</ModalCtx.Provider>,
    document.body,
  );
}

function Backdrop({ isDismissable = true, className, children }: ModalBackdropProps) {
  const { close } = useContext(ModalCtx);
  const isNarrow = useIsBelowSm();
  return (
    <DismissCtx.Provider value={isDismissable}>
      <div
        className={cn(
          // lg-scrim：35% 暗化 + 8px 轻模糊（clear 语义），渐入渐出对称
          "lg-scrim fixed inset-0 z-[100] flex justify-center",
          // 窄屏：底部对齐（底部抽屉贴底）；宽屏：居中。
          isNarrow ? "items-end" : "items-center",
          "[animation:lg-backdrop-in_var(--lg-dur-slow)_var(--lg-ease-emphasized)]",
          className,
        )}
        onMouseDown={(e) => {
          if (isDismissable && e.target === e.currentTarget) close();
        }}
      >
        {children}
      </div>
    </DismissCtx.Provider>
  );
}

function Container({
  size = "md",
  placement = "center",
  className,
  children,
}: ModalContainerProps) {
  const isNarrow = useIsBelowSm();
  const { close } = useContext(ModalCtx);
  const dismissable = useContext(DismissCtx);

  /**
   * 点「弹窗外面」关闭。
   *
   * ⚠️ 只挂在 `Backdrop` 上是不够的：`Container` 是 `w-full h-full` 铺满遮罩的
   * （它要负责居中/底部对齐），视觉上的「弹窗外面」其实全都落在这个容器里、
   * `e.target` 永远不是遮罩自己 —— 于是外点毫无反应。
   *
   * 这里判 `target === currentTarget`（点在容器留白上、没落在弹窗卡片里）后
   * 直接转调 `close()`。冒泡到遮罩那一层时 `target` 已经变成容器，遮罩自己的
   * 判断自然不成立，所以**不会**双重关闭。
   */
  const handleBlankMouseDown = (event: React.MouseEvent<HTMLDivElement>) => {
    if (dismissable && event.target === event.currentTarget) close();
  };

  if (isNarrow) {
    // 窄屏：居中卡片改**底部抽屉**。
    //
    // 为什么：手机上屏幕是竖的，一个居中的大卡片上下都要留白，实际可用
    // 高度被压到 40% 左右，键盘一弹就几乎看不见内容。底部抽屉从下往上
    // 展开，正文贴着拇指、顶部留给标题，键盘弹出时正文仍然可见 ——
    // 这是 iOS/Android 系统自己所有表单弹层采用的形态。
    return (
      <div
        className={cn(
          "flex w-full items-end justify-center",
          // 底部对齐 + 一点点上边距：抽屉顶角露出一点桌面内容，
          // 暗示「这是一层浮在上面的东西」。
          "px-0 pt-8",
          className,
        )}
        onMouseDown={handleBlankMouseDown}
      >
        <div className="w-full max-w-full">{children}</div>
      </div>
    );
  }

  return (
    <div
      className={cn(
        "flex w-full px-4 py-6",
        placement === "center" && "items-center justify-center",
        placement === "top" && "items-start justify-center",
        placement === "bottom" && "items-end justify-center",
        className,
      )}
      onMouseDown={handleBlankMouseDown}
    >
      <div className={cn("w-full", CONTAINER_SIZES[size])}>{children}</div>
    </div>
  );
}

function Dialog({
  className,
  children,
  onPointerMove,
}: {
  className?: string;
  children?: React.ReactNode;
  /** 指针在弹窗内移动（用于「鼠标一动就让悬浮控件回来」这类壳层逻辑） */
  onPointerMove?: React.PointerEventHandler<HTMLDivElement>;
}) {
  const isNarrow = useIsBelowSm();
  return (
    <div
      role="dialog"
      aria-modal="true"
      onPointerMove={onPointerMove}
      className={cn(
        // lg-float-in：translateY(24px)+scale(.96) → 1，阴影同步扩散；
        // 不做淡入——opacity 动画会让这层玻璃在入场期间退化成半透明，
        // 位移/缩放（opacity 恒为 1）则全程保住 backdrop-filter
        "lg-float-in lg-regular border border-separator/60",
        // 窄屏：底部抽屉形态（顶部两角圆角、贴底、内部纵向滚动）。
        isNarrow ? "mobile-sheet w-full" : "rounded-2xl",
        className,
      )}
    >
      {children}
    </div>
  );
}

function Header({ className, children }: { className?: string; children?: React.ReactNode }) {
  return <div className={className}>{children}</div>;
}

function Heading({ className, children }: { className?: string; children?: React.ReactNode }) {
  return <h2 className={cn("text-lg font-semibold text-foreground", className)}>{children}</h2>;
}

const Body = forwardRef<HTMLDivElement, { className?: string; children?: React.ReactNode; onScroll?: React.UIEventHandler<HTMLDivElement> }>(
  ({ className, children, onScroll }, ref) => {
    return (
      <div ref={ref} onScroll={onScroll} className={cn("overflow-y-auto", className)}>
        {children}
      </div>
    );
  },
);
Body.displayName = "GlassModalBody";

function Footer({ className, children }: { className?: string; children?: React.ReactNode }) {
  return <div className={className}>{children}</div>;
}

function CloseTrigger({ className }: { className?: string }) {
  const { close } = useContext(ModalCtx);
  return (
    <button
      type="button"
      aria-label="Close"
      onClick={close}
      className={cn(
        "lg-control flex h-8 w-8 items-center justify-center rounded-xl text-muted",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50",
        "[transition:transform_var(--lg-dur-press)_var(--lg-ease-spring),translate_var(--lg-dur-press)_var(--lg-ease-spring),scale_var(--lg-dur-press)_var(--lg-ease-spring),color_var(--lg-dur-fast)_var(--lg-ease-standard)]",
        "hover:text-foreground hover:-translate-y-px active:scale-90",
        className,
      )}
    >
      <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
        <path d="M2 2l10 10M12 2 2 12" />
      </svg>
    </button>
  );
}

const GlassModalWithSub = GlassModal as typeof GlassModal & {
  Backdrop: typeof Backdrop;
  Container: typeof Container;
  Dialog: typeof Dialog;
  Header: typeof Header;
  Heading: typeof Heading;
  Body: typeof Body;
  Footer: typeof Footer;
  CloseTrigger: typeof CloseTrigger;
};

GlassModalWithSub.Backdrop = Backdrop;
GlassModalWithSub.Container = Container;
GlassModalWithSub.Dialog = Dialog;
GlassModalWithSub.Header = Header;
GlassModalWithSub.Heading = Heading;
GlassModalWithSub.Body = Body;
GlassModalWithSub.Footer = Footer;
GlassModalWithSub.CloseTrigger = CloseTrigger;

export {
  // WithSub 与 GlassModal 是同一对象（静态子组件运行时存在），
  // 统一导出带静态子组件声明的类型，让 `GlassModal.Backdrop` 等用法通过类型检查。
  GlassModalWithSub as GlassModal,
  GlassModalWithSub as GlassModalCompound,
};
export type { ModalProps as GlassModalProps };

/* ======================================================
 * GlassAlertDialog — Alert/confirm dialog（同一玻璃语言）
 * ====================================================== */

interface AlertDialogProps {
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
  children?: React.ReactNode;
}

const AlertDialogCtx = createContext<{ close: () => void }>({ close: () => {} });

function GlassAlertDialog({ isOpen, onOpenChange, children }: AlertDialogProps) {
  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onOpenChange(false);
    };
    window.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = prev;
    };
  }, [isOpen, onOpenChange]);

  if (!isOpen) return null;

  return createPortal(
    <AlertDialogCtx.Provider value={{ close: () => onOpenChange(false) }}>
      {children}
    </AlertDialogCtx.Provider>,
    document.body,
  );
}

function AlertDialogBackdrop({ className, children }: { className?: string; children?: React.ReactNode }) {
  const isNarrow = useIsBelowSm();
  return (
    <div
      className={cn(
        "lg-scrim fixed inset-0 z-[100] flex justify-center",
        // 窄屏：底部对齐（抽屉贴底）；宽屏：居中。
        isNarrow ? "items-end" : "items-center p-4",
        "[animation:lg-backdrop-in_var(--lg-dur-slow)_var(--lg-ease-emphasized)]",
        className,
      )}
    >
      {children}
    </div>
  );
}

function AlertDialogContainer({ className, children }: { className?: string; children?: React.ReactNode }) {
  return <div className={cn("w-full max-w-[400px]", className)}>{children}</div>;
}

function AlertDialogDialog({ className, children }: { className?: string; children?: React.ReactNode }) {
  const isNarrow = useIsBelowSm();
  return (
    <div
      role="alertdialog"
      aria-modal="true"
      className={cn(
        "lg-float-in lg-regular border border-separator/60",
        // 窄屏：底部抽屉。确认弹窗在手机上尤其需要贴底 —— 拇指够得到，
        // 且正文不会被居中布局挤成一小块。
        isNarrow ? "mobile-sheet w-full p-5 pb-6" : "rounded-2xl p-5",
        className,
      )}
    >
      {children}
    </div>
  );
}

const ICON_TONES: Record<string, string> = {
  success: "bg-success text-white",
  warning: "bg-warning text-white",
  danger: "bg-danger text-white",
  // primary 是用户可自定义的主题色，前景取 --primary-foreground（按亮度自动选）
  info: "bg-primary text-primary-foreground",
  default: "bg-default-400 text-white",
};

function AlertDialogIcon({ status = "info", className }: { status?: string; className?: string }) {
  return (
    <span className={cn("flex h-8 w-8 shrink-0 items-center justify-center rounded-full", ICON_TONES[status] ?? ICON_TONES.info, className)}>
      <svg width="15" height="15" viewBox="0 0 15 15" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
        <path d="M7.5 4.5v4M7.5 10.5h.01" />
        <circle cx="7.5" cy="7.5" r="6.2" />
      </svg>
    </span>
  );
}

function AlertDialogHeader({ className, children }: { className?: string; children?: React.ReactNode }) {
  return <div className={cn("flex items-center gap-3", className)}>{children}</div>;
}

function AlertDialogHeading({ className, children }: { className?: string; children?: React.ReactNode }) {
  return <h2 className={cn("text-lg font-semibold text-foreground", className)}>{children}</h2>;
}

function AlertDialogBody({ className, children }: { className?: string; children?: React.ReactNode }) {
  return <div className={cn("mt-3 text-sm text-muted", className)}>{children}</div>;
}

function AlertDialogFooter({ className, children }: { className?: string; children?: React.ReactNode }) {
  const isNarrow = useIsBelowSm();
  return (
    <div
      className={cn(
        "mt-5 flex gap-2",
        // 窄屏：按钮纵向铺满（拇指可达、点得准）；宽屏：右对齐横排。
        isNarrow
          ? "flex-col-reverse [&>*]:w-full"
          : "items-center justify-end",
        className,
      )}
    >
      {children}
    </div>
  );
}

function AlertDialogCloseTrigger({ className }: { className?: string }) {
  const { close } = useContext(AlertDialogCtx);
  return (
    <button
      type="button"
      aria-label="Close"
      onClick={close}
      className={cn(
        "lg-control absolute right-3 top-3 flex h-8 w-8 items-center justify-center rounded-xl text-muted",
        "[transition:transform_var(--lg-dur-press)_var(--lg-ease-spring),translate_var(--lg-dur-press)_var(--lg-ease-spring),scale_var(--lg-dur-press)_var(--lg-ease-spring),color_var(--lg-dur-fast)_var(--lg-ease-standard)]",
        "hover:text-foreground hover:-translate-y-px active:scale-90",
        className,
      )}
    >
      <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
        <path d="M2 2l10 10M12 2 2 12" />
      </svg>
    </button>
  );
}

const GlassAlertDialogWithSub = GlassAlertDialog as typeof GlassAlertDialog & {
  Backdrop: typeof AlertDialogBackdrop;
  Container: typeof AlertDialogContainer;
  Dialog: typeof AlertDialogDialog;
  Icon: typeof AlertDialogIcon;
  Header: typeof AlertDialogHeader;
  Heading: typeof AlertDialogHeading;
  Body: typeof AlertDialogBody;
  Footer: typeof AlertDialogFooter;
  CloseTrigger: typeof AlertDialogCloseTrigger;
};

GlassAlertDialogWithSub.Backdrop = AlertDialogBackdrop;
GlassAlertDialogWithSub.Container = AlertDialogContainer;
GlassAlertDialogWithSub.Dialog = AlertDialogDialog;
GlassAlertDialogWithSub.Icon = AlertDialogIcon;
GlassAlertDialogWithSub.Header = AlertDialogHeader;
GlassAlertDialogWithSub.Heading = AlertDialogHeading;
GlassAlertDialogWithSub.Body = AlertDialogBody;
GlassAlertDialogWithSub.Footer = AlertDialogFooter;
GlassAlertDialogWithSub.CloseTrigger = AlertDialogCloseTrigger;

export {
  GlassAlertDialogWithSub as GlassAlertDialog,
  GlassAlertDialogWithSub as GlassAlertDialogCompound,
};
export type { AlertDialogProps as GlassAlertDialogProps };
