import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef } from "react";
import { isBundledAssetPath } from "./assetPath";

export type CacheMode = "smart" | "manual";

interface CacheConfig {
  mode: CacheMode;
  maxEntries: number;
  maxSizeMB: number;
}

const SMART_MAX_ENTRIES = 100;
const DEFAULT_MANUAL_MAX_SIZE_MB = 100;

/**
 * 同时进行的 `download_image` 上限。
 *
 * 网格一屏可能挂几十张封面，全部同时 `invoke` 会让后端一次性起几十个
 * reqwest 请求 —— 既打满连接池（后面的图反而更慢），又让整批图「都在下载、
 * 一张都没出来」。排队后按挂载顺序依次下，先出来的先显示。
 */
const MAX_CONCURRENT_DOWNLOADS = 4;

/**
 * 加载失败后的冷却时间（ms）。
 *
 * 失败**不进永久黑名单**：地址可能是临时网络抖动，也可能是 auth_key 到期后
 * 重新打开拿到的同一个 URL 路径。冷却期内直接返回失败（不重新请求，避免
 * 滚动来回时对一张坏图反复打后端），冷却后允许重试。
 */
const FAILURE_COOLDOWN_MS = 30_000;

/** 本地文件路径缓存（URL → 已下载的本地路径），跨会话复用，避免反复 `download_image` IPC。 */
const LOCAL_PATH_CACHE_LIMIT = 2000;

/**
 * smart 模式的兜底字节上限。
 *
 * smart 模式靠「引用计数 + pin」驱动驱逐，条目数刻意不设硬上限——视图里正在用的
 * 图片不该因为条数到了就被踢掉再重新解码。但有一条必须兜底的路径：
 * 同一批图片同时用 `useImageRequest` 和 `usePinImages` 时，React 的卸载顺序是
 * 先 release、后 unpin；release 那一刻图片还是 pinned，于是既不会被 release 驱逐，
 * 也不会被 unpin 驱逐，只能永久留在内存里（blob URL 持有整张图片的二进制，
 * 不计入 JS 堆，只体现在 WebView renderer 进程上）。
 * `unpin()` 已补上驱逐调度，这里再给一个足够宽松的上限，
 * 保证任何遗漏路径下缓存也不会无界增长。
 *
 * ⚠️ 记账口径是**内存字节**（`accountedBytesOf`：解码位图 + 编码文件），不是文件大小。
 * 一张 580×871 的 JPEG 只有约 100KB，解码后却占 2MB —— 按文件大小记账时，
 * 256MB 的额度实际能放进 2500 张、真实内存 5GB，上限形同虚设。
 * 换算过来 256MB ≈ 126 张半屏封面，够铺满十几屏，正常浏览不会触发频繁重解码。
 */
const SMART_MAX_SIZE_MB = 256;

/** 解码后位图每像素的字节数（RGBA8888；WebView 不做 16 位/调色板存储）。 */
const BYTES_PER_PIXEL = 4;

/**
 * 尺寸解析的健全性上限。
 *
 * 只有**读错字节**才可能超过它（真图不会有 10 万像素宽的边）。头解析是纯字节
 * 运算，没有校验和；一条坏数据若被当成 10000×10000，就会凭空记入 400MB 并
 * 把我们自己的缓存全踢光。超过就当作解析失败（退化成只记文件大小）。
 */
const MAX_PLAUSIBLE_SIDE = 100_000;

/**
 * 像素数闸门。
 *
 * 必须**小于** `SMART_MAX_SIZE_MB` 换算出的字节数，否则一条「合法」的巨型图
 * （比如解析错成 20000×10000 = 800MB）会在 `evictFor` 里先踢光所有条目、自己
 * 再超额插入 —— 之后每登记一张图都要重演一遍，缓存直接被打成永远只有一条。
 * 40MP（≈160MB 位图）足以覆盖 8K 截图与旗舰手机原图；超过它更可能是解析错了，
 * 此时退回只记编码字节（少记）远比记成 800MB（打崩额度）安全。
 */
const MAX_PLAUSIBLE_PIXELS = 40_000_000;

interface ImageDimensions {
  width: number;
  height: number;
}

/**
 * 从图片**文件头**读出像素尺寸，不解码像素。
 *
 * # 为什么不在 `cacheManager` 里 decode 一次
 *
 * 「记账要的是尺寸」和「显示要的是解码」是两件事。为了拿尺寸去 `decode()`
 * 等于给每张图强加一次解码：预热（`prefetch`）本意只是让磁盘有货、从不保证
 * 上屏，强解码会把它变成「预加载一整屏位图」，反而制造内存峰值。
 * 而 JPEG / PNG / GIF / WebP / BMP 的尺寸都写在头部固定偏移上，
 * 读几个字节即可 —— 拿到的是**精确值**，成本是微秒级。
 *
 * 解析不出来（未知格式、头部损坏、被截断）时返回 `null`，调用方退化成
 * 只按文件大小记账 —— 宁可少记，也不要瞎猜一个数字去打乱 LRU。
 */
function readImageDimensions(bytes: Uint8Array): ImageDimensions | null {
  const total = bytes.byteLength;
  if (total < 16) return null;
  try {
    const view = new DataView(bytes.buffer, bytes.byteOffset, total);

    // PNG：89 50 4E 47 0D 0A 1A 0A，随后 IHDR 的宽高（大端 u32）
    if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
      if (total < 24) return null;
      return { width: view.getUint32(16, false), height: view.getUint32(20, false) };
    }
    // GIF："GIF87a" / "GIF89a"，逻辑屏宽高（小端 u16）
    if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) {
      if (total < 10) return null;
      return { width: view.getUint16(6, true), height: view.getUint16(8, true) };
    }
    // BMP："BM"，宽高为有符号 32 位；高度为负表示自上而下存储
    if (bytes[0] === 0x42 && bytes[1] === 0x4d) {
      if (total < 26) return null;
      return {
        width: Math.abs(view.getInt32(18, true)),
        height: Math.abs(view.getInt32(22, true)),
      };
    }
    // WebP："RIFF" + 文件长度 + "WEBP"
    if (
      bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
      bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
    ) {
      return readWebpDimensions(view, bytes, total);
    }
    // JPEG：FF D8 开头，尺寸在 SOF 段里
    if (bytes[0] === 0xff && bytes[1] === 0xd8) {
      return readJpegDimensions(view, total);
    }
    return null;
  } catch {
    // 截断的头部会让 DataView 抛 RangeError：当作解析失败即可
    return null;
  }
}

/** WebP 三种子格式（有损 VP8 / 无损 VP8L / 扩展 VP8X）的尺寸位置各不同。 */
function readWebpDimensions(
  view: DataView,
  bytes: Uint8Array,
  total: number,
): ImageDimensions | null {
  if (total < 30) return null;
  const fourCC = String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15]);

  // VP8X：扩展格式，画布尺寸为 24 位小端的「边长 − 1」
  if (fourCC === "VP8X") {
    return {
      width: (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16)) + 1,
      height: (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16)) + 1,
    };
  }
  // VP8L：签名 0x2F 之后 4 字节里有 14 位宽 + 14 位高（均为「边长 − 1」）
  if (fourCC === "VP8L") {
    if (total < 25) return null;
    const bits = view.getUint32(21, true);
    return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
  }
  // VP8 ：3 字节 frame tag + 3 字节 start code（9D 01 2A）+ 两个 14 位宽高
  if (fourCC === "VP8 ") {
    if (bytes[23] !== 0x9d || bytes[24] !== 0x01 || bytes[25] !== 0x2a) return null;
    return {
      width: view.getUint16(26, true) & 0x3fff,
      height: view.getUint16(28, true) & 0x3fff,
    };
  }
  return null;
}

/**
 * JPEG 的尺寸藏在 SOF 段里，得顺着段链跳过去。
 *
 * 段格式：`FF <marker> <长度 u16 含自身 2 字节> <负载>`。SOF 负载为
 * `精度(1) 高(2) 宽(2) …`。0xC4/0xC8/0xCC 虽然落在 0xC0-0xCF 区间却不是 SOF
 * （分别是 DHT / JPG / DAC），必须排除。
 */
function readJpegDimensions(view: DataView, total: number): ImageDimensions | null {
  let offset = 2;
  while (offset + 4 <= total) {
    if (view.getUint8(offset) !== 0xff) {
      offset += 1; // 段间填充字节，继续找下一个标记
      continue;
    }
    let cursor = offset + 1;
    let marker = view.getUint8(cursor);
    // 0xFF 可以重复出现（填充），一路跳过
    while (marker === 0xff && cursor + 1 < total) {
      cursor += 1;
      marker = view.getUint8(cursor);
    }
    offset = cursor + 1;
    // 无负载标记：SOI / EOI / TEM / RSTn
    if (marker === 0xd8 || marker === 0xd9 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      continue;
    }
    if (offset + 2 > total) return null;
    const segmentLength = view.getUint16(offset, false);
    if (segmentLength < 2 || offset + segmentLength > total) return null;
    const isSof =
      marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isSof) {
      if (segmentLength < 7) return null;
      return {
        width: view.getUint16(offset + 5, false),
        height: view.getUint16(offset + 3, false),
      };
    }
    offset += segmentLength;
  }
  return null;
}

/** 尺寸 → 位图字节数。拿不到可信尺寸时返回 0（退化成只记文件大小）。 */
function decodedBytesOf(dimensions: ImageDimensions | null): number {
  if (!dimensions) return 0;
  const { width, height } = dimensions;
  if (!Number.isFinite(width) || !Number.isFinite(height)) return 0;
  if (width <= 0 || height <= 0) return 0;
  if (width > MAX_PLAUSIBLE_SIDE || height > MAX_PLAUSIBLE_SIDE) return 0;
  if (width * height > MAX_PLAUSIBLE_PIXELS) return 0;
  return width * height * BYTES_PER_PIXEL;
}

/**
 * 一条缓存条目实际占多少内存。
 *
 * 两种字节都要算：
 * - **编码字节**：`blob:` URL 是拿 `ArrayBuffer` 现建的，整份文件就攥在内存里；
 * - **解码字节**：`<img src="blob:…">` 上屏时，WebView 会另存一份 `宽 × 高 × 4`
 *   的位图，这是真正的大头（半屏封面 ~100KB → ~2MB，差 20 倍）。
 *
 * 两者都随驱逐一起释放，所以都该计入额度。解析不出尺寸时只记编码字节 ——
 * 宁可少记，也不要瞎猜一个数字去打乱 LRU。
 */
function accountedBytesOf(bytes: Uint8Array): number {
  const encoded = bytes.byteLength;
  const decoded = decodedBytesOf(readImageDimensions(bytes));
  return decoded > 0 ? decoded + encoded : encoded;
}

class ImageCacheManager {
  private cache = new Map<string, string>();
  private sizes = new Map<string, number>();
  private accessOrder: string[] = [];
  private refCounts = new Map<string, number>();
  private pinned = new Set<string>();
  private loading = new Map<string, Promise<string>>();
  private evictionTimers = new Map<string, ReturnType<typeof setTimeout>>();

  /**
   * URL → 本地文件路径。
   *
   * 后端 `download_image` 命中磁盘缓存时也只是一次 IPC 往返 + 一次路径拼接；
   * 但**每次挂载都问一遍**在瀑布流里是几十次调用。记住「这个 URL 已经落到
   * 哪个文件」之后，后续直接 `read_image_file`，少一次跨进程往返。
   *
   * 只在**下载成功**后写入：`download_image` 会因 URL 里的 `filename`
   * 命中旧文件，但我们关心的是「这次拿到的路径」，不是自己拼一条。
   */
  private localPaths = new Map<string, string>();

  /**
   * 最近失败的 URL → 失败时刻。
   *
   * 见 `FAILURE_COOLDOWN_MS`：冷却期内不再打后端，但会正常抛错让 UI 显示占位。
   */
  private failures = new Map<string, number>();

  /** 下载队列（并发上限 `MAX_CONCURRENT_DOWNLOADS`） */
  private downloadQueue: Array<() => void> = [];
  private activeDownloads = 0;

  private config: CacheConfig = {
    mode: "smart",
    maxEntries: SMART_MAX_ENTRIES,
    maxSizeMB: DEFAULT_MANUAL_MAX_SIZE_MB,
  };

  private totalSizeBytes = 0;

  private cacheDirPromise: Promise<string> | null = null;

  private getCacheDir(): Promise<string> {
    if (!this.cacheDirPromise) {
      this.cacheDirPromise = invoke<string>("get_image_cache_dir").catch((e) => {
        console.error("[imageCache] Failed to get cache dir:", e);
        this.cacheDirPromise = null;
        throw e;
      });
    }
    return this.cacheDirPromise;
  }

  /** 供需要直接调用 `download_image` 的模块复用同一份缓存目录解析结果。 */
  getCacheDirPath(): Promise<string> {
    return this.getCacheDir();
  }

  configure(cfg: Partial<CacheConfig>) {
    if (cfg.mode !== undefined) this.config.mode = cfg.mode;
    if (cfg.maxEntries !== undefined) this.config.maxEntries = cfg.maxEntries;
    if (cfg.maxSizeMB !== undefined) this.config.maxSizeMB = cfg.maxSizeMB;
  }

  getConfig(): CacheConfig {
    return { ...this.config };
  }

  getStats() {
    return {
      entries: this.cache.size,
      totalSizeMB: Math.round((this.totalSizeBytes / (1024 * 1024)) * 100) / 100,
      maxEntries: this.config.mode === "smart" ? Infinity : this.config.maxEntries,
      maxSizeMB: this.config.mode === "smart" ? SMART_MAX_SIZE_MB : this.config.maxSizeMB,
    };
  }

  getEntries() {
    return this.accessOrder
      .filter((path) => this.cache.has(path))
      .map((path) => ({
        path,
        sizeKB: Math.round(((this.sizes.get(path) ?? 0) / 1024) * 10) / 10,
        pinned: this.pinned.has(path),
        refCount: this.refCounts.get(path) ?? 0,
      })).reverse();
  }

  /**
   * 把「文件字节 + blob URL」登记进缓存，并按**位图尺寸**记账。
   *
   * 记账用 `accountedBytesOf`（解码后像素字节 + 编码字节），不是文件大小：
   * 浏览器/WebView 持有的是解码后的位图，一次 `img.src = blob:` 之后内存里
   * 躺着的是 `宽 × 高 × 4` 字节。按文件大小记账会少算一个数量级
   * （半屏封面 ~100KB 文件 / ~2MB 位图），`SMART_MAX_SIZE_MB` 就既拦不住
   * 内存增长，也解释不了开发者面板里那个「才几十 MB」的假数字。
   */
  private store(path: string, url: string, bytes: Uint8Array) {
    // 正常情况下走不到重复登记（`load`/`loadRemote` 先查 `cache`、再靠 `loading` 去重），
    // 但 `totalSizeBytes` 现在就是内存上限的唯一依据，累加错了会让额度凭空膨胀，
    // 所以这里把旧条目先摘干净，宁可多算一次删除也不要多算一次加入。
    const previous = this.sizes.get(path);
    if (previous !== undefined) this.totalSizeBytes -= previous;

    const accounted = accountedBytesOf(bytes);
    this.evictFor(accounted);
    this.cache.set(path, url);
    this.sizes.set(path, accounted);
    this.totalSizeBytes += accounted;
    this.touch(path);
  }

  private getEffectiveMaxEntries(): number {
    return this.config.mode === "smart" ? Infinity : this.config.maxEntries;
  }

  private getEffectiveMaxSizeBytes(): number {
    return this.config.mode === "smart"
      ? SMART_MAX_SIZE_MB * 1024 * 1024
      : this.config.maxSizeMB * 1024 * 1024;
  }

  async load(path: string): Promise<string> {
    if (!path) return "";
    if (path.startsWith("blob:") || path.startsWith("data:")) {
      return path;
    }
    // Web 公共目录（`public/` 打包后的 `/assets/...`、`/games/...`）直接由浏览器按 URL 加载，
    // 不走 `read_image_file` 本地磁盘 IPC（传 Web 路径给后端也读不到文件）。
    // 注意不能用「以 `/` 开头」一刀切：Android / Linux 上后端返回的本地图片是
    // 设备绝对路径（`/data/user/0/...`、`/home/...`），必须走读盘 IPC。
    if (isBundledAssetPath(path)) {
      return path;
    }
    if (path.startsWith("http://") || path.startsWith("https://")) {
      return this.loadRemote(path);
    }

    const hit = this.cache.get(path);
    if (hit) {
      this.cancelEviction(path);
      this.touch(path);
      return hit;
    }

    const inflight = this.loading.get(path);
    if (inflight) return inflight;

    const promise = invoke<ArrayBuffer>("read_image_file", { path })
      .then((bytes) => {
        const buffer = new Uint8Array(bytes);
        const url = URL.createObjectURL(new Blob([buffer]));
        this.store(path, url, buffer);
        return url;
      })
      .finally(() => this.loading.delete(path));

    this.loading.set(path, promise);
    return promise;
  }

  /**
   * 按需下载远程图片到本地缓存，返回 blob URL。
   * 已缓存则直接读取本地文件，未缓存则先调用后端 download_image。
   */
  private async loadRemote(url: string): Promise<string> {
    const hit = this.cache.get(url);
    if (hit) {
      this.cancelEviction(url);
      this.touch(url);
      return hit;
    }

    const inflight = this.loading.get(url);
    if (inflight) return inflight;

    // 冷却期内直接失败：不重新请求，避免滚动来回时对一张坏图反复打后端
    const failedAt = this.failures.get(url);
    if (failedAt !== undefined && Date.now() - failedAt < FAILURE_COOLDOWN_MS) {
      throw new Error(`image load failed recently: ${url}`);
    }

    const promise = this.enqueueDownload(url)
      .then(async (localPath) => {
        const bytes = await invoke<ArrayBuffer>("read_image_file", { path: localPath });
        const buffer = new Uint8Array(bytes);
        const objectUrl = URL.createObjectURL(new Blob([buffer]));
        this.store(url, objectUrl, buffer);
        return objectUrl;
      })
      .catch((error: unknown) => {
        this.failures.set(url, Date.now());
        throw error;
      })
      .finally(() => this.loading.delete(url));

    this.loading.set(url, promise);
    return promise;
  }

  /**
   * 排队执行 `download_image`，拿到本地文件路径。
   *
   * 已经有 `localPaths` 记录时跳过下载 IPC，直接返回上次的路径
   * （`read_image_file` 若发现文件已不在，会在下一次由 `evictLocalPath` 清掉）。
   */
  private enqueueDownload(url: string): Promise<string> {
    const cachedPath = this.localPaths.get(url);
    if (cachedPath) return Promise.resolve(cachedPath);

    return new Promise<string>((resolve, reject) => {
      const run = () => {
        this.activeDownloads += 1;
        void (async () => {
          try {
            const cacheDir = await this.getCacheDir();
            const localPath = await invoke<string>("download_image", {
              url,
              cacheDir,
              subDir: "",
            });
            this.rememberLocalPath(url, localPath);
            this.failures.delete(url);
            resolve(localPath);
          } catch (error) {
            reject(error);
          } finally {
            this.activeDownloads -= 1;
            const next = this.downloadQueue.shift();
            if (next) next();
          }
        })();
      };

      if (this.activeDownloads < MAX_CONCURRENT_DOWNLOADS) run();
      else this.downloadQueue.push(run);
    });
  }

  /** 记录 URL → 本地路径（带容量上限，超了丢最旧的一半，避免无界增长）。 */
  private rememberLocalPath(url: string, localPath: string) {
    if (!localPath) return;
    this.localPaths.delete(url);
    this.localPaths.set(url, localPath);
    if (this.localPaths.size > LOCAL_PATH_CACHE_LIMIT) {
      // Map 按插入序迭代：删最早的 1/4，摊还掉频繁重建
      const drop = Math.floor(LOCAL_PATH_CACHE_LIMIT / 4);
      let removed = 0;
      for (const key of this.localPaths.keys()) {
        if (removed >= drop) break;
        this.localPaths.delete(key);
        removed += 1;
      }
    }
  }

  /**
   * 预热：把还没进内存缓存的地址排进下载队列。
   *
   * 网格滚动时提前取下一屏的封面 —— 用户滑到时图已经落盘、甚至已经在内存里，
   * 不会出现「一屏空白等加载」。
   *
   * **不持有引用**（不 `request`）：预热只是让磁盘/内存缓存有货，图片滚出
   * 视野后照常按 LRU 驱逐。失败静默忽略 —— 预热永远不该影响页面状态。
   */
  prefetch(urls: Array<string | undefined | null>) {
    const seen = new Set<string>();
    for (const url of urls) {
      if (!url || seen.has(url)) continue;
      seen.add(url);
      if (this.cache.has(url) || this.loading.has(url)) continue;

      const failedAt = this.failures.get(url);
      if (failedAt !== undefined && Date.now() - failedAt < FAILURE_COOLDOWN_MS) {
        continue;
      }

      // 走同一条 load 路径：队列、去重、失败冷却都复用，只是不 retry
      void this.load(url).catch(() => {
        /* 预热失败无所谓：真正要用时 `load` 会再试一次（冷却期除外） */
      });
    }
  }

  /**
   * 该地址是否已经在内存里（同步判断）。
   *
   * UI 用它决定要不要立刻画「加载中」——已经缓存好的图不该闪一下占位。
   */
  isCached(path: string): boolean {
    return this.cache.has(path);
  }

  /**
   * 同步取出已在内存里的 blob URL（没有就 `undefined`）。
   *
   * 与 [`isCached`] 的区别：那个只回答「在不在」，这个把 URL 一并给出来，
   * 让 UI 能在**首次渲染之前**就把图放上去。
   *
   * ⚠️ 这正是「从详情返回帖子流后先白一帧」的解法：页面级 `currentView`
   * 会卸载首页，返回时虚拟窗口内的缩略图都是新实例，状态全为零 —— 若只会在
   * `useEffect` 里问缓存，effect 在首次绘制**之后**才跑，占位块已经上屏了。
   * 用这个做 `useState` 的惰性初值，命中时第一帧画的就是真图。
   *
   * 顺带 `cancelEviction` + `touch`：马上要显示的条目不该正等着被回收，
   * 也该算作最近使用。两者都是幂等的，重复调用无害。
   */
  peek(path: string): string | undefined {
    const hit = this.cache.get(path);
    if (!hit) return undefined;
    this.cancelEviction(path);
    this.touch(path);
    return hit;
  }

  /** 当前在途的下载/读取数量（开发者面板与调试用）。 */
  getPendingCount(): number {
    return this.loading.size;
  }

  request(paths: string[]) {
    for (const p of paths) {
      if (!p) continue;
      const prev = this.refCounts.get(p) ?? 0;
      this.refCounts.set(p, prev + 1);
      if (prev === 0) this.cancelEviction(p);
      this.touch(p);
    }
  }

  release(paths: string[]) {
    for (const p of paths) {
      if (!p) continue;
      const n = this.refCounts.get(p) ?? 0;
      if (n === 1) {
        this.refCounts.delete(p);
        if (this.cache.has(p) && !this.pinned.has(p)) {
          this.scheduleEviction(p);
        }
      } else if (n > 1) {
        this.refCounts.set(p, n - 1);
      }
    }
  }

  pin(paths: string[]) {
    for (const p of paths) {
      if (!p) continue;
      this.pinned.add(p);
      this.cancelEviction(p);
    }
  }

  /**
   * 把**当前所有还被引用的条目**一并临时受保护，返回这一次**由本方法按住**
   * 的路径（调用方必须把它们原样交给 `unpin`）。
   *
   * 只给一个场景用：离开首页内容流、整屏切到详情时（`media-feed.tsx` 的
   * `pushView`）。那一刻首页及其虚拟窗口卸载，已挂载缩略图 `release`，引用
   * 归零的条目会在 20 秒后被 `scheduleEviction` 回收 —— 用户读一篇长帖
   * 通常远超 20 秒，退出时眼前这些封面早已被回收，于是回来的第一屏是
   * 一片空块、再一张张重新下载，「像卡了一下」正是这么来的。
   *
   * 「还被引用」等于「就在视口附近」（见 `RemoteThumb` 的可见性绑引用），
   * 因此按住的就是用户马上要回来看的那十几张，代价约 20 来 MB，远小于
   * `SMART_MAX_SIZE_MB`。
   *
   * ⚠️ 跳过**本来就被别人 pin 着**的条目：`pinned` 是 `Set` 不是计数器，
   * 若连别人按住的也收进来，后面的 `unpin` 就会把头像、卡面这些本该常驻的
   * 图片错误放开。只动自己按下的，才与 `Set` 语义相容。
   */
  holdReferenced(): string[] {
    const held: string[] = [];
    for (const p of this.refCounts.keys()) {
      if (this.pinned.has(p)) continue;
      this.pinned.add(p);
      this.cancelEviction(p);
      held.push(p);
    }
    return held;
  }

  unpin(paths: string[]) {
    for (const p of paths) {
      if (!p) continue;
      this.pinned.delete(p);
      // 卸载顺序是「先 release、后 unpin」：release 那一刻图片还 pin 着，不会被驱逐；
      // 到 unpin 这一刻它已经既没引用也没 pin，再不补一次调度就永远留在内存里了。
      if (this.cache.has(p) && (this.refCounts.get(p) ?? 0) === 0) {
        this.scheduleEviction(p);
      }
    }
  }

  /**
   * 这张图是不是「马上就要被看到」：被 pin 着，或正被某个缩略图引用。
   *
   * 给 `RemoteThumb` 的首次渲染用，决定**能不能在第一帧就画出来**。不能只看
   * [`isCached`] —— 缓存里可能躺着几十张早已滚出视口的图，让它们一起上屏会把
   * 解码后的位图全留在内存里，正是 `RemoteThumb` 费劲在 400px 外卸载 `<img>`
   * 要避免的事。而 pin / 引用只覆盖到视口缓冲带内那十几张，碰巧就是用户从详情
   * 返回时眼前的那一屏。
   *
   * 与 [`isProtected`] 判据相同，区别只在这一个对外：那个服务于驱逐决策，
   * 这个是给 UI 问「能不能直接画」。
   */
  isHeld(path: string): boolean {
    return this.pinned.has(path) || (this.refCounts.get(path) ?? 0) > 0;
  }

  private cancelEviction(path: string) {
    const timer = this.evictionTimers.get(path);
    if (timer !== undefined) {
      clearTimeout(timer);
      this.evictionTimers.delete(path);
    }
  }

  private scheduleEviction(path: string) {
    if (this.config.mode === "manual") return;
    this.cancelEviction(path);
    const timer = setTimeout(() => {
      this.evictionTimers.delete(path);
      const url = this.cache.get(path);
      const byteSize = this.sizes.get(path) ?? 0;
      if (url) URL.revokeObjectURL(url);
      this.cache.delete(path);
      this.sizes.delete(path);
      this.totalSizeBytes -= byteSize;
      const idx = this.accessOrder.indexOf(path);
      if (idx !== -1) this.accessOrder.splice(idx, 1);
    }, 20000);
    this.evictionTimers.set(path, timer);
  }

  private isProtected(path: string) {
    return this.pinned.has(path) || (this.refCounts.get(path) ?? 0) > 0;
  }

  private touch(path: string) {
    const idx = this.accessOrder.indexOf(path);
    if (idx !== -1) this.accessOrder.splice(idx, 1);
    this.accessOrder.push(path);
  }

  /**
   * 驱逐一个最久未使用的条目。
   *
   * @returns 是否真的驱逐成功。smart 模式下条目可能全部被 pin / 引用保护，
   *          此时返回 false —— 调用方必须据此收手，否则 `evictFor` 的 while
   *          会因为「驱逐不动」而空转成死循环，把界面卡死。
   */
  private evictOne(): boolean {
    if (this.accessOrder.length === 0) return false;
    let scanned = 0;
    while (scanned < this.accessOrder.length) {
      const oldest = this.accessOrder.shift();
      if (!oldest) break;
      if (this.config.mode === "smart" && this.isProtected(oldest)) {
        this.accessOrder.push(oldest);
        scanned++;
        continue;
      }
      this.cancelEviction(oldest);
      const url = this.cache.get(oldest);
      const byteSize = this.sizes.get(oldest) ?? 0;
      if (url) URL.revokeObjectURL(url);
      this.cache.delete(oldest);
      this.sizes.delete(oldest);
      this.totalSizeBytes -= byteSize;
      return true;
    }
    return false;
  }

  private evictFor(incomingSize: number) {
    const maxEntries = this.getEffectiveMaxEntries();
    const maxBytes = this.getEffectiveMaxSizeBytes();

    while (
      this.cache.size > 0 &&
      (this.cache.size >= maxEntries || this.totalSizeBytes + incomingSize > maxBytes)
    ) {
      // 没有任何条目可驱逐（全部被 pin / 仍被引用）时立即收手。
      if (!this.evictOne()) break;
    }
  }

  async loadMultiple(paths: string[]): Promise<string[]> {
    return Promise.all(paths.map((p) => this.load(p)));
  }

  evictInactive() {
    for (const [path] of this.evictionTimers) {
      this.cancelEviction(path);
    }
    for (const path of [...this.accessOrder]) {
      if (this.isProtected(path)) continue;
      const url = this.cache.get(path);
      const byteSize = this.sizes.get(path) ?? 0;
      if (url) URL.revokeObjectURL(url);
      this.cache.delete(path);
      this.sizes.delete(path);
      this.totalSizeBytes -= byteSize;
    }
    this.accessOrder = this.accessOrder.filter((p) => this.cache.has(p));
  }
}

export const cacheManager = new ImageCacheManager();

export function useImageRequest(paths: string[], deps: unknown[] = []) {
  const prevRef = useRef<string[]>([]);

  useEffect(() => {
    const prev = prevRef.current;
    const toRelease = prev.filter((p) => !paths.includes(p));
    const toRequest = paths.filter((p) => !prev.includes(p));
    if (toRelease.length) cacheManager.release(toRelease);
    if (toRequest.length) cacheManager.request(toRequest);
    prevRef.current = paths;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  useEffect(() => {
    return () => {
      const last = prevRef.current;
      if (last.length) cacheManager.release(last);
    };
  }, []);
}

export function usePinImages(paths: string[]) {
  useEffect(() => {
    if (paths.length) cacheManager.pin(paths);
    return () => {
      if (paths.length) cacheManager.unpin(paths);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paths.join(",")]);
}

/** 批量下载远程图片到本地缓存的默认并发上限。 */
const DEFAULT_BATCH_DOWNLOAD_CONCURRENCY = 6;

export interface BatchDownloadRequest {
  id: string;
  url: string;
}

export interface BatchDownloadOptions {
  /** 缓存子目录（如 `item_icons`） */
  subDir?: string;
  /** 并发上限，默认 6 */
  concurrency?: number;
  /** 取消检查：返回 true 时不再启动新的下载 */
  isCancelled?: () => boolean;
}

/**
 * 以限流并发的方式把多张远程图片下载到本地缓存，返回 `id → 本地路径`。
 *
 * 单张失败不会中断整批（`Promise.allSettled` 语义），失败的条目直接不出现在结果里，
 * 由调用方决定是否重试。
 */
export async function downloadImagesToCache(
  requests: BatchDownloadRequest[],
  options: BatchDownloadOptions = {},
): Promise<Record<string, string>> {
  const results: Record<string, string> = {};
  if (requests.length === 0) return results;

  const concurrency = Math.max(
    1,
    Math.min(options.concurrency ?? DEFAULT_BATCH_DOWNLOAD_CONCURRENCY, requests.length),
  );
  const subDir = options.subDir ?? "";
  const isCancelled = options.isCancelled ?? (() => false);

  let cacheDir: string;
  try {
    cacheDir = await cacheManager.getCacheDirPath();
  } catch {
    return results;
  }

  let cursor = 0;
  const worker = async () => {
    while (true) {
      if (isCancelled()) return;
      const index = cursor++;
      if (index >= requests.length) return;
      const { id, url } = requests[index];
      try {
        const localPath = await invoke<string>("download_image", {
          url,
          cacheDir,
          subDir,
        });
        results[id] = localPath;
      } catch {
        // 单张失败：跳过，不影响其他条目
      }
    }
  };

  await Promise.allSettled(
    Array.from({ length: concurrency }, () => worker()),
  );
  return results;
}
