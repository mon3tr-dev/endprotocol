import { useTranslation } from "react-i18next";
import clsx from "clsx";
import { GlassCard } from "@/components/ui/glass";
import { RemoteThumb } from "@/components/ui/remote-thumb";
import {
  FACILITY_ORDER,
  arknightsMoodOf,
  arknightsMoodPercent,
  dormRestSummary,
  hireRefreshState,
  laborPercent,
  laborRemainingMs,
  locateRoomSlot,
  manufactureState,
  tradingSummary,
  trainingState,
  type FacilityKey,
  type RoomSlotOwner,
} from "@/components/cards/building/building-shared";
import { formatCountdown } from "@/components/cards/recruitment/recruit-shared";
import type { ArknightsRoomSegment } from "@/types/arknights";
import { getGuideRole, guideSnapshot } from "@/data/guideSnapshot";
import {
  GUIDE_NOW_MS,
  GuideAccountButton,
  GuideMarker,
  GuidePageHeading,
  GuideRefreshButton,
} from "./shared";

const MOOD_MAX = 24;

const FACILITY_TITLE_KEY: Record<FacilityKey, string> = {
  control: "building_page.room_control",
  powers: "building_page.room_powers",
  tradings: "building_page.room_tradings",
  manufactures: "building_page.room_manufactures",
  dormitories: "building_page.room_dormitories",
  meeting: "building_page.room_meeting",
};

function moodBarClass(mood: number): string {
  if (mood <= 0.05) return "bg-gradient-to-r from-danger/70 to-danger";
  if (mood < MOOD_MAX / 2) return "bg-gradient-to-r from-warning/70 to-warning";
  return "bg-gradient-to-r from-success/70 to-success";
}

/**
 * 基地数据页的静态模板：无人机 / 宿舍休息 / 疲劳干员概览、办公室与训练室、
 * 以及控制中枢 / 发电站 / 贸易站 / 制造站 / 宿舍 / 会客室的排班与生产状态。
 */
export default function GuideBuilding() {
  const { t, i18n } = useTranslation();
  const roleId = guideSnapshot.arknights.buildingRoleId;
  const info = guideSnapshot.arknights.byRoleId[roleId];
  const account = getGuideRole(roleId);
  const nowMs = GUIDE_NOW_MS;

  const building = info?.building ?? null;
  const rest = dormRestSummary(building);
  const labor = building?.labor ?? null;
  const laborPct = laborPercent(labor);
  const dronesFull = laborPct >= 100 || !labor;
  const hire = hireRefreshState(building?.hire, nowMs);
  const training = trainingState(building?.training);

  const charName = (charId: string) =>
    info?.charInfoMap[charId]?.name || charId;
  const avatarOf = (charId: string) => info?.avatars[charId];

  const facilityTitle = (key: RoomSlotOwner) =>
    t(
      key === "hire"
        ? "building_page.office"
        : key === "training"
          ? "building_page.training"
          : FACILITY_TITLE_KEY[key],
    );

  const slotLabel = (slotId: string | null | undefined): string | null => {
    const hit = locateRoomSlot(building, slotId);
    if (!hit) return null;
    const total =
      hit.key === "hire" || hit.key === "training"
        ? 1
        : (building?.[hit.key] ?? []).length;
    return total > 1
      ? t("building_page.facility_room", {
          room: facilityTitle(hit.key),
          index: hit.index + 1,
        })
      : facilityTitle(hit.key);
  };

  const roomChars = (segment: ArknightsRoomSegment | undefined) =>
    (segment?.chars ?? []).map((c) => ({
      charId: c.charId,
      name: charName(c.charId),
      mood: arknightsMoodOf(c.ap),
      percent: arknightsMoodPercent(c.ap),
    }));

  return (
    <div className="max-w-6xl mx-auto pb-6">
      <GuidePageHeading
        iconKey="factory"
        title={t("sidebar.building")}
        subtitle={t("building_page.subtitle")}
        actions={
          <>
            {account ? (
              <GuideAccountButton game={account.game} name={account.nickname} />
            ) : null}
            <GuideRefreshButton />
          </>
        }
      />

      {!building ? (
        <GlassCard className="p-8 sm:p-16 border border-separator/90">
          <div className="text-center text-muted">
            <p className="text-sm">{t("building_page.empty")}</p>
          </div>
        </GlassCard>
      ) : (
        <div className="space-y-4">
          {/* 概览：无人机 / 宿舍休息 / 疲劳干员 */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <GlassCard className="p-4 border border-separator/90">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs text-muted">{t("building_page.drones")}</span>
                <span className="text-sm font-bold text-foreground font-mono">
                  {labor?.value ?? 0}/{labor?.maxValue ?? 0}
                </span>
              </div>
              <div className="mt-2 h-2 rounded-full lg-inset overflow-hidden">
                <div
                  className="h-full rounded-full bg-gradient-to-r from-primary/70 to-primary"
                  style={{ width: `${laborPct}%` }}
                />
              </div>
              <div className="mt-1.5 text-[11px] text-muted">
                {dronesFull
                  ? t("building_page.drones_full")
                  : t("building_page.drones_full_in", {
                      time: formatCountdown(
                        laborRemainingMs(labor, nowMs),
                        i18n.language,
                      ),
                    })}
              </div>
            </GlassCard>

            <GlassCard className="p-4 border border-separator/90">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs text-muted">
                  {t("building_page.dorm_rest")}
                </span>
                <span className="text-sm font-bold text-foreground font-mono">
                  {Math.round(rest.percent)}%
                </span>
              </div>
              <div className="mt-2 h-2 rounded-full lg-inset overflow-hidden">
                <div
                  className="h-full rounded-full bg-gradient-to-r from-success/70 to-success"
                  style={{ width: `${rest.percent}%` }}
                />
              </div>
              <div className="mt-1.5 text-[11px] text-muted">
                {rest.charCount > 0
                  ? `${t("building_page.resting")} ${rest.restingCount}/${rest.charCount}`
                  : "—"}
              </div>
            </GlassCard>

            <GlassCard className="p-4 border border-separator/90">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs text-muted">
                  {t("building_page.tired_chars")}
                </span>
                <span
                  className={clsx(
                    "text-sm font-bold font-mono",
                    (building.tiredChars?.length ?? 0) > 0
                      ? "text-warning-text"
                      : "text-foreground",
                  )}
                >
                  {building.tiredChars?.length ?? 0}
                </span>
              </div>
              <div className="mt-2 text-[11px] text-muted min-h-[32px]">
                {(building.tiredChars?.length ?? 0) === 0 ? (
                  <span>{t("building_page.tired_none")}</span>
                ) : (
                  <div className="flex flex-wrap gap-1.5 max-h-44 overflow-y-auto pr-0.5">
                    {building.tiredChars.map((c, tiredIdx) => {
                      const where = slotLabel(c.roomSlotId);
                      return (
                        <div
                          key={`${tiredIdx}-${c.charId}-${c.roomSlotId}`}
                          title={
                            where
                              ? `${charName(c.charId)} · ${where}`
                              : charName(c.charId)
                          }
                          className="flex items-center gap-1 rounded-md border border-separator/60 bg-default-50/40 pl-0.5 pr-1.5 py-0.5 min-w-0 max-w-full"
                        >
                          <RemoteThumb
                            src={avatarOf(c.charId)}
                            alt={charName(c.charId)}
                            className="w-6 h-6 rounded border border-separator shrink-0"
                          />
                          <span className="truncate max-w-[7rem]">
                            {charName(c.charId)}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </GlassCard>
          </div>

          {/* 办公室 / 训练室 */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <GlassCard className="p-4 border border-separator/90">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-foreground">
                  {t("building_page.office")}
                </span>
                {building.hire ? (
                  <span className="text-[11px] text-muted">
                    {t("building_page.level", { level: building.hire.level })}
                  </span>
                ) : null}
              </div>
              {building.hire ? (
                <div className="mt-2 text-xs text-muted space-y-0.5">
                  <div>
                    {t("building_page.hire_refresh")}:{" "}
                    {t("building_page.hire_refresh_usage", {
                      used: hire.used,
                      total: hire.total,
                    })}
                  </div>
                  <div className={hire.ready ? "text-success-text" : "text-muted"}>
                    {hire.ready
                      ? t("building_page.hire_refresh_ready")
                      : t("building_page.hire_refresh_next", {
                          time: formatCountdown(hire.remainMs, i18n.language),
                        })}
                  </div>
                </div>
              ) : (
                <div className="mt-2 text-xs text-muted/70">
                  {t("building_page.facility_not_built")}
                </div>
              )}
            </GlassCard>

            <GlassCard className="p-4 border border-separator/90">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-foreground">
                  {t("building_page.training")}
                </span>
                {building.training ? (
                  <span className="text-[11px] text-muted">
                    {t("building_page.level", {
                      level: building.training.level ?? 0,
                    })}
                  </span>
                ) : null}
              </div>
              {training.hasTrainee ? (
                <div className="mt-2 text-xs text-muted space-y-1">
                  <div className="flex items-center gap-2 min-w-0">
                    <RemoteThumb
                      src={avatarOf(training.traineeId)}
                      alt={charName(training.traineeId)}
                      className="w-10 h-10 rounded-lg border border-separator shrink-0"
                    />
                    <div className="min-w-0">
                      <div className="text-[10px] text-muted leading-tight">
                        {t("building_page.trainee")}
                      </div>
                      <div className="text-foreground font-medium truncate leading-tight">
                        {charName(training.traineeId)}
                      </div>
                    </div>
                  </div>
                  {training.trainerId ? (
                    <div className="flex items-center gap-2 min-w-0">
                      <RemoteThumb
                        src={avatarOf(training.trainerId)}
                        alt={charName(training.trainerId)}
                        className="w-10 h-10 rounded-lg border border-separator shrink-0"
                      />
                      <div className="min-w-0">
                        <div className="text-[10px] text-muted leading-tight">
                          {t("building_page.trainer")}
                        </div>
                        <div className="text-foreground font-medium truncate leading-tight">
                          {charName(training.trainerId)}
                        </div>
                      </div>
                    </div>
                  ) : null}
                  <div>
                    {training.specializing ? (
                      <>
                        {t("building_page.training_specializing")}
                        {" · ×"}
                        {(building.training?.speed ?? 0).toFixed(2)}
                        {(building.training?.remainSecs ?? 0) > 0
                          ? ` · ${formatCountdown(
                              (building.training?.remainSecs ?? 0) * 1000,
                              i18n.language,
                            )}`
                          : ""}
                      </>
                    ) : (
                      t("building_page.training_idle")
                    )}
                  </div>
                </div>
              ) : (
                <div className="mt-2 text-xs text-muted">
                  {building.training
                    ? t("building_page.training_idle")
                    : t("building_page.facility_not_built")}
                </div>
              )}
            </GlassCard>
          </div>

          {/* 各设施详情 */}
          {FACILITY_ORDER.map((key) => {
            const segments = (building[key] ?? []) as ArknightsRoomSegment[];
            if (segments.length === 0) return null;
            return (
              <GlassCard key={key} className="p-4 border border-separator/90">
                <div className="flex items-center justify-between gap-2 mb-3">
                  <span className="text-sm font-semibold text-foreground">
                    {t(FACILITY_TITLE_KEY[key])}
                  </span>
                  <span className="text-[11px] text-muted">
                    {segments.length > 1
                      ? t("building_page.facility_rooms", { n: segments.length })
                      : t("building_page.level", {
                          level: segments[0]?.level ?? 0,
                        })}
                  </span>
                </div>

                <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                  {segments.map((segment, segIdx) => {
                    const chars = roomChars(segment);
                    const manu =
                      key === "manufactures"
                        ? manufactureState(segment, nowMs)
                        : null;
                    const trading =
                      key === "tradings" ? tradingSummary(segment) : null;
                    const clue = key === "meeting" ? segment.clue : null;
                    return (
                      <div
                        key={`${segment.slotId}-${segIdx}`}
                        className="rounded-lg border border-separator/60 bg-default-50/40 px-3 py-2.5 space-y-2 min-w-0"
                      >
                        <div className="flex items-center justify-between gap-2 text-[11px]">
                          <span className="text-muted truncate">
                            {segments.length > 1
                              ? `${t("building_page.facility_room", {
                                  room: facilityTitle(key),
                                  index: segIdx + 1,
                                })} · ${t("building_page.level_short", {
                                  level: segment.level ?? 0,
                                })}`
                              : ""}
                          </span>
                          {manu ? (
                            <span
                              className={clsx(
                                "shrink-0",
                                manu.kind === "done"
                                  ? "text-success-text font-medium"
                                  : manu.kind === "producing"
                                    ? "text-primary-text"
                                    : "text-muted",
                              )}
                            >
                              {manu.kind === "done"
                                ? t("building_page.production_done")
                                : manu.kind === "producing"
                                  ? t("building_page.producing")
                                  : t("building_page.production_idle")}
                            </span>
                          ) : null}
                          {trading ? (
                            <span className="shrink-0 text-muted">
                              {t("building_page.orders", {
                                count: trading.count,
                                limit: trading.limit,
                              })}
                              {trading.isGold
                                ? ` · ${t("building_page.order_strategy_gold")}`
                                : ""}
                            </span>
                          ) : null}
                        </div>

                        {manu && manu.kind === "producing" ? (
                          <div>
                            <div className="h-1.5 rounded-full lg-inset overflow-hidden">
                              <div
                                className="h-full rounded-full bg-gradient-to-r from-primary/70 to-primary"
                                style={{ width: `${manu.percent}%` }}
                              />
                            </div>
                            <div className="mt-1 text-[10px] text-muted">
                              {t("building_page.production_complete_at", {
                                time: formatCountdown(
                                  Math.max(0, manu.completeAtTs * 1000 - nowMs),
                                  i18n.language,
                                ),
                              })}
                            </div>
                          </div>
                        ) : null}
                        {manu && (segment.complete ?? 0) > 0 ? (
                          <div className="text-[10px] text-success-text">
                            ×{segment.complete}
                          </div>
                        ) : null}

                        {clue ? (
                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] text-muted">
                            <span>
                              {t("building_page.clue_own", {
                                count: clue.own ?? 0,
                              })}
                            </span>
                            <span>
                              {t("building_page.clue_board", {
                                count: clue.board?.length ?? 0,
                              })}
                            </span>
                            <span
                              className={
                                clue.dailyReward
                                  ? "text-success-text"
                                  : "text-warning-text"
                              }
                            >
                              {clue.dailyReward
                                ? t("building_page.clue_daily_done")
                                : t("building_page.clue_daily_pending")}
                            </span>
                          </div>
                        ) : null}

                        <div className="space-y-1.5">
                          {chars.length === 0 ? (
                            <div className="text-[10px] text-muted/70">
                              {t("building_page.char_idle_slot")}
                            </div>
                          ) : (
                            chars.map((c) => (
                              <div
                                key={`${c.charId}-${c.mood}`}
                                className="flex items-center gap-2.5 min-w-0"
                              >
                                <RemoteThumb
                                  src={avatarOf(c.charId)}
                                  alt={c.name}
                                  className="w-10 h-10 rounded-lg border border-separator"
                                />
                                <span className="text-[11px] text-foreground truncate max-w-[110px]">
                                  {c.name}
                                </span>
                                <div className="flex-1 min-w-0">
                                  <div className="h-1 rounded-full lg-inset overflow-hidden">
                                    <div
                                      className={clsx(
                                        "h-full rounded-full",
                                        moodBarClass(c.mood),
                                      )}
                                      style={{ width: `${c.percent}%` }}
                                    />
                                  </div>
                                </div>
                                <span className="shrink-0 text-[10px] text-muted font-mono">
                                  {c.mood}/{MOOD_MAX}
                                </span>
                              </div>
                            ))
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </GlassCard>
            );
          })}
        </div>
      )}

      <GuideMarker />
    </div>
  );
}
