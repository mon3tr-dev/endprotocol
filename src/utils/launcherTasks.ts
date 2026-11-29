/**
 * 启动器长任务 → 后台任务中心的事件桥。
 *
 * # 为什么单独一个文件
 *
 * 游戏更新 / 部署 / 校验 / 预下载 / 切服的进度来自后端 emit 的两条事件
 * （`launcher-progress`、`launcher://switch-progress`），而**发起**这些操作的是
 * 游戏操作面板。面板是页面级组件：切到数据模式、换页、甚至只是滚动到别的
 * 卡片，都可能让面板卸载 —— 任务进度不能跟着组件的生命周期一起消失。
 *
 * 所以分工是：
 * - **面板**负责「我开始了一个什么任务」（标题 / 副标题 / 取消行为）；
 * - **本文件**订阅一次事件流，把进度、阶段、速度与终态写进 `taskStore`，
 *   与面板是否挂载无关。
 *
 * 面板上原有的按钮进度环、悬停浮层**保留**：它们是「在操作按钮上直接看」
 * 的入口，任务面板是「在任何页面上都能看」的第二入口，两者读同一份后端事件。
 */
import i18n from "@/i18n";
import {
  onLauncherProgress,
  onSwitchProgress,
  type DownloadProgress,
} from "@/utils/launcherService";
import {
  beginTask,
  finishTask,
  getTask,
  updateTaskProgress,
  type BackgroundTaskKind,
} from "@/utils/taskStore";

/** 本文件管理的任务类型（都是启动器发起的） */
type LauncherTaskKind =
  | "game-update"
  | "game-verify"
  | "game-preload"
  | "game-switch";

interface LauncherTaskContext {
  kind: LauncherTaskKind;
  title: string;
  subtitle?: string;
  /** 用户点「取消」时执行；不传则任务不可取消 */
  cancel?: () => void | Promise<void>;
}

let activeTaskId: string | null = null;
let listenerStarted = false;

/** 阶段 → i18n 文案。后端阶段名（`InstallStage`）与文案一一对应。 */
function installStageLabel(stage: string): string {
  switch (stage) {
    case "checking":
      return i18n.t("tasks.stage_checking");
    case "comparing":
      return i18n.t("tasks.stage_comparing");
    case "downloading":
      return i18n.t("launcher.downloading");
    case "verifying":
      return i18n.t("launcher.verifying");
    case "verifying_local":
      return i18n.t("launcher.verifying_local");
    case "repairing":
      return i18n.t("launcher.repairing");
    case "applying":
      return i18n.t("launcher.applying");
    case "preloading":
      return i18n.t("launcher.preloading");
    default:
      return i18n.t("tasks.working");
  }
}

/** 切服阶段 → i18n 文案（`SwitchProgress.phase`）。 */
function switchPhaseLabel(phase: string): string {
  switch (phase) {
    case "fetching_from":
      return i18n.t("launcher.fetching_source");
    case "fetching_to":
      return i18n.t("launcher.fetching_target");
    case "fetching_manifest":
      return i18n.t("launcher.fetching_manifest");
    case "comparing":
      return i18n.t("tasks.stage_comparing");
    case "downloading":
      return i18n.t("launcher.switch_downloading");
    case "backing_up":
    case "moving":
      return i18n.t("launcher.switch_replacing");
    default:
      return i18n.t("launcher.switching");
  }
}

/**
 * 安装类进度 → 任务字段。
 *
 * 分子按阶段取：校验 / 修复看 `verified_bytes`（此时 `downloaded` 恒为 0），
 * 其余看 `downloaded`。`checking` / `comparing` 阶段总量未知，`percent: null`
 * 让面板画不确定态，而不是一根停在 0% 的假进度条。
 *
 * ⚠️ **终态不在这里收尾**：`completed` 之后通常还有一次「装完再校验」，
 * 后端会紧接着再发 `checking` / `verifying`。若这里就把任务标成已完成，
 * 同一次用户操作会裂成两条任务（一条「已完成」+ 一条新的「校验中」）。
 * 终态交给发起方在整条链路结束后调 `finishLauncherTask`；
 * 这里只把 `completed` 记成「部署完成、可能还有后续校验」的不确定态。
 */
function applyInstallProgress(taskId: string, p: DownloadProgress): void {
  if (p.stage === "completed") {
    updateTaskProgress(taskId, {
      stage: i18n.t("tasks.stage_deploy_complete"),
      percent: null,
      detail: "",
    });
    return;
  }
  if (p.stage === "error") {
    // 后端在失败 / 被取消时都会发一条 error 终态；此时整条链路必然就此中断。
    finishTask(
      taskId,
      getTask(taskId)?.cancelling ? "cancelled" : "error",
    );
    return;
  }

  const usesVerified =
    p.stage === "verifying" || p.stage === "repairing";
  const doneBytes = usesVerified ? p.verified_bytes : p.downloaded;
  const knownTotal = p.total > 0;
  const indeterminate =
    p.stage === "checking" || p.stage === "comparing" || !knownTotal;

  updateTaskProgress(taskId, {
    stage: installStageLabel(p.stage),
    downloaded: indeterminate ? undefined : doneBytes,
    total: indeterminate ? undefined : p.total,
    percent: indeterminate
      ? null
      : Math.min(100, (doneBytes / p.total) * 100),
    // 空串 = 清掉上一阶段残留的文件名；`undefined` 是「本次不改」。
    detail: p.current_file ?? "",
    itemIndex: p.file_index,
    itemCount: p.file_count,
  });
}

function applySwitchProgress(
  taskId: string,
  p: DownloadProgress & { phase?: string },
): void {
  const phase = p.phase ?? "";
  if (phase === "completed") {
    updateTaskProgress(taskId, {
      stage: i18n.t("tasks.stage_deploy_complete"),
      percent: null,
    });
    return;
  }
  if (phase === "error") {
    finishTask(taskId, getTask(taskId)?.cancelling ? "cancelled" : "error");
    return;
  }

  // downloading 阶段按字节；backing_up / moving 阶段后端把条目序号塞进
  // downloaded/total，仍然可以直接算百分比；其余阶段无量化进度。
  const quantifiable =
    p.total > 0 &&
    (phase === "downloading" || phase === "backing_up" || phase === "moving");

  updateTaskProgress(taskId, {
    stage: switchPhaseLabel(phase),
    downloaded: quantifiable ? p.downloaded : undefined,
    total: quantifiable ? p.total : undefined,
    percent: quantifiable
      ? Math.min(100, (p.downloaded / p.total) * 100)
      : null,
    // 空串 = 清掉上一个阶段的文件名；`undefined` 是「本次不改」。
    detail: p.current_file ?? "",
    itemIndex: p.file_index,
    itemCount: p.file_count,
  });
}

/** 订阅一次事件流；重复调用无副作用。 */
function ensureListener(): void {
  if (listenerStarted) return;
  listenerStarted = true;

  void onLauncherProgress((p) => {
    if (!activeTaskId) return;
    applyInstallProgress(activeTaskId, p);
  });

  void onSwitchProgress((p) => {
    if (!activeTaskId) return;
    applySwitchProgress(activeTaskId, p as DownloadProgress & { phase?: string });
  });
}

/**
 * 面板在**发起操作之前**调用：立刻让任务出现在标题栏（用户点了就有反馈），
 * 之后的阶段与百分比由事件桥补齐。
 *
 * 同一时刻只允许一个启动器长任务：后端本身是串行执行的
 * （`has_active_operation`），同时开两个任务只会在面板里显示两个「进行中」，
 * 其中一个永远不动。因此先收掉上一个仍在跑的任务。
 */
export function startLauncherTask(
  kind: LauncherTaskKind,
  options: Omit<LauncherTaskContext, "kind">,
): string {
  ensureListener();
  if (activeTaskId) finishTask(activeTaskId, "cancelled");

  activeTaskId = beginTask({
    kind: kind as BackgroundTaskKind,
    title: options.title,
    subtitle: options.subtitle,
    stage: i18n.t("tasks.working"),
    percent: null,
    cancel: options.cancel
      ? () => {
          // 先让游戏面板把按钮切成「正在取消…」，再真正发取消请求：
          // 面板与任务面板是同一件事的两个视图，不该一个显示在中、一个还是正常态。
          window.dispatchEvent(new CustomEvent("launcherTaskCancelled"));
          return options.cancel?.();
        }
      : undefined,
  });
  return activeTaskId;
}

/**
 * 面板在操作结束时调用（成功 / 失败 / 用户取消）。
 *
 * 幂等：事件桥通常已经先一步把任务收尾了，这里只兜「后端没有 emit 终态」
 * 的情况（前置失败如目录被占用：一个进度事件都不会发）。
 */
export function finishLauncherTask(
  status: "success" | "error" | "cancelled",
  error?: string,
): void {
  if (!activeTaskId) return;
  finishTask(activeTaskId, status, error ? { error } : {});
  activeTaskId = null;
}

/**
 * 在两个进度流之间手动改阶段（例如「更新完 → 接着校验」）。
 *
 * 后端 `install_or_update` 与 `verify_and_repair` 是两次独立命令，中间那段
 * 没有事件到达；不改阶段的话任务会停在「部署完成」，看起来像卡住了。
 */
export function setLauncherTaskStage(
  stage: string,
  percent: number | null = null,
): void {
  if (!activeTaskId) return;
  updateTaskProgress(activeTaskId, { stage, percent });
}
