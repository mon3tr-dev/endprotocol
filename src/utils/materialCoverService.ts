import { findContentIds, extractCell } from "./wikiTableParser";
import { downloadImagesToCache } from "./imageCacheManager";
import { logDebug } from "./logger";

/**
 * 角色详情「升级材料」封面加载服务。
 *
 * 从 Wiki 文档中定位「升级材料」表格 → 提取物品 ID → 按 catalog 的 cover URL
 * 限流并发下载到本地缓存。原先内联在 `char-select-modal.tsx` 中，抽离后 UI
 * 组件只负责状态更新。
 */

/** 从 Wiki 文档的「升级材料」表格中提取物品 ID 集合。 */
export function extractMaterialItemIds(
  wikiDetail: any,
  selectedItemName: string,
): Set<string> {
  const itemIds = new Set<string>();
  const doc =
    wikiDetail?.document ||
    wikiDetail?.data?.item?.document ||
    wikiDetail?.item?.document;
  if (!doc?.widgetCommonMap || !doc?.documentMap) return itemIds;

  const { contentIds } = findContentIds(
    doc.widgetCommonMap,
    doc.documentMap,
    selectedItemName,
  );
  logDebug("[MaterialCover] Found contentIds", { contentIds }, "MaterialCover");

  for (const contentId of contentIds) {
    const contentDoc = doc.documentMap[contentId] as any;
    if (!contentDoc?.blockIds || !contentDoc?.blockMap) continue;
    let inMaterialSection = false;
    for (const blockId of contentDoc.blockIds) {
      const block = contentDoc.blockMap[blockId] as any;
      // 检查 "升级材料" 文本标记
      if (block?.kind === "text" || block?.kind === "heading3") {
        const segments = block?.text?.inlineElements || block?.children;
        if (segments) {
          const plainText = (Array.isArray(segments) ? segments : [])
            .map((s: any) => s?.text?.text || s?.text || "")
            .join("");
          if (plainText.includes("升级材料")) {
            inMaterialSection = true;
            continue;
          }
        }
        inMaterialSection = false;
      }
      if (block?.kind === "table" && inMaterialSection) {
        const table = block.table as any;
        if (
          !table?.rowIds?.length ||
          !table?.columnIds?.length ||
          !table?.cellMap
        )
          break;
        // 遍历所有行和列，提取 entries
        for (const rowId of table.rowIds) {
          for (const colId of table.columnIds) {
            const cellKey = `${rowId}_${colId}`;
            const cell = table.cellMap[cellKey];
            const extracted = extractCell(cell, contentDoc.blockMap);
            if (extracted?.entries) {
              for (const e of extracted.entries) {
                itemIds.add(e.itemId);
              }
            }
          }
        }
        break;
      }
    }
  }
  return itemIds;
}

export interface MaterialCoverRequestOptions {
  wikiDetail: any;
  selectedItemName: string;
  itemNameMap: Map<string, { name: string; cover: string }> | null;
  /** 已下载过的物品 ID（会被原地更新） */
  fetchedIds: Set<string>;
  /** 取消检查 */
  isCancelled?: () => boolean;
}

/**
 * 加载指定技能/天赋对应的升级材料封面，返回 `itemId → 本地路径`。
 * 单张失败自动跳过；已下载过的物品不会重复请求。
 */
export async function fetchMaterialCovers(
  options: MaterialCoverRequestOptions,
): Promise<Record<string, string>> {
  const { wikiDetail, selectedItemName, itemNameMap, fetchedIds } = options;
  const isCancelled = options.isCancelled ?? (() => false);

  if (!itemNameMap) {
    logDebug("[MaterialCover] itemNameMap is null, cannot proceed", undefined, "MaterialCover");
    return {};
  }

  const itemIds = extractMaterialItemIds(wikiDetail, selectedItemName);
  logDebug(
    "[MaterialCover] Extracted itemIds from wiki",
    { itemIds: [...itemIds] },
    "MaterialCover",
  );

  const needed = [...itemIds].filter((id) => !fetchedIds.has(id));
  if (needed.length === 0) return {};

  const requests = needed
    .map((itemId) => {
      const cover = itemNameMap.get(itemId)?.cover;
      return cover ? { id: itemId, url: cover } : null;
    })
    .filter((r): r is { id: string; url: string } => r !== null);
  if (requests.length === 0) return {};

  const newCovers = await downloadImagesToCache(requests, {
    subDir: "item_icons",
    concurrency: 6,
    isCancelled,
  });
  if (isCancelled()) return {};
  for (const id of Object.keys(newCovers)) {
    fetchedIds.add(id);
  }
  return newCovers;
}
