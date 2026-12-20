import type { FeedImage, FeedItem, FeedVideo } from "@/types/feed";

/**
 * 统一的「媒体项」—— 把图集的图片和视频合并成一条序列。
 *
 * # 为什么合并
 *
 * 原来图集走 `ImagePager`、视频单独放在左栏下方各占一块。视频帖（`viewKind=1`）
 * 往往只有一条视频、没有图片，结果左栏下方空出一大块；而有图有视频的帖子
 * 又要同时容纳两块媒体，把左栏撑得很长。合并成一条可翻页的序列后，
 * **图与视频共享同一个舞台和同一套翻页控件**，高度稳定、不会忽高忽低。
 *
 * # 顺序与「视频封面不算图」
 *
 * 图片在前、视频在后。但视频帖的 `imageList` 里**往往只有一张视频封面**
 * （`video.cover` 的同一条），把它当成图集第一张会出现「先看一张静态图，
 * 再翻到视频」的割裂感。所以构建时把与视频封面同一张图跳过 ——
 * 视频帖直接落在视频项上，符合「视频就是视频」的直觉。
 */
export type MediaItem =
  | {
      kind: "image";
      key: string;
      image: FeedImage;
      /**
       * 它在**查看器序列**（[`viewerImages`]，即剔除视频封面后的图片数组）
       * 里的下标。大图查看器按这个下标取图，翻页器按它打开。
       *
       * ⚠️ 不能用 `imageList` 的原始下标：视频封面被剔除后两者会错位，
       * 表现是「点第二张，放大的是第一张」。
       */
      imageIndex: number;
    }
  | { kind: "video"; key: string; video: FeedVideo };

/** Only `viewKind=2` uses `imageList` as a card/detail gallery. */
export function isFeedImagePost(item?: FeedItem | null): boolean {
  return item?.viewKind === 2;
}

/**
 * 详情/大图展示用的图片档位优先级。
 *
 * 森空岛的 `imageList[].url` 是**原图**（实测 4000×6000、单个 600KB+），
 * 在 46% 宽的左栏里渲染原图既慢又没意义。`infos` 里预置了 CDN 缩放档位，
 * 取 `fullScreen` 已经足够清晰（1404 宽），失败时回退原图。
 */
const PREVIEW_STYLE_ORDER = ["fullScreen", "fullScreenLandscape", "halfScreen"];

/** 取适合弹窗内展示的图片地址（优先 CDN 的 `fullScreen` 档位）。 */
export function preferredImageUrl(image: FeedImage): string {
  for (const style of PREVIEW_STYLE_ORDER) {
    const info = image.infos?.find((entry) => entry.style === style && entry.url);
    if (info) return info.url;
  }
  return image.url;
}

/** 解析字符串宽高（服务端给的是字符串），解析不到按 0。 */
function toSize(width?: string, height?: string) {
  const w = Number.parseInt(String(width ?? ""), 10);
  const h = Number.parseInt(String(height ?? ""), 10);
  return {
    width: Number.isFinite(w) && w > 0 ? w : 0,
    height: Number.isFinite(h) && h > 0 ? h : 0,
  };
}

/** 图片原始宽高。舞台按它预留比例，切换图片时不会跳动。 */
export function imageSize(image: FeedImage) {
  return toSize(image.width, image.height);
}

/** 视频封面（没有封面时为 null）。 */
function videoCover(video: FeedVideo): FeedImage | null {
  return video.cover ?? null;
}

/** 判断某张图是不是视频封面（id 或 URL 任一相同即算）。 */
function isVideoCover(image: FeedImage, videos: FeedVideo[]): boolean {
  return videos.some((video) => {
    const cover = videoCover(video);
    if (!cover) return false;
    if (cover.id && image.id && cover.id === image.id) return true;
    return Boolean(cover.url && image.url && cover.url === image.url);
  });
}

/**
 * 图集里**真正要展示**的图片（剔除被当成视频封面的那张）。
 *
 * 查看器与翻页器必须用同一份：翻页器给图片项算出的 `imageIndex` 就是这份
 * 数组里的下标，查看器按下标取图。两处用不同来源（列表项 / 详情项）或
 * 不同过滤规则时下标就会错位。
 */
export function viewerImages(
  images: FeedImage[] | undefined,
  videos: FeedVideo[] | undefined,
): FeedImage[] {
  const list = images ?? [];
  const videoList = videos ?? [];
  if (videoList.length === 0) return list;
  // 视频帖里唯一那张图通常就是封面；剔掉后剩下的才是用户真正发的图集
  const rest = list.filter((image) => !isVideoCover(image, videoList));
  return rest.length > 0 ? rest : list;
}

export function buildMediaItems(
  images: FeedImage[] | undefined,
  videos: FeedVideo[] | undefined,
): MediaItem[] {
  const items: MediaItem[] = [];
  const videoList = videos ?? [];

  // 这里直接用 viewerImages 的结果：`imageIndex` 天然等于查看器数组的下标，
  // 不需要在两处各维护一套「要不要剔除封面」的判断。
  for (const [index, image] of viewerImages(images, videoList).entries()) {
    items.push({
      kind: "image",
      key: `img-${image.id || image.url}-${index}`,
      image,
      imageIndex: index,
    });
  }

  for (const [index, video] of videoList.entries()) {
    items.push({
      kind: "video",
      key: `vid-${video.id || index}`,
      video,
    });
  }

  return items;
}

/**
 * 详情弹窗用的媒体序列：**有视频就只留视频**。
 *
 * # 为什么
 *
 * 森空岛的视频帖 `viewKind=1`，`imageList` 里常常还夹着视频封面之外的配图。
 * 详情里把它们和播放器串成一条翻页序列，用户看到的是「先翻几张图才到视频」、
 * 角落还挂着 `2 / 2` 页码 —— 视频是主体，配图在详情里反而是噪音，官方客户端的
 * 视频详情也就是**一张视频**。
 *
 * 所以详情不转发 `/` 页码与左右箭头；`buildMediaItems` 保持完整序列（大图
 * 查看器要靠它取 `imageIndex`），这里只负责在**有视频时**把图片摘掉。
 *
 * # 大图查看器的下标不会错
 *
 * 图片项的 `imageIndex` 是它在 `viewerImages` 里的下标，与这里剔不剔图片无关 ——
 * 图帖走查看器的下标依然正确；视频帖里本来就没有图可点。
 */
export function buildDetailMediaItems(
  images: FeedImage[] | undefined,
  videos: FeedVideo[] | undefined,
): MediaItem[] {
  const all = buildMediaItems(images, videos);
  const videosOnly = all.filter((item) => item.kind === "video");
  return videosOnly.length > 0 ? videosOnly : all;
}

/** 视频的首选播放档位（优先 720P，其次第一档）。 */
export function preferredVideoInfo(video: FeedVideo) {
  return (
    video.infos.find((info) => info.resolution.startsWith("720")) ??
    video.infos[0]
  );
}

/** 视频首选档位的宽高（用于给舞台预留比例）。 */
export function videoSize(video: FeedVideo) {
  const info = preferredVideoInfo(video);
  return toSize(info?.width, info?.height);
}

/** 媒体项的封面图 URL（视频取它的 `cover`）。 */
export function mediaThumbnail(item: MediaItem): string {
  if (item.kind === "image") return item.image.url;
  return item.video.cover?.url ?? "";
}

/* ---------------------------------------------------------------------------
 * 错落网格：封面比例
 *
 * # 官方形态
 *
 * 森空岛（以及小红书那类瀑布流）的卡片**不固定比例**：竖图占一列高、横图矮一块，
 * 一屏里高度参差不齐，视觉上才是「错落」。早期这里是硬编码 `aspect-[4/5]`，
 * 所有卡片一样高，看起来像规整表格。
 *
 * # 为什么要夹紧
 *
 * 服务端给的尺寸跨度极大：459×689 的竖图、4000×6000 的原图，也有 1920×1080
 * 的横图和极端长图（某些帖子是整张长截图）。直接按原始比例：
 * - 超长图会把那一列撑到几屏高，后面的卡片全被挤到很下面；
 * - 超宽图会缩成一条几像素的细缝，等于没有封面。
 *
 * 所以把宽高比（width / height）夹到 0.6 ~ 1.25：竖图最高 3:5，横图最扁 5:4。
 * 中间这段差异留给「错落感」，两端由夹紧兜住，任何一张图都不会主导版面。
 * ------------------------------------------------------------------------- */

/** 宽高比下限（最扁的横图）：1.25 ≈ 5:4。 */
const STORY_ASPECT_MAX = 1.25;
/** 宽高比上限（最长的竖图）：0.6 ≈ 3:5。 */
const STORY_ASPECT_MIN = 0.6;
/** 拿不到尺寸时的兜底比例（4:5 竖图，与旧行为一致）。 */
export const DEFAULT_COVER_ASPECT = 0.8;

/**
 * 卡片封面的展示宽高比（`width / height`），已夹紧到错落网格可接受的范围。
 *
 * 取图顺序与 `feedThumbnailUrl` 一致（`cover` → `imageList[0]`），视频帖取
 * 视频封面。全都拿不到尺寸时返回 `DEFAULT_COVER_ASPECT`。
 */
export function coverAspect(item: FeedItem): number {
  const image = item.cover ?? item.imageList[0] ?? item.videoList[0]?.cover;
  const { width, height } = image ? toSize(image.width, image.height) : { width: 0, height: 0 };
  if (width <= 0 || height <= 0) return DEFAULT_COVER_ASPECT;
  const ratio = width / height;
  return Math.min(STORY_ASPECT_MAX, Math.max(STORY_ASPECT_MIN, ratio));
}

