import type { InputHTMLAttributes } from "react";
import { cn } from "@/lib/utils";

/**
 * 登录表单里的玻璃输入框。
 *
 * **为什么包一层**：`<input>` 是替换元素，`::before` 不渲染，所以 `lg-field`
 * 直接挂在 input 上只会退化成一块 88% 的实底色、没有玻璃质感（见 globals.css
 * 的 `:is(input, textarea, select).lg-field`）。这里照 navbar 搜索框的做法，
 * 把材质画在包裹用的 div 上、input 自身透明，字段就和其它控件
 * （GlassSelect / GlassButton）用的是同一块毛玻璃。
 *
 * **修的是什么**：这几个字段原先用 `lg-inset`（`foreground` 40% 的实色块），
 * 深色主题下是一块比周围亮一截、没有边缘高光的灰板，和弹窗里其余玻璃控件
 * 完全不是一个材质。
 *
 * **焦点环为什么用 outline**：`.lg-field` 的 `border` / `box-shadow` 是非分层
 * 声明，优先级高于 `@layer utilities` 里的 `ring-*` / `border-*`，写成
 * `focus-within:ring-2` 不会显示；outline 没有这个冲突，且能跟圆角走。
 */
export function GlassFieldInput({
  className,
  ...props
}: InputHTMLAttributes<HTMLInputElement>) {
  return (
    <div
      className={cn(
        "lg-field flex h-11 w-full items-center rounded-xl px-4",
        "[transition:box-shadow_var(--lg-dur-fast)_var(--lg-ease-standard)]",
        "focus-within:outline-2 focus-within:outline-primary",
        "has-[:disabled]:opacity-50",
      )}
    >
      <input
        {...props}
        className={cn(
          "h-full w-full min-w-0 bg-transparent text-foreground outline-none placeholder:text-muted/70",
          className,
        )}
      />
    </div>
  );
}
