import logger from "@/utils/logger";

/** 插件市场在线平台（公开只读 API，无需鉴权）。 */
export const MARKETPLACE_ORIGIN = "https://marketplace.msk-network.cn";
const MARKETPLACE_API = `${MARKETPLACE_ORIGIN}/api`;

export interface LocalizedText {
  zh: string;
  en: string;
}

/** 市场插件版本条目（对应平台 `versions[]`）。 */
export interface MarketplaceVersion {
  version: string;
  size: number;
  sha256: string;
  changelog: string;
  downloads: number;
  publishedAt: string;
  /** 平台相对路径，使用前经 `absoluteMarketplaceUrl` 转成绝对 URL。 */
  downloadUrl: string;
}

/** 市场插件展示配图（封面之外，最多 6 张）。 */
export interface MarketplaceImage {
  id: string;
  /** 平台相对路径，使用前经 `absoluteMarketplaceUrl` 转成绝对 URL。 */
  url: string;
  createdAt: string;
}

/** `GET /api/packages` 返回的市场插件条目（列表与详情共用完整结构）。 */
export interface MarketplacePackage {
  id: string;
  name: LocalizedText;
  description: LocalizedText;
  iconUrl: string | null;
  /** 封面图（必填，平台相对路径；为 null 表示旧数据未设置封面）。 */
  coverUrl: string | null;
  images: MarketplaceImage[];
  homepage: string | null;
  category: string;
  status?: "published" | "unlisted" | "disabled";
  downloads: number;
  createdAt?: string;
  updatedAt?: string;
  owner: { username: string; displayName: string | null } | null;
  latest: {
    version: string;
    size: number;
    sha256: string;
    changelog: string;
    publishedAt: string;
    downloadUrl: string;
  } | null;
  versions?: MarketplaceVersion[];
  readme?: string;
}

/** 把平台返回的相对资源路径拼成绝对 HTTPS URL；已是绝对地址则原样返回。 */
export function absoluteMarketplaceUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  if (/^https?:\/\//i.test(url)) return url;
  return `${MARKETPLACE_ORIGIN}${url.startsWith("/") ? "" : "/"}${url}`;
}

export type MarketplaceListResult =
  | { ok: true; packages: MarketplacePackage[] }
  | { ok: false; error: string };

/**
 * 拉取公开插件列表（自动附带 `sort=updated`）。
 * 失败不抛异常：返回 `{ ok: false, error }`，由页面展示重试入口。
 */
export async function fetchMarketplacePackages(
  options: { query?: string; category?: string; sort?: "updated" | "downloads" } = {},
): Promise<MarketplaceListResult> {
  const params = new URLSearchParams();
  const query = options.query?.trim();
  if (query) params.set("q", query);
  if (options.category) params.set("category", options.category);
  params.set("sort", options.sort ?? "updated");
  try {
    const response = await fetch(`${MARKETPLACE_API}/packages?${params.toString()}`);
    if (!response.ok) {
      return { ok: false, error: `HTTP ${response.status}` };
    }
    const data = (await response.json()) as { packages?: MarketplacePackage[] };
    return { ok: true, packages: data.packages ?? [] };
  } catch (error) {
    logger.warn(`Marketplace fetch failed: ${String(error)}`, "marketplaceService");
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}
