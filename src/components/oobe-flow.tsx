import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { emit } from "@tauri-apps/api/event";
import { Check } from "lucide";
import { MorphIcon } from "morphicons/react";
import { cn } from "@/lib/utils";
import { GlassButton } from "@/components/ui/glass";
import { GlassSwitch } from "@/components/ui/switch";
import { SettingsDivider } from "@/components/ui/settings-row";
import { AccountAvatar } from "@/components/ui/account-avatar";
import { AccountNameLine } from "@/components/ui/game-badge";
import { GlassSpinner } from "@/components/ui/spinner";
import { GlobeIcon, ChevronRightIcon } from "@/components/ui/app-icon";
import {
  AccountIcon,
  CalendarIcon,
  CheckIcon,
  ChevronLeftIcon,
  ComputerIcon,
  GamepadIcon,
  HomeIcon,
  MoonIcon,
  PlusIcon,
  SettingsIcon,
  SunIcon,
} from "@/components/icons";
import AddAccountModal from "@/components/add-account-modal";
import { LanguageSwitch } from "@/components/language-switch";
import { TitlebarControls } from "@/components/custom-titlebar";
import { getAccounts, type Account } from "@/utils/accountService";
import { getConfig, setConfig } from "@/utils/configService";
import {
  getLauncherMode,
  hydrateLauncherMode,
  setLauncherMode,
  type LauncherViewMode,
} from "@/stores/launcherMode";
import { isMobileApp, isWindowsPlatform } from "@/utils/platform";
import { isTrayAvailable } from "@/utils/trayService";
import { completeOobe } from "@/utils/oobe";
import logger from "@/utils/logger";
import {
  DEFAULT_THEME_COLOR,
  PRESET_COLORS,
  applyThemeColor,
  applyThemeMode,
  type ThemeMode,
} from "@/utils/theme";

type StepKey = "welcome" | "appearance" | "account" | "preferences" | "done";
type CloseAction = "close" | "minimize_to_tray" | "ask";

interface StepMeta {
  key: StepKey;
  icon: ReactNode;
}

const STEPS: StepMeta[] = [
  { key: "welcome", icon: <HomeIcon size={18} /> },
  { key: "appearance", icon: <SunIcon size={18} /> },
  { key: "account", icon: <AccountIcon size={18} /> },
  { key: "preferences", icon: <SettingsIcon size={18} /> },
  { key: "done", icon: <CheckIcon size={18} /> },
];

function isCloseAction(value: unknown): value is CloseAction {
  return value === "close" || value === "minimize_to_tray" || value === "ask";
}

function dispatchThemeChange() {
  window.dispatchEvent(new CustomEvent("themeChange"));
}

export interface OobeFlowProps {
  onComplete: () => void;
}

export default function OobeFlow({ onComplete }: OobeFlowProps) {
  const { t, i18n } = useTranslation();
  const scrollRef = useRef<HTMLElement | null>(null);

  const [step, setStep] = useState(0);
  const [isFinishing, setIsFinishing] = useState(false);

  const [themeMode, setThemeMode] = useState<ThemeMode>("system");
  const [themeColor, setThemeColor] = useState(DEFAULT_THEME_COLOR);

  const [accounts, setAccounts] = useState<Account[]>([]);
  const [isAccountsLoading, setIsAccountsLoading] = useState(true);
  const [isLoginOpen, setIsLoginOpen] = useState(false);

  const supportsTray = !isMobileApp();
  const supportsLauncher = isWindowsPlatform();
  const [closeAction, setCloseAction] = useState<CloseAction>("ask");
  const [trayAvailable, setTrayAvailable] = useState(true);
  const [viewMode, setViewMode] = useState<LauncherViewMode>(() => getLauncherMode());
  const [refreshOnSwitch, setRefreshOnSwitch] = useState(false);

  const currentLanguage: "zh" | "en" = i18n.language?.startsWith("zh") ? "zh" : "en";
  const stepMeta = STEPS[step];
  const totalSteps = STEPS.length;
  const isFirst = step === 0;
  const isLast = step === totalSteps - 1;

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: 0 });
  }, [step]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const [savedMode, savedColor] = await Promise.all([
          getConfig<ThemeMode>("theme_mode"),
          getConfig<string>("theme_color"),
        ]);
        if (cancelled) return;
        setThemeMode(savedMode ?? "system");
        setThemeColor(savedColor ?? DEFAULT_THEME_COLOR);
      } catch (error) {
        logger.warn("Failed to load OOBE theme settings", error, "OOBE");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const loadAccounts = useCallback(async () => {
    setIsAccountsLoading(true);
    try {
      setAccounts(await getAccounts());
    } catch (error) {
      logger.warn("Failed to load accounts during OOBE", error, "OOBE");
    } finally {
      setIsAccountsLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAccounts();
  }, [loadAccounts]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const [savedClose, savedRefresh, tray, mode] = await Promise.all([
          getConfig<string>("close_action"),
          getConfig<boolean>("refresh_on_account_switch"),
          supportsTray ? isTrayAvailable() : Promise.resolve(false),
          hydrateLauncherMode(),
        ]);
        if (cancelled) return;
        setRefreshOnSwitch(savedRefresh === true);
        setViewMode(mode);
        setTrayAvailable(supportsTray ? tray : false);

        let nextClose: CloseAction = isCloseAction(savedClose) ? savedClose : "ask";
        if (nextClose === "minimize_to_tray" && (!supportsTray || !tray)) {
          nextClose = "close";
          if (supportsTray) {
            void setConfig("close_action", "close");
          }
        }
        setCloseAction(nextClose);
      } catch (error) {
        logger.warn("Failed to load OOBE preferences", error, "OOBE");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [supportsTray]);

  const goNext = useCallback(() => {
    setStep((current) => Math.min(current + 1, STEPS.length - 1));
  }, []);

  const goBack = useCallback(() => {
    setStep((current) => Math.max(current - 1, 0));
  }, []);

  const handleThemeModeChange = async (mode: ThemeMode) => {
    if (mode === themeMode) return;
    setThemeMode(mode);
    try {
      await setConfig("theme_mode", mode);
    } catch (error) {
      logger.warn("Failed to save theme mode during OOBE", error, "OOBE");
    }
    try {
      await emit("theme-changed", mode);
    } catch {
      // 非 Tauri 环境（浏览器预览）没有事件通道
    }

    const rootEl = document.getElementById("root");
    if (rootEl) {
      rootEl.style.transition = "opacity 0.16s ease";
      rootEl.style.opacity = "0";
      window.setTimeout(() => {
        applyThemeMode(mode);
        dispatchThemeChange();
        window.setTimeout(() => {
          rootEl.style.opacity = "1";
          rootEl.style.transition = "";
        }, 40);
      }, 170);
    } else {
      applyThemeMode(mode);
      dispatchThemeChange();
    }
  };

  const handleThemeColorChange = async (colorName: string) => {
    if (colorName === themeColor) return;
    const preset = PRESET_COLORS.find((color) => color.name === colorName);
    if (!preset) return;
    setThemeColor(colorName);
    applyThemeColor(preset.colors);
    try {
      await setConfig("theme_color", colorName);
    } catch (error) {
      logger.warn("Failed to save theme color during OOBE", error, "OOBE");
    }
    dispatchThemeChange();
  };

  const handleAccountAdded = useCallback(() => {
    setIsLoginOpen(false);
    void loadAccounts();
  }, [loadAccounts]);

  const handleCloseActionChange = (value: CloseAction) => {
    setCloseAction(value);
    void setConfig("close_action", value).catch((error) => {
      logger.warn("Failed to save close action during OOBE", error, "OOBE");
    });
  };

  const handleViewModeChange = (mode: LauncherViewMode) => {
    setViewMode(mode);
    setLauncherMode(mode);
  };

  const handleRefreshOnSwitchChange = (value: boolean) => {
    setRefreshOnSwitch(value);
    void setConfig("refresh_on_account_switch", value).catch((error) => {
      logger.warn("Failed to save refresh preference during OOBE", error, "OOBE");
    });
  };

  const handleFinish = async () => {
    if (isFinishing) return;
    setIsFinishing(true);
    try {
      await completeOobe();
    } catch (error) {
      logger.error("Failed to persist OOBE completion", error, "OOBE");
    }
    onComplete();
  };

  const modeOptions: Array<{ value: ThemeMode; label: string; icon: ReactNode }> = [
    { value: "light", label: t("settings.general.theme_light"), icon: <SunIcon size={16} /> },
    { value: "dark", label: t("settings.general.theme_dark"), icon: <MoonIcon size={16} /> },
    { value: "system", label: t("settings.general.theme_system"), icon: <ComputerIcon size={16} /> },
  ];

  const viewModeOptions: Array<{ value: LauncherViewMode; labelKey: string }> = [
    { value: "data", labelKey: "launcher.mode_data" },
    ...(supportsLauncher ? [{ value: "game" as const, labelKey: "launcher.mode_game" }] : []),
    { value: "skland", labelKey: "launcher.mode_skland" },
  ];

  const closeActionOptions: Array<{ value: CloseAction; labelKey: string }> = [
    { value: "close", labelKey: "settings.general.close_action_close" },
    ...(trayAvailable
      ? [{ value: "minimize_to_tray" as const, labelKey: "settings.general.close_action_minimize" }]
      : []),
    { value: "ask", labelKey: "settings.general.close_action_ask" },
  ];

  const pillClass = (selected: boolean) =>
    cn(
      "px-3 py-2 rounded-lg text-sm border transition-all shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50",
      selected
        ? "border-primary/50 bg-primary/10 text-primary-text font-medium"
        : "border-separator/40 text-muted lg-hoverable",
    );

  const renderWelcome = () => {
    const features = [
      {
        icon: <AccountIcon size={16} />,
        titleKey: "oobe.welcome.feature_accounts_title",
        descKey: "oobe.welcome.feature_accounts_desc",
      },
      {
        icon: <CalendarIcon size={16} />,
        titleKey: "oobe.welcome.feature_daily_title",
        descKey: "oobe.welcome.feature_daily_desc",
      },
      {
        icon: <GamepadIcon size={16} />,
        titleKey: "oobe.welcome.feature_launcher_title",
        descKey: "oobe.welcome.feature_launcher_desc",
      },
    ];

    return (
      <div>
        <div className="flex flex-col gap-3 rounded-xl border border-separator/60 bg-foreground/[0.02] px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <p className="font-medium text-foreground">{t("oobe.welcome.language_label")}</p>
            <p className="mt-0.5 text-sm text-muted">{t("oobe.welcome.language_desc")}</p>
          </div>
          <div className="shrink-0 self-start sm:self-center">
            <LanguageSwitch />
          </div>
        </div>

        <div className="mt-6">
          <p className="text-xs font-semibold uppercase tracking-widest text-muted">
            {t("oobe.welcome.feature_label")}
          </p>
          <div className="mt-2.5 grid grid-cols-1 gap-2.5 sm:grid-cols-3">
            {features.map((feature) => (
              <div
                key={feature.titleKey}
                className="rounded-xl border border-separator/60 bg-foreground/[0.02] p-3.5"
              >
                <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-primary/10 text-primary-text ring-1 ring-primary/20">
                  {feature.icon}
                </div>
                <p className="mt-2.5 text-sm font-medium text-foreground">{t(feature.titleKey)}</p>
                <p className="mt-1 text-xs leading-relaxed text-muted">{t(feature.descKey)}</p>
              </div>
            ))}
          </div>
        </div>
      </div>
    );
  };

  const renderAppearance = () => (
    <div className="space-y-5">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0 flex-1">
          <p className="font-medium text-foreground">{t("settings.appearance.theme_mode")}</p>
          <p className="mt-0.5 text-sm text-muted">{t("settings.appearance.theme_mode_desc")}</p>
        </div>
        <div className="self-start sm:self-center flex gap-1 p-1 rounded-xl lg-inset ring-1 ring-default-200/50">
          {modeOptions.map((option) => (
            <button
              key={option.value}
              type="button"
              onClick={() => void handleThemeModeChange(option.value)}
              aria-pressed={themeMode === option.value}
              className={cn(
                "flex items-center gap-1.5 px-3 py-1.5 min-h-9 rounded-lg text-sm font-medium transition-all duration-200 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50",
                themeMode === option.value
                  ? "bg-background text-foreground shadow-sm"
                  : "text-muted hover:text-foreground lg-hoverable",
              )}
            >
              {option.icon}
              <span className="hidden sm:inline">{option.label}</span>
            </button>
          ))}
        </div>
      </div>

      <SettingsDivider />

      <div>
        <p className="font-medium text-foreground">{t("settings.appearance.theme_color")}</p>
        <p className="mt-0.5 text-sm text-muted">{t("settings.appearance.theme_color_desc")}</p>
        <div className="mt-4 flex flex-wrap items-center gap-3">
          {PRESET_COLORS.map((color) => {
            const selected = themeColor === color.name;
            return (
              <button
                key={color.name}
                type="button"
                onClick={() => void handleThemeColorChange(color.name)}
                aria-label={color.label}
                aria-pressed={selected}
                title={color.label}
                className={cn(
                  "relative h-10 w-10 rounded-full transition-all duration-200 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50",
                  selected ? "ring-2 ring-offset-2 ring-offset-background scale-110" : "hover:scale-105",
                )}
                style={{
                  backgroundColor: color.colors[500],
                  ["--tw-ring-color" as string]: selected ? color.colors[500] : undefined,
                }}
              >
                {selected && (
                  <MorphIcon
                    icon={Check}
                    size={20}
                    className="absolute inset-0 m-auto drop-shadow-md"
                    color="white"
                    strokeWidth={2.5}
                  />
                )}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );

  const renderAccount = () => {
    if (isAccountsLoading) {
      return (
        <div className="flex min-h-[220px] flex-col items-center justify-center gap-3 text-sm text-muted">
          <GlassSpinner size="md" color="primary" />
          <span>{t("settings.account.loading")}</span>
        </div>
      );
    }

    if (accounts.length === 0) {
      return (
        <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-separator/70 px-4 py-8 text-center">
          <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-primary/10 text-primary-text ring-1 ring-primary/20">
            <AccountIcon size={22} />
          </div>
          <p className="mt-3 text-base font-medium text-foreground">
            {t("oobe.account.empty_title")}
          </p>
          <p className="mt-1 max-w-sm text-sm leading-relaxed text-muted">
            {t("oobe.account.empty_desc")}
          </p>
          <div className="mt-5 flex w-full flex-col gap-2 sm:w-auto sm:flex-row">
            <GlassButton
              variant="primary"
              onPress={() => setIsLoginOpen(true)}
              startContent={<PlusIcon size={16} />}
              className="w-full sm:w-auto"
            >
              {t("oobe.account.login")}
            </GlassButton>
            <GlassButton
              variant="secondary"
              onPress={goNext}
              className="w-full sm:w-auto"
            >
              {t("oobe.account.skip")}
            </GlassButton>
          </div>
        </div>
      );
    }

    return (
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm text-muted">
            {t("oobe.account.connected_count", { count: accounts.length })}
          </p>
          <GlassButton
            size="sm"
            variant="secondary"
            onPress={() => setIsLoginOpen(true)}
            startContent={<PlusIcon size={14} />}
          >
            {t("oobe.account.add_another")}
          </GlassButton>
        </div>
        <div className="max-h-64 space-y-2 overflow-y-auto scroll-touch pr-1">
          {accounts.map((account) => (
            <div
              key={account.id}
              className="flex items-center gap-3 rounded-xl border border-separator/60 bg-foreground/[0.02] px-3 py-2.5"
            >
              <AccountAvatar src={account.avatar} alt={account.nickname} size="sm" />
              <div className="min-w-0 flex-1">
                <AccountNameLine game={account.game} className="text-sm font-medium text-foreground">
                  {account.nickname}
                </AccountNameLine>
                <p className="mt-0.5 truncate text-xs text-muted">
                  Lv.{account.level}
                  {account.server ? ` · ${account.server}` : ""}
                </p>
              </div>
              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary-text">
                <CheckIcon size={13} />
              </span>
            </div>
          ))}
        </div>
        <p className="text-xs leading-relaxed text-muted">{t("oobe.account.tip")}</p>
      </div>
    );
  };

  const renderPreferences = () => (
    <div className="space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0 flex-1">
          <p className="font-medium text-foreground">{t("oobe.preferences.default_view")}</p>
          <p className="mt-0.5 text-sm text-muted">{t("oobe.preferences.default_view_desc")}</p>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {viewModeOptions.map((option) => {
            const selected = viewMode === option.value;
            return (
              <button
                key={option.value}
                type="button"
                onClick={() => handleViewModeChange(option.value)}
                aria-pressed={selected}
                className={pillClass(selected)}
              >
                {t(option.labelKey)}
              </button>
            );
          })}
        </div>
      </div>

      {supportsTray && (
        <>
          <SettingsDivider />
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0 flex-1">
              <p className="font-medium text-foreground">{t("settings.general.close_action")}</p>
              <p className="mt-0.5 text-sm text-muted">{t("settings.general.close_action_desc")}</p>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {closeActionOptions.map((option) => {
                const selected = closeAction === option.value;
                return (
                  <button
                    key={option.value}
                    type="button"
                    onClick={() => handleCloseActionChange(option.value)}
                    aria-pressed={selected}
                    className={pillClass(selected)}
                  >
                    {t(option.labelKey)}
                  </button>
                );
              })}
            </div>
          </div>
          {!trayAvailable && (
            <p className="text-xs leading-relaxed text-muted">
              {t("settings.general.close_action_tray_unavailable")}
            </p>
          )}
        </>
      )}

      <SettingsDivider />

      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0 flex-1">
          <p className="font-medium text-foreground">{t("settings.general.refresh_on_switch")}</p>
          <p className="mt-0.5 text-sm text-muted">{t("settings.general.refresh_on_switch_desc")}</p>
        </div>
        <GlassSwitch
          isSelected={refreshOnSwitch}
          onValueChange={handleRefreshOnSwitchChange}
          aria-label={t("settings.general.refresh_on_switch")}
        >
          <GlassSwitch.Control>
            <GlassSwitch.Thumb />
          </GlassSwitch.Control>
        </GlassSwitch>
      </div>
    </div>
  );

  const renderDone = () => {
    const themeModeLabel = t(
      themeMode === "light"
        ? "settings.general.theme_light"
        : themeMode === "dark"
          ? "settings.general.theme_dark"
          : "settings.general.theme_system",
    );
    const selectedColor = PRESET_COLORS.find((color) => color.name === themeColor);
    const colorLabel = selectedColor?.label ?? t("settings.appearance.theme_color_custom");
    const viewModeLabel = t(
      viewMode === "data"
        ? "launcher.mode_data"
        : viewMode === "game"
          ? "launcher.mode_game"
          : "launcher.mode_skland",
    );
    const closeActionLabel = supportsTray
      ? t(
          closeAction === "close"
            ? "settings.general.close_action_close"
            : closeAction === "minimize_to_tray"
              ? "settings.general.close_action_minimize"
              : "settings.general.close_action_ask",
        )
      : null;
    const accountSummary =
      accounts.length > 0
        ? t("oobe.account.connected_count", { count: accounts.length })
        : isAccountsLoading
          ? t("settings.account.loading")
          : t("oobe.done.account_none");

    const rows: Array<{ key: string; icon: ReactNode; label: string; value: ReactNode }> = [
      {
        key: "language",
        icon: <GlobeIcon size={16} />,
        label: t("oobe.done.language"),
        value: currentLanguage === "zh" ? "中文" : "English",
      },
      {
        key: "appearance",
        icon: <SunIcon size={16} />,
        label: t("oobe.done.appearance"),
        value: (
          <span className="inline-flex items-center gap-2">
            {selectedColor && (
              <span
                className="h-3 w-3 shrink-0 rounded-full ring-1 ring-separator/60"
                style={{ backgroundColor: selectedColor.colors[500] }}
              />
            )}
            <span>
              {themeModeLabel} · {colorLabel}
            </span>
          </span>
        ),
      },
      {
        key: "account",
        icon: <AccountIcon size={16} />,
        label: t("oobe.done.account"),
        value: accountSummary,
      },
      {
        key: "preferences",
        icon: <SettingsIcon size={16} />,
        label: t("oobe.done.preferences"),
        value: closeActionLabel ? `${viewModeLabel} · ${closeActionLabel}` : viewModeLabel,
      },
    ];

    return (
      <div>
        <div className="overflow-hidden rounded-xl border border-separator/60">
          {rows.map((row, index) => (
            <div
              key={row.key}
              className={cn(
                "flex items-center gap-3 px-4 py-3",
                index > 0 && "border-t border-separator/50",
              )}
            >
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary-text">
                {row.icon}
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-xs text-muted">{row.label}</p>
                <div className="mt-0.5 text-sm font-medium text-foreground">{row.value}</div>
              </div>
            </div>
          ))}
        </div>
        <p className="mt-4 text-xs leading-relaxed text-muted">{t("oobe.done.tip")}</p>
      </div>
    );
  };

  const renderStep = () => {
    switch (stepMeta.key) {
      case "welcome":
        return renderWelcome();
      case "appearance":
        return renderAppearance();
      case "account":
        return renderAccount();
      case "preferences":
        return renderPreferences();
      case "done":
        return renderDone();
    }
  };

  const primaryLabel = isFirst
    ? t("oobe.actions.start")
    : isLast
      ? t("oobe.actions.finish")
      : t("oobe.actions.next");

  return (
    <>
      <div className="relative flex h-screen flex-col">
        <div className="dashboard-background" aria-hidden="true" />
        <div className="frost-main" aria-hidden="true" />
        <div className="dashboard-veil" aria-hidden="true" />

        <div className="titlebar-shell relative hidden h-11 wide:block">
          <div
            className="relative flex h-full items-center pr-2 pl-5"
            data-tauri-drag-region="deep"
          >
            <div className="flex items-center gap-2">
              <img
                src="/app-icon.png"
                alt=""
                className="h-[18px] w-[18px] rounded"
                draggable={false}
              />
              <h1 className="adaptive-contrast-text text-sm font-bold tracking-widest">
                ENDPROTOCOL
              </h1>
            </div>
            <div className="flex-1" data-tauri-drag-region="deep" />
            <TitlebarControls minimal />
          </div>
        </div>

        <header className="mobile-top-bar hidden narrow:block">
          <div className="flex h-12 items-center gap-2 px-4">
            <img src="/app-icon.png" alt="" className="h-[18px] w-[18px] rounded" draggable={false} />
            <h1 className="adaptive-contrast-text text-sm font-bold tracking-widest">
              ENDPROTOCOL
            </h1>
          </div>
        </header>

        <main
          ref={scrollRef}
          className="relative z-10 flex-1 overflow-y-auto overflow-x-hidden scroll-touch p-3 sm:p-5 lg:px-10 lg:pt-8"
          style={{ paddingBottom: "calc(1.25rem + var(--safe-area-bottom, 0px))" }}
        >
          <div className="mx-auto flex w-full max-w-5xl flex-col gap-4 lg:flex-row lg:items-start lg:gap-5">
            <aside className="hidden w-60 shrink-0 lg:block">
              <div className="lg-material rounded-2xl border border-separator/60 p-2">
                <p className="px-2.5 pt-1.5 pb-2 text-[11px] font-semibold uppercase tracking-widest text-muted">
                  {t("oobe.rail_title")}
                </p>
                <nav className="flex flex-col gap-0.5" aria-label={t("oobe.rail_label")}>
                  {STEPS.map((item, index) => {
                    const active = index === step;
                    const completed = index < step;
                    return (
                      <button
                        key={item.key}
                        type="button"
                        onClick={() => setStep(index)}
                        aria-current={active ? "step" : undefined}
                        className={cn(
                          "flex w-full items-center gap-3 rounded-xl px-2.5 py-2.5 text-left transition-colors duration-200 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50",
                          active
                            ? "bg-primary/10 text-primary-text ring-1 ring-primary/20"
                            : completed
                              ? "text-foreground lg-hoverable"
                              : "text-muted lg-hoverable",
                        )}
                      >
                        <span
                          className={cn(
                            "flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-xs font-semibold",
                            active
                              ? "bg-primary text-primary-foreground"
                              : completed
                                ? "bg-primary/10 text-primary-text"
                                : "lg-inset text-muted",
                          )}
                        >
                          {completed ? <CheckIcon size={14} /> : index + 1}
                        </span>
                        <span className="min-w-0">
                          <span className="block truncate text-sm font-medium">
                            {t(`oobe.steps.${item.key}.nav`)}
                          </span>
                          <span className="block truncate text-[11px] text-muted">
                            {t(`oobe.steps.${item.key}.nav_desc`)}
                          </span>
                        </span>
                      </button>
                    );
                  })}
                </nav>
              </div>
            </aside>

            <div className="min-w-0 flex-1">
              <div className="mb-3 flex items-center justify-between gap-3 lg:hidden">
                <span className="text-xs font-medium text-muted">
                  {t("oobe.step_of", { current: step + 1, total: totalSteps })}
                </span>
                <div className="flex items-center gap-1.5" aria-hidden="true">
                  {STEPS.map((item, index) => (
                    <span
                      key={item.key}
                      className={cn(
                        "h-1.5 rounded-full transition-all duration-300",
                        index === step
                          ? "w-5 bg-primary"
                          : index < step
                            ? "w-1.5 bg-primary/50"
                            : "w-1.5 bg-foreground/15",
                      )}
                    />
                  ))}
                </div>
              </div>

              <section
                className="lg-material relative flex min-h-[420px] flex-col overflow-hidden rounded-2xl border border-separator/60"
                aria-labelledby="oobe-step-title"
              >
                <div className="border-b border-separator/50 px-5 pb-4 pt-5 sm:px-6 sm:pb-5 sm:pt-6">
                  <div className="flex items-start gap-3">
                    <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary-text ring-1 ring-primary/20">
                      {stepMeta.icon}
                    </div>
                    <div className="min-w-0">
                      <h2
                        id="oobe-step-title"
                        className="text-lg font-semibold text-foreground sm:text-xl"
                      >
                        {t(`oobe.steps.${stepMeta.key}.title`)}
                      </h2>
                      <p className="mt-1 text-sm leading-relaxed text-muted">
                        {t(`oobe.steps.${stepMeta.key}.desc`)}
                      </p>
                    </div>
                  </div>
                </div>

                <div className="flex-1 px-5 py-5 sm:px-6 sm:py-6">
                  <div key={stepMeta.key} className="lg-float-in">
                    {renderStep()}
                  </div>
                </div>

                <div className="flex items-center justify-between gap-3 border-t border-separator/50 px-5 py-4 sm:px-6">
                  <div className="flex items-center gap-2">
                    {!isFirst && (
                      <GlassButton
                        variant="tertiary"
                        onPress={goBack}
                        isDisabled={isFinishing}
                        startContent={<ChevronLeftIcon size={16} />}
                      >
                        {t("common.back")}
                      </GlassButton>
                    )}
                  </div>
                  <GlassButton
                    variant="primary"
                    onPress={isLast ? () => void handleFinish() : goNext}
                    isLoading={isLast && isFinishing}
                    isDisabled={isFinishing && !isLast}
                    endContent={!isLast ? <ChevronRightIcon size={16} /> : undefined}
                  >
                    {primaryLabel}
                  </GlassButton>
                </div>
              </section>
            </div>
          </div>
        </main>
      </div>

      <AddAccountModal
        isOpen={isLoginOpen}
        onClose={() => setIsLoginOpen(false)}
        onAdded={handleAccountAdded}
      />
    </>
  );
}
