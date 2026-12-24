import { useSyncExternalStore } from "react";

/**
 * 蒙版引导是否正在使用静态示例数据。
 *
 * 引导会依次切换全部主要页面；若每个步骤都真实挂载页面与卡片，会触发
 * 大量远程接口、轮询与列表渲染，导致引导明显卡顿。引导开启期间由布局
 * 层直接把真实页面替换为 `GuideSamplePage`，这里只维护一个瞬态开关。
 */
let active = false;
const listeners = new Set<() => void>();

function emit() {
  listeners.forEach((listener) => listener());
}

export function isGuidePreviewActive(): boolean {
  return active;
}

export function setGuidePreviewActive(next: boolean): void {
  if (active === next) return;
  active = next;
  emit();
}

export function subscribeGuidePreview(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useGuidePreviewActive(): boolean {
  return useSyncExternalStore(
    subscribeGuidePreview,
    isGuidePreviewActive,
    isGuidePreviewActive,
  );
}
