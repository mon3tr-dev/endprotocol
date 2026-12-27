import clsx from "clsx";

/** Ko-fi 赞助页地址 */
export const KO_FI_URL = "https://ko-fi.com/mon3tr111";

/** 本地打包的 Ko-fi 官方 GitHub 小徽标（3x 位图，避免离线 / 网络受限时裂图） */
export const KO_FI_BADGE_SRC = "/assets/ko-fi-button.png";

export interface KoFiButtonProps {
  /** 外层链接的附加类名 */
  className?: string;
  /** 徽标图片的尺寸类名，默认 h-7（约 208×28） */
  imgClassName?: string;
}

/**
 * Ko-fi 赞助徽标按钮：点击在新窗口打开赞助页。
 * 侧边栏底部与设置页「关于」卡片共用。
 */
export const KoFiButton = ({ className, imgClassName }: KoFiButtonProps) => (
  <a
    href={KO_FI_URL}
    target="_blank"
    rel="noopener noreferrer"
    title="Support me on Ko-fi"
    aria-label="Support me on Ko-fi"
    className={clsx(
      "inline-flex shrink-0 rounded-full transition-transform duration-200 hover:scale-105 active:scale-95",
      className,
    )}
  >
    <img
      src={KO_FI_BADGE_SRC}
      alt="Support me on Ko-fi"
      draggable={false}
      className={clsx("w-auto select-none", imgClassName ?? "h-7")}
    />
  </a>
);
