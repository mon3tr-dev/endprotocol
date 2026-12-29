import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { useTranslation } from "react-i18next";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  GlassAlertDialogCompound as GlassAlertDialog,
  GlassButton,
  GlassCard,
  GlassCheckbox,
  GlassChip,
  GlassInput,
  GlassModal,
  GlassSelect,
  GlassSwitch,
  type GlassChipTone,
} from "@/components/ui/glass";
import { PageHeader } from "@/components/ui/page-header";
import { pushGlobalAlert } from "@/components/ui/global-alert";
import {
  AlertTriangleIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CloudIcon,
  GlobeIcon,
  InfoIcon,
  LoadingIcon,
  LogInIcon,
  LogOutIcon,
  RefreshIcon,
  ServerIcon,
  UploadIcon,
} from "@/components/ui/app-icon";
import {
  AccountIcon,
  CalendarIcon,
  ExternalLinkIcon,
  SearchIcon,
  TrashIcon,
  UsersIcon,
} from "@/components/icons";
import { TurnstileWidget } from "@/components/cloud/turnstile-widget";
import { GachaSyncSection } from "./GachaSyncSection";
import {
  cloudDeleteData,
  cloudGetCheckin,
  cloudGetConfig,
  cloudGetData,
  cloudGetOverview,
  cloudHealth,
  cloudListCheckins,
  cloudListRoles,
  cloudLogin,
  cloudLogout,
  cloudMe,
  cloudRegister,
  cloudSetBaseUrl,
  cloudSyncOverwriteLocal,
  cloudSyncStatus,
  cloudUpdateMe,
  cloudUpdateRole,
  cloudUploadData,
  type CloudCheckinStatus,
  type CloudConfig,
  type CloudDataSummary,
  type CloudGame,
  type CloudHealth,
  type CloudMeResponse,
  type CloudOverview,
  type CloudRole,
  type CloudRunDetailResponse,
  type CloudRunStatus,
  type CloudRunSummary,
  type CloudSyncStatus,
  type CloudUser,
} from "@/utils/cloudService";
import logger from "@/utils/logger";

const ROLE_PAGE_SIZE = 50;

function formatTime(value: string | null | undefined, language: string): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString(language.startsWith("zh") ? "zh-CN" : "en-US", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatDuration(ms: number): string {
  return `${(ms / 1000).toFixed(1)}s`;
}

function InfoTile({
  label,
  value,
  icon,
  mono,
}: {
  label: string;
  value: ReactNode;
  icon?: ReactNode;
  mono?: boolean;
}) {
  return (
    <div className="min-w-0 rounded-xl border border-separator/70 px-3 py-2">
      <p className="flex items-center gap-1 text-[11px] text-muted">
        {icon}
        {label}
      </p>
      <div
        className={`mt-0.5 break-words text-sm font-medium ${mono ? "font-mono text-xs" : ""}`}
      >
        {value}
      </div>
    </div>
  );
}

function StatTile({ label, value }: { label: string; value: number }) {
  return (
    <div className="rounded-xl border border-separator/70 px-3 py-2.5">
      <p className="text-lg font-semibold leading-tight text-foreground">{value}</p>
      <p className="mt-0.5 text-[11px] text-muted">{label}</p>
    </div>
  );
}

function statusTone(status: CloudCheckinStatus | "never" | null): GlassChipTone {
  if (status === "success") return "success";
  if (status === "already_signed") return "primary";
  if (status === "failed") return "danger";
  return "default";
}

function runStatusTone(status: CloudRunStatus): GlassChipTone {
  if (status === "completed") return "success";
  if (status === "failed") return "danger";
  if (status === "running") return "primary";
  return "default";
}

function CheckinStatusChip({
  status,
}: {
  status: CloudCheckinStatus | "never" | null;
}) {
  const { t } = useTranslation();
  const key = status ?? "never";
  return (
    <GlassChip color={statusTone(status)} size="sm" variant="soft">
      {t(`cloud_page.status.${key}`)}
    </GlassChip>
  );
}

export default function CloudPage() {
  const { t, i18n } = useTranslation();
  const [initializing, setInitializing] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [config, setConfig] = useState<CloudConfig | null>(null);
  const [baseUrlInput, setBaseUrlInput] = useState("");
  const [health, setHealth] = useState<CloudHealth | null>(null);
  const [healthError, setHealthError] = useState<string | null>(null);

  const [authMode, setAuthMode] = useState<"login" | "register">("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [registerName, setRegisterName] = useState("");
  const [turnstileToken, setTurnstileToken] = useState("");
  const [turnstileKey, setTurnstileKey] = useState(0);

  const [user, setUser] = useState<CloudUser | null>(null);
  const [me, setMe] = useState<CloudMeResponse | null>(null);
  const [displayNameInput, setDisplayNameInput] = useState("");
  const [data, setData] = useState<CloudDataSummary | null>(null);
  const [dataError, setDataError] = useState<string | null>(null);
  const [consentChecked, setConsentChecked] = useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);

  const [overview, setOverview] = useState<CloudOverview | null>(null);
  const [overviewError, setOverviewError] = useState<string | null>(null);

  const [runs, setRuns] = useState<CloudRunSummary[]>([]);
  const [runsError, setRunsError] = useState<string | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);
  const [detail, setDetail] = useState<CloudRunDetailResponse | null>(null);

  const [roles, setRoles] = useState<CloudRole[]>([]);
  const [rolesTotal, setRolesTotal] = useState(0);
  const [rolesOffset, setRolesOffset] = useState(0);
  const [rolesLoading, setRolesLoading] = useState(false);
  const [rolesError, setRolesError] = useState<string | null>(null);
  const [roleSearch, setRoleSearch] = useState("");
  const [roleGame, setRoleGame] = useState("all");
  const [roleStatus, setRoleStatus] = useState("all");

  const [syncStatus, setSyncStatus] = useState<CloudSyncStatus | null>(null);
  const [syncOpen, setSyncOpen] = useState(false);
  const [syncChoice, setSyncChoice] = useState<"cloud" | "local" | null>(null);
  const [syncConsentChecked, setSyncConsentChecked] = useState(false);
  const [syncBusy, setSyncBusy] = useState<"cloud" | "local" | null>(null);
  const syncPromptedRef = useRef(false);

  const [advancedOpen, setAdvancedOpen] = useState(false);
  const uploadRef = useRef<HTMLDivElement | null>(null);
  const accountRef = useRef<HTMLDivElement | null>(null);
  const rolesRef = useRef<HTMLDivElement | null>(null);

  const loggedIn = Boolean(config?.loggedIn);
  const turnstileEnabled = Boolean(
    health?.turnstile?.enabled && health.turnstile.siteKey,
  );
  const consentVersion =
    data?.consent.requiredVersion ||
    me?.requiredConsentVersion ||
    health?.consentVersion ||
    "";

  useEffect(() => {
    setDisplayNameInput(user?.displayName ?? "");
  }, [user?.displayName]);

  useEffect(() => {
    if (error) pushGlobalAlert("danger", error);
  }, [error]);
  useEffect(() => {
    if (healthError) pushGlobalAlert("warning", healthError);
  }, [healthError]);
  useEffect(() => {
    if (dataError) pushGlobalAlert("danger", dataError);
  }, [dataError]);
  useEffect(() => {
    if (overviewError) pushGlobalAlert("warning", overviewError);
  }, [overviewError]);
  useEffect(() => {
    if (rolesError) pushGlobalAlert("danger", rolesError);
  }, [rolesError]);
  useEffect(() => {
    if (runsError) pushGlobalAlert("warning", runsError);
  }, [runsError]);

  const applyUser = useCallback((next: CloudUser) => {
    setUser(next);
    setConfig((prev) => (prev ? { ...prev, user: next, loggedIn: true } : prev));
    setMe((prev) => (prev ? { ...prev, user: next } : prev));
    setOverview((prev) => (prev ? { ...prev, user: next } : prev));
  }, []);

  const loadHealth = useCallback(async (target?: string) => {
    const result = await cloudHealth(target);
    if (result.ok) {
      setHealth(result.value);
      setHealthError(null);
      return true;
    }
    setHealth(null);
    setHealthError(result.error);
    return false;
  }, []);

  const loadAccountData = useCallback(
    async (silent = false) => {
      if (!silent) setRefreshing(true);
      const meResult = await cloudMe();
      if (!meResult.ok) {
        const cfgResult = await cloudGetConfig();
        if (cfgResult.ok) {
          setConfig(cfgResult.value);
          if (!cfgResult.value.loggedIn) {
            setUser(null);
            setMe(null);
            setData(null);
            setOverview(null);
            setRuns([]);
            setRoles([]);
            setRolesTotal(0);
            setRolesOffset(0);
          }
        }
        setError(meResult.error);
        if (!silent) setRefreshing(false);
        return;
      }

      const [dataResult, overviewResult, runsResult] = await Promise.all([
        cloudGetData(),
        cloudGetOverview(),
        cloudListCheckins({ limit: 10, offset: 0 }),
      ]);

      setMe(meResult.value);
      applyUser(meResult.value.user);
      setError(null);

      if (dataResult.ok) {
        setData(dataResult.value);
        setDataError(null);
      } else {
        setDataError(dataResult.error);
      }
      if (overviewResult.ok) {
        setOverview(overviewResult.value);
        setOverviewError(null);
      } else {
        setOverviewError(overviewResult.error);
      }
      if (runsResult.ok) {
        setRuns(runsResult.value.data);
        setRunsError(null);
      } else {
        setRunsError(runsResult.error);
      }

      if (!silent) setRefreshing(false);
    },
    [applyUser],
  );

  const loadRoles = useCallback(
    async (
      filters: { game: string; status: string; search: string },
      offset: number,
      silent = false,
    ) => {
      if (!silent) setRolesLoading(true);
      setRolesError(null);
      const result = await cloudListRoles({
        limit: ROLE_PAGE_SIZE,
        offset,
        game:
          filters.game === "all" ? undefined : (filters.game as CloudGame),
        status:
          filters.status === "all"
            ? undefined
            : (filters.status as CloudCheckinStatus | "never"),
        search: filters.search.trim() || undefined,
      });
      if (result.ok) {
        setRoles(result.value.data);
        setRolesTotal(result.value.meta.total);
        setRolesOffset(offset);
      } else {
        setRolesError(result.error);
      }
      if (!silent) setRolesLoading(false);
    },
    [],
  );

  const promptSync = useCallback(
    async (auto = false) => {
      if (auto && syncPromptedRef.current) return;
      const result = await cloudSyncStatus();
      if (!result.ok) {
        if (!auto) pushGlobalAlert("danger", result.error);
        return;
      }
      setSyncStatus(result.value);
      if (!result.value.hasDifferences) {
        if (!auto) pushGlobalAlert("success", t("cloud_page.sync.in_sync"));
        return;
      }
      if (auto) syncPromptedRef.current = true;
      setSyncChoice(null);
      setSyncConsentChecked(false);
      setSyncOpen(true);
    },
    [t],
  );

  const refreshAll = useCallback(
    async (silent = false) => {
      if (!silent) setRefreshing(true);
      await loadAccountData(true);
      if (config?.loggedIn) {
        await loadRoles(
          { game: roleGame, status: roleStatus, search: roleSearch },
          rolesOffset,
          true,
        );
      }
      if (!silent) setRefreshing(false);
    },
    [
      config?.loggedIn,
      loadAccountData,
      loadRoles,
      roleGame,
      roleStatus,
      roleSearch,
      rolesOffset,
    ],
  );

  useEffect(() => {
    let cancelled = false;
    const init = async () => {
      const cfgResult = await cloudGetConfig();
      if (cancelled) return;
      if (cfgResult.ok) {
        setConfig(cfgResult.value);
        setBaseUrlInput(cfgResult.value.baseUrl);
        if (cfgResult.value.loggedIn && cfgResult.value.user) {
          setUser(cfgResult.value.user);
        }
      } else {
        setError(cfgResult.error);
      }
      void loadHealth(cfgResult.ok ? cfgResult.value.baseUrl : undefined);
      if (cfgResult.ok && cfgResult.value.loggedIn) {
        await loadAccountData(true);
        await promptSync(true);
      }
      if (!cancelled) setInitializing(false);
    };
    void init();
    return () => {
      cancelled = true;
    };
  }, [loadAccountData, loadHealth, promptSync]);

  useEffect(() => {
    if (initializing || !loggedIn) return;
    const timer = window.setTimeout(() => {
      void loadRoles(
        { game: roleGame, status: roleStatus, search: roleSearch },
        0,
      );
    }, 300);
    return () => window.clearTimeout(timer);
  }, [initializing, loggedIn, roleGame, roleStatus, roleSearch, loadRoles]);

  useEffect(() => {
    if (!loggedIn || !overview?.activeRun) return;
    const timer = window.setTimeout(() => {
      void refreshAll(true);
    }, 2500);
    return () => window.clearTimeout(timer);
  }, [loggedIn, overview, refreshAll]);

  const saveBaseUrl = async (nextValue: string) => {
    const trimmed = nextValue.trim();
    if (!trimmed) {
      pushGlobalAlert("warning", t("cloud_page.server_required"));
      return;
    }
    const hadSession = Boolean(config?.loggedIn);
    setBusy("save-url");
    const result = await cloudSetBaseUrl(trimmed);
    if (result.ok) {
      const sessionCleared = hadSession && !result.value.loggedIn;
      setConfig(result.value);
      setBaseUrlInput(result.value.baseUrl);
      if (sessionCleared) {
        setUser(null);
        setMe(null);
        setData(null);
        setDataError(null);
        setOverview(null);
        setOverviewError(null);
        setRuns([]);
        setRunsError(null);
        setRoles([]);
        setRolesTotal(0);
        setRolesOffset(0);
        setRolesError(null);
        setConsentChecked(false);
        setPassword("");
        setTurnstileToken("");
        setTurnstileKey((key) => key + 1);
      }
      await loadHealth(result.value.baseUrl);
      pushGlobalAlert(
        "success",
        t(
          sessionCleared
            ? "cloud_page.section_server.saved_session_cleared"
            : "cloud_page.section_server.saved",
        ),
      );
    } else {
      setError(result.error);
      pushGlobalAlert("danger", t("cloud_page.section_server.save_failed"));
    }
    setBusy(null);
  };

  const handleSaveUrl = () => saveBaseUrl(baseUrlInput);

  const handleResetUrl = () => {
    if (!config) return;
    void saveBaseUrl(config.defaultBaseUrl);
  };

  const handleTestHealth = async () => {
    setBusy("test-url");
    const target = baseUrlInput.trim() || config?.baseUrl;
    const ok = await loadHealth(target || undefined);
    pushGlobalAlert(
      ok ? "success" : "danger",
      t(
        ok
          ? "cloud_page.section_server.tested"
          : "cloud_page.section_server.test_failed",
      ),
    );
    setBusy(null);
  };

  const handleOpenDashboard = async () => {
    try {
      await openUrl(config?.baseUrl ?? "");
    } catch (err) {
      logger.warn("[cloud] open dashboard failed", String(err), "CloudPage");
      pushGlobalAlert("danger", t("cloud_page.open_dashboard_failed"));
    }
  };

  const resetTurnstile = () => {
    setTurnstileToken("");
    setTurnstileKey((key) => key + 1);
  };

  const handleAuthSubmit = async () => {
    const trimmedEmail = email.trim();
    if (!trimmedEmail || !password) {
      pushGlobalAlert("warning", t("cloud_page.auth.missing_credentials"));
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
      pushGlobalAlert("warning", t("cloud_page.auth.invalid_email"));
      return;
    }
    if (authMode === "register" && password.length < 8) {
      pushGlobalAlert("warning", t("cloud_page.auth.password_too_short"));
      return;
    }
    if (turnstileEnabled && !turnstileToken) {
      pushGlobalAlert("warning", t("cloud_page.auth.turnstile_required"));
      return;
    }

    setBusy("auth");
    const token = turnstileToken || undefined;
    const result =
      authMode === "login"
        ? await cloudLogin({
            email: trimmedEmail,
            password,
            turnstileToken: token,
          })
        : await cloudRegister({
            email: trimmedEmail,
            password,
            displayName: registerName.trim() || undefined,
            turnstileToken: token,
          });

    if (result.ok) {
      setEmail("");
      setPassword("");
      setRegisterName("");
      applyUser(result.value.user);
      const cfgResult = await cloudGetConfig();
      if (cfgResult.ok) {
        setConfig(cfgResult.value);
        setBaseUrlInput(cfgResult.value.baseUrl);
      } else {
        setConfig((prev) =>
          prev ? { ...prev, loggedIn: true, user: result.value.user } : prev,
        );
      }
      pushGlobalAlert(
        "success",
        t(
          authMode === "login"
            ? "cloud_page.auth.success_login"
            : "cloud_page.auth.success_register",
        ),
      );
      await loadAccountData(true);
      syncPromptedRef.current = false;
      await promptSync(true);
      setError(null);
    } else {
      resetTurnstile();
      setError(result.error);
      pushGlobalAlert("danger", result.error);
    }
    setBusy(null);
  };

  const handleLogout = async () => {
    setBusy("logout");
    const result = await cloudLogout();
    const cfgResult = await cloudGetConfig();
    if (cfgResult.ok) {
      setConfig(cfgResult.value);
      setBaseUrlInput(cfgResult.value.baseUrl);
    } else {
      setConfig((prev) =>
        prev ? { ...prev, loggedIn: false, user: null, expiresAt: null } : prev,
      );
    }
    setUser(null);
    setMe(null);
    setData(null);
    setDataError(null);
    setOverview(null);
    setOverviewError(null);
    setRuns([]);
    setRunsError(null);
    setRoles([]);
    setRolesTotal(0);
    setRolesOffset(0);
    setRolesError(null);
    setConsentChecked(false);
    setError(null);
    setPassword("");
    setSyncStatus(null);
    setSyncOpen(false);
    setSyncChoice(null);
    setSyncConsentChecked(false);
    syncPromptedRef.current = false;
    resetTurnstile();
    pushGlobalAlert(
      result.ok ? "success" : "danger",
      t(result.ok ? "cloud_page.account.logout_done" : "cloud_page.account.settings_failed"),
    );
    setBusy(null);
  };

  const handleSaveName = async () => {
    setBusy("name");
    const result = await cloudUpdateMe({ displayName: displayNameInput.trim() });
    if (result.ok) {
      applyUser(result.value.user);
      pushGlobalAlert("success", t("cloud_page.account.name_saved"));
    } else {
      pushGlobalAlert("danger", result.error);
    }
    setBusy(null);
  };

  const handleToggleCloudEnabled = async (enabled: boolean) => {
    setBusy("cloud-enabled");
    const result = await cloudUpdateMe({ cloudEnabled: enabled });
    if (result.ok) {
      applyUser(result.value.user);
      pushGlobalAlert("success", t("cloud_page.account.settings_saved"));
    } else {
      pushGlobalAlert("danger", result.error);
    }
    setBusy(null);
  };

  const handleUpload = async () => {
    if (!consentChecked) {
      pushGlobalAlert("warning", t("cloud_page.upload.consent_required"));
      return;
    }
    if (!consentVersion) {
      pushGlobalAlert("warning", t("cloud_page.upload.consent_version_missing"));
      return;
    }
    setBusy("upload");
    const result = await cloudUploadData({
      consent: true,
      consentVersion,
    });
    if (result.ok) {
      setConsentChecked(false);
      applyUser(result.value.user);
      pushGlobalAlert("success", t("cloud_page.upload.upload_success"));
      await loadAccountData(true);
      await loadRoles({ game: roleGame, status: roleStatus, search: roleSearch }, 0, true);
    } else {
      setError(result.error);
      pushGlobalAlert("danger", t("cloud_page.upload.upload_failed"));
    }
    setBusy(null);
  };

  const handleSyncConfirm = async () => {
    if (!syncChoice) return;
    if (syncChoice === "cloud") {
      if (!consentVersion) {
        pushGlobalAlert("warning", t("cloud_page.upload.consent_version_missing"));
        return;
      }
      if (!syncConsentChecked) {
        pushGlobalAlert("warning", t("cloud_page.upload.consent_required"));
        return;
      }
      setSyncBusy("cloud");
      const result = await cloudUploadData({ consent: true, consentVersion });
      if (result.ok) {
        applyUser(result.value.user);
        setSyncOpen(false);
        setSyncConsentChecked(false);
        pushGlobalAlert("success", t("cloud_page.sync.overwritten_cloud"));
        await loadAccountData(true);
        await loadRoles(
          { game: roleGame, status: roleStatus, search: roleSearch },
          0,
          true,
        );
      } else {
        pushGlobalAlert("danger", result.error);
      }
      setSyncBusy(null);
      return;
    }
    setSyncBusy("local");
    const result = await cloudSyncOverwriteLocal();
    if (result.ok) {
      setSyncOpen(false);
      pushGlobalAlert("success", t("cloud_page.sync.overwritten_local", {
        accounts: result.value.accounts,
        roles: result.value.roles,
      }));
      window.dispatchEvent(new CustomEvent("accountChanged"));
      const statusResult = await cloudSyncStatus();
      if (statusResult.ok) setSyncStatus(statusResult.value);
    } else {
      pushGlobalAlert("danger", result.error);
    }
    setSyncBusy(null);
  };

  const handleDeleteData = async () => {
    setBusy("delete");
    const result = await cloudDeleteData();
    if (result.ok) {
      applyUser(result.value.user);
      setConsentChecked(false);
      pushGlobalAlert("success", t("cloud_page.upload.delete_success"));
      await loadAccountData(true);
      await loadRoles({ game: roleGame, status: roleStatus, search: roleSearch }, 0, true);
    } else {
      setError(result.error);
      pushGlobalAlert("danger", t("cloud_page.upload.delete_failed"));
    }
    setConfirmDeleteOpen(false);
    setBusy(null);
  };


  const handleToggleRole = async (role: CloudRole, enabled: boolean) => {
    setBusy(`role:${role.key}`);
    const result = await cloudUpdateRole(role.key, enabled);
    if (result.ok) {
      setRoles((prev) =>
        prev.map((item) => (item.key === role.key ? result.value.role : item)),
      );
      const overviewResult = await cloudGetOverview();
      if (overviewResult.ok) setOverview(overviewResult.value);
    } else {
      setRolesError(result.error);
      pushGlobalAlert("danger", t("cloud_page.roles.toggle_failed"));
    }
    setBusy(null);
  };

  const handleOpenRun = async (runId: string) => {
    setBusy(`detail:${runId}`);
    const result = await cloudGetCheckin(runId);
    if (result.ok) {
      setDetail(result.value);
      setDetailOpen(true);
    } else {
      pushGlobalAlert("danger", result.error);
    }
    setBusy(null);
  };

  const gameLabel = (game: string) =>
    game === "arknights"
      ? t("cloud_page.checkin.game_arknights")
      : t("cloud_page.checkin.game_endfield");

  const runKindLabel = (kind: string) => t(`cloud_page.checkin.run_kind_${kind}`);
  const runStatusLabel = (status: string) =>
    t(`cloud_page.checkin.run_status_${status}`);
  const runCountsText = (run: CloudRunSummary) =>
    t("cloud_page.checkin.run_counts", {
      succeeded: run.succeeded,
      already: run.alreadySigned,
      failed: run.failed,
      total: run.total,
    });

  const credentialLabel = (status: CloudDataSummary["accounts"][number]["credentialStatus"]) => {
    if (status === "ready") return t("cloud_page.upload.credential_ready");
    if (status === "refreshable") return t("cloud_page.upload.credential_refreshable");
    return t("cloud_page.upload.credential_missing");
  };

  const credentialTone = (
    status: CloudDataSummary["accounts"][number]["credentialStatus"],
  ): GlassChipTone => {
    if (status === "ready") return "success";
    if (status === "refreshable") return "primary";
    return "danger";
  };

  const todayRunText = (run: CloudRunSummary | null) =>
    run
      ? `${runStatusLabel(run.status)} · ${runCountsText(run)}`
      : t("cloud_page.checkin.no_run");

  const rolePage = Math.floor(rolesOffset / ROLE_PAGE_SIZE) + 1;
  const rolePages = Math.max(1, Math.ceil(rolesTotal / ROLE_PAGE_SIZE));
  const rolesFiltered = Boolean(roleSearch.trim() || roleGame !== "all" || roleStatus !== "all");
  const displayNameDirty = (user?.displayName ?? "") !== displayNameInput.trim();

  const scrollToSection = (ref: RefObject<HTMLDivElement | null>) => {
    ref.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const guideSteps = [
    {
      titleKey: "cloud_page.guide.step_upload",
      descKey: "cloud_page.guide.step_upload_desc",
      done: Boolean(data?.uploaded),
      target: uploadRef,
    },
    {
      titleKey: "cloud_page.guide.step_auto",
      descKey: "cloud_page.guide.step_auto_desc",
      done: Boolean(user?.cloudEnabled),
      target: accountRef,
    },
    {
      titleKey: "cloud_page.guide.step_roles",
      descKey: "cloud_page.guide.step_roles_desc",
      done: Boolean(overview && overview.roles.cloudSignEnabled > 0),
      target: rolesRef,
    },
  ];
  const guideDone = guideSteps.every((step) => step.done);

  return (
    <div className="mx-auto max-w-6xl space-y-6 pb-12">
      <PageHeader
        id="cloud-page-header"
        title={t("cloud_page.title")}
        description={t("cloud_page.description")}
        actions={
          <>
            {loggedIn && (
              <GlassButton
                variant="outline"
                size="sm"
                onPress={() => void promptSync()}
                isDisabled={busy !== null}
                startContent={<CloudIcon className="h-4 w-4" />}
              >
                {t("cloud_page.sync.button")}
              </GlassButton>
            )}
            <GlassButton
              variant="outline"
              size="sm"
              onPress={() => void refreshAll()}
              isLoading={refreshing}
              isDisabled={initializing || busy !== null || !loggedIn}
              startContent={<RefreshIcon className="h-4 w-4" />}
            >
              {t(refreshing ? "cloud_page.refreshing" : "cloud_page.refresh")}
            </GlassButton>
            <GlassButton
              variant="secondary"
              size="sm"
              onPress={() => void handleOpenDashboard()}
              isDisabled={!config?.baseUrl}
              startContent={<ExternalLinkIcon className="h-4 w-4" />}
            >
              {t("cloud_page.open_dashboard")}
            </GlassButton>
          </>
        }
      />

      {initializing ? (
        <GlassCard className="border border-separator/90 p-4 sm:p-6">
          <div className="flex items-center justify-center gap-2 py-16 text-sm text-muted">
            <LoadingIcon className="h-5 w-5 animate-spin" />
            {t("cloud_page.loading")}
          </div>
        </GlassCard>
      ) : (
        <>
          {!loggedIn && (
            <GlassCard className="space-y-4 border border-separator/90 p-4 sm:p-6">
              <div className="flex items-start gap-3">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-separator/70 bg-background/40 text-primary">
                  <CloudIcon className="h-5 w-5" />
                </div>
                <div className="min-w-0">
                  <h2 className="text-base font-semibold">
                    {t("cloud_page.intro.title")}
                  </h2>
                  <p className="mt-1 text-sm leading-relaxed text-muted">
                    {t("cloud_page.intro.desc")}
                  </p>
                </div>
              </div>
              <div className="grid gap-2 sm:grid-cols-3">
                {(
                  [
                    ["point_schedule", <CalendarIcon className="h-4 w-4" key="p1" />],
                    ["point_offline", <CloudIcon className="h-4 w-4" key="p2" />],
                    ["point_sync", <RefreshIcon className="h-4 w-4" key="p3" />],
                  ] as const
                ).map(([key, icon]) => (
                  <div
                    key={key}
                    className="flex items-start gap-2 rounded-xl border border-separator/70 px-3 py-2"
                  >
                    <span className="mt-0.5 text-primary">{icon}</span>
                    <p className="text-xs leading-relaxed text-muted">
                      {t(`cloud_page.intro.${key}`)}
                    </p>
                  </div>
                ))}
              </div>
              <p className="text-xs leading-relaxed text-muted">
                {t("cloud_page.intro.register_note")}
              </p>
            </GlassCard>
          )}

          <GlassCard className="space-y-4 border border-separator/90 p-4 sm:p-6">
            <div className="flex flex-wrap items-center gap-3">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-separator/70 bg-background/40 text-primary">
                <ServerIcon className="h-5 w-5" />
              </div>
              <div className="min-w-0 flex-1 basis-52">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-base font-semibold">
                    {t("cloud_page.status_bar.title")}
                  </h2>
                  {config && config.baseUrl === config.defaultBaseUrl && (
                    <GlassChip size="sm" variant="outline">
                      {t("cloud_page.section_server.default_badge")}
                    </GlassChip>
                  )}
                  <GlassChip
                    size="sm"
                    color={health ? "success" : healthError ? "danger" : "default"}
                    variant="soft"
                  >
                    {health
                      ? t("cloud_page.section_server.connected")
                      : healthError
                        ? t("cloud_page.section_server.unreachable")
                        : "—"}
                  </GlassChip>
                </div>
                <p className="mt-1 text-sm leading-relaxed text-muted">
                  {health
                    ? t("cloud_page.status_bar.desc_online")
                    : t("cloud_page.status_bar.desc_offline")}
                </p>
              </div>
              <GlassButton
                variant="tertiary"
                size="sm"
                onPress={() => setAdvancedOpen((open) => !open)}
                endContent={
                  <ChevronDownIcon
                    className={`h-4 w-4 transition-transform ${advancedOpen ? "rotate-180" : ""}`}
                  />
                }
              >
                {t(
                  advancedOpen
                    ? "cloud_page.status_bar.collapse"
                    : "cloud_page.status_bar.advanced",
                )}
              </GlassButton>
            </div>

            {advancedOpen && (
              <div className="space-y-4 border-t border-separator/70 pt-4">
                <p className="text-xs text-muted">
                  {t("cloud_page.status_bar.advanced_desc")}
                </p>

                <div className="space-y-2">
                  <label
                    htmlFor="cloud-base-url"
                    className="block text-sm font-medium text-foreground"
                  >
                    {t("cloud_page.section_server.url_label")}
                  </label>
                  <div className="flex flex-col gap-2 sm:flex-row">
                    <GlassInput
                      id="cloud-base-url"
                      value={baseUrlInput}
                      onValueChange={setBaseUrlInput}
                      placeholder={t("cloud_page.section_server.url_placeholder")}
                      disabled={busy !== null}
                      startContent={<GlobeIcon className="h-4 w-4" />}
                    />
                    <div className="flex shrink-0 gap-2">
                      <GlassButton
                        variant="primary"
                        onPress={() => void handleSaveUrl()}
                        isLoading={busy === "save-url"}
                        isDisabled={busy !== null}
                      >
                        {t(
                          busy === "save-url"
                            ? "cloud_page.section_server.saving"
                            : "cloud_page.section_server.save",
                        )}
                      </GlassButton>
                      <GlassButton
                        variant="secondary"
                        onPress={() => void handleTestHealth()}
                        isLoading={busy === "test-url"}
                        isDisabled={busy !== null}
                        startContent={<RefreshIcon className="h-4 w-4" />}
                      >
                        {t(
                          busy === "test-url"
                            ? "cloud_page.section_server.testing"
                            : "cloud_page.section_server.test",
                        )}
                      </GlassButton>
                      {config && config.baseUrl !== config.defaultBaseUrl && (
                        <GlassButton
                          variant="tertiary"
                          onPress={handleResetUrl}
                          isDisabled={busy !== null}
                        >
                          {t("cloud_page.section_server.reset_default")}
                        </GlassButton>
                      )}
                    </div>
                  </div>
                  <p className="text-xs text-muted">
                    {t("cloud_page.section_server.url_hint")}
                  </p>
                </div>

                {health && (
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
                    <InfoTile
                      label={t("cloud_page.section_server.service")}
                      value={`${health.service} v${health.version}`}
                      icon={<CloudIcon className="h-3 w-3" />}
                    />
                    <InfoTile
                      label={t("cloud_page.section_server.consent_version")}
                      value={health.consentVersion}
                      icon={<InfoIcon className="h-3 w-3" />}
                    />
                    <InfoTile
                      label={t("cloud_page.section_server.schedule_primary")}
                      value={`${health.schedule?.primaryClock ?? "08:00"} · ${health.schedule?.timezone ?? "UTC+8"}`}
                      icon={<CalendarIcon className="h-3 w-3" />}
                    />
                    <InfoTile
                      label={t("cloud_page.section_server.schedule_retry")}
                      value={health.schedule?.retryClock ?? "16:00"}
                      icon={<CalendarIcon className="h-3 w-3" />}
                    />
                    <InfoTile
                      label={t("cloud_page.section_server.turnstile")}
                      value={t(
                        health.turnstile?.enabled
                          ? "cloud_page.section_server.turnstile_enabled"
                          : "cloud_page.section_server.turnstile_disabled",
                      )}
                      icon={<AlertTriangleIcon className="h-3 w-3" />}
                    />
                    <InfoTile
                      label={t("cloud_page.section_server.upload_mode")}
                      value={t(
                        health.upload?.clientOnly
                          ? "cloud_page.section_server.upload_client_only"
                          : "cloud_page.section_server.upload_browser_blocked",
                      )}
                      icon={<UploadIcon className="h-3 w-3" />}
                    />
                  </div>
                )}

                {loggedIn && user && (
                  <div className="space-y-2">
                    <p className="text-sm font-medium">
                      {t("cloud_page.status_bar.session_title")}
                    </p>
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
                      <InfoTile
                        label={t("cloud_page.account.email")}
                        value={user.email}
                      />
                      <InfoTile
                        label={t("cloud_page.account.user_id")}
                        value={user.id}
                        mono
                      />
                      <InfoTile
                        label={t("cloud_page.account.expires_at")}
                        value={formatTime(config?.expiresAt, i18n.language)}
                      />
                    </div>
                  </div>
                )}

                {loggedIn && data && (
                  <div className="space-y-2">
                    <p className="text-sm font-medium">
                      {t("cloud_page.status_bar.data_details_title")}
                    </p>
                    <div className="flex flex-wrap items-center gap-2">
                      <GlassChip
                        size="sm"
                        color={data.uploaded ? "success" : "default"}
                        variant="soft"
                      >
                        {t(
                          data.uploaded
                            ? "cloud_page.upload.status_uploaded"
                            : "cloud_page.upload.status_not_uploaded",
                        )}
                      </GlassChip>
                      <GlassChip
                        size="sm"
                        color={data.consent.granted ? "success" : "warning"}
                        variant="soft"
                      >
                        {t(
                          data.consent.granted
                            ? "cloud_page.upload.consent_granted"
                            : "cloud_page.upload.consent_missing",
                        )}
                      </GlassChip>
                      {data.consent.granted &&
                        data.consent.version &&
                        data.consent.version !== consentVersion && (
                          <GlassChip size="sm" color="warning" variant="soft">
                            {t("cloud_page.upload.consent_version_mismatch")}
                          </GlassChip>
                        )}
                    </div>
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
                      <InfoTile
                        label={t("cloud_page.upload.uploaded_at")}
                        value={formatTime(data.uploadedAt, i18n.language)}
                        icon={<CalendarIcon className="h-3 w-3" />}
                      />
                      <InfoTile
                        label={t("cloud_page.upload.revision")}
                        value={data.revision}
                        icon={<InfoIcon className="h-3 w-3" />}
                      />
                    </div>
                    {data.accounts.length > 0 && (
                      <div className="space-y-2">
                        {data.accounts.map((account) => (
                          <div
                            key={account.userId}
                            className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-separator/70 px-3 py-2"
                          >
                            <div className="min-w-0">
                              <p className="truncate text-sm font-medium">
                                {account.nickname || account.userId}
                              </p>
                              <p className="text-xs text-muted">
                                {t("cloud_page.upload.account_games", {
                                  endfield: account.games.endfield,
                                  arknights: account.games.arknights,
                                  roles: account.roleCount,
                                })}
                              </p>
                            </div>
                            <GlassChip
                              size="sm"
                              color={credentialTone(account.credentialStatus)}
                              variant="soft"
                            >
                              {credentialLabel(account.credentialStatus)}
                            </GlassChip>
                          </div>
                        ))}
                      </div>
                    )}
                    {data.uploaded && (
                      <div className="flex flex-wrap gap-2">
                        <GlassButton
                          variant="outline"
                          size="sm"
                          onPress={() => setConfirmDeleteOpen(true)}
                          isDisabled={busy !== null}
                          startContent={<TrashIcon className="h-4 w-4" />}
                        >
                          {t("cloud_page.upload.delete_button")}
                        </GlassButton>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </GlassCard>

          {!loggedIn ? (
            <GlassCard className="space-y-5 border border-separator/90 p-4 sm:p-6">
              <div className="flex items-start gap-3">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-separator/70 bg-background/40 text-primary">
                  <LogInIcon className="h-5 w-5" />
                </div>
                <div className="min-w-0">
                  <h2 className="text-base font-semibold">
                    {t("cloud_page.auth.title")}
                  </h2>
                </div>
              </div>



              <div className="flex gap-2">
                <GlassButton
                  variant={authMode === "login" ? "primary" : "tertiary"}
                  size="sm"
                  onPress={() => {
                    setAuthMode("login");
                    resetTurnstile();
                  }}
                  isDisabled={busy !== null}
                >
                  {t("cloud_page.auth.login_tab")}
                </GlassButton>
                <GlassButton
                  variant={authMode === "register" ? "primary" : "tertiary"}
                  size="sm"
                  onPress={() => {
                    setAuthMode("register");
                    resetTurnstile();
                  }}
                  isDisabled={busy !== null}
                >
                  {t("cloud_page.auth.register_tab")}
                </GlassButton>
              </div>

              <form
                className="space-y-4"
                onSubmit={(event) => {
                  event.preventDefault();
                  void handleAuthSubmit();
                }}
              >
                <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                  <div className="space-y-1.5">
                    <label
                      htmlFor="cloud-email"
                      className="block text-sm font-medium text-foreground"
                    >
                      {t("cloud_page.auth.email")}
                    </label>
                    <GlassInput
                      id="cloud-email"
                      type="email"
                      autoComplete="email"
                      value={email}
                      onValueChange={setEmail}
                      placeholder={t("cloud_page.auth.email_placeholder")}
                      disabled={busy === "auth"}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <label
                      htmlFor="cloud-password"
                      className="block text-sm font-medium text-foreground"
                    >
                      {t("cloud_page.auth.password")}
                    </label>
                    <GlassInput
                      id="cloud-password"
                      type="password"
                      autoComplete={
                        authMode === "login" ? "current-password" : "new-password"
                      }
                      value={password}
                      onValueChange={setPassword}
                      placeholder={t("cloud_page.auth.password_placeholder")}
                      disabled={busy === "auth"}
                    />
                    {authMode === "register" && (
                      <p className="text-xs text-muted">
                        {t("cloud_page.auth.password_hint")}
                      </p>
                    )}
                  </div>
                  {authMode === "register" && (
                    <div className="space-y-1.5 md:col-span-2">
                      <label
                        htmlFor="cloud-register-name"
                        className="block text-sm font-medium text-foreground"
                      >
                        {t("cloud_page.auth.display_name")}
                      </label>
                      <GlassInput
                        id="cloud-register-name"
                        value={registerName}
                        onValueChange={setRegisterName}
                        placeholder={t("cloud_page.auth.display_name_placeholder")}
                        disabled={busy === "auth"}
                      />
                    </div>
                  )}
                </div>

                {turnstileEnabled && health?.turnstile?.siteKey && (
                  <div className="space-y-1.5">
                    <p className="text-sm font-medium text-foreground">
                      {t("cloud_page.turnstile.label")}
                    </p>
                    <TurnstileWidget
                      key={`${authMode}-${turnstileKey}`}
                      siteKey={health.turnstile.siteKey}
                      action={authMode}
                      theme="auto"
                      onToken={setTurnstileToken}
                      onError={() => setTurnstileToken("")}
                    />
                  </div>
                )}

                <GlassButton
                  type="submit"
                  variant="primary"
                  isLoading={busy === "auth"}
                  isDisabled={busy !== null}
                  startContent={
                    authMode === "login" ? (
                      <LogInIcon className="h-4 w-4" />
                    ) : (
                      <CloudIcon className="h-4 w-4" />
                    )
                  }
                >
                  {t(
                    busy === "auth"
                      ? authMode === "login"
                        ? "cloud_page.auth.logging_in"
                        : "cloud_page.auth.registering"
                      : authMode === "login"
                        ? "cloud_page.auth.login"
                        : "cloud_page.auth.register",
                  )}
                </GlassButton>
              </form>
            </GlassCard>
          ) : (
            <>
              {!guideDone && (
                <GlassCard className="space-y-3 border border-separator/90 p-4 sm:p-6">
                  <div className="flex items-start gap-3">
                    <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-separator/70 bg-background/40 text-primary">
                      <CheckIcon className="h-5 w-5" />
                    </div>
                    <div className="min-w-0">
                      <h2 className="text-base font-semibold">
                        {t("cloud_page.guide.title")}
                      </h2>
                    </div>
                  </div>
                  <div className="space-y-2">
                    {guideSteps.map((step, index) => (
                      <div
                        key={step.titleKey}
                        className="flex flex-wrap items-center gap-3 rounded-xl border border-separator/70 px-3 py-2"
                      >
                        <span
                          className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-medium ${
                            step.done
                              ? "bg-primary/15 text-primary"
                              : "border border-separator/70 text-muted"
                          }`}
                        >
                          {step.done ? (
                            <CheckIcon className="h-3.5 w-3.5" />
                          ) : (
                            index + 1
                          )}
                        </span>
                        <div className="min-w-0 flex-1 basis-48">
                          <p className="text-sm font-medium">{t(step.titleKey)}</p>
                          <p className="text-xs leading-relaxed text-muted">
                            {t(step.descKey)}
                          </p>
                        </div>
                        <GlassChip
                          size="sm"
                          variant="soft"
                          color={step.done ? "success" : "default"}
                        >
                          {t(step.done ? "cloud_page.guide.done" : "cloud_page.guide.todo")}
                        </GlassChip>
                        {!step.done && (
                          <GlassButton
                            variant="outline"
                            size="sm"
                            onPress={() => scrollToSection(step.target)}
                          >
                            {t("cloud_page.guide.action")}
                          </GlassButton>
                        )}
                      </div>
                    ))}
                  </div>
                </GlassCard>
              )}

              <div ref={accountRef} className="scroll-mt-24">
              <GlassCard className="space-y-4 border border-separator/90 p-4 sm:p-6">
                <div className="flex items-start gap-3">
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-separator/70 bg-background/40 text-primary">
                    <AccountIcon className="h-5 w-5" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <h2 className="text-base font-semibold">
                      {t("cloud_page.account.title")}
                    </h2>
                  </div>
                  <GlassButton
                    variant="outline"
                    size="sm"
                    onPress={() => void handleLogout()}
                    isLoading={busy === "logout"}
                    isDisabled={busy !== null}
                    startContent={<LogOutIcon className="h-4 w-4" />}
                  >
                    {t(
                      busy === "logout"
                        ? "cloud_page.account.logging_out"
                        : "cloud_page.account.logout",
                    )}
                  </GlassButton>
                </div>

                {user && (
                  <>
                    <div className="flex items-center gap-3">
                      {user.avatarUrl && config?.baseUrl ? (
                        <img
                          src={`${config.baseUrl.replace(/\/+$/, "")}${user.avatarUrl}`}
                          alt=""
                          className="h-10 w-10 shrink-0 rounded-xl object-cover"
                          onError={(event) => {
                            event.currentTarget.style.display = "none";
                          }}
                        />
                      ) : null}
                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium text-foreground">
                          {user.displayName || user.email}
                        </p>
                        <p className="truncate text-sm text-muted">
                          {user.email}
                        </p>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                      <div className="space-y-1.5">
                        <label
                          htmlFor="cloud-display-name"
                          className="block text-sm font-medium text-foreground"
                        >
                          {t("cloud_page.account.display_name")}
                        </label>
                        <div className="flex gap-2">
                          <GlassInput
                            id="cloud-display-name"
                            value={displayNameInput}
                            onValueChange={setDisplayNameInput}
                            placeholder={t("cloud_page.account.display_name_placeholder")}
                            disabled={busy === "name"}
                          />
                          <GlassButton
                            variant="secondary"
                            onPress={() => void handleSaveName()}
                            isLoading={busy === "name"}
                            isDisabled={busy !== null || !displayNameDirty}
                          >
                            {t("cloud_page.account.save_name")}
                          </GlassButton>
                        </div>
                      </div>
                      <div className="flex items-center justify-between gap-4 rounded-xl border border-separator/70 p-3">
                        <div className="min-w-0">
                          <p className="text-sm font-medium">
                            {t("cloud_page.account.cloud_enabled")}
                          </p>
                          <p className="mt-0.5 text-xs leading-relaxed text-muted">
                            {t("cloud_page.account.cloud_enabled_desc")}
                          </p>
                        </div>
                        <GlassSwitch
                          isSelected={user.cloudEnabled}
                          onValueChange={(value) =>
                            void handleToggleCloudEnabled(value)
                          }
                          isDisabled={busy !== null}
                        >
                          <GlassSwitch.Control>
                            <GlassSwitch.Thumb />
                          </GlassSwitch.Control>
                        </GlassSwitch>
                      </div>
                    </div>
                  </>
                )}
              </GlassCard>
              </div>

              <div ref={uploadRef} className="scroll-mt-24">
              <GlassCard className="space-y-4 border border-separator/90 p-4 sm:p-6">
                <div className="flex items-start gap-3">
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-separator/70 bg-background/40 text-primary">
                    <UploadIcon className="h-5 w-5" />
                  </div>
                  <div className="min-w-0">
                    <h2 className="text-base font-semibold">
                      {t("cloud_page.upload.title")}
                    </h2>
                  </div>
                </div>



                {data && (
                  <p className="text-sm text-muted">
                    {data.uploaded
                      ? `${t("cloud_page.upload.uploaded_at")}: ${formatTime(
                          data.uploadedAt,
                          i18n.language,
                        )}`
                      : t("cloud_page.upload.last_upload_never")}
                  </p>
                )}

                <div className="space-y-2 rounded-xl border border-separator/70 p-3">
                  <p className="text-sm font-medium">
                    {t("cloud_page.upload.consent_label")}
                  </p>
                  <ul className="list-disc space-y-1.5 pl-4 text-xs leading-relaxed text-muted">
                    <li>{t("cloud_page.upload.consent_point_credentials")}</li>
                    <li>{t("cloud_page.upload.consent_point_storage")}</li>
                    <li>{t("cloud_page.upload.consent_point_client")}</li>
                    <li>{t("cloud_page.upload.consent_point_revoke")}</li>
                    <li>{t("cloud_page.upload.consent_point_shared")}</li>
                  </ul>
                </div>

                <GlassCheckbox
                  className="items-start"
                  isSelected={consentChecked}
                  onValueChange={setConsentChecked}
                  disabled={busy === "upload"}
                >
                  <span className="text-sm leading-relaxed">
                    {t("cloud_page.upload.consent_checkbox")}
                  </span>
                </GlassCheckbox>

                <div className="flex flex-wrap gap-2">
                  <GlassButton
                    variant="primary"
                    onPress={() => void handleUpload()}
                    isLoading={busy === "upload"}
                    isDisabled={busy !== null || !consentVersion}
                    startContent={<UploadIcon className="h-4 w-4" />}
                  >
                    {t(
                      busy === "upload"
                        ? "cloud_page.upload.uploading"
                        : data?.uploaded
                          ? "cloud_page.upload.update_button"
                          : "cloud_page.upload.upload_button",
                    )}
                  </GlassButton>
                </div>
              </GlassCard>
              </div>

              <GlassCard className="space-y-4 border border-separator/90 p-4 sm:p-6">
                <div className="flex items-start gap-3">
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-separator/70 bg-background/40 text-primary">
                    <CalendarIcon className="h-5 w-5" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <h2 className="text-base font-semibold">
                      {t("cloud_page.checkin.title")}
                    </h2>
                  </div>
                </div>


                {!overview ? (
                  <p className="py-6 text-center text-sm text-muted">
                    {t("cloud_page.loading")}
                  </p>
                ) : (
                  <>

                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
                      <StatTile
                        label={t("cloud_page.checkin.stat_total")}
                        value={overview.roles.total}
                      />
                      <StatTile
                        label={t("cloud_page.checkin.stat_enabled")}
                        value={overview.roles.cloudSignEnabled}
                      />
                      <StatTile
                        label={t("cloud_page.checkin.stat_success")}
                        value={overview.roles.success}
                      />
                      <StatTile
                        label={t("cloud_page.checkin.stat_already")}
                        value={overview.roles.alreadySigned}
                      />
                      <StatTile
                        label={t("cloud_page.checkin.stat_failed")}
                        value={overview.roles.failed}
                      />
                      <StatTile
                        label={t("cloud_page.checkin.stat_pending")}
                        value={overview.roles.pendingToday}
                      />
                    </div>

                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      <InfoTile
                        label={t("cloud_page.checkin.next_primary")}
                        value={formatTime(
                          overview.schedule.nextPrimaryAt,
                          i18n.language,
                        )}
                        icon={<CalendarIcon className="h-3 w-3" />}
                      />
                      <InfoTile
                        label={t("cloud_page.checkin.next_retry")}
                        value={formatTime(
                          overview.schedule.nextRetryAt,
                          i18n.language,
                        )}
                        icon={<CalendarIcon className="h-3 w-3" />}
                      />
                    </div>


                    {overview.activeRun && (
                      <p className="text-xs text-muted">
                        {t("cloud_page.checkin.active_run", {
                          kind: runKindLabel(overview.activeRun.kind),
                          done:
                            overview.activeRun.succeeded +
                            overview.activeRun.alreadySigned +
                            overview.activeRun.failed,
                          total: overview.activeRun.total,
                        })}
                      </p>
                    )}

                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      <InfoTile
                        label={t("cloud_page.checkin.today_primary")}
                        value={todayRunText(overview.today.primaryRun)}
                      />
                      <InfoTile
                        label={t("cloud_page.checkin.today_retry")}
                        value={todayRunText(overview.today.retryRun)}
                      />
                    </div>

                    {overview.latestRun && (
                      <div className="rounded-xl border border-separator/70 p-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-sm font-medium">
                              {t("cloud_page.checkin.latest_run")}
                            </span>
                            <GlassChip size="sm" variant="outline">
                              {runKindLabel(overview.latestRun.kind)}
                            </GlassChip>
                            <GlassChip
                              size="sm"
                              color={runStatusTone(overview.latestRun.status)}
                              variant="soft"
                            >
                              {runStatusLabel(overview.latestRun.status)}
                            </GlassChip>
                          </div>
                          <GlassButton
                            variant="tertiary"
                            size="sm"
                            onPress={() =>
                              void handleOpenRun(overview.latestRun!.id)
                            }
                            isLoading={busy === `detail:${overview.latestRun.id}`}
                            isDisabled={
                              busy !== null &&
                              busy !== `detail:${overview.latestRun.id}`
                            }
                          >
                            {t("cloud_page.history.view_detail")}
                          </GlassButton>
                        </div>
                        <p className="mt-1 text-xs text-muted">
                          {runCountsText(overview.latestRun)} ·{" "}
                          {formatTime(
                            overview.latestRun.startedAt,
                            i18n.language,
                          )}
                        </p>
                        {overview.latestRun.error && (
                          <p className="mt-1 break-words text-xs text-danger-text">
                            {overview.latestRun.error}
                          </p>
                        )}
                      </div>
                    )}

                    <p className="text-xs text-muted">
                      {t("cloud_page.checkin.by_game")}:{" "}
                      {t("cloud_page.checkin.game_endfield")}{" "}
                      {overview.roles.byGame.endfield.total} ·{" "}
                      {t("cloud_page.checkin.game_arknights")}{" "}
                      {overview.roles.byGame.arknights.total}
                    </p>
                  </>
                )}
              </GlassCard>

              <div ref={rolesRef} className="scroll-mt-24">
              <GlassCard className="space-y-4 border border-separator/90 p-4 sm:p-6">
                <div className="flex items-start gap-3">
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-separator/70 bg-background/40 text-primary">
                    <UsersIcon className="h-5 w-5" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <h2 className="text-base font-semibold">
                      {t("cloud_page.roles.title")}
                    </h2>
                    <p className="mt-1 text-sm leading-relaxed text-muted">
                      {t("cloud_page.roles.desc")}
                    </p>
                  </div>
                  <GlassChip size="sm" variant="outline">
                    {t("cloud_page.roles.total", { total: rolesTotal })}
                  </GlassChip>
                </div>

                <div className="flex flex-col gap-2 sm:flex-row">
                  <GlassInput
                    value={roleSearch}
                    onValueChange={setRoleSearch}
                    placeholder={t("cloud_page.roles.search_placeholder")}
                    startContent={<SearchIcon className="h-4 w-4" />}
                    className="flex-1"
                  />
                  <div className="flex shrink-0 gap-2">
                    <GlassSelect
                      value={roleGame}
                      onChange={setRoleGame}
                      size="sm"
                      options={[
                        { value: "all", label: t("cloud_page.roles.game_all") },
                        {
                          value: "endfield",
                          label: t("cloud_page.roles.game_endfield"),
                        },
                        {
                          value: "arknights",
                          label: t("cloud_page.roles.game_arknights"),
                        },
                      ]}
                    />
                    <GlassSelect
                      value={roleStatus}
                      onChange={setRoleStatus}
                      size="sm"
                      options={[
                        { value: "all", label: t("cloud_page.roles.status_all") },
                        {
                          value: "success",
                          label: t("cloud_page.roles.status_success"),
                        },
                        {
                          value: "already_signed",
                          label: t("cloud_page.roles.status_already_signed"),
                        },
                        {
                          value: "failed",
                          label: t("cloud_page.roles.status_failed"),
                        },
                        {
                          value: "never",
                          label: t("cloud_page.roles.status_never"),
                        },
                      ]}
                    />
                  </div>
                </div>


                {rolesLoading ? (
                  <div className="flex items-center justify-center py-10">
                    <LoadingIcon className="h-5 w-5 animate-spin text-muted" />
                  </div>
                ) : roles.length === 0 ? (
                  <p className="py-10 text-center text-sm text-muted">
                    {t(
                      rolesFiltered
                        ? "cloud_page.roles.empty_filtered"
                        : "cloud_page.roles.empty",
                    )}
                  </p>
                ) : (
                  <div className="space-y-2">
                    {roles.map((role) => (
                      <div
                        key={role.key}
                        className="flex flex-col gap-3 rounded-xl border border-separator/70 p-3 sm:flex-row sm:items-center sm:justify-between"
                      >
                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <GlassChip size="sm" variant="outline">
                              {gameLabel(role.game)}
                            </GlassChip>
                            <span className="truncate text-sm font-medium">
                              {role.nickname || role.roleId}
                            </span>
                            <span className="text-xs text-muted">
                              {role.roleId}
                            </span>
                          </div>
                          <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted">
                            <span>
                              {t("cloud_page.roles.account")}: {role.accountUserId}
                            </span>
                            {role.serverId && (
                              <span>
                                {t("cloud_page.roles.server")}: {role.serverId}
                              </span>
                            )}
                            {role.level != null && <span>Lv.{role.level}</span>}
                            <span>
                              {t("cloud_page.roles.last_checked")}:{" "}
                              {role.lastCheckedAt
                                ? formatTime(role.lastCheckedAt, i18n.language)
                                : t("cloud_page.roles.never_checked")}
                            </span>
                          </div>
                          {role.lastError && (
                            <p className="break-words text-xs text-danger-text">
                              {t("cloud_page.roles.last_error")}: {role.lastError}
                            </p>
                          )}
                        </div>
                        <div className="flex shrink-0 items-center gap-3">
                          <CheckinStatusChip status={role.lastStatus} />
                          <div className="flex items-center gap-2">
                            <span className="text-xs text-muted">
                              {t("cloud_page.roles.cloud_sign")}
                            </span>
                            <GlassSwitch
                              isSelected={role.cloudSign}
                              onValueChange={(value) =>
                                void handleToggleRole(role, value)
                              }
                              isDisabled={busy !== null}
                            >
                              <GlassSwitch.Control>
                                <GlassSwitch.Thumb />
                              </GlassSwitch.Control>
                            </GlassSwitch>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {rolesTotal > ROLE_PAGE_SIZE && (
                  <div className="flex items-center justify-between gap-2 pt-1">
                    <GlassButton
                      variant="outline"
                      size="sm"
                      onPress={() =>
                        void loadRoles(
                          {
                            game: roleGame,
                            status: roleStatus,
                            search: roleSearch,
                          },
                          Math.max(0, rolesOffset - ROLE_PAGE_SIZE),
                        )
                      }
                      isDisabled={rolesLoading || rolesOffset <= 0}
                      startContent={<ChevronLeftIcon className="h-4 w-4" />}
                    >
                      {t("cloud_page.roles.prev")}
                    </GlassButton>
                    <span className="text-xs text-muted">
                      {t("cloud_page.roles.page", {
                        page: rolePage,
                        pages: rolePages,
                      })}
                    </span>
                    <GlassButton
                      variant="outline"
                      size="sm"
                      onPress={() =>
                        void loadRoles(
                          {
                            game: roleGame,
                            status: roleStatus,
                            search: roleSearch,
                          },
                          rolesOffset + ROLE_PAGE_SIZE,
                        )
                      }
                      isDisabled={
                        rolesLoading ||
                        rolesOffset + ROLE_PAGE_SIZE >= rolesTotal
                      }
                      endContent={<ChevronRightIcon className="h-4 w-4" />}
                    >
                      {t("cloud_page.roles.next")}
                    </GlassButton>
                  </div>
                )}
              </GlassCard>
              </div>

              <GachaSyncSection />

              <GlassCard className="space-y-4 border border-separator/90 p-4 sm:p-6">
                <div className="flex items-start gap-3">
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-separator/70 bg-background/40 text-primary">
                    <CalendarIcon className="h-5 w-5" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <h2 className="text-base font-semibold">
                      {t("cloud_page.history.title")}
                    </h2>
                    <p className="mt-1 text-sm leading-relaxed text-muted">
                      {t("cloud_page.history.desc")}
                    </p>
                  </div>
                </div>


                {runs.length === 0 ? (
                  <p className="py-8 text-center text-sm text-muted">
                    {t("cloud_page.history.empty")}
                  </p>
                ) : (
                  <div className="space-y-2">
                    {runs.map((run) => (
                      <div
                        key={run.id}
                        className="flex flex-col gap-2 rounded-xl border border-separator/70 p-3 sm:flex-row sm:items-center sm:justify-between"
                      >
                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <GlassChip size="sm" variant="outline">
                              {runKindLabel(run.kind)}
                            </GlassChip>
                            <GlassChip
                              size="sm"
                              color={runStatusTone(run.status)}
                              variant="soft"
                            >
                              {runStatusLabel(run.status)}
                            </GlassChip>
                            <span className="text-xs text-muted">
                              {formatTime(run.startedAt, i18n.language)}
                            </span>
                          </div>
                          <p className="text-xs text-muted">
                            {runCountsText(run)}
                          </p>
                          {run.error && (
                            <p className="break-words text-xs text-danger-text">
                              {run.error}
                            </p>
                          )}
                        </div>
                        <GlassButton
                          variant="outline"
                          size="sm"
                          onPress={() => void handleOpenRun(run.id)}
                          isLoading={busy === `detail:${run.id}`}
                          isDisabled={
                            busy !== null && busy !== `detail:${run.id}`
                          }
                        >
                          {t("cloud_page.history.view_detail")}
                        </GlassButton>
                      </div>
                    ))}
                  </div>
                )}
              </GlassCard>
            </>
          )}
        </>
      )}

      <GlassAlertDialog
        isOpen={confirmDeleteOpen}
        onOpenChange={(open) => {
          if (!open && busy !== "delete") setConfirmDeleteOpen(false);
        }}
      >
        <GlassAlertDialog.Backdrop>
          <GlassAlertDialog.Container>
            <GlassAlertDialog.Dialog className="relative sm:max-w-[440px]">
              {busy !== "delete" && <GlassAlertDialog.CloseTrigger />}
              <GlassAlertDialog.Header>
                <GlassAlertDialog.Icon status="warning" />
                <GlassAlertDialog.Heading>
                  {t("cloud_page.upload.delete_title")}
                </GlassAlertDialog.Heading>
              </GlassAlertDialog.Header>
              <GlassAlertDialog.Body>
                <p className="text-sm leading-relaxed text-muted">
                  {t("cloud_page.upload.delete_desc")}
                </p>
              </GlassAlertDialog.Body>
              <GlassAlertDialog.Footer>
                <GlassButton
                  variant="tertiary"
                  onPress={() => setConfirmDeleteOpen(false)}
                  isDisabled={busy === "delete"}
                >
                  {t("cloud_page.upload.cancel")}
                </GlassButton>
                <GlassButton
                  variant="danger"
                  onPress={() => void handleDeleteData()}
                  isLoading={busy === "delete"}
                >
                  {t("cloud_page.upload.delete_confirm")}
                </GlassButton>
              </GlassAlertDialog.Footer>
            </GlassAlertDialog.Dialog>
          </GlassAlertDialog.Container>
        </GlassAlertDialog.Backdrop>
      </GlassAlertDialog>

      <GlassModal
        isOpen={detailOpen}
        onOpenChange={(open) => {
          setDetailOpen(open);
          if (!open) setDetail(null);
        }}
      >
        <GlassModal.Backdrop>
          <GlassModal.Container size="lg" placement="center" scroll="outside">
            <GlassModal.Dialog className="border border-separator/60 p-0">
              <GlassModal.Header className="px-6 pb-2 pt-5">
                <GlassModal.Heading>
                  {t("cloud_page.history.detail_title")}
                </GlassModal.Heading>
              </GlassModal.Header>
              <GlassModal.Body className="max-h-[62vh] space-y-4 px-6 py-3">
                {detail && (
                  <>
                    <div className="flex flex-wrap items-center gap-2">
                      <GlassChip size="sm" variant="outline">
                        {runKindLabel(detail.run.kind)}
                      </GlassChip>
                      <GlassChip
                        size="sm"
                        color={runStatusTone(detail.run.status)}
                        variant="soft"
                      >
                        {runStatusLabel(detail.run.status)}
                      </GlassChip>
                      <span className="text-xs text-muted">
                        {formatTime(detail.run.startedAt, i18n.language)}
                      </span>
                    </div>
                    <p className="text-sm text-muted">
                      {runCountsText(detail.run)}
                    </p>
                    <div className="space-y-2">
                      <p className="text-sm font-medium">
                        {t("cloud_page.history.items_title", {
                          count: detail.items.length,
                        })}
                      </p>
                      {detail.items.length === 0 ? (
                        <p className="text-sm text-muted">
                          {t("cloud_page.history.empty_items")}
                        </p>
                      ) : (
                        detail.items.map((item) => (
                          <div
                            key={item.roleKey}
                            className="space-y-1 rounded-xl border border-separator/70 p-3"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="text-sm font-medium">
                                  {item.nickname || item.roleId}
                                </span>
                                <GlassChip size="sm" variant="outline">
                                  {gameLabel(item.game)}
                                </GlassChip>
                              </div>
                              <CheckinStatusChip status={item.status} />
                            </div>
                            <p className="break-all text-xs text-muted">
                              {t("cloud_page.history.account")}:{" "}
                              {item.accountUserId} ·{" "}
                              {t("cloud_page.history.role")}: {item.roleId}
                            </p>
                            <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted">
                              {item.code != null && (
                                <span>
                                  {t("cloud_page.history.code")}: {item.code}
                                </span>
                              )}
                              {item.durationMs != null && (
                                <span>
                                  {t("cloud_page.history.duration")}:{" "}
                                  {formatDuration(item.durationMs)}
                                </span>
                              )}
                              <span>
                                {formatTime(item.finishedAt, i18n.language)}
                              </span>
                              {item.credentialRefreshed && (
                                <span>
                                  {t("cloud_page.history.credential_refreshed")}
                                </span>
                              )}
                            </div>
                            {item.message && (
                              <p className="break-words text-xs text-foreground/80">
                                {t("cloud_page.history.message")}: {item.message}
                              </p>
                            )}
                          </div>
                        ))
                      )}
                    </div>
                  </>
                )}
              </GlassModal.Body>
              <GlassModal.Footer className="border-t border-separator px-6 py-4">
                <div className="flex w-full justify-end">
                  <GlassButton
                    variant="secondary"
                    onPress={() => {
                      setDetailOpen(false);
                      setDetail(null);
                    }}
                  >
                    {t("cloud_page.history.close")}
                  </GlassButton>
                </div>
              </GlassModal.Footer>
            </GlassModal.Dialog>
          </GlassModal.Container>
        </GlassModal.Backdrop>
      </GlassModal>

      <GlassModal
        isOpen={syncOpen}
        onOpenChange={(open) => {
          if (!open && !syncBusy) setSyncOpen(false);
        }}
      >
        <GlassModal.Backdrop>
          <GlassModal.Container size="md" placement="center" scroll="outside">
            <GlassModal.Dialog className="border border-separator/60 p-0">
              <GlassModal.Header className="px-6 pb-2 pt-5">
                <GlassModal.Heading>
                  {t("cloud_page.sync.title")}
                </GlassModal.Heading>
              </GlassModal.Header>
              <GlassModal.Body className="max-h-[62vh] space-y-4 px-6 py-3">
                {syncStatus && (
                  <>
                    <div className="grid grid-cols-2 gap-2">
                      <InfoTile
                        label={t("cloud_page.sync.local")}
                        value={t("cloud_page.sync.counts", {
                          accounts: syncStatus.localAccountCount,
                          roles: syncStatus.localRoleCount,
                        })}
                      />
                      <InfoTile
                        label={t("cloud_page.sync.cloud")}
                        value={
                          syncStatus.cloudUploaded
                            ? t("cloud_page.sync.counts", {
                                accounts: syncStatus.cloudAccountCount,
                                roles: syncStatus.cloudRoleCount,
                              })
                            : t("cloud_page.upload.status_not_uploaded")
                        }
                      />
                    </div>

                    {syncStatus.accounts.some((account) => account.state !== "same") && (
                      <div className="space-y-2">
                        {syncStatus.accounts
                          .filter((account) => account.state !== "same")
                          .slice(0, 8)
                          .map((account) => (
                            <div
                              key={account.userId}
                              className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-separator/70 px-3 py-2"
                            >
                              <div className="min-w-0">
                                <p className="truncate text-sm font-medium">
                                  {account.nickname || account.userId}
                                </p>
                                <p className="text-xs text-muted">
                                  {t("cloud_page.sync.diff_summary", {
                                    credentials: account.credentialChanged
                                      ? t("cloud_page.sync.changed")
                                      : t("cloud_page.sync.unchanged"),
                                    rolesAdded: account.rolesAdded,
                                    rolesRemoved: account.rolesRemoved,
                                    rolesChanged: account.rolesChanged,
                                  })}
                                </p>
                              </div>
                              <GlassChip size="sm" variant="soft" color="warning">
                                {t(`cloud_page.sync.state_${account.state}`)}
                              </GlassChip>
                            </div>
                          ))}
                      </div>
                    )}

                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      <button
                        type="button"
                        onClick={() => setSyncChoice("cloud")}
                        disabled={syncBusy !== null}
                        className={`rounded-xl border p-3 text-left transition-colors ${
                          syncChoice === "cloud"
                            ? "border-primary bg-primary/10"
                            : "border-separator/70 hover:border-primary/50"
                        }`}
                      >
                        <p className="text-sm font-medium">
                          {t("cloud_page.sync.overwrite_cloud")}
                        </p>
                        <p className="mt-0.5 text-xs text-muted">
                          {t("cloud_page.sync.overwrite_cloud_desc")}
                        </p>
                      </button>
                      <button
                        type="button"
                        onClick={() => setSyncChoice("local")}
                        disabled={syncBusy !== null || !syncStatus.cloudUploaded}
                        className={`rounded-xl border p-3 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                          syncChoice === "local"
                            ? "border-primary bg-primary/10"
                            : "border-separator/70 hover:border-primary/50"
                        }`}
                      >
                        <p className="text-sm font-medium">
                          {t("cloud_page.sync.overwrite_local")}
                        </p>
                        <p className="mt-0.5 text-xs text-muted">
                          {t("cloud_page.sync.overwrite_local_desc")}
                        </p>
                      </button>
                    </div>

                    {syncChoice === "cloud" && (
                      <GlassCheckbox
                        className="items-start"
                        isSelected={syncConsentChecked}
                        onValueChange={setSyncConsentChecked}
                        disabled={syncBusy !== null}
                      >
                        <span className="text-xs leading-relaxed text-muted">
                          {t("cloud_page.sync.consent_checkbox")}
                        </span>
                      </GlassCheckbox>
                    )}
                  </>
                )}
              </GlassModal.Body>
              <GlassModal.Footer className="border-t border-separator px-6 py-4">
                <div className="flex w-full justify-end gap-2">
                  <GlassButton
                    variant="tertiary"
                    onPress={() => setSyncOpen(false)}
                    isDisabled={syncBusy !== null}
                  >
                    {t("cloud_page.sync.later")}
                  </GlassButton>
                  <GlassButton
                    variant="primary"
                    onPress={() => void handleSyncConfirm()}
                    isLoading={syncBusy !== null}
                    isDisabled={!syncChoice}
                  >
                    {t("cloud_page.sync.confirm")}
                  </GlassButton>
                </div>
              </GlassModal.Footer>
            </GlassModal.Dialog>
          </GlassModal.Container>
        </GlassModal.Backdrop>
      </GlassModal>
    </div>
  );
}
