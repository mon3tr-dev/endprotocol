import type { PluginGameProgress } from "@/plugins/types";

export type PluginMainActionKind =
  | "choose-folder"
  | "cancel-task"
  | "stop-game"
  | "start-install"
  | "launch-game"
  | "none";

export type PluginMainIconKind =
  | "download"
  | "update"
  | "play"
  | "stop"
  | "close"
  | "spinner"
  | "busy";

export interface PluginMainLabels {
  checking: string;
  chooseDir: string;
  installGame: string;
  resumeDownload: string;
  updateGame: string;
  startGame: string;
  running: string;
  stop: string;
  installing: string;
  downloading: string;
  verifying: string;
  working: string;
  cancelDownload: string;
  cancelVerify: string;
  cancelling: string;
}

export interface PluginMainViewInput {
  statusReady: boolean;
  hasInstallPath: boolean;
  installed: boolean;
  canResume?: boolean;
  hasUpdate: boolean;
  gameRunning: boolean;
  busy: boolean;
  cancelPending: boolean;
  btnHovered: boolean;
  canCancelTask: boolean;
  progress: PluginGameProgress | null | undefined;
  labels: PluginMainLabels;
}

export interface PluginMainActionView {
  action: PluginMainActionKind;
  label: string;
  icon: PluginMainIconKind;
  showProgressRing: boolean;
  progressPercent: number;
  danger: boolean;
  disabled: boolean;
}

export function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, value));
}

export function pluginProgressPercent(
  progress: PluginGameProgress | null | undefined,
): number {
  if (!progress) return 0;
  if (typeof progress.percent === "number" && Number.isFinite(progress.percent)) {
    return clampPercent(progress.percent);
  }
  const total = Number(progress.total ?? 0);
  if (total > 0) {
    return clampPercent((Number(progress.downloaded ?? 0) / total) * 100);
  }
  return 0;
}

export function isVerifyProgress(
  progress: PluginGameProgress | null | undefined,
): boolean {
  if (!progress) return false;
  if (progress.mode === "verify") return true;
  const stage = String(progress.stage ?? "").toLowerCase();
  return stage.includes("verif");
}

export interface PluginTaskStats {
  percent: number;
  speed: number;
  etaSeconds: number | null;
}

/** 按钮轮播用的每秒快照数据：整数百分比、字节/秒速度，以及按当前速度估算的剩余秒数（未知为 null）。 */
export function computePluginTaskStats(
  progress: PluginGameProgress | null | undefined,
): PluginTaskStats {
  const downloaded = Math.max(0, Number(progress?.downloaded ?? 0) || 0);
  const total = Math.max(0, Number(progress?.total ?? 0) || 0);
  const speed = Math.max(0, Number(progress?.speed ?? 0) || 0);
  const etaSeconds =
    total > downloaded && speed > 0
      ? Math.max(0, Math.round((total - downloaded) / speed))
      : null;
  return {
    percent: Math.floor(pluginProgressPercent(progress)),
    speed,
    etaSeconds,
  };
}

export interface PluginCarouselFormatters {
  progressLabel: (percent: number, verify: boolean) => string;
  speedLabel: (speedBps: number) => string;
  etaLabel: (etaSeconds: number) => string;
}

/** 终末地同款三段轮播文案：进度（下载中/校验中 N%）/ 速度 / 剩余时间。 */
export function resolvePluginCarouselItems(
  stats: PluginTaskStats,
  verify: boolean,
  formatters: PluginCarouselFormatters,
): [string, string, string] {
  return [
    formatters.progressLabel(stats.percent, verify),
    stats.speed > 0 ? formatters.speedLabel(stats.speed) : "—",
    stats.etaSeconds !== null
      ? formatters.etaLabel(stats.etaSeconds)
      : "—",
  ];
}

/** 进度浮层标题：下载阶段固定短文案「下载中」，不再直接展示原生内部状态长句。 */
export function resolvePluginProgressTitle(
  progress: PluginGameProgress | null | undefined,
  labels: { downloading: string; verifying: string; preparing: string; working: string },
): string {
  if (!progress) return labels.working;
  if (isVerifyProgress(progress)) return labels.verifying;
  const stage = String(progress.stage ?? "").toLowerCase();
  if (stage === "manifest") return labels.preparing;
  if (stage === "downloading") return labels.downloading;
  return progress.label || labels.working;
}

/** 推导插件游戏主按钮的状态（与终末地主按钮分支顺序一致，纯函数便于单测）。 */
export function resolvePluginMainAction(
  input: PluginMainViewInput,
): PluginMainActionView {
  const { labels } = input;
  if (!input.statusReady) {
    return {
      action: "none",
      label: labels.checking,
      icon: "spinner",
      showProgressRing: false,
      progressPercent: 0,
      danger: false,
      disabled: true,
    };
  }

  const taskProgress = input.progress ?? null;
  const taskActive = taskProgress !== null;
  if (input.cancelPending) {
    return {
      action: "cancel-task",
      label: labels.cancelling,
      icon: "spinner",
      showProgressRing: true,
      progressPercent: pluginProgressPercent(taskProgress),
      danger: false,
      disabled: true,
    };
  }

  if (taskActive) {
    const percent = pluginProgressPercent(taskProgress);
    const verify = isVerifyProgress(taskProgress);
    // 按钮文案只走固定短文案，长描述（如 manifest 说明）只放悬停浮层，避免按钮宽度抖动。
    const baseLabel = verify ? labels.verifying : labels.downloading;
    const normalLabel = percent > 0 ? `${baseLabel} ${Math.round(percent)}%` : baseLabel;
    if (input.canCancelTask) {
      return {
        action: "cancel-task",
        label: input.btnHovered
          ? verify
            ? labels.cancelVerify
            : labels.cancelDownload
          : normalLabel,
        icon: input.btnHovered ? "close" : "busy",
        showProgressRing: true,
        progressPercent: percent,
        danger: false,
        disabled: false,
      };
    }
    return {
      action: "none",
      label: normalLabel,
      icon: "busy",
      showProgressRing: true,
      progressPercent: percent,
      danger: false,
      disabled: true,
    };
  }

  if (input.busy) {
    return {
      action: "none",
      label: labels.working,
      icon: "spinner",
      showProgressRing: true,
      progressPercent: 0,
      danger: false,
      disabled: true,
    };
  }

  if (input.gameRunning) {
    return {
      action: "stop-game",
      label: input.btnHovered ? labels.stop : labels.running,
      icon: input.btnHovered ? "close" : "stop",
      showProgressRing: false,
      progressPercent: 0,
      danger: true,
      disabled: false,
    };
  }

  if (!input.hasInstallPath) {
    return {
      action: "choose-folder",
      label: labels.chooseDir,
      icon: "download",
      showProgressRing: false,
      progressPercent: 0,
      danger: false,
      disabled: false,
    };
  }

  if (!input.installed) {
    return {
      action: "start-install",
      label: input.canResume ? labels.resumeDownload : labels.installGame,
      icon: "download",
      showProgressRing: false,
      progressPercent: 0,
      danger: false,
      disabled: false,
    };
  }

  if (input.hasUpdate) {
    return {
      action: "start-install",
      label: labels.updateGame,
      icon: "update",
      showProgressRing: false,
      progressPercent: 0,
      danger: false,
      disabled: false,
    };
  }

  return {
    action: "launch-game",
    label: labels.startGame,
    icon: "play",
    showProgressRing: false,
    progressPercent: 0,
    danger: false,
    disabled: false,
  };
}
