import type { LauncherGame } from "@/stores/launcherGame";
import GuideDashboard from "@/components/guide-sample/dashboard";
import GuideCharacters from "@/components/guide-sample/characters";
import GuideMedals from "@/components/guide-sample/medals";
import GuideAttendance from "@/components/guide-sample/attendance";
import GuideGacha from "@/components/guide-sample/gacha";
import GuideTodo from "@/components/guide-sample/todo";
import GuideDomain from "@/components/guide-sample/domain";
import GuideSpaceship from "@/components/guide-sample/spaceship";
import GuideRecruitment from "@/components/guide-sample/recruitment";
import GuideBuilding from "@/components/guide-sample/building";
import GuideGameData from "@/components/guide-sample/game-data";
import GuideAccount from "@/components/guide-sample/account";
import GuideSettings from "@/components/guide-sample/settings";
import GuideGame from "@/components/guide-sample/game";
import GuideCommunity from "@/components/guide-sample/community";

export interface GuideSamplePageProps {
  mode?: "data" | "game" | "skland";
  pathname?: string;
  game?: LauncherGame;
}

/**
 * 蒙版引导期间的静态示例页入口。
 *
 * 只按模式 / 路由分发到 `components/guide-sample/` 下的纯展示模板：
 * 数据全部来自 `data/guideSnapshot`（本地缓存离线导出）与 `public/assets/guide-snapshot/`
 * 本地图片，模板自身不发起 IPC / 网络请求、不写配置、不轮询倒计时。
 */
export default function GuideSamplePage({
  mode = "data",
  pathname = "/",
  game = "endfield",
}: GuideSamplePageProps) {
  if (mode === "game") return <GuideGame game={game} />;
  if (mode === "skland") return <GuideCommunity />;

  switch (pathname) {
    case "/characters":
      return <GuideCharacters />;
    case "/medals":
      return <GuideMedals />;
    case "/attendance":
      return <GuideAttendance />;
    case "/gacha":
      return <GuideGacha />;
    case "/todo":
      return <GuideTodo />;
    case "/domain":
      return <GuideDomain />;
    case "/spaceship":
      return <GuideSpaceship />;
    case "/recruitment":
      return <GuideRecruitment />;
    case "/building":
      return <GuideBuilding />;
    case "/game-data":
      return <GuideGameData />;
    case "/account":
      return <GuideAccount />;
    case "/settings":
      return <GuideSettings />;
    case "/":
    default:
      return <GuideDashboard />;
  }
}
