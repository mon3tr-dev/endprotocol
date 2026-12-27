import { lazy, useEffect, useRef, useState } from "react";
import { Route, Routes, useLocation, useNavigate } from "react-router-dom";

import DashboardLayout from "@/layouts/dashboard";
import OobeFlow from "@/components/oobe-flow";
import AppGuide from "@/components/app-guide";
import { getConfig, setConfig } from "@/utils/configService";
import { OOBE_REPLAY_EVENT } from "@/utils/oobe";
import { checkAndNotify } from "@/utils/updateService";
import { ensureTodoLoaded } from "@/stores/todoStore";
import { setGuidePreviewActive } from "@/stores/guidePreview";
import PluginPageHost from "@/components/plugin-page-host";
import { getPluginPageByPath, usePluginPages } from "@/plugins/registry";

const DashboardPage = lazy(() => import("@/pages/dashboard"));
const SettingsPage = lazy(() => import("@/pages/settings"));
const DeveloperPage = lazy(() => import("@/pages/developer"));
const AccountPage = lazy(() => import("@/pages/account"));
const CharactersPage = lazy(() => import("@/pages/characters"));
const MedalsPage = lazy(() => import("@/pages/medals"));
const AttendancePage = lazy(() => import("@/pages/attendance"));
const GachaRecordsPage = lazy(() => import("@/pages/gacha-records"));
const TodoPage = lazy(() => import("@/pages/todo"));
const DomainPage = lazy(() => import("@/pages/domain"));
const SpaceshipPage = lazy(() => import("@/pages/spaceship"));
const RecruitmentPage = lazy(() => import("@/pages/recruitment"));
const BuildingPage = lazy(() => import("@/pages/building"));
const GameDataPage = lazy(() => import("@/pages/game-data"));
const PluginsPage = lazy(() => import("@/pages/plugins"));

const ROUTES = [
  "/",
  "/settings",
  "/account",
  "/characters",
  "/medals",
  "/attendance",
  "/gacha",
  "/todo",
  "/domain",
  "/spaceship",
  "/recruitment",
  "/building",
  "/game-data",
  "/developer",
  "/plugins",
];

function RouteRestore() {
  const location = useLocation();
  const navigate = useNavigate();
  const restored = useRef(false);

  useEffect(() => {
    getConfig<string>("last_route").then((savedPath) => {
      restored.current = true;
      const restorable =
        savedPath &&
        (ROUTES.includes(savedPath) || Boolean(getPluginPageByPath(savedPath)));
      if (restorable && savedPath !== location.pathname) {
        navigate(savedPath, { replace: true });
      }
    });
  }, []);

  useEffect(() => {
    if (restored.current) {
      setConfig("last_route", location.pathname);
    }
  }, [location.pathname]);

  return null;
}

function UpdateChecker() {
  const notified = useRef(false);

  useEffect(() => {
    if (notified.current) return;
    notified.current = true;
    checkAndNotify();
  }, []);

  return null;
}

export interface AppProps {
  /** 首次启动（尚未完成 OOBE）时先渲染引导流程，完成后再挂载主界面。 */
  needsOobe?: boolean;
  /** 尚未看过主界面蒙版引导：进入主界面时立即启用示例数据预览。 */
  needsGuide?: boolean;
}

/** 未匹配路由（含已卸载插件的页面）统一回退到仪表板。 */
function UnknownRouteFallback() {
  const navigate = useNavigate();
  useEffect(() => {
    navigate("/", { replace: true });
  }, [navigate]);
  return null;
}

function App({ needsOobe = false, needsGuide = false }: AppProps) {
  const [showOobe, setShowOobe] = useState(needsOobe);
  const pluginPages = usePluginPages();

  const handleOobeComplete = () => {
    if (needsGuide) setGuidePreviewActive(true);
    setShowOobe(false);
  };

  useEffect(() => {
    if (!showOobe) void ensureTodoLoaded();
  }, [showOobe]);

  useEffect(() => {
    const handleReplayOobe = () => setShowOobe(true);
    window.addEventListener(OOBE_REPLAY_EVENT, handleReplayOobe);
    return () => window.removeEventListener(OOBE_REPLAY_EVENT, handleReplayOobe);
  }, []);

  if (showOobe) {
    return <OobeFlow onComplete={handleOobeComplete} />;
  }

  return (
    <>
      <RouteRestore />
      <UpdateChecker />
      <AppGuide />
      <Routes>
        <Route
          element={
            <DashboardLayout>
              <DashboardPage />
            </DashboardLayout>
          }
          path="/"
        />
        <Route
          element={
            <DashboardLayout>
              <SettingsPage />
            </DashboardLayout>
          }
          path="/settings"
        />
        <Route
          element={
            <DashboardLayout>
              <AccountPage />
            </DashboardLayout>
          }
          path="/account"
        />
        <Route
          element={
            <DashboardLayout>
              <CharactersPage />
            </DashboardLayout>
          }
          path="/characters"
        />
        <Route
          element={
            <DashboardLayout>
              <MedalsPage />
            </DashboardLayout>
          }
          path="/medals"
        />
        <Route
          element={
            <DashboardLayout>
              <AttendancePage />
            </DashboardLayout>
          }
          path="/attendance"
        />
        <Route
          element={
            <DashboardLayout>
              <GachaRecordsPage />
            </DashboardLayout>
          }
          path="/gacha"
        />
        <Route
          element={
            <DashboardLayout>
              <TodoPage />
            </DashboardLayout>
          }
          path="/todo"
        />
        <Route
          element={
            <DashboardLayout>
              <DomainPage />
            </DashboardLayout>
          }
          path="/domain"
        />
        <Route
          element={
            <DashboardLayout>
              <SpaceshipPage />
            </DashboardLayout>
          }
          path="/spaceship"
        />
        <Route
          element={
            <DashboardLayout>
              <RecruitmentPage />
            </DashboardLayout>
          }
          path="/recruitment"
        />
        <Route
          element={
            <DashboardLayout>
              <BuildingPage />
            </DashboardLayout>
          }
          path="/building"
        />
        <Route
          element={
            <DashboardLayout>
              <GameDataPage />
            </DashboardLayout>
          }
          path="/game-data"
        />
        <Route
          element={
            <DashboardLayout>
              <DeveloperPage />
            </DashboardLayout>
          }
          path="/developer"
        />
        <Route
          element={
            <DashboardLayout>
              <PluginsPage />
            </DashboardLayout>
          }
          path="/plugins"
        />
        {/* 插件贡献的数据栏目页面（动态路由，热插拔即时生效） */}
        {pluginPages.map((page) => (
          <Route
            key={page.navKey}
            path={page.path}
            element={
              <DashboardLayout>
                <PluginPageHost navKey={page.navKey} />
              </DashboardLayout>
            }
          />
        ))}
        <Route path="*" element={<UnknownRouteFallback />} />
      </Routes>
    </>
  );
}

export default App;
