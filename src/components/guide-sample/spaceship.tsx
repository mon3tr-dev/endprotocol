import { useTranslation } from "react-i18next";
import { GlassCard } from "@/components/ui/glass";
import { Img } from "@/utils/imageLoader";
import { CardIcon } from "@/components/icons";
import {
  TRUST_TEXT_CLASS,
  getMoodBarClass,
  getMoodPercent,
  getMoodRingClass,
  getMoodTextClass,
  getRoomMeta,
  getTrustLevel,
  getTrustPercent,
  sortSpaceshipRooms,
} from "@/components/cards/spaceship/spaceship-shared";
import { getGuideRole, guideSnapshot } from "@/data/guideSnapshot";
import {
  GuideAccountButton,
  GuideMarker,
  GuidePageHeading,
  GuideRefreshButton,
} from "./shared";

/**
 * 帝江号页的静态模板：概览（舱室数 / 派驻数 / 等级一览）与舱室详情卡片，
 * 干员心情与信赖百分比由快照里的 physicalStrength / favorability 现算。
 */
export default function GuideSpaceship() {
  const { t } = useTranslation();
  const account = getGuideRole(guideSnapshot.selectedAccountId);

  const rooms = sortSpaceshipRooms(guideSnapshot.endfield.spaceShipRooms).map(
    (room) => ({
      room,
      meta: getRoomMeta(room.type),
      chars: (room.chars ?? []).map((c) => {
        const extra = c as { name?: string; avatar?: string };
        return {
        charId: c.charId,
        name: extra.name ?? "",
        avatar: extra.avatar ?? "",
        moodPct: getMoodPercent(c.physicalStrength),
        trustPct: getTrustPercent(c.favorability),
        trustLevel: getTrustLevel(c.favorability),
        };
      }),
    }),
  );

  const renderRoomName = (type: number | undefined) => {
    const meta = getRoomMeta(type);
    return meta
      ? t(`card:spaceship_room_${meta.key}`)
      : t("card:spaceship_room_unknown");
  };

  const stationedTotal = rooms.reduce((n, r) => n + r.chars.length, 0);

  return (
    <div className="max-w-6xl mx-auto pb-6">
      <GuidePageHeading
        iconKey="satellite"
        title={t("card:spaceship_title")}
        subtitle={t("spaceship_page.subtitle")}
        actions={
          <>
            {account ? (
              <GuideAccountButton game={account.game} name={account.nickname} />
            ) : null}
            <GuideRefreshButton />
          </>
        }
      />

      <div className="space-y-5">
        {/* 概览 */}
        <GlassCard className="p-4 lg:p-5 border border-separator/90">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="min-w-0 flex flex-col justify-center">
              <p className="text-xs text-muted mb-1">
                {t("spaceship_page.total_rooms")}
              </p>
              <p className="text-2xl lg:text-3xl font-bold text-foreground font-mono leading-none">
                {rooms.length}
              </p>
            </div>
            <div className="min-w-0 flex flex-col justify-center">
              <p className="text-xs text-muted mb-1">
                {t("spaceship_page.stationed_total")}
              </p>
              <p className="text-2xl lg:text-3xl font-bold text-foreground font-mono leading-none">
                {stationedTotal}
              </p>
            </div>
            <div className="col-span-2 min-w-0 flex flex-col justify-center gap-2">
              <p className="text-xs text-muted">
                {t("spaceship_page.room_levels")}
              </p>
              <div className="flex flex-wrap gap-2">
                {rooms.map(({ room, meta }, idx) => (
                  <div
                    key={`${room.type}-${idx}`}
                    className="flex items-center gap-1.5 rounded-full lg-material-row border border-separator/70 px-2.5 py-1 text-xs"
                  >
                    <CardIcon iconKey={meta?.icon ?? "help"} size={13} />
                    <span className="text-foreground truncate max-w-[110px]">
                      {renderRoomName(room.type)}
                    </span>
                    <span className="text-muted font-mono shrink-0">
                      Lv.{room.level ?? "--"}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </GlassCard>

        {/* 舱室详情 */}
        <section className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold uppercase text-muted">
              {t("spaceship_page.section_rooms")}
            </h2>
          </div>
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
            {rooms.map(({ room, meta, chars }, idx) => (
              <GlassCard
                key={`${room.type}-${idx}`}
                className="p-4 border border-separator/80 min-w-0"
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <span
                    className="shrink-0 w-9 h-9 rounded-lg border border-separator/60 flex items-center justify-center text-primary-text"
                    aria-hidden
                  >
                    <CardIcon iconKey={meta?.icon ?? "help"} size={18} />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-semibold text-foreground truncate">
                      {renderRoomName(room.type)}
                    </p>
                    <p className="text-xs text-muted">
                      {t("card:spaceship_stationed_count", { n: chars.length })}
                    </p>
                  </div>
                  <span className="shrink-0 text-lg font-bold text-foreground font-mono">
                    Lv.{room.level ?? "--"}
                  </span>
                </div>

                {chars.length === 0 ? (
                  <div className="mt-3 h-12 rounded-lg border border-dashed border-separator/70 flex items-center justify-center">
                    <span className="text-xs text-muted">
                      {t("card:spaceship_no_stationed")}
                    </span>
                  </div>
                ) : (
                  <div className="mt-3 space-y-2">
                    {chars.map((c, ci) => (
                      <div
                        key={`${c.charId}-${ci}`}
                        className="flex items-center gap-3 min-w-0 rounded-lg bg-default-50/40 border border-separator/50 px-2.5 py-2"
                      >
                        <div
                          className={`w-11 h-11 rounded-full border-2 ${getMoodRingClass(c.moodPct)} overflow-hidden lg-inset shrink-0`}
                        >
                          {c.avatar ? (
                            <Img
                              src={c.avatar}
                              alt={c.name}
                              className="w-full h-full object-cover avatar-feather"
                              draggable={false}
                            />
                          ) : (
                            <div className="w-full h-full flex items-center justify-center text-xs text-muted">
                              ?
                            </div>
                          )}
                        </div>
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <p className="text-sm font-medium text-foreground truncate">
                              {c.name ||
                                c.charId ||
                                t("card:spaceship_unknown_char")}
                            </p>
                            <span
                              className={`shrink-0 text-[10px] ${TRUST_TEXT_CLASS[c.trustLevel]}`}
                            >
                              {t(`card:spaceship_trust_${c.trustLevel}`)}{" "}
                              {c.trustPct}%
                            </span>
                          </div>
                          <div className="mt-1.5 flex items-center gap-2 min-w-0">
                            <span className="text-[10px] text-muted shrink-0">
                              {t("card:spaceship_mood")}
                            </span>
                            <div className="flex-1 min-w-0 h-1.5 rounded-full lg-inset overflow-hidden">
                              <div
                                className={`h-full rounded-full ${getMoodBarClass(c.moodPct)}`}
                                style={{ width: `${c.moodPct}%` }}
                              />
                            </div>
                            <span
                              className={`shrink-0 text-[10px] font-mono ${getMoodTextClass(c.moodPct)}`}
                            >
                              {c.moodPct}%
                            </span>
                          </div>
                          <div className="mt-1 flex items-center gap-2 min-w-0">
                            <span className="text-[10px] text-muted shrink-0">
                              {t("card:spaceship_trust")}
                            </span>
                            <div className="flex-1 min-w-0 h-1.5 rounded-full lg-inset overflow-hidden">
                              <div
                                className="h-full rounded-full bg-gradient-to-r from-primary/70 to-primary"
                                style={{
                                  width: `${Math.min(100, (c.trustPct / 200) * 100)}%`,
                                }}
                              />
                            </div>
                            <span className="shrink-0 text-[10px] text-foreground font-mono">
                              {c.trustPct}%
                            </span>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </GlassCard>
            ))}
          </div>
        </section>
      </div>

      <GuideMarker />
    </div>
  );
}
