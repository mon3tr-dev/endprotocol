import { useEffect, useState } from "react";

import { useCachedImage } from "@/hooks/useCachedImage";
import { logDebug, logError } from "@/utils/logger";

/**
 * 表情 / 贴纸的**真实图片**地址解析。
 *
 * # 为什么要多拉一份清单
 *
 * 富文本里的 `emoji` / `sticker` 行内元素只带 `id` + `text`（「加油」「干杯」），
 * 图片地址需要两段拼出来：`GET /api/v1/sticker-category/list` 给出每个分类的
 * `cdn` 与每张图的 `path`，成品地址是 `cdn + "/" + path`。
 *
 * 早期渲染层为了省掉这份清单，直接把 `text` 当文案画成胶囊。但那不是网页版
 * 的样子：森空岛的表情包是成套的美术资源，正文里一整个表情段落显示成
 * 「干杯干杯干杯」既占宽又难看。
 *
 * # 接口本身不需要登录
 *
 * 实测（裸 `curl`，不带任何请求头）：
 * - 状态 200，约 86KB，33 个分类 + 独立的 `emoji` 分类，共 **557 张图**；
 * - 响应带 `access-control-allow-origin: *`，`tauri.conf.json` 的
 *   `app.security.csp = null`，所以 WebView 里可以直接 `fetch`，**不需要**
 *   走 Rust 侧的 `fetch_url` 转发。
 *
 * 抓包里出现过的 37 个 id（`skland_emoji__*`、`cls&skd-1__*`、`ak_doctor__*`、
 * `endfield_*`、`paopaotuantuan-*` …）全部命中，没有发现需要兜底的路径。
 *
 * # 图片仍然必须走本地缓存
 *
 * `bbs.hycdn.cn` 要 `Referer` 才放行，裸 `<img src="https://…">` 在 WebView
 * 里会裂图（见 `hooks/useCachedImage`）。所以这里只负责把 `id` 解析成 **CDN
 * 地址**，真正取图交给 `useCachedImage` → `cacheManager` → 后端
 * `download_image`。
 */

/** 表情包清单接口（无参、无鉴权）。 */
const STICKER_CATALOG_URL = "https://zonai.skland.com/api/v1/sticker-category/list";

/**
 * 拉取失败后的冷却时间。
 *
 * 清单在正文/评论里被**每一段**消费，一次断网就会导致几十个组件同时重试；
 * 冷却期内直接返回已拒绝的 promise，让渲染层安静地退回文字胶囊，不刷接口
 * 也不刷日志。
 */
const FAILURE_COOLDOWN_MS = 60_000;

/** 清单里的一张图：`path` 是 CDN 上的相对路径（哈希文件名）。 */
interface StickerCategoryImage {
  id?: string;
  path?: string;
}

/** 清单里的一个分类；`emoji` 那一项与 `list` 的元素形状完全一致。 */
interface StickerCategory {
  cdn?: string;
  images?: StickerCategoryImage[];
}

interface StickerCatalogPayload {
  code?: number;
  data?: {
    list?: StickerCategory[];
    emoji?: StickerCategory;
  };
}

/** 已解析的清单：`id` → CDN 绝对地址。 */
let catalog: Map<string, string> | null = null;
/** 正在进行的请求：并发消费方合流到同一个 promise，只打一次接口。 */
let inflight: Promise<Map<string, string>> | null = null;
/** 上次失败的时间戳（0 表示没失败过）。 */
let failedAt = 0;

/**
 * 把接口返回的 JSON 摊平成 `id → url`。
 *
 * `data.list`（33 个贴纸分类）与独立的 `data.emoji`（35 个表情）是**并列**
 * 的两块，缺任何一块都会让一类表情显示不出来；两边的 `cdn` 实测相同
 * （`https://bbs.hycdn.cn/asset/sticker`），但按分类各取各的，不假设一致。
 *
 * 用 `path` 而不是 `id` / `name` 拼地址：`path` 是内容哈希（`e9bd…webp`），
 * `id` 是业务标识（`endfield_collab_4__endfield_collab_4_01`），只有前者在
 * CDN 上存在。
 */
function buildCatalog(payload: StickerCatalogPayload): Map<string, string> {
  const map = new Map<string, string>();
  const categories: StickerCategory[] = [];
  if (payload.data?.list) categories.push(...payload.data.list);
  if (payload.data?.emoji) categories.push(payload.data.emoji);

  for (const category of categories) {
    const cdn = (category.cdn ?? "").replace(/\/+$/, "");
    if (!cdn) continue;
    for (const image of category.images ?? []) {
      const id = image.id ?? "";
      const path = image.path ?? "";
      if (!id || !path) continue;
      map.set(id, `${cdn}/${path.replace(/^\/+/, "")}`);
    }
  }
  return map;
}

/**
 * 取整份清单（首次调用发请求，之后走内存缓存）。
 *
 * 返回值一定是可以直接给 `useCachedImage` 的 CDN 地址；调用方拿不到 id 时
 * 自行退化成文字，不需要区分「清单没拉到」和「清单里没有这个 id」。
 */
export function loadStickerCatalog(): Promise<Map<string, string>> {
  if (catalog) return Promise.resolve(catalog);
  if (inflight) return inflight;

  const sinceFailure = Date.now() - failedAt;
  if (failedAt > 0 && sinceFailure < FAILURE_COOLDOWN_MS) {
    return Promise.reject(new Error("sticker catalog failed recently"));
  }

  inflight = fetch(STICKER_CATALOG_URL)
    .then((response) => {
      if (!response.ok) throw new Error(`sticker catalog HTTP ${response.status}`);
      return response.json() as Promise<StickerCatalogPayload>;
    })
    .then((payload) => {
      const next = buildCatalog(payload);
      if (next.size === 0) throw new Error("sticker catalog is empty");
      catalog = next;
      failedAt = 0;
      logDebug("Sticker catalog loaded", next.size, "FeedSticker");
      return next;
    })
    .catch((error: unknown) => {
      failedAt = Date.now();
      logError("Failed to load sticker catalog", error, "FeedSticker");
      throw error;
    })
    .finally(() => {
      // 成功时 `catalog` 已经就位，失败时交给冷却期，两种情况都要放开合流位
      inflight = null;
    });

  return inflight;
}

/** 同步取已加载清单里的地址；清单还没到（或没有这个 id）时返回 `undefined`。 */
export function cachedStickerUrl(id?: string): string | undefined {
  if (!id || !catalog) return undefined;
  return catalog.get(id);
}

/** 清空清单缓存（调试 / 切换网络后手动重试）。 */
export function clearStickerCatalog() {
  catalog = null;
  inflight = null;
  failedAt = 0;
}

/**
 * `emoji` / `sticker` 的 id → 可直接渲染的 `blob:` URL；拿不到时返回空串。
 *
 * 空串的语义是「**显示文字**」：清单还没拉到、清单里没有这个 id、图片下载
 * 失败，三种情况对渲染层来说是同一件事 —— 退回服务端给的 `text` 胶囊。
 * 这里刻意不区分「加载中」和「失败」，否则每个表情都要先占一个空位，
 * 网速慢的时候正文里会先出现一排空洞。
 */
export function useStickerImage(id?: string): string {
  const [remote, setRemote] = useState(() => cachedStickerUrl(id) ?? "");

  useEffect(() => {
    if (!id) {
      setRemote("");
      return;
    }

    const known = cachedStickerUrl(id);
    if (known) {
      setRemote(known);
      return;
    }

    setRemote("");
    let cancelled = false;
    loadStickerCatalog()
      .then((map) => {
        if (!cancelled) setRemote(map.get(id) ?? "");
      })
      .catch(() => {
        if (!cancelled) setRemote("");
      });

    return () => {
      cancelled = true;
    };
  }, [id]);

  const { resolved } = useCachedImage(remote || undefined);
  return resolved;
}
