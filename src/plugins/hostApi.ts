import * as React from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  Link,
  NavLink,
  useLocation,
  useNavigate,
  useParams,
  useSearchParams,
} from "react-router-dom";
import { useTranslation } from "react-i18next";

import * as glassUi from "@/components/ui/glass";
import * as icons from "@/components/icons";
import * as appIcons from "@/components/ui/app-icon";
import { cn } from "@/lib/cn";
import { getConfig, setConfig, removeConfig } from "@/utils/configService";
import { getAccounts, getSelectedAccount } from "@/utils/accountService";
import { addMessage } from "@/utils/messageStore";
import * as launcher from "@/utils/launcherService";
import logger from "@/utils/logger";
import { openInAppBrowser } from "@/stores/inAppBrowser";
import { pluginHttpRequest } from "@/utils/pluginService";
import { formatBytes } from "@/utils/launcherService";
import { resolveLocalized, type HostApi } from "./types";

/**
 * 宿主 API：外部插件通过 `ctx.api` 直接使用宿主的 React / 原生玻璃 UI 组件 /
 * 图标 / 路由 / 配置 / 账户 / 启动器服务，而无需自带依赖包。
 *
 * ⚠️ 所有 UI 组件都来自同一个 React 实例（这里导出的 `api.React`），插件模块里
 * 不要自行打包一份 React，否则会出现 hooks / context 不一致。
 */
export const hostApi: HostApi = {
  React,
  createElement: React.createElement,
  Fragment: React.Fragment,
  ui: {
    ...glassUi,
    ...icons,
    cn,
    // 原生弹窗 / 确认框（如插件需要）
    pushToast: (message: any) => addMessage(message),
  },
  icons: {
    ...icons,
    ...appIcons,
  },
  router: {
    Link,
    NavLink,
    useNavigate,
    useLocation,
    useParams,
    useSearchParams,
  },
  i18n: {
    useTranslation,
  },
  services: {
    config: {
      get: async (key) => {
        const value = await getConfig(key);
        return value === null ? undefined : value;
      },
      set: (key, value) => setConfig(key, value),
      remove: (key) => removeConfig(key),
    },
    accounts: {
      getAccounts: () => getAccounts(),
      getSelectedAccount: () => getSelectedAccount(),
    },
    messages: {
      addMessage: (message) => addMessage(message),
    },
    launcher: {
      ...launcher,
    },
  },
  invoke: <T = any>(cmd: string, args?: Record<string, any>) =>
    invoke<T>(cmd, args),
  listen: async <T = any>(event: string, handler: (payload: T) => void) => {
    const unlisten = await listen<T>(event, (e) => handler(e.payload));
    return unlisten;
  },
  http: (options) => pluginHttpRequest(options),
  fetchJson: async <T = any>(
    url: string,
    options?: Parameters<HostApi["http"]>[0],
  ) => {
    const response = await pluginHttpRequest({
      ...options,
      url,
      method: options?.method ?? "GET",
    });
    if (response.status < 200 || response.status >= 300) {
      throw new Error(`HTTP ${response.status} for ${url}`);
    }
    try {
      return JSON.parse(response.body) as T;
    } catch (error) {
      throw new Error(`Invalid JSON response from ${url}: ${String(error)}`);
    }
  },
  openInAppBrowser: (url: string) => openInAppBrowser(url),
  logger: {
    info: (...args: any[]) => logger.info(args.map(String).join(" "), "Plugin"),
    warn: (...args: any[]) => logger.warn(args.map(String).join(" "), "Plugin"),
    error: (...args: any[]) => logger.error(args.map(String).join(" "), "Plugin"),
    debug: (...args: any[]) => logger.debug(args.map(String).join(" "), "Plugin"),
  },
  resolveLocalized: (text, lang) => resolveLocalized(text, lang),
  formatBytes: (bytes: number) => formatBytes(bytes),
  readAsset: async (pluginId: string, path: string) => {
    try {
      return await invoke<string>("plugin_read_asset", {
        pluginId,
        assetPath: path,
      });
    } catch (error) {
      throw new Error(
        typeof error === "string" ? error : String((error as Error)?.message ?? error),
      );
    }
  },
};
