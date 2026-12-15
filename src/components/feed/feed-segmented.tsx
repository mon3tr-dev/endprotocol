import type { ReactNode } from "react";

/**
 * 森空岛视图里的小号分段胶囊。
 *
 * # 为什么要抽出来
 *
 * 「一排等高的胶囊按钮、选中项是实底主色」这个控件在 feed 里出现了三处：
 * 推荐流的游戏筛选、消息中心的两段（互动提醒 / 活动中心）、作者主页的
 * 「作品 / 合集」。三处各写一遍的话，`lg-control` / `lg-solid` 这套玻璃 class
 * 组合迟早会在某一处漂移（历史教训：早先三处弹窗各自写了一遍关闭按钮，
 * 最后形状、尺寸、点击区域全不一样）。
 *
 * # 为什么是实底而不是玻璃
 *
 * 选中态用 `lg-control` + `lg-solid`：玻璃层的 tint 会把主色压成灰紫，
 * 深色主题下前景字直接读不出来（见 `components/ui/button.tsx` 里同一段注释）。
 * 未选中态才用 `lg-glass-interactive` 的玻璃底。
 *
 * # 为什么不用 `role="tablist"`
 *
 * 这里的语义是**筛选/切换**而不是 tabpanel 导航：选项不控制 tabpanel 的
 * 显隐，只是换一份数据。用 `role="group"` + `aria-pressed` 更贴近实际行为，
 * 也不会让屏幕阅读器期待 `aria-controls` 指向的面板。
 */
export interface FeedSegmentedOption<T extends string | number> {
  value: T;
  label: ReactNode;
  /** 右上角小圆点（有未读时给提示，不铺开数字） */
  dot?: boolean;
}

export interface FeedSegmentedProps<T extends string | number> {
  options: FeedSegmentedOption<T>[];
  value: T;
  onChange: (value: T) => void;
  /** 整组的无障碍名称（必填：屏幕上不止一组胶囊） */
  ariaLabel: string;
  className?: string;
}

export function FeedSegmented<T extends string | number>({
  options,
  value,
  onChange,
  ariaLabel,
  className = "",
}: FeedSegmentedProps<T>) {
  return (
    <div
      role="group"
      aria-label={ariaLabel}
      className={["flex flex-wrap items-center gap-1.5", className].join(" ")}
    >
      {options.map((option) => {
        const active = option.value === value;
        return (
          <button
            key={String(option.value)}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(option.value)}
            className={[
              "relative z-0 inline-flex shrink-0 items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-medium",
              "[transition:color_var(--lg-dur-fast)_var(--lg-ease-standard),border-color_var(--lg-dur-fast)_var(--lg-ease-standard)]",
              "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50",
              active
                ? "lg-control lg-solid border-primary/60 bg-primary text-primary-foreground shadow-[inset_0_1px_1px_var(--lg-edge-glint)]"
                : "lg-control lg-glass-interactive border-separator/70 text-muted hover:text-foreground",
            ].join(" ")}
          >
            {option.label}
            {option.dot ? (
              /*
               * 未读提示用小圆点而不是数字：这里的数字是「有没有新东西」，
               * 精确条数对用户没有决策价值，反而会在胶囊里挤出一行小字。
               * 颜色跟随文字（选中态是主色前景），避免在主色底上再压一个红点。
               */
              <span
                aria-hidden
                className="h-1.5 w-1.5 shrink-0 rounded-full bg-current"
              />
            ) : null}
          </button>
        );
      })}
    </div>
  );
}
