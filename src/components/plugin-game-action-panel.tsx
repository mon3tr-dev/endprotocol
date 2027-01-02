import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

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
import { getGameName, useGames } from "@/plugins/gameRegistry";
import { hostApi } from "@/plugins/hostApi";
import type {
  PluginGamePanelProps,
  PluginGameProgress,
  PluginGameStatusInfo,
} from "@/plugins/types";
import { PluginGameHudPanel } from "./plugin-game-hud-panel";

/**
 * 插件游戏的「原生风格」操作面板。
 *
 * 默认渲染与终末地一致的 `PluginGameHudPanel`（直接挂在主窗口 React 树，不走 iframe）：
 * 渠道胶囊、游戏计时器胶囊（不显示版本）、预下载按钮、带进度环/悬停浮层的主按钮与 portal 汉堡菜单。
 * 游戏在 `launcher` 上可选提供 `status.progress` / `status.preload` / `preload` / `cancel`
 * 来驱动进度环、取消按钮与预下载按钮；`launcher.actions` 收进汉堡菜单。
 * 显式提供 `launcher.panel` 的插件仍可使用沙箱自定义面板。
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
  const [statusReady, setStatusReady] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [progress, setProgress] = useState<PluginGameProgress | null>(null);
  const [cancelPending, setCancelPending] = useState(false);
  const mountedRef = useRef(true);
  const wasTaskActiveRef = useRef(false);
  const seenTaskStampRef = useRef<number | null>(null);

  // 切换游戏时重新读取该游戏分区的配置
  useEffect(() => {
    setInstallPathState(readGameInstallPath(game));
    setChannelState(readGameChannel(game));
    setStatusInfo(null);
    setStatusReady(false);
    setProgress(null);
    setCancelPending(false);
    wasTaskActiveRef.current = false;
    seenTaskStampRef.current = null;
  }, [game]);

  const refreshTimersRef = useRef<number[]>([]);
  useEffect(() => {
    mountedRef.current = true;
    const timers = refreshTimersRef.current;
    return () => {
      mountedRef.current = false;
      for (const id of timers) window.clearTimeout(id);
      timers.length = 0;
    };
  }, []);

  const updateChannel = useCallback(
    (next: string) => {
      setChannelState(next);
      try {
        localStorage.setItem(gameConfigKey("launcher_channel", game), next);
      } catch {
        // ignore
      }
      void setConfig(gameConfigKey("launcher_channel", game), next);
    },
    [game],
  );

  const updateInstallPath = useCallback(
    (path: string) => {
      setInstallPathState(path);
      void persistInstallPath(path, game).catch(() => {});
    },
    [game],
  );

  const launcher = definition?.launcher;
  const channels = definition?.channels ?? [];
  const preloadRunning = Boolean(statusInfo?.preload?.running);
  const mainTaskActive = Boolean(
    statusInfo?.progress && !preloadRunning && statusInfo.progress.mode !== "preinstall",
  );
  const taskActiveForPolling = mainTaskActive || preloadRunning || Boolean(progress);

  // 轮询插件提供的游戏状态：空闲 3s、任务进行中 0.8s；串行 setTimeout 避免慢请求重叠。
  useEffect(() => {
    if (!launcher?.status) {
      setStatusInfo(null);
      setStatusReady(true);
      return undefined;
    }
    let cancelled = false;
    let timer = 0;
    const poll = async () => {
      try {
        const info = await launcher.status?.({
          game,
          installPath,
          channel,
          api: hostApi,
        });
        if (!cancelled && mountedRef.current) {
          setStatusInfo(info ?? null);
          setStatusReady(true);
          if (!info?.progress) setCancelPending(false);
        }
      } catch {
        if (!cancelled && mountedRef.current) {
          setStatusReady(true);
        }
      }
      if (!cancelled) {
        timer = window.setTimeout(poll, taskActiveForPolling ? 800 : 3000);
      }
    };
    void poll();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [game, launcher, installPath, channel, taskActiveForPolling]);

  const pollOnceRef = useRef<() => void>(() => {});
  const schedulePollRefresh = useCallback((delaysMs: number[]) => {
    for (const delay of delaysMs) {
      const id = window.setTimeout(() => pollOnceRef.current(), delay);
      refreshTimersRef.current.push(id);
    }
  }, []);
  useEffect(() => {
    pollOnceRef.current = () => {
      if (!launcher?.status) return;
      void Promise.resolve(
        launcher.status({
          game,
          installPath,
          channel,
          api: hostApi,
        }),
      )
        .then((info) => {
          if (mountedRef.current) setStatusInfo(info ?? null);
        })
        .catch(() => {});
    };
  }, [game, launcher, installPath, channel]);

  // 后台任务从运行到结束（非用户主动取消）时发一次完成/失败/取消通知并刷新版本状态
  const effectiveTaskRunning =
    mainTaskActive || Boolean(progress && progress.mode !== "preinstall");
  useEffect(() => {
    if (!effectiveTaskRunning) setCancelPending(false);
    if (wasTaskActiveRef.current && !effectiveTaskRunning && !preloadRunning) {
      const stamp = statusInfo?.lastTask?.updatedAtMs ?? null;
      if (stamp === null || seenTaskStampRef.current !== stamp) {
        if (stamp !== null) seenTaskStampRef.current = stamp;
        const last = statusInfo?.lastTask;
        if (!cancelPending && last?.stage) {
          if (last.stage === "done") {
            addMessage({
              type: "info",
              title: getGameName(game, lang),
              body: t("plugins.game.task_done"),
              tag: "plugins-game-task",
            });
          } else if (last.stage === "error") {
            addMessage({
              type: "warn",
              title: t("plugins.game.task_failed"),
              body: last.error || undefined,
              tag: "plugins-game-task",
            });
          } else if (last.stage === "cancelled") {
            addMessage({
              type: "info",
              title: getGameName(game, lang),
              body: t("plugins.game.task_cancelled"),
              tag: "plugins-game-task",
            });
          }
        }
        setCancelPending(false);
        pollOnceRef.current();
      }
    }
    wasTaskActiveRef.current = effectiveTaskRunning;
  }, [
    effectiveTaskRunning,
    preloadRunning,
    cancelPending,
    statusInfo?.lastTask,
    game,
    lang,
    t,
  ]);

  const handleChooseFolder = useCallback(async (): Promise<string | null> => {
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
  }, [launcher, channels, game, t, updateInstallPath, updateChannel]);

  const runAction = useCallback(
    async (
      key: string,
      action: () => Promise<{ success?: boolean; message?: string } | boolean | void>,
    ) => {
      if (busy) return;
      setBusy(key);
      setProgress(null);
      try {
        const raw = await action();
        if (!mountedRef.current) return;
        const result =
          raw && typeof raw === "object" ? raw : raw === false ? { success: false } : null;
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
          if (key === "install" || key === "verify" || key === "preload") {
            schedulePollRefresh([300, 1200]);
          }
        }
      }
    },
    [busy, game, lang, t, schedulePollRefresh],
  );

  const actionArgs = useCallback(
    () => ({ game, installPath, channel, api: hostApi }),
    [game, installPath, channel],
  );

  const handleLaunch = useCallback(() => {
    if (!launcher?.launch || busy) return;
    const dx11 = definition?.dx11 ? readDx11(game) : false;
    void runAction("launch", async () => {
      const r = await launcher.launch?.({
        ...actionArgs(),
        dx11,
      });
      return r && typeof r === "object" ? r : { success: true };
    });
  }, [launcher, busy, definition?.dx11, game, runAction, actionArgs]);

  const handleStop = useCallback(() => {
    if (!launcher?.stop || busy) return;
    void runAction("stop", async () => {
      const stopped = await launcher.stop?.(actionArgs());
      return stopped === false
        ? { success: false, message: t("plugins.game.stop_failed") }
        : { success: true };
    });
  }, [launcher, busy, runAction, t, actionArgs]);

  const handleInstall = useCallback(() => {
    if (!launcher?.install || busy) return;
    void runAction("install", () =>
      launcher.install?.({
        ...actionArgs(),
        onProgress: (p) => {
          if (mountedRef.current) setProgress(p);
        },
      }) as Promise<{ success?: boolean; message?: string } | void>,
    );
  }, [launcher, busy, runAction, actionArgs]);

  const handleVerify = useCallback(() => {
    if (!launcher?.verify || busy) return;
    void runAction("verify", () =>
      launcher.verify?.({
        ...actionArgs(),
        onProgress: (p) => {
          if (mountedRef.current) setProgress(p);
        },
      }) as Promise<{ success?: boolean; message?: string } | void>,
    );
  }, [launcher, busy, runAction, actionArgs]);

  const handlePreload = useCallback(() => {
    if (!launcher?.preload || busy) return;
    void runAction("preload", () =>
      launcher.preload?.(actionArgs()) as Promise<
        { success?: boolean; message?: string } | void
      >,
    );
  }, [launcher, busy, runAction, actionArgs]);

  const handleCancelPreload = useCallback(() => {
    if (!launcher?.cancel) return;
    setCancelPending(false);
    void Promise.resolve(launcher.cancel(actionArgs()))
      .then(() => {
        pollOnceRef.current();
        schedulePollRefresh([600, 1500]);
      })
      .catch((error) => {
        addMessage({
          type: "warn",
          title: t("plugins.game.action_failed"),
          body: error instanceof Error ? error.message : String(error),
          tag: "plugins-game",
        });
      });
  }, [launcher, actionArgs, t, schedulePollRefresh]);

  const handleCancelTask = useCallback(() => {
    if (!launcher?.cancel || cancelPending) return;
    setCancelPending(true);
    void Promise.resolve(launcher.cancel(actionArgs()))
      .then(() => {
        pollOnceRef.current();
        schedulePollRefresh([600, 1500]);
      })
      .catch(() => {
        if (mountedRef.current) setCancelPending(false);
      });
  }, [launcher, cancelPending, actionArgs, schedulePollRefresh]);

  if (!definition) {
    return null;
  }

  // 插件显式完全自定义面板时保留原沙箱 view 渲染路径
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

  return (
    <PluginGameHudPanel
      game={game}
      definition={definition}
      installPath={installPath}
      channel={channel}
      statusInfo={statusInfo}
      statusReady={statusReady}
      busy={busy}
      localProgress={progress}
      cancelPending={cancelPending}
      onUpdateChannel={updateChannel}
      onChooseFolder={() => {
        void handleChooseFolder();
      }}
      onStartInstall={handleInstall}
      onStartVerify={handleVerify}
      onStartPreload={handlePreload}
      onCancelPreload={handleCancelPreload}
      onCancelTask={handleCancelTask}
      onLaunch={handleLaunch}
      onStop={handleStop}
      onRunPluginAction={(actionId) => {
        const action = launcher?.actions?.find((item) => item.id === actionId);
        if (!action) return;
        void runAction(`action:${action.id}`, async () => {
          await action.run(actionArgs());
          return { success: true };
        });
      }}
    />
  );
}
