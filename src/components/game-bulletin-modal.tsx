import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { createMorphIcon } from "@/components/morph-icon";
import { X, RotateCw } from "lucide";
import { GlassModal } from "@/components/ui/modal";
import { GlassSpinner } from "@/components/ui/spinner";
import { openInAppBrowser } from "@/stores/inAppBrowser";
import { readGameChannel } from "@/utils/launcherService";
import type { LauncherGame } from "@/stores/launcherGame";

const CloseIcon = createMorphIcon(X);
const RetryIcon = createMorphIcon(RotateCw);

// ========== 终末地（ef-webview，WVSDK postMessage 桥判定就绪） ==========

const EF_BULLETIN_ORIGIN = "https://ef-webview.hypergryph.com";
const EF_BULLETIN_PAGE = `${EF_BULLETIN_ORIGIN}/page/game_bulletin`;

// ========== 明日方舟（ak-webview，页面自身无桥回执，用 iframe onLoad 判定就绪） ==========

const AK_BULLETIN_ORIGIN = "https://ak-webview.hypergryph.com";
const AK_BULLETIN_PAGE = `${AK_BULLETIN_ORIGIN}/gameBulletin`;

const READ_HISTORY_KEY = "endprotocol.game_bulletin.read_history";
const LEGACY_READ_CIDS_KEY = "endprotocol.game_bulletin.read_cids";
const READ_TTL_SECONDS = 30 * 24 * 3600;
const MAX_AUTO_ATTEMPTS = 3;

interface ReadRecord {
  v: number;
  ts: number;
}

function persistReadHistory(map: Record<string, ReadRecord>) {
  try {
    localStorage.setItem(READ_HISTORY_KEY, JSON.stringify(map));
    localStorage.removeItem(LEGACY_READ_CIDS_KEY);
  } catch {
    // localStorage 不可用时忽略，公告正文浏览不依赖本地已读记录
  }
}

function loadReadHistory(): Record<string, ReadRecord> {
  try {
    const raw = localStorage.getItem(READ_HISTORY_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const out: Record<string, ReadRecord> = {};
        for (const [cid, rec] of Object.entries(parsed)) {
          if (rec && typeof rec === "object" && typeof (rec as ReadRecord).ts === "number") {
            out[cid] = {
              v: typeof (rec as ReadRecord).v === "number" ? (rec as ReadRecord).v : 0,
              ts: (rec as ReadRecord).ts,
            };
          }
        }
        return out;
      }
    }
    const legacy = localStorage.getItem(LEGACY_READ_CIDS_KEY);
    const arr = legacy ? JSON.parse(legacy) : [];
    if (Array.isArray(arr)) {
      const now = Math.floor(Date.now() / 1000);
      const migrated: Record<string, ReadRecord> = {};
      for (const cid of arr) {
        if (typeof cid === "string" && cid) migrated[cid] = { v: -1, ts: now };
      }
      if (Object.keys(migrated).length) persistReadHistory(migrated);
      return migrated;
    }
  } catch {
    // 解析失败按空已读记录处理
  }
  return {};
}

/**
 * 对齐官方 `endfield-bulletin-read-history` 逻辑：回包 `list` 必须是已读 cid 字符串数组，
 * 同时刷新 lastSeen、清理 30 天未见记录；公告 version 高于本地记录版本时视为未读重新提示红点。
 */
function buildReadList(payload: unknown): string[] {
  const map = loadReadHistory();
  const now = Math.floor(Date.now() / 1000);
  const onlineList =
    payload && typeof payload === "object" && Array.isArray((payload as { onlineList?: unknown }).onlineList)
      ? ((payload as { onlineList: unknown[] }).onlineList as { cid?: unknown; version?: unknown }[])
      : null;
  const list: string[] = [];
  for (const cid of Object.keys(map)) {
    const rec = map[cid];
    if (now - rec.ts > READ_TTL_SECONDS) {
      delete map[cid];
      continue;
    }
    if (!onlineList) {
      list.push(cid);
      continue;
    }
    const item = onlineList.find((it) => it && it.cid === cid);
    if (item) {
      rec.ts = now;
      const onlineVersion = typeof item.version === "number" ? item.version : 0;
      if (rec.v < 0) rec.v = onlineVersion;
      if (onlineVersion <= rec.v) list.push(cid);
    }
  }
  persistReadHistory(map);
  return list;
}

function addReadCid(cid: string, version: unknown) {
  const map = loadReadHistory();
  map[cid] = {
    v: typeof version === "number" ? version : 0,
    ts: Math.floor(Date.now() / 1000),
  };
  persistReadHistory(map);
}

interface GameBulletinModalProps {
  isOpen: boolean;
  onClose: () => void;
  game: LauncherGame;
}

interface BridgeMessage {
  type?: string;
  callbackId?: string;
  payload?: { url?: unknown; cid?: unknown; version?: unknown } & Record<string, unknown>;
}

const SKELETON_ROWS = [0, 1, 2, 3, 4, 5, 6];
const SKELETON_LINES = ["w-full", "w-[92%]", "w-[96%]", "w-[85%]", "w-[64%]"];

/**
 * 哪些游戏有官方「游戏内公告」页：终末地（ef-webview）与明日方舟（ak-webview）。
 * 插件注册的游戏没有对应官方页面，游戏页不展示公告入口。
 */
export function supportsGameBulletin(game: LauncherGame): boolean {
  return game === "endfield" || game === "arknights";
}

/**
 * 终末地官方游戏内公告页（ef-webview game_bulletin）。
 *
 * 官方 WVSDK iframe 桥（`hg_iframe=1` + `hg_parent_origin`）时序（源码已核对）：
 * - 成功：`At(type=0)` 拉列表成功 → 发 `syncInfo`（带 callbackId，必须回包 `{list: string[]}`）
 *   → `loadFont` → 发 `ready`。
 * - 失败（`At` 超时 5s 或 code!=0，或 `syncInfo` 超时）：跳过/未收到有效 `syncInfo`，直接进 catch
 *   设 `networkError` 并同样发 `ready`。
 * 因此父窗口用「收到 ready 前是否收到过 syncInfo」区分真就绪与报错页；假 ready 自动重挂 iframe 重试，
 * 避免 WebView2 首次代理连接冷启动超过 5s 后把「通讯异常」页面直接摆给用户。
 * 已读记录存父窗口 localStorage（跨应用重启保留），官方页在 Windows 平台不写自己的 localStorage。
 */

/**
 * 明日方舟官方游戏内公告页（ak-webview gameBulletin，抓包 F:/catch4 + 源码已核对）。
 *
 * - 页面参数：`target=Windows&platform=Windows&channel=N&subChannel=N&lang=zh-cn`；
 *   页面内部再派生列表接口 target（`platform=Windows && channel=2` → `BilibiliWindows`）。
 * - 列表/详情接口（`/api/game/bulletinList`、`/api/game/bulletin/:cid`）为公开接口，
 *   无需登录态；`u8_token` 仅用于问卷/外链类公告拼 token，不传不影响浏览。
 * - 已读记录由页面自己写 iframe origin 的 localStorage（`cid → {readAt, updatedAt}`），
 *   WebView2 用户数据目录跨应用重启保留，父窗口无需参与 syncInfo。
 * - **关闭按钮接管**：页面关闭按钮/Escape/外链走 `@hg/game-js-bridge-sdk`
 *   （`SC.close/ready/openUrl`），该 SDK 按 UA 判定宿主——主窗口 WebView 设了官方
 *   游戏客户端 UA（含 `HGWebPC`，见后端 `HG_GAME_CLIENT_USER_AGENT`）后页面视为
 *   游戏客户端，改走 WVSDK；配合 `hg_iframe=1`，WVSDK 把这些动作 postMessage 给
 *   父窗口：`close` → 本组件 `onClose()`，`openExternalBrowser` → 应用内浏览器。
 *   （若 UA 不含 `hgwebpc`，页面视为浏览器环境，这些全是 no-op——官方关闭按钮
 *   点了没反应，公告内链接退化为 `window.open`。）
 * - 页面不发任何就绪信号（未调用 `SC.ready`），就绪判定用 iframe `onLoad`。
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
  const [attempt, setAttempt] = useState(1);
  const [reloadSeq, setReloadSeq] = useState(0);

  /** AK 页面无桥回执：就绪判定从 postMessage 桥切换为 iframe onLoad。 */
  const isArknights = game === "arknights";
  const readyMode: "bridge" | "load" = isArknights ? "load" : "bridge";

  const channel = readGameChannel(game);
  const lang =
    channel === "bilibili" || channel === "arknights_bilibili"
      ? "zh-cn"
      : i18n.resolvedLanguage?.startsWith("zh")
        ? "zh-cn"
        : "en-us";

  const baseSrc = useMemo(() => {
    if (isArknights) {
      const isBili = channel === "arknights_bilibili";
      const params = new URLSearchParams({
        target: "Windows",
        platform: "Windows",
        channel: isBili ? "2" : "1",
        subChannel: isBili ? "2" : "1",
        lang,
        hg_iframe: "1",
        hg_parent_origin: window.location.origin,
      });
      return `${AK_BULLETIN_PAGE}?${params.toString()}`;
    }
    const params = new URLSearchParams({
      platform: "Windows",
      channel: channel === "bilibili" ? "2" : "1",
      subChannel: channel === "bilibili" ? "2" : "1",
      server: "1",
      lang,
      hg_iframe: "1",
      hg_parent_origin: window.location.origin,
    });
    return `${EF_BULLETIN_PAGE}?${params.toString()}`;
  }, [isArknights, channel, lang]);

  const bulletinOrigin = isArknights ? AK_BULLETIN_ORIGIN : EF_BULLETIN_ORIGIN;

  const clearTimers = () => {
    timersRef.current.forEach((id) => window.clearTimeout(id));
    timersRef.current = [];
  };

  useEffect(() => {
    if (!isOpen) {
      setReady(false);
      setFailed(false);
      return;
    }
    setReady(false);
    setFailed(false);
    attemptRef.current = 1;
    gotSyncInfoRef.current = false;
    setAttempt(1);

    // 预热官方页/连接池（no-cors 不读响应），降低 iframe 冷启动白屏概率
    if (isArknights) {
      void fetch(AK_BULLETIN_PAGE, { mode: "no-cors", cache: "no-store" }).catch(() => {});
    } else {
      void fetch("https://game-hub.hypergryph.com/bulletin/v2/aggregate", {
        mode: "no-cors",
        cache: "no-store",
      }).catch(() => {});
    }

    const scheduleRetry = () => {
      if (attemptRef.current >= MAX_AUTO_ATTEMPTS) {
        setFailed(true);
        return;
      }
      attemptRef.current += 1;
      const nextAttempt = attemptRef.current;
      timersRef.current.push(
        window.setTimeout(() => {
          gotSyncInfoRef.current = false;
          setAttempt(nextAttempt);
          setReloadSeq((s) => s + 1);
        }, 600 * (nextAttempt - 1)),
      );
    };

    const onMessage = (event: MessageEvent) => {
      const frameWin = iframeRef.current?.contentWindow;
      if (!frameWin || event.source !== frameWin) return;
      if (event.origin !== bulletinOrigin) return;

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

      if (readyMode === "bridge") {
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

        if (msg.type === "readBulletin") {
          const cid = msg.payload?.cid;
          if (typeof cid === "string" && cid) addReadCid(cid, msg.payload?.version);
        }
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

      if (msg.callbackId) {
        const replyPayload =
          readyMode === "bridge" && msg.type === "syncInfo"
            ? { list: buildReadList(msg.payload) }
            : { status: 0, errorCode: 0 };
        frameWin.postMessage(
          JSON.stringify({
            type: msg.type,
            callbackId: msg.callbackId,
            payload: replyPayload,
          }),
          bulletinOrigin,
        );
      }
    };

    window.addEventListener("message", onMessage);
    return () => {
      clearTimers();
      window.removeEventListener("message", onMessage);
    };
  }, [isOpen, baseSrc, readyMode, bulletinOrigin]);

  // AK 模式：iframe onLoad 后短暂等待页面首帧绘制再淡入
  const markFrameLoaded = () => {
    if (readyMode !== "load" || ready) return;
    const id = window.setTimeout(() => {
      setReady(true);
      setFailed(false);
    }, 400);
    timersRef.current.push(id);
  };

  // 每次挂载新 iframe 的超时兜底：15s 未就绪自动进入下一次尝试
  useEffect(() => {
    if (!isOpen || ready || failed) return;
    const t = window.setTimeout(() => {
      if (attemptRef.current >= MAX_AUTO_ATTEMPTS) {
        setFailed(true);
      } else {
        attemptRef.current += 1;
        setAttempt(attemptRef.current);
        setReloadSeq((s) => s + 1);
        gotSyncInfoRef.current = false;
      }
    }, 15000);
    return () => window.clearTimeout(t);
  }, [isOpen, attempt, reloadSeq, ready, failed]);

  const manualRetry = () => {
    clearTimers();
    setFailed(false);
    setReady(false);
    attemptRef.current = 1;
    gotSyncInfoRef.current = false;
    setAttempt(1);
    setReloadSeq((s) => s + 1);
  };

  const iframeSrc = isOpen ? `${baseSrc}#ep_seq=${reloadSeq}` : "";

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
                  onLoad={markFrameLoaded}
                  className={`h-full w-full border-0 bg-transparent transition-opacity duration-500 ease-out ${
                    ready ? "opacity-100" : "opacity-0 pointer-events-none"
                  }`}
                  style={{ background: "transparent" }}
                />
              )}

              {/* 与官方 bulletinBox 同轮廓的骨架占位，真就绪后与 iframe 交叉淡入 */}
              <div
                aria-hidden={ready}
                className={`pointer-events-none absolute inset-0 flex items-center justify-center transition-opacity duration-500 ease-out ${
                  ready ? "opacity-0" : "opacity-100"
                }`}
              >
                <div
                  className="relative flex flex-col overflow-hidden rounded-xl border border-white/10 bg-[#1a1b1f] shadow-2xl"
                  style={{ width: "90.42%", height: "83.33%" }}
                >
                  <div className="h-[3px] w-full shrink-0 overflow-hidden bg-white/[0.04]">
                    {!ready && !failed && (
                      <div className="task-progress-indeterminate h-full w-1/3 rounded-full bg-gradient-to-r from-transparent via-sky-300/80 to-transparent" />
                    )}
                  </div>

                  <div className={`flex flex-1 flex-col transition-opacity duration-300 ${failed ? "opacity-40" : ""}`}>
                    <div className="flex shrink-0 items-center gap-5 border-b border-white/[0.06] px-7 pt-3.5 pb-3">
                      <div className="h-3.5 w-16 animate-pulse rounded-full bg-white/[0.12]" />
                      <div
                        className="h-3.5 w-20 animate-pulse rounded-full bg-white/[0.07]"
                        style={{ animationDelay: "150ms" }}
                      />
                      <div
                        className="h-3.5 w-16 animate-pulse rounded-full bg-white/[0.07]"
                        style={{ animationDelay: "300ms" }}
                      />
                      <div className="ml-auto h-7 w-7 rounded-full bg-white/[0.06]" />
                    </div>

                    <div className="flex min-h-0 flex-1">
                      <div className="w-[30%] shrink-0 space-y-2.5 border-r border-white/[0.06] p-3.5">
                        {SKELETON_ROWS.map((i) => (
                          <div
                            key={i}
                            className={`h-10 animate-pulse rounded-lg ${
                              i === 0 ? "bg-white/[0.09]" : "bg-white/[0.04]"
                            }`}
                            style={{ animationDelay: `${i * 110}ms` }}
                          >
                            <div className="flex h-full items-center gap-3 px-3">
                              <div className="h-4 w-6 shrink-0 rounded bg-white/[0.07]" />
                              <div
                                className={`h-2.5 rounded-full bg-white/[0.08] ${
                                  i % 2 === 0 ? "w-3/5" : "w-4/5"
                                }`}
                              />
                            </div>
                          </div>
                        ))}
                      </div>

                      <div className="flex min-w-0 flex-1 flex-col p-7">
                        <div className="h-5 w-2/5 animate-pulse rounded bg-white/[0.11]" />
                        <div
                          className="mt-3 h-3 w-24 animate-pulse rounded bg-white/[0.06]"
                          style={{ animationDelay: "120ms" }}
                        />
                        <div className="my-5 h-px w-full bg-white/[0.07]" />
                        <div className="space-y-3.5">
                          {SKELETON_LINES.map((w, i) => (
                            <div
                              key={w}
                              className={`h-3 animate-pulse rounded bg-white/[0.06] ${w}`}
                              style={{ animationDelay: `${i * 90}ms` }}
                            />
                          ))}
                        </div>
                        <div
                          className="mt-7 h-32 w-4/5 animate-pulse rounded-lg bg-white/[0.04]"
                          style={{ animationDelay: "260ms" }}
                        />
                      </div>
                    </div>
                  </div>

                  {!ready && (
                    <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                      <div className="lg-media-chip pointer-events-auto rounded-full flex items-center gap-3 px-5 py-3 text-white/90 shadow-lg">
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
                            <GlassSpinner size={16} className="text-white/85" />
                            <span className="text-sm">
                              {attempt > 1
                                ? t("launcher.bulletin.retrying", {
                                    count: attempt,
                                    max: MAX_AUTO_ATTEMPTS,
                                  })
                                : t("launcher.bulletin.loading")}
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
                </div>
              </div>

            </GlassModal.Dialog>
          </div>
        </GlassModal.Container>
      </GlassModal.Backdrop>
    </GlassModal>
  );
}
