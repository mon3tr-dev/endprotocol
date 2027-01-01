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
  RefreshCw,
  Trash2,
  X,
} from "lucide";
import {
  GlassAlertDialogCompound as GlassAlertDialog,
  GlassButton,
  GlassChip,
  GlassSelect,
  SelectAvatar,
  type GlassSelectOption,
} from "@/components/ui/glass";
import { Img } from "@/utils/imageLoader";
import { logError } from "@/utils/logger";
import {
  deleteArknightsScreenshot,
  getArknightsScreenshots,
  type ArknightsScreenshot,
  type ArknightsScreenshotGallery as GalleryData,
} from "@/utils/arknightsScreenshotService";
import { getSklandAccountRoles, getSklandAccounts } from "@/utils/accountService";
import {
  closeScreenshotGallery as closeScreenshotGalleryInStore,
  getScreenshotGalleryOpen,
  subscribeScreenshotGallery,
} from "@/stores/screenshotGallery";

function readableError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** 筛选下拉里「全部账号」的哨兵值（GlassSelect 用字符串值）。 */
const ALL_ACCOUNTS = "__all__";

/**
 * 明日方舟截图图库。
 *
 * 与终末地图库（`endfield-screenshot-gallery.tsx`）同一套交互：网格 + 预览 +
 * 删除确认 + 键盘翻页。区别在于**按账号筛选不需要 OCR**——截图目录
 * `Pictures\Arknights_Screenshots` 下的一级子目录名就是游戏账号 id，
 * 后端直接按子目录枚举并打上 `accountId`，这里只用它做筛选与展示。
 *
 * 昵称只作展示增强：本地已添加的森空岛账户里能按 uid 匹配到的，
 * 显示 API 昵称；匹配不到就原样显示账号 id。
 */
export function ArknightsScreenshotGallery() {
  const { t, i18n } = useTranslation();
  /** 是否打开：直接读 store（与终末地图库共用，同一时刻只挂载其中一个）。 */
  const isOpen = useSyncExternalStore(
    subscribeScreenshotGallery,
    getScreenshotGalleryOpen,
    getScreenshotGalleryOpen,
  );
  const [gallery, setGallery] = useState<GalleryData | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selected, setSelected] = useState<ArknightsScreenshot | null>(null);
  const [isPreviewClosing, setIsPreviewClosing] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<ArknightsScreenshot | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [selectedAccountId, setSelectedAccountId] = useState("");

  /** 账号 id → 账户资料（本地已添加的森空岛账户，仅展示用）。 */
  const [apiAccounts, setApiAccounts] = useState<
    Map<string, { nickname: string; avatarUrl: string }>
  >(new Map());

  const loadRequestRef = useRef(0);

  /**
   * 建立 uid → 账户资料（昵称 + 头像）的映射。
   *
   * 子目录名是游戏账号 id：明日方舟角色的 `roleId` 就是它；渠道绑定
   * `bindingUid` 也一并写入映射，任一种命中都能拿到 API 昵称。
   * 明日方舟角色**没有头像**（后端不请求角色详情），`avatarUrl` 为空串，
   * `SelectAvatar` 会自动落到昵称首字的纯色圆底。
   */
  const loadApiAccountNames = useCallback(async () => {
    try {
      const accounts = await getSklandAccounts();
      const results = await Promise.all(
        accounts.map(async (account) => ({
          userId: account.userId,
          result: await getSklandAccountRoles(account.userId),
        })),
      );

      const profiles = new Map<string, { nickname: string; avatarUrl: string }>();
      // 明日方舟角色优先：本图库只收明日方舟截图。
      const roles = results.flatMap(({ result }) =>
        result.success ? (result.availableRoles ?? []) : [],
      );
      const ordered = [
        ...roles.filter((role) => role.game === "arknights"),
        ...roles.filter((role) => role.game !== "arknights"),
      ];
      for (const role of ordered) {
        const nickname = role.nickname.trim();
        if (!nickname) continue;
        for (const uid of [role.roleId, role.bindingUid]) {
          const normalized = uid?.trim();
          if (normalized && !profiles.has(normalized)) {
            profiles.set(normalized, {
              nickname,
              avatarUrl: role.avatarUrl?.trim() ?? "",
            });
          }
        }
      }
      setApiAccounts(profiles);
    } catch (error) {
      logError("Failed to load screenshot account names", error, "ScreenshotGallery");
    }
  }, []);

  const loadGallery = useCallback(async () => {
    const requestId = ++loadRequestRef.current;
    setIsLoading(true);
    setLoadError(null);
    try {
      const data = await getArknightsScreenshots();
      if (requestId !== loadRequestRef.current) return;
      setGallery(data);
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
  }, [t]);

  const accountOptions = useMemo<GlassSelectOption[]>(() => {
    const counts = new Map(gallery?.accounts.map((a) => [a.accountId, a.screenshotCount]));
    const presentIds = new Set(gallery?.screenshots.map((s) => s.accountId) ?? []);
    const orderedIds = Array.from(
      new Set([...(gallery?.accounts.map((a) => a.accountId) ?? []), ...presentIds]),
    ).sort((left, right) => {
      const leftNamed = apiAccounts.has(left) ? 0 : 1;
      const rightNamed = apiAccounts.has(right) ? 0 : 1;
      if (leftNamed !== rightNamed) return leftNamed - rightNamed;
      return left.localeCompare(right, i18n.language);
    });
    return [
      {
        value: ALL_ACCOUNTS,
        label: t("launcher.screenshots.all_accounts"),
        icon: <MorphIcon icon={Images} size={13} aria-hidden />,
      },
      ...orderedIds.map((accountId) => {
        const profile = apiAccounts.get(accountId);
        const count = counts.get(accountId) ?? 0;
        return {
          value: accountId,
          label: (
            <span className="flex w-full min-w-0 items-center gap-1.5">
              {profile && <span className="truncate">{profile.nickname}</span>}
              <span className="truncate text-xs text-muted">{accountId}</span>
            </span>
          ),
          // 张数放 hint（菜单行右侧的次要文本），与终末地图库同款布局。
          hint: String(count),
          icon: (
            <SelectAvatar
              src={profile?.avatarUrl || undefined}
              // 匹配不到账户时用账号 id 首字做纯色头像。
              name={profile?.nickname || accountId}
            />
          ),
        };
      }),
    ];
  }, [apiAccounts, gallery, i18n.language, t]);

  const visibleScreenshots = useMemo(
    () =>
      (gallery?.screenshots ?? []).filter(
        (screenshot) => !selectedAccountId || screenshot.accountId === selectedAccountId,
      ),
    [gallery, selectedAccountId],
  );

  useEffect(() => {
    if (
      selectedAccountId &&
      !gallery?.screenshots.some((screenshot) => screenshot.accountId === selectedAccountId)
    ) {
      setSelectedAccountId("");
    }
  }, [gallery, selectedAccountId]);

  const closeGallery = useCallback(() => {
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

  /** 真正开始打开时拉数据（打开/关闭只经过 store，组件只是它的视图）。 */
  const wasOpenRef = useRef(false);
  useEffect(() => {
    if (isOpen && !wasOpenRef.current) {
      setSelected(null);
      void loadGallery();
      void loadApiAccountNames();
    }
    wasOpenRef.current = isOpen;
  }, [isOpen, loadApiAccountNames, loadGallery]);

  const handleOpenFolder = async () => {
    if (!gallery?.directoryExists) return;
    try {
      await revealItemInDir(gallery.directory);
    } catch (error) {
      logError("Failed to open Arknights screenshot folder", error, "ScreenshotGallery");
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
      await deleteArknightsScreenshot(deleteTarget.accountId, deleteTarget.name);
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
    timestamp === null ? "" : new Date(timestamp * 1000).toLocaleString(i18n.language);

  /** 账号 id 的展示名：能匹配到本地账户就用 API 昵称。 */
  const accountLabel = useCallback(
    (accountId: string) => apiAccounts.get(accountId)?.nickname || accountId,
    [apiAccounts],
  );

  /** 标题副标题文案：筛选中显示张数，否则显示账号汇总。 */
  const subtitle = useMemo(() => {
    if (selectedAccountId) {
      return t("launcher.screenshots.count", { count: visibleScreenshots.length });
    }
    return t("launcher.screenshots.account_summary", {
      accounts: gallery?.accounts.length ?? 0,
      total: gallery?.screenshots.length ?? 0,
    });
  }, [gallery, selectedAccountId, t, visibleScreenshots.length]);

  return (
    <>
      {/* 入口按钮渲染在右上角「渠道指示」下方（game-action-panel），
          通过 @/stores/screenshotGallery 这个轻量 store 请求打开图库。 */}

      {isOpen &&
        createPortal(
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
                      {selected?.name ?? t("launcher.screenshots.arknights_title")}
                    </h2>
                    {!selected && (
                      <p className="truncate text-xs text-muted" title={subtitle}>
                        {subtitle}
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
                        disabled={isLoading}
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
                  <div className="flex h-12 items-center gap-3 px-4 sm:px-6">
                    <GlassSelect
                      size="sm"
                      value={selectedAccountId || ALL_ACCOUNTS}
                      options={accountOptions}
                      onChange={(value) =>
                        setSelectedAccountId(value === ALL_ACCOUNTS ? "" : value)
                      }
                      className="w-72 min-w-0 max-w-full"
                    />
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
                      <GlassChip size="sm" color="default">
                        <span className="max-w-[16rem] truncate">
                          {accountLabel(selected.accountId)}
                        </span>
                      </GlassChip>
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

                  {!loadError && !isLoading && gallery?.screenshots.length === 0 && (
                    <div className="flex min-h-[50vh] flex-col items-center justify-center text-center">
                      <span className="lg-inset mb-4 flex h-16 w-16 items-center justify-center rounded-2xl text-muted">
                        <MorphIcon icon={Images} size={30} aria-hidden />
                      </span>
                      <h3 className="text-base font-medium text-foreground">
                        {t("launcher.screenshots.empty_title")}
                      </h3>
                      <p className="mt-2 max-w-md text-sm text-muted">
                        {t("launcher.screenshots.arknights_empty_desc")}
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
                        {t("launcher.screenshots.no_account_screenshots")}
                      </div>
                    )}

                  {gallery && visibleScreenshots.length > 0 && (
                    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 xl:grid-cols-4">
                      {visibleScreenshots.map((screenshot) => {
                        const named = apiAccounts.has(screenshot.accountId);
                        return (
                          <article
                            key={screenshot.path}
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
                                {/* 账号标签位恒定占高：有截图就一定有账号（子目录），
                                    恒挂载，不存在终末地图库「识别后才长出」的抖动问题。 */}
                                <span className="mt-1.5 flex h-5 min-w-0 items-center">
                                  <GlassChip
                                    size="sm"
                                    color={named ? "primary" : "default"}
                                    className="max-w-full"
                                  >
                                    <span className="truncate">
                                      {accountLabel(screenshot.accountId)}
                                    </span>
                                  </GlassChip>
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
