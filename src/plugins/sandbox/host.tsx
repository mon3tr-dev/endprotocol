import React, { useEffect, useRef, useState } from "react";

import i18n from "@/i18n";
import logger from "@/utils/logger";
import { addMessage } from "@/utils/messageStore";
import { getPluginSource, readPluginAsset } from "@/utils/pluginService";

import {
  isSandboxEnvelope,
  SANDBOX_CHANNEL,
  type GuestToHostMessage,
  type HostToGuestKind,
  type SandboxInitPayload,
  type SandboxRouteSnapshot,
  type SandboxViewKind,
} from "./protocol";
import type {
  HostApi,
  PluginConfigApi,
  PluginGameDefinition,
  PluginPageDefinition,
  PluginPermissions,
  PluginSlotDefinition,
} from "../types";

/**
 * 宿主端 iframe 沙箱桥接。
 *
 * 每个外部 JS 插件对应一个隐藏的 runtime iframe（执行 apply、注册贡献、持有事件监听），
 * 每个可见页面 / 槽位 / 游戏面板对应一个 view iframe（复用同一插件源码但只渲染 UI）。
 * 全部 iframe 均为 `sandbox="allow-scripts"`（无 allow-same-origin）+ CSP connect-src 'none'，
 * 所有能力请求经随机 token 与 event.source 双重校验后交给宿主按有效权限执行。
 */

const APPLY_TIMEOUT_MS = 15000;
const GAME_CALL_TIMEOUT_MS = 30000;
const ALLOWED_PUBLIC_EVENTS = new Set([
  "plugins:ready",
  "game:changed",
  "plugin:activated",
  "plugin:disabled",
  "plugin:unloaded",
  "plugin:uninstalled",
  "plugin:updated",
  "pluginConfigChanged",
]);

export interface SandboxHostServices {
  getEffectivePermissions(pluginId: string): PluginPermissions;
  getScopedApi(pluginId: string): HostApi;
  getConfigApi(pluginId: string): PluginConfigApi;
  registerPage(pluginId: string, meta: PluginPageDefinition): () => void;
  registerSlot(pluginId: string, meta: PluginSlotDefinition): () => void;
  registerGame(pluginId: string, def: PluginGameDefinition): () => void;
  registerLocales(pluginId: string, resources: Record<string, Record<string, any>>): () => void;
  on(pluginId: string, event: string, handler: (payload?: any) => void): () => void;
  emit(pluginId: string, event: string, payload?: any): void;
  onConfigChanged(pluginId: string, handler: (key?: string) => void): () => void;
  notifyConfigChanged(pluginId: string, key?: string): void;
  getLocale(): { language: string; resources: Record<string, any> };
  getRoute(): SandboxRouteSnapshot;
  getTheme(): { dark: boolean };
}

let services: SandboxHostServices | null = null;
let routeSnapshot: SandboxRouteSnapshot = { pathname: "/", search: "", params: {} };
const framesByPlugin = new Map<string, Set<SandboxFrame>>();

/** 由 App 层注入路由快照（宿主 Router 内调用）。 */
export function syncSandboxRoute(route: SandboxRouteSnapshot) {
  routeSnapshot = route;
  broadcast("route", route);
}

export function configureSandboxHost(next: SandboxHostServices) {
  services = next;
}

function broadcast(kind: "route" | "theme" | "locale", payload: any) {
  for (const set of framesByPlugin.values()) {
    for (const frame of set) frame.send(kind, payload);
  }
}

export function broadcastSandboxTheme(dark: boolean) {
  broadcast("theme", { dark });
}

export function broadcastSandboxLocale(language: string) {
  const resources = services?.getLocale() ?? { language, resources: {} };
  broadcast("locale", { language, resources: resources.resources });
}

/** `tauri://localhost` 等非标准 scheme 下 location.origin 可能是 "null"，需手动拼接。 */
function hostOrigin(): string {
  if (window.location.origin && window.location.origin !== "null") {
    return window.location.origin;
  }
  return `${window.location.protocol}//${window.location.host}`;
}

let sandboxDocumentPromise: Promise<string> | null = null;

/**
 * 读取构建期生成的单文件 guest 运行时，组装成 srcdoc。
 * 内联脚本不需要 CORS，兼容 Tauri 内置协议的 `ACAO: <window_origin>` 限制。
 *
 * 安全说明：Tauri 的初始化脚本会注入到所有 frame（包括本沙箱 iframe），因此
 * guest realm 里能看到 `window.__TAURI_INTERNALS__` / `window.ipc` 且不可删除。
 * 但它们无法借此调用后端命令：
 * 1. `connect-src 'none'` 拦截 Tauri 自定义协议 IPC 的 `fetch(ipc://...)` 路径；
 * 2. 回退的 `postMessage` 路径由 wry 以消息来源 URL（`about:srcdoc`）上报，
 *    Tauri `on_message` 将其判为非本地来源，在未配置 remote capability 时直接按 ACL 拒绝，
 *    且响应只回投主 frame，iframe 里的 Promise 永远不落地。改动此处 CSP 或 capabilities
 *    时必须重新核对这两条前提。
 */
function loadSandboxDocument(): Promise<string> {
  if (sandboxDocumentPromise) return sandboxDocumentPromise;
  const promise = (async () => {
    const base = new URL("/", window.location.href);
    const [js, css] = await Promise.all([
      fetchSandboxAsset(new URL("__sandbox/guest.js", base), "guest.js"),
      fetchSandboxAsset(new URL("__sandbox/guest.css", base), "guest.css"),
    ]);
    const origin = hostOrigin().replace(/[";<>]/g, "");
    const csp = [
      "default-src 'none'",
      "script-src 'unsafe-inline' blob:",
      "style-src 'unsafe-inline'",
      `img-src data: blob: ${origin}`,
      "font-src data:",
      "media-src data: blob:",
      "connect-src 'none'",
      "object-src 'none'",
      "frame-src 'none'",
      `base-uri ${origin}`,
      "form-action 'none'",
    ].join("; ");
    const safeJs = js.replace(/<\/script/gi, "<\\/script");
    const safeCss = css.replace(/<\/style/gi, "<\\/style");
    return (
      '<!doctype html><html lang="en"><head><meta charset="UTF-8"/>' +
      `<meta http-equiv="Content-Security-Policy" content="${csp}"/>` +
      `<base href="${origin}/"/><style>${safeCss}</style></head>` +
      '<body class="m-0 p-0 bg-transparent"><div id="sandbox-root"></div>' +
      `<script>${safeJs}</script></body></html>`
    );
  })();
  sandboxDocumentPromise = promise;
  // 只缓存成功结果：首次加载失败（开发服务器尚未就绪 / 重启等）后清除缓存，
  // 否则后续重载会一直复用同一个失败的 Promise，永远只显示 "Failed to fetch"。
  promise.catch(() => {
    if (sandboxDocumentPromise === promise) sandboxDocumentPromise = null;
  });
  return promise;
}

function randomToken(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `${crypto.randomUUID()}-${crypto.randomUUID()}`;
  }
  return Array.from({ length: 4 }, () => Math.random().toString(36).slice(2)).join("-");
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

function looksLikeHtml(text: string): boolean {
  return /^\s*<(?:!doctype\s+html|html)\b/i.test(text);
}

async function fetchSandboxAsset(url: URL, label: string): Promise<string> {
  let response: Response;
  try {
    response = await fetch(url);
  } catch (error) {
    throw new Error(
      `Failed to load plugin sandbox ${label} (${url.href}): ${errorMessage(error)}. ` +
        "Make sure the dev server is running, or rebuild the frontend so __sandbox assets are bundled.",
    );
  }
  if (!response.ok) {
    throw new Error(
      `Plugin sandbox runtime is missing (${label} HTTP ${response.status}); rebuild the frontend first`,
    );
  }
  const text = await response.text();
  // 开发服务器对缺失的静态资源可能回退到 index.html（200），需拦截以免 iframe 静默超时。
  if (looksLikeHtml(text)) {
    throw new Error(
      `Plugin sandbox runtime is missing (${label} returned HTML); rebuild the frontend first`,
    );
  }
  return text;
}

function resolveApiPath(api: any, path: string): unknown {
  let current: any = api;
  for (const part of path.split(".").slice(1)) {
    if (part === "__proto__" || part === "prototype" || part === "constructor") return undefined;
    if (current === null || current === undefined) return undefined;
    current = current[part];
  }
  return current;
}

/** 将宿主回调（api / onProgress）替换为沙箱可识别的句柄，供 guest 复原。 */
function encodeGameArgs(args: any[]): { args: any[]; needsProgress: boolean } {
  let needsProgress = false;
  const encode = (value: any): any => {
    if (typeof value === "function") {
      needsProgress = true;
      return { __epRpcArg: "progress" };
    }
    if (Array.isArray(value)) return value.map(encode);
    if (value && typeof value === "object") {
      const next: Record<string, any> = {};
      for (const [key, child] of Object.entries(value)) {
        if (key === "api") {
          next[key] = { __epRpcArg: "api" };
        } else if (key === "onProgress" && typeof child === "function") {
          needsProgress = true;
          next[key] = { __epRpcArg: "progress" };
        } else {
          next[key] = encode(child);
        }
      }
      return next;
    }
    return value;
  };
  return { args: args.map(encode), needsProgress };
}

/** 将传给 view iframe 的 props 中的函数替换为句柄，避免 structured clone 失败。 */
function encodeViewProps(
  value: any,
  callbacks: Map<string, Function>,
  prefix = "",
  seen: WeakSet<object> = new WeakSet(),
): any {
  if (typeof value === "function") {
    const path = prefix || "root";
    callbacks.set(path, value);
    return { __epViewFn: path };
  }
  // symbol / DOM 节点 / React 元素都无法 structured clone（例如 hostApi.React 的
  // Symbol(react.activity)），统一丢弃而不是让 postMessage 直接抛 DataCloneError。
  if (typeof value === "symbol" || value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== "object") return value;
  if (value instanceof Element || value instanceof Node) return undefined;
  if ("$$typeof" in value) return undefined;
  if (seen.has(value)) return undefined;
  seen.add(value);
  if (Array.isArray(value)) {
    return value.map((item, index) =>
      encodeViewProps(item, callbacks, `${prefix}[${index}]`, seen),
    );
  }
  if (value instanceof Date) return value.toISOString();
  const out: Record<string, any> = {};
  for (const [key, child] of Object.entries(value)) {
    out[key] = encodeViewProps(child, callbacks, prefix ? `${prefix}.${key}` : key, seen);
  }
  return out;
}

/** 视图 props 不携带宿主 API 对象：guest 会用自身的能力代理覆盖 `api`。 */
function stripHostApi(props?: Record<string, unknown>): Record<string, unknown> | undefined {
  if (!props) return props;
  if (!("api" in props)) return props;
  const { api: _api, ...rest } = props as Record<string, unknown>;
  return rest;
}

interface PendingGameResult {
  resolve: (value: any) => void;
  reject: (error: Error) => void;
  timer: number;
}

abstract class SandboxFrame {
  readonly iframe: HTMLIFrameElement;
  readonly pluginId: string;
  readonly token: string;
  protected readonly initPayload: SandboxInitPayload;
  protected readonly pendingGames = new Map<string, PendingGameResult>();
  protected readonly registrations = new Map<string, () => void>();
  protected readonly eventOffs = new Map<string, () => void>();
  protected readonly tauriEventOffs = new Map<string, () => void>();
  protected readonly configOffs = new Set<() => void>();
  protected readonly progressCallbacks = new Map<string, (progress: any) => void>();
  protected progressSeq = 0;
  protected disposed = false;
  private readonly messageHandler: (event: MessageEvent) => void;

  constructor(pluginId: string, payload: Omit<SandboxInitPayload, "token" | "pluginId">) {
    if (!services) throw new Error("Sandbox host is not configured");
    this.pluginId = pluginId;
    this.token = randomToken();
    this.initPayload = { ...payload, pluginId };

    this.iframe = document.createElement("iframe");
    this.iframe.setAttribute("sandbox", "allow-scripts");
    this.iframe.setAttribute("referrerpolicy", "no-referrer");
    this.iframe.className = "block w-full border-0 bg-transparent";

    this.messageHandler = (event) => this.handleMessage(event);
    window.addEventListener("message", this.messageHandler);
    let set = framesByPlugin.get(pluginId);
    if (!set) {
      set = new Set();
      framesByPlugin.set(pluginId, set);
    }
    set.add(this);
  }

  /** 在 iframe 已挂载到 DOM 且消息监听已就绪后调用，注入 srcdoc。 */
  load(): Promise<void> {
    return loadSandboxDocument().then((doc) => {
      if (!this.disposed) this.iframe.srcdoc = doc;
    });
  }

  send(kind: HostToGuestKind, payload?: any, id?: string) {
    if (this.disposed) return;
    const win = this.iframe.contentWindow;
    if (!win) return;
    win.postMessage(
      { channel: SANDBOX_CHANNEL, token: this.token, kind, payload, id },
      "*",
    );
  }

  protected handleMessage(event: MessageEvent) {
    if (this.disposed || event.source !== this.iframe.contentWindow) return;
    const data = event.data;
    if (!data || typeof data !== "object" || data.channel !== SANDBOX_CHANNEL) return;
    if (!isSandboxEnvelope(data) || data.token !== this.token) return;
    const msg = data as GuestToHostMessage;
    switch (msg.kind) {
      case "call":
        this.handleCall(msg.payload!.path, msg.payload!.args ?? [], msg.id!);
        return;
      case "gameResult": {
        const entry = this.pendingGames.get(msg.payload!.id);
        if (!entry) return;
        window.clearTimeout(entry.timer);
        this.pendingGames.delete(msg.payload!.id);
        if (msg.payload!.ok) entry.resolve(msg.payload!.result);
        else entry.reject(new Error(msg.payload!.error || "Plugin game call failed"));
        return;
      }
      case "progressInvoke": {
        const fn = this.progressCallbacks.get(msg.payload!.callId);
        if (typeof fn === "function") {
          try {
            void fn(msg.payload!.progress);
          } catch (error) {
            logger.warn(
              `[plugin:${this.pluginId}] progress callback failed: ${errorMessage(error)}`,
              "Plugins",
            );
          }
        }
        return;
      }
      case "viewError":
        logger.warn(`[plugin:${this.pluginId}:sandbox] ${msg.payload!.message}`, "Plugins");
        return;
      case "applyResult":
        this.onApplyResult(Boolean(msg.payload!.ok), msg.payload!.error);
        return;
      case "viewResize":
        this.onViewResize(msg.payload!.height);
        return;
    }
  }

  protected abstract onApplyResult(ok: boolean, error?: string): void;
  protected onViewResize(_height: number): void {}
  protected handleViewCallback(_path: string, _args: any[]): any {
    return null;
  }

  private handleCall(path: string, args: any[], id: string) {
    const host = services;
    if (!host) return;
    const reply = (ok: boolean, result?: any, error?: string) =>
      this.send("callResult", { id, ok, result, error }, id);

    const run = async () => {
      const pluginId = this.pluginId;
      const effective = host.getEffectivePermissions(pluginId);

      if (path === "config.get") {
        return host.getConfigApi(pluginId).get(args[0]);
      }
      if (path === "config.set") {
        const result = await host.getConfigApi(pluginId).set(args[0], args[1]);
        host.notifyConfigChanged(pluginId, args[0]);
        return result;
      }
      if (path === "config.remove") {
        const result = await host.getConfigApi(pluginId).remove(args[0]);
        host.notifyConfigChanged(pluginId, args[0]);
        return result;
      }
      if (path === "config.onChange") {
        const off = host.onConfigChanged(pluginId, (key) =>
          this.send("event", { event: "pluginConfigChanged", payload: { key }, scope: "config" }),
        );
        this.configOffs.add(off);
        return null;
      }
      if (path === "config.offChange") {
        for (const off of Array.from(this.configOffs)) {
          off();
          this.configOffs.delete(off);
        }
        return null;
      }
      if (path === "readAsset") {
        if (args[0] !== pluginId) throw new Error("Permission denied: foreign plugin asset");
        return readPluginAsset(pluginId, String(args[1] ?? ""));
      }
      if (path === "log") {
        const level = String(args[0] ?? "info");
        const text = `[plugin:${pluginId}:sandbox] ${(args[1] ?? []).map(String).join(" ")}`;
        if (level === "error") logger.error(text, "Plugin");
        else if (level === "warn") logger.warn(text, "Plugin");
        else if (level === "debug") logger.debug(text, "Plugin");
        else logger.info(text, "Plugin");
        return null;
      }

      if (
        path === "registerPage" ||
        path === "registerSlot" ||
        path === "registerGame" ||
        path === "registerLocales"
      ) {
        // view iframe 只捕获组件，不向宿主重复注册
        if (this.initPayload.mode === "view") return `view-noop-${randomToken()}`;
        const regId = randomToken();
        let dispose: () => void;
        if (path === "registerPage") {
          dispose = host.registerPage(pluginId, args[0] as PluginPageDefinition);
        } else if (path === "registerSlot") {
          dispose = host.registerSlot(pluginId, args[0] as PluginSlotDefinition);
        } else if (path === "registerLocales") {
          dispose = host.registerLocales(pluginId, args[0]);
        } else {
          dispose = host.registerGame(pluginId, createProxiedGameDefinition(this, args[0]));
        }
        if (this.disposed) {
          dispose.call(null);
          return null;
        }
        this.registrations.set(regId, dispose);
        return regId;
      }
      if (path === "unregister") {
        const dispose = this.registrations.get(String(args[0]));
        if (typeof dispose === "function") {
          this.registrations.delete(String(args[0]));
          dispose();
        }
        return null;
      }
      if (path === "api.listen") {
        const event = String(args[0] ?? "");
        const key = `tauri:${event}`;
        if (!this.tauriEventOffs.has(key)) {
          const off = await host.getScopedApi(pluginId).listen(event, (payload) =>
            this.send("event", { event, payload, scope: "api" }),
          );
          if (this.disposed) {
            off();
          } else {
            this.tauriEventOffs.set(key, off);
          }
        }
        return null;
      }
      if (path === "on") {
        const event = String(args[0] ?? "");
        const key = `ctx:${event}`;
        if (!this.eventOffs.has(key)) {
          const off = host.on(pluginId, event, (payload) =>
            this.send("event", { event, payload, scope: "ctx" }),
          );
          this.eventOffs.set(key, off);
        }
        return null;
      }
      if (path === "off") {
        const scope = String(args[1] ?? "ctx");
        const event = String(args[0] ?? "");
        if (scope === "api") {
          const offTauri = this.tauriEventOffs.get(`tauri:${event}`);
          if (offTauri) offTauri();
          this.tauriEventOffs.delete(`tauri:${event}`);
        } else {
          const key = `${scope}:${event}`;
          const off = this.eventOffs.get(key);
          if (off) off.call(null);
          this.eventOffs.delete(key);
        }
        return null;
      }
      if (path === "viewFn") {
        return this.handleViewCallback(
          String(args[0] ?? ""),
          Array.isArray(args[1]) ? args[1] : [],
        );
      }
      if (path === "emit") {
        const event = String(args[0] ?? "");
        if (!ALLOWED_PUBLIC_EVENTS.has(event) && !event.startsWith(`plugin:${pluginId}:`)) {
          throw new Error(`Permission denied: emit '${event}'`);
        }
        host.emit(pluginId, event, args[1]);
        return null;
      }
      if (path === "api.ui.pushToast") {
        if (!effective.messages) throw new Error("Permission denied: messages");
        addMessage(args[0]);
        return null;
      }
      if (path === "api.router.navigate") {
        window.dispatchEvent(
          new CustomEvent("ep-sandbox-navigate", { detail: { to: String(args[0] ?? "/") } }),
        );
        return null;
      }
      if (path === "api.i18n.changeLanguage") {
        void i18n.changeLanguage(String(args[0] ?? "zh"));
        broadcastSandboxLocale(i18n.language);
        return null;
      }
      if (path.startsWith("api.")) {
        const fn = resolveApiPath(host.getScopedApi(pluginId), path);
        if (typeof fn !== "function") {
          throw new Error(`Unsupported host capability '${path}'`);
        }
        return Reflect.apply(fn, undefined, args);
      }
      throw new Error(`Unknown sandbox call '${path}'`);
    };

    void run().then(
      (result) => reply(true, result ?? null),
      (error) => reply(false, null, errorMessage(error)),
    );
  }

  callGame(gameId: string, method: string, args: any[]): Promise<any> {
    return new Promise((resolve, reject) => {
      const id = randomToken();
      const { args: encoded, needsProgress } = encodeGameArgs(args);
      let progressId: string | undefined;
      if (needsProgress) {
        progressId = `prog-${++this.progressSeq}-${id}`;
        const fn = args.find((arg) => arg && typeof arg.onProgress === "function")?.onProgress;
        if (typeof fn === "function") this.progressCallbacks.set(progressId, fn);
      }
      const timer = window.setTimeout(() => {
        this.pendingGames.delete(id);
        if (progressId) this.progressCallbacks.delete(progressId);
        reject(new Error(`Plugin game call '${gameId}:${method}' timed out`));
      }, GAME_CALL_TIMEOUT_MS);
      this.pendingGames.set(id, {
        resolve: (value) => {
          if (progressId) this.progressCallbacks.delete(progressId);
          resolve(value);
        },
        reject: (error) => {
          if (progressId) this.progressCallbacks.delete(progressId);
          reject(error);
        },
        timer,
      });
      this.send("gameCall", { gameId, method, args: encoded, id, progressId }, id);
    });
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.send("unmount");
    window.removeEventListener("message", this.messageHandler);
    for (const entry of this.pendingGames.values()) window.clearTimeout(entry.timer);
    this.pendingGames.clear();
    this.progressCallbacks.clear();
    this.eventOffs.forEach((off) => off());
    this.eventOffs.clear();
    this.tauriEventOffs.forEach((off) => off());
    this.tauriEventOffs.clear();
    this.configOffs.forEach((off) => off());
    this.configOffs.clear();
    this.registrations.forEach((dispose) => dispose());
    this.registrations.clear();
    framesByPlugin.get(this.pluginId)?.delete(this);
    this.iframe.remove();
  }
}

type GameFnDescriptor = { __epRpcFn: true; gameId: string; method: string };

function isGameFnDescriptor(value: unknown): value is GameFnDescriptor {
  return (
    !!value &&
    typeof value === "object" &&
    (value as GameFnDescriptor).__epRpcFn === true &&
    typeof (value as GameFnDescriptor).method === "string"
  );
}

function createProxiedGameDefinition(
  frame: SandboxFrame,
  serialized: any,
): PluginGameDefinition {
  const gameId = String(serialized?.id ?? "");
  const call = (method: string, args: any[]) => frame.callGame(gameId, method, args);
  const launcherRaw = serialized?.launcher ?? {};
  const launcher: PluginGameDefinition["launcher"] = {};
  if (typeof launcherRaw.processName === "string" && launcherRaw.processName.trim()) {
    launcher.processName = launcherRaw.processName.trim();
  }

  if (isGameFnDescriptor(launcherRaw.status)) {
    launcher.status = (args) => call("status", [args]);
  }
  if (isGameFnDescriptor(launcherRaw.detectChannel)) {
    launcher.detectChannel = (args) => call("detectChannel", [args]);
  }
  if (isGameFnDescriptor(launcherRaw.launch)) {
    launcher.launch = (args) => call("launch", [args]);
  }
  if (isGameFnDescriptor(launcherRaw.stop)) {
    launcher.stop = (args) => call("stop", [args]);
  }
  if (isGameFnDescriptor(launcherRaw.install)) {
    launcher.install = (args) => call("install", [args]);
  }
  if (isGameFnDescriptor(launcherRaw.verify)) {
    launcher.verify = (args) => call("verify", [args]);
  }
  if (isGameFnDescriptor(launcherRaw.preload)) {
    launcher.preload = (args) => call("preload", [args]);
  }
  if (isGameFnDescriptor(launcherRaw.cancel)) {
    launcher.cancel = (args) => call("cancel", [args]);
  }
  if (Array.isArray(launcherRaw.actions)) {
    launcher.actions = launcherRaw.actions
      .filter((action: any) => isGameFnDescriptor(action))
      .map((action: any) => ({
        id: action.id,
        label: action.label,
        description: action.description,
        tone: action.tone,
        disabled: action.disabled,
        run: (args: any) => call(action.method, [args]),
      }));
  }
  if (launcherRaw.panel?.__epRpcPanel) {
    launcher.panel = makeSandboxViewComponent(frame.pluginId, "gamePanel", gameId);
  }

  const def: PluginGameDefinition = {
    id: gameId,
    name: serialized.name,
    icon: serialized.icon,
    order: serialized.order,
    channels: serialized.channels ?? [],
    defaultChannel: serialized.defaultChannel ?? "",
    dx11: serialized.dx11,
    launcher: Object.keys(launcher).length > 0 ? launcher : undefined,
  };
  if (isGameFnDescriptor(serialized.pageData)) {
    def.pageData = (args) => call("pageData", [args]);
  } else if (serialized.pageData) {
    def.pageData = serialized.pageData;
  }
  return def;
}

/** 生成一个渲染到沙箱 view iframe 的宿主代理组件。 */
export function makeSandboxViewComponent(
  pluginId: string,
  kind: SandboxViewKind,
  key: string,
): React.ComponentType<any> {
  const ViewComponent: React.FC<any> = (props) => (
    <SandboxView pluginId={pluginId} kind={kind} viewKey={key} viewProps={props} />
  );
  ViewComponent.displayName = `SandboxView(${pluginId}:${kind}:${key})`;
  return ViewComponent;
}

export interface SandboxViewProps {
  pluginId: string;
  kind: SandboxViewKind;
  viewKey: string;
  viewProps?: Record<string, unknown>;
}

/** 宿主侧可见的沙箱视图：内部 iframe 渲染插件的页面 / 槽位 / 游戏面板。 */
export const SandboxView: React.FC<SandboxViewProps> = ({
  pluginId,
  kind,
  viewKey,
  viewProps,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [error, setError] = useState<string | null>(null);
  const frameRef = useRef<InnerViewSandbox | null>(null);
  const sandboxProps = stripHostApi(viewProps);
  const propsKey = JSON.stringify(sandboxProps ?? {});

  useEffect(() => {
    const host = services;
    const container = containerRef.current;
    if (!host || !container) {
      setError("Sandbox host is not initialized");
      return;
    }
    let active = true;
    let frame: InnerViewSandbox | null = null;
    void getPluginSource(pluginId)
      .then((source) => {
        if (!active || !containerRef.current) return;
        frame = new InnerViewSandbox(pluginId, {
          mode: "view",
          source,
          manifest: { id: pluginId, name: pluginId },
          effective: host.getEffectivePermissions(pluginId),
          configKey: `plugin_config.${pluginId}`,
          locale: host.getLocale(),
          route: routeSnapshot,
          theme: host.getTheme(),
          view: { kind, key: viewKey, props: sandboxProps },
        }, () => {}, setError);
        frameRef.current = frame;
        frame.iframe.style.height = "240px";
        containerRef.current.appendChild(frame.iframe);
        void frame.load().catch((err) => setError(errorMessage(err)));
      })
      .catch((err) => setError(errorMessage(err)));
    return () => {
      active = false;
      frame?.dispose();
      frameRef.current = null;
    };
    // props 变化由下面的 effect 单独处理，避免重建 iframe
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pluginId, kind, viewKey]);

  frameRef.current?.setRawProps(sandboxProps);

  useEffect(() => {
    frameRef.current?.updateViewProps(sandboxProps);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [propsKey]);

  return (
    <div className="w-full">
      <div ref={containerRef} className="w-full" />
      {error && (
        <div className="rounded-xl border border-danger/40 bg-danger/10 p-4 text-sm text-danger-text">
          {i18n.t("plugins.sandbox.load_failed")}: {error}
        </div>
      )}
    </div>
  );
};

class InnerViewSandbox extends SandboxFrame {
  private readonly onResize: (height: number) => void;
  private readonly onError: (error: string | null) => void;
  private readonly helloHandler: (event: MessageEvent) => void;
  private readonly viewCallbacks = new Map<string, Function>();
  private rawProps: Record<string, unknown> | undefined;

  constructor(
    pluginId: string,
    payload: Omit<SandboxInitPayload, "token" | "pluginId">,
    onResize: (height: number) => void,
    onError: (error: string | null) => void,
  ) {
    super(pluginId, payload);
    this.onResize = onResize;
    this.onError = onError;
    this.rawProps = payload.view?.props;
    this.encodeProps();
    this.helloHandler = (event: MessageEvent) => {
      if (
        event.source === this.iframe.contentWindow &&
        event.data?.channel === SANDBOX_CHANNEL &&
        event.data?.kind === "hello"
      ) {
        this.send("init", this.initPayload);
      }
    };
    window.addEventListener("message", this.helloHandler);
  }

  private encodeProps(): Record<string, any> {
    this.viewCallbacks.clear();
    const encoded = encodeViewProps(this.rawProps ?? {}, this.viewCallbacks);
    if (this.initPayload.view) this.initPayload.view.props = encoded;
    return encoded;
  }

  /** 仅更新原始 props 引用（保证宿主回调始终是最新闭包，不触发 iframe 重渲染）。 */
  setRawProps(props?: Record<string, unknown>) {
    this.rawProps = props;
  }

  updateViewProps(props?: Record<string, unknown>) {
    if (!this.initPayload.view) return;
    this.rawProps = props;
    this.send("viewProps", this.encodeProps());
  }

  protected handleViewCallback(path: string, args: any[]): any {
    const fn = this.viewCallbacks.get(path);
    if (typeof fn !== "function") {
      throw new Error(`Unknown view callback '${path}'`);
    }
    return fn(...args);
  }

  protected onApplyResult(ok: boolean, error?: string) {
    if (!ok) this.onError(error ?? "Sandbox view initialization failed");
    else this.onError(null);
  }

  protected onViewResize(height: number) {
    const next = Math.max(120, Math.min(height, 4000));
    this.iframe.style.height = `${next}px`;
    this.onResize(next);
  }

  dispose() {
    window.removeEventListener("message", this.helloHandler);
    super.dispose();
  }
}

/** 外部插件的 runtime iframe（隐藏），负责执行插件、注册贡献并桥接游戏回调。 */
export class PluginSandbox {
  private readonly frame: InnerRuntimeSandbox;

  constructor(options: {
    pluginId: string;
    source: string;
    manifest: SandboxInitPayload["manifest"];
    effective: PluginPermissions;
    configKey: string;
  }) {
    this.frame = new InnerRuntimeSandbox(options.pluginId, {
      mode: "runtime",
      source: options.source,
      manifest: options.manifest,
      effective: options.effective,
      configKey: options.configKey,
      locale: services?.getLocale() ?? { language: "zh", resources: {} },
      route: routeSnapshot,
      theme: services?.getTheme() ?? { dark: true },
    });
    this.frame.iframe.className =
      "pointer-events-none fixed left-0 top-0 h-0 w-0 border-0 opacity-0";
    this.frame.iframe.setAttribute("aria-hidden", "true");
    this.frame.iframe.tabIndex = -1;
    document.body.appendChild(this.frame.iframe);
    void this.frame.load().catch((error) => this.frame.rejectReady(error));
  }

  get ready(): Promise<void> {
    return this.frame.ready;
  }

  callGame(gameId: string, method: string, args: any[]): Promise<any> {
    return this.frame.callGame(gameId, method, args);
  }

  sendEvent(event: string, payload: any, scope: "ctx" | "api" | "config") {
    this.frame.send("event", { event, payload, scope });
  }

  dispose() {
    this.frame.dispose();
  }
}

class InnerRuntimeSandbox extends SandboxFrame {
  readonly ready: Promise<void>;
  private resolveReady!: () => void;
  private rejectReadyInternal!: (error: Error) => void;
  private readonly timer: number;
  private readonly helloHandler: (event: MessageEvent) => void;

  constructor(pluginId: string, payload: Omit<SandboxInitPayload, "token" | "pluginId">) {
    super(pluginId, payload);
    this.ready = new Promise<void>((resolve, reject) => {
      this.resolveReady = resolve;
      this.rejectReadyInternal = reject;
    });
    this.timer = window.setTimeout(() => {
      this.rejectReady(new Error("Sandbox plugin did not become ready within 15s"));
    }, APPLY_TIMEOUT_MS);
    this.helloHandler = (event: MessageEvent) => {
      if (
        event.source === this.iframe.contentWindow &&
        event.data?.channel === SANDBOX_CHANNEL &&
        event.data?.kind === "hello"
      ) {
        this.send("init", this.initPayload);
      }
    };
    window.addEventListener("message", this.helloHandler);
  }

  rejectReady(error: unknown) {
    window.clearTimeout(this.timer);
    this.rejectReadyInternal(new Error(errorMessage(error)));
  }

  protected onApplyResult(ok: boolean, error?: string) {
    window.clearTimeout(this.timer);
    if (ok) this.resolveReady();
    else this.rejectReadyInternal(new Error(error || "Sandbox plugin activation failed"));
  }

  dispose() {
    window.clearTimeout(this.timer);
    window.removeEventListener("message", this.helloHandler);
    super.dispose();
  }
}
