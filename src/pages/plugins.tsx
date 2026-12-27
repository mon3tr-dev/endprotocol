import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { revealItemInDir } from "@tauri-apps/plugin-opener";

import {
  GlassButton,
  GlassCard,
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
import {
  disablePlugin,
  enablePlugin,
  installPluginFromFolderPath,
  installPluginFromZipPath,
  refreshExternalPlugins,
  reloadPlugin,
  uninstallPluginById,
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

  const handleInstallFolder = async () => {
    if (installing) return;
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

  const invalidCount = infos.filter((info) =>
    info.id.startsWith("__invalid__:"),
  ).length;
  const validCount = infos.length - invalidCount;
  const activeCount = infos.filter((info) => info.status === "active").length;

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
                  className="glass-surface border border-separator/60 p-4 space-y-3"
                >
                  <div className="flex items-start gap-3">
                    <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-foreground/5 text-foreground/80">
                      {busy || info.status === "loading" ? (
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
                </GlassCard>
              );
            })}
          </div>
        )}

        {/* 能力说明 */}
        <GlassCard className="glass-surface border border-separator/60 p-4 space-y-3">
          <div className="text-sm font-semibold text-foreground">
            {t("plugins.capabilities_title")}
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="rounded-xl bg-foreground/5 p-3 space-y-1">
              <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                <ChartIcon className="h-4 w-4" />
                {t("plugins.capability.pages_title")}
              </div>
              <div className="text-[11px] text-muted leading-relaxed">
                {t("plugins.capability.pages_desc")}
              </div>
            </div>
            <div className="rounded-xl bg-foreground/5 p-3 space-y-1">
              <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                <GamepadIcon className="h-4 w-4" />
                {t("plugins.capability.games_title")}
              </div>
              <div className="text-[11px] text-muted leading-relaxed">
                {t("plugins.capability.games_desc")}
              </div>
            </div>
          </div>
        </GlassCard>
      </div>
    </div>
  );
}
