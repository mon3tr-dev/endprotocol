import { getConfig, setConfig } from "./configService";
import logger from "./logger";

/**
 * 前端偏好存储：localStorage 同步缓存 + 后端 ConfigService（app_config.json）权威存储。
 *
 * 背景：启动阶段（模块顶层初始化 / 首帧渲染）必须**同步**拿到偏好值，
 * 否则会闪烁或读不到；而后端 `ConfigService` 只能异步 IPC 读取。
 * 因此统一约定：
 *
 * - 读取：先查内存缓存，再回退 localStorage（同步，零 IPC）；
 * - 写入：立即写 localStorage 缓存，并异步写回 ConfigService（`write-through`）；
 * - 启动后调用 `hydratePref` 以**后端值为准**覆盖本地缓存 —— 清 WebView 缓存、
 *   换机器或重装后仍能恢复，同时避免「双轨存储」出现分叉。
 *
 * 新代码不要直接读写 localStorage 存配置，统一走这里或 `ConfigService`。
 */

const memory = new Map<string, unknown>();

function parseStored(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    // 历史数据可能是裸字符串（如 "game"）
    return raw;
  }
}

/** 同步读取偏好值（内存缓存 → localStorage → 默认值）。 */
export function readPref<T>(key: string, fallback: T): T {
  if (memory.has(key)) return memory.get(key) as T;
  try {
    const raw = localStorage.getItem(key);
    if (raw !== null) {
      const parsed = parseStored(raw) as T;
      memory.set(key, parsed);
      return parsed;
    }
  } catch {
    // localStorage 不可用（隐私模式等）：退回默认值
  }
  return fallback;
}

/** 同步写本地缓存，并异步写回后端 ConfigService。 */
export function writePref<T>(key: string, value: T): void {
  memory.set(key, value);
  try {
    localStorage.setItem(
      key,
      typeof value === "string" ? value : JSON.stringify(value),
    );
  } catch {
    // 忽略本地缓存写入失败
  }
  void setConfig(key, value).catch((error) => {
    logger.warn(`Failed to persist preference "${key}" to ConfigService`, error, "PreferenceStore");
  });
}

/** 只更新本地同步缓存，不触发后端写入（用于回灌 / 初始化校验）。 */
export function writePrefCache<T>(key: string, value: T): void {
  memory.set(key, value);
  try {
    localStorage.setItem(
      key,
      typeof value === "string" ? value : JSON.stringify(value),
    );
  } catch {
    // ignore
  }
}

/**
 * 以 ConfigService 为准回灌本地缓存。
 *
 * - 后端有合法值：覆盖本地缓存并返回该值；
 * - 后端没有值：把当前本地值（或 fallback）回写后端，建立权威记录；
 * - IPC 失败：保持现状（返回 null）。
 */
export async function hydratePref<T>(
  key: string,
  isValid: (value: unknown) => value is T,
  fallback?: T,
): Promise<T | null> {
  try {
    const saved = await getConfig<unknown>(key);
    if (isValid(saved)) {
      writePrefCache(key, saved);
      return saved;
    }
    const current = readPref<unknown>(key, fallback);
    if (isValid(current)) {
      await setConfig(key, current);
    }
    return null;
  } catch {
    return null;
  }
}
