import { invoke } from "@tauri-apps/api/core";

import { removeConfig, setConfig } from "@/utils/configService";
import logger from "@/utils/logger";

/**
 * Feed 图片下载文件夹的配置键（`app_config.json`，字符串路径）。
 *
 * 与后端 `commands::image::FEED_DOWNLOAD_DIR_KEY` 保持同值。空串 / 未设置时
 * 后端回落到默认位置（`图片/EndProtocol/Feed`，没有图片目录时退到应用数据
 * 目录下的 `feed_downloads`）。
 */
export const IMAGE_DOWNLOAD_DIR_KEY = "feed_image_download_dir";

export interface DownloadedImage {
  path: string;
  fileName: string;
  directory: string;
  /** 目标目录已有同名文件，未重复下载 */
  deduplicated: boolean;
}

export interface BatchDownloadSummary {
  downloaded: number;
  skipped: number;
  failed: number;
  directory: string;
}

export type DownloadImagesResult =
  | ({ ok: true } & BatchDownloadSummary)
  | { ok: false; message: string };

export type DownloadImageResult =
  | ({ ok: true } & DownloadedImage)
  | { ok: false; message: string };

/** 读取当前生效的图片下载文件夹（已配置的优先，否则后端默认位置）。 */
export async function getImageDownloadDir(): Promise<string> {
  try {
    return await invoke<string>("get_feed_download_dir");
  } catch (error) {
    logger.warn(`Failed to read image download dir: ${String(error)}`, "ImageDownload");
    return "";
  }
}

/** 保存图片下载文件夹；传空串表示恢复默认位置。 */
export async function setImageDownloadDir(dir: string): Promise<void> {
  const trimmed = dir.trim();
  if (!trimmed) {
    await removeConfig(IMAGE_DOWNLOAD_DIR_KEY);
    return;
  }
  await setConfig(IMAGE_DOWNLOAD_DIR_KEY, trimmed);
}

/** 打开系统文件夹选择框；取消 / 移动端不支持时返回 null。 */
export async function pickImageDownloadDir(): Promise<string | null> {
  try {
    const picked = await invoke<string | null>("pick_feed_download_dir");
    return picked ?? null;
  } catch (error) {
    logger.warn(`Failed to pick image download dir: ${String(error)}`, "ImageDownload");
    return null;
  }
}

/**
 * 把一张 Feed 图片（原图 URL）下载到预先指定的文件夹。
 *
 * 后端负责创建目录；目标目录已有同名文件时直接跳过并返回 `deduplicated: true`，
 * 否则带 Referer 拉取并返回最终路径。
 * 前端只需要展示结果提示，不处理文件系统。
 */
export async function downloadImageToFolder(url: string): Promise<DownloadImageResult> {
  const trimmed = url.trim();
  if (!trimmed) return { ok: false, message: "Empty image URL" };
  try {
    const result = await invoke<DownloadedImage>("download_feed_image", { url: trimmed });
    return { ok: true, ...result };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.warn(`Failed to download image '${trimmed}': ${message}`, "ImageDownload");
    return { ok: false, message };
  }
}

/**
 * 批量下载一帖的原图：后端按文件名去重（同批重名或目标目录已有同名文件都跳过）。
 */
export async function downloadImagesBatchToFolder(urls: string[]): Promise<DownloadImagesResult> {
  const cleaned = Array.from(new Set(urls.map((url) => url.trim()).filter(Boolean)));
  if (!cleaned.length) return { ok: false, message: "Empty image URL list" };
  try {
    const result = await invoke<{
      downloaded: DownloadedImage[];
      skipped: number;
      failed: string[];
      directory: string;
    }>("download_feed_images", { urls: cleaned });
    return {
      ok: true,
      downloaded: result.downloaded.length,
      skipped: result.skipped,
      failed: result.failed.length,
      directory: result.directory,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.warn(`Failed to batch download images: ${message}`, "ImageDownload");
    return { ok: false, message };
  }
}
