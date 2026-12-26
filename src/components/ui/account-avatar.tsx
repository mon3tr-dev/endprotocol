import { useState } from "react";
import { Img } from "@/utils/imageLoader";
import clsx from "clsx";

interface AccountAvatarProps {
  src?: string;
  alt: string;
  size?: "xs" | "sm" | "md" | "lg" | "xl";
  className?: string;
}

const SIZE_CLASS: Record<NonNullable<AccountAvatarProps["size"]>, string> = {
  xs: "w-8 h-8 text-xs",
  sm: "w-10 h-10 text-sm",
  md: "w-12 h-12 text-base",
  lg: "w-16 h-16 text-2xl",
  xl: "w-20 h-20 text-3xl",
};

export function AccountAvatar({
  src,
  alt,
  size = "md",
  className,
}: AccountAvatarProps) {
  const fallbackLetter = alt.charAt(0).toUpperCase();
  // 记录加载失败的地址（而不是布尔值）：src 变了（如重新登录后头像换成新文件）
  // 就自动重试；之前直接在 onError 里改父节点 textContent 会把 React 管理的
  // <img> 节点摘掉，之后即使拿到新头像也再也渲染不出来。
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const showImage = Boolean(src) && failedSrc !== src;

  return (
    <div
      className={clsx(
        "relative flex-shrink-0 rounded-lg flex items-center justify-center font-bold text-primary-text overflow-hidden",
        SIZE_CLASS[size],
        className,
      )}
    >
      {showImage ? (
        <Img
          key={src}
          src={src!}
          alt={alt}
          className="w-full h-full avatar-feather"
          onError={() => setFailedSrc(src ?? null)}
        />
      ) : (
        fallbackLetter
      )}
    </div>
  );
}
