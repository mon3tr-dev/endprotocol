import type { FeedEntry } from "@/types/feed";

/**
 * Feed 瀑布流视图快照缓存。
 *
 * 内容视图是**整窗页面**（见 `pages/media-feed.tsx` 文件头）：进入帖子详情后，
 * 底下的瀑布流会整块卸载。返回时组件重新挂载，如果只依赖组件内 state，
 * 首屏、已翻的页、滚动位置全部丢失，只能重新请求再一批批补图。
 *
 * 这里在模块级保存「离开前最后一份可见数据」，返回时同步恢复，做到首帧即有内容。
 *
 * # 内存上限
 *
 * 只做有界缓存，不做持久化：
 * - 单个视图最多缓存 `MAX_ENTRIES_PER_SNAPSHOT` 条内容（超出直接放弃缓存，
 *   避免把「已加载十几页」的整份列表留在内存里；也避免截断后游标对不上）；
 * - 所有视图合计最多 `MAX_SNAPSHOTS` 份、`MAX_TOTAL_ENTRIES` 条，按最近使用淘汰；
 * - 超过 `TTL_MS` 自动失效，保证回来看到的不是很久以前的数据。
 *
 * 内容条目被详情里的点赞/收藏/删除改动时，由
 * [`mutateCachedFeedEntries`] / [`removeCachedFeedEntry`] 同步回写，避免返回后
 * 显示旧状态。
 */

const MAX_SNAPSHOTS = 6;
const MAX_TOTAL_ENTRIES = 260;
const MAX_ENTRIES_PER_SNAPSHOT = 120;
const TTL_MS = 10 * 60 * 1000;

interface StoredSnapshot {
  value: unknown;
  weight: number;
  savedAt: number;
}

const snapshots = new Map<string, StoredSnapshot>();
let totalWeight = 0;

function deleteEntry(key: string): void {
  const existing = snapshots.get(key);
  if (!existing) return;
  snapshots.delete(key);
  totalWeight -= existing.weight;
}

function prune(): void {
  while (snapshots.size > MAX_SNAPSHOTS || totalWeight > MAX_TOTAL_ENTRIES) {
    const oldestKey = snapshots.keys().next().value as string | undefined;
    if (oldestKey === undefined) break;
    deleteEntry(oldestKey);
  }
}

/** 读取并刷新 LRU 顺序；过期则丢弃。 */
export function readFeedViewCache<T>(key: string): T | undefined {
  const existing = snapshots.get(key);
  if (!existing) return undefined;
  if (Date.now() - existing.savedAt > TTL_MS) {
    deleteEntry(key);
    return undefined;
  }
  snapshots.delete(key);
  snapshots.set(key, existing);
  return existing.value as T;
}

/**
 * 写入快照。`weight` 通常是该快照持有的帖子条数（可附带其它列表条数）。
 *
 * 单份快照超过单视图上限时直接删除该 key —— 与其截断后留下不一致的分页游标，
 * 不如让返回时走一次正常加载。
 */
export function writeFeedViewCache<T>(
  key: string,
  value: T,
  weight: number,
): void {
  if (weight > MAX_ENTRIES_PER_SNAPSHOT) {
    deleteEntry(key);
    return;
  }
  deleteEntry(key);
  const normalized = Math.max(0, weight) + 1;
  snapshots.set(key, { value, weight: normalized, savedAt: Date.now() });
  totalWeight += normalized;
  prune();
}

export function deleteFeedViewCache(key: string): void {
  deleteEntry(key);
}

interface SnapshotWithEntries {
  entries?: FeedEntry[];
}

/**
 * 恢复视图时把滚动位置写回容器；高度尚未结算完时补两帧重试。
 *
 * 与首页帖子流相同的做法：写回发生在挂载后的第一帧，字体/卡片测量可能晚一帧，
 * 只在还没到位时补，避免把用户随手滚动拽回去。
 */
export function restoreFeedScrollTop(
  scroller: HTMLElement | null,
  target: number,
): void {
  if (!scroller || target <= 0) return;
  scroller.scrollTop = target;
  let frames = 0;
  const step = () => {
    frames += 1;
    if (frames > 2 || Math.abs(scroller.scrollTop - target) < 1) return;
    scroller.scrollTop = target;
    window.requestAnimationFrame(step);
  };
  window.requestAnimationFrame(step);
}

/**
 * 把详情里发生的互动改动同步进所有含 `entries` 的快照。
 *
 * 只有 `itemId` 命中的快照会被替换成新对象；命中不到时什么也不做。
 */
export function mutateCachedFeedEntries(
  itemId: string,
  mutate: (entry: FeedEntry) => FeedEntry,
): void {
  for (const record of snapshots.values()) {
    const value = record.value as SnapshotWithEntries | null;
    if (!value || !Array.isArray(value.entries)) continue;
    let changed = false;
    const next = value.entries.map((entry) => {
      if (entry.item.id !== itemId) return entry;
      changed = true;
      return mutate(entry);
    });
    if (changed) {
      record.value = { ...value, entries: next };
    }
  }
}

/** 把已被删除的帖子从所有含 `entries` 的快照中移除。 */
export function removeCachedFeedEntry(itemId: string): void {
  for (const record of snapshots.values()) {
    const value = record.value as SnapshotWithEntries | null;
    if (!value || !Array.isArray(value.entries)) continue;
    const next = value.entries.filter((entry) => entry.item.id !== itemId);
    if (next.length === value.entries.length) continue;
    totalWeight -= value.entries.length - next.length;
    record.weight -= value.entries.length - next.length;
    record.value = { ...value, entries: next };
  }
}
