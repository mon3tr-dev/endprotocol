import { useSyncExternalStore } from "react";
import i18n from "@/i18n";

import logger from "@/utils/logger";
import { getConfig, setConfig, removeConfig } from "@/utils/configService";
import {
  getPluginSource,
  installPluginFromFolder,
  installPluginFromZip,
  listPlugins,
  readPluginAsset,
  uninstallPlugin as invokeUninstallPlugin,
} from "@/utils/pluginService";
import {
  addPluginPage,
  addPluginSlot,
  emitPluginEvent,
  onPluginEvent,
} from "./registry";
import { registerGame, updateGameIcon } from "./gameRegistry";
import { hostApi } from "./hostApi";
import {
  resolveLocalized,
  type HostApi,
  type PluginConfigApi,
  type PluginContext,
  type PluginInfo,
  type PluginManifest,
  type PluginModuleExport,
  type PluginPageDefinition,
  type PluginSlotDefinition,
} from "./types";

/**
 * 插件运行时（Cordis 风格「一切皆可插拔」）：
 * - 每个插件拥有独立的 effect 作用域，注册的页面 / 游戏 / 槽位 / 事件 / 配置
 *   在卸载时按注册逆序自动回收；
 * - 支持运行时启用 / 停用 / 重载 / 卸载 / 安装，无需重启应用；
 * - 后台轮询插件目录指纹，磁盘上的插件文件被增删改时自动热重载。
 */

const ENABLED_CONFIG_KEY = "plugin_enabled";
const CONFIG_PREFIX = "plugin_config";
const WATCH_INTERVAL_MS = 2500;
const MODULE_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/;

interface RuntimeRecord {
  id: string;
  manifest: PluginManifest;
  source: "builtin" | "external";
  dir?: string;
  dirName?: string;
  fingerprint?: string;
  enabled: boolean;
  status: PluginInfo["status"];
  error?: string | null;
  /** 内置插件模块（由 Vite 预加载） */
  builtinModule?: Record<string, any>;
  /** 是否是可操作的插件（清单损坏的目录条目为 false） */
  actionable: boolean;
  disposers: Array<() => void>;
  ctx?: PluginContext;
  loading?: Promise<void>;
  localesNamespace?: string;
}

// Vite 自动发现内置插件（src/plugins/builtin/<id>/index.tsx）
const builtinModules = import.meta.glob("./builtin/*/index.tsx", {
  eager: true,
}) as Record<string, Record<string, any>>;

const records = new Map<string, RuntimeRecord>();
const listeners = new Set<() => void>();
let snapshot: PluginInfo[] = [];
const enabledState: Record<string, boolean> = {};
let initialized = false;
let initPromise: Promise<void> | null = null;
let refreshPromise: Promise<void> | null = null;
let watcherTimer: number | null = null;

function manifestDisplayName(manifest: PluginManifest): string {
  return resolveLocalized(manifest.name, "zh") || resolveLocalized(manifest.name, "en") || manifest.id;
}

function normalizeManifest(raw: any, fallbackId: string): PluginManifest {
  const id = typeof raw?.id === "string" && MODULE_ID_PATTERN.test(raw.id) ? raw.id : fallbackId;
  const name =
    raw?.name && (typeof raw.name === "string" || typeof raw.name === "object")
      ? raw.name
      : id;
  return {
    id,
    name,
    description: raw?.description ?? undefined,
    version: typeof raw?.version === "string" ? raw.version : undefined,
    author: typeof raw?.author === "string" ? raw.author : undefined,
    entry: typeof raw?.entry === "string" ? raw.entry : "main.js",
    icon: raw?.icon ?? undefined,
    dependencies: Array.isArray(raw?.dependencies)
      ? raw.dependencies.filter((d: unknown): d is string => typeof d === "string")
      : [],
    homepage: typeof raw?.homepage === "string" ? raw.homepage : undefined,
  };
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message || String(error);
  if (typeof error === "string") return error;
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}

function rebuildSnapshot() {
  snapshot = Array.from(records.values())
    .slice()
    .sort((a, b) => {
      if (a.source !== b.source) return a.source === "builtin" ? -1 : 1;
      return a.id.localeCompare(b.id);
    })
    .map<PluginInfo>((record) => ({
      id: record.id,
      manifest: record.manifest,
      source: record.source,
      dir: record.dir,
      dirName: record.dirName,
      status: record.status,
      enabled: record.enabled,
      error: record.error ?? null,
      fingerprint: record.fingerprint,
      version: record.manifest.version,
    }));
}

function notify() {
  rebuildSnapshot();
  listeners.forEach((listener) => {
    try {
      listener();
    } catch {
      // 忽略单个订阅者异常
    }
  });
}

export function subscribePluginInfos(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getPluginInfosSnapshot(): PluginInfo[] {
  return snapshot;
}

/** React hook：订阅插件运行时列表（状态 / 错误 / 启停变化自动刷新）。 */
export function usePluginInfos(): PluginInfo[] {
  return useSyncExternalStore(
    subscribePluginInfos,
    getPluginInfosSnapshot,
    getPluginInfosSnapshot,
  );
}

function getPluginInfo(id: string): PluginInfo | undefined {
  return snapshot.find((info) => info.id === id);
}

async function persistEnabledState() {
  try {
    await setConfig(ENABLED_CONFIG_KEY, { ...enabledState });
  } catch (error) {
    logger.warn(`Failed to persist plugin enabled state: ${errorMessage(error)}`, "Plugins");
  }
}

function createDisposableList() {
  const items = new Set<() => void>();
  const track = (fn: () => void) => {
    let called = false;
    const dispose = () => {
      if (called) return;
      called = true;
      items.delete(dispose);
      try {
        fn();
      } catch (error) {
        logger.warn(`Plugin dispose callback failed: ${errorMessage(error)}`, "Plugins");
      }
    };
    items.add(dispose);
    return dispose;
  };
  const disposeAll = () => {
    const list = Array.from(items).reverse();
    items.clear();
    for (const dispose of list) {
      try {
        dispose();
      } catch (error) {
        logger.warn(`Plugin dispose callback failed: ${errorMessage(error)}`, "Plugins");
      }
    }
  };
  return { track, disposeAll };
}

function createPluginContext(
  record: RuntimeRecord,
  track: (fn: () => void) => () => void,
): PluginContext {
  const id = record.id;
  const namespace = `plugin_${id.replace(/[^a-zA-Z0-9_]/g, "_")}`;
  const configBase = `${CONFIG_PREFIX}.${id}`;
  const pluginLogger = {
    info: (...args: any[]) => logger.info(`[plugin:${id}] ${args.map(String).join(" ")}`, "Plugin"),
    warn: (...args: any[]) => logger.warn(`[plugin:${id}] ${args.map(String).join(" ")}`, "Plugin"),
    error: (...args: any[]) => logger.error(`[plugin:${id}] ${args.map(String).join(" ")}`, "Plugin"),
    debug: (...args: any[]) => logger.debug(`[plugin:${id}] ${args.map(String).join(" ")}`, "Plugin"),
  };

  const configApi: PluginConfigApi = {
    async get<T = any>(key?: string): Promise<T | undefined> {
      const fullKey = key ? `${configBase}.${key}` : configBase;
      const value = await getConfig<T>(fullKey);
      return value === null ? undefined : value;
    },
    async set(key: string, value: any): Promise<void> {
      const fullKey = key ? `${configBase}.${key}` : configBase;
      await setConfig(fullKey, value);
      window.dispatchEvent(
        new CustomEvent("pluginConfigChanged", { detail: { pluginId: id, key } }),
      );
    },
    async remove(key: string): Promise<void> {
      const fullKey = key ? `${configBase}.${key}` : configBase;
      await removeConfig(fullKey);
      window.dispatchEvent(
        new CustomEvent("pluginConfigChanged", { detail: { pluginId: id, key } }),
      );
    },
    onChange(listener: (key?: string) => void): () => void {
      const handler = (event: Event) => {
        const detail = (event as CustomEvent)?.detail;
        if (detail && detail.pluginId && detail.pluginId !== id) return;
        listener(detail?.key);
      };
      window.addEventListener("pluginConfigChanged", handler);
      return track(() => window.removeEventListener("pluginConfigChanged", handler));
    },
  };

  const ctx: PluginContext = {
    id,
    manifest: record.manifest,
    api: hostApi,
    config: configApi,
    logger: pluginLogger,
    configKey: configBase,
    t: (key: string, options?: Record<string, any>) =>
      i18n.t(key, { ns: namespace, ...(options ?? {}) }) as string,
    registerPage(definition: PluginPageDefinition) {
      const dispose = addPluginPage(id, record.manifest.name, definition);
      return track(dispose);
    },
    registerGame(definition) {
      const rawIcon = definition.icon;
      const iconless =
        rawIcon && typeof rawIcon === "object" && "asset" in rawIcon
          ? { ...definition, icon: undefined }
          : definition;
      const dispose = registerGame(iconless, id);
      const untrackDispose = track(dispose);
      if (rawIcon && typeof rawIcon === "object" && "asset" in rawIcon) {
        void readPluginAsset(id, rawIcon.asset)
          .then((dataUrl) => {
            // 插件已被卸载时不再更新
            if (records.get(id)?.ctx === ctx) {
              updateGameIcon(definition.id, dataUrl);
            }
          })
          .catch((error) => {
            pluginLogger.warn(`Failed to load game icon asset '${rawIcon.asset}': ${errorMessage(error)}`);
          });
      }
      return untrackDispose;
    },
    registerSlot(definition: PluginSlotDefinition) {
      const dispose = addPluginSlot(id, definition);
      return track(dispose);
    },
    registerLocales(resources: Record<string, Record<string, any>>) {
      for (const [lang, entries] of Object.entries(resources ?? {})) {
        if (!entries || typeof entries !== "object") continue;
        i18n.addResourceBundle(lang, namespace, entries, true, true);
      }
      record.localesNamespace = namespace;
      return track(() => {
        for (const lang of Object.keys(resources ?? {})) {
          i18n.removeResourceBundle(lang, namespace);
        }
      });
    },
    effect(callback) {
      const disposer = callback();
      if (typeof disposer === "function") return track(disposer);
      return () => {};
    },
    onDispose(dispose) {
      return track(dispose);
    },
    on(event, handler) {
      const off = onPluginEvent(event, handler);
      return track(off);
    },
    emit(event, payload) {
      emitPluginEvent(event, payload);
    },
    readAsset(path: string) {
      return readPluginAsset(id, path);
    },
  };
  return ctx;
}

function resolveApplyFunction(
  module: Record<string, any> | PluginModuleExport,
): ((ctx: PluginContext) => void | (() => void) | Promise<void | (() => void)>) | null {
  const mod = module as any;
  const candidates = [
    mod?.default?.apply,
    mod?.default?.activate,
    typeof mod?.default === "function" ? mod.default : undefined,
    mod?.apply,
    mod?.activate,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === "function") return candidate;
  }
  return null;
}

async function importExternalPlugin(record: RuntimeRecord): Promise<Record<string, any>> {
  const source = await getPluginSource(record.id);
  const blob = new Blob([source], { type: "text/javascript" });
  const url = URL.createObjectURL(blob);
  try {
    return (await import(/* @vite-ignore */ url)) as Record<string, any>;
  } finally {
    // 模块求值完成后再释放，避免 import 尚未完成时 URL 失效
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }
}

async function activateRecord(record: RuntimeRecord): Promise<void> {
  if (!record.enabled) {
    record.status = "disabled";
    record.error = null;
    notify();
    return;
  }
  if (record.status === "active" || record.loading) {
    return record.loading;
  }
  const precheckError = record.error && record.status === "error" && !record.actionable
    ? record.error
    : null;
  if (precheckError) return;

  const task = (async () => {
    record.status = "loading";
    record.error = null;
    notify();

    // 依赖的先加载（内置 / 外部都可作为依赖）
    for (const depId of record.manifest.dependencies ?? []) {
      const dep = records.get(depId);
      if (!dep || !dep.actionable) {
        throw new Error(`Missing plugin dependency '${depId}'`);
      }
      if (!dep.enabled) {
        throw new Error(`Plugin dependency '${depId}' is disabled`);
      }
      if (dep.status !== "active") {
        await activateRecord(dep);
        if ((records.get(depId)?.status as PluginInfo["status"]) !== "active") {
          throw new Error(`Plugin dependency '${depId}' failed to load: ${dep.error ?? "unknown error"}`);
        }
      }
    }

    const { track, disposeAll } = createDisposableList();
    record.disposers.push(disposeAll);

    const module =
      record.source === "builtin"
        ? record.builtinModule ?? {}
        : await importExternalPlugin(record);

    const apply = resolveApplyFunction(module);
    if (!apply) {
      throw new Error(
        "Plugin entry must export an apply(ctx) function or default object with apply(ctx)",
      );
    }
    const ctx = createPluginContext(record, track);
    const result = await apply(ctx);
    if (typeof result === "function") {
      track(result);
    }
    record.ctx = ctx;
    record.status = "active";
    record.error = null;
    notify();
    emitPluginEvent("plugin:activated", { id: record.id });
  })();

  record.loading = task;
  try {
    await task;
  } catch (error) {
    const message = errorMessage(error);
    // 清理该插件已经注册的部分贡献
    for (const dispose of record.disposers.splice(0).reverse()) {
      try {
        dispose();
      } catch {
        // ignore
      }
    }
    record.ctx = undefined;
    record.status = "error";
    record.error = message;
    notify();
    logger.error(`Failed to activate plugin '${record.id}': ${message}`, "Plugins");
  } finally {
    record.loading = undefined;
  }
}

function deactivateRecord(record: RuntimeRecord) {
  for (const dispose of record.disposers.splice(0).reverse()) {
    try {
      dispose();
    } catch (error) {
      logger.warn(`Plugin '${record.id}' dispose failed: ${errorMessage(error)}`, "Plugins");
    }
  }
  record.ctx = undefined;
  record.loading = undefined;
  if (record.localesNamespace) {
    for (const lang of ["zh", "en"]) {
      i18n.removeResourceBundle(lang, record.localesNamespace);
    }
    record.localesNamespace = undefined;
  }
  if (record.actionable) {
    record.status = record.enabled ? "discovered" : "disabled";
  }
}

function reloadDependentsOf(pluginId: string) {
  for (const record of records.values()) {
    if (!record.actionable) continue;
    if (record.manifest.dependencies?.includes(pluginId)) {
      if (record.enabled && record.status === "active") {
        void reloadPlugin(record.id);
      }
    }
  }
}

// ========== 对外操作 ==========

export async function enablePlugin(pluginId: string): Promise<void> {
  const record = records.get(pluginId);
  if (!record || !record.actionable) return;
  enabledState[pluginId] = true;
  record.enabled = true;
  await persistEnabledState();
  if (record.status === "error") {
    // 重试加载：先清理可能的残留
    deactivateRecord(record);
  }
  await activateRecord(record);
}

export async function disablePlugin(pluginId: string): Promise<void> {
  const record = records.get(pluginId);
  if (!record || !record.actionable) return;
  deactivateRecord(record);
  record.enabled = false;
  record.status = "disabled";
  record.error = null;
  enabledState[pluginId] = false;
  await persistEnabledState();
  notify();
  emitPluginEvent("plugin:disabled", { id: pluginId });
  reloadDependentsOf(pluginId);
}

export async function reloadPlugin(pluginId: string): Promise<void> {
  const record = records.get(pluginId);
  if (!record || !record.actionable) return;
  const wasEnabled = record.enabled;
  deactivateRecord(record);
  notify();
  if (!wasEnabled) {
    record.status = "disabled";
    notify();
    return;
  }
  // 外部插件重新读磁盘源码并注册；内置插件复用模块对象
  await activateRecord(record);
}

export async function installPluginFromFolderPath(sourcePath: string): Promise<PluginManifest> {
  const manifest = await installPluginFromFolder(sourcePath);
  enabledState[manifest.id] = true;
  await persistEnabledState();
  await refreshExternalPlugins();
  return manifest;
}

export async function installPluginFromZipPath(zipPath: string): Promise<PluginManifest> {
  const manifest = await installPluginFromZip(zipPath);
  enabledState[manifest.id] = true;
  await persistEnabledState();
  await refreshExternalPlugins();
  return manifest;
}

export async function uninstallPluginById(pluginId: string): Promise<void> {
  const record = records.get(pluginId);
  if (record) {
    deactivateRecord(record);
    record.enabled = false;
  }
  await invokeUninstallPlugin(pluginId);
  delete enabledState[pluginId];
  await persistEnabledState();
  records.delete(pluginId);
  notify();
  emitPluginEvent("plugin:uninstalled", { id: pluginId });
  reloadDependentsOf(pluginId);
  await refreshExternalPlugins();
}

/** 扫描插件目录并同步运行时（新增 / 修改自动加载，移除自动卸载）。 */
export function refreshExternalPlugins(): Promise<void> {
  if (refreshPromise) return refreshPromise;
  refreshPromise = (async () => {
    let scan;
    try {
      scan = await listPlugins();
    } catch (error) {
      logger.warn(`Plugin scan failed: ${errorMessage(error)}`, "Plugins");
      return;
    }
    const seenIds = new Set<string>();
    const invalidKeys = new Set<string>();

    for (const entry of scan.plugins) {
      const manifest = entry.manifest;
      if (!manifest) {
        const key = `__invalid__:${entry.dirName}`;
        invalidKeys.add(key);
        let record = records.get(key);
        if (!record) {
          record = {
            id: key,
            manifest: { id: entry.dirName, name: entry.dirName, entry: "plugin.json" },
            source: "external",
            dir: entry.dir,
            dirName: entry.dirName,
            enabled: false,
            status: "error",
            error: entry.error ?? "Invalid plugin manifest",
            actionable: false,
            disposers: [],
          };
          records.set(key, record);
        } else {
          record.error = entry.error ?? record.error;
          record.dir = entry.dir;
          record.dirName = entry.dirName;
        }
        continue;
      }

      const id = manifest.id;
      if (!MODULE_ID_PATTERN.test(id)) continue;
      seenIds.add(id);
      const existing = records.get(id);
      const entryError = entry.error ?? (entry.entryExists ? null : "Entry file not found");
      const normalized = normalizeManifest(manifest, id);

      if (!existing) {
        const enabled = enabledState[id] !== false;
        const record: RuntimeRecord = {
          id,
          manifest: normalized,
          source: "external",
          dir: entry.dir,
          dirName: entry.dirName,
          fingerprint: entry.fingerprint,
          enabled,
          status: entryError ? "error" : enabled ? "discovered" : "disabled",
          error: entryError,
          actionable: true,
          disposers: [],
        };
        records.set(id, record);
        if (!entryError && enabled) {
          void activateRecord(record);
        }
      } else {
        const fingerprintChanged =
          !!entry.fingerprint && existing.fingerprint !== entry.fingerprint;
        existing.manifest = normalized;
        existing.dir = entry.dir;
        existing.dirName = entry.dirName;
        existing.fingerprint = entry.fingerprint;
        if (entryError) {
          // 入口缺失：已激活的先卸载
          if (existing.status === "active") {
            deactivateRecord(existing);
          }
          existing.status = "error";
          existing.error = entryError;
        } else {
          if (existing.status === "error" && existing.error === entryError) {
            existing.error = null;
          }
          if (fingerprintChanged) {
            if (existing.status === "active") {
              // 磁盘文件变化 → 热重载
              deactivateRecord(existing);
            }
            if (existing.enabled) {
              existing.status = "discovered";
              existing.error = null;
              void activateRecord(existing);
            }
          } else if (existing.enabled && existing.status === "discovered") {
            void activateRecord(existing);
          }
        }
      }
    }

    // 移除磁盘上已不存在的插件记录
    for (const [key, record] of Array.from(records.entries())) {
      if (record.source !== "external") continue;
      if (key.startsWith("__invalid__:")) {
        if (!invalidKeys.has(key)) {
          records.delete(key);
        }
        continue;
      }
      if (!seenIds.has(key)) {
        deactivateRecord(record);
        records.delete(key);
        emitPluginEvent("plugin:unloaded", { id: key });
      }
    }
    notify();
  })().finally(() => {
    refreshPromise = null;
  });
  return refreshPromise;
}

/** 同步内置插件记录（src/plugins/builtin/*）。 */
function syncBuiltinPlugins() {
  const seen = new Set<string>();
  for (const module of Object.values(builtinModules)) {
    if (!module) continue;
    const rawManifest = module?.manifest;
    if (!rawManifest || typeof rawManifest.id !== "string") continue;
    const id = rawManifest.id;
    if (!MODULE_ID_PATTERN.test(id)) continue;
    seen.add(id);
    const manifest = normalizeManifest(rawManifest, id);
    let record = records.get(id);
    const enabled = enabledState[id] !== false;
    if (!record) {
      record = {
        id,
        manifest,
        source: "builtin",
        enabled,
        status: enabled ? "discovered" : "disabled",
        error: null,
        builtinModule: module,
        actionable: true,
        disposers: [],
      };
      records.set(id, record);
    } else {
      record.manifest = manifest;
      record.builtinModule = module;
      record.enabled = enabled;
    }
    if (enabled && record.status !== "active" && record.status !== "loading") {
      void activateRecord(record);
    }
  }
  for (const [id, record] of Array.from(records.entries())) {
    if (record.source === "builtin" && !seen.has(id)) {
      deactivateRecord(record);
      records.delete(id);
    }
  }
}

/** 初始化插件运行时（应用启动、首屏渲染前调用）。 */
export function initPluginSystem(): Promise<void> {
  if (initPromise) return initPromise;
  initPromise = (async () => {
    try {
      const stored = await getConfig<Record<string, boolean>>(ENABLED_CONFIG_KEY);
      if (stored && typeof stored === "object") {
        for (const [key, value] of Object.entries(stored)) {
          enabledState[key] = Boolean(value);
        }
      }
    } catch (error) {
      logger.warn(`Failed to read plugin enabled state: ${errorMessage(error)}`, "Plugins");
    }
    syncBuiltinPlugins();
    await refreshExternalPlugins();
    // 等所有正在激活的插件完成（带超时，避免坏插件阻塞启动）
    const pending = Array.from(records.values())
      .map((record) => record.loading)
      .filter((p): p is Promise<void> => Boolean(p));
    if (pending.length > 0) {
      await Promise.race([
        Promise.allSettled(pending),
        new Promise((resolve) => setTimeout(resolve, 3000)),
      ]);
    }
    initialized = true;
    notify();
    emitPluginEvent("plugins:ready", { count: records.size });
    startWatcher();
  })();
  return initPromise;
}

function startWatcher() {
  if (watcherTimer !== null) return;
  if (typeof window === "undefined") return;
  watcherTimer = window.setInterval(() => {
    if (typeof document !== "undefined" && document.hidden) return;
    if (refreshPromise) return;
    void refreshExternalPlugins();
  }, WATCH_INTERVAL_MS);
}

export function isPluginSystemInitialized(): boolean {
  return initialized;
}

export function getPluginInfoSnapshot(pluginId: string): PluginInfo | undefined {
  return getPluginInfo(pluginId);
}

export { manifestDisplayName };
export type { HostApi };
