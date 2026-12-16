import { logDebug } from "@/utils/logger";

/**
 * 从图片边缘提取「主题色」，用来给查看器的留边区域（letterbox）铺一块
 * 与画面呼应的 mica 背景。
 *
 * # 需求与取舍
 *
 * 原来的留边是**纯黑**（`bg-black/85` + 每页 `bg-black`）。用户的要求很具体：
 *
 * 1. 不要黑色 —— 换成本图的主色调；
 * 2. 做 mica 那种「底 + 微微染色」的观感，**不能**直接拿平均色铺满
 *    （大面积高饱和色块会盖过画面本身）；
 * 3. 底色必须是**近白或近黑**，主题色只作为微弱的叠加；
 * 4. 主题色要**主要看与背景接壤的部分**（图片边缘），而不是整图平均。
 *
 * 第 4 点是有道理的：`object-contain` 下留边紧贴画面边缘，眼睛看到的是
 * 「边缘 → 留边」的过渡。整图平均色在深色海报 + 中心亮主体时会给出一个
 * 画面四角根本没有的颜色，接缝处理论上就会跳。
 *
 * # 为什么不直接用 canvas 全图平均
 *
 * 见上：全图平均 = 主体色，不是接壤色。这里缩放后**只采四条边带**，并且
 * 按「哪条边真的贴着背景」加权 —— 竖图的上下边贴背景、左右边在屏幕外，
 * 反之亦然。权重由调用方给的 `contain` 盒子与图片比例算出来
 * （{@link edgeWeights}）。
 *
 * # 采样为什么是安全的
 *
 * 图片走 `useCachedImage` → `cacheManager.load` → **blob URL**（CDN 要
 * Referer，只能由后端下载后本地读取）。blob URL 与页面同源，canvas
 * `getImageData` **不会被 CORS 污染**，不需要 `crossOrigin` 也不会抛
 * `SecurityError`。
 */

/** 采样画布的边长：64px 足够稳定地求出边带平均色，再大只是浪费解码时间。 */
const SAMPLE_SIZE = 64;

/**
 * 边带厚度（占缩放后边长的比例）。
 *
 * 12% ≈ 64px 画布上的 7~8px。太薄会被 1px 描边/水印带偏，太厚就退化成
 * 「全图平均」，丢掉「接壤」这个约束。
 */
const EDGE_BAND = 0.12;

/** 单张图的主题色结果。 */
export interface ImageTheme {
  /** 边带主色（十六进制 `#rrggbb`），用于微弱的径向叠加 */
  accent: string;
  /** 边带主色的彩度（0~1），过低说明是灰阶图，染色没意义 */
  chroma: number;
}

/**
 * 一种「主题色 → 背景」的成品配色。
 *
 * 只在读取时算一次（结果按 URL 缓存），渲染层拿到的就是两个可以直接写进
 * `style` 的颜色字符串。
 */
export interface StageBackdrop {
  /** 底色（近黑 / 近白，实测亮度略偏主题色相） */
  base: string;
  /** 叠加在底色上的主题色（带透明度，用于径向渐变） */
  glow: string;
  /** 主题色是否够鲜艳到值得铺（灰阶图返回 false，此时只用底色） */
  tinted: boolean;
  /**
   * 舞台上的浮层控件配色（`--stage-chrome*`）。
   *
   * 深色主题的舞台是近黑底 → 控件用白色系；浅色主题是近白底 → 控件必须
   * 翻成深色，否则页码/箭头/圆点在近白底上直接看不见。
   */
  chrome: Record<string, string>;
}

const themeCache = new Map<string, ImageTheme | null>();
const inflight = new Map<string, Promise<ImageTheme | null>>();

/**
 * 缓存键：URL + **舞台比例的粗桶**。
 *
 * 边带权重取决于「图片比例 vs 舞台比例」（哪个方向才有留边），同一个 URL
 * 在不同舞台里算出的侧重不同 —— 例如详情页的舞台与查看器里的大图舞台。
 * 只按 URL 缓存会让先算的那次结果覆盖后一次，视觉上是「换了个入口颜色
 * 就变了一点」，很难排查。分桶到 2% 精度足够：同一块舞台的比例不会跳。
 */
function cacheKey(url: string, box?: { width: number; height: number } | null): string {
  if (!box || !(box.width > 0) || !(box.height > 0)) return `${url}|eq`;
  return `${url}|${Math.round((box.width / box.height) * 50)}`;
}

/* ---------- 颜色工具 ---------- */

/** `[r, g, b]` → `#rrggbb`。 */
function toHex(rgb: [number, number, number]): string {
  return `#${rgb
    .map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0"))
    .join("")}`;
}

/** sRGB 分量 → 线性光（WCAG 相对亮度用）。 */
function toLinear(channel: number): number {
  const c = channel / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

/**
 * sRGB → oklch 的彩度。
 *
 * 只求彩度（判断「这张图够不够鲜艳、染色有没有意义」），不还原色相，因此
 * 省掉 oklch → sRGB 的反向变换。
 */
function chromaOf(rgb: [number, number, number]): number {
  const [r, g, b] = rgb.map(toLinear) as [number, number, number];
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return Math.hypot(A, B);
}

/* ---------- 采样 ---------- */

/**
 * 按 `object-contain` 的规则算出图片在舞台上**真正画出来**的那块比例。
 *
 * 返回四条边各占舞台宽/高的比例（0~0.5 的内缩量），用来说明
 * 「哪条边真的贴着背景」：内缩越多，那条边与留边接壤的长度越短。
 *
 * - 横图（图比舞台宽）：上下留边 → `top`/`bottom` 内缩 > 0，边带权重取满；
 * - 竖图：左右留边 → `left`/`right` 内缩 > 0。
 *
 * 采样时权重取「该边与留边的接壤长度」（内缩量 × 边长），所以贴边的边
 * 权重最大 —— 那正是用户眼睛比较的地方。
 */
export function edgeWeights(naturalW: number, naturalH: number, boxW: number, boxH: number) {
  if (!(naturalW > 0) || !(naturalH > 0) || !(boxW > 0) || !(boxH > 0)) {
    return { top: 1, bottom: 1, left: 1, right: 1 };
  }
  const scale = Math.min(boxW / naturalW, boxH / naturalH);
  const paintedW = naturalW * scale;
  const paintedH = naturalH * scale;
  const gapX = Math.max(0, (boxW - paintedW) / 2);
  const gapY = Math.max(0, (boxH - paintedH) / 2);

  /*
   * 一条边对留边的影响 ∝ 该方向的内缩量 × 该边的长度。
   *
   * 再加一个**基础权重**（1）：即使图片完全没有内缩（比例与舞台一致），
   * 四条边也都是画面外沿，仍是「接壤」意义上的候选。乘 0.5 是为了让
   * 「真有留边」的方向明显压过「贴在屏幕外」的方向，而不是谁占比大就
   * 完全吃掉另一边。
   */
  const horizontal = (gapX * paintedH) / Math.max(1, boxW * boxH) + 0.5;
  const vertical = (gapY * paintedW) / Math.max(1, boxW * boxH) + 0.5;
  return {
    top: vertical,
    bottom: vertical,
    left: horizontal,
    right: horizontal,
  };
}

/** 一次采样的原始结果：加权后的平均色与各边带是否都过暗。 */
interface SampleResult {
  average: [number, number, number];
  /** 有效像素占比（全透明图会为 0） */
  coverage: number;
}

/**
 * 真正读像素：把图缩到 64×64 再取四条边带。
 *
 * 缩放用 `drawImage` 一次完成（浏览器就是最好的降采样器），不要自己遍历
 * 原图 —— 4000×6000 的原图遍历一遍要几百毫秒。
 */
function sampleEdges(
  image: HTMLImageElement,
  weights: { top: number; bottom: number; left: number; right: number },
): SampleResult | null {
  const canvas = document.createElement("canvas");
  canvas.width = SAMPLE_SIZE;
  canvas.height = SAMPLE_SIZE;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;

  ctx.drawImage(image, 0, 0, SAMPLE_SIZE, SAMPLE_SIZE);
  const { data } = ctx.getImageData(0, 0, SAMPLE_SIZE, SAMPLE_SIZE);

  const band = Math.max(2, Math.round(SAMPLE_SIZE * EDGE_BAND));

  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  let weightTotal = 0;
  let valid = 0;

  for (let y = 0; y < SAMPLE_SIZE; y += 1) {
    for (let x = 0; x < SAMPLE_SIZE; x += 1) {
      const index = (y * SAMPLE_SIZE + x) * 4;
      const alpha = data[index + 3];
      if (alpha < 8) continue;

      /*
       * 落在哪条边带上？四角同时属于两条带，取较大的权重（而不是相加）：
       * 相加会让四角过度代表整条边。
       */
      let weight = 0;
      if (y < band) weight = Math.max(weight, weights.top);
      if (y >= SAMPLE_SIZE - band) weight = Math.max(weight, weights.bottom);
      if (x < band) weight = Math.max(weight, weights.left);
      if (x >= SAMPLE_SIZE - band) weight = Math.max(weight, weights.right);
      if (weight <= 0) continue;

      // 半透明像素贡献打折，避免 PNG 图的透明区被当成黑色算进去
      const w = weight * (alpha / 255);
      sumR += data[index] * w;
      sumG += data[index + 1] * w;
      sumB += data[index + 2] * w;
      weightTotal += w;
      valid += 1;
    }
  }

  if (weightTotal <= 0 || valid === 0) return null;
  return {
    average: [sumR / weightTotal, sumG / weightTotal, sumB / weightTotal],
    coverage: valid / (SAMPLE_SIZE * SAMPLE_SIZE),
  };
}

/**
 * 求一张图的主题色（带缓存）。
 *
 * @param url 图片地址。**必须是可显示的地址**（`blob:` / `data:` / 同源）。
 *   直接传 CDN 的 https 地址会因为没有 Referer 而加载失败 —— 调用方应使用
 *   `useCachedImage` 解析后的 blob URL。
 * @param box 舞台的显示尺寸（`getBoundingClientRect`），用于算边带权重。
 *   不传则四条边等权（只按「画面外沿」取色）。
 */
export async function extractImageTheme(
  url: string,
  box?: { width: number; height: number } | null,
): Promise<ImageTheme | null> {
  if (!url) return null;

  const key = cacheKey(url, box);
  const cached = themeCache.get(key);
  if (cached !== undefined) return cached;

  const pending = inflight.get(key);
  if (pending) return pending;

  const task = (async (): Promise<ImageTheme | null> => {
    const image = new Image();
    image.decoding = "async";
    // blob:/data: 同源，不需要也不会受 crossOrigin 影响
    image.src = url;

    try {
      await image.decode();
    } catch (error) {
      // WebView 不支持该格式 / 缓存已被驱逐（blob 失效）
      logDebug("image theme decode failed", { url }, "ImageTheme");
      themeCache.set(key, null);
      return null;
    }

    const weights = edgeWeights(
      image.naturalWidth,
      image.naturalHeight,
      box?.width ?? image.naturalWidth,
      box?.height ?? image.naturalHeight,
    );
    const sample = sampleEdges(image, weights);
    if (!sample) {
      themeCache.set(key, null);
      return null;
    }

    const theme: ImageTheme = {
      accent: toHex(sample.average),
      chroma: chromaOf(sample.average),
    };
    themeCache.set(key, theme);
    return theme;
  })().finally(() => {
    inflight.delete(key);
  });

  inflight.set(key, task);
  return task;
}

/* ---------- 配色 ---------- */

/**
 * 主题色 → 成品背景（近黑 / 近白底 + 微弱染色）。
 *
 * # 为什么底色不直接用主题色
 *
 * 用户明确要求「主色调必须是偏白或者偏黑，然后在其中微微加入图片主题色」。
 * 直接把 `accent` 当底色有两个问题：大面积高饱和色块会把画面（尤其
 * 低饱和的截图/文档图）衬得像贴纸；而且留边要长期铺在屏幕上，鲜艳底
 * 会干扰对画面本身的判断。
 *
 * 所以底色取**极暗（深色主题）或极亮（浅色主题）的中性色，用主题色的
 * 色相微调，再叠一层低透明度的主题色径向渐变**——就是 mica 的做法。
 *
 * @param theme 采样结果；`null` 时退回纯中性底（与原黑色留边同观感但更柔和）
 * @param dark 是否深色主题
 * @param forceDark 强制用近黑底 + 白色系浮层控件
 */
export function stageBackdrop(
  theme: ImageTheme | null,
  dark: boolean,
  forceDark = false,
): StageBackdrop {
  /*
   * 视频舞台固定走「近黑」这一支。
   *
   * 两个原因：播放器自己的画面外框是黑的（`HlsVideo` 内部铺 `bg-black`），
   * 留边要是近白就会在播放器边界上留一圈很扎眼的亮边；而且视频浮层
   * （顶部返回条、底部圆点、清晰度角标）历来是白色系，浅色底上白字读不出。
   *
   * 图片舞台才跟随主题：浅色主题给近白（像相框里的留白），深色主题给近黑。
   */
  const useDark = dark || forceDark;
  /*
   * 灰阶图（chroma < 0.02）不染色：一块灰底再叠一点灰，只会让留边比纯黑
   * 更脏。此时 tinted=false，调用方只铺 base。
   */
  const tinted = Boolean(theme && theme.chroma >= 0.02);
  const accent = theme?.accent ?? (dark ? "#1a1a1f" : "#f4f4f5");

  /*
   * 底色 = 主题色与目标极值混合。
   *
   * 深色：主题色混 90% 的近黑 → 只留下一点点色相偏移（比纯黑柔，不会在
   * 画面边缘拉出一条死线）；浅色：混 90% 的近白 → 一点点暖/冷。
   * 用 `color-mix` 交给浏览器，避免自己写一套 sRGB 混合（不同色彩空间
   * 混出来的结果会与 CSS 里的 `color-mix(in oklch, …)` 不一致）。
   */
  const base = useDark
    ? `color-mix(in oklch, ${accent} 12%, #0a0a0d)`
    : `color-mix(in oklch, ${accent} 12%, #fbfbfc)`;

  /*
   * 渐变里的主题色：深色主题下压暗一点（高饱和色在暗底上会发光），
   * 浅色主题下提亮一点（原色压在近白底上几乎看不见）。
   *
   * 透明度是「微微加入」的尺度：22% 在 64px 的 `object-contain` 留边
   * （通常 40~120px 宽）上刚好能看出色调，再高就开始抢画面。
   */
  const glowBase = useDark
    ? `color-mix(in oklch, ${accent} 72%, #000000)`
    : `color-mix(in oklch, ${accent} 65%, #ffffff)`;

  /*
   * 浮层控件的配色。
   *
   * 深色舞台（近黑底）：沿用原来的白色系 —— 页码徽标 `bg-black/55` + 白字，
   * 箭头 `bg-black/45` + `text-white/90`，底部渐变压黑。
   * 浅色舞台（近白底）：全部翻成黑色系。徽标/箭头的底改成半透明白（压住
   * 底下的画面细节），文字与圆点用近黑；底部渐变也换成白纱，否则一条黑
   * 渐变压在近白底上会像一道裂缝。
   *
   * 值里带 `--stage-` 前缀的两个亮度档（`-fg` / `-fg-soft`）供圆点、档位
   * 角标这类只需要文字的控件用。
   */
  const chrome = useDark
    ? {
        "--stage-chip-bg": "rgb(0 0 0 / 0.55)",
        "--stage-arrow-bg": "rgb(0 0 0 / 0.45)",
        "--stage-arrow-bg-hover": "rgb(0 0 0 / 0.65)",
        "--stage-fg": "rgb(255 255 255)",
        "--stage-fg-soft": "rgb(255 255 255 / 0.9)",
        "--stage-fg-muted": "rgb(255 255 255 / 0.75)",
        "--stage-dot-off": "rgb(255 255 255 / 0.4)",
        "--stage-scrim-from": "rgb(0 0 0 / 0.75)",
        "--stage-scrim-via": "rgb(0 0 0 / 0.35)",
      }
    : {
        "--stage-chip-bg": "rgb(255 255 255 / 0.72)",
        "--stage-arrow-bg": "rgb(255 255 255 / 0.66)",
        "--stage-arrow-bg-hover": "rgb(255 255 255 / 0.88)",
        "--stage-fg": "rgb(15 15 18)",
        "--stage-fg-soft": "rgb(15 15 18 / 0.86)",
        "--stage-fg-muted": "rgb(15 15 18 / 0.68)",
        "--stage-dot-off": "rgb(15 15 18 / 0.32)",
        "--stage-scrim-from": "rgb(255 255 255 / 0.82)",
        "--stage-scrim-via": "rgb(255 255 255 / 0.42)",
      };

  return {
    base,
    glow: tinted ? `color-mix(in srgb, ${glowBase} 22%, transparent)` : "transparent",
    tinted,
    chrome,
  };
}

/**
 * 把成品配色写成一组 CSS 自定义属性，供 `style` 直接铺开。
 *
 * 用自定义属性而不是往组件里塞具体颜色，是为了让「渐变怎么画」留在 CSS
 * （`.lg-stage-mica`）里：换观感只改一处，JS 只负责给颜色。
 *
 * 同一组里还带上**控件配色**（`--stage-chrome*`）：舞台底色随主题在近黑/
 * 近白之间切换，叠在上面的页码徽标、箭头、圆点必须跟着反向，否则浅色
 * 主题下白圆点压在近白底上等于消失。控件配色与底色同源，才不会出现
 * 「底色换了、控件还按旧假设画」的错位。
 */
export function stageBackdropVars(backdrop: StageBackdrop): Record<string, string> {
  return { ...backdrop.chrome, "--stage-base": backdrop.base, "--stage-glow": backdrop.glow };
}

/** 清空缓存（开发者面板 / 内存压力时用）。 */
export function clearImageThemeCache() {
  themeCache.clear();
  inflight.clear();
}
