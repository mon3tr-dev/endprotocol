import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  GlassButton,
  GlassChip,
  GlassModal,
  GlassSpinner,
  GlassSwitch,
  type GlassChipTone,
} from "@/components/ui/glass";
import { pushGlobalAlert } from "@/components/ui/global-alert";
import { RefreshIcon } from "@/components/ui/app-icon";
import type { CloudGachaMergeConflict, CloudGachaMergeResult, CloudGachaRoleSummary, CloudGachaSyncResponse, CloudGachaUploadResponse, CloudGachaDownloadResponse } from "@/utils/cloudService";
import {
  GACHA_SYNC_STATES,
  gachaSyncStateOf,
  refreshGachaRoles,
  runAutoSyncOnce,
  useAutoSyncPreference,
  useGachaSyncStore,
  type GachaOutcome,
  type GachaSyncState,
} from "./syncStore";
import { formatMsTime, GACHA_STATE_COLOR } from "./shared";

const CONFLICT_DISPLAY_LIMIT = 12;

function mergeStats(merge: CloudGachaMergeResult | null | undefined) {
  if (!merge) return [];
  const stats: { key: string; count: number }[] = [
    { key: "stat_added", count: merge.addedRecords + merge.addedWeaponRecords },
    {
      key: "stat_updated",
      count: merge.updatedRecords + merge.updatedWeaponRecords,
    },
    {
      key: "stat_removed",
      count:
        merge.removedExistingRecords + merge.removedExistingWeaponRecords,
    },
    {
      key: "stat_retained",
      count:
        merge.retainedExistingRecords + merge.retainedExistingWeaponRecords,
    },
    {
      key: "stat_unchanged",
      count: merge.unchangedRecords + merge.unchangedWeaponRecords,
    },
  ];
  return stats.filter((stat) => stat.count > 0);
}

function conflictsOf(outcome: GachaOutcome) {
  const { action, payload } = outcome;
  if (action === "sync") {
    const sync = payload as CloudGachaSyncResponse;
    const fromMerge = sync.merge?.conflicts ?? [];
    const list: CloudGachaMergeConflict[] =
      fromMerge.length > 0 ? fromMerge : sync.conflicts ?? [];
    return {
      conflicts: list.slice(0, CONFLICT_DISPLAY_LIMIT),
      total: sync.merge?.conflictCount ?? list.length,
      truncated:
        Boolean(sync.merge?.conflictsTruncated) ||
        list.length > CONFLICT_DISPLAY_LIMIT,
    };
  }
  if (action === "upload") {
    const upload = payload as CloudGachaUploadResponse;
    const list = upload.merge?.conflicts ?? [];
    return {
      conflicts: list.slice(0, CONFLICT_DISPLAY_LIMIT),
      total: upload.merge?.conflictCount ?? list.length,
      truncated:
        Boolean(upload.merge?.conflictsTruncated) ||
        list.length > CONFLICT_DISPLAY_LIMIT,
    };
  }
  return { conflicts: [] as CloudGachaMergeConflict[], total: 0, truncated: false };
}

function resolutionTone(resolution: CloudGachaMergeConflict["resolution"]): GlassChipTone {
  if (resolution === "merged") return "primary";
  if (resolution === "pending") return "danger";
  if (resolution === "existing" || resolution === "remote") return "warning";
  return "default";
}

function outcomeChips(outcome: GachaOutcome) {
  const { action, payload } = outcome;
  const sync = action === "sync" ? (payload as CloudGachaSyncResponse) : null;
  const upload = action === "upload" ? (payload as CloudGachaUploadResponse) : null;
  const download = action === "download" ? (payload as CloudGachaDownloadResponse) : null;
  const merge = sync?.merge ?? upload?.merge ?? null;

  let titleKey = "cloud_page.gacha.upload_done";
  if (action === "download") titleKey = "cloud_page.gacha.download_done";
  if (sync) titleKey = `cloud_page.gacha.result_mode_${sync.mode}`;

  const stats: { key: string; count: number }[] = [];
  if (download) {
    stats.push({ key: "stat_char_records", count: download.recordCount });
    stats.push({ key: "stat_weapon_records", count: download.weaponRecordCount });
  }
  if (sync?.mode === "conflict") {
    stats.push({ key: "stat_local_only", count: sync.localOnlyRecords ?? 0 });
    stats.push({ key: "stat_remote_only", count: sync.remoteOnlyRecords ?? 0 });
  }
  if (merge) stats.push(...mergeStats(merge));

  const tone: GlassChipTone =
    sync?.mode === "conflict"
      ? "warning"
      : action === "download"
        ? "success"
        : sync?.mode === "upToDate"
          ? "default"
          : sync?.newer === "remote"
            ? "primary"
            : "success";

  return { titleKey, stats, tone, sync, conflictInfo: conflictsOf(outcome) };
}

function OutcomePanel({
  outcome,
  onResolve,
  resolving,
}: {
  outcome: GachaOutcome;
  onResolve?: (preference: "cloud" | "local") => void;
  resolving?: boolean;
}) {
  const { t } = useTranslation();
  const { titleKey, stats, tone, sync, conflictInfo } = outcomeChips(outcome);
  return (
    <div className="mt-2 space-y-2 rounded-xl border border-separator/70 bg-background/30 p-3">
      <div className="flex flex-wrap items-center gap-2">
        <GlassChip size="sm" variant="soft" color={tone}>
          {t(titleKey)}
        </GlassChip>
        {sync && (
          <GlassChip size="sm" variant="outline">
            {t(`cloud_page.gacha.newer_${sync.newer}`)}
          </GlassChip>
        )}
        {sync && sync.authority && sync.authority !== sync.newer && (
          <GlassChip size="sm" variant="soft" color="warning">
            {t(`cloud_page.gacha.authority_${sync.authority}`)}
          </GlassChip>
        )}
        {stats.map((stat) => (
          <GlassChip key={stat.key} size="sm" variant="outline">
            {t(`cloud_page.gacha.${stat.key}`, { count: stat.count })}
          </GlassChip>
        ))}
      </div>
      {sync?.mode === "conflict" && onResolve && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-warning/40 bg-warning/5 px-3 py-2">
          <p className="mr-auto text-xs text-warning">
            {t("cloud_page.gacha.conflict_resolve_hint")}
          </p>
          <GlassButton
            variant="secondary"
            size="sm"
            isDisabled={resolving}
            onPress={() => onResolve("local")}
          >
            {t("cloud_page.conflict.use_local")}
          </GlassButton>
          <GlassButton
            variant="primary"
            size="sm"
            isLoading={resolving}
            onPress={() => onResolve("cloud")}
          >
            {t("cloud_page.conflict.use_cloud")}
          </GlassButton>
        </div>
      )}
      {conflictInfo.total > 0 ? (
        <div className="space-y-1.5">
          <p className="text-xs font-medium text-warning">
            {t("cloud_page.gacha.conflicts_title", { count: conflictInfo.total })}
            {conflictInfo.truncated &&
              ` ${t("cloud_page.gacha.conflicts_truncated", {
                count: conflictInfo.conflicts.length,
              })}`}
          </p>
          <ul className="space-y-1">
            {conflictInfo.conflicts.map((conflict, index) => (
              <li
                key={`${conflict.kind}:${conflict.seqId}:${index}`}
                className="flex flex-wrap items-center gap-1.5 text-xs text-muted"
              >
                <span className="text-foreground">
                  [{t(`cloud_page.gacha.conflict_kind_${conflict.kind}`)}]{" "}
                  <span className="font-mono">{conflict.seqId}</span>
                </span>
                <GlassChip
                  size="sm"
                  variant="soft"
                  color={resolutionTone(conflict.resolution)}
                >
                  {t(`cloud_page.gacha.conflict_resolution_${conflict.resolution}`)}
                </GlassChip>
                {conflict.fields && conflict.fields.length > 0 && (
                  <span>
                    {t("cloud_page.gacha.conflict_fields", {
                      fields: conflict.fields.join(", "),
                    })}
                  </span>
                )}
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <p className="text-xs text-muted">{t("cloud_page.gacha.no_conflicts")}</p>
      )}
    </div>
  );
}

/**
 * 抽卡记录同步详情：概览页摘要磁贴点击后打开。
 * 按状态分组，逐角色展示本地/云端对比；操作只有「同步」（新覆盖旧，分歧弹窗裁决）。
 */
export function GachaSyncModal({
  open,
  onOpenChange,
  initialFilter = "all",
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialFilter?: GachaSyncState | "all";
}) {
  const { t, i18n } = useTranslation();
  const store = useGachaSyncStore();
  const { mode: autoSync, update: setAutoSync } = useAutoSyncPreference();
  const [filter, setFilter] = useState<GachaSyncState | "all">(initialFilter);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);

  useEffect(() => {
    if (open) setFilter(initialFilter);
  }, [open, initialFilter]);

  useEffect(() => {
    if (open) void refreshGachaRoles();
  }, [open]);

  const visibleRoles = useMemo(
    () =>
      filter === "all"
        ? store.roles
        : store.roles.filter((role) => gachaSyncStateOf(role) === filter),
    [filter, store.roles],
  );

  const runSync = async (role: CloudGachaRoleSummary, preference?: "cloud" | "local") => {
    setBusyKey(`sync:${role.roleKey}`);
    const result = await store.runAction("sync", role, preference ?? null);
    setBusyKey(null);
    if (!result.ok) {
      pushGlobalAlert("danger", result.error ?? "");
      return;
    }
    setExpanded(role.roleKey);
    const mode = (result.payload as CloudGachaSyncResponse | undefined)?.mode;
    if (mode === "conflict") {
      pushGlobalAlert("warning", t("cloud_page.gacha.result_mode_conflict"));
    } else {
      pushGlobalAlert("success", t(`cloud_page.gacha.result_mode_${mode ?? "merged"}`));
      window.dispatchEvent(new CustomEvent("gachaCloudSynced"));
    }
  };

  return (
    <GlassModal isOpen={open} onOpenChange={onOpenChange}>
      <GlassModal.Backdrop>
        <GlassModal.Container size="lg" placement="center" scroll="outside">
          <GlassModal.Dialog className="border border-separator/60 p-0">
            <GlassModal.Header className="px-6 pb-2 pt-5">
              <GlassModal.Heading>
                {t("cloud_page.gacha.modal_title")}
              </GlassModal.Heading>
            </GlassModal.Header>
            <GlassModal.Body className="max-h-[64vh] space-y-3 px-6 py-3">
              {/* 状态摘要（可点击过滤）：紧凑单行胶囊 */}
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  onClick={() => setFilter("all")}
                  className={`flex items-center gap-1.5 rounded-full border px-2.5 py-1 transition-colors ${
                    filter === "all"
                      ? "border-primary bg-primary/10"
                      : "border-separator/70 hover:border-primary/50"
                  }`}
                >
                  <span className="text-xs text-muted">
                    {t("cloud_page.gacha.filter_all")}
                  </span>
                  <span className="text-xs font-semibold tabular-nums text-foreground">
                    {store.summary.total}
                  </span>
                </button>
                {GACHA_SYNC_STATES.map((state) => (
                  <button
                    key={state}
                    type="button"
                    onClick={() => setFilter(state)}
                    className={`flex items-center gap-1.5 rounded-full border px-2.5 py-1 transition-colors ${
                      filter === state
                        ? "border-primary bg-primary/10"
                        : "border-separator/70 hover:border-primary/50"
                    }`}
                  >
                    <span className="text-xs text-muted">
                      {t(`cloud_page.gacha.state_${state}`)}
                    </span>
                    <span
                      className="text-xs font-semibold tabular-nums"
                      style={{ color: GACHA_STATE_COLOR[state] }}
                    >
                      {store.summary.byState[state]}
                    </span>
                  </button>
                ))}
              </div>

              {/* 抽卡自动同步开关：开启后实时同步，新覆盖旧，分歧弹窗裁决 */}
              <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 rounded-xl border border-separator/70 bg-background/30 px-3.5 py-2.5">
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium">{t("cloud_page.gacha.auto_sync_title")}</p>
                  <p className="mt-0.5 text-[11px] leading-snug text-muted">
                    {t("cloud_page.gacha.auto_sync_desc")}
                  </p>
                </div>
                <GlassSwitch
                  isSelected={autoSync === "on"}
                  isDisabled={autoSync === null}
                  onValueChange={(value) => {
                    setAutoSync(value ? "on" : "off");
                    if (value) void runAutoSyncOnce();
                  }}
                >
                  <GlassSwitch.Control>
                    <GlassSwitch.Thumb />
                  </GlassSwitch.Control>
                </GlassSwitch>
              </div>

              {store.loading && store.roles.length === 0 ? (
                <div className="flex items-center justify-center gap-2 py-10 text-sm text-muted">
                  <GlassSpinner size="sm" />
                  {t("cloud_page.loading")}
                </div>
              ) : store.error && store.roles.length === 0 ? (
                <p className="break-words py-6 text-center text-sm text-muted">
                  {store.error}
                </p>
              ) : visibleRoles.length === 0 ? (
                <p className="py-6 text-center text-sm text-muted">
                  {t("cloud_page.gacha.empty")}
                </p>
              ) : (
                <div className="space-y-2">
                  {visibleRoles.map((role) => {
                    const state = gachaSyncStateOf(role);
                    const outcome = store.outcomes[role.roleKey];
                    const canOperate = role.localAvailable && role.authorized;
                    const openRow = expanded === role.roleKey;
                    return (
                      <div
                        key={role.roleKey}
                        className="rounded-xl border border-separator/70 px-3.5 py-2.5"
                      >
                        <div className="flex items-center gap-2.5">
                          <span
                            aria-hidden
                            className="h-2.5 w-2.5 shrink-0 rounded-full"
                            style={{ backgroundColor: GACHA_STATE_COLOR[state] }}
                          />
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                              <span className="max-w-[16rem] truncate text-sm font-medium">
                                {role.nickname || role.roleId}
                              </span>
                              <GlassChip size="sm" variant="outline">
                                {t(`cloud_page.roles.game_${role.game}`)}
                              </GlassChip>
                              <GlassChip size="sm" variant="soft" color={stateTone(state)}>
                                {t(`cloud_page.gacha.state_${state}`)}
                              </GlassChip>
                            </div>
                            <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs text-muted">
                              <span>
                                {t("cloud_page.gacha.local_label")}:{" "}
                                {role.localAvailable
                                  ? t("cloud_page.gacha.stat_char_records", {
                                      count: role.localRecordCount,
                                    })
                                  : t("cloud_page.gacha.no_local_short")}
                              </span>
                              <span aria-hidden className="text-separator">
                                ·
                              </span>
                              <span>
                                {t("cloud_page.gacha.cloud_label")}:{" "}
                                {role.cloudRevision > 0
                                  ? t("cloud_page.gacha.stat_char_records", {
                                      count: role.cloudRecordCount,
                                    })
                                  : t("cloud_page.gacha.not_uploaded")}
                              </span>
                              <span aria-hidden className="text-separator">
                                ·
                              </span>
                              <span>
                                {t("cloud_page.gacha.last_sync_time", {
                                  time: formatMsTime(
                                    role.cloudLastSyncTime ?? role.localLastSyncTime,
                                    i18n.language,
                                  ),
                                })}
                              </span>
                              {!openRow && outcome && (
                                <button
                                  type="button"
                                  onClick={() => setExpanded(role.roleKey)}
                                  className="ml-auto shrink-0 text-xs text-primary hover:underline"
                                >
                                  {t("cloud_page.gacha.view_result")}
                                </button>
                              )}
                            </div>
                          </div>
                          <GlassButton
                            variant="primary"
                            size="sm"
                            className="shrink-0"
                            isDisabled={!canOperate || busyKey !== null}
                            onPress={() => void runSync(role)}
                            startContent={
                              <RefreshIcon
                                className={`h-3.5 w-3.5${
                                  busyKey === `sync:${role.roleKey}` ? " animate-spin" : ""
                                }`}
                              />
                            }
                          >
                            {t("cloud_page.gacha.action_sync")}
                          </GlassButton>
                        </div>
                        {openRow && outcome && (
                          <OutcomePanel
                            outcome={outcome}
                            resolving={busyKey === `sync:${role.roleKey}`}
                            onResolve={(preference) => void runSync(role, preference)}
                          />
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </GlassModal.Body>
            <GlassModal.Footer className="border-t border-separator px-6 py-4">
              <div className="flex w-full items-center justify-between gap-2">
                <GlassButton
                  variant="tertiary"
                  size="sm"
                  onPress={() => void refreshGachaRoles()}
                  startContent={
                    <RefreshIcon
                      className={`h-4 w-4${store.loading ? " animate-spin" : ""}`}
                    />
                  }
                >
                  {t("cloud_page.gacha.refresh")}
                </GlassButton>
                <GlassButton
                  variant="secondary"
                  onPress={() => onOpenChange(false)}
                >
                  {t("cloud_page.history.close")}
                </GlassButton>
              </div>
            </GlassModal.Footer>
          </GlassModal.Dialog>
        </GlassModal.Container>
      </GlassModal.Backdrop>
    </GlassModal>
  );
}

function stateTone(state: GachaSyncState): GlassChipTone {
  if (state === "upToDate") return "success";
  if (state === "localNewer" || state === "remoteNewer") return "primary";
  if (state === "unauthorized") return "warning";
  return "default";
}
