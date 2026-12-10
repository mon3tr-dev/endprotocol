import { useEffect, useState } from "react";
import clsx from "clsx";
import { useTranslation } from "react-i18next";

import { cacheManager } from "@/utils/imageCacheManager";

interface RemoteThumbProps {
  /** 远程图片地址（http/https，经后端 download_image 下载到本地缓存后显示） */
  src?: string;
  /** 备用文案（占位字母 / aria-label） */
  alt: string;
  /** 尺寸与圆角等样式（同时作用于占位与图片） */
  className?: string;
  /** 占位块额外样式 */
  fallbackClassName?: string;
  /**
   * 加载中是否显示**可见文案**（默认否，只有转圈）。
   *
   * 大尺寸封面（网格卡片、详情主图）用 `true` —— 用户盯着那块空白等的时候，
   * 一个「正在加载…」比一个转圈更能说明问题。头像/图标位放不下文字，保持默认。
   */
  showLoadingText?: boolean;
}

/**
 * 远程缩略图：显示前先经 `cacheManager` 下载到本地缓存（blob URL），
 * 加载失败或地址为空时回退为「首字母占位块」。
 *
 * 为什么不用 `<Img>`：`Img` 在下载失败时永远停留在 animate-pulse 占位，
 * 看起来像一直在加载；这里通过自己持有 `cacheManager.load` 的 Promise
 * 区分「加载中 / 失败」，失败立即换成字母占位。
 *
 * # 三态而不是两态
 *
 * 之前「加载中」只是一层淡淡的 `animate-pulse` 底色 —— 首屏慢网下用户看到的
 * 就是一大片跳动的空块，分不清是还在加载还是坏了。现在加载中会显式画一个
 * **转圈 + 文案**（`loadingLabel`，默认「加载中…」）。网格卡片靠尺寸判断要不要
 * 显式文案：小图标位（< 48px）放不下文字，只转圈；封面大图放文字。
 *
 * # 加载完成的处理
 *
 * 拿到 blob URL 后不直接 `setSrc` 就完事，而是等 `img.decode()` ——否则大图
 * 会在主线程上做解码，一屏十几张同时解码就是明显的卡顿/掉帧。解码失败
 * （多半是 WebView 不支持该格式）退回首字母占位，不留裂图。
 *
 * 引用计数：挂载期间 `request` 持有缓存引用防止 blob 被回收，卸载时 `release`。
 */
export function RemoteThumb({
  src,
  alt,
  className,
  fallbackClassName,
  showLoadingText = false,
}: RemoteThumbProps) {
  const { t } = useTranslation();
  const [resolvedSrc, setResolvedSrc] = useState("");
  const [failed, setFailed] = useState(false);
  /** 已经通过 decode 校验、可以安全显示（避免半张图先出现） */
  const [decoded, setDecoded] = useState(false);

  useEffect(() => {
    if (!src) {
      setResolvedSrc("");
      setFailed(false);
      setDecoded(false);
      return;
    }
    let cancelled = false;
    setResolvedSrc("");
    setFailed(false);
    // 内存里已有这张图时不闪「加载中」——直接进入待解码状态
    setDecoded(cacheManager.isCached(src));

    cacheManager.request([src]);
    cacheManager
      .load(src)
      .then((url) => {
        if (!cancelled) setResolvedSrc(url);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });

    return () => {
      cancelled = true;
      cacheManager.release([src]);
    };
  }, [src]);

  /**
   * blob URL 就绪后先解码，再让图片真正上屏。
   *
   * ⚠️ 用**游离的 `new Image()`** 解码，不是等 `<img>` 渲染出来再 `img.decode()`：
   * 加载态下根节点是占位块、`<img>` 根本没挂载，拿它的 ref 永远是 null，
   * decode 就永远跑不到 —— 结果是「一直转圈，图永远不出来」。
   *
   * 游离 Image 解码完再把 URL 交给 React 渲染，浏览器可以直接复用已解码的
   * 位图（同一个 blob URL），上屏那一帧不会有二次解码开销。
   */
  useEffect(() => {
    if (!resolvedSrc || decoded) return;
    let cancelled = false;
    const probe = new Image();
    probe.src = resolvedSrc;
    void probe
      .decode()
      .then(() => {
        if (!cancelled) setDecoded(true);
      })
      .catch(() => {
        // 解码失败：当作加载失败，交给占位块，不留裂图
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [decoded, resolvedSrc]);

  const showImage = Boolean(resolvedSrc) && decoded && !failed;
  const isLoading = Boolean(src) && !showImage && !failed;

  if (!showImage) {
    return (
      <div
        aria-label={alt}
        role="img"
        aria-busy={isLoading || undefined}
        className={clsx(
          "flex flex-col items-center justify-center gap-1 overflow-hidden bg-default-200/50 text-[10px] font-semibold text-muted shrink-0",
          className,
          fallbackClassName,
        )}
      >
        {isLoading ? (
          <>
            {/*
             * 转圈：小尺寸位置（头像、图标）只显示这个。
             *
             * 用普通 `animate-spin` 而不是 GlassSpinner —— 这里每屏可能有
             * 几十个实例，玻璃组件自带阴影与多层结构，纯装饰的位置没必要。
             * 大尺寸封面（`showLoadingText`）配一个大一点的环，小头像位用小环。
             */}
            <span
              aria-hidden
              className={clsx(
                "animate-spin rounded-full border-2 border-foreground/15 border-t-foreground/50",
                showLoadingText ? "h-6 w-6" : "h-4 w-4",
              )}
            />
            {showLoadingText ? (
              <span className="text-[11px] font-medium text-muted">
                {t("media_feed_page.loading")}
              </span>
            ) : (
              <span className="sr-only">{t("media_feed_page.loading")}</span>
            )}
          </>
        ) : (
          alt.charAt(0) || "?"
        )}
      </div>
    );
  }

  return (
    <img
      src={resolvedSrc}
      alt={alt}
      // 异步解码：不阻塞主线程，滚动时不会一卡一卡
      decoding="async"
      className={clsx(className, "object-cover shrink-0")}
    />
  );
}
