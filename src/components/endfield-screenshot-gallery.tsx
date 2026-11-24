import { useCallback, useEffect, useRef, useState } from "react";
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
} from "@/components/ui/glass";
import { Img } from "@/utils/imageLoader";
import { logError } from "@/utils/logger";
import {
  deleteEndfieldScreenshot,
  getEndfieldScreenshots,
  type EndfieldScreenshot,
  type EndfieldScreenshotGallery as GalleryData,
} from "@/utils/screenshotGalleryService";

function readableError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function EndfieldScreenshotGallery() {
  const { t, i18n } = useTranslation();
  const [isOpen, setIsOpen] = useState(false);
  const [gallery, setGallery] = useState<GalleryData | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selected, setSelected] = useState<EndfieldScreenshot | null>(null);
  const [isPreviewClosing, setIsPreviewClosing] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<EndfieldScreenshot | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const loadRequestRef = useRef(0);

  const loadGallery = useCallback(async () => {
    const requestId = ++loadRequestRef.current;
    setIsLoading(true);
    setLoadError(null);
    try {
      const data = await getEndfieldScreenshots();
      if (requestId === loadRequestRef.current) setGallery(data);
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

  const closeGallery = useCallback(() => {
    setIsOpen(false);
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
      const currentIndex = gallery.screenshots.findIndex(
        (screenshot) => screenshot.name === selected.name,
      );
      if (currentIndex < 0 || gallery.screenshots.length < 2) return;
      if (event.key === "ArrowLeft") {
        setSelected(
          gallery.screenshots[
            (currentIndex - 1 + gallery.screenshots.length) %
              gallery.screenshots.length
          ],
        );
      } else if (event.key === "ArrowRight") {
        setSelected(gallery.screenshots[(currentIndex + 1) % gallery.screenshots.length]);
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [closeGallery, closePreview, deleteTarget, gallery, isOpen, isPreviewClosing, selected]);

  const openGallery = () => {
    setIsOpen(true);
    setSelected(null);
    void loadGallery();
  };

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
    if (!gallery || !selected || gallery.screenshots.length < 2) return;
    const currentIndex = gallery.screenshots.findIndex(
      (screenshot) => screenshot.name === selected.name,
    );
    if (currentIndex < 0) return;
    const nextIndex =
      (currentIndex + direction + gallery.screenshots.length) %
      gallery.screenshots.length;
    setSelected(gallery.screenshots[nextIndex]);
  };

  const formatModifiedAt = (timestamp: number | null) =>
    timestamp === null
      ? ""
      : new Date(timestamp * 1000).toLocaleString(i18n.language);

  return (
    <>
      {createPortal(
        <button
          type="button"
          onClick={openGallery}
          aria-label={t("launcher.screenshots.open_gallery")}
          title={t("launcher.screenshots.open_gallery")}
          className="lg-media-chip lg-media-chip-interactive lg-glass-interactive fixed left-4 top-14 z-30 flex min-h-11 items-center gap-2 rounded-full px-3 text-sm font-medium text-white/90 transition-colors hover:text-white"
        >
          <MorphIcon icon={Images} size={17} aria-hidden />
          <span>{t("launcher.screenshots.open_gallery")}</span>
        </button>,
        document.body,
      )}

      {isOpen &&
        createPortal(
          <div className="fixed inset-0 z-[120] flex flex-col bg-black/90 text-white">
            <header className="flex min-h-16 shrink-0 items-center justify-between gap-3 border-b border-white/10 bg-black/25 px-4 sm:px-7">
              <div className="flex min-w-0 items-center gap-3">
                {selected && (
                  <button
                    type="button"
                    aria-label={t("launcher.screenshots.back_to_gallery")}
                    onClick={closePreview}
                    className="lg-media-chip lg-media-chip-interactive lg-glass-interactive flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-white/80 hover:text-white"
                  >
                    <MorphIcon icon={ArrowLeft} size={18} aria-hidden />
                  </button>
                )}
                <div className="min-w-0">
                  <h2 className="truncate text-base font-semibold sm:text-lg">
                    {selected?.name ?? t("launcher.screenshots.title")}
                  </h2>
                  {!selected && (
                    <p className="text-xs text-white/55">
                      {t("launcher.screenshots.count", {
                        count: gallery?.screenshots.length ?? 0,
                      })}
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
                      className="lg-media-chip lg-media-chip-interactive lg-glass-interactive flex h-10 w-10 items-center justify-center rounded-full text-white/80 hover:text-white disabled:cursor-not-allowed disabled:text-white/40"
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
                      className="lg-media-chip lg-media-chip-interactive lg-glass-interactive hidden h-10 items-center gap-2 rounded-full px-3 text-sm text-white/80 hover:text-white disabled:cursor-not-allowed disabled:text-white/40 sm:flex"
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
                    className="lg-media-chip lg-media-chip-interactive lg-glass-interactive flex h-10 w-10 items-center justify-center rounded-full text-red-200 hover:text-red-100"
                  >
                    <MorphIcon icon={Trash2} size={17} aria-hidden />
                  </button>
                )}
                <button
                  type="button"
                  aria-label={t("launcher.screenshots.close")}
                  title={t("launcher.screenshots.close")}
                  onClick={closeGallery}
                  className="lg-media-chip lg-media-chip-interactive lg-glass-interactive flex h-10 w-10 items-center justify-center rounded-full text-white/80 hover:text-white"
                >
                  <MorphIcon icon={X} size={18} aria-hidden />
                </button>
              </div>
            </header>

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
                  disabled={isPreviewClosing || (gallery?.screenshots.length ?? 0) < 2}
                  className="lg-media-chip lg-media-chip-interactive lg-glass-interactive flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-white/80 hover:text-white disabled:invisible sm:h-12 sm:w-12"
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
                    className="max-h-full max-w-full object-contain"
                    transparentPlaceholder
                  />
                  <div
                    className="mt-3 flex flex-wrap justify-center gap-x-4 gap-y-1 text-xs text-white/55"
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
                  disabled={isPreviewClosing || (gallery?.screenshots.length ?? 0) < 2}
                  className="lg-media-chip lg-media-chip-interactive lg-glass-interactive flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-white/80 hover:text-white disabled:invisible sm:h-12 sm:w-12"
                >
                  <MorphIcon icon={ChevronRight} size={20} aria-hidden />
                </button>
              </main>
            ) : (
              <main className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-7">
                {gallery?.directory && (
                  <p
                    className="mb-4 truncate text-xs text-white/45"
                    title={gallery.directory}
                  >
                    {t("launcher.screenshots.directory")}: {gallery.directory}
                  </p>
                )}

                {loadError && (
                  <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl bg-red-950/60 px-4 py-3 text-sm text-red-100">
                    <span>{loadError}</span>
                    <button
                      type="button"
                      onClick={() => void loadGallery()}
                      className="underline underline-offset-2"
                    >
                      {t("launcher.screenshots.retry")}
                    </button>
                  </div>
                )}

                {!loadError && !isLoading && gallery?.screenshots.length === 0 && (
                  <div className="flex min-h-[50vh] flex-col items-center justify-center text-center">
                    <span className="mb-4 flex h-16 w-16 items-center justify-center rounded-2xl bg-white/10 text-white/65">
                      <MorphIcon icon={Images} size={30} aria-hidden />
                    </span>
                    <h3 className="text-base font-medium text-white/90">
                      {t("launcher.screenshots.empty_title")}
                    </h3>
                    <p className="mt-2 max-w-md text-sm text-white/55">
                      {t("launcher.screenshots.empty_desc")}
                    </p>
                  </div>
                )}

                {isLoading && !gallery && (
                  <div className="flex min-h-[50vh] items-center justify-center">
                    <MorphIcon icon={RefreshCw} size={24} className="animate-spin text-white/60" aria-hidden />
                  </div>
                )}

                {gallery && gallery.screenshots.length > 0 && (
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 xl:grid-cols-4">
                    {gallery.screenshots.map((screenshot) => (
                      <article
                        key={screenshot.name}
                        className="group relative min-w-0 overflow-hidden rounded-xl bg-white/[0.06] transition-colors hover:bg-white/[0.1]"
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
                          <span className="relative block aspect-[16/10] overflow-hidden bg-black/30">
                            <Img
                              src={screenshot.path}
                              alt={screenshot.name}
                              className="absolute inset-0 h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                            />
                          </span>
                          <span className="block min-w-0 px-3 pb-3 pt-2.5">
                            <span className="block truncate text-sm font-medium text-white/90">
                              {screenshot.name}
                            </span>
                            <span className="mt-1 flex items-center justify-between gap-2 text-[11px] text-white/50">
                              <span className="truncate">
                                {formatModifiedAt(screenshot.modifiedAt)}
                              </span>
                              <span className="shrink-0">{formatFileSize(screenshot.sizeBytes)}</span>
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
                          className="lg-media-chip lg-media-chip-interactive lg-glass-interactive absolute right-2 top-2 flex h-9 w-9 items-center justify-center rounded-full text-red-100 sm:invisible sm:group-hover:visible"
                        >
                          <MorphIcon icon={Trash2} size={16} aria-hidden />
                        </button>
                      </article>
                    ))}
                  </div>
                )}
              </main>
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
                <GlassAlertDialog.Container size="sm">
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
          </div>,
          document.body,
        )}
    </>
  );
}
