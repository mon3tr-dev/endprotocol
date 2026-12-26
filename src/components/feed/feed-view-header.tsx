import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { GlassButton } from "@/components/ui/glass";
import { ChevronLeftIcon } from "@/components/ui/app-icon";

/**
 * 森空岛内容视图（详情 / 搜索 / 作者主页）的统一顶栏。
 *
 * # 为什么三个视图共用一个顶栏
 *
 * 这三个视图都是「整窗内容页」而不是弹窗，都需要同一个东西：**左上角返回键**。
 * 各自写一份的话，返回键的位置、尺寸、图标、点击区域会慢慢漂移（历史上
 * 三个弹窗就各自写了一遍关闭按钮，其中一个还是浮在视频上的白色圆形）。
 *
 * # 返回键而不是关闭键
 *
 * 语义上这些是**页面**：进去、看完、回来。所以用 `ChevronLeftIcon`（返回箭头）
 * 而不是 `×`（关闭）。用户按返回回到上一个视图，而不是「关掉一个浮层」。
 *
 * # 布局约束
 *
 * 顶栏是 `shrink-0` 的定高条（`h-12`），标题 `min-w-0 truncate` 吃掉剩余宽度，
 * 右侧 `actions` 区 `shrink-0` 固定 —— 这样标题再长也不会把右侧按钮挤出屏幕。
 */
export function FeedViewHeader({
  title,
  subtitle,
  onBack,
  actions,
  /** 视频等深色背景上要用浅色文字（默认跟随主题） */
  tone = "default",
}: {
  title?: ReactNode;
  /** 可选的第二行说明（标题下方的弱化小字） */
  subtitle?: ReactNode;
  onBack: () => void;
  actions?: ReactNode;
  tone?: "default" | "onMedia";
}) {
  const { t } = useTranslation();
  const onMedia = tone === "onMedia";

  return (
    <header
      className={[
        "flex h-12 shrink-0 items-center gap-1.5 pr-3 narrow:h-14 narrow:px-2 narrow:pr-3",
        onMedia ? "px-1.5" : "border-b border-separator/50 px-1.5",
      ].join(" ")}
    >
      <GlassButton
        isIconOnly
        variant={onMedia ? "ghost" : "tertiary"}
        size="sm"
        onPress={onBack}
        aria-label={t("media_feed_page.back")}
        title={t("media_feed_page.back")}
        className={
          onMedia
            ? // 压在视频画面上：玻璃按钮在黑色画面上会糊成一块，改用半透明圆底
              "shrink-0 rounded-full bg-black/45 text-white hover:bg-black/70 narrow:h-11 narrow:w-11"
            : "shrink-0 narrow:h-11 narrow:w-11"
        }
      >
        <ChevronLeftIcon size={18} />
      </GlassButton>

      <div className="flex min-w-0 flex-1 flex-col justify-center">
        <h2
          className={[
            "min-w-0 truncate text-sm font-semibold leading-tight",
            onMedia ? "text-white/95" : "text-foreground",
          ].join(" ")}
        >
          {title}
        </h2>
        {subtitle ? (
          <p
            className={[
              "min-w-0 truncate text-[11px] leading-tight",
              onMedia ? "text-white/65" : "text-muted",
            ].join(" ")}
          >
            {subtitle}
          </p>
        ) : null}
      </div>

      {actions ? (
        <div className="flex shrink-0 items-center gap-1.5 narrow:gap-2 narrow:[&_button]:min-h-10">
          {actions}
        </div>
      ) : null}
    </header>
  );
}
