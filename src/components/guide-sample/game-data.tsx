import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import clsx from "clsx";
import { GlassCard } from "@/components/ui/glass";
import { RemoteThumb } from "@/components/ui/remote-thumb";
import { ChevronDownIcon } from "@/components/ui/app-icon";
import { getGuideRole, guideSnapshot } from "@/data/guideSnapshot";
import {
  GuideAccountButton,
  GuideMarker,
  GuidePageHeading,
  GuideRefreshButton,
} from "./shared";

const CHAPTER_GROUP_ORDER = [
  "sidestory",
  "ministory",
  "branchline",
  "other",
] as const;
type ChapterGroup = (typeof CHAPTER_GROUP_ORDER)[number];

const CHAPTER_GROUP_TITLE_KEY: Record<ChapterGroup, string> = {
  sidestory: "gamedata_page.chapter_type_sidestory",
  ministory: "gamedata_page.chapter_type_ministory",
  branchline: "gamedata_page.chapter_type_branchline",
  other: "gamedata_page.chapter_type_other",
};

function chapterGroupOf(type: string | undefined): ChapterGroup {
  switch ((type ?? "").toUpperCase()) {
    case "SIDESTORY":
      return "sidestory";
    case "MINISTORY":
      return "ministory";
    case "BRANCHLINE":
      return "branchline";
    default:
      return "other";
  }
}

function parseBossRushNum(id: string): number | null {
  const m = /^act(\d+)bossrush$/.exec(id);
  return m ? Number.parseInt(m[1], 10) : null;
}

function bossRushBadgeLabel(num: number): string {
  return `#${String(num).padStart(2, "0")}`;
}

const IMAGE_ROW_CLASS =
  "relative flex h-14 items-center overflow-hidden rounded-lg border border-separator/60 bg-default-50/40 min-w-0";

const IMAGE_THUMB_CLASS =
  "pointer-events-none absolute inset-y-0 left-0 h-full w-auto max-w-none shrink-0 [mask-image:linear-gradient(to_right,black_15%,transparent_58%)] [-webkit-mask-image:linear-gradient(to_right,black_15%,transparent_58%)]";

const IMAGE_TEXT_CLASS = "relative z-10 min-w-0 flex-1 py-1 pr-3";

function ChapterStatus({
  done,
  cleared,
  total,
  pct,
  doneText,
  ongoingText,
}: {
  done: boolean;
  cleared: number;
  total: number;
  pct: number;
  doneText: string;
  ongoingText: string;
}) {
  return (
    <>
      <div className="flex items-center justify-between gap-2 min-w-0">
        <span
          className={clsx(
            "flex items-center gap-1.5 text-[11px] font-medium shrink-0",
            done ? "text-foreground" : "text-muted",
          )}
        >
          {done ? (
            <svg
              className="w-3.5 h-3.5 shrink-0"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
            >
              <rect x="3" y="3" width="18" height="18" rx="3" />
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M8 12.5l3 3 5-6"
              />
            </svg>
          ) : null}
          {done ? doneText : ongoingText}
        </span>
        <span className="text-xs font-mono shrink-0 text-foreground">
          {cleared}/{total}
        </span>
      </div>
      <div className="h-1 rounded-full bg-default-200 overflow-hidden">
        <div
          className="h-full rounded-full bg-foreground"
          style={{ width: `${pct}%` }}
        />
      </div>
    </>
  );
}

function SectionCard({
  title,
  badge,
  children,
}: {
  title: string;
  badge?: ReactNode;
  children: ReactNode;
}) {
  return (
    <GlassCard className="border border-separator/90 overflow-hidden">
      <div className="w-full flex items-center justify-between gap-2 px-4 pt-4 pb-3 select-none">
        <span className="text-sm font-semibold text-foreground">{title}</span>
        <span className="flex items-center gap-2 shrink-0">
          {badge}
          <ChevronDownIcon size={14} className="text-muted" />
        </span>
      </div>
      <div className="px-4 pb-4">{children}</div>
    </GlassCard>
  );
}

/**
 * 游戏数据页的静态模板：主线进度、按类别分组的章节进度、剿灭作战、
 * 集成战略 / 保全派驻、生息演算与引航者试炼，数据来自离线快照的
 * 官服 Lv.79 明日方舟角色。
 */
export default function GuideGameData() {
  const { t } = useTranslation();
  const roleId = guideSnapshot.arknights.gameDataRoleId;
  const info = guideSnapshot.arknights.byRoleId[roleId];
  const account = getGuideRole(roleId);

  if (!info) {
    return (
      <div className="max-w-6xl mx-auto pb-6">
        <GuidePageHeading
          iconKey="chart"
          title={t("sidebar.gamedata")}
          subtitle={t("gamedata_page.subtitle")}
        />
        <GlassCard className="p-8 sm:p-16 border border-separator/90">
          <div className="text-center text-muted">
            <p className="text-sm">{t("gamedata_page.empty")}</p>
          </div>
        </GlassCard>
        <GuideMarker />
      </div>
    );
  }

  // 主线当前关卡
  const mainKey = info.status.mainStageProgress ?? "";
  const mainStageInfo = mainKey ? info.stageInfoMap?.[mainKey] : undefined;
  const mainStage = mainKey
    ? {
        code: mainStageInfo?.code || mainKey,
        name: mainStageInfo?.name || "",
      }
    : null;

  // 章节进度
  const chapterRows = info.activity
    .map((act) => {
      const zones = act.zones ?? [];
      const cleared = zones.reduce((acc, z) => acc + (z.clearedStage ?? 0), 0);
      const total = zones.reduce((acc, z) => acc + (z.totalStage ?? 0), 0);
      if (total <= 0) return null;
      const meta = info.activityInfoMap?.[act.actId];
      return {
        actId: act.actId,
        name: meta?.name || act.actId,
        group: chapterGroupOf(meta?.type),
        isReplica: Boolean(act.actReplicaId),
        cover: meta?.picUrl || "",
        cleared,
        total,
        startTime: meta?.startTime ?? 0,
      };
    })
    .filter((row): row is NonNullable<typeof row> => row !== null);

  const chapterGroups = new Map<
    ChapterGroup,
    typeof chapterRows
  >();
  for (const group of CHAPTER_GROUP_ORDER) chapterGroups.set(group, []);
  for (const row of chapterRows) chapterGroups.get(row.group)?.push(row);
  for (const list of chapterGroups.values()) {
    list.sort(
      (a, b) => b.startTime - a.startTime || a.actId.localeCompare(b.actId),
    );
  }

  const campaigns = info.campaign.records.map((r) => {
    const meta = info.campaignInfoMap?.[r.campaignId];
    return {
      campaignId: r.campaignId,
      name: meta?.name || r.campaignId,
      cover: meta?.picUrl || "",
      zone:
        info.campaignZoneInfoMap?.[meta?.campaignZoneId ?? ""]?.name || "",
      maxKills: r.maxKills ?? 0,
    };
  });

  const rogueRecords = info.rogue.records
    .map((r) => ({
      rogueId: r.rogueId,
      name: info.rogueInfoMap?.[r.rogueId]?.name || r.rogueId,
      cover: info.rogueInfoMap?.[r.rogueId]?.picUrl || "",
      sort: info.rogueInfoMap?.[r.rogueId]?.sort ?? 0,
      medal: r.medal ?? { current: 0, total: 0 },
      relicCnt: r.relicCnt ?? 0,
      bank: r.bank ?? { current: 0, record: 0 },
    }))
    .sort((a, b) => b.sort - a.sort || b.rogueId.localeCompare(a.rogueId));

  const towerRecords = info.tower.records.map((r) => ({
    towerId: r.towerId,
    name: info.towerInfoMap?.[r.towerId]?.name || r.towerId,
    subName: info.towerInfoMap?.[r.towerId]?.subName || "",
    cover: info.towerInfoMap?.[r.towerId]?.picUrl || "",
    best: r.best ?? 0,
  }));

  const sandboxList = info.sandbox;
  const bossRushList = info.bossRush
    .map((b) => ({ ...b, num: parseBossRushNum(b.id) }))
    .sort((a, b) => (b.num ?? -1) - (a.num ?? -1));

  return (
    <div className="max-w-6xl mx-auto pb-6">
      <GuidePageHeading
        iconKey="chart"
        title={t("sidebar.gamedata")}
        subtitle={t("gamedata_page.subtitle")}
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
        {/* 主线进度 */}
        <SectionCard title={t("gamedata_page.main_progress")}>
          {mainStage ? (
            <div className="flex items-baseline gap-3 min-w-0">
              <span className="text-2xl font-bold font-mono text-primary-text leading-none">
                {mainStage.code}
              </span>
              {mainStage.name ? (
                <span className="text-xs text-muted truncate">
                  {mainStage.name}
                </span>
              ) : null}
            </div>
          ) : (
            <div className="text-xs text-muted">
              {t("gamedata_page.main_progress_empty")}
            </div>
          )}
        </SectionCard>

        {/* 章节进度 */}
        {CHAPTER_GROUP_ORDER.map((group) => {
          const rows = chapterGroups.get(group) ?? [];
          if (rows.length === 0) return null;
          return (
            <SectionCard
              key={group}
              title={`${t("gamedata_page.section_chapters")} · ${t(
                CHAPTER_GROUP_TITLE_KEY[group],
              )}`}
              badge={
                <span className="text-[10px] font-mono text-muted">
                  {rows.length}
                </span>
              }
            >
              <div className="space-y-2.5">
                {rows.map((row) => {
                  const pct = row.total > 0 ? (row.cleared / row.total) * 100 : 0;
                  const done = row.cleared >= row.total;
                  const status = (
                    <ChapterStatus
                      done={done}
                      cleared={row.cleared}
                      total={row.total}
                      pct={pct}
                      doneText={t("gamedata_page.state_done")}
                      ongoingText={t("gamedata_page.state_ongoing")}
                    />
                  );
                  if (!row.cover) {
                    return (
                      <div
                        key={`${row.group}-${row.actId}`}
                        className="w-full rounded-lg overflow-hidden border border-separator/60 bg-default-100/60 select-none flex flex-col gap-2 px-3 py-2.5 sm:flex-row sm:items-center sm:gap-3"
                        title={row.name}
                      >
                        <div className="flex items-center gap-2 min-w-0 flex-1">
                          {row.isReplica ? (
                            <span className="px-1.5 py-0.5 rounded-md text-[9px] font-medium text-white/90 bg-black/50 shrink-0">
                              {t("gamedata_page.replica_badge")}
                            </span>
                          ) : null}
                          <span className="text-xs text-foreground truncate">
                            {row.name}
                          </span>
                        </div>
                        <div className="w-full flex flex-col justify-center gap-1.5 shrink-0 sm:w-[46%]">
                          {status}
                        </div>
                      </div>
                    );
                  }
                  return (
                    <div
                      key={`${row.group}-${row.actId}`}
                      className="relative w-full flex flex-col overflow-hidden rounded-lg border border-separator/60 bg-default-100/60 select-none sm:flex-row sm:items-center"
                      title={row.name}
                    >
                      <RemoteThumb
                        src={row.cover}
                        alt={row.name}
                        className="w-full aspect-[1002/180] shrink-0 sm:w-1/3"
                      />
                      {row.isReplica ? (
                        <span className="absolute left-2 top-2 px-1.5 py-0.5 rounded-md text-[9px] font-medium text-white/90 bg-black/50">
                          {t("gamedata_page.replica_badge")}
                        </span>
                      ) : null}
                      <div className="w-full flex flex-col justify-center gap-1.5 px-3 py-2 shrink-0 sm:ml-auto sm:w-[46%]">
                        {status}
                      </div>
                    </div>
                  );
                })}
              </div>
            </SectionCard>
          );
        })}

        {/* 剿灭作战 */}
        <SectionCard title={t("gamedata_page.section_campaign")}>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5">
            {campaigns.map((c) => (
              <div
                key={c.campaignId}
                className="relative flex h-16 items-center justify-between gap-2 overflow-hidden rounded-lg border border-separator/60 bg-default-50/40 px-3 min-w-0"
                title={c.zone ? `${c.name} · ${c.zone}` : c.name}
              >
                {c.cover ? (
                  <RemoteThumb
                    src={c.cover}
                    alt={c.name}
                    className="pointer-events-none absolute inset-0 h-full w-full [mask-image:linear-gradient(to_right,black_8%,transparent_72%)] [-webkit-mask-image:linear-gradient(to_right,black_8%,transparent_72%)]"
                  />
                ) : null}
                <div className="relative z-10 flex flex-col justify-center gap-1 min-w-0">
                  <span className="text-xs font-medium text-foreground truncate">
                    {c.name}
                  </span>
                  {c.zone ? (
                    <span className="inline-flex w-fit items-center gap-1 rounded-full bg-black/55 px-1.5 py-0.5 text-[9px] text-white/90 max-w-full">
                      <span className="truncate">{c.zone}</span>
                    </span>
                  ) : null}
                </div>
                <span
                  className={clsx(
                    "relative z-10 shrink-0 text-[11px] font-mono",
                    c.maxKills > 0 ? "text-foreground" : "text-muted/60",
                  )}
                >
                  {t("gamedata_page.max_kills", { kills: c.maxKills })}
                </span>
              </div>
            ))}
          </div>
        </SectionCard>

        {/* 集成战略 + 保全派驻 */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-start">
          <SectionCard title={t("gamedata_page.section_rogue")}>
            <div className="space-y-2">
              {rogueRecords.map((r) => (
                <div key={r.rogueId} className={IMAGE_ROW_CLASS}>
                  {r.cover ? (
                    <RemoteThumb
                      src={r.cover}
                      alt={r.name}
                      className={IMAGE_THUMB_CLASS}
                    />
                  ) : null}
                  <div
                    className={clsx(IMAGE_TEXT_CLASS, r.cover && "pl-[33%]")}
                  >
                    <div className="flex items-center justify-between gap-2 min-w-0">
                      <span
                        className="text-xs text-foreground truncate"
                        title={r.name}
                      >
                        {r.name}
                      </span>
                      <span className="shrink-0 text-[10px] text-muted font-mono">
                        {t("gamedata_page.medal_progress", {
                          current: r.medal.current,
                          total: r.medal.total,
                        })}
                      </span>
                    </div>
                    <div className="mt-1 flex items-center gap-x-3 text-[10px] text-muted flex-wrap">
                      <span>
                        {t("gamedata_page.bank_invest", {
                          count: r.bank.current,
                        })}
                      </span>
                      <span>
                        {t("gamedata_page.relics", { count: r.relicCnt })}
                      </span>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </SectionCard>

          <SectionCard title={t("gamedata_page.section_tower")}>
            <div className="space-y-2">
              {towerRecords.map((r) => (
                <div key={r.towerId} className={IMAGE_ROW_CLASS}>
                  {r.cover ? (
                    <RemoteThumb
                      src={r.cover}
                      alt={r.name}
                      className={IMAGE_THUMB_CLASS}
                    />
                  ) : null}
                  <div
                    className={clsx(IMAGE_TEXT_CLASS, r.cover && "pl-[20%]")}
                  >
                    <div className="text-xs text-foreground truncate">
                      {r.name}
                    </div>
                    {r.subName ? (
                      <div className="text-[10px] text-muted truncate">
                        {r.subName}
                      </div>
                    ) : null}
                  </div>
                  <span className="shrink-0 text-[11px] font-mono text-foreground pr-3">
                    {t("gamedata_page.best_floor", { floor: r.best })}
                  </span>
                </div>
              ))}
            </div>
          </SectionCard>
        </div>

        {/* 生息演算 + 引航者试炼 */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-start">
          <SectionCard title={t("gamedata_page.section_sandbox")}>
            {sandboxList.length === 0 ? (
              <div className="text-xs text-muted/70">—</div>
            ) : (
              <div className="space-y-2">
                {sandboxList.map((s) => (
                  <div
                    key={s.id}
                    className="rounded-lg border border-separator/60 bg-default-50/40 px-3 py-2"
                  >
                    <div className="flex items-center justify-between gap-2 min-w-0">
                      <span className="text-xs text-foreground truncate">
                        {s.name || s.id}
                      </span>
                      <span className="shrink-0 text-[10px] text-muted font-mono">
                        {t("building_page.level", { level: s.baseLv ?? 0 })}
                      </span>
                    </div>
                    <div className="mt-1 flex items-center gap-x-3 text-[10px] text-muted flex-wrap">
                      {Array.isArray(s.fixRift) && s.fixRift.length >= 2 ? (
                        <span>
                          {s.fixRift[0]}/{s.fixRift[1]}
                        </span>
                      ) : null}
                      <span>max {s.maxDay ?? 0}d</span>
                      <span>
                        {(s.subQuest ?? []).filter((q) => q.done).length}/
                        {(s.subQuest ?? []).length}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </SectionCard>

          <SectionCard title={t("gamedata_page.section_bossrush")}>
            <div className="space-y-2">
              {bossRushList.map((b) => {
                const label = b.num != null ? bossRushBadgeLabel(b.num) : b.id;
                return (
                  <div key={b.id} className={IMAGE_ROW_CLASS}>
                    {b.picUrl ? (
                      <RemoteThumb
                        src={b.picUrl}
                        alt={label}
                        className={IMAGE_THUMB_CLASS}
                      />
                    ) : null}
                    <div
                      className={clsx(
                        IMAGE_TEXT_CLASS,
                        b.picUrl && "pl-[15%]",
                      )}
                    >
                      <div
                        className="text-xs text-foreground truncate"
                        title={
                          b.num != null
                            ? t("gamedata_page.bossrush_season", { n: b.num })
                            : b.id
                        }
                      >
                        {b.num != null
                          ? t("gamedata_page.bossrush_season", { n: b.num })
                          : b.id}
                      </div>
                      {b.num != null ? (
                        <span className="mt-0.5 inline-block px-1.5 py-0.5 rounded text-[9px] font-mono font-semibold bg-amber-400/90 text-black">
                          {label}
                        </span>
                      ) : null}
                    </div>
                    <span
                      className={clsx(
                        "shrink-0 text-[10px] pr-3",
                        b.record?.played
                          ? "text-success-text font-medium"
                          : "text-muted",
                      )}
                    >
                      {b.record?.played
                        ? `${t("gamedata_page.played")}${
                            b.record?.difficulty
                              ? ` · ${b.record.difficulty}`
                              : ""
                          }`
                        : t("gamedata_page.not_played")}
                    </span>
                  </div>
                );
              })}
            </div>
          </SectionCard>
        </div>
      </div>

      <GuideMarker />
    </div>
  );
}
