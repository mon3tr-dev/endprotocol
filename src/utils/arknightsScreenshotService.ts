import { invoke } from "@tauri-apps/api/core";
import { logError } from "@/utils/logger";

/**
 * 明日方舟截图图库的后端服务。
 *
 * 与终末地图库（`screenshotGalleryService.ts`）的关键区别：**没有 OCR**。
 * 明日方舟的截图已经由外部工具按账号归档——
 * `%USERPROFILE%\Pictures\Arknights_Screenshots` 下的一级子目录名就是
 * 游戏账号 id，筛选直接用子目录名，不需要识别图片内容。
 */
export interface ArknightsScreenshot {
  /** 所属账号（子目录名，游戏账号 id）。 */
  accountId: string;
  name: string;
  path: string;
  sizeBytes: number;
  modifiedAt: number | null;
}

export interface ArknightsScreenshotAccount {
  /** 子目录名，即游戏账号 id。 */
  accountId: string;
  screenshotCount: number;
}

export interface ArknightsScreenshotGallery {
  directory: string;
  directoryExists: boolean;
  /** 有截图的账号列表（供筛选下拉直接使用），按账号 id 排序。 */
  accounts: ArknightsScreenshotAccount[];
  screenshots: ArknightsScreenshot[];
}

export async function getArknightsScreenshots(): Promise<ArknightsScreenshotGallery> {
  try {
    return await invoke<ArknightsScreenshotGallery>("get_arknights_screenshots");
  } catch (error) {
    logError("Failed to load Arknights screenshots", error, "ScreenshotGallery");
    throw error;
  }
}

export async function deleteArknightsScreenshot(
  accountId: string,
  fileName: string,
): Promise<void> {
  try {
    await invoke("delete_arknights_screenshot", { accountId, fileName });
  } catch (error) {
    logError(
      `Failed to delete Arknights screenshot ${accountId}/${fileName}`,
      error,
      "ScreenshotGallery",
    );
    throw error;
  }
}
