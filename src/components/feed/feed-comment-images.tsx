import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { ImageDownloadButton } from "@/components/ui/image-download-button";
import { ImageViewer } from "@/components/ui/image-viewer";
import { useCachedImage } from "@/hooks/useCachedImage";
import { toCount, type FeedComment } from "@/types/feed";
import { imageSize, preferredImageUrl } from "@/utils/feedMedia";

/**
 * 评论附件是 `comment.images`，与正文图片块无关。
 *
 * # 为什么「有图就渲染」
 *
 * 真实接口里一条评论可以**只发图**（正文 `document` 为空）：该帖第 8 条
 * 评论就是这样（`images` 1 张、`document` 0 块）。早先渲染层只看正文，
 * 于是一条评论变成一张空白卡片 —— 用户看到的是「评论加载不出来」。
 * 所以这里**只要有图就渲染**，不把「没有文字」当成空评论。
 *
 * # 版式
 *
 * - 一张图：按**原图比例**显示（最多 256px 高），不裁切。
 * - 多张图：3 列方格，第 3 格上叠「还有 N 张」，点开看原图。
 */
export function FeedCommentImages({ comment }: { comment: FeedComment }) {
  const { t } = useTranslation();
  const [viewer, setViewer] = useState<{
    index: number;
    origin?: DOMRect;
  } | null>(null);
  const images = (comment.images ?? []).filter((image) => Boolean(image.url));
  const declared = toCount(
    (comment as FeedComment & { imageNum?: string | number }).imageNum,
  );
  const count = Math.max(images.length, declared);
  if (!images.length) return null;
  const multi = images.length > 1;
  const visible = multi ? images.slice(0, 3) : images;
  const more = count - visible.length;
  return (
    <>
      <div
        className="mt-1.5 flex min-w-0 flex-wrap items-start gap-1.5"
        aria-label={t("media_feed_page.comment_images", { count })}
      >
        {visible.map((image, index) => {
          const url = preferredImageUrl(image);
          const thumb =
            image.infos?.find((entry) => entry.style === "thirdScreen")?.url ||
            url;
          const label = t("media_feed_page.view_image", {
            index: index + 1,
            total: images.length,
          });
          const size = imageSize(image);
          const hasCount = more > 0 && index === 2;
          /*
           * 单图的显示尺寸**算出来**而不是靠 CSS 的 `aspect-ratio`：
           * `aspect-ratio` + `max-h` 组合下，宽度要问高度、高度又没定 →
           * 整条声明解析成 0，缩略图塌成 60px 的窄条。这里按「高度封顶
           * 256px、宽度按原图比例」直接算出像素值。
           */
          const single = !multi && size.width > 0 && size.height > 0;
          const singleHeight = single ? Math.min(256, size.height) : 0;
          const singleWidth = single
            ? Math.round((singleHeight * size.width) / size.height)
            : 0;
          return (
            <div
              key={image.id || `${image.url}-${index}`}
              className={
                multi
                  ? // Tailwind 的 calc() 里减号两侧必须有空格（写成 `100%-0.75rem`
                    // 整条声明无效 → 宽度塌成内容宽，方格排不开）。
                    "relative aspect-square w-[calc((100%_-_0.75rem)/3)] overflow-hidden rounded-lg"
                  : "relative w-fit max-h-64 max-w-full self-start overflow-hidden rounded-lg"
              }
              style={single ? { width: singleWidth, height: singleHeight } : undefined}
            >
              <button
                type="button"
                aria-label={label}
                aria-haspopup="dialog"
                title={label}
                onClick={(event) =>
                  setViewer({
                    index,
                    origin: event.currentTarget.getBoundingClientRect(),
                  })
                }
                className="block h-full w-full cursor-pointer rounded-lg bg-transparent p-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
              >
                <CommentArtwork
                  url={thumb}
                  fallbackUrl={url}
                  alt={image.description || label}
                  square={multi}
                  width={size.width}
                  height={size.height}
                />
                {hasCount ? (
                  <span className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/50 text-sm font-medium text-white">
                    {t("media_feed_page.more_images", { count: more })}
                  </span>
                ) : null}
              </button>
              {/* 评论图片同样支持一键保存原图（透明底纯图标，压在右上角）。 */}
              <ImageDownloadButton
                url={image.url}
                size={13}
                className="absolute right-0.5 top-0.5 z-[2] h-6 w-6"
              />
            </div>
          );
        })}
      </div>
      {viewer ? (
        <ImageViewer
          images={images.map((image) => ({
            url: image.url,
            width: image.width,
            height: image.height,
          }))}
          index={viewer.index}
          onIndexChange={(index) =>
            setViewer((current) => (current ? { ...current, index } : null))
          }
          onClose={() => setViewer(null)}
          originRect={viewer.origin}
          alt={t("media_feed_page.comment_images", { count: images.length })}
        />
      ) : null}
    </>
  );
}

/**
 * 一张附件缩略图。
 *
 * 多图时裁成方格（`object-cover`），单图时**完整显示**（`object-contain`）——
 * 单图被裁掉一半就看不出内容了。`width` / `height` 交给浏览器算固有比例，
 * 这样单图的盒子宽度由原图比例决定（最多 256px 高），不会塌成一个窄条。
 */
function CommentArtwork({
  url,
  fallbackUrl,
  alt,
  square,
  width,
  height,
}: {
  url: string;
  fallbackUrl: string;
  alt: string;
  square: boolean;
  width: number;
  height: number;
}) {
  const { t } = useTranslation();
  const [source, setSource] = useState(url);
  useEffect(() => setSource(url), [url]);
  const { resolved, failed, loading } = useCachedImage(source);
  useEffect(() => {
    if (failed && fallbackUrl && fallbackUrl !== source) setSource(fallbackUrl);
  }, [failed, fallbackUrl, source]);
  if (!resolved || failed) {
    return (
      <span
        role="img"
        aria-label={alt}
        aria-busy={loading || undefined}
        style={
          square
            ? undefined
            : width > 0 && height > 0
              ? { aspectRatio: `${width} / ${height}` }
              : undefined
        }
        className={`flex w-full items-center justify-center bg-foreground/[0.06] text-[10px] text-muted ${square ? "aspect-square" : "h-full"}`}
      >
        {loading ? t("media_feed_page.loading") : t("media_feed_page.image_failed")}
      </span>
    );
  }
  return (
    <img
      src={resolved}
      alt={alt}
      width={width > 0 ? width : undefined}
      height={height > 0 ? height : undefined}
      draggable={false}
      decoding="async"
      /*
       * 单图时让**图片自己**决定盒子大小（`w-auto` + `max-h-64`）：
       * 早先给容器写 `aspect-ratio`、给图写 `w-full`，两者互相依赖 ——
       * 容器宽度要问图、图宽度要问容器 → 宽度塌到最小值，单图只剩 60px。
       */
      className={`block bg-foreground/[0.06] ${square ? "h-full w-full object-cover" : "h-full w-full object-contain"}`}
    />
  );
}
