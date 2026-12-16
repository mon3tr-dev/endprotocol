/**
 * 纯文本里的链接识别。
 *
 * # 为什么需要它
 *
 * 森空岛的「简介」（`FeedUser.profile` / `FeedAssistant.profile` /
 * `SklandUserInfo.profile` / 合集 `volume.content`）都是**纯字符串**，不是
 * 正文那种「块 + 行内元素」结构（见 `types/feed.ts` 的 `documentRuns`）。
 * 用户把活动地址、主页、群链接直接敲进简介时，服务端不会替我们标出哪一段
 * 是链接，界面里就只是一串不能点的字。
 *
 * 所以这里做两件事：
 * 1. [`splitTextLinks`] —— 把一段纯文本切成「文字 / 链接」交替的片段，供渲染
 *    层逐段决定要不要画成可点；
 * 2. [`sklandArticleId`] —— 认出**站内帖子链接**，让
 *    `https://www.skland.com/article?id=…` 走应用内的帖子详情，而不是把用户
 *    丢进内置浏览器再等网页版加载。
 */

/** 一段文字：`href` 缺省时是纯文本，存在时是可点的链接。 */
export interface TextLinkSegment {
  text: string;
  href?: string;
}

/**
 * 链接候选：从 `http(s)://` 起，一直吃到空白或显然不属于 URL 的定界符。
 *
 * **全角标点必须直接排除在外**：中文简介里「详见 https://example.com/a。谢谢」
 * 这种写法，URL 后面**不带空格**紧跟句子标点。靠 [`trimHrefTail`] 从尾部剥
 * 也没用 —— 尾巴已经是「谢谢」两个字了，`。` 夹在中间，剥不掉，整串都会变成
 * 一个点开报错的地址。所以 `\u3000-\u303f`（、。《》「」【】…）、
 * `\u2018-\u201f`（弯引号）、`\u2014`、`\u2026`、`\uff01-\uff65`（全角标点与
 * 半角片假名）一律当作 URL 的终点。真实地址里这些字符本来就该百分号编码。
 *
 * 半角部分则故意**宽松** —— `)` / `]` / `,` / `.` 都先算进 URL，再由
 * [`trimHrefTail`] 从尾部剥掉。反过来的「正则里直接排除」会把
 * `https://en.wikipedia.org/wiki/Foo_(bar)` 这种合法地址截断。
 */
function urlPattern(): RegExp {
  // 每次新建：带 `g` 的 RegExp 有 `lastIndex` 状态，模块级共享会互相污染
  return /https?:\/\/[^\s<>"'`\u2014\u2018-\u201f\u2026\u3000-\u303f\uff01-\uff65]+/gi;
}

/**
 * 允许从 URL 尾部剥掉的标点。
 *
 * 全角标点其实已经被 [`urlPattern`] 挡在门外，这里再列一遍是**兜底**：
 * 另外覆盖句末 `${url}.` / `${url},` 这类中英混排写法，以及 `>` 这种定界符。
 */
const TRAILING_PUNCTUATION = new Set([
  ".",
  ",",
  ";",
  ":",
  "!",
  "?",
  "'",
  '"',
  "”",
  "’",
  "，",
  "。",
  "；",
  "：",
  "！",
  "？",
  "、",
  "…",
  "》",
  "」",
  "』",
  "】",
  ")",
  "]",
  "}",
  ">",
]);

const OPENING: Record<string, string> = { ")": "(", "]": "[", "}": "{", ">": "<" };

function countOf(text: string, ch: string): number {
  let total = 0;
  for (const c of text) if (c === ch) total += 1;
  return total;
}

/**
 * 把 URL 尾部多吃的标点还回正文。
 *
 * 括号类要**配对判断**：`…/Foo_(bar)` 结尾的 `)` 是地址的一部分，只有比 `(`
 * 多出来的 `)` 才是句子标点。
 */
function trimHrefTail(candidate: string): string {
  let end = candidate.length;
  while (end > 0) {
    const ch = candidate[end - 1];
    if (!TRAILING_PUNCTUATION.has(ch)) break;
    const opening = OPENING[ch];
    if (opening) {
      const head = candidate.slice(0, end);
      if (countOf(head, ch) <= countOf(head, opening)) break;
    }
    end -= 1;
  }
  return candidate.slice(0, end);
}

/**
 * 把一段纯文本切成「文字 / 链接」交替的片段。
 *
 * 不产出空片段；整段没有链接时返回单个纯文本片段（渲染层可以据此跳过包装）。
 * 只有协议头、没有主机名的（`https://`）不算链接 —— 那多半是打字打到一半。
 */
export function splitTextLinks(text: string): TextLinkSegment[] {
  if (!text) return [];

  const segments: TextLinkSegment[] = [];
  let cursor = 0;

  for (const match of text.matchAll(urlPattern())) {
    const index = match.index ?? 0;
    const href = trimHrefTail(match[0]);
    // `https://` 本身 8 个字符，后面必须还有内容才算地址
    if (href.length <= (href.startsWith("https://") ? 8 : 7)) continue;

    if (index > cursor) segments.push({ text: text.slice(cursor, index) });
    segments.push({ text: href, href });
    cursor = index + href.length;
  }

  if (cursor < text.length) segments.push({ text: text.slice(cursor) });
  if (segments.length === 0) segments.push({ text });
  return segments;
}

/** 站内帖子链接的主机：`skland.com` 及其子域（`www.` / `game.` / 裸域）。 */
const SKLAND_HOST = /(^|\.)skland\.com$/i;

/**
 * 认出站内帖子链接并取出帖子 id，认不出返回 `null`。
 *
 * 形态固定是 `https://www.skland.com/article?id=6546879`（消息中心、分享面板
 * 里拿到的都是它）。查询串里可能还挂着 `utm_*` 之类的分享参数，所以只认
 * `id` 这一个键；路径必须是 `/article`（可带尾斜杠），`/tag`、`/toolbox`
 * 这些页面没有帖子详情可跳，仍然交给内置浏览器。
 *
 * `id` 要求是纯数字：抓包里全是数字，非数字的地址宁可走网页版，也不要在
 * 应用内弹一个取不到数据的空详情。
 */
export function sklandArticleId(raw: string): string | null {
  const text = raw.trim();
  if (!text) return null;

  let url: URL;
  try {
    url = new URL(text);
  } catch {
    // 相对地址 / 畸形字符串：不是站内链接
    return null;
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (!SKLAND_HOST.test(url.hostname)) return null;
  if (!/^\/article\/?$/i.test(url.pathname)) return null;

  const id = (url.searchParams.get("id") ?? "").trim();
  if (!/^\d+$/.test(id)) return null;
  return id;
}
