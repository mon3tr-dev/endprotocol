import { invoke } from "@tauri-apps/api/core";
import logger from "@/utils/logger";

export type CloudGame = "endfield" | "arknights";
export type CloudCheckinStatus = "success" | "already_signed" | "failed";
export type CloudRunKind = "manual" | "schedule" | "retry";
export type CloudRunStatus = "running" | "completed" | "failed" | "skipped";

export interface CloudUser {
  id: string;
  email: string;
  displayName: string | null;
  cloudEnabled: boolean;
  consentGranted: boolean;
  consentVersion: string | null;
  consentGrantedAt: string | null;
  consentRevokedAt: string | null;
  dataUploadedAt: string | null;
  dataRevision: number;
  accountCount: number;
  roleCount: number;
  createdAt: string;
  updatedAt: string;
  /** 自定义头像 URL（相对路径，如 /api/v1/users/{id}/avatar?v=...；未上传为 null） */
  avatarUrl?: string | null;
}

export interface CloudConfig {
  baseUrl: string;
  defaultBaseUrl: string;
  loggedIn: boolean;
  user: CloudUser | null;
  expiresAt: string | null;
}

export interface CloudTurnstileConfig {
  enabled: boolean;
  siteKey: string;
}

export interface CloudUploadConfig {
  clientOnly: boolean;
  header: string;
  value: string;
}

export interface CloudHealth {
  status: string;
  service: string;
  version: string;
  time: string;
  consentVersion: string;
  turnstile?: CloudTurnstileConfig;
  upload?: CloudUploadConfig;
  schedule?: {
    timezone: string;
    primaryClock: string;
    retryClock: string;
    primaryCron: string;
    retryCron: string;
  };
}

export interface CloudAuthResponse {
  token: string;
  tokenType: string;
  expiresAt: string;
  user: CloudUser;
}

export interface CloudMeResponse {
  user: CloudUser;
  requiredConsentVersion: string;
  serverTime: string;
}

export interface CloudConsent {
  requiredVersion: string;
  granted: boolean;
  version: string | null;
  grantedAt: string | null;
  revokedAt: string | null;
}

export interface CloudDataAccount {
  userId: string;
  nickname: string;
  roleCount: number;
  games: { endfield: number; arknights: number };
  credentialStatus: "ready" | "refreshable" | "missing";
}

export interface CloudDataSummary {
  uploaded: boolean;
  uploadedAt: string | null;
  revision: number;
  accountCount: number;
  roleCount: number;
  consent: CloudConsent;
  accounts: CloudDataAccount[];
}

export interface CloudUploadResponse {
  uploaded: boolean;
  uploadedAt: string;
  revision: number;
  accountCount: number;
  roleCount: number;
  consent: CloudConsent;
  user: CloudUser;
  /** 自动上传时本地与云端已一致：跳过本次 PUT。 */
  skipped?: boolean;
}

export interface CloudRevokeResponse {
  revoked: boolean;
  user: CloudUser;
}

export interface CloudScheduleInfo {
  timezone: string;
  primaryClock: string;
  retryClock: string;
  primaryCron: string;
  retryCron: string;
  nextPrimaryAt: string;
  nextRetryAt: string;
}

export interface CloudRoleStats {
  total: number;
  cloudSignEnabled: number;
  success: number;
  alreadySigned: number;
  failed: number;
  neverChecked: number;
  pendingToday: number;
}

export interface CloudRunSummary {
  id: string;
  kind: CloudRunKind;
  runDate: string;
  status: CloudRunStatus;
  trigger: string | null;
  total: number;
  succeeded: number;
  alreadySigned: number;
  failed: number;
  startedAt: string;
  finishedAt: string | null;
  durationMs: number | null;
  error: string | null;
}

export interface CloudOverview {
  user: CloudUser;
  requiredConsentVersion: string;
  serverTime: string;
  schedule: CloudScheduleInfo;
  roles: CloudRoleStats & { byGame: Record<CloudGame, CloudRoleStats> };
  today: {
    date: string;
    primaryRun: CloudRunSummary | null;
    retryRun: CloudRunSummary | null;
  };
  latestRun: CloudRunSummary | null;
  activeRun: CloudRunSummary | null;
}

export interface CloudRole {
  key: string;
  roleId: string;
  game: CloudGame;
  serverId: string;
  nickname: string | null;
  level: number | null;
  accountUserId: string;
  cloudSign: boolean;
  lastStatus: CloudCheckinStatus | null;
  lastRunId: string | null;
  lastRunDate: string | null;
  lastCheckedAt: string | null;
  lastCode: number | null;
  lastError: string | null;
  updatedAt: string;
}

export interface CloudRoleListResponse {
  data: CloudRole[];
  meta: { total: number; limit: number; offset: number };
}

export interface CloudRunItem {
  roleKey: string;
  roleId: string;
  game: CloudGame;
  accountUserId: string;
  nickname: string | null;
  status: CloudCheckinStatus;
  code: number | null;
  message: string | null;
  durationMs: number | null;
  finishedAt: string;
  credentialRefreshed: boolean;
  response: unknown;
}

export interface CloudRunDetailResponse {
  run: CloudRunSummary;
  items: CloudRunItem[];
}

export interface CloudCheckinListResponse {
  data: CloudRunSummary[];
  meta: { total: number; limit: number; offset: number };
}

/** 显式失败返回：`ok` 为 false 时 `error` 一定有值。 */
export type CloudResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: string };

function fail<T>(action: string, error: unknown): CloudResult<T> {
  const message = error instanceof Error ? error.message : String(error);
  logger.warn(`[cloudService] ${action} failed: ${message}`, "CloudService");
  return { ok: false, error: message };
}

async function call<T>(
  action: string,
  command: string,
  args?: Record<string, unknown>,
): Promise<CloudResult<T>> {
  try {
    const value = await invoke<T>(command, args);
    return { ok: true, value };
  } catch (error) {
    return fail<T>(action, error);
  }
}

export function cloudGetConfig(): Promise<CloudResult<CloudConfig>> {
  return call("getConfig", "cloud_get_config");
}

export function cloudSetBaseUrl(
  baseUrl: string,
): Promise<CloudResult<CloudConfig>> {
  return call("setBaseUrl", "cloud_set_base_url", { baseUrl });
}

export function cloudHealth(
  baseUrl?: string,
): Promise<CloudResult<CloudHealth>> {
  return call("health", "cloud_health", { baseUrl });
}

export function cloudRegister(input: {
  email: string;
  password: string;
  displayName?: string;
  turnstileToken?: string;
}): Promise<CloudResult<CloudAuthResponse>> {
  return call("register", "cloud_register", {
    email: input.email,
    password: input.password,
    displayName: input.displayName,
    turnstileToken: input.turnstileToken,
  });
}

export function cloudLogin(input: {
  email: string;
  password: string;
  turnstileToken?: string;
}): Promise<CloudResult<CloudAuthResponse>> {
  return call("login", "cloud_login", {
    email: input.email,
    password: input.password,
    turnstileToken: input.turnstileToken,
  });
}

export function cloudLogout(): Promise<CloudResult<{ ok: boolean }>> {
  return call("logout", "cloud_logout");
}

export function cloudMe(): Promise<CloudResult<CloudMeResponse>> {
  return call("me", "cloud_me");
}

/** 当前云服务会话令牌（未登录为 null）。仅用于内置浏览器打开云端网页时注入登录态。 */
export function cloudGetSessionToken(): Promise<CloudResult<string | null>> {
  return call("getSessionToken", "cloud_get_session_token");
}

export function cloudUpdateMe(input: {
  displayName?: string;
  cloudEnabled?: boolean;
}): Promise<CloudResult<{ user: CloudUser }>> {
  return call("updateMe", "cloud_update_me", {
    displayName: input.displayName,
    cloudEnabled: input.cloudEnabled,
  });
}

/** 上传本地头像：`dataBase64` 为裁剪压缩后的 256×256 JPEG（标准 base64），令牌来自 Turnstile 动作 `avatar`。 */
export function cloudUploadAvatar(input: {
  dataBase64: string;
  turnstileToken?: string;
}): Promise<CloudResult<{ user: CloudUser }>> {
  return call("uploadAvatar", "cloud_upload_avatar", {
    dataBase64: input.dataBase64,
    turnstileToken: input.turnstileToken,
  });
}

/** 删除云端自定义头像。 */
export function cloudRemoveAvatar(): Promise<CloudResult<{ user: CloudUser }>> {
  return call("removeAvatar", "cloud_remove_avatar");
}

export function cloudGetData(): Promise<CloudResult<CloudDataSummary>> {
  return call("getData", "cloud_get_data");
}

export function cloudUploadData(input: {
  consent: boolean;
  consentVersion: string;
  autoSignRoleIds?: string[];
  /** 自动同步场景：凭据与 cloudSign 回填云端值，无结构差异时跳过上传。 */
  auto?: boolean;
}): Promise<CloudResult<CloudUploadResponse>> {
  return call("uploadData", "cloud_upload_data", {
    consent: input.consent,
    consentVersion: input.consentVersion,
    autoSignRoleIds: input.autoSignRoleIds,
    auto: input.auto ?? false,
  });
}

export function cloudDeleteData(): Promise<CloudResult<CloudRevokeResponse>> {
  return call("deleteData", "cloud_delete_data");
}

export function cloudGetOverview(): Promise<CloudResult<CloudOverview>> {
  return call("getOverview", "cloud_get_overview");
}

export function cloudListRoles(query?: {
  limit?: number;
  offset?: number;
  game?: CloudGame;
  status?: CloudCheckinStatus | "never";
  cloudSign?: boolean;
  search?: string;
}): Promise<CloudResult<CloudRoleListResponse>> {
  return call("listRoles", "cloud_list_roles", {
    limit: query?.limit,
    offset: query?.offset,
    game: query?.game,
    status: query?.status,
    cloudSign: query?.cloudSign,
    search: query?.search,
  });
}

export function cloudUpdateRole(
  roleKey: string,
  cloudSign: boolean,
): Promise<CloudResult<{ role: CloudRole }>> {
  return call("updateRole", "cloud_update_role", { roleKey, cloudSign });
}

export interface CloudSyncAccountDiff {
  userId: string;
  nickname: string;
  state: "same" | "localOnly" | "cloudOnly" | "changed";
  credentialChanged: boolean;
  nicknameChanged: boolean;
  localRoleCount: number;
  cloudRoleCount: number;
  rolesAdded: number;
  rolesRemoved: number;
  rolesChanged: number;
}

export interface CloudSyncStatus {
  cloudUploaded: boolean;
  cloudRevision: number;
  cloudUploadedAt: string | null;
  localAccountCount: number;
  localRoleCount: number;
  cloudAccountCount: number;
  cloudRoleCount: number;
  hasDifferences: boolean;
  localOnlyAccounts: number;
  cloudOnlyAccounts: number;
  changedAccounts: number;
  accounts: CloudSyncAccountDiff[];
}

export interface CloudOverwriteLocalResponse {
  overwritten: "local";
  accounts: number;
  roles: number;
  removedAccounts: number;
  cloudRevision: number;
  uploadedAt: string | null;
}

export function cloudSyncStatus(): Promise<CloudResult<CloudSyncStatus>> {
  return call("syncStatus", "cloud_sync_status");
}

export function cloudSyncOverwriteLocal(): Promise<
  CloudResult<CloudOverwriteLocalResponse>
> {
  return call("syncOverwriteLocal", "cloud_sync_overwrite_local");
}

export function cloudListCheckins(query?: {
  limit?: number;
  offset?: number;
  kind?: CloudRunKind;
  status?: CloudRunStatus;
}): Promise<CloudResult<CloudCheckinListResponse>> {
  return call("listCheckins", "cloud_list_checkins", {
    limit: query?.limit,
    offset: query?.offset,
    kind: query?.kind,
    status: query?.status,
  });
}

export function cloudGetCheckin(
  runId: string,
): Promise<CloudResult<CloudRunDetailResponse>> {
  return call("getCheckin", "cloud_get_checkin", { runId });
}

/* ------------------------------ 抽卡记录同步 ------------------------------ */

export interface CloudGachaRoleSummary {
  roleKey: string;
  roleId: string;
  game: CloudGame;
  nickname: string | null;
  authorized: boolean;
  localAvailable: boolean;
  localRecordCount: number;
  localWeaponRecordCount: number;
  localLastSyncTime: number | null;
  cloudRevision: number;
  cloudRecordCount: number;
  cloudWeaponRecordCount: number;
  cloudLastSyncTime: number | null;
  cloudUpdatedAt: string | null;
  cloudUpdatedBy: string | null;
}

export interface CloudGachaRolesResponse {
  roles: CloudGachaRoleSummary[];
}

export interface CloudGachaMergeConflict {
  kind: "char" | "weapon";
  seqId: string;
  resolution: "existing" | "incoming" | "merged" | "remote" | "pending";
  fields?: string[];
  overwritten?: boolean;
}

export interface CloudGachaMergeResult {
  addedRecords: number;
  addedWeaponRecords: number;
  updatedRecords: number;
  updatedWeaponRecords: number;
  unchangedRecords: number;
  unchangedWeaponRecords: number;
  retainedExistingRecords: number;
  retainedExistingWeaponRecords: number;
  removedExistingRecords: number;
  removedExistingWeaponRecords: number;
  conflictCount: number;
  conflicts: CloudGachaMergeConflict[];
  conflictsTruncated: boolean;
  replaced: boolean;
  changed: boolean;
}

export interface CloudGachaSummary {
  roleKey: string;
  roleId: string;
  game: CloudGame;
  nickname: string | null;
  revision: number;
  recordCount: number;
  weaponRecordCount: number;
  lastSyncTime: number | null;
  updatedAt: string | null;
  updatedBy: "client" | "web" | null;
}

export interface CloudGachaUploadResponse {
  mode: "upload";
  roleKey: string;
  summary: CloudGachaSummary | null;
  merge: CloudGachaMergeResult | null;
}

export interface CloudGachaDownloadResponse {
  mode: "download";
  roleKey: string;
  summary: CloudGachaSummary | null;
  recordCount: number;
  weaponRecordCount: number;
  lastSyncTime: number | null;
}

export interface CloudGachaSyncResponse {
  mode: "upload" | "download" | "merged" | "upToDate" | "conflict";
  roleKey: string;
  newer: "local" | "remote" | "equal";
  /** 实际生效的权威侧；自动同步带方向偏好且双方冲突/分歧时可能不同于 `newer`。 */
  authority?: "local" | "remote" | "equal";
  summary: CloudGachaSummary | null;
  merge: CloudGachaMergeResult | null;
  conflicts: CloudGachaMergeConflict[];
  recordCount?: number;
  weaponRecordCount?: number;
  lastSyncTime?: number | null;
  /** 仅 `mode === "conflict"`：双方各自独有的记录数（未做任何写入，待用户裁决）。 */
  localOnlyRecords?: number;
  remoteOnlyRecords?: number;
}

export function cloudGachaRoles(): Promise<
  CloudResult<CloudGachaRolesResponse>
> {
  return call("gachaRoles", "cloud_gacha_roles");
}

export function cloudGachaUpload(
  roleKey: string,
): Promise<CloudResult<CloudGachaUploadResponse>> {
  return call("gachaUpload", "cloud_gacha_upload", { roleKey });
}

export function cloudGachaDownload(
  roleKey: string,
): Promise<CloudResult<CloudGachaDownloadResponse>> {
  return call("gachaDownload", "cloud_gacha_download", { roleKey });
}

export function cloudGachaSync(
  roleKey: string,
  preference?: "cloud" | "local" | null,
): Promise<CloudResult<CloudGachaSyncResponse>> {
  return call("gachaSync", "cloud_gacha_sync", {
    roleKey,
    preference: preference ?? null,
  });
}
