import { lazy, useEffect, useRef, useState } from "react";
import { Route, Routes, useLocation, useNavigate } from "react-router-dom";

import DashboardLayout from "@/layouts/dashboard";
import FullscreenLayout from "@/layouts/fullscreen";
import OobeFlow from "@/components/oobe-flow";
import AppGuide from "@/components/app-guide";
import { getConfig, setConfig } from "@/utils/configService";
import { OOBE_REPLAY_EVENT } from "@/utils/oobe";
import { checkAndNotify } from "@/utils/updateService";
import { ensureTodoLoaded } from "@/stores/todoStore";
import { setGuidePreviewActive } from "@/stores/guidePreview";
import PluginPageHost from "@/components/plugin-page-host";
import { getPluginPageByPath, usePluginPages } from "@/plugins/registry";
import {
  broadcastSandboxLocale,
  broadcastSandboxTheme,
  syncSandboxRoute,
} from "@/plugins/sandbox/host";
import i18n from "@/i18n";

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
const MarketplacePage = lazy(() => import("@/pages/marketplace"));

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
  "/marketplace",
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

/** 将宿主的路由、主题与语言状态同步给所有插件沙箱 iframe。 */
function SandboxHostSync() {
  const location = useLocation();
  const navigate = useNavigate();

  useEffect(() => {
    syncSandboxRoute({
      pathname: location.pathname,
      search: location.search,
      params: {},
    });
  }, [location.pathname, location.search]);

  useEffect(() => {
    const onNavigate = (event: Event) => {
      const to = (event as CustomEvent<{ to?: string }>).detail?.to;
      if (typeof to === "string" && to) navigate(to);
    };
    window.addEventListener("ep-sandbox-navigate", onNavigate);
    return () => window.removeEventListener("ep-sandbox-navigate", onNavigate);
  }, [navigate]);

  useEffect(() => {
    const syncTheme = () =>
      broadcastSandboxTheme(document.documentElement.classList.contains("dark"));
    syncTheme();
    const observer = new MutationObserver(syncTheme);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class"],
    });
    const onLanguage = () => broadcastSandboxLocale(i18n.language);
    i18n.on("languageChanged", onLanguage);
    return () => {
      observer.disconnect();
      i18n.off("languageChanged", onLanguage);
    };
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
      <SandboxHostSync />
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
        <Route
          element={
            <FullscreenLayout frostSidebarWidth="16rem">
              <MarketplacePage />
            </FullscreenLayout>
          }
          path="/marketplace"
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
