import { useSyncExternalStore } from "react";

import {
  resolveLocalized,
  type LocalizedText,
  type PluginGameChannel,
  type PluginGameDefinition,
  type PluginGameLauncher,
  type PluginGamePageData,
} from "./types";

/**
 * 动态游戏注册表：内置「终末地」「明日方舟」+ 插件注册的其他游戏。
 *
 * 启动器页面 / 切换栏 / 标题栏 / 侧栏过滤 / 配置键分区全部从本表读取，
 * 插件卸载时对应条目被移除，界面随之收回（热插拔）。
 */
export interface RegisteredGame extends PluginGameDefinition {
  source: "builtin" | "plugin";
  pluginId?: string;
  channels: PluginGameChannel[];
  defaultChannel: string;
  order: number;
  name: LocalizedText;
  launcher?: PluginGameLauncher;
  pageData?: PluginGameDefinition["pageData"];
}

const GAME_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,39}$/;
const BUILTIN_GAME_IDS = new Set(["endfield", "arknights"]);

const BUILTIN_GAMES: RegisteredGame[] = [
  {
    id: "endfield",
    pluginId: undefined,
    source: "builtin",
    order: 0,
    name: { zh: "明日方舟：终末地", en: "Arknights: Endfield" },
    icon: "/games/endfield.png",
    defaultChannel: "official",
    dx11: true,
    channels: [
      {
        id: "official",
        label: { zh: "终末地 官服", en: "Endfield CN" },
        short: "官",
      },
      {
        id: "bilibili",
        label: { zh: "终末地 B服", en: "Endfield Bilibili" },
        short: "B",
      },
      {
        id: "global",
        label: { zh: "终末地 国际服", en: "Endfield Global" },
        short: "G",
      },
      {
        id: "google_play",
        label: { zh: "终末地 Google Play", en: "Endfield Google Play" },
        short: "GP",
      },
    ],
  },
  {
    id: "arknights",
    pluginId: undefined,
    source: "builtin",
    order: 10,
    name: { zh: "明日方舟", en: "Arknights" },
    icon: "/games/arknights.png",
    defaultChannel: "arknights",
    dx11: true,
    channels: [
      {
        id: "arknights",
        label: { zh: "明日方舟 官服", en: "Arknights CN" },
        short: "方",
      },
      {
        id: "arknights_bilibili",
        label: { zh: "明日方舟 B服", en: "Arknights Bilibili" },
        short: "方B",
      },
    ],
  },
];

const games = new Map<string, RegisteredGame>();
const listeners = new Set<() => void>();
let pluginSequence = 0;
let snapshot: RegisteredGame[] = [];

function rebuildSnapshot() {
  snapshot = Array.from(games.values())
    .slice()
    .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
}

function notify() {
  rebuildSnapshot();
  listeners.forEach((listener) => {
    try {
      listener();
    } catch {
      // 单个订阅者失败不影响其他订阅者
    }
  });
}

for (const builtin of BUILTIN_GAMES) {
  games.set(builtin.id, builtin);
}
rebuildSnapshot();

export function subscribeGames(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getGamesSnapshot(): RegisteredGame[] {
  return snapshot;
}

/** React hook：订阅已注册游戏列表（热插拔后自动刷新）。 */
export function useGames(): RegisteredGame[] {
  return useSyncExternalStore(subscribeGames, getGamesSnapshot, getGamesSnapshot);
}

export function listGames(): RegisteredGame[] {
  return snapshot;
}

export function getGameIds(): string[] {
  return snapshot.map((game) => game.id);
}

export function getGame(id: string): RegisteredGame | undefined {
  return games.get(id);
}

export function getGameCount(): number {
  return games.size;
}

export function normalizeGameChannels(channels: PluginGameChannel[] | undefined): PluginGameChannel[] {
  if (!Array.isArray(channels)) return [];
  const seen = new Set<string>();
  const result: PluginGameChannel[] = [];
  for (const channel of channels) {
    if (!channel || typeof channel.id !== "string") continue;
    const id = channel.id.trim();
    if (!GAME_ID_PATTERN.test(id) || seen.has(id)) continue;
    seen.add(id);
    const icon =
      typeof channel.icon === "string" && channel.icon.trim()
        ? channel.icon.trim()
        : undefined;
    result.push({
      id,
      label: channel.label ?? id,
      short: channel.short ?? id.slice(0, 2).toUpperCase(),
      ...(icon ? { icon } : {}),
    });
  }
  return result;
}

/**
 * 注册一个游戏（插件调用）。返回幂等的注销函数：卸载插件时调用会把游戏从
 * 注册表移除，所有读取方通过订阅自动刷新。
 */
export function registerGame(
  definition: PluginGameDefinition,
  pluginId?: string,
): () => void {
  if (!definition || typeof definition.id !== "string" || !GAME_ID_PATTERN.test(definition.id)) {
    throw new Error(
      `Invalid game id '${String(definition?.id)}': use lowercase letters, digits, '-' or '_'`,
    );
  }
  if (pluginId && BUILTIN_GAME_IDS.has(definition.id)) {
    throw new Error(`Game id '${definition.id}' is reserved by the host`);
  }
  const existing = games.get(definition.id);
  if (existing && existing.pluginId !== pluginId) {
    throw new Error(`Game id '${definition.id}' is already registered`);
  }
  const channels = normalizeGameChannels(definition.channels);
  if (channels.length === 0) {
    throw new Error(`Game '${definition.id}' must declare at least one channel`);
  }
  const defaultChannel = channels.some((c) => c.id === definition.defaultChannel)
    ? definition.defaultChannel
    : channels[0].id;

  pluginSequence += 1;
  const registered: RegisteredGame = {
    ...definition,
    channels,
    defaultChannel,
    source: pluginId ? "plugin" : "builtin",
    pluginId,
    order:
      typeof definition.order === "number"
        ? definition.order
        : pluginId
          ? 100 + pluginSequence
          : pluginSequence,
  };
  games.set(registered.id, registered);
  notify();

  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    if (games.get(registered.id) === registered) {
      games.delete(registered.id);
      notify();
    }
  };
}

/** 插件异步加载完图标资源后更新游戏图标（data URL）。 */
export function updateGameIcon(gameId: string, icon: string): void {
  const game = games.get(gameId);
  if (!game) return;
  game.icon = icon;
  notify();
}

export function getGameName(gameId: string, lang = "zh"): string {
  const game = games.get(gameId);
  if (!game) return gameId;
  return resolveLocalized(game.name, lang) || gameId;
}

export function getGameIcon(gameId: string): string {
  const game = games.get(gameId);
  if (!game) return "/app-icon.png";
  return typeof game.icon === "string" && game.icon ? game.icon : "/app-icon.png";
}

export function getGameChannels(gameId: string): PluginGameChannel[] {
  return games.get(gameId)?.channels ?? [];
}

export function getDefaultChannel(gameId: string): string {
  const game = games.get(gameId);
  if (!game) return "official";
  return game.defaultChannel;
}

export function findChannelDef(
  channelId: string,
): { game: RegisteredGame; channel: PluginGameChannel } | undefined {
  for (const game of games.values()) {
    const channel = game.channels.find((item) => item.id === channelId);
    if (channel) return { game, channel };
  }
  return undefined;
}

export function getChannelGame(channelId: string): string | undefined {
  return findChannelDef(channelId)?.game.id;
}

export function getChannelLabel(channelId: string, lang = "zh"): string {
  const found = findChannelDef(channelId);
  if (!found) return channelId;
  return resolveLocalized(found.channel.label, lang) || channelId;
}

export function getChannelShort(channelId: string): string {
  const found = findChannelDef(channelId);
  return found?.channel.short ?? channelId.slice(0, 2).toUpperCase();
}

export function isKnownGame(gameId: string | null | undefined): gameId is string {
  return !!gameId && games.has(gameId);
}

/** 全部渠道（按游戏顺序展开）。 */
export function getAllChannels(): string[] {
  return snapshot.flatMap((game) => game.channels.map((channel) => channel.id));
}

/** 检测游戏页数据类型（避免与组件层类型重复定义）。 */
export type GamePageDataLike = PluginGamePageData;
