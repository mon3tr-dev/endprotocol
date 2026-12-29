import type { CloudCheckinStatus, CloudRunStatus } from "@/utils/cloudService";
import type { GlassChipTone } from "@/components/ui/glass";
import type { GachaSyncState } from "./syncStore";

export function formatTime(value: string | null | undefined, language: string): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString(language.startsWith("zh") ? "zh-CN" : "en-US", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function formatMsTime(value: number | null | undefined, language: string): string {
  if (value === null || value === undefined) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleString(language.startsWith("zh") ? "zh-CN" : "en-US", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** 相对时间（“3 小时前”），超过 7 天退回日期。 */
export function formatRelative(
  value: string | number | null | undefined,
  language: string,
): string {
  if (value === null || value === undefined) return "";
  const time = typeof value === "number" ? value : new Date(value).getTime();
  if (Number.isNaN(time)) return "";
  const diff = Date.now() - time;
  const zh = language.startsWith("zh");
  const minutes = Math.floor(diff / 60_000);
  if (minutes < 1) return zh ? "刚刚" : "just now";
  if (minutes < 60) return zh ? `${minutes} 分钟前` : `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return zh ? `${hours} 小时前` : `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days <= 7) return zh ? `${days} 天前` : `${days}d ago`;
  return formatTime(typeof value === "number" ? new Date(value).toISOString() : value, language);
}

/** 距离下一次定时任务的倒计时（分钟粒度）。 */
export function formatCountdown(
  value: string | null | undefined,
  language: string,
): string {
  if (!value) return "";
  const time = new Date(value).getTime();
  if (Number.isNaN(time)) return "";
  const diff = time - Date.now();
  const zh = language.startsWith("zh");
  if (diff <= 0) return zh ? "进行中" : "due";
  const hours = Math.floor(diff / 3_600_000);
  const minutes = Math.floor((diff % 3_600_000) / 60_000);
  if (hours >= 24) return zh ? `${Math.floor(hours / 24)} 天后` : `${Math.floor(hours / 24)}d`;
  return zh ? `${hours} 小时 ${minutes} 分后` : `${hours}h ${minutes}m`;
}

export function checkinStatusTone(
  status: CloudCheckinStatus | "never" | null,
): GlassChipTone {
  if (status === "success") return "success";
  if (status === "already_signed") return "primary";
  if (status === "failed") return "danger";
  return "default";
}

export function runStatusTone(status: CloudRunStatus): GlassChipTone {
  if (status === "completed") return "success";
  if (status === "failed") return "danger";
  if (status === "running") return "primary";
  return "default";
}

/** 抽卡同步状态的语义色（图表与徽标共用同一映射）。 */
export const GACHA_STATE_COLOR: Record<GachaSyncState, string> = {
  localNewer: "#38bdf8",
  remoteNewer: "#a78bfa",
  upToDate: "#34d399",
  never: "#94a3b8",
  unauthorized: "#f59e0b",
};

/** 签到结果的语义色（环形图 / 趋势图共用）。 */
export const CHECKIN_COLOR = {
  success: "#34d399",
  already: "#38bdf8",
  failed: "#f43f5e",
  pending: "#94a3b8",
  disabled: "#475569",
} as const;
