import { invoke } from "@tauri-apps/api/core";
import logger from "@/utils/logger";
import { getConfig, setConfig } from "@/utils/configService";
import {
  addMessage,
  getMessages,
  subscribeMessages,
} from "@/utils/messageStore";

/**
 * 运营公告：由 endprotocol-manage 控制台发布，存于其 Worker KV，
 * 客户端匿名拉取 `GET /api/announcements`。正文为 Markdown，
 * 统一用 `PluginReadme` 安全渲染（链接走应用内浏览器）。
 *
 * 两档语义：
 * - `urgent`：加载完成后由 `AnnouncementHost` 直接弹 GlassModal，确认后才计为已读；
 * - `info`：投递进消息中心（`messageStore`），在消息里点击查看；
 *   消息被标记已读或被移除时同步持久化已读状态。
 *
 * 已读 id 存 ConfigService（跨重启），消息中心本身只有会话级持久化。
 */

const ANNOUNCEMENTS_URL = "https://admin.msk-network.cn/api/announcements";
const READ_IDS_KEY = "announcement_read_ids";
const MAX_READ_IDS = 200;
const TAG_PREFIX = "announcement-";

export interface Announcement {
  id: string;
  level: "urgent" | "info";
  title: string;
  /** Markdown 正文。 */
  body: string;
  createdAt: string;
  updatedAt: string;
}

let checked = false;
let readIds: Set<string> | null = null;

// ---------------------------------------------------------------------------
// urgent 队列（AnnouncementHost 通过 useSyncExternalStore 消费）
// ---------------------------------------------------------------------------

let urgentQueue: Announcement[] = [];
const urgentListeners = new Set<() => void>();

function notifyUrgent() {
  urgentListeners.forEach((fn) => fn());
}

export function getPendingUrgent(): Announcement[] {
  return urgentQueue;
}

export function subscribeUrgent(fn: () => void): () => void {
  urgentListeners.add(fn);
  return () => {
    urgentListeners.delete(fn);
  };
}

/** 用户确认（或关闭）一条 urgent 公告：出队并持久化已读。 */
export async function acknowledgeUrgent(id: string): Promise<void> {
  urgentQueue = urgentQueue.filter((a) => a.id !== id);
  notifyUrgent();
  await markRead(id);
}

// ---------------------------------------------------------------------------
// 已读状态
// ---------------------------------------------------------------------------

async function loadReadIds(): Promise<Set<string>> {
  if (readIds) return readIds;
  try {
    const stored = await getConfig<string[]>(READ_IDS_KEY);
    readIds = new Set(Array.isArray(stored) ? stored.filter((x) => typeof x === "string") : []);
  } catch (error) {
    logger.warn("Failed to load announcement read ids: " + error, "Announcements");
    readIds = new Set();
  }
  return readIds;
}

async function markRead(id: string): Promise<void> {
  const ids = await loadReadIds();
  if (ids.has(id)) return;
  ids.add(id);
  // 集合过大时保留最近的 id（公告总量本来就被服务端截断，这里只是保险）。
  const trimmed = ids.size > MAX_READ_IDS ? new Set([...ids].slice(-MAX_READ_IDS)) : ids;
  readIds = trimmed;
  await setConfig(READ_IDS_KEY, [...trimmed]);
}

// ---------------------------------------------------------------------------
// info → 消息中心
// ---------------------------------------------------------------------------

/** 本次会话已投递、尚未确认已读的 info 公告 id。 */
const deliveredInfo = new Set<string>();
let infoWatcherAttached = false;

/**
 * 消息中心只在当前会话持久（sessionStorage），而已读状态要跨重启。
 * 这里监听消息变化：info 公告的消息一旦被标记已读（点击 / 打开抽屉自动全部已读）
 * 或被移除（关闭），就把对应公告 id 写入配置，下次启动不再重复投递。
 */
function attachInfoWatcher() {
  if (infoWatcherAttached) return;
  infoWatcherAttached = true;
  subscribeMessages(() => {
    if (deliveredInfo.size === 0) return;
    const messages = getMessages();
    for (const id of [...deliveredInfo]) {
      const msg = messages.find((m) => m.tag === `${TAG_PREFIX}${id}`);
      if (!msg || msg.read) {
        deliveredInfo.delete(id);
        void markRead(id);
      }
    }
  });
}

// ---------------------------------------------------------------------------
// 拉取与分发
// ---------------------------------------------------------------------------

function isAnnouncement(raw: unknown): raw is Announcement {
  if (!raw || typeof raw !== "object") return false;
  const a = raw as Record<string, unknown>;
  return (
    typeof a.id === "string" &&
    (a.level === "urgent" || a.level === "info") &&
    typeof a.title === "string" &&
    typeof a.body === "string"
  );
}

/** 拉取公告列表；任何失败（网络 / JSON / 非 Tauri 环境）都降级为空列表。 */
async function fetchAnnouncements(): Promise<Announcement[]> {
  try {
    const text = await invoke<string>("fetch_url", { url: ANNOUNCEMENTS_URL });
    const data = JSON.parse(text) as { announcements?: unknown };
    if (!Array.isArray(data.announcements)) return [];
    return data.announcements.filter(isAnnouncement);
  } catch (error) {
    logger.info("Announcements unavailable: " + error, "Announcements");
    return [];
  }
}

/**
 * 启动时检查公告（只执行一次）。
 * urgent 进入弹窗队列，info 投递消息中心；均已读的跳过。
 */
export async function checkAnnouncements(): Promise<void> {
  if (checked) return;
  checked = true;

  const list = await fetchAnnouncements();
  if (list.length === 0) return;

  const ids = await loadReadIds();
  const unread = list.filter((a) => !ids.has(a.id));
  if (unread.length === 0) return;

  const urgent = unread
    .filter((a) => a.level === "urgent")
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  if (urgent.length > 0) {
    urgentQueue = [...urgent, ...urgentQueue];
    notifyUrgent();
  }

  const info = unread
    .filter((a) => a.level === "info")
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  if (info.length > 0) {
    attachInfoWatcher();
    for (const a of info) {
      addMessage({
        type: "info",
        tag: `${TAG_PREFIX}${a.id}`,
        title: a.title,
        body: a.body,
        bodyMarkdown: true,
      });
      deliveredInfo.add(a.id);
    }
  }
}
