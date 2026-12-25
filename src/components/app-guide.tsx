import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import {
  MaskGuide,
  type MaskGuidePlacement,
} from "@/components/ui/mask-guide";
import {
  AccountIcon,
  BookmarkIcon,
  CalendarIcon,
  ChartIcon,
  ClockIcon,
  ComputerIcon,
  FactoryIcon,
  GamepadIcon,
  GachaIcon,
  HeartIcon,
  HomeIcon,
  MapIcon,
  MedalIcon,
  SatelliteIcon,
  SettingsIcon,
  UsersIcon,
} from "@/components/icons";
import { isNarrowLayout, isWindowsPlatform } from "@/utils/platform";
import {
  completeOobeGuide,
  isOobeGuideCompleted,
  OOBE_GUIDE_REPLAY_EVENT,
} from "@/utils/oobe";
import {
  getLauncherMode,
  setLauncherMode,
  type LauncherViewMode,
} from "@/stores/launcherMode";
import { setGuidePreviewActive } from "@/stores/guidePreview";
import logger from "@/utils/logger";

type GuideStepId =
  | "navigation"
  | "dashboard"
  | "characters"
  | "medals"
  | "attendance"
  | "gacha"
  | "todo"
  | "domain"
  | "spaceship"
  | "recruitment"
  | "building"
  | "gamedata"
  | "account"
  | "settings"
  | "view"
  | "launcher"
  | "community";

interface GuideSpec {
  id: GuideStepId;
  selector: string;
  route?: string;
  mode?: LauncherViewMode;
  windowsOnly?: boolean;
  placement?: MaskGuidePlacement;
}

const PAGE_SELECTOR = '[data-guide="page-content"]';
const PAGE_PLACEMENT: MaskGuidePlacement = "bottom-right";

const DATA_SPECS: GuideSpec[] = [
  { id: "dashboard", selector: PAGE_SELECTOR, route: "/", placement: PAGE_PLACEMENT },
  { id: "characters", selector: PAGE_SELECTOR, route: "/characters", placement: PAGE_PLACEMENT },
  { id: "medals", selector: PAGE_SELECTOR, route: "/medals", placement: PAGE_PLACEMENT },
  { id: "attendance", selector: PAGE_SELECTOR, route: "/attendance", placement: PAGE_PLACEMENT },
  { id: "gacha", selector: PAGE_SELECTOR, route: "/gacha", placement: PAGE_PLACEMENT },
  { id: "todo", selector: PAGE_SELECTOR, route: "/todo", placement: PAGE_PLACEMENT },
  { id: "domain", selector: PAGE_SELECTOR, route: "/domain", placement: PAGE_PLACEMENT },
  { id: "spaceship", selector: PAGE_SELECTOR, route: "/spaceship", placement: PAGE_PLACEMENT },
  { id: "recruitment", selector: PAGE_SELECTOR, route: "/recruitment", placement: PAGE_PLACEMENT },
  { id: "building", selector: PAGE_SELECTOR, route: "/building", placement: PAGE_PLACEMENT },
  { id: "gamedata", selector: PAGE_SELECTOR, route: "/game-data", placement: PAGE_PLACEMENT },
  { id: "account", selector: PAGE_SELECTOR, route: "/account", placement: PAGE_PLACEMENT },
  { id: "settings", selector: PAGE_SELECTOR, route: "/settings", placement: PAGE_PLACEMENT },
];

const WIDE_SPECS: GuideSpec[] = [
  {
    id: "navigation",
    selector: '[data-guide="sidebar"]',
    route: "/",
    mode: "data",
    placement: "right",
  },
  ...DATA_SPECS.map((spec) => ({ ...spec, mode: "data" as const })),
  {
    id: "view",
    selector: '[data-guide="view-switch"]',
    route: "/",
    mode: "data",
    placement: "bottom",
  },
  {
    id: "launcher",
    selector: PAGE_SELECTOR,
    mode: "game",
    windowsOnly: true,
    placement: "top-left",
  },
  {
    id: "community",
    selector: '[data-guide="community-feed"]',
    mode: "skland",
    placement: "bottom-right",
  },
];

const NARROW_SPECS: GuideSpec[] = [
  {
    id: "navigation",
    selector: '[data-guide="mobile-nav"]',
    route: "/",
    mode: "data",
    placement: "top",
  },
  ...DATA_SPECS.map((spec) => ({ ...spec, mode: "data" as const })),
];

function buildSpecs(): GuideSpec[] {
  const base = isNarrowLayout() ? NARROW_SPECS : WIDE_SPECS;
  return base.filter((spec) => !spec.windowsOnly || isWindowsPlatform());
}

function findVisibleElement(selector: string): HTMLElement | null {
  const nodes = document.querySelectorAll(selector);
  for (const node of Array.from(nodes)) {
    if (!(node instanceof HTMLElement)) continue;
    const rect = node.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) continue;
    const style = window.getComputedStyle(node);
    if (style.display === "none" || style.visibility === "hidden") continue;
    return node;
  }
  return null;
}

export default function AppGuide() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const location = useLocation();
  const locationRef = useRef(location.pathname);
  locationRef.current = location.pathname;

  const [specs, setSpecs] = useState<GuideSpec[] | null>(null);
  const [index, setIndex] = useState(0);
  const originalRef = useRef<{ route: string; mode: LauncherViewMode } | null>(null);
  const previewOwnedRef = useRef(false);

  useEffect(() => {
    let cancelled = false;

    const init = async () => {
      let completed = false;
      try {
        completed = await isOobeGuideCompleted();
      } catch (error) {
        logger.warn("Failed to check OOBE guide state", error, "OOBE");
      }
      if (cancelled) return;
      if (completed) {
        setGuidePreviewActive(false);
        return;
      }
      const nextSpecs = buildSpecs();
      if (nextSpecs.length === 0) {
        setGuidePreviewActive(false);
        return;
      }
      previewOwnedRef.current = true;
      setGuidePreviewActive(true);
      setIndex(0);
      setSpecs(nextSpecs);
    };

    void init();

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const handleReplay = () => {
      const nextSpecs = buildSpecs();
      if (nextSpecs.length === 0) return;
      previewOwnedRef.current = true;
      setGuidePreviewActive(true);
      setIndex(0);
      setSpecs(nextSpecs);
    };
    window.addEventListener(OOBE_GUIDE_REPLAY_EVENT, handleReplay);
    return () => window.removeEventListener(OOBE_GUIDE_REPLAY_EVENT, handleReplay);
  }, []);

  useEffect(() => {
    if (!specs || specs.length === 0) return;
    const spec = specs[Math.min(index, specs.length - 1)];
    if (!originalRef.current) {
      originalRef.current = {
        route: locationRef.current,
        mode: getLauncherMode(),
      };
    }
    const desiredMode = spec.mode ?? "data";
    if (getLauncherMode() !== desiredMode) {
      setLauncherMode(desiredMode);
    }
    if (spec.route && locationRef.current !== spec.route) {
      navigate(spec.route, { replace: true });
    }
  }, [specs, index, navigate]);

  useEffect(() => {
    return () => {
      if (!previewOwnedRef.current) return;
      previewOwnedRef.current = false;
      setGuidePreviewActive(false);
    };
  }, []);

  const closeGuide = useCallback(() => {
    setSpecs(null);
    const original = originalRef.current;
    originalRef.current = null;
    if (original) {
      if (getLauncherMode() !== original.mode) {
        setLauncherMode(original.mode);
      }
      if (locationRef.current !== original.route) {
        navigate(original.route, { replace: true });
      }
    }
    previewOwnedRef.current = false;
    setGuidePreviewActive(false);
    void completeOobeGuide().catch((error) => {
      logger.warn("Failed to persist OOBE guide completion", error, "OOBE");
    });
  }, [navigate]);

  const handleNext = useCallback(() => {
    setIndex((current) => {
      if (!specs || current >= specs.length - 1) {
        return current;
      }
      return current + 1;
    });
  }, [specs]);

  if (!specs || specs.length === 0) return null;

  const isLast = index >= specs.length - 1;
  const spec = specs[Math.min(index, specs.length - 1)];
  const icons: Record<GuideStepId, ReactNode> = {
    navigation: <HomeIcon size={14} />,
    dashboard: <HomeIcon size={14} />,
    characters: <UsersIcon size={14} />,
    medals: <MedalIcon size={14} />,
    attendance: <CalendarIcon size={14} />,
    gacha: <GachaIcon size={14} />,
    todo: <BookmarkIcon size={14} />,
    domain: <MapIcon size={14} />,
    spaceship: <SatelliteIcon size={14} />,
    recruitment: <ClockIcon size={14} />,
    building: <FactoryIcon size={14} />,
    gamedata: <ChartIcon size={14} />,
    account: <AccountIcon size={14} />,
    settings: <SettingsIcon size={14} />,
    view: <ComputerIcon size={14} />,
    launcher: <GamepadIcon size={14} />,
    community: <HeartIcon size={14} />,
  };

  return (
    <MaskGuide
      step={{
        id: spec.id,
        target: () => findVisibleElement(spec.selector),
        icon: icons[spec.id],
        title: t(`oobe.guide.steps.${spec.id}.title`),
        description: t(`oobe.guide.steps.${spec.id}.desc`),
        placement: spec.placement,
      }}
      index={index}
      total={specs.length}
      labels={{
        stepOf: t("oobe.guide.step_of", { current: index + 1, total: specs.length }),
        skip: t("oobe.guide.skip"),
        back: t("oobe.guide.back"),
        next: t("oobe.guide.next"),
        done: t("oobe.guide.done"),
      }}
      onBack={index > 0 ? () => setIndex((current) => Math.max(0, current - 1)) : undefined}
      onNext={isLast ? closeGuide : handleNext}
      onSkip={closeGuide}
    />
  );
}
