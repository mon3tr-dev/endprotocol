import type { Account, GameId, SklandAccount } from "@/utils/accountService";
import type { DashboardTab } from "@/types/dashboard";
import type { AchieveMedal } from "@/types/charDetail";
import type { GachaPoolInfo, GachaRecord } from "@/types/gacha";
import type { TodoList } from "@/types/todo";
import type { ArknightsCharInfo } from "@/types/arknights";
import type { ArknightsBuilding, ArknightsRecruitSlot } from "@/types/arknights";
import type { DomainData } from "@/components/cards/domain-info/domain-shared";
import rawSnapshot from "./guide-snapshot.json";

/**
 * 蒙版引导的内置离线快照。
 *
 * 由 `scripts/export-guide-snapshot.py` 从真实本地缓存导出并脱敏，图片全部落在
 * `public/assets/guide-snapshot/` 本地目录（`/assets/guide-snapshot/...`），运行时
 * 不访问任何远程 API、不下载远程图片、不写配置。
 */

export interface GuideCharacter {
  id: string;
  wikiItemId: string;
  name: string;
  rarity: number;
  rarityKey: string;
  professionKey: string;
  professionName: string;
  propertyKey: string;
  propertyName: string;
  weaponType: string;
  avatar: string;
  avatarRt: string;
  illustration: string;
  illustrationWidth: number;
  illustrationHeight: number;
  tags: string[];
  level: number;
  evolvePhase: number;
  potentialLevel: number;
  skillLevels: number[];
  maxSkillLevels: number[];
  weaponName: string;
  weaponLevel: number;
  buildProgress: number;
}

export interface GuideCalendarEntry {
  awardId: string;
  available: boolean;
  done: boolean;
  count: number;
}

export interface GuideResourceInfo {
  id: string;
  count: number;
  name: string;
  icon: string;
}

/** 与 `cards/attendance` 的 `AttendanceData` 结构兼容，可直接喂给真实 `AttendanceRewards`。 */
export interface GuideAttendanceData {
  currentTs: string;
  calendar: GuideCalendarEntry[];
  first: GuideCalendarEntry[];
  resourceInfoMap: Record<string, GuideResourceInfo>;
  hasToday: boolean;
  todayIndex: number | null;
  tomorrowIndex: number | null;
}

export interface GuideArknightsInfo {
  roleId: string;
  currentTs: number;
  status: {
    name: string;
    uid: string;
    level: number;
    ap: { current: number; max: number };
    charCnt: number;
    skinCnt: number;
    mainStageProgress: string;
    secretary?: { charId?: string; skinId?: string } | null;
  };
  avatarUrl: string;
  recruit: ArknightsRecruitSlot[];
  building: ArknightsBuilding;
  charInfoMap: Record<string, ArknightsCharInfo>;
  avatars: Record<string, string>;
  stageInfoMap: Record<string, { code?: string; name?: string }>;
  activity: Array<{
    actId: string;
    actReplicaId?: string;
    zones: Array<{ clearedStage: number; totalStage: number }>;
  }>;
  activityInfoMap: Record<
    string,
    { id?: string; name: string; type?: string; startTime?: number; picUrl?: string }
  >;
  campaign: { records: Array<{ campaignId: string; maxKills: number }> };
  campaignInfoMap: Record<string, { name: string; picUrl?: string; campaignZoneId?: string }>;
  campaignZoneInfoMap: Record<string, { name: string }>;
  rogue: {
    records: Array<{
      rogueId: string;
      bank?: { current: number; record: number };
      medal?: { current: number; total: number };
      relicCnt?: number;
    }>;
  };
  rogueInfoMap: Record<string, { name: string; sort: number; picUrl?: string }>;
  tower: { records: Array<{ towerId: string; best?: number }> };
  towerInfoMap: Record<string, { name: string; subName?: string; picUrl?: string }>;
  sandbox: Array<{
    id: string;
    name?: string;
    baseLv?: number;
    fixRift?: number[];
    maxDay?: number;
    subQuest?: Array<{ done?: boolean }>;
  }>;
  bossRush: Array<{
    id: string;
    picUrl?: string;
    record?: { difficulty?: string | number; played?: boolean };
  }>;
}

export interface GuideGachaDataset {
  roleId: string;
  game: GameId;
  lastSyncTime: number;
  pools: Record<string, GachaPoolInfo>;
  records: GachaRecord[];
  weaponPools: Record<string, GachaPoolInfo>;
  weaponRecords: GachaRecord[];
}

export interface GuideLauncherGameData {
  backgroundUrl: string;
  banners: Array<{ imageUrl: string; width: number; height: number; jumpUrl: string }>;
  categories: Array<{ name: string; items: Array<{ title: string; date: string }> }>;
  sidebars: string[];
  playtimeSeconds: number;
}

export interface GuideSnapshot {
  meta: {
    version: number;
    capturedAt: string;
    capturedAtMs: number;
  };
  preferences: {
    themeMode: string;
    themeColor: string;
    themeColorLabel: string;
    closeAction: string;
    refreshOnSwitch: boolean;
    lazyLoadEnabled: boolean;
    wikiDetailPreload: boolean;
    glassClarity: number;
    updateChannel: string;
  };
  selectedAccountId: string;
  accounts: Array<{
    id: string;
    avatar: string;
    nickname: string;
    level: number;
    server: string;
    status: "online";
    userId: string;
    serverId: string;
    game: GameId;
    u8Authorized: boolean;
  }>;
  sklandAccounts: Array<{
    userId: string;
    nickname: string;
    avatar: string;
    gameRoleCount: number;
  }>;
  accountGroups: Array<{
    userId: string;
    nickname: string;
    avatar: string;
    roles: Array<{
      roleId: string;
      nickname: string;
      level: number;
      serverId: string;
      game: GameId;
      avatarUrl: string;
      u8Authorized: boolean;
    }>;
    unboundRoles: Array<{
      roleId: string;
      nickname: string;
      level: number;
      serverId: string;
      game: GameId;
      avatarUrl: string;
      u8Authorized: boolean;
    }>;
  }>;
  dashboard: {
    tabs: DashboardTab[];
    activeTabId: string;
  };
  endfield: {
    base: {
      name: string;
      level: number;
      worldLevel?: number;
      charNum?: number;
      weaponNum?: number;
      docNum?: number;
      roleId: string;
      createTime: string;
      avatarUrl: string;
      mainMission: { description: string };
    };
    progress: {
      curStamina: number;
      maxStamina: number;
      dailyActivation: number;
      maxDailyActivation: number;
      weeklyScore: number;
      weeklyTotal: number;
      bpCurLevel: number;
      bpMaxLevel: number;
    };
    chars: GuideCharacter[];
    /** 引导 Dashboard 展示卡专用补充干员（非账号已拥有，不并入 `chars` 真实持有列表） */
    showcaseChars?: GuideCharacter[];
    medals: AchieveMedal[];
    displayMedals: AchieveMedal[];
    domains: DomainData[];
    spaceShipRooms: Array<{
      type: number;
      level: number;
      chars: Array<{
        charId: string;
        name: string;
        avatar: string;
        physicalStrength: number;
        favorability: number;
      }>;
    }>;
  };
  arknights: {
    byRoleId: Record<string, GuideArknightsInfo>;
    recruitmentRoleId: string;
    buildingRoleId: string;
    gameDataRoleId: string;
  };
  attendance: {
    byRoleId: Record<string, GuideAttendanceData>;
    roleIds: string[];
    defaultRoleId: string;
    autoSignRoleIds: string[];
  };
  gacha: {
    byRoleId: Record<string, GuideGachaDataset>;
    roleIds: string[];
    defaultRoleId: string;
    sixStarAvatars: Record<string, string>;
  };
  todo: {
    lists: TodoList[];
    templateIds: string[];
  };
  launcher: {
    endfield: GuideLauncherGameData;
    arknights: GuideLauncherGameData;
  };
}

export const guideSnapshot = rawSnapshot as unknown as GuideSnapshot;

// 模块级固定引用：避免引导期间侧栏多次调用返回新数组触发无意义的重渲染。
const GUIDE_ACCOUNTS: Account[] = guideSnapshot.accounts.map((a) => ({
  id: a.id,
  avatar: a.avatar,
  nickname: a.nickname,
  level: a.level,
  server: a.server,
  status: "online",
  userId: a.userId,
  serverId: a.serverId,
  game: a.game,
}));

const GUIDE_SKLAND_ACCOUNTS: SklandAccount[] = guideSnapshot.sklandAccounts.map((a) => ({
  userId: a.userId,
  nickname: a.nickname,
  avatar: a.avatar,
  gameRoleCount: a.gameRoleCount,
}));

const GUIDE_TABS: DashboardTab[] = guideSnapshot.dashboard.tabs.map((t) => ({
  ...t,
  tags: [...t.tags],
  cards: [],
}));

export function getGuideAccounts(): Account[] {
  return GUIDE_ACCOUNTS;
}

export function getGuideSklandAccounts(): SklandAccount[] {
  return GUIDE_SKLAND_ACCOUNTS;
}

export function getGuideSelectedAccountId(): string {
  return guideSnapshot.selectedAccountId || GUIDE_ACCOUNTS[0]?.id || "";
}

export function getGuideAllTabs(): DashboardTab[] {
  return GUIDE_TABS;
}

export function getGuideActiveTabId(): string {
  return guideSnapshot.dashboard.activeTabId || GUIDE_TABS[0]?.id || "";
}

export function getGuideRole(roleId: string | null | undefined) {
  if (!roleId) return undefined;
  return guideSnapshot.accounts.find((a) => a.id === roleId);
}
