import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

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

/**
 * 分段胶囊的尺寸档。
 *
 * - `md`（默认）：工具条里的常规档 —— 11px 小胶囊。
 * - `lg`：**页面级主开关**（首页的「推荐 / 关注」）—— 更大的字号与内边距，
 *   用来把它和**同一条工具条**里的次级筛选（游戏分区）区分开。
 *
 * # 为什么用尺寸而不是颜色建立层级
 *
 * 首页的工具条上同时有「数据源 Tab」和「分区筛选」两组互斥单选，它们
 * 之前是**同款同大的胶囊**、还各占一行 —— 扫一眼分不出哪两个是 Tab、
 * 哪七个是筛选，整片看着就是「很乱」。颜色已经没有余量可分（选中态要
 * 实底主色才能在玻璃上读出来），那就从尺寸下手：主开关大一档、次级
 * 筛选保持常规档，层级一眼可辨。
 */
export type FeedSegmentedSize = "md" | "lg";

const SEGMENTED_SIZE: Record<FeedSegmentedSize, string> = {
  md: "px-2.5 py-1 text-[11px] font-medium",
  /* 主开关要比常规档**明显**大一圈（字号 +1 级、内边距 +1 级、字重加粗），
   * 否则两组并排时层级差得太弱，「哪个是主开关」还是看不出来。 */
  lg: "px-4 py-2 text-[13px] font-semibold",
};

/**
 * 分段胶囊的强调档。
 *
 * - `solid`（默认）：**主开关**。选中态是实底主色（`lg-control lg-solid`）。
 * - `subtle`：**次级筛选**。选中态是主色的浅色底（`bg-primary/15`），不抢主色。
 *
 * # 为什么次级筛选按钮各自不用玻璃
 *
 * 一是**层级**：同一条工具条上同时有一个实底主色的主开关（推荐 / 关注）和
 * 一组同样实底主色的筛选芯片（七个游戏分区）时，两组互相抢眼，谁是主开关
 * 一眼看不出来 —— 那正是首页工具条显得乱的原因。改成浅主色底之后，主次
 * 一眼可辨。
 *
 * 二是**成本**：`lg-control` 的 `::before` 是一层活的 `backdrop-filter`，
 * 而 `globals.css` 末尾的性能预算是「同屏 ≤ 8 个」。七个筛选芯片各挂一层
 * 模糊，既超预算又只是小色块（模糊在小面积上几乎看不出收益）。
 * 需要完整磨砂底时，通过 `className` 给**整组**加一个 `lg-control`，
 * 共享单层模糊，不要给每个按钮各加一层。
 */
export type FeedSegmentedVariant = "solid" | "subtle";

export interface FeedSegmentedProps<T extends string | number> {
  options: FeedSegmentedOption<T>[];
  value: T;
  onChange: (value: T) => void;
  /** 整组的无障碍名称（必填：屏幕上不止一组胶囊） */
  ariaLabel: string;
  className?: string;
  /** 尺寸档，默认 `md`（工具条常规档） */
  size?: FeedSegmentedSize;
  /** 强调档，默认 `solid`（主开关） */
  variant?: FeedSegmentedVariant;
}

export function FeedSegmented<T extends string | number>({
  options,
  value,
  onChange,
  ariaLabel,
  className = "",
  size = "md",
  variant = "solid",
}: FeedSegmentedProps<T>) {
  return (
    <div
      role="group"
      aria-label={ariaLabel}
      className={cn("flex flex-wrap items-center gap-1.5", className)}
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
              "relative z-0 inline-flex shrink-0 items-center gap-1 rounded-full border",
              SEGMENTED_SIZE[size],
              /*
               * `background-color` 也要在过渡里：`subtle` 档的未选中态用
               * `lg-hoverable` 做 hover 反馈，而它是在宿主上改背景色的。
               * 过渡里漏掉这一项，hover 底色就是「啪」地一下出现。
               *
               * 玻璃档不受影响 —— `lg-glass-interactive` 的提亮走 `::before`
               * 上的过渡（globals.css），宿主这一条只管文字与边框。
               */
              "[transition:color_var(--lg-dur-fast)_var(--lg-ease-standard),border-color_var(--lg-dur-fast)_var(--lg-ease-standard),background-color_var(--lg-dur-fast)_var(--lg-ease-standard)]",
              "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50",
              variant === "subtle"
                ? active
                  ? // 次级筛选的选中态：浅主色底 + 主色文字。
                    // 按钮不带 `lg-control` —— 这一组动辄七八项，每项一层
                    // backdrop-filter 会顶穿同屏预算（见 globals.css 末尾）。
                    // 选中项也要有 hover 反馈（略加深），否则鼠标停在当前
                    // 选项上一点反应都没有，像是「按不动」。
                    "border-transparent bg-primary/15 text-primary-text hover:bg-primary/25"
                  : "border-transparent text-muted lg-hoverable hover:bg-foreground/[0.05] hover:text-foreground"
                : active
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
