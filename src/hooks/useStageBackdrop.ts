import { useEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";

import { useCachedImage } from "@/hooks/useCachedImage";
import {
  extractImageTheme,
  stageBackdrop,
  stageBackdropVars,
  type ImageTheme,
} from "@/utils/imageTheme";

/**
 * 媒体舞台的 mica 背景：从当前图片的**边缘**提色，算出一块近黑/近白的底
 * 加一层微弱主题色。返回可直接铺在 `style` 上的 CSS 自定义属性。
 *
 * # 为什么自成 hook
 *
 * 采色是异步的（要先等图片进缓存、解码、上 canvas），而 `MediaPager` 与
 * 详情舞台都需要同一份结果。抽出来后采样逻辑只有一处，缓存也只有一份
 * （`utils/imageTheme` 里按 URL 记忆）。
 *
 * # 只跟当前项走
 *
 * 舞台只有一种底色，**不**为翻页窗口里的前后页各算一份 —— 那会让一次滑动
 * 里同时存在三种底色，翻页瞬间整块背景变色，比原来的纯黑更晃眼。翻页时
 * 底色跟着 `index` 换一次，与图片自身的淡入同步。
 *
 * @param url 当前项的图片地址（CDN https 地址即可，内部走 `useCachedImage`
 *   换成 blob URL —— 直接给 `<img>`/canvas 用 https 会因缺 Referer 加载失败）
 * @param target 舞台元素，用来量 `object-contain` 的留边方向（决定四条边带
 *   的权重）。不传则四条边等权。
 * @param forceDark 强制近黑底 + 白色系控件（视频舞台用，理由见
 *   `utils/imageTheme.ts` 的 `stageBackdrop`）
 */
export function useStageBackdrop(
  url: string | undefined,
  target?: React.RefObject<HTMLElement | null>,
  forceDark = false,
): CSSProperties {
  const { resolved } = useCachedImage(url);
  const dark = useIsDarkTheme();
  const [theme, setTheme] = useState<ImageTheme | null>(null);
  /** 舞台尺寸只在挂载时量一次：它由外层布局决定，翻页不改变它 */
  const boxRef = useRef<{ width: number; height: number } | null>(null);

  useEffect(() => {
    if (!resolved) return;
    let cancelled = false;

    if (!boxRef.current) {
      const rect = target?.current?.getBoundingClientRect();
      if (rect && rect.width > 0 && rect.height > 0) {
        boxRef.current = { width: rect.width, height: rect.height };
      }
    }

    void extractImageTheme(resolved, boxRef.current).then((next) => {
      if (!cancelled) setTheme(next);
    });

    return () => {
      cancelled = true;
    };
  }, [resolved, target]);

  const backdrop = stageBackdrop(theme, dark, forceDark);
  return stageBackdropVars(backdrop) as CSSProperties;
}

/** 当前是否深色主题；订阅 `<html class>` 的变化（切换主题时立刻跟上）。 */
function useIsDarkTheme(): boolean {
  const [dark, setDark] = useState(readDark);

  useEffect(() => {
    if (typeof MutationObserver === "undefined") return;
    const observer = new MutationObserver(() => setDark(readDark()));
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class"],
    });
    return () => observer.disconnect();
  }, []);

  return dark;
}

function readDark(): boolean {
  if (typeof document === "undefined") return true;
  return document.documentElement.classList.contains("dark");
}
