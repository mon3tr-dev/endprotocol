import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { PluginGameFeaturedEvent } from "@/plugins/types";
import { openInAppBrowser } from "@/stores/inAppBrowser";
import logger from "@/utils/logger";

/** 官方背景叠加层参考画布（getAllGameBasicInfo `theme` 原生尺寸 2560×1440） */
export const OVERLAY_FRAME_WIDTH = 2560;
export const OVERLAY_FRAME_HEIGHT = 1440;

/**
 * 「版本热点」按钮在 2560×1440 参考画布上的位置与高度：
 * 取自 HoYoPlay / Collapse `GameEventButtonPosition.Default`
 * （HorizontalAlignment.Left、VerticalAlignment.Top，Margin(256, 596, 0, 0)，IconSize 高 80、宽按比例自适应）。
 */
export const FEATURED_ICON_LEFT = 256;
export const FEATURED_ICON_TOP = 596;
export const FEATURED_ICON_HEIGHT = 80;

/** 与 CSS `background-size: cover; background-position: center` 完全一致的缩放系数 */
export function computeOverlayCoverScale(
  width: number,
  height: number,
): number {
  if (width <= 0 || height <= 0) return 1;
  return Math.max(
    width / OVERLAY_FRAME_WIDTH,
    height / OVERLAY_FRAME_HEIGHT,
  );
}

export interface GameBackgroundOverlayProps {
  /** 官方 2560×1440 透明叠加层（游戏 logo + 版本主题字） */
  overlayUrl?: string | null;
  /** 「版本热点」活动入口图标 */
  featuredEvent?: PluginGameFeaturedEvent | null;
}

/**
 * 插件游戏页左上官方叠加层：星铁 logo、版本主题字与「版本热点」按钮。
 *
 * 把叠加图与按钮放进同一个 2560×1440 参考舞台，用 cover 矩阵整体居中缩放，
 * 保证任意窗口宽高比下按钮与主题字、背景撕纸边的相对位置都像素级对齐
 * （图片背景和 `object-cover` 的 16:9 视频背景使用同一矩阵）。
 */
export function GameBackgroundOverlay({
  overlayUrl,
  featuredEvent,
}: GameBackgroundOverlayProps) {
  const { t } = useTranslation();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [viewport, setViewport] = useState(() => ({
    width: typeof window !== "undefined" ? window.innerWidth : 1920,
    height: typeof window !== "undefined" ? window.innerHeight : 1080,
  }));
  const [failedUrls, setFailedUrls] = useState<ReadonlySet<string>>(new Set());

  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const update = () => {
      const rect = el.getBoundingClientRect();
      setViewport((prev) =>
        prev.width === rect.width && prev.height === rect.height
          ? prev
          : { width: rect.width, height: rect.height },
      );
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const markFailed = (url: string) => {
    logger.warn(`Plugin background overlay asset failed: ${url}`, "GameOverlay");
    setFailedUrls((prev) => {
      if (prev.has(url)) return prev;
      const next = new Set(prev);
      next.add(url);
      return next;
    });
  };

  const showOverlay =
    overlayUrl != null && overlayUrl !== "" && !failedUrls.has(overlayUrl);
  const iconUrl = featuredEvent?.image_url || "";
  const showFeatured = Boolean(iconUrl && !failedUrls.has(iconUrl));
  if (!showOverlay && !showFeatured) return null;

  const scale = computeOverlayCoverScale(viewport.width, viewport.height);
  const hoverUrl = featuredEvent?.hover_image_url || iconUrl;
  const jumpUrl = featuredEvent?.jump_url || "";
  const label = t("launcher.featured_event");

  return (
    <div
      ref={rootRef}
      className="pointer-events-none absolute inset-0 z-20 overflow-hidden"
    >
      <div
        className="absolute left-1/2 top-1/2"
        style={{
          width: OVERLAY_FRAME_WIDTH,
          height: OVERLAY_FRAME_HEIGHT,
          transform: `translate(-50%, -50%) scale(${scale})`,
          transformOrigin: "center center",
        }}
      >
        {showOverlay && overlayUrl && (
          <img
            src={overlayUrl}
            alt=""
            aria-hidden="true"
            draggable={false}
            onError={() => markFailed(overlayUrl)}
            className="pointer-events-none absolute inset-0 h-full w-full max-w-none select-none"
          />
        )}
        {showFeatured && (
          <button
            type="button"
            aria-label={label}
            title={label}
            onClick={() => {
              if (!jumpUrl) return;
              openInAppBrowser(jumpUrl);
            }}
            style={{
              left: FEATURED_ICON_LEFT,
              top: FEATURED_ICON_TOP,
              height: FEATURED_ICON_HEIGHT,
            }}
            className={`group pointer-events-auto absolute inline-block w-auto p-0 border-0 bg-transparent transition-transform duration-200 focus:outline-none group-hover:scale-[1.03] ${
              jumpUrl ? "cursor-pointer" : "cursor-default"
            }`}
          >
            <img
              src={iconUrl}
              alt={label}
              draggable={false}
              onError={() => markFailed(iconUrl)}
              className="block h-full w-auto max-w-none select-none"
            />
            {hoverUrl !== iconUrl && !failedUrls.has(hoverUrl) && (
              <img
                src={hoverUrl}
                alt=""
                aria-hidden="true"
                draggable={false}
                onError={() => markFailed(hoverUrl)}
                className="pointer-events-none absolute inset-y-0 left-0 h-full w-auto max-w-none select-none opacity-0 transition-opacity duration-200 group-hover:opacity-100"
              />
            )}
          </button>
        )}
      </div>
    </div>
  );
}
