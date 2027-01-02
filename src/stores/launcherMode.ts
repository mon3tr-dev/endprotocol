import { isWindowsPlatform } from "@/utils/platform";
import {
  hydratePref,
  readPref,
  writePref,
  writePrefCache,
} from "@/utils/preferenceStore";

/**
 * 视图模式。
 *
 * - `data`：仪表板（卡片/标签页）
 * - `game`：游戏启动器整页（仅 Windows）
 * - `skland`：森空岛媒体推送（独立整页，**不进入侧栏 nav**）
 *
 * `skland` 是「单独显示」的第三个前台：它与仪表板/启动器平级，
 * 通过标题栏右侧的拨杆切换，而不是侧栏导航项 —— 因为它是内容浏览型页面，
 * 和「账户/签到/抽卡」那些围绕账户的卡片页不是一类。
 */
export type LauncherViewMode = "data" | "game" | "skland";

/** 同步缓存键（WebView2 内的快速读取，避免首屏闪烁） */
const STORAGE_KEY = "launcher_view_mode";
/** 后端 app_config 中的权威键（与本地缓存同名，清 WebView2 数据后仍能恢复） */
const CONFIG_KEY = "launcher_view_mode";

function isViewMode(value: unknown): value is LauncherViewMode {
  return value === "data" || value === "game" || value === "skland";
}

/** `game` 只在 Windows 可用；`skland` 全平台可用（Android 也有森空岛账户）。 */
function normalizeMode(mode: LauncherViewMode): LauncherViewMode {
  return mode === "game" && !isWindowsPlatform() ? "data" : mode;
}

let currentMode: LauncherViewMode = (() => {
  const stored = readPref<unknown>(STORAGE_KEY, null);
  if (isViewMode(stored)) {
    const normalized = normalizeMode(stored);
    if (normalized !== stored) {
      writePrefCache(STORAGE_KEY, normalized);
    }
    return normalized;
  }
  return "data";
})();

let listeners: Array<() => void> = [];
/** 是否已完成与后端配置的一次性同步（避免重复拉取） */
let hydrated = false;

/**
 * 上一次的视图模式 —— 给标题栏拨杆的「滑入动画」当起点。
 *
 * # 为什么必须存在 store 里
 *
 * 切模式会换掉整个布局分支（DATA MODE ⇄ GAME MODE ⇄ SKLAND MODE），
 * `TitlebarBrand` 因此**每次切换都被重建**。组件内部的 ref / state 在重建时
 * 一律是初值，拿到的「上一格位置」等于**新位置**，动画 from == to 就是零位移
 * —— 表现正是「滑块的加速度/惯性效果没了」（它还在播，只是从终点滑到终点）。
 *
 * 所以起点必须跨实例保存。这与 `stores/launcherGame` 的 `switchSeq` /
 * `switchDirection` 是同一套思路：切换的「方向」属于 store，不属于组件。
 */
let previousMode: LauncherViewMode = currentMode;

/**
 * 切换序号：每次真正换模式才自增。
 *
 * 标题栏拨杆用它当 React `key`（见 `custom-titlebar.tsx`）—— key 变化才会
 * 重建 `::before`、重放挂载动画。若改用 `viewMode` 当 key，那么「切过一次
 * 模式之后再切游戏」时页面层重建也会重放一次动画（凭空滑一下）。
 */
let modeSwitchSeq = 0;

function emit() {
  listeners.forEach((fn) => fn());
}

function applyMode(mode: LauncherViewMode) {
  const next = normalizeMode(mode);
  if (currentMode === next) return;
  previousMode = currentMode;
  currentMode = next;
  modeSwitchSeq += 1;
  writePrefCache(STORAGE_KEY, next);
  emit();
}

export function getLauncherMode(): LauncherViewMode {
  return currentMode;
}

/** 上一次的视图模式（标题栏拨杆动画的起点）。 */
export function getPreviousLauncherMode(): LauncherViewMode {
  return previousMode;
}

/** 模式切换序号（每次真正切换自增；拨杆动画当 `key` 用）。 */
export function getModeSwitchSeq(): number {
  return modeSwitchSeq;
}

export function setLauncherMode(mode: LauncherViewMode) {
  const next = normalizeMode(mode);
  if (currentMode === next) return;
  previousMode = currentMode;
  currentMode = next;
  modeSwitchSeq += 1;
  // 同步写本地缓存并写回后端 ConfigService，保证清缓存 / 重装 WebView2 数据后仍能恢复
  writePref(CONFIG_KEY, next);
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

  const saved = await hydratePref(CONFIG_KEY, isViewMode, currentMode);
  if (saved) applyMode(saved);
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
  /** 可选官方透明叠加层（随背景一同按 cover 对齐） */
  overlay_url?: string | null;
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
  const stored = readPref<unknown>(BG_MODE_STORAGE_KEY, null);
  if (stored === "video" || stored === "image") return stored;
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
  writePref(BG_MODE_STORAGE_KEY, mode);
  emitBgMode();
}

/** 从 ConfigService 回灌背景模式（启动时调用一次）。 */
export async function hydrateGameBgMode(): Promise<GameBgMode> {
  const isBgMode = (v: unknown): v is GameBgMode => v === "video" || v === "image";
  const saved = await hydratePref(BG_MODE_STORAGE_KEY, isBgMode, currentBgMode);
  if (saved && saved !== currentBgMode) {
    currentBgMode = saved;
    emitBgMode();
  }
  return currentBgMode;
}

export function subscribeGameBgMode(fn: () => void): () => void {
  bgModeListeners.push(fn);
  return () => {
    bgModeListeners = bgModeListeners.filter((l) => l !== fn);
  };
}
