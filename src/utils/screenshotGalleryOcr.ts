import { logError } from "@/utils/logger";
import { getConfig, setConfig } from "@/utils/configService";
import {
  initializeScreenshotOcr,
  recognizeEndfieldScreenshots,
  type EndfieldScreenshot,
  type ScreenshotOcrSource,
} from "@/utils/screenshotGalleryService";

/**
 * 索引缓存的存储键。
 *
 * 版本号跟着**识别算法的输出语义**走：v3 改成「UID + 最近昵称」的新解析
 * 规则后，v2 缓存里存的是旧规则的结果（大量 uid 为 null），必须整体作废
 * 重新识别，否则用户升级后看到的还是空筛选列表。
 */
const INDEX_STORAGE_KEY = "endprotocol:endfield-screenshot-index:ppocrv5-v3";

/** OCR 总开关的配置键（默认关闭）。 */
export const OCR_ENABLED_CONFIG_KEY = "screenshot_ocr_enabled";

/**
 * 每次批量识别的张数。
 *
 * 与后端会话池上限（`MAX_OCR_SESSIONS` = 8）同量级：大于它没有额外并行度，
 * 只会让一次 IPC 的等待时间变长、进度更久不更新；小于它则用不满会话池。
 */
const BATCH_SIZE = 8;

/** 按固定大小切块。 */
function chunked<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let index = 0; index < items.length; index += size) {
    chunks.push(items.slice(index, index + size));
  }
  return chunks;
}

let indexQueue: Promise<void> = Promise.resolve();

/**
 * 索引轮次号。
 *
 * 用户可以在识别进行到一半时关掉开关。关掉只表示「不要再扫新的」，**已经
 * 认出来的结果必须留着**——否则关一下再开就要从头重扫几十张图。
 *
 * 所以取消不再是「作废这一轮」，而是「让这一轮尽快收尾并把进度落盘」：
 * 每次取消递增轮次号，正在跑的那一轮发现号变了，就停止后续分块、把已有的
 * 条目写回缓存再返回。
 */
let indexEpoch = 0;

export interface ScreenshotOcrEntry {
  modifiedAt: number | null;
  sizeBytes: number;
  uid: string | null;
  nickname: string | null;
  /** 命中来源，仅用于诊断展示。 */
  source?: ScreenshotOcrSource;
}

export interface ScreenshotOcrIndex {
  entries: Record<string, ScreenshotOcrEntry>;
  failedCount: number;
}

function isScreenshotOcrEntry(value: unknown): value is ScreenshotOcrEntry {
  if (!value || typeof value !== "object") return false;
  const entry = value as Record<string, unknown>;
  return (
    (entry.modifiedAt === null || typeof entry.modifiedAt === "number") &&
    typeof entry.sizeBytes === "number" &&
    (entry.uid === null || typeof entry.uid === "string") &&
    (entry.nickname === null || typeof entry.nickname === "string")
  );
}

function readStoredIndex(): Record<string, ScreenshotOcrEntry> {
  try {
    const raw = localStorage.getItem(INDEX_STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};

    return Object.fromEntries(
      Object.entries(parsed).filter((entry): entry is [string, ScreenshotOcrEntry] =>
        isScreenshotOcrEntry(entry[1]),
      ),
    );
  } catch (error) {
    logError("Failed to read screenshot OCR index", error, "ScreenshotGallery");
    return {};
  }
}

function saveStoredIndex(entries: Record<string, ScreenshotOcrEntry>): void {
  try {
    localStorage.setItem(INDEX_STORAGE_KEY, JSON.stringify(entries));
  } catch (error) {
    logError("Failed to save screenshot OCR index", error, "ScreenshotGallery");
  }
}

/** 读取本地缓存的索引（同步、不发请求），用于 OCR 关闭时展示已有结果。 */
export function readScreenshotOcrIndex(): Record<string, ScreenshotOcrEntry> {
  return readStoredIndex();
}

/**
 * 请求停止当前这一轮识别。
 *
 * **不清除已有结果**——正在跑的那一轮会把已经认出来的条目落盘后再退出，
 * 之后开关关闭期间筛选仍然可用（读缓存），重新打开时只补扫新增/变更的图。
 */
export function cancelScreenshotOcrIndex(): void {
  indexEpoch += 1;
}

/**
 * 彻底丢弃识别结果。
 *
 * 只在用户明确要「重新识别」时使用；关闭开关**不走**这里（那会丢掉进度）。
 */
export function resetScreenshotOcrIndex(): void {
  indexEpoch += 1;
  try {
    localStorage.removeItem(INDEX_STORAGE_KEY);
  } catch (error) {
    logError("Failed to reset screenshot OCR index", error, "ScreenshotGallery");
  }
}

/** 读取 OCR 开关；缺省值必须是 `false`（默认关闭）。 */
export async function getScreenshotOcrEnabled(): Promise<boolean> {
  const value = await getConfig<boolean>(OCR_ENABLED_CONFIG_KEY);
  return value === true;
}

/** 持久化 OCR 开关。 */
export async function setScreenshotOcrEnabled(enabled: boolean): Promise<void> {
  await setConfig(OCR_ENABLED_CONFIG_KEY, enabled);
}

/**
 * 计算哪些截图还没有可用的识别结果（需要扫描）。
 *
 * 供调用方在**进入忙碌态之前**判断：全部命中缓存时直接回填缓存即可，
 * 不要把进度条点亮一帧再熄灭 —— 那正是「切换开关时进度条闪一下」的根源。
 */
export function computeScreenshotOcrPending(
  screenshots: EndfieldScreenshot[],
): EndfieldScreenshot[] {
  const stored = readStoredIndex();
  return screenshots.filter(
    (screenshot) => !isScreenshotOcrEntryFresh(stored[screenshot.name], screenshot),
  );
}

/**
 * 缓存的识别结果是否仍然适用于这张截图（文件没被改过）。
 *
 * 文件名 + 修改时间 + 大小三者一致才认为可复用：改名、重新截图都会让
 * 修改时间/大小变化，从而触发重扫。
 */
function isScreenshotOcrEntryFresh(
  cached: ScreenshotOcrEntry | undefined,
  screenshot: EndfieldScreenshot,
): boolean {
  if (!cached || screenshot.modifiedAt === null) return false;
  return (
    cached.modifiedAt === screenshot.modifiedAt &&
    cached.sizeBytes === screenshot.sizeBytes
  );
}

async function buildScreenshotIndex(
  screenshots: EndfieldScreenshot[],
  onProgress: (completed: number, total: number) => void,
  onEntries?: (entries: Record<string, ScreenshotOcrEntry>) => void,
): Promise<ScreenshotOcrIndex> {
  const epoch = indexEpoch;
  const cancelled = () => epoch !== indexEpoch;
  const stored = readStoredIndex();
  const entries: Record<string, ScreenshotOcrEntry> = {};
  const pending: EndfieldScreenshot[] = [];

  for (const screenshot of screenshots) {
    const cached = stored[screenshot.name];
    if (isScreenshotOcrEntryFresh(cached, screenshot) && cached) {
      entries[screenshot.name] = cached;
    } else {
      pending.push(screenshot);
    }
  }

  // 先把手里的缓存结果交出去：用户不该为了看图库里有谁而等整批跑完。
  onEntries?.({ ...entries });

  let failedCount = 0;
  if (pending.length > 0) {
    // 模型下载/初始化只发生一次，之后每张图都只是本地推理。
    await initializeScreenshotOcr();
    if (cancelled()) {
      // 初始化期间就被关掉了：不做任何推理，已有的缓存照常保留。
      return { entries, failedCount };
    }

    // 分块批量识别：后端会话池能同时吃下整块，块内并行、块间仍然顺序，
    // 这样每块结束后都能把进度和中间结果交出去，界面不会长时间没响应。
    let completed = 0;
    const total = screenshots.length;
    for (const chunk of chunked(pending, BATCH_SIZE)) {
      // 用户中途关掉 OCR：停止后续分块，但**保留已经认出来的结果**。
      if (cancelled()) break;

      try {
        const results = await recognizeEndfieldScreenshots(
          chunk.map((screenshot) => screenshot.name),
        );
        const byName = new Map(chunk.map((screenshot) => [screenshot.name, screenshot]));
        for (const result of results) {
          const screenshot = byName.get(result.fileName);
          if (!screenshot) continue;
          if (result.error) {
            failedCount += 1;
            continue;
          }
          entries[result.fileName] = {
            modifiedAt: screenshot.modifiedAt,
            sizeBytes: screenshot.sizeBytes,
            uid: result.uid,
            nickname: result.nickname,
            source: result.source,
          };
        }
      } catch {
        // 整批失败（IPC/目录问题）：这一块全部计为失败，继续下一块，
        // 而不是让一次抖动把剩下所有截图都放弃掉。
        failedCount += chunk.length;
      }

      completed += chunk.length;
      onProgress(completed, total);
      onEntries?.({ ...entries });
    }
    // 正常跑完才把进度标记为满；中途被叫停时保留真实进度，界面不会假装扫完了。
    if (!cancelled()) {
      onProgress(screenshots.length, screenshots.length);
    }
  } else {
    onProgress(screenshots.length, screenshots.length);
  }

  // 无论是跑完还是被用户中途叫停，都把已有结果落盘：
  // 关闭开关不会丢索引，重开时只补扫剩下的部分。
  saveStoredIndex(entries);
  return { entries, failedCount };
}

/**
 * 对截图做 OCR 索引（串行执行，避免并发争抢同一个 ONNX session）。
 *
 * 只在用户开启 OCR 后调用；关闭 OCR 时前端直接读 [`readScreenshotOcrIndex`]，
 * 既不下载模型也不跑推理。
 */
export function indexEndfieldScreenshots(
  screenshots: EndfieldScreenshot[],
  onProgress: (completed: number, total: number) => void,
  onEntries?: (entries: Record<string, ScreenshotOcrEntry>) => void,
): Promise<ScreenshotOcrIndex> {
  const result = indexQueue.then(() =>
    buildScreenshotIndex(screenshots, onProgress, onEntries),
  );
  indexQueue = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}
