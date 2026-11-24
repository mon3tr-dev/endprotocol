import clsx from "clsx";
import { GlassCard, GlassTooltip } from "@/components/ui/glass";
import type { GachaPullFunStats, GachaLuckIndex } from "@/utils/gachaPulls";
import { MAX_RED_TIER } from "@/utils/gachaPulls";

/**
 * 一次连抽里出现 N 个 6★ 的说法。
 *
 * 抽卡社区习惯叫「双红 / 三红」，但单看这两个字看不出是在一次十连里出的，
 * 所以统一带上「十连」前缀。最后一档「十连十红」基本只存在于传说里。
 */
const RED_TIER_LABELS: { zh: string; en: string }[] = [
  { zh: "十连双红", en: "10-pull 2 Reds" },
  { zh: "十连三红", en: "10-pull 3 Reds" },
  { zh: "十连四红", en: "10-pull 4 Reds" },
  { zh: "十连五红", en: "10-pull 5 Reds" },
  { zh: "十连六红", en: "10-pull 6 Reds" },
  { zh: "十连七红", en: "10-pull 7 Reds" },
  { zh: "十连八红", en: "10-pull 8 Reds" },
  { zh: "十连九红", en: "10-pull 9 Reds" },
  { zh: "十连十红", en: "10-pull 10 Reds" },
];

/** 标签小卡片：红档走 danger 色，公招走紫色（与四星干员的紫同一色相） */
const CHIP_CLASS = {
  red: "border-danger/30 bg-danger/10 text-danger-text",
  purple:
    "border-[#6d28d9]/30 bg-[#6d28d9]/10 text-[#6d28d9] dark:border-[#a855f7]/30 dark:bg-[#a855f7]/15 dark:text-[#a855f7]",
} as const;

/** 运气指数评级 → 文案与配色 */
const LUCK_GRADE: Record<
  GachaLuckIndex["grade"],
  { zh: string; en: string; className: string }
> = {
  legendary: {
    zh: "欧皇",
    en: "Legendary",
    className: "border-danger/30 bg-danger/10 text-danger-text",
  },
  great: {
    zh: "运气非常好",
    en: "Very Lucky",
    className:
      "border-[#a16207]/30 bg-[#a16207]/10 text-[#a16207] dark:border-[#ffd700]/30 dark:bg-[#ffd700]/15 dark:text-[#ffd700]",
  },
  good: {
    zh: "略欧",
    en: "Slightly Lucky",
    className: "border-success/30 bg-success/10 text-success-text",
  },
  normal: {
    zh: "正常",
    en: "Average",
    className: "border-separator bg-foreground/5 text-foreground",
  },
  bad: {
    zh: "有点非",
    en: "Unlucky",
    className:
      "border-[#6d28d9]/30 bg-[#6d28d9]/10 text-[#6d28d9] dark:border-[#a855f7]/30 dark:bg-[#a855f7]/15 dark:text-[#a855f7]",
  },
  tragic: {
    zh: "非酋",
    en: "Cursed",
    className: "border-separator bg-foreground/10 text-muted",
  },
};

interface FunChip {
  key: string;
  label: string;
  count: number;
  tone: keyof typeof CHIP_CLASS;
}

/**
 * 抽卡的「趣味统计」：运气指数 + 单抽出红、十连 N 红、十连公招。
 *
 * 整块放进一张 `GlassCard`，每个标签自己也是一块小卡片 —— 一排纯文字标签
 * 压在卡片底上看不出边界，加一层底与描边才有「这是几条独立记录」的观感。
 *
 * 分组口径全在 `calculateGachaPullFunStats` / `calculateGachaLuckIndex`，
 * 本组件只挑标签。
 */
export default function GachaFunStats({
  stats,
  luck,
  isZh,
}: {
  stats: GachaPullFunStats;
  luck: GachaLuckIndex;
  isZh: boolean;
}) {
  const redTiers = stats.multiSix.slice(2, MAX_RED_TIER + 1);
  const chips: FunChip[] = [];

  if (stats.singleSix > 0) {
    chips.push({
      key: "single",
      label: isZh ? "单抽出红" : "Single 6★",
      count: stats.singleSix,
      tone: "red",
    });
  }

  // 从十红倒着往双红排：真出了十红就该排在这一串的第一个
  for (let index = redTiers.length - 1; index >= 0; index -= 1) {
    const count = redTiers[index];
    if (count <= 0) continue;
    const label = RED_TIER_LABELS[index];
    chips.push({
      key: `tier-${index}`,
      label: isZh ? label.zh : label.en,
      count,
      tone: "red",
    });
  }

  if (stats.publicRecruit > 0) {
    chips.push({
      key: "public-recruit",
      label: isZh ? "十连公招" : "No 5★ 10-pull",
      count: stats.publicRecruit,
      tone: "purple",
    });
  }

  const grade = LUCK_GRADE[luck.grade];
  // 抽数太少时指数被置信度压向 100，直接标出来，免得用户以为算错了
  const lowConfidence = luck.confidence < 0.9;

  return (
    <GlassCard className="p-3 border border-separator/90">
      <div className="flex flex-wrap items-center gap-2">
        {/* 运气指数始终显示：它是这一排里唯一有连续数值的标签 */}
        <GlassTooltip>
          <span
            className={clsx(
              "inline-flex items-baseline gap-1.5 rounded-lg border px-2.5 py-1",
              "text-xs font-semibold leading-tight",
              grade.className,
            )}
          >
            {isZh ? "运气指数" : "Luck"}
            <span className="tabular-nums text-sm font-bold">
              {Math.round(luck.index)}
            </span>
            <span className="opacity-80">{isZh ? grade.zh : grade.en}</span>
            {lowConfidence && (
              <span className="opacity-60">
                {isZh ? `样本 ${stats.totalDraws}` : `n=${stats.totalDraws}`}
              </span>
            )}
          </span>
          <GlassTooltip.Content>
            {/* 只说人话，不列公式：想要口径的用户看得到「100 = 期望」就够了，
                六星/五星期望、加分明细这些属于 utils/gachaPulls.ts 的注释。 */}
            {isZh ? (
              <>
                <span className="block">100 分是期望水平，越高越欧。</span>
                <span className="mt-1 block text-muted">
                  {lowConfidence
                    ? `只抽了 ${stats.totalDraws} 抽，分数会往 100 靠。`
                    : `共 ${stats.totalDraws} 抽，分数已经稳定。`}
                </span>
              </>
            ) : (
              <>
                <span className="block">
                  100 means on par with expectation — higher is luckier.
                </span>
                <span className="mt-1 block text-muted">
                  {lowConfidence
                    ? `Only ${stats.totalDraws} pulls so far, so the score leans toward 100.`
                    : `${stats.totalDraws} pulls — the score is settled.`}
                </span>
              </>
            )}
          </GlassTooltip.Content>
        </GlassTooltip>

        {chips.map((chip) => (
          <span
            key={chip.key}
            className={clsx(
              "inline-flex items-baseline gap-1.5 rounded-lg border px-2.5 py-1",
              "text-xs font-semibold leading-tight",
              CHIP_CLASS[chip.tone],
            )}
          >
            {chip.label}
            <span className="tabular-nums opacity-80">×{chip.count}</span>
          </span>
        ))}

        {chips.length === 0 && (
          <span className="text-xs text-muted">
            {isZh ? "还没有能吹的抽卡" : "Nothing to brag about yet"}
          </span>
        )}
      </div>
    </GlassCard>
  );
}
