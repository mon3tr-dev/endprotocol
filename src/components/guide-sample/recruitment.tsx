import { useTranslation } from "react-i18next";
import { GlassCard } from "@/components/ui/glass";
import {
  formatCountdown,
  formatShortDateTime,
  recruitProgressPercent,
  recruitRemainingMs,
  recruitSlotState,
  type RecruitSlotState,
} from "@/components/cards/recruitment/recruit-shared";
import { hireRefreshState } from "@/components/cards/building/building-shared";
import type { ArknightsRecruitSlot } from "@/types/arknights";
import { getGuideRole, guideSnapshot } from "@/data/guideSnapshot";
import {
  GUIDE_NOW_MS,
  GuideAccountButton,
  GuideMarker,
  GuidePageHeading,
  GuideRefreshButton,
} from "./shared";

const STATE_BADGE_CLASS: Record<RecruitSlotState, string> = {
  running: "text-primary-text bg-primary/15",
  finished: "text-success-text bg-success/15",
  free: "text-muted bg-default-100/60",
  locked: "text-muted/60 bg-default-100/40",
};

function padSlots(recruit: ArknightsRecruitSlot[] | undefined): ArknightsRecruitSlot[] {
  const list = Array.isArray(recruit) ? recruit.slice(0, 4) : [];
  while (list.length < 4) list.push({ state: 0, startTs: -1, finishTs: -1 });
  return list;
}

/**
 * 公开招募页的静态模板：联络次数与 4 个招募栏位的状态 / 倒计时 / 进度条。
 * 倒计时统一以快照采集时刻为「现在」，不会逐秒跳动。
 */
export default function GuideRecruitment() {
  const { t, i18n } = useTranslation();
  const info = guideSnapshot.arknights.byRoleId[guideSnapshot.arknights.recruitmentRoleId];
  const account = getGuideRole(guideSnapshot.arknights.recruitmentRoleId);
  const nowMs = GUIDE_NOW_MS;

  const slots = padSlots(info?.recruit);
  const hire = hireRefreshState(info?.building?.hire, nowMs);

  const stateLabel = (state: RecruitSlotState) =>
    state === "running"
      ? t("card:recruitment_slot_running")
      : state === "finished"
        ? t("card:recruitment_slot_finished")
        : state === "free"
          ? t("card:recruitment_slot_free")
          : t("card:recruitment_slot_locked");

  return (
    <div className="max-w-6xl mx-auto pb-6">
      <GuidePageHeading
        iconKey="clock"
        title={t("sidebar.recruitment")}
        subtitle={t("recruitment_page.subtitle")}
        actions={
          <>
            {account ? (
              <GuideAccountButton game={account.game} name={account.nickname} />
            ) : null}
            <GuideRefreshButton />
          </>
        }
      />

      <div className="space-y-4">
        {/* 人力资源办公室的「联络次数」 */}
        {info?.building?.hire ? (
          <GlassCard className="px-4 py-2.5 border border-separator/90">
            <div className="flex items-center justify-between gap-3 text-xs">
              <span className="text-muted">{t("recruitment_page.hire_refresh")}</span>
              <span className="flex items-center gap-2 font-medium text-foreground">
                <span>
                  {t("recruitment_page.hire_refresh_usage", {
                    used: hire.used,
                    total: hire.total,
                  })}
                </span>
                <span
                  className={`px-1.5 py-0.5 rounded-md text-[11px] ${
                    hire.ready
                      ? "text-success-text bg-success/15"
                      : "text-muted bg-default-100/60"
                  }`}
                >
                  {hire.ready
                    ? t("recruitment_page.hire_refresh_ready")
                    : formatCountdown(hire.remainMs, i18n.language)}
                </span>
              </span>
            </div>
          </GlassCard>
        ) : null}

        {/* 四个招募栏位 */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {slots.map((slot, idx) => {
            const state = recruitSlotState(slot, nowMs);
            const remainMs = recruitRemainingMs(slot, nowMs);
            const pct = recruitProgressPercent(slot, nowMs);
            const isTimed = state === "running" || state === "finished";
            return (
              <GlassCard
                key={idx}
                className="p-4 border border-separator/90 flex flex-col gap-2"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-semibold text-foreground">
                    {t("recruitment_page.slot", { number: idx + 1 })}
                  </span>
                  <span
                    className={`px-2 py-0.5 rounded-md text-[11px] font-medium ${STATE_BADGE_CLASS[state]}`}
                  >
                    {stateLabel(state)}
                  </span>
                </div>

                {isTimed ? (
                  <>
                    <div className="flex items-baseline justify-between gap-2">
                      <span
                        className={`text-2xl font-bold font-mono leading-none ${
                          state === "finished" ? "text-success-text" : "text-foreground"
                        }`}
                      >
                        {state === "finished"
                          ? "--:--:--"
                          : formatCountdown(remainMs, i18n.language)}
                      </span>
                      <span className="text-[10px] text-muted shrink-0">
                        {t("recruitment_page.remaining")}
                      </span>
                    </div>
                    <div className="h-1.5 rounded-full lg-inset overflow-hidden">
                      <div
                        className={`h-full rounded-full ${
                          state === "finished"
                            ? "bg-gradient-to-r from-success/70 to-success"
                            : "bg-gradient-to-r from-primary/70 to-primary"
                        }`}
                        style={{ width: `${state === "finished" ? 100 : pct}%` }}
                      />
                    </div>
                    <div className="grid grid-cols-2 gap-x-3 text-[10px] text-muted">
                      <span className="truncate">
                        {t("recruitment_page.start_time")}:{" "}
                        {formatShortDateTime(slot.startTs > 0 ? slot.startTs : undefined)}
                      </span>
                      <span className="truncate text-right">
                        {t("recruitment_page.complete_at")}:{" "}
                        {formatShortDateTime(slot.finishTs > 0 ? slot.finishTs : undefined)}
                      </span>
                    </div>
                  </>
                ) : (
                  <div className="py-3 text-center text-xs text-muted/70">—</div>
                )}
              </GlassCard>
            );
          })}
        </div>
      </div>

      <GuideMarker />
    </div>
  );
}
