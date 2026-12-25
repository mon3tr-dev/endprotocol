import { useMemo, useState } from "react";
import { guideSnapshot, getGuideAccounts } from "@/data/guideSnapshot";
import type { Account } from "@/utils/accountService";
import { AccountInfoCardView } from "@/components/cards/account-info";
import {
  AccountProgressCardView,
  type ProgressData,
} from "@/components/cards/account-progress";
import { AttendanceCardView } from "@/components/cards/attendance";
import { CharacterListCardView } from "@/components/cards/character-list";
import { SpaceshipCardView } from "@/components/cards/spaceship";
import { TodoCardView } from "@/components/cards/todo";
import {
  getMoodPercent,
  getTrustPercent,
  getTrustLevel,
  type SpaceShipRoom,
  type SpaceShipRoomChar,
  type StationedCharView,
} from "@/components/cards/spaceship/spaceship-shared";
import type { CharacterItem } from "@/types/charDetail";
import type { TodoList } from "@/types/todo";
import { CardIcon } from "@/components/icons";
import { GlassButton } from "@/components/ui/glass";
import { GuideMarker, GUIDE_NOW_MS } from "./shared";
import { useTranslation } from "react-i18next";

/**
 * 卡片在真实 CardContainer（GRID_SIZE = 100）中的原生网格尺寸。
 * 全部取自各卡片 *.meta.json 的 defaultSize，不擅自放大签到等紧凑卡片。
 */
const GRID_SIZE = 100;

interface NativeSlot {
  x: number;
  y: number;
  w: number;
  h: number;
}

// 11 列（1100px）× 5 行（500px），全部 defaultSize 严丝合缝拼满，无重叠、无空洞：
// - x=0..4：账户信息(4×2) + 干员列表(4×3)
// - x=4..8：账户进度(4×2) + 帝江号(4×3)
// - x=8..11：签到(3×1) + 待办(3×4)
const SLOTS = {
  accountInfo: { x: 0, y: 0, w: 4, h: 2 },
  characterList: { x: 0, y: 2, w: 4, h: 3 },
  accountProgress: { x: 4, y: 0, w: 4, h: 2 },
  spaceship: { x: 4, y: 2, w: 4, h: 3 },
  attendance: { x: 8, y: 0, w: 3, h: 1 },
  todo: { x: 8, y: 1, w: 3, h: 4 },
} satisfies Record<string, NativeSlot>;

function slotStyle(slot: NativeSlot): React.CSSProperties {
  return {
    left: slot.x * GRID_SIZE + 1,
    top: slot.y * GRID_SIZE + 1,
    width: slot.w * GRID_SIZE - 2,
    height: slot.h * GRID_SIZE - 2,
    position: "absolute",
  };
}

function toCharacterItem(c: (typeof guideSnapshot.endfield.chars)[number]): CharacterItem {
  return {
    id: c.id,
    level: c.level,
    evolvePhase: c.evolvePhase,
    potentialLevel: c.potentialLevel,
    wikiItemId: c.wikiItemId ? String(c.wikiItemId) : undefined,
    charData: {
      id: c.id,
      name: c.name,
      avatarSqUrl: c.avatar,
      avatarRtUrl: c.avatarRt,
      illustrationUrl: c.illustration,
      rarity: { key: c.rarityKey, value: String(c.rarity) },
      profession: { key: c.professionKey, value: c.professionName },
      property: { key: c.propertyKey, value: c.propertyName },
      weaponType: { key: c.weaponType, value: c.weaponType },
      skills: [],
      tags: c.tags ?? [],
      abilityTalents: [],
      combatTalents: [],
    },
  };
}

export default function DashboardGuideSample() {
  const { t } = useTranslation();
  const [todoDraft, setTodoDraft] = useState("");
  const noop = () => {};

  const accounts = useMemo(() => getGuideAccounts(), []);
  const endfieldAccount: Account | undefined =
    accounts.find((a) => a.id === guideSnapshot.endfield.base.roleId) ?? accounts[0];

  // 1. 账户信息（原生 AccountBaseInfo 结构）
  const baseInfo = {
    ...guideSnapshot.endfield.base,
    mainMission: guideSnapshot.endfield.base.mainMission
      ? { id: "", description: guideSnapshot.endfield.base.mainMission.description }
      : undefined,
  };

  // 2. 账户进度（原生 ProgressData 结构；用快照采集时刻计算 maxTs，固定 nowMs 不跳秒）
  const progress = guideSnapshot.endfield.progress;
  const stamina = progress.curStamina ?? 0;
  const maxStamina = progress.maxStamina ?? 0;
  const missingStamina = Math.max(0, maxStamina - stamina);
  const progressData: ProgressData = {
    variant: "endfield",
    dungeon: {
      curStamina: String(stamina),
      maxStamina: String(maxStamina),
      maxTs: String(Math.round(GUIDE_NOW_MS / 1000) + missingStamina * 432),
      refillInterval: 432,
    },
    bpSystem: {
      curLevel: progress.bpCurLevel ?? 0,
      maxLevel: progress.bpMaxLevel ?? 0,
    },
    dailyMission: {
      dailyActivation: progress.dailyActivation ?? 0,
      maxDailyActivation: progress.maxDailyActivation ?? 0,
    },
    weeklyMission: {
      score: progress.weeklyScore ?? 0,
      total: progress.weeklyTotal ?? 0,
    },
  };

  // 3. 每日签到（与签到页相同的快照默认角色）
  const attendanceRoleId = guideSnapshot.attendance.defaultRoleId;
  const attendanceData = guideSnapshot.attendance.byRoleId[attendanceRoleId] ?? null;
  const attendanceAccount =
    accounts.find((a) => a.id === attendanceRoleId) ?? null;
  const autoSignEnabled =
    guideSnapshot.attendance.autoSignRoleIds.includes(attendanceRoleId);

  // 4. 干员列表（固定展示：祀、庄方宜、洁尔佩塔；祀取快照展示卡专用补充数据，其余取自有干员）
  const characters = useMemo(() => {
    const pool = [
      ...guideSnapshot.endfield.chars,
      ...(guideSnapshot.endfield.showcaseChars ?? []),
    ];
    return ["祀", "庄方宜", "洁尔佩塔"]
      .map((name) => pool.find((c) => c.name === name))
      .filter((c): c is (typeof pool)[number] => Boolean(c))
      .map(toCharacterItem);
  }, []);

  // 5. 帝江号舱室（原生 SpaceShipRoom 结构 + 与原生一致的派驻干员解析）
  const sortedRooms = guideSnapshot.endfield.spaceShipRooms as unknown as SpaceShipRoom[];
  const resolveShipChar = (
    _shipCharId: string | undefined,
    roomChar: SpaceShipRoomChar,
  ): StationedCharView => {
    const extra = roomChar as SpaceShipRoomChar & { name?: string; avatar?: string };
    return {
      charId: roomChar.charId || "",
      name: extra.name || "",
      avatar: roomChar.avatarUrl || extra.avatar || "",
      moodPct: getMoodPercent(roomChar.physicalStrength),
      trustPct: getTrustPercent(roomChar.favorability),
      trustLevel: getTrustLevel(roomChar.favorability),
    };
  };

  // 6. 待办列表
  const todoList = guideSnapshot.todo.lists[0] as unknown as TodoList | undefined;
  const activeTab = guideSnapshot.dashboard.tabs[0];

  return (
    <div className="w-full space-y-3">
      {activeTab && (
        <div className="flex items-center gap-2 px-1">
          <GlassButton
            size="sm"
            variant="secondary"
            tabIndex={-1}
            startContent={<CardIcon iconKey={activeTab.icon || "chart"} size={14} />}
            className="lg-material border border-primary/40 text-primary-text pointer-events-none rounded-full"
          >
            {activeTab.name}
          </GlassButton>
        </div>
      )}

      {/* 与真实 CardContainer 一致的 100px 绝对定位网格：格子恒 1:1 不缩放，窄屏横向滚动 */}
      <div className="w-full overflow-x-auto overflow-y-visible scroll-touch pb-2">
        <div
          className="relative mx-auto"
          style={{ width: 11 * GRID_SIZE, height: 5 * GRID_SIZE }}
          aria-label={t("sidebar.dashboard")}
        >
          <div style={slotStyle(SLOTS.accountInfo)}>
            <AccountInfoCardView
              base={baseInfo}
              account={endfieldAccount}
              avatarSrc={endfieldAccount?.avatar || baseInfo.avatarUrl}
              onOpenAccountSelect={noop}
              onCopyUid={noop}
            />
          </div>

          <div style={slotStyle(SLOTS.characterList)}>
            <CharacterListCardView
              characters={characters}
              slotCount={3}
              gridCols={3}
              isEditMode={false}
              onOpenSelect={noop}
            />
          </div>

          <div style={slotStyle(SLOTS.accountProgress)}>
            <AccountProgressCardView
              data={progressData}
              account={endfieldAccount}
              nowMs={GUIDE_NOW_MS}
              onOpenAccountSelect={noop}
            />
          </div>

          <div style={slotStyle(SLOTS.spaceship)}>
            <SpaceshipCardView
              sortedRooms={sortedRooms}
              resolveChar={resolveShipChar}
              account={endfieldAccount}
              isEditMode={false}
              onOpenAccountSelect={noop}
              onOpenRoomDetail={noop}
            />
          </div>

          <div style={slotStyle(SLOTS.attendance)}>
            <AttendanceCardView
              selectedAccount={attendanceAccount}
              selectedRoleId={attendanceRoleId}
              attendanceData={attendanceData}
              attendanceState={attendanceData?.hasToday ? "signed" : "unsigned"}
              signPhase="idle"
              autoSignEnabled={autoSignEnabled}
              onOpenRewards={noop}
              onOpenSettings={noop}
              onSignIn={noop}
              onRefresh={noop}
            />
          </div>

          {todoList && (
            <div style={slotStyle(SLOTS.todo)}>
              <TodoCardView
                list={todoList}
                draft={todoDraft}
                undoVisible={false}
                onDraftChange={setTodoDraft}
                onAdd={() => setTodoDraft("")}
                onToggleItem={noop}
                onDeleteItem={noop}
                onOpenEdit={noop}
                onOpenPage={noop}
                onUndo={noop}
              />
            </div>
          )}
        </div>
      </div>

      <GuideMarker />
    </div>
  );
}
