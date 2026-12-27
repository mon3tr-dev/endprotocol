import type {
  PluginManifest,
  PluginPermissions,
} from "../types";

/**
 * 外部 JS 插件 iframe 沙箱通信协议。
 *
 * 安全约束：
 * - iframe 仅带 `sandbox="allow-scripts"`（无 allow-same-origin），origin 为不透明值；
 * - 每次初始化生成 128bit 随机 token，宿主校验 `event.source === iframe.contentWindow`
 *   且 envelope.token 完全匹配，避免其它窗口/插件伪造消息；
 * - guest 发起的一切特权操作都是 `call` 请求，由宿主按有效权限裁决后回复；
 * - 插件发起方与宿主之间只传 JSON 可序列化数据，函数一律转为 callId 句柄。
 */
export const SANDBOX_CHANNEL = "ep-plugin-sandbox";

export interface SandboxEnvelope<Kind extends string = string, Payload = any> {
  channel: typeof SANDBOX_CHANNEL;
  token: string;
  kind: Kind;
  payload?: Payload;
  id?: string;
}

export interface SandboxRouteSnapshot {
  pathname: string;
  search: string;
  params: Record<string, string>;
}

export type SandboxViewKind = "page" | "slot" | "gamePanel";

export interface SandboxInitPayload {
  mode: "runtime" | "view";
  pluginId: string;
  /** 插件入口 ESM 源码（由宿主从插件目录读取后传入）。 */
  source: string;
  manifest: PluginManifest;
  /** 仅用于 guest 端 UX 判断；所有权限裁决在宿主端重新执行。 */
  effective: PluginPermissions;
  configKey: string;
  locale: { language: string; resources: Record<string, any> };
  route: SandboxRouteSnapshot;
  theme: { dark: boolean };
  /** mode === "view" 时指定要挂载的贡献。 */
  view?: {
    kind: SandboxViewKind;
    key: string;
    props?: Record<string, any>;
  };
}

export type HostToGuestKind =
  | "init"
  | "event"
  | "route"
  | "theme"
  | "locale"
  | "callResult"
  | "gameCall"
  | "viewProps"
  | "unmount";

export type GuestToHostKind =
  | "hello"
  | "applyResult"
  | "call"
  | "gameResult"
  | "progressInvoke"
  | "viewResize"
  | "viewError";

export type HostToGuestMessage =
  | SandboxEnvelope<"init", SandboxInitPayload>
  | SandboxEnvelope<"event", { event: string; payload?: any; scope: "ctx" | "api" | "config" }>
  | SandboxEnvelope<"route", SandboxRouteSnapshot>
  | SandboxEnvelope<"theme", { dark: boolean }>
  | SandboxEnvelope<"locale", { language: string; resources: Record<string, any> }>
  | SandboxEnvelope<"callResult", { id: string; ok: boolean; result?: any; error?: string }>
  | SandboxEnvelope<"gameCall", { gameId: string; method: string; args: any[]; id: string; progressId?: string }>
  | SandboxEnvelope<"viewProps", Record<string, any> | undefined>
  | SandboxEnvelope<"unmount">;

export type GuestToHostMessage =
  | SandboxEnvelope<"hello">
  | SandboxEnvelope<"applyResult", { ok: boolean; error?: string }>
  | SandboxEnvelope<"call", { path: string; args: any[]; id: string }>
  | SandboxEnvelope<"gameResult", { id: string; ok: boolean; result?: any; error?: string }>
  | SandboxEnvelope<"progressInvoke", { callId: string; progress: any }>
  | SandboxEnvelope<"viewResize", { height: number }>
  | SandboxEnvelope<"viewError", { message: string }>;

/** guest 端可调用的宿主方法路径（完整路径，例如 `api.services.config.get`）。 */
export type SandboxCallPath =
  | "config.get"
  | "config.set"
  | "config.remove"
  | "config.onChange"
  | "config.offChange"
  | "registerPage"
  | "registerSlot"
  | "registerGame"
  | "registerLocales"
  | "unregister"
  | "on"
  | "off"
  | "emit"
  | "log"
  | `api.${string}`;

export function isSandboxEnvelope(value: unknown): value is SandboxEnvelope {
  return (
    !!value &&
    typeof value === "object" &&
    (value as SandboxEnvelope).channel === SANDBOX_CHANNEL &&
    typeof (value as SandboxEnvelope).token === "string" &&
    typeof (value as SandboxEnvelope).kind === "string"
  );
}
