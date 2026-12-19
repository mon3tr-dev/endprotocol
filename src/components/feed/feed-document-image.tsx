import { useEffect, useState } from "react";

import { useCachedImage } from "@/hooks/useCachedImage";
import type { FeedImage } from "@/types/feed";
import { preferredImageUrl } from "@/utils/feedMedia";

/**
 * 正文里的**插图块**（`document.blockMap[id].image`）。
 *
 * # 为什么不用原图
 *
 * 块里的图与 `item.imageList` 是同一批（id 相同），但**元数据完整度不同**：
 * 块里的 `image.infos` 实测是空数组，只有原图地址；`imageList` 里那份带齐
 * 5 档 CDN 尺寸。`documentRuns` 已把 `imageList` 的 `infos` 合并进来，
 * 这里就能取 `fullScreen` 档（1404 宽）——按原图（4000px 级）渲染会是一张
 * 巨图，既慢又占版面。
 *
 * # 失败回退
 *
 * 缩放档位取不到时退回原图地址；再失败就显示占位块（不留裂图）。
 */
export function FeedDocumentImage({ image }: { image: FeedImage }) {
  const preferred = preferredImageUrl(image);
  const [source, setSource] = useState(preferred);
  const { resolved, failed, loading } = useCachedImage(source);
  const width = Number(image.width);
  const height = Number(image.height);
  useEffect(() => setSource(preferred), [preferred]);
  useEffect(() => {
    if (failed && image.url && image.url !== source) setSource(image.url);
  }, [failed, image.url, source]);
  if (!source) return null;
  if (!resolved || failed) {
    return (
      <span
        role="img"
        aria-label={image.description || "image"}
        aria-busy={loading || undefined}
        /*
         * 占位块按**原图比例**留位，而不是固定 16:9 —— 这张获奖名单图是
         * 443×157（接近 3:1），用 16:9 会留出一大片空白，图一加载出来就跳。
         */
        style={
          width > 0 && height > 0
            ? { aspectRatio: `${width} / ${height}` }
            : undefined
        }
        className="flex w-full max-w-full items-center justify-center rounded-lg bg-foreground/[0.06] text-[11px] text-muted"
      >
        {loading ? "…" : ""}
      </span>
    );
  }
  return (
    <img
      src={resolved}
      alt={image.description || "image"}
      width={width > 0 ? Math.min(width, 1404) : undefined}
      height={
        width > 0 && height > 0
          ? Math.round((Math.min(width, 1404) * height) / width)
          : undefined
      }
      draggable={false}
      decoding="async"
      className="block h-auto max-h-[26rem] w-auto max-w-full rounded-lg object-contain"
    />
  );
}
