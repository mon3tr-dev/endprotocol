import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
  type MouseEvent,
} from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { revealItemInDir } from "@tauri-apps/plugin-opener";

import {
  GlassButton,
  GlassCard,
  GlassCheckbox,
  GlassModal,
  GlassSpinner,
  GlassSwitch,
} from "@/components/ui/glass";
import { confirmDialog } from "@/components/ui/confirm-dialog";
import {
  BellIcon,
  FolderIcon,
  GamepadIcon,
  PluginIcon,
  SettingsIcon,
  TerminalIcon,
  TrashIcon,
  PlusIcon,
  ChartIcon,
  UsersIcon,
} from "@/components/icons";
import {
  AlertTriangleIcon,
  CpuIcon,
  GlobeIcon,
  LinkIcon,
  RefreshIcon,
  ShieldCheckIcon,
} from "@/components/ui/app-icon";
import { cn } from "@/lib/utils";
import { PluginReadme } from "@/components/plugin-readme";
import { PluginMarketplace } from "@/components/plugin-marketplace";
import {
  checkPluginUpdate,
  disablePlugin,
  enablePlugin,
  getPluginInfoSnapshot,
  approvePluginPermissions,
  installPluginFromFolderPath,
  installPluginFromZipPath,
  readPluginReadme,
  refreshExternalPlugins,
  reloadPlugin,
  revokePluginPermissions,
  startNativePlugin,
  stopNativePlugin,
  uninstallPluginById,
  updatePlugin,
  usePluginInfos,
} from "@/plugins/runtime";
import { usePluginPages, findPluginSettingsPage } from "@/plugins/registry";
import { useGames } from "@/plugins/gameRegistry";
import {
  resolveLocalized,
  type PluginInfo,
  type PluginPermissions,
} from "@/plugins/types";
import {
  getPluginsDir,
  pickPluginFolder,
  pickPluginZip,
} from "@/utils/pluginService";
import logger from "@/utils/logger";
import { addMessage } from "@/utils/messageStore";

const STATUS_STYLE: Record<PluginInfo["status"], string> = {
  active: "bg-success/15 text-success-text",
  error: "bg-danger/15 text-danger-text",
  disabled: "bg-foreground/10 text-muted",
  loading: "bg-warning/15 text-warning-text",
  discovered: "bg-primary/15 text-primary-text",
  needs_approval: "bg-warning/15 text-warning-text",
};

const STATUS_KEY: Record<PluginInfo["status"], string> = {
  active: "plugins.status.active",
  error: "plugins.status.error",
  disabled: "plugins.status.disabled",
  loading: "plugins.status.loading",
  discovered: "plugins.status.discovered",
  needs_approval: "plugins.status.needs_approval",
};

const EMPTY_PERMISSIONS: PluginPermissions = {
  network: [],
  config: false,
  accounts: false,
  messages: false,
  browser: false,
  invoke: [],
  native: false,
};

/** 统计一组权限里被勾选的条目数（单个能力项与列表项各算 1 项）。 */
function countPermissions(p: PluginPermissions): number {
  return (
    p.network.length +
    (p.config ? 1 : 0) +
    (p.accounts ? 1 : 0) +
    (p.messages ? 1 : 0) +
    (p.browser ? 1 : 0) +
    (p.native ? 1 : 0) +
    p.invoke.length
  );
}

/**
 * 插件管理页：查看已安装插件（内置 + 本地目录）、运行时启用 / 停用 / 重载 /
 * 卸载 / 安装，全部无需重启应用（热插拔）。
 */
export default function PluginsPage() {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const infos = usePluginInfos();
  const pages = usePluginPages();
  const games = useGames();
  const [pluginsDir, setPluginsDir] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [installing, setInstalling] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [detailReadme, setDetailReadme] = useState<{
    loading: boolean;
    content: string | null;
  } | null>(null);
  const [updateBusyId, setUpdateBusyId] = useState<string | null>(null);
  const detailRequestRef = useRef<string | null>(null);
  const detailInfo = useMemo(
    () => infos.find((info) => info.id === detailId) ?? null,
    [infos, detailId],
  );
  const [permissionId, setPermissionId] = useState<string | null>(null);
  const [draftPermissions, setDraftPermissions] =
    useState<PluginPermissions>(EMPTY_PERMISSIONS);
  const [permissionBusy, setPermissionBusy] = useState(false);
  const permissionInfo = useMemo(
    () => infos.find((info) => info.id === permissionId) ?? null,
    [infos, permissionId],
  );

  const loadDir = useCallback(async () => {
    try {
      const dir = await getPluginsDir();
      setPluginsDir(dir);
    } catch (error) {
      logger.warn(`Failed to resolve plugins dir: ${String(error)}`, "Plugins");
    }
  }, []);

  useEffect(() => {
    void loadDir();
  }, [loadDir]);

  const contributionCounts = useMemo(() => {
    const counts = new Map<string, { pages: number; games: number }>();
    for (const page of pages) {
      const entry = counts.get(page.pluginId) ?? { pages: 0, games: 0 };
      entry.pages += 1;
      counts.set(page.pluginId, entry);
    }
    for (const game of games) {
      if (!game.pluginId) continue;
      const entry = counts.get(game.pluginId) ?? { pages: 0, games: 0 };
      entry.games += 1;
      counts.set(game.pluginId, entry);
    }
    return counts;
  }, [pages, games]);

  const errorText = (error: unknown) =>
    error instanceof Error ? error.message : String(error);

  const notifyError = (error: unknown) => {
    addMessage({
      type: "warn",
      title: t("plugins.operation_failed"),
      body: errorText(error),
      tag: "plugins",
    });
  };

  const handleRefresh = async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      await refreshExternalPlugins();
      await loadDir();
    } finally {
      setRefreshing(false);
    }
  };

  // 每次添加第三方插件都必须先确认风险警告
  const confirmThirdPartyWarning = async (): Promise<boolean> =>
    confirmDialog({
      title: t("plugins.third_party_warning_title"),
      body: (
        <div className="space-y-2 text-sm text-muted">
          <p>{t("plugins.third_party_warning_body_1")}</p>
          <p>{t("plugins.third_party_warning_body_2")}</p>
        </div>
      ),
      confirmText: t("plugins.third_party_warning_confirm"),
      cancelText: t("plugins.cancel"),
      tone: "danger",
    });

  const handleInstallFolder = async () => {
    if (installing) return;
    const confirmed = await confirmThirdPartyWarning();
    if (!confirmed) return;
    try {
      const source = await pickPluginFolder();
      if (!source) return;
      setInstalling(true);
      const manifest = await installPluginFromFolderPath(source);
      const name =
        resolveLocalized(manifest.name, i18n.language) || manifest.id;
      addMessage({
        type: "info",
        title: t("plugins.installed_message", { name }),
        tag: "plugins",
      });
      await loadDir();
    } catch (error) {
      notifyError(error);
    } finally {
      setInstalling(false);
    }
  };

  const handleInstallZip = async () => {
    if (installing) return;
    const confirmed = await confirmThirdPartyWarning();
    if (!confirmed) return;
    try {
      const source = await pickPluginZip();
      if (!source) return;
      setInstalling(true);
      const manifest = await installPluginFromZipPath(source);
      const name =
        resolveLocalized(manifest.name, i18n.language) || manifest.id;
      addMessage({
        type: "info",
        title: t("plugins.installed_message", { name }),
        tag: "plugins",
      });
      await loadDir();
    } catch (error) {
      notifyError(error);
    } finally {
      setInstalling(false);
    }
  };

  const handleToggle = async (info: PluginInfo, next: boolean) => {
    if (busyId) return;
    setBusyId(info.id);
    try {
      if (next) await enablePlugin(info.id);
      else await disablePlugin(info.id);
    } catch (error) {
      notifyError(error);
    } finally {
      setBusyId(null);
    }
  };

  const handleReload = async (info: PluginInfo) => {
    if (busyId) return;
    setBusyId(info.id);
    try {
      await reloadPlugin(info.id);
    } catch (error) {
      notifyError(error);
    } finally {
      setBusyId(null);
    }
  };

  const handleUninstall = async (info: PluginInfo) => {
    if (busyId) return;
    const name = resolveLocalized(info.manifest.name, i18n.language) || info.id;
    const isBuiltinOverride = info.source === "builtin" && Boolean(info.dir);
    const confirmed = await confirmDialog({
      title: t(
        isBuiltinOverride
          ? "plugins.remove_override_confirm_title"
          : "plugins.uninstall_confirm_title",
      ),
      body: t(
        isBuiltinOverride
          ? "plugins.remove_override_confirm_body"
          : "plugins.uninstall_confirm_body",
        { name },
      ),
      confirmText: t(
        isBuiltinOverride ? "plugins.remove_override" : "plugins.uninstall",
      ),
      cancelText: t("plugins.cancel"),
      tone: "danger",
    });
    if (!confirmed) return;
    setBusyId(info.id);
    try {
      await uninstallPluginById(info.id);
      addMessage({
        type: "info",
        title: t(
          isBuiltinOverride
            ? "plugins.override_removed_message"
            : "plugins.uninstalled_message",
          { name },
        ),
        tag: "plugins",
      });
    } catch (error) {
      notifyError(error);
    } finally {
      setBusyId(null);
    }
  };

  const handleOpenDir = async () => {
    try {
      const dir = pluginsDir || (await getPluginsDir());
      if (dir) await revealItemInDir(dir);
    } catch (error) {
      notifyError(error);
    }
  };

  const openDetail = (info: PluginInfo) => {
    detailRequestRef.current = info.id;
    setDetailId(info.id);
    if (info.id.startsWith("__invalid__:")) {
      setDetailReadme({ loading: false, content: null });
      return;
    }
    setDetailReadme({ loading: true, content: null });
    void readPluginReadme(info.id).then((content) => {
      if (detailRequestRef.current !== info.id) return;
      setDetailReadme({ loading: false, content });
    });
  };

  const closeDetail = () => {
    detailRequestRef.current = null;
    setDetailId(null);
    setDetailReadme(null);
  };

  const handleCheckUpdate = async (info: PluginInfo) => {
    if (updateBusyId) return;
    const name = resolveLocalized(info.manifest.name, i18n.language) || info.id;
    setUpdateBusyId(info.id);
    try {
      await checkPluginUpdate(info.id, { auto: false });
      const latest = getPluginInfoSnapshot(info.id);
      if (latest?.updateStatus === "error") {
        addMessage({
          type: "warn",
          title: t("plugins.update_failed"),
          body: latest.updateError ?? "",
          tag: "plugins",
        });
      } else if (latest?.updateAvailable && latest.updateMeta) {
        addMessage({
          type: "info",
          title: t("plugins.update_found", {
            name,
            version: latest.updateMeta.version,
          }),
          tag: "plugins",
        });
      } else {
        addMessage({
          type: "info",
          title: t("plugins.up_to_date", { name }),
          tag: "plugins",
        });
      }
    } finally {
      setUpdateBusyId(null);
    }
  };

  const handleUpdate = async (info: PluginInfo) => {
    if (updateBusyId) return;
    setUpdateBusyId(info.id);
    try {
      await updatePlugin(info.id);
    } finally {
      setUpdateBusyId(null);
    }
  };

  const openPermissions = (info: PluginInfo) => {
    const status = info.permissions;
    // 默认勾选上次已授予的权限；若声明已变更则以空集让用户重新逐项确认。
    setDraftPermissions(
      status?.approved
        ? { ...status.granted }
        : { ...EMPTY_PERMISSIONS },
    );
    setPermissionId(info.id);
  };

  const closePermissions = () => {
    setPermissionId(null);
    setPermissionBusy(false);
  };

  const handleApprovePermissions = async () => {
    if (!permissionInfo || permissionBusy) return;
    setPermissionBusy(true);
    try {
      await approvePluginPermissions(permissionInfo.id, draftPermissions);
      const name =
        resolveLocalized(permissionInfo.manifest.name, i18n.language) ||
        permissionInfo.id;
      addMessage({
        type: "info",
        title: t("plugins.permissions.saved", { name }),
        tag: "plugins",
      });
      closePermissions();
    } catch (error) {
      notifyError(error);
    } finally {
      setPermissionBusy(false);
    }
  };

  const handleRevokePermissions = async () => {
    if (!permissionInfo || permissionBusy) return;
    setPermissionBusy(true);
    try {
      await revokePluginPermissions(permissionInfo.id);
      closePermissions();
    } catch (error) {
      notifyError(error);
    } finally {
      setPermissionBusy(false);
    }
  };

  const toggleCapability = (
    key: "config" | "accounts" | "messages" | "browser" | "native",
  ) => {
    setDraftPermissions((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const toggleListItem = (key: "network" | "invoke", value: string) => {
    setDraftPermissions((prev) => {
      const list = prev[key];
      return {
        ...prev,
        [key]: list.includes(value)
          ? list.filter((item) => item !== value)
          : [...list, value],
      };
    });
  };

  const handleToggleNative = async (info: PluginInfo) => {
    if (busyId) return;
    setBusyId(info.id);
    try {
      if (info.nativeStatus?.running) await stopNativePlugin(info.id);
      else await startNativePlugin(info.id);
    } catch (error) {
      notifyError(error);
    } finally {
      setBusyId(null);
    }
  };

  const invalidCount = infos.filter((info) =>
    info.id.startsWith("__invalid__:"),
  ).length;
  const validCount = infos.length - invalidCount;
  const activeCount = infos.filter((info) => info.status === "active").length;
  // 内置 / 外部插件分栏展示（运行时快照已按 builtin 优先排序）
  const builtinCount = infos.filter((info) => info.source === "builtin").length;
  const detailIsInvalid = detailInfo?.id.startsWith("__invalid__:") ?? false;
  const detailName = detailInfo
    ? resolveLocalized(detailInfo.manifest.name, i18n.language) || detailInfo.id
    : "";
  const detailDescription = detailInfo
    ? resolveLocalized(detailInfo.manifest.description, i18n.language)
    : "";
  const detailCounts = detailInfo
    ? (contributionCounts.get(detailInfo.id) ?? { pages: 0, games: 0 })
    : { pages: 0, games: 0 };

  return (
    <div className="h-full overflow-y-auto px-4 py-5 sm:px-6">
      <div className="mx-auto max-w-5xl space-y-5">
        {/* 头部 */}
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <PluginIcon className="h-5 w-5 text-foreground" />
              <h1 className="text-xl font-semibold text-foreground">
                {t("plugins.title")}
              </h1>
            </div>
            <p className="mt-1 text-sm text-muted">{t("plugins.description")}</p>
            <p className="mt-1 text-xs text-muted">
              {t("plugins.summary", {
                total: validCount,
                active: activeCount,
              })}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <GlassButton
              size="sm"
              variant="secondary"
              onPress={() => void handleInstallFolder()}
              isLoading={installing}
              startContent={<FolderIcon className="h-4 w-4" />}
            >
              {t("plugins.install_folder")}
            </GlassButton>
            <GlassButton
              size="sm"
              variant="secondary"
              onPress={() => void handleInstallZip()}
              isLoading={installing}
              startContent={<PlusIcon className="h-4 w-4" />}
            >
              {t("plugins.install_zip")}
            </GlassButton>
            <GlassButton
              size="sm"
              variant="secondary"
              onPress={() => void handleOpenDir()}
              startContent={<FolderIcon className="h-4 w-4" />}
            >
              {t("plugins.open_dir")}
            </GlassButton>
            <GlassButton
              size="sm"
              variant="secondary"
              onPress={() => void handleRefresh()}
              isLoading={refreshing}
              startContent={<RefreshIcon className="h-4 w-4" />}
            >
              {t("plugins.refresh")}
            </GlassButton>
          </div>
        </div>

        {/* 插件目录 */}
        <GlassCard className="glass-surface border border-separator/60 p-3">
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
            <span className="shrink-0">{t("plugins.plugins_dir")}</span>
            <code className="min-w-0 flex-1 truncate rounded-md bg-foreground/5 px-2 py-1 text-foreground/80">
              {pluginsDir || "…"}
            </code>
          </div>
        </GlassCard>

        {/* 插件市场（在线平台） */}
        <PluginMarketplace
          installedIds={infos
            .filter((info) => !info.id.startsWith("__invalid__:"))
            .map((info) => info.id)}
          onChanged={async () => {
            await refreshExternalPlugins();
            await loadDir();
          }}
        />

        {/* 插件列表 */}
        {infos.length === 0 ? (
          <GlassCard className="glass-surface border border-separator/60 p-8 text-center space-y-3">
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-foreground/5 text-muted">
              <PluginIcon className="h-6 w-6" />
            </div>
            <div className="text-sm font-medium text-foreground">
              {t("plugins.empty_title")}
            </div>
            <div className="text-xs text-muted max-w-md mx-auto">
              {t("plugins.empty_desc")}
            </div>
          </GlassCard>
        ) : (
          <div className="space-y-3">
            {infos.map((info, index) => {
              const isInvalid = info.id.startsWith("__invalid__:");
              const name =
                resolveLocalized(info.manifest.name, i18n.language) || info.id;
              const description = resolveLocalized(
                info.manifest.description,
                i18n.language,
              );
              const counts = contributionCounts.get(info.id) ?? {
                pages: 0,
                games: 0,
              };
              const busy = busyId === info.id;
              const isBuiltin = info.source === "builtin";
              const prev = infos[index - 1];
              const showSectionHeader = !prev || prev.source !== info.source;
              return (
                <Fragment key={info.id}>
                  {showSectionHeader && (
                    <div className="flex items-center gap-2 px-1 pt-2">
                      <h2 className="text-xs font-semibold uppercase tracking-wider text-muted">
                        {isBuiltin
                          ? t("plugins.section_builtin")
                          : t("plugins.section_external")}
                      </h2>
                      <span className="rounded-full bg-foreground/5 px-2 py-0.5 text-[10px] tabular-nums text-muted">
                        {isBuiltin
                          ? builtinCount
                          : infos.length - builtinCount}
                      </span>
                    </div>
                  )}
                  <GlassCard
                  onClick={(event: MouseEvent<HTMLDivElement>) => {
                    const target = event.target as HTMLElement | null;
                    if (
                      target?.closest(
                        "button, [role='switch'], input, a, [data-no-card-click]",
                      )
                    ) {
                      return;
                    }
                    openDetail(info);
                  }}
                  className="glass-surface border border-separator/60 p-4 space-y-3 cursor-pointer transition-colors hover:border-primary/40"
                >
                  <div className="flex items-start gap-3">
                    <div className="flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-foreground/5 text-foreground/80">
                      {info.iconUrl ? (
                        <img
                          src={info.iconUrl}
                          alt=""
                          className="h-full w-full object-cover"
                        />
                      ) : busy || info.status === "loading" ? (
                        <GlassSpinner size="sm" />
                      ) : (
                        <PluginIcon className="h-5 w-5" />
                      )}
                    </div>
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-semibold text-foreground truncate">
                          {name}
                        </span>
                        <span className="rounded-full bg-foreground/5 px-2 py-0.5 text-[10px] text-muted">
                          {info.manifest.version
                            ? `v${info.manifest.version}`
                            : "v0.0.0"}
                        </span>
                        <span className="rounded-full bg-foreground/5 px-2 py-0.5 text-[10px] text-muted">
                          {info.source === "builtin"
                            ? t("plugins.source.builtin")
                            : t("plugins.source.external")}
                        </span>
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
                            STATUS_STYLE[info.status]
                          }`}
                        >
                          {t(STATUS_KEY[info.status])}
                        </span>
                        {info.updateAvailable && info.updateMeta && (
                          <span className="rounded-full bg-primary/15 px-2 py-0.5 text-[10px] font-medium text-primary-text">
                            {t("plugins.update_available_badge", {
                              version: info.updateMeta.version,
                            })}
                          </span>
                        )}
                        {info.manifest.dependencies &&
                          info.manifest.dependencies.length > 0 && (
                            <span className="rounded-full bg-foreground/5 px-2 py-0.5 text-[10px] text-muted">
                              {t("plugins.depends_on", {
                                deps: info.manifest.dependencies.join(", "),
                              })}
                            </span>
                          )}
                      </div>
                      <div className="text-xs text-muted break-words">
                        {isInvalid ? info.error : description || info.id}
                      </div>
                      {!isInvalid && info.error && (
                        <div className="rounded-lg border border-danger/40 bg-danger/10 px-2.5 py-1.5 text-[11px] text-danger-text break-words">
                          {info.error}
                        </div>
                      )}
                      {!isInvalid && (
                        <div className="flex flex-wrap items-center gap-3 text-[11px] text-muted">
                          <span>
                            {t("plugins.id_label")}: {info.id}
                          </span>
                          {info.manifest.author && (
                            <span>
                              {t("plugins.author_label")}: {info.manifest.author}
                            </span>
                          )}
                          {counts.pages > 0 && (
                            <span className="inline-flex items-center gap-1">
                              <ChartIcon className="h-3.5 w-3.5" />
                              {t("plugins.contrib_pages", { count: counts.pages })}
                            </span>
                          )}
                          {counts.games > 0 && (
                            <span className="inline-flex items-center gap-1">
                              <GamepadIcon className="h-3.5 w-3.5" />
                              {t("plugins.contrib_games", { count: counts.games })}
                            </span>
                          )}
                        </div>
                      )}
                      {info.dir && (
                        <div
                          className="text-[11px] text-muted/80 truncate"
                          title={info.dir}
                        >
                          {info.dir}
                        </div>
                      )}
                    </div>

                    <div className="flex shrink-0 flex-col items-end gap-2">
                      {!isInvalid && (
                        <>
                          <GlassSwitch
                            isSelected={info.enabled}
                            onValueChange={(value) =>
                              void handleToggle(info, value)
                            }
                          >
                            <GlassSwitch.Control>
                              <GlassSwitch.Thumb />
                            </GlassSwitch.Control>
                          </GlassSwitch>
                          <div className="flex items-center gap-1.5">
                            {(() => {
                              const settingsPage = findPluginSettingsPage(
                                info.id,
                                info.manifest.settingsPageId,
                              );
                              if (!settingsPage) return null;
                              return (
                                <GlassButton
                                  size="sm"
                                  variant="tertiary"
                                  onPress={() =>
                                    navigate(settingsPage.path)
                                  }
                                  startContent={
                                    <SettingsIcon className="h-3.5 w-3.5" />
                                  }
                                >
                                  {t("plugins.open_settings")}
                                </GlassButton>
                              );
                            })()}
                            {info.source === "external" && (
                              <GlassButton
                                size="sm"
                                variant={
                                  info.permissions?.needsApproval
                                    ? "primary"
                                    : "tertiary"
                                }
                                onPress={() => openPermissions(info)}
                              >
                                {info.permissions?.needsApproval
                                  ? t("plugins.status.needs_approval")
                                  : t("plugins.permissions.review")}
                              </GlassButton>
                            )}
                            <GlassButton
                              size="sm"
                              variant="tertiary"
                              onPress={() => void handleReload(info)}
                            >
                              {t("plugins.reload")}
                            </GlassButton>
                            {(info.source === "external" ||
                              (info.source === "builtin" && Boolean(info.dir))) && (
                              <GlassButton
                                size="sm"
                                variant="tertiary"
                                onPress={() => void handleUninstall(info)}
                                startContent={<TrashIcon className="h-3.5 w-3.5" />}
                              >
                                {info.source === "builtin" && info.dir
                                  ? t("plugins.remove_override")
                                  : t("plugins.uninstall")}
                              </GlassButton>
                            )}
                          </div>
                        </>
                      )}
                    </div>
                  </div>

                  {/* 原生后端子进程状态 */}
                  {!isInvalid &&
                    info.manifest.native &&
                    info.permissions?.effective.native && (
                      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-separator/50 pt-3">
                        <span className="text-[11px] text-muted break-all">
                          {info.nativeStatus?.running
                            ? t("plugins.native.running")
                            : t("plugins.native.stopped")}
                          {info.nativeStatus?.error
                            ? ` · ${info.nativeStatus.error}`
                            : ""}
                        </span>
                        <GlassButton
                          size="sm"
                          variant="tertiary"
                          onPress={() => void handleToggleNative(info)}
                        >
                          {info.nativeStatus?.running
                            ? t("plugins.native.stop")
                            : t("plugins.native.start")}
                        </GlassButton>
                      </div>
                    )}

                  {/* 更新操作 */}
                  {!isInvalid && info.update && (
                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-separator/50 pt-3">
                      <span
                        className="max-w-[280px] truncate text-[11px] text-muted/80"
                        title={info.update.url}
                      >
                        {t("plugins.update_source")}: {info.update.url}
                      </span>
                      <div className="flex flex-wrap items-center gap-2">
                        {info.updateStatus === "updating" ? (
                          <span className="text-[11px] text-muted">
                            {t("plugins.updating")}
                          </span>
                        ) : (
                          <>
                            <GlassButton
                              size="sm"
                              variant="tertiary"
                              onPress={() => void handleCheckUpdate(info)}
                              isLoading={updateBusyId === info.id}
                              startContent={
                                <RefreshIcon className="h-3.5 w-3.5" />
                              }
                            >
                              {t("plugins.check_update")}
                            </GlassButton>
                            {info.updateAvailable && info.updateMeta && (
                              <GlassButton
                                size="sm"
                                variant="primary"
                                onPress={() => void handleUpdate(info)}
                                isLoading={updateBusyId === info.id}
                              >
                                {t("plugins.update_to", {
                                  version: info.updateMeta.version,
                                })}
                              </GlassButton>
                            )}
                          </>
                        )}
                      </div>
                    </div>
                  )}

                  {!isInvalid &&
                    info.updateStatus === "error" &&
                    info.updateError && (
                      <div className="rounded-lg border border-danger/40 bg-danger/10 px-2.5 py-1.5 text-[11px] text-danger-text break-words">
                        {t("plugins.update_failed")}: {info.updateError}
                      </div>
                    )}
                </GlassCard>
                </Fragment>
              );
            })}
          </div>
        )}

      </div>

      {/* 插件详情弹窗：点击卡片打开 */}
      <GlassModal
        isOpen={Boolean(detailInfo)}
        onOpenChange={(open) => {
          if (!open) closeDetail();
        }}
      >
        <GlassModal.Backdrop variant="blur" className="z-[100]">
          <GlassModal.Container size="lg" placement="center" scroll="inside">
            <GlassModal.Dialog className="flex max-h-[85vh] flex-col border border-separator/60 p-0">
              {detailInfo && (
                <>
                  <GlassModal.Header className="flex items-start gap-3 px-6 pb-3 pt-4">
                    <div className="flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-foreground/5 text-foreground/80">
                      {detailInfo.iconUrl ? (
                        <img
                          src={detailInfo.iconUrl}
                          alt=""
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <PluginIcon className="h-5 w-5" />
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <GlassModal.Heading className="truncate">
                        {detailName}
                      </GlassModal.Heading>
                      <div className="mt-1 flex flex-wrap items-center gap-1.5">
                        <span className="rounded-full bg-foreground/5 px-2 py-0.5 text-[10px] text-muted">
                          {detailInfo.manifest.version
                            ? `v${detailInfo.manifest.version}`
                            : "v0.0.0"}
                        </span>
                        <span className="rounded-full bg-foreground/5 px-2 py-0.5 text-[10px] text-muted">
                          {detailInfo.source === "builtin"
                            ? t("plugins.source.builtin")
                            : t("plugins.source.external")}
                        </span>
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
                            STATUS_STYLE[detailInfo.status]
                          }`}
                        >
                          {t(STATUS_KEY[detailInfo.status])}
                        </span>
                        {detailInfo.updateAvailable && detailInfo.updateMeta && (
                          <span className="rounded-full bg-primary/15 px-2 py-0.5 text-[10px] font-medium text-primary-text">
                            {t("plugins.update_available_badge", {
                              version: detailInfo.updateMeta.version,
                            })}
                          </span>
                        )}
                      </div>
                    </div>
                  </GlassModal.Header>

                  <GlassModal.Body className="min-h-0 flex-1 space-y-4 overflow-y-auto px-6 py-3">
                    <div className="text-sm text-muted break-words">
                      {detailIsInvalid
                        ? detailInfo.error
                        : detailDescription || detailInfo.id}
                    </div>

                    {!detailIsInvalid && detailInfo.error && (
                      <div className="rounded-lg border border-danger/40 bg-danger/10 px-2.5 py-1.5 text-[11px] text-danger-text break-words">
                        {detailInfo.error}
                      </div>
                    )}

                    {!detailIsInvalid && (
                      <div className="grid gap-x-4 gap-y-1.5 rounded-xl bg-foreground/5 p-3 text-[11px] text-muted sm:grid-cols-2">
                        <div className="break-all">
                          {t("plugins.id_label")}: {detailInfo.id}
                        </div>
                        {detailInfo.manifest.author && (
                          <div>
                            {t("plugins.author_label")}: {detailInfo.manifest.author}
                          </div>
                        )}
                        {detailInfo.manifest.dependencies &&
                          detailInfo.manifest.dependencies.length > 0 && (
                            <div>
                              {t("plugins.depends_on", {
                                deps: detailInfo.manifest.dependencies.join(", "),
                              })}
                            </div>
                          )}
                        {detailCounts.pages > 0 && (
                          <div className="inline-flex items-center gap-1">
                            <ChartIcon className="h-3.5 w-3.5" />
                            {t("plugins.contrib_pages", {
                              count: detailCounts.pages,
                            })}
                          </div>
                        )}
                        {detailCounts.games > 0 && (
                          <div className="inline-flex items-center gap-1">
                            <GamepadIcon className="h-3.5 w-3.5" />
                            {t("plugins.contrib_games", {
                              count: detailCounts.games,
                            })}
                          </div>
                        )}
                        {detailInfo.update && (
                          <div className="break-all sm:col-span-2">
                            {t("plugins.update_source")}: {detailInfo.update.url}
                          </div>
                        )}
                        {detailInfo.dir && (
                          <div className="break-all sm:col-span-2">
                            {detailInfo.dir}
                          </div>
                        )}
                      </div>
                    )}

                    {!detailIsInvalid && (
                      <div className="space-y-2">
                        <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                          <PluginIcon className="h-3.5 w-3.5" />
                          {t("plugins.readme_title")}
                        </div>
                        {detailReadme?.loading ? (
                          <div className="flex items-center gap-2 text-xs text-muted">
                            <GlassSpinner size="sm" />
                            {t("plugins.readme_loading")}
                          </div>
                        ) : detailReadme?.content ? (
                          <div className="rounded-xl border border-separator/50 bg-foreground/[0.03] p-3">
                            <PluginReadme markdown={detailReadme.content} />
                          </div>
                        ) : (
                          <div className="text-xs text-muted">
                            {t("plugins.readme_empty")}
                          </div>
                        )}
                      </div>
                    )}
                  </GlassModal.Body>

                  <GlassModal.Footer className="flex items-center justify-end border-t border-separator px-6 py-3">
                    <GlassButton variant="tertiary" onPress={closeDetail}>
                      {t("plugins.close")}
                    </GlassButton>
                  </GlassModal.Footer>
                </>
              )}
            </GlassModal.Dialog>
          </GlassModal.Container>
        </GlassModal.Backdrop>
      </GlassModal>

      {/* 权限授权弹窗：默认拒绝，用户逐项授予 */}
      <GlassModal
        isOpen={Boolean(permissionInfo)}
        onOpenChange={(open) => {
          if (!open) closePermissions();
        }}
      >
        <GlassModal.Backdrop variant="blur" className="z-[100]">
          <GlassModal.Container size="md" placement="center" scroll="inside">
            <GlassModal.Dialog className="flex max-h-[85vh] flex-col overflow-hidden border border-separator/60 p-0">
              {permissionInfo && (() => {
                const declared =
                  permissionInfo.permissions?.declared ?? EMPTY_PERMISSIONS;
                const hasDeclared =
                  declared.network.length > 0 ||
                  declared.config ||
                  declared.accounts ||
                  declared.messages ||
                  declared.browser ||
                  declared.invoke.length > 0 ||
                  declared.native;
                const rows: Array<{
                  key: "config" | "accounts" | "messages" | "browser" | "native";
                  label: string;
                  desc: string;
                  Icon: ComponentType<{ className?: string }>;
                  danger?: boolean;
                }> = [
                  {
                    key: "config",
                    label: t("plugins.permissions.config"),
                    desc: t("plugins.permissions.config_desc"),
                    Icon: SettingsIcon,
                  },
                  {
                    key: "accounts",
                    label: t("plugins.permissions.accounts"),
                    desc: t("plugins.permissions.accounts_desc"),
                    Icon: UsersIcon,
                  },
                  {
                    key: "messages",
                    label: t("plugins.permissions.messages"),
                    desc: t("plugins.permissions.messages_desc"),
                    Icon: BellIcon,
                  },
                  {
                    key: "browser",
                    label: t("plugins.permissions.browser"),
                    desc: t("plugins.permissions.browser_desc"),
                    Icon: GlobeIcon,
                  },
                  {
                    key: "native",
                    label: t("plugins.permissions.native"),
                    desc: t("plugins.permissions.native_desc"),
                    Icon: CpuIcon,
                    danger: true,
                  },
                ];
                const activeRows = rows.filter((row) => declared[row.key]);
                const permName =
                  resolveLocalized(permissionInfo.manifest.name, i18n.language) ||
                  permissionInfo.id;
                const grantedCount = permissionInfo.permissions
                  ? countPermissions(permissionInfo.permissions.granted)
                  : 0;
                const selectedCount = countPermissions(draftPermissions);
                const declaredCount = countPermissions(declared);
                const needsReconfirm = Boolean(
                  permissionInfo.permissions?.needsApproval && grantedCount > 0,
                );
                return (
                  <>
                    <GlassModal.Header className="relative shrink-0 border-b border-separator/60 px-6 pb-4 pt-5">
                      <div className="flex items-start gap-3.5 pr-9">
                        <span
                          aria-hidden
                          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-primary/12 text-primary-text ring-1 ring-inset ring-primary/20"
                        >
                          <ShieldCheckIcon className="h-5 w-5" />
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                            <GlassModal.Heading>
                              {t("plugins.permissions.title")}
                            </GlassModal.Heading>
                            <span
                              className="max-w-[220px] truncate rounded-full bg-foreground/[0.06] px-2 py-0.5 text-[10px] font-medium text-muted"
                              title={permName}
                            >
                              {permName}
                            </span>
                          </div>
                          <p className="mt-1 text-xs leading-relaxed text-muted">
                            {t("plugins.permissions.description")}
                          </p>
                        </div>
                      </div>
                      <div className="mt-3.5 flex items-start gap-2 rounded-xl border border-primary/15 bg-primary/[0.06] px-3 py-2.5">
                        <ShieldCheckIcon className="mt-px h-3.5 w-3.5 shrink-0 text-primary-text" />
                        <p className="text-[11px] leading-relaxed text-primary-text/90">
                          {t("plugins.permissions.sandbox_notice")}
                        </p>
                      </div>
                      <GlassModal.CloseTrigger className="absolute right-3.5 top-3.5" />
                    </GlassModal.Header>

                    <GlassModal.Body className="min-h-0 flex-1 space-y-2.5 overflow-y-auto px-6 py-4">
                      {!hasDeclared ? (
                        <div className="flex flex-col items-center gap-2 rounded-2xl border border-dashed border-separator px-4 py-8 text-center">
                          <ShieldCheckIcon className="h-6 w-6 text-muted" />
                          <p className="text-xs text-muted">
                            {t("plugins.permissions.no_permissions")}
                          </p>
                        </div>
                      ) : (
                        <>
                          {needsReconfirm && (
                            <div className="flex items-start gap-2 rounded-xl border border-warning/35 bg-warning/10 px-3 py-2.5 text-[11.5px] leading-relaxed text-warning-text">
                              <AlertTriangleIcon className="mt-px h-3.5 w-3.5 shrink-0" />
                              <span>{t("plugins.permissions.change_notice")}</span>
                            </div>
                          )}

                          {activeRows.map((row) => {
                            const checked = draftPermissions[row.key];
                            const RowIcon = row.Icon;
                            return (
                              <GlassCheckbox
                                key={row.key}
                                isSelected={checked}
                                onValueChange={() => toggleCapability(row.key)}
                                className={cn(
                                  "group w-full items-start gap-3 rounded-2xl border p-3.5",
                                  "[transition:border-color_var(--lg-dur-fast)_var(--lg-ease-standard),background-color_var(--lg-dur-fast)_var(--lg-ease-standard)]",
                                  row.danger
                                    ? checked
                                      ? "border-danger/45 bg-danger/10"
                                      : "border-danger/25 bg-danger/[0.04] hover:border-danger/40"
                                    : checked
                                      ? "border-primary/40 bg-primary/[0.07]"
                                      : "border-separator/70 bg-foreground/[0.03] hover:border-separator hover:bg-foreground/[0.055]",
                                )}
                              >
                                <span className="min-w-0 flex-1">
                                  <span className="flex flex-wrap items-center gap-1.5 text-[13px] font-semibold text-foreground">
                                    {row.label}
                                    {row.danger && (
                                      <span className="rounded-full bg-danger/15 px-1.5 py-px text-[10px] font-medium text-danger-text">
                                        {t("plugins.permissions.native_risk")}
                                      </span>
                                    )}
                                  </span>
                                  <span className="mt-0.5 block text-[11.5px] leading-relaxed text-muted">
                                    {row.desc}
                                  </span>
                                </span>
                                <span
                                  aria-hidden
                                  className={cn(
                                    "flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border",
                                    row.danger
                                      ? checked
                                        ? "border-danger/30 bg-danger/15 text-danger-text"
                                        : "border-danger/20 bg-danger/[0.06] text-danger-text/70"
                                      : checked
                                        ? "border-primary/25 bg-primary/12 text-primary-text"
                                        : "border-separator/60 bg-foreground/[0.04] text-muted",
                                  )}
                                >
                                  <RowIcon className="h-4 w-4" />
                                </span>
                              </GlassCheckbox>
                            );
                          })}

                          {declared.network.length > 0 && (
                            <div
                              className={cn(
                                "rounded-2xl border p-3.5",
                                declared.network.some((pattern) =>
                                  draftPermissions.network.includes(pattern),
                                )
                                  ? "border-primary/30 bg-primary/[0.05]"
                                  : "border-separator/70 bg-foreground/[0.03]",
                              )}
                            >
                              <div className="flex items-start gap-3">
                                <span
                                  aria-hidden
                                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-separator/60 bg-foreground/[0.04] text-muted"
                                >
                                  <LinkIcon className="h-4 w-4" />
                                </span>
                                <div className="min-w-0 flex-1">
                                  <div className="flex items-center justify-between gap-2">
                                    <span className="text-[13px] font-semibold text-foreground">
                                      {t("plugins.permissions.network")}
                                    </span>
                                    <span className="shrink-0 text-[10px] font-medium tabular-nums text-muted">
                                      {draftPermissions.network.filter((pattern) =>
                                        declared.network.includes(pattern),
                                      ).length}
                                      /{declared.network.length}
                                    </span>
                                  </div>
                                  <p className="mt-0.5 text-[11.5px] leading-relaxed text-muted">
                                    {t("plugins.permissions.network_desc")}
                                  </p>
                                </div>
                              </div>
                              <div className="mt-3 space-y-0.5 border-t border-separator/50 pt-2">
                                {declared.network.map((pattern) => (
                                  <GlassCheckbox
                                    key={pattern}
                                    isSelected={draftPermissions.network.includes(pattern)}
                                    onValueChange={() => toggleListItem("network", pattern)}
                                    className="w-full items-center gap-2.5 rounded-xl px-2 py-1.5 hover:bg-foreground/[0.04]"
                                  >
                                    <code className="min-w-0 flex-1 break-all text-[11.5px] leading-relaxed text-foreground/90">
                                      {pattern}
                                    </code>
                                  </GlassCheckbox>
                                ))}
                              </div>
                            </div>
                          )}

                          {declared.invoke.length > 0 && (
                            <div
                              className={cn(
                                "rounded-2xl border p-3.5",
                                declared.invoke.some((command) =>
                                  draftPermissions.invoke.includes(command),
                                )
                                  ? "border-primary/30 bg-primary/[0.05]"
                                  : "border-separator/70 bg-foreground/[0.03]",
                              )}
                            >
                              <div className="flex items-start gap-3">
                                <span
                                  aria-hidden
                                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-separator/60 bg-foreground/[0.04] text-muted"
                                >
                                  <TerminalIcon className="h-4 w-4" />
                                </span>
                                <div className="min-w-0 flex-1">
                                  <div className="flex items-center justify-between gap-2">
                                    <span className="text-[13px] font-semibold text-foreground">
                                      {t("plugins.permissions.invoke")}
                                    </span>
                                    <span className="shrink-0 text-[10px] font-medium tabular-nums text-muted">
                                      {draftPermissions.invoke.filter((command) =>
                                        declared.invoke.includes(command),
                                      ).length}
                                      /{declared.invoke.length}
                                    </span>
                                  </div>
                                  <p className="mt-0.5 text-[11.5px] leading-relaxed text-muted">
                                    {t("plugins.permissions.invoke_desc")}
                                  </p>
                                </div>
                              </div>
                              <div className="mt-3 space-y-0.5 border-t border-separator/50 pt-2">
                                {declared.invoke.map((command) => (
                                  <GlassCheckbox
                                    key={command}
                                    isSelected={draftPermissions.invoke.includes(command)}
                                    onValueChange={() => toggleListItem("invoke", command)}
                                    className="w-full items-center gap-2.5 rounded-xl px-2 py-1.5 hover:bg-foreground/[0.04]"
                                  >
                                    <code className="min-w-0 flex-1 break-all text-[11.5px] leading-relaxed text-foreground/90">
                                      {command}
                                    </code>
                                  </GlassCheckbox>
                                ))}
                              </div>
                            </div>
                          )}
                        </>
                      )}
                    </GlassModal.Body>

                    <GlassModal.Footer className="flex flex-wrap items-center gap-2 border-t border-separator/70 px-6 py-3.5">
                      {grantedCount > 0 && (
                        <GlassButton
                          variant="tertiary"
                          className="text-danger-text hover:text-danger-text"
                          isLoading={permissionBusy}
                          onPress={() => void handleRevokePermissions()}
                        >
                          {t("plugins.permissions.revoke")}
                        </GlassButton>
                      )}
                      <div className="ml-auto flex items-center gap-2">
                        <span className="hidden text-[11px] tabular-nums text-muted sm:inline">
                          {t("plugins.permissions.selected_count", {
                            selected: selectedCount,
                            total: declaredCount,
                          })}
                        </span>
                        <GlassButton variant="tertiary" onPress={closePermissions}>
                          {t("plugins.cancel")}
                        </GlassButton>
                        <GlassButton
                          variant="primary"
                          isLoading={permissionBusy}
                          onPress={() => void handleApprovePermissions()}
                        >
                          {t("plugins.permissions.approve")}
                        </GlassButton>
                      </div>
                    </GlassModal.Footer>
                  </>
                );
              })()}
            </GlassModal.Dialog>
          </GlassModal.Container>
        </GlassModal.Backdrop>
      </GlassModal>
    </div>
  );
}
