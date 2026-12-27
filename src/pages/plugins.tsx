import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
} from "react";
import { useTranslation } from "react-i18next";
import { revealItemInDir } from "@tauri-apps/plugin-opener";

import {
  GlassButton,
  GlassCard,
  GlassModal,
  GlassSpinner,
  GlassSwitch,
} from "@/components/ui/glass";
import { confirmDialog } from "@/components/ui/confirm-dialog";
import {
  FolderIcon,
  GamepadIcon,
  PluginIcon,
  TrashIcon,
  PlusIcon,
  ChartIcon,
} from "@/components/icons";
import { RefreshIcon } from "@/components/ui/app-icon";
import { PluginReadme } from "@/components/plugin-readme";
import {
  checkPluginUpdate,
  disablePlugin,
  enablePlugin,
  getPluginInfoSnapshot,
  installPluginFromFolderPath,
  installPluginFromZipPath,
  readPluginReadme,
  refreshExternalPlugins,
  reloadPlugin,
  uninstallPluginById,
  updatePlugin,
  usePluginInfos,
} from "@/plugins/runtime";
import { usePluginPages } from "@/plugins/registry";
import { useGames } from "@/plugins/gameRegistry";
import { resolveLocalized, type PluginInfo } from "@/plugins/types";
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
};

const STATUS_KEY: Record<PluginInfo["status"], string> = {
  active: "plugins.status.active",
  error: "plugins.status.error",
  disabled: "plugins.status.disabled",
  loading: "plugins.status.loading",
  discovered: "plugins.status.discovered",
};

/**
 * 插件管理页：查看已安装插件（内置 + 本地目录）、运行时启用 / 停用 / 重载 /
 * 卸载 / 安装，全部无需重启应用（热插拔）。
 */
export default function PluginsPage() {
  const { t, i18n } = useTranslation();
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
    const confirmed = await confirmDialog({
      title: t("plugins.uninstall_confirm_title"),
      body: t("plugins.uninstall_confirm_body", { name }),
      confirmText: t("plugins.uninstall"),
      cancelText: t("plugins.cancel"),
      tone: "danger",
    });
    if (!confirmed) return;
    setBusyId(info.id);
    try {
      await uninstallPluginById(info.id);
      addMessage({
        type: "info",
        title: t("plugins.uninstalled_message", { name }),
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

  const invalidCount = infos.filter((info) =>
    info.id.startsWith("__invalid__:"),
  ).length;
  const validCount = infos.length - invalidCount;
  const activeCount = infos.filter((info) => info.status === "active").length;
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
            {infos.map((info) => {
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
              return (
                <GlassCard
                  key={info.id}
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
                            <GlassButton
                              size="sm"
                              variant="tertiary"
                              onPress={() => void handleReload(info)}
                            >
                              {t("plugins.reload")}
                            </GlassButton>
                            {info.source === "external" && (
                              <GlassButton
                                size="sm"
                                variant="tertiary"
                                onPress={() => void handleUninstall(info)}
                                startContent={<TrashIcon className="h-3.5 w-3.5" />}
                              >
                                {t("plugins.uninstall")}
                              </GlassButton>
                            )}
                          </div>
                        </>
                      )}
                    </div>
                  </div>

                  {/* 更新操作 */}
                  {!isInvalid && info.source === "external" && info.update && (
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
    </div>
  );
}
