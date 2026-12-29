import { useSyncExternalStore } from "react";

import type {
  LocalizedText,
  PluginPageDefinition,
  PluginSlotDefinition,
  RegisteredPage,
  RegisteredSlot,
} from "./types";

/**
 * 插件贡献注册表：页面 / 槽位 / 事件总线。
 *
 * 所有贡献都带 pluginId，插件卸载时由各自的 dispose 函数撤销；界面通过
 * `useSyncExternalStore` 订阅，热插拔后无需刷新页面即可生效。
 */

const RESERVED_PATHS = new Set([
  "/",
  "/settings",
  "/account",
  "/characters",
  "/medals",
  "/attendance",
  "/gacha",
  "/todo",
  "/domain",
  "/spaceship",
  "/recruitment",
  "/building",
  "/game-data",
  "/developer",
  "/plugins",
]);

const PAGE_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/;

/** 允许函数组件以及 React.memo / forwardRef 等组件对象。 */
function isComponentType(value: unknown): boolean {
  return (
    typeof value === "function" ||
    (typeof value === "object" &&
      value !== null &&
      "$$typeof" in (value as Record<string, unknown>))
  );
}

const pages = new Map<string, RegisteredPage>();
const slots = new Map<string, RegisteredSlot[]>();

const pagesListeners = new Set<() => void>();
const slotsListeners = new Set<() => void>();

let pagesSnapshot: RegisteredPage[] = [];
let slotSnapshots = new Map<string, RegisteredSlot[]>();

function rebuildPages() {
  pagesSnapshot = Array.from(pages.values()).sort(
    (a, b) => (a.order ?? 500) - (b.order ?? 500) || a.path.localeCompare(b.path),
  );
}

function rebuildSlots() {
  const next = new Map<string, RegisteredSlot[]>();
  for (const [key, items] of slots) {
    next.set(
      key,
      items
        .slice()
        .sort(
          (a, b) =>
            (a.order ?? 500) - (b.order ?? 500) ||
            a.pluginId.localeCompare(b.pluginId) ||
            a.id.localeCompare(b.id),
        ),
    );
  }
  slotSnapshots = next;
}

rebuildPages();
rebuildSlots();

// ========== 页面 ==========

export function subscribePluginPages(listener: () => void): () => void {
  pagesListeners.add(listener);
  return () => pagesListeners.delete(listener);
}

export function getPluginPagesSnapshot(): RegisteredPage[] {
  return pagesSnapshot;
}

export function usePluginPages(): RegisteredPage[] {
  return useSyncExternalStore(
    subscribePluginPages,
    getPluginPagesSnapshot,
    getPluginPagesSnapshot,
  );
}

export function normalizePath(path: string): string {
  if (!path) return "";
  const trimmed = path.trim();
  const withSlash = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  return withSlash.length > 1 ? withSlash.replace(/\/+$/, "") : withSlash;
}

export function addPluginPage(
  pluginId: string,
  pluginName: LocalizedText,
  definition: PluginPageDefinition,
): () => void {
  if (!definition || typeof definition.id !== "string" || !PAGE_ID_PATTERN.test(definition.id)) {
    throw new Error(
      `Invalid page id '${String(definition?.id)}': use lowercase letters, digits, '-' or '_'`,
    );
  }
  if (!isComponentType(definition.component)) {
    throw new Error(`Page '${definition.id}' must provide a React component`);
  }
  const path = normalizePath(String(definition.path ?? ""));
  if (!path || !path.startsWith("/")) {
    throw new Error(`Page '${definition.id}' must declare an absolute path`);
  }
  if (RESERVED_PATHS.has(path)) {
    throw new Error(`Page path '${path}' conflicts with a built-in route`);
  }
  const navKey = `plugin:${pluginId}:${definition.id}`;
  if (pages.has(navKey)) {
    throw new Error(`Page '${definition.id}' is already registered by plugin '${pluginId}'`);
  }
  for (const existing of pages.values()) {
    if (existing.path === path) {
      throw new Error(`Page path '${path}' is already registered by plugin '${existing.pluginId}'`);
    }
  }
  if (definition.games && !Array.isArray(definition.games)) {
    throw new Error(`Page '${definition.id}' games must be an array of game ids`);
  }
  const registered: RegisteredPage = {
    ...definition,
    path,
    pluginId,
    pluginName,
    navKey,
    // 设置页不进主导航，统一由「设置 → 插件设置」入口管理。
    ...(definition.kind === "settings" ? { nav: false as const } : null),
  };
  pages.set(navKey, registered);
  rebuildPages();
  pagesListeners.forEach((listener) => listener());

  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    if (pages.get(navKey) === registered) {
      pages.delete(navKey);
      rebuildPages();
      pagesListeners.forEach((listener) => listener());
    }
  };
}

export function getPluginPageByNavKey(navKey: string): RegisteredPage | undefined {
  return pages.get(navKey);
}

export function getPluginPageByPath(path: string): RegisteredPage | undefined {
  const normalized = normalizePath(path);
  for (const page of pages.values()) {
    if (page.path === normalized) return page;
  }
  return undefined;
}

export function isPluginNavKey(navKey: string): boolean {
  return navKey.startsWith("plugin:");
}

/** 插件贡献的设置页（`kind: "settings"`），由「设置 → 插件设置」统一入口管理。 */
export function getPluginSettingsPages(): RegisteredPage[] {
  return pagesSnapshot.filter((page) => page.kind === "settings");
}

export function findPluginSettingsPage(
  pluginId: string,
  pageId?: string,
): RegisteredPage | undefined {
  return pagesSnapshot.find(
    (page) =>
      page.kind === "settings" &&
      page.pluginId === pluginId &&
      (!pageId || page.id === pageId),
  );
}

// ========== 槽位 ==========

export function subscribePluginSlots(listener: () => void): () => void {
  slotsListeners.add(listener);
  return () => slotsListeners.delete(listener);
}

const EMPTY_SLOTS: RegisteredSlot[] = [];

export function getSlotItems(slotName: string): RegisteredSlot[] {
  return slotSnapshots.get(slotName) ?? EMPTY_SLOTS;
}

export function usePluginSlotItems(slotName: string): RegisteredSlot[] {
  return useSyncExternalStore(
    subscribePluginSlots,
    () => getSlotItems(slotName),
    () => getSlotItems(slotName),
  );
}

export function addPluginSlot(
  pluginId: string,
  definition: PluginSlotDefinition,
): () => void {
  if (!definition || typeof definition.slot !== "string" || !definition.slot.trim()) {
    throw new Error("Slot contribution requires a slot name");
  }
  if (typeof definition.id !== "string" || !PAGE_ID_PATTERN.test(definition.id)) {
    throw new Error(
      `Invalid slot id '${String(definition?.id)}': use lowercase letters, digits, '-' or '_'`,
    );
  }
  if (!isComponentType(definition.component)) {
    throw new Error(`Slot '${definition.id}' must provide a React component`);
  }
  const key = `${pluginId}:${definition.slot}:${definition.id}`;
  const item: RegisteredSlot & { key: string } = {
    ...definition,
    pluginId,
    key,
  };
  const listKey = definition.slot;
  const existing = slots.get(listKey) ?? [];
  if (existing.some((it) => `${it.pluginId}:${it.id}` === `${pluginId}:${definition.id}`)) {
    throw new Error(`Slot '${definition.id}' is already registered by plugin '${pluginId}'`);
  }
  slots.set(listKey, [...existing, item]);
  rebuildSlots();
  slotsListeners.forEach((listener) => listener());

  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    const current = slots.get(listKey) ?? [];
    const next = current.filter((it) => it !== item);
    if (next.length === 0) slots.delete(listKey);
    else slots.set(listKey, next);
    rebuildSlots();
    slotsListeners.forEach((listener) => listener());
  };
}

// ========== 事件总线 ==========

type EventHandler = (payload?: any) => void;
const eventHandlers = new Map<string, Set<EventHandler>>();

export function onPluginEvent(event: string, handler: EventHandler): () => void {
  let set = eventHandlers.get(event);
  if (!set) {
    set = new Set();
    eventHandlers.set(event, set);
  }
  set.add(handler);
  return () => {
    const current = eventHandlers.get(event);
    if (!current) return;
    current.delete(handler);
    if (current.size === 0) eventHandlers.delete(event);
  };
}

export function emitPluginEvent(event: string, payload?: any): void {
  const set = eventHandlers.get(event);
  if (!set) return;
  for (const handler of Array.from(set)) {
    try {
      handler(payload);
    } catch (error) {
      // 事件回调失败不能影响其他订阅者
      console.warn(`[plugins] event handler for '${event}' failed:`, error);
    }
  }
}

// ========== 内置图标名映射用 ==========

/** 页面图标名 → 宿主图标组件名（由组件层解析，未知名字回退到 Puzzle）。 */
export function getPageIconName(page: RegisteredPage): string | undefined {
  return typeof page.icon === "string" ? page.icon : undefined;
}
