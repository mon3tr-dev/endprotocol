import * as React from "react";
import * as ReactJsxRuntime from "react/jsx-runtime";
import * as ReactI18next from "react-i18next";
import * as ReactRouterDom from "react-router-dom";
import * as EchartsCore from "echarts/core";
import * as EchartsCharts from "echarts/charts";
import * as EchartsComponents from "echarts/components";
import * as EchartsRenderers from "echarts/renderers";
import { invoke as tauriInvoke } from "@tauri-apps/api/core";

import * as Glass from "@/components/ui/glass";
import * as AppIcon from "@/components/ui/app-icon";
import * as Icons from "@/components/icons";
import * as GlobalAlert from "@/components/ui/global-alert";
import * as PageHeaderModule from "@/components/ui/page-header";
import * as LoggerModule from "@/utils/logger";
import * as MessageStore from "@/utils/messageStore";
import * as ConfigService from "@/utils/configService";
import * as InAppBrowser from "@/stores/inAppBrowser";
import * as MediaQuery from "@/hooks/useMediaQuery";

/**
 * 内置插件与宿主共享同一套 React / 组件 / 工具实例：插件 IIFE 代码通过
 * `globalThis.__EP_PLUGIN_HOST__.modules` 读取这些模块，避免打进第二份 React。
 */
export function installBuiltinPluginHost(): void {
  const jsxRuntime = ReactJsxRuntime as typeof ReactJsxRuntime & {
    jsxDEV?: unknown;
  };
  (globalThis as Record<string, unknown>).__EP_PLUGIN_HOST__ = {
    modules: {
      react: React,
      "react/jsx-runtime": {
        Fragment: jsxRuntime.Fragment,
        jsx: jsxRuntime.jsx,
        jsxs: jsxRuntime.jsxs,
        jsxDEV: jsxRuntime.jsxDEV,
      },
      "react-i18next": ReactI18next,
      "react-router-dom": ReactRouterDom,
      "@tauri-apps/api/core": { invoke: tauriInvoke },
      "echarts/core": EchartsCore,
      "echarts/charts": EchartsCharts,
      "echarts/components": EchartsComponents,
      "echarts/renderers": EchartsRenderers,
      "@/components/ui/glass": Glass,
      "@/components/ui/app-icon": AppIcon,
      "@/components/icons": Icons,
      "@/components/ui/global-alert": GlobalAlert,
      "@/components/ui/page-header": PageHeaderModule,
      "@/utils/logger": LoggerModule,
      "@/utils/messageStore": MessageStore,
      "@/utils/configService": ConfigService,
      "@/stores/inAppBrowser": InAppBrowser,
      "@/hooks/useMediaQuery": MediaQuery,
    },
    invoke: (command: string, args?: Record<string, unknown>) =>
      tauriInvoke(command, args),
  };
}
