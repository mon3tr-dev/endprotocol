import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  GlassButton,
  GlassCard,
  GlassChip,
  type GlassChipTone,
} from "@/components/ui/glass";
import { pushGlobalAlert } from "@/components/ui/global-alert";
import {
  DownloadIcon,
  LoadingIcon,
  RefreshIcon,
  UploadIcon,
} from "@/components/ui/app-icon";
import { GachaIcon } from "@/components/icons";
import { getConfig, setConfig } from "@/utils/configService";
import {
  cloudGachaDownload,
  cloudGachaRoles,
  cloudGachaSync,
  cloudGachaUpload,
  type CloudGachaDownloadResponse,
  type CloudGachaMergeConflict,
  type CloudGachaMergeResult,
  type CloudGachaRoleSummary,
  type CloudGachaSyncResponse,
  type CloudGachaUploadResponse,
} from "@/utils/cloudService";

type GachaAction = "upload" | "download" | "sync";

type AutoSyncMode = "off" | "cloud" | "local";

/** 自动同步方向偏好（冲突/分歧时的权威侧；一侧明显更新时仍以新覆盖旧）。 */
const AUTO_SYNC_CONFIG_KEY = "cloud_gacha_auto_sync";

type GachaOutcomePayload =
  | CloudGachaUploadResponse
  | CloudGachaDownloadResponse
  | CloudGachaSyncResponse;

interface GachaOutcome {
  action: GachaAction;
  payload: GachaOutcomePayload;
}

const CONFLICT_DISPLAY_LIMIT = 12;

function formatMs(value: number | null | undefined, language: string): string {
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

function formatIsoTime(value: string | null | undefined, language: string): string {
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

function conflictsOf(action: GachaAction, payload: GachaOutcomePayload) {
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
  if (resolution === "existing" || resolution === "remote") return "warning";
  return "default";
}

export function GachaSyncSection() {
  const { t, i18n } = useTranslation();
  const [roles, setRoles] = useState<CloudGachaRoleSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [outcomes, setOutcomes] = useState<Record<string, GachaOutcome>>({});
  const [autoSync, setAutoSync] = useState<AutoSyncMode | null>(null);
  const autoSyncStarted = useRef(false);

  useEffect(() => {
    void getConfig<AutoSyncMode>(AUTO_SYNC_CONFIG_KEY).then((value) => {
      setAutoSync(value === "cloud" || value === "local" ? value : "off");
    });
  }, []);

  const loadRoles = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    const result = await cloudGachaRoles();
    if (result.ok) {
      setRoles(result.value.roles ?? []);
      setLoadError(null);
    } else {
      setLoadError(result.error);
    }
    if (!silent) setLoading(false);
  }, []);

  useEffect(() => {
    void loadRoles();
  }, [loadRoles]);

  const runAction = useCallback(
    async (
      action: GachaAction,
      role: CloudGachaRoleSummary,
      preference?: "cloud" | "local",
    ) => {
      const key = `${action}:${role.roleKey}`;
      setBusyKey(key);
      const result =
        action === "upload"
          ? await cloudGachaUpload(role.roleKey)
          : action === "download"
            ? await cloudGachaDownload(role.roleKey)
            : await cloudGachaSync(role.roleKey, preference ?? null);
      setBusyKey(null);
      if (!result.ok) {
        pushGlobalAlert("danger", result.error);
        return;
      }
      const payload = result.value as GachaOutcomePayload;
      setOutcomes((prev) => ({
        ...prev,
        [role.roleKey]: { action, payload },
      }));
      if (action === "upload") {
        pushGlobalAlert("success", t("cloud_page.gacha.upload_done"));
      } else if (action === "download") {
        pushGlobalAlert("success", t("cloud_page.gacha.download_done"));
      } else {
        const mode = (payload as CloudGachaSyncResponse).mode;
        pushGlobalAlert("success", t(`cloud_page.gacha.result_mode_${mode}`));
      }
      // 刷新列表以更新本地/云端统计
      void loadRoles(true);
    },
    [loadRoles, t],
  );

  // 进入面板后按设置的方向偏好自动同步一次（不弹确认）；每个挂载周期只跑一轮。
  useEffect(() => {
    if (autoSync === null || loading || autoSync === "off") return;
    if (autoSyncStarted.current) return;
    autoSyncStarted.current = true;
    const preference = autoSync;
    const targets = roles.filter((r) => r.localAvailable && r.authorized);
    void (async () => {
      for (const role of targets) {
        await runAction("sync", role, preference);
      }
    })();
  }, [autoSync, loading, roles, runAction]);

  const renderOutcome = (outcome: GachaOutcome) => {
    const { action, payload } = outcome;
    const sync = action === "sync" ? (payload as CloudGachaSyncResponse) : null;
    const upload = action === "upload" ? (payload as CloudGachaUploadResponse) : null;
    const download =
      action === "download" ? (payload as CloudGachaDownloadResponse) : null;
    const merge = sync?.merge ?? upload?.merge ?? null;

    let titleKey = "cloud_page.gacha.upload_done";
    if (action === "download") titleKey = "cloud_page.gacha.download_done";
    if (sync) titleKey = `cloud_page.gacha.result_mode_${sync.mode}`;

    const stats: { key: string; count: number }[] = [];
    if (download) {
      stats.push({ key: "stat_char_records", count: download.recordCount });
      stats.push({
        key: "stat_weapon_records",
        count: download.weaponRecordCount,
      });
    }
    if (merge) stats.push(...mergeStats(merge));

    const conflictInfo = conflictsOf(action, payload);
    const tone: GlassChipTone =
      action === "download"
        ? "success"
        : sync?.mode === "upToDate"
          ? "default"
          : sync?.newer === "remote"
            ? "primary"
            : "success";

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
        {conflictInfo.total > 0 ? (
          <div className="space-y-1.5">
            <p className="text-xs font-medium text-warning">
              {t("cloud_page.gacha.conflicts_title", {
                count: conflictInfo.total,
              })}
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
                    {t(
                      `cloud_page.gacha.conflict_resolution_${conflict.resolution}`,
                    )}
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
          <p className="text-xs text-muted">
            {t("cloud_page.gacha.no_conflicts")}
          </p>
        )}
      </div>
    );
  };

  return (
    <GlassCard className="space-y-4 border border-separator/90 p-4 sm:p-6">
      <div className="flex items-start gap-3">
        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-separator/70 bg-background/40 text-primary">
          <GachaIcon className="h-5 w-5" />
        </div>
        <div className="min-w-0 flex-1">
          <h2 className="text-base font-semibold">
            {t("cloud_page.gacha.title")}
          </h2>
          <p className="mt-1 text-sm leading-relaxed text-muted">
            {t("cloud_page.gacha.desc")}
          </p>
        </div>
        <GlassButton
          variant="outline"
          size="sm"
          onPress={() => void loadRoles()}
          isLoading={loading}
          isDisabled={busyKey !== null}
          startContent={<RefreshIcon className="h-4 w-4" />}
        >
          {t("cloud_page.gacha.refresh")}
        </GlassButton>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-separator/70 bg-background/30 px-3 py-2.5">
        <div className="min-w-0">
          <p className="text-sm font-medium">
            {t("cloud_page.gacha.auto_sync_title")}
          </p>
          <p className="mt-0.5 text-xs leading-relaxed text-muted">
            {t("cloud_page.gacha.auto_sync_desc")}
          </p>
        </div>
        <div className="flex shrink-0 gap-2">
          {(["off", "cloud", "local"] as const).map((mode) => (
            <GlassButton
              key={mode}
              variant={(autoSync ?? "off") === mode ? "primary" : "tertiary"}
              size="sm"
              isDisabled={autoSync === null || busyKey !== null}
              onPress={() => {
                setAutoSync(mode);
                void setConfig(AUTO_SYNC_CONFIG_KEY, mode);
              }}
            >
              {t(`cloud_page.gacha.auto_sync_${mode}`)}
            </GlassButton>
          ))}
        </div>
      </div>

      {loadError && (
        <p className="break-words text-xs text-danger-text">{loadError}</p>
      )}

      {loading && roles.length === 0 ? (
        <div className="flex items-center justify-center gap-2 py-8 text-sm text-muted">
          <LoadingIcon className="h-4 w-4 animate-spin" />
          {t("cloud_page.loading")}
        </div>
      ) : roles.length === 0 ? (
        <p className="py-8 text-center text-sm text-muted">
          {t("cloud_page.gacha.empty")}
        </p>
      ) : (
        <div className="space-y-2">
          {roles.map((role) => {
            const canOperate = role.localAvailable && role.authorized;
            const outcome = outcomes[role.roleKey];
            const actionButtons: {
              action: GachaAction;
              labelKey: string;
              busyKey: string;
              enabled: boolean;
              variant: "primary" | "outline";
              icon: ReactNode;
            }[] = [
              {
                action: "sync",
                labelKey: "cloud_page.gacha.action_sync",
                busyKey: "cloud_page.gacha.busy_sync",
                enabled: canOperate,
                variant: "primary",
                icon: <RefreshIcon className="h-4 w-4" />,
              },
              {
                action: "upload",
                labelKey: "cloud_page.gacha.action_upload",
                busyKey: "cloud_page.gacha.busy_upload",
                enabled: canOperate,
                variant: "outline",
                icon: <UploadIcon className="h-4 w-4" />,
              },
              {
                action: "download",
                labelKey: "cloud_page.gacha.action_download",
                busyKey: "cloud_page.gacha.busy_download",
                enabled: role.localAvailable && role.cloudRevision > 0,
                variant: "outline",
                icon: <DownloadIcon className="h-4 w-4" />,
              },
            ];
            return (
              <div
                key={role.roleKey}
                className="rounded-xl border border-separator/70 p-3"
              >
                <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                  <div className="min-w-0 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="truncate text-sm font-medium">
                        {role.nickname || role.roleId}
                      </span>
                      <GlassChip size="sm" variant="outline">
                        {t(`cloud_page.roles.game_${role.game}`)}
                      </GlassChip>
                      {role.authorized ? (
                        <GlassChip size="sm" variant="soft" color="success">
                          {t("cloud_page.gacha.authorized")}
                        </GlassChip>
                      ) : (
                        <GlassChip size="sm" variant="soft" color="warning">
                          {t("cloud_page.gacha.not_authorized")}
                        </GlassChip>
                      )}
                      {role.cloudUpdatedBy && (
                        <GlassChip size="sm" variant="soft" color="default">
                          {t(
                            `cloud_page.gacha.updated_by_${role.cloudUpdatedBy}`,
                          )}
                        </GlassChip>
                      )}
                    </div>
                    {role.localAvailable ? (
                      <p className="text-xs text-muted">
                        {t("cloud_page.gacha.local_label")}:{" "}
                        {t("cloud_page.gacha.stat_char_records", {
                          count: role.localRecordCount,
                        })}
                        {role.game === "endfield" &&
                          ` · ${t("cloud_page.gacha.stat_weapon_records", {
                            count: role.localWeaponRecordCount,
                          })}`}
                        {" · "}
                        {t("cloud_page.gacha.last_sync_time", {
                          time: formatMs(role.localLastSyncTime, i18n.language),
                        })}
                      </p>
                    ) : (
                      <p className="text-xs text-muted">
                        {t("cloud_page.gacha.no_local")}
                      </p>
                    )}
                    <p className="text-xs text-muted">
                      {role.cloudRevision > 0 ? (
                        <>
                          {t("cloud_page.gacha.cloud_label")}:{" "}
                          {t("cloud_page.gacha.cloud_revision", {
                            revision: role.cloudRevision,
                          })}{" "}
                          ·{" "}
                          {t("cloud_page.gacha.stat_char_records", {
                            count: role.cloudRecordCount,
                          })}
                          {role.game === "endfield" &&
                            ` · ${t("cloud_page.gacha.stat_weapon_records", {
                              count: role.cloudWeaponRecordCount,
                            })}`}
                          {" · "}
                          {t("cloud_page.gacha.last_sync_time", {
                            time: formatMs(role.cloudLastSyncTime, i18n.language),
                          })}
                          {role.cloudUpdatedAt &&
                            ` · ${formatIsoTime(role.cloudUpdatedAt, i18n.language)}`}
                        </>
                      ) : (
                        <>
                          {t("cloud_page.gacha.cloud_label")}:{" "}
                          {t("cloud_page.gacha.not_uploaded")}
                        </>
                      )}
                    </p>
                  </div>
                  <div className="flex shrink-0 flex-wrap gap-2">
                    {actionButtons.map((button) => (
                      <GlassButton
                        key={button.action}
                        variant={button.variant}
                        size="sm"
                        onPress={() => void runAction(button.action, role)}
                        isLoading={
                          busyKey === `${button.action}:${role.roleKey}`
                        }
                        isDisabled={
                          !button.enabled || busyKey !== null
                        }
                        startContent={button.icon}
                      >
                        {t(
                          busyKey === `${button.action}:${role.roleKey}`
                            ? button.busyKey
                            : button.labelKey,
                        )}
                      </GlassButton>
                    ))}
                  </div>
                </div>
                {outcome && renderOutcome(outcome)}
              </div>
            );
          })}
        </div>
      )}
    </GlassCard>
  );
}
