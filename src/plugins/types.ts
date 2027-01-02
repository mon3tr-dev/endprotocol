import type { ComponentType, CSSProperties, ReactNode } from "react";

/** 可本地化的文案：纯字符串或 `{ zh, en, ... }` 语言表。 */
export type LocalizedText =
  | string
  | {
      zh?: string;
      en?: string;
      [lang: string]: string | undefined;
    };

export function resolveLocalized(text: LocalizedText | undefined | null, lang = "zh"): string {
  if (text === undefined || text === null) return "";
  if (typeof text === "string") return text;
  const short = lang.split("-")[0];
  return text[lang] ?? text[short] ?? text.zh ?? text.en ?? Object.values(text).find(Boolean) ?? "";
}

// ========== 清单与运行时状态 ==========

export interface PluginManifest {
  id: string;
  name: LocalizedText;
  description?: LocalizedText;
  version?: string;
  /** 内置插件标记（由宿主随安装包分发，可接受安装覆盖更新）。 */
  builtin?: boolean;
  author?: string;
  entry?: string;
  /** 外部 URL / data URL，或 `{ asset: "icon.png" }`（相对插件目录）。 */
  icon?: string | { asset: string };
  dependencies?: string[];
  homepage?: string;
  /**
   * 更新服务器配置：
   * - 字符串：更新 meta 的 URL（默认自动更新，间隔 24 小时）
   * - 对象：`{ url, auto?: boolean, intervalHours?: number }`
   */
  update?: string | PluginUpdateConfig;
  /** 最小权限声明（默认全部拒绝，需用户在插件管理页逐项授权）。 */
  permissions?: PluginPermissions;
  /** 插件设置页 id（`registerPage` 的 `kind: "settings"` 页面），供插件管理页跳转。 */
  settingsPageId?: string;
  /** 编译后的 Rust 原生插件路径，或按平台映射（相对插件目录）。 */
  native?: string | Partial<Record<"windows" | "linux" | "macos", string>>;
}

/** 插件权限声明 / 用户授权集合；所有字段默认关闭。 */
export interface PluginPermissions {
  /** URL 白名单，如 `https://api.example.com/v1/*`。 */
  network: string[];
  /** 读写插件自己的 `plugin_config.<id>.*` 命名空间。 */
  config: boolean;
  /** 读取脱敏后的账户摘要。 */
  accounts: boolean;
  /** 写入通知中心消息。 */
  messages: boolean;
  /** 在应用内嵌浏览器打开链接。 */
  browser: boolean;
  /** 允许调用的宿主命令白名单。 */
  invoke: string[];
  /** 允许在独立子进程中加载 Rust cdylib。 */
  native: boolean;
}

export interface PluginPermissionStatus {
  pluginId: string;
  declared: PluginPermissions;
  granted: PluginPermissions;
  effective: PluginPermissions;
  approved: boolean;
  needsApproval: boolean;
  declaredFingerprint: string;
}

export interface NativePluginStatus {
  running: boolean;
  pid: number | null;
  error: string | null;
}

export interface PluginNativeApi {
  call: <T = any>(
    method: string,
    payload?: any,
    timeoutMs?: number,
  ) => Promise<T>;
  status: () => Promise<NativePluginStatus>;
  start: () => Promise<NativePluginStatus>;
  stop: () => Promise<void>;
}

export interface PluginUpdateConfig {
  url: string;
  /** 发现新版本时是否自动下载安装，默认 true。 */
  auto?: boolean;
  /** 自动检查更新的间隔（小时），默认 24。 */
  intervalHours?: number;
}

export interface PluginUpdateSettings {
  url: string;
  auto: boolean;
  intervalHours: number;
}

/**
 * 更新服务器返回的 meta 格式（JSON）：
 * ```json
 * {
 *   "id": "my-plugin",              // 可选，存在时会校验与插件 id 一致
 *   "version": "1.1.0",             // 最新版本号（semver）
 *   "zipUrl": "https://…/pkg.zip",  // 新版本插件包（与插件目录结构一致的 zip）
 *   "sha256": "…",                  // 可选，下载包校验
 *   "changelog": "…",               // 可选，更新说明
 *   "publishedAt": "2026-12-27"     // 可选
 * }
 * ```
 */
export interface PluginUpdateMeta {
  id?: string;
  version: string;
  zipUrl?: string;
  url?: string;
  sha256?: string;
  changelog?: string;
  publishedAt?: string;
}

export type PluginUpdateStatus = "idle" | "checking" | "updating" | "error";

export type PluginSource = "external" | "builtin";

export type PluginStatus =
  | "discovered"
  | "loading"
  | "active"
  | "disabled"
  | "error"
  | "needs_approval";

export interface PluginInfo {
  id: string;
  manifest: PluginManifest;
  source: PluginSource;
  /** 插件所在目录（外部插件）。 */
  dir?: string;
  dirName?: string;
  status: PluginStatus;
  enabled: boolean;
  error?: string | null;
  fingerprint?: string;
  /** 找到插件模块时注册的 React 版本等附加信息（预留）。 */
  version?: string;
  /** 解析后的插件图标（URL / data URL）。 */
  iconUrl?: string | null;
  /** 插件目录中是否存在 README.md 介绍文件。 */
  hasReadme?: boolean;
  /** 解析后的更新服务器配置。 */
  update?: PluginUpdateSettings | null;
  updateStatus?: PluginUpdateStatus;
  updateMeta?: PluginUpdateMeta | null;
  updateAvailable?: boolean;
  updateError?: string | null;
  /** 权限审批状态（仅外部插件；内置插件视为宿主可信代码）。 */
  permissions?: PluginPermissionStatus | null;
  /** 原生子进程状态（声明并授权 native 后可用）。 */
  nativeStatus?: NativePluginStatus | null;
}

// ========== 页面 / 槽位贡献 ==========

export interface PluginPageProps {
  pluginId: string;
  pageId: string;
  api: HostApi;
}

export interface PluginPageDefinition {
  id: string;
  /** 路由路径，必须以 `/` 开头且不能与内置路由冲突。 */
  path: string;
  name: LocalizedText;
  description?: LocalizedText;
  /** 图标名（宿主内置图标，如 `Chart` / `Gamepad` / `Star`）、图片 URL / data URL 或 React 组件。 */
  icon?: string | ComponentType<{ className?: string; size?: number }>;
  order?: number;
  /** 是否作为导航项显示，缺省 true。`kind: "settings"` 的页面恒不显示。 */
  nav?: boolean;
  /**
   * 页面类型：
   * - `page`（缺省）：普通贡献页，可出现在侧栏导航；
   * - `settings`：插件自己的设置页。不在导航出现，统一登记在应用「设置 → 插件设置」，
   *   路由仍然可用（宿主负责渲染），供插件页与设置页跳转。
   */
  kind?: "page" | "settings";
  /** 允许显示该页面的游戏 id 列表；缺省或空数组表示对所有游戏可见。 */
  games?: string[];
  component: ComponentType<PluginPageProps>;
}

export interface RegisteredPage extends PluginPageDefinition {
  pluginId: string;
  pluginName: LocalizedText;
  /** 侧栏导航键：`plugin:<pluginId>:<pageId>` */
  navKey: string;
}

export interface PluginSlotProps {
  pluginId: string;
  api: HostApi;
  props?: Record<string, unknown>;
}

export interface PluginSlotDefinition {
  id: string;
  /** 槽位名，如 `settings.sections`。 */
  slot: string;
  component: ComponentType<PluginSlotProps>;
  order?: number;
  props?: Record<string, unknown>;
}

export interface RegisteredSlot extends PluginSlotDefinition {
  pluginId: string;
}

// ========== 插件游戏贡献 ==========

export interface PluginGameBackground {
  image_url: string | null;
  video_url: string | null;
  /** 与背景按同一 cover 几何对齐的官方透明叠加层（含游戏 logo 与版本主题字，2560×1440 参考画布） */
  overlay_url?: string | null;
}

export interface PluginGameBanner {
  image_url: string;
  jump_url: string;
}

export interface PluginGameAnnouncement {
  category: string;
  title: string;
  date: string;
  jump_url: string;
}

export interface PluginGameSidebar {
  media: string;
  display_type: string;
  title: string;
  qr_url: string;
  jump_url: string;
  need_token: boolean;
}

export interface PluginGameFeaturedEvent {
  image_url: string;
  hover_image_url?: string;
  jump_url: string;
}

export interface PluginGamePageData {
  background: PluginGameBackground | null;
  banners: PluginGameBanner[];
  announcements: PluginGameAnnouncement[];
  sidebars: PluginGameSidebar[];
  featured_event?: PluginGameFeaturedEvent | null;
}

export interface PluginGameChannel {
  id: string;
  label: LocalizedText;
  short?: string;
  /** 渠道品牌图标 URL（宿主路径或 data URI，建议方形满底以便圆形裁切）；未提供时回退内置映射或 short 文字标。 */
  icon?: string;
}

export interface PluginGameStatusInfo {
  installed?: boolean;
  /** 未完成安装但本地已有可续传的分块/文件数据：未安装时主按钮显示「继续下载」而非「安装游戏」，且绝不误显示「启动游戏」。 */
  canResume?: boolean;
  hasUpdate?: boolean;
  localVersion?: string | null;
  remoteVersion?: string | null;
  running?: boolean;
  message?: string | null;
  /** 正在执行的主任务进度（安装 / 更新 / 校验）；无任务时为 null。宿主据此驱动主按钮进度环与浮层。 */
  progress?: PluginGameProgress | null;
  /** 预下载状态：available 为 true 时宿主原生 HUD 显示预下载胶囊按钮。 */
  preload?: {
    available?: boolean;
    running?: boolean;
    completed?: boolean;
    progress?: PluginGameProgress | null;
  } | null;
  /** 最近一次后台任务的终态快照（任务从 running 变为 idle 时宿主用于发一次完成/失败通知）。 */
  lastTask?: {
    stage?: string | null;
    mode?: string | null;
    error?: string | null;
    updatedAtMs?: number | null;
  } | null;
}

export interface PluginGameActionArgs {
  game: string;
  installPath: string;
  channel: string;
  api: HostApi;
}

export interface PluginGameLauncherResult {
  success?: boolean;
  message?: string;
}

export interface PluginGameProgress {
  /** 已完成字节数（含本地断点/镜像复用字节，用于进度条分子）。 */
  downloaded?: number;
  total?: number;
  stage?: string;
  currentFile?: string | null; // 真实当前文件路径（勿填状态描述文案，否则浮层底部会误显示为文件名）
  /** 当前下载速度（字节/秒），用于悬停进度浮层计算速度。 */
  speed?: number;
  /** 进度百分比（0–100）；不传时由 downloaded/total 计算。 */
  percent?: number;
  /** 任务模式标识（如 install / update / verify / preinstall），用于主按钮阶段文案与预下载区分。 */
  mode?: string;
  /** 当前阶段的简短展示文案（可选；下载阶段宿主固定用 i18n「下载中」系列文案，不直接展示长状态描述）。 */
  label?: string;
}

export interface PluginGameLauncher {
  /** 游戏主进程 exe 文件名（如 `"StarRail.exe"`）；提供后宿主原生 HUD 显示与终末地一致的累计游戏计时器胶囊（后端按进程独立计时）。 */
  processName?: string;
  status?: (
    args: PluginGameActionArgs,
  ) => Promise<PluginGameStatusInfo> | PluginGameStatusInfo;
  detectChannel?: (args: {
    game: string;
    installPath: string;
    api: HostApi;
  }) => Promise<string | null> | string | null;
  launch?: (args: {
    game: string;
    installPath: string;
    channel: string;
    dx11?: boolean;
    api: HostApi;
  }) => Promise<PluginGameLauncherResult | void> | PluginGameLauncherResult | void;
  stop?: (args: PluginGameActionArgs) => Promise<boolean | void> | boolean | void;
  install?: (
    args: PluginGameActionArgs & {
      onProgress?: (progress: PluginGameProgress) => void;
    },
  ) => Promise<PluginGameLauncherResult | void> | PluginGameLauncherResult | void;
  verify?: (
    args: PluginGameActionArgs & {
      onProgress?: (progress: PluginGameProgress) => void;
    },
  ) => Promise<PluginGameLauncherResult | void> | PluginGameLauncherResult | void;
  /** 预下载（可选）：后台启动预下载并立即返回；进度通过 status 的 preload 字段回报，取消走 cancel。 */
  preload?: (
    args: PluginGameActionArgs,
  ) => Promise<PluginGameLauncherResult | void> | PluginGameLauncherResult | void;
  /** 取消当前后台下载 / 校验 / 预下载任务（可选）；提供时宿主原生 HUD 允许点击运行中的主按钮取消任务。 */
  cancel?: (
    args: PluginGameActionArgs,
  ) => Promise<boolean | PluginGameLauncherResult | void> | boolean | PluginGameLauncherResult | void;
  /** 额外的操作入口：在宿主原生 HUD 中收进右侧汉堡菜单，不再平铺成多排按钮。 */
  actions?: Array<{
    id: string;
    label: LocalizedText;
    description?: LocalizedText;
    tone?: "default" | "primary" | "danger";
    disabled?: boolean;
    run: (args: PluginGameActionArgs) => void | Promise<void>;
  }>;
  /** 完全自定义面板（可选）；不提供时使用宿主原生操作面板。 */
  panel?: ComponentType<PluginGamePanelProps>;
}

export interface PluginGamePanelProps {
  game: string;
  pluginId: string;
  api: HostApi;
  installPath: string;
  channel: string;
  channels: PluginGameChannel[];
  setInstallPath: (path: string) => void;
  setChannel: (channel: string) => void;
  /** 弹出宿主目录选择框，选中后自动更新安装路径并尝试检测渠道，返回所选路径。 */
  browseFolder?: () => Promise<string | null>;
}

export interface PluginGameDefinition {
  id: string;
  name: LocalizedText;
  icon?: string | { asset: string };
  order?: number;
  channels: PluginGameChannel[];
  defaultChannel: string;
  /** 是否支持 DX11 启动参数（缺省 false）。 */
  dx11?: boolean;
  /** 游戏页背景 / 横幅 / 公告 / 侧栏数据；缺省为空。 */
  pageData?: (args: {
    game: string;
    channel: string;
    api: HostApi;
  }) => Promise<Partial<PluginGamePageData>> | Partial<PluginGamePageData>;
  launcher?: PluginGameLauncher;
}

// ========== 宿主 API 与上下文 ==========

export interface PluginHttpRequestOptions {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  responseType?: "text" | "base64";
  timeoutMs?: number;
}

export interface PluginHttpResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
  encoding: "text" | "base64";
}

export interface HostApi {
  React: typeof import("react");
  createElement: typeof import("react").createElement;
  Fragment: typeof import("react").Fragment;
  ui: Record<string, any>;
  icons: Record<string, any>;
  router: {
    Link: any;
    NavLink: any;
    useNavigate: any;
    useLocation: any;
    useParams: any;
    useSearchParams: any;
  };
  i18n: {
    useTranslation: any;
  };
  services: {
    config: {
      get: <T = any>(key: string) => Promise<T | undefined>;
      set: (key: string, value: any) => Promise<void>;
      remove: (key: string) => Promise<boolean>;
    };
    accounts: {
      getAccounts: () => Promise<any[]>;
      getSelectedAccount: () => Promise<string | null>;
      listAccounts?: () => Promise<any[]>;
    };
    messages: {
      addMessage: (message: any) => void;
    };
    launcher: Record<string, any>;
  };
  invoke: <T = any>(cmd: string, args?: Record<string, any>) => Promise<T>;
  listen: <T = any>(
    event: string,
    handler: (payload: T) => void,
  ) => Promise<() => void>;
  http: (options: PluginHttpRequestOptions) => Promise<PluginHttpResponse>;
  fetchJson: <T = any>(
    url: string,
    options?: PluginHttpRequestOptions,
  ) => Promise<T>;
  openInAppBrowser: (url: string) => void;
  logger: {
    info: (...args: any[]) => void;
    warn: (...args: any[]) => void;
    error: (...args: any[]) => void;
    debug: (...args: any[]) => void;
  };
  resolveLocalized: (text: LocalizedText | undefined | null, lang?: string) => string;
  formatBytes: (bytes: number) => string;
  readAsset: (pluginId: string, path: string) => Promise<string>;
  /** 仅当 native 能力已授权时提供；调用本插件的 Rust 子进程后端。 */
  native?: PluginNativeApi;
}

export interface PluginConfigApi {
  get<T = any>(key?: string): Promise<T | undefined>;
  set(key: string, value: any): Promise<void>;
  remove(key: string): Promise<void>;
  onChange(listener: (key?: string) => void): () => void;
}

export interface PluginContext {
  readonly id: string;
  readonly manifest: PluginManifest;
  readonly api: HostApi;
  readonly config: PluginConfigApi;
  readonly logger: HostApi["logger"];
  readonly t: (key: string, options?: Record<string, any>) => string;
  registerPage(definition: PluginPageDefinition): () => void;
  registerGame(definition: PluginGameDefinition): () => void;
  registerSlot(definition: PluginSlotDefinition): () => void;
  registerLocales(resources: Record<string, Record<string, any>>): () => void;
  /** 注册清理函数：回调立即执行，若返回函数则在插件卸载时调用。 */
  effect(callback: () => void | (() => void)): () => void;
  onDispose(dispose: () => void): () => void;
  on(event: string, handler: (payload?: any) => void): () => void;
  emit(event: string, payload?: any): void;
  readAsset(path: string): Promise<string>;
  readonly configKey: string;
}

/** 插件模块的导出形态（ESM default 或具名 apply 均可）。 */
export type PluginModuleExport =
  | {
      apply?: (ctx: PluginContext) => void | (() => void) | Promise<void | (() => void)>;
      activate?: (ctx: PluginContext) => void | (() => void) | Promise<void | (() => void)>;
      default?: unknown;
      manifest?: Partial<PluginManifest>;
    }
  | ((ctx: PluginContext) => void | (() => void) | Promise<void | (() => void)>);

export type PluginStyle = CSSProperties;
export type PluginNode = ReactNode;
