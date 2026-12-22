/**
 * 启动过场动画（Splash Screen）的可配置项。
 *
 * 总时长允许在 3–6 秒之间调整（Logo 3 秒 + 名称 1.4 秒 + 停留）。
 * 0 表示关闭启动动画（直接显示主界面）。
 *
 * 注意：总时长**只决定末帧停留多久**；核心入场（线条扫掠 + 填充揭示 +
 * 局部收拢）固定为 `SPLASH_INTRO_MS`，名称入场的起点与时长也是固定的
 * —— 因为这份配置是异步读到的，若让它影响揭开过程，姗姗来迟的值就会
 * 造成跳变或变速。
 */

import { getConfig, setConfig } from "@/utils/configService";
import { SPLASH_DURATION_MS } from "@/utils/splashAnimation";

/** 配置键（存放在 app config，非机密） */
export const SPLASH_DURATION_CONFIG_KEY = "splash_duration_ms";

/** 默认总时长（毫秒） */
export const DEFAULT_SPLASH_DURATION_MS = SPLASH_DURATION_MS;

/** 允许的最小 / 最大时长（毫秒） */
export const MIN_SPLASH_DURATION_MS = 3000;
export const MAX_SPLASH_DURATION_MS = 6000;

/** 把任意输入夹到合法区间；0（关闭）单独放行。 */
export function clampSplashDuration(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_SPLASH_DURATION_MS;
  if (value === 0) return 0;
  return Math.min(
    MAX_SPLASH_DURATION_MS,
    Math.max(MIN_SPLASH_DURATION_MS, Math.round(value)),
  );
}

/**
 * 读取已保存的启动动画时长。
 *
 * 读取失败时回落到默认值，绝不因为配置问题让启动流程卡住。
 */
export async function loadSplashDuration(): Promise<number> {
  try {
    const saved = await getConfig<number>(SPLASH_DURATION_CONFIG_KEY);
    if (saved === null || saved === undefined) return DEFAULT_SPLASH_DURATION_MS;
    return clampSplashDuration(saved);
  } catch {
    return DEFAULT_SPLASH_DURATION_MS;
  }
}

/** 保存启动动画时长。 */
export async function saveSplashDuration(value: number): Promise<number> {
  const clamped = clampSplashDuration(value);
  try {
    await setConfig(SPLASH_DURATION_CONFIG_KEY, clamped);
  } catch {
    // 持久化失败不影响本次启动，仅下次恢复默认值。
  }
  return clamped;
}

/**
 * 把时长应用到 index.html 里的动画控制器。
 *
 * 控制器在首帧就把自己挂到 `window.__endprotocolSplash` 上；
 * 若还没挂上（例如动画脚本尚未执行），直接返回 false，调用方可稍后重试。
 */
export function applySplashDuration(value: number): boolean {
  const controller = (
    window as unknown as {
      __endprotocolSplash?: {
        durationMs: number;
        setDuration?: (ms: number) => void;
      };
    }
  ).__endprotocolSplash;
  if (!controller) return false;
  if (typeof controller.setDuration === "function") {
    controller.setDuration(value);
    return true;
  }
  controller.durationMs = value;
  return true;
}
