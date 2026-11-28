/**
 * 截图图库的打开/关闭状态。
 *
 * 为什么单独抽一个 store：图库入口按钮需要和「渠道指示」排在同一列
 * （都在游戏页右上角，按钮在渠道正下方），而渠道指示由
 * `game-action-panel.tsx` 渲染、图库本身由 `game-page.tsx` 挂载 ——
 * 两者不在同一棵子树里，靠 props 传递要么得穿透多层、要么得把整份图库
 * 状态提到页面级。
 *
 * 这里沿用 `inAppBrowser` 的极简订阅模式：模块级状态 + 监听器数组，
 * 谁渲染按钮就调 `openScreenshotGallery()`，图库自己订阅并在收到时打开。
 */

let isOpen = false;
let listeners: Array<() => void> = [];

function emit() {
  listeners.forEach((fn) => fn());
}

export function isScreenshotGalleryOpen(): boolean {
  return isOpen;
}

export function openScreenshotGallery(): void {
  if (isOpen) return;
  isOpen = true;
  emit();
}

export function closeScreenshotGallery(): void {
  if (!isOpen) return;
  isOpen = false;
  emit();
}

export function subscribeScreenshotGallery(fn: () => void): () => void {
  listeners.push(fn);
  return () => {
    listeners = listeners.filter((listener) => listener !== fn);
  };
}
