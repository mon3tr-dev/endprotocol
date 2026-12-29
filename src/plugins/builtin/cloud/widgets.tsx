import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { GlassChip, type GlassChipTone } from "@/components/ui/glass";
import type { CloudCheckinStatus } from "@/utils/cloudService";
import { checkinStatusTone } from "./shared";

/** 键值信息小块（服务器/会话/任务详情通用）。 */
export function InfoTile({
  label,
  value,
  icon,
  mono,
}: {
  label: string;
  value: ReactNode;
  icon?: ReactNode;
  mono?: boolean;
}) {
  return (
    <div className="min-w-0 rounded-xl border border-separator/70 px-3 py-2">
      <p className="flex items-center gap-1 text-[11px] text-muted">
        {icon}
        {label}
      </p>
      <div
        className={`mt-0.5 break-words text-sm font-medium ${mono ? "font-mono text-xs" : ""}`}
      >
        {value}
      </div>
    </div>
  );
}

/** 数字磁贴，可点击时呈现按钮样式。 */
export function StatTile({
  label,
  value,
  color,
  active,
  onClick,
}: {
  label: string;
  value: number;
  color?: string;
  active?: boolean;
  onClick?: () => void;
}) {
  const body = (
    <>
      <p
        className="text-xl font-semibold leading-tight tabular-nums"
        style={color ? { color } : undefined}
      >
        {value}
      </p>
      <p className="mt-0.5 text-[11px] text-muted">{label}</p>
    </>
  );
  if (!onClick) {
    return (
      <div className="rounded-xl border border-separator/70 px-3 py-2.5">{body}</div>
    );
  }
  return (
    <button
      type="button"
      onClick={onClick}
      className={`rounded-xl border px-3 py-2.5 text-left transition-colors ${
        active ? "border-primary bg-primary/10" : "border-separator/70 hover:border-primary/50"
      }`}
    >
      {body}
    </button>
  );
}

export function CheckinStatusChip({
  status,
}: {
  status: CloudCheckinStatus | "never" | null;
}) {
  const { t } = useTranslation();
  const key = status ?? "never";
  return (
    <GlassChip color={checkinStatusTone(status)} size="sm" variant="soft">
      {t(`cloud_page.status.${key}`)}
    </GlassChip>
  );
}

/** 卡片统一的小节标题行。 */
export function SectionHeading({
  icon,
  title,
  desc,
  right,
}: {
  icon: ReactNode;
  title: string;
  desc?: string;
  right?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-start gap-3">
      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-separator/70 bg-background/40 text-primary">
        {icon}
      </div>
      <div className="min-w-0 flex-1">
        <h2 className="text-base font-semibold">{title}</h2>
        {desc && (
          <p className="mt-1 text-sm leading-relaxed text-muted">{desc}</p>
        )}
      </div>
      {right && <div className="shrink-0">{right}</div>}
    </div>
  );
}

export type { GlassChipTone };
