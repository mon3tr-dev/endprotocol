import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { GlassButton, GlassChip, GlassModal, GlassSpinner } from "@/components/ui/glass";
import { pushGlobalAlert } from "@/components/ui/global-alert";
import { cloudGachaSync } from "@/utils/cloudService";
import {
  GACHA_SYNC_CONFLICT_EVENT,
  refreshGachaRoles,
  type GachaConflictEventDetail,
} from "./syncStore";

/**
 * 抽卡同步冲突的全局裁决宿主（挂在 provider.tsx，任意页面均可弹出）。
 *
 * 后台自动同步遇到「双方各有独有记录 / 同 seqId 内容冲突」时不再静默覆盖，
 * 后端返回 mode: "conflict" 并派发 GACHA_SYNC_CONFLICT_EVENT；这里逐个弹窗，
 * 由用户选择权威侧后带 preference 重跑同步。
 */
export function GachaConflictHost() {
  const { t } = useTranslation();
  const [queue, setQueue] = useState<GachaConflictEventDetail[]>([]);
  const [busy, setBusy] = useState<"cloud" | "local" | null>(null);

  useEffect(() => {
    const onConflict = (event: Event) => {
      const detail = (event as CustomEvent<GachaConflictEventDetail>).detail;
      if (!detail?.roleKey) return;
      setQueue((current) =>
        current.some((item) => item.roleKey === detail.roleKey)
          ? current
          : [...current, detail],
      );
    };
    window.addEventListener(GACHA_SYNC_CONFLICT_EVENT, onConflict);
    return () => window.removeEventListener(GACHA_SYNC_CONFLICT_EVENT, onConflict);
  }, []);

  const current = queue[0] ?? null;

  const dismiss = () => setQueue((q) => q.slice(1));

  const resolve = async (preference: "cloud" | "local") => {
    if (!current || busy !== null) return;
    setBusy(preference);
    try {
      const result = await cloudGachaSync(current.roleKey, preference);
      dismiss();
      if (result.ok) {
        pushGlobalAlert(
          "success",
          t(`cloud_page.gacha.result_mode_${result.value.mode ?? "merged"}`),
        );
        await refreshGachaRoles();
        window.dispatchEvent(new CustomEvent("gachaCloudSynced"));
      } else {
        pushGlobalAlert("danger", result.error);
      }
    } finally {
      setBusy(null);
    }
  };

  return (
    <GlassModal isOpen={current !== null} onOpenChange={(next) => !next && dismiss()}>
      <GlassModal.Backdrop>
        <GlassModal.Container size="md" placement="center" scroll="inside">
          <GlassModal.Dialog className="border border-separator/60 p-0">
            <GlassModal.Header className="px-6 pb-2 pt-5">
              <GlassModal.Heading>{t("cloud_page.conflict.title")}</GlassModal.Heading>
            </GlassModal.Header>
            <GlassModal.Body className="space-y-3 px-6 py-3">
              {current && (
                <>
                  <div className="flex items-center gap-2">
                    <p className="min-w-0 truncate text-sm font-semibold text-foreground">
                      {current.nickname || current.roleKey}
                    </p>
                    <GlassChip size="sm" variant="soft" color="warning">
                      {t("cloud_page.conflict.badge")}
                    </GlassChip>
                  </div>
                  <p className="text-sm leading-relaxed text-muted">
                    {t("cloud_page.conflict.desc")}
                  </p>
                  <div className="grid grid-cols-3 gap-2 text-center">
                    {(
                      [
                        ["local_only", current.localOnlyRecords],
                        ["remote_only", current.remoteOnlyRecords],
                        ["field_conflicts", current.conflictCount],
                      ] as const
                    ).map(([key, count]) => (
                      <div
                        key={key}
                        className="rounded-xl border border-separator/70 px-2 py-1.5"
                      >
                        <p className="text-base font-semibold tabular-nums text-foreground">
                          {count}
                        </p>
                        <p className="text-[10px] text-muted">
                          {t(`cloud_page.conflict.count_${key}`)}
                        </p>
                      </div>
                    ))}
                  </div>
                </>
              )}
            </GlassModal.Body>
            <GlassModal.Footer className="flex items-center justify-between gap-2 border-t border-separator px-6 py-3.5">
              <GlassButton
                variant="tertiary"
                size="sm"
                isDisabled={busy !== null}
                onPress={dismiss}
              >
                {t("cloud_page.conflict.later")}
              </GlassButton>
              <div className="flex items-center gap-2">
                <GlassButton
                  variant="secondary"
                  size="sm"
                  isDisabled={busy !== null}
                  onPress={() => void resolve("local")}
                  startContent={
                    busy === "local" ? <GlassSpinner size="sm" className="h-3.5 w-3.5" /> : undefined
                  }
                >
                  {t("cloud_page.conflict.use_local")}
                </GlassButton>
                <GlassButton
                  variant="primary"
                  size="sm"
                  isDisabled={busy !== null}
                  onPress={() => void resolve("cloud")}
                  startContent={
                    busy === "cloud" ? <GlassSpinner size="sm" className="h-3.5 w-3.5" /> : undefined
                  }
                >
                  {t("cloud_page.conflict.use_cloud")}
                </GlassButton>
              </div>
            </GlassModal.Footer>
          </GlassModal.Dialog>
        </GlassModal.Container>
      </GlassModal.Backdrop>
    </GlassModal>
  );
}
