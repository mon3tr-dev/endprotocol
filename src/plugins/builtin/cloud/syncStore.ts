import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";

import { getConfig, setConfig } from "@/utils/configService";
import {
  cloudGachaDownload,
  cloudGachaRoles,
  cloudGachaSync,
  cloudGachaUpload,
  cloudGetConfig,
  type CloudConfig,
  type CloudGachaDownloadResponse,
  type CloudGachaRoleSummary,
  type CloudGachaSyncResponse,
  type CloudGachaUploadResponse,
} from "@/utils/cloudService";
import logger from "@/utils/logger";

/**
 * 云端同步的共享状态层：抽卡记录同步摘要 + 云端会话状态 + 自动同步偏好。
 *
 * 概览页卡片、详情 modal、设置页和各页面的「同步徽标」都订阅同一份 store，
 * 任何一处执行同步后调用 refresh，其余视图即时更新，不重复请求。
 */

export type GachaSyncState =
  | "unauthorized"
  | "never"
  | "upToDate"
  | "localNewer"
  | "remoteNewer";

export const GACHA_SYNC_STATES: GachaSyncState[] = [
  "localNewer",
  "remoteNewer",
  "upToDate",
  "never",
  "unauthorized",
];

export type AutoSyncMode = "off" | "cloud" | "local";

/** 自动同步方向偏好（冲突/分歧时的权威侧；一侧明显更新时仍以新覆盖旧）。 */
export const AUTO_SYNC_CONFIG_KEY = "cloud_gacha_auto_sync";

export function gachaSyncStateOf(role: CloudGachaRoleSummary): GachaSyncState {
  if (!role.localAvailable || !role.authorized) return "unauthorized";
  if (role.cloudRevision <= 0) return "never";
  const local = role.localLastSyncTime ?? 0;
  const remote = role.cloudLastSyncTime ?? 0;
  if (remote > local) return "remoteNewer";
  if (local > remote) return "localNewer";
  return "upToDate";
}

export interface GachaSyncSummary {
  total: number;
  byState: Record<GachaSyncState, number>;
}

export function summarizeGachaRoles(roles: CloudGachaRoleSummary[]): GachaSyncSummary {
  const byState: Record<GachaSyncState, number> = {
    unauthorized: 0,
    never: 0,
    upToDate: 0,
    localNewer: 0,
    remoteNewer: 0,
  };
  for (const role of roles) byState[gachaSyncStateOf(role)] += 1;
  return { total: roles.length, byState };
}

export type GachaAction = "upload" | "download" | "sync";

export interface GachaOutcome {
  action: GachaAction;
  payload:
    | CloudGachaUploadResponse
    | CloudGachaDownloadResponse
    | CloudGachaSyncResponse;
}

interface GachaSnapshot {
  loaded: boolean;
  loading: boolean;
  error: string | null;
  roles: CloudGachaRoleSummary[];
  /** roleKey -> 本会话内最近一次同步结果（供详情面板展示）。 */
  outcomes: Record<string, GachaOutcome>;
}

let snapshot: GachaSnapshot = {
  loaded: false,
  loading: false,
  error: null,
  roles: [],
  outcomes: {},
};

const listeners = new Set<() => void>();

function emit() {
  listeners.forEach((listener) => listener());
}

/** 整体拉取抽卡同步摘要（并发调用共享同一次请求）。 */
let rolesPromise: Promise<void> | null = null;

export function refreshGachaRoles(): Promise<void> {
  if (rolesPromise) return rolesPromise;
  rolesPromise = (async () => {
    snapshot = { ...snapshot, loading: true };
    emit();
    try {
      const result = await cloudGachaRoles();
      snapshot = {
        loaded: true,
        loading: false,
        error: result.ok ? null : result.error,
        roles: result.ok ? result.value.roles ?? [] : snapshot.roles,
        outcomes: result.ok ? snapshot.outcomes : snapshot.outcomes,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logger.warn(`[cloud] refresh gacha roles failed: ${message}`, "CloudSyncStore");
      snapshot = { ...snapshot, loaded: true, loading: false, error: message };
    }
    emit();
  })().finally(() => {
    rolesPromise = null;
  });
  return rolesPromise;
}

function recordOutcome(roleKey: string, outcome: GachaOutcome) {
  snapshot = {
    ...snapshot,
    outcomes: { ...snapshot.outcomes, [roleKey]: outcome },
  };
  emit();
}

export function useGachaSyncStore() {
  const state = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => snapshot,
  );

  const runAction = useCallback(
    async (
      action: GachaAction,
      role: CloudGachaRoleSummary,
      preference?: "cloud" | "local" | null,
    ): Promise<{ ok: boolean; error?: string }> => {
      const result =
        action === "upload"
          ? await cloudGachaUpload(role.roleKey)
          : action === "download"
            ? await cloudGachaDownload(role.roleKey)
            : await cloudGachaSync(role.roleKey, preference ?? null);
      if (!result.ok) return { ok: false, error: result.error };
      recordOutcome(role.roleKey, { action, payload: result.value });
      await refreshGachaRoles();
      return { ok: true };
    },
    [],
  );

  const summary = useMemo(
    () => summarizeGachaRoles(state.roles),
    [state.roles],
  );

  const roleFor = useCallback(
    (game: string, roleId: string | null | undefined) =>
      roleId
        ? state.roles.find((role) => role.roleKey === `${game}:${roleId}`) ?? null
        : null,
    [state.roles],
  );

  return { ...state, summary, runAction, roleFor };
}

/** 自动同步偏好（off / cloud / local），来自 ConfigService。 */
export function useAutoSyncPreference() {
  const [mode, setMode] = useState<AutoSyncMode | null>(null);
  useEffect(() => {
    let cancelled = false;
    void getConfig<AutoSyncMode>(AUTO_SYNC_CONFIG_KEY).then((value) => {
      if (!cancelled) setMode(value === "cloud" || value === "local" ? value : "off");
    });
    return () => {
      cancelled = true;
    };
  }, []);
  const update = useCallback((next: AutoSyncMode) => {
    setMode(next);
    void setConfig(AUTO_SYNC_CONFIG_KEY, next);
  }, []);
  return { mode, update };
}

// ========== 后台周期自动同步（不依赖云端页面是否打开） ==========

export const AUTO_SYNC_INTERVAL_MS = 10 * 60 * 1000;

/** 同一时刻只允许一轮自动同步在途（后台循环与设置页共用，互不重复触发）。 */
let autoSyncPromise: Promise<void> | null = null;

/** 静默执行一轮自动同步：登录后按已保存方向偏好逐个角色对比同步，结果只写入 store，不弹提示。 */
export function runAutoSyncOnce(): Promise<void> {
  if (autoSyncPromise) return autoSyncPromise;
  autoSyncPromise = (async () => {
    await refreshCloudSession();
    if (!session.config?.loggedIn) return;
    const mode = await getConfig<AutoSyncMode>(AUTO_SYNC_CONFIG_KEY);
    if (mode !== "cloud" && mode !== "local") return;
    await refreshGachaRoles();
    const targets = snapshot.roles.filter(
      (role) => role.localAvailable && role.authorized,
    );
    if (targets.length === 0) return;
    let synced = false;
    for (const role of targets) {
      try {
        const result = await cloudGachaSync(role.roleKey, mode);
        if (result.ok) {
          recordOutcome(role.roleKey, { action: "sync", payload: result.value });
          synced = true;
        } else {
          logger.warn(`[cloud] auto sync ${role.roleKey} failed: ${result.error}`, "CloudSyncStore");
        }
      } catch (error) {
        logger.warn(`[cloud] auto sync ${role.roleKey} threw: ${String(error)}`, "CloudSyncStore");
      }
    }
    await refreshGachaRoles();
    // 同步可能把远端记录落到本地，通知打开中的抽卡分析页重载
    if (synced) window.dispatchEvent(new CustomEvent("gachaCloudSynced"));
  })().finally(() => {
    autoSyncPromise = null;
  });
  return autoSyncPromise;
}

/** 启动周期循环：应用启动 30s 后先跑一轮，之后每 10 分钟一次。返回清理函数。 */
export function startAutoSyncLoop(): () => void {
  let firstRun: ReturnType<typeof setTimeout> | null = null;
  let interval: ReturnType<typeof setInterval> | null = null;
  const tick = () => {
    void runAutoSyncOnce().catch((error) => {
      logger.warn(`[cloud] auto sync loop error: ${String(error)}`, "CloudSyncStore");
    });
  };
  firstRun = setTimeout(() => {
    firstRun = null;
    tick();
    interval = setInterval(tick, AUTO_SYNC_INTERVAL_MS);
  }, 30_000);
  return () => {
    if (firstRun !== null) clearTimeout(firstRun);
    if (interval !== null) clearInterval(interval);
  };
}

// ========== 云端会话状态（登录与否 / baseUrl），徽标用于快速判断是否可用 ==========

interface SessionSnapshot {
  loaded: boolean;
  config: CloudConfig | null;
}

let session: SessionSnapshot = { loaded: false, config: null };
const sessionListeners = new Set<() => void>();
let sessionPromise: Promise<void> | null = null;

export function refreshCloudSession(): Promise<void> {
  if (sessionPromise) return sessionPromise;
  sessionPromise = (async () => {
    const result = await cloudGetConfig();
    session = { loaded: true, config: result.ok ? result.value : session.config };
    emit2();
  })().finally(() => {
    sessionPromise = null;
  });
  return sessionPromise;
}

function emit2() {
  sessionListeners.forEach((listener) => listener());
}

export function useCloudSession(): SessionSnapshot {
  const state = useSyncExternalStore(
    (listener) => {
      sessionListeners.add(listener);
      return () => sessionListeners.delete(listener);
    },
    () => session,
  );
  useEffect(() => {
    if (!session.loaded) void refreshCloudSession();
  }, [session.loaded]);
  return state;
}

