import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { useMemo } from "react";

import * as glassUi from "@/components/ui/glass";
import * as icons from "@/components/icons";
import * as appIcons from "@/components/ui/app-icon";
import { cn } from "@/lib/cn";

import {
  isSandboxEnvelope,
  SANDBOX_CHANNEL,
  type GuestToHostKind,
  type HostToGuestMessage,
  type SandboxInitPayload,
  type SandboxRouteSnapshot,
  type SandboxViewKind,
} from "./protocol";
import {
  resolveLocalized,
  type HostApi,
  type PluginConfigApi,
  type PluginContext,
  type PluginGameDefinition,
  type PluginPageDefinition,
  type PluginSlotDefinition,
} from "../types";

/**
 * 沙箱 guest 运行时：运行在无 allow-same-origin 的 iframe 内。
 *
 * 插件源码通过 Blob ESM 动态导入，获得的 `ctx` 全部是 postMessage RPC 代理；
 * guest 只持有 iframe 内独立的 React 实例与 UI 组件副本，不接触宿主任何全局对象。
 */

type ComponentTypeAny = React.ComponentType<any>;

let token = "";
let initPayload: SandboxInitPayload | null = null;
let ctxProxy: PluginContext | null = null;
let apiProxy: HostApi | null = null;
let reactRoot: Root | null = null;
let resizeObserver: ResizeObserver | null = null;
let updateViewProps: ((props?: Record<string, any>) => void) | null = null;
let lastViewProps: Record<string, any> | undefined;
let rerenderView: (() => void) | null = null;

const pendingCalls = new Map<
  string,
  { resolve: (value: any) => void; reject: (error: Error) => void; timer: number }
>();
const ctxHandlers = new Map<string, Set<(payload?: any) => void>>();
const apiHandlers = new Map<string, Set<(payload?: any) => void>>();
const configHandlers = new Set<(key?: string) => void>();
const localDisposers: Array<() => void> = [];
const gameHandlers = new Map<string, (...args: any[]) => any>();
const capturedPages = new Map<string, PluginPageDefinition>();
const capturedSlots = new Map<string, PluginSlotDefinition>();
const capturedPanels = new Map<string, ComponentTypeAny>();

const CALL_TIMEOUT_MS = 20000;

const SandboxLocaleContext = React.createContext<{
  language: string;
  resources: Record<string, any>;
}>({ language: "zh", resources: {} });
const SandboxRouteContext = React.createContext<SandboxRouteSnapshot>({
  pathname: "/",
  search: "",
  params: {},
});

function send(kind: GuestToHostKind, payload?: any, id?: string) {
  if (!token) return;
  window.parent.postMessage(
    { channel: SANDBOX_CHANNEL, token, kind, payload, id },
    "*",
  );
}

function nextId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function callHost<T = any>(
  path: string,
  args: any[] = [],
  timeoutMs: number = CALL_TIMEOUT_MS,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const id = nextId();
    const timer = window.setTimeout(() => {
      pendingCalls.delete(id);
      reject(new Error(`Sandbox host call '${path}' timed out`));
    }, timeoutMs);
    pendingCalls.set(id, { resolve, reject, timer });
    send("call", { path, args, id }, id);
  });
}

function notifyHost(path: string, args: any[] = []): void {
  void callHost(path, args).catch(() => {
    // 通知类调用失败不阻塞插件
  });
}

/** 任意层级 RPC 代理：api.services.config.get(...) → callHost("api.services.config.get", args) */
function createRpcProxy<T = any>(path: string, depth = 0): T {
  if (depth > 10) {
    return (undefined as unknown) as T;
  }
  const fn = (...args: any[]) => callHost(path, args);
  return new Proxy(fn, {
    get(_target, prop) {
      if (prop === "then" || prop === "toJSON" || prop === Symbol.toPrimitive) {
        return undefined;
      }
      if (typeof prop === "symbol") return undefined;
      return createRpcProxy(`${path}.${prop}`, depth + 1);
    },
    apply(_target, _thisArg, args) {
      return callHost(path, args);
    },
  }) as T;
}

function translate(
  key: string,
  language: string,
  resources: Record<string, any>,
  options?: Record<string, any>,
): string {
  const bundle =
    resources[language] ?? resources[language.split("-")[0]] ?? resources.zh ?? resources.en ?? {};
  const fallback = resources.en ?? resources.zh ?? {};
  let value = bundle[key] ?? fallback[key] ?? key;
  if (typeof value !== "string") return key;
  if (options) {
    value = value.replace(/\{\{\s*(\w+)\s*\}\}/g, (match, name) =>
      options[name] !== undefined ? String(options[name]) : match,
    );
  }
  return value;
}

function useSandboxTranslation(): [
  (key: string, options?: Record<string, any>) => string,
  { language: string; changeLanguage: (lng: string) => void },
  boolean,
] {
  const { language, resources } = React.useContext(SandboxLocaleContext);
  return [
    (key, options) => translate(key, language, resources, options),
    {
      language,
      changeLanguage: (lng) => notifyHost("api.i18n.changeLanguage", [lng]),
    },
    true,
  ];
}

const SandboxLink = React.forwardRef<
  HTMLAnchorElement,
  React.AnchorHTMLAttributes<HTMLAnchorElement> & { to: string | number }
>(function SandboxLink({ to, className, children, onClick, ...rest }, ref) {
  const path = String(to);
  return (
    <a
      {...rest}
      ref={ref}
      href={path}
      className={className}
      onClick={(event) => {
        onClick?.(event);
        if (
          event.defaultPrevented ||
          event.button !== 0 ||
          event.metaKey ||
          event.ctrlKey ||
          event.shiftKey ||
          event.altKey
        ) {
          return;
        }
        event.preventDefault();
        notifyHost("api.router.navigate", [path]);
      }}
    >
      {children}
    </a>
  );
});

const SandboxNavLink = React.forwardRef<
  HTMLAnchorElement,
  Omit<React.AnchorHTMLAttributes<HTMLAnchorElement>, "className"> & {
    to: string | number;
    className?: string | ((props: { isActive: boolean }) => string);
  }
>(function SandboxNavLink({ to, className, children, ...rest }, ref) {
  const route = React.useContext(SandboxRouteContext);
  const path = String(to);
  const isActive = route.pathname === path || (path !== "/" && route.pathname.startsWith(`${path}/`));
  const resolvedClass = typeof className === "function" ? className({ isActive }) : className;
  return (
    <SandboxLink
      {...rest}
      ref={ref as any}
      to={path}
      className={resolvedClass}
      aria-current={isActive ? "page" : undefined}
    >
      {children}
    </SandboxLink>
  );
});

function useSandboxNavigate() {
  return (to: string | number, _options?: any) => {
    notifyHost("api.router.navigate", [String(to)]);
  };
}

function useSandboxLocation(): SandboxRouteSnapshot {
  return React.useContext(SandboxRouteContext);
}

function useSandboxParams(): Record<string, string> {
  return React.useContext(SandboxRouteContext).params;
}

function useSandboxSearchParams(): [URLSearchParams, (next: URLSearchParams | Record<string, string>) => void] {
  const { search } = React.useContext(SandboxRouteContext);
  const params = useMemo(() => new URLSearchParams(search), [search]);
  return [
    params,
    (next) => {
      const sp = next instanceof URLSearchParams ? next : new URLSearchParams(next);
      notifyHost("api.router.navigate", [`?${sp.toString()}`]);
    },
  ];
}

function formatBytesLocal(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const k = 1024;
  const sizes = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.min(sizes.length - 1, Math.floor(Math.log(bytes) / Math.log(k)));
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(2))} ${sizes[i]}`;
}

function createSandboxApi(effective: PluginContext["manifest"]["permissions"]): HostApi {
  const rpc = createRpcProxy<HostApi>("api");
  const logger = {
    info: (...args: any[]) => notifyHost("log", ["info", args.map(String)]),
    warn: (...args: any[]) => notifyHost("log", ["warn", args.map(String)]),
    error: (...args: any[]) => notifyHost("log", ["error", args.map(String)]),
    debug: (...args: any[]) => notifyHost("log", ["debug", args.map(String)]),
  };
  return {
    invoke: rpc.invoke,
    http: rpc.http,
    fetchJson: rpc.fetchJson,
    openInAppBrowser: rpc.openInAppBrowser,
    readAsset: rpc.readAsset,
    services: {
      config: rpc.services.config,
      accounts: rpc.services.accounts,
      messages: rpc.services.messages,
      launcher: rpc.services.launcher,
    },
    React,
    createElement: React.createElement,
    Fragment: React.Fragment,
    ui: {
      ...glassUi,
      ...icons,
      cn,
      pushToast: (message: any) => notifyHost("api.ui.pushToast", [message]),
    },
    icons: {
      ...icons,
      ...appIcons,
    },
    router: {
      Link: SandboxLink,
      NavLink: SandboxNavLink,
      useNavigate: useSandboxNavigate,
      useLocation: useSandboxLocation,
      useParams: useSandboxParams,
      useSearchParams: useSandboxSearchParams,
    },
    i18n: {
      useTranslation: useSandboxTranslation,
    },
    logger,
    resolveLocalized,
    formatBytes: formatBytesLocal,
    listen: async <T = any>(event: string, handler: (payload: T) => void) => {
      let set = apiHandlers.get(event);
      const first = !set;
      if (!set) {
        set = new Set();
        apiHandlers.set(event, set);
      }
      set.add(handler);
      if (first) await callHost("api.listen", [event]);
      return () => {
        set?.delete(handler);
        if (set && set.size === 0) {
          apiHandlers.delete(event);
          notifyHost("off", [event, "api"]);
        }
      };
    },
    native: effective?.native
      ? {
          call: <T = any>(method: string, payload?: any, timeoutMs?: number) => {
            // 桥接超时要大于原生调用自身的超时（原生默认 20s，钳制 1s–600s），
            // 否则会固定 20s 把原生尚未返回的长超时调用提前判死。
            const nativeTimeoutMs =
              typeof timeoutMs === "number" && Number.isFinite(timeoutMs)
                ? Math.min(Math.max(timeoutMs, 1000), 600000)
                : CALL_TIMEOUT_MS;
            return callHost<T>(
              "api.native.call",
              [method, payload, timeoutMs],
              nativeTimeoutMs + 10000,
            );
          },
          status: () => callHost("api.native.status", []),
          start: () => callHost("api.native.start", []),
          stop: () => callHost("api.native.stop", []),
        }
      : undefined,
  };
}

function createSandboxConfigApi(): PluginConfigApi {
  return {
    get: async <T = any>(key?: string): Promise<T | undefined> =>
      callHost<T>("config.get", [key]),
    set: (key: string, value: any) => callHost("config.set", [key, value]),
    remove: (key: string) => callHost("config.remove", [key]),
    onChange: (listener: (key?: string) => void) => {
      const first = configHandlers.size === 0;
      configHandlers.add(listener);
      if (first) notifyHost("config.onChange", []);
      return () => {
        configHandlers.delete(listener);
        if (configHandlers.size === 0) notifyHost("config.offChange", []);
      };
    },
  };
}

/** 将游戏定义中的函数替换为 RPC 句柄，仅传可序列化元数据给宿主。 */
function serializeGameDefinition(def: PluginGameDefinition): Record<string, any> {
  const gameId = def.id;
  const launcher = def.launcher;
  const serialLauncher: Record<string, any> | undefined = launcher
    ? {
        processName:
          typeof launcher.processName === "string" && launcher.processName.trim()
            ? launcher.processName.trim()
            : undefined,
        panel: launcher.panel ? { __epRpcPanel: true } : undefined,
        actions: launcher.actions?.map((action) => {
          const method = `action:${action.id}`;
          gameHandlers.set(`${gameId}:${method}`, (args: any) => action.run(args));
          return {
            id: action.id,
            label: action.label,
            description: action.description,
            tone: action.tone,
            disabled: action.disabled,
            __epRpcFn: true,
            gameId,
            method,
          };
        }),
      }
    : undefined;

  const methods = [
    "status",
    "detectChannel",
    "launch",
    "stop",
    "install",
    "verify",
    "preload",
    "cancel",
  ] as const;
  for (const method of methods) {
    const fn = launcher?.[method];
    if (typeof fn === "function") {
      gameHandlers.set(`${gameId}:${method}`, fn);
      serialLauncher![method] = { __epRpcFn: true, gameId, method };
    }
  }
  if (typeof def.pageData === "function") {
    gameHandlers.set(`${gameId}:pageData`, def.pageData);
  }
  return {
    id: def.id,
    name: def.name,
    icon: def.icon,
    order: def.order,
    channels: def.channels,
    defaultChannel: def.defaultChannel,
    dx11: def.dx11,
    pageData:
      typeof def.pageData === "function"
        ? { __epRpcFn: true, gameId, method: "pageData" }
        : def.pageData,
    launcher: serialLauncher,
  };
}

function reviveRpcArgs(args: any[], progressId?: string): any[] {
  const revive = (value: any): any => {
    if (!value || typeof value !== "object") return value;
    if (Array.isArray(value)) return value.map(revive);
    if (value.__epRpcArg === "api") return apiProxy;
    if (value.__epRpcArg === "progress" && progressId) {
      return (progress: any) =>
        send("progressInvoke", { callId: progressId, progress });
    }
    const next: Record<string, any> = {};
    for (const [key, child] of Object.entries(value)) {
      next[key] = revive(child);
    }
    return next;
  };
  return args.map(revive);
}

function reviveViewProps<T>(value: T): T {
  const revive = (item: any): any => {
    if (!item || typeof item !== "object") return item;
    if (Array.isArray(item)) return item.map(revive);
    if (typeof item.__epViewFn === "string") {
      const path = item.__epViewFn;
      // 使用 callHost 以便回调可返回 Promise 值（如 browseFolder 返回所选目录）。
      return (...args: any[]) => callHost("viewFn", [path, args]);
    }
    const next: Record<string, any> = {};
    for (const [key, child] of Object.entries(item)) next[key] = revive(child);
    return next;
  };
  return revive(value);
}

function createSandboxContext(payload: SandboxInitPayload): PluginContext {
  const id = payload.pluginId;
  const config = createSandboxConfigApi();
  const api = createSandboxApi(payload.effective);
  apiProxy = api;
  const logger = {
    info: (...args: any[]) => notifyHost("log", ["info", args.map(String)]),
    warn: (...args: any[]) => notifyHost("log", ["warn", args.map(String)]),
    error: (...args: any[]) => notifyHost("log", ["error", args.map(String)]),
    debug: (...args: any[]) => notifyHost("log", ["debug", args.map(String)]),
  };
  const isView = payload.mode === "view";

  const ctx: PluginContext = {
    id,
    manifest: payload.manifest,
    api,
    config,
    logger,
    configKey: payload.configKey,
    t: (key, options) => {
      const lang = initPayload?.locale.language ?? "zh";
      return translate(key, lang, initPayload?.locale.resources ?? {}, options);
    },
    registerPage(definition: PluginPageDefinition) {
      if (isView) {
        capturedPages.set(definition.id, definition);
        return () => capturedPages.delete(definition.id);
      }
      if (!definition || typeof definition.id !== "string") {
        throw new Error("Invalid page definition");
      }
      const { component: _component, icon, ...meta } = definition;
      return registerRemote("registerPage", [
        { ...meta, icon: typeof icon === "string" ? icon : undefined },
      ]);
    },
    registerGame(definition: PluginGameDefinition) {
      if (isView) {
        const panel = definition.launcher?.panel;
        if (panel) capturedPanels.set(definition.id, panel);
        return () => capturedPanels.delete(definition.id);
      }
      const serialized = serializeGameDefinition(definition);
      return registerRemote("registerGame", [serialized]);
    },
    registerSlot(definition: PluginSlotDefinition) {
      if (isView) {
        capturedSlots.set(`${definition.slot}:${definition.id}`, definition);
        return () => capturedSlots.delete(`${definition.slot}:${definition.id}`);
      }
      const { component: _component, ...meta } = definition;
      return registerRemote("registerSlot", [meta]);
    },
    registerLocales(resources: Record<string, Record<string, any>>) {
      if (initPayload) {
        for (const [lang, entries] of Object.entries(resources ?? {})) {
          if (entries && typeof entries === "object") {
            initPayload.locale.resources[lang] = {
              ...(initPayload.locale.resources[lang] ?? {}),
              ...entries,
            };
          }
        }
      }
      return registerRemote("registerLocales", [resources]);
    },
    effect(callback) {
      const disposer = callback();
      if (typeof disposer === "function") {
        localDisposers.push(disposer);
        return () => {
          const idx = localDisposers.indexOf(disposer);
          if (idx >= 0) localDisposers.splice(idx, 1);
          disposer();
        };
      }
      return () => {};
    },
    onDispose(dispose) {
      localDisposers.push(dispose);
      return () => {
        const idx = localDisposers.indexOf(dispose);
        if (idx >= 0) localDisposers.splice(idx, 1);
      };
    },
    on(event, handler) {
      let set = ctxHandlers.get(event);
      const first = !set;
      if (!set) {
        set = new Set();
        ctxHandlers.set(event, set);
      }
      set.add(handler);
      if (first && !isView) notifyHost("on", [event]);
      return () => {
        set?.delete(handler);
        if (set && set.size === 0) {
          ctxHandlers.delete(event);
          if (!isView) notifyHost("off", [event, "ctx"]);
        }
      };
    },
    emit(event, payload) {
      notifyHost("emit", [event, payload]);
    },
    readAsset(path: string) {
      return callHost<string>("readAsset", [path]);
    },
  };
  return ctx;
}

function registerRemote(path: string, args: any[]): () => void {
  let disposed = false;
  let regId: string | null = null;
  void callHost<string>(path, args)
    .then((id) => {
      regId = typeof id === "string" ? id : null;
      if (disposed && regId) notifyHost("unregister", [regId]);
    })
    .catch((error) => {
      notifyHost("log", ["error", [`Failed to register ${path}: ${String(error)}`]]);
    });
  return () => {
    if (disposed) return;
    disposed = true;
    if (regId) notifyHost("unregister", [regId]);
  };
}

function resolveApplyFunction(module: Record<string, any>) {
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

async function importPluginSource(source: string): Promise<Record<string, any>> {
  const blob = new Blob([source], { type: "text/javascript" });
  const url = URL.createObjectURL(blob);
  try {
    return (await import(/* @vite-ignore */ url)) as Record<string, any>;
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(url), 5000);
  }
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

class SandboxErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { error: string | null }
> {
  state: { error: string | null } = { error: null };
  static getDerivedStateFromError(error: unknown) {
    return { error: errorMessage(error) };
  }
  componentDidCatch(error: unknown) {
    send("viewError", { message: errorMessage(error) });
  }
  render() {
    if (this.state.error) {
      return (
        <div className="rounded-xl border border-danger/40 bg-danger/10 p-4 text-sm text-danger-text">
          {this.state.error}
        </div>
      );
    }
    return this.props.children;
  }
}

function findViewComponent(kind: SandboxViewKind, key: string): ComponentTypeAny | null {
  if (kind === "page") return capturedPages.get(key)?.component ?? null;
  if (kind === "slot") return capturedSlots.get(key)?.component ?? null;
  if (kind === "gamePanel") return capturedPanels.get(key) ?? null;
  return null;
}

function mountView(payload: SandboxInitPayload) {
  const view = payload.view;
  if (!view) return;
  const component = findViewComponent(view.kind, view.key);
  const container = document.getElementById("sandbox-root");
  if (!container || !component || !ctxProxy || !apiProxy) {
    send("applyResult", {
      ok: false,
      error: `Sandbox view '${view.kind}:${view.key}' not found`,
    });
    return;
  }
  const buildProps = (rawProps?: Record<string, any>) => {
    const viewProps = reviveViewProps(rawProps);
    return view.kind === "page"
      ? { pluginId: payload.pluginId, pageId: view.key, api: apiProxy }
      : view.kind === "slot"
        ? { pluginId: payload.pluginId, api: apiProxy, props: viewProps }
        : {
            game: view.key,
            pluginId: payload.pluginId,
            api: apiProxy,
            ...(viewProps ?? {}),
          };
  };

  const render = (viewProps?: Record<string, any>) => {
    reactRoot?.render(
      <SandboxLocaleContext.Provider
        value={initPayload?.locale ?? payload.locale}
      >
        <SandboxRouteContext.Provider value={initPayload?.route ?? payload.route}>
          <SandboxErrorBoundary>
            {React.createElement(component, buildProps(viewProps))}
          </SandboxErrorBoundary>
        </SandboxRouteContext.Provider>
      </SandboxLocaleContext.Provider>,
    );
  };

  reactRoot = createRoot(container);
  lastViewProps = view.props;
  updateViewProps = render;
  rerenderView = () => render(lastViewProps);
  render(view.props);

  // 高度回传宿主，避免双层滚动条
  window.setTimeout(() => {
    const report = () => {
      const height = Math.max(
        container.firstElementChild?.getBoundingClientRect().height ?? 0,
        document.body.scrollHeight,
        24,
      );
      send("viewResize", { height: Math.ceil(height) + 8 });
    };
    report();
    if (typeof ResizeObserver !== "undefined") {
      resizeObserver?.disconnect();
      resizeObserver = new ResizeObserver(report);
      resizeObserver.observe(container);
    }
  }, 50);
  send("applyResult", { ok: true });
}

async function handleInit(payload: SandboxInitPayload) {
  initPayload = payload;
  document.documentElement.classList.toggle("dark", payload.theme.dark);
  document.documentElement.lang = payload.locale.language;
  ctxProxy = createSandboxContext(payload);

  try {
    const module = await importPluginSource(payload.source);
    const apply = resolveApplyFunction(module);
    if (typeof apply !== "function") {
      throw new Error(
        "Plugin entry must export an apply(ctx) function or default object with apply(ctx)",
      );
    }
    const result = await apply(ctxProxy);
    if (typeof result === "function") localDisposers.push(result);
    if (payload.mode === "view") {
      mountView(payload);
    } else {
      send("applyResult", { ok: true });
    }
  } catch (error) {
    const message = errorMessage(error);
    send("applyResult", { ok: false, error: message });
    if (payload.mode === "view") {
      const container = document.getElementById("sandbox-root");
      if (container) {
        container.textContent = message;
      }
    }
  }
}

function handleHostMessage(event: MessageEvent) {
  if (event.source !== window.parent) return;
  const data = event.data;
  if (!isSandboxEnvelope(data)) return;
  const msg = data as HostToGuestMessage;
  if (!token) {
    // 首次握手：guest 不知道宿主生成的 token，只接受 init 下发的 token 并锁定它。
    if (msg.kind !== "init" || !msg.token) return;
    token = msg.token;
  } else if (msg.token !== token) {
    return;
  }

  switch (msg.kind) {
    case "init": {
      void handleInit(msg.payload!);
      return;
    }
    case "callResult": {
      const entry = pendingCalls.get(msg.payload!.id);
      if (!entry) return;
      window.clearTimeout(entry.timer);
      pendingCalls.delete(msg.payload!.id);
      if (msg.payload!.ok) entry.resolve(msg.payload!.result);
      else entry.reject(new Error(msg.payload!.error || "Sandbox host call failed"));
      return;
    }
    case "event": {
      const { event: eventName, payload, scope } = msg.payload!;
      if (scope === "ctx") {
        ctxHandlers.get(eventName)?.forEach((handler) => {
          try {
            handler(payload);
          } catch {
            // 单个插件回调异常不影响沙箱
          }
        });
      } else if (scope === "api") {
        apiHandlers.get(eventName)?.forEach((handler) => {
          try {
            handler(payload);
          } catch {
            // ignore
          }
        });
      } else if (eventName === "pluginConfigChanged" && scope === "config") {
        configHandlers.forEach((handler) => {
          try {
            handler(payload?.key);
          } catch {
            // ignore
          }
        });
      }
      return;
    }
    case "route": {
      if (initPayload) initPayload.route = msg.payload!;
      rerenderView?.();
      return;
    }
    case "theme": {
      document.documentElement.classList.toggle("dark", msg.payload!.dark);
      return;
    }
    case "locale": {
      if (initPayload) initPayload.locale = msg.payload!;
      document.documentElement.lang = msg.payload!.language;
      rerenderView?.();
      return;
    }
    case "viewProps": {
      lastViewProps = reviveViewProps(msg.payload);
      updateViewProps?.(lastViewProps);
      return;
    }
    case "gameCall": {
      const { gameId, method, args, id, progressId } = msg.payload!;
      const handler = gameHandlers.get(`${gameId}:${method}`);
      if (typeof handler !== "function") {
        send("gameResult", { id, ok: false, error: `Unknown game handler '${gameId}:${method}'` });
        return;
      }
      const revived = reviveRpcArgs(args ?? [], progressId);
      void Promise.resolve()
        .then(() => handler(...revived))
        .then(
          (result) => send("gameResult", { id, ok: true, result }),
          (error) => send("gameResult", { id, ok: false, error: errorMessage(error) }),
        );
      return;
    }
    case "unmount": {
      for (const dispose of localDisposers.splice(0).reverse()) {
        try {
          dispose();
        } catch {
          // ignore
        }
      }
      resizeObserver?.disconnect();
      reactRoot?.unmount();
      reactRoot = null;
      updateViewProps = null;
      rerenderView = null;
      return;
    }
  }
}

/** 由 plugin-sandbox.html 调用；先声明 hello，宿主收到后发送 init。 */
export function startSandbox(): void {
  window.addEventListener("message", handleHostMessage);
  // token 由 init 消息首次下发；hello 不带 token，宿主以 iframe.contentWindow 校验来源。
  window.parent.postMessage({ channel: SANDBOX_CHANNEL, kind: "hello" }, "*");
  window.addEventListener("beforeunload", () => {
    resizeObserver?.disconnect();
  });
}
