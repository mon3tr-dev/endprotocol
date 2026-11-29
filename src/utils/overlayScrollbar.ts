/**
 * 悬浮覆盖式原生滚动条
 * 让纵向可滚动容器使用**不占布局空间**的细滚动条，轨道透明、滑块默认隐藏，
 * 鼠标移入时由 CSS 浮出。
 *
 * ⚠️ **不要把 `overflow-y` 设成 `overlay`。** 那曾是 Chromium 的非标准提速值，
 * 但早已废弃并**退化为 `auto` 的别名**（MDN：「A legacy alias for `auto` …
 * Its use in new code is discouraged」）。退化后滚动条重新**占用布局宽度**
 * （125% DPI 下实测 17px），表现为页面右侧凭空少掉一条、内容被挤窄；
 * 同时 `scrollbar-width` 在 Chromium 121+ 优先于 `::-webkit-scrollbar`，
 * 样式里的 8px 也就不再生效，滑块看着像「没正常显示」。
 *
 * 现在只加标记（`data-ovs`），由 `globals.css` 用
 * `scrollbar-width: thin` + 透明轨道的 `::-webkit-scrollbar` 收窄。
 * 之所以不再设 `overflow-y`：调用方自己的 `auto` 语义就够了，
 * 我们只负责「这条滚动条长什么样」，不该改写布局行为。
 */

function isScrollable(el: HTMLElement): boolean {
  const oy = getComputedStyle(el).overflowY;
  return oy === "auto" || oy === "scroll";
}

function attach(el: HTMLElement): void {
  if (!isScrollable(el)) return;
  if (el.hasAttribute("data-ovs")) return;
  // 显式退出：该容器不要可见滚动条，允许内容溢出后直接滚。
  // （设置页左侧分区栏用它 —— 玻璃材质铺满整块面板，多出一条滚动条
  //   既挤占宽度，也让材质在滚动时看起来"错位"。）
  if (el.hasAttribute("data-no-ovs")) return;

  el.setAttribute("data-ovs", "");
}

let inited = false;

export function initOverlayScrollbar(): void {
  if (inited) return;
  inited = true;

  const scan = () => {
    document.querySelectorAll<HTMLElement>("*").forEach(attach);
  };
  scan();

  const mo = new MutationObserver(() => {
    requestAnimationFrame(scan);
  });
  mo.observe(document.documentElement, { childList: true, subtree: true });
}
