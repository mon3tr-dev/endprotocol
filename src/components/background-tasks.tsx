import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { MorphIcon } from "morphicons/react";
import {
  Activity,
  ArrowLeftRight,
  CircleCheck,
  CircleX,
  CloudDownload,
  Gamepad2,
  ScanText,
  ShieldCheck,
  Sparkles,
  TriangleAlert,
  X,
} from "lucide";
import type { IconNode } from "morphicons";
import { cn } from "@/lib/cn";
import {
  clearFinishedTasks,
  getRunningTaskCount,
  getTasks,
  removeTask,
  requestTaskCancel,
  subscribeTasks,
  type BackgroundTask,
  type BackgroundTaskKind,
} from "@/utils/taskStore";

/**
 * 任务类型 → 图标。用 lucide 的图标节点（`IconNode`）交给 `MorphIcon`，
 * 与项目其余图标同一套渲染管线（内联 SVG，可随主题换色）。
 */
const TASK_ICONS: Record<BackgroundTaskKind, IconNode> = {
  "app-update": CloudDownload,
  "game-update": Gamepad2,
  "game-verify": ShieldCheck,
  "game-preload": CloudDownload,
  "game-switch": ArrowLeftRight,
  "gacha-sync": Sparkles,
  "ocr-index": ScanText,
};

/** 阶段文案的统一格式：`下载中 37%`。不确定态只显示阶段名。 */
export function formatTaskPercent(percent: number | null): string {
  if (percent === null) return "";
  return `${Math.floor(percent)}%`;
}

/** 剩余时间：与启动器面板同一套 `m:ss` / `h:mm:ss` 口径。 */
export function formatTaskEta(seconds: number | null | undefined): string {
  if (!seconds || seconds <= 0) return "";
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  return h > 0
    ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`
    : `${m}:${String(s).padStart(2, "0")}`;
}

/** 字节数 → `12.3 MB`。与 `launcherService.formatBytes` 同口径，避免两处显示不一致。 */
export function formatTaskBytes(bytes: number | undefined): string {
  if (!bytes || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const k = 1024;
  const i = Math.min(
    units.length - 1,
    Math.floor(Math.log(bytes) / Math.log(k)),
  );
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(2))} ${units[i]}`;
}

/**
 * 后台任务图标的角标/状态：进行中显示数量，结束后短暂显示结果色。
 *
 * 「只有有后台进程时才显示」的判据就是这里返回的 `null` —— 没有任务时整枚
 * 按钮不渲染，标题栏不会为它长期留一个空位。
 */
function useBackgroundTasks(): {
  tasks: BackgroundTask[];
  runningCount: number;
} {
  // `useSyncExternalStore` 的等价手写版本：任务列表每次都是新数组，
  // getSnapshot 直接用 `getTasks()` 会每帧返回新引用导致无限重渲染，
  // 所以这里用订阅 + state 缓存，只在真正 notify 时刷新。
  const [tasks, setTasks] = useState<BackgroundTask[]>(() => getTasks());
  const [runningCount, setRunningCount] = useState(() => getRunningTaskCount());

  useEffect(
    () =>
      subscribeTasks(() => {
        setTasks(getTasks());
        setRunningCount(getRunningTaskCount());
      }),
    [],
  );

  return { tasks, runningCount };
}

/** 单条任务的进度条。不确定态画一段循环扫过的光带，而不是 0% 的死条。 */
function TaskProgressBar({ task }: { task: BackgroundTask }) {
  const indeterminate = task.percent === null;
  const value = task.percent ?? 0;
  const failed = task.status === "error";
  const done = task.status === "success";
  const cancelled = task.status === "cancelled";

  return (
    <div
      className="relative mt-2 h-1.5 w-full overflow-hidden rounded-full bg-foreground/10"
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={indeterminate ? undefined : Math.round(value)}
    >
      {indeterminate ? (
        task.status === "running" ? (
          <div className="task-progress-indeterminate h-full w-1/3 rounded-full bg-primary" />
        ) : null
      ) : (
        <div
          className={cn(
            "h-full rounded-full transition-[width] duration-300 ease-out",
            failed
              ? "bg-danger"
              : done
                ? "bg-success"
                : cancelled
                  ? "bg-foreground/30"
                  : "bg-primary",
          )}
          style={{ width: `${value}%` }}
        />
      )}
    </div>
  );
}

function TaskRow({ task }: { task: BackgroundTask }) {
  const { t } = useTranslation();
  const running = task.status === "running";
  const Icon = TASK_ICONS[task.kind];

  const statusLine = (() => {
    if (task.status === "success") return t("tasks.status_done", "已完成");
    if (task.status === "cancelled") return t("tasks.status_cancelled", "已取消");
    if (task.status === "error") {
      return task.error ?? t("tasks.status_failed", "失败");
    }
    if (task.cancelling) return t("tasks.cancelling", "正在取消…");
    return task.stage ?? t("tasks.working", "进行中…");
  })();

  const percentText = formatTaskPercent(task.percent);
  const speedText =
    running && task.speed && task.speed > 0
      ? `${formatTaskBytes(Math.round(task.speed))}/s`
      : "";
  const etaText =
    running && task.eta ? t("tasks.eta", { time: formatTaskEta(task.eta) }) : "";
  const bytesText =
    running && task.totalBytes
      ? `${formatTaskBytes(task.downloadedBytes)} / ${formatTaskBytes(task.totalBytes)}`
      : "";
  const itemsText =
    running && task.itemCount ? `${task.itemIndex ?? 0}/${task.itemCount}` : "";

  return (
    <div className="group rounded-xl px-3 py-2.5 transition-colors hover:bg-foreground/[0.04]">
      <div className="flex items-start gap-2.5">
        <span
          className={cn(
            "mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg",
            task.status === "error"
              ? "bg-danger/15 text-danger-text"
              : task.status === "success"
                ? "bg-success/15 text-success-text"
                : "bg-primary/15 text-primary-text",
          )}
        >
          {running ? (
            <MorphIcon
              icon={Icon}
              size={14}
              className={task.kind === "gacha-sync" ? "animate-pulse" : undefined}
              aria-hidden
            />
          ) : task.status === "success" ? (
            <MorphIcon icon={CircleCheck} size={14} aria-hidden />
          ) : task.status === "error" ? (
            <MorphIcon icon={TriangleAlert} size={14} aria-hidden />
          ) : (
            <MorphIcon icon={CircleX} size={14} aria-hidden />
          )}
        </span>

        <div className="min-w-0 flex-1">
          <div className="flex items-baseline gap-2">
            <p className="min-w-0 flex-1 truncate text-xs font-medium text-foreground">
              {task.title}
            </p>
            {percentText && running ? (
              <span className="shrink-0 text-[11px] font-semibold tabular-nums text-primary-text">
                {percentText}
              </span>
            ) : null}
            {running && task.cancel ? (
              <button
                type="button"
                onClick={() => requestTaskCancel(task.id)}
                disabled={task.cancelling}
                className="shrink-0 rounded-md px-1.5 py-0.5 text-[10px] text-muted transition-colors hover:text-danger-text disabled:opacity-50"
              >
                {task.cancelling
                  ? t("tasks.cancelling", "正在取消…")
                  : t("tasks.cancel", "取消")}
              </button>
            ) : !running ? (
              <button
                type="button"
                onClick={() => removeTask(task.id)}
                aria-label={t("tasks.dismiss", "移除")}
                className="shrink-0 rounded p-0.5 text-muted/50 opacity-0 transition-opacity hover:text-foreground group-hover:opacity-100"
              >
                <MorphIcon icon={X} size={10} aria-hidden />
              </button>
            ) : null}
          </div>

          {task.subtitle ? (
            <p className="mt-0.5 truncate text-[10px] text-muted">{task.subtitle}</p>
          ) : null}

          <TaskProgressBar task={task} />

          <div className="mt-1 flex items-center gap-2 text-[10px] text-muted/80">
            <span className="min-w-0 flex-1 truncate">{statusLine}</span>
            {itemsText ? <span className="shrink-0 tabular-nums">{itemsText}</span> : null}
            {bytesText ? <span className="shrink-0 tabular-nums">{bytesText}</span> : null}
            {speedText ? <span className="shrink-0 tabular-nums">{speedText}</span> : null}
            {etaText ? <span className="shrink-0 tabular-nums">{etaText}</span> : null}
          </div>

          {task.detail ? (
            <p className="mt-0.5 truncate text-[10px] text-muted/50" title={task.detail}>
              {task.detail}
            </p>
          ) : null}
        </div>
      </div>
    </div>
  );
}

/**
 * 后台任务面板。
 *
 * 与消息抽屉（`AppInfoDrawer`）刻意不同：这里是**贴着图标的下拉浮层**而不是
 * 全屏抽屉/底部抽屉 —— 它是用户「顺手瞄一眼进度」的地方，不该打断当前页面。
 * 点浮层外面就收起，不做 backdrop。
 */
function BackgroundTasksPanel({
  anchor,
  onClose,
}: {
  anchor: { left: number; top: number; width: number };
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { tasks } = useBackgroundTasks();
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (panelRef.current?.contains(target)) return;
      if ((target as HTMLElement)?.closest?.("[data-background-tasks-trigger]")) {
        return;
      }
      onClose();
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [onClose]);

  const finished = tasks.filter((task) => task.status !== "running").length;
  const WIDTH = 340;
  // 右对齐到图标右缘，且不越出视口。
  const left = Math.max(
    8,
    Math.min(anchor.left + anchor.width - WIDTH, window.innerWidth - WIDTH - 8),
  );
  // 面板一律向下展开，高度**按剩余空间**收口：标题栏在顶部时能开满 420px，
  // 窗口很矮或图标位置偏下时自动变矮并内部滚动，而不是整块溢出视口。
  const top = Math.max(8, anchor.top);
  const maxHeight = Math.max(160, Math.min(420, window.innerHeight - top - 16));

  return createPortal(
    <div
      ref={panelRef}
      data-background-tasks-panel
      className="lg-regular lg-float-in fixed z-[10006] flex flex-col overflow-hidden rounded-xl p-1"
      style={{ left, top, width: WIDTH, maxHeight }}
      role="dialog"
      aria-label={t("tasks.title", "后台任务")}
    >
      <div className="flex items-center justify-between px-2.5 py-1.5">
        <span className="text-[11px] font-semibold tracking-wide text-foreground/80">
          {t("tasks.title", "后台任务")}
        </span>
        {finished > 0 ? (
          <button
            type="button"
            onClick={() => clearFinishedTasks()}
            className="rounded-md px-1.5 py-0.5 text-[10px] text-muted transition-colors hover:text-foreground"
          >
            {t("tasks.clear_finished", "清除已完成")}
          </button>
        ) : null}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto scroll-touch">
        {tasks.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 px-4 py-8 text-muted/60">
            <MorphIcon icon={Activity} size={22} aria-hidden />
            <p className="text-[11px]">{t("tasks.empty", "暂无后台任务")}</p>
          </div>
        ) : (
          tasks.map((task) => <TaskRow key={task.id} task={task} />)
        )}
      </div>
    </div>,
    document.body,
  );
}

/**
 * 标题栏里的后台任务入口：**只有存在任务时才渲染**。
 *
 * 点击展开面板；面板打开期间任务变化会实时刷新（同一份 store）。
 */
export function BackgroundTasksButton({
  className,
  size = 14,
}: {
  className?: string;
  /** 图标尺寸：桌面标题栏 14，移动端顶栏 16 */
  size?: number;
}) {
  const { t } = useTranslation();
  const { tasks, runningCount } = useBackgroundTasks();
  const [anchor, setAnchor] = useState<{
    left: number;
    top: number;
    width: number;
  } | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);

  const toggle = useCallback(() => {
    setAnchor((current) => {
      if (current) return null;
      const rect = buttonRef.current?.getBoundingClientRect();
      if (!rect) return null;
      return { left: rect.left, top: rect.bottom + 6, width: rect.width };
    });
  }, []);

  // 任务全部消失时收起面板：图标本身就没了，浮层再挂着会没有锚点。
  useLayoutEffect(() => {
    if (tasks.length === 0 && anchor) setAnchor(null);
  }, [tasks.length, anchor]);

  if (tasks.length === 0) return null;

  const failed = tasks.some((task) => task.status === "error");

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        data-background-tasks-trigger
        onClick={toggle}
        aria-label={t("tasks.title", "后台任务")}
        aria-expanded={anchor !== null}
        className={cn(
          "relative flex h-7 w-7 items-center justify-center rounded-lg text-muted [transition:transform_var(--lg-dur-press)_var(--lg-ease-spring),translate_var(--lg-dur-press)_var(--lg-ease-spring),scale_var(--lg-dur-press)_var(--lg-ease-spring),background-color_var(--lg-dur-fast)_var(--lg-ease-standard),color_var(--lg-dur-fast)_var(--lg-ease-standard)] lg-hoverable cursor-pointer hover:text-foreground active:scale-90",
          runningCount > 0 && "text-primary-text",
          className,
        )}
        data-tauri-drag-region="false"
      >
        {runningCount > 0 ? (
          // 旋转的圆环：与「正在跑」语义一致，且不与铃铛的静态图标混淆
          <svg
            width={size}
            height={size}
            viewBox="0 0 16 16"
            className="animate-spin"
            aria-hidden
          >
            <circle
              cx="8"
              cy="8"
              r="6"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeDasharray="28"
              strokeDashoffset="8"
              strokeLinecap="round"
            />
          </svg>
        ) : (
          <MorphIcon
            icon={failed ? TriangleAlert : CircleCheck}
            size={size}
            aria-hidden
          />
        )}
        {runningCount > 1 ? (
          <span className="absolute -top-0.5 -right-0.5 flex h-3.5 min-w-[14px] items-center justify-center rounded-full bg-primary px-0.5 text-[8px] font-bold leading-none text-primary-foreground">
            {runningCount > 9 ? "9+" : runningCount}
          </span>
        ) : null}
      </button>

      {anchor ? (
        <BackgroundTasksPanel anchor={anchor} onClose={() => setAnchor(null)} />
      ) : null}
    </>
  );
}
