import { cn } from "@/lib/utils";

export interface GlassCardProps extends React.HTMLAttributes<HTMLDivElement> {
  isPressable?: boolean;
  onPress?: () => void;
  shadow?: "none" | "sm" | "md" | "lg";
}

/**
 * GlassCard — 内容层标准材质（玻璃卡片）。
 *
 * 用 `.lg-material`：真模糊（`backdrop-filter`）+ 噪点 + 边缘柔光。
 * 早先这里的注释写「内容层不使用实时模糊」，那是把 HIG 的「内容层不用
 * Liquid Glass 功能材质」误读成了「内容层不能有模糊」—— 结果是卡片在壁纸上
 * 只剩压暗/透明，完全没有玻璃质感。详见 `globals.css` 里 `.lg-material`
 * 上方的「修正记录」。
 *
 * ⚠️ 因此本组件适合**同时挂载实例数有上限**的位置。未虚拟化、会随内容无限
 * 增长的列表请用 `.lg-material-flat`（同族观感、无模糊）；有严格虚拟窗口限制
 * 的列表可用 `.lg-material`，但必须遵守并发模糊层预算。Feed 首页的专用样式见
 * `feed/feed-card.tsx`。
 */
function GlassCard({
  isPressable = false,
  onPress,
  shadow = "none",
  className,
  children,
  ...rest
}: GlassCardProps) {
  if (isPressable) {
    return (
      <button
        type="button"
        onClick={onPress}
        className={cn(
          "lg-material rounded-xl border border-separator overflow-hidden text-left w-full",
          // 反馈：上浮 + 轻微放大 + 阴影加深（transform/box-shadow 合成友好）。
          // 位移走 press 档 + glide：fast 档的 150ms 让 2px 上跳看着像弹。
          "[transition:transform_var(--lg-dur-press)_var(--lg-ease-glide),translate_var(--lg-dur-press)_var(--lg-ease-glide),scale_var(--lg-dur-press)_var(--lg-ease-glide),box-shadow_var(--lg-dur-press)_var(--lg-ease-standard)] cursor-pointer",
          "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50",
          // 只有真正能悬停的设备才做 hover 上浮：触屏上 hover 会「粘住」，
          // 卡片会保持放大/抬起的姿态，看上去像被按住不放。
          "lg:hover:-translate-y-1 lg:hover:scale-[1.02] lg:hover:shadow-lg active:translate-y-0 active:scale-[0.99]",
          shadow === "sm" && "shadow-sm",
          shadow === "md" && "shadow-md",
          shadow === "lg" && "shadow-lg",
          className,
        )}
        {...(rest as React.HTMLAttributes<HTMLButtonElement>)}
      >
        {children}
      </button>
    );
  }
  return (
    <div
      className={cn(
        "lg-material rounded-xl border border-separator overflow-hidden",
        "[transition:transform_var(--lg-dur-press)_var(--lg-ease-glide),translate_var(--lg-dur-press)_var(--lg-ease-glide),scale_var(--lg-dur-press)_var(--lg-ease-glide),box-shadow_var(--lg-dur-press)_var(--lg-ease-standard)]",
        "lg:hover:-translate-y-1 lg:hover:scale-[1.01] lg:hover:shadow-lg",
        shadow === "sm" && "shadow-sm",
        shadow === "md" && "shadow-md",
        shadow === "lg" && "shadow-lg",
        className,
      )}
      {...rest}
    >
      {children}
    </div>
  );
}

interface CardProps extends React.HTMLAttributes<HTMLDivElement> {
  shadow?: "none" | "sm" | "md" | "lg";
}

function Card({ shadow = "none", className, children, ...rest }: CardProps) {
  return (
    <div
      className={cn(
        "lg-material rounded-xl border border-separator",
        shadow === "sm" && "shadow-sm",
        shadow === "md" && "shadow-md",
        shadow === "lg" && "shadow-lg",
        className,
      )}
      {...rest}
    >
      {children}
    </div>
  );
}

function CardHeader({
  className,
  children,
  ...rest
}: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div className={cn("flex flex-col space-y-1.5 p-6", className)} {...rest}>
      {children}
    </div>
  );
}

function CardTitle({
  className,
  children,
  ...rest
}: React.HTMLAttributes<HTMLHeadingElement>) {
  return (
    <h3
      className={cn(
        "text-lg font-semibold leading-none tracking-tight",
        className,
      )}
      {...rest}
    >
      {children}
    </h3>
  );
}

function CardDescription({
  className,
  children,
  ...rest
}: React.HTMLAttributes<HTMLParagraphElement>) {
  return (
    <p className={cn("text-sm text-muted", className)} {...rest}>
      {children}
    </p>
  );
}

function CardContent({
  className,
  children,
  ...rest
}: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div className={cn("p-6 pt-0", className)} {...rest}>
      {children}
    </div>
  );
}

function CardFooter({
  className,
  children,
  ...rest
}: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div className={cn("flex items-center p-6 pt-0", className)} {...rest}>
      {children}
    </div>
  );
}

export {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
  CardFooter,
  GlassCard,
};
