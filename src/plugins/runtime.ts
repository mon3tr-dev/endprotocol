import { useSyncExternalStore } from "react";
import i18n from "@/i18n";

import logger from "@/utils/logger";
import { getConfig, setConfig, removeConfig } from "@/utils/configService";
import {
  getPluginReadme,
  getPluginSource,
  installPluginFromFolder,
  installPluginFromUrl,
  installPluginFromZip,
  listPlugins,
  pluginHttpRequest,
  readPluginAsset,
  uninstallPlugin as invokeUninstallPlugin,
} from "@/utils/pluginService";
import { addMessage } from "@/utils/messageStore";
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
  type PluginUpdateMeta,
  type PluginUpdateSettings,
  type PluginUpdateStatus,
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
const UPDATE_META_TIMEOUT_MS = 15000;
const DEFAULT_UPDATE_INTERVAL_HOURS = 24;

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
  /** 解析后的插件图标（URL / data URL） */
  iconUrl?: string | null;
  iconAssetPath?: string | null;
  /** README.md 是否存在 / 内置插件内联的 README */
  hasReadme?: boolean;
  readmeText?: string;
  /** 更新状态 */
  updateMeta?: PluginUpdateMeta | null;
  updateStatus?: PluginUpdateStatus;
  updateError?: string | null;
  lastUpdateCheck?: number;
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

function normalizeUpdateSettings(raw: any): PluginUpdateSettings | undefined {
  if (typeof raw === "string" && raw.trim()) {
    return { url: raw.trim(), auto: true, intervalHours: DEFAULT_UPDATE_INTERVAL_HOURS };
  }
  if (raw && typeof raw === "object" && typeof raw.url === "string" && raw.url.trim()) {
    return {
      url: raw.url.trim(),
      auto: raw.auto !== false,
      intervalHours:
        typeof raw.intervalHours === "number" && raw.intervalHours > 0
          ? raw.intervalHours
          : DEFAULT_UPDATE_INTERVAL_HOURS,
    };
  }
  return undefined;
}

export function getUpdateSettings(manifest: PluginManifest): PluginUpdateSettings | null {
  return normalizeUpdateSettings(manifest.update) ?? null;
}

// 简易 semver 比较（支持前缀 v / 预发布标签）；a > b 返回 1，a < b 返回 -1。
export function compareVersions(a: string, b: string): number {
  const parse = (value: string) => {
    const cleaned = String(value ?? "").trim().replace(/^v/i, "").split("+")[0];
    const [core, pre = ""] = cleaned.split("-");
    const nums = core.split(".").map((part) => {
      const n = parseInt(part.replace(/[^0-9].*$/, ""), 10);
      return Number.isFinite(n) ? n : 0;
    });
    while (nums.length < 3) nums.push(0);
    return { nums, pre };
  };
  const x = parse(a);
  const y = parse(b);
  for (let i = 0; i < Math.max(x.nums.length, y.nums.length); i += 1) {
    const diff = (x.nums[i] ?? 0) - (y.nums[i] ?? 0);
    if (diff !== 0) return diff > 0 ? 1 : -1;
  }
  if (x.pre === y.pre) return 0;
  if (!x.pre) return 1;
  if (!y.pre) return -1;
  return x.pre.localeCompare(y.pre, undefined, { numeric: true }) > 0 ? 1 : -1;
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
    update: normalizeUpdateSettings(raw?.update),
  };
}

function hasAvailableUpdate(record: RuntimeRecord): boolean {
  if (record.source !== "external" || !record.actionable || !record.updateMeta) return false;
  return compareVersions(record.updateMeta.version, record.manifest.version ?? "0.0.0") > 0;
}

function syncRecordIcon(record: RuntimeRecord) {
  const raw = record.manifest.icon;
  if (typeof raw === "string" && raw.trim()) {
    record.iconUrl = raw.trim();
    record.iconAssetPath = null;
    return;
  }
  if (raw && typeof raw === "object" && "asset" in raw && typeof raw.asset === "string") {
    const asset = raw.asset;
    if (record.iconAssetPath === asset && record.iconUrl) return;
    record.iconAssetPath = asset;
    if (record.source === "builtin") {
      record.iconUrl = null;
      return;
    }
    void readPluginAsset(record.id, asset)
      .then((dataUrl) => {
        if (records.get(record.id) === record && record.iconAssetPath === asset) {
          record.iconUrl = dataUrl;
          notify();
        }
      })
      .catch((error) => {
        logger.warn(
          `Failed to load plugin icon '${asset}': ${errorMessage(error)}`,
          "Plugins",
        );
      });
    return;
  }
  record.iconUrl = null;
  record.iconAssetPath = null;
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
      iconUrl: record.iconUrl ?? null,
      hasReadme: Boolean(record.hasReadme || record.readmeText),
      update: getUpdateSettings(record.manifest),
      updateStatus: record.updateStatus ?? "idle",
      updateMeta: record.updateMeta ?? null,
      updateAvailable: hasAvailableUpdate(record),
      updateError: record.updateError ?? null,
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

// ========== 插件介绍（README.md） ==========

/** 读取插件 README.md 内容；不存在或读取失败返回 null。 */
export async function readPluginReadme(pluginId: string): Promise<string | null> {
  const record = records.get(pluginId);
  if (record?.readmeText) return record.readmeText;
  if (record?.source === "builtin") {
    return typeof record.builtinModule?.readme === "string"
      ? (record.builtinModule.readme as string)
      : null;
  }
  try {
    return await getPluginReadme(pluginId);
  } catch (error) {
    logger.warn(`Failed to read README for '${pluginId}': ${errorMessage(error)}`, "Plugins");
    return null;
  }
}

// ========== 自动更新 ==========

async function fetchUpdateMeta(settings: PluginUpdateSettings): Promise<PluginUpdateMeta> {
  const response = await pluginHttpRequest({
    url: settings.url,
    method: "GET",
    headers: { Accept: "application/json" },
    timeoutMs: UPDATE_META_TIMEOUT_MS,
  });
  if (response.status < 200 || response.status >= 300) {
    throw new Error(`HTTP ${response.status}`);
  }
  let data: any;
  try {
    data = JSON.parse(response.body);
  } catch {
    throw new Error("更新 meta 不是合法的 JSON");
  }
  if (!data || typeof data !== "object") {
    throw new Error("更新 meta 格式无效");
  }
  const version = typeof data.version === "string" ? data.version.trim() : "";
  if (!version) throw new Error("更新 meta 缺少 version");
  const zipRaw =
    typeof data.zipUrl === "string"
      ? data.zipUrl
      : typeof data.url === "string"
        ? data.url
        : "";
  if (!zipRaw.trim()) throw new Error("更新 meta 缺少 zipUrl");
  let zipUrl: string;
  try {
    zipUrl = new URL(zipRaw.trim(), settings.url).toString();
  } catch {
    throw new Error(`更新 meta 中的 zipUrl 无效：${zipRaw}`);
  }
  return {
    id: typeof data.id === "string" ? data.id : undefined,
    version,
    zipUrl,
    sha256: typeof data.sha256 === "string" ? data.sha256 : undefined,
    changelog: typeof data.changelog === "string" ? data.changelog : undefined,
    publishedAt: typeof data.publishedAt === "string" ? data.publishedAt : undefined,
  };
}

/**
 * 检查插件更新。
 * @param options.auto 发现新版本时是否立即自动更新（仅当清单 update.auto 不为 false）
 * @returns 是否存在可用更新
 */
export async function checkPluginUpdate(
  pluginId: string,
  options: { auto?: boolean } = {},
): Promise<boolean> {
  const record = records.get(pluginId);
  if (!record || record.source !== "external" || !record.actionable) return false;
  const settings = getUpdateSettings(record.manifest);
  if (!settings) return false;
  if (record.updateStatus === "checking" || record.updateStatus === "updating") return false;

  record.updateStatus = "checking";
  record.updateError = null;
  notify();
  try {
    const meta = await fetchUpdateMeta(settings);
    if (meta.id && meta.id !== record.id) {
      throw new Error(`更新包 id '${meta.id}' 与插件 '${record.id}' 不一致`);
    }
    record.lastUpdateCheck = Date.now();
    const newer = compareVersions(meta.version, record.manifest.version ?? "0.0.0") > 0;
    record.updateMeta = newer ? meta : null;
    record.updateStatus = "idle";
    record.updateError = null;
    notify();
    if (newer) {
      if ((options.auto ?? false) && settings.auto) {
        await updatePlugin(pluginId);
      }
    }
    return newer;
  } catch (error) {
    record.lastUpdateCheck = Date.now();
    record.updateStatus = "error";
    record.updateError = errorMessage(error);
    notify();
    logger.warn(`Update check failed for '${pluginId}': ${errorMessage(error)}`, "Plugins");
    return false;
  }
}

/** 下载并安装插件更新（没有可用更新时会先检查一次）。 */
export async function updatePlugin(pluginId: string): Promise<boolean> {
  const record = records.get(pluginId);
  if (!record || record.source !== "external" || !record.actionable) return false;
  if (record.updateStatus === "updating") return false;

  if (!record.updateMeta) {
    const available = await checkPluginUpdate(pluginId, { auto: false });
    if (!available) return false;
  }
  const meta = records.get(pluginId)?.updateMeta;
  const currentRecord = records.get(pluginId);
  if (!meta?.zipUrl || !currentRecord || !hasAvailableUpdate(currentRecord)) return false;

  currentRecord.updateStatus = "updating";
  currentRecord.updateError = null;
  notify();
  try {
    await installPluginFromUrl(pluginId, meta.zipUrl, meta.sha256);
    await refreshExternalPlugins();
    const loading = records.get(pluginId)?.loading;
    if (loading) {
      await Promise.race([
        loading,
        new Promise((resolve) => setTimeout(resolve, 3000)),
      ]);
    }
    const updated = records.get(pluginId);
    if (updated) {
      updated.updateMeta = null;
      updated.updateStatus = "idle";
      updated.updateError = null;
      updated.lastUpdateCheck = Date.now();
    }
    const name = manifestDisplayName(updated?.manifest ?? currentRecord.manifest);
    addMessage({
      type: "info",
      title: i18n.t("plugins.updated_message", { name, version: meta.version }),
      tag: "plugins",
    });
    emitPluginEvent("plugin:updated", { id: pluginId, version: meta.version });
    notify();
    return true;
  } catch (error) {
    const message = errorMessage(error);
    const latest = records.get(pluginId);
    if (latest) {
      latest.updateStatus = "error";
      latest.updateError = message;
    }
    notify();
    addMessage({
      type: "warn",
      title: i18n.t("plugins.update_failed"),
      body: message,
      tag: "plugins",
    });
    return false;
  }
}

/** 检查所有已到检查周期的外部插件（启动后自动调用 + 后台定时调用）。 */
function maybeCheckDueUpdates() {
  const now = Date.now();
  for (const record of records.values()) {
    if (record.source !== "external" || !record.actionable) continue;
    if (!record.enabled || record.status !== "active") continue;
    const settings = getUpdateSettings(record.manifest);
    if (!settings) continue;
    if (record.updateStatus === "checking" || record.updateStatus === "updating") continue;
    const intervalMs = Math.max(0.001, settings.intervalHours) * 3600_000;
    if (record.lastUpdateCheck && now - record.lastUpdateCheck < intervalMs) continue;
    void checkPluginUpdate(record.id, { auto: true });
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
  // 重新解析图标资源（作者可能更新了 icon 文件）
  if (record.source === "external") {
    record.iconAssetPath = null;
    record.iconUrl = undefined;
    syncRecordIcon(record);
  }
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
          hasReadme: entry.hasReadme,
        };
        syncRecordIcon(record);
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
        existing.hasReadme = entry.hasReadme;
        syncRecordIcon(existing);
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
    record.hasReadme = typeof module?.readme === "string";
    record.readmeText = typeof module?.readme === "string" ? module.readme : undefined;
    record.iconUrl = typeof manifest.icon === "string" ? manifest.icon : null;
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
    // 首屏渲染后再检查更新，避免阻塞启动
    if (typeof window !== "undefined") {
      window.setTimeout(() => maybeCheckDueUpdates(), 1500);
    }
  })();
  return initPromise;
}

function startWatcher() {
  if (watcherTimer !== null) return;
  if (typeof window === "undefined") return;
  watcherTimer = window.setInterval(() => {
    if (typeof document !== "undefined" && document.hidden) return;
    if (refreshPromise) return;
    void refreshExternalPlugins().then(() => maybeCheckDueUpdates());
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
