import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef } from "react";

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
 * 保证任何遗漏路径下缓存也不会无界增长。256MB 远高于正常浏览所需。
 */
const SMART_MAX_SIZE_MB = 256;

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
      maxSizeMB: this.config.mode === "smart" ? Infinity : this.config.maxSizeMB,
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
        const blob = new Blob([new Uint8Array(bytes)]);
        const url = URL.createObjectURL(blob);
        const byteSize = bytes.byteLength;
        this.evictFor(byteSize);
        this.cache.set(path, url);
        this.sizes.set(path, byteSize);
        this.totalSizeBytes += byteSize;
        this.touch(path);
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
        const blob = new Blob([new Uint8Array(bytes)]);
        const objectUrl = URL.createObjectURL(blob);
        const byteSize = bytes.byteLength;
        this.evictFor(byteSize);
        this.cache.set(url, objectUrl);
        this.sizes.set(url, byteSize);
        this.totalSizeBytes += byteSize;
        this.touch(url);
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
