/**
 * 截图图库的打开/关闭状态。
 *
 * 为什么单独抽一个 store：图库入口按钮需要和「渠道指示」排在同一列
 * （都在游戏页右上角，按钮在渠道正下方），而渠道指示由
 * `game-action-panel.tsx` 渲染、图库本身由 `game-page.tsx` 挂载 ——
 * 两者不在同一棵子树里，靠 props 传递要么得穿透多层、要么得把整份图库
 * 状态提到页面级。
 *
 * ⚠️ 这里是「是否打开」的**唯一数据源**。图库组件用
 * `useSyncExternalStore` 订阅它，不再另存一份本地 `isOpen` state。
 *
 * 曾经的写法是组件自己持有 `isOpen`，store 只负责「请求打开」，闭环是
 * `closeGallery()` → `closeScreenshotGallery()` → `emit()` → 监听器
 * `openGallery()` → 又 `setIsOpen(true)`：关一次立刻又开回来。
 * 第二次点关闭之所以生效，只是因为 store 里的 `isOpen` 已在第一次被置为
 * false、`closeScreenshotGallery` 提前 return 不再发通知 —— 这正是
 * 「必须关两下」的根因。单一数据源后，关闭就是关闭，不存在回弹。
 */

let isOpen = false;
let listeners: Array<() => void> = [];

function emit() {
  listeners.forEach((fn) => fn());
}

export function getScreenshotGalleryOpen(): boolean {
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

/**
 * 订阅开关变化。
 *
 * 签名与 `useSyncExternalStore` 的 `subscribe` 完全一致（返回取消订阅函数），
 * 因此可以直接 `useSyncExternalStore(subscribeScreenshotGallery, getScreenshotGalleryOpen)`。
 */
export function subscribeScreenshotGallery(fn: () => void): () => void {
  listeners.push(fn);
  return () => {
    listeners = listeners.filter((listener) => listener !== fn);
  };
}
