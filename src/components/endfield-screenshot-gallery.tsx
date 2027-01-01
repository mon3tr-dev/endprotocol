import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { MorphIcon } from "morphicons/react";
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  FolderOpen,
  Images,
  Loader,
  RefreshCw,
  ScanText,
  Trash2,
  TriangleAlert,
  X,
} from "lucide";
import {
  GlassAlertDialogCompound as GlassAlertDialog,
  GlassButton,
  GlassChip,
  GlassMeter,
  GlassSelect,
  GlassSwitch,
  GlassTooltip,
  SelectAvatar,
  type GlassSelectOption,
} from "@/components/ui/glass";
import { Img } from "@/utils/imageLoader";
import { logError } from "@/utils/logger";
import {
  deleteEndfieldScreenshot,
  getEndfieldScreenshots,
  listenScreenshotOcrProgress,
  type EndfieldScreenshot,
  type EndfieldScreenshotGallery as GalleryData,
  type OcrModelDownloadProgress,
} from "@/utils/screenshotGalleryService";
import { getSklandAccountRoles, getSklandAccounts } from "@/utils/accountService";
import {
  closeScreenshotGallery as closeScreenshotGalleryInStore,
  getScreenshotGalleryOpen,
  subscribeScreenshotGallery,
} from "@/stores/screenshotGallery";
import {
  cancelScreenshotOcrIndex,
  computeScreenshotOcrPending,
  getScreenshotOcrEnabled,
  indexEndfieldScreenshots,
  readScreenshotOcrIndex,
  setScreenshotOcrEnabled,
  type ScreenshotOcrEntry,
} from "@/utils/screenshotGalleryOcr";
import {
  beginTask,
  finishTask,
  updateTaskProgress,
} from "@/utils/taskStore";

function readableError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** 筛选下拉里「全部用户」的哨兵值（GlassSelect 用字符串值）。 */
const ALL_USERS = "__all__";

interface GalleryUser {
  uid: string;
  nickname: string;
  screenshotCount: number;
  /** 是否来自本地已添加账户（API）。 */
  fromAccount: boolean;
  /** 账户头像地址（仅本地账户有；终末地角色有头像，明日方舟角色为空串）。 */
  avatarUrl: string;
  /** 头像兜底首字：本地账户取昵称首字，未匹配账户取 OCR 名或 UID 首字。 */
  avatarName: string;
}

interface OcrStatusLineProps {
  progress: { completed: number; total: number } | null;
  modelProgress: OcrModelDownloadProgress | null;
  preparing: boolean;
  error: string | null;
}

/**
 * OCR 识别状态——**单行内联**，紧跟在筛选下拉框右侧。
 *
 * 早先是工具栏下方一条独立的「标题行 + 进度条」，空闲时留白、忙时出现：
 * 每次状态切换都会推动下方缩略图，而且进度条离筛选框太远、看不出是在扫
 * 哪一批。现在直接内联进工具栏行：不新增行、高度恒定，位置就在它服务的
 * 筛选框旁边。空闲时返回 null（外层的弹性空隙吸收宽度变化）。
 */
function OcrStatusLine({
  progress,
  modelProgress,
  preparing,
  error,
}: OcrStatusLineProps) {
  const { t } = useTranslation();

  if (error) {
    return (
      <div
        className="flex min-w-0 shrink-0 items-center gap-1.5 text-xs text-warning-dark"
        title={t("launcher.screenshots.ocr_index_failed", { error })}
      >
        <MorphIcon icon={TriangleAlert} size={14} className="shrink-0" aria-hidden />
        <span className="hidden min-w-0 max-w-[16rem] truncate md:inline">
          {t("launcher.screenshots.ocr_index_failed", { error })}
        </span>
      </div>
    );
  }

  // 下载/初始化阶段：进度按字节算，未知总量时走不定量态。
  if (preparing || modelProgress) {
    const downloaded = modelProgress?.downloadedBytes ?? 0;
    const totalBytes = modelProgress?.totalBytes ?? null;
    const percent =
      totalBytes && totalBytes > 0
        ? Math.min(100, Math.round((downloaded / totalBytes) * 100))
        : null;
    return (
      <div className="flex min-w-0 shrink-0 items-center gap-2 text-[11px] text-muted">
        <MorphIcon icon={Loader} size={13} className="shrink-0 animate-spin" aria-hidden />
        <span className="hidden min-w-0 max-w-[14rem] truncate lg:inline">
          {t("launcher.screenshots.ocr_model_preparing")}
        </span>
        <GlassMeter
          aria-label={t("launcher.screenshots.ocr_indexing_short")}
          value={percent ?? 0}
          className="w-16 shrink-0"
        >
          <GlassMeter.Output />
          <GlassMeter.Track className="lg-inset h-1 rounded-full">
            <GlassMeter.Fill
              className={
                percent === null
                  ? "animate-pulse bg-primary/60"
                  : "bg-gradient-to-r from-primary/70 to-primary"
              }
            />
          </GlassMeter.Track>
        </GlassMeter>
        <span className="shrink-0 tabular-nums">
          {percent === null ? formatFileSize(downloaded) : `${percent}%`}
        </span>
      </div>
    );
  }

  // 正在识别：张数 + 进度条 + 百分比，全部一行。
  const percent =
    progress && progress.total > 0
      ? Math.min(100, Math.round((progress.completed / progress.total) * 100))
      : 0;
  return (
    <div className="flex min-w-0 shrink-0 items-center gap-2 text-[11px] text-muted">
      <MorphIcon icon={ScanText} size={13} className="shrink-0" aria-hidden />
      <span className="shrink-0 tabular-nums">
        {progress?.completed ?? 0}/{progress?.total ?? 0}
      </span>
      <GlassMeter
        aria-label={t("launcher.screenshots.ocr_indexing_short")}
        value={percent}
        className="w-24 shrink-0"
      >
        <GlassMeter.Output />
        <GlassMeter.Track className="lg-inset h-1 rounded-full">
          <GlassMeter.Fill className="bg-gradient-to-r from-primary/70 to-primary" />
        </GlassMeter.Track>
      </GlassMeter>
      <span className="shrink-0 tabular-nums">{percent}%</span>
    </div>
  );
}

export function EndfieldScreenshotGallery() {
  const { t, i18n } = useTranslation();
  /**
   * 是否打开：**直接读 store**，不再另存一份组件 state。
   *
   * 两份状态是「点一次关不掉」的根源：本地 `setIsOpen(false)` 之后，store
   * 的通知又会把 `openGallery()` 叫起来重新打开。现在打开/关闭都只经过
   * store，组件只是它的一个视图。
   */
  const isOpen = useSyncExternalStore(
    subscribeScreenshotGallery,
    getScreenshotGalleryOpen,
    getScreenshotGalleryOpen,
  );
  const [gallery, setGallery] = useState<GalleryData | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selected, setSelected] = useState<EndfieldScreenshot | null>(null);
  const [isPreviewClosing, setIsPreviewClosing] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<EndfieldScreenshot | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);

  const [screenshotIndex, setScreenshotIndex] = useState<
    Record<string, ScreenshotOcrEntry>
  >({});
  /** OCR 识别出的 UID → 昵称。 */
  const [apiUidNames, setApiUidNames] = useState<Map<string, string>>(new Map());
  /** UID → 账户头像地址（终末地角色有头像；明日方舟角色没有，为空串走首字兜底）。 */
  const [apiUidAvatars, setApiUidAvatars] = useState<Map<string, string>>(new Map());
  const [hasAccounts, setHasAccounts] = useState(false);
  const [selectedUid, setSelectedUid] = useState("");

  const [ocrEnabled, setOcrEnabled] = useState(false);
  const [ocrConfigLoaded, setOcrConfigLoaded] = useState(false);
  const [ocrProgress, setOcrProgress] = useState<{ completed: number; total: number } | null>(
    null,
  );
  const [ocrModelProgress, setOcrModelProgress] =
    useState<OcrModelDownloadProgress | null>(null);
  const [ocrPreparing, setOcrPreparing] = useState(false);
  const [ocrError, setOcrError] = useState<string | null>(null);
  const [ocrFailedCount, setOcrFailedCount] = useState(0);

  const loadRequestRef = useRef(0);
  const ocrRequestRef = useRef(0);
  /**
   * OCR 开关的最新值。
   *
   * 开关是异步读配置的，而 `loadGallery` 在拿到截图列表之后才决定要不要索引。
   * 用户完全可能在列表还没回来时就把开关打开 —— 那时闭包里捕获的还是旧值，
   * 于是「开了开关却一张都没扫」。用 ref 在结算那一刻取最新值即可。
   */
  const ocrEnabledRef = useRef(false);

  /**
   * 建立 UID → 账户昵称的映射。
   *
   * 需求：**本地已添加的账户优先用 API 返回的名字**，绝不采信 OCR 认出来的
   * 结果。OCR 会把形近字认错（`SciencekilI`、`1ll3780450`），而账户名是权威值。
   *
   * 注意截图页脚印的是**角色 roleId**，不是渠道绑定 uid：终末地账户
   * `roleId=1113780450` / `bindingUid=549798447`，截图里出现的是前者。
   * 两个键都写进映射，任一种命中都能拿到 API 名字。
   */
  const loadApiUidNames = useCallback(async () => {
    try {
      const accounts = await getSklandAccounts();
      setHasAccounts(accounts.length > 0);
      const results = await Promise.all(
        accounts.map(async (account) => ({
          userId: account.userId,
          result: await getSklandAccountRoles(account.userId),
        })),
      );

      const names = new Map<string, string>();
      const avatars = new Map<string, string>();
      // 终末地角色优先：本图库只收终末地截图。同名 UID 下若先写入明日方舟
      // 的 `Sciencekill#1309`，页脚那个 `Sciencekill` 就被盖掉了。
      const roles = results.flatMap(({ result }) =>
        result.success ? (result.availableRoles ?? []) : [],
      );
      const ordered = [
        ...roles.filter((role) => role.game === "endfield"),
        ...roles.filter((role) => role.game !== "endfield"),
      ];
      for (const role of ordered) {
        const nickname = role.nickname.trim();
        if (!nickname) continue;
        for (const uid of [role.roleId, role.bindingUid]) {
          const normalized = uid?.trim();
          if (normalized && !names.has(normalized)) {
            names.set(normalized, nickname);
            avatars.set(normalized, role.avatarUrl?.trim() ?? "");
          }
        }
      }
      setApiUidNames(names);
      setApiUidAvatars(avatars);
    } catch (error) {
      logError("Failed to load screenshot user names", error, "ScreenshotGallery");
    }
  }, []);

  const indexScreenshots = useCallback(async (screenshots: EndfieldScreenshot[]) => {
    const requestId = ++ocrRequestRef.current;
    // 先判断是否真的有要扫的：全部命中缓存时直接回填并退出。
    // 这里**不能**先点亮忙碌态——否则「开开关 → 状态条亮一帧又熄灭」，
    // 看起来就是进度条闪一下。
    if (computeScreenshotOcrPending(screenshots).length === 0) {
      setOcrProgress(null);
      setOcrError(null);
      setOcrFailedCount(0);
      setOcrModelProgress(null);
      setOcrPreparing(false);
      setScreenshotIndex(readScreenshotOcrIndex());
      return;
    }
    setOcrProgress({ completed: 0, total: screenshots.length });
    setOcrError(null);
    setOcrFailedCount(0);
    setOcrModelProgress(null);
    setOcrPreparing(false);
    // 批量识别是纯本地长任务（首次还要先下 16MB 模型）：同样上报到后台任务中心，
    // 用户关掉图库、切到别的页面也能看到它跑到哪了。
    //
    // 取消只叫停这一轮（`cancelScreenshotOcrIndex` 递增轮次号），已经认出来的
    // 结果会落盘保留 —— 所以任务按「已取消」收尾，而不是「失败」。
    const cancelFlag = { cancelled: false };
    const taskId = beginTask({
      kind: "ocr-index",
      title: t("tasks.ocr_index_title", { count: screenshots.length }),
      stage: t("launcher.screenshots.ocr_model_preparing"),
      percent: 0,
      cancel: () => {
        cancelFlag.cancelled = true;
        cancelScreenshotOcrIndex();
      },
    });
    let unlisten: (() => void) | undefined;
    try {
      unlisten = await listenScreenshotOcrProgress((progress) => {
        if (requestId === ocrRequestRef.current) {
          setOcrModelProgress(progress);
          // 首个下载进度到达即说明模型正在获取，此时不再显示「正在加载」。
          setOcrPreparing(false);
          const percent =
            progress.totalBytes && progress.totalBytes > 0
              ? (progress.downloadedBytes / progress.totalBytes) * 100
              : null;
          updateTaskProgress(taskId, {
            stage: t("tasks.stage_ocr_model"),
            percent,
            detail: progress.asset,
          });
        }
      });
      setOcrPreparing(true);
      const result = await indexEndfieldScreenshots(
        screenshots,
        (completed, total) => {
          if (requestId === ocrRequestRef.current) {
            setOcrPreparing(false);
            setOcrProgress({ completed, total });
          }
          updateTaskProgress(taskId, {
            stage: t("tasks.stage_ocr_indexing"),
            percent: total > 0 ? (completed / total) * 100 : null,
            itemIndex: completed,
            itemCount: total,
            // 识别阶段没有字节量：清掉模型下载期间残留的字节行。
            downloaded: 0,
            total: 0,
          });
        },
        // 增量回填：下拉框随识别推进逐条出现，不用等整批跑完。
        (entries) => {
          if (requestId === ocrRequestRef.current) {
            setOcrPreparing(false);
            setScreenshotIndex(entries);
          }
        },
      );
      if (requestId === ocrRequestRef.current) {
        setScreenshotIndex(result.entries);
        setOcrFailedCount(result.failedCount);
      }
      finishTask(taskId, "success");
    } catch (error) {
      if (requestId === ocrRequestRef.current) setOcrError(readableError(error));
      finishTask(
        taskId,
        cancelFlag.cancelled ? "cancelled" : "error",
        cancelFlag.cancelled ? undefined : { error: readableError(error) },
      );
    } finally {
      unlisten?.();
      if (requestId === ocrRequestRef.current) {
        setOcrProgress(null);
        setOcrModelProgress(null);
        setOcrPreparing(false);
      }
      // 兜底：成功 / 失败 / 取消三条路径都到这里，幂等收尾。
      finishTask(taskId, cancelFlag.cancelled ? "cancelled" : "success");
    }
  }, [t]);

  const loadGallery = useCallback(
    async () => {
      const requestId = ++loadRequestRef.current;
      setIsLoading(true);
      setLoadError(null);
      try {
        const data = await getEndfieldScreenshots();
        if (requestId !== loadRequestRef.current) return;
        setGallery(data);
        // 以结算那一刻的最新开关值为准，而不是调用时的闭包快照。
        // OCR 关闭时不下载模型、不跑推理，只回填已有缓存（若有）。
        if (ocrEnabledRef.current) void indexScreenshots(data.screenshots);
        else setScreenshotIndex(readScreenshotOcrIndex());
      } catch (error) {
        if (requestId === loadRequestRef.current) {
          setLoadError(
            t("launcher.screenshots.load_failed", {
              error: readableError(error),
            }),
          );
        }
      } finally {
        if (requestId === loadRequestRef.current) setIsLoading(false);
      }
    },
    [indexScreenshots, t],
  );

  /** 切换 OCR 总开关；开启时立即下载模型并开始识别。 */
  const handleToggleOcr = async (next: boolean) => {
    setOcrEnabled(next);
    ocrEnabledRef.current = next;
    setOcrError(null);
    try {
      await setScreenshotOcrEnabled(next);
    } catch (error) {
      logError("Failed to persist screenshot OCR setting", error, "ScreenshotGallery");
    }

    if (next) {
      const screenshots = gallery?.screenshots ?? [];
      if (screenshots.length > 0) void indexScreenshots(screenshots);
      return;
    }

    // 关闭：只叫停「继续扫」，**不清索引、也不回读缓存**。
    // 内存里的 screenshotIndex 已经含本轮增量识别出的条目，是当前最新的；
    // 用 localStorage 覆盖反而会退回上一次落盘的旧快照。正在跑的那一轮
    // 收到取消后会把自己已有的结果落盘，两边最终一致。
    ocrRequestRef.current += 1;
    cancelScreenshotOcrIndex();
    setOcrProgress(null);
    setOcrModelProgress(null);
    setOcrPreparing(false);
  };

  const userOptions = useMemo<GalleryUser[]>(() => {
    const counts = new Map<string, { count: number; recognized: string | null }>();
    for (const screenshot of gallery?.screenshots ?? []) {
      const entry = screenshotIndex[screenshot.name];
      const uid = entry?.uid?.trim();
      if (!uid) continue;
      const existing = counts.get(uid);
      if (existing) {
        existing.count += 1;
        if (!existing.recognized) existing.recognized = entry.nickname?.trim() ?? null;
      } else {
        counts.set(uid, { count: 1, recognized: entry.nickname?.trim() ?? null });
      }
    }

    return Array.from(counts, ([uid, { count, recognized }]) => ({
      uid,
      // 有本地账户一律用 API 名字，OCR 只作为没有账户时的兜底。
      nickname:
        apiUidNames.get(uid) ||
        recognized ||
        t("launcher.screenshots.unknown_user"),
      screenshotCount: count,
      fromAccount: apiUidNames.has(uid),
      avatarUrl: apiUidAvatars.get(uid) ?? "",
      avatarName: apiUidNames.get(uid) || recognized || uid,
    })).sort((left, right) => {
      // 已登录账户排在前面，其余再按名字排。
      if (left.fromAccount !== right.fromAccount) return left.fromAccount ? -1 : 1;
      return left.nickname.localeCompare(right.nickname, i18n.language);
    });
  }, [apiUidNames, apiUidAvatars, gallery, i18n.language, screenshotIndex, t]);

  const filterOptions = useMemo<GlassSelectOption[]>(
    () => [
      {
        value: ALL_USERS,
        label: t("launcher.screenshots.all_users"),
        icon: <MorphIcon icon={Images} size={13} aria-hidden />,
      },
      ...userOptions.map((user) => ({
        value: user.uid,
        label: (
          <span className="flex w-full min-w-0 items-center gap-1.5">
            <span className="truncate">{user.nickname}</span>
            <span className="truncate text-xs text-muted">{user.uid}</span>
          </span>
        ),
        // 张数放 hint（菜单行右侧的次要文本），不再塞进 label 自排版。
        hint: String(user.screenshotCount),
        icon: (
          <SelectAvatar
            src={user.avatarUrl || undefined}
            name={user.avatarName}
          />
        ),
      })),
    ],
    [t, userOptions],
  );

  const visibleScreenshots = useMemo(
    () =>
      (gallery?.screenshots ?? []).filter(
        (screenshot) =>
          !selectedUid || screenshotIndex[screenshot.name]?.uid === selectedUid,
      ),
    [gallery, screenshotIndex, selectedUid],
  );

  useEffect(() => {
    if (selectedUid && !userOptions.some((user) => user.uid === selectedUid)) {
      setSelectedUid("");
    }
  }, [selectedUid, userOptions]);

  // 读取持久化的开关（默认关闭）。
  useEffect(() => {
    let cancelled = false;
    void getScreenshotOcrEnabled().then((enabled) => {
      if (cancelled) return;
      setOcrEnabled(enabled);
      ocrEnabledRef.current = enabled;
      setOcrConfigLoaded(true);
      if (!enabled) setScreenshotIndex(readScreenshotOcrIndex());
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const closeGallery = useCallback(() => {
    // 只改 store：`isOpen` 已经是从 store 派生的，这里再 setState 就会自相矛盾。
    closeScreenshotGalleryInStore();
    setSelected(null);
    setIsPreviewClosing(false);
    setDeleteTarget(null);
  }, []);

  const closePreview = useCallback(() => {
    if (!selected || isPreviewClosing) return;
    setIsPreviewClosing(true);
  }, [isPreviewClosing, selected]);

  useEffect(() => {
    if (!isOpen) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        if (deleteTarget) return;
        if (selected) closePreview();
        else closeGallery();
      }

      if (!selected || !gallery || isPreviewClosing) return;
      const currentIndex = visibleScreenshots.findIndex(
        (screenshot) => screenshot.name === selected.name,
      );
      if (currentIndex < 0 || visibleScreenshots.length < 2) return;
      if (event.key === "ArrowLeft") {
        setSelected(
          visibleScreenshots[
            (currentIndex - 1 + visibleScreenshots.length) % visibleScreenshots.length
          ],
        );
      } else if (event.key === "ArrowRight") {
        setSelected(visibleScreenshots[(currentIndex + 1) % visibleScreenshots.length]);
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [
    closeGallery,
    closePreview,
    deleteTarget,
    gallery,
    isOpen,
    isPreviewClosing,
    selected,
    visibleScreenshots,
  ]);

  /**
   * 真正开始打开时拉数据。
   *
   * 以前这里是 store 的订阅回调，一边 `setIsOpen(true)` 一边是关闭时的通知
   * 目标 —— 关一次就被它又打开一次。现在 store 只承载「开/关」这个布尔值，
   * 拉数据由这个 effect 在「刚变成打开」时执行一次。
   */
  const wasOpenRef = useRef(false);
  useEffect(() => {
    if (isOpen && !wasOpenRef.current) {
      setSelected(null);
      void loadGallery();
      void loadApiUidNames();
    }
    wasOpenRef.current = isOpen;
  }, [isOpen, loadApiUidNames, loadGallery]);

  const handleOpenFolder = async () => {
    if (!gallery?.directoryExists) return;
    try {
      await revealItemInDir(gallery.directory);
    } catch (error) {
      logError("Failed to open Endfield screenshot folder", error, "ScreenshotGallery");
      setLoadError(
        t("launcher.screenshots.open_folder_failed", {
          error: readableError(error),
        }),
      );
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    setIsDeleting(true);
    setDeleteError(null);
    try {
      await deleteEndfieldScreenshot(deleteTarget.name);
      if (selected?.name === deleteTarget.name) closePreview();
      setDeleteTarget(null);
      await loadGallery();
    } catch (error) {
      setDeleteError(readableError(error));
    } finally {
      setIsDeleting(false);
    }
  };

  const moveSelection = (direction: -1 | 1) => {
    if (!gallery || !selected || visibleScreenshots.length < 2) return;
    const currentIndex = visibleScreenshots.findIndex(
      (screenshot) => screenshot.name === selected.name,
    );
    if (currentIndex < 0) return;
    const nextIndex =
      (currentIndex + direction + visibleScreenshots.length) % visibleScreenshots.length;
    setSelected(visibleScreenshots[nextIndex]);
  };

  const formatModifiedAt = (timestamp: number | null) =>
    timestamp === null
      ? ""
      : new Date(timestamp * 1000).toLocaleString(i18n.language);

  const isOcrBusy = ocrProgress !== null || ocrPreparing;

  /**
   * 标题副标题文案。
   *
   * 这里同时承担了原先那条独立「提示条」的职责（开启后可筛选 / 未添加账户）。
   * 那条提示条是固定 `h-8` 常驻的，用来防止切换开关时推挤下方布局 ——
   * 但它在「已开启识别且有账户」时**没有任何内容**，于是工具栏下方永远挂着
   * 一条空带。现在并入副标题：同样是一行、同样 `truncate`，换文字不改变高度，
   * 空带也就不存在了。
   */
  const subtitle = useMemo(() => {
    if (ocrEnabled && !hasAccounts) {
      return { text: t("launcher.screenshots.ocr_need_accounts"), warning: true };
    }
    if (!ocrEnabled && ocrConfigLoaded && userOptions.length === 0) {
      return { text: t("launcher.screenshots.ocr_disabled_hint"), warning: false };
    }
    if (selectedUid || userOptions.length === 0) {
      return {
        text: t("launcher.screenshots.count", {
          count: visibleScreenshots.length,
        }),
        warning: false,
      };
    }
    return {
      text: t("launcher.screenshots.ocr_summary", {
        users: userOptions.length,
        total: gallery?.screenshots.length ?? 0,
      }),
      warning: false,
    };
  }, [
    hasAccounts,
    gallery,
    ocrConfigLoaded,
    ocrEnabled,
    selectedUid,
    t,
    userOptions.length,
    visibleScreenshots.length,
  ]);

  return (
    <>
      {/* 入口按钮不在这里：它渲染在右上角「渠道指示」下方（game-action-panel），
          通过 @/stores/screenshotGallery 这个轻量 store 请求打开图库。 */}

      {isOpen &&
        createPortal(
          // 全屏图库：与模态使用同一套 lg-scrim 遮罩 + lg-regular 玻璃，
          // 不再用 bg-black/90 那种「纯黑板」——它和应用其它浮层不是同一语言。
          <div
            className="lg-scrim fixed inset-0 z-[120] flex flex-col items-center p-0 sm:p-6"
            onClick={(event) => {
              if (event.target === event.currentTarget) closeGallery();
            }}
          >
            <div className="lg-regular flex h-full w-full max-w-[1600px] flex-col overflow-hidden rounded-none border border-separator/60 text-foreground sm:h-[calc(100vh-3rem)] sm:rounded-2xl">
              <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-separator/60 px-4 py-3 sm:px-6">
                <div className="flex min-w-0 items-center gap-3">
                  {selected && (
                    <button
                      type="button"
                      aria-label={t("launcher.screenshots.back_to_gallery")}
                      onClick={closePreview}
                      className="lg-control lg-glass-interactive flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-muted hover:text-foreground"
                    >
                      <MorphIcon icon={ArrowLeft} size={18} aria-hidden />
                    </button>
                  )}
                  <div className="min-w-0">
                    <h2 className="truncate text-base font-semibold sm:text-lg">
                      {selected?.name ?? t("launcher.screenshots.title")}
                    </h2>
                    {!selected && (
                      <p
                        className={`truncate text-xs ${
                          subtitle.warning ? "text-warning-dark" : "text-muted"
                        }`}
                        title={subtitle.text}
                      >
                        {subtitle.text}
                      </p>
                    )}
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-2">
                  {!selected && (
                    <>
                      <button
                        type="button"
                        aria-label={t("launcher.screenshots.refresh")}
                        title={t("launcher.screenshots.refresh")}
                        onClick={() => void loadGallery()}
                        disabled={isLoading || isOcrBusy}
                        className="lg-control lg-glass-interactive flex h-10 w-10 items-center justify-center rounded-xl text-muted hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40"
                      >
                        <MorphIcon
                          icon={RefreshCw}
                          size={17}
                          className={isLoading ? "animate-spin" : ""}
                          aria-hidden
                        />
                      </button>
                      <button
                        type="button"
                        aria-label={t("launcher.screenshots.open_folder")}
                        title={t("launcher.screenshots.open_folder")}
                        onClick={() => void handleOpenFolder()}
                        disabled={!gallery?.directoryExists}
                        className="lg-control lg-glass-interactive hidden h-10 items-center gap-2 rounded-xl px-3 text-sm text-muted hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40 sm:flex"
                      >
                        <MorphIcon icon={FolderOpen} size={17} aria-hidden />
                        <span>{t("launcher.screenshots.open_folder")}</span>
                      </button>
                    </>
                  )}
                  {selected && (
                    <button
                      type="button"
                      aria-label={t("launcher.screenshots.delete")}
                      title={t("launcher.screenshots.delete")}
                      onClick={() => {
                        setDeleteError(null);
                        setDeleteTarget(selected);
                      }}
                      disabled={isPreviewClosing}
                      className="lg-control lg-glass-interactive flex h-10 w-10 items-center justify-center rounded-xl text-danger-text hover:text-danger"
                    >
                      <MorphIcon icon={Trash2} size={17} aria-hidden />
                    </button>
                  )}
                  <button
                    type="button"
                    aria-label={t("launcher.screenshots.close")}
                    title={t("launcher.screenshots.close")}
                    onClick={closeGallery}
                    className="lg-control lg-glass-interactive flex h-10 w-10 items-center justify-center rounded-xl text-muted hover:text-foreground"
                  >
                    <MorphIcon icon={X} size={18} aria-hidden />
                  </button>
                </div>
              </header>

              {!selected && (
                <div className="shrink-0 border-b border-separator/60">
                  {/* 工具栏：左侧筛选（紧凑定宽，弹出菜单与触发器同宽，
                      太宽会像一整条横幅），进度条**紧跟在筛选框右侧**
                      （不再是下方独立一行），弹性空隙把开关推到最右端。 */}
                  <div className="flex h-12 items-center gap-3 px-4 sm:px-6">
                    {/* 筛选框：定宽 `w-72`。菜单宽度跟随触发器，之前用
                        `flex-1 max-w-[32rem]` 时菜单也跟着铺到 32rem，
                        一两行的下拉显得像整条横幅；收窄后头像 + 昵称 + UID
                        + 张数刚好一行，长昵称由 `truncate` 省略。 */}
                    <GlassSelect
                      size="sm"
                      value={selectedUid || ALL_USERS}
                      options={filterOptions}
                      onChange={(value) =>
                        setSelectedUid(value === ALL_USERS ? "" : value)
                      }
                      className="w-72 min-w-0 max-w-full"
                    />

                    {/* 识别状态：紧跟筛选框右侧。空闲时不渲染（识别前已确认
                        没有待扫描项，不会亮一帧又熄灭），因此也不会闪。 */}
                    {(isOcrBusy || ocrError) && (
                      <OcrStatusLine
                        progress={ocrProgress}
                        modelProgress={ocrModelProgress}
                        preparing={ocrPreparing}
                        error={ocrError}
                      />
                    )}

                    {/* 不用 <label htmlFor> 包住开关：Radix Switch 本身就是 button，
                        外面再套 label 会让点一下触发两次（label 激活 + button 自身），
                        开关看起来「点了没反应」。这里用普通容器 + 独立点击区。
                        `ml-auto` 把它压到最右端，识别状态出现/消失时它的位置不变。 */}
                    <div className="ml-auto flex shrink-0 items-center gap-2">
                      <GlassTooltip>
                        <button
                          type="button"
                          onClick={() => {
                            if (ocrConfigLoaded) void handleToggleOcr(!ocrEnabled);
                          }}
                          disabled={!ocrConfigLoaded}
                          className="flex min-w-0 cursor-pointer items-center gap-1.5 text-xs font-medium text-muted transition-colors hover:text-foreground disabled:cursor-not-allowed"
                        >
                          <MorphIcon icon={ScanText} size={14} aria-hidden />
                          <span className="hidden truncate sm:inline">
                            {t("launcher.screenshots.ocr_toggle")}
                          </span>
                        </button>
                        <GlassTooltip.Content>
                          {t("launcher.screenshots.ocr_toggle_hint")}
                        </GlassTooltip.Content>
                      </GlassTooltip>
                      <GlassSwitch
                        id="screenshot-ocr-toggle"
                        aria-label={t("launcher.screenshots.ocr_toggle")}
                        isSelected={ocrEnabled}
                        onValueChange={(value) => void handleToggleOcr(value)}
                        isDisabled={!ocrConfigLoaded}
                      >
                        <GlassSwitch.Control>
                          <GlassSwitch.Thumb />
                        </GlassSwitch.Control>
                      </GlassSwitch>
                    </div>
                  </div>
                </div>
              )}

              {selected ? (
                <main
                  className="flex min-h-0 flex-1 items-center justify-center gap-2 p-3 sm:gap-5 sm:p-6"
                  onClick={(event) => {
                    if (event.target === event.currentTarget) closePreview();
                  }}
                >
                  <button
                    type="button"
                    aria-label={t("launcher.screenshots.previous")}
                    onClick={(event) => {
                      event.stopPropagation();
                      moveSelection(-1);
                    }}
                    disabled={isPreviewClosing || visibleScreenshots.length < 2}
                    className="lg-control lg-glass-interactive flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-muted hover:text-foreground disabled:invisible sm:h-12 sm:w-12"
                  >
                    <MorphIcon icon={ChevronLeft} size={20} aria-hidden />
                  </button>
                  <div
                    className={`flex h-full min-h-0 min-w-0 flex-1 flex-col items-center justify-center ${
                      isPreviewClosing
                        ? "animate-screenshot-preview-zoom-out"
                        : "animate-screenshot-preview-zoom-in"
                    }`}
                    onAnimationEnd={(event) => {
                      if (event.target !== event.currentTarget || !isPreviewClosing) return;
                      setSelected(null);
                      setIsPreviewClosing(false);
                    }}
                    onClick={(event) => {
                      if (
                        event.target instanceof Element &&
                        event.target.closest("img, [role='img']")
                      ) {
                        return;
                      }
                      closePreview();
                    }}
                  >
                    <Img
                      src={selected.path}
                      alt={selected.name}
                      className="max-h-full max-w-full rounded-lg object-contain"
                      transparentPlaceholder
                    />
                    <div
                      className="mt-3 flex flex-wrap items-center justify-center gap-x-4 gap-y-1 text-xs text-muted"
                      onClick={(event) => event.stopPropagation()}
                    >
                      <span>{formatFileSize(selected.sizeBytes)}</span>
                      {selected.modifiedAt !== null && (
                        <time dateTime={new Date(selected.modifiedAt * 1000).toISOString()}>
                          {formatModifiedAt(selected.modifiedAt)}
                        </time>
                      )}
                    </div>
                  </div>
                  <button
                    type="button"
                    aria-label={t("launcher.screenshots.next")}
                    onClick={(event) => {
                      event.stopPropagation();
                      moveSelection(1);
                    }}
                    disabled={isPreviewClosing || visibleScreenshots.length < 2}
                    className="lg-control lg-glass-interactive flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-muted hover:text-foreground disabled:invisible sm:h-12 sm:w-12"
                  >
                    <MorphIcon icon={ChevronRight} size={20} aria-hidden />
                  </button>
                </main>
              ) : (
                <main className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-6">
                  {gallery?.directory && (
                    <p className="mb-4 truncate text-xs text-muted" title={gallery.directory}>
                      {t("launcher.screenshots.directory")}: {gallery.directory}
                    </p>
                  )}

                  {loadError && (
                    <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl bg-danger/10 px-4 py-3 text-sm text-danger-text">
                      <span>{loadError}</span>
                      <GlassButton
                        size="sm"
                        variant="tertiary"
                        onPress={() => void loadGallery()}
                      >
                        {t("launcher.screenshots.retry")}
                      </GlassButton>
                    </div>
                  )}

                  {ocrFailedCount > 0 && (
                    <p className="mb-4 rounded-xl bg-warning/10 px-4 py-3 text-sm text-warning-dark">
                      {t("launcher.screenshots.ocr_index_partial", {
                        count: ocrFailedCount,
                      })}
                    </p>
                  )}

                  {!loadError && !isLoading && gallery?.screenshots.length === 0 && (
                    <div className="flex min-h-[50vh] flex-col items-center justify-center text-center">
                      <span className="lg-inset mb-4 flex h-16 w-16 items-center justify-center rounded-2xl text-muted">
                        <MorphIcon icon={Images} size={30} aria-hidden />
                      </span>
                      <h3 className="text-base font-medium text-foreground">
                        {t("launcher.screenshots.empty_title")}
                      </h3>
                      <p className="mt-2 max-w-md text-sm text-muted">
                        {t("launcher.screenshots.empty_desc")}
                      </p>
                    </div>
                  )}

                  {isLoading && !gallery && (
                    <div className="flex min-h-[50vh] items-center justify-center">
                      <MorphIcon
                        icon={RefreshCw}
                        size={24}
                        className="animate-spin text-muted"
                        aria-hidden
                      />
                    </div>
                  )}

                  {gallery &&
                    gallery.screenshots.length > 0 &&
                    visibleScreenshots.length === 0 && (
                      <div className="flex min-h-[35vh] items-center justify-center text-sm text-muted">
                        {t("launcher.screenshots.no_user_screenshots")}
                      </div>
                    )}

                  {gallery && visibleScreenshots.length > 0 && (
                    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 xl:grid-cols-4">
                      {visibleScreenshots.map((screenshot) => {
                        const entry = screenshotIndex[screenshot.name];
                        const owner = entry?.uid
                          ? {
                              uid: entry.uid,
                              nickname:
                                apiUidNames.get(entry.uid) ||
                                entry.nickname ||
                                t("launcher.screenshots.unknown_user"),
                            }
                          : null;
                        return (
                          <article
                            key={screenshot.name}
                            /* .lg-material-flat 而非 .lg-material：截图数量随目录
                             * 增长、网格不分页也不虚拟化，每张卡都是一层活的
                             * backdrop-filter。卡片 16:10 的主体已被封面图铺满，
                             * 透过来的壁纸只剩圆角那几像素 —— 模糊在这里既看不出
                             * 效果，又要为整屏卡片付合成成本（与 feed 卡片同一判断，
                             * 见 styles/globals.css 的「性能预算」）。 */
                            className="lg-material-flat group relative min-w-0 overflow-hidden rounded-xl border border-separator/60 transition-colors"
                          >
                            <button
                              type="button"
                              onClick={() => {
                                setIsPreviewClosing(false);
                                setSelected(screenshot);
                              }}
                              aria-label={t("launcher.screenshots.preview", {
                                name: screenshot.name,
                              })}
                              className="block w-full text-left"
                            >
                              <span className="relative block aspect-[16/10] overflow-hidden bg-black/40">
                                <Img
                                  src={screenshot.path}
                                  alt={screenshot.name}
                                  className="absolute inset-0 h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                                />
                              </span>
                              <span className="block min-w-0 px-3 pb-3 pt-2.5">
                                <span className="block truncate text-sm font-medium text-foreground">
                                  {screenshot.name}
                                </span>
                                <span className="mt-1 flex items-center justify-between gap-2 text-[11px] text-muted">
                                  <span className="truncate">
                                    {formatModifiedAt(screenshot.modifiedAt)}
                                  </span>
                                  <span className="shrink-0">
                                    {formatFileSize(screenshot.sizeBytes)}
                                  </span>
                                </span>
                                {/* 用户标签位**恒定占高**：识别前是空的、识别后才长出
                                    Chip。若按条件挂载，每张卡片会在识别过程中突然变高，
                                    同一行网格里的其它卡片跟着重新排 —— 这也是「抖动」的
                                    一部分。固定 h-5 后，有没有 Chip 卡片一样高。 */}
                                <span className="mt-1.5 flex h-5 min-w-0 items-center">
                                  {owner && (
                                    <GlassChip
                                      size="sm"
                                      color={owner.nickname && apiUidNames.has(owner.uid)
                                        ? "primary"
                                        : "default"}
                                      className="max-w-full"
                                    >
                                      <span className="truncate">{owner.nickname}</span>
                                    </GlassChip>
                                  )}
                                </span>
                              </span>
                            </button>
                            <button
                              type="button"
                              aria-label={t("launcher.screenshots.delete_named", {
                                name: screenshot.name,
                              })}
                              title={t("launcher.screenshots.delete")}
                              onClick={() => {
                                setDeleteError(null);
                                setDeleteTarget(screenshot);
                              }}
                              /* 不用 lg-control：它带 backdrop-filter，而这里一张卡
                               * 一个按钮、卡片数无上限，`opacity-0` 也不保证合成器
                               * 跳过着色层（隐藏态仍占一层）。改成压在照片上的实色
                               * 遮罩 —— 与 feed 卡片角标同一套「媒体层纯色」语言。 */
                              className="absolute right-2 top-2 flex h-9 w-9 items-center justify-center rounded-xl bg-black/60 text-white opacity-0 [transition:opacity_var(--lg-dur-fast)_var(--lg-ease-standard),background-color_var(--lg-dur-fast)_var(--lg-ease-standard)] hover:bg-danger focus-visible:opacity-100 group-hover:opacity-100"
                            >
                              <MorphIcon icon={Trash2} size={16} aria-hidden />
                            </button>
                          </article>
                        );
                      })}
                    </div>
                  )}
                </main>
              )}
            </div>
          </div>,
          document.body,
        )}

      <GlassAlertDialog
        isOpen={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open && !isDeleting) {
            setDeleteTarget(null);
            setDeleteError(null);
          }
        }}
      >
        <GlassAlertDialog.Backdrop className="z-[300]">
          <GlassAlertDialog.Container>
            <GlassAlertDialog.Dialog>
              <GlassAlertDialog.CloseTrigger />
              <GlassAlertDialog.Header>
                <GlassAlertDialog.Icon status="warning" />
                <GlassAlertDialog.Heading>
                  {t("launcher.screenshots.delete_title")}
                </GlassAlertDialog.Heading>
              </GlassAlertDialog.Header>
              <GlassAlertDialog.Body>
                <p>
                  {t("launcher.screenshots.delete_body", {
                    name: deleteTarget?.name ?? "",
                  })}
                </p>
                {deleteError && (
                  <p className="mt-3 text-sm text-danger">
                    {t("launcher.screenshots.delete_failed", {
                      error: deleteError,
                    })}
                  </p>
                )}
              </GlassAlertDialog.Body>
              <GlassAlertDialog.Footer>
                <div className="flex justify-end gap-2">
                  <GlassButton
                    variant="tertiary"
                    onPress={() => setDeleteTarget(null)}
                    isDisabled={isDeleting}
                  >
                    {t("common.cancel")}
                  </GlassButton>
                  <GlassButton
                    variant="danger"
                    onPress={() => void handleDelete()}
                    isDisabled={isDeleting}
                  >
                    {isDeleting
                      ? t("launcher.screenshots.deleting")
                      : t("launcher.screenshots.delete_confirm")}
                  </GlassButton>
                </div>
              </GlassAlertDialog.Footer>
            </GlassAlertDialog.Dialog>
          </GlassAlertDialog.Container>
        </GlassAlertDialog.Backdrop>
      </GlassAlertDialog>
    </>
  );
}
