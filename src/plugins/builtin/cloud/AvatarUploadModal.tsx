import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { useTranslation } from "react-i18next";
import { GlassButton, GlassModal } from "@/components/ui/glass";
import {
  CameraIcon,
  RotateBackIcon,
  TrashIcon,
  UploadIcon,
  ZoomInIcon,
  ZoomOutIcon,
} from "@/components/ui/app-icon";
import { TurnstileWidget } from "@/components/cloud/turnstile-widget";
import { cloudRemoveAvatar, cloudUploadAvatar } from "@/utils/cloudService";
import { addMessage } from "@/utils/messageStore";
import logger from "@/utils/logger";

/** 与云端 `PUT /me/avatar` 的约定一致：输出 256×256 JPEG（服务端上限 1 MB）。 */
const OUTPUT_SIZE = 256;
const MAX_SOURCE_BYTES = 20 * 1024 * 1024;
const JPEG_QUALITY = 0.9;
const MIN_ZOOM = 1;
const MAX_ZOOM = 4;

interface AvatarUploadModalProps {
  isOpen: boolean;
  onClose: () => void;
  /** 服务端 Turnstile siteKey；未启用时传 null（提交不带令牌） */
  siteKey: string | null;
  /** 当前是否已有自定义头像（提供「移除」入口） */
  hasAvatar: boolean;
  /** 上传/移除成功后回调（用于刷新会话档案） */
  onChanged: () => void;
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = reader.result;
      if (typeof result !== "string") {
        reject(new Error("encode failed"));
        return;
      }
      resolve(result.slice(result.indexOf(",") + 1));
    };
    reader.onerror = () => reject(reader.error ?? new Error("encode failed"));
    reader.readAsDataURL(blob);
  });
}

/**
 * 本地头像上传：选图 → 方形裁剪（拖拽平移 + 滚轮/滑杆缩放）→ 256×256 JPEG →
 * Turnstile（动作 `avatar`）→ 经 `cloud_upload_avatar` 提交云端。
 */
export function AvatarUploadModal({
  isOpen,
  onClose,
  siteKey,
  hasAvatar,
  onChanged,
}: AvatarUploadModalProps) {
  const { t } = useTranslation();

  const [imgSrc, setImgSrc] = useState<string | null>(null);
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null);
  const [stageSide, setStageSide] = useState(0);
  const [zoom, setZoom] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [token, setToken] = useState("");
  const [turnstileKey, setTurnstileKey] = useState(0);
  const [busy, setBusy] = useState<"upload" | "remove" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const stageRef = useRef<HTMLDivElement>(null);
  const previewRef = useRef<HTMLCanvasElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const objectUrlRef = useRef<string | null>(null);
  const bitmapRef = useRef<ImageBitmap | null>(null);
  const dragRef = useRef<{ startX: number; startY: number; baseX: number; baseY: number } | null>(
    null,
  );

  /** zoom=1 时短边恰好铺满裁剪框（源图像素 → CSS 像素）。 */
  const cover = stageSide && natural ? stageSide / Math.min(natural.w, natural.h) : 1;
  const scale = cover * zoom;

  const resetSelection = useCallback(() => {
    if (objectUrlRef.current) {
      URL.revokeObjectURL(objectUrlRef.current);
      objectUrlRef.current = null;
    }
    bitmapRef.current?.close();
    bitmapRef.current = null;
    setImgSrc(null);
    setNatural(null);
    setZoom(1);
    setOffset({ x: 0, y: 0 });
  }, []);

  // 关闭时整体复位，下次打开是干净状态
  useEffect(() => {
    if (!isOpen) {
      resetSelection();
      setToken("");
      setBusy(null);
      setError(null);
    }
  }, [isOpen, resetSelection]);

  // 组件卸载兜底释放 object URL 与位图
  useEffect(
    () => () => {
      if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current);
      bitmapRef.current?.close();
    },
    [],
  );

  // 量取裁剪框边长（模态宽度随窗口变化，ResizeObserver 保持同步）
  useEffect(() => {
    const stage = stageRef.current;
    if (!imgSrc || !stage) return;
    const update = () => setStageSide(stage.clientWidth);
    update();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(update);
    observer.observe(stage);
    return () => observer.disconnect();
  }, [imgSrc]);

  const clampOffset = useCallback(
    (nextZoom: number, x: number, y: number) => {
      if (!natural || !stageSide) return { x: 0, y: 0 };
      const nextScale = (stageSide / Math.min(natural.w, natural.h)) * nextZoom;
      const maxX = Math.max(0, (natural.w * nextScale - stageSide) / 2);
      const maxY = Math.max(0, (natural.h * nextScale - stageSide) / 2);
      return {
        x: Math.min(maxX, Math.max(-maxX, x)),
        y: Math.min(maxY, Math.max(-maxY, y)),
      };
    },
    [natural, stageSide],
  );

  const applyZoom = useCallback(
    (next: number) => {
      const clamped = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, next));
      setZoom(clamped);
      setOffset((prev) => clampOffset(clamped, prev.x, prev.y));
    },
    [clampOffset],
  );

  const handleFile = useCallback(
    async (file: File | undefined) => {
      if (!file) return;
      setError(null);
      if (!file.type.startsWith("image/")) {
        setError(t("cloud_page.avatar.error_type"));
        return;
      }
      if (file.size > MAX_SOURCE_BYTES) {
        setError(t("cloud_page.avatar.error_size"));
        return;
      }
      const bitmap = await createImageBitmap(file).catch(() => null);
      if (!bitmap || bitmap.width <= 0 || bitmap.height <= 0) {
        setError(t("cloud_page.avatar.error_load"));
        return;
      }
      const url = URL.createObjectURL(file);
      if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current);
      bitmapRef.current?.close();
      objectUrlRef.current = url;
      bitmapRef.current = bitmap;
      setNatural({ w: bitmap.width, h: bitmap.height });
      setImgSrc(url);
      setZoom(1);
      setOffset({ x: 0, y: 0 });
      // 换图后旧令牌作废（Turnstile 一次性），重建组件强制重新验证
      setToken("");
      setTurnstileKey((value) => value + 1);
    },
    [t],
  );

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    dragRef.current = {
      startX: event.clientX,
      startY: event.clientY,
      baseX: offset.x,
      baseY: offset.y,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    setOffset(
      clampOffset(
        zoom,
        drag.baseX + event.clientX - drag.startX,
        drag.baseY + event.clientY - drag.startY,
      ),
    );
  };

  const handlePointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    dragRef.current = null;
    event.currentTarget.releasePointerCapture(event.pointerId);
  };

  /** 把当前裁剪视口画到目标canvas（256 导出与预览共用，保证所见即所得）。 */
  const drawCrop = useCallback(
    (canvas: HTMLCanvasElement, size: number) => {
      const bitmap = bitmapRef.current;
      if (!bitmap || !stageSide) return;
      const currentScale = (stageSide / Math.min(bitmap.width, bitmap.height)) * zoom;
      const visible = stageSide / currentScale; // 视口对应的源图像素边长
      const sx = bitmap.width / 2 - visible / 2 - offset.x / currentScale;
      const sy = bitmap.height / 2 - visible / 2 - offset.y / currentScale;

      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      // 透明 PNG 转 JPEG 时补白底，避免透明区域变黑
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, size, size);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(bitmap, sx, sy, visible, visible, 0, 0, size, size);
    },
    [offset, stageSide, zoom],
  );

  useEffect(() => {
    if (imgSrc && previewRef.current) drawCrop(previewRef.current, OUTPUT_SIZE);
  }, [drawCrop, imgSrc]);

  const handleUpload = useCallback(async () => {
    if (!imgSrc || busy) return;
    if (siteKey && !token) {
      setError(t("cloud_page.avatar.verification_hint"));
      return;
    }
    setError(null);
    setBusy("upload");
    try {
      const canvas = document.createElement("canvas");
      drawCrop(canvas, OUTPUT_SIZE);
      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob((result) => resolve(result), "image/jpeg", JPEG_QUALITY),
      );
      if (!blob) {
        setError(t("cloud_page.avatar.error_encode"));
        return;
      }
      const dataBase64 = await blobToBase64(blob);
      const result = await cloudUploadAvatar({
        dataBase64,
        turnstileToken: token || undefined,
      });
      if (!result.ok) {
        setError(result.error);
        setToken("");
        setTurnstileKey((value) => value + 1);
        return;
      }
      addMessage({ type: "info", title: t("cloud_page.avatar.uploaded"), tag: "cloud:avatar" });
      onChanged();
      onClose();
    } catch (err) {
      logger.warn(`[cloud] avatar upload failed: ${String(err)}`);
      setError(t("cloud_page.avatar.error_encode"));
    } finally {
      setBusy(null);
    }
  }, [busy, drawCrop, imgSrc, onClose, onChanged, siteKey, t, token]);

  const handleRemove = useCallback(async () => {
    if (busy) return;
    setError(null);
    setBusy("remove");
    try {
      const result = await cloudRemoveAvatar();
      if (!result.ok) {
        setError(result.error);
        return;
      }
      addMessage({ type: "info", title: t("cloud_page.avatar.removed"), tag: "cloud:avatar" });
      onChanged();
      onClose();
    } finally {
      setBusy(null);
    }
  }, [busy, onClose, onChanged, t]);

  return (
    <GlassModal isOpen={isOpen} onOpenChange={(open) => !open && onClose()}>
      <GlassModal.Backdrop>
        <GlassModal.Container size="md" placement="center" scroll="outside">
          <GlassModal.Dialog className="border border-separator/60 p-0">
            <GlassModal.Header className="px-6 pb-2 pt-5">
              <GlassModal.Heading>{t("cloud_page.avatar.title")}</GlassModal.Heading>
            </GlassModal.Header>
            <GlassModal.Body className="space-y-4 px-6 py-3">
              <input
                ref={fileInputRef}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                className="hidden"
                onChange={(event) => {
                  void handleFile(event.target.files?.[0]);
                  event.target.value = "";
                }}
              />
              {!imgSrc ? (
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="mx-auto flex aspect-square w-full max-w-[300px] cursor-pointer flex-col items-center justify-center gap-3 rounded-2xl border border-dashed border-separator text-muted transition-colors hover:border-primary/60 hover:text-primary"
                >
                  <CameraIcon className="h-8 w-8" />
                  <span className="text-sm">{t("cloud_page.avatar.pick")}</span>
                  <span className="max-w-[220px] text-center text-xs leading-snug">
                    {t("cloud_page.avatar.hint")}
                  </span>
                </button>
              ) : (
                <>
                  <div className="flex flex-wrap items-start justify-center gap-4">
                    <div
                      ref={stageRef}
                      onWheel={(event) => {
                        event.preventDefault();
                        applyZoom(zoom * Math.exp(-event.deltaY * 0.0015));
                      }}
                      onPointerDown={handlePointerDown}
                      onPointerMove={handlePointerMove}
                      onPointerUp={handlePointerUp}
                      onPointerCancel={handlePointerUp}
                      className="relative aspect-square w-[220px] shrink-0 cursor-grab touch-none select-none overflow-hidden rounded-2xl border border-separator/70 bg-black/5 active:cursor-grabbing"
                    >
                      <img
                        src={imgSrc}
                        alt=""
                        draggable={false}
                        className="absolute left-1/2 top-1/2 max-w-none origin-center"
                        style={{
                          width: natural ? natural.w * scale : undefined,
                          height: natural ? natural.h * scale : undefined,
                          transform: `translate(calc(-50% + ${offset.x}px), calc(-50% + ${offset.y}px))`,
                        }}
                      />
                      {/* 三分构图参考线 */}
                      <div className="pointer-events-none absolute inset-0 grid grid-cols-3 grid-rows-3">
                        {Array.from({ length: 9 }).map((_, index) => (
                          <div key={index} className="border border-white/25" />
                        ))}
                      </div>
                    </div>
                    <div className="flex flex-col items-center gap-2">
                      <canvas
                        ref={previewRef}
                        className="h-20 w-20 rounded-xl border border-separator/70"
                      />
                      <span className="text-xs text-muted">{t("cloud_page.avatar.preview")}</span>
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    <GlassButton
                      size="sm"
                      variant="ghost"
                      aria-label={t("cloud_page.avatar.zoom_out")}
                      onClick={() => applyZoom(zoom / 1.2)}
                    >
                      <ZoomOutIcon className="h-4 w-4" />
                    </GlassButton>
                    <input
                      type="range"
                      min={MIN_ZOOM}
                      max={MAX_ZOOM}
                      step={0.01}
                      value={zoom}
                      onChange={(event) => applyZoom(Number(event.target.value))}
                      className="h-1.5 flex-1 cursor-pointer accent-primary"
                      aria-label={t("cloud_page.avatar.zoom")}
                    />
                    <GlassButton
                      size="sm"
                      variant="ghost"
                      aria-label={t("cloud_page.avatar.zoom_in")}
                      onClick={() => applyZoom(zoom * 1.2)}
                    >
                      <ZoomInIcon className="h-4 w-4" />
                    </GlassButton>
                    <GlassButton
                      size="sm"
                      variant="ghost"
                      startContent={<RotateBackIcon className="h-4 w-4" />}
                      onClick={() => {
                        setZoom(1);
                        setOffset({ x: 0, y: 0 });
                      }}
                    >
                      {t("cloud_page.avatar.reset")}
                    </GlassButton>
                    <GlassButton
                      size="sm"
                      variant="ghost"
                      startContent={<CameraIcon className="h-4 w-4" />}
                      onClick={() => fileInputRef.current?.click()}
                    >
                      {t("cloud_page.avatar.replace")}
                    </GlassButton>
                  </div>

                  {siteKey && (
                    <div className="space-y-1.5">
                      <p className="text-sm font-medium text-foreground">
                        {t("cloud_page.avatar.verification")}
                      </p>
                      <TurnstileWidget
                        key={turnstileKey}
                        siteKey={siteKey}
                        action="avatar"
                        theme="auto"
                        onToken={setToken}
                        onError={() => setToken("")}
                      />
                    </div>
                  )}
                </>
              )}

              {error && <p className="text-xs text-danger-text">{error}</p>}
            </GlassModal.Body>
            <GlassModal.Footer className="border-t border-separator px-6 py-4">
              <div className="flex flex-1 items-center justify-between gap-2">
                {hasAvatar ? (
                  <GlassButton
                    variant="ghost"
                    isDisabled={busy !== null}
                    isLoading={busy === "remove"}
                    startContent={<TrashIcon className="h-4 w-4" />}
                    onClick={() => void handleRemove()}
                  >
                    {t("cloud_page.avatar.remove")}
                  </GlassButton>
                ) : (
                  <span />
                )}
                <div className="flex items-center gap-2">
                  <GlassButton variant="ghost" isDisabled={busy !== null} onClick={onClose}>
                    {t("common.cancel")}
                  </GlassButton>
                  {imgSrc ? (
                    <GlassButton
                      variant="primary"
                      isLoading={busy === "upload"}
                      isDisabled={busy !== null}
                      startContent={<UploadIcon className="h-4 w-4" />}
                      onClick={() => void handleUpload()}
                    >
                      {t(
                        busy === "upload"
                          ? "cloud_page.avatar.uploading"
                          : "cloud_page.avatar.upload",
                      )}
                    </GlassButton>
                  ) : (
                    <GlassButton
                      variant="primary"
                      isDisabled={busy !== null}
                      startContent={<CameraIcon className="h-4 w-4" />}
                      onClick={() => fileInputRef.current?.click()}
                    >
                      {t("cloud_page.avatar.pick")}
                    </GlassButton>
                  )}
                </div>
              </div>
            </GlassModal.Footer>
          </GlassModal.Dialog>
        </GlassModal.Container>
      </GlassModal.Backdrop>
    </GlassModal>
  );
}
