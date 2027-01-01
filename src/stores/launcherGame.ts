import type { GameChannel } from "@/utils/launcherService";
import {
  getChannelGame,
  getDefaultChannel,
  getGameIds,
  getGamesSnapshot,
  isKnownGame,
  subscribeGames,
} from "@/plugins/gameRegistry";
import { emitPluginEvent } from "@/plugins/registry";
import {
  hydratePref,
  readPref,
  writePref,
  writePrefCache,
} from "@/utils/preferenceStore";

/**
 * 启动器里的「游戏」维度。
 *
 * 一个游戏下可以有多个渠道（终末地 4 个、明日方舟 2 个、插件游戏任意），
 * 安装路径与渠道按游戏各存一份：目录结构、exe、CDN 完全由游戏自身定义，
 * 共用一份配置必然互相覆盖。
 *
 * 游戏列表是动态的：内置游戏 + 插件通过 `ctx.registerGame` 注册的游戏，
 * 插件卸载后对应条目消失，当前选中项失效时自动回退到第一个可用游戏。
 */
export type LauncherGame = string;

/** 游戏选择的持久化键（localStorage 同步缓存 + ConfigService 权威存储，记住上次看的是哪个游戏） */
const STORAGE_KEY = "launcher_game";

/** 每个游戏在没有任何记录时使用的默认渠道（实时取自动态注册表） */
export const DEFAULT_CHANNEL: Record<string, GameChannel> = new Proxy(
  {},
  {
    get(_target, prop) {
      if (typeof prop !== "string") return undefined;
      return getDefaultChannel(prop);
    },
  } as ProxyHandler<Record<string, GameChannel>>,
);

/** 渠道 → 所属游戏 */
export function gameOfChannel(channel: GameChannel): LauncherGame {
  return getChannelGame(channel) ?? "endfield";
}

/** 全部已注册游戏（顺序即切换栏上下顺序；原地同步以保持数组引用有效） */
export const ALL_GAMES: LauncherGame[] = [];

function syncAllGames() {
  const ids = getGameIds();
  if (ALL_GAMES.length === ids.length && ALL_GAMES.every((id, i) => id === ids[i])) {
    return;
  }
  ALL_GAMES.splice(0, ALL_GAMES.length, ...ids);
}

syncAllGames();

function normalize(value: unknown): LauncherGame | null {
  if (typeof value === "string" && isKnownGame(value)) return value;
  return null;
}

let currentGame: LauncherGame = (() => {
  return normalize(readPref<unknown>(STORAGE_KEY, null)) ?? getGameIds()[0] ?? "endfield";
})();

/** 若当前游戏未被注册（例如持久化的是已卸载的插件游戏），回退到第一个游戏。 */
function ensureValidCurrentGame(): boolean {
  if (isKnownGame(currentGame)) return false;
  const fallback = getGameIds()[0] ?? "endfield";
  currentGame = fallback;
  writePrefCache(STORAGE_KEY, fallback);
  return true;
}

ensureValidCurrentGame();

let listeners: Array<() => void> = [];

/** 切换方向：1 = 往下切（列表靠后），-1 = 往上切（列表靠前）。 */
export type GameSwitchDirection = 1 | -1;

let switchSeq = 0;
let switchDirection: GameSwitchDirection = 1;

function emit() {
  listeners.forEach((fn) => fn());
}

// 游戏注册表变化（插件热插拔导致游戏增删）时同步列表并校验当前选择。
subscribeGames(() => {
  syncAllGames();
  const fallback = ensureValidCurrentGame();
  if (fallback) {
    switchSeq += 1;
    switchDirection = 1;
    emit();
    emitPluginEvent("game:changed", { game: currentGame });
  }
});

export function getActiveGame(): LauncherGame {
  if (!isKnownGame(currentGame)) {
    ensureValidCurrentGame();
  }
  return currentGame;
}

export function setActiveGame(game: LauncherGame) {
  if (!isKnownGame(game) || currentGame === game) return;
  const previous = currentGame;
  const order = getGamesSnapshot().map((item) => item.id);
  const fromIndex = order.indexOf(previous);
  const toIndex = order.indexOf(game);
  switchDirection = toIndex >= 0 && fromIndex >= 0 && toIndex < fromIndex ? -1 : 1;
  switchSeq += 1;
  currentGame = game;
  writePref(STORAGE_KEY, game);
  emit();
  emitPluginEvent("game:changed", {
    game,
    previous,
    seq: switchSeq,
    direction: switchDirection,
  });
}

/** 本次切换的序号（每次切换自增，用于触发一次性过渡动画）。 */
export function getGameSwitchSeq(): number {
  return switchSeq;
}

/** 本次切换的方向（1 = 往下切，-1 = 往上切）。 */
export function getGameSwitchDirection(): GameSwitchDirection {
  return switchDirection;
}

export function subscribeActiveGame(fn: () => void): () => void {
  listeners.push(fn);
  return () => {
    listeners = listeners.filter((listener) => listener !== fn);
  };
}

let gameHydrated = false;

/**
 * 从 ConfigService 回灌上次选中的游戏（启动时调用一次）。
 * 后端值合法且与当前不同时切换并广播，与 `hydrateLauncherMode` 同一套约定。
 */
export async function hydrateLauncherGame(): Promise<LauncherGame> {
  if (gameHydrated) return currentGame;
  gameHydrated = true;
  const saved = await hydratePref(STORAGE_KEY, (v): v is string => typeof v === "string", currentGame);
  const normalized = normalize(saved);
  if (normalized && normalized !== currentGame) {
    setActiveGame(normalized);
  }
  return currentGame;
}
