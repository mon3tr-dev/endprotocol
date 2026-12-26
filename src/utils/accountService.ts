import { invoke } from '@tauri-apps/api/core';
import logger, {  logError } from "./logger";
import { trackStartupTask } from "@/utils/startupProgress";
import {
  clearAccountUnavailable,
  reasonFromApiKind,
  setAccountUnavailable,
} from "./accountAvailability";
import type { ApiHealthSnapshot } from "./crashReporting";
import { isGuidePreviewActive } from "@/stores/guidePreview";
import {
  getGuideAccounts,
  getGuideSelectedAccountId,
  getGuideSklandAccounts,
} from "@/data/guideSnapshot";

/**
 * 角色所属游戏。
 *
 * 与后端 `models::role::GAME_*` 常量、`AccountInfo.game` / `RoleDisplayInfo.game` 同源：
 * - `endfield`：《明日方舟：终末地》，有 `/api/v1/game/endfield/card/detail` 详情接口
 * - `arknights`：《明日方舟》，**没有**对应的详情接口，昵称/等级只来自森空岛绑定接口
 */
export type GameId = "endfield" | "arknights";

/**
 * 账户信息接口
 */
export interface Account {
  id: string;
  avatar: string;
  nickname: string;
  level: number;
  server: string;
  status: 'online' | 'offline' | 'loading';
  syncStatus?: 'SYNCING' | 'FAILED' | 'HYTOKEN_EXPIRED' | null; // 同步状态
  cred?: string;
  token?: string;
  userId?: string;
  serverId?: string;
  /** 所属游戏（老缓存缺该字段时按终末地处理） */
  game?: GameId;
}

export interface SklandAccount {
  userId: string;
  gameRoleCount: number;
  /** 已缓存的森空岛昵称（未获取过时为空） */
  nickname?: string;
  /** 已缓存的森空岛头像地址（未获取过时为空） */
  avatar?: string;
  /** 首次登录时记录的手机号（用于重新登录自动填充） */
  phone?: string;
}

/**
 * 森空岛用户在单个游戏下的等级/积分
 */
export interface SklandGameScore {
  gameId: number;
  level: number;
  iconUrl: string;
  darkModeIconUrl: string;
  checkedDays: number;
  score: number;
  gameName: string;
  levelUrl: string;
}

/**
 * 森空岛头像挂件
 */
export interface SklandPendant {
  id: number;
  iconUrl: string;
  title: string;
  description: string;
}

/**
 * 森空岛个人主页背景
 */
export interface SklandBackground {
  id: number;
  url: string;
  resourceKind: number;
}

/**
 * 森空岛社区互动数据（接口以字符串返回数值）
 */
export interface SklandUserStats {
  liked: string;
  collect: string;
  comment: string;
  follow: string;
  fans: string;
  black: string;
  pub: string;
}

/**
 * 森空岛游戏基础信息（GET /web/v1/game）
 */
export interface SklandGameInfo {
  gameId: number;
  name: string;
  iconUrl: string;
  backgroundUrl: string;
}

/**
 * 森空岛用户资料（GET /web/v1/user）
 */
export interface SklandUserInfo {
  id: string;
  nickname: string;
  profile: string;
  avatar: string;
  avatarCode: number;
  backgroundCode: number;
  isCreator: boolean;
  status: number;
  operationStatus: number;
  identity: number;
  kind: number;
  latestIpLocation: string;
  moderatorStatus: number;
  moderatorChangeTime: number;
  gender: number;
  birthday: string;
  hgId: string;
  showId: string;
  scoreInfoList: SklandGameScore[];
  pendant?: SklandPendant;
  stats?: SklandUserStats;
  background?: SklandBackground;
}

/**
 * 角色展示信息接口
 */
export interface RoleDisplayInfo {
  roleId: string;
  userId: string;
  serverId: string;
  nickname: string;
  level: number;
  avatarUrl: string;
  /**
   * 角色所属游戏（老数据缺该字段时按终末地处理）。
   *
   * 明日方舟角色**没有头像**（后端不请求终末地的详情接口），前端要用首字母占位，
   * 并且不能拿它去查终末地的角色数据。
   */
  game?: GameId;
  /**
   * 该角色所属的**渠道绑定 uid**（官服 / B 服各一个）。
   * 抽卡令牌按它换取，官服与 B 服因此能各拿各的令牌。
   */
  bindingUid?: string;
  /** 渠道主 ID（1 = 官服，2 = B 服），仅用于展示 */
  channelMasterId?: string;
  /** 渠道名（来自绑定接口 `channelName`），仅用于展示 */
  channelName?: string;
  /** 该角色是否已授权抽卡数据访问（纯开关，不含凭据） */
  u8Authorized?: boolean;
}

/**
 * 按角色授权抽卡数据的结果
 *
 * - `authorized`：已验证该角色能换到抽卡令牌，授权已记下（令牌不落盘，每次同步现换）
 * - `failed`：换取失败，通常是通行证未绑定该渠道或 hytoken 已过期
 */
export type RoleU8AuthStatus = "authorized" | "failed";

export interface RoleU8AuthResult {
  status: RoleU8AuthStatus;
  message?: string;
}

/**
 * 交换一次抽卡令牌最多等多久（毫秒）。
 *
 * 授权要串两次鹰角通行证接口（OAuth token → `u8_token_by_uid`），后端 HTTP
 * 客户端本身是 30s 超时；这里留出稍长的余量，只为把「真的不会再回来了」
 * 变成一个明确的失败，而不是让界面无限转圈。超时后请求仍在后台跑完，
 * 只是前端不再等它 —— 用户重试是安全的（授权是幂等的开关写入）。
 */
const U8_AUTH_TIMEOUT_MS = 20_000;

/** 授权超时的秒数（供调用方在提示文案里显示，避免两处各写一份数字）。 */
export const U8_AUTH_TIMEOUT_SECONDS = Math.round(U8_AUTH_TIMEOUT_MS / 1000);

/** 授权超时时 `RoleU8AuthResult.message` 的哨兵值；调用方据此换成可读文案。 */
export const U8_AUTH_TIMEOUT_MESSAGE = "timeout";

/**
 * 登录请求接口
 */
export interface LoginRequest {
  phone: string;
  password: string;
  /** 重新登录时用于校验登录结果是否为目标森空岛账户 */
  expectedUserId?: string;
}

/**
 * 登录结果接口
 */
export interface LoginResult {
  success: boolean;
  errorMessage?: string;
  account?: Account;
  availableRoles?: RoleDisplayInfo[];
  cred?: string;
  token?: string;
  userId?: string;
}

/**
 * 刷新结果接口
 */
export interface RefreshResult {
  success: boolean;
  errorMessage?: string;
  accounts: Account[];
  refreshTime: string;
}

/**
 * 发送验证码请求接口
 */
export interface SendCodeRequest {
  phone: string;
  type: number;
}

/**
 * 验证码登录请求接口
 */
export interface CodeLoginRequest {
  phone: string;
  code: string;
  /** 重新登录时用于校验登录结果是否为目标森空岛账户 */
  expectedUserId?: string;
}

/**
 * 扫码登录信息接口
 */
export interface ScanLoginInfo {
  scanId: string;
  scanUrl: string;
}

/**
 * 扫码登录状态接口
 */
export interface ScanStatus {
  status: number;
  scanCode?: string;
  msg?: string;
}

/**
 * 获取所有账户
 *
 * 后端 `get_accounts` 内部会捕获 API 失败并返回告警账户，因此这里不在成功时清除
 * 账户不可用状态（避免「熔断期间刷新一次就误判为已恢复」）；恢复由
 * `applyApiHealthSnapshot`（后端熔断已解除）、重新登录成功或显式重试驱动。
 * @returns 账户列表
 */
export async function getAccounts(): Promise<Account[]> {
  if (isGuidePreviewActive()) return getGuideAccounts();
  try {
    return await trackStartupTask(invoke<Account[]>('get_accounts'));
  } catch (error) {
    logError('Failed to get accounts:', error);
    setAccountUnavailable('unknown', String(error));
    return [];
  }
}

export async function getSklandAccounts(): Promise<SklandAccount[]> {
  if (isGuidePreviewActive()) return getGuideSklandAccounts();
  try {
    return await invoke('get_skland_accounts');
  } catch (error) {
    logError('Failed to get Skland accounts:', error);
    return [];
  }
}

export async function saveSklandAccount(
  cred: string,
  token: string,
  userId: string,
): Promise<boolean> {
  try {
    return await invoke('save_skland_account', { cred, token, userId });
  } catch (error) {
    logError('Failed to save Skland account:', error);
    return false;
  }
}

export async function getSklandAccountRoles(userId: string): Promise<LoginResult> {
  try {
    return await invoke('get_skland_account_roles', { userId });
  } catch (error) {
    logError('Failed to get Skland account roles:', error);
    return { success: false, errorMessage: String(error) };
  }
}

/**
 * 获取森空岛账户的用户资料（昵称、头像、游戏等级/积分、社区互动数据）
 * @param userId 森空岛用户 ID
 * @returns 用户资料
 */
export async function getSklandUserInfo(userId: string): Promise<SklandUserInfo> {
  return await invoke('get_skland_user_info', { userId });
}

/**
 * 获取森空岛游戏列表（游戏图标等基础信息，后端带缓存）
 * @param userId 用于鉴权的森空岛用户 ID
 * @param force 是否强制刷新缓存
 * @returns 游戏列表
 */
export async function getSklandGames(
  userId: string,
  force: boolean = false,
): Promise<SklandGameInfo[]> {
  return await invoke('get_skland_games', { userId, force });
}

/**
 * 添加账户（登录）
 * @param loginRequest 登录请求（手机号和密码）
 * @returns 登录结果
 */
export async function addAccount(loginRequest: LoginRequest): Promise<LoginResult> {
  try {
    const result = await invoke<LoginResult>('add_account', { loginRequest });
    if (result.success) clearAccountUnavailable();
    return result;
  } catch (error) {
    logError('Failed to add account:', error);
    return {
      success: false,
      errorMessage: String(error),
      account: undefined,
    };
  }
}

/**
 * 登出单个账户
 * @param accountId 账户ID
 * @param keepDeviceToken 是否保留设备认证（保留则下次密码登录跳过新设备验证）
 * @returns 是否成功
 */
export async function logoutAccount(
  accountId: string,
  keepDeviceToken: boolean = true,
): Promise<boolean> {
  try {
    return await invoke('logout_account', { accountId, keepDeviceToken });
  } catch (error) {
    logError('Failed to logout account:', error);
    return false;
  }
}

/**
 * 批量登出账户
 * @param accountIds 账户ID列表
 * @returns 是否成功
 */
export async function batchLogout(accountIds: string[]): Promise<boolean> {
  try {
    return await invoke('batch_logout', { accountIds });
  } catch (error) {
    logError('Failed to batch logout:', error);
    return false;
  }
}

/**
 * 刷新账户数据
 * @returns 刷新结果
 */
export async function refreshAccounts(): Promise<RefreshResult> {
  if (isGuidePreviewActive()) {
    return {
      success: true,
      accounts: getGuideAccounts(),
      refreshTime: new Date().toISOString(),
    };
  }
  try {
    return await invoke<RefreshResult>('refresh_accounts');
  } catch (error) {
    logError('Failed to refresh accounts:', error);
    setAccountUnavailable('unknown', String(error));
    return {
      success: false,
      errorMessage: String(error),
      accounts: [],
      refreshTime: new Date().toISOString(),
    };
  }
}

// 别名导出，兼容前端代码的旧命名
export const refreshAccountData = refreshAccounts;

/**
 * 解除后端 API 熔断守卫（`reset_api_health`）。
 *
 * 账户凭证过期期间连续失败会触发后端熔断；重登录写入新凭证后先解除熔断，
 * 再刷新账户数据才不会被守卫直接拒绝。
 */
export async function resetApiHealth(): Promise<void> {
  if (isGuidePreviewActive()) return;
  try {
    await invoke('reset_api_health');
  } catch (error) {
    logError('Failed to reset API health:', error);
  }
}
export const batchLogoutAccounts = batchLogout;

/**
 * 发送验证码
 * @param request 发送验证码请求
 * @returns 是否成功
 */
export async function sendVerificationCode(request: SendCodeRequest): Promise<boolean> {
  try {
    return await invoke('send_verification_code', { request });
  } catch (error) {
    logError('Failed to send verification code:', error);
    return false;
  }
}

/**
 * 通过验证码添加账户
 * @param loginRequest 验证码登录请求
 * @returns 登录结果
 */
export async function addAccountByCode(loginRequest: CodeLoginRequest): Promise<LoginResult> {
  try {
    const result = await invoke<LoginResult>('add_account_by_code', { loginRequest });
    if (result.success) clearAccountUnavailable();
    return result;
  } catch (error) {
    logger.error('Failed to add account by code: ' + error, "AccountService");
    return {
      success: false,
      errorMessage: String(error),
      account: undefined,
    };
  }
}

/**
 * 生成扫码登录二维码
 * @returns 扫码登录信息（scanId 和 scanUrl）
 */
export async function genScanLogin(): Promise<ScanLoginInfo | null> {
  try {
    return await invoke('gen_scan_login');
  } catch (error) {
    logError('Failed to generate scan login:', error);
    return null;
  }
}

/**
 * 查询扫码登录状态
 * @param scanId 扫码登录 ID
 * @returns 扫码登录状态
 */
export async function scanStatus(scanId: string): Promise<ScanStatus | null> {
  try {
    return await invoke('scan_status', { scanId });
  } catch (error) {
    logError('Failed to get scan status:', error);
    return null;
  }
}

/**
 * 通过扫码添加账户
 * @param scanCode 扫码登录成功后返回的扫描码
 * @param expectedUserId 重新登录时要求登录到该森空岛账户，授权账号不一致时后端拦截
 * @returns 登录结果
 */
export async function addAccountByScan(
  scanCode: string,
  expectedUserId?: string,
): Promise<LoginResult> {
  try {
    const result = await invoke<LoginResult>('add_account_by_scan', {
      scanCode,
      expectedUserId: expectedUserId ?? null,
    });
    if (result.success) clearAccountUnavailable();
    return result;
  } catch (error) {
    logger.error('Failed to add account by scan: ' + error, "AccountService");
    return {
      success: false,
      errorMessage: String(error),
      account: undefined,
    };
  }
}

/**
 * 校验并同步账户可用性快照（供前端调用 `get_api_health` 后使用）
 *
 * 账户数据获取频繁失败时，应用照常进入，但账户页会显示「账号不可用」，
 * 并区分是登录凭证失效还是数美设备指纹异常（需要重启电脑并同步时区）。
 * 后端熔断已解除（`blocked=false`）时清除不可用状态。
 */
export function applyApiHealthSnapshot(snapshot: ApiHealthSnapshot | null | undefined): void {
  if (!snapshot) return;
  if (!snapshot.blocked) {
    clearAccountUnavailable();
    return;
  }
  setAccountUnavailable(
    reasonFromApiKind(snapshot.kind),
    snapshot.message ?? "",
  );
}

/**
 * 用刚登录得到的 cred/token 读取森空岛用户资料（确认绑定页面展示头像/昵称）
 * @param cred 刚登录得到的凭证
 * @param token 刚登录得到的令牌
 */
export async function getSklandUserInfoByCred(
  cred: string,
  token: string,
): Promise<SklandUserInfo | null> {
  try {
    return await invoke<SklandUserInfo>('get_skland_user_info_by_cred', { cred, token });
  } catch (error) {
    logError('Failed to get Skland user info by cred:', error);
    return null;
  }
}

/**
 * 保存用户选择的角色
 * @param cred 凭证
 * @param token 令牌
 * @param userId 用户ID
 * @param selectedRoles 选中的角色列表
 * @returns 创建的账户列表
 */
export async function saveSelectedRoles(
  cred: string,
  token: string,
  userId: string,
  selectedRoles: RoleDisplayInfo[]
): Promise<Account[]> {
  try {
    return await invoke('save_selected_roles', { cred, token, userId, selectedRoles });
  } catch (error) {
    logger.error('Failed to save selected roles: ' + error, "AccountService");
    throw error;
  }
}

/**
 * 获取当前选中的账户 ID
 * @returns 选中的账户 ID
 */
export async function getSelectedAccount(): Promise<string | null> {
  if (isGuidePreviewActive()) return getGuideSelectedAccountId();
  try {
    return await trackStartupTask(invoke<string | null>('get_selected_account'));
  } catch (error) {
    logger.error('Failed to get selected account: ' + error, "AccountService");
    return null;
  }
}

/**
 * 设置当前选中的账户 ID
 * @param accountId 账户 ID
 * @returns 是否成功
 */
export async function setSelectedAccount(accountId: string): Promise<boolean> {
  // 引导预览使用本地快照账户，不能把临时切换写进真实配置。
  if (isGuidePreviewActive()) return true;
  try {
    return await invoke('set_selected_account', { accountId });
  } catch (error) {
    logger.error('Failed to set selected account: ' + error, "AccountService");
    return false;
  }
}

/**
 * 彻底删除一个森空岛账户（父账户 + 全部角色绑定 + 全部凭据）
 *
 * 与 `logoutAccount` 的区别：后者只解绑**单个角色**、保留父账户与凭据。
 * 删除只作用于本机，不会去鹰角/森空岛注销任何东西。
 *
 * @param userId 森空岛用户 ID
 * @returns 是否确实删除成功
 */
export async function deleteSklandAccount(userId: string): Promise<boolean> {
  try {
    return await invoke<boolean>('delete_skland_account', { userId });
  } catch (error) {
    logError('Failed to delete Skland account:', error);
    return false;
  }
}

/**
 * 检查并刷新指定用户的 cred
 * @param userId 用户 ID
 * @returns 新的 cred 和 token（如果刷新了），或 null（如果无需刷新）
 */
export async function checkAndRefreshCred(userId: string): Promise<[string, string] | null> {
  try {
    return await invoke('check_and_refresh_cred', { userId });
  } catch (error) {
    logger.error('Failed to check and refresh cred: ' + error, "AccountService");
    throw error;
  }
}

/**
 * 为某个角色授权 / 取消授权抽卡数据访问
 *
 * 授权只记一个开关，**不保存任何令牌**：u8token 生命周期很短，每次同步现换。
 * 官方服与渠道服走同一条链路、同一个 hytoken，差异只在渠道绑定 uid，
 * 因此渠道服角色同样可以直接授权。
 *
 * 超过 {@link U8_AUTH_TIMEOUT_MS} 仍未返回时按失败处理并给出可读原因，
 * 避免界面无限转圈（超时后后台请求仍会跑完，重试是安全的）。
 *
 * @param roleId 角色 ID
 */
export async function authorizeRoleU8Token(roleId: string): Promise<RoleU8AuthResult> {
  let timer: number | undefined;
  try {
    return await Promise.race([
      invoke<RoleU8AuthResult>('authorize_role_u8token', { roleId }),
      new Promise<RoleU8AuthResult>((resolve) => {
        timer = window.setTimeout(() => {
          logError(
            `Authorize gacha access timed out after ${U8_AUTH_TIMEOUT_MS}ms (role ${roleId})`,
          );
          resolve({
            status: 'failed',
            message: U8_AUTH_TIMEOUT_MESSAGE,
          });
        }, U8_AUTH_TIMEOUT_MS);
      }),
    ]);
  } catch (error) {
    logError('Failed to authorize gacha access:', error);
    return { status: 'failed', message: String(error) };
  } finally {
    if (timer !== undefined) window.clearTimeout(timer);
  }
}

/**
 * 取消某个角色的 u8token 授权
 * @param roleId 角色 ID
 * @returns 是否确实删掉了授权
 */
export async function revokeRoleU8Token(roleId: string): Promise<boolean> {
  try {
    return await invoke<boolean>('revoke_role_u8token', { roleId });
  } catch (error) {
    logError('Failed to revoke u8token:', error);
    return false;
  }
}
