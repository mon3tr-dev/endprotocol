import {
  useState,
  useEffect,
  useLayoutEffect,
  useRef,
  useCallback,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import {
  GlassAlertDialogCompound as GlassAlertDialog,
  GlassModalCompound as GlassModal,
} from "@/components/ui/modal";
import { GlassButton } from "@/components/ui/button";
import { GlassSpinner } from "@/components/ui/spinner";
import { Checkbox } from "@/components/ui/checkbox";
import {
  type GameChannel,
  type GameStatus,
  type ActiveOperation,
  type DownloadProgress,
  type FileScanResult,
  type DiskSpace,
  type GamePlaytime,
  type LauncherResult,
  ALL_CHANNELS,
  checkGameStatus,
  installOrUpdate,
  verifyAndRepair,
  cancelDownload,
  resetDownloadCancel,
  hasDownloadCache,
  preloadDownload,
  installPreload,
  startGame,
  browseFolder,
  checkGameRunning,
  restoreLaunchConfig,
  killGame,
  getGamePlaytime,
  detectChannel,
  scanInstallDir,
  getDiskSpace,
  getProcessReadBytes,
  switchChannel,
  cancelSwitch,
  onLauncherProgress,
  onSwitchProgress,
  formatBytes,
  CHANNEL_LABELS,
  CHANNEL_SHORT,
  CHANNEL_GAME,
  GAME_CHANNELS,
  GAME_ORDER,
  gameConfigKey,
  persistDetectedInstall,
  persistInstallPath,
  readGameChannel,
  readGameInstallPath,
  switchableChannels,
  type LauncherGame,
  KILL_TOKEN_KEYS,
  LAUNCH_TOKEN_KEYS,
  LAUNCH_WARNING_TITLE_KEYS,
  splitLaunchToken,
} from "@/utils/launcherService";
import { addMessage } from "@/utils/messageStore";
import {
  finishLauncherTask,
  setLauncherTaskStage,
  startLauncherTask,
} from "@/utils/launcherTasks";
import {
  GameLaunchSettingsFields,
  QuickLaunchModal,
  readCancelBehavior,
  readDownloadResume,
  readDownloadThreads,
  readDeployThreads,
  readDx11,
  readVerifyThreads,
  setDx11Setting,
  GAME_LAUNCH_SYNC_EVENT,
} from "@/components/game-launch-settings";
import {
  getActiveGame,
  setActiveGame,
  subscribeActiveGame,
} from "@/stores/launcherGame";
import { openScreenshotGallery } from "@/stores/screenshotGallery";
import { SettingsDivider } from "@/components/ui/settings-row";
import { ElapsedTime } from "@/components/ui/elapsed-time";
import { useIsTouchPrimary } from "@/hooks/useMediaQuery";
import { MorphIcon } from "morphicons/react";
import { Images, Server } from "lucide";
import { PluginGameActionPanel } from "@/components/plugin-game-action-panel";
import { getGame } from "@/plugins/gameRegistry";

/** 渠道键按游戏分区：终末地 `launcher_channel`，明日方舟 `launcher_channel_arknights`。
 *  安装路径的分区键由 `launcherService.persistInstallPath` / `persistDetectedInstall` 统一处理。 */
const STORAGE_BASE_CHANNEL = "launcher_channel";
const STORAGE_KEY_SKIP_STOP_CONFIRM = "launcher_skip_stop_confirm";

/** 游戏操作面板统一按钮风格（与预下载按钮、左下 banner 一致）
 *
 * 底色改走 `.lg-media-chip`（globals.css 里定义）：它和标题栏、侧栏、
 * 卡片共用同一套 tint × 密度 × 主题色染色，只是额外按 --lg-scrim-alpha
 * 压暗以适配视频/壁纸背景。此前这里写死 bg-black/40，是全应用里唯一
 * 一处无论 theme 深浅都保持纯黑四成的玻璃，也是"深浅不一"最明显的一处。
 *
 * **边缘只留柔光带，不写 `border` + `lg-hairline`**：那条 1px 实线在浅色
 * 主题下是接近白色的 `--separator`，叠在深色媒体玻璃上就是一圈硬边高光；
 * 而且 1px 实线 + border-radius + backdrop-filter 合成时圆角不做抗锯齿，
 * 边缘会呈台阶状（截图里右上角那组窗口按钮最明显）。柔光带由
 * `--lg-edge-layers` 在 `::before` 上画出，与左下 banner/公告框完全同源。
 * 唯一代价是拿不到 `border` 占位，所以几何尺寸不受影响（玻璃层是 inset:0，
 * 描边在盒外绘制本来也不占布局）。
 *
 * hover/按压提亮走 `.lg-glass-interactive`（提亮加在 ::before 玻璃层上）。
 * 不要改回在宿主上加 filter/brightness：宿主带 filter 会成为 backdrop root，
 * ::before 的 backdrop-filter 就采不到背后的视频，按钮一悬停便从毛玻璃
 * 变成一块半透明色。 */
const PILL_BASE =
  "lg-media-chip inline-flex items-center h-11 rounded-full whitespace-nowrap transition-all duration-200 shrink-0";
const PILL_INTERACTIVE =
  "lg-media-chip-interactive lg-glass-interactive cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed";
const PILL_TEXT = "text-xs font-medium text-white/80";
const ICON_PILL_SM =
  "lg-media-chip inline-flex items-center justify-center h-8 w-8 rounded-full text-white/90 transition-all duration-200 shrink-0";

const CHANNEL_ICON_SRC: Record<string, string> = {
  official: "/channels/official.png",
  bilibili: "/channels/bilibili.svg",
  global: "/channels/global.png",
  google_play: "/channels/google_play.svg",
};

function ChannelIconAvatar({ channel }: { channel: string }) {
  const src = CHANNEL_ICON_SRC[channel];
  if (!src) {
    return (
      <div className="w-8 h-8 rounded-full bg-primary/20 flex items-center justify-center shrink-0">
        <span className="text-sm font-bold text-primary-text">
          {CHANNEL_SHORT[channel]}
        </span>
      </div>
    );
  }
  return <img src={src} alt="" className="w-8 h-8 rounded-lg shrink-0" />;
}

/** 目录占用错误（后端 `LOCKED_BY:进程名 (PID n)|…`）→ 可读正文；其余原样返回。
 *  模块级纯函数（不依赖组件状态，只接收现成的 `t`）：曾经是组件内的
 *  useCallback，被定义在 `handleConfirmSwitch` 之后，而依赖数组在**渲染期**
 *  求值，TDZ 直接崩掉整个面板（Cannot access 'formatDirLockError' before
 *  initialization）。提升到模块层后与声明顺序无关。 */
function formatDirLockError(
  error: unknown,
  t: TFunction,
): string {
  const raw = String(error);
  if (!raw.includes("LOCKED_BY:")) return raw;
  const payload = raw.split("LOCKED_BY:")[1]?.split("\n")[0] ?? "";
  const processes = payload
    .split("|")
    .map((p) => p.trim())
    .filter(Boolean);
  if (processes.length === 0) return raw;
  return t("launcher.dir_locked_by", { processes: processes.join("\n") });
}

/** 剩余时间秒数 → `m:ss` / `h:mm:ss` */
function formatEta(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  return h > 0
    ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`
    : `${m}:${String(s).padStart(2, "0")}`;
}

/** 环绕按钮描边显示下载进度，从按钮正上方开始顺时针绘制。
 *
 * 环必须贴着按钮的胶囊轮廓：`preserveAspectRatio="none"` 下的椭圆会被按
 * 按钮宽高非等比拉伸，越靠两端越向里收（44px 高、150px 宽的按钮上，
 * 圆角起点处就已内缩约 8px），画出来是一圈"橄榄形"，和按钮边缘对不上。
 * 所以这里量出按钮实际尺寸，按同一尺寸画圆角矩形路径（rx = 高度一半即胶囊），
 * 路径起点落在正上方中央，配合 `pathLength` 归一化让 `strokeDashoffset`
 * 始终等于剩余百分比。 */
function ButtonProgressRing({ progress }: { progress: number }) {
  const percent = Math.max(0, Math.min(100, progress));
  const svgRef = useRef<SVGSVGElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });

  // 按钮宽度随文案变化（「安装中…」↔「取消下载」），尺寸变了环要跟着重画
  useLayoutEffect(() => {
    const el = svgRef.current;
    if (!el) return;
    const measure = () => {
      const { width, height } = el.getBoundingClientRect();
      if (width <= 0 || height <= 0) return;
      setSize((prev) =>
        prev.w === width && prev.h === height ? prev : { w: width, h: height },
      );
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const w = size.w;
  const h = size.h;
  // 笔画外沿留 1px，正好压在按钮自身的 hairline 描边上
  const inset = 1;
  const r = Math.max(0, (h - inset * 2) / 2);
  const d =
    w > 0 && h > 0
      ? `M ${w / 2} ${inset} L ${w - inset - r} ${inset} ` +
        `A ${r} ${r} 0 0 1 ${w - inset - r} ${h - inset} ` +
        `L ${inset + r} ${h - inset} ` +
        `A ${r} ${r} 0 0 1 ${inset + r} ${inset} Z`
      : "";

  return (
    <svg
      ref={svgRef}
      aria-hidden="true"
      className="absolute inset-0 z-20 h-full w-full pointer-events-none text-primary"
      viewBox={`0 0 ${w || 100} ${h || 100}`}
    >
      {d && (
        <>
          <path
            d={d}
            fill="none"
            stroke="currentColor"
            strokeOpacity="0.2"
            strokeWidth="2"
          />
          <path
            d={d}
            fill="none"
            stroke="currentColor"
            strokeLinecap="round"
            strokeWidth="2"
            pathLength="100"
            strokeDasharray="100"
            strokeDashoffset={100 - percent}
            className="transition-[stroke-dashoffset] duration-300"
          />
        </>
      )}
    </svg>
  );
}

/** 下载/安装中按钮里的图标：静止的托盘 + 循环向下滑出的箭头。
 *
 * 刻意不用 `animate-spin` 的转圈圈——转圈表达的是「在等一个说不清的时长」，
 * 而下载/安装是「内容正落进来」，向下的箭头更贴切；箭头每轮滑到底部时淡出，
 * 再从上方重新出现，看起来就是连续的「往下搬」。 */
function DownloadArrowIcon({ className }: { className?: string }) {
  return (
    <svg
      aria-hidden="true"
      className={className}
      fill="none"
      stroke="currentColor"
      viewBox="0 0 24 24"
    >
      <path
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth={2}
        d="M4 16.5v1a3 3 0 003 3h10a3 3 0 003-3v-1"
      />
      <g className="launcher-download-arrow">
        <path
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth={2}
          d="M12 3.5v7M8.5 8 12 11.5 15.5 8"
        />
      </g>
    </svg>
  );
}

/** 进度浮层外壳（固定 portal，安装/校验/预下载共用同一外观）
 *
 * 材质用 `.lg-media-chip`（媒体层：深 tint 固定、不随主题变），不能用
 * `.lg-regular`——后者浅色主题下是半透白底，而浮层内容（DownloadProgressBody、
 * 切换阶段文案）全是写死的 `text-white/*` 白字设计，浅色模式下白字压白底
 * 直接看不清。浮层永远压在游戏壁纸/视频上，与时间胶囊、「取消切换」按钮同属
 * 游戏 HUD，就该用同一套媒体层材质：无论主题深浅、壁纸亮暗都是深底白字。
 *
 * 定位与外层分离：外层只负责 fixed 定位 + 居中/翻转位移，内层才是玻璃宿主。
 * 一一对应两条硬约束：
 *  1. **玻璃宿主自己不能带 transform** —— 宿主一旦有 transform 就成为
 *     backdrop root，`::before` 的 backdrop-filter 采不到背后的视频，玻璃
 *     退化成半透明色块。居中位移必须由外层承担。
 *  2. 入场动画走 `animate-scale-in`（`--lg-dur-slow` / `--lg-ease-emphasized`
 *     + fill-mode backwards），与下拉、右键菜单、消息浮层同一套。这里原先
 *     写的是内联 `animation: switch-flyin 0.15s ease-out`，而 `switch-flyin`
 *     这个 `@keyframes` **在项目里根本不存在** —— 浮层其实一直在无动画硬闪。
 *     同时 `.lg-media-chip` 不自带阴影，原先的 `shadow-2xl` 是一层写死的
 *     黑色投影，与 `--lg-shadow-float` 那套令牌不是一回事，一并去掉。 */
function ProgressFlyout({
  pos,
  children,
}: {
  pos: { x: number; y: number };
  children: ReactNode;
}) {
  return createPortal(
    <div
      className="pointer-events-none fixed z-[200]"
      style={{
        left: pos.x,
        top: pos.y,
        transform:
          pos.y < 200 ? "translate(-50%, 0)" : "translate(-50%, -100%)",
      }}
    >
      <div className="lg-media-chip w-64 rounded-xl px-4 py-3 animate-scale-in">
        {children}
      </div>
    </div>,
    document.body,
  );
}

/** 进度浮层里的下载型内容：已下载/总量 + 进度条 + 速度/剩余时间 + 当前文件 */
function DownloadProgressBody({
  downloaded,
  total,
  speed,
  currentFile,
  calculatingLabel,
}: {
  downloaded: number;
  total: number;
  speed: number;
  currentFile?: string | null;
  calculatingLabel: string;
}) {
  return (
    <>
      <div className="flex items-center justify-between text-xs text-white/50 mb-1.5">
        <span>{formatBytes(downloaded)}</span>
        <span>{formatBytes(total)}</span>
      </div>
      <div className="w-full h-1.5 rounded-full bg-white/10 mb-2 overflow-hidden">
        <div
          className="h-full rounded-full bg-primary transition-all duration-300"
          style={{ width: `${total > 0 ? (downloaded / total) * 100 : 0}%` }}
        />
      </div>
      <div className="flex items-center justify-between text-[10px] text-white/40">
        <span>{speed > 0 ? `${formatBytes(Math.round(speed))}/s` : "—"}</span>
        <span>
          {total > downloaded
            ? speed > 0
              ? formatEta(Math.round((total - downloaded) / speed))
              : calculatingLabel
            : ""}
        </span>
      </div>
      {currentFile && (
        <div
          className="mt-1.5 text-[10px] text-white/30 truncate"
          title={currentFile}
        >
          {currentFile.split("/").pop()}
        </div>
      )}
    </>
  );
}

/** 磁盘占用三色条（已用 / 需要下载 / 下载后剩余），安装确认与预下载确认共用 */
function DiskSpaceBar({
  diskSpace,
  needBytes,
  labels,
}: {
  diskSpace: DiskSpace;
  needBytes: number;
  labels: { used: string; need: string; free: string };
}) {
  const diskUsed = diskSpace.total - diskSpace.free;
  const freeAfter = diskSpace.free - needBytes;
  const totalSpace = diskSpace.total;
  const usedPct = totalSpace > 0 ? (diskUsed / totalSpace) * 100 : 0;
  const needPct = totalSpace > 0 ? (needBytes / totalSpace) * 100 : 0;
  const freePct = totalSpace > 0 ? (freeAfter / totalSpace) * 100 : 0;
  const insufficient = freeAfter < 0;

  return (
    <div className="space-y-2">
      <div className="w-full h-3 rounded-full bg-white/5 overflow-hidden flex">
        {usedPct > 0 && (
          <div
            className="h-full bg-blue-400/70 transition-all duration-300"
            style={{ width: `${Math.min(usedPct, 100)}%` }}
          />
        )}
        {needPct > 0 && (
          <div
            className={`h-full transition-all duration-300 ${insufficient ? "bg-red-400/70" : "bg-emerald-400/70"}`}
            style={{ width: `${Math.min(needPct, 100 - usedPct)}%` }}
          />
        )}
        {freePct > 0 && (
          <div
            className="h-full bg-white/10 transition-all duration-300"
            style={{ width: `${Math.min(freePct, 100 - usedPct - needPct)}%` }}
          />
        )}
      </div>
      <div className="flex items-center gap-4 text-[11px] text-muted">
        <div className="flex items-center gap-1.5">
          <div className="w-2 h-2 rounded-sm bg-blue-400/70" />
          <span>
            {labels.used}: {formatBytes(diskUsed)}
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          <div
            className={`w-2 h-2 rounded-sm ${insufficient ? "bg-red-400/70" : "bg-emerald-400/70"}`}
          />
          <span>
            {labels.need}: {formatBytes(needBytes)}
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          <div className="w-2 h-2 rounded-sm bg-white/10" />
          <span>
            {labels.free}: {formatBytes(freeAfter > 0 ? freeAfter : 0)}
          </span>
        </div>
      </div>
    </div>
  );
}

export interface GameActionPanelProps {
  /**
   * 面板要显示哪个游戏。
   *
   * 切换游戏时做的是**整页推移**：旧页与新页同时在画面上，各自的面板
   * 必须显示各自游戏的安装状态 —— 所以这里允许把面板「钉」在某个游戏上，
   * 不跟随全局 store 变化。
   *
   * 不传时跟随全局 store（普通用法）。
   */
  game?: LauncherGame;
}

/**
 * 游戏操作面板入口：内置游戏走高度定制的原生面板；插件注册的游戏走
 * 同一套 HUD 材质的 `PluginGameActionPanel`（由插件提供的 launcher 回调驱动）。
 */
export function GameActionPanel(props: GameActionPanelProps = {}) {
  const game = props.game ?? getActiveGame();
  if (getGame(game)?.source === "plugin") {
    return <PluginGameActionPanel game={game} />;
  }
  return <GameActionPanelInner {...props} />;
}

function GameActionPanelInner({ game: pinnedGame }: GameActionPanelProps = {}) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language === "zh" ? "zh" : "en";
  /**
   * 当前游戏（终末地 / 明日方舟）。
   *
   * 面板顶部有游戏切换；每切换一次，安装路径、渠道、DX11 等全部换成该游戏自己那一份
   * （键名由 `gameConfigKey` / `scopedKey` 派生），两个游戏的配置互不覆盖。
   *
   * 传了 `pinnedGame`（整页推移中的旧页）时钉死在那个游戏上，
   * 不再跟随 store —— 否则新页一订阅就把旧页的面板也换掉了。
   */
  const [followedGame, setFollowedGame] = useState<LauncherGame>(getActiveGame);
  const game = pinnedGame ?? followedGame;
  const [channel, setChannel] = useState<GameChannel>(() =>
    readGameChannel(pinnedGame ?? getActiveGame()),
  );
  const [gameStatus, setGameStatus] = useState<GameStatus | null>(null);
  const [localActiveOp, setLocalActiveOp] = useState<ActiveOperation | null>(
    null,
  );
  const [installPath, setInstallPath] = useState(() =>
    readGameInstallPath(pinnedGame ?? getActiveGame()),
  );
  const [detectedChannel, setDetectedChannel] = useState<GameChannel | null>(
    // 初始值不给渠道：缓存里的渠道未必是"这个目录识别出来的渠道"，
    // 真正的识别交给下面的自动检测 effect。
    () => null,
  );
  const [detecting, setDetecting] = useState(false);
  const [statusReady, setStatusReady] = useState(false);
  const [flyoutOpen, setFlyoutOpen] = useState(false);
  const [hasTempFiles, setHasTempFiles] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [quickLaunchOpen, setQuickLaunchOpen] = useState(false);
  const [gameRunning, setGameRunning] = useState(false);
  const [dx11, setDx11] = useState(() =>
    readDx11(pinnedGame ?? getActiveGame()),
  );
  const [playtime, setPlaytime] = useState<GamePlaytime | null>(null);
  const [btnHovered, setBtnHovered] = useState(false);
  const [btnLabelKey, setBtnLabelKey] = useState(0);
  const prevBtnLabelRef = useRef<string>("");
  /** 触屏：长按主按钮的定时器（长按 = 显示取消入口 + 进度浮层） */
  const pressTimerRef = useRef<number | null>(null);
  /** 是否是触屏主设备（无悬停） */
  const isTouch = useIsTouchPrimary();
  /** 预下载进行中的进度（仅驱动预下载按钮，不占用主按钮） */
  const [preloadProgress, setPreloadProgress] =
    useState<DownloadProgress | null>(null);
  const [preloadHovered, setPreloadHovered] = useState(false);
  const [preloadFlyoutPos, setPreloadFlyoutPos] = useState<{
    x: number;
    y: number;
  } | null>(null);
  const [preloadConfirmOpen, setPreloadConfirmOpen] = useState(false);
  const [preloadDiskSpace, setPreloadDiskSpace] = useState<DiskSpace | null>(
    null,
  );
  const [downloadSpeed, setDownloadSpeed] = useState(0);
  /** 部署速度：单位随子阶段变化 —— 解包是「字节/秒」、应用是「文件/秒」 */
  const [applySpeed, setApplySpeed] = useState(0);
  /** 部署阶段起点（用于按平均速率外推剩余时间） */
  const applyStartedAtRef = useRef<number | null>(null);
  const [channelSelectOpen, setChannelSelectOpen] = useState(false);
  const [pendingInstallPath, setPendingInstallPath] = useState<string | null>(
    null,
  );
  const [scanResult, setScanResult] = useState<FileScanResult | null>(null);
  const [scanOpen, setScanOpen] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [diskSpace, setDiskSpace] = useState<DiskSpace | null>(null);
  const [switchConfirmTarget, setSwitchConfirmTarget] =
    useState<GameChannel | null>(null);
  const [channelHover, setChannelHover] = useState(false);
  const [verifySpeed, setVerifySpeed] = useState(0);
  /** 下载中按钮文案轮播的下标：0=进度 1=速度 2=剩余时间 */
  const [carouselIndex, setCarouselIndex] = useState(0);
  const flyoutRef = useRef<HTMLDivElement>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const preloadBtnRef = useRef<HTMLButtonElement>(null);
  const hamburgerRef = useRef<HTMLButtonElement>(null);
  const [progressFlyoutPos, setProgressFlyoutPos] = useState<{
    x: number;
    y: number;
  } | null>(null);
  const [menuFlyoutPos, setMenuFlyoutPos] = useState<{
    x: number;
    y: number;
  } | null>(null);
  const speedRef = useRef({ lastBytes: 0, lastTime: Date.now() });
  /** 部署速度差分基准（与下载分开，避免两个阶段互相污染） */
  const applySpeedRef = useRef({ lastBytes: 0, lastTime: Date.now() });
  const verifySpeedRef = useRef({
    lastReadBytes: 0,
    lastTime: Date.now(),
    initialized: false,
  });
  const cancellingRef = useRef(false);
  /** 取消已发出、后端尚未停下：显示「正在取消」而不是把界面清空。 */
  const [cancelPending, setCancelPending] = useState(false);
  /** 本次任务是否由用户主动取消：取消后后端会返回失败（`Install cancelled`）
   *  并 emit 一条 error 终态，前端据此跳过「更新失败」这类误报。每次发起新任务复位。 */
  const userCancelledRef = useRef(false);
  const menuFlyoutRef = useRef<HTMLDivElement>(null);

  // Confirm dialog state
  const [confirmAction, setConfirmAction] = useState<
    | "cancel-download"
    | "stop-game"
    | "resume-install"
    | "delete-temp"
    | "verify-confirm"
    | null
  >(null);
  const [confirmCheckbox, setConfirmCheckbox] = useState(false);

  // Derived state: prefer localActiveOp (real-time from events) over gameStatus.active_operation (polled)
  const activeOp = localActiveOp ?? gameStatus?.active_operation ?? null;
  const progress =
    activeOp &&
    (activeOp.type === "installing" ||
      activeOp.type === "verifying" ||
      activeOp.type === "repairing")
      ? {
          downloaded: activeOp.downloaded ?? 0,
          total: activeOp.total ?? 0,
          stage: activeOp.stage ?? "",
          current_file: activeOp.current_file ?? null,
          file_index: activeOp.file_index ?? 0,
          file_count: activeOp.file_count ?? 0,
          verified_bytes: activeOp.verified_bytes ?? 0,
        }
      : null;
  const preparing =
    activeOp?.type === "installing" &&
    ["checking", "comparing"].includes(activeOp.stage ?? "");
  const switching = activeOp?.type === "switching";
  const switchProgress =
    activeOp && activeOp.type === "switching"
      ? {
          phase: activeOp.phase ?? "",
          downloaded: activeOp.downloaded ?? 0,
          total: activeOp.total ?? 0,
          current_file: activeOp.current_file ?? null,
          file_index: activeOp.file_index ?? 0,
          file_count: activeOp.file_count ?? 0,
          from_channel: activeOp.from_channel ?? "",
          to_channel: activeOp.to_channel ?? "",
        }
      : null;
  const switchTarget =
    (switchProgress?.to_channel as GameChannel | null) ?? null;
  /** 切换中的按钮边缘进度环：downloading 阶段 = 字节比；backing_up / moving
   *  阶段后端把 file_index/file_count 复用进 downloaded/total 字段，同样直接算；
   *  fetching / comparing 阶段 total 为 0 → 0%（描不出可见弧线，等同无环）。 */
  const switchPercent =
    switchProgress && switchProgress.total > 0
      ? Math.min(100, (switchProgress.downloaded / switchProgress.total) * 100)
      : 0;

  // 总秒数 = 后端累计总数 + 当前会话已运行秒数（快照时刻的值）。
  // 两次快照之间的平滑推进由 <ElapsedTime> 内部按真实经过时间补间完成，
  // 这里只负责给出「快照时刻」的权威数值，避免每帧在面板顶层重渲染。
  const playtimeTotal = playtime
    ? playtime.total_seconds + playtime.session_seconds
    : 0;

  // 渠道写进**当前游戏**的分区。只写属于当前游戏的渠道：把外来的渠道塞进来
  // 会让这个分区彻底对不上（路径是别的游戏的、渠道是本游戏的），
  // 读回时按归属校验又会把渠道丢掉、退回默认值，于是「已安装」永远判不出来，
  // 界面就一直要求下载游戏。
  useEffect(() => {
    if (CHANNEL_GAME[channel] !== game) return;
    localStorage.setItem(gameConfigKey(STORAGE_BASE_CHANNEL, game), channel);
  }, [channel, game]);

  // 切换游戏：把安装路径 / 渠道换成该游戏自己那一份，并清掉上一个游戏的派生状态。
  //
  // 这里**不**把缓存渠道当成"已识别"：`detectedChannel` 是"这个目录认出来是哪个渠道"
  // 的结论，而缓存渠道只是"上次用哪个渠道"。两者混为一谈就会把别的游戏的渠道
  // 带进当前游戏，`check_status` 用它去判 `Arknights.exe` / `Endfield.exe`，
  // `is_installed` 恒为 false，界面一直要求下载游戏。
  // 真正的识别交给下面的自动检测 effect（每次都问后端）。
  useEffect(() => {
    return subscribeActiveGame(() => {
      // 钉在某个游戏上时（整页推移中的旧页）不跟随 store 变化，
      // 否则新页一切换，旧页的面板也跟着换，两页就显示同一个游戏了。
      if (pinnedGame) return;
      const next = getActiveGame();
      setFollowedGame((previous) => {
        if (previous === next) return previous;
        const nextPath = readGameInstallPath(next);
        const nextChannel = readGameChannel(next);
        setInstallPath(nextPath);
        setChannel(nextChannel);
        setDetectedChannel(null);
        setGameStatus(null);
        setLocalActiveOp(null);
        setPreloadProgress(null);
        setStatusReady(false);
        cancellingRef.current = false;
        userCancelledRef.current = false;
        return next;
      });
    });
  }, [pinnedGame]);

  // 后端 config 才是启动游戏的真正依据（静默启动、快捷方式都直接读它）；
  // WebView 的 localStorage 可能因换构建产物或清缓存丢失，这里把后端值回灌一次，
  // 避免托盘打开完整版后游戏面板误显示「定位游戏」。两个游戏的键各自回灌。
  //
  // 回灌的渠道必须属于当前游戏：分区里的渠道要是被别的游戏写过，
  // 拿它去查状态就会用错的 exe 名判安装，`is_installed` 恒为 false。
  useEffect(() => {
    let cancelled = false;
    void restoreLaunchConfig().then(() => {
      if (cancelled) return;
      const backendPath = readGameInstallPath(game);
      if (backendPath && backendPath !== installPath) {
        setInstallPath(backendPath);
      }
      const backendChannel = localStorage.getItem(
        gameConfigKey(STORAGE_BASE_CHANNEL, game),
      ) as GameChannel | null;
      if (
        backendChannel &&
        ALL_CHANNELS.includes(backendChannel) &&
        CHANNEL_GAME[backendChannel] === game
      ) {
        setChannel(backendChannel);
      }
    });
    return () => {
      cancelled = true;
    };
    // 仅在挂载与切换游戏时回灌
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [game]);

  // Check game status
  const checkStatus = useCallback(async () => {
    if (!installPath) {
      setGameStatus(null);
      setStatusReady(true);
      return;
    }
    console.log(
      "[checkStatus] Starting for channel:",
      channel,
      "path:",
      installPath,
    );
    try {
      const status = await checkGameStatus(channel, installPath);
      console.log("[checkStatus] Got status:", status);
      setGameStatus(status);
    } catch (e) {
      console.log("[checkStatus] FAILED:", e);
      setGameStatus(null);
    } finally {
      setStatusReady(true);
      console.log("[checkStatus] Done, statusReady=true");
    }
  }, [channel, installPath]);

  // 从安装目录自动识别渠道。
  //
  // 这里**不能**用「路径 + 渠道的本地缓存」短路：缓存里的渠道可能属于另一个游戏
  // （例如终末地分区里存着 `arknights_bilibili`），或者目录被换过而缓存没更新。
  // 一旦缓存被当成识别结果，渠道就永远错位，`check_status` 用错误的渠道去判
  // `Arknights.exe` / `Endfield.exe`，`is_installed` 恒为 false，
  // 界面就一直要求下载游戏。每次都实打实问后端一遍。
  useEffect(() => {
    if (!installPath) {
      setDetectedChannel(null);
      return;
    }
    let cancelled = false;
    setDetectedChannel(null);
    setDetecting(true);
    detectChannel(installPath)
      .then(async (detected) => {
        if (cancelled) return;
        setDetectedChannel(detected);
        if (detected) {
          // 落盘到渠道**所属游戏**的分区；面板当前看的游戏若不是它，跟着切过去。
          const owner = await persistDetectedInstall(installPath, detected);
          if (cancelled) return;
          if (owner !== game) {
            setActiveGame(owner);
          }
          setChannel(detected);
        }
      })
      .catch(() => {
        if (!cancelled) setDetectedChannel(null);
      })
      .finally(() => {
        if (!cancelled) setDetecting(false);
      });
    return () => {
      cancelled = true;
    };
  }, [installPath, game]);

  // Silent status refresh — used by progress listener
  const refreshStatus = useCallback(async () => {
    if (!installPath) {
      setGameStatus(null);
      return;
    }
    try {
      const status = await checkGameStatus(channel, installPath);
      setGameStatus(status);
    } catch {
      setGameStatus(null);
    }
  }, [channel, installPath]);

  // 状态查询：等渠道识别落定后再查。
  //
  // 换目录时 `installPath` 先变、`channel` 要等 `detectChannel` 回来才更新，
  // 中间存在「新路径 + 旧渠道」的过渡帧。此时若去查状态，后端会拿错渠道拼 exe 名
  // （`Endfield.exe` / `Arknights.exe`），`is_installed` 判成 false，界面就闪一下
  // 「安装游戏」。所以探测进行中先跳过，探测结束后 effect 会因 `detecting`
  // 变化再跑一次，那时路径与渠道已经是同一个游戏。
  useEffect(() => {
    if (detecting) return;
    checkStatus();
  }, [checkStatus, detecting]);

  // Poll game running status
  // 传入 installPath：同一款游戏可能存在多份安装，进程名相同，
  // 只有从当前所选目录启动的实例才算「游戏中」。
  const checkRunning = useCallback(async () => {
    try {
      const running = await checkGameRunning(channel, installPath);
      setGameRunning(running);
    } catch {
      setGameRunning(false);
    }
  }, [channel, installPath]);

  useEffect(() => {
    checkRunning();
    const timer = setInterval(checkRunning, 3000);
    return () => clearInterval(timer);
  }, [checkRunning]);

  // 与设置页的 DX11 开关保持同步（localStorage 变更会触发 GAME_LAUNCH_SYNC_EVENT）
  useEffect(() => {
    const sync = () => setDx11(readDx11(game));
    window.addEventListener(GAME_LAUNCH_SYNC_EVENT, sync);
    return () => window.removeEventListener(GAME_LAUNCH_SYNC_EVENT, sync);
  }, []);

  // Poll this game's accumulated playtime (each game is tracked separately by the backend)
  const refreshPlaytime = useCallback(async () => {
    try {
      setPlaytime(await getGamePlaytime(game));
    } catch {
      // 后端不可用时保留上一次快照
    }
  }, [game]);

  useEffect(() => {
    // 切换游戏时先清空：上一个游戏的时长不能留在新游戏的面板上。
    setPlaytime(null);
    refreshPlaytime();
    const timer = setInterval(refreshPlaytime, 5000);
    return () => clearInterval(timer);
  }, [refreshPlaytime]);

  // Listen for progress events — update localActiveOp for real-time UI + calculate speed
  useEffect(() => {
    const unlisten = onLauncherProgress((p) => {
      // 预下载进度单独处理：只更新预下载按钮，不写入 localActiveOp（避免占用主按钮/进度浮层）
      if (p.stage === "preloading") {
        if (!cancellingRef.current) setPreloadProgress(p);
        // 预下载同样统计速度，供悬停浮层显示
        const now = Date.now();
        const ref = speedRef.current;
        const dt = (now - ref.lastTime) / 1000;
        if (dt > 0.3 && p.downloaded >= ref.lastBytes) {
          setDownloadSpeed((p.downloaded - ref.lastBytes) / dt);
          ref.lastBytes = p.downloaded;
          ref.lastTime = now;
        }
        return;
      }
      // 收到任何非预下载进度都表示预下载阶段已结束（后端操作串行，二者不会并发）
      setPreloadProgress(null);
      // 取消期间挡掉残留的进行中事件，但 completed / error 是终态：必须放进来把
      // 按钮上的下载态清干净并复位 `cancellingRef`，否则取消一次之后（例如后端在
      // 某个检查点之前就退出、没等到前端主动清状态）所有后续进度事件都会被永久吞掉。
      const terminal = p.stage === "completed" || p.stage === "error";
      if (cancellingRef.current && !terminal) {
        // 取消已发出但后端还在收尾（打补丁/校验中的大文件要跑到下一个检查点）。
        // 完全丢弃事件会让界面看起来「已经停了」，而后台仍在占 CPU —— 用户会
        // 以为取消失效。保留「正在取消」的可见状态：只刷新已取消标记，不再
        // 推进百分比，让用户知道任务仍在响应。
        setCancelPending(true);
        return;
      }

      // Update localActiveOp so UI renders immediately
      // `verifying_local`（本地预下载分卷校验）同样归到 verifying 操作：
      // 它既不联网也不写游戏文件，速度和「剩余时间」口径都应按本地读取来算。
      const opType =
        p.stage === "verifying" || p.stage === "verifying_local"
          ? "verifying"
          : "installing";
      // 只在「真正有变化」时写 state：这个面板有 30+ 个 useState，每次 setState 都会
      // 重渲染整棵树（进度环、文案探针、25 个对话框分支）。后端现在已按 120ms 节流，
      // 但同一帧内的重复值（file_index/current_file 不变、字节没动）仍会白渲染一次。
      setLocalActiveOp((prev) => {
        const next = {
          type: opType as any,
          stage: p.stage,
          downloaded: p.downloaded,
          total: p.total,
          current_file: p.current_file,
          file_index: p.file_index,
          file_count: p.file_count,
          verified_bytes: p.verified_bytes,
        };
        if (
          prev &&
          prev.type === next.type &&
          prev.stage === next.stage &&
          prev.downloaded === next.downloaded &&
          prev.total === next.total &&
          prev.current_file === next.current_file &&
          prev.file_index === next.file_index &&
          prev.file_count === next.file_count &&
          prev.verified_bytes === next.verified_bytes
        ) {
          // 返回同一个引用，React 会跳过这次渲染
          return prev;
        }
        return next;
      });

      if (p.stage === "downloading" || p.stage === "repairing") {
        const now = Date.now();
        const ref = speedRef.current;
        const dt = (now - ref.lastTime) / 1000;
        // 采样窗口取 1 秒（原来 0.3 秒），并对窗口均值再做一次指数平滑：
        // 下载事件的密度远高于人能读数字的频率，瞬时速度每个事件都在抖，
        // 按钮上的速度与剩余时间就会一直乱跳。
        if (dt >= 1 && p.downloaded >= ref.lastBytes) {
          const instant = (p.downloaded - ref.lastBytes) / dt;
          setDownloadSpeed((prev) =>
            prev > 0 ? prev * 0.6 + instant * 0.4 : instant,
          );
          ref.lastBytes = p.downloaded;
          ref.lastTime = now;
        }
      } else if (p.stage === "applying") {
        // 部署阶段现在统一按**字节**推进（后端 `downloaded` 是累计处理字节数）：
        //  - 解包：`file_count === 0`，累计解出字节；
        //  - 应用：`file_count > 0`，累计**按大小加权**的已处理字节。
        // 之所以从「按文件数」改成「按字节」：454 个条目里绝大多数是几百 KB 的小文件，
        // 而 VFS 分块单条可达 1536 MB。按文件数均分时，前 450 个几秒钟推完 99%，
        // 最后几个大文件却要几分钟——用户看到的就是「最后一点点怎么都走不完」。
        if (applyStartedAtRef.current === null) {
          applyStartedAtRef.current = Date.now();
          applySpeedRef.current = { lastBytes: 0, lastTime: Date.now() };
        }
        const unit = p.downloaded;
        const now = Date.now();
        const ref = applySpeedRef.current;
        const dt = (now - ref.lastTime) / 1000;
        // 防回退护栏：并行 worker 的上报可能乱序到达，回退时重置基准
        if (unit < ref.lastBytes) {
          ref.lastBytes = unit;
          ref.lastTime = now;
        } else if (dt >= 1) {
          const instant = (unit - ref.lastBytes) / dt;
          setApplySpeed((prev) =>
            prev > 0 ? prev * 0.6 + instant * 0.4 : instant,
          );
          ref.lastBytes = unit;
          ref.lastTime = now;
        }
      } else if (p.stage === "verifying" || p.stage === "verifying_local") {
        void getProcessReadBytes()
          .then((readBytes) => {
            const now = Date.now();
            const ref = verifySpeedRef.current;
            const dt = (now - ref.lastTime) / 1000;
            if (!ref.initialized) {
              ref.lastReadBytes = readBytes;
              ref.lastTime = now;
              ref.initialized = true;
            } else if (dt >= 1 && readBytes >= ref.lastReadBytes) {
              // 与其他阶段保持一致：1 秒窗口 + 指数平滑。
              // 这里的速度现在会直接显示在按钮轮播上，原来的 0.3 秒瞬时差分
              // 会让数字一直乱跳；校验读盘本身的抖动也比下载大。
              const instant = (readBytes - ref.lastReadBytes) / dt;
              setVerifySpeed((prev) =>
                prev > 0 ? prev * 0.6 + instant * 0.4 : instant,
              );
              ref.lastReadBytes = readBytes;
              ref.lastTime = now;
            }
          })
          .catch(() => setVerifySpeed(0));
      } else {
        setDownloadSpeed(0);
        setVerifySpeed(0);
        setApplySpeed(0);
        applyStartedAtRef.current = null;
        speedRef.current = { lastBytes: 0, lastTime: Date.now() };
        applySpeedRef.current = { lastBytes: 0, lastTime: Date.now() };
        verifySpeedRef.current = {
          lastReadBytes: 0,
          lastTime: Date.now(),
          initialized: false,
        };
      }
      if (p.stage === "completed" || p.stage === "error") {
        cancellingRef.current = false;
        setCancelPending(false);
        setLocalActiveOp(null);
        setDownloadSpeed(0);
        setVerifySpeed(0);
        setApplySpeed(0);
        applyStartedAtRef.current = null;
        setTimeout(() => {
          refreshStatus();
        }, 500);
      }
    });

    const unlistenSwitch = onSwitchProgress((p: any) => {
      // 同主进度：取消期间只挡进行中的事件，终态要放进来复位 `cancellingRef`
      const terminal = p.phase === "completed" || p.phase === "error";
      if (cancellingRef.current && !terminal) return;

      // Update localActiveOp so UI renders immediately during switch
      // 与主进度同理：值没变就返回原引用，跳过这次重渲染（切换会逐文件发事件）
      setLocalActiveOp((prev) => {
        // `type` 必须收窄成字面量 "switching"，否则对象被推断成
        // `{ type: string; ... }`，不是 `ActiveOperation` 的成员——切换进度
        // 事件的回调用的是 `any`，类型不会被上下文推回去。
        const next: ActiveOperation = {
          type: "switching",
          phase: p.phase,
          downloaded: p.downloaded,
          total: p.total,
          current_file: p.current_file,
          file_index: p.file_index,
          file_count: p.file_count,
          from_channel: p.from_channel,
          to_channel: p.to_channel,
        };
        if (
          prev &&
          prev.type === next.type &&
          prev.phase === next.phase &&
          prev.downloaded === next.downloaded &&
          prev.total === next.total &&
          prev.current_file === next.current_file &&
          prev.file_index === next.file_index &&
          prev.file_count === next.file_count &&
          prev.from_channel === next.from_channel &&
          prev.to_channel === next.to_channel
        ) {
          return prev;
        }
        return next;
      });

      if (p.phase === "downloading") {
        const now = Date.now();
        const ref = speedRef.current;
        const dt = (now - ref.lastTime) / 1000;
        // 与主进度同一套：1 秒窗口 + 指数平滑，切换时的速度也一样别乱跳
        if (dt >= 1 && p.downloaded >= ref.lastBytes) {
          const instant = (p.downloaded - ref.lastBytes) / dt;
          setDownloadSpeed((prev) =>
            prev > 0 ? prev * 0.6 + instant * 0.4 : instant,
          );
          ref.lastBytes = p.downloaded;
          ref.lastTime = now;
        }
      }
      if (p.phase === "completed" || p.phase === "error") {
        cancellingRef.current = false;
        setLocalActiveOp(null);
        setDownloadSpeed(0);
        setTimeout(() => {
          refreshStatus();
        }, 500);
      }
    });

    return () => {
      unlisten.then((fn) => fn());
      unlistenSwitch.then((fn) => fn());
    };
  }, [game, installPath, refreshStatus]);

  // 卸载时清掉长按定时器（触屏上长按主按钮会起一个 450ms 的定时器）
  useEffect(
    () => () => {
      if (pressTimerRef.current !== null) {
        window.clearTimeout(pressTimerRef.current);
        pressTimerRef.current = null;
      }
    },
    [],
  );

  // Close menu flyout on outside click
  useEffect(() => {
    if (!flyoutOpen) return;
    const handleClick = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        (flyoutRef.current && flyoutRef.current.contains(target)) ||
        document.querySelector("[data-flyout-menu]")?.contains(target)
      ) {
        return;
      }
      setFlyoutOpen(false);
      setMenuFlyoutPos(null);
    };
    const onScroll = () => {
      setFlyoutOpen(false);
      setMenuFlyoutPos(null);
    };
    document.addEventListener("mousedown", handleClick);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("mousedown", handleClick);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [flyoutOpen]);

  const handleLocate = useCallback(async () => {
    setFlyoutOpen(false);
    const selected = await browseFolder();
    if (selected) {
      setInstallPath(selected);
      // 目录先落到当前游戏的分区；识别出渠道后会改写到渠道所属的分区。
      await persistInstallPath(selected, game);
      setDetecting(true);
      try {
        const detected = await detectChannel(selected);
        if (detected) {
          setDetectedChannel(detected);
          setChannel(detected);
          // 落盘到渠道所属游戏的分区（目录与渠道必须同一个游戏）。
          const owner = await persistDetectedInstall(selected, detected);
          if (owner !== game) {
            setActiveGame(owner);
          }
        }
      } catch {
        // detection failed, leave channel as-is
      } finally {
        setDetecting(false);
      }
    }
  }, [game]);

  const formatVerifyResult = useCallback(
    (msg: string): { type: "info" | "warn"; body: string } => {
      try {
        const data = JSON.parse(msg);
        const { ok, failed, repaired, files } = data as {
          ok: number;
          failed: number;
          repaired: number;
          files: string[];
        };
        if (failed > 0) {
          const lines = [
            t("launcher.verify_repair_summary", {
              total: ok + failed,
              ok,
              failed,
            }),
            t("launcher.verify_repair_detail", { repaired, failed }),
            ...files.map((f) => `  ${f}`),
          ];
          return { type: "warn", body: lines.join("\n") };
        }
        return {
          type: "info",
          body: t("launcher.verify_complete_body", { checked: ok, total: ok }),
        };
      } catch {
        return { type: "info", body: msg };
      }
    },
    [t],
  );

  const startInstall = useCallback(
    async (cleanCache: boolean) => {
      if (!installPath) return;
      if (cleanCache) {
        await cancelDownload(installPath);
      }
      cancellingRef.current = false;
      userCancelledRef.current = false;
      await resetDownloadCancel();
      // 安装整条链路（下载 → 部署 → 装完校验）作为**一个**后台任务上报：
      // 中途的 `completed` 只是部署结束，紧接着还会跑校验。
      startLauncherTask("game-update", {
        title: t("tasks.game_update_title", { game: t(`launcher.game_group_${game}`) }),
        subtitle: installPath,
        cancel: () => void cancelDownload(installPath),
      });
      try {
        const result = await installOrUpdate(
          channel,
          installPath,
          readDownloadThreads(game),
          readDeployThreads(game),
          readDownloadResume(game),
        );
        // 更新前不校验：装完再统一校验一次（与 handleUpdate 使用同一套判定）
        if (result.success) {
          try {
            const verification = await verifyAndRepair(
              channel,
              installPath,
              readVerifyThreads(game),
              true,
              readDownloadResume(game),
            );
            const { type, body } = formatVerifyResult(verification.message);
            addMessage({
              type,
              title: t("launcher.quick_verify_result_title"),
              body,
              tag: "verify-result",
            });
            finishLauncherTask("success");
          } catch (error) {
            addMessage({
              type: "urgent",
              title: t("launcher.verify_failed_title"),
              body: `${t("launcher.verify_failed_body")} ${String(error)}`,
              tag: "verify-error",
            });
            finishLauncherTask("error", String(error));
          }
        } else {
          finishLauncherTask(
            userCancelledRef.current ? "cancelled" : "error",
            userCancelledRef.current ? undefined : result.message,
          );
          if (result.message) {
            addMessage({
              type: "urgent",
              title: t("launcher.update_failed_title"),
              body: formatDirLockError(result.message, t),
              tag: "update-error",
            });
          }
        }
      } catch (error) {
        finishLauncherTask(
          userCancelledRef.current ? "cancelled" : "error",
          userCancelledRef.current ? undefined : String(error),
        );
      }
    },
    [channel, installPath, t, addMessage, formatDirLockError, formatVerifyResult, game],
  );

  const handleInstall = useCallback(async () => {
    if (!installPath) {
      const selected = await browseFolder();
      if (selected) {
        setInstallPath(selected);
        // 目录先落到当前游戏的分区；识别出渠道后会改写到渠道所属的分区。
        await persistInstallPath(selected, game);
        setDetecting(true);
        try {
          const detected = await detectChannel(selected);
          if (detected) {
            setDetectedChannel(detected);
            setChannel(detected);
            // 落盘到渠道所属游戏的分区（目录与渠道必须同一个游戏）。
            const owner = await persistDetectedInstall(selected, detected);
            if (owner !== game) {
              setActiveGame(owner);
            }
            // Channel detected, check for cache and install
            const hasCache = await hasDownloadCache(selected);
            if (hasCache) {
              setConfirmAction("resume-install");
              setConfirmCheckbox(false);
            } else {
              startInstall(false);
            }
          } else {
            // No channel detected, show channel picker
            setPendingInstallPath(selected);
            setChannelSelectOpen(true);
          }
        } catch {
          setPendingInstallPath(selected);
          setChannelSelectOpen(true);
        } finally {
          setDetecting(false);
        }
      }
      return;
    }
    // Has install path but no channel detected
    if (!detectedChannel) {
      setPendingInstallPath(installPath);
      setChannelSelectOpen(true);
      return;
    }
    const hasCache = await hasDownloadCache(installPath);
    if (hasCache) {
      setConfirmAction("resume-install");
      setConfirmCheckbox(false);
    } else {
      startInstall(false);
    }
  }, [game, installPath, detectedChannel, startInstall]);

  const handleChannelSelected = useCallback(
    async (selectedChannel: GameChannel) => {
      setChannelSelectOpen(false);
      const path = pendingInstallPath || installPath;
      if (!path) return;

      // 在渠道选择框里选了另一个游戏的渠道 → 顺便把当前游戏切过去，
      // 否则安装路径会写进上一个游戏的分区。
      const ownerGame = CHANNEL_GAME[selectedChannel];
      if (ownerGame && ownerGame !== game) {
        setActiveGame(ownerGame);
      }
      setChannel(selectedChannel);
      setDetectedChannel(selectedChannel);
      // 目录与渠道一起落盘到渠道所属游戏的分区：切过去之后面板读回来的
      // 就是同一个目录，不会又变回上一个游戏的旧路径。
      await persistDetectedInstall(path, selectedChannel);

      // Scan existing files before installing
      setScanning(true);
      try {
        const [result, ds] = await Promise.all([
          scanInstallDir(selectedChannel, path),
          getDiskSpace(path).catch(() => null),
        ]);
        setScanResult(result);
        setDiskSpace(ds);
        setScanOpen(true);
      } catch {
        // 扫描失败不阻塞安装：后端更新时会自己算出缺哪些文件，
        // 校验统一放到更新完成之后做。
        startInstall(false);
      } finally {
        setScanning(false);
      }
    },
    [game, pendingInstallPath, installPath, startInstall],
  );

  const handleSwitchChannel = useCallback(
    async (targetChannel: GameChannel) => {
      if (!installPath || !detectedChannel || targetChannel === detectedChannel)
        return;
      setSwitchConfirmTarget(targetChannel);
    },
    [installPath, detectedChannel],
  );

  const handleConfirmSwitch = useCallback(async () => {
    if (!installPath || !detectedChannel || !switchConfirmTarget) return;
    const targetChannel = switchConfirmTarget;
    setSwitchConfirmTarget(null);
    // 换服前确认游戏没在运行：同一游戏各渠道的进程名相同（官/B 服都是
    // Arknights.exe），查当前渠道即可代表目标渠道。被占用时 Phase 4 会拿到
    // os error 32，这里提前拦住并给出可读提示。
    try {
      const running = await checkGameRunning(detectedChannel, installPath);
      if (running) {
        addMessage({
          type: "warn",
          title: t("launcher.switch_failed"),
          body: t("launcher.switch_game_running"),
          tag: "switch-error",
        });
        return;
      }
    } catch {
      // 检测失败不拦截，后端 Phase 0 还有同一道预检兜底
    }
    if (btnRef.current) {
      const r = btnRef.current.getBoundingClientRect();
      const fw = 256;
      const fh = 140;
      let x = r.left + r.width / 2;
      let y = r.top - 8;
      if (x - fw / 2 < 8) x = fw / 2 + 8;
      if (x + fw / 2 > window.innerWidth - 8)
        x = window.innerWidth - fw / 2 - 8;
      if (y - fh < 8) y = r.bottom + 8;
      setProgressFlyoutPos({ x, y });
    }
    console.log(
      "[switch] Starting switch:",
      detectedChannel,
      "->",
      targetChannel,
    );
    // 切服同样是一条长任务：下载差异文件 + 备份 + 替换，动辄几分钟。
    startLauncherTask("game-switch", {
      title: t("tasks.game_switch_title", {
        game: t(`launcher.game_group_${game}`),
      }),
      subtitle: `${CHANNEL_LABELS[detectedChannel]?.[lang] ?? detectedChannel} → ${
        CHANNEL_LABELS[targetChannel]?.[lang] ?? targetChannel
      }`,
      cancel: () => void cancelSwitch(),
    });
    try {
      await switchChannel(detectedChannel, targetChannel, installPath);
      finishLauncherTask("success");
      console.log("[switch] switchChannel completed OK");
      setChannel(targetChannel);
      setDetectedChannel(targetChannel);
      // 换服只在同一游戏内发生，但仍旧按渠道归属落盘，别写错分区。
      await persistDetectedInstall(installPath, targetChannel);
      console.log("[switch] States reset, calling checkStatus...");
      checkStatus()
        .then(() => {
          console.log("[switch] checkStatus completed");
        })
        .catch((e) => {
          console.log("[switch] checkStatus failed:", e);
        });
    } catch (err) {
      finishLauncherTask(
        userCancelledRef.current ? "cancelled" : "error",
        userCancelledRef.current ? undefined : String(err),
      );
      console.log("[switch] switchChannel FAILED:", err);
      if (!userCancelledRef.current) {
        addMessage({
          type: "urgent",
          title: t("launcher.switch_failed"),
          body: formatDirLockError(err, t),
          tag: "switch-error",
        });
      }
    }
  }, [
    installPath,
    detectedChannel,
    switchConfirmTarget,
    checkStatus,
    checkGameRunning,
    t,
    channel,
    game,
  ]);

  const handleStart = useCallback(async () => {
    if (!installPath) {
      const selected = await browseFolder();
      if (selected) {
        setInstallPath(selected);
        // 目录先落到当前游戏的分区；识别出渠道后会改写到渠道所属的分区。
        await persistInstallPath(selected, game);
        setDetecting(true);
        try {
          const detected = await detectChannel(selected);
          if (detected) {
            setDetectedChannel(detected);
            setChannel(detected);
            // 落盘到渠道所属游戏的分区（目录与渠道必须同一个游戏）。
            const owner = await persistDetectedInstall(selected, detected);
            if (owner !== game) {
              setActiveGame(owner);
            }
          }
        } catch {
          // detection failed
        } finally {
          setDetecting(false);
        }
      }
      return;
    }

    try {
      const result = await startGame(installPath, channel, readDx11(game));
      if (!result.success) {
        // 后端 message 是 `<token>: <detail>`：token 选文案，detail 是技术细节。
        const { token, detail } = splitLaunchToken(result.message);
        addMessage({
          type: "urgent",
          title: t("launcher.launch_failed_title"),
          body: t(LAUNCH_TOKEN_KEYS[token] ?? "launcher.launch_err_unknown", {
            detail,
          }),
          tag: "launch-error",
        });
      } else if (result.warning) {
        // 例如：没找到签名有效的官方启动器，已回退到直接启动；或 Steam 未提权导致
        // overlay 无法注入到需要管理员的游戏进程。
        const { token, detail } = splitLaunchToken(result.warning);
        addMessage({
          type: "warn",
          title: t(
            LAUNCH_WARNING_TITLE_KEYS[token] ??
              "launcher.launch_fallback_title",
          ),
          body: t(LAUNCH_TOKEN_KEYS[token] ?? "launcher.launch_fallback_body", {
            detail,
          }),
          tag: "launch-warning",
        });
      }
    } catch (err) {
      addMessage({
        type: "urgent",
        title: t("launcher.launch_failed_title"),
        body: t("launcher.launch_err_unknown", { detail: String(err) }),
        tag: "launch-error",
      });
    }
  }, [installPath, channel, t]);

  // 解析校验结果 JSON，构建本地化消息
  /**
   * 更新完成后的完整性校验（唯一一处校验入口）。
   *
   * 用户明确要求「更新前不校验、直接更新，更新完成后再校验」：下载阶段后端已按
   * 清单/差量索引算出缺失项，这里只剩「装完之后对不对」，所以放在最后跑一次。
   * 校验失败不会回滚已安装的文件，只如实报告，交由用户决定是否修复。
   */
  const verifyAfterUpdate = useCallback(
    async (targetChannel: GameChannel, targetPath: string) => {
      try {
        const verification = await verifyAndRepair(
          targetChannel,
          targetPath,
          readVerifyThreads(game),
          true,
          readDownloadResume(game),
        );
        const { type, body } = formatVerifyResult(verification.message);
        addMessage({
          type,
          title: t("launcher.quick_verify_result_title"),
          body,
          tag: "verify-result",
        });
      } catch (error) {
        addMessage({
          type: "urgent",
          title: t("launcher.verify_failed_title"),
          body: `${t("launcher.verify_failed_body")} ${String(error)}`,
          tag: "verify-error",
        });
      }
    },
    [game, formatVerifyResult, t, addMessage],
  );


  const handleUpdate = useCallback(async () => {
    if (!installPath) return;
    cancellingRef.current = false;
    userCancelledRef.current = false;
    await resetDownloadCancel();
    // 更新 → 装完校验 同样算**一个**任务（校验也是这条链路的一部分）。
    startLauncherTask("game-update", {
      title: t("tasks.game_update_title", { game: t(`launcher.game_group_${game}`) }),
      subtitle: installPath,
      cancel: () => void cancelDownload(installPath),
    });
    let result: LauncherResult;
    try {
      result = gameStatus?.preload_installable
        ? await installPreload(
            channel,
            installPath,
            readDownloadThreads(game),
            readDownloadResume(game),
          )
        : await installOrUpdate(
            channel,
            installPath,
            readDownloadThreads(game),
            readDeployThreads(game),
            readDownloadResume(game),
          );
    } catch (error) {
      // 用户自己点的「取消下载」也会走到这里（后端返回 Install cancelled），不该报成失败
      finishLauncherTask(
        userCancelledRef.current ? "cancelled" : "error",
        userCancelledRef.current ? undefined : String(error),
      );
      if (!userCancelledRef.current) {
        addMessage({
          type: "urgent",
          title: t("launcher.update_failed_title"),
          body: formatDirLockError(error, t),
          tag: "update-error",
        });
      }
      refreshStatus();
      return;
    }
    if (!result.success) {
      finishLauncherTask(
        userCancelledRef.current ? "cancelled" : "error",
        userCancelledRef.current ? undefined : result.message,
      );
      if (!userCancelledRef.current) {
        addMessage({
          type: "urgent",
          title: t("launcher.update_failed_title"),
          body: formatDirLockError(result.message, t),
          tag: "update-error",
        });
      }
      refreshStatus();
      return;
    }

    try {
      // 装完校验也在这个任务里完成：先把阶段切成「校验中」，
      // 避免任务在两次进度流之间停在「部署完成」看起来像卡住。
      setLauncherTaskStage(t("launcher.verifying"));
      await verifyAfterUpdate(channel, installPath);
      finishLauncherTask("success");
    } catch (error) {
      finishLauncherTask("error", String(error));
    } finally {
      refreshStatus();
    }
  }, [
    channel,
    gameStatus?.preload_installable,
    game,
    installPath,
    refreshStatus,
    t,
    verifyAfterUpdate,
  ]);

  const runVerifyTask = useCallback(
    async (quick: boolean) => {
      if (!installPath) return;
      setFlyoutOpen(false);
      cancellingRef.current = false;
      userCancelledRef.current = false;
      await resetDownloadCancel();
      startLauncherTask("game-verify", {
        title: t("tasks.game_verify_title", {
          game: t(`launcher.game_group_${game}`),
        }),
        subtitle: installPath,
        cancel: () => void cancelDownload(),
      });
      const threads = readVerifyThreads(game);
      try {
        const result = await verifyAndRepair(
          channel,
          installPath,
          threads,
          quick,
          readDownloadResume(game),
        );
        finishLauncherTask(userCancelledRef.current ? "cancelled" : "success");
        // 用户主动取消的校验不该弹「校验完成」
        if (!userCancelledRef.current) {
          const { type, body } = formatVerifyResult(result.message);
          addMessage({
            type,
            title: t("launcher.verify_complete_title"),
            body,
            tag: "verify-result",
          });
        }
      } catch (error) {
        finishLauncherTask(
          userCancelledRef.current ? "cancelled" : "error",
          userCancelledRef.current ? undefined : String(error),
        );
        // 目录占用等前置失败不会发过任何进度事件（错误不经 progress 通道），
        // 必须在这里显式提示，否则校验像被无声吞掉
        if (!userCancelledRef.current) {
          addMessage({
            type: "urgent",
            title: t("launcher.verify_failed_title"),
            body: formatDirLockError(error, t),
            tag: "verify-error",
          });
        }
      } finally {
        checkStatus();
      }
    },
    [channel, game, installPath, checkStatus, formatVerifyResult, t],
  );

  const handleVerify = useCallback(() => runVerifyTask(false), [runVerifyTask]);
  const handleQuickVerify = useCallback(
    () => runVerifyTask(true),
    [runVerifyTask],
  );

  /** 取消当前安装/校验：**只清按钮上的本地态**，不要再发一次取消请求。
   *
   * 后台任务面板里的「取消」已经调用过 `cancelDownload(installPath)` /
   * `cancelSwitch()` 了；如果这里再发一遍，第二次 `launcher_cancel_download`
   * 会顺手把暂存目录清掉 —— 而用户的选择可能是「保留文件以便续传」。
   *
   * 后端真正 emit 终态（`completed` / `error`）后，进度监听会自己复位，
   * 这里只是把「正在取消…」的视觉反馈先点亮。 */
  const markTaskCancelledFromPanel = useCallback(() => {
    cancellingRef.current = true;
    userCancelledRef.current = true;
    setCancelPending(true);
    setDownloadSpeed(0);
    speedRef.current = { lastBytes: 0, lastTime: Date.now() };
  }, []);

  // 任务面板里点取消时，让按钮也跟着进入「正在取消…」。
  // 用 window 事件而不是把回调塞进 store：`taskStore` 不该依赖启动器的 UI 状态。
  useEffect(() => {
    const handler = () => markTaskCancelledFromPanel();
    window.addEventListener("launcherTaskCancelled", handler);
    return () => window.removeEventListener("launcherTaskCancelled", handler);
  }, [markTaskCancelledFromPanel]);

  const handleCancel = useCallback(async () => {
    markTaskCancelledFromPanel();
    await cancelDownload(installPath);
    refreshStatus();
  }, [game, installPath, markTaskCancelledFromPanel, refreshStatus]);

  // 预下载体积（提前声明：handlePreload 的依赖数组需要在渲染期就能取到）
  const preloadTotalBytes = gameStatus?.preload_total_bytes ?? 0;

  const handlePreload = useCallback(async () => {
    if (!installPath) return;
    cancellingRef.current = false;
    userCancelledRef.current = false;
    await resetDownloadCancel();
    startLauncherTask("game-preload", {
      title: t("tasks.game_preload_title", {
        game: t(`launcher.game_group_${game}`),
      }),
      subtitle: installPath,
      // 与按钮上的取消一致：沿用「取消下载行为」设置，keep 时保留已下载分卷。
      cancel: () => {
        cancellingRef.current = true;
        userCancelledRef.current = true;
        const behavior = readCancelBehavior(game);
        return cancelDownload(behavior === "keep" ? undefined : installPath);
      },
    });
    setPreloadProgress({
      downloaded: 0,
      total: preloadTotalBytes,
      stage: "preloading",
      current_file: null,
      file_index: 0,
      file_count: 0,
      verified_bytes: 0,
    });
    try {
      await preloadDownload(
        channel,
        installPath,
        readDownloadThreads(game),
        readDownloadResume(game),
      );
      finishLauncherTask(userCancelledRef.current ? "cancelled" : "success");
    } catch (error) {
      finishLauncherTask(
        userCancelledRef.current ? "cancelled" : "error",
        userCancelledRef.current ? undefined : String(error),
      );
      // 用户主动取消不提示；目录占用等前置失败没有进度事件，需要显式弹出
      if (!userCancelledRef.current) {
        addMessage({
          type: "urgent",
          title: t("launcher.update_failed_title"),
          body: formatDirLockError(error, t),
          tag: "update-error",
        });
      }
    } finally {
      cancellingRef.current = false;
      setPreloadProgress(null);
      refreshStatus();
    }
  }, [channel, game, installPath, preloadTotalBytes, refreshStatus, t]);

  // 取消预下载（点预下载按钮触发）：只停预下载，不影响主按钮状态
  const handlePreloadCancel = useCallback(async () => {
    cancellingRef.current = true;
    userCancelledRef.current = true;
    setDownloadSpeed(0);
    // 沿用「取消下载行为」设置：keep 保留已下载分卷（下次可续传），其余情况连暂存一起删
    const behavior = readCancelBehavior(game);
    await cancelDownload(behavior === "keep" ? undefined : installPath);
    refreshStatus();
  }, [game, installPath, refreshStatus]);

  // 点预下载按钮：先弹确认框提示将占用的磁盘空间（与安装确认一致）
  const handlePreloadClick = useCallback(async () => {
    if (!installPath) return;
    setPreloadConfirmOpen(true);
    setPreloadDiskSpace(null);
    try {
      setPreloadDiskSpace(await getDiskSpace(installPath));
    } catch {
      setPreloadDiskSpace(null);
    }
  }, [installPath]);

  // 预下载进度浮层：与主按钮浮层同一套外观/定位逻辑
  const updatePreloadFlyoutPos = useCallback(() => {
    if (!preloadBtnRef.current) return;
    const r = preloadBtnRef.current.getBoundingClientRect();
    const fw = 256;
    const fh = 140;
    let x = r.left + r.width / 2;
    let y = r.top - 8;
    if (x - fw / 2 < 8) x = fw / 2 + 8;
    if (x + fw / 2 > window.innerWidth - 8) x = window.innerWidth - fw / 2 - 8;
    if (y - fh < 8) y = r.bottom + 8;
    setPreloadFlyoutPos({ x, y });
  }, []);

  const handleKill = useCallback(async () => {
    try {
      await killGame(channel);
    } catch (err) {
      // 游戏以管理员权限运行，结束它同样需要 UAC：用户拒绝授权、或进程被反作弊驱动保护时
      // 在这里说明原因，而不是让「停止」看起来毫无反应。
      const { token, detail } = splitLaunchToken(String(err));
      addMessage({
        type: "urgent",
        title: t("launcher.stop_failed_title"),
        body: t(KILL_TOKEN_KEYS[token] ?? "launcher.stop_err_unknown", {
          detail,
        }),
        tag: "stop-error",
      });
    }
    checkRunning();
    refreshPlaytime();
  }, [channel, checkRunning, refreshPlaytime, t]);

  const handleToggleDx11 = useCallback((checked: boolean) => {
    setDx11(checked);
    setDx11Setting(checked);
  }, []);

  const isInstalled = gameStatus?.is_installed ?? false;
  const hasUpdate = gameStatus?.has_update ?? false;
  const hasPreload = gameStatus?.has_preload ?? false;
  const preloadCompleted = gameStatus?.preload_completed ?? false;
  const preloadInstallable = gameStatus?.preload_installable ?? false;
  const preloading = preloadProgress !== null;
  const preloadPercent =
    preloadProgress && preloadProgress.total > 0
      ? Math.min(
          100,
          Math.floor(
            (preloadProgress.downloaded / preloadProgress.total) * 100,
          ),
        )
      : 0;
  const downloadPercent =
    progress && progress.total > 0
      ? Math.min(100, (progress.downloaded / progress.total) * 100)
      : 0;
  /** 安装/校验/修复通用的按钮边缘进度环。分子按阶段取：
   *  - verifying / repairing：进度在 `verified_bytes`（`downloaded` 恒为 0）；
   *  - downloading / applying（解压+应用）：`downloaded/total`；
   *  - checking / comparing：`total` 为 0 → 无可见弧线（快速阶段，只有淡轨道）。 */
  /** 安装/校验/修复通用的按钮边缘进度环。分子按阶段取：
   *  - verifying / repairing：进度在 `verified_bytes`（`downloaded` 恒为 0）；
   *  - verifying_local：后端把「已核对/已搬移的字节」报在 `downloaded`；
   *  - downloading / applying（解压+应用）：`downloaded/total`；
   *  - checking / comparing：`total` 为 0 → 无可见弧线（快速阶段，只有淡轨道）。 */
  const stagePercent =
    progress && progress.total > 0
      ? Math.min(
          100,
          ((progress.stage === "verifying" || progress.stage === "repairing"
            ? progress.verified_bytes
            : progress.downloaded) /
            progress.total) *
            100,
        )
      : 0;
  const isDownloading = progress?.stage === "downloading";
  const isVerifying = progress?.stage === "verifying";
  /** 本地已有预下载分卷、正在逐卷核对并搬进暂存：**不联网**，所以不能显示「下载中」。 */
  const isVerifyingLocal = progress?.stage === "verifying_local";
  const isChecking = progress?.stage === "checking";
  const isComparing = progress?.stage === "comparing";
  const isRepairing = progress?.stage === "repairing";
  const isApplying = progress?.stage === "applying";
  const isActionRunning =
    preparing ||
    isDownloading ||
    isApplying ||
    isVerifying ||
    isVerifyingLocal ||
    isChecking ||
    isComparing ||
    isRepairing ||
    switching;
  /** 是否有后端操作正在占用下载/校验通道（预下载期间禁止再发起安装/校验/切服） */
  const busyWithDownload = isActionRunning || preloading;

  /** 部署阶段进度：**统一按字节**（后端已按文件大小加权上报 downloaded/total）。 */
  const applyDone = progress?.downloaded ?? 0;
  const applyTotal = progress?.total ?? 0;
  const applyPercent =
    applyTotal > 0 ? Math.min(100, (applyDone / applyTotal) * 100) : 0;
  /** 部署预计剩余（秒）：按当前阶段的平均速率外推，比瞬时速度稳。 */
  const applyEta = (() => {
    if (!isApplying || applyTotal <= 0 || applyDone <= 0) return null;
    const elapsed = applyStartedAtRef.current
      ? (Date.now() - applyStartedAtRef.current) / 1000
      : 0;
    if (elapsed <= 0) return null;
    const rate = applyDone / elapsed;
    if (rate <= 0) return null;
    return Math.max(0, Math.round((applyTotal - applyDone) / rate));
  })();

  /** 按钮上那几个数字每秒才换一次：进度事件的密度远高于人眼能读的频率，
   *  直接跟着事件走，速度与剩余时间会一直跳。这里在渲染期做一次 1 秒节流
   *  （只写 ref，不触发额外渲染）。 */
  const buttonStatsRef = useRef({
    at: 0,
    percent: 0,
    speed: 0,
    eta: null as number | null,
  });
  if (
    (isDownloading || isApplying || isVerifying) &&
    Date.now() - buttonStatsRef.current.at >= 1000
  ) {
    // 各阶段的分母与速度来源不同，分开取：
    //  - 下载：字节 / downloadSpeed
    //  - 部署：解包按字节、应用按条目 / applySpeed
    //  - 校验：字节（verified_bytes）/ verifySpeed
    buttonStatsRef.current = isVerifying
      ? {
          at: Date.now(),
          percent:
            progress && progress.total > 0
              ? Math.floor(
                  Math.min(
                    100,
                    (progress.verified_bytes / progress.total) * 100,
                  ),
                )
              : 0,
          speed: verifySpeed,
          eta:
            progress &&
            verifySpeed > 0 &&
            progress.total > progress.verified_bytes
              ? Math.round(
                  (progress.total - progress.verified_bytes) / verifySpeed,
                )
              : null,
        }
      : isDownloading
        ? {
            at: Date.now(),
            percent: Math.floor(downloadPercent),
            speed: downloadSpeed,
            eta:
              progress && downloadSpeed > 0 && progress.total > progress.downloaded
                ? Math.round((progress.total - progress.downloaded) / downloadSpeed)
                : null,
          }
        : {
            at: Date.now(),
            percent: Math.floor(applyPercent),
            speed: applySpeed,
            eta: applyEta,
          };
  }
  const buttonStats = buttonStatsRef.current;

  /** 下载 / 部署中按钮轮播的三段文案：进度 / 速度 / 剩余时间（取每秒快照）。
   *
   * 第一段的动词必须跟着阶段走：解包/应用阶段（`applying`）根本没有网络流量，
   * 进度条与浮层标题都已经是「部署中…」，按钮却还写「下载中 N%」——同一个任务
   * 在两处说法不一致，用户会以为自己在白等下载。 */
  /** 第一段动词：只有 downloading / applying 会用到；其它阶段走 `carouselHeadline`。 */
  const progressVerb =
    progress?.stage === "applying"
      ? t("launcher.applying_percent", { percent: buttonStats.percent })
      : t("launcher.downloading_percent", { percent: buttonStats.percent });
  /** 第二段速度：所有阶段统一按**字节/秒**（部署阶段也已改成按大小加权推进）。 */
  const speedVerb =
    buttonStats.speed > 0
      ? `${formatBytes(Math.round(buttonStats.speed))}/s`
      : "—";
  /** 第一段文案（进度）：动词跟着阶段走，避免「校验中」却显示「下载中 N%」。
   *  - downloading / applying / repairing → 各自的百分比文案
   *  - 其余（verifying / verifying_local）→ 「校验中 N%」，分子取 `verified_bytes`
   */
  const verifyingPct =
    progress && progress.total > 0
      ? Math.floor(Math.min(100, (progress.verified_bytes / progress.total) * 100))
      : null;
  const carouselHeadline =
    progress?.stage === "applying" ||
    progress?.stage === "downloading" ||
    progress?.stage === "repairing"
      ? progressVerb
      : t("launcher.verifying_percent", {
          percent: verifyingPct ?? buttonStats.percent,
        });
  const downloadCarouselItems: string[] = [
    carouselHeadline,
    speedVerb,
    buttonStats.eta !== null
      ? t("launcher.remaining_time", { time: formatEta(buttonStats.eta) })
      : "—",
  ];

  /** 宽度探针：把轮播期间可能出现的每条文案都按「最长形态」量一遍，
   * 按钮的宽度就锁在这些文案里最宽的一条上，三段来回切换时不再左右跳。
   * 下载中 / 部署中 / 校验中三个动词、两种速度单位、三种悬停文案都放进来，
   * 阶段切换与悬停时宽度同样不变。 */
  const downloadCarouselProbes = [
    t("launcher.downloading_percent", { percent: 100 }),
    t("launcher.applying_percent", { percent: 100 }),
    t("launcher.verifying_percent", { percent: 100 }),
    `${formatBytes(999.99 * 1024 * 1024)}/s`,
    t("launcher.remaining_time", { time: "99:59:59" }),
    t("launcher.cancel_download"),
    t("launcher.cancel_deploy"),
    t("launcher.cancel_verify"),
  ];

  /** 非轮播阶段的宽度探针：`getButtonLabel` 在这几个阶段之间会来回切换，
   * 文案长度差别很大（「校验中…」vs「取消校验」vs「更新游戏」）。把它们全叠进
   * 同一个网格格子，按钮宽度就锁在最宽的一条上，切文案时不再左右跳。 */
  const staticLabelProbes = [
    t("launcher.checking"),
    t("launcher.preparing"),
    t("launcher.verifying"),
    t("launcher.repairing"),
    t("launcher.installing"),
    t("launcher.applying"),
    t("launcher.cancel_verify"),
    t("launcher.cancel_download"),
    t("launcher.cancel_deploy"),
    t("launcher.cancel_switch"),
    t("launcher.switching"),
    t("launcher.cancelling"),
    t("launcher.running"),
    t("launcher.stop"),
    t("launcher.locate_game"),
    t("launcher.install_game"),
    t("launcher.update_game"),
    t("launcher.start_game"),
  ];

  // 下载/部署/校验中每 2.8 秒推进一段；悬停时停住（那时按钮显示「取消…」），
  // 结束后回到第一段，下次进入从百分比起步。
  // 校验也走轮播：它同样是能持续很久的长任务，用户需要看到速度与剩余时间。
  useEffect(() => {
    if (!isDownloading && !isApplying && !isVerifying) {
      setCarouselIndex(0);
      return;
    }
    if (btnHovered) return;
    const id = window.setInterval(
      () => setCarouselIndex((i) => (i + 1) % 3),
      2800,
    );
    return () => window.clearInterval(id);
  }, [isDownloading, isApplying, isVerifying, btnHovered]);

  // Recalculate progress flyout position when button content changes (label width shift)
  useLayoutEffect(() => {
    if (!btnHovered || !btnRef.current) return;
    const r = btnRef.current.getBoundingClientRect();
    const fw = 256;
    const fh = 140;
    let x = r.left + r.width / 2;
    let y = r.top - 8;
    if (x - fw / 2 < 8) x = fw / 2 + 8;
    if (x + fw / 2 > window.innerWidth - 8) x = window.innerWidth - fw / 2 - 8;
    if (y - fh < 8) y = r.bottom + 8;
    setProgressFlyoutPos({ x, y });
  }, [btnHovered]);

  // 预下载按钮悬停时同样重算浮层位置（「预下载中 N%」↔「取消预下载」宽度不同）
  useLayoutEffect(() => {
    if (!preloadHovered || !preloadBtnRef.current) return;
    updatePreloadFlyoutPos();
  }, [preloadHovered, preloadProgress, updatePreloadFlyoutPos]);

  // Adjust menu flyout position after render to place it above the hamburger
  useLayoutEffect(() => {
    if (
      !flyoutOpen ||
      !menuFlyoutPos ||
      !hamburgerRef.current ||
      !menuFlyoutRef.current
    )
      return;
    const hr = hamburgerRef.current.getBoundingClientRect();
    const fh = menuFlyoutRef.current.offsetHeight;
    const fw = 208;
    let x = hr.right - fw;
    let y = hr.top - fh - 8;
    if (x < 8) x = 8;
    if (x + fw > window.innerWidth - 8) x = window.innerWidth - fw - 8;
    if (y < 8) y = hr.bottom + 8;
    if (x !== menuFlyoutPos.x || y !== menuFlyoutPos.y) {
      setMenuFlyoutPos({ x, y });
    }
  }, [flyoutOpen, menuFlyoutPos]);

  const getButtonLabel = (): string => {
    // 取消已发出、后端还在收尾：明确告诉用户「在处理」，而不是把界面清空
    if (cancelPending) return t("launcher.cancelling");
    if (switching)
      return btnHovered ? t("launcher.cancel_switch") : t("launcher.switching");
    if (gameRunning)
      return btnHovered ? t("launcher.stop") : t("launcher.running");
    // 状态还没查到时**不能**报「安装游戏」：`is_installed` 的默认值是 false，
    // 切换游戏后重新查状态的那一百多毫秒里，按钮会先闪一下「安装游戏」、
    // 再跳回「启动游戏」。这里如实说「检查状态中」。
    if (!statusReady) return t("launcher.checking");
    if (!installPath) return t("launcher.locate_game");
    if (preparing)
      return btnHovered ? t("launcher.cancel_verify") : t("launcher.preparing");
    if (isChecking) return t("launcher.checking");
    if (isComparing) return t("launcher.checking");
    // 本地已有预下载分卷时先报「校验中」（与「下载中」同宽，按钮不会突然变宽），
    // 而不是「正在校验本地文件」——后者比轮播那几条文案长得多，一出现就把按钮撑开。
    // 完整说明留在悬停浮层里（那里有充足宽度写「正在校验本地文件」+ 提示行）。
    if (isVerifyingLocal)
      return btnHovered
        ? t("launcher.cancel_verify")
        : t("launcher.verifying");
    if (isVerifying)
      return btnHovered ? t("launcher.cancel_verify") : t("launcher.verifying");
    if (isRepairing)
      return btnHovered ? t("launcher.cancel_verify") : t("launcher.repairing");
    if (isDownloading)
      return btnHovered
        ? t("launcher.cancel_download")
        : t("launcher.installing");
    if (isApplying)
      return btnHovered
        ? t("launcher.cancel_deploy")
        : t("launcher.applying");
    if (!isInstalled) return t("launcher.install_game");
    if (hasUpdate) return t("launcher.update_game");
    return t("launcher.start_game");
  };

  // Trigger fade animation when button label changes
  const currentBtnLabel = getButtonLabel();
  if (prevBtnLabelRef.current !== currentBtnLabel) {
    prevBtnLabelRef.current = currentBtnLabel;
    setBtnLabelKey((k) => k + 1);
  }

  const getButtonIcon = () => {
    if (switching) {
      if (btnHovered) {
        return (
          <svg
            className="w-4 h-4 transition-transform duration-200 relative z-10"
            fill="none"
            stroke="currentColor"
            viewBox="0 0 24 24"
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={2}
              d="M6 18L18 6M6 6l12 12"
            />
          </svg>
        );
      }
      return (
        <svg
          className="w-4 h-4 animate-spin transition-transform duration-200 relative z-10"
          fill="none"
          viewBox="0 0 24 24"
        >
          <circle
            className="opacity-25"
            cx="12"
            cy="12"
            r="10"
            stroke="currentColor"
            strokeWidth="4"
          />
          <path
            className="opacity-75"
            fill="currentColor"
            d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"
          />
        </svg>
      );
    }
    if (gameRunning) {
      if (btnHovered) {
        return (
          <svg
            className="w-4 h-4 transition-transform duration-200 relative z-10"
            fill="none"
            stroke="currentColor"
            viewBox="0 0 24 24"
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={2}
              d="M6 18L18 6M6 6l12 12"
            />
          </svg>
        );
      }
      return (
        <svg
          className="w-4 h-4 transition-transform duration-200 relative z-10"
          fill="none"
          stroke="currentColor"
          viewBox="0 0 24 24"
        >
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth={2}
            d="M21 12a9 9 0 11-18 0 9 9 0 0118 0zM10 9v6m4-6v6"
          />
        </svg>
      );
    }
    if (isActionRunning) {
      if (btnHovered) {
        return (
          <svg
            className="w-4 h-4 transition-transform duration-200 relative z-10"
            fill="none"
            stroke="currentColor"
            viewBox="0 0 24 24"
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={2}
              d="M6 18L18 6M6 6l12 12"
            />
          </svg>
        );
      }
      // 下载/安装阶段换成「向下落」的下载图标；准备/校验/比较/修复仍是转圈
      if (isDownloading || isApplying) {
        return <DownloadArrowIcon className="w-4 h-4 relative z-10" />;
      }
      return (
        <svg
          className="w-4 h-4 animate-spin transition-transform duration-200 relative z-10"
          fill="none"
          viewBox="0 0 24 24"
        >
          <circle
            className="opacity-25"
            cx="12"
            cy="12"
            r="10"
            stroke="currentColor"
            strokeWidth="4"
          />
          <path
            className="opacity-75"
            fill="currentColor"
            d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"
          />
        </svg>
      );
    }
    if (!isInstalled) {
      return (
        <svg
          className="w-4 h-4 relative z-10"
          fill="none"
          stroke="currentColor"
          viewBox="0 0 24 24"
        >
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth={2}
            d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4"
          />
        </svg>
      );
    }
    if (hasUpdate) {
      return (
        <svg
          className="w-4 h-4 relative z-10"
          fill="none"
          stroke="currentColor"
          viewBox="0 0 24 24"
        >
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth={2}
            d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"
          />
        </svg>
      );
    }
    return (
      <svg
        className="w-4 h-4 relative z-10"
        fill="none"
        stroke="currentColor"
        viewBox="0 0 24 24"
      >
        <path
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth={2}
          d="M14.752 11.168l-3.197-2.132A1 1 0 0010 9.87v4.263a1 1 0 001.555.832l3.197-2.132a1 1 0 000-1.664z"
        />
        <path
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth={2}
          d="M21 12a9 9 0 11-18 0 9 9 0 0118 0z"
        />
      </svg>
    );
  };

  const handleButtonClick = () => {
    if (switching) {
      cancellingRef.current = true;
      setLocalActiveOp(null);
      cancelSwitch();
      return;
    }
    if (gameRunning) {
      if (localStorage.getItem(STORAGE_KEY_SKIP_STOP_CONFIRM) === "1") {
        handleKill();
      } else {
        setConfirmAction("stop-game");
        setConfirmCheckbox(false);
      }
    } else if (
      preparing ||
      isVerifying ||
      isVerifyingLocal ||
      isChecking ||
      isComparing ||
      isRepairing
    ) {
      handleCancel();
    } else if (isDownloading || isApplying) {
      const behavior = readCancelBehavior(game);
      if (behavior === "keep") {
        markTaskCancelledFromPanel();
        cancelDownload(); // no path → keep files
        refreshStatus();
      } else if (behavior === "delete") {
        handleCancel();
      } else {
        setConfirmAction("cancel-download");
        setConfirmCheckbox(false);
      }
    } else if (!isInstalled) {
      handleInstall();
    } else if (hasUpdate) {
      handleUpdate();
    } else {
      handleStart();
    }
  };

  const handleConfirmAction = useCallback(
    (deleteFiles: boolean) => {
      if (confirmAction === "cancel-download") {
        markTaskCancelledFromPanel();
        if (deleteFiles) {
          cancelDownload(installPath);
        } else {
          cancelDownload(); // no path → just set flag, no cleanup
        }
        checkStatus();
      } else if (confirmAction === "stop-game") {
        if (confirmCheckbox)
          localStorage.setItem(STORAGE_KEY_SKIP_STOP_CONFIRM, "1");
        handleKill();
      } else if (confirmAction === "resume-install") {
        startInstall(deleteFiles); // deleteFiles=true → clean cache → fresh; deleteFiles=false → resume
      } else if (confirmAction === "delete-temp") {
        if (installPath) {
          cancelDownload(installPath);
          checkStatus();
        }
      } else if (confirmAction === "verify-confirm") {
        handleVerify();
      }
      setConfirmAction(null);
      setConfirmCheckbox(false);
    },
    [
      confirmAction,
      confirmCheckbox,
      installPath,
      handleKill,
      checkStatus,
      startInstall,
      handleVerify,
      markTaskCancelledFromPanel,
    ],
  );

  return (
    <>
      {/* 渠道 + 截图纯图标入口：放在功能按钮行正上方，靠右对齐 */}
      {(isInstalled && detectedChannel) || game === "endfield" ? (
        <div className="mb-2 flex items-center justify-end gap-2">
          {isInstalled &&
            detectedChannel &&
            CHANNEL_GAME[detectedChannel] === "endfield" && (() => {
              const targets = switchableChannels(detectedChannel);
              // 胶囊高 32px（左半圆圆心 x=16）；候选图标直径 24px（r=12），左内边距 16-12=4px 使两者圆心重合
              const expandedWidth =
                4 + targets.length * 24 + targets.length * 6 + 32;
              return (
                <div
                  onMouseEnter={() => setChannelHover(true)}
                  onMouseLeave={() => setChannelHover(false)}
                  onFocus={() => setChannelHover(true)}
                  onBlur={(e) => {
                    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                      setChannelHover(false);
                    }
                  }}
                  className="lg-media-chip relative flex h-8 items-center justify-end overflow-hidden rounded-full transition-[width] duration-200"
                  style={{ width: channelHover ? expandedWidth : 32 }}
                >
                  <div
                    className="flex h-full shrink-0 items-center justify-end"
                    style={{ width: expandedWidth, gap: 6, paddingLeft: 4 }}
                  >
                    {targets.map((ch) => (
                      <button
                        key={ch}
                        type="button"
                        onClick={() => handleSwitchChannel(ch)}
                        disabled={switching || busyWithDownload}
                        aria-label={CHANNEL_LABELS[ch]?.[lang] || ch}
                        title={CHANNEL_LABELS[ch]?.[lang] || ch}
                        tabIndex={channelHover ? 0 : -1}
                        style={{
                          opacity: channelHover ? 1 : 0,
                          pointerEvents: channelHover ? "auto" : "none",
                        }}
                        className="block h-6 w-6 shrink-0 rounded-full overflow-hidden transition-[opacity,transform] duration-150 hover:scale-110 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                      >
                        {CHANNEL_ICON_SRC[ch] ? (
                          <img
                            src={CHANNEL_ICON_SRC[ch]}
                            alt=""
                            className="h-full w-full object-cover"
                          />
                        ) : (
                          <span className="flex h-full w-full items-center justify-center bg-primary/20 text-xs font-bold text-primary-text">
                            {CHANNEL_SHORT[ch]}
                          </span>
                        )}
                      </button>
                    ))}
                    <div
                      title={
                        switching
                          ? t("launcher.switching")
                          : CHANNEL_LABELS[detectedChannel]?.[lang] || detectedChannel
                      }
                      aria-label={
                        switching
                          ? t("launcher.switching")
                          : CHANNEL_LABELS[detectedChannel]?.[lang] || detectedChannel
                      }
                      className="relative h-8 w-8 shrink-0"
                    >
                      {CHANNEL_ICON_SRC[detectedChannel] ? (
                        <img
                          src={CHANNEL_ICON_SRC[detectedChannel]}
                          alt=""
                          className="h-full w-full rounded-full object-cover"
                        />
                      ) : (
                        <MorphIcon icon={Server} size={14} aria-hidden />
                      )}
                      {switching && (
                        <span className="absolute bottom-0 right-0 h-2 w-2 rounded-full bg-yellow-400 ring-1 ring-black/40 animate-pulse" />
                      )}
                    </div>
                  </div>
                </div>
              );
            })()}

          {isInstalled &&
            detectedChannel &&
            CHANNEL_GAME[detectedChannel] === "arknights" && (
              <div
                title={CHANNEL_LABELS[detectedChannel]?.[lang] || detectedChannel}
                aria-label={CHANNEL_LABELS[detectedChannel]?.[lang] || detectedChannel}
                className={ICON_PILL_SM}
              >
                <MorphIcon icon={Server} size={14} aria-hidden />
              </div>
            )}

          {detecting && !detectedChannel && (
            <div
              title={t("launcher.detecting_channel")}
              className={ICON_PILL_SM}
            >
              <div className="h-2 w-2 rounded-full bg-yellow-400/80 animate-pulse" />
            </div>
          )}

          {game === "endfield" && (
            <button
              type="button"
              onClick={openScreenshotGallery}
              aria-label={t("launcher.screenshots.open_gallery")}
              title={t("launcher.screenshots.open_gallery")}
              className={`${ICON_PILL_SM} ${PILL_INTERACTIVE}`}
            >
              <MorphIcon icon={Images} size={14} aria-hidden />
            </button>
          )}
        </div>
      ) : null}

      <div
        className="relative flex flex-wrap items-center justify-end gap-2 lg:inline-flex lg:flex-nowrap"
        ref={flyoutRef}
      >
        {/* 本游戏累计运行时长（后端按游戏分别计时），位于开始游戏按钮左侧 */}
        {isInstalled && playtime && (
          <div
            className={`${PILL_BASE} ${PILL_TEXT} gap-1.5 px-4 tabular-nums`}
            title={t("launcher.playtime_tooltip", {
              game: t(`game.${game}`),
            })}
          >
            <svg
              className="w-3.5 h-3.5"
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z"
              />
            </svg>
            <ElapsedTime
              totalSeconds={playtimeTotal}
              running={gameRunning}
              className="min-w-[3.6em] justify-start"
            />
          </div>
        )}

        {/* Preload button：未开始 → 预下载；进行中 → 预下载中（点击取消）；完成后 → 已预下载 */}
        {hasPreload && isInstalled && preloading && (
          <button
            ref={preloadBtnRef}
            type="button"
            onClick={handlePreloadCancel}
            onMouseEnter={() => {
              setPreloadHovered(true);
              updatePreloadFlyoutPos();
            }}
            onMouseLeave={() => {
              setPreloadHovered(false);
              setPreloadFlyoutPos(null);
            }}
            className={`${PILL_BASE} ${PILL_INTERACTIVE} ${PILL_TEXT} relative px-4 gap-2`}
            title={
              preloadProgress && preloadProgress.total > 0
                ? `${t("launcher.preload_cancel")} · ${formatBytes(preloadProgress.downloaded)} / ${formatBytes(preloadProgress.total)}`
                : t("launcher.preload_cancel")
            }
          >
            <div
              className={`absolute inset-0 z-0 rounded-full bg-rose-400/20 transition-opacity duration-300 pointer-events-none ${
                preloadHovered ? "opacity-100" : "opacity-0"
              }`}
            />
            <svg
              className="relative z-10 w-4 h-4 animate-pulse"
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M7 16a4 4 0 01-.88-7.903A5 5 0 1115.9 6L16 6a5 5 0 011 9.9M9 19l3 3m0 0l3-3m-3 3V10"
              />
            </svg>
            {/* 文案宽度锁定：悬停切换「取消预下载」、进度数字从 9% 进位到 10%/100%
             *  时按钮都会左右跳。把两种文案（百分比取最长形态 100%）都叠在同一个
             *  网格格子里当探针，宽度自然取最宽的一条，与主按钮的轮播探针同源。 */}
            <span className="relative z-10 grid place-items-center">
              {[
                `${t("launcher.preloading")} 100%`,
                t("launcher.preload_cancel"),
              ].map((probe) => (
                <span
                  key={probe}
                  aria-hidden="true"
                  className="col-start-1 row-start-1 invisible whitespace-nowrap"
                >
                  {probe}
                </span>
              ))}
              <span className="col-start-1 row-start-1 whitespace-nowrap">
                {preloadHovered
                  ? t("launcher.preload_cancel")
                  : `${t("launcher.preloading")} ${preloadPercent}%`}
              </span>
            </span>
            <ButtonProgressRing progress={preloadPercent} />
          </button>
        )}

        {/* 预下载进度浮层：与安装/校验同一个 flyout 外观 */}
        {preloadHovered &&
          preloading &&
          preloadProgress &&
          preloadFlyoutPos &&
          !confirmAction &&
          !preloadConfirmOpen && (
            <ProgressFlyout pos={preloadFlyoutPos}>
              <div className="flex items-center justify-between text-xs text-white/60 mb-1.5">
                <span>{t("launcher.preloading")}</span>
                <span>{preloadPercent}%</span>
              </div>
              <DownloadProgressBody
                downloaded={preloadProgress.downloaded}
                total={preloadProgress.total}
                speed={downloadSpeed}
                currentFile={null}
                calculatingLabel={t("launcher.calculating")}
              />
              <div className="mt-2 text-[10px] text-white/40 text-center">
                {t("launcher.preload_cancel")}
              </div>
            </ProgressFlyout>
          )}

        {hasPreload && isInstalled && !preloading && !preloadCompleted && (
          // 预下载按钮悬停即出进度浮层（见下方），这里不再挂 `title`：
          // 两个提示同时弹出会互相遮挡，浮层里已经有阶段与字节数。
          <button
            type="button"
            onClick={handlePreloadClick}
            disabled={isActionRunning}
            className={`${PILL_BASE} ${PILL_INTERACTIVE} ${PILL_TEXT} px-4 gap-2`}
            aria-label={
              preloadTotalBytes > 0
                ? `${t("launcher.preload_tooltip")} · ${formatBytes(preloadTotalBytes)}`
                : t("launcher.preload_tooltip")
            }
          >
            <svg
              className="w-4 h-4"
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M7 16a4 4 0 01-.88-7.903A5 5 0 1115.9 6L16 6a5 5 0 011 9.9M9 19l3 3m0 0l3-3m-3 3V10"
              />
            </svg>
            <span className="whitespace-nowrap">{t("launcher.preload")}</span>
          </button>
        )}

        {/* Preload completed indicator */}
        {hasPreload &&
          preloadCompleted &&
          !preloadInstallable &&
          isInstalled &&
          !preloading && (
            <div
              className={`${PILL_BASE} ${PILL_TEXT} gap-1.5 px-3 text-emerald-400/80`}
            >
              <svg
                className="w-4 h-4"
                fill="none"
                stroke="currentColor"
                viewBox="0 0 24 24"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M5 13l4 4L19 7"
                />
              </svg>
              <span>{t("launcher.preloaded")}</span>
            </div>
          )}

        {/* 主操作按钮：DX11 勾选绝对定位悬浮在按钮下方，不参与操作行布局高度 */}
        <div className="relative self-center">
          <button
            ref={btnRef}
            type="button"
            onClick={handleButtonClick}
            onMouseEnter={() => {
              setBtnHovered(true);
              if (btnRef.current) {
                const r = btnRef.current.getBoundingClientRect();
                const fw = 256;
                const fh = 140;
                let x = r.left + r.width / 2;
                let y = r.top - 8;
                if (x - fw / 2 < 8) x = fw / 2 + 8;
                if (x + fw / 2 > window.innerWidth - 8)
                  x = window.innerWidth - fw / 2 - 8;
                if (y - fh < 8) {
                  y = r.bottom + 8;
                }
                setProgressFlyoutPos({ x, y });
              }
            }}
            onMouseLeave={() => {
              setBtnHovered(false);
              setProgressFlyoutPos(null);
            }}
            // 触屏：没有悬停，按钮上的「取消下载 / 停止游戏」提示与
            // 进度浮层永远不出现。改为**按下即切换**（长按取消）——
            // 点一下按钮是执行（开始游戏 / 安装），按住不放才是取消，
            // 用 pointer 事件的时长差区分。
            onPointerDown={(e) => {
              if (!isTouch) return;
              pressTimerRef.current = window.setTimeout(() => {
                setBtnHovered(true);
                if (btnRef.current) {
                  const r = btnRef.current.getBoundingClientRect();
                  const fw = 256;
                  const fh = 140;
                  let x = r.left + r.width / 2;
                  let y = r.top - 8;
                  if (x - fw / 2 < 8) x = fw / 2 + 8;
                  if (x + fw / 2 > window.innerWidth - 8)
                    x = window.innerWidth - fw / 2 - 8;
                  if (y - fh < 8) y = r.bottom + 8;
                  setProgressFlyoutPos({ x, y });
                }
              }, 450);
              void e;
            }}
            onPointerUp={() => {
              if (pressTimerRef.current !== null) {
                window.clearTimeout(pressTimerRef.current);
                pressTimerRef.current = null;
              }
            }}
            onPointerCancel={() => {
              if (pressTimerRef.current !== null) {
                window.clearTimeout(pressTimerRef.current);
                pressTimerRef.current = null;
              }
              setBtnHovered(false);
              setProgressFlyoutPos(null);
            }}
            disabled={!statusReady || (preloading && hasUpdate)}
            className={`${PILL_BASE} ${PILL_INTERACTIVE} relative min-w-[120px] px-5 gap-2.5 text-sm font-semibold text-white active:scale-95 justify-center ${
              gameRunning || switching
                ? "lg-edge-danger !text-danger-text"
                : ""
            }`}
          >
            {/* Cancellation / stop warning overlay */}
            <div
              className={`absolute inset-0 z-0 rounded-full bg-rose-400/20 transition-opacity duration-300 pointer-events-none ${
                (gameRunning ||
                  switching ||
                  preparing ||
                  isDownloading ||
                  isApplying ||
                  isVerifying ||
                  isVerifyingLocal ||
                  isComparing ||
                  isRepairing) &&
                btnHovered
                  ? "opacity-100"
                  : "opacity-0"
              }`}
            />
            {/* 长操作都描按钮边缘进度环：下载、解压应用、校验、修复、切服。
                checking/comparing 的 total 为 0，环退化为淡轨道（无弧线），
                正好提示「在忙、但还没有可计量的进度」。 */}
            {(isDownloading ||
              isApplying ||
              isVerifying ||
              isVerifyingLocal ||
              isRepairing ||
              isComparing ||
              isChecking) && (
              <ButtonProgressRing progress={stagePercent} />
            )}
            {switching && <ButtonProgressRing progress={switchPercent} />}
            {getButtonIcon()}
            {isDownloading || isApplying || isVerifying ? (
              /* 下载/部署/校验：三段信息轮播（进度 / 速度 / 剩余时间）。
               * 所有可能出现的文案都叠在同一个网格格子里，宽度取最宽的一条，
               * 所以切换段落、悬停换成「取消…」时按钮尺寸都不变。 */
              <span className="relative z-10 grid place-items-center">
                {downloadCarouselProbes.map((probe, i) => (
                  <span
                    key={`probe-${i}`}
                    aria-hidden="true"
                    className="col-start-1 row-start-1 whitespace-nowrap invisible"
                  >
                    {probe}
                  </span>
                ))}
                {downloadCarouselItems.map((item, i) => {
                  const active = !btnHovered && i === carouselIndex;
                  return (
                    <span
                      key={`item-${i}`}
                      aria-hidden={!active}
                      className={`col-start-1 row-start-1 whitespace-nowrap ${
                        active ? "animate-fade-in" : "invisible"
                      }`}
                    >
                      {item}
                    </span>
                  );
                })}
                <span
                  aria-hidden={!btnHovered}
                  className={`col-start-1 row-start-1 whitespace-nowrap ${
                    btnHovered ? "animate-fade-in" : "invisible"
                  }`}
                >
                  {isVerifying
                    ? t("launcher.cancel_verify")
                    : isApplying
                      ? t("launcher.cancel_deploy")
                      : t("launcher.cancel_download")}
                </span>
              </span>
            ) : (
              /* 非轮播阶段（校验 / 准备 / 修复 / 切换…）：文案会随阶段与悬停变化
               * （「校验中…」↔「取消校验」、「启动游戏」↔「更新游戏」…），若直接渲染
               * 就会因文字宽度不同而让按钮左右跳。这里与下载轮播同一套做法：
               * 把所有**可能出现**的文案按最长形态叠在同一个网格格子里当探针（不可见），
               * 按钮宽度于是取其中最宽的一条，切换文案时尺寸恒定。 */
              <span className="relative z-10 grid place-items-center">
                {staticLabelProbes.map((probe, i) => (
                  <span
                    key={`static-probe-${i}`}
                    aria-hidden="true"
                    className="col-start-1 row-start-1 whitespace-nowrap invisible"
                  >
                    {probe}
                  </span>
                ))}
                <span
                  key={btnLabelKey}
                  className="col-start-1 row-start-1 whitespace-nowrap animate-fade-in"
                >
                  {getButtonLabel()}
                </span>
              </span>
            )}
          </button>

          {/* DX11 快捷勾选：与设置页同步（方形复选框 + 文字，不加背景，悬浮于按钮下方并与左边缘对齐） */}
          {isInstalled && (
            <Checkbox
              checked={dx11}
              onCheckedChange={handleToggleDx11}
              className="absolute left-[8px] top-full mt-1.5 whitespace-nowrap text-xs text-foreground/90 [&>span]:h-4 [&>span]:w-4 [&>span]:rounded-[4px]"
            >
              {t("settings.game_launch.dx11")}
            </Checkbox>
          )}
        </div>

        {/* Progress flyout — fixed portal, auraglass styling */}
        {btnHovered &&
          isActionRunning &&
          (switching || preparing || progress) &&
          (switching ||
            preparing ||
            isDownloading ||
            isApplying ||
            isVerifying ||
            isVerifyingLocal ||
            isComparing ||
            isRepairing) &&
          progressFlyoutPos &&
          !confirmAction && (
            <ProgressFlyout pos={progressFlyoutPos}>
              {preparing && !progress && (
                <div className="flex items-center gap-2 text-xs text-white/50">
                  <svg
                    className="w-3 h-3 animate-spin"
                    fill="none"
                    viewBox="0 0 24 24"
                  >
                    <circle
                      className="opacity-25"
                      cx="12"
                      cy="12"
                      r="10"
                      stroke="currentColor"
                      strokeWidth="4"
                    />
                    <path
                      className="opacity-75"
                      fill="currentColor"
                      d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"
                    />
                  </svg>
                  <span>{t("launcher.preparing")}</span>
                </div>
              )}
              {isDownloading && (
                <>
                  <div className="flex items-center justify-between text-xs text-white/50 mb-1.5">
                    <span>{formatBytes(progress.downloaded)}</span>
                    <span>{formatBytes(progress.total)}</span>
                  </div>
                  <div className="w-full h-1.5 rounded-full bg-white/10 mb-2 overflow-hidden">
                    <div
                      className="h-full rounded-full bg-primary transition-all duration-300"
                      style={{
                        width: `${progress.total > 0 ? (progress.downloaded / progress.total) * 100 : 0}%`,
                      }}
                    />
                  </div>
                  <div className="flex items-center justify-between text-[10px] text-white/40">
                    <span>
                      {downloadSpeed > 0
                        ? `${formatBytes(Math.round(downloadSpeed))}/s`
                        : "—"}
                    </span>
                    <span>
                      {progress.total > progress.downloaded
                        ? downloadSpeed > 0
                          ? (() => {
                              const remaining = Math.round(
                                (progress.total - progress.downloaded) /
                                  downloadSpeed,
                              );
                              const h = Math.floor(remaining / 3600);
                              const m = Math.floor((remaining % 3600) / 60);
                              const s = remaining % 60;
                              return h > 0
                                ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`
                                : `${m}:${String(s).padStart(2, "0")}`;
                            })()
                          : t("launcher.calculating")
                        : ""}
                    </span>
                  </div>
                  {progress.current_file && (
                    <div className="mt-1.5 text-[10px] text-white/30 truncate">
                      {progress.current_file.split("/").pop()}
                    </div>
                  )}
                </>
              )}
              {/* 本地已有预下载分卷：逐卷核对 MD5 并搬进暂存区，可能完全不联网，
                  所以按字节走 downloaded/total，文案是「正在校验本地文件」。 */}
              {isVerifyingLocal && (
                <>
                  <div className="flex items-center justify-between text-xs text-white/50 mb-1.5">
                    {/* 按钮上只用等宽的「校验中」，完整说明放在这里（浮层有足够宽度） */}
                    <span>{t("launcher.verifying_local")}</span>
                    <span>
                      {progress.total > 0
                        ? `${Math.round((progress.downloaded / progress.total) * 100)}%`
                        : ""}
                    </span>
                  </div>
                  {progress.total > 0 && (
                    <div className="w-full h-1.5 rounded-full bg-white/10 mb-2 overflow-hidden">
                      <div
                        className="h-full rounded-full bg-primary transition-all duration-300"
                        style={{
                          width: `${(progress.downloaded / progress.total) * 100}%`,
                        }}
                      />
                    </div>
                  )}
                  <div className="flex items-center justify-between text-[10px] text-white/40">
                    <span>
                      {formatBytes(progress.downloaded)} / {formatBytes(progress.total)}
                    </span>
                    <span>
                      {progress.file_count > 0
                        ? `${progress.file_index} / ${progress.file_count}`
                        : ""}
                    </span>
                  </div>
                  <div className="mt-1.5 text-[10px] text-white/30 truncate">
                    {t("launcher.verifying_local_hint")}
                  </div>
                </>
              )}
              {isVerifying && (
                <>
                  <div className="flex items-center justify-between text-xs text-white/50 mb-1.5">
                    {/* 校验有两种场景，用 file_count 区分：
                        - >0：更新前的「本地补丁校验」（按条目走，纯本地、不下载）
                        - =0：更新后的完整文件校验（按字节走） */}
                    <span>
                      {progress.file_count > 0
                        ? t("launcher.verifying_patch")
                        : t("launcher.verifying")}
                    </span>
                    <span>
                      {progress.total > 0
                        ? `${Math.round((progress.verified_bytes / progress.total) * 100)}%`
                        : ""}
                    </span>
                  </div>
                  {progress.total > 0 && (
                    <div className="w-full h-1.5 rounded-full bg-white/10 mb-2 overflow-hidden">
                      <div
                        className="h-full rounded-full bg-primary transition-all duration-300"
                        style={{
                          width: `${(progress.verified_bytes / progress.total) * 100}%`,
                        }}
                      />
                    </div>
                  )}
                  <div className="flex items-center justify-between text-[10px] text-white/40">
                    <span>
                      {verifySpeed > 0
                        ? `${(verifySpeed / 1048576).toFixed(1)} MB/s`
                        : "—"}
                    </span>
                    <span>
                      {progress.file_count > 0
                        ? `${progress.file_index + 1} / ${progress.file_count}`
                        : ""}
                    </span>
                  </div>
                </>
              )}
              {isApplying && (
                <>
                  {(() => {
                    // 部署阶段**统一按字节**计算进度与 ETA。
                    //
                    // 后端现在按文件大小加权上报 `downloaded/total`（解包与应用两个
                    // 子阶段都是字节）；`file_index/file_count` 仅用于显示「N / M」条目数。
                    // 早期按文件数均分导致 454 个条目里 450 个小文件几秒推完 99%、
                    // 最后几个 1 GB 级 VFS 分块却要几分钟，看起来像卡死。
                    const done = progress.downloaded;
                    const count = progress.total;
                    const pct =
                      count > 0 ? Math.min(100, (done / count) * 100) : 0;
                    // ETA：剩余字节 / 字节速率（同量纲）
                    const eta =
                      applySpeed > 0 && count > done
                        ? formatEta(Math.round((count - done) / (applySpeed || 1)))
                        : "";
                    const showFiles = (progress.file_count ?? 0) > 0;
                    return (
                      <>
                        <div className="flex items-center justify-between text-xs text-white/50 mb-1.5">
                          <span>{t("launcher.applying")}</span>
                          <span>{count > 0 ? `${Math.floor(pct)}%` : ""}</span>
                        </div>
                        <div className="w-full h-1.5 rounded-full bg-white/10 mb-2 overflow-hidden">
                          <div
                            className="h-full rounded-full bg-primary transition-all duration-300"
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                        <div className="flex items-center justify-between text-[10px] text-white/40">
                          {/* 部署阶段统一按字节推进，速度也统一显示 MB/s */}
                          <span>
                            {applySpeed > 0
                              ? `${formatBytes(Math.round(applySpeed))}/s`
                              : "—"}
                          </span>
                          <span>{eta || t("launcher.calculating")}</span>
                        </div>
                        <div className="mt-1 flex items-center justify-between text-[10px] text-white/40">
                          <span>
                            {count > 0
                              ? `${formatBytes(done)} / ${formatBytes(count)}`
                              : ""}
                          </span>
                          <span>
                            {showFiles
                              ? `${progress.file_index} / ${progress.file_count}`
                              : ""}
                          </span>
                        </div>
                      </>
                    );
                  })()}
                </>
              )}
              {isComparing && (
                <div className="text-xs text-white/60 text-center py-1">
                  {t("launcher.checking")}
                </div>
              )}
              {isRepairing && (
                <>
                  <div className="flex items-center justify-between text-xs text-white/50 mb-1.5">
                    <span>{t("launcher.repairing")}</span>
                    <span>
                      {progress.total > 0
                        ? `${Math.round((progress.verified_bytes / progress.total) * 100)}%`
                        : ""}
                    </span>
                  </div>
                  {progress.total > 0 && (
                    <div className="w-full h-1.5 rounded-full bg-white/10 mb-2 overflow-hidden">
                      <div
                        className="h-full rounded-full bg-primary transition-all duration-300"
                        style={{
                          width: `${(progress.verified_bytes / progress.total) * 100}%`,
                        }}
                      />
                    </div>
                  )}
                  <div className="flex items-center justify-between text-[10px] text-white/40">
                    <span>
                      {downloadSpeed > 0
                        ? `${formatBytes(Math.round(downloadSpeed))}/s`
                        : "—"}
                    </span>
                    <span>
                      {progress.total > progress.verified_bytes
                        ? downloadSpeed > 0
                          ? (() => {
                              const remaining = Math.round(
                                (progress.total - progress.verified_bytes) /
                                  downloadSpeed,
                              );
                              const h = Math.floor(remaining / 3600);
                              const m = Math.floor((remaining % 3600) / 60);
                              const s = remaining % 60;
                              return h > 0
                                ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`
                                : `${m}:${String(s).padStart(2, "0")}`;
                            })()
                          : t("launcher.calculating")
                        : ""}
                    </span>
                  </div>
                  {progress.current_file && (
                    <div className="mt-1.5 text-[10px] text-white/30 truncate">
                      {progress.current_file.split("/").pop()}
                    </div>
                  )}
                </>
              )}
              {isApplying && (
                <div className="text-xs text-white/60 text-center py-1">
                  {t("launcher.applying")}
                </div>
              )}
              {switching && (
                <>
                  <div className="flex items-center gap-2 text-xs text-white/70 mb-2">
                    <svg
                      className="w-3 h-3 animate-spin"
                      fill="none"
                      viewBox="0 0 24 24"
                    >
                      <circle
                        className="opacity-25"
                        cx="12"
                        cy="12"
                        r="10"
                        stroke="currentColor"
                        strokeWidth="4"
                      />
                      <path
                        className="opacity-75"
                        fill="currentColor"
                        d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"
                      />
                    </svg>
                    <span>
                      {switchProgress?.phase === "downloading"
                        ? t("launcher.switch_downloading")
                        : switchProgress?.phase === "comparing"
                          ? t("launcher.switch_replacing")
                          : switchProgress?.phase === "fetching_from"
                            ? t("launcher.fetching_source")
                            : switchProgress?.phase === "fetching_to"
                              ? t("launcher.fetching_target")
                              : switchProgress?.phase === "fetching_manifest"
                                ? t("launcher.fetching_manifest")
                                : t("launcher.switching")}
                      {switchTarget &&
                        ` → ${CHANNEL_LABELS[switchTarget]?.[lang]}`}
                    </span>
                  </div>
                  {switchProgress &&
                    switchProgress.phase === "downloading" &&
                    switchProgress.total > 0 && (
                      <>
                        <div className="flex items-center justify-between text-xs text-white/50 mb-1.5">
                          <span>{formatBytes(switchProgress.downloaded)}</span>
                          <span>{formatBytes(switchProgress.total)}</span>
                        </div>
                        <div className="w-full h-1.5 rounded-full bg-white/10 mb-2 overflow-hidden">
                          <div
                            className="h-full rounded-full bg-primary transition-all duration-300"
                            style={{
                              width: `${(switchProgress.downloaded / switchProgress.total) * 100}%`,
                            }}
                          />
                        </div>
                        <div className="flex items-center justify-between text-[10px] text-white/40">
                          <span>
                            {downloadSpeed > 0
                              ? `${formatBytes(Math.round(downloadSpeed))}/s`
                              : "—"}
                          </span>
                          <span>
                            {switchProgress.total > switchProgress.downloaded
                              ? downloadSpeed > 0
                                ? (() => {
                                    const remaining = Math.round(
                                      (switchProgress.total -
                                        switchProgress.downloaded) /
                                        downloadSpeed,
                                    );
                                    const h = Math.floor(remaining / 3600);
                                    const m = Math.floor(
                                      (remaining % 3600) / 60,
                                    );
                                    const s = remaining % 60;
                                    return h > 0
                                      ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`
                                      : `${m}:${String(s).padStart(2, "0")}`;
                                  })()
                                : t("launcher.calculating")
                              : ""}
                          </span>
                        </div>
                        {switchProgress.current_file && (
                          <div className="mt-1 text-[10px] text-white/30 truncate">
                            {switchProgress.current_file.split("/").pop()}
                          </div>
                        )}
                      </>
                    )}
                  {!switchProgress && (
                    <div className="text-[10px] text-white/40 text-center py-1">
                      {t("launcher.checking")}
                    </div>
                  )}
                </>
              )}
            </ProgressFlyout>
          )}

        <button
          ref={hamburgerRef}
          type="button"
          onClick={() => {
            const next = !flyoutOpen;
            setFlyoutOpen(next);
            if (next && hamburgerRef.current) {
              const r = hamburgerRef.current.getBoundingClientRect();
              const fw = 208;
              let x = r.right - fw;
              let y = r.top - 8;
              if (x < 8) x = 8;
              if (x + fw > window.innerWidth - 8)
                x = window.innerWidth - fw - 8;
              setMenuFlyoutPos({ x, y });
              if (installPath) {
                hasDownloadCache(installPath).then(setHasTempFiles);
              }
            } else {
              setMenuFlyoutPos(null);
            }
          }}
          className={`${PILL_BASE} ${PILL_INTERACTIVE} ${PILL_TEXT} w-11 justify-center`}
        >
          <svg
            className="w-4 h-4"
            fill="none"
            stroke="currentColor"
            viewBox="0 0 24 24"
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={2}
              d="M4 6h16M4 12h16M4 18h16"
            />
          </svg>
        </button>

        {flyoutOpen &&
          menuFlyoutPos &&
          createPortal(
            <div
              ref={menuFlyoutRef}
              data-flyout-menu
              // 与下拉菜单 / 右键菜单 / 选择器浮层统一：`.lg-regular` 玻璃 +
              // `rounded-xl` + `border-separator/60` + `animate-scale-in`。
              // 这里原先多挂了一个 `shadow-2xl`——在 `.lg-regular` 上是**死代码**
              // （该类未被 @layer 包裹，`box-shadow: var(--lg-shadow-regular)`
              // 一律压过 Tailwind 的 shadow-* 工具类），留着只会误导后来者。
              className="lg-regular fixed z-[200] w-52 rounded-xl border border-separator/60 p-1 animate-scale-in"
              style={{
                left: menuFlyoutPos.x,
                top: menuFlyoutPos.y,
              }}
            >
              <button
                type="button"
                onClick={() => {
                  setFlyoutOpen(false);
                  setMenuFlyoutPos(null);
                  setSettingsOpen(true);
                }}
                className="w-full flex items-center gap-3 px-3 py-2.5 text-sm text-foreground/80 rounded-lg lg-hoverable hover:text-foreground transition-colors cursor-pointer"
              >
                <svg
                  className="w-4 h-4 text-foreground/50"
                  fill="none"
                  stroke="currentColor"
                  viewBox="0 0 24 24"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth={2}
                    d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.066 2.573c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.573 1.066c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.066-2.573c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z"
                  />
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth={2}
                    d="M15 12a3 3 0 11-6 0 3 3 0 016 0z"
                  />
                </svg>
                {t("launcher.game_settings")}
              </button>

              <button
                type="button"
                onClick={() => {
                  setFlyoutOpen(false);
                  setMenuFlyoutPos(null);
                  setQuickLaunchOpen(true);
                }}
                className="w-full flex items-center gap-3 px-3 py-2.5 text-sm text-foreground/80 rounded-lg lg-hoverable hover:text-foreground transition-colors cursor-pointer"
              >
                <svg
                  className="w-4 h-4 text-foreground/50"
                  fill="none"
                  stroke="currentColor"
                  viewBox="0 0 24 24"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth={2}
                    d="M10.5 6h9.75M10.5 6a1.5 1.5 0 11-3 0m3 0a1.5 1.5 0 10-3 0M3.75 6H7.5m3 12h9.75m-9.75 0a1.5 1.5 0 01-3 0m3 0a1.5 1.5 0 00-3 0m-3.75 0H7.5m9-6h3.75m-3.75 0a1.5 1.5 0 01-3 0m3 0a1.5 1.5 0 00-3 0m-9.75 0h9.75"
                  />
                </svg>
                {t("launcher.launch_settings")}
              </button>

              <button
                type="button"
                onClick={() => {
                  setFlyoutOpen(false);
                  setMenuFlyoutPos(null);
                  setConfirmAction("verify-confirm");
                  setConfirmCheckbox(false);
                }}
                disabled={busyWithDownload}
                className="w-full flex items-center gap-3 px-3 py-2.5 text-sm text-foreground/80 rounded-lg lg-hoverable hover:text-foreground transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
              >
                <svg
                  className="w-4 h-4 text-foreground/50"
                  fill="none"
                  stroke="currentColor"
                  viewBox="0 0 24 24"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth={2}
                    d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z"
                  />
                </svg>
                {t("launcher.verify_integrity")}
              </button>

              <button
                type="button"
                onClick={() => {
                  setFlyoutOpen(false);
                  setMenuFlyoutPos(null);
                  handleQuickVerify();
                }}
                disabled={busyWithDownload}
                className="w-full flex items-center gap-3 px-3 py-2.5 text-sm text-foreground/80 rounded-lg lg-hoverable hover:text-foreground transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
              >
                <svg
                  className="w-4 h-4 text-foreground/50"
                  fill="none"
                  stroke="currentColor"
                  viewBox="0 0 24 24"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth={2}
                    d="M13 10V3L4 14h7v7l9-11h-7z"
                  />
                </svg>
                {t("launcher.quick_verify")}
              </button>

              <button
                type="button"
                onClick={() => {
                  setFlyoutOpen(false);
                  setMenuFlyoutPos(null);
                  setConfirmAction("delete-temp");
                  setConfirmCheckbox(false);
                }}
                disabled={busyWithDownload || !installPath || !hasTempFiles}
                className="w-full flex items-center gap-3 px-3 py-2.5 text-sm text-foreground/80 rounded-lg lg-hoverable hover:text-foreground transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
              >
                <svg
                  className="w-4 h-4 text-foreground/50"
                  fill="none"
                  stroke="currentColor"
                  viewBox="0 0 24 24"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth={2}
                    d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"
                  />
                </svg>
                {t("launcher.delete_temp_files")}
              </button>

              <button
                type="button"
                onClick={() => {
                  setFlyoutOpen(false);
                  setMenuFlyoutPos(null);
                  handleLocate();
                }}
                className="w-full flex items-center gap-3 px-3 py-2.5 text-sm text-foreground/80 rounded-lg lg-hoverable hover:text-foreground transition-colors cursor-pointer border-t border-separator/50"
              >
                <svg
                  className="w-4 h-4 text-foreground/50"
                  fill="none"
                  stroke="currentColor"
                  viewBox="0 0 24 24"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth={2}
                    d="M3 7v10a2 2 0 002 2h14a2 2 0 002-2V9a2 2 0 00-2-2h-6l-2-2H5a2 2 0 00-2 2z"
                  />
                </svg>
                {t("launcher.locate_game")}
              </button>
            </div>,
            document.body,
          )}
      </div>

      {quickLaunchOpen && (
        <QuickLaunchModal onClose={() => setQuickLaunchOpen(false)} />
      )}

      {settingsOpen && (
        <GameSettingsModal
          initialPath={installPath}
          onClose={() => setSettingsOpen(false)}
          onSave={(path) => {
            // 换目录后要**立刻**刷新状态。
            //
            // 不能直接 `checkStatus()`：它是 `useCallback([channel, installPath])`
            // 的闭包，此刻捕获的仍是**旧路径**，于是刚换完目录就拿旧目录去查一遍
            // 状态，还会把 `gameStatus` 覆盖成旧目录的结果（界面闪回「安装游戏」）。
            //
            // 这里只做三件事：换路径、落盘、清掉旧目录的派生状态。真正的查询由
            // 两条 effect 接力完成——`installPath` 变化触发渠道识别，识别结束后
            // `detecting` 落回 false，状态查询 effect 再跑，此时路径与渠道已是同一个游戏。
            // 不在这里手动 `setDetecting(true)`：若用户选回了同一个目录，
            // `installPath` 不变、识别 effect 不会重跑，`detecting` 就永远卡在 true，
            // 状态查询被永久跳过。
            setInstallPath(path);
            void persistInstallPath(path, game);
            setSettingsOpen(false);

            // 先清掉旧目录的状态，避免「新路径 + 旧状态」闪一帧
            setGameStatus(null);
            setStatusReady(false);
            setDetectedChannel(null);
          }}
        />
      )}

      {/* Confirm dialog for cancel download / stop game / resume install / delete temp / verify */}
      <GlassAlertDialog
        isOpen={confirmAction !== null}
        onOpenChange={(o) => {
          if (!o) {
            setConfirmAction(null);
            setConfirmCheckbox(false);
          }
        }}
      >
        <GlassAlertDialog.Backdrop className="z-[300]">
          <GlassAlertDialog.Container>
            <GlassAlertDialog.Dialog className="sm:max-w-[380px]">
              <GlassAlertDialog.CloseTrigger />
              <GlassAlertDialog.Header>
                <GlassAlertDialog.Icon
                  status={
                    confirmAction === "verify-confirm" ? "warning" : "danger"
                  }
                />
                <GlassAlertDialog.Heading>
                  {confirmAction === "cancel-download"
                    ? t("launcher.cancel_download_confirm_title")
                    : confirmAction === "resume-install"
                      ? t("launcher.resume_install_title")
                      : confirmAction === "delete-temp"
                        ? t("launcher.delete_temp_confirm_title")
                        : confirmAction === "verify-confirm"
                          ? t("launcher.verify_confirm_title")
                          : t("launcher.stop_game_confirm_title")}
                </GlassAlertDialog.Heading>
              </GlassAlertDialog.Header>
              <GlassAlertDialog.Body>
                <p className="text-sm text-muted">
                  {confirmAction === "cancel-download"
                    ? t("launcher.cancel_download_confirm_body")
                    : confirmAction === "resume-install"
                      ? t("launcher.resume_install_body")
                      : confirmAction === "delete-temp"
                        ? t("launcher.delete_temp_confirm_body")
                        : confirmAction === "verify-confirm"
                          ? t("launcher.verify_confirm_body")
                          : t("launcher.stop_game_confirm_body")}
                </p>
                {confirmAction === "stop-game" && (
                  <label className="flex items-center gap-2 mt-4 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={confirmCheckbox}
                      onChange={(e) => setConfirmCheckbox(e.target.checked)}
                      className="w-4 h-4 rounded border-separator bg-background accent-primary cursor-pointer"
                    />
                    <span className="text-xs text-muted">
                      {t("launcher.dont_ask_again")}
                    </span>
                  </label>
                )}
              </GlassAlertDialog.Body>
              <GlassAlertDialog.Footer>
                {confirmAction === "cancel-download" ? (
                  <>
                    <GlassButton
                      variant="tertiary"
                      onPress={() => handleConfirmAction(false)}
                    >
                      {t("launcher.keep_files")}
                    </GlassButton>
                    <GlassButton
                      variant="danger"
                      onPress={() => handleConfirmAction(true)}
                    >
                      {t("launcher.delete_files")}
                    </GlassButton>
                  </>
                ) : confirmAction === "resume-install" ? (
                  <>
                    <GlassButton
                      variant="tertiary"
                      onPress={() => handleConfirmAction(true)}
                    >
                      {t("launcher.start_fresh")}
                    </GlassButton>
                    <GlassButton
                      variant="primary"
                      onPress={() => handleConfirmAction(false)}
                    >
                      {t("launcher.continue_download")}
                    </GlassButton>
                  </>
                ) : confirmAction === "delete-temp" ? (
                  <>
                    <GlassButton
                      variant="tertiary"
                      onPress={() => {
                        setConfirmAction(null);
                        setConfirmCheckbox(false);
                      }}
                    >
                      {t("launcher.cancel")}
                    </GlassButton>
                    <GlassButton
                      variant="danger"
                      onPress={() => handleConfirmAction(true)}
                    >
                      {t("launcher.delete_files")}
                    </GlassButton>
                  </>
                ) : confirmAction === "verify-confirm" ? (
                  <>
                    <GlassButton
                      variant="tertiary"
                      onPress={() => {
                        setConfirmAction(null);
                        setConfirmCheckbox(false);
                      }}
                    >
                      {t("launcher.cancel")}
                    </GlassButton>
                    <GlassButton
                      variant="primary"
                      onPress={() => handleConfirmAction(false)}
                    >
                      {t("launcher.confirm")}
                    </GlassButton>
                  </>
                ) : (
                  <>
                    <GlassButton
                      variant="tertiary"
                      onPress={() => {
                        setConfirmAction(null);
                        setConfirmCheckbox(false);
                      }}
                    >
                      {t("launcher.cancel")}
                    </GlassButton>
                    <GlassButton
                      variant="danger"
                      onPress={() => handleConfirmAction(false)}
                    >
                      {t("launcher.confirm_stop")}
                    </GlassButton>
                  </>
                )}
              </GlassAlertDialog.Footer>
            </GlassAlertDialog.Dialog>
          </GlassAlertDialog.Container>
        </GlassAlertDialog.Backdrop>
      </GlassAlertDialog>

      {/* Channel Selection Dialog */}
      {channelSelectOpen && (
        <GlassAlertDialog
          isOpen
          onOpenChange={(o) => {
            if (!o) {
              setChannelSelectOpen(false);
              setPendingInstallPath(null);
            }
          }}
        >
          <GlassAlertDialog.Backdrop className="z-[300]">
            <GlassAlertDialog.Container>
              <GlassAlertDialog.Dialog className="sm:max-w-[420px]">
                <GlassAlertDialog.CloseTrigger />
                <GlassAlertDialog.Header>
                  <GlassAlertDialog.Icon status="info" />
                  <GlassAlertDialog.Heading>
                    {t("launcher.select_channel_title")}
                  </GlassAlertDialog.Heading>
                </GlassAlertDialog.Header>
                <GlassAlertDialog.Body>
                  <p className="text-sm text-muted mb-4">
                    {t("launcher.select_channel_desc")}
                  </p>
                  <div className="flex flex-col gap-4">
                    {GAME_ORDER.map((game) => (
                      <div key={game} className="flex flex-col gap-2">
                        <span className="text-xs font-medium text-muted uppercase tracking-wide">
                          {t(`launcher.game_group_${game}`)}
                        </span>
                        {GAME_CHANNELS[game].map((ch) => (
                          <button
                            key={ch}
                            type="button"
                            onClick={() => handleChannelSelected(ch)}
                            disabled={scanning}
                            className="flex items-center gap-3 p-3 rounded-lg lg-material-row border border-separator/50 hover:border-primary/50 hover:bg-primary/10 transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                          >
                            <ChannelIconAvatar channel={ch} />
                            <span className="text-sm font-medium text-foreground/80">
                              {CHANNEL_LABELS[ch]?.[lang] || ch}
                            </span>
                          </button>
                        ))}
                      </div>
                    ))}
                  </div>
                  {scanning && (
                    <div className="flex items-center gap-2 mt-4 text-xs text-muted">
                      <GlassSpinner size={16} color="primary" className="shrink-0" />
                      <span>{t("launcher.scanning_files")}</span>
                    </div>
                  )}
                </GlassAlertDialog.Body>
                <GlassAlertDialog.Footer>
                  <GlassButton
                    variant="tertiary"
                    onPress={() => {
                      setChannelSelectOpen(false);
                      setPendingInstallPath(null);
                    }}
                  >
                    {t("launcher.cancel")}
                  </GlassButton>
                </GlassAlertDialog.Footer>
              </GlassAlertDialog.Dialog>
            </GlassAlertDialog.Container>
          </GlassAlertDialog.Backdrop>
        </GlassAlertDialog>
      )}

      {/* Scan Result Dialog */}
      {scanOpen && scanResult && (
        <GlassAlertDialog
          isOpen
          onOpenChange={(o) => {
            if (!o) {
              setScanOpen(false);
              setScanResult(null);
              setDiskSpace(null);
            }
          }}
        >
          <GlassAlertDialog.Backdrop className="z-[300]">
            <GlassAlertDialog.Container>
              <GlassAlertDialog.Dialog className="sm:max-w-[400px]">
                <GlassAlertDialog.CloseTrigger />
                <GlassAlertDialog.Header>
                  <GlassAlertDialog.Icon
                    status={
                      scanResult.download_bytes === 0
                        ? "success"
                        : diskSpace !== null &&
                            diskSpace.free < scanResult.download_bytes
                          ? "danger"
                          : "info"
                    }
                  />
                  <GlassAlertDialog.Heading>
                    {scanResult.download_bytes === 0
                      ? t("launcher.scan_result_all_valid")
                      : t("launcher.confirm_install")}
                  </GlassAlertDialog.Heading>
                </GlassAlertDialog.Header>
                <GlassAlertDialog.Body>
                  {scanResult.download_bytes === 0 ? (
                    <p className="text-sm text-muted">
                      {t("launcher.no_files_found")}
                    </p>
                  ) : (
                    <div className="space-y-4">
                      {/* Disk space usage bar */}
                      {diskSpace !== null && (
                        <DiskSpaceBar
                          diskSpace={diskSpace}
                          needBytes={scanResult.download_bytes}
                          labels={{
                            used: t("launcher.disk_used"),
                            need: t("launcher.need_download"),
                            free: t("launcher.disk_free_space"),
                          }}
                        />
                      )}
                      {diskSpace === null && (
                        <div className="flex items-center justify-between text-sm">
                          <span className="text-muted">
                            {t("launcher.need_download")}
                          </span>
                          <span className="font-medium text-foreground">
                            {scanResult.missing_files +
                              scanResult.corrupted_files}{" "}
                            {t("launcher.files_count")}，
                            {formatBytes(scanResult.download_bytes)}
                          </span>
                        </div>
                      )}
                      {diskSpace !== null &&
                        diskSpace.free < scanResult.download_bytes && (
                          <p className="text-xs text-red-400">
                            {t("launcher.disk_space_insufficient")}
                          </p>
                        )}
                    </div>
                  )}
                </GlassAlertDialog.Body>
                <GlassAlertDialog.Footer>
                  <GlassButton
                    variant="tertiary"
                    onPress={() => {
                      setScanOpen(false);
                      setScanResult(null);
                      setDiskSpace(null);
                    }}
                  >
                    {t("launcher.cancel")}
                  </GlassButton>
                  <GlassButton
                    variant="primary"
                    disabled={
                      scanResult.download_bytes > 0 &&
                      diskSpace !== null &&
                      diskSpace.free < scanResult.download_bytes
                    }
                    onPress={() => {
                      setScanOpen(false);
                      setScanResult(null);
                      setDiskSpace(null);
                      if (scanResult.download_bytes === 0) {
                        startInstall(false);
                      } else {
                        hasDownloadCache(installPath).then((has) => {
                          if (has) {
                            setConfirmAction("resume-install");
                            setConfirmCheckbox(false);
                          } else {
                            startInstall(false);
                          }
                        });
                      }
                    }}
                  >
                    {scanResult.download_bytes === 0
                      ? t("launcher.start_game")
                      : t("launcher.confirm_install_btn")}
                  </GlassButton>
                </GlassAlertDialog.Footer>
              </GlassAlertDialog.Dialog>
            </GlassAlertDialog.Container>
          </GlassAlertDialog.Backdrop>
        </GlassAlertDialog>
      )}

      {/* Preload confirm dialog — 提示将占用的磁盘空间（与安装确认同款三色条） */}
      {preloadConfirmOpen && (
        <GlassAlertDialog
          isOpen
          onOpenChange={(o) => {
            if (!o) {
              setPreloadConfirmOpen(false);
              setPreloadDiskSpace(null);
            }
          }}
        >
          <GlassAlertDialog.Backdrop className="z-[300]">
            <GlassAlertDialog.Container>
              <GlassAlertDialog.Dialog className="sm:max-w-[400px]">
                <GlassAlertDialog.CloseTrigger />
                <GlassAlertDialog.Header>
                  <GlassAlertDialog.Icon
                    status={
                      preloadDiskSpace !== null &&
                      preloadDiskSpace.free < preloadTotalBytes
                        ? "danger"
                        : "info"
                    }
                  />
                  <GlassAlertDialog.Heading>
                    {t("launcher.preload_confirm_title")}
                  </GlassAlertDialog.Heading>
                </GlassAlertDialog.Header>
                <GlassAlertDialog.Body>
                  <div className="space-y-4">
                    <p className="text-sm text-muted">
                      {t("launcher.preload_confirm_desc", {
                        size: formatBytes(preloadTotalBytes),
                      })}
                    </p>
                    {preloadDiskSpace !== null ? (
                      <DiskSpaceBar
                        diskSpace={preloadDiskSpace}
                        needBytes={preloadTotalBytes}
                        labels={{
                          used: t("launcher.disk_used"),
                          need: t("launcher.need_download"),
                          free: t("launcher.disk_free_space"),
                        }}
                      />
                    ) : (
                      <div className="flex items-center justify-between text-sm">
                        <span className="text-muted">
                          {t("launcher.need_download")}
                        </span>
                        <span className="font-medium text-foreground">
                          {formatBytes(preloadTotalBytes)}
                        </span>
                      </div>
                    )}
                    {preloadDiskSpace !== null &&
                      preloadDiskSpace.free < preloadTotalBytes && (
                        <p className="text-xs text-red-400">
                          {t("launcher.disk_space_insufficient")}
                        </p>
                      )}
                  </div>
                </GlassAlertDialog.Body>
                <GlassAlertDialog.Footer>
                  <GlassButton
                    variant="tertiary"
                    onPress={() => {
                      setPreloadConfirmOpen(false);
                      setPreloadDiskSpace(null);
                    }}
                  >
                    {t("launcher.cancel")}
                  </GlassButton>
                  <GlassButton
                    variant="primary"
                    disabled={
                      preloadDiskSpace !== null &&
                      preloadDiskSpace.free < preloadTotalBytes
                    }
                    onPress={() => {
                      setPreloadConfirmOpen(false);
                      setPreloadDiskSpace(null);
                      handlePreload();
                    }}
                  >
                    {t("launcher.confirm_preload_btn")}
                  </GlassButton>
                </GlassAlertDialog.Footer>
              </GlassAlertDialog.Dialog>
            </GlassAlertDialog.Container>
          </GlassAlertDialog.Backdrop>
        </GlassAlertDialog>
      )}

      {/* Channel Switch Confirmation Dialog */}
      {switchConfirmTarget && detectedChannel && (
        <GlassAlertDialog
          isOpen
          onOpenChange={(o) => {
            if (!o) setSwitchConfirmTarget(null);
          }}
        >
          <GlassAlertDialog.Backdrop className="z-[300]">
            <GlassAlertDialog.Container>
              <GlassAlertDialog.Dialog className="sm:max-w-[400px]">
                <GlassAlertDialog.CloseTrigger />
                <GlassAlertDialog.Header>
                  <GlassAlertDialog.Icon status="warning" />
                  <GlassAlertDialog.Heading>
                    {t("launcher.switch_confirm_title")}
                  </GlassAlertDialog.Heading>
                </GlassAlertDialog.Header>
                <GlassAlertDialog.Body>
                  <p className="text-sm text-muted">
                    {t("launcher.switch_confirm_desc", {
                      from: CHANNEL_LABELS[detectedChannel]?.[lang],
                      to: CHANNEL_LABELS[switchConfirmTarget]?.[lang],
                    })}
                  </p>
                </GlassAlertDialog.Body>
                <GlassAlertDialog.Footer>
                  <GlassButton
                    variant="tertiary"
                    onPress={() => setSwitchConfirmTarget(null)}
                  >
                    {t("launcher.cancel")}
                  </GlassButton>
                  <GlassButton variant="primary" onPress={handleConfirmSwitch}>
                    {t("launcher.switch_confirm_btn")}
                  </GlassButton>
                </GlassAlertDialog.Footer>
              </GlassAlertDialog.Dialog>
            </GlassAlertDialog.Container>
          </GlassAlertDialog.Backdrop>
        </GlassAlertDialog>
      )}
    </>
  );
}

// ========== Game Settings Modal ==========

interface GameSettingsModalProps {
  initialPath: string;
  onClose: () => void;
  onSave: (path: string) => void;
}

function GameSettingsModal({
  initialPath,
  onClose,
  onSave,
}: GameSettingsModalProps) {
  const { t } = useTranslation();
  const [path, setPath] = useState(initialPath);

  const handleBrowse = useCallback(async () => {
    const selected = await browseFolder();
    if (selected) setPath(selected);
  }, []);

  return (
    <GlassModal isOpen onOpenChange={(open) => !open && onClose()}>
      <GlassModal.Backdrop isDismissable>
        <GlassModal.Container size="lg">
          <GlassModal.Dialog className="flex max-h-[calc(100vh-3rem)] flex-col overflow-hidden">
            <GlassModal.Header className="shrink-0">
              <div className="flex items-center justify-between px-5 py-4 border-b border-separator/50">
                <GlassModal.Heading className="text-sm">
                  {t("launcher.game_settings")}
                </GlassModal.Heading>
                <GlassModal.CloseTrigger />
              </div>
            </GlassModal.Header>
            <GlassModal.Body className="min-h-0 flex-1">
              <div className="px-5 py-4 space-y-5">
                <div>
                  <label className="block text-xs font-medium text-muted mb-1.5">
                    {t("launcher.install_path")}
                  </label>
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={path}
                      onChange={(e) => setPath(e.target.value)}
                      className="flex-1 h-9 px-3 rounded-lg lg-field border border-separator text-sm text-foreground outline-none placeholder:text-muted"
                      placeholder="C:\Games\Endfield"
                    />
                    <button
                      type="button"
                      onClick={handleBrowse}
                      className="h-9 px-3 rounded-lg lg-control border border-primary/30 text-xs font-medium text-primary-text hover:bg-primary/20 transition-colors cursor-pointer shrink-0 whitespace-nowrap"
                    >
                      {t("launcher.browse")}
                    </button>
                  </div>
                </div>

                <SettingsDivider />

                <GameLaunchSettingsFields />
              </div>
            </GlassModal.Body>
            <GlassModal.Footer className="shrink-0">
              <div className="flex items-center justify-end gap-2 px-5 py-3 border-t border-separator/50">
                <button
                  type="button"
                  onClick={onClose}
                  className="h-8 px-4 rounded-lg text-xs font-medium text-muted hover:text-foreground lg-hoverable transition-colors cursor-pointer"
                >
                  {t("launcher.cancel")}
                </button>
                <button
                  type="button"
                  onClick={() => onSave(path)}
                  className="h-8 px-4 rounded-lg text-xs font-medium text-primary-foreground bg-primary hover:bg-primary/90 transition-colors cursor-pointer"
                >
                  OK
                </button>
              </div>
            </GlassModal.Footer>
          </GlassModal.Dialog>
        </GlassModal.Container>
      </GlassModal.Backdrop>
    </GlassModal>
  );
}
