import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent,
} from "react";
import { useTranslation } from "react-i18next";

import { ChevronDownIcon } from "@/components/ui/app-icon";
import { cn } from "@/lib/utils";
import { openInAppBrowser } from "@/stores/inAppBrowser";
import type { FeedImage, FeedInlineRun } from "@/types/feed";
import { useCachedImage } from "@/hooks/useCachedImage";
import { logError } from "@/utils/logger";
import { FeedDocumentImage } from "@/components/feed/feed-document-image";
import { ImageDownloadButton } from "@/components/ui/image-download-button";
import { useStickerImage } from "@/utils/stickerAssets";

/**
 * 富文本行内片段渲染（正文 / 评论共用）。
 *
 * # 为什么需要这一层
 *
 * 森空岛正文是「块 + 行内元素」结构，行内元素有五种 kind（`text` / `emoji` /
 * `sticker` / `link` / `at`），而且**样式键全部可选**。早期渲染层只取
 * `el.text.text`：表情、贴纸、链接、@提及 这四种都没有 `text` 载荷，取到
 * `undefined` 后整段变成空串 —— 用户看到的就是「带特殊字符或活动链接的评论
 * 一片空白」。这里改成按 kind 取对应载荷，并保留加粗/斜体/删除线/下划线/颜色。
 *
 * # 表情与贴纸显示真实图片
 *
 * 服务端只给 `id` + `text`（「加油」「干杯」），图片地址要用
 * `GET /api/v1/sticker-category/list` 的 `cdn + "/" + path` 拼出来 —— 详见
 * [`stickerAssets.ts`](@/utils/stickerAssets)。取图仍然走
 * `useCachedImage` → 后端 `download_image`：CDN 要 Referer，裸 `<img src>` 会裂图。
 *
 * 图没下来（离线 / 清单里没有这个 id / 下载失败）时退回 `text` 画的文字胶囊。
 * 这不是兜底洁癖：表情在正文里是「一句话的主体」，显示不出来时读者至少要知道
 * 原文是「干杯」而不是一段空白。
 *
 * # 链接
 *
 * - `http(s)://` → 由外层给的 `onOpenLink` 决定落点；没给就退化成内置浏览器
 *   （`openInAppBrowser`）。评论里的活动链接是用户最想点开的东西，交给系统
 *   浏览器会把用户踢出应用。
 *
 *   **为什么落点要由外层决定**：正文里常有指向站内帖子的
 *   `https://www.skland.com/article?id=<itemId>`（分享文案粘进正文、官方活动
 *   引导），交给内置浏览器会先加载整站再跳转；外层知道怎么把它换成应用内
 *   详情视图（`pages/media-feed.tsx` 的 `openNotificationLink`）。本文件只做
 *   渲染、不认识帖子 id，所以只透传 href。
 * - `skland://` → **不可点**，只做高亮。这是森空岛自己的深链（`skland://tag?id=`
 *   这类标签页在本应用里没有落点），点了没反应比点了出事好。
 */

/** 链接的视觉样式：主色 + 下划线，两种链接共用。 */
const LINK_CLASS =
  "text-primary underline decoration-primary/40 underline-offset-2 [transition:color_var(--lg-dur-fast)_var(--lg-ease-standard)]";

/** 表情 / 贴纸的「胶囊」样式：淡底，与正文区分但不喧宾夺主。 */
const ASSET_CLASS =
  "mx-0.5 inline-flex items-baseline rounded bg-foreground/[0.07] px-1 text-[0.92em] leading-normal text-foreground/75";

/**
 * 表情 / 贴纸图片的尺寸：**按字号缩放**而不是固定 px。
 *
 * 正文是 `text-sm`、评论是 `text-sm`、块引用可能更小，写死 `h-5 w-5` 会让
 * 同一张表情在不同位置一大一小。`1.35em` 比行高（`leading-relaxed` ≈ 1.625em）
 * 略小，表情不会把行撑开；`align-[-0.32em]` 把图片往下压，视觉上落在正文的
 * 基线中段（纯 `vertical-align: baseline` 会让图片整体偏高，像上标）。
 */
const STICKER_IMG_CLASS = "mx-0.5 inline-block h-[1.35em] w-auto max-w-none align-[-0.32em]";

/** 单条链接片段。
 *
 * `skland://` 这种不可跳转的深链渲染成 `<span>` 而不是禁用按钮 —— 禁用按钮
 * 会带 `disabled` 语义（读屏器念「不可用」），而它其实只是**没有对应页面**，
 * 高亮展示即可。
 *
 * `onOpenLink` 由外层注入（见文件头 §链接）；不传就走内置浏览器。
 */
function LinkRun({
  run,
  onOpenLink,
}: {
  run: FeedInlineRun;
  onOpenLink?: (href: string) => void;
}) {
  const href = run.href ?? "";
  const external = href.startsWith("http://") || href.startsWith("https://");

  const handleClick = (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    if (!external) return;
    try {
      if (onOpenLink) onOpenLink(href);
      else openInAppBrowser(href);
    } catch (error) {
      logError("Failed to open feed inline link", error, "FeedRichText");
    }
  };

  if (!external) {
    return (
      <span className={LINK_CLASS} title={href || undefined}>
        {run.text}
      </span>
    );
  }

  return (
    <button
      type="button"
      onClick={handleClick}
      title={href}
      className={`${LINK_CLASS} cursor-pointer hover:decoration-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40`}
    >
      {run.text}
    </button>
  );
}

/**
 * 表情 / 贴纸：先试着显示真图，拿不到就退回文字胶囊。
 *
 * 抽成独立组件而不是在 `Run` 里调 hook —— hook 不能在条件分支里调用，而 `Run`
 * 对 `text` 片段是提前 return 的。
 *
 * `<img>` 显式写 `alt`（用文案）而不是空：图裂时浏览器会显示 alt 文本，正好
 * 等价于原来的胶囊；读屏器读到的也是「加油」而不是一串哈希 id。
 */
function StickerRun({ run }: { run: FeedInlineRun }) {
  const src = useStickerImage(run.assetId);

  if (!src) {
    return <span className={ASSET_CLASS}>{run.text}</span>;
  }

  return <img src={src} alt={run.text} title={run.text} className={STICKER_IMG_CLASS} draggable={false} />;
}

/**
 * 分隔线（`horizontalLine` 块）。
 *
 * 服务端给的是 `{"kind":"2"}` / `{"kind":"4"}` 两档样式编号，实测只是粗细/间距
 * 的差别，语义完全一样，这里统一画成一条中性色细线。用 `<hr>` 而不是带
 * 上下边框的空 `div`：它是**结构上的分隔**，读屏器会念出来，样式上也不用和
 * `whitespace-pre-wrap` 的段落挤在一起。
 */
function RuleRun() {
  return <hr className="my-3 h-px w-full border-0 bg-separator/70" />;
}

/** 一段文字里的单个行内片段。 */
function Run({
  run,
  onOpenLink,
}: {
  run: FeedInlineRun;
  onOpenLink?: (href: string) => void;
}) {
  if (run.kind === "link") return <LinkRun run={run} onOpenLink={onOpenLink} />;
  if (run.kind === "emoji" || run.kind === "sticker") return <StickerRun run={run} />;
  if (run.kind === "rule") return <RuleRun />;
  if (run.kind === "image" && run.image) return <InlineImage run={run} />;
  if (run.kind === "at") {
    return <span className="text-primary">@{run.text}</span>;
  }

  const style: CSSProperties = {};
  if (run.color) style.color = run.color;
  // 服务端下发的颜色是按**浅色**背景挑的（`#222222` 占绝大多数），暗色主题下
  // 正文色是浅色，照抄会得到一段几乎看不见的黑字 —— 暗色下只认非中性色
  // （彩色的强调色两种主题都读得出来），近黑/近白一律交给正文色。
  if (run.color && isNeutral(run.color) && isDarkSurface()) delete style.color;

  const className = [
    run.bold ? "font-semibold" : "",
    run.italic ? "italic" : "",
    run.underline ? "underline underline-offset-2" : "",
    run.strikeThrough ? "line-through" : "",
  ]
    .filter(Boolean)
    .join(" ");

  if (Object.keys(style).length === 0 && !className) return <>{run.text}</>;
  return (
    <span className={className || undefined} style={Object.keys(style).length > 0 ? style : undefined}>
      {run.text}
    </span>
  );
}

/**
 * 行内图片（网页版旧格式里的 `type: "image"`）。
 *
 * 与正文**块**图片不同：行内图片夹在文字中间，尺寸按原图等比缩到行高附近，
 * 不占独立一行。
 */
function InlineImage({ run }: { run: FeedInlineRun }) {
  const { t } = useTranslation();
  const image = run.image;
  /*
   * ⚠️ 必须走 `useCachedImage`（后端 `download_image`）：森空岛的 CDN **要
   * Referer 才放行**，裸 `<img src="https://…">` 在 WebView 里会裂图 ——
   * 表情/贴纸/正文插图都因此才走缓存（见 `useCachedImage` 的注释）。
   */
  const { resolved, failed } = useCachedImage(image?.url);
  if (!image || !resolved || failed) {
    return (
      <span className={ASSET_CLASS}>
        {image?.description || run.text || t("media_feed_page.image_failed")}
      </span>
    );
  }
  return (
    <img
      src={resolved}
      alt={image.description || run.text}
      title={image.description || run.text}
      draggable={false}
      decoding="async"
      className="my-0.5 inline-block max-h-[1.5em] w-auto max-w-full rounded align-[-0.2em]"
    />
  );
}

/** `#rrggbb` / `#rgb` 是否接近黑或白（低饱和 + 极亮/极暗）。 */
function isNeutral(color: string): boolean {
  const hex = color.trim().replace(/^#/, "");
  const full =
    hex.length === 3
      ? hex
          .split("")
          .map((c) => c + c)
          .join("")
      : hex;
  if (full.length !== 6) return false;
  const r = Number.parseInt(full.slice(0, 2), 16);
  const g = Number.parseInt(full.slice(2, 4), 16);
  const b = Number.parseInt(full.slice(4, 6), 16);
  if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) return false;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const saturation = max - min;
  return saturation < 24 && (max < 96 || min > 176);
}

/** 当前是否暗色主题（与 `utils/theme.ts` 同一判据：`<html class="dark">`）。 */
function isDarkSurface(): boolean {
  if (typeof document === "undefined") return false;
  return document.documentElement.classList.contains("dark");
}

/** 一个段落：把片段串起来。 */
export function FeedInlineRuns({
  runs,
  onOpenLink,
}: {
  runs: FeedInlineRun[];
  /** 行内链接的落点（不传 = 内置浏览器），见文件头 §链接 */
  onOpenLink?: (href: string) => void;
}) {
  return (
    <>
      {runs.map((run, index) => (
        <Run key={index} run={run} onOpenLink={onOpenLink} />
      ))}
    </>
  );
}

/**
 * 帖子正文默认折叠高度（px）。
 *
 * 详情正文是 `text-sm`（14px）+ `leading-relaxed`（1.625），每行约 22.75px；
 * 182px 即「最多露出约 8 行」。段落间的 6px gap 与分隔线也算在高度里，
 * 所以是连续的高度上限，而不是「只显示前 N 个段落」。
 */
const DEFAULT_COLLAPSED_HEIGHT = 182;

/**
 * 折叠态底部渐隐。
 *
 * mask 只挂在正文视口上，**不能挂到 `.lg-material` 宿主**：Android WebView
 * 上同一元素同时有 `mask-image` 与 `backdrop-filter` 时前者会静默失效
 * （见 globals.css 的 `.frost-drawer`）。视口本身没有背景，只负责裁切。
 */
const COLLAPSED_FADE_MASK =
  "linear-gradient(to bottom, #000 calc(100% - 2.75rem), transparent)";

/** 「展开全文 / 收起」：低视觉重心的主色小字，整行可点，触屏上也有足够的命中面积。 */
const BODY_TOGGLE_CLASS =
  "mt-1.5 inline-flex w-full cursor-pointer items-center justify-center gap-1 rounded-lg py-1.5 text-xs font-medium text-primary-text transition-colors lg-hoverable hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40";

interface FeedRichParagraphsProps {
  /** 段落数组（`documentRuns` / `commentBodyRuns` 的输出） */
  paragraphs: FeedInlineRun[][];
  /**
   * 行内链接的落点。
   *
   * 不传 = 走内置浏览器。传了则由外层决定 —— 正文里的
   * `https://www.skland.com/article?id=<itemId>` 要换成**应用内帖子详情**，
   * 而只有页面层知道怎么把 id 换成详情视图（见 `pages/media-feed.tsx` 的
   * `openNotificationLink`）。本组件只渲染，不认识帖子 id。
   */
  onOpenLink?: (href: string) => void;
  /** 段落容器（外层 `div`）的样式 */
  className?: string;
  /** 单个段落（`p`）的样式 */
  paragraphClassName?: string;
  /**
   * 超长时折叠正文（默认 `false`）。
   *
   * 只给帖子详情页的**正文**开启；热评、评论列表仍是全文显示。折叠按实际
   * 渲染高度判断，所以富文本里的换行、表情、分隔线都会被完整计入。
   */
  collapsible?: boolean;
  /** 折叠时保留的高度（px），默认 182（约 8 行详情正文）；仅 `collapsible` 时生效。 */
  collapsedHeight?: number;
  onOpenImage?: (image: FeedImage, origin?: DOMRect) => void;
}

/**
 * 多段富文本：一段一个 `<p>`，段内是行内片段。
 *
 * `whitespace-pre-wrap` 必须保留 —— 服务端的块内 `\n` 是真换行（评论里的多行
 * 排版全靠它）。`break-words` 是因为评论里常出现长活动链接，不打断会把整块
 * 内容撑出面板。
 *
 * ⚠️ **分隔线段不套 `<p>`**：`<hr>` 不是 `<p>` 的合法子元素，浏览器解析
 * `<p><hr></p>` 时会提前闭合 `<p>`，React 侧能建出来、但 HTML 语义是坏的
 * （读屏器与「复制正文」都会错乱）。分隔线本身就是块级元素，直接平铺即可。
 */
export function FeedRichParagraphs({
  paragraphs,
  className,
  paragraphClassName,
  onOpenLink,
  collapsible = false,
  collapsedHeight = DEFAULT_COLLAPSED_HEIGHT,
  onOpenImage,
}: FeedRichParagraphsProps) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const [overflowing, setOverflowing] = useState(false);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const toggleRef = useRef<HTMLButtonElement | null>(null);
  /** 仅当用户点了「收起全文」时为真：收起后把按钮带回视口。正文被替换而自动复位时不滚动。 */
  const keepToggleInViewRef = useRef(false);
  const bodyId = useId();

  // 量全文的自然高度：折叠只给外层封顶，内层仍是完整排版、高度不缩，
  // 所以不能拿外层 `clientHeight` 判断是否溢出（它只有封顶后的高度）。
  // 用 ResizeObserver 跟住窗口折行、字体/贴纸图片加载后的高度变化。
  useLayoutEffect(() => {
    if (!collapsible) return;
    const content = contentRef.current;
    if (!content) return;

    const measure = () => {
      const fullHeight = content.getBoundingClientRect().height;
      setOverflowing(fullHeight > collapsedHeight + 1);
    };

    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(content);
    return () => observer.disconnect();
  }, [collapsible, collapsedHeight, paragraphs]);

  // 正文换了（刷新详情 / 换了另一条内容）就回到默认的折叠态。
  // 用 layout effect 是为了在绘制前收起，不把上一份正文的展开态闪到新正文上。
  useLayoutEffect(() => {
    if (collapsible) setExpanded(false);
  }, [collapsible, paragraphs]);

  // 用户点「收起全文」后按钮随正文缩回上方，把它带回视口，否则用户会停在
  // 下方评论区，像是正文凭空消失。`nearest` 只在按钮已经看不见时滚动；在绘制前完成。
  useLayoutEffect(() => {
    if (collapsible && !expanded && keepToggleInViewRef.current) {
      keepToggleInViewRef.current = false;
      toggleRef.current?.scrollIntoView({ block: "nearest" });
    }
  }, [collapsible, expanded]);

  if (paragraphs.length === 0) return null;

  const collapsed = collapsible && !expanded;
  const body = (
    <div ref={collapsible ? contentRef : undefined} className={className}>
      {paragraphs.map((runs, index) => {
        if (runs.length >= 1 && runs[0].kind === "image" && runs[0].image) {
          const image = runs[0].image;
          return (
            <div
              key={image.id || index}
              className="relative w-fit max-w-full self-start"
            >
              <button
                type="button"
                aria-label={image.description || "image"}
                aria-haspopup="dialog"
                disabled={!onOpenImage}
                onClick={(event) => onOpenImage?.(image, event.currentTarget.getBoundingClientRect())}
                className="block w-fit max-w-full cursor-pointer rounded-lg bg-transparent p-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
              >
                <FeedDocumentImage image={image} />
              </button>
              {/* 正文插图的快速下载：透明底纯图标，压在图片右上角，不占用正文版式。 */}
              <ImageDownloadButton
                url={image.url}
                size={15}
                className="absolute right-1 top-1 z-[1] h-7 w-7"
              />
            </div>
          );
        }
        if (runs[0].kind === "rule") return <RuleRun key={index} />;
        const heading = runs[0].textKind;
        return (
          <p
            key={index}
            className={["whitespace-pre-wrap break-words", paragraphClassName ?? "", heading === "heading1" ? "mt-1 text-base font-bold" : heading === "heading2" ? "mt-1 text-[15px] font-bold" : ""]
              .filter(Boolean)
              .join(" ")}
          >
            <FeedInlineRuns runs={runs} onOpenLink={onOpenLink} />
          </p>
        );
      })}
    </div>
  );

  if (!collapsible) return body;

  const clampStyle: CSSProperties | undefined = collapsed
    ? {
        maxHeight: collapsedHeight,
        ...(overflowing
          ? {
              maskImage: COLLAPSED_FADE_MASK,
              WebkitMaskImage: COLLAPSED_FADE_MASK,
            }
          : {}),
      }
    : undefined;

  return (
    <div className="min-w-0">
      <div
        id={bodyId}
        style={clampStyle}
        className={cn(collapsed && "overflow-hidden")}
        onFocusCapture={(event) => {
          // 被 `overflow-hidden` 裁掉的链接仍在 Tab 序列里。键盘（Tab）进到折叠
          // 正文里的链接时直接展开正文，不让焦点停在一枚看不见的链接上。
          // 鼠标点折叠态里**看得见**的链接不会滚这个容器（实测 scrollTop 仍为 0），
          // 所以不会因为点了个链接就整篇撑开。
          if (!collapsed || !overflowing) return;
          const viewport = event.currentTarget;
          const focused = event.target as HTMLElement | null;
          if (!focused || focused === viewport) return;
          // Chromium 聚焦被裁掉的链接时会**先把 `overflow: hidden` 容器滚下来**，
          // 让那一枚露出来（顶部正文反而被滚走）。所以不能只看相对当前视口的位置：
          // 加上 `scrollTop` 才是这枚链接在完整正文里的真实底边。展开前先把滚动
          // 位置归零，否则展开后正文会停在半截、看不到开头。
          const hiddenBelow =
            focused.getBoundingClientRect().bottom + viewport.scrollTop >
            viewport.getBoundingClientRect().bottom + 0.5;
          if (hiddenBelow) {
            viewport.scrollTop = 0;
            setExpanded(true);
          }
        }}
      >
        {body}
      </div>
      {overflowing ? (
        <button
          ref={toggleRef}
          type="button"
          aria-expanded={expanded}
          aria-controls={bodyId}
          onClick={() => {
            if (expanded) keepToggleInViewRef.current = true;
            setExpanded((value) => !value);
          }}
          className={BODY_TOGGLE_CLASS}
        >
          {expanded
            ? t("media_feed_page.collapse_body")
            : t("media_feed_page.expand_body")}
          <ChevronDownIcon
            size={14}
            className={cn(
              "[transition:transform_var(--lg-dur-fast)_var(--lg-ease-standard)]",
              expanded && "rotate-180",
            )}
          />
        </button>
      ) : null}
    </div>
  );
}
