import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import clsx from "clsx";
import { GlassButton, GlassCard, GlassSelect } from "@/components/ui/glass";
import { GlassPillGroup, GlassPillIndicator, GlassPillItem } from "@/components/ui/glass-pill";
import { RefreshIcon } from "@/components/ui/app-icon";
import { AccountNameLine } from "@/components/ui/game-badge";
import { resolveServerLabel } from "@/types";
import type { GachaCategory, GachaRecord } from "@/types/gacha";
import { calculateGachaSixStarIntervals } from "@/utils/gachaIntervals";
import { calculateGachaPullFunStats, calculateGachaLuckIndex } from "@/utils/gachaPulls";
import GachaFunStats from "@/components/gacha-fun-stats";
import GachaStatCharts from "@/components/gacha-stat-charts";
import GachaPityChart from "@/components/gacha-pity-chart";
import { getGuideRole, guideSnapshot } from "@/data/guideSnapshot";
import {
  GuideAccountButton,
  GuideMarker,
  useGuideIsZh,
} from "./shared";

const CATEGORIES: { key: GachaCategory; labelZh: string; labelEn: string }[] = [
  { key: "all", labelZh: "全部角色", labelEn: "All" },
  { key: "special", labelZh: "限定", labelEn: "Limited" },
  { key: "joint", labelZh: "联合", labelEn: "Joint" },
  { key: "normal", labelZh: "常驻", labelEn: "Standard" },
  { key: "weapon", labelZh: "武器", labelEn: "Weapon" },
];

const RARITY_OPTIONS: { value: number | null; label: string }[] = [
  { value: null, label: "全部" },
  { value: 6, label: "6★" },
  { value: 5, label: "5★" },
  { value: 4, label: "4★" },
];

const RARITY_COLORS: Record<
  number,
  { text: string; darkText: string; badge: string }
> = {
  6: {
    text: "text-danger-text",
    darkText: "dark:text-danger-text",
    badge: "bg-danger",
  },
  5: {
    text: "text-[#a16207]",
    darkText: "dark:text-[#ffd700]",
    badge: "bg-[#a16207] dark:bg-[#ffd700]",
  },
  4: {
    text: "text-[#6d28d9]",
    darkText: "dark:text-[#a855f7]",
    badge: "bg-[#6d28d9] dark:bg-[#a855f7]",
  },
};

function rarityColor(rarity: number | null | undefined) {
  return (
    RARITY_COLORS[rarity ?? 0] ?? {
      text: "text-foreground",
      darkText: "",
      badge: "bg-default-400",
    }
  );
}

function pctText(ratio: number): string {
  return `${Math.round(ratio * 1000) / 10}%`;
}

function StatCard({
  label,
  value,
  accent,
  rate,
  avg,
}: {
  label: string;
  value: string;
  accent?: string;
  rate?: string | null;
  avg?: string | null;
}) {
  return (
    <GlassCard className="p-5 border border-separator/90">
      <p className="text-xs font-medium text-muted">{label}</p>
      <div className="mt-2 flex items-end justify-between gap-2">
        <p className={clsx("text-2xl lg:text-3xl font-bold tabular-nums", accent ?? "text-foreground")}>
          {value}
        </p>
        {(rate ?? avg) ? (
          <div className="shrink-0 text-right text-[11px] leading-relaxed text-muted tabular-nums">
            {rate != null ? <p>RATE {rate}</p> : null}
            {avg != null ? <p>AVG {avg}</p> : null}
          </div>
        ) : null}
      </div>
    </GlassCard>
  );
}

function RecordRow({
  rec,
  lang,
  noBorder = false,
}: {
  rec: GachaRecord;
  lang: string;
  noBorder?: boolean;
}) {
  const color = rarityColor(rec.rarity);
  return (
    <tr
      className={clsx(
        noBorder ? "last:border-b-0" : "border-b border-separator/60 last:border-b-0",
      )}
    >
      <td className="py-2.5 pr-3 w-14">
        <span
          className={clsx(
            "inline-block w-9 text-center text-[10px] font-bold text-white rounded-full py-0.5",
            color.badge,
          )}
        >
          {rec.rarity ?? 0}★
        </span>
      </td>
      <td className={clsx("py-2.5 pr-3 font-medium truncate max-w-40", color.text, color.darkText)}>
        {rec.weaponName ?? rec.charName ?? rec.nameText}
      </td>
      <td className="py-2.5 pr-3 text-xs text-muted truncate max-w-48 hidden md:table-cell">
        {rec.poolName}
      </td>
      <td className="py-2.5 pr-3 text-xs text-muted tabular-nums hidden sm:table-cell">
        {new Date(Number(rec.gachaTs)).toLocaleString(lang)}
      </td>
      <td className="py-2.5 text-right">
        <div className="flex gap-1 justify-end">
          {rec.isNew ? (
            <span className="text-[10px] px-1 py-0.5 rounded bg-success/15 text-success-text font-medium">
              NEW
            </span>
          ) : null}
        </div>
      </td>
    </tr>
  );
}

/**
 * 抽卡记录页的静态模板：页头、分类胶囊、四张统计卡、趣味统计 / 分析图表 /
 * 保底统计（直接复用真实组件）与寻访记录表格，数据来自离线快照的 543 条记录。
 */
export default function GuideGacha() {
  const { t, i18n } = useTranslation();
  const isZh = useGuideIsZh();
  const lang = isZh ? "zh-CN" : "en-US";

  const dataset = guideSnapshot.gacha.byRoleId[guideSnapshot.gacha.defaultRoleId];
  const account = getGuideRole(dataset.roleId);
  const pools = dataset.pools;
  const records = dataset.records;

  const draws = useMemo(
    () => records.filter((r) => r.kind === "draw"),
    [records],
  );

  const stats = useMemo(() => {
    const total = draws.length;
    const six = draws.filter((r) => r.rarity === 6).length;
    const five = draws.filter((r) => r.rarity === 5).length;
    const four = draws.filter((r) => r.rarity === 4).length;
    const sixIntervals = calculateGachaSixStarIntervals(draws, pools);
    return {
      total,
      six,
      five,
      four,
      avgSix:
        sixIntervals.length > 0
          ? sixIntervals.reduce((sum, interval) => sum + interval.count, 0) /
            sixIntervals.length
          : null,
      avgFive: five + six > 0 ? total / (five + six) : null,
      ratioSix: total > 0 ? six / total : 0,
      ratioFive: total > 0 ? five / total : 0,
      ratioFour: total > 0 ? four / total : 0,
    };
  }, [draws, pools]);

  const funStats = useMemo(() => calculateGachaPullFunStats(draws), [draws]);
  const luck = useMemo(
    () =>
      calculateGachaLuckIndex(draws, {
        sixExpectation: 35.5,
        fiveExpectation: 8.3,
      }),
    [draws],
  );

  const poolOptions = useMemo(() => {
    const seen = new Set<string>();
    const out: { poolId: string; poolName: string }[] = [];
    for (const r of records) {
      if (r.kind !== "draw") continue;
      if (seen.has(r.poolId)) continue;
      seen.add(r.poolId);
      out.push({
        poolId: r.poolId,
        poolName: r.poolName || pools[r.poolId]?.poolName || r.poolId,
      });
    }
    return out;
  }, [records, pools]);

  const lastSyncText = dataset.lastSyncTime
    ? new Date(dataset.lastSyncTime).toLocaleString(lang)
    : null;

  const tableRecords = draws.slice(0, 12);

  return (
    <div
      className="max-w-6xl mx-auto space-y-6"
      style={{ paddingBottom: "calc(6.5rem + var(--safe-area-bottom))" }}
    >
      {/* 页面标题 + 右上角操作 */}
      <header className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-2xl lg:text-3xl font-bold text-foreground tracking-tight">
            {t("sidebar.gacha")}
          </h1>
          <div className="mt-1.5 space-y-0.5">
            <p className="text-foreground/70 text-sm">
              {account ? (
                <>
                  <AccountNameLine game={account.game}>
                    {account.nickname}
                  </AccountNameLine>
                  {" · "}
                  {resolveServerLabel(account.server, i18n.language)} · Lv.
                  {account.level}
                </>
              ) : (
                <span>{isZh ? "未选择角色" : "No role selected"}</span>
              )}
            </p>
            {lastSyncText ? (
              <p className="text-muted text-xs">
                {isZh ? "上次同步" : "Last sync"}: {lastSyncText}
              </p>
            ) : null}
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {account ? (
            <GuideAccountButton game={account.game} name={account.nickname} />
          ) : null}
          <GlassButton
            variant="primary"
            tabIndex={-1}
            className="pointer-events-none"
            startContent={<RefreshIcon size={16} />}
          >
            {isZh ? "同步全部记录" : "Sync All"}
          </GlassButton>
        </div>
      </header>

      {/* 分类胶囊（静态停在「全部角色」） */}
      <GlassPillGroup className="w-full max-w-2xl">
        <GlassPillIndicator index={0} count={CATEGORIES.length} />
        {CATEGORIES.map((c, idx) => (
          <GlassPillItem
            key={c.key}
            active={idx === 0}
            onClick={() => {}}
            className="h-10 text-xs sm:text-sm lg:text-base font-semibold"
          >
            {isZh ? c.labelZh : c.labelEn}
          </GlassPillItem>
        ))}
      </GlassPillGroup>

      <div className="space-y-6">
        {/* 统计卡片 */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <StatCard
            label={isZh ? "总抽卡数" : "Total Draws"}
            value={stats.total.toLocaleString()}
          />
          <StatCard
            label={isZh ? "六星数" : "6★ Count"}
            value={stats.six.toLocaleString()}
            accent="text-danger-text"
            rate={pctText(stats.ratioSix)}
            avg={stats.avgSix !== null ? stats.avgSix.toFixed(1) : null}
          />
          <StatCard
            label={isZh ? "五星数" : "5★ Count"}
            value={stats.five.toLocaleString()}
            accent="text-[#a16207] dark:text-[#ffd700]"
            rate={pctText(stats.ratioFive)}
            avg={stats.avgFive !== null ? stats.avgFive.toFixed(1) : null}
          />
          <StatCard
            label={isZh ? "四星数" : "4★ Count"}
            value={stats.four.toLocaleString()}
            accent="text-[#6d28d9] dark:text-[#a855f7]"
            rate={pctText(stats.ratioFour)}
          />
        </div>

        <GachaFunStats stats={funStats} luck={luck} isZh={isZh} />

        <GachaStatCharts
          records={records}
          pools={pools}
          category="all"
          isWeapon={false}
          isZh={isZh}
        />

        <GachaPityChart
          roleId={dataset.roleId}
          records={records}
          pools={pools}
          category="all"
          isZh={isZh}
          allowAvatarNetwork={false}
        />

        {/* 寻访记录表格 */}
        <GlassCard className="p-4 sm:p-6 border border-separator/90">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-sm font-semibold text-muted">
              {isZh ? "寻访记录" : "Headhunting Records"}
            </h2>
            <span className="text-xs text-muted tabular-nums">
              {isZh ? `共 ${draws.length} 条` : `${draws.length} total`}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2 mb-4">
            <GlassSelect
              value=""
              options={[
                { value: "", label: isZh ? "全部卡池" : "All Pools" },
                ...poolOptions.map((p) => ({ value: p.poolId, label: p.poolName })),
              ]}
              onChange={() => {}}
              className="max-w-56"
            />
            <div className="relative flex-1 min-w-44">
              <svg
                className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-muted pointer-events-none"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={2}
              >
                <circle cx="11" cy="11" r="7" />
                <path strokeLinecap="round" d="m20 20-3.5-3.5" />
              </svg>
              <input
                type="text"
                readOnly
                placeholder={isZh ? "搜索名称 / 卡池" : "Search name / pool"}
                className="lg-field w-full h-9 pl-8 pr-3 rounded-lg text-sm text-foreground placeholder:text-muted focus:outline-none"
              />
            </div>
            <div className="relative flex shrink-0 items-center p-1 rounded-full lg-control">
              <GlassPillIndicator index={0} count={RARITY_OPTIONS.length} wrapInset={4} gap={2} />
              {RARITY_OPTIONS.map((opt, idx) => (
                <button
                  key={opt.label}
                  type="button"
                  tabIndex={-1}
                  className={clsx(
                    "relative z-10 flex-1 h-8 min-w-10 rounded-full text-xs font-medium whitespace-nowrap",
                    idx === 0 ? "text-primary-text" : "text-muted",
                  )}
                >
                  {opt.label}
                </button>
              ))}
            </div>
            <button
              type="button"
              tabIndex={-1}
              className="h-8 px-3 rounded-full text-xs font-medium border border-separator text-muted"
            >
              NEW
            </button>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-xs text-muted border-b border-separator">
                  <th className="text-left font-medium py-2 pr-3">
                    {isZh ? "稀有度" : "Rarity"}
                  </th>
                  <th className="text-left font-medium py-2 pr-3">
                    {isZh ? "名称" : "Name"}
                  </th>
                  <th className="text-left font-medium py-2 pr-3 hidden md:table-cell">
                    {isZh ? "卡池" : "Pool"}
                  </th>
                  <th className="text-left font-medium py-2 pr-3 hidden sm:table-cell">
                    {isZh ? "时间" : "Time"}
                  </th>
                  <th className="text-right font-medium py-2">
                    {isZh ? "标记" : "Tags"}
                  </th>
                </tr>
              </thead>
              <tbody>
                {tableRecords.map((rec, idx) => (
                  <RecordRow
                    key={rec.seqId}
                    rec={rec}
                    lang={lang}
                    noBorder={idx === tableRecords.length - 1}
                  />
                ))}
              </tbody>
            </table>
          </div>
        </GlassCard>
      </div>

      <GuideMarker />
    </div>
  );
}
