import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";

import { getConfig, setConfig } from "@/utils/configService";
import {
  cloudGachaDownload,
  cloudGachaRoles,
  cloudGachaSync,
  cloudGachaUpload,
  cloudGetConfig,
  cloudUploadData,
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

export type AutoSyncMode = "off" | "on";

/** 抽卡自动同步开关（开启后实时/周期同步，新覆盖旧，分歧弹窗裁决）。 */
export const AUTO_SYNC_CONFIG_KEY = "cloud_gacha_auto_sync";
/** 档案自动上传开关（首次手动上传并获得同意后默认开启）。 */
export const AUTO_UPLOAD_CONFIG_KEY = "cloud_auto_upload";

/** 旧值 "cloud"/"local"（方向偏好）一律视为开启。 */
function normalizeAutoSyncMode(value: unknown): AutoSyncMode {
  return value === "cloud" || value === "local" || value === "on" ? "on" : "off";
}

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
    ): Promise<{
      ok: boolean;
      error?: string;
      payload?:
        | CloudGachaUploadResponse
        | CloudGachaDownloadResponse
        | CloudGachaSyncResponse;
    }> => {
      const result =
        action === "upload"
          ? await cloudGachaUpload(role.roleKey)
          : action === "download"
            ? await cloudGachaDownload(role.roleKey)
            : await cloudGachaSync(role.roleKey, preference ?? null);
      if (!result.ok) return { ok: false, error: result.error };
      recordOutcome(role.roleKey, { action, payload: result.value });
      await refreshGachaRoles();
      return { ok: true, payload: result.value };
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

/** 抽卡自动同步开关（off / on），来自 ConfigService；旧方向值迁移为 on。 */
export function useAutoSyncPreference() {
  const [mode, setMode] = useState<AutoSyncMode | null>(null);
  useEffect(() => {
    let cancelled = false;
    void getConfig<string>(AUTO_SYNC_CONFIG_KEY).then((value) => {
      if (!cancelled) setMode(normalizeAutoSyncMode(value));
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

/** 档案自动上传开关，默认开启（仅首次成功上传后才会真正生效）。 */
export function useAutoUploadPreference() {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  useEffect(() => {
    let cancelled = false;
    void getConfig<boolean>(AUTO_UPLOAD_CONFIG_KEY).then((value) => {
      if (!cancelled) setEnabled(value !== false);
    });
    return () => {
      cancelled = true;
    };
  }, []);
  const update = useCallback((next: boolean) => {
    setEnabled(next);
    void setConfig(AUTO_UPLOAD_CONFIG_KEY, next);
  }, []);
  return { enabled, update };
}

// ========== 后台周期自动同步（不依赖云端页面是否打开） ==========

export const AUTO_SYNC_INTERVAL_MS = 10 * 60 * 1000;

/** 本地抽卡记录写入成功（gacha-records 页派发）→ 立即触发一轮同步。 */
export const GACHA_LOCAL_RECORDS_CHANGED_EVENT = "gachaLocalRecordsChanged";
/** 抽卡同步返回 conflict（分歧未写入）→ 全局冲突裁决弹窗（GachaConflictHost）监听。 */
export const GACHA_SYNC_CONFLICT_EVENT = "gachaSyncConflict";
/** 档案自动上传成功（非 skipped）→ 云端页面刷新展示。 */
export const CLOUD_PROFILE_AUTO_UPLOADED_EVENT = "cloudProfileAutoUploaded";

export interface GachaConflictEventDetail {
  roleKey: string;
  nickname: string | null;
  localOnlyRecords: number;
  remoteOnlyRecords: number;
  conflictCount: number;
}

/** 同步结果为 conflict 时派发全局事件，由 GachaConflictHost 弹窗裁决。 */
export function notifyGachaSyncConflict(
  role: CloudGachaRoleSummary | null,
  response: CloudGachaSyncResponse,
) {
  const detail: GachaConflictEventDetail = {
    roleKey: response.roleKey ?? role?.roleKey ?? "",
    nickname: role?.nickname ?? null,
    localOnlyRecords: response.localOnlyRecords ?? 0,
    remoteOnlyRecords: response.remoteOnlyRecords ?? 0,
    conflictCount: response.conflicts?.length ?? 0,
  };
  window.dispatchEvent(
    new CustomEvent(GACHA_SYNC_CONFLICT_EVENT, { detail }),
  );
}

/** 同一时刻只允许一轮自动同步在途；在途期间的再次触发排队补跑一轮。 */
let autoSyncPromise: Promise<void> | null = null;
let autoSyncQueued = false;

/** 静默执行一轮抽卡自动同步：新覆盖旧，分歧不写入并派发冲突事件，结果只写入 store。 */
export function runAutoSyncOnce(): Promise<void> {
  if (autoSyncPromise) {
    autoSyncQueued = true;
    return autoSyncPromise;
  }
  autoSyncPromise = (async () => {
    await refreshCloudSession();
    if (!session.config?.loggedIn) return;
    if (normalizeAutoSyncMode(await getConfig<string>(AUTO_SYNC_CONFIG_KEY)) !== "on") {
      return;
    }
    await refreshGachaRoles();
    const targets = snapshot.roles.filter(
      (role) => role.localAvailable && role.authorized,
    );
    if (targets.length === 0) return;
    let synced = false;
    for (const role of targets) {
      try {
        const result = await cloudGachaSync(role.roleKey, null);
        if (result.ok) {
          recordOutcome(role.roleKey, { action: "sync", payload: result.value });
          if (result.value.mode === "conflict") {
            notifyGachaSyncConflict(role, result.value);
          } else if (result.value.mode !== "upToDate") {
            synced = true;
          }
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
    if (autoSyncQueued) {
      autoSyncQueued = false;
      void runAutoSyncOnce();
    }
  });
  return autoSyncPromise;
}

/** 档案自动上传在途去重（同 runAutoSyncOnce 模式）。 */
let autoUploadPromise: Promise<void> | null = null;
let autoUploadQueued = false;

/**
 * 静默执行一轮档案自动上传：仅在已同意协议且完成过首次上传后生效。
 * 动态凭据与签到开关由后端 auto 模式回填云端值；无结构差异时后端直接跳过。
 */
export function runAutoUploadOnce(): Promise<void> {
  if (autoUploadPromise) {
    autoUploadQueued = true;
    return autoUploadPromise;
  }
  autoUploadPromise = (async () => {
    await refreshCloudSession();
    const user = session.config?.user;
    if (
      !session.config?.loggedIn ||
      !user?.consentGranted ||
      !user.consentVersion ||
      !user.dataUploadedAt
    ) {
      return;
    }
    if ((await getConfig<boolean>(AUTO_UPLOAD_CONFIG_KEY)) === false) return;
    try {
      const result = await cloudUploadData({
        consent: true,
        consentVersion: user.consentVersion,
        auto: true,
      });
      if (!result.ok) {
        logger.warn(`[cloud] auto profile upload failed: ${result.error}`, "CloudSyncStore");
        return;
      }
      if (!result.value.skipped) {
        logger.info("[cloud] auto profile uploaded", "CloudSyncStore");
        await refreshCloudSession();
        window.dispatchEvent(new CustomEvent(CLOUD_PROFILE_AUTO_UPLOADED_EVENT));
      }
    } catch (error) {
      logger.warn(`[cloud] auto profile upload threw: ${String(error)}`, "CloudSyncStore");
    }
  })().finally(() => {
    autoUploadPromise = null;
    if (autoUploadQueued) {
      autoUploadQueued = false;
      void runAutoUploadOnce();
    }
  });
  return autoUploadPromise;
}

/** 启动周期循环：应用启动 30s 后先跑一轮，之后每 10 分钟一次；本地数据变化实时补跑。返回清理函数。 */
export function startAutoSyncLoop(): () => void {
  let firstRun: ReturnType<typeof setTimeout> | null = null;
  let interval: ReturnType<typeof setInterval> | null = null;
  let localChangeTimer: ReturnType<typeof setTimeout> | null = null;
  const tick = () => {
    void runAutoUploadOnce().catch((error) => {
      logger.warn(`[cloud] auto upload loop error: ${String(error)}`, "CloudSyncStore");
    });
    void runAutoSyncOnce().catch((error) => {
      logger.warn(`[cloud] auto sync loop error: ${String(error)}`, "CloudSyncStore");
    });
  };
  const onLocalChanged = () => {
    if (localChangeTimer !== null) clearTimeout(localChangeTimer);
    localChangeTimer = setTimeout(tick, 1500);
  };
  firstRun = setTimeout(() => {
    firstRun = null;
    tick();
    interval = setInterval(tick, AUTO_SYNC_INTERVAL_MS);
  }, 30_000);
  window.addEventListener(GACHA_LOCAL_RECORDS_CHANGED_EVENT, onLocalChanged);
  window.addEventListener("accountChanged", onLocalChanged);
  return () => {
    if (firstRun !== null) clearTimeout(firstRun);
    if (interval !== null) clearInterval(interval);
    if (localChangeTimer !== null) clearTimeout(localChangeTimer);
    window.removeEventListener(GACHA_LOCAL_RECORDS_CHANGED_EVENT, onLocalChanged);
    window.removeEventListener("accountChanged", onLocalChanged);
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

