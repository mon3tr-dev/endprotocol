import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { revealItemInDir } from "@tauri-apps/plugin-opener";

import {
  CheckIcon,
  DownloadIcon,
  LoadingIcon,
} from "@/components/ui/app-icon";
import { pushGlobalAlert } from "@/components/ui/global-alert";
import { cn } from "@/lib/utils";
import { downloadImageToFolder } from "@/utils/imageDownloadService";
import { logError } from "@/utils/logger";
import { addMessage } from "@/utils/messageStore";

interface ImageDownloadButtonProps {
  /** 原图地址（不是缩略图档位），下载的就是这张图。 */
  url: string;
  /** 覆盖默认样式（例如查看器顶栏用舞台前景色）。 */
  className?: string;
  /** 图标像素尺寸，默认 16。 */
  size?: number;
  /** 无障碍 / 悬停提示文案；不传用通用「下载图片」。 */
  label?: string;
}

/**
 * 背景透明的纯图标下载按钮 —— 浮在图片上的「快速保存」。
 *
 * # 为什么是透明底
 *
 * 图片本身的颜色不可控：加一块半透明底会像贴了块膏药，盖住画面内容。
 * 纯图标 + `drop-shadow` 在亮图 / 暗图上都能看清，也不抢视觉焦点。
 *
 * # 点击反馈
 *
 * 按钮本身只切换图标（下载中 → 转圈，成功 → 对勾，1.6s 后复原）；
 * 成功通过应用消息通知（`addMessage`：消息中心 + 标题栏弹窗）告知保存路径，
 * 失败也写入消息队列，都不占用图片区域。
 * 点击会 `preventDefault` + `stopPropagation`：它常被放在「点图打开
 * 大图」「点卡片进详情」的点击面上，不能顺带触发那些动作。
 */
export function ImageDownloadButton({
  url,
  className,
  size = 16,
  label,
}: ImageDownloadButtonProps) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const resetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (resetTimerRef.current) clearTimeout(resetTimerRef.current);
    },
    [],
  );

  const handleDownload = async (event: React.MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    event.stopPropagation();
    if (busy || !url) return;
    setBusy(true);
    const result = await downloadImageToFolder(url);
    setBusy(false);
    if (result.ok) {
      setSaved(true);
      // 成功走应用内消息通知（消息中心 + 标题栏弹窗），带完整保存路径可回看，
      // 并提供「打开所在文件夹」动作（在资源管理器中定位该图片）。
      const savedPath = result.path;
      addMessage({
        type: "info",
        title: result.deduplicated
          ? t("media_feed_page.download_dedup_title")
          : t("media_feed_page.download_saved_title"),
        body: savedPath,
        actions: [
          {
            label: t("media_feed_page.download_open_folder"),
            variant: "secondary",
            onClick: async () => {
              try {
                await revealItemInDir(savedPath);
              } catch (error) {
                logError(`Failed to reveal ${savedPath}`, error);
              }
            },
          },
        ],
      });
      if (resetTimerRef.current) clearTimeout(resetTimerRef.current);
      resetTimerRef.current = setTimeout(() => setSaved(false), 1600);
    } else {
      pushGlobalAlert(
        "danger",
        t("media_feed_page.download_failed", { message: result.message }),
      );
    }
  };

  const title = busy
    ? t("media_feed_page.downloading")
    : saved
      ? t("media_feed_page.downloaded")
      : (label ?? t("media_feed_page.download_image"));

  return (
    <button
      type="button"
      aria-label={title}
      title={title}
      disabled={busy}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => void handleDownload(event)}
      className={cn(
        // 纯图标、透明底：不画圆片 / 不铺半透明色，只靠投影保证在任意图片上都看得清。
        "inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-transparent p-0 leading-none",
        "text-white/90 drop-shadow-[0_1px_3px_rgba(0,0,0,0.75)]",
        "transition-[color,transform] duration-150 hover:text-white active:scale-90",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70",
        "disabled:opacity-70",
        className,
      )}
    >
      {busy ? (
        <LoadingIcon size={size} className="animate-spin" />
      ) : saved ? (
        <CheckIcon size={size} />
      ) : (
        <DownloadIcon size={size} />
      )}
    </button>
  );
}
