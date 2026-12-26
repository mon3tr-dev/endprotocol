import { useMemo, useSyncExternalStore } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import {
  HomeIcon,
  CalendarIcon,
  GachaIcon,
  AccountIcon,
} from "@/components/icons";
import { GlobeIcon } from "@/components/ui/app-icon";
import { isNavVisible } from "@/config/gameSupport";
import {
  getLauncherMode,
  setLauncherMode,
  subscribeLauncherMode,
  type LauncherViewMode,
} from "@/stores/launcherMode";
import type { GameId } from "@/utils/accountService";
import {
  GlassPillIndicator,
  GlassPillItem,
} from "@/components/ui/glass-pill";

/**
 * 移动端**底部导航栏** —— 固定在视口底部的玻璃胶囊。
 *
 * ## 职责范围：只管导航，不再承载页面分类
 *
 * 早先为了「只有一条贴底胶囊」，这里也承载过抽卡页的分类项（页面把分类
 * 注册到共享 store，本组件读出来渲染）。但那样会让底部导航在某些页面
 * **整条消失**（分类占满时导航项没地方放），与「导航栏应当常驻」的预期冲突。
 *
 * 现在职责切开：
 * - **本组件**：只在视口底部渲染导航项，任何页面都常驻。
 * - **页面分类栏**：由页面自己渲染在其内容里（抽卡页放在工具行下方），
 *   用 `sticky` 在滚动时吸附 —— 见 `pages/gacha-records.tsx`。
 *
 * 两者材质与滑块动画仍然共用 `GlassPillIndicator` / `GlassPillItem`，
 * 观感一致，但定位互不影响。
 */
export interface MobileBottomNavProps {
  /** 当前账户的游戏（决定哪些入口可见） */
  game?: GameId | string | null;
}

interface NavEntry {
  key: string;
  /** 点击后应切换到的前台模式：森空岛 Feed 是 `skland` 前台，其余是 `data` 前台 */
  mode: LauncherViewMode;
  /** `mode === "data"` 时要导航到的路由；`skland` 前台不占用路由，为 null */
  path: string | null;
  labelKey: string;
  Icon: typeof HomeIcon;
}

/**
 * 底部常驻五格：**森空岛 Feed → 仪表盘 → 抽卡 → 签到 → 我的**。
 *
 * 森空岛 Feed 走 `launcherMode = "skland"` 整页前台而不是路由；因此在 `skland`
 * 前台里点其余四项时，必须同时把模式切回 `"data"` 再 `navigate`，否则布局层
 * 仍命中 SKLAND 分支，页面不会换。
 */
const PRIMARY_NAV: NavEntry[] = [
  {
    key: "skland_feed",
    mode: "skland",
    path: null,
    labelKey: "mobile_nav.feed",
    Icon: GlobeIcon,
  },
  {
    key: "dashboard",
    mode: "data",
    path: "/",
    labelKey: "mobile_nav.dashboard",
    Icon: HomeIcon,
  },
  { key: "gacha", mode: "data", path: "/gacha", labelKey: "mobile_nav.gacha", Icon: GachaIcon },
  {
    key: "attendance",
    mode: "data",
    path: "/attendance",
    labelKey: "mobile_nav.attendance",
    Icon: CalendarIcon,
  },
  { key: "me", mode: "data", path: "/account", labelKey: "mobile_nav.me", Icon: AccountIcon },
];

export function MobileBottomNav({ game }: MobileBottomNavProps) {
  const location = useLocation();
  const navigate = useNavigate();
  const { t } = useTranslation();
  const viewMode = useSyncExternalStore(
    subscribeLauncherMode,
    getLauncherMode,
    getLauncherMode,
  );

  const entries = useMemo(
    () => PRIMARY_NAV.filter((entry) => isNavVisible(entry.key, game)),
    [game],
  );

  const isActive = (entry: NavEntry) => {
    if (entry.mode === "skland") return viewMode === "skland";
    if (viewMode !== "data" || entry.path === null) return false;
    return entry.path === "/"
      ? location.pathname === "/"
      : location.pathname.startsWith(entry.path);
  };

  // 次级页面（如待办、设置、干员）不属于五个一级入口：不显示滑块，避免误高亮第一格。
  const activeIndex = entries.findIndex((entry) => isActive(entry));

  const handleSelect = (entry: NavEntry) => {
    if (entry.mode === "skland") {
      if (getLauncherMode() !== "skland") setLauncherMode("skland");
      return;
    }
    if (getLauncherMode() !== "data") setLauncherMode("data");
    if (entry.path !== null) navigate(entry.path);
  };

  return (
    <nav
      data-guide="mobile-nav"
      className="mobile-bottom-nav hidden narrow:block"
      aria-label={t("sidebar.title", "主导航")}
    >
      <div className="relative mx-auto flex h-[62px] items-stretch overflow-hidden rounded-full border border-separator/70 p-1.5 shadow-lg lg-control">
        {activeIndex >= 0 && entries.length > 0 ? (
          <GlassPillIndicator index={activeIndex} count={entries.length} />
        ) : null}
        {entries.map((entry) => {
          const Icon = entry.Icon;
          return (
            <GlassPillItem
              key={entry.key}
              active={isActive(entry)}
              ariaCurrent="page"
              onClick={() => handleSelect(entry)}
              className="flex-col gap-0.5"
            >
              <Icon className="h-[18px] w-[18px] shrink-0" />
              <span className="truncate text-[10px] leading-tight">
                {t(entry.labelKey)}
              </span>
            </GlassPillItem>
          );
        })}
      </div>
    </nav>
  );
}

/** 抽屉里的「账户」快捷入口图标（供抽屉头部使用）。 */
export const MobileAccountIcon = AccountIcon;
