import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { GlassButton, GlassChip, GlassSpinner } from "@/components/ui/glass";
import { pushGlobalAlert } from "@/components/ui/global-alert";
import {
  CloudIcon,
  DownloadIcon,
  RefreshIcon,
  UploadIcon,
} from "@/components/ui/app-icon";
import { useSupportsHover } from "@/hooks/useMediaQuery";
import {
  cloudGachaSync,
  type CloudGachaRoleSummary,
  type CloudGachaSyncResponse,
  type CloudOverview,
} from "@/utils/cloudService";
import {
  gachaSyncStateOf,
  refreshGachaRoles,
  useAutoSyncPreference,
  useCloudSession,
  useGachaSyncStore,
  type GachaSyncState,
} from "./syncStore";
import {
  formatCountdown,
  formatMsTime,
  formatRelative,
  GACHA_STATE_COLOR,
} from "./shared";

/**
 * 悬停展开的徽标浮层（flyout）。
 *
 * 不用 GlassTooltip：它的浮层是 `pointer-events-none` 的纯提示，这里需要
 * 用户把鼠标移进浮层点按钮。窄屏（无悬停能力）退化为点击展开。
 */
function HoverFlyout({
  trigger,
  children,
  align = "end",
}: {
  trigger: (open: boolean) => React.ReactNode;
  children: React.ReactNode;
  align?: "start" | "end";
}) {
  const canHover = useSupportsHover();
  const [open, setOpen] = useState(false);
  const closeTimer = useRef<number | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);

  const scheduleClose = () => {
    if (closeTimer.current !== null) window.clearTimeout(closeTimer.current);
    closeTimer.current = window.setTimeout(() => setOpen(false), 180);
  };
  const cancelClose = () => {
    if (closeTimer.current !== null) {
      window.clearTimeout(closeTimer.current);
      closeTimer.current = null;
    }
  };

  useEffect(
    () => () => {
      if (closeTimer.current !== null) window.clearTimeout(closeTimer.current);
    },
    [],
  );

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    return () => window.removeEventListener("pointerdown", onPointerDown, true);
  }, [open]);

  const hoverProps = canHover
    ? {
        onMouseEnter: () => {
          cancelClose();
          setOpen(true);
        },
        onMouseLeave: scheduleClose,
      }
    : {};

  return (
    <div
      ref={rootRef}
      className="relative inline-flex"
      {...hoverProps}
    >
      <button
        type="button"
        className="inline-flex"
        onClick={() => {
          cancelClose();
          setOpen((value) => !value);
        }}
        aria-expanded={open}
      >
        {trigger(open)}
      </button>
      {open && (
        <div
          className={`lg-regular absolute top-full z-50 mt-2 w-80 max-w-[calc(100vw-2rem)] rounded-xl border border-separator/60 p-3 shadow-lg ${
            align === "end" ? "right-0" : "left-0"
          }`}
        >
          {children}
        </div>
      )}
    </div>
  );
}

/** 徽标共用的小胶囊外形。 */
function BadgePill({
  tone,
  children,
}: {
  tone: "success" | "primary" | "warning" | "danger" | "default";
  children: React.ReactNode;
}) {
  const toneClass = {
    success: "border-success/40 bg-success/10 text-success-text",
    primary: "border-primary/40 bg-primary/10 text-primary-text",
    warning: "border-warning/40 bg-warning/10 text-warning-text",
    danger: "border-danger/40 bg-danger/10 text-danger-text",
    default: "border-separator/70 bg-foreground/5 text-muted",
  }[tone];
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium leading-none ${toneClass}`}
    >
      {children}
    </span>
  );
}

function stateBadgeTone(state: GachaSyncState): "success" | "primary" | "warning" | "danger" | "default" {
  if (state === "upToDate") return "success";
  if (state === "localNewer" || state === "remoteNewer") return "primary";
  if (state === "unauthorized") return "warning";
  return "default";
}

/**
 * 抽卡记录云端同步徽标：注入在抽卡分析页头部。
 * 悬停展开 flyout：当前角色对比、同步/上传/下载快捷操作、全部角色摘要。
 */
export function GachaSyncBadge({
  game,
  roleId,
}: {
  game: string;
  roleId: string | null | undefined;
}) {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const session = useCloudSession();
  const store = useGachaSyncStore();
  const { mode: autoSync } = useAutoSyncPreference();
  const [busy, setBusy] = useState<string | null>(null);

  const available = Boolean(session.config?.loggedIn);
  const role = available
    ? store.roles.find((item) => item.roleKey === `${game}:${roleId ?? ""}`) ?? null
    : null;

  const state: GachaSyncState | "unknown" = role
    ? gachaSyncStateOf(role)
    : "unknown";

  const labelKey =
    state === "unknown"
      ? role
        ? "cloud_page.gacha.state_unauthorized"
        : "cloud_page.badge.gacha_none"
      : `cloud_page.gacha.state_${state}`;

  const tone = state === "unknown" ? "default" : stateBadgeTone(state);

  const doSync = async (action: "sync" | "upload" | "download", target: CloudGachaRoleSummary) => {
    setBusy(action);
    const result =
      action === "sync"
        ? await cloudGachaSync(
            target.roleKey,
            autoSync === "cloud" || autoSync === "local" ? autoSync : null,
          )
        : action === "upload"
          ? await store.runAction("upload", target)
          : await store.runAction("download", target);
    setBusy(null);
    if (action === "sync") {
      const r = result as { ok: boolean; error?: string; value?: unknown };
      if (!r.ok) {
        pushGlobalAlert("danger", r.error ?? "");
        return;
      }
      const mode = (r.value as CloudGachaSyncResponse).mode;
      pushGlobalAlert("success", t(`cloud_page.gacha.result_mode_${mode}`));
      void refreshGachaRoles();
    } else if (!result.ok) {
      pushGlobalAlert("danger", result.error ?? "");
      return;
    }
    window.dispatchEvent(new CustomEvent("gachaCloudSynced"));
  };

  if (!session.loaded) {
    return (
      <BadgePill tone="default">
        <GlassSpinner size="sm" className="h-3 w-3" />
        {t("cloud_page.badge.loading")}
      </BadgePill>
    );
  }
  if (!available) {
    return (
      <button
        type="button"
        onClick={() => navigate("/cloud")}
        className="inline-flex"
        title={t("cloud_page.badge.not_logged_in")}
      >
        <BadgePill tone="default">
          <CloudIcon className="h-3.5 w-3.5" />
          {t("cloud_page.badge.cloud_off")}
        </BadgePill>
      </button>
    );
  }

  return (
    <HoverFlyout
      trigger={(open) => (
        <BadgePill tone={tone}>
          <span
            aria-hidden
            className="h-1.5 w-1.5 rounded-full"
            style={{
              backgroundColor:
                state !== "unknown" ? GACHA_STATE_COLOR[state] : "currentColor",
              opacity: open ? 1 : 0.8,
            }}
          />
          {t(labelKey)}
          {store.summary.total > 0 && (
            <span className="tabular-nums opacity-70">
              {store.summary.byState.localNewer + store.summary.byState.remoteNewer > 0
                ? `· ${t("cloud_page.badge.pending_count", {
                    count:
                      store.summary.byState.localNewer +
                      store.summary.byState.remoteNewer,
                  })}`
                : ""}
            </span>
          )}
        </BadgePill>
      )}
    >
      <div className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <p className="text-xs font-semibold text-foreground">
            {t("cloud_page.badge.gacha_title")}
          </p>
          <GlassChip size="sm" variant="soft" color={tone === "default" ? "default" : tone}>
            {t(labelKey)}
          </GlassChip>
        </div>

        {role ? (
          <div className="space-y-1.5 rounded-xl border border-separator/70 bg-background/30 p-2.5 text-xs text-muted">
            <p className="truncate text-sm font-medium text-foreground">
              {role.nickname || role.roleId}
            </p>
            <p>
              {t("cloud_page.gacha.local_label")}:{" "}
              {role.localAvailable
                ? t("cloud_page.gacha.stat_char_records", { count: role.localRecordCount })
                : t("cloud_page.gacha.no_local_short")}
              {" · "}
              {formatMsTime(role.localLastSyncTime, i18n.language)}
            </p>
            <p>
              {t("cloud_page.gacha.cloud_label")}:{" "}
              {role.cloudRevision > 0
                ? `${t("cloud_page.gacha.cloud_revision", { revision: role.cloudRevision })} · ${t(
                    "cloud_page.gacha.stat_char_records",
                    { count: role.cloudRecordCount },
                  )}`
                : t("cloud_page.gacha.not_uploaded")}
              {role.cloudLastSyncTime
                ? ` · ${formatRelative(role.cloudLastSyncTime, i18n.language)}`
                : ""}
            </p>
            <div className="flex flex-wrap gap-1.5 pt-1">
              <GlassButton
                variant="primary"
                size="sm"
                isDisabled={!role.localAvailable || !role.authorized || busy !== null}
                isLoading={busy === "sync"}
                onPress={() => void doSync("sync", role)}
                startContent={<RefreshIcon className="h-3.5 w-3.5" />}
              >
                {t("cloud_page.gacha.action_sync")}
              </GlassButton>
              <GlassButton
                variant="outline"
                size="sm"
                isDisabled={!role.localAvailable || !role.authorized || busy !== null}
                isLoading={busy === "upload"}
                onPress={() => void doSync("upload", role)}
                startContent={<UploadIcon className="h-3.5 w-3.5" />}
              >
                {t("cloud_page.gacha.action_upload")}
              </GlassButton>
              <GlassButton
                variant="outline"
                size="sm"
                isDisabled={role.cloudRevision <= 0 || busy !== null}
                isLoading={busy === "download"}
                onPress={() => void doSync("download", role)}
                startContent={<DownloadIcon className="h-3.5 w-3.5" />}
              >
                {t("cloud_page.gacha.action_download")}
              </GlassButton>
            </div>
          </div>
        ) : (
          <p className="text-xs text-muted">{t("cloud_page.badge.gacha_no_role")}</p>
        )}

        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted">
          <span>
            {t("cloud_page.badge.auto_sync")}:{" "}
            {t(`cloud_page.gacha.auto_sync_${autoSync ?? "off"}`)}
          </span>
          <span>
            {t("cloud_page.badge.roles_pending", {
              count:
                store.summary.byState.localNewer + store.summary.byState.remoteNewer,
            })}
          </span>
        </div>

        <div className="flex justify-end gap-2 border-t border-separator/60 pt-2">
          <GlassButton
            variant="tertiary"
            size="sm"
            onPress={() => navigate("/cloud/settings")}
          >
            {t("cloud_page.badge.open_settings")}
          </GlassButton>
          <GlassButton
            variant="secondary"
            size="sm"
            onPress={() => navigate("/cloud")}
          >
            {t("cloud_page.badge.open_cloud")}
          </GlassButton>
        </div>
      </div>
    </HoverFlyout>
  );
}

/**
 * 云端签到徽标：注入在每日签到页头部。
 * 展示云端托管签到是否开启、该角色今日结果与下次任务时间。
 */
export function CloudCheckinBadge({
  overview,
  cloudEnabled,
}: {
  /** 由宿主页面按需拉取（未登录/失败时传 null 即不渲染）。 */
  overview: CloudOverview | null;
  cloudEnabled: boolean;
}) {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();

  if (!overview) return null;

  const stats = overview.roles;
  const failed = stats.failed;
  const tone: "success" | "primary" | "warning" | "danger" | "default" =
    !cloudEnabled
      ? "default"
      : failed > 0
        ? "danger"
        : stats.success + stats.alreadySigned > 0
          ? "success"
          : "primary";

  return (
    <HoverFlyout
      trigger={() => (
        <BadgePill tone={tone}>
          <CloudIcon className="h-3.5 w-3.5" />
          {t(
            cloudEnabled
              ? failed > 0
                ? "cloud_page.badge.checkin_failed"
                : "cloud_page.badge.checkin_on"
              : "cloud_page.badge.checkin_off",
          )}
        </BadgePill>
      )}
    >
      <div className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <p className="text-xs font-semibold text-foreground">
            {t("cloud_page.badge.checkin_title")}
          </p>
          <GlassChip size="sm" variant="soft" color={tone === "default" ? "default" : tone}>
            {t(cloudEnabled ? "cloud_page.account.cloud_enabled" : "cloud_page.badge.checkin_off")}
          </GlassChip>
        </div>
        <div className="grid grid-cols-3 gap-2 text-center">
          {(
            [
              ["success", stats.success],
              ["already", stats.alreadySigned],
              ["failed", stats.failed],
            ] as const
          ).map(([key, value]) => (
            <div key={key} className="rounded-xl border border-separator/70 px-2 py-1.5">
              <p className="text-base font-semibold tabular-nums text-foreground">{value}</p>
              <p className="text-[10px] text-muted">
                {t(`cloud_page.badge.count_${key}`)}
              </p>
            </div>
          ))}
        </div>
        <div className="space-y-1 text-[11px] text-muted">
          <p>
            {t("cloud_page.checkin.next_primary")}:{" "}
            {formatCountdown(overview.schedule.nextPrimaryAt, i18n.language)} ·{" "}
            {formatMsTime(
              overview.schedule.nextPrimaryAt ? new Date(overview.schedule.nextPrimaryAt).getTime() : null,
              i18n.language,
            )}
          </p>
          <p>
            {t("cloud_page.badge.pending_today", { count: stats.pendingToday })} ·{" "}
            {t("cloud_page.badge.enabled_roles", { count: stats.cloudSignEnabled })}
          </p>
        </div>
        <div className="flex justify-end border-t border-separator/60 pt-2">
          <GlassButton variant="secondary" size="sm" onPress={() => navigate("/cloud")}>
            {t("cloud_page.badge.open_cloud")}
          </GlassButton>
        </div>
      </div>
    </HoverFlyout>
  );
}

/** 供签到页取数：返回该账号是否开启云端签到 + 今日概览；失败/未登录返回 null。 */
export function useCloudCheckinSummary(): {
  overview: CloudOverview | null;
  cloudEnabled: boolean;
  ready: boolean;
} {
  const session = useCloudSession();
  const [overview, setOverview] = useState<CloudOverview | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let cancelled = false;
    if (!session.loaded) return;
    if (!session.config?.loggedIn) {
      setOverview(null);
      setReady(true);
      return;
    }
    void (async () => {
      const { cloudGetOverview } = await import("@/utils/cloudService");
      const result = await cloudGetOverview();
      if (cancelled) return;
      setOverview(result.ok ? result.value : null);
      setReady(true);
    })();
    return () => {
      cancelled = true;
    };
  }, [session.loaded, session.config?.loggedIn]);

  return {
    overview,
    cloudEnabled: Boolean(session.config?.user?.cloudEnabled),
    ready,
  };
}

