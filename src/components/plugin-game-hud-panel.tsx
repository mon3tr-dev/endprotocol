import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { openPath } from "@tauri-apps/plugin-opener";

import { FolderIcon } from "@/components/icons";
import { cn } from "@/lib/cn";
import { addMessage } from "@/utils/messageStore";
import logger from "@/utils/logger";
import {
  formatBytes,
  getGamePlaytime,
  type GamePlaytime,
} from "@/utils/launcherService";
import { findPluginSettingsPage } from "@/plugins/registry";
import { resolveLocalized, type PluginGameChannel } from "@/plugins/types";
import type { RegisteredGame } from "@/plugins/gameRegistry";
import type {
  PluginGameProgress,
  PluginGameStatusInfo,
} from "@/plugins/types";
import {
  CHANNEL_ICON_SRC,
  ICON_PILL_SM,
  PILL_BASE,
  PILL_INTERACTIVE,
  PILL_TEXT,
} from "@/components/game-action/constants";
import { ButtonProgressRing } from "@/components/game-action/button-progress-ring";
import { ElapsedTime } from "@/components/ui/elapsed-time";
import {
  DownloadArrowIcon,
  DownloadProgressBody,
  ProgressFlyout,
} from "@/components/game-action/progress-ui";
import { formatEta } from "@/components/game-action/format";
import {
  computePluginTaskStats,
  isVerifyProgress,
  pluginProgressPercent,
  resolvePluginCarouselItems,
  resolvePluginMainAction,
  resolvePluginProgressTitle,
} from "@/components/game-action/plugin-hud-model";

export interface PluginGameHudPanelProps {
  game: string;
  definition: RegisteredGame;
  installPath: string;
  channel: string;
  statusInfo: PluginGameStatusInfo | null;
  statusReady: boolean;
  busy: string | null;
  localProgress: PluginGameProgress | null;
  cancelPending: boolean;
  onUpdateChannel: (channelId: string) => void;
  onChooseFolder: () => void;
  onStartInstall: () => void;
  onStartVerify: () => void;
  onStartPreload: () => void;
  onCancelPreload: () => void;
  onCancelTask: () => void;
  onLaunch: () => void;
  onStop: () => void;
  onRunPluginAction: (actionId: string) => void;
}

const MENU_ITEM_CLASS =
  "w-full flex items-center gap-3 px-3 py-2.5 text-sm text-foreground/80 rounded-lg lg-hoverable hover:text-foreground transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed";

function MenuGlyph({ path, extra }: { path: string; extra?: string }) {
  return (
    <svg
      className="w-4 h-4 text-foreground/50 shrink-0"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      viewBox="0 0 24 24"
      aria-hidden="true"
    >
      <path d={path} />
      {extra ? <path d={extra} /> : null}
    </svg>
  );
}

function MainActionGlyph({
  kind,
}: {
  kind: ReturnType<typeof resolvePluginMainAction>["icon"];
}) {
  if (kind === "busy") {
    return <DownloadArrowIcon className="w-4 h-4 relative z-10" />;
  }
  if (kind === "spinner") {
    return (
      <svg
        className="w-4 h-4 animate-spin transition-transform duration-200 relative z-10"
        fill="none"
        viewBox="0 0 24 24"
        aria-hidden="true"
      >
        <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
        <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
      </svg>
    );
  }
  return (
    <svg
      className="w-4 h-4 transition-transform duration-200 relative z-10"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      viewBox="0 0 24 24"
      aria-hidden="true"
    >
      {kind === "close" && <path d="M6 18L18 6M6 6l12 12" />}
      {kind === "stop" && <path d="M21 12a9 9 0 11-18 0 9 9 0 0118 0zM10 9v6m4-6v6" />}
      {kind === "download" && (
        <path d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
      )}
      {kind === "update" && (
        <path d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
      )}
      {kind === "play" && (
        <>
          <path d="M14.752 11.168l-3.197-2.132A1 1 0 0010 9.87v4.263a1 1 0 001.555.832l3.197-2.132a1 1 0 000-1.664z" />
          <path d="M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
        </>
      )}
    </svg>
  );
}

function ChannelBadge({ item }: { item: PluginGameChannel }) {
  const src = item.icon || CHANNEL_ICON_SRC[item.id] || null;
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const text = item.short || item.id.slice(0, 2).toUpperCase();
  if (src && failedSrc !== src) {
    return (
      <img
        src={src}
        alt=""
        onError={() => setFailedSrc(src)}
        className="h-full w-full rounded-full object-cover"
      />
    );
  }
  return (
    <span className="flex h-full w-full items-center justify-center rounded-full bg-white/20 text-[10px] font-bold text-white">
      {text}
    </span>
  );
}

/**
 * 插件游戏的终末地同款原生 HUD 面板。
 *
 * 直接渲染在主窗口 React 树中（不使用 iframe）：玻璃 `::before` 能正常模糊壁纸，
 * 汉堡菜单与进度浮层 portal 到 `document.body` 不会被容器裁切。
 */
export function PluginGameHudPanel({
  game,
  definition,
  installPath,
  channel,
  statusInfo,
  statusReady,
  busy,
  localProgress,
  cancelPending,
  onUpdateChannel,
  onChooseFolder,
  onStartInstall,
  onStartVerify,
  onStartPreload,
  onCancelPreload,
  onCancelTask,
  onLaunch,
  onStop,
  onRunPluginAction,
}: PluginGameHudPanelProps) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const navigate = useNavigate();
  const title = resolveLocalized(definition.name, lang) || game;

  const [channelHover, setChannelHover] = useState(false);
  const [btnHovered, setBtnHovered] = useState(false);
  const [carouselIndex, setCarouselIndex] = useState(0);
  const [btnPos, setBtnPos] = useState<{ x: number; y: number } | null>(null);
  const [preloadHovered, setPreloadHovered] = useState(false);
  const [preloadPos, setPreloadPos] = useState<{ x: number; y: number } | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuPos, setMenuPos] = useState<{ left: number; bottom: number } | null>(null);

  const btnRef = useRef<HTMLButtonElement>(null);
  const preloadBtnRef = useRef<HTMLButtonElement>(null);
  const hamburgerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const channels = definition.channels ?? [];
  const activeChannelItem =
    channels.find((c) => c.id === channel) ?? channels[0];
  const channelTargets = channels.filter((c) => c.id !== activeChannelItem?.id);
  // 与终末地完全同源：胶囊高 32px（左半圆圆心 x=16），候选图标直径 24px（r=12），
  // 左内边距 16-12=4px 使最左候选图标与左半圆严格同心；当前渠道图标 32×32 占满右端与收起态。
  const expandedWidth =
    4 + channelTargets.length * 24 + channelTargets.length * 6 + 32;

  const preload = statusInfo?.preload ?? null;
  const preloadProgress = preload?.progress ?? null;
  const preloadRunning = Boolean(preload?.running);
  const mainProgress = useMemo(() => {
    if (preloadRunning) return null;
    const raw = statusInfo?.progress !== undefined ? statusInfo.progress : localProgress;
    return raw && raw.mode !== "preinstall" ? raw : null;
  }, [preloadRunning, statusInfo?.progress, localProgress]);

  const installed = Boolean(statusInfo?.installed);
  const gameRunning = Boolean(statusInfo?.running);
  const taskActive = mainProgress !== null;
  const processName =
    typeof definition.launcher?.processName === "string" &&
    definition.launcher.processName.trim()
      ? definition.launcher.processName.trim()
      : undefined;

  // 本游戏累计运行时长：与终末地一致每 5s 拉取后端快照，切换游戏时先清空避免串显。
  const [playtime, setPlaytime] = useState<GamePlaytime | null>(null);
  useEffect(() => {
    setPlaytime(null);
    if (!processName) return undefined;
    let cancelled = false;
    const refresh = async () => {
      try {
        const snap = await getGamePlaytime(game, processName);
        if (!cancelled) setPlaytime(snap);
      } catch (error) {
        logger.warn(`getGamePlaytime failed for ${game}: ${error}`, "PluginGameHUD");
      }
    };
    void refresh();
    const timer = window.setInterval(refresh, 5000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [game, processName]);

  const mainView = resolvePluginMainAction({
    statusReady: statusReady || Boolean(preloadRunning),
    hasInstallPath: Boolean(installPath),
    installed,
    canResume: Boolean(statusInfo?.canResume),
    hasUpdate: Boolean(statusInfo?.hasUpdate),
    gameRunning,
    busy: busy !== null,
    cancelPending,
    btnHovered,
    canCancelTask: Boolean(definition.launcher?.cancel),
    progress: mainProgress,
    labels: {
      checking: t("launcher.checking"),
      chooseDir: t("plugins.game.choose_dir"),
      installGame: t("launcher.install_game"),
      resumeDownload: t("launcher.resume"),
      updateGame: t("launcher.update_game"),
      startGame: t("launcher.start_game"),
      running: t("launcher.running"),
      stop: t("launcher.stop"),
      installing: t("launcher.installing").replace(/[.…]+$/u, ""),
      downloading: t("launcher.downloading").replace(/[.…]+$/u, ""),
      verifying: t("launcher.verifying").replace(/[.…]+$/u, ""),
      working: t("plugins.game.working"),
      cancelDownload: t("launcher.cancel_download"),
      cancelVerify: t("launcher.cancel_verify"),
      cancelling: t("launcher.cancelling"),
    },
  });

  const settingsPage = definition.pluginId
    ? findPluginSettingsPage(definition.pluginId)
    : undefined;

  useEffect(() => {
    if (!menuOpen) return undefined;
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (menuRef.current?.contains(target) || hamburgerRef.current?.contains(target)) {
        return;
      }
      setMenuOpen(false);
      setMenuPos(null);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setMenuOpen(false);
        setMenuPos(null);
      }
    };
    document.addEventListener("mousedown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [menuOpen]);

  const measureAnchor = (ref: RefObject<HTMLButtonElement | null>, flyoutWidth: number) => {
    if (!ref.current) return null;
    const r = ref.current.getBoundingClientRect();
    let x = r.left + r.width / 2;
    if (x - flyoutWidth / 2 < 8) x = flyoutWidth / 2 + 8;
    if (x + flyoutWidth / 2 > window.innerWidth - 8) {
      x = window.innerWidth - flyoutWidth / 2 - 8;
    }
    return { x, y: r.top - 8 };
  };

  const handleMainClick = () => {
    if (mainView.disabled) return;
    switch (mainView.action) {
      case "choose-folder":
        onChooseFolder();
        break;
      case "cancel-task":
        onCancelTask();
        break;
      case "stop-game":
        onStop();
        break;
      case "start-install":
        onStartInstall();
        break;
      case "launch-game":
        onLaunch();
        break;
      default:
        break;
    }
  };

  const playtimeTotal = playtime
    ? playtime.total_seconds + playtime.session_seconds
    : 0;

  const canCancelMainTask = Boolean(definition.launcher?.cancel);
  const carouselActive = taskActive && !cancelPending;
  // 与终末地一致：按钮上的百分比/速度/ETA 按 1 秒快照节流，避免高频事件导致数字乱跳。
  const buttonStatsRef = useRef({
    at: 0,
    active: false,
    percent: 0,
    speed: 0,
    etaSeconds: null as number | null,
  });
  if (!carouselActive) {
    buttonStatsRef.current.active = false;
  } else if (
    !buttonStatsRef.current.active ||
    Date.now() - buttonStatsRef.current.at >= 1000
  ) {
    const stats = computePluginTaskStats(mainProgress);
    buttonStatsRef.current = {
      at: Date.now(),
      active: true,
      percent: stats.percent,
      speed: stats.speed,
      etaSeconds: stats.etaSeconds,
    };
  }

  // 每 2.8 秒轮换：进度 → 速度 → 剩余时间；悬停显示「取消…」时停住，任务结束复位。
  useEffect(() => {
    if (!carouselActive || (btnHovered && canCancelMainTask)) return undefined;
    const id = window.setInterval(
      () => setCarouselIndex((i) => (i + 1) % 3),
      2800,
    );
    return () => window.clearInterval(id);
  }, [carouselActive, btnHovered, canCancelMainTask]);

  const buttonStats = buttonStatsRef.current;
  const mainVerify = isVerifyProgress(mainProgress);
  const carouselItems = resolvePluginCarouselItems(
    {
      percent: buttonStats.percent,
      speed: buttonStats.speed,
      etaSeconds: buttonStats.etaSeconds,
    },
    mainVerify,
    {
      progressLabel: (percent, verify) =>
        verify
          ? t("launcher.verifying_percent", { percent })
          : t("launcher.downloading_percent", { percent }),
      speedLabel: (speedBps) => `${formatBytes(Math.round(speedBps))}/s`,
      etaLabel: (etaSeconds) =>
        t("launcher.remaining_time", { time: formatEta(etaSeconds) }),
    },
  );
  const cancelTaskLabel = mainVerify
    ? t("launcher.cancel_verify")
    : t("launcher.cancel_download");
  const showHoverCancel = btnHovered && canCancelMainTask;
  const carouselProbes = [
    t("launcher.downloading_percent", { percent: 100 }),
    t("launcher.verifying_percent", { percent: 100 }),
    `${formatBytes(Math.round(999.99 * 1024 * 1024))}/s`,
    t("launcher.remaining_time", { time: "99:59:59" }),
    t("launcher.cancel_download"),
    t("launcher.cancel_verify"),
  ];
  const progressTitle = resolvePluginProgressTitle(mainProgress, {
    downloading: t("launcher.downloading"),
    verifying: t("launcher.verifying"),
    preparing: t("launcher.preparing"),
    working: t("plugins.game.working"),
  });

  const staticLabelProbes = useMemo(
    () => [
      mainView.label,
      t("launcher.install_game"),
      t("launcher.resume"),
      t("launcher.update_game"),
      t("launcher.start_game"),
      `${t("launcher.installing").replace(/[.…]+$/u, "")} 100%`,
      `${t("launcher.downloading").replace(/[.…]+$/u, "")} 100%`,
      t("launcher.cancel_download"),
      t("launcher.cancel_verify"),
      t("launcher.cancelling"),
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [t, mainView.label],
  );

  const preloadPercent = Math.round(pluginProgressPercent(preloadProgress));
  const preloadLabels = [t("launcher.preload_cancel"), `${t("launcher.preloading")} 100%`];

  return (
    <div className="flex flex-col items-end">
      {/* 渠道 + 选目录纯图标入口：与终末地一致放在功能按钮行正上方靠右 */}
      <div className="mb-2 flex items-center justify-end gap-2">
        {channels.length > 1 && activeChannelItem && (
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
              {channelTargets.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  disabled={taskActive || preloadRunning}
                  onClick={() => {
                    onUpdateChannel(item.id);
                    setChannelHover(false);
                  }}
                  aria-label={resolveLocalized(item.label, lang) || item.id}
                  title={resolveLocalized(item.label, lang) || item.id}
                  tabIndex={channelHover ? 0 : -1}
                  style={{
                    opacity: channelHover ? 1 : 0,
                    pointerEvents: channelHover ? "auto" : "none",
                  }}
                  className="block h-6 w-6 shrink-0 rounded-full overflow-hidden transition-[opacity,transform] duration-150 hover:scale-110 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  <ChannelBadge item={item} />
                </button>
              ))}
              <div
                title={`${title} · ${resolveLocalized(activeChannelItem.label, lang) || activeChannelItem.id}`}
                aria-label={resolveLocalized(activeChannelItem.label, lang) || activeChannelItem.id}
                className="relative h-8 w-8 shrink-0 overflow-hidden rounded-full"
              >
                <ChannelBadge item={activeChannelItem} />
              </div>
            </div>
          </div>
        )}

        <button
          type="button"
          onClick={onChooseFolder}
          disabled={taskActive || preloadRunning}
          aria-label={t("plugins.game.choose_dir")}
          title={`${t("plugins.game.choose_dir")}${installPath ? `\n${installPath}` : ""}`}
          className={`${ICON_PILL_SM} ${PILL_INTERACTIVE}`}
        >
          <FolderIcon className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* 主功能按钮行：与终末地完全同一组胶囊常量与排版 */}
      <div className="relative flex flex-wrap items-center justify-end gap-2 lg:inline-flex lg:flex-nowrap">
        {/* 本游戏累计运行时长（后端按进程独立计时），与终末地一样放在主按钮行最左侧；不显示版本胶囊 */}
        {installed && processName && playtime && (
          <div
            className={`${PILL_BASE} ${PILL_TEXT} gap-1.5 px-4 tabular-nums`}
            title={t("launcher.playtime_tooltip", { game: title })}
          >
            <svg
              className="w-3.5 h-3.5"
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
              aria-hidden="true"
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

        {/* 预下载进行中：点击取消，进度环 + 文案探针 + 悬停进度浮层 */}
        {installed && preloadRunning && (
          <button
            ref={preloadBtnRef}
            type="button"
            onClick={onCancelPreload}
            onMouseEnter={() => {
              setPreloadHovered(true);
              setPreloadPos(measureAnchor(preloadBtnRef, 256));
            }}
            onMouseLeave={() => {
              setPreloadHovered(false);
              setPreloadPos(null);
            }}
            className={`${PILL_BASE} ${PILL_INTERACTIVE} ${PILL_TEXT} relative px-4 gap-2`}
            title={t("launcher.preload_cancel")}
          >
            <div
              className={`absolute inset-0 z-0 rounded-full bg-rose-400/20 transition-opacity duration-300 pointer-events-none ${
                preloadHovered ? "opacity-100" : "opacity-0"
              }`}
            />
            <DownloadArrowIcon className="relative z-10 w-4 h-4" />
            <span className="relative z-10 grid place-items-center">
              {preloadLabels.map((probe) => (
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

        {preloadHovered && preloadRunning && preloadPos && (
          <ProgressFlyout pos={preloadPos}>
            <DownloadProgressBody
              downloaded={Number(preloadProgress?.downloaded ?? 0)}
              total={Number(preloadProgress?.total ?? 0)}
              speed={Number(preloadProgress?.speed ?? 0)}
              currentFile={preloadProgress?.currentFile ?? null}
              calculatingLabel={t("launcher.calculating")}
            />
            <div className="mt-2 text-[10px] text-white/40 text-center">
              {t("launcher.preload_cancel")}
            </div>
          </ProgressFlyout>
        )}

        {/* 预下载可开始 / 已完成 */}
        {installed &&
          preload?.available &&
          !preloadRunning &&
          !preload?.completed && (
            <button
              type="button"
              onClick={onStartPreload}
              disabled={taskActive || busy !== null}
              className={`${PILL_BASE} ${PILL_INTERACTIVE} ${PILL_TEXT} px-4 gap-2`}
              aria-label={t("launcher.preload")}
              title={t("launcher.preload_tooltip")}
            >
              <svg
                className="w-4 h-4"
                fill="none"
                stroke="currentColor"
                viewBox="0 0 24 24"
                aria-hidden="true"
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

        {installed && preload?.available && preload.completed && !preloadRunning && (
          <div className={`${PILL_BASE} ${PILL_TEXT} gap-1.5 px-3 text-emerald-400/80`}>
            <svg
              className="w-4 h-4"
              fill="none"
              stroke="currentColor"
              strokeWidth={2}
              viewBox="0 0 24 24"
              aria-hidden="true"
            >
              <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
            </svg>
            <span>{t("launcher.preloaded")}</span>
          </div>
        )}

        {/* 主操作按钮 */}
        <div className="relative self-center">
          <button
            ref={btnRef}
            type="button"
            onClick={handleMainClick}
            onMouseEnter={() => {
              setBtnHovered(true);
              setBtnPos(measureAnchor(btnRef, 256));
            }}
            onMouseLeave={() => {
              setBtnHovered(false);
              setBtnPos(null);
            }}
            disabled={mainView.disabled}
            className={`${PILL_BASE} ${PILL_INTERACTIVE} relative min-w-[120px] px-5 gap-2.5 text-sm font-semibold text-white active:scale-95 justify-center ${
              mainView.danger ? "lg-edge-danger !text-danger-text" : ""
            }`}
          >
            <div
              className={`absolute inset-0 z-0 rounded-full bg-rose-400/20 transition-opacity duration-300 pointer-events-none ${
                (mainView.danger || taskActive) && btnHovered ? "opacity-100" : "opacity-0"
              }`}
            />
            {mainView.showProgressRing && (
              <ButtonProgressRing progress={mainView.progressPercent} />
            )}
            <MainActionGlyph kind={mainView.icon} />
            {carouselActive ? (
              /* 下载/校验中：与终末地相同的三段轮播（进度 / 速度 / 剩余时间），悬停显示取消 */
              <span className="relative z-10 grid place-items-center">
                {carouselProbes.map((probe, i) => (
                  <span
                    key={`carousel-probe-${i}`}
                    aria-hidden="true"
                    className="col-start-1 row-start-1 whitespace-nowrap invisible"
                  >
                    {probe}
                  </span>
                ))}
                {carouselItems.map((item, i) => {
                  const active = !showHoverCancel && i === carouselIndex;
                  return (
                    <span
                      key={`carousel-item-${i}`}
                      aria-hidden={!active}
                      className={`col-start-1 row-start-1 whitespace-nowrap ${
                        active ? "animate-fade-in" : "invisible"
                      }`}
                    >
                      {item}
                    </span>
                  );
                })}
                {canCancelMainTask && (
                  <span
                    aria-hidden={!showHoverCancel}
                    className={`col-start-1 row-start-1 whitespace-nowrap ${
                      showHoverCancel ? "animate-fade-in" : "invisible"
                    }`}
                  >
                    {cancelTaskLabel}
                  </span>
                )}
              </span>
            ) : (
              <span className="relative z-10 grid place-items-center">
                {staticLabelProbes.map((probe, i) => (
                  <span
                    key={`${i}-${probe}`}
                    aria-hidden="true"
                    className="col-start-1 row-start-1 whitespace-nowrap invisible"
                  >
                    {probe}
                  </span>
                ))}
                <span className="col-start-1 row-start-1 whitespace-nowrap animate-fade-in">
                  {mainView.label}
                </span>
              </span>
            )}
          </button>
        </div>

        {btnHovered && taskActive && btnPos && mainProgress && (
          <ProgressFlyout pos={btnPos}>
            <div className="mb-1.5 text-xs font-medium text-white/80 truncate">
              {progressTitle}
            </div>
            <DownloadProgressBody
              downloaded={Number(mainProgress.downloaded ?? 0)}
              total={Number(mainProgress.total ?? 0)}
              speed={Number(mainProgress.speed ?? 0)}
              currentFile={
                mainProgress.currentFile &&
                mainProgress.currentFile !== mainProgress.label
                  ? mainProgress.currentFile
                  : null
              }
              calculatingLabel={t("launcher.calculating")}
            />
            {definition.launcher?.cancel && (
              <div className="mt-2 text-[10px] text-white/40 text-center">
                {isVerifyProgress(mainProgress)
                  ? t("launcher.cancel_verify")
                  : t("launcher.cancel_download")}
              </div>
            )}
          </ProgressFlyout>
        )}

        {/* 汉堡菜单按钮 */}
        <button
          ref={hamburgerRef}
          type="button"
          aria-label={t("launcher.game_settings")}
          title={t("launcher.game_settings")}
          onClick={() => {
            const next = !menuOpen;
            setMenuOpen(next);
            if (next && hamburgerRef.current) {
              const r = hamburgerRef.current.getBoundingClientRect();
              const fw = 208;
              const left = Math.max(8, Math.min(r.right - fw, window.innerWidth - fw - 8));
              setMenuPos({
                left,
                bottom: Math.max(8, window.innerHeight - r.top + 8),
              });
            } else {
              setMenuPos(null);
            }
          }}
          className={`${PILL_BASE} ${PILL_INTERACTIVE} ${PILL_TEXT} w-11 justify-center`}
        >
          <svg
            className="w-4 h-4"
            fill="none"
            stroke="currentColor"
            viewBox="0 0 24 24"
            aria-hidden="true"
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={2}
              d="M4 6h16M4 12h16M4 18h16"
            />
          </svg>
        </button>

        {menuOpen &&
          menuPos &&
          createPortal(
            <div
              ref={menuRef}
              data-flyout-menu
              data-plugin-hud-menu={game}
              className="lg-regular fixed z-[200] w-52 rounded-xl border border-separator/60 p-1 animate-scale-in overflow-y-auto"
              style={{ left: menuPos.left, bottom: menuPos.bottom, maxHeight: "min(60vh, 420px)" }}
            >
              {settingsPage && (
                <button
                  type="button"
                  onClick={() => {
                    setMenuOpen(false);
                    setMenuPos(null);
                    navigate(settingsPage.path);
                  }}
                  className={MENU_ITEM_CLASS}
                >
                  <MenuGlyph
                    path="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.066 2.573c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.573 1.066c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.066-2.573c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z"
                    extra="M15 12a3 3 0 11-6 0 3 3 0 016 0z"
                  />
                  {t("launcher.game_settings")}
                </button>
              )}

              {definition.launcher?.verify && (
                <button
                  type="button"
                  disabled={taskActive || preloadRunning || busy !== null || !installPath}
                  onClick={() => {
                    setMenuOpen(false);
                    setMenuPos(null);
                    onStartVerify();
                  }}
                  className={MENU_ITEM_CLASS}
                >
                  <MenuGlyph path="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z" />
                  {t("launcher.verify_integrity")}
                </button>
              )}

              <button
                type="button"
                disabled={!installPath}
                onClick={() => {
                  setMenuOpen(false);
                  setMenuPos(null);
                  if (!installPath) return;
                  openPath(installPath).catch((error) => {
                    logger.warn(`openPath failed for ${installPath}: ${error}`, "PluginGameHUD");
                    addMessage({
                      type: "warn",
                      title: t("plugins.game.action_failed"),
                      body: error instanceof Error ? error.message : String(error),
                      tag: "plugins-game",
                    });
                  });
                }}
                className={MENU_ITEM_CLASS}
              >
                <MenuGlyph path="M3 7v10a2 2 0 002 2h14a2 2 0 002-2V9a2 2 0 00-2-2h-6l-2-2H5a2 2 0 00-2 2z" />
                {t("plugins.game.open_dir")}
              </button>

              {definition.launcher?.actions && definition.launcher.actions.length > 0 && (
                <div className="my-1 border-t border-separator/50" />
              )}
              {definition.launcher?.actions?.map((action) => (
                <button
                  key={action.id}
                  type="button"
                  disabled={busy !== null || action.disabled}
                  title={
                    action.description
                      ? resolveLocalized(action.description, lang)
                      : undefined
                  }
                  onClick={() => {
                    setMenuOpen(false);
                    setMenuPos(null);
                    onRunPluginAction(action.id);
                  }}
                  className={cn(
                    MENU_ITEM_CLASS,
                    action.tone === "danger" && "!text-danger-text",
                    action.tone === "primary" && "!text-primary-text",
                  )}
                >
                  <MenuGlyph path="M14.752 11.168l-3.197-2.132A1 1 0 0010 9.87v4.263a1 1 0 001.555.832l3.197-2.132a1 1 0 000-1.664z" extra="M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
                  {resolveLocalized(action.label, lang) || action.id}
                </button>
              ))}
            </div>,
            document.body,
          )}
      </div>
    </div>
  );
}
