import { useMemo, type MouseEvent } from "react";

import { openInAppBrowser } from "@/stores/inAppBrowser";

/**
 * 轻量、安全的插件 README Markdown 渲染器。
 *
 * 支持：标题、段落、粗体 / 斜体 / 删除线、行内代码、代码块、有序 / 无序列表、
 * 引用、分割线、链接与图片。所有原始 HTML 都会被转义，链接点击走应用内浏览器。
 */

function escapeHtml(input: string): string {
  return input
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * 还原被 `escapeHtml` 多转义一层字符引用。
 *
 * Markdown 源文本里的字符引用（如 `&#8203;`、`&lt;`、`&amp;`）按 CommonMark
 * 语义应解码为对应字符，但 `escapeHtml` 会把它们中的 `&` 也转义
 * （`&#8203;` → `&amp;#8203;`），之后浏览器就原样显示了。
 *
 * 这里只做**单层**还原：仅当 `&amp;` 后面跟着实体形态（`#…;` 或字母序列 `…;`）
 * 才换回 `&`，输出仍是实体形态（`&#8203;`、`&lt;`），最终由 HTML 解析器渲染成
 * 对应字符 —— 原始标签永远不会被重新引入，转义安全性不变。
 */
function decodeCharRefs(html: string): string {
  return html.replace(/&amp;(?=#|[a-zA-Z])/g, "&");
}

function isSafeUrl(url: string): boolean {
  const trimmed = url.trim();
  return /^(https?:\/\/|mailto:|data:image\/)/i.test(trimmed);
}

function renderInline(raw: string): string {
  // 先提取行内代码，避免其中的 * _ [ ] 被当成语法解析
  const codeSpans: string[] = [];
  let text = raw.replace(/`([^`]+)`/g, (_match, code: string) => {
    const token = `\u0000CODE${codeSpans.length}\u0000`;
    codeSpans.push(`<code>${decodeCharRefs(escapeHtml(code))}</code>`);
    return token;
  });

  text = decodeCharRefs(escapeHtml(text));

  // 图片 ![alt](url)
  text = text.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (match, alt: string, url: string) => {
    const decoded = url.replace(/&amp;/g, "&");
    if (!isSafeUrl(decoded)) return match;
    return `<img src="${url}" alt="${alt}" />`;
  });

  // 链接 [text](url)
  text = text.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_match, label: string, url: string) => {
    const decoded = url.replace(/&amp;/g, "&");
    if (!isSafeUrl(decoded)) return label;
    return `<a href="${url}" data-external="true">${label}</a>`;
  });

  text = text
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/__([^_]+)__/g, "<strong>$1</strong>")
    .replace(/~~([^~]+)~~/g, "<del>$1</del>")
    .replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>")
    .replace(/(^|[^\w])_([^_\n]+)_/g, "$1<em>$2</em>");

  return text.replace(/\u0000CODE(\d+)\u0000/g, (_match, index: string) => {
    return codeSpans[Number(index)] ?? "";
  });
}

export function renderPluginMarkdown(markdown: string): string {
  const lines = String(markdown ?? "")
    .replace(/\r\n?/g, "\n")
    .split("\n");
  const out: string[] = [];
  let i = 0;

  const isBlockStart = (line: string) =>
    /^(#{1,6})\s+/.test(line) ||
    /^```/.test(line) ||
    /^\s*>\s?/.test(line) ||
    /^\s*([-*+])\s+/.test(line) ||
    /^\s*\d+[.)]\s+/.test(line) ||
    /^\s*([-*_])(\s*\1){2,}\s*$/.test(line);

  while (i < lines.length) {
    const line = lines[i];

    if (/^\s*$/.test(line)) {
      i += 1;
      continue;
    }

    // 代码块
    const fence = /^```(.*)$/.exec(line);
    if (fence) {
      const lang = fence[1].trim();
      const code: string[] = [];
      i += 1;
      while (i < lines.length && !/^```/.test(lines[i])) {
        code.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      out.push(
        `<pre><code${lang ? ` data-lang="${escapeHtml(lang)}"` : ""}>${escapeHtml(
          code.join("\n"),
        )}</code></pre>`,
      );
      continue;
    }

    // 标题
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      const level = heading[1].length;
      out.push(`<h${level}>${renderInline(heading[2].trim())}</h${level}>`);
      i += 1;
      continue;
    }

    // 分割线
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      out.push("<hr />");
      i += 1;
      continue;
    }

    // 引用
    if (/^\s*>\s?/.test(line)) {
      const quote: string[] = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        quote.push(lines[i].replace(/^\s*>\s?/, ""));
        i += 1;
      }
      out.push(`<blockquote>${renderPluginMarkdown(quote.join("\n"))}</blockquote>`);
      continue;
    }

    // 无序列表
    if (/^\s*([-*+])\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*([-*+])\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*([-*+])\s+/, ""));
        i += 1;
      }
      out.push(
        `<ul>${items.map((item) => `<li>${renderInline(item)}</li>`).join("")}</ul>`,
      );
      continue;
    }

    // 有序列表
    if (/^\s*\d+[.)]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*\d+[.)]\s+/, ""));
        i += 1;
      }
      out.push(
        `<ol>${items.map((item) => `<li>${renderInline(item)}</li>`).join("")}</ol>`,
      );
      continue;
    }

    // 段落
    const paragraph: string[] = [line];
    i += 1;
    while (i < lines.length && !/^\s*$/.test(lines[i]) && !isBlockStart(lines[i])) {
      paragraph.push(lines[i]);
      i += 1;
    }
    out.push(`<p>${paragraph.map((part) => renderInline(part)).join("<br />")}</p>`);
  }

  return out.join("\n");
}

const README_CLASS = [
  "text-xs leading-relaxed text-muted break-words",
  "[&_h1]:text-base [&_h1]:font-semibold [&_h1]:text-foreground [&_h1]:mt-3 [&_h1]:mb-2",
  "[&_h2]:text-sm [&_h2]:font-semibold [&_h2]:text-foreground [&_h2]:mt-3 [&_h2]:mb-1.5",
  "[&_h3]:text-xs [&_h3]:font-semibold [&_h3]:text-foreground [&_h3]:mt-2 [&_h3]:mb-1",
  "[&_p]:my-1.5 [&_ul]:list-disc [&_ul]:pl-5 [&_ul]:my-1.5 [&_ol]:list-decimal [&_ol]:pl-5 [&_ol]:my-1.5 [&_li]:my-0.5",
  "[&_code]:rounded [&_code]:bg-foreground/10 [&_code]:px-1 [&_code]:py-0.5 [&_code]:text-[11px]",
  "[&_pre]:overflow-x-auto [&_pre]:rounded-lg [&_pre]:bg-foreground/10 [&_pre]:p-3 [&_pre]:my-2 [&_pre_code]:bg-transparent [&_pre_code]:p-0",
  "[&_a]:text-primary-text [&_a]:underline [&_blockquote]:border-l-2 [&_blockquote]:border-separator [&_blockquote]:pl-3 [&_blockquote]:my-2 [&_blockquote]:opacity-80",
  "[&_hr]:border-separator [&_hr]:my-3 [&_strong]:text-foreground [&_del]:line-through [&_img]:my-2 [&_img]:max-w-full [&_img]:rounded-lg",
].join(" ");

export function PluginReadme({ markdown }: { markdown: string }) {
  const html = useMemo(() => renderPluginMarkdown(markdown), [markdown]);

  const handleClick = (event: MouseEvent<HTMLDivElement>) => {
    const target = (event.target as HTMLElement | null)?.closest?.(
      "a[data-external]",
    ) as HTMLAnchorElement | null;
    if (!target) return;
    event.preventDefault();
    const href = target.getAttribute("href");
    if (href && isSafeUrl(href)) openInAppBrowser(href);
  };

  return (
    <div
      className={README_CLASS}
      onClick={handleClick}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}
