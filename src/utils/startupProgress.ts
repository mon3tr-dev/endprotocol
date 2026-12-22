import i18n from "@/i18n";

const STARTUP_TIMEOUT_MS = 45_000;

/**
 * 启动过场动画与主界面之间的过渡时长（毫秒）。
 *
 * 动画总时长见 `src/utils/splashAnimation.ts` 的 `SPLASH_DURATION_MS`；
 * 这里是「动画收尾 → 主界面」的 crossfade 时长。两段加起来约 2.8 秒。
 */
const SPLASH_CROSSFADE_MS = 420;

let trackingStartup = false;
let startupComplete = false;
let progress = 8;
let pendingTasks = 0;
let idleTimer: ReturnType<typeof setTimeout> | undefined;
let timeoutTimer: ReturnType<typeof setTimeout> | undefined;
let readyStatus = "";
let failureActionsBound = false;

/**
 * `index.html` 里那段内联动画脚本挂在 window 上的接口。
 *
 * 动画播完（末帧 Logo 稳定）后会调用 `onSettled`；我们据此把淡出推迟到
 * 「Logo 已经站住」之后，避免出现「Logo 还在变形 → 主界面直接跳出来」的割接。
 */
interface SplashController {
  settled: boolean;
  onSettled: (() => void) | null;
  durationMs: number;
  setDuration?: (ms: number) => void;
}

declare global {
  interface Window {
    __endprotocolSplash?: SplashController;
  }
}

function renderProgress(status?: string) {
  const bar = document.getElementById("startup-splash-ring-bar");
  const percent = document.getElementById("startup-splash-percent");
  if (bar) {
    // 进度环用 pathLength="100" 归一化，dashoffset 就是「还差多少」
    bar.style.strokeDashoffset = String(100 - progress);
    bar.setAttribute("aria-valuenow", String(Math.round(progress)));
    // 0% 时圆头帽会留下一个小圆点，看起来像脏点 —— 整个藏起来
    bar.dataset.empty = progress <= 0 ? "true" : "false";
  }
  if (percent) percent.textContent = `${Math.round(progress)}%`;

  if (status) {
    const statusElement = document.getElementById("startup-splash-status");
    if (statusElement) statusElement.textContent = status;
  }
}

function clearStartupTimers() {
  if (idleTimer) clearTimeout(idleTimer);
  if (timeoutTimer) clearTimeout(timeoutTimer);
  idleTimer = undefined;
  timeoutTimer = undefined;
}

/**
 * 收起 Splash。
 *
 * 动画尚未播完时先等 `onSettled`（Logo 末帧站住）再淡出；
 * 动画已经播完则立即淡出。淡出结束后移除节点，把主界面交还给 React。
 *
 * `immediate` 用于「必须马上让出画面」的场景（如 API 熔断后弹出的错误
 * 提示）：此时不再等动画末帧，直接淡出，否则提示会被 Splash 挡住。
 */
function dismissSplash(immediate = false) {
  const splash = document.getElementById("startup-splash");
  const controller = window.__endprotocolSplash;

  const fade = () => {
    splash?.classList.add("is-hiding");
    setTimeout(() => splash?.remove(), SPLASH_CROSSFADE_MS + 40);
  };

  if (controller && !controller.settled && !immediate) {
    controller.onSettled = () => {
      controller.onSettled = null;
      fade();
    };
    // 兜底：动画脚本若因异常没回调，最多再等 1.2 秒也要收起。
    setTimeout(() => {
      if (controller.onSettled) {
        controller.onSettled = null;
        fade();
      }
    }, 1200);
    return;
  }

  if (controller) controller.onSettled = null;
  fade();
}

function finishWhenIdle() {
  if (!trackingStartup || startupComplete || pendingTasks !== 0) return;

  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    if (!trackingStartup || pendingTasks !== 0) return;

    startupComplete = true;
    clearStartupTimers();
    progress = 100;
    renderProgress(readyStatus);
    dismissSplash();
  }, 650);
}

function setFailureStatus(message: string) {
  const statusElement = document.getElementById(
    "startup-splash-error-status",
  );
  if (statusElement) statusElement.textContent = message;
}

function bindFailureActions() {
  if (failureActionsBound) return;
  failureActionsBound = true;

  const exportButton = document.getElementById("startup-splash-export");
  const openLogsButton = document.getElementById("startup-splash-open-logs");

  if (exportButton) exportButton.textContent = i18n.t("crash.action_export");
  if (openLogsButton)
    openLogsButton.textContent = i18n.t("crash.action_open_logs");

  exportButton?.addEventListener("click", async () => {
    setFailureStatus(i18n.t("crash.action_exporting"));
    try {
      const detail =
        document.getElementById("startup-splash-error-detail")?.textContent ??
        "Startup failure";
      const { exportDiagnostics, revealDiagnostics } = await import(
        "./diagnostics"
      );
      const path = await exportDiagnostics(`Startup failure: ${detail}`);
      await revealDiagnostics(path);
      setFailureStatus(`${i18n.t("crash.action_exported")}: ${path}`);
    } catch (error) {
      setFailureStatus(
        i18n.t("crash.export_failed", { error: String(error) }),
      );
    }
  });

  openLogsButton?.addEventListener("click", async () => {
    try {
      const { openLogDirectory } = await import("./diagnostics");
      await openLogDirectory();
    } catch (error) {
      setFailureStatus(i18n.t("crash.log_dir_failed", { error: String(error) }));
    }
  });
}

function showStartupFailure(detail?: string) {
  bindFailureActions();
  const panel = document.getElementById("startup-splash-error");
  if (panel) panel.hidden = false;
  if (detail) {
    const detailElement = document.getElementById(
      "startup-splash-error-detail",
    );
    if (detailElement) detailElement.textContent = detail;
  }
  setFailureStatus("");
}

/** 启动/重置 45 秒启动看门狗；也用于在配置初始化前覆盖「invoke 永不返回」的卡死场景。 */
export function armStartupTimeout() {
  if (timeoutTimer) clearTimeout(timeoutTimer);
  timeoutTimer = setTimeout(() => {
    if (startupComplete) return;

    trackingStartup = false;
    startupComplete = true;
    clearStartupTimers();
    renderProgress(i18n.t("crash.startup_timeout"));
    showStartupFailure(
      pendingTasks > 0
        ? i18n.t("crash.startup_timeout_detail", { count: pendingTasks })
        : i18n.t("crash.startup_timeout_hint"),
    );
  }, STARTUP_TIMEOUT_MS);
}

export function setStartupPhase(value: number, status: string) {
  if (startupComplete) return;
  progress = Math.max(progress, Math.min(94, value));
  renderProgress(status);
}

export function beginStartupTracking(status: string, ready: string) {
  trackingStartup = true;
  startupComplete = false;
  readyStatus = ready;
  setStartupPhase(34, status);
  armStartupTimeout();
  requestAnimationFrame(() => requestAnimationFrame(finishWhenIdle));
}

export function trackStartupTask<T>(task: Promise<T>): Promise<T> {
  if (!trackingStartup || startupComplete) return task;

  pendingTasks += 1;
  progress = Math.min(92, Math.max(progress, 40) + 5);
  renderProgress();
  if (idleTimer) clearTimeout(idleTimer);

  return task.finally(() => {
    pendingTasks = Math.max(0, pendingTasks - 1);
    progress = Math.min(96, progress + 3);
    renderProgress();
    finishWhenIdle();
  });
}

/** 启动失败：停止跟踪并在 Splash 上展示错误详情与导出/打开日志入口。 */
export function failStartup(status: string, detail?: string) {
  trackingStartup = false;
  startupComplete = true;
  clearStartupTimers();
  renderProgress(status);
  showStartupFailure(detail ?? status);
}

/** 启动被外部原因中止（如 API 熔断）：立即收起 Splash，交给 React 崩溃弹窗提示。 */
export function abortStartup(status: string) {
  trackingStartup = false;
  startupComplete = true;
  clearStartupTimers();
  renderProgress(status);
  dismissSplash(true);
}
