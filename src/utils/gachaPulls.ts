import type { GachaRecord } from "@/types/gacha";
import { calculateGachaSixStarIntervals } from "@/utils/gachaIntervals";

/**
 * 「同一次寻访」的时间窗（毫秒）。
 *
 * 记录里**没有**「这次是单抽还是十连」的字段，只能靠 `gachaTs` 推断：
 * - 同一次十连的所有记录时间戳**完全一致**（终末地实测连毫秒都相同；《明日方舟》
 *   更直接 —— 一次十连就是同一个 `gachaTs` + 不同的 `pos`）；
 * - 两次单抽之间必然隔着动画与结算，间隔远大于 1.5 秒。
 *
 * 所以相邻两抽的间隔小于该值就并入同一次连抽，否则断开成新的一组。
 *
 * ⚠️ 这条近似会把「同一秒内连点的两次单抽」也算成一次连抽 —— 需求里已经明确
 * 接受这一点（同一秒的全算一次十连），不要为了「更精确」去加别的判据。
 */
export const GACHA_PULL_GAP_MS = 1500;

/** 「N 红」最多统计到十红：再多的红只可能是分组把多抽连成了一片，归入同一档即可 */
export const MAX_RED_TIER = 10;

/** 一次寻访（单抽或连抽） */
export interface GachaPullGroup {
  /** 组内记录，按时间正序（同时间戳时按 `pos` / `seqId` 正序） */
  records: GachaRecord[];
  poolId: string;
  poolName: string;
  /** 组内第一抽的时间戳（毫秒） */
  startTs: number;
  /** 组内最后一抽的时间戳（毫秒） */
  endTs: number;
  /** 组内 6★ 个数 */
  sixCount: number;
  /** 组内 5★ 个数 */
  fiveCount: number;
  /** 组内 4★ 个数（「公招」只关心 5★/6★，这里留作展示与调试用） */
  fourCount: number;
  /** 是否单抽：组内只有一抽 */
  isSingle: boolean;
}

/** 抽卡「趣味统计」结果 */
export interface GachaPullFunStats {
  /** 参与统计的抽数（`kind === "draw"` 的记录数） */
  totalDraws: number;
  /** 单抽次数（独立的一抽算一次） */
  singleCount: number;
  /** 连抽次数（组内 ≥ 2 抽） */
  multiCount: number;
  /** 单抽出红：独立一抽直接出 6★ 的次数 */
  singleSix: number;
  /**
   * 连抽里 6★ 个数的分布，**下标即 6★ 个数**（0..10）。
   * 超过 10 个按 10 计（见 `MAX_RED_TIER`）。
   */
  multiSix: number[];
  /** 连抽公招：整次连抽里 5★ 与 6★ 都没出的次数 */
  publicRecruit: number;
  /** 连抽里最多出过几个 6★（没有连抽时为 0） */
  maxMultiSix: number;
  /** 最长的一次连抽有几抽（用来提示「最多 N 连」） */
  maxGroupSize: number;
  /** 全部分组，按时间正序 */
  groups: GachaPullGroup[];
}

/** 单次小概率事件的加分明细，供 UI 展示 */
export interface GachaLuckBonus {
  /** 十连 N 红：`tier` 是红数（2..10），`weight` 是该档位单次的权重 */
  redTiers: { tier: number; count: number; weight: number }[];
  /** 少抽数出红：`gap` 是距上一个六星的抽数，`weight` 是该事件的权重 */
  earlySixStars: { gap: number; weight: number }[];
  /** bonus 总权重（未乘 `LUCK_BONUS_SCALE`） */
  totalWeight: number;
  /** 折算成的指数加分 */
  bonusPoints: number;
}

/**
 * 运气指数结果。
 *
 * 指数本身是「实际成绩 / 期望成绩 × 100」：**100 就是刚好达到期望**，
 * 120 是比期望多两成，70 是运气明显差。没有上限也没下限，但会被
 * 置信度压向 100（见 `calculateGachaLuckIndex` 的说明）。
 */
export interface GachaLuckIndex {
  /** 最终指数（tanh 压缩到 0..200，天然不会越界） */
  index: number;
  /** 评级：决定 UI 文案与配色 */
  grade: "legendary" | "great" | "good" | "normal" | "bad" | "tragic";
  /** 置信度 0..1：抽数越少越接近 0，指数越往 100 收 */
  confidence: number;
  /** 未压缩（未乘置信度）的原值 */
  raw: number;
  /** 综合 z 分数：实际表现偏离期望多少个标准差 */
  z: number;
  /** 实际六星数 / 同抽数下的期望六星数 */
  sixCount: number;
  expectedSix: number;
  /** 实际五星数 / 同抽数下的期望五星数 */
  fiveCount: number;
  expectedFive: number;
  /** 该分类的六星期望抽数（角色 35.5 / 武器 25） */
  sixExpectation: number;
  /** 该分类的五星期望抽数（角色 8.3 / 武器 10） */
  fiveExpectation: number;
  /** 小概率事件（十连多红、少抽数出红）的加分明细 */
  bonus: GachaLuckBonus;
}

/** 数值化时间戳；无法解析时返回 null，避免 NaN 参与比较把分组算错 */
function numericTime(record: GachaRecord): number | null {
  const value = Number(record.gachaTs);
  return Number.isFinite(value) ? value : null;
}

/** `seqId` 里的数字部分；《明日方舟》的 `{poolId}|{gachaTs}|{pos}` 没有数字前缀 */
function numericSeq(record: GachaRecord): number | null {
  const value = Number(record.seqId);
  return record.seqId.trim() !== "" && Number.isFinite(value) ? value : null;
}

/**
 * 时间正序比较。
 *
 * 同一次十连的时间戳完全相同，必须再用 `pos`（仅《明日方舟》）或 `seqId`
 * （终末地自增序号，越大越新）决定先后，否则组内顺序会随记录来源漂移。
 */
function comparePulls(a: GachaRecord, b: GachaRecord): number {
  const ta = numericTime(a);
  const tb = numericTime(b);
  if (ta !== null && tb !== null && ta !== tb) return ta - tb;
  if (ta === null && tb !== null) return 1;
  if (ta !== null && tb === null) return -1;

  const pa = typeof a.pos === "number" ? a.pos : null;
  const pb = typeof b.pos === "number" ? b.pos : null;
  if (pa !== null && pb !== null && pa !== pb) return pa - pb;

  const sa = numericSeq(a);
  const sb = numericSeq(b);
  if (sa !== null && sb !== null && sa !== sb) return sa - sb;
  return String(a.seqId).localeCompare(String(b.seqId));
}

/** 两抽是否属于同一次寻访：同卡池 + 间隔小于 `GACHA_PULL_GAP_MS` */
function belongsToSamePull(prev: GachaRecord, next: GachaRecord): boolean {
  // 换池说明这是新的一次寻访（哪怕时差极小）：跨池合并会把两个卡池的红数加在一起
  if (prev.poolId !== next.poolId) return false;
  const tp = numericTime(prev);
  const tn = numericTime(next);
  if (tp === null || tn === null) return false;
  return Math.abs(tn - tp) < GACHA_PULL_GAP_MS;
}

function makeGroup(records: GachaRecord[]): GachaPullGroup {
  let sixCount = 0;
  let fiveCount = 0;
  let fourCount = 0;
  for (const record of records) {
    if (record.rarity === 6) sixCount += 1;
    else if (record.rarity === 5) fiveCount += 1;
    else if (record.rarity === 4) fourCount += 1;
  }
  const first = records[0];
  const last = records[records.length - 1];
  return {
    records,
    poolId: first.poolId,
    poolName: first.poolName || first.poolId,
    startTs: numericTime(first) ?? 0,
    endTs: numericTime(last) ?? 0,
    sixCount,
    fiveCount,
    fourCount,
    isSingle: records.length === 1,
  };
}

/**
 * 把记录切成「一次寻访」：
 * - 时间戳落在同一秒（间隔 < 1.5 秒）的连续记录归为一次连抽；
 * - 与前后两抽都相差 1.5 秒以上的那一抽自成一组 —— 即单抽。
 *
 * 不要求一组正好十抽：赠送十连、跨页抓取、以及「只抽了 6 抽就收手」都会让
 * 一次连抽不是十抽，按需求这些都照算一次连抽。
 */
export function groupGachaPulls(records: GachaRecord[]): GachaPullGroup[] {
  const draws = records
    .filter((record) => record.kind === "draw")
    .sort(comparePulls);

  const groups: GachaPullGroup[] = [];
  let bucket: GachaRecord[] = [];

  const flush = () => {
    if (bucket.length === 0) return;
    groups.push(makeGroup(bucket));
    bucket = [];
  };

  for (const record of draws) {
    const prev = bucket[bucket.length - 1];
    if (prev && !belongsToSamePull(prev, record)) flush();
    bucket.push(record);
  }
  flush();

  return groups;
}

/**
 * 汇总趣味统计。
 *
 * 判定口径：
 * - **单抽出红**：自成一组（前后都隔 1.5 秒以上）且是 6★；
 * - **十连 N 红**：一次连抽（≥ 2 抽）里出现 N 个 6★，N 统计 2..10；
 * - **十连公招**：一次连抽里 **5★ 与 6★ 都没出** —— 出了红就是「N 红」，
 *   不该同时算成公招，所以这里把 6★ 也排除掉。
 */
export function calculateGachaPullFunStats(records: GachaRecord[]): GachaPullFunStats {
  const groups = groupGachaPulls(records);
  const stats: GachaPullFunStats = {
    totalDraws: 0,
    singleCount: 0,
    multiCount: 0,
    singleSix: 0,
    multiSix: new Array<number>(MAX_RED_TIER + 1).fill(0),
    publicRecruit: 0,
    maxMultiSix: 0,
    maxGroupSize: 0,
    groups,
  };

  for (const group of groups) {
    stats.totalDraws += group.records.length;
    stats.maxGroupSize = Math.max(stats.maxGroupSize, group.records.length);

    if (group.isSingle) {
      stats.singleCount += 1;
      if (group.sixCount > 0) stats.singleSix += 1;
      continue;
    }

    stats.multiCount += 1;
    const tier = Math.min(group.sixCount, MAX_RED_TIER);
    stats.multiSix[tier] += 1;
    stats.maxMultiSix = Math.max(stats.maxMultiSix, tier);
    if (group.sixCount === 0 && group.fiveCount === 0) stats.publicRecruit += 1;
  }

  return stats;
}

/* ------------------------------------------------------------------
 * 运气指数
 *
 * ## 为什么不看「总抽数 ÷ 六星数」
 *
 * 那个比值只看六星，把五星完全丢掉，而且对抽数极不敏感：210 抽出 11 个六星
 * 和 600 抽出 11 个六星在它眼里只差一个除法，前者其实远超期望、后者略低。
 * 更根本的问题是它给不出「这算不算运气好」的判据 —— 需要一把概率的尺子。
 *
 * ## 用二项检验的 z 分数
 *
 * 每抽是否为六星是独立的伯努利事件，p = 1/E6。n 抽里出 k 个六星，
 * 其均值 np、标准差 √(np(1-p))，于是
 *
 *   z6 = (k - np) / √(np(1-p))
 *
 * z6 = +2 意味着「好到只该有 2.3% 的人碰得上」，与抽数无关、可以直接比较。
 * 五星同理得 z5。两者按权重合成：
 *
 *   z = (w6·z6 + w5·z5) / √(w6² + w5²)
 *
 * 六星权重远高于五星（六星才是「运气」的主战场），但五星不能不计 ——
 * 一百抽没六星却爆了十来个五星，不该和一片三星同分。
 *
 * ## 极端值要压，但别压太死
 *
 * 二项 z 在抽数大时可以跑到 3~4，线性映射会让指数冲到 155+ 甚至更高，
 * 而「十连十红」这种一次性事件会让 z 爆到十几。用 tanh 软压缩：
 *
 *   raw = 100 + LUCK_SPAN × tanh(z / LUCK_SOFTNESS)
 *
 * tanh 在 0 附近近似线性（z 小时就是 z/K），在大 |z| 处平滑趋近 ±1，
 * 于是指数天然落在 0..200，永远不需要额外的 clamp。取 SPAN=100、
 * SOFTNESS=2.5：z=1 → 约 138，z=2 → 约 165，z=3 → 约 187。
 *
 * 这里特意**不用**「1 抽出红才算运气好」那种比值式判据 —— 单抽出一红确实
 * 罕见，但它只发生一次，不该和「210 抽出 11 个六星」这种持续表现同分。
 *
 * ## 小概率事件作为加分项
 *
 * 上面的 z 分数衡量的是「整体出货率」，而十连多红、少抽数出红是**一次性**的
 * 罕见事件 —— 210 抽出 11 个六星和「一次十连里出三个红」是两种不同的爽，
 * 前者改善整体，后者是某个瞬间的爆发。只看总量会把后者完全抹平。
 *
 * 所以另算一个 bonus 加在指数上，权重由**该事件的发生概率**决定：
 *
 *   bonus = LUCK_BONUS_SCALE × Σ w(event)
 *
 * 单个事件的权重（**全部都是凸函数，次数/红数越多，边际收益递减**）：
 *
 *   十连 N 红：  w = (N-1)^1.6           （N ≥ 2）
 *   少抽数出红：  w = (1 - 间距/E6)^1.8   （间距 < E6 才算，即比期望更早出）
 *
 * ⚠️ **必须是凸的（指数 > 1），不能用一次函数**。理由：出双红与出五红不是
 * 线性关系 —— 双红在大样本里几乎人人都有，五红是截图发群的级别。用 1.6 / 1.8
 * 次方让「多一个红」的边际价值随 N 上升，同时整体仍被更高次幂压住不会失控。
 * 也别把指数调得太大（如 3），否则一次十红就能把指数顶满，日常出货变得无意义。
 *
 * 少抽数出红用 `1 - 间距/E6` 而不是 `1/间距`：后者在间距极小时会爆炸
 * （1 抽出红 → 35.5），前者天然落在 (0,1]，一抽出红拿满分但仍是一份。
 *
 * ## 小样本必须收着说话
 *
 * 只抽了 10 抽的人不该被告知「你是欧皇」或「你非到极致」。用置信度
 *
 *   confidence = 1 - e^(-n / LUCK_CONFIDENCE_PULLS)
 *
 * 把指数往 100 拉：
 *
 *   index = 100 + (raw - 100) × confidence
 *
 * 10 抽时置信度约 0.63，偏差只保留六成；100 抽基本是原始值。
 * ------------------------------------------------------------------ */

/** 指数最大偏移：tanh 压缩后指数落在 100 ± LUCK_SPAN */
const LUCK_SPAN = 100;

/** tanh 的软化尺度：越大越线性，越小越快饱和 */
const LUCK_SOFTNESS = 2.5;

/** 六星与五星在综合分里的权重（只影响两者相对占比，绝对值由 tanh 归一） */
const LUCK_WEIGHT_SIX = 1;
const LUCK_WEIGHT_FIVE = 0.45;

/** 每个单位 bonus 权重折算多少指数（小概率事件的加分幅度） */
const LUCK_BONUS_SCALE = 2;

/**
 * bonus 的软上限：`LUCK_BONUS_CAP × tanh(归一权重 × SCALE / LUCK_BONUS_CAP)`。
 *
 * 不加这道闸的话「十连十红」单个事件就能带来 33 × 1.5 ≈ 50 分，
 * 而这种样本的 z 又会到 16（主分早已饱和），直接冲上 200+，指数变成噪声。
 * tanh 让 bonus 在权重大时逼近上限、在小权重时保持线性，和主分同样的处理。
 *
 * 上限取 40：够让「十连十红」这种传说级事件拿到接近满额的加成，
 * 又不至于让单次事件独自把指数顶到传奇档。
 */
const LUCK_BONUS_CAP = 40;

/**
 * bonus 的抽数归一化基准。
 *
 * 小概率事件是**按次数**累加的，抽得越多碰到的机会越多 —— 不做归一化的话
 * 1500 抽的中位指数会被推到 123（实测），「正常」的锚点就漂了。主分的 z
 * 本身已经与抽数无关，bonus 必须同样归一：
 *
 *   normalizedWeight = 权重和 / (n / 基准)^0.75
 *
 * 用 n^0.75 而不是 n：罕见事件本来就该随样本缓慢累积（抽得多确实更容易撞上
 * 十连三红），但增速要远低于线性。取基准 300 抽：300 抽时不缩放、
 * 1200 抽时权重除约 1.86、2400 抽除约 3.1。实测 n^0.75 能把 1500 抽的
 * 中位指数从 110 压回 103 附近，√n 则压不住。
 */
const LUCK_BONUS_PULL_BASELINE = 300;

/** 十连 N 红权重的指数：**必须 > 1**，保证越多红边际价值越高 */
const LUCK_RED_TIER_EXPONENT = 1.6;

/** 少抽数出红权重的指数：同样必须 > 1 */
const LUCK_EARLY_EXPONENT = 1.8;

/** 达到 ~63% 置信度所需的抽数（见上面的 confidence 公式） */
const LUCK_CONFIDENCE_PULLS = 10;

/**
 * 十连 N 红的权重：`(N-1)^1.6`。
 *
 * 用 N-1 而不是 N：双红是「多出 1 个」，十红是「多出 9 个」，以基数为 1 起步
 * 才能让双红拿到一个不为零但不夸张的权重（1.0），十红拿到 9^1.6 ≈ 33。
 */
function redTierWeight(tier: number): number {
  if (tier < 2) return 0;
  return Math.pow(tier - 1, LUCK_RED_TIER_EXPONENT);
}

/**
 * 少抽数出红的权重：`(1 - gap/E6)^1.8`，gap ≥ E6 时不计。
 *
 * 含义是「比期望提前了多少比例」：刚好在期望抽数出红得 0 分，一抽出红得满分 1。
 * 凸性让「提前 90%」比「提前 45%」多于一倍 —— 越接近 1 抽越珍贵。
 */
function earlySixWeight(gap: number, sixExpectation: number): number {
  if (!Number.isFinite(gap) || gap <= 0) return 0;
  const ratio = gap / sixExpectation;
  if (ratio >= 1) return 0;
  return Math.pow(1 - ratio, LUCK_EARLY_EXPONENT);
}

/**
 * 汇总小概率事件加分。
 *
 * 十连多红来自 `calculateGachaPullFunStats` 的分组（同秒 = 一次连抽）；
 * 少抽数出红来自 `calculateGachaSixStarIntervals` 的逐池间隔（每个六星事件
 * 都带 `count` = 距上一个六星多少抽）。
 */
export function calculateGachaLuckBonus(
  records: GachaRecord[],
  options: { sixExpectation: number },
): GachaLuckBonus {
  const { sixExpectation } = options;
  const draws = records.filter((record) => record.kind === "draw");

  // ── 十连 N 红：按次数统计，每一种 N 单独计权重 ──
  const fun = calculateGachaPullFunStats(draws);
  const redTiers: GachaLuckBonus["redTiers"] = [];
  for (let tier = 2; tier <= MAX_RED_TIER; tier += 1) {
    const count = fun.multiSix[tier] ?? 0;
    if (count <= 0) continue;
    redTiers.push({ tier, count, weight: redTierWeight(tier) });
  }

  // ── 少抽数出红：逐池间隔，只留比期望早的那些 ──
  const intervals = calculateGachaSixStarIntervals(draws);
  const earlySixStars: GachaLuckBonus["earlySixStars"] = intervals
    .filter((interval) => interval.count < sixExpectation)
    .map((interval) => ({
      gap: interval.count,
      weight: earlySixWeight(interval.count, sixExpectation),
    }));

  // 十连红按「该档位出现次数 × 单次权重」累加，早出红每份单独累加
  let totalWeight = 0;
  for (const item of redTiers) totalWeight += item.count * item.weight;
  for (const item of earlySixStars) totalWeight += item.weight;

  // 按 n^0.75 归一：撞上罕见事件的机会随抽数增长，但指数不该跟着涨
  const pullCount = Math.max(draws.length, 1);
  const normalizedWeight =
    totalWeight / Math.pow(pullCount / LUCK_BONUS_PULL_BASELINE, 0.75);

  /**
   * 极小样本的额外衰减。
   *
   * 只抽了 1 抽就出红，「一抽出红」权重接近满额、归一化又几乎不衰减
   * （n=1 时 (1/300)^0.75 ≈ 0.0078，反而把权重放大 128 倍），结果 raw 冲到
   * 236。虽然置信度会把它压回 113，但那已经是「正常偏高」—— 一次具体结果
   * 不该有这种确定性。用 min(n, 10)/10 线性再加一道闸：1 抽只保留一成，
   * 10 抽起完整生效。
   */
  const sampleScale = Math.min(pullCount, 10) / 10;
  const effectiveWeight = normalizedWeight * sampleScale;

  return {
    redTiers,
    earlySixStars,
    totalWeight,
    // 先乘 scale 再走 tanh：小权重近似线性，大权重饱和到 LUCK_BONUS_CAP
    bonusPoints:
      LUCK_BONUS_CAP * Math.tanh((effectiveWeight * LUCK_BONUS_SCALE) / LUCK_BONUS_CAP),
  };
}

/**
 * 计算运气指数。
 *
 * `sixExpectation` / `fiveExpectation` 由调用方按分类给出（角色 / 武器），
 * 这样武器池的 25 抽期望与角色池的 35.5 抽期望不会互相污染。
 */
export function calculateGachaLuckIndex(
  records: GachaRecord[],
  options: { sixExpectation: number; fiveExpectation: number },
): GachaLuckIndex {
  const { sixExpectation, fiveExpectation } = options;
  const empty: GachaLuckIndex = {
    index: 100,
    grade: "normal",
    confidence: 0,
    raw: 100,
    z: 0,
    sixCount: 0,
    expectedSix: 0,
    fiveCount: 0,
    expectedFive: 0,
    sixExpectation,
    fiveExpectation,
    bonus: { redTiers: [], earlySixStars: [], totalWeight: 0, bonusPoints: 0 },
  };

  const draws = records.filter((record) => record.kind === "draw");
  const n = draws.length;
  if (n === 0) return empty;

  let sixCount = 0;
  let fiveCount = 0;
  for (const record of draws) {
    if (record.rarity === 6) sixCount += 1;
    else if (record.rarity === 5) fiveCount += 1;
  }

  // ── 六星：伯努利 p = 1/E6 ──
  const pSix = Math.min(1 / sixExpectation, 1);
  const expectedSix = n * pSix;
  const sdSix = Math.sqrt(Math.max(n * pSix * (1 - pSix), 1e-9));
  const zSix = (sixCount - expectedSix) / sdSix;

  // ── 五星：p = 1/E5，与六星互斥（同一抽不可能是两种）──
  const pFive = Math.min(1 / fiveExpectation, 1 - pSix);
  const expectedFive = n * pFive;
  const sdFive = Math.sqrt(Math.max(n * pFive * (1 - pFive), 1e-9));
  const zFive = (fiveCount - expectedFive) / sdFive;

  // ── 合成：两条独立 z 的加权平均（分母把权重归一，避免权重和改变量纲）──
  const z =
    (LUCK_WEIGHT_SIX * zSix + LUCK_WEIGHT_FIVE * zFive) /
    Math.sqrt(LUCK_WEIGHT_SIX * LUCK_WEIGHT_SIX + LUCK_WEIGHT_FIVE * LUCK_WEIGHT_FIVE);

  // ── 小概率事件加分：一次爆发与整体出货率分开计，再叠加 ──
  const bonus = calculateGachaLuckBonus(draws, { sixExpectation });

  /**
   * 主分与小概率加分分别封顶再相加。
   *
   * 主分的 tanh 已经限住 ±100，但极端样本的 z 会到 20+（如连续出红），
   * 那时 tanh 早已饱和、和 z=4 没有区别 —— 这是刻意的：极端样本之间不必再
   * 分高下，它们的差别交给 bonus 去体现。bonus 自己也有 tanh 上限，
   * 所以两项相加天然落在 0..245，不需要再 clamp。
   */
  const raw = 100 + LUCK_SPAN * Math.tanh(z / LUCK_SOFTNESS) + bonus.bonusPoints;
  const confidence = 1 - Math.exp(-n / LUCK_CONFIDENCE_PULLS);
  const index = 100 + (raw - 100) * confidence;

  return {
    index,
    grade: luckGradeOf(index),
    confidence,
    raw,
    z,
    sixCount,
    expectedSix,
    fiveCount,
    expectedFive,
    sixExpectation,
    fiveExpectation,
    bonus,
  };
}

/**
 * 指数 → 评级。
 *
 * 分界按**真实分布的分位数**标定（30000 次混合抽数模拟，抽数取
 * 50..1200，公式含小概率加分）：
 *
 *   分位    p10   p25   p50   p75   p90   p95   p99
 *   idx      57    76   102   132   156   169   189
 *
 * 于是「正常」覆盖中间 50% 的人，往上依次是前 25% / 10% / 1%。
 * 别凭感觉改这些数字 —— 改之前先重跑一次分位数（含 bonus 的版本），
 * 否则「欧皇」会变成三五个人里就有一个的大路货。
 */
export function luckGradeOf(index: number): GachaLuckIndex["grade"] {
  if (index >= 189) return "legendary"; // 前 1%
  if (index >= 156) return "great"; // 前 10%
  if (index >= 132) return "good"; // 前 25%
  if (index >= 76) return "normal"; // 中间 50%
  if (index >= 57) return "bad"; // 后 25%
  return "tragic"; // 后 10%
}

