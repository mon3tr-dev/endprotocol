import { useEffect, useMemo, useState, type MouseEvent } from "react";
import { useTranslation } from "react-i18next";
import { ChevronLeft, ChevronRight, ExternalLink } from "lucide";
import { createMorphIcon } from "@/components/morph-icon";
import {
  CustomModal,
  CustomModalBody,
  CustomModalFooter,
} from "@/components/custom-modal";
import { CloseIcon } from "@/components/ui/app-icon";
import {
  type AnnouncementItem,
  type GameBulletinDetail,
  type GameBulletinItem,
  getGameBulletinDetail,
  getGameBulletins,
  readGameChannel,
} from "@/utils/launcherService";
import type { LauncherGame } from "@/stores/launcherGame";
import { openInAppBrowser } from "@/stores/inAppBrowser";

const ChevronLeftIcon = createMorphIcon(ChevronLeft);
const ChevronRightIcon = createMorphIcon(ChevronRight);
const ExternalLinkIcon = createMorphIcon(ExternalLink);

/** 游戏内公告固定分类顺序（tab 值与 game-hub 接口一致） */
const GAME_BULLETIN_TABS = ["events", "news", "updates"] as const;

const OFFICIAL_BULLETIN_WEB_URL =
  "https://ef-webview.hypergryph.com/page/game_bulletin?platform=Windows&channel=1&lang=zh-cn&server=1&subChannel=1";

/** 列表与详情缓存：切换游戏 / 切换分类 / 重开弹窗不重复打接口 */
const listCache = new Map<string, GameBulletinItem[]>();
const detailCache = new Map<string, GameBulletinDetail>();
const detailInflight = new Map<string, Promise<GameBulletinDetail>>();

const RICH_TEXT_CLASS = [
  "text-sm leading-relaxed text-foreground/90 break-words",
  "[&_p]:my-2.5 [&_p]:leading-relaxed",
  "[&_strong]:font-semibold [&_strong]:text-foreground",
  "[&_img]:block [&_img]:w-full [&_img]:max-w-full [&_img]:h-auto [&_img]:rounded-xl [&_img]:my-3",
  "[&_a]:text-primary-text [&_a]:underline [&_a]:underline-offset-2 [&_a]:cursor-pointer",
  "[&_h1]:text-lg [&_h1]:font-bold [&_h1]:my-3 [&_h2]:text-base [&_h2]:font-bold [&_h2]:my-3",
  "[&_h3]:text-sm [&_h3]:font-semibold [&_h3]:my-2 [&_h4]:text-sm [&_h4]:font-semibold [&_h4]:my-2",
  "[&_ul]:list-disc [&_ul]:pl-5 [&_ul]:my-2 [&_ol]:list-decimal [&_ol]:pl-5 [&_ol]:my-2 [&_li]:my-1",
  "[&_blockquote]:border-l-2 [&_blockquote]:border-separator [&_blockquote]:pl-3 [&_blockquote]:my-3 [&_blockquote]:text-muted",
  "[&_table]:w-full [&_table]:my-3 [&_td]:border [&_td]:border-separator [&_td]:p-2 [&_th]:border [&_th]:border-separator [&_th]:p-2",
  "[&_hr]:border-separator [&_hr]:my-4",
].join(" ");

function formatDate(startAt: number, withYear: boolean): string {
  if (!startAt) return "";
  const d = new Date(startAt * 1000);
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return withYear ? `${d.getFullYear()}-${mm}-${dd}` : `${mm}/${dd}`;
}

export interface GameBulletinPanelProps {
  game: LauncherGame;
  launcherAnnouncements: AnnouncementItem[];
}

/**
 * 启动器左下角公告面板：支持在「游戏内公告」（game-hub bulletin）与
 * 「启动器公告」（`get_notice_content`）之间切换。
 *
 * 游戏内公告按官方分类（活动 / 新闻 / 公告）展示，点击在应用内阅读弹窗中查看
 * 富文本或大图为原图的正文；外链统一交给内嵌浏览器打开。
 */
export function GameBulletinPanel({
  game,
  launcherAnnouncements,
}: GameBulletinPanelProps) {
  const { t } = useTranslation();
  const channel = readGameChannel(game);
  const isEndfield = game === "endfield";

  const [source, setSource] = useState<"ingame" | "launcher">(
    isEndfield ? "ingame" : "launcher",
  );
  const [bulletins, setBulletins] = useState<GameBulletinItem[]>(
    () => listCache.get(channel) ?? [],
  );
  const [loading, setLoading] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

  const [activeGameTab, setActiveGameTab] = useState<string>("events");
  const [activeLauncherTab, setActiveLauncherTab] = useState(0);

  const [selectedCid, setSelectedCid] = useState<string | null>(null);
  const [detail, setDetail] = useState<GameBulletinDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailFailed, setDetailFailed] = useState(false);
  const [detailRetryKey, setDetailRetryKey] = useState(0);

  useEffect(() => {
    setSource(isEndfield ? "ingame" : "launcher");
    setSelectedCid(null);
    setActiveLauncherTab(0);
    setActiveGameTab("events");
  }, [channel, isEndfield]);

  useEffect(() => {
    if (!isEndfield) return;
    const cached = listCache.get(channel);
    if (cached && reloadKey === 0) {
      setBulletins(cached);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setLoadFailed(false);
    getGameBulletins(channel)
      .then((items) => {
        if (cancelled) return;
        listCache.set(channel, items);
        setBulletins(items);
      })
      .catch(() => {
        if (!cancelled) setLoadFailed(true);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [channel, isEndfield, reloadKey]);

  const effectiveSource =
    !isEndfield ||
    (source === "ingame" &&
      !loading &&
      (loadFailed || bulletins.length === 0) &&
      launcherAnnouncements.length > 0)
      ? "launcher"
      : source;

  const gameTabs = useMemo(() => {
    const present = GAME_BULLETIN_TABS.filter((tab) =>
      bulletins.some((b) => b.tab === tab),
    );
    return present.length > 0 ? present : GAME_BULLETIN_TABS;
  }, [bulletins]);
  const resolvedGameTab = gameTabs.includes(activeGameTab as (typeof GAME_BULLETIN_TABS)[number])
    ? activeGameTab
    : gameTabs[0];

  const gameTabItems = useMemo(
    () => bulletins.filter((b) => b.tab === resolvedGameTab),
    [bulletins, resolvedGameTab],
  );

  const launcherCategories = useMemo(
    () => [...new Set(launcherAnnouncements.map((a) => a.category))],
    [launcherAnnouncements],
  );
  const safeLauncherTab =
    launcherCategories.length === 0
      ? 0
      : Math.min(activeLauncherTab, launcherCategories.length - 1);
  const activeLauncherCategory = launcherCategories[safeLauncherTab];
  const launcherTabItems = useMemo(
    () =>
      launcherAnnouncements.filter((a) => a.category === activeLauncherCategory),
    [launcherAnnouncements, activeLauncherCategory],
  );

  const selectedIndex = selectedCid
    ? gameTabItems.findIndex((item) => item.cid === selectedCid)
    : -1;
  const selectedItem = selectedIndex >= 0 ? gameTabItems[selectedIndex] : null;

  useEffect(() => {
    if (!selectedCid) {
      setDetail(null);
      setDetailFailed(false);
      return;
    }
    const key = `${channel}:${selectedCid}`;
    const cached = detailCache.get(key);
    if (cached) {
      setDetail(cached);
      setDetailLoading(false);
      setDetailFailed(false);
      return;
    }

    let cancelled = false;
    setDetail(null);
    setDetailLoading(true);
    setDetailFailed(false);

    let promise = detailInflight.get(key);
    if (!promise) {
      promise = getGameBulletinDetail(selectedCid, channel);
      detailInflight.set(key, promise);
      void promise.finally(() => detailInflight.delete(key));
    }
    promise
      .then((d) => {
        detailCache.set(key, d);
        if (cancelled) return;
        setDetail(d);
        setDetailLoading(false);
      })
      .catch(() => {
        if (!cancelled) {
          setDetailFailed(true);
          setDetailLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [selectedCid, channel, detailRetryKey]);

  const stepBulletin = (delta: number) => {
    if (gameTabItems.length === 0 || selectedIndex < 0) return;
    const next =
      (selectedIndex + delta + gameTabItems.length) % gameTabItems.length;
    setSelectedCid(gameTabItems[next].cid);
  };

  const handleHtmlClick = (event: MouseEvent<HTMLDivElement>) => {
    const anchor = (event.target as HTMLElement | null)?.closest?.(
      "a",
    ) as HTMLAnchorElement | null;
    if (!anchor) return;
    event.preventDefault();
    const href = anchor.getAttribute("href") ?? "";
    if (href.startsWith("https://") || href.startsWith("http://")) {
      openInAppBrowser(href);
    }
  };

  const tabLabel = (tab: string) =>
    t(`launcher.bulletin.tab_${tab}`, { defaultValue: tab });

  return (
    <>
      <div className="flex-1 flex flex-col min-w-0 overflow-hidden max-h-36 lg:max-h-none">
        {/* 顶栏：左侧分类 tabs（横向可滚），右侧来源切换 + 官方网页入口 */}
        <div className="flex items-center gap-2 px-3 pt-2 shrink-0">
          <div className="flex-1 min-w-0 flex items-center gap-0.5 overflow-x-auto scroll-touch [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            {effectiveSource === "ingame" ? (
              gameTabs.map((tab) => (
                <button
                  key={tab}
                  type="button"
                  onClick={() => setActiveGameTab(tab)}
                  className={`px-2.5 py-1.5 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                    resolvedGameTab === tab
                      ? "text-white border-b-2 border-white"
                      : "text-white/50 hover:text-white/80"
                  }`}
                >
                  {tabLabel(tab)}
                </button>
              ))
            ) : (
              launcherCategories.map((cat, i) => (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setActiveLauncherTab(i)}
                  className={`px-2.5 py-1.5 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                    i === safeLauncherTab
                      ? "text-white border-b-2 border-white"
                      : "text-white/50 hover:text-white/80"
                  }`}
                >
                  {cat}
                </button>
              ))
            )}
          </div>

          {isEndfield && (
            <div className="flex items-center gap-1 shrink-0">
              <div className="flex items-center rounded-full bg-black/25 p-0.5 border border-white/10">
                <button
                  type="button"
                  onClick={() => setSource("ingame")}
                  className={`px-2 py-0.5 rounded-full text-[10px] leading-4 transition-colors cursor-pointer ${
                    effectiveSource === "ingame"
                      ? "bg-white/85 text-black font-medium"
                      : "text-white/60 hover:text-white"
                  }`}
                >
                  {t("launcher.bulletin.source_ingame")}
                </button>
                <button
                  type="button"
                  onClick={() => setSource("launcher")}
                  className={`px-2 py-0.5 rounded-full text-[10px] leading-4 transition-colors cursor-pointer ${
                    effectiveSource === "launcher"
                      ? "bg-white/85 text-black font-medium"
                      : "text-white/60 hover:text-white"
                  }`}
                >
                  {t("launcher.bulletin.source_launcher")}
                </button>
              </div>
              <button
                type="button"
                title={t("launcher.bulletin.open_web")}
                aria-label={t("launcher.bulletin.open_web")}
                onClick={() => openInAppBrowser(OFFICIAL_BULLETIN_WEB_URL)}
                className="p-1 rounded-md text-white/50 hover:text-white lg-hoverable-soft transition-colors cursor-pointer"
              >
                <ExternalLinkIcon className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
        </div>

        {/* 列表主体 */}
        {effectiveSource === "ingame" ? (
          <div className="flex-1 px-3 pb-2 pt-1 space-y-0.5 overflow-y-auto scroll-touch">
            {loading && bulletins.length === 0 ? (
              <div className="py-4 text-center text-xs text-white/40">
                {t("launcher.bulletin.loading")}
              </div>
            ) : gameTabItems.length > 0 ? (
              gameTabItems.map((item) => (
                <div
                  key={item.cid}
                  onClick={() => setSelectedCid(item.cid)}
                  className="flex items-center gap-2 py-1.5 px-1.5 rounded-lg lg-hoverable-soft transition-colors cursor-pointer group"
                >
                  {item.focus && (
                    <span className="shrink-0 rounded bg-amber-400/20 px-1 py-px text-[9px] leading-tight text-amber-200 border border-amber-300/20">
                      {t("launcher.bulletin.pin_badge")}
                    </span>
                  )}
                  <span className="flex-1 min-w-0 text-xs text-white/85 group-hover:text-white truncate">
                    {item.title}
                  </span>
                  <span className="text-[10px] text-white/40 shrink-0">
                    {formatDate(item.start_at, false)}
                  </span>
                </div>
              ))
            ) : loadFailed ? (
              <div className="py-3 flex items-center justify-center gap-2 text-xs text-white/45">
                <span>{t("launcher.bulletin.load_failed")}</span>
                <button
                  type="button"
                  onClick={() => setReloadKey((k) => k + 1)}
                  className="underline hover:text-white cursor-pointer"
                >
                  {t("launcher.bulletin.retry")}
                </button>
              </div>
            ) : (
              <div className="py-4 text-center text-xs text-white/35">
                {t("launcher.bulletin.empty")}
              </div>
            )}
          </div>
        ) : launcherTabItems.length > 0 ? (
          <div className="flex-1 px-3 pb-2 pt-1 space-y-0.5 overflow-y-auto scroll-touch">
            {launcherTabItems.slice(0, 6).map((item, i) => (
              <div
                key={i}
                onClick={() => {
                  if (item.jump_url) openInAppBrowser(item.jump_url);
                }}
                className="flex items-center justify-between py-1.5 px-1 rounded-lg lg-hoverable-soft transition-colors cursor-pointer"
              >
                <span className="text-xs text-white/80 truncate mr-2">
                  {item.title}
                </span>
                <span className="text-[10px] text-white/40 shrink-0">
                  {item.date}
                </span>
              </div>
            ))}
          </div>
        ) : (
          <div className="flex-1 flex items-center justify-center text-xs text-white/30">
            {""}
          </div>
        )}
      </div>

      {/* 游戏内公告阅读弹窗 */}
      <CustomModal
        isOpen={selectedCid !== null}
        onClose={() => setSelectedCid(null)}
        size="xl"
      >
        <div className="flex flex-col shrink-0 gap-1.5 px-5 pt-4 pb-3 border-b border-separator/60">
          <div className="flex items-center gap-2 pr-1">
            {detail?.tab && (
              <span className="rounded-md bg-foreground/10 px-2 py-0.5 text-[11px] font-medium text-foreground/80">
                {tabLabel(detail.tab)}
              </span>
            )}
            <span className="text-xs text-muted">
              {formatDate(
                detail?.start_at ?? selectedItem?.start_at ?? 0,
                true,
              )}
            </span>
            <div className="flex-1" />
            {detail?.jump_url && (
              <button
                type="button"
                title={t("launcher.bulletin.open_link")}
                aria-label={t("launcher.bulletin.open_link")}
                onClick={() => openInAppBrowser(detail.jump_url)}
                className="p-1.5 rounded-lg text-muted hover:text-foreground hover:bg-foreground/10 transition-colors cursor-pointer"
              >
                <ExternalLinkIcon className="w-4 h-4" />
              </button>
            )}
            <button
              type="button"
              onClick={() => setSelectedCid(null)}
              className="p-1.5 rounded-lg bg-default-50 lg-hoverable text-muted hover:text-foreground transition-colors cursor-pointer"
              aria-label="Close"
            >
              <CloseIcon size={16} />
            </button>
          </div>
          <h3 className="text-base sm:text-lg font-semibold text-foreground leading-snug break-words">
            {detail?.header || selectedItem?.title || ""}
          </h3>
        </div>

        <CustomModalBody>
          {detailLoading && !detail ? (
            <div className="py-16 text-center text-sm text-muted">
              {t("launcher.bulletin.loading")}
            </div>
          ) : detailFailed ? (
            <div className="py-12 flex flex-col items-center gap-3 text-sm text-muted">
              <span>{t("launcher.bulletin.load_failed")}</span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setDetailRetryKey((k) => k + 1)}
                  className="px-3 py-1.5 rounded-lg bg-foreground/10 text-foreground text-xs hover:bg-foreground/15 transition-colors cursor-pointer"
                >
                  {t("launcher.bulletin.retry")}
                </button>
                <button
                  type="button"
                  onClick={() =>
                    openInAppBrowser(OFFICIAL_BULLETIN_WEB_URL)
                  }
                  className="px-3 py-1.5 rounded-lg bg-foreground/10 text-foreground text-xs hover:bg-foreground/15 transition-colors cursor-pointer"
                >
                  {t("launcher.bulletin.open_web")}
                </button>
              </div>
            </div>
          ) : detail ? (
            <div className="flex flex-col gap-3">
              {detail.image_url && (
                <img
                  src={detail.image_url}
                  alt={detail.header || detail.title}
                  onClick={() => {
                    if (detail.jump_url) openInAppBrowser(detail.jump_url);
                  }}
                  className={`w-full h-auto rounded-xl border border-separator/60 block ${
                    detail.jump_url ? "cursor-pointer" : ""
                  }`}
                />
              )}
              {detail.image_url && detail.jump_url && (
                <p className="text-center text-xs text-muted -mt-1">
                  {t("launcher.bulletin.image_link_hint")}
                </p>
              )}
              {detail.html && (
                <div
                  className={RICH_TEXT_CLASS}
                  onClick={handleHtmlClick}
                  dangerouslySetInnerHTML={{ __html: detail.html }}
                />
              )}
              {detail.jump_url && (
                <div className="pt-1 flex justify-end">
                  <button
                    type="button"
                    onClick={() => openInAppBrowser(detail.jump_url)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-foreground/10 hover:bg-foreground/15 text-xs font-medium text-foreground transition-colors cursor-pointer"
                  >
                    {t("launcher.bulletin.open_link")}
                    <ExternalLinkIcon className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}
            </div>
          ) : null}
        </CustomModalBody>

        <CustomModalFooter>
          <div className="w-full flex items-center justify-between gap-3">
            <span className="text-xs text-muted tabular-nums">
              {selectedIndex >= 0
                ? t("launcher.bulletin.position", {
                    current: selectedIndex + 1,
                    total: gameTabItems.length,
                  })
                : ""}
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={gameTabItems.length <= 1}
                onClick={() => stepBulletin(-1)}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-foreground/10 hover:bg-foreground/15 disabled:opacity-40 text-xs text-foreground transition-colors cursor-pointer disabled:cursor-default"
              >
                <ChevronLeftIcon className="w-3.5 h-3.5" />
                {t("launcher.bulletin.prev")}
              </button>
              <button
                type="button"
                disabled={gameTabItems.length <= 1}
                onClick={() => stepBulletin(1)}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-foreground/10 hover:bg-foreground/15 disabled:opacity-40 text-xs text-foreground transition-colors cursor-pointer disabled:cursor-default"
              >
                {t("launcher.bulletin.next")}
                <ChevronRightIcon className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </CustomModalFooter>
      </CustomModal>
    </>
  );
}
