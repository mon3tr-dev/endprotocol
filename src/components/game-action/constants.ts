export const STORAGE_BASE_CHANNEL = "launcher_channel";
export const STORAGE_KEY_SKIP_STOP_CONFIRM = "launcher_skip_stop_confirm";

/** 游戏操作面板统一按钮风格（与预下载按钮、左下 banner 一致）
 *
 * 底色改走 `.lg-media-chip`（globals.css 里定义）：它和标题栏、侧栏、
 * 卡片共用同一套 tint × 密度 × 主题色染色，只是额外按 --lg-scrim-alpha
 * 压暗以适配视频/壁纸背景。此前这里写死 bg-black/40，是全应用里唯一
 * 一处无论 theme 深浅都保持纯黑四成的玻璃，也是"深浅不一"最明显的一处。
 *
 * **边缘只留柔光带，不写 `border` + `lg-hairline`**：那条 1px 实线在浅色
 * 主题下是接近白色的 `--separator`，叠在深色媒体玻璃上就是一圈硬边高光；
 * 而且 1px 实线 + border-radius + backdrop-filter 合成时圆角不做抗锯齿，
 * 边缘会呈台阶状（截图里右上角那组窗口按钮最明显）。柔光带由
 * `--lg-edge-layers` 在 `::before` 上画出，与左下 banner/公告框完全同源。
 * 唯一代价是拿不到 `border` 占位，所以几何尺寸不受影响（玻璃层是 inset:0，
 * 描边在盒外绘制本来也不占布局）。
 *
 * hover/按压提亮走 `.lg-glass-interactive`（提亮加在 ::before 玻璃层上）。
 * 不要改回在宿主上加 filter/brightness：宿主带 filter 会成为 backdrop root，
 * ::before 的 backdrop-filter 就采不到背后的视频，按钮一悬停便从毛玻璃
 * 变成一块半透明色。 */
export const PILL_BASE =
  "lg-media-chip inline-flex items-center h-11 rounded-full whitespace-nowrap transition-all duration-200 shrink-0";
export const PILL_INTERACTIVE =
  "lg-media-chip-interactive lg-glass-interactive cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed";
export const PILL_TEXT = "text-xs font-medium text-white/80";
export const ICON_PILL_SM =
  "lg-media-chip inline-flex items-center justify-center h-8 w-8 rounded-full text-white/90 transition-all duration-200 shrink-0";

/** 渠道 → 静态图标。终末地四渠道 + 明日方舟两渠道：
 * 两游戏的官服都是鹰角（Hypergryph）发行，复用同一枚官网标志；
 * B 服复用 bilibili 图标。未命中的渠道回退 CHANNEL_SHORT 字母圆标。 */
export const CHANNEL_ICON_SRC: Record<string, string> = {
  official: "/channels/official.png",
  bilibili: "/channels/bilibili.svg",
  global: "/channels/global.png",
  google_play: "/channels/google_play.svg",
  arknights: "/channels/official.png",
  arknights_bilibili: "/channels/bilibili.svg",
};
