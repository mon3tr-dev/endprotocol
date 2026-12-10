import { useEffect, useState } from "react";

import { cacheManager } from "@/utils/imageCacheManager";

/**
 * 把远程图片 URL 解析成可显示的 `blob:` URL（经后端 `download_image` 缓存）。
 *
 * # 为什么不能直接把 http URL 塞进 <img src>
 *
 * 森空岛的图片在 `bbs.hycdn.cn` 上，**必须有 `Referer` 才放行**。WebView 里
 * 直接 `<img src="https://…">` 不带 Referer，CDN 会拒绝 —— 表现为裂图，
 * 也就是「放大后看不见图片」的直接原因。全站的图片都走
 * [`cacheManager`](@/utils/imageCacheManager) → 后端 `download_image`
 * （那里统一加了 Referer），再以 blob URL 显示，绕开这个限制。
 *
 * 同时也复用了本地磁盘缓存：同一张图在列表缩略图与查看器之间是同一份缓存，
 * 不会重复下载。
 */
export function useCachedImage(src?: string): {
  resolved: string;
  failed: boolean;
  loading: boolean;
} {
  const [resolved, setResolved] = useState("");
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(Boolean(src));

  useEffect(() => {
    if (!src) {
      setResolved("");
      setFailed(false);
      setLoading(false);
      return;
    }

    let cancelled = false;
    setResolved("");
    setFailed(false);
    // 已在内存里的图不该闪一下「加载中」：直接进入已解析状态，
    // `cacheManager.load` 会同步命中缓存并把同一个 blob URL 还回来。
    setLoading(!cacheManager.isCached(src));

    // 持有引用，避免查看器打开期间被淘汰
    cacheManager.request([src]);

    cacheManager
      .load(src)
      .then((url) => {
        if (!cancelled) {
          setResolved(url);
          setLoading(false);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setFailed(true);
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
      cacheManager.release([src]);
    };
  }, [src]);

  return { resolved, failed, loading };
}
