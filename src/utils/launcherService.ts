import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import {
  findChannelDef,
  getAllChannels as getAllRegisteredChannels,
  getChannelGame,
  getChannelShort,
  getDefaultChannel,
  getGameChannels as getRegisteredGameChannels,
  getGameIds,
  subscribeGames,
} from "@/plugins/gameRegistry";

// ========== Types ==========

/** 渠道标识：内置（official / arknights …）或插件游戏注册的任意渠道 id。 */
export type GameChannel = string;

export interface GameStatus {
  is_installed: boolean;
  has_update: boolean;
  local_version: string | null;
  remote_version: string | null;
  has_preload: boolean;
  preload_version: string | null;
  preload_installable: boolean;
  /** 预下载分卷需下载的总字节数（无预下载时为 0） */
  preload_total_bytes: number;
  preload_completed: boolean;
  active_operation: ActiveOperation | null;
}

export interface ActiveOperation {
  type: "installing" | "verifying" | "repairing" | "switching";
  stage?: string;
  phase?: string;
  downloaded?: number;
  total?: number;
  current_file?: string | null;
  file_index?: number;
  file_count?: number;
  verified_bytes?: number;
  from_channel?: string;
  to_channel?: string;
}

export interface RemotePackage {
  version: string;
  resource_base_url: string;
  /** 服务端是否下发了版本补丁包（`patch`） */
  has_patch: boolean;
  /** 补丁分卷（加密）下载总字节数 */
  patch_total_bytes: number;
  /** 是否存在未加密的整补丁包（`patch.url`） */
  has_patch_whole: boolean;
  /** 补丁包是否为差量形态（V2 索引非空，需要 hpatch；此时走整补丁 zip 或清单逐文件） */
  patch_is_delta: boolean;
  /** 未加密整补丁包地址（差量包的兜底形态，条目就是最终游戏文件） */
  patch_whole_url: string;
  /** 未加密整补丁包的 MD5（可能为空） */
  patch_whole_md5: string;
  /** 未加密整补丁包字节数 */
  patch_whole_bytes: number;
  /** 预下载分卷需下载的总字节数 */
  preload_total_bytes: number;
}

export interface DownloadProgress {
  downloaded: number;
  total: number;
  /**
   * 后端 `InstallStage` 的字符串值：
   * `checking` / `comparing` / `downloading` / `verifying` / `verifying_local` /
   * `repairing` / `preloading` / `applying` / `completed` / `error`。
   *
   * `verifying_local` = 本地已有预下载分卷，正在逐卷校验 MD5（不触网、不算下载）。
   */
  stage: string;
  current_file: string | null;
  file_index: number;
  file_count: number;
  verified_bytes: number;
}

export interface BackgroundMedia {
  image_url: string | null;
  video_url: string | null;
}

/**
 * 后端启动结果里的 `<token>: <detail>` 契约：token 决定用哪条 i18n 文案，
 * detail 是后端给的技术细节（英文诊断/错误码），不含用户可见文案。
 */
export const LAUNCH_TOKEN_KEYS: Record<string, string> = {
  not_found: "launcher.launch_err_not_found",
  no_launcher: "launcher.launch_err_no_launcher",
  cancelled: "launcher.launch_err_cancelled",
  create: "launcher.launch_err_create",
  wait_failed: "launcher.launch_err_wait",
  fallback: "launcher.launch_fallback_body",
  overlay_unavailable: "launcher.launch_overlay_unavailable",
  unknown: "launcher.launch_err_unknown",
};

/** 非致命提示的标题文案：按 token 区分，缺省沿用「已直接启动」。 */
export const LAUNCH_WARNING_TITLE_KEYS: Record<string, string> = {
  fallback: "launcher.launch_fallback_title",
  overlay_unavailable: "launcher.launch_overlay_title",
};

/**
 * 「停止游戏」失败的 `<token>: <detail>` 契约（`launcher_kill_game` 返回的 Err 串），
 * 与启动结果同格式，便于复用 `splitLaunchToken`。
 */
export const KILL_TOKEN_KEYS: Record<string, string> = {
  cancelled: "launcher.stop_err_cancelled",
  kill_failed: "launcher.stop_err_kill_failed",
  unknown: "launcher.stop_err_unknown",
};

export function splitLaunchToken(message: string): {
  token: string;
  detail: string;
} {
  const separator = message.indexOf(":");
  if (separator < 0) return { token: "", detail: message.trim() };
  return {
    token: message.slice(0, separator).trim(),
    detail: message.slice(separator + 1).trim(),
  };
}

export interface LauncherResult {
  success: boolean;
  message: string;
  version: string | null;
  /** 非致命提示，格式同 message（`<token>: <detail>`）。 */
  warning?: string | null;
}

export interface PayloadState {
  channel: string;
  version: string;
  manifest_sha256: string;
  file_count: number;
  total_bytes: number;
  updated_at: string;
  preload_version: string | null;
  preload_completed: boolean;
}

export interface BannerItem {
  image_url: string;
  jump_url: string;
}

export interface AnnouncementItem {
  category: string;
  title: string;
  date: string;
  jump_url: string;
}

export interface LauncherNoticeContent {
  banners: BannerItem[];
  announcements: AnnouncementItem[];
  /** 官方启动器右侧栏数据（社媒二维码 + 工具入口） */
  sidebars: SidebarItem[];
}

/** 游戏内公告（`game-hub.hypergryph.com/bulletin`）列表项 */
export interface GameBulletinItem {
  cid: string;
  tab: string;
  bulletin_type: number;
  display_type: string;
  title: string;
  start_at: number;
  focus: boolean;
}

/** 游戏内公告详情（`html` 已由后端清洗） */
export interface GameBulletinDetail {
  cid: string;
  tab: string;
  display_type: string;
  title: string;
  header: string;
  start_at: number;
  html: string;
  image_url: string;
  jump_url: string;
}

/**
 * 侧边栏条目（后端 `get_sidebar_rsp` 已合并成扁平结构）。
 *
 * `media` 是渠道标识（`Skland`/`Bilibili`/`Weibo`/`Taptap`/`Douyin`/
 * `Xiaohongshu`/`Wechat`/`CS`/`SklandTool`），前端据此匹配本地图标；
 * `display_type` 为 `DisplayType_LIST`（单链接）或 `DisplayType_GRID`（一组工具链接）。
 */
export interface SidebarItem {
  media: string;
  display_type: string;
  /** 悬停提示 / 二维码说明文案 */
  title: string;
  /** 二维码图片地址，空串表示无图 */
  qr_url: string;
  /** 点击打开的网页地址，空串表示只能扫码 */
  jump_url: string;
  need_token: boolean;
}

export interface FileScanResult {
  channel_detected: boolean;
  detected_channel: string | null;
  total_files: number;
  valid_files: number;
  corrupted_files: number;
  missing_files: number;
  existing_bytes: number;
  download_bytes: number;
  corrupted_file_list: string[];
  missing_file_list: string[];
}

export interface DiskSpace {
  total: number;
  free: number;
}

/** 单个游戏的运行时长快照（仅统计 EndProtocol 运行期间） */
export interface GamePlaytime {
  /** 所属游戏：`endfield` / `arknights` */
  game: LauncherGame;
  /** 该游戏已累计的总时长（不含当前会话），秒 */
  total_seconds: number;
  /** 该游戏当前会话已运行时长（未运行时为 0），秒 */
  session_seconds: number;
  /** 该游戏的进程当前是否在运行 */
  running: boolean;
}

// ========== API Calls ==========

export async function checkGameStatus(
  channel: GameChannel,
  installPath: string,
): Promise<GameStatus> {
  return invoke<GameStatus>("launcher_check_status", { channel, installPath });
}

export async function installOrUpdate(
  channel: GameChannel,
  installPath: string,
  maxConcurrent?: number,
  deployConcurrent?: number,
  resume?: boolean,
): Promise<LauncherResult> {
  return invoke<LauncherResult>("launcher_install_or_update", {
    channel,
    installPath,
    maxConcurrent: maxConcurrent ?? null,
    deployConcurrent: deployConcurrent ?? null,
    resume: resume ?? true,
  });
}

export async function verifyAndRepair(
  channel: GameChannel,
  installPath: string,
  maxConcurrent?: number,
  quick?: boolean,
  resume?: boolean,
): Promise<LauncherResult> {
  const result = await invoke<LauncherResult>("launcher_verify_and_repair", {
    channel,
    installPath,
    maxConcurrent: maxConcurrent ?? null,
    quick: quick ?? false,
    resume: resume ?? true,
  });
  if (!result.success) {
    throw result.message;
  }
  return result;
}

export function getProcessReadBytes(): Promise<number> {
  return invoke<number>("launcher_get_process_read_bytes");
}

export async function getRemoteVersion(
  channel: GameChannel,
): Promise<RemotePackage> {
  return invoke<RemotePackage>("launcher_get_remote_version", { channel });
}

export async function getPayloadState(
  channel: GameChannel,
): Promise<PayloadState | null> {
  return invoke<PayloadState | null>("launcher_get_payload_state", { channel });
}

export async function cancelDownload(installPath?: string): Promise<void> {
  return invoke("launcher_cancel_download", { installPath: installPath ?? null });
}

export async function preloadDownload(
  channel: GameChannel,
  installPath: string,
  maxConcurrent?: number,
  resume?: boolean,
): Promise<LauncherResult> {
  return invoke<LauncherResult>("launcher_preload_download", {
    channel,
    installPath,
    maxConcurrent: maxConcurrent ?? null,
    resume: resume ?? true,
  });
}

export async function installPreload(
  channel: GameChannel,
  installPath: string,
  maxConcurrent?: number,
  resume?: boolean,
): Promise<LauncherResult> {
  return invoke<LauncherResult>("launcher_install_preload", {
    channel,
    installPath,
    maxConcurrent: maxConcurrent ?? null,
    resume: resume ?? true,
  });
}

export async function resetDownloadCancel(): Promise<void> {
  return invoke("launcher_reset_download_cancel");
}

export async function hasDownloadCache(installPath: string): Promise<boolean> {
  return invoke<boolean>("launcher_has_download_cache", { installPath });
}

export async function getBanners(
  channel: GameChannel,
): Promise<BannerItem[]> {
  return invoke<BannerItem[]>("launcher_get_banners", { channel });
}

export async function getAnnouncements(
  channel: GameChannel,
): Promise<AnnouncementItem[]> {
  return invoke<AnnouncementItem[]>("launcher_get_announcements", { channel });
}

export async function getNoticeContent(
  channel: GameChannel,
): Promise<LauncherNoticeContent> {
  return invoke<LauncherNoticeContent>("launcher_get_notice_content", {
    channel,
  });
}

export async function getBackgroundImage(
  channel: GameChannel,
): Promise<BackgroundMedia | null> {
  return invoke<BackgroundMedia | null>("launcher_get_background_image", {
    channel,
  });
}

/** 获取游戏内公告列表（聚合 `type=0` + `type=1`，后端已去重排序） */
export async function getGameBulletins(
  channel: GameChannel,
): Promise<GameBulletinItem[]> {
  return invoke<GameBulletinItem[]>("launcher_get_game_bulletins", { channel });
}

/** 获取游戏内公告详情（富文本 HTML 已经后端 ammonia 清洗） */
export async function getGameBulletinDetail(
  cid: string,
  channel: GameChannel,
): Promise<GameBulletinDetail> {
  return invoke<GameBulletinDetail>("launcher_get_game_bulletin_detail", {
    cid,
    channel,
  });
}

export async function startGame(
  installPath: string,
  channel: GameChannel,
  dx11?: boolean,
): Promise<LauncherResult> {
  // 启动游戏把「本游戏的安装路径 / 渠道」写进后端配置：驻守实例（Steam 快捷方式）读的
  // 就是这组键，而安装路径与渠道按游戏分区，两个游戏互不覆盖。
  const game = CHANNEL_GAME[channel];
  await invoke("set_config", {
    key: gameConfigKey("launcher_install_path", game),
    value: installPath,
  });
  await invoke("set_config", {
    key: gameConfigKey("launcher_channel", game),
    value: channel,
  });
  return invoke<LauncherResult>("launcher_start_game", {
    installPath,
    channel,
    dx11,
  });
}

/** 把前端 localStorage 里两个游戏的启动配置同步到后端（静默启动 / 快捷方式读后端）。
 *
 * 渠道必须**属于该游戏**才同步：把别的游戏的渠道写进这个分区，
 * 静默启动就会拿错渠道去拼 exe 路径，界面也会一直判不出「已安装」。
 */
export async function syncSilentLaunchConfig(): Promise<void> {
  for (const game of GAME_ORDER) {
    const installPath = localStorage.getItem(
      gameConfigKey("launcher_install_path", game),
    );
    const channel = localStorage.getItem(
      gameConfigKey("launcher_channel", game),
    );
    const dx11 = localStorage.getItem(gameConfigKey("launcher_dx11", game));
    if (installPath) {
      await invoke("set_config", {
        key: gameConfigKey("launcher_install_path", game),
        value: installPath,
      });
    }
    if (channel && CHANNEL_GAME[channel as GameChannel] === game) {
      await invoke("set_config", {
        key: gameConfigKey("launcher_channel", game),
        value: channel,
      });
    }
    if (dx11 !== null) {
      await invoke("set_config", {
        key: gameConfigKey("launcher_dx11", game),
        value: dx11 === "true",
      });
    }
  }
}

/** 后端配置回灌 localStorage（按游戏逐个回灌）。
 *
 * 渠道必须**属于该游戏**才回灌：分区里的渠道要是被别的游戏写过，拿它去查状态
 * 就会用错的 exe 名（`Arknights.exe` / `Endfield.exe`）判安装，
 * `is_installed` 恒为 false，界面一直要求下载游戏。
 */
export async function restoreLaunchConfig(): Promise<void> {
  try {
    for (const game of GAME_ORDER) {
      const installPath = await invoke<string | null>("get_config", {
        key: gameConfigKey("launcher_install_path", game),
      });
      if (installPath) {
        localStorage.setItem(
          gameConfigKey("launcher_install_path", game),
          installPath,
        );
      }
      const channel = await invoke<string | null>("get_config", {
        key: gameConfigKey("launcher_channel", game),
      });
      if (channel && CHANNEL_GAME[channel as GameChannel] === game) {
        localStorage.setItem(
          gameConfigKey("launcher_channel", game),
          channel,
        );
      }
      const dx11 = await invoke<boolean | null>("get_config", {
        key: gameConfigKey("launcher_dx11", game),
      });
      if (typeof dx11 === "boolean") {
        localStorage.setItem(gameConfigKey("launcher_dx11", game), String(dx11));
      }
    }
  } catch {
    // 后端不可用时保留 localStorage 现状
  }
}

export async function getGameLaunchCommand(game: LauncherGame): Promise<string> {
  return invoke<string>("get_game_launch_command", { game });
}

export interface LaunchExportOptions {
  dx11?: boolean;
  /** 目标游戏；缺省为终末地 */
  game?: LauncherGame;
}

export async function createGameShortcut(
  options?: LaunchExportOptions,
): Promise<string | null> {
  return invoke<string | null>("create_game_shortcut", {
    dx11: options?.dx11,
    game: options?.game ?? null,
  });
}

/** Steam 第三方游戏条目的可编辑参数（对应后端 `SteamShortcutOptions`）。 */
export interface SteamShortcutOptions extends LaunchExportOptions {
  name: string;
  iconPath: string | null;
  createAdminShortcut: boolean;
  elevateStartMenu: boolean;
}

/** Steam 弹窗默认值（对应后端 `SteamShortcutDefaults`）。 */
export interface SteamShortcutDefaults {
  name: string;
  icon_path: string;
  icon_extracted: boolean;
  game_exe_found: boolean;
  dx11: boolean;
  create_admin_shortcut: boolean;
  elevate_start_menu: boolean;
  start_menu_shortcut_count: number;
  is_elevated: boolean;
}

/** `add_steam_shortcut` 的返回值（对应后端 `AddSteamShortcutResult`）。 */
export interface AddSteamShortcutResult {
  shortcuts_path: string;
  admin_shortcut: string | null;
  elevated_start_menu: string[];
}

export async function getSteamShortcutDefaults(
  game: LauncherGame,
): Promise<SteamShortcutDefaults> {
  return invoke<SteamShortcutDefaults>("steam_shortcut_defaults", { game });
}

export async function pickSteamIcon(): Promise<string | null> {
  return invoke<string | null>("pick_steam_icon");
}

export async function pickSteamIconSource(): Promise<string | null> {
  return invoke<string | null>("pick_steam_icon_source");
}

export async function extractSteamIcon(exePath: string): Promise<string> {
  return invoke<string>("extract_steam_icon", { exePath });
}

export async function addSteamShortcut(
  options: SteamShortcutOptions,
): Promise<AddSteamShortcutResult> {
  return invoke<AddSteamShortcutResult>("add_steam_shortcut", {
    options: {
      name: options.name,
      game: options.game ?? null,
      icon_path: options.iconPath,
      dx11: options.dx11,
      create_admin_shortcut: options.createAdminShortcut,
      elevate_start_menu: options.elevateStartMenu,
    },
  });
}

/** 一条第三方条目的时长修复结果（对应后端 `SteamPlaytimeFix`）。 */
export interface SteamPlaytimeFix {
  /** 条目显示名。 */
  name: string;
  /** 无符号 appid（Steam 界面读取的那个）。 */
  app_id: number;
  /** 有符号 int32（Steam 实际累加时长的那个）。 */
  signed_app_id: number;
  /** 读到/写入的累计分钟数。 */
  minutes: number;
  /** 本次是否真的写了文件。 */
  changed: boolean;
}

/**
 * 修复 Steam「非 Steam 游戏」条目的时长。
 *
 * Steam 把第三方条目的时长写进 `localconfig.vdf` 的**有符号** appid 键，
 * 而库界面按**无符号**值读取，于是玩过却显示没有时长。该调用把有符号键里的
 * 分钟数同步进无符号键（两边都保留）。**必须先完全退出 Steam**。
 */
export async function repairSteamPlaytime(
  game: LauncherGame,
): Promise<SteamPlaytimeFix[]> {
  return invoke<SteamPlaytimeFix[]>("repair_steam_playtime", { game });
}

export async function browseFolder(): Promise<string | null> {
  return invoke<string | null>("launcher_browse_folder");
}

export async function checkExecutable(
  installPath: string,
  channel: GameChannel,
): Promise<boolean> {
  return invoke<boolean>("launcher_check_executable", {
    installPath,
    channel,
  });
}

/**
 * 查询游戏是否正在运行。
 *
 * 传入 `installPath` 时，后端会比对**正在运行的那个进程的真实 exe 路径**与所选目录：
 * 同一款游戏装在多份目录时进程名完全相同，只有确实是从所选目录启动的那份才算
 * 「游戏中」；落在别处的实例不影响当前目录的显示与更新。
 *
 * 不传 `installPath` 时退化为只按进程名判断（用于「有没有任何实例在跑」的场景）。
 */
export async function checkGameRunning(
  channel: GameChannel,
  installPath?: string,
): Promise<boolean> {
  return invoke<boolean>("launcher_check_game_running", {
    channel,
    installPath: installPath ?? null,
  });
}

/**
 * 结束游戏进程（`launcher_kill_game`）。
 *
 * 返回 `true` = 进程已结束，`false` = 本来就没有同名进程。**失败会 reject**，错误串是同
 * `<token>: <detail>` 契约（token 为 `cancelled` / `kill_failed` / `unknown`）——调用方据此
 * 展示「需要管理员授权」之类的提示，而不是像以前那样静默忽略。
 */
export async function killGame(channel: GameChannel): Promise<boolean> {
  return invoke<boolean>("launcher_kill_game", {
    channel,
  });
}

/**
 * 读取某个游戏的累计运行时长快照（`launcher_get_game_playtime`）。
 *
 * 后端按游戏各计各的：每个游戏一条会话、一个总时长键，所以**必须传游戏名**。
 * 两个游戏同时运行也互不影响。
 */
export async function getGamePlaytime(
  game: LauncherGame,
): Promise<GamePlaytime> {
  return invoke<GamePlaytime>("launcher_get_game_playtime", { game });
}

export async function detectChannel(
  installPath: string,
): Promise<GameChannel | null> {
  return invoke<GameChannel | null>("launcher_detect_channel", { installPath });
}

export async function scanInstallDir(
  channel: GameChannel,
  installPath: string,
): Promise<FileScanResult> {
  return invoke<FileScanResult>("launcher_scan_install_dir", {
    channel,
    installPath,
  });
}

export async function getDiskSpace(path: string): Promise<DiskSpace> {
  return invoke<DiskSpace>("launcher_get_disk_space", { path });
}

export async function switchChannel(
  fromChannel: GameChannel,
  toChannel: GameChannel,
  installPath: string,
): Promise<string> {
  return invoke<string>("launcher_switch_channel", {
    fromChannel,
    toChannel,
    installPath,
  });
}

export async function cancelSwitch(): Promise<void> {
  return invoke<void>("launcher_cancel_switch");
}

export async function cancelAll(): Promise<void> {
  return invoke<void>("launcher_cancel_all");
}

// ========== Event Listener ==========

export function onLauncherProgress(
  callback: (progress: DownloadProgress) => void,
): Promise<UnlistenFn> {
  return listen<DownloadProgress>("launcher-progress", (event) => {
    callback(event.payload);
  });
}

export function onProgress(
  callback: (op: ActiveOperation) => void,
): Promise<UnlistenFn> {
  return listen<ActiveOperation>("launcher://progress", (event) => {
    callback(event.payload);
  });
}

export function onSwitchProgress(
  callback: (progress: DownloadProgress) => void,
): Promise<UnlistenFn> {
  return listen<DownloadProgress>("launcher://switch-progress", (event) => {
    callback(event.payload);
  });
}

// ========== Helpers ==========

// 以下映射均从动态游戏注册表实时读取（内置游戏 + 插件注册的游戏），
// 用 Proxy 保持既有 `CHANNEL_GAME[channel]` / `GAME_CHANNELS[game]` 的读取方式。

export const CHANNEL_LABELS: Record<string, Record<string, string>> = new Proxy(
  {},
  {
    get(_target, prop) {
      if (typeof prop !== "string") return undefined;
      const label = findChannelDef(prop)?.channel.label;
      if (label === undefined) return undefined;
      return typeof label === "string" ? { zh: label, en: label } : label;
    },
    has(_target, prop) {
      return typeof prop === "string" && Boolean(findChannelDef(prop));
    },
  } as ProxyHandler<Record<string, Record<string, string>>>,
);

/** 渠道列表按钮上的圆形徽标文字 */
export const CHANNEL_SHORT: Record<string, string> = new Proxy(
  {},
  {
    get(_target, prop) {
      if (typeof prop !== "string") return undefined;
      return findChannelDef(prop) ? getChannelShort(prop) : undefined;
    },
  } as ProxyHandler<Record<string, string>>,
);

/** 游戏标识：内置（endfield / arknights）或插件注册的游戏 id */
export type GameId = string;

/** 按游戏分组的渠道表（安装/选择渠道时按组展示） */
export const GAME_CHANNELS: Record<string, GameChannel[]> = new Proxy(
  {},
  {
    get(_target, prop) {
      if (typeof prop !== "string") return undefined;
      return getRegisteredGameChannels(prop).map((channel) => channel.id);
    },
    ownKeys() {
      return getGameIds();
    },
    getOwnPropertyDescriptor() {
      return { enumerable: true, configurable: true };
    },
  } as ProxyHandler<Record<string, GameChannel[]>>,
);

/** 游戏分组展示顺序（原地同步，保持既有数组引用有效） */
export const GAME_ORDER: string[] = [];

/** 渠道 → 所属游戏 */
export const CHANNEL_GAME: Record<string, GameId> = new Proxy(
  {},
  {
    get(_target, prop) {
      if (typeof prop !== "string") return undefined;
      return getChannelGame(prop);
    },
    ownKeys() {
      return getAllRegisteredChannels();
    },
    getOwnPropertyDescriptor() {
      return { enumerable: true, configurable: true };
    },
  } as ProxyHandler<Record<string, GameId>>,
);

/** 全部渠道（选择渠道/安装入口用，原地同步） */
export const ALL_CHANNELS: GameChannel[] = [];

/** 每个游戏在没有记录时使用的默认渠道 */
export const DEFAULT_CHANNEL: Record<string, GameChannel> = new Proxy(
  {},
  {
    get(_target, prop) {
      if (typeof prop !== "string") return undefined;
      return getDefaultChannel(prop);
    },
  } as ProxyHandler<Record<string, GameChannel>>,
);

function syncGameArrays() {
  const ids = getGameIds();
  if (
    GAME_ORDER.length === ids.length &&
    GAME_ORDER.every((id, index) => id === ids[index])
  ) {
    return;
  }
  GAME_ORDER.splice(0, GAME_ORDER.length, ...ids);
  ALL_CHANNELS.splice(0, ALL_CHANNELS.length, ...getAllRegisteredChannels());
}

syncGameArrays();
subscribeGames(syncGameArrays);

// ========== 按游戏分区的配置键 ==========
//
// 安装路径 / 渠道 / DX11 都是"每个游戏一份"：各游戏的目录、exe、CDN 完全不同，
// 共用一份配置会互相覆盖。终末地沿用历史键名（老用户配置原样可用），
// 其余游戏用 `_<gameId>` 后缀；后端 `commands/startup.rs::LauncherGame::*_key` 用同一套规则。

export type LauncherGame = string;

/** 某个游戏在 localStorage / 后端 config 里的键名后缀 */
function gameSuffix(game: LauncherGame): string {
  return game === "endfield" ? "" : `_${game}`;
}

/** 键名：`launcher_install_path` / `launcher_install_path_arknights` */
export function gameConfigKey(
  base: "launcher_install_path" | "launcher_channel" | "launcher_dx11",
  game: LauncherGame,
): string {
  return `${base}${gameSuffix(game)}`;
}

/** 渠道 → 所属游戏（与 `CHANNEL_GAME` 同源，供不引入 launcherService 的场景使用） */
export function gameOfChannel(channel: GameChannel): LauncherGame {
  return CHANNEL_GAME[channel];
}

/** 读取某个游戏的安装路径（localStorage） */
export function readGameInstallPath(game: LauncherGame): string {
  try {
    return localStorage.getItem(gameConfigKey("launcher_install_path", game)) || "";
  } catch {
    return "";
  }
}

/** 读取某个游戏上次使用的渠道（localStorage）；没有记录时给该游戏的默认渠道 */
export function readGameChannel(game: LauncherGame): GameChannel {
  try {
    const stored = localStorage.getItem(gameConfigKey("launcher_channel", game));
    if (
      stored &&
      getChannelGame(stored) === game &&
      getRegisteredGameChannels(game).some((channel) => channel.id === stored)
    ) {
      return stored;
    }
  } catch {}
  return getDefaultChannel(game);
}

/**
 * 把「某个安装目录 + 检测出的渠道」记到**渠道所属游戏**的分区里。
 *
 * 两个游戏的安装路径与渠道各存一份（`launcher_install_path[_arknights]` /
 * `launcher_channel[_arknights]`），所以识别出渠道时必须按渠道的归属游戏落盘，
 * 不能落到"当前面板正在看的那个游戏"上 —— 后者会让某个分区存着
 * 「A 游戏的目录 + B 游戏的渠道」这种对不上的组合，读回时按归属校验会把渠道丢掉，
 * 于是「已安装」永远判不出来，界面一直要求下载游戏。
 *
 * 同时把**另一个**分区里指向同一目录的旧记录清掉：那个目录只属于一个游戏，
 * 留着会让另一个游戏也以为装在同一个目录里，两边互相覆盖对方的配置。
 *
 * localStorage 与后端 config（`app_config.json`）都要写：后端那一份是静默启动、
 * 快捷方式的真正依据，只改 localStorage 的话，下次启动 `restoreLaunchConfig`
 * 又会把写歪的路径搬回来。
 *
 * 返回该渠道所属的游戏，供调用方同步当前游戏的选择。
 */
export async function persistDetectedInstall(
  installPath: string,
  detected: GameChannel,
): Promise<LauncherGame> {
  const owner = CHANNEL_GAME[detected];
  if (!owner) {
    throw new Error(`Unknown game channel '${detected}'`);
  }
  try {
    localStorage.setItem(
      gameConfigKey("launcher_install_path", owner),
      installPath,
    );
    localStorage.setItem(gameConfigKey("launcher_channel", owner), detected);
    // 其他游戏的分区若也指着这个目录，说明之前识别错游戏时写歪了：清掉它的路径，
    // 避免多个游戏抢同一个目录。它分区里那个「不属于自己」的渠道也要一起清，
    // 免得下次读回时又是一对错位的组合。
    for (const other of getGameIds()) {
      if (other === owner) continue;
      if (readGameInstallPath(other) !== installPath) continue;
      localStorage.removeItem(gameConfigKey("launcher_install_path", other));
      await invoke("remove_config", {
        key: gameConfigKey("launcher_install_path", other),
      });
      const otherChannel = localStorage.getItem(
        gameConfigKey("launcher_channel", other),
      ) as GameChannel | null;
      if (otherChannel && CHANNEL_GAME[otherChannel] !== other) {
        localStorage.removeItem(gameConfigKey("launcher_channel", other));
        await invoke("remove_config", {
          key: gameConfigKey("launcher_channel", other),
        });
      }
    }
  } catch {}
  await invoke("set_config", {
    key: gameConfigKey("launcher_install_path", owner),
    value: installPath,
  });
  await invoke("set_config", {
    key: gameConfigKey("launcher_channel", owner),
    value: detected,
  });
  return owner;
}

/**
 * 只记安装目录，不动渠道。
 *
 * 用于「目录已选好、但还没识别出渠道」（例如游戏还没装）的情况：路径仍要留在
 * 当前游戏的分区里，重启后还在；但渠道留给用户选，不去动别的游戏的记录。
 */
export async function persistInstallPath(
  installPath: string,
  game: LauncherGame,
): Promise<void> {
  try {
    localStorage.setItem(
      gameConfigKey("launcher_install_path", game),
      installPath,
    );
  } catch {}
  await invoke("set_config", {
    key: gameConfigKey("launcher_install_path", game),
    value: installPath,
  });
}

/**
 * 可以切换到的渠道。
 *
 * 两个游戏都支持换服：渠道差异都完整落在各自的清单里（实测 2026-11-08）。
 * - 终末地：官/B/国际/GooglePlay 四渠道互切；
 * - 明日方舟：官服 ↔ B 服（channel 1/2），diff 约 706 MB
 *   （B 服独有 `BLPlatform64/` 186 MB、官服独有 `hgsdk.dll` 等 1.9 MB、
 *   MD5 不同 520 MB），切换后 `config.ini` 的 channel 随包更新。
 */
export function switchableChannels(from: GameChannel): GameChannel[] {
  const game = CHANNEL_GAME[from];
  if (!game) return [];
  return GAME_CHANNELS[game].filter((channel) => channel !== from);
}

export function formatBytes(bytes: number): string {
  if (bytes === 0) return "0 B";
  const k = 1024;
  const sizes = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + " " + sizes[i];
}

export const STAGE_LABELS: Record<string, Record<string, string>> = {
  checking: { zh: "检查中", en: "Checking" },
  comparing: { zh: "比较中", en: "Comparing" },
  downloading: { zh: "下载中", en: "Downloading" },
  verifying: { zh: "校验中", en: "Verifying" },
  repairing: { zh: "修复中", en: "Repairing" },
  applying: { zh: "应用中", en: "Applying" },
  completed: { zh: "已完成", en: "Completed" },
  error: { zh: "出错了", en: "Error" },
};
