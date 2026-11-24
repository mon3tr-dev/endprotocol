import { invoke } from "@tauri-apps/api/core";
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

export async function getEndfieldScreenshots(): Promise<EndfieldScreenshotGallery> {
  try {
    return await invoke<EndfieldScreenshotGallery>("get_endfield_screenshots");
  } catch (error) {
    logError("Failed to load Endfield screenshots", error, "ScreenshotGallery");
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
