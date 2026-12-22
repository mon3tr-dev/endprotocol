/**
 * 启动过场动画的品牌标记几何与时间轴。
 *
 * 画面布局（`index.html` 的样式）：
 *   - Logo 垂直居中、水平偏左，尺寸 `clamp(168px, 17vw, 232px)`；
 *   - 右侧是 56px 的大字名称，其**右下角**是小字 `Powered By mon3tr-dev`；
 *   - **右下角**是进度环 + 百分比 + 加载进度文字。
 *
 * 设计要点（与「线条作为遮罩 / 幕布」的手法一致）：
 *
 * - **填充层从第 0 帧就存在**。SVG 里的两个 `<path>` 就是 Logo 的真实轮廓，
 *   颜色直接取自 `src-tauri/icons/icon.png`（蓝 `#346CE4` / 绿 `#20B080`），
 *   它们被 `<mask>` 遮住，而不是「画完线之后贴上来」。
 *
 * - **遮罩与线条共用同一条路径**。遮罩是「Logo 的中心线 + 加粗描边 +
 *   `stroke-dashoffset` 扫掠」；描边宽度大于 Logo 带宽，扫掠前沿始终
 *   **落在填充层内部**，颜色是被连续「揭开」的，不是被贴上的。
 *
 *   ⚠️ 遮罩的 `stroke-dasharray` 必须是 `1000 2000`（亮 1000 + 暗 2000），
 *   不能是 `1000 1000`：路径长 1000，图案每 2000 单位重复一次，
 *   `dashoffset=1000` 时下一个 dash 正好落在路径终点上，圆头帽会在
 *   那一端画出一个楔形色块（外侧两端的闪烁碎片）。间隔拉到 2000 后
 *   下一个 dash 永远够不到终点，泄漏归零，其它帧行为不变。
 *
 * - **细线就是幕布边缘**。同一路径再画一段骑在揭开前沿上的短弧，
 *   它横跨「已揭开 / 未揭开」的交界，因此它就是幕布边缘；它跑在中心线上，
 *   所以位于填充层**内部**，收尾时是「变细 + 降不透明度 + 融入填充」，
 *   而不是硬切消失。
 *
 * - **羽化**。遮罩上的 `<feGaussianBlur>` 让揭开边界是柔和过渡，
 *   不会出现 alpha 硬边与背景撕裂。
 *
 * - **局部收拢**。两块 Logo 沿各自分离轴轻微反向平移（3/128 ≈ 2.3%），
 *   用 `transform` 的位移而非整体缩放，形变由路径自身承担。
 *
 * 路径数据由 `scripts/gen_splash_geometry.py` 从真实图标光栅化并用 IoU
 * 校验后生成（填充轮廓 IoU ≈ {UNION_IOU}，两半合并 ≈ {UNION_IOU}），
 * 见 `docs/reference/frontend/entry_and_app.md`。
 */

/** 品牌蓝（图标主色，采样自 app-icon） */
export const SPLASH_BLUE = "{BLUE}";
/** 品牌绿（图标辅色，采样自 app-icon） */
export const SPLASH_GREEN = "{GREEN}";
/** 蓝色块的高光色（填充渐变上端） */
export const SPLASH_BLUE_HI = "{BLUE_HI}";
/** 绿色块的高光色（填充渐变上端） */
export const SPLASH_GREEN_HI = "{GREEN_HI}";
/** 蓝色块的暗部色（填充渐变下端） */
export const SPLASH_BLUE_LO = "{BLUE_LO}";
/** 绿色块的暗部色（填充渐变下端） */
export const SPLASH_GREEN_LO = "{GREEN_LO}";
/** 蓝色细线的边缘色（同色系提亮，与填充同明度体系） */
export const SPLASH_BLUE_EDGE = "{BLUE_EDGE}";
/** 绿色细线的边缘色（同色系提亮，与填充同明度体系） */
export const SPLASH_GREEN_EDGE = "{GREEN_EDGE}";

/**
 * Logo 填充轮廓（128×128 viewBox）—— 遮罩揭示的就是这两条路径。
 *
 * 蓝色块与绿色块是彼此的 180° 旋转关系；此处分别给出，便于单独控制
 * 各自的扫掠方向与时间轴。
 */
export const SPLASH_SHAPE_BLUE =
  "{SHAPE_BLUE}";

export const SPLASH_SHAPE_GREEN =
  "{SHAPE_GREEN}";

/**
 * Logo 中心线（spine）—— 遮罩描边与细线共用的路径。
 *
 * 两段路径的起点都落在两块 Logo 在中心「互锁」的那一端，
 * 因此揭开动作是从 Logo 中心向外辐射的。
 */
export const SPLASH_SPINE_BLUE =
  "{SPINE_BLUE}";

export const SPLASH_SPINE_GREEN =
  "{SPINE_GREEN}";

/** 中心线长度（128 单位） */
export const SPLASH_SPINE_LENGTH_BLUE = {SPINE_BLUE_LEN};
export const SPLASH_SPINE_LENGTH_GREEN = {SPINE_GREEN_LEN};

/** Logo 带宽（128 单位） */
export const SPLASH_BAND_WIDTH = {BAND_WIDTH};

/**
 * 遮罩描边宽度（128 单位）。
 *
 * 比 Logo 带宽每侧宽 {MASK_MARGIN} 个单位：扫掠前沿因此始终落在填充层
 * **内部**，颜色是被连续揭开的；差值同时充当羽化半径的缓冲，避免
 * alpha 硬边。描边用圆头帽，圆帽本身就覆盖了楔形断口，所以中心线
 * 不需要任何外延，扫掠正好从 Logo 中心起步。
 */
export const SPLASH_MASK_WIDTH = {MASK_WIDTH};

/** 遮罩羽化半径（128 单位），把揭开边界变成柔和过渡 */
export const SPLASH_MASK_BLUR = {BLUR};

/** 局部收拢的位移量（128 单位），沿两块 Logo 的分离轴反向平移 */
export const SPLASH_SEPARATION = {SEP};

/** 两块 Logo 的分离轴（单位向量） */
export const SPLASH_AXIS_X = {AXIS_X};
export const SPLASH_AXIS_Y = {AXIS_Y};

/**
 * 启动动画总时长（毫秒）。
 *
 * 建议区间 3–6 秒：**Logo 核心入场固定为 {@link SPLASH_INTRO_MS}**（3000ms），
 * 名称在 {@link SPLASH_NAME_START_MS}（2000ms）开始入场、
 * {@link SPLASH_NAME_MS}（1400ms）后播完；总时长只决定末帧停留多久
 * （Logo 站住 → crossfade 到主界面）。
 *
 * 之所以把两者分开：总时长来自异步读取的配置（内联动画脚本先于 React
 * 执行），若让它影响揭开过程，姗姗来迟的值就会造成跳变或变速。
 */
export const SPLASH_DURATION_MS = 3600;

/** Logo 核心入场（线条扫掠 + 填充揭示 + 局部收拢）时长，固定值 */
export const SPLASH_INTRO_MS = 3000;

/** 名称入场的开始时刻（早于 Logo 播完，两者重叠 1 秒） */
export const SPLASH_NAME_START_MS = 2000;

/** 名称入场时长 */
export const SPLASH_NAME_MS = 1400;

/** 细线（幕布边缘）从零长到完整长度所需的时间 */
export const SPLASH_LINE_GROW_MS = 420;

/** 右下角进度区入场时长 */
export const SPLASH_HUD_MS = 320;

/** Logo 稳定停留时长（末帧 → 主界面 crossfade 之前） */
export const SPLASH_HOLD_MS = 200;

/** 末帧过渡到主界面的 crossfade 时长 */
export const SPLASH_FADE_MS = 750;

/** 缓动：easeOutCubic */
export function easeOutCubic(t: number): number {
  const x = Math.min(1, Math.max(0, t));
  return 1 - Math.pow(1 - x, 3);
}

/** 缓动：easeInOutCubic */
export function easeInOutCubic(t: number): number {
  const x = Math.min(1, Math.max(0, t));
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
}
