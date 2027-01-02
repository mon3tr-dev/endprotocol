import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  FolderIcon,
  GamepadIcon,
  PluginIcon,
  StarIcon,
  TrashIcon,
} from "@/components/icons";
import { PlayIcon, RefreshIcon } from "@/components/ui/app-icon";
import { cn } from "@/lib/cn";
import { readDx11 } from "@/components/game-launch-settings";
import {
  browseFolder,
  gameConfigKey,
  persistInstallPath,
  readGameChannel,
  readGameInstallPath,
} from "@/utils/launcherService";
import { setConfig } from "@/utils/configService";
import { addMessage } from "@/utils/messageStore";
import {
  getGameName,
  subscribeGames,
  useGames,
} from "@/plugins/gameRegistry";
import { hostApi } from "@/plugins/hostApi";
import type {
  PluginGamePanelProps,
  PluginGameProgress,
  PluginGameStatusInfo,
} from "@/plugins/types";

const PILL_BASE =
  "lg-media-chip inline-flex items-center justify-center gap-1.5 h-10 rounded-full px-4 whitespace-nowrap transition-all duration-200 shrink-0 text-xs font-medium text-white/85";
const PILL_INTERACTIVE =
  "lg-media-chip-interactive lg-glass-interactive cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed";

/**
 * 插件游戏的「原生风格」操作面板。
 *
 * 复用宿主游戏界面左下角的 HUD 材质（`lg-media-chip`）与目录选择 / 配置分区逻辑，
 * 游戏自身只需在 `ctx.registerGame({ launcher: ... })` 里提供启动 / 状态 / 安装等
 * 回调；也允许 `launcher.panel` 完全自定义界面。
 */
export function PluginGameActionPanel({ game }: { game: string }) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const games = useGames();
  const definition = useMemo(
    () => games.find((item) => item.id === game),
    [games, game],
  );

  const [installPath, setInstallPathState] = useState(() =>
    readGameInstallPath(game),
  );
  const [channel, setChannelState] = useState(() => readGameChannel(game));
  const [statusInfo, setStatusInfo] = useState<PluginGameStatusInfo | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [progress, setProgress] = useState<PluginGameProgress | null>(null);
  const [dx11, setDx11State] = useState(() => readDx11(game));
  const mountedRef = useRef(true);

  // 切换游戏或插件热重载时，重新读取该游戏分区的配置
  useEffect(() => {
    setInstallPathState(readGameInstallPath(game));
    setChannelState(readGameChannel(game));
    setDx11State(readDx11(game));
    setStatusInfo(null);
    setProgress(null);
  }, [game]);

  useEffect(() => {
    return subscribeGames(() => {
      setDx11State(readDx11(game));
    });
  }, [game]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const updateChannel = (next: string) => {
    setChannelState(next);
    try {
      localStorage.setItem(gameConfigKey("launcher_channel", game), next);
    } catch {
      // ignore
    }
    void setConfig(gameConfigKey("launcher_channel", game), next);
  };

  const updateInstallPath = (path: string) => {
    setInstallPathState(path);
    void persistInstallPath(path, game).catch(() => {});
  };

  const launcher = definition?.launcher;
  const channels = definition?.channels ?? [];

  // 轮询插件提供的游戏状态（安装 / 运行中）
  useEffect(() => {
    if (!launcher?.status) {
      setStatusInfo(null);
      return;
    }
    let cancelled = false;
    const poll = async () => {
      try {
        const info = await launcher.status?.({
          game,
          installPath,
          channel,
          api: hostApi,
        });
        if (!cancelled && mountedRef.current) setStatusInfo(info ?? null);
      } catch {
        if (!cancelled && mountedRef.current) setStatusInfo(null);
      }
    };
    void poll();
    const timer = window.setInterval(poll, 3000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [game, launcher, installPath, channel]);

  const handleChooseFolder = async (): Promise<string | null> => {
    try {
      const picked = await browseFolder();
      if (!picked) return null;
      updateInstallPath(picked);
      if (launcher?.detectChannel) {
        const detected = await launcher.detectChannel({
          game,
          installPath: picked,
          api: hostApi,
        });
        if (
          detected &&
          channels.some((item) => item.id === detected) &&
          mountedRef.current
        ) {
          updateChannel(detected);
        }
      }
      return picked;
    } catch (error) {
      addMessage({
        type: "warn",
        title: t("plugins.game.action_failed"),
        body: error instanceof Error ? error.message : String(error),
        tag: "plugins-game",
      });
      return null;
    }
  };

  const runAction = async (
    key: string,
    action: () => Promise<{ success?: boolean; message?: string } | void>,
  ) => {
    if (busy) return;
    setBusy(key);
    setProgress(null);
    try {
      const result = await action();
      if (!mountedRef.current) return;
      if (result && result.message) {
        addMessage({
          type: result.success === false ? "warn" : "info",
          title: getGameName(game, lang),
          body: result.message,
          tag: "plugins-game",
        });
      } else if (result && result.success === false) {
        addMessage({
          type: "warn",
          title: t("plugins.game.action_failed"),
          body: getGameName(game, lang),
          tag: "plugins-game",
        });
      }
    } catch (error) {
      if (mountedRef.current) {
        addMessage({
          type: "warn",
          title: t("plugins.game.action_failed"),
          body: error instanceof Error ? error.message : String(error),
          tag: "plugins-game",
        });
      }
    } finally {
      if (mountedRef.current) {
        setBusy(null);
        setProgress(null);
      }
    }
  };

  if (!definition) {
    return null;
  }

  // 插件完全自定义面板时优先使用
  const CustomPanel = definition.launcher?.panel;
  if (CustomPanel) {
    const panelProps: PluginGamePanelProps = {
      game,
      pluginId: definition.pluginId ?? "",
      api: hostApi,
      installPath,
      channel,
      channels,
      setInstallPath: updateInstallPath,
      setChannel: updateChannel,
      browseFolder: handleChooseFolder,
    };
    return <CustomPanel {...panelProps} />;
  }

  const running = Boolean(statusInfo?.running);
  const installed =
    statusInfo?.installed !== undefined
      ? Boolean(statusInfo.installed)
      : Boolean(installPath);
  const supportsDx11 = Boolean(definition.dx11);
  const title = getGameName(game, lang);

  const mainDisabled = busy !== null;
  const canLaunch = Boolean(launcher?.launch) && Boolean(installPath) && !mainDisabled;

  return (
    <div className="flex flex-col items-end gap-2 max-w-[min(92vw,420px)]">
      <div className="lg-media-chip lg-hairline rounded-2xl p-3 flex flex-col gap-2 w-full">
        <div className="flex items-center gap-2 min-w-0">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-white/10 text-white/85">
            <PluginIcon className="h-4 w-4" />
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              <span className="text-sm font-semibold text-white truncate">{title}</span>
              <span className="rounded-full bg-white/10 px-1.5 py-0.5 text-[10px] text-white/60">
                {t("plugins.game.badge")}
              </span>
            </div>
            <div className="text-[11px] text-white/50 truncate">
              {running
                ? t("plugins.game.running")
                : installed
                  ? t("plugins.game.installed")
                  : t("plugins.game.not_installed")}
              {statusInfo?.localVersion ? ` · ${statusInfo.localVersion}` : ""}
            </div>
          </div>
        </div>

        {/* 安装目录 */}
        <div className="flex items-center gap-2">
          <div
            className="flex-1 min-w-0 rounded-lg bg-black/20 px-2.5 py-1.5 text-[11px] text-white/70 truncate"
            title={installPath || undefined}
          >
            {installPath || t("plugins.game.no_install_path")}
          </div>
          <button
            type="button"
            onClick={() => void handleChooseFolder()}
            disabled={mainDisabled}
            className={cn(PILL_BASE, PILL_INTERACTIVE, "h-8 px-3")}
          >
            <FolderIcon className="h-3.5 w-3.5" />
            {t("plugins.game.choose_dir")}
          </button>
        </div>

        {/* 渠道选择 */}
        {channels.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            {channels.map((item) => {
              const active = item.id === channel;
              return (
                <button
                  key={item.id}
                  type="button"
                  disabled={mainDisabled}
                  onClick={() => updateChannel(item.id)}
                  className={cn(
                    "rounded-full px-2.5 py-1 text-[11px] transition-colors cursor-pointer disabled:opacity-50",
                    active
                      ? "bg-primary text-primary-foreground"
                      : "bg-white/10 text-white/70 hover:bg-white/20",
                  )}
                >
                  {hostApi.resolveLocalized(item.label, lang) || item.id}
                </button>
              );
            })}
          </div>
        )}

        {/* 操作按钮 */}
        <div className="flex flex-wrap items-center justify-end gap-2">
          {launcher?.stop && running && (
            <button
              type="button"
              disabled={mainDisabled}
              onClick={() =>
                void runAction("stop", async () => {
                  const stopped = await launcher.stop?.({
                    game,
                    installPath,
                    channel,
                    api: hostApi,
                  });
                  if (stopped === false) {
                    return { success: false, message: t("plugins.game.stop_failed") };
                  }
                  return { success: true };
                })
              }
              className={cn(PILL_BASE, PILL_INTERACTIVE)}
            >
              <TrashIcon className="h-3.5 w-3.5" />
              {t("plugins.game.stop")}
            </button>
          )}

          {launcher?.verify && (
            <button
              type="button"
              disabled={mainDisabled || !installPath}
              onClick={() =>
                void runAction("verify", () =>
                  launcher.verify?.({
                    game,
                    installPath,
                    channel,
                    api: hostApi,
                    onProgress: (p) => {
                      if (mountedRef.current) setProgress(p);
                    },
                  }) as Promise<{ success?: boolean; message?: string } | void>,
                )
              }
              className={cn(PILL_BASE, PILL_INTERACTIVE)}
            >
              <RefreshIcon className="h-3.5 w-3.5" />
              {t("plugins.game.verify")}
            </button>
          )}

          {launcher?.install && (
            <button
              type="button"
              disabled={mainDisabled || !installPath}
              onClick={() =>
                void runAction("install", () =>
                  launcher.install?.({
                    game,
                    installPath,
                    channel,
                    api: hostApi,
                    onProgress: (p) => {
                      if (mountedRef.current) setProgress(p);
                    },
                  }) as Promise<{ success?: boolean; message?: string } | void>,
                )
              }
              className={cn(PILL_BASE, PILL_INTERACTIVE)}
            >
              <StarIcon className="h-3.5 w-3.5" />
              {t("plugins.game.install_update")}
            </button>
          )}

          {launcher?.launch && (
            <button
              type="button"
              disabled={!canLaunch}
              title={
                !installPath ? t("plugins.game.no_install_path_hint") : undefined
              }
              onClick={() =>
                void runAction("launch", () =>
                  launcher.launch?.({
                    game,
                    installPath,
                    channel,
                    dx11: supportsDx11 ? dx11 : false,
                    api: hostApi,
                  }) as Promise<{ success?: boolean; message?: string } | void>,
                )
              }
              className={cn(
                PILL_BASE,
                PILL_INTERACTIVE,
                "bg-primary text-primary-foreground hover:bg-primary/90",
              )}
            >
              <PlayIcon className="h-3.5 w-3.5" />
              {t("plugins.game.launch")}
            </button>
          )}
        </div>

        {/* 插件自定义操作 */}
        {launcher?.actions && launcher.actions.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            {launcher.actions.map((action) => (
              <button
                key={action.id}
                type="button"
                disabled={mainDisabled || action.disabled}
                title={
                  action.description
                    ? hostApi.resolveLocalized(action.description, lang)
                    : undefined
                }
                onClick={() =>
                  void runAction(`action:${action.id}`, async () => {
                    await action.run({
                      game,
                      installPath,
                      channel,
                      api: hostApi,
                    });
                  })
                }
                className={cn(
                  PILL_BASE,
                  PILL_INTERACTIVE,
                  "h-8 px-3",
                  action.tone === "danger" && "text-red-300",
                  action.tone === "primary" && "text-primary-text",
                )}
              >
                <GamepadIcon className="h-3.5 w-3.5" />
                {hostApi.resolveLocalized(action.label, lang) || action.id}
              </button>
            ))}
          </div>
        )}

        {/* 进度 / 消息 */}
        {progress && (
          <div className="flex flex-col gap-1">
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/10">
              <div
                className="h-full rounded-full bg-primary transition-all duration-300"
                style={{
                  width: `${
                    progress.total && progress.total > 0
                      ? Math.min(100, ((progress.downloaded ?? 0) / progress.total) * 100)
                      : 35
                  }%`,
                }}
              />
            </div>
            <div className="flex items-center justify-between text-[10px] text-white/50">
              <span className="truncate">
                {progress.stage ?? (busy ? t("plugins.game.working") : "")}
              </span>
              <span>
                {progress.total && progress.total > 0
                  ? `${hostApi.formatBytes(progress.downloaded ?? 0)} / ${hostApi.formatBytes(progress.total)}`
                  : ""}
              </span>
            </div>
          </div>
        )}

        {!launcher?.launch && (
          <div className="text-[11px] text-white/40">
            {t("plugins.game.no_launcher_hint")}
          </div>
        )}
      </div>
    </div>
  );
}
