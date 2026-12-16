import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";

import { ChevronDownIcon } from "@/components/ui/app-icon";
import { cn } from "@/lib/utils";
import { openInAppBrowser } from "@/stores/inAppBrowser";
import { logError } from "@/utils/logger";
import { splitTextLinks } from "@/utils/textLinks";

/**
 * 纯文本的「折叠 + 链接识别」显示块。
 *
 * # 它解决什么
 *
 * 森空岛的简介类字段（`FeedUser.profile`、账号页的 `SklandUserInfo.profile`、
 * 合集 `volume.content`）都是**纯字符串**：没有正文那样的行内元素结构，也不会
 * 替我们标出哪一段是链接。于是：
 *
 * - 写满几屏的简介会把整页撑开，作者的作品列表被顶到屏幕外；
 * - 简介里贴的活动地址、群链接是一串不能点的字。
 *
 * 这里同时处理两件事：超过 `lines` 行时折叠并给「展开 / 收起」，能认出
 * `http(s)://` 的片段渲染成可点按钮。
 *
 * # 为什么要「影子节点」测溢出
 *
 * `-webkit-line-clamp` 在 Chromium 里会把超出行数的内容**不参与布局**地裁掉，
 * `scrollHeight` 是否反映真实高度在各引擎上并不一致 —— 拿它判「要不要显示展开
 * 按钮」，结果就是有的平台永远不显示按钮（或永远显示）。所以这里额外渲染一份
 * **不加 clamp、绝对定位、`inert` + `opacity-0`** 的同样内容当标尺：它的高度
 * 就是「完全展开后多高」，和可见块的 `clientHeight` 一比即可。
 *
 * 标尺必须 `inert`：它内部也有可点链接（`<button>`），不进无障碍树、不能被
 * Tab 键走到，否则读屏器会念两遍同一段简介。
 */

/** 与 `feed-rich-text.tsx` 的正文链接同一套视觉（那边不能反向依赖 ui，故各留一份）。 */
const LINK_CLASS =
  "text-primary underline decoration-primary/40 underline-offset-2 [transition:color_var(--lg-dur-fast)_var(--lg-ease-standard)]";

/** 展开 / 收起按钮：低对比度小字，不给视觉重心。 */
const TOGGLE_CLASS =
  "mt-0.5 inline-flex items-center gap-1 rounded text-xs font-medium text-muted transition-colors lg-hoverable hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40";

export interface CollapsibleTextProps {
  /** 原始纯文本，`\n` 会保留（`whitespace-pre-wrap`）。 */
  text: string;
  /** 折叠时显示的行数，默认 3。 */
  lines?: number;
  /** 正文样式（字号 / 颜色 / 行高），同时作用于可见块与标尺。 */
  className?: string;
  /** 外层（含展开按钮）的样式。 */
  containerClassName?: string;
  /**
   * 链接点击回调。
   *
   * 缺省时直接 `openInAppBrowser`；feed 侧传入以把站内帖子链接改走应用内详情。
   */
  onOpenLink?: (url: string) => void;
  /** 关掉链接识别，只当纯文本显示。 */
  linkify?: boolean;
}

export function CollapsibleText({
  text,
  lines = 3,
  className,
  containerClassName,
  onOpenLink,
  linkify = true,
}: CollapsibleTextProps) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const [overflowing, setOverflowing] = useState(false);

  const contentRef = useRef<HTMLDivElement | null>(null);
  const rulerRef = useRef<HTMLDivElement | null>(null);
  /**
   * 最近一次**折叠态**下量到的高度。
   *
   * 展开后可见块不再被 clamp，自身量不出「折叠时多高」，只能记上一次的值来
   * 判断「展开后的内容是否还值得收起」。窗口在展开状态下被拉宽时这个值会偏
   * 旧，最多让「收起」多留一会儿，收起后立刻重新量准。
   */
  const collapsedHeightRef = useRef(0);
  const textId = useId();

  const handleLink = useCallback(
    (href: string, event: MouseEvent<HTMLButtonElement>) => {
      // 简介在作者主页里被整块包在可点的卡片内，不拦冒泡会连带跳走
      event.stopPropagation();
      if (onOpenLink) {
        onOpenLink(href);
        return;
      }
      try {
        openInAppBrowser(href);
      } catch (error) {
        logError("Failed to open profile link", error, "CollapsibleText");
      }
    },
    [onOpenLink],
  );

  const renderContent = (interactive: boolean): ReactNode => {
    if (!linkify) return text;
    const segments = splitTextLinks(text);
    return segments.map((segment, index) => {
      if (!segment.href) return segment.text;
      return (
        <button
          key={`${index}-${segment.href}`}
          type="button"
          // 标尺里的链接不该被 Tab 到；`inert` 已经挡住，这层是双保险
          tabIndex={interactive ? undefined : -1}
          title={segment.href}
          onClick={interactive ? (event) => handleLink(segment.href!, event) : undefined}
          className={cn(
            LINK_CLASS,
            interactive && "cursor-pointer hover:decoration-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40",
          )}
        >
          {segment.text}
        </button>
      );
    });
  };

  // 量「完全展开会有多高」：标尺高度 vs 折叠块可见高度。
  // 折叠块的高度受 clamp 约束，标尺不受 —— 两者之差就是被藏起来的行。
  useLayoutEffect(() => {
    const ruler = rulerRef.current;
    const content = contentRef.current;
    if (!ruler || !content) return;

    const measure = () => {
      const full = ruler.scrollHeight;
      if (!expanded) collapsedHeightRef.current = content.clientHeight;
      const clamped = expanded ? collapsedHeightRef.current : content.clientHeight;
      setOverflowing(full > clamped + 1);
    };

    measure();

    if (typeof ResizeObserver === "undefined") return;
    // 宽度变化会重新折行，行数可能跨过阈值（拉宽窗口后简介不再溢出）
    const observer = new ResizeObserver(measure);
    observer.observe(ruler);
    observer.observe(content);
    return () => observer.disconnect();
  }, [text, lines, linkify, expanded]);

  // 文字换了一段（切到另一个作者）时收回展开状态
  useEffect(() => {
    setExpanded(false);
  }, [text]);

  if (!text) return null;

  const collapsed = !expanded;
  const clampStyle: CSSProperties | undefined = collapsed
    ? {
        display: "-webkit-box",
        WebkitBoxOrient: "vertical",
        WebkitLineClamp: lines,
        overflow: "hidden",
      }
    : undefined;

  return (
    <div className={cn("min-w-0", containerClassName)}>
      <div className="relative">
        {/* 标尺：不可见、不可聚焦、不参与无障碍树，只为测真实高度 */}
        <div
          ref={rulerRef}
          aria-hidden
          inert
          className={cn(
            // 必须与可见块**同样的排版属性**（换行方式、断词、宽度），否则量出来的
            // 高度与真正展开后的高度对不上：`whitespace-pre-wrap` 少一个 `\n`
            // 就少一行，带换行的简介会永远量成「不溢出」
            "pointer-events-none absolute inset-x-0 top-0 select-none whitespace-pre-wrap break-words opacity-0",
            className,
          )}
        >
          {renderContent(false)}
        </div>
        <div
          id={textId}
          ref={contentRef}
          style={clampStyle}
          className={cn("whitespace-pre-wrap break-words", className)}
        >
          {renderContent(true)}
        </div>
      </div>
      {overflowing && (
        <button
          type="button"
          onClick={() => setExpanded((value) => !value)}
          aria-expanded={expanded}
          aria-controls={textId}
          className={TOGGLE_CLASS}
        >
          {expanded ? t("messages.collapse") : t("messages.expand")}
          <ChevronDownIcon
            size={12}
            className={cn(
              "[transition:transform_var(--lg-dur-fast)_var(--lg-ease-standard)]",
              expanded && "rotate-180",
            )}
          />
        </button>
      )}
    </div>
  );
}
