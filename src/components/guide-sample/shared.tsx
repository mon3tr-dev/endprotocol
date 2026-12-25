import type { ReactNode } from "react";
import clsx from "clsx";
import { useTranslation } from "react-i18next";
import { GlassButton, GlassTooltip } from "@/components/ui/glass";
import { ChevronDownIcon, RefreshIcon } from "@/components/ui/app-icon";
import { AccountNameLine } from "@/components/ui/game-badge";
import { CardIcon } from "@/components/icons";
import { guideSnapshot } from "@/data/guideSnapshot";

/**
 * 引导模板统一使用的「当前时间」。
 *
 * 取快照采集时刻而不是 `Date.now()`：倒计时、制造进度、招募剩余时间都基于
 * 同一份数据快照，用固定值才能让引导预览稳定不跳秒。
 */
export const GUIDE_NOW_MS = guideSnapshot.meta.capturedAtMs;

export function useGuideIsZh(): boolean {
  const { i18n } = useTranslation();
  return i18n.language.startsWith("zh");
}

/** 固定在左下角的「示例数据」提示：不参与页面布局，也不阻挡任何交互。 */
export function GuideMarker() {
  const { t } = useTranslation();
  return (
    <div className="pointer-events-none fixed bottom-3 left-3 z-30 inline-flex items-center gap-1.5 rounded-full border border-primary/30 bg-primary/10 px-2.5 py-1 text-[11px] font-medium text-primary backdrop-blur-sm">
      <span className="h-1.5 w-1.5 rounded-full bg-primary" aria-hidden="true" />
      {t("oobe.sample.badge")}
    </div>
  );
}

/** 页头右侧的账户切换按钮（静态展示，不响应点击）。 */
export function GuideAccountButton({
  game,
  name,
}: {
  game?: string | null;
  name: string;
}) {
  return (
    <GlassButton
      variant="ghost"
      tabIndex={-1}
      endContent={<ChevronDownIcon size={14} />}
      className="lg-material border border-separator/70 max-w-48 pointer-events-none"
    >
      <AccountNameLine game={game} className="max-w-full">
        {name}
      </AccountNameLine>
    </GlassButton>
  );
}

/** 页头右侧的刷新按钮（静态展示，不响应点击）。 */
export function GuideRefreshButton({ label }: { label?: string }) {
  const { t } = useTranslation();
  const text = label ?? t("common.refresh");
  return (
    <GlassTooltip>
      <GlassButton
        isIconOnly
        variant="ghost"
        size="sm"
        tabIndex={-1}
        aria-label={text}
        className="text-muted lg-hoverable rounded-xl pointer-events-none"
      >
        <RefreshIcon size={20} />
      </GlassButton>
      <GlassTooltip.Content>{text}</GlassTooltip.Content>
    </GlassTooltip>
  );
}

/** 页头图标 + 标题 + 副标题（各数据页的统一页头样式）。 */
export function GuidePageHeading({
  iconKey,
  title,
  subtitle,
  actions,
  className,
}: {
  iconKey?: string;
  title: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={clsx(
        "flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-5",
        className,
      )}
    >
      <div className="flex items-center gap-3 min-w-0">
        {iconKey ? (
          <CardIcon
            iconKey={iconKey}
            size={28}
            className="text-primary-text shrink-0"
          />
        ) : null}
        <div className="min-w-0">
          <h1 className="text-2xl lg:text-3xl font-bold text-foreground tracking-tight">
            {title}
          </h1>
          {subtitle ? (
            <p className="text-foreground/70 mt-1 text-sm truncate">{subtitle}</p>
          ) : null}
        </div>
      </div>
      {actions ? (
        <div className="flex items-center gap-2 shrink-0">{actions}</div>
      ) : null}
    </div>
  );
}

/** `YYYY-MM-DD`（本地时区），用于账户创建日期等展示。 */
export function formatGuideDate(ts: string | number | undefined): string {
  if (!ts) return "--";
  const num = typeof ts === "number" ? ts : parseInt(ts, 10);
  if (isNaN(num)) return String(ts);
  const ms = num > 1e12 ? num : num * 1000;
  const d = new Date(ms);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/** 百分比夹紧工具。 */
export function guidePercent(current: number, max: number): number {
  if (!Number.isFinite(current) || !Number.isFinite(max) || max <= 0) return 0;
  return Math.min(100, Math.max(0, (current / max) * 100));
}
