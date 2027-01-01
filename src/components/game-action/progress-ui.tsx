import type { ReactNode } from "react";
import { createPortal } from "react-dom";
import { formatBytes } from "@/utils/launcherService";
import { formatEta } from "./format";

/** 下载/安装中按钮里的图标：静止的托盘 + 循环向下滑出的箭头。
 *
 * 刻意不用 `animate-spin` 的转圈圈——转圈表达的是「在等一个说不清的时长」，
 * 而下载/安装是「内容正落进来」，向下的箭头更贴切；箭头每轮滑到底部时淡出，
 * 再从上方重新出现，看起来就是连续的「往下搬」。 */
export function DownloadArrowIcon({ className }: { className?: string }) {
  return (
    <svg
      aria-hidden="true"
      className={className}
      fill="none"
      stroke="currentColor"
      viewBox="0 0 24 24"
    >
      <path
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth={2}
        d="M4 16.5v1a3 3 0 003 3h10a3 3 0 003-3v-1"
      />
      <g className="launcher-download-arrow">
        <path
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth={2}
          d="M12 3.5v7M8.5 8 12 11.5 15.5 8"
        />
      </g>
    </svg>
  );
}

/** 进度浮层外壳（固定 portal，安装/校验/预下载共用同一外观）
 *
 * 材质用 `.lg-media-chip`（媒体层：深 tint 固定、不随主题变），不能用
 * `.lg-regular`——后者浅色主题下是半透白底，而浮层内容（DownloadProgressBody、
 * 切换阶段文案）全是写死的 `text-white/*` 白字设计，浅色模式下白字压白底
 * 直接看不清。浮层永远压在游戏壁纸/视频上，与时间胶囊、「取消切换」按钮同属
 * 游戏 HUD，就该用同一套媒体层材质：无论主题深浅、壁纸亮暗都是深底白字。
 *
 * 定位与外层分离：外层只负责 fixed 定位 + 居中/翻转位移，内层才是玻璃宿主。
 * 一一对应两条硬约束：
 *  1. **玻璃宿主自己不能带 transform** —— 宿主一旦有 transform 就成为
 *     backdrop root，`::before` 的 backdrop-filter 采不到背后的视频，玻璃
 *     退化成半透明色块。居中位移必须由外层承担。
 *  2. 入场动画走 `animate-scale-in`（`--lg-dur-slow` / `--lg-ease-emphasized`
 *     + fill-mode backwards），与下拉、右键菜单、消息浮层同一套。这里原先
 *     写的是内联 `animation: switch-flyin 0.15s ease-out`，而 `switch-flyin`
 *     这个 `@keyframes` **在项目里根本不存在** —— 浮层其实一直在无动画硬闪。
 *     同时 `.lg-media-chip` 不自带阴影，原先的 `shadow-2xl` 是一层写死的
 *     黑色投影，与 `--lg-shadow-float` 那套令牌不是一回事，一并去掉。 */
export function ProgressFlyout({
  pos,
  children,
}: {
  pos: { x: number; y: number };
  children: ReactNode;
}) {
  return createPortal(
    <div
      className="pointer-events-none fixed z-[200]"
      style={{
        left: pos.x,
        top: pos.y,
        transform:
          pos.y < 200 ? "translate(-50%, 0)" : "translate(-50%, -100%)",
      }}
    >
      <div className="lg-media-chip w-64 rounded-xl px-4 py-3 animate-scale-in">
        {children}
      </div>
    </div>,
    document.body,
  );
}

/** 进度浮层里的下载型内容：已下载/总量 + 进度条 + 速度/剩余时间 + 当前文件 */
export function DownloadProgressBody({
  downloaded,
  total,
  speed,
  currentFile,
  calculatingLabel,
}: {
  downloaded: number;
  total: number;
  speed: number;
  currentFile?: string | null;
  calculatingLabel: string;
}) {
  return (
    <>
      <div className="flex items-center justify-between text-xs text-white/50 mb-1.5">
        <span>{formatBytes(downloaded)}</span>
        <span>{formatBytes(total)}</span>
      </div>
      <div className="w-full h-1.5 rounded-full bg-white/10 mb-2 overflow-hidden">
        <div
          className="h-full rounded-full bg-primary transition-all duration-300"
          style={{ width: `${total > 0 ? (downloaded / total) * 100 : 0}%` }}
        />
      </div>
      <div className="flex items-center justify-between text-[10px] text-white/40">
        <span>{speed > 0 ? `${formatBytes(Math.round(speed))}/s` : "—"}</span>
        <span>
          {total > downloaded
            ? speed > 0
              ? formatEta(Math.round((total - downloaded) / speed))
              : calculatingLabel
            : ""}
        </span>
      </div>
      {currentFile && (
        <div
          className="mt-1.5 text-[10px] text-white/30 truncate"
          title={currentFile}
        >
          {currentFile.split("/").pop()}
        </div>
      )}
    </>
  );
}
