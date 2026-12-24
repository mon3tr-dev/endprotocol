import { getConfig, setConfig } from "@/utils/configService";
import logger from "@/utils/logger";

export const OOBE_COMPLETED_KEY = "oobe_completed";
export const OOBE_VERSION_KEY = "oobe_version";
export const OOBE_COMPLETED_AT_KEY = "oobe_completed_at";
export const OOBE_GUIDE_COMPLETED_KEY = "oobe_guide_completed";
export const OOBE_VERSION = 1;
export const OOBE_REPLAY_EVENT = "replayOobe";
export const OOBE_GUIDE_REPLAY_EVENT = "replayOobeGuide";

/** 是否已经完成首次启动引导。读取失败按「未完成」处理。 */
export async function isOobeCompleted(): Promise<boolean> {
  try {
    return (await getConfig<boolean>(OOBE_COMPLETED_KEY)) === true;
  } catch (error) {
    logger.warn("Failed to read OOBE state", error, "OOBE");
    return false;
  }
}

/** 标记 OOBE 已完成，并记录版本与完成时间。 */
export async function completeOobe(): Promise<void> {
  await setConfig(OOBE_COMPLETED_KEY, true);
  await setConfig(OOBE_VERSION_KEY, OOBE_VERSION);
  await setConfig(OOBE_COMPLETED_AT_KEY, new Date().toISOString());
}

/** 是否已经看过首次进入主界面的蒙版功能引导。读取失败按「未看过」处理。 */
export async function isOobeGuideCompleted(): Promise<boolean> {
  try {
    return (await getConfig<boolean>(OOBE_GUIDE_COMPLETED_KEY)) === true;
  } catch (error) {
    logger.warn("Failed to read OOBE guide state", error, "OOBE");
    return false;
  }
}

/** 标记主界面蒙版引导已完成（看完或跳过）。 */
export async function completeOobeGuide(): Promise<void> {
  await setConfig(OOBE_GUIDE_COMPLETED_KEY, true);
}
