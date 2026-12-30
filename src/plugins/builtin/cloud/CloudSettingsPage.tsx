import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import {
  GlassAlertDialogCompound as GlassAlertDialog,
  GlassButton,
  GlassCard,
  GlassCheckbox,
  GlassChip,
  GlassInput,
  GlassSwitch,
  type GlassChipTone,
} from "@/components/ui/glass";
import { PageHeader } from "@/components/ui/page-header";
import { pushGlobalAlert } from "@/components/ui/global-alert";
import {
  AlertTriangleIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CloudIcon,
  GlobeIcon,
  InfoIcon,
  LoadingIcon,
  LogOutIcon,
  RefreshIcon,
  ServerIcon,
  UploadIcon,
} from "@/components/ui/app-icon";
import {
  AccountIcon,
  CalendarIcon,
  GachaIcon,
  SettingsIcon,
  TrashIcon,
} from "@/components/icons";
import {
  cloudDeleteData,
  cloudGetConfig,
  cloudGetData,
  cloudHealth,
  cloudLogout,
  cloudMe,
  cloudSetBaseUrl,
  cloudUpdateMe,
  cloudUploadData,
  type CloudConfig,
  type CloudDataSummary,
  type CloudHealth,
  type CloudMeResponse,
  type CloudUser,
} from "@/utils/cloudService";
import { InfoTile, SectionHeading } from "./widgets";
import { GachaSyncModal } from "./GachaSyncModal";
import {
  refreshCloudSession,
  refreshGachaRoles,
  runAutoSyncOnce,
  runAutoUploadOnce,
  useAutoSyncPreference,
  useAutoUploadPreference,
  useGachaSyncStore,
} from "./syncStore";
import { AgreementLink } from "./AgreementModal";
import { formatTime, GACHA_STATE_COLOR } from "./shared";

/**
 * 云端插件设置页：承载从概览页移出的全部复杂配置——
 * 服务地址、会话/数据详情、账号偏好、数据上传授权、抽卡同步策略。
 */
export default function CloudSettingsPage() {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();

  const [initializing, setInitializing] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [config, setConfig] = useState<CloudConfig | null>(null);
  const [baseUrlInput, setBaseUrlInput] = useState("");
  const [health, setHealth] = useState<CloudHealth | null>(null);
  const [healthError, setHealthError] = useState<string | null>(null);

  const [user, setUser] = useState<CloudUser | null>(null);
  const [me, setMe] = useState<CloudMeResponse | null>(null);
  const [displayNameInput, setDisplayNameInput] = useState("");
  const [data, setData] = useState<CloudDataSummary | null>(null);
  const [consentChecked, setConsentChecked] = useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);

  const [gachaModalOpen, setGachaModalOpen] = useState(false);
  const store = useGachaSyncStore();
  const { mode: autoSync, update: setAutoSync } = useAutoSyncPreference();
  const { enabled: autoUpload, update: setAutoUpload } = useAutoUploadPreference();

  const loggedIn = Boolean(config?.loggedIn);
  const consentVersion =
    data?.consent.requiredVersion ||
    me?.requiredConsentVersion ||
    health?.consentVersion ||
    "";
  // 一次性同意：服务端已记录有效同意（版本一致）时不再要求勾选协议。
  const consentAlreadyGranted = Boolean(
    user?.consentGranted &&
      user.consentVersion &&
      (!consentVersion || user.consentVersion === consentVersion),
  );

  const applyUser = useCallback((next: CloudUser) => {
    setUser(next);
    setConfig((prev) => (prev ? { ...prev, user: next, loggedIn: true } : prev));
    setMe((prev) => (prev ? { ...prev, user: next } : prev));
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

  const loadAccountData = useCallback(async () => {
    const cfgResult = await cloudGetConfig();
    if (cfgResult.ok) {
      setConfig(cfgResult.value);
      setBaseUrlInput(cfgResult.value.baseUrl);
      setUser(cfgResult.value.user);
    } else {
      setError(cfgResult.error);
    }
    if (!cfgResult.ok || !cfgResult.value.loggedIn) {
      setMe(null);
      setData(null);
      setInitializing(false);
      void refreshCloudSession();
      return;
    }
    const [meResult, dataResult] = await Promise.all([cloudMe(), cloudGetData()]);
    if (meResult.ok) {
      setMe(meResult.value);
      applyUser(meResult.value.user);
      setError(null);
    } else {
      setError(meResult.error);
    }
    if (dataResult.ok) setData(dataResult.value);
    setInitializing(false);
    void refreshCloudSession();
  }, [applyUser]);

  useEffect(() => {
    setDisplayNameInput(user?.displayName ?? "");
  }, [user?.displayName]);

  useEffect(() => {
    void loadAccountData();
    void loadHealth();
    void refreshGachaRoles();
  }, [loadAccountData, loadHealth]);

  // 进入设置页静默跑一轮档案自动上传与抽卡同步；后台 10 分钟循环由 startAutoSyncLoop 负责，
  // runAuto*Once 自带在途去重，不会与循环或彼此重复触发。
  useEffect(() => {
    if (!loggedIn) return;
    void runAutoUploadOnce();
    void runAutoSyncOnce();
  }, [loggedIn]);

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
        setConsentChecked(false);
      }
      await loadHealth(result.value.baseUrl);
      void refreshCloudSession();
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
    setConsentChecked(false);
    void refreshCloudSession();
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
    void refreshCloudSession();
    setBusy(null);
  };

  const handleUpload = async () => {
    if (!consentAlreadyGranted && !consentChecked) {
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
      auto: true,
    });
    if (result.ok) {
      setConsentChecked(false);
      if (result.value.user) applyUser(result.value.user);
      pushGlobalAlert(
        "success",
        t(
          result.value.skipped
            ? "cloud_page.upload.in_sync"
            : "cloud_page.upload.upload_success",
        ),
      );
      const dataResult = await cloudGetData();
      if (dataResult.ok) setData(dataResult.value);
    } else {
      setError(result.error);
      pushGlobalAlert("danger", t("cloud_page.upload.upload_failed"));
    }
    setBusy(null);
  };

  const handleDeleteData = async () => {
    setBusy("delete");
    const result = await cloudDeleteData();
    if (result.ok) {
      applyUser(result.value.user);
      setConsentChecked(false);
      pushGlobalAlert("success", t("cloud_page.upload.delete_success"));
      const dataResult = await cloudGetData();
      if (dataResult.ok) setData(dataResult.value);
    } else {
      setError(result.error);
      pushGlobalAlert("danger", t("cloud_page.upload.delete_failed"));
    }
    setConfirmDeleteOpen(false);
    setBusy(null);
  };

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

  const displayNameDirty = (user?.displayName ?? "") !== displayNameInput.trim();

  if (initializing) {
    return (
      <div className="mx-auto max-w-4xl space-y-6 pb-12">
        <GlassCard className="border border-separator/90 p-4 sm:p-6">
          <div className="flex items-center justify-center gap-2 py-16 text-sm text-muted">
            <LoadingIcon className="h-5 w-5 animate-spin" />
            {t("cloud_page.loading")}
          </div>
        </GlassCard>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-4xl space-y-5 pb-12">
      <PageHeader
        id="cloud-settings-header"
        title={t("cloud_page.settings.title")}
        description={t("cloud_page.settings.desc")}
        actions={
          <GlassButton
            variant="outline"
            size="sm"
            onPress={() => navigate("/cloud")}
            startContent={<ChevronLeftIcon className="h-4 w-4" />}
          >
            {t("cloud_page.settings.back")}
          </GlassButton>
        }
      />

      {error && (
        <GlassCard className="border border-danger/40 p-4 text-sm leading-relaxed text-danger-text">
          {error}
        </GlassCard>
      )}

      {/* 服务器连接 */}
      <GlassCard className="space-y-4 border border-separator/90 p-4 sm:p-6">
        <SectionHeading
          icon={<ServerIcon className="h-5 w-5" />}
          title={t("cloud_page.settings.server_title")}
          desc={t("cloud_page.settings.server_desc")}
          right={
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
          }
        />

        <div className="space-y-2">
          <label
            htmlFor="cloud-settings-base-url"
            className="block text-sm font-medium text-foreground"
          >
            {t("cloud_page.section_server.url_label")}
          </label>
          <div className="flex flex-col gap-2 sm:flex-row">
            <GlassInput
              id="cloud-settings-base-url"
              value={baseUrlInput}
              onValueChange={setBaseUrlInput}
              placeholder={t("cloud_page.section_server.url_placeholder")}
              disabled={busy !== null}
              startContent={<GlobeIcon className="h-4 w-4" />}
            />
            <div className="flex shrink-0 gap-2">
              <GlassButton
                variant="primary"
                onPress={() => void saveBaseUrl(baseUrlInput)}
                isLoading={busy === "save-url"}
                isDisabled={busy !== null}
              >
                {t("cloud_page.section_server.save")}
              </GlassButton>
              <GlassButton
                variant="secondary"
                onPress={() => void handleTestHealth()}
                isDisabled={busy !== null}
                startContent={
                  <RefreshIcon
                    className={`h-4 w-4${busy === "test-url" ? " animate-spin" : ""}`}
                  />
                }
              >
                {t("cloud_page.section_server.test")}
              </GlassButton>
              {config && config.baseUrl !== config.defaultBaseUrl && (
                <GlassButton
                  variant="tertiary"
                  onPress={() => void saveBaseUrl(config.defaultBaseUrl)}
                  isDisabled={busy !== null}
                >
                  {t("cloud_page.section_server.reset_default")}
                </GlassButton>
              )}
            </div>
          </div>
          <p className="text-xs text-muted">{t("cloud_page.section_server.url_hint")}</p>
          {config && config.baseUrl === config.defaultBaseUrl && (
            <GlassChip size="sm" variant="outline">
              {t("cloud_page.section_server.default_badge")}
            </GlassChip>
          )}
        </div>

        {health && (
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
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
          <div className="space-y-2 border-t border-separator/70 pt-4">
            <p className="text-sm font-medium">
              {t("cloud_page.status_bar.session_title")}
            </p>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              <InfoTile label={t("cloud_page.account.email")} value={user.email} />
              <InfoTile label={t("cloud_page.account.user_id")} value={user.id} mono />
              <InfoTile
                label={t("cloud_page.account.expires_at")}
                value={formatTime(config?.expiresAt, i18n.language)}
              />
            </div>
          </div>
        )}
      </GlassCard>

      {!loggedIn ? (
        <GlassCard className="flex flex-wrap items-center justify-between gap-3 border border-separator/90 p-4 sm:p-6">
          <div className="min-w-0">
            <p className="text-sm font-medium">{t("cloud_page.settings.login_required")}</p>
            <p className="mt-0.5 text-xs text-muted">
              {t("cloud_page.settings.login_required_desc")}
            </p>
          </div>
          <GlassButton
            variant="primary"
            size="sm"
            onPress={() => navigate("/cloud")}
            endContent={<ChevronRightIcon className="h-4 w-4" />}
          >
            {t("cloud_page.auth.login")}
          </GlassButton>
        </GlassCard>
      ) : (
        <>
          {/* 账号偏好 */}
          <GlassCard className="space-y-4 border border-separator/90 p-4 sm:p-6">
            <SectionHeading
              icon={<AccountIcon className="h-5 w-5" />}
              title={t("cloud_page.settings.account_title")}
            />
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
                    <p className="truncate text-sm text-muted">{user.email}</p>
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                  <div className="space-y-1.5">
                    <label
                      htmlFor="cloud-settings-display-name"
                      className="block text-sm font-medium text-foreground"
                    >
                      {t("cloud_page.account.display_name")}
                    </label>
                    <div className="flex gap-2">
                      <GlassInput
                        id="cloud-settings-display-name"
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
                      onValueChange={(value) => void handleToggleCloudEnabled(value)}
                      isDisabled={busy !== null}
                    >
                      <GlassSwitch.Control>
                        <GlassSwitch.Thumb />
                      </GlassSwitch.Control>
                    </GlassSwitch>
                  </div>
                </div>

                <div className="flex justify-end border-t border-separator/70 pt-4">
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
              </>
            )}
          </GlassCard>

          {/* 数据上传与授权 */}
          <GlassCard className="space-y-4 border border-separator/90 p-4 sm:p-6">
            <SectionHeading
              icon={<UploadIcon className="h-5 w-5" />}
              title={t("cloud_page.settings.upload_title")}
              desc={t("cloud_page.upload.desc")}
              right={
                <GlassChip
                  size="sm"
                  color={data?.uploaded ? "success" : "default"}
                  variant="soft"
                >
                  {t(
                    data?.uploaded
                      ? "cloud_page.upload.status_uploaded"
                      : "cloud_page.upload.status_not_uploaded",
                  )}
                </GlassChip>
              }
            />

            {data && (
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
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
            )}
            {data && !data.consent.granted && (
              <GlassChip size="sm" color="warning" variant="soft">
                {t("cloud_page.upload.consent_missing")}
              </GlassChip>
            )}
            {data?.consent.granted && data.consent.version && consentVersion && data.consent.version !== consentVersion && (
              <GlassChip size="sm" color="warning" variant="soft">
                {t("cloud_page.upload.consent_version_mismatch")}
              </GlassChip>
            )}

            <div className="space-y-2 rounded-xl border border-separator/70 p-3">
              <p className="text-sm font-medium">
                {t("cloud_page.upload.consent_label")}{" "}
                <AgreementLink />
              </p>
              <ul className="list-disc space-y-1.5 pl-4 text-xs leading-relaxed text-muted">
                <li>{t("cloud_page.upload.consent_point_credentials")}</li>
                <li>{t("cloud_page.upload.consent_point_storage")}</li>
                <li>{t("cloud_page.upload.consent_point_client")}</li>
                <li>{t("cloud_page.upload.consent_point_revoke")}</li>
                <li>{t("cloud_page.upload.consent_point_shared")}</li>
              </ul>
            </div>

            {consentAlreadyGranted ? (
              <div className="flex flex-wrap items-center gap-2">
                <GlassChip size="sm" variant="soft" color="success">
                  {t("cloud_page.consent.agreed", {
                    version: user?.consentVersion ?? "",
                  })}
                </GlassChip>
                <span className="text-xs text-muted">
                  {t("cloud_page.consent.no_repeat_hint")}
                </span>
              </div>
            ) : (
              <GlassCheckbox
                className="items-start"
                isSelected={consentChecked}
                onValueChange={setConsentChecked}
                disabled={busy === "upload"}
              >
                <span className="text-sm leading-relaxed">
                  {t("cloud_page.consent.agree_prefix")}
                  <AgreementLink />
                </span>
              </GlassCheckbox>
            )}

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
              {data?.uploaded && (
                <GlassButton
                  variant="outline"
                  onPress={() => setConfirmDeleteOpen(true)}
                  isDisabled={busy !== null}
                  startContent={<TrashIcon className="h-4 w-4" />}
                >
                  {t("cloud_page.upload.delete_button")}
                </GlassButton>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-separator/70 bg-background/30 px-3 py-2.5">
              <div className="min-w-0">
                <p className="text-sm font-medium">
                  {t("cloud_page.upload.auto_title")}
                </p>
                <p className="mt-0.5 text-xs leading-relaxed text-muted">
                  {t("cloud_page.upload.auto_desc")}
                </p>
              </div>
              <GlassSwitch
                isSelected={autoUpload === true}
                onValueChange={(value) => {
                  setAutoUpload(value);
                  if (value) void runAutoUploadOnce();
                }}
                isDisabled={autoUpload === null || !loggedIn}
              >
                <GlassSwitch.Control>
                  <GlassSwitch.Thumb />
                </GlassSwitch.Control>
              </GlassSwitch>
            </div>

            {data && data.accounts.length > 0 && (
              <div className="space-y-2 border-t border-separator/70 pt-4">
                <p className="text-sm font-medium">
                  {t("cloud_page.upload.accounts_title")}
                </p>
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
          </GlassCard>

          {/* 抽卡记录同步策略 */}
          <GlassCard className="space-y-4 border border-separator/90 p-4 sm:p-6">
            <SectionHeading
              icon={<GachaIcon className="h-5 w-5" />}
              title={t("cloud_page.settings.gacha_title")}
              desc={t("cloud_page.gacha.desc")}
            />

            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-separator/70 bg-background/30 px-3 py-2.5">
              <div className="min-w-0">
                <p className="text-sm font-medium">
                  {t("cloud_page.gacha.auto_sync_title")}
                </p>
                <p className="mt-0.5 text-xs leading-relaxed text-muted">
                  {t("cloud_page.gacha.auto_sync_desc")}
                </p>
              </div>
              <GlassSwitch
                isSelected={autoSync === "on"}
                onValueChange={(value) => {
                  setAutoSync(value ? "on" : "off");
                  if (value && loggedIn) void runAutoSyncOnce();
                }}
                isDisabled={autoSync === null || !loggedIn}
              >
                <GlassSwitch.Control>
                  <GlassSwitch.Thumb />
                </GlassSwitch.Control>
              </GlassSwitch>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {store.summary.total > 0 ? (
                (["localNewer", "remoteNewer", "upToDate", "never", "unauthorized"] as const).map(
                  (state) => (
                    <GlassChip key={state} size="sm" variant="soft">
                      <span
                        aria-hidden
                        className="mr-1 h-1.5 w-1.5 rounded-full"
                        style={{ backgroundColor: GACHA_STATE_COLOR[state] }}
                      />
                      {t(`cloud_page.gacha.state_${state}`)} {store.summary.byState[state]}
                    </GlassChip>
                  ),
                )
              ) : (
                <p className="text-xs text-muted">{t("cloud_page.gacha.empty")}</p>
              )}
            </div>

            <div className="flex flex-wrap justify-end gap-2">
              <GlassButton
                variant="outline"
                size="sm"
                onPress={() => void refreshGachaRoles()}
                startContent={
                  <RefreshIcon
                    className={`h-4 w-4${store.loading ? " animate-spin" : ""}`}
                  />
                }
              >
                {t("cloud_page.gacha.refresh")}
              </GlassButton>
              <GlassButton
                variant="secondary"
                size="sm"
                onPress={() => setGachaModalOpen(true)}
                startContent={<SettingsIcon className="h-4 w-4" />}
              >
                {t("cloud_page.settings.manage_gacha")}
              </GlassButton>
            </div>
          </GlassCard>
        </>
      )}

      <GachaSyncModal open={gachaModalOpen} onOpenChange={setGachaModalOpen} />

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
    </div>
  );
}

