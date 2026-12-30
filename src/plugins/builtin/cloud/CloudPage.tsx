import {
  useCallback,
  useEffect,
  useMemo,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { openInAppBrowser } from "@/stores/inAppBrowser";import {

  GlassButton,
  GlassCard,
  GlassCheckbox,
  GlassChip,
  GlassInput,
  GlassModal,
} from "@/components/ui/glass";
import { PageHeader } from "@/components/ui/page-header";
import { pushGlobalAlert } from "@/components/ui/global-alert";
import {
  CloudIcon,
  LoadingIcon,
  LogInIcon,
  RefreshIcon,
  UploadIcon,
  CameraIcon,
} from "@/components/ui/app-icon";
import {
  AccountIcon,
  CalendarIcon,
  ChartIcon,
  ExternalLinkIcon,
  GachaIcon,
  SearchIcon,
  SettingsIcon,
  UsersIcon,
} from "@/components/icons";
import { TurnstileWidget } from "@/components/cloud/turnstile-widget";
import { AvatarUploadModal } from "./AvatarUploadModal";
import {
  cloudGetCheckin,
  cloudGetOverview,
  cloudHealth,
  cloudListCheckins,
  cloudLogin,
  cloudRegister,
  cloudSyncOverwriteLocal,
  cloudSyncStatus,
  cloudUploadData,
  cloudGetSessionToken,
  type CloudAuthResponse,

  type CloudHealth,
  type CloudOverview,
  type CloudResult,
  type CloudRunDetailResponse,
  type CloudRunSummary,
  type CloudSyncStatus,
} from "@/utils/cloudService";
import logger from "@/utils/logger";
import type { EChartsOption } from "echarts";
import { EChart, cssVar, useThemeTick } from "./chart";
import { CheckinRolesModal, type RoleStatusFilter } from "./CheckinRolesModal";
import { GachaSyncModal } from "./GachaSyncModal";
import {
  GACHA_SYNC_STATES,
  CLOUD_PROFILE_AUTO_UPLOADED_EVENT,
  refreshCloudSession,
  refreshGachaRoles,
  runAutoSyncOnce,
  runAutoUploadOnce,
  useCloudSession,
  useGachaSyncStore,
  type GachaSyncState,
} from "./syncStore";
import { AgreementLink } from "./AgreementModal";
import {
  CHECKIN_COLOR,
  formatCountdown,
  formatRelative,
  formatTime,
  GACHA_STATE_COLOR,
  runStatusTone,
} from "./shared";
import { InfoTile, StatTile } from "./widgets";

const TREND_RUN_LIMIT = 10;

/** 必须与 endprotocol-cloud `dashboard/src/api.ts` 的 `TOKEN_KEY` 保持一致 */
const CLOUD_DASHBOARD_TOKEN_KEY = "endprotocol-cloud-token";

/**
 * 内置浏览器打开云端网页后的登录态注入脚本：目标源页面加载完成时执行，
 * 令牌不同才写入并刷新一次（幂等，避免与页面自身登录态互相触发循环刷新）。
 */
function buildDashboardTokenScript(token: string): string {
  const key = JSON.stringify(CLOUD_DASHBOARD_TOKEN_KEY);
  const value = JSON.stringify(token);
  return `try{if(localStorage.getItem(${key})!==${value}){localStorage.setItem(${key},${value});window.location.reload();}}catch(e){}`;
}

function EmptyChart({ text }: { text: string }) {
  return (
    <div className="flex h-full min-h-[180px] items-center justify-center text-sm text-muted">
      {text}
    </div>
  );
}

export default function CloudPage() {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const session = useCloudSession();
  const config = session.config;
  const user = config?.user ?? null;
  const loggedIn = Boolean(config?.loggedIn);

  const [initializing, setInitializing] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [health, setHealth] = useState<CloudHealth | null>(null);
  const [healthError, setHealthError] = useState<string | null>(null);

  const [authMode, setAuthMode] = useState<"login" | "register">("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [registerName, setRegisterName] = useState("");
  const [turnstileToken, setTurnstileToken] = useState("");
  const [turnstileKey, setTurnstileKey] = useState(0);

  const [overview, setOverview] = useState<CloudOverview | null>(null);
  const [runs, setRuns] = useState<CloudRunSummary[]>([]);
  const [detailOpen, setDetailOpen] = useState(false);
  const [detail, setDetail] = useState<CloudRunDetailResponse | null>(null);

  const [rolesOpen, setRolesOpen] = useState(false);
  const [rolesFilter, setRolesFilter] = useState<RoleStatusFilter>("all");
  const [gachaOpen, setGachaOpen] = useState(false);
  const [avatarOpen, setAvatarOpen] = useState(false);
  const [gachaFilter, setGachaFilter] = useState<GachaSyncState | "all">("all");

  const [syncStatus, setSyncStatus] = useState<CloudSyncStatus | null>(null);
  const [syncOpen, setSyncOpen] = useState(false);
  const [syncChoice, setSyncChoice] = useState<"cloud" | "local" | null>(null);
  const [syncConsentChecked, setSyncConsentChecked] = useState(false);
  const [syncBusy, setSyncBusy] = useState<"cloud" | "local" | null>(null);

  const gachaStore = useGachaSyncStore();
  const themeTick = useThemeTick();

  const turnstileEnabled = Boolean(
    health?.turnstile?.enabled && health.turnstile.siteKey,
  );
  const consentVersion =
    overview?.requiredConsentVersion || health?.consentVersion || "";

  useEffect(() => {
    if (error) pushGlobalAlert("danger", error);
  }, [error]);

  const loadAccountData = useCallback(async () => {
    const [overviewResult, runsResult] = await Promise.all([
      cloudGetOverview(),
      cloudListCheckins({ limit: TREND_RUN_LIMIT, offset: 0 }),
    ]);
    if (overviewResult.ok) setOverview(overviewResult.value);
    if (runsResult.ok) setRuns(runsResult.value.data);
    void refreshGachaRoles();
  }, []);

  const promptSync = useCallback(async () => {
    const result = await cloudSyncStatus();
    if (!result.ok) {
      pushGlobalAlert("danger", result.error);
      return;
    }
    setSyncStatus(result.value);
    if (!result.value.hasDifferences) {
      pushGlobalAlert("success", t("cloud_page.sync.in_sync"));
      return;
    }
    setSyncChoice(null);
    setSyncConsentChecked(false);
    setSyncOpen(true);
  }, [t]);

  const refreshAll = useCallback(
    async (silent = false) => {
      if (!silent) setRefreshing(true);
      await loadAccountData();
      await refreshCloudSession();
      if (!silent) setRefreshing(false);
    },
    [loadAccountData],
  );

  useEffect(() => {
    let cancelled = false;
    const init = async () => {
      const healthResult = await cloudHealth();
      if (cancelled) return;
      if (healthResult.ok) {
        setHealth(healthResult.value);
        setHealthError(null);
      } else {
        setHealth(null);
        setHealthError(healthResult.error);
      }
      await refreshCloudSession();
      if (cancelled) return;
      setInitializing(false);
    };
    void init();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!session.loaded) return;
    if (loggedIn) void loadAccountData();
    else setInitializing(false);
  }, [session.loaded, loggedIn, loadAccountData]);

  useEffect(() => {
    if (!loggedIn || !overview?.activeRun) return;
    const timer = window.setTimeout(() => {
      void loadAccountData();
    }, 2500);
    return () => window.clearTimeout(timer);
  }, [loggedIn, overview, loadAccountData]);

  // 登录后不再自动弹出差异提醒：档案差异由自动上传静默处理，这里只监听其完成事件刷新展示。
  useEffect(() => {
    if (!loggedIn) return;
    const onAutoUploaded = () => void refreshAll(true);
    window.addEventListener(CLOUD_PROFILE_AUTO_UPLOADED_EVENT, onAutoUploaded);
    return () =>
      window.removeEventListener(CLOUD_PROFILE_AUTO_UPLOADED_EVENT, onAutoUploaded);
  }, [loggedIn, refreshAll]);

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
    const result: CloudResult<CloudAuthResponse> =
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
      pushGlobalAlert(
        "success",
        t(
          authMode === "login"
            ? "cloud_page.auth.success_login"
            : "cloud_page.auth.success_register",
        ),
      );
      await refreshCloudSession();
      await loadAccountData();
      void runAutoUploadOnce();
      void runAutoSyncOnce();
      setError(null);
    } else {
      resetTurnstile();
      setError(result.error);
    }
    setBusy(null);
  };

  const handleOpenDashboard = async () => {
    const base = (config?.baseUrl ?? "").replace(/\/+$/, "");
    if (!base) {
      pushGlobalAlert("danger", t("cloud_page.open_dashboard_failed"));
      return;
    }
    try {
      // 已登录时把会话令牌注入内置浏览器（页面加载后写站点 localStorage 并刷新），
      // 免去网页端再次登录；未登录或取令牌失败则直接打开
      let inject: { script: string } | undefined;
      if (config?.loggedIn) {
        const token = await cloudGetSessionToken();
        if (token.ok && token.value) {
          inject = { script: buildDashboardTokenScript(token.value) };
        } else {
          logger.warn(
            "[cloud] session token unavailable, opening without login",
            token.ok ? "" : (token.error ?? ""),
            "CloudPage",
          );
        }
      }
      openInAppBrowser(base, inject);
    } catch (err) {
      logger.warn("[cloud] open dashboard failed", String(err), "CloudPage");
      pushGlobalAlert("danger", t("cloud_page.open_dashboard_failed"));
    }
  };

  // 一次性同意：服务端已记录有效同意（版本一致）时不再要求勾选协议。
  const consentAlreadyGranted = Boolean(
    user?.consentGranted &&
      user.consentVersion &&
      (!consentVersion || user.consentVersion === consentVersion),
  );

  const handleSyncConfirm = async () => {
    if (!syncChoice) return;
    if (syncChoice === "cloud") {
      if (!consentVersion) {
        pushGlobalAlert("warning", t("cloud_page.upload.consent_version_missing"));
        return;
      }
      if (!consentAlreadyGranted && !syncConsentChecked) {
        pushGlobalAlert("warning", t("cloud_page.upload.consent_required"));
        return;
      }
      setSyncBusy("cloud");
      const result = await cloudUploadData({
        consent: true,
        consentVersion,
        auto: true,
      });
      if (result.ok) {
        setSyncOpen(false);
        setSyncConsentChecked(false);
        pushGlobalAlert(
          "success",
          t(
            result.value.skipped
              ? "cloud_page.sync.in_sync"
              : "cloud_page.sync.overwritten_cloud",
          ),
        );
        await refreshCloudSession();
        await loadAccountData();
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
      pushGlobalAlert(
        "success",
        t("cloud_page.sync.overwritten_local", {
          accounts: result.value.accounts,
          roles: result.value.roles,
        }),
      );
      window.dispatchEvent(new CustomEvent("accountChanged"));
      const statusResult = await cloudSyncStatus();
      if (statusResult.ok) setSyncStatus(statusResult.value);
    } else {
      pushGlobalAlert("danger", result.error);
    }
    setSyncBusy(null);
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

  const openRoles = (filter: RoleStatusFilter) => {
    setRolesFilter(filter);
    setRolesOpen(true);
  };

  const openGacha = (filter: GachaSyncState | "all") => {
    setGachaFilter(filter);
    setGachaOpen(true);
  };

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

  const todayRunText = (run: CloudRunSummary | null) =>
    run
      ? `${runStatusLabel(run.status)} · ${runCountsText(run)}`
      : t("cloud_page.checkin.no_run");

  // ========== 签到环形图 ==========
  const checkinSegments = useMemo(() => {
    if (!overview) return [];
    return [
      {
        key: "success",
        label: t("cloud_page.checkin.stat_success"),
        value: overview.roles.success,
        color: CHECKIN_COLOR.success,
        filter: "success" as RoleStatusFilter,
      },
      {
        key: "already",
        label: t("cloud_page.checkin.stat_already"),
        value: overview.roles.alreadySigned,
        color: CHECKIN_COLOR.already,
        filter: "already_signed" as RoleStatusFilter,
      },
      {
        key: "failed",
        label: t("cloud_page.checkin.stat_failed"),
        value: overview.roles.failed,
        color: CHECKIN_COLOR.failed,
        filter: "failed" as RoleStatusFilter,
      },
      {
        key: "pending",
        label: t("cloud_page.checkin.stat_pending"),
        value: overview.roles.pendingToday,
        color: CHECKIN_COLOR.pending,
        filter: "all" as RoleStatusFilter,
      },
      {
        key: "disabled",
        label: t("cloud_page.overview.segment_disabled"),
        value: Math.max(0, overview.roles.total - overview.roles.cloudSignEnabled),
        color: CHECKIN_COLOR.disabled,
        filter: "all" as RoleStatusFilter,
      },
    ];
  }, [overview, t]);

  const mutedColor = useMemo(() => cssVar("--muted", "#71717a"), [themeTick]);
  const separatorColor = useMemo(
    () => cssVar("--separator", "#e4e4e7"),
    [themeTick],
  );

  const checkinOption = useMemo<EChartsOption>(() => {
    const data = checkinSegments.filter((segment) => segment.value > 0);
    return {
      animationDuration: 420,
      tooltip: {
        trigger: "item",
        formatter: "{b}: {c} ({d}%)",
      },
      series: [
        {
          type: "pie",
          radius: ["60%", "82%"],
          avoidLabelOverlap: true,
          silent: false,
          itemStyle: {
            borderColor: "transparent",
            borderWidth: 2,
            borderRadius: 6,
          },
          label: { show: false },
          emphasis: { scaleSize: 4 },
          data: data.map((segment) => ({
            name: segment.label,
            value: segment.value,
            itemStyle: { color: segment.color },
          })),
        },
      ],
    };
  }, [checkinSegments]);

  const checkinEvents = useMemo(
    () => ({
      click: (params: { dataIndex?: number }) => {
        const visible = checkinSegments.filter((segment) => segment.value > 0);
        const segment =
          params.dataIndex !== undefined ? visible[params.dataIndex] : undefined;
        if (segment) openRoles(segment.filter);
      },
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [checkinSegments],
  );

  // ========== 抽卡同步环形图 ==========
  const gachaSegments = useMemo(
    () =>
      GACHA_SYNC_STATES.map((state) => ({
        state,
        label: t(`cloud_page.gacha.state_${state}`),
        value: gachaStore.summary.byState[state],
        color: GACHA_STATE_COLOR[state],
      })),
    [gachaStore.summary, t],
  );

  const gachaOption = useMemo<EChartsOption>(() => {
    const data = gachaSegments.filter((segment) => segment.value > 0);
    return {
      animationDuration: 420,
      tooltip: { trigger: "item", formatter: "{b}: {c}" },
      series: [
        {
          type: "pie",
          radius: ["60%", "82%"],
          avoidLabelOverlap: true,
          itemStyle: {
            borderColor: "transparent",
            borderWidth: 2,
            borderRadius: 6,
          },
          label: { show: false },
          emphasis: { scaleSize: 4 },
          data: data.map((segment) => ({
            name: segment.label,
            value: segment.value,
            itemStyle: { color: segment.color },
          })),
        },
      ],
    };
  }, [gachaSegments]);

  const gachaEvents = useMemo(
    () => ({
      click: (params: { dataIndex?: number }) => {
        const visible = gachaSegments.filter((segment) => segment.value > 0);
        const segment =
          params.dataIndex !== undefined ? visible[params.dataIndex] : undefined;
        openGacha(segment ? segment.state : "all");
      },
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [gachaSegments],
  );

  // ========== 任务趋势堆叠柱 ==========
  const trendRuns = useMemo(
    () => [...runs].filter((run) => run.status !== "running").reverse(),
    [runs],
  );

  const trendOption = useMemo<EChartsOption | null>(() => {
    if (trendRuns.length === 0) return null;
    const labelStyle = { color: mutedColor, fontSize: 10 };
    return {
      animationDuration: 420,
      grid: { left: 34, right: 10, top: 26, bottom: 24 },
      tooltip: { trigger: "axis", axisPointer: { type: "shadow" } },
      legend: {
        top: 0,
        right: 0,
        itemWidth: 10,
        itemHeight: 10,
        textStyle: labelStyle,
      },
      xAxis: {
        type: "category",
        data: trendRuns.map((run) =>
          `${run.runDate.slice(5)}${run.kind === "retry" ? "·R" : ""}`,
        ),
        axisLabel: labelStyle,
        axisTick: { show: false },
        axisLine: { lineStyle: { color: separatorColor } },
      },
      yAxis: {
        type: "value",
        minInterval: 1,
        axisLabel: labelStyle,
        splitLine: { lineStyle: { color: separatorColor, opacity: 0.5 } },
      },
      series: [
        {
          name: t("cloud_page.checkin.stat_success"),
          type: "bar",
          stack: "total",
          barMaxWidth: 22,
          itemStyle: { color: CHECKIN_COLOR.success, borderRadius: [0, 0, 3, 3] },
          data: trendRuns.map((run) => run.succeeded),
        },
        {
          name: t("cloud_page.checkin.stat_already"),
          type: "bar",
          stack: "total",
          barMaxWidth: 22,
          itemStyle: { color: CHECKIN_COLOR.already },
          data: trendRuns.map((run) => run.alreadySigned),
        },
        {
          name: t("cloud_page.checkin.stat_failed"),
          type: "bar",
          stack: "total",
          barMaxWidth: 22,
          itemStyle: { color: CHECKIN_COLOR.failed, borderRadius: [3, 3, 0, 0] },
          data: trendRuns.map((run) => run.failed),
        },
      ],
    };
  }, [trendRuns, mutedColor, separatorColor, t]);

  const trendEvents = useMemo(
    () => ({
      click: (params: { dataIndex?: number }) => {
        const run =
          params.dataIndex !== undefined ? trendRuns[params.dataIndex] : undefined;
        if (run) void handleOpenRun(run.id);
      },
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [trendRuns],
  );

  const recentRuns = useMemo(() => runs.slice(0, 5), [runs]);

  return (
    <div className="mx-auto max-w-6xl space-y-5 pb-12">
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
              isDisabled={initializing || !loggedIn}
              startContent={
                <RefreshIcon className={`h-4 w-4${refreshing ? " animate-spin" : ""}`} />
              }
            >
              {t(refreshing ? "cloud_page.refreshing" : "cloud_page.refresh")}
            </GlassButton>
            <GlassButton
              variant="secondary"
              size="sm"
              onPress={() => navigate("/cloud/settings")}
              startContent={<SettingsIcon className="h-4 w-4" />}
            >
              {t("cloud_page.overview.settings_entry")}
            </GlassButton>
          </>
        }
      />

      {/* 服务状态条：健康/不可达 + 快捷入口 */}
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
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
        {health && (
          <span>
            {health.service} v{health.version} ·{" "}
            {config?.baseUrl === config?.defaultBaseUrl
              ? t("cloud_page.section_server.default_badge")
              : config?.baseUrl}
          </span>
        )}
        <button
          type="button"
          className="text-primary hover:underline"
          onClick={() => navigate("/cloud/settings")}
        >
          {t("cloud_page.overview.server_config_hint")}
        </button>
        {config?.baseUrl && (
          <button
            type="button"
            className="ml-auto inline-flex items-center gap-1 text-primary hover:underline"
            onClick={() => void handleOpenDashboard()}
          >
            <ExternalLinkIcon className="h-3.5 w-3.5" />
            {t("cloud_page.open_dashboard")}
          </button>
        )}
      </div>

      {initializing ? (
        <GlassCard className="border border-separator/90 p-4 sm:p-6">
          <div className="flex items-center justify-center gap-2 py-16 text-sm text-muted">
            <LoadingIcon className="h-5 w-5 animate-spin" />
            {t("cloud_page.loading")}
          </div>
        </GlassCard>
      ) : !loggedIn ? (
        <>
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

          <div className="grid gap-4 lg:grid-cols-2">
            <GlassCard className="space-y-4 border border-separator/90 p-4 sm:p-6">
              <div className="flex items-center gap-2">
                <LogInIcon className="h-5 w-5 text-primary" />
                <h2 className="text-base font-semibold">
                  {t("cloud_page.auth.title")}
                </h2>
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
                <div className="space-y-4">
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
                    <div className="space-y-1.5">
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

            <GlassCard className="flex flex-col justify-between gap-4 border border-separator/90 p-4 sm:p-6">
              <div className="space-y-2">
                <div className="flex items-center gap-2">
                  <SettingsIcon className="h-5 w-5 text-primary" />
                  <h2 className="text-base font-semibold">
                    {t("cloud_page.overview.advanced_title")}
                  </h2>
                </div>
                <p className="text-sm leading-relaxed text-muted">
                  {t("cloud_page.overview.advanced_desc")}
                </p>
              </div>
              <GlassButton
                variant="outline"
                size="sm"
                className="self-start"
                onPress={() => navigate("/cloud/settings")}
                endContent={<RefreshIcon className="h-4 w-4" />}
              >
                {t("cloud_page.overview.settings_entry")}
              </GlassButton>
            </GlassCard>
          </div>
        </>
      ) : (
        <>
          {/* 未上传数据的一次性引导 */}
          {user && !user.dataUploadedAt && (
            <GlassCard className="flex flex-wrap items-center justify-between gap-3 border border-warning/40 p-4">
              <div className="min-w-0">
                <p className="text-sm font-medium">
                  {t("cloud_page.overview.upload_hint")}
                </p>
                <p className="mt-0.5 text-xs leading-relaxed text-muted">
                  {t("cloud_page.overview.upload_hint_desc")}
                </p>
              </div>
              <GlassButton
                variant="primary"
                size="sm"
                onPress={() => navigate("/cloud/settings")}
                startContent={<UploadIcon className="h-4 w-4" />}
              >
                {t("cloud_page.overview.upload_action")}
              </GlassButton>
            </GlassCard>
          )}

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
            {/* 今日签到环形图 */}
            <GlassCard className="space-y-3 border border-separator/90 p-4 sm:p-5 lg:col-span-7">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <CalendarIcon className="h-5 w-5 text-primary" />
                  <h2 className="text-base font-semibold">
                    {t("cloud_page.overview.today_title")}
                  </h2>
                </div>
                <GlassChip size="sm" variant="outline">
                  {overview
                    ? `${overview.today.date} · ${overview.schedule.timezone}`
                    : "—"}
                </GlassChip>
              </div>

              {!overview ? (
                <EmptyChart text={t("cloud_page.loading")} />
              ) : overview.roles.total === 0 ? (
                <EmptyChart text={t("cloud_page.overview.no_roles")} />
              ) : (
                <div className="flex flex-col gap-4 sm:flex-row sm:items-center">
                  <div className="relative mx-auto h-44 w-44 shrink-0">
                    <EChart option={checkinOption} className="h-full w-full" onEvents={checkinEvents} />
                    <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
                      <span className="text-2xl font-semibold tabular-nums text-foreground">
                        {overview.roles.success +
                          overview.roles.alreadySigned +
                          overview.roles.failed}
                        <span className="text-sm text-muted">
                          /{overview.roles.cloudSignEnabled}
                        </span>
                      </span>
                      <span className="text-[11px] text-muted">
                        {t("cloud_page.overview.done_count")}
                      </span>
                    </div>
                  </div>
                  <div className="grid flex-1 grid-cols-2 gap-2 sm:grid-cols-3">
                    {checkinSegments
                      .filter((segment) => segment.key !== "disabled")
                      .map((segment) => (
                        <StatTile
                          key={segment.key}
                          label={segment.label}
                          value={segment.value}
                          color={segment.color}
                          onClick={() => openRoles(segment.filter)}
                        />
                      ))}
                    <StatTile
                      label={t("cloud_page.checkin.stat_enabled")}
                      value={overview.roles.cloudSignEnabled}
                      onClick={() => openRoles("all")}
                    />
                    <StatTile
                      label={t("cloud_page.checkin.stat_total")}
                      value={overview.roles.total}
                      onClick={() => openRoles("all")}
                    />
                  </div>
                </div>
              )}

              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-separator/70 pt-3 text-xs text-muted">
                <span className="inline-flex items-center gap-1">
                  <SearchIcon className="h-3.5 w-3.5" />
                  {t("cloud_page.overview.click_segments")}
                </span>
                {overview && (
                  <>
                    <span>
                      {t("cloud_page.checkin.next_primary")}:{" "}
                      {formatCountdown(overview.schedule.nextPrimaryAt, i18n.language)}
                    </span>
                    {overview.activeRun && (
                      <span className="text-primary">
                        {t("cloud_page.checkin.active_run", {
                          kind: runKindLabel(overview.activeRun.kind),
                          done:
                            overview.activeRun.succeeded +
                            overview.activeRun.alreadySigned +
                            overview.activeRun.failed,
                          total: overview.activeRun.total,
                        })}
                      </span>
                    )}
                  </>
                )}
              </div>
            </GlassCard>

            {/* 账号摘要 */}
            <GlassCard className="flex flex-col gap-3 border border-separator/90 p-4 sm:p-5 lg:col-span-5">
              <div className="flex items-center gap-2">
                <AccountIcon className="h-5 w-5 text-primary" />
                <h2 className="text-base font-semibold">
                  {t("cloud_page.account.title")}
                </h2>
              </div>
              {user && (
                <>
                  <div className="flex items-center gap-3">
                    <button
                      type="button"
                      onClick={() => setAvatarOpen(true)}
                      title={t("cloud_page.avatar.title")}
                      className="group relative h-11 w-11 shrink-0 cursor-pointer overflow-hidden rounded-xl border border-separator/70"
                    >
                      <span className="flex h-full w-full items-center justify-center bg-primary/10 text-primary">
                        <AccountIcon className="h-5 w-5" />
                      </span>
                      {user.avatarUrl && config?.baseUrl ? (
                        <img
                          src={`${config.baseUrl.replace(/\/+$/, "")}${user.avatarUrl}`}
                          alt=""
                          className="absolute inset-0 h-full w-full object-cover"
                          onError={(event) => {
                            event.currentTarget.style.display = "none";
                          }}
                        />
                      ) : null}
                      <span className="absolute inset-0 flex items-center justify-center bg-black/45 text-white opacity-0 transition-opacity group-hover:opacity-100">
                        <CameraIcon className="h-4 w-4" />
                      </span>
                    </button>
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-foreground">
                        {user.displayName || user.email}
                      </p>
                      <p className="truncate text-xs text-muted">{user.email}</p>
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <GlassChip
                      size="sm"
                      variant="soft"
                      color={user.cloudEnabled ? "success" : "warning"}
                    >
                      {t(
                        user.cloudEnabled
                          ? "cloud_page.account.cloud_enabled"
                          : "cloud_page.badge.checkin_off",
                      )}
                    </GlassChip>
                    <GlassChip
                      size="sm"
                      variant="soft"
                      color={user.dataUploadedAt ? "success" : "default"}
                    >
                      {t(
                        user.dataUploadedAt
                          ? "cloud_page.upload.status_uploaded"
                          : "cloud_page.upload.status_not_uploaded",
                      )}
                    </GlassChip>
                    <GlassChip size="sm" variant="outline">
                      {t("cloud_page.upload.accounts_count")} {user.accountCount}
                    </GlassChip>
                    <GlassChip size="sm" variant="outline">
                      {t("cloud_page.upload.roles_count")} {user.roleCount}
                    </GlassChip>
                  </div>
                  {overview && (
                    <div className="grid grid-cols-2 gap-2">
                      <InfoTile
                        label={t("cloud_page.checkin.today_primary")}
                        value={todayRunText(overview.today.primaryRun)}
                      />
                      <InfoTile
                        label={t("cloud_page.checkin.today_retry")}
                        value={todayRunText(overview.today.retryRun)}
                      />
                    </div>
                  )}
                  <div className="mt-auto flex flex-wrap justify-end gap-2">
                    <GlassButton
                      variant="tertiary"
                      size="sm"
                      onPress={() => navigate("/cloud/settings")}
                    >
                      {t("cloud_page.overview.settings_entry")}
                    </GlassButton>
                    <GlassButton
                      variant="secondary"
                      size="sm"
                      onPress={() => void promptSync()}
                      isDisabled={busy !== null}
                      startContent={<CloudIcon className="h-4 w-4" />}
                    >
                      {t("cloud_page.sync.button")}
                    </GlassButton>
                  </div>
                </>
              )}
            </GlassCard>

            {/* 抽卡记录同步摘要 */}
            <GlassCard className="space-y-3 border border-separator/90 p-4 sm:p-5 lg:col-span-5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <GachaIcon className="h-5 w-5 text-primary" />
                  <h2 className="text-base font-semibold">
                    {t("cloud_page.gacha.title")}
                  </h2>
                </div>
                <GlassButton
                  variant="tertiary"
                  size="sm"
                  onPress={() => openGacha("all")}
                  isDisabled={!gachaStore.loaded}
                >
                  {t("cloud_page.overview.manage")}
                </GlassButton>
              </div>
              {gachaStore.summary.total === 0 ? (
                <EmptyChart
                  text={
                    gachaStore.error ?? t("cloud_page.gacha.empty")
                  }
                />
              ) : (
                <div className="flex flex-col gap-4 sm:flex-row sm:items-center">
                  <div className="relative mx-auto h-36 w-36 shrink-0">
                    <EChart option={gachaOption} className="h-full w-full" onEvents={gachaEvents} />
                    <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
                      <span className="text-xl font-semibold tabular-nums text-foreground">
                        {gachaStore.summary.total}
                      </span>
                      <span className="text-[10px] text-muted">
                        {t("cloud_page.overview.roles_count")}
                      </span>
                    </div>
                  </div>
                  <div className="flex-1 space-y-1.5">
                    {gachaSegments.map((segment) => (
                      <button
                        key={segment.state}
                        type="button"
                        disabled={segment.value === 0}
                        onClick={() => openGacha(segment.state)}
                        className="flex w-full items-center gap-2 rounded-lg px-2 py-1 text-left text-xs transition-colors enabled:hover:bg-foreground/5 disabled:opacity-50"
                      >
                        <span
                          aria-hidden
                          className="h-2 w-2 shrink-0 rounded-full"
                          style={{ backgroundColor: segment.color }}
                        />
                        <span className="flex-1 truncate text-muted">
                          {segment.label}
                        </span>
                        <span className="tabular-nums font-medium text-foreground">
                          {segment.value}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </GlassCard>

            {/* 任务趋势 */}
            <GlassCard className="space-y-3 border border-separator/90 p-4 sm:p-5 lg:col-span-7">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <ChartIcon className="h-5 w-5 text-primary" />
                  <h2 className="text-base font-semibold">
                    {t("cloud_page.overview.trend_title")}
                  </h2>
                </div>
                <span className="text-xs text-muted">
                  {t("cloud_page.overview.trend_desc")}
                </span>
              </div>
              {!trendOption ? (
                <EmptyChart text={t("cloud_page.history.empty")} />
              ) : (
                <EChart option={trendOption} className="h-48 w-full" onEvents={trendEvents} />
              )}
            </GlassCard>

            {/* 最近任务 */}
            <GlassCard className="space-y-3 border border-separator/90 p-4 sm:p-5 lg:col-span-12">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <UsersIcon className="h-5 w-5 text-primary" />
                  <h2 className="text-base font-semibold">
                    {t("cloud_page.overview.recent_title")}
                  </h2>
                </div>
              </div>
              {recentRuns.length === 0 ? (
                <p className="py-6 text-center text-sm text-muted">
                  {t("cloud_page.history.empty")}
                </p>
              ) : (
                <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
                  {recentRuns.map((run) => (
                    <button
                      key={run.id}
                      type="button"
                      onClick={() => void handleOpenRun(run.id)}
                      className="flex flex-col gap-1.5 rounded-xl border border-separator/70 p-3 text-left transition-colors hover:border-primary/50"
                    >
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
                        <span className="ml-auto text-xs text-muted">
                          {formatRelative(run.startedAt, i18n.language)}
                        </span>
                      </div>
                      <p className="text-xs text-muted">{runCountsText(run)}</p>
                      {run.error && (
                        <p className="line-clamp-2 break-words text-xs text-danger-text">
                          {run.error}
                        </p>
                      )}
                    </button>
                  ))}
                </div>
              )}
            </GlassCard>
          </div>
        </>
      )}

      {/* 签到角色下钻 */}
      <CheckinRolesModal
        open={rolesOpen}
        onOpenChange={setRolesOpen}
        initialStatus={rolesFilter}
        onChanged={() => void loadAccountData()}
      />

      {/* 抽卡同步详情 */}
      <GachaSyncModal
        open={gachaOpen}
        onOpenChange={setGachaOpen}
        initialFilter={gachaFilter}
      />

      {/* 本地头像上传（裁剪缩放 + Turnstile） */}
      <AvatarUploadModal
        isOpen={avatarOpen}
        onClose={() => setAvatarOpen(false)}
        siteKey={turnstileEnabled ? (health?.turnstile?.siteKey ?? null) : null}
        hasAvatar={Boolean(user?.avatarUrl)}
        onChanged={() => void refreshCloudSession()}
      />

      {/* 任务详情 */}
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
                    <p className="text-sm text-muted">{runCountsText(detail.run)}</p>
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
                                  {t(`cloud_page.roles.game_${item.game}`)}
                                </GlassChip>
                                <GlassChip
                                  size="sm"
                                  variant="soft"
                                  color={
                                    item.status === "success"
                                      ? "success"
                                      : item.status === "already_signed"
                                        ? "primary"
                                        : item.status === "failed"
                                          ? "danger"
                                          : "default"
                                  }
                                >
                                  {t(`cloud_page.status.${item.status}`)}
                                </GlassChip>
                              </div>
                              <span className="text-xs text-muted">
                                {formatTime(item.finishedAt, i18n.language)}
                              </span>
                            </div>
                            <p className="break-all text-xs text-muted">
                              {t("cloud_page.history.account")}:{" "}
                              {item.accountUserId} · {t("cloud_page.history.role")}{" "}
                              {item.roleId}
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
                                  {(item.durationMs / 1000).toFixed(1)}s
                                </span>
                              )}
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

      {/* 本地/云端数据差异 */}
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
                <GlassModal.Heading>{t("cloud_page.sync.title")}</GlassModal.Heading>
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

                    {syncChoice === "cloud" &&
                      (consentAlreadyGranted ? (
                        <p className="text-xs text-muted">
                          {t("cloud_page.sync.consent_granted", {
                            version: user?.consentVersion ?? "",
                          })}{" "}
                          <AgreementLink />
                        </p>
                      ) : (
                        <GlassCheckbox
                          className="items-start"
                          isSelected={syncConsentChecked}
                          onValueChange={setSyncConsentChecked}
                          disabled={syncBusy !== null}
                        >
                          <span className="text-xs leading-relaxed text-muted">
                            {t("cloud_page.consent.agree_prefix")}
                            <AgreementLink />
                          </span>
                        </GlassCheckbox>
                      ))}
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
