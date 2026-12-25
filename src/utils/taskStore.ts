/**
 * 后台任务中心（Background Tasks）的**单一数据源**。
 *
 * # 为什么要有这一层
 *
 * 应用里有一批「跑起来就不该盯着看」的长任务：应用更新下载、游戏更新 /
 * 部署 / 校验 / 预下载、切服、抽卡记录同步、截图 OCR 索引。它们此前各走各的：
 *
 * - 应用更新把进度塞进 **messageStore**（`addProgressMessage`），于是消息中心
 *   里混进一条永远在变的「下载中 37%」，既挤占消息，也和「消息」这个词不符；
 * - 游戏更新 / 校验只有面板按钮上那个悬停浮层，鼠标一移开就看不到；
 * - 抽卡同步绑在页面自己的进度弹窗上，切走页面就再也看不到；
 * - OCR 索引只在图库内联一行。
 *
 * 现在统一成一个「任务」模型：**一份数据结构 + 一处展示**（标题栏铃铛左侧的
 * 后台任务图标 → 面板）。任何长任务只要 `beginTask` / `updateTaskProgress` /
 * `finishTask`，就自动拥有同一套进度、速度、剩余时间、取消与终态展示。
 *
 * # 关键约定
 *
 * 1. **速度 / 剩余时间由这里算**，不由调用方各写一份：只要按字节上报
 *    （`downloaded` / `total`），就自动得到同一口径的速度（1 秒窗口 + 指数
 *    平滑）与 ETA。任务之间因此完全可比。
 * 2. **进度百分比也由这里算**：给了 `downloaded` / `total` 就按字节算；没有
 *    字节量（例如抽卡按卡池推进、OCR 按张数推进）才显式给 `percent`。
 * 3. `percent === null` 表示**不确定态**（检查中 / 获取清单…），界面画循环动画
 *    而不是一根 0% 的死条。
 * 4. 终态任务**保留 8 秒**再自动消失：图标随之隐藏（「只有有后台进程时才显示」
 *    的另一半），这 8 秒是给用户看「刚刚那个跑完了」的余量。
 * 5. 只存在内存里、不落盘：任务与后端正在进行的那次操作一一对应，页面刷新后
 *    前端的调用栈已经没了，把旧任务读回来只会显示一个永远不动的假进度。
 */

/** 任务类型：决定图标、默认标题与取消方式。 */
export type BackgroundTaskKind =
  | "app-update"
  | "game-update"
  | "game-verify"
  | "game-preload"
  | "game-switch"
  | "gacha-sync"
  | "ocr-index";

/** 任务状态。`running` 之外都是终态。 */
export type BackgroundTaskStatus = "running" | "success" | "error" | "cancelled";

export interface BackgroundTask {
  id: string;
  kind: BackgroundTaskKind;
  /** 任务名（已 i18n），例如「更新游戏」 */
  title: string;
  /** 副标题（已 i18n），例如「明日方舟：终末地 · 官服」 */
  subtitle?: string;
  /** 当前阶段（已 i18n），例如「下载中」「部署中」 */
  stage?: string;
  status: BackgroundTaskStatus;
  /** 0–100；`null` = 不确定态 */
  percent: number | null;
  downloadedBytes?: number;
  totalBytes?: number;
  /** 字节/秒（按字节推进的任务才有） */
  speed?: number;
  /** 预计剩余秒数；无法估算时为 `null` */
  eta?: number | null;
  /** 当前文件 / 条目名（只留文件名，避免把整条路径塞进面板） */
  detail?: string;
  itemIndex?: number;
  itemCount?: number;
  /** 失败原因 */
  error?: string;
  /** 取消已发出、底层还在收尾 */
  cancelling?: boolean;
  /** 用户点「取消」时执行（可选：不可取消的任务不显示取消按钮） */
  cancel?: () => void | Promise<void>;
  startedAt: number;
  updatedAt: number;
  finishedAt?: number;
}

/** `beginTask` 的入参。 */
export interface BeginTaskInput {
  kind: BackgroundTaskKind;
  title: string;
  subtitle?: string;
  stage?: string;
  /** 起始百分比；省略时按字节（若有）计算，否则 `null`（不确定态） */
  percent?: number | null;
  cancel?: () => void | Promise<void>;
}

/** `updateTaskProgress` 的入参：只写有变化的字段。 */
export interface TaskProgressPatch {
  stage?: string;
  downloaded?: number;
  total?: number;
  percent?: number | null;
  detail?: string;
  itemIndex?: number;
  itemCount?: number;
}

/** 终态任务在面板里保留多久（毫秒） */
const FINISHED_TASK_LINGER_MS = 8_000;
/** 速度采样窗口（秒）：太短会被事件的抖动带跑，太长则跟不上阶段切换 */
const SPEED_WINDOW_SECONDS = 0.8;
/** 进度事件合并窗口（毫秒）：下载每来一个分片都重渲染一次标题栏没有意义 */
const EMIT_THROTTLE_MS = 120;
/** 同时保留的任务上限（终态任务会很快老化，这里只防失控） */
const MAX_TASKS = 24;

let tasks: BackgroundTask[] = [];
let listeners: Array<() => void> = [];
/** 任务 id → 速度采样（按字节推进的任务才有） */
const speedSamples = new Map<
  string,
  { bytes: number; at: number; speed: number }
>();
let emitTimer: number | null = null;
let lingerTimer: number | null = null;

function emit() {
  if (emitTimer !== null) {
    window.clearTimeout(emitTimer);
    emitTimer = null;
  }
  listeners.forEach((fn) => fn());
  window.dispatchEvent(new CustomEvent("backgroundTasksChanged"));
}

/**
 * 合并高频进度更新后再通知。
 *
 * 游戏下载与更新包下载的进度事件密度远高于人眼所需（后端 120ms 节流 + 每个
 * 分片一次）。每次通知都会重渲染标题栏按钮与（若打开）任务面板，因此统一在
 * 这里合并到 `EMIT_THROTTLE_MS`；`beginTask` / `finishTask` 走 `emit()` 立即通知，
 * 保证「任务出现 / 结束」没有延迟。
 */
function emitSoon() {
  if (emitTimer !== null) return;
  emitTimer = window.setTimeout(() => {
    emitTimer = null;
    emit();
  }, EMIT_THROTTLE_MS);
}

function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(100, Math.max(0, value));
}

function fileName(path: string): string {
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

/** 移除超过保留期限的终态任务；返回是否有变化。 */
function pruneFinished(now = Date.now()): boolean {
  const next = tasks.filter(
    (task) =>
      task.status === "running" ||
      now - (task.finishedAt ?? task.updatedAt) < FINISHED_TASK_LINGER_MS,
  );
  if (next.length === tasks.length) return false;

  const alive = new Set(next.map((task) => task.id));
  for (const id of speedSamples.keys()) {
    if (!alive.has(id)) speedSamples.delete(id);
  }
  tasks = next;
  return true;
}

/**
 * 终态任务到点自动消失。最后一个任务结束后图标要跟着消失，而那时没有任何
 * 事件会再来触发一次刷新 —— 必须靠计时器。
 *
 * 计时器按**最早到期的那个**终态任务排程（而不是固定等 8 秒）：连着结束
 * 两三个任务时，先结束的不会被后结束的拖到更晚才消失。
 */
function scheduleLingerPrune() {
  if (lingerTimer !== null) {
    window.clearTimeout(lingerTimer);
    lingerTimer = null;
  }

  const deadlines = tasks
    .filter((task) => task.status !== "running")
    .map((task) => (task.finishedAt ?? task.updatedAt) + FINISHED_TASK_LINGER_MS);
  if (deadlines.length === 0) return;

  const delay = Math.max(0, Math.min(...deadlines) - Date.now()) + 20;
  lingerTimer = window.setTimeout(() => {
    lingerTimer = null;
    // 无论是否有条目真的到期，先通知一次：图标可能需要收起，
    // 面板里的「已完成」列表也可能刚刚变短。
    if (pruneFinished()) emit();
    scheduleLingerPrune();
  }, delay);
}

/** 全部任务（进行中在前，同组按开始时间倒序）。只读快照。 */
export function getTasks(): BackgroundTask[] {
  // 这里只做静默裁剪：`getTasks` 会被 React 在渲染路径上调用，
  // 在里面发通知会形成「渲染 → notify → 渲染」的回路。
  // 到点自动消失由 `scheduleLingerPrune` 的计时器负责。
  pruneFinished();
  const rank = (task: BackgroundTask) => (task.status === "running" ? 0 : 1);
  return [...tasks].sort(
    (a, b) => rank(a) - rank(b) || b.startedAt - a.startedAt,
  );
}

export function getTask(id: string): BackgroundTask | undefined {
  return tasks.find((task) => task.id === id);
}

/** 正在运行的任务数（标题栏图标的角标 / 显隐判据）。 */
export function getRunningTaskCount(): number {
  pruneFinished();
  return tasks.filter((task) => task.status === "running").length;
}

/** 某个类型当前正在运行的任务（事件桥靠它把进度接到对的任务上）。 */
export function findRunningTask(
  kinds: BackgroundTaskKind | BackgroundTaskKind[],
): BackgroundTask | undefined {
  const wanted = Array.isArray(kinds) ? kinds : [kinds];
  return tasks.find(
    (task) => task.status === "running" && wanted.includes(task.kind),
  );
}

/**
 * 开一个后台任务，返回任务 id。
 *
 * 同类型的**终态**任务会被清掉：同一件事重新跑一次时，面板里不该并排躺着
 * 上一条「已完成」和下一条「进行中」，那看起来像跑了两遍。
 */
export function beginTask(input: BeginTaskInput): string {
  const now = Date.now();
  const id =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `task-${now}-${crypto.getRandomValues(new Uint32Array(1))[0].toString(36).padStart(9, "0").slice(2, 8)}`;

  const task: BackgroundTask = {
    id,
    kind: input.kind,
    title: input.title,
    subtitle: input.subtitle,
    stage: input.stage,
    status: "running",
    percent: input.percent ?? null,
    cancel: input.cancel,
    startedAt: now,
    updatedAt: now,
  };

  tasks = [
    task,
    ...tasks.filter(
      (existing) => !(existing.kind === input.kind && existing.status !== "running"),
    ),
  ].slice(0, MAX_TASKS);

  emit();
  return id;
}

/**
 * 推进任务进度。
 *
 * 只接受 `running` 状态：任务结束后迟到的进度事件不应把终态改回进行中
 * （后端取消后常会再补几条残留事件）。
 */
export function updateTaskProgress(id: string, patch: TaskProgressPatch): void {
  const index = tasks.findIndex((task) => task.id === id);
  if (index < 0) return;

  const task = tasks[index];
  if (task.status !== "running") return;

  const now = Date.now();
  const next: BackgroundTask = { ...task, updatedAt: now };

  if (patch.stage !== undefined) next.stage = patch.stage;
  // `detail` 用空串表示「清掉当前文件名」（`undefined` 一律视为「本次不改」，
  // 否则调用方想“只更新进度”时会被迫把上一轮的文件名一起抹掉）。
  if (patch.detail !== undefined) {
    next.detail = patch.detail === "" ? undefined : fileName(patch.detail);
  }
  if (patch.itemIndex !== undefined) next.itemIndex = patch.itemIndex;
  if (patch.itemCount !== undefined) next.itemCount = patch.itemCount;
  if (typeof patch.total === "number") next.totalBytes = patch.total;
  if (typeof patch.downloaded === "number") next.downloadedBytes = patch.downloaded;

  // 百分比：显式给了就听调用方的（条目数推进之类），否则按字节算。
  if (patch.percent !== undefined) {
    next.percent = patch.percent === null ? null : clampPercent(patch.percent);
  } else if (
    typeof patch.downloaded === "number" ||
    typeof patch.total === "number"
  ) {
    const total = next.totalBytes ?? 0;
    const downloaded = next.downloadedBytes ?? 0;
    next.percent = total > 0 ? clampPercent((downloaded / total) * 100) : null;
  }

  // 速度 / 剩余时间：只在有字节量时算。差分回退（并行 worker 乱序上报）时
  // 重置基准而不是记一个负速度。
  if (typeof patch.downloaded === "number") {
    const sample = speedSamples.get(id);
    if (!sample) {
      speedSamples.set(id, { bytes: patch.downloaded, at: now, speed: 0 });
    } else if (patch.downloaded < sample.bytes) {
      sample.bytes = patch.downloaded;
      sample.at = now;
    } else {
      const seconds = (now - sample.at) / 1000;
      if (seconds >= SPEED_WINDOW_SECONDS) {
        const instant = (patch.downloaded - sample.bytes) / seconds;
        sample.speed =
          sample.speed > 0 ? sample.speed * 0.6 + instant * 0.4 : instant;
        sample.bytes = patch.downloaded;
        sample.at = now;
      }
    }

    const speed = speedSamples.get(id)?.speed ?? 0;
    const total = next.totalBytes ?? 0;
    const downloaded = next.downloadedBytes ?? 0;
    next.speed = speed;
    next.eta =
      speed > 0 && total > downloaded
        ? Math.round((total - downloaded) / speed)
        : null;
  }

  tasks = [...tasks.slice(0, index), next, ...tasks.slice(index + 1)];
  emitSoon();
}

/**
 * 收尾任务。
 *
 * 幂等：已经结束的任务不会被二次改写，因此「发起方的 promise」与「事件桥收到
 * 的终态事件」两条路径都调它也不会互相打架。
 */
export function finishTask(
  id: string,
  status: Exclude<BackgroundTaskStatus, "running">,
  options: { detail?: string; error?: string } = {},
): void {
  const index = tasks.findIndex((task) => task.id === id);
  if (index < 0) return;

  const task = tasks[index];
  if (task.status !== "running") return;

  const now = Date.now();
  tasks = [
    ...tasks.slice(0, index),
    {
      ...task,
      status,
      percent: status === "success" ? 100 : task.percent,
      detail: options.detail !== undefined ? fileName(options.detail) : task.detail,
      error: options.error,
      eta: null,
      speed: 0,
      cancelling: false,
      // 终态不再需要取消句柄：留着会把组件闭包一起留在内存里。
      cancel: undefined,
      updatedAt: now,
      finishedAt: now,
    },
    ...tasks.slice(index + 1),
  ];
  speedSamples.delete(id);
  emit();
  scheduleLingerPrune();
}

/**
 * 用户点「取消」。
 *
 * 只置 `cancelling` 并发起取消，**不直接结束任务**：底层可能还要跑到下一个
 * 检查点（打补丁的大文件、校验中的分卷），提前标终态会显示成「取消了但其实
 * 还在满负荷跑」。真正的终态由发起方的 promise 给出。
 */
export function requestTaskCancel(id: string): void {
  const task = tasks.find((item) => item.id === id);
  if (!task || task.status !== "running" || !task.cancel || task.cancelling) {
    return;
  }

  const cancel = task.cancel;
  tasks = tasks.map((item) =>
    item.id === id ? { ...item, cancelling: true, updatedAt: Date.now() } : item,
  );
  emit();

  try {
    void Promise.resolve(cancel()).catch(() => undefined);
  } catch {
    // 取消回调同步抛错也不该把面板带崩
  }
}

/** 删掉单条任务（终态的条目可以手动清掉）。 */
export function removeTask(id: string): void {
  const next = tasks.filter((task) => task.id !== id);
  if (next.length === tasks.length) return;
  tasks = next;
  speedSamples.delete(id);
  emit();
}

/** 清掉全部终态任务，进行中的保留。 */
export function clearFinishedTasks(): void {
  const next = tasks.filter((task) => task.status === "running");
  if (next.length === tasks.length) return;
  tasks = next;
  emit();
}

export function subscribeTasks(fn: () => void): () => void {
  listeners.push(fn);
  return () => {
    listeners = listeners.filter((listener) => listener !== fn);
  };
}
