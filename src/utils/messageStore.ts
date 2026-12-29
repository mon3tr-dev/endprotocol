export type MessageType = "info" | "warn" | "urgent";

export interface AppMessageAction {
  label: string;
  /**
   * 动作标识，**优先使用它**。
   *
   * 消息会被 `persist()` 写进 `sessionStorage`，而 `JSON.stringify` 丢弃函数，
   * 于是读回来的消息只剩 `label`/`variant` —— 按钮还在，点了什么都不发生。
   * 这正是"消息里『立即更新』点了没反应"的根因：那类消息在会话恢复后
   * (`load()`) 变成了没有 `onClick` 的僵尸按钮。
   *
   * 所以动作必须写成**可序列化的 id**，真正的实现注册在
   * `registerMessageAction()` 的注册表里；`MessageCard` 渲染时按 id 解析。
   */
  actionId?: string;
  /** 内联处理函数：仅对**当次会话内**新加的消息有效（不会被持久化）。 */
  onClick?: () => void | Promise<void>;
  variant?: "primary" | "secondary" | "danger";
  loadingLabel?: string;
}

/**
 * 动作注册表：`actionId` → 处理函数。
 *
 * 注册表在模块层存活，因此哪怕消息是从 `sessionStorage` 读回来的旧条目，
 * 只要对应功能模块已加载（并在挂载时注册过），按钮就依旧可点。
 */
const ACTION_HANDLERS = new Map<string, () => void | Promise<void>>();

/** 注册一个可持久化的消息动作，返回注销函数。 */
export function registerMessageAction(
  actionId: string,
  handler: () => void | Promise<void>,
): () => void {
  ACTION_HANDLERS.set(actionId, handler);
  return () => {
    if (ACTION_HANDLERS.get(actionId) === handler) {
      ACTION_HANDLERS.delete(actionId);
    }
  };
}

/**
 * 解析一个动作最终要调用的函数。
 *
 * 内联 `onClick` 优先（当次会话语义更具体），其次查注册表，都没有则返回
 * `null` —— 调用方**不应再渲染这个按钮**，而不是渲染一个点了没反应的死按钮。
 */
export function resolveMessageAction(
  action: AppMessageAction,
): (() => void | Promise<void>) | null {
  if (typeof action.onClick === "function") return action.onClick;
  if (action.actionId) return ACTION_HANDLERS.get(action.actionId) ?? null;
  return null;
}

export interface AppMessage {
  id: string;
  type: MessageType;
  title: string;
  body?: string;
  timestamp: number;
  read: boolean;
  tag?: string;
  actions?: AppMessageAction[];
  dismissable?: boolean;
  /** `true` 时 `MessageCard` 用 Markdown 渲染 `body`（当前仅运营公告使用）。 */
  bodyMarkdown?: boolean;
  /**
   * ⚠️ 消息不再承载**进度**。
   *
   * 应用更新、游戏更新 / 部署 / 校验 / 预下载、切服、抽卡同步、OCR 索引
   * 这些长任务统一走 `@/utils/taskStore`（标题栏铃铛左侧的后台任务图标）。
   * 消息中心只放「有内容、要回看」的消息。
   *
   * 这个字段仅为兼容旧会话里可能残留的存量数据保留（`load()` 后仍可能读到
   * 带 `progress` 的旧条目），新代码**不得**再写它 —— `MessageCard` 也不再渲染。
   */
  progress?: number;
}

const STORAGE_KEY = "app_messages";
const MAX_MESSAGES = 80;

let messages: AppMessage[] = [];
let listeners: Array<() => void> = [];

/**
 * 弹窗队列（标题栏 flyout）。
 *
 * Splash 显示期间消息只入队不弹出：应用完全加载（Splash 移除）前，
 * 新消息的 id 先积压在 `pendingPopupIds`；调用 `unlockMessagePopups()`
 * 后按到达顺序转入 `popupQueue`，由 `TitlebarControls` 逐条消费。
 */
let popupsUnlocked = false;
let pendingPopupIds: string[] = [];
const popupQueue: string[] = [];
const popupListeners = new Set<() => void>();

function emit() {
  listeners.forEach((fn) => fn());
  window.dispatchEvent(new CustomEvent("messagesChanged"));
}

function notifyPopupListeners() {
  popupListeners.forEach((fn) => {
    try {
      fn();
    } catch {}
  });
}

/** 解除弹窗锁定（Splash 已完全收起）：把积压消息按到达顺序放行。 */
export function unlockMessagePopups() {
  if (popupsUnlocked) return;
  popupsUnlocked = true;
  popupQueue.push(...pendingPopupIds);
  pendingPopupIds = [];
  notifyPopupListeners();
}

/** 取出下一条待弹窗的消息；已被移除的条目自动跳过。 */
export function takeNextMessagePopup(): AppMessage | null {
  while (popupQueue.length > 0) {
    const id = popupQueue.shift()!;
    const found = getMessages().find((m) => m.id === id);
    if (found) return found;
  }
  return null;
}

/** 订阅弹窗队列变化（有新消息入队或解锁）。 */
export function subscribeMessagePopups(fn: () => void): () => void {
  popupListeners.add(fn);
  return () => {
    popupListeners.delete(fn);
  };
}

function persist() {
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(messages.slice(0, MAX_MESSAGES)));
  } catch {}
}

function load(): AppMessage[] {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        const LEGACY = new Set(["success", "error", "warning"]);
        const migrated = parsed.filter((m: any) => m && typeof m.type === "string");
        if (migrated.some((m: any) => LEGACY.has(m.type))) {
          sessionStorage.removeItem(STORAGE_KEY);
          return [];
        }
        // 旧版本把长任务进度写成消息（`progress` 字段）。这些条目一旦读回来，
        // 会变成一条永远停在某个百分比的「假消息」，必须当场丢掉。
        return migrated.filter(
          (m: any) => !(typeof m.progress === "number"),
        );
      }
    }
  } catch {}
  return [];
}

export function getMessages(): AppMessage[] {
  if (messages.length === 0) messages = load();
  return messages;
}

export function getUnreadCount(): number {
  return getMessages().filter((m) => !m.read).length;
}

export function hasUrgentUnread(): boolean {
  return getMessages().some((m) => !m.read && m.type === "urgent");
}

export function addMessage(
  msg: Omit<AppMessage, "id" | "timestamp" | "read"> & { read?: boolean },
): AppMessage {
  const entry: AppMessage = {
    ...msg,
    id: crypto.randomUUID(),
    timestamp: Date.now(),
    read: msg.read ?? false,
    dismissable: msg.dismissable ?? true,
  };
  // Deduplicate by tag: remove existing message with same tag
  if (entry.tag) {
    messages = messages.filter((m) => m.tag !== entry.tag);
  }
  messages = [entry, ...messages].slice(0, MAX_MESSAGES);
  persist();
  emit();
  if (popupsUnlocked) {
    popupQueue.push(entry.id);
    notifyPopupListeners();
  } else {
    pendingPopupIds.push(entry.id);
  }
  return entry;
}

export function updateMessage(
  id: string,
  updates: Partial<Pick<AppMessage, "title" | "body" | "type" | "actions">>,
) {
  messages = messages.map((m) => (m.id === id ? { ...m, ...updates } : m));
  persist();
  emit();
}

export function markRead(id: string) {
  messages = messages.map((m) => (m.id === id ? { ...m, read: true } : m));
  persist();
  emit();
}

export function markAllRead() {
  messages = messages.map((m) => ({ ...m, read: true }));
  persist();
  emit();
}

export function clearMessages() {
  messages = [];
  persist();
  emit();
}

export function removeMessage(id: string) {
  messages = messages.filter((m) => m.id !== id);
  persist();
  emit();
}

export function removeMessagesByTag(tag: string) {
  messages = messages.filter((m) => m.tag !== tag);
  persist();
  emit();
}

export function subscribeMessages(fn: () => void): () => void {
  listeners.push(fn);
  return () => {
    listeners = listeners.filter((l) => l !== fn);
  };
}
