import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { createMorphIcon } from "@/components/morph-icon";
import { X, LoaderCircle, RotateCw } from "lucide";
import { GlassModal } from "@/components/ui/modal";
import { openInAppBrowser } from "@/stores/inAppBrowser";
import { readGameChannel } from "@/utils/launcherService";
import type { LauncherGame } from "@/stores/launcherGame";

const CloseIcon = createMorphIcon(X);
const LoaderIcon = createMorphIcon(LoaderCircle);
const RetryIcon = createMorphIcon(RotateCw);

const BULLETIN_ORIGIN = "https://ef-webview.hypergryph.com";
const BULLETIN_PAGE = `${BULLETIN_ORIGIN}/page/game_bulletin`;
const READ_CIDS_KEY = "endprotocol.game_bulletin.read_cids";
const MAX_AUTO_ATTEMPTS = 3;

function loadReadCids(): string[] {
  try {
    const raw = localStorage.getItem(READ_CIDS_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((x) => typeof x === "string") : [];
  } catch {
    return [];
  }
}

function addReadCid(cid: string) {
  const list = loadReadCids();
  if (!list.includes(cid)) {
    try {
      localStorage.setItem(READ_CIDS_KEY, JSON.stringify([...list, cid].slice(-500)));
    } catch {
      // localStorage 不可用时忽略，公告正文浏览不依赖本地已读记录
    }
  }
}

interface GameBulletinModalProps {
  isOpen: boolean;
  onClose: () => void;
  game: LauncherGame;
}

interface BridgeMessage {
  type?: string;
  callbackId?: string;
  payload?: { url?: unknown; cid?: unknown } & Record<string, unknown>;
}

/**
 * 终末地官方游戏内公告页（ef-webview game_bulletin）。
 *
 * 官方 WVSDK iframe 桥（`hg_iframe=1` + `hg_parent_origin`）时序（源码已核对）：
 * - 成功：`At(type=0)` 拉列表成功 → 发 `syncInfo`（带 callbackId，必须回包 `{list: string[]}`）
 *   → `loadFont` → 发 `ready`。
 * - 失败（`At` 超时 5s 或 code!=0）：跳过 `syncInfo`，直接进 catch 设 `networkError` 并同样发 `ready`。
 * 因此父窗口用「收到 ready 前是否收到过 syncInfo」区分真就绪与报错页；假 ready 自动重挂 iframe 重试，
 * 避免 WebView2 首次代理连接冷启动超过 5s 后把「通讯异常」页面直接摆给用户。
 */
export function GameBulletinModal({
  isOpen,
  onClose,
  game,
}: GameBulletinModalProps) {
  const { t, i18n } = useTranslation();
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const attemptRef = useRef(0);
  const gotSyncInfoRef = useRef(false);
  const timersRef = useRef<number[]>([]);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  const channel = readGameChannel(game);
  const lang =
    channel === "bilibili"
      ? "zh-cn"
      : i18n.resolvedLanguage?.startsWith("zh")
        ? "zh-cn"
        : "en-us";

  const baseSrc = useMemo(() => {
    const params = new URLSearchParams({
      platform: "Windows",
      channel: channel === "bilibili" ? "2" : "1",
      subChannel: channel === "bilibili" ? "2" : "1",
      server: "1",
      lang,
      hg_iframe: "1",
      hg_parent_origin: window.location.origin,
    });
    return `${BULLETIN_PAGE}?${params.toString()}`;
  }, [channel, lang]);

  const clearTimers = () => {
    timersRef.current.forEach((id) => window.clearTimeout(id));
    timersRef.current = [];
  };

  useEffect(() => {
    if (!isOpen) return;
    setReady(false);
    setFailed(false);
    attemptRef.current = 1;
    gotSyncInfoRef.current = false;
    setAttempt(1);

    // 预热 game-hub 连接池（no-cors 不读响应），降低 iframe 内 axios 5s 首包超时概率
    void fetch("https://game-hub.hypergryph.com/bulletin/v2/aggregate", {
      mode: "no-cors",
      cache: "no-store",
    }).catch(() => {});

    const scheduleRetry = () => {
      if (attemptRef.current >= MAX_AUTO_ATTEMPTS) {
        setFailed(true);
        return;
      }
      attemptRef.current += 1;
      const nextAttempt = attemptRef.current;
      timersRef.current.push(
        window.setTimeout(() => {
          setAttempt(nextAttempt);
          gotSyncInfoRef.current = false;
        }, 600 * (nextAttempt - 1)),
      );
    };

    const onMessage = (event: MessageEvent) => {
      const frameWin = iframeRef.current?.contentWindow;
      if (!frameWin || event.source !== frameWin) return;
      if (event.origin !== BULLETIN_ORIGIN) return;

      let msg: BridgeMessage | null = null;
      try {
        msg = typeof event.data === "string" ? JSON.parse(event.data) : event.data;
      } catch {
        return;
      }
      if (!msg || typeof msg !== "object" || typeof msg.type !== "string") return;

      if (msg.type === "close") {
        onCloseRef.current();
        return;
      }
      if (msg.type === "syncInfo") {
        gotSyncInfoRef.current = true;
      } else if (msg.type === "ready") {
        if (gotSyncInfoRef.current) {
          clearTimers();
          setReady(true);
          setFailed(false);
        } else {
          // `networkError` 分支也会发 ready——不给用户展示报错页，直接后台重试
          scheduleRetry();
        }
        return;
      }

      const rawUrl = msg.payload?.url;
      const url =
        typeof rawUrl === "string" &&
        (rawUrl.startsWith("https://") || rawUrl.startsWith("http://"))
          ? rawUrl
          : null;
      if (url && (msg.type === "openExternalBrowser" || msg.type === "openMiniWebView")) {
        openInAppBrowser(url);
      }

      if (msg.type === "readBulletin") {
        const cid = msg.payload?.cid;
        if (typeof cid === "string" && cid) addReadCid(cid);
      }

      if (msg.callbackId) {
        const replyPayload =
          msg.type === "syncInfo"
            ? { list: loadReadCids() }
            : { status: 0, errorCode: 0 };
        frameWin.postMessage(
          JSON.stringify({
            type: msg.type,
            callbackId: msg.callbackId,
            payload: replyPayload,
          }),
          BULLETIN_ORIGIN,
        );
      }
    };

    window.addEventListener("message", onMessage);
    return () => {
      clearTimers();
      window.removeEventListener("message", onMessage);
    };
  }, [isOpen, baseSrc]);

  // 每次挂载新 attempt 的超时兜底：15s 未 ready 自动进入下一次尝试
  useEffect(() => {
    if (!isOpen || ready || failed) return;
    const t = window.setTimeout(() => {
      if (attemptRef.current >= MAX_AUTO_ATTEMPTS) {
        setFailed(true);
      } else {
        attemptRef.current += 1;
        setAttempt(attemptRef.current);
        gotSyncInfoRef.current = false;
      }
    }, 15000);
    return () => window.clearTimeout(t);
  }, [isOpen, attempt, ready, failed]);

  const manualRetry = () => {
    clearTimers();
    setFailed(false);
    setReady(false);
    attemptRef.current = 1;
    gotSyncInfoRef.current = false;
    setAttempt((a) => a + 1);
  };

  const iframeSrc = isOpen ? `${baseSrc}#ep_attempt=${attempt}` : "";

  return (
    <GlassModal
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <GlassModal.Backdrop isDismissable className="z-[100]">
        <GlassModal.Container
          size="full"
          placement="center"
          scroll="inside"
          className="!px-2 !py-4"
        >
          <div
            className="relative mx-auto w-full"
            style={{
              maxWidth: "min(96vw, calc(88dvh * 16 / 9), 1520px)",
              aspectRatio: "16 / 9",
            }}
          >
            <GlassModal.Dialog className="relative flex h-full w-full flex-col !overflow-visible rounded-none border-0 bg-transparent !shadow-none before:!content-none">
              {isOpen && (
                <iframe
                  ref={iframeRef}
                  key={iframeSrc}
                  src={iframeSrc}
                  title={t("launcher.bulletin.title")}
                  allow="autoplay"
                  className={`h-full w-full border-0 bg-transparent transition-opacity duration-300 ${
                    ready ? "opacity-100" : "opacity-0 pointer-events-none"
                  }`}
                  style={{ background: "transparent" }}
                />
              )}

              {!ready && (
                <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                  <div className="lg-regular pointer-events-auto rounded-full flex items-center gap-3 px-5 py-3 text-white/90 shadow-lg">
                    {failed ? (
                      <>
                        <span className="text-sm">
                          {t("launcher.bulletin.load_failed")}
                        </span>
                        <button
                          type="button"
                          onClick={manualRetry}
                          className="flex items-center gap-1.5 rounded-full bg-white/10 px-3 py-1 text-xs text-white hover:bg-white/20 cursor-pointer"
                        >
                          <RetryIcon className="h-3.5 w-3.5" />
                          {t("launcher.bulletin.retry")}
                        </button>
                      </>
                    ) : (
                      <>
                        <LoaderIcon className="h-4 w-4 animate-spin" />
                        <span className="text-sm">
                          {t("launcher.bulletin.loading")}
                        </span>
                      </>
                    )}
                    <button
                      type="button"
                      aria-label={t("launcher.bulletin.close")}
                      onClick={onClose}
                      className="ml-1 rounded-full p-1 text-white/70 hover:bg-white/10 hover:text-white cursor-pointer"
                    >
                      <CloseIcon className="h-4 w-4" />
                    </button>
                  </div>
                </div>
              )}
            </GlassModal.Dialog>
          </div>
        </GlassModal.Container>
      </GlassModal.Backdrop>
    </GlassModal>
  );
}
