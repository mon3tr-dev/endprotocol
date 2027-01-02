import { listen } from "@tauri-apps/api/event";

import { openInAppBrowser } from "@/stores/inAppBrowser";
import { addMessage } from "@/utils/messageStore";
import { getConfig, removeConfig, setConfig } from "@/utils/configService";
import {
  nativeCall,
  nativeStart,
  nativeStatus,
  nativeStop,
  pluginHttpRequest,
  pluginInvoke,
  readPluginAsset,
} from "@/utils/pluginService";
import { hostApi } from "./hostApi";
import type { HostApi, PluginPermissions } from "./types";

/** 宿主事件白名单：插件可订阅的全局事件前缀。 */
const PUBLIC_EVENTS = new Set([
  "plugins:ready",
  "game:changed",
  "plugin:activated",
  "plugin:disabled",
  "plugin:unloaded",
  "plugin:uninstalled",
  "plugin:updated",
]);

function deny(capability: string): never {
  throw new Error(
    `Permission denied: capability '${capability}' is not granted to this plugin. ` +
      `Grant it in the plugin management page and reload the plugin.`,
  );
}

function isOwnConfigKey(pluginId: string, key: string): boolean {
  const prefix = `plugin_config.${pluginId}`;
  return key === prefix || key.startsWith(`${prefix}.`);
}

/**
 * 按「有效权限」裁剪插件的 `ctx.api`（能力代理）。
 *
 * ⚠️ 这一层只是最小权限的 UX 边界；真正的安全校验在 Rust 侧
 * （`commands/plugin.rs`、`services/plugin_permissions.rs`），
 * 即使插件自行拼装 `invoke` 也无法绕过后端授权检查。
 */
export function createScopedApi(
  pluginId: string,
  effective: PluginPermissions,
): HostApi {
  const ownLogger = {
    info: (...args: any[]) =>
      hostApi.logger.info(`[plugin:${pluginId}] ${args.map(String).join(" ")}`),
    warn: (...args: any[]) =>
      hostApi.logger.warn(`[plugin:${pluginId}] ${args.map(String).join(" ")}`),
    error: (...args: any[]) =>
      hostApi.logger.error(`[plugin:${pluginId}] ${args.map(String).join(" ")}`),
    debug: (...args: any[]) =>
      hostApi.logger.debug(`[plugin:${pluginId}] ${args.map(String).join(" ")}`),
  };

  const scopedInvoke = async <T = any>(cmd: string, args?: Record<string, any>): Promise<T> => {
    if (!effective.invoke.includes(cmd)) deny(`invoke:${cmd}`);
    return pluginInvoke<T>(pluginId, cmd, args);
  };

  const scopedHttp: HostApi["http"] = (options) => {
    if (effective.network.length === 0) deny("network");
    return pluginHttpRequest(options, pluginId);
  };

  const scopedFetchJson: HostApi["fetchJson"] = async <T = any>(
    url: string,
    options?: Parameters<HostApi["http"]>[0],
  ) => {
    const response = await scopedHttp({ ...options, url, method: options?.method ?? "GET" });
    if (response.status < 200 || response.status >= 300) {
      throw new Error(`HTTP ${response.status} for ${url}`);
    }
    try {
      return JSON.parse(response.body) as T;
    } catch (error) {
      throw new Error(`Invalid JSON response from ${url}: ${String(error)}`);
    }
  };

  const configService: HostApi["services"]["config"] = effective.config
    ? {
        get: async <T = any>(key: string): Promise<T | undefined> => {
          if (!isOwnConfigKey(pluginId, key)) deny("config:foreign-key");
          const value = await getConfig<T>(key);
          return value === null ? undefined : value;
        },
        set: async (key: string, value: any): Promise<void> => {
          if (!isOwnConfigKey(pluginId, key)) deny("config:foreign-key");
          await setConfig(key, value);
        },
        remove: async (key: string): Promise<boolean> => {
          if (!isOwnConfigKey(pluginId, key)) deny("config:foreign-key");
          await removeConfig(key);
          return true;
        },
      }
    : {
        get: async <T = any>(_key: string): Promise<T | undefined> => deny("config"),
        set: async (_key: string, _value: any): Promise<void> => deny("config"),
        remove: async (_key: string): Promise<boolean> => deny("config"),
      };

  const accountsService = effective.accounts
    ? {
        getAccounts: () => scopedInvoke<any[]>("get_accounts"),
        getSelectedAccount: () => scopedInvoke<string | null>("get_selected_account"),
      }
    : {
        getAccounts: async (): Promise<any[]> => deny("accounts"),
        getSelectedAccount: async (): Promise<string | null> => deny("accounts"),
      };

  const messagesService = effective.messages
    ? { addMessage: (message: any) => addMessage(message) }
    : { addMessage: (_message: any): void => deny("messages") };

  // 启动器服务包含进程启动 / 文件写入等高危能力，不向外部 JS 插件开放。
  const launcherService = new Proxy(
    {},
    {
      get: () => () => deny("launcher"),
    },
  ) as Record<string, any>;

  const nativeApi: HostApi["native"] = effective.native
    ? {
        call: <T = any>(method: string, payload?: any, timeoutMs?: number) =>
          nativeCall<T>(pluginId, method, payload, timeoutMs),
        status: () => nativeStatus(pluginId),
        start: () => nativeStart(pluginId),
        stop: () => nativeStop(pluginId),
      }
    : undefined;

  return {
    React: hostApi.React,
    createElement: hostApi.createElement,
    Fragment: hostApi.Fragment,
    ui: hostApi.ui,
    icons: hostApi.icons,
    router: hostApi.router,
    i18n: hostApi.i18n,
    services: {
      config: configService,
      accounts: accountsService,
      messages: messagesService,
      launcher: launcherService,
    },
    invoke: scopedInvoke,
    listen: async <T = any>(event: string, handler: (payload: T) => void) => {
      const allowed =
        PUBLIC_EVENTS.has(event) ||
        event.startsWith(`plugin:${pluginId}:`) ||
        event === "pluginConfigChanged";
      if (!allowed) deny(`listen:${event}`);
      const unlisten = await listen<T>(event, (e) => handler(e.payload));
      return unlisten;
    },
    http: scopedHttp,
    fetchJson: scopedFetchJson,
    openInAppBrowser: (url: string) => {
      if (!effective.browser) deny("browser");
      openInAppBrowser(url);
    },
    logger: ownLogger,
    resolveLocalized: hostApi.resolveLocalized,
    formatBytes: hostApi.formatBytes,
    readAsset: (targetPluginId: string, path: string) => {
      if (targetPluginId !== pluginId) deny("readAsset:foreign-plugin");
      return readPluginAsset(pluginId, path);
    },
    native: nativeApi,
  };
}
