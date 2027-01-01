import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { createMorphIcon } from "@/components/morph-icon";
import { X, LoaderCircle } from "lucide";
import { GlassModal } from "@/components/ui/modal";
import { openInAppBrowser } from "@/stores/inAppBrowser";
import { readGameChannel } from "@/utils/launcherService";
import type { LauncherGame } from "@/stores/launcherGame";

const CloseIcon = createMorphIcon(X);
const LoaderIcon = createMorphIcon(LoaderCircle);

const BULLETIN_ORIGIN = "https://ef-webview.hypergryph.com";
const BULLETIN_PAGE = `${BULLETIN_ORIGIN}/page/game_bulletin`;
const READ_CIDS_KEY = "endprotocol.game_bulletin.read_cids";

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
  payload?: { url?: unknown } & Record<string, unknown>;
}

/**
 * 终末地官方游戏内公告页（ef-webview game_bulletin）。
 *
 * 官方页面原生支持 iframe 嵌入（无 X-Frame-Options / frame-ancestors），
 * 携带 `hg_iframe=1` + `hg_parent_origin` 后 WVSDK 自动走 window.parent postMessage 桥：
 * - 页面数据与字体就绪后发出 `{ type: "ready" }`
 * - 官方右上角关闭按钮 / iframe 内 Escape / 手柄 B 键发出 `{ type: "close" }`
 * - 正文外链点击发出 `openExternalBrowser` / `openMiniWebView` 桥调用（带 callbackId 时需回包）
 *
 * 页面 html/body 本身无背景色，非透明部分只有居中的 bulletinBox 面板（1920×1080 设计稿），
 * 因此外层 Dialog 去掉玻璃底色与阴影后，官方面板直接像浮在窗口上的 Modal。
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
  const [ready, setReady] = useState(false);

  const channel = readGameChannel(game);
  const lang =
    channel === "bilibili"
      ? "zh-cn"
      : i18n.resolvedLanguage?.startsWith("zh")
        ? "zh-cn"
        : "en-us";

  const src = useMemo(() => {
    if (!isOpen) return "";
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
  }, [isOpen, channel, lang]);

  useEffect(() => {
    setReady(false);
    if (!isOpen) return;
    const timer = window.setTimeout(() => setReady(true), 20000);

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
      if (msg.type === "ready") {
        setReady(true);
        window.clearTimeout(timer);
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
        // WVSDK syncInfo 桥要求回包含已读 cid 数组 list（缺失会触发页面异常分支）；
        // 其余桥调用回通用成功状态即可。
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
      window.clearTimeout(timer);
      window.removeEventListener("message", onMessage);
    };
  }, [isOpen, src]);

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
              <iframe
                ref={iframeRef}
                key={src}
                src={src}
                title={t("launcher.bulletin.title")}
                allow="autoplay"
                onError={() => setReady(true)}
                className={`h-full w-full border-0 bg-transparent transition-opacity duration-300 ${
                  ready ? "opacity-100" : "opacity-0 pointer-events-none"
                }`}
                style={{ background: "transparent" }}
              />

              {!ready && (
                <div className="absolute inset-0 flex items-center justify-center">
                  <div className="lg-regular rounded-full flex items-center gap-3 px-5 py-3 text-white/90 shadow-lg">
                    <LoaderIcon className="h-4 w-4 animate-spin" />
                    <span className="text-sm">
                      {t("launcher.bulletin.loading")}
                    </span>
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
