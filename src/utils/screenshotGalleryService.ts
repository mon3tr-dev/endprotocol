import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { logError } from "@/utils/logger";

export interface EndfieldScreenshot {
  name: string;
  path: string;
  sizeBytes: number;
  modifiedAt: number | null;
}

export interface EndfieldScreenshotGallery {
  directory: string;
  directoryExists: boolean;
  screenshots: EndfieldScreenshot[];
}

/** OCR 命中来源：`footer` = 左下角页脚，`full` = 整图回退。 */
export type ScreenshotOcrSource = "footer" | "full";

export interface ScreenshotOcrRecognition {
  uid: string | null;
  nickname: string | null;
  confidence: number;
  source: ScreenshotOcrSource;
}

export interface OcrModelInfo {
  modelVersion: string;
  modelSource: string;
  modelObjectPath: string;
  modelSha256: string;
  modelSizeBytes: number | null;
  dictionarySource: string;
  dictionaryObjectPath: string;
  dictionarySha256: string;
  dictionarySizeBytes: number | null;
  dictionaryEntries: number;
  outputClasses: number;
  onnxOpsetVersion: number;
  onnxRuntimeVersion: string;
}

export interface OcrModelDownloadProgress {
  asset: string;
  downloadedBytes: number;
  totalBytes: number | null;
}

export interface OcrStatus {
  state: "notInitialized" | "downloading" | "initializing" | "ready" | "failed";
  asset: string | null;
  downloadedBytes: number;
  totalBytes: number | null;
  error: string | null;
}

export async function getEndfieldScreenshots(): Promise<EndfieldScreenshotGallery> {
  try {
    return await invoke<EndfieldScreenshotGallery>("get_endfield_screenshots");
  } catch (error) {
    logError("Failed to load Endfield screenshots", error, "ScreenshotGallery");
    throw error;
  }
}

/**
 * 确保 OCR 模型可用：已缓存时只校验哈希，缺失时下载。
 *
 * ⚠️ 这是**用户显式开启 OCR 之后**才会调用的路径。旧实现每次打开图库都
 * 无条件调用，等于替用户决定下载 16MB 模型，且失败时整条筛选链路静默失效。
 */
export async function initializeScreenshotOcr(): Promise<OcrModelInfo> {
  try {
    return await invoke<OcrModelInfo>("initialize_ocr");
  } catch (error) {
    logError("Failed to initialize screenshot OCR", error, "ScreenshotGallery");
    throw error;
  }
}

/**
 * 只读查询模型是否已缓存（不触发下载）。
 *
 * 用于「用户已开启 OCR」时的就绪判断与设置页状态展示。
 */
export async function getScreenshotOcrModelInfo(): Promise<OcrModelInfo> {
  return await invoke<OcrModelInfo>("get_ocr_model_info");
}

/** 读取 OCR 引擎当前状态（未初始化/下载中/初始化中/就绪/失败），不触发下载。 */
export async function getScreenshotOcrStatus(): Promise<OcrStatus> {
  return await invoke<OcrStatus>("get_ocr_status");
}

export async function listenScreenshotOcrProgress(
  onProgress: (progress: OcrModelDownloadProgress) => void,
): Promise<UnlistenFn> {
  try {
    return await listen<OcrModelDownloadProgress>(
      "ocr-model-download-progress",
      (event) => onProgress(event.payload),
    );
  } catch (error) {
    logError("Failed to listen for screenshot OCR download progress", error, "ScreenshotGallery");
    throw error;
  }
}

/** 批量识别中单张截图的结果。 */
export interface BatchOcrItem extends ScreenshotOcrRecognition {
  fileName: string;
  /** 仅当这张图识别失败时非空。 */
  error: string | null;
}

export async function recognizeEndfieldScreenshot(
  fileName: string,
): Promise<ScreenshotOcrRecognition> {
  try {
    return await invoke<ScreenshotOcrRecognition>("recognize_endfield_screenshot", {
      fileName,
    });
  } catch (error) {
    logError(`Failed to recognize Endfield screenshot ${fileName}`, error, "ScreenshotGallery");
    throw error;
  }
}

/**
 * 一次识别一批截图（后端会话池并行）。
 *
 * 逐张调用单张命令时，后端任一时刻只能用到一个 ONNX session，几十张图就是
 * 纯串行；批处理入口把整批摊到会话池上，实测约 2.9x。
 *
 * 单张失败不会抛错，而是体现在该项的 `error` 字段里。
 */
export async function recognizeEndfieldScreenshots(
  fileNames: string[],
): Promise<BatchOcrItem[]> {
  if (fileNames.length === 0) return [];
  try {
    return await invoke<BatchOcrItem[]>("recognize_endfield_screenshots", {
      fileNames,
    });
  } catch (error) {
    logError("Failed to batch-recognize Endfield screenshots", error, "ScreenshotGallery");
    throw error;
  }
}

export async function deleteEndfieldScreenshot(fileName: string): Promise<void> {
  try {
    await invoke("delete_endfield_screenshot", { fileName });
  } catch (error) {
    logError("Failed to delete Endfield screenshot", error, "ScreenshotGallery");
    throw error;
  }
}
