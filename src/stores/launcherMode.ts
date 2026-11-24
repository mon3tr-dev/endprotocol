import { isWindowsPlatform } from "@/utils/platform";
import { getConfig, setConfig } from "@/utils/configService";

export type LauncherViewMode = "data" | "game";

/** WebView2 内的快速缓存键（同步读取，避免首屏闪烁） */
const STORAGE_KEY = "launcher_view_mode";
/** 后端 app_config 中的权威键：清 WebView2 数据后仍能恢复 */
const CONFIG_KEY = "launcher_view_mode";

let currentMode: LauncherViewMode = (() => {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored === "game" && !isWindowsPlatform()) {
      localStorage.setItem(STORAGE_KEY, "data");
      return "data";
    }
    if (stored === "data" || stored === "game") return stored;
  } catch {}
  return "data";
})();

let listeners: Array<() => void> = [];
/** 是否已完成与后端配置的一次性同步（避免重复拉取） */
let hydrated = false;

function emit() {
  listeners.forEach((fn) => fn());
}

function applyMode(mode: LauncherViewMode) {
  const next = mode === "game" && !isWindowsPlatform() ? "data" : mode;
  if (currentMode === next) return;
  currentMode = next;
  try {
    localStorage.setItem(STORAGE_KEY, next);
  } catch {}
  emit();
}

export function getLauncherMode(): LauncherViewMode {
  return currentMode;
}

export function setLauncherMode(mode: LauncherViewMode) {
  const next = mode === "game" && !isWindowsPlatform() ? "data" : mode;
  if (currentMode === next) return;
  currentMode = next;
  try {
    localStorage.setItem(STORAGE_KEY, next);
  } catch {}
  // 同步到后端，保证清缓存 / 重装 WebView2 数据后仍能恢复
  void setConfig(CONFIG_KEY, next).catch(() => {});
  emit();
}

/**
 * 从后端配置恢复视图模式。
 *
 * 为什么需要：`localStorage` 属于 WebView2 的用户数据目录，清缓存、换机器、
 * 或 WebView2 数据损坏时会丢，而 `app_config.json` 是应用自己的配置。
 * 这里以**后端为准**覆盖本地缓存；后端没有值时把本地值回写上去。
 *
 * 幂等：内部只执行一次；失败时静默（保持当前模式）。
 */
export async function hydrateLauncherMode(): Promise<LauncherViewMode> {
  if (hydrated) return currentMode;
  hydrated = true;

  try {
    const saved = await getConfig<LauncherViewMode>(CONFIG_KEY);
    if (saved === "game" || saved === "data") {
      applyMode(saved);
    } else {
      // 后端还没有该键：把当前（localStorage/默认）值写下去，建立权威记录
      await setConfig(CONFIG_KEY, currentMode);
    }
  } catch {
    // 读失败就保持现状，不影响启动
  }
  return currentMode;
}

export function isGameMode(): boolean {
  return currentMode === "game";
}

export function subscribeLauncherMode(fn: () => void): () => void {
  listeners.push(fn);
  return () => {
    listeners = listeners.filter((l) => l !== fn);
  };
}

// ========== Background media store ==========
export interface LauncherBgMedia {
  image_url: string | null;
  video_url: string | null;
}

let currentBgMedia: LauncherBgMedia | null = null;
let bgListeners: Array<() => void> = [];

function emitBg() {
  bgListeners.forEach((fn) => fn());
}

export function getLauncherBgMedia(): LauncherBgMedia | null {
  return currentBgMedia;
}

export function setLauncherBgMedia(media: LauncherBgMedia | null) {
  currentBgMedia = media;
  emitBg();
}

export function subscribeLauncherBgMedia(fn: () => void): () => void {
  bgListeners.push(fn);
  return () => {
    bgListeners = bgListeners.filter((l) => l !== fn);
  };
}

// ========== Background mode (video / image) store ==========
export type GameBgMode = "video" | "image";

const BG_MODE_STORAGE_KEY = "game_bg_mode";

let currentBgMode: GameBgMode = (() => {
  try {
    const stored = localStorage.getItem(BG_MODE_STORAGE_KEY);
    if (stored === "video" || stored === "image") return stored;
  } catch {}
  return "video";
})();

let bgModeListeners: Array<() => void> = [];

function emitBgMode() {
  bgModeListeners.forEach((fn) => fn());
}

export function getGameBgMode(): GameBgMode {
  return currentBgMode;
}

export function setGameBgMode(mode: GameBgMode) {
  if (currentBgMode === mode) return;
  currentBgMode = mode;
  try {
    localStorage.setItem(BG_MODE_STORAGE_KEY, mode);
  } catch {}
  emitBgMode();
}

export function subscribeGameBgMode(fn: () => void): () => void {
  bgModeListeners.push(fn);
  return () => {
    bgModeListeners = bgModeListeners.filter((l) => l !== fn);
  };
}
