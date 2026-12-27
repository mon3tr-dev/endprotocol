import { useTranslation } from "react-i18next";
import { GlassTooltip } from "@/components/ui/glass";
import { ChevronLeftIcon, ChevronRightIcon } from "@/components/ui/app-icon";
import type { LauncherGame } from "@/stores/launcherGame";
import { guideSnapshot } from "@/data/guideSnapshot";
import { GuideMarker } from "./shared";

const PILL_BASE =
  "lg-media-chip inline-flex items-center h-11 rounded-full whitespace-nowrap transition-all duration-200 shrink-0";
const PILL_TEXT = "text-xs font-medium text-white/80";

function formatElapsed(totalSeconds: number): string {
  const secs = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(secs / 3600);
  const m = Math.floor((secs % 3600) / 60);
  const s = secs % 60;
  return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

/**
 * 游戏模式（启动器）的静态模板：复刻 `components/game-page.tsx` 的底部
 * 横幅 + 公告栏与右下角操作面板，数据来自离线快照（背景由外层 dashboard 铺）。
 */
export default function GuideGame({ game }: { game: LauncherGame }) {
  const { t, i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const guideLauncher = guideSnapshot.launcher as Record<
    string,
    (typeof guideSnapshot.launcher)["endfield"]
  >;
  const data = guideLauncher[game] ?? guideSnapshot.launcher.endfield;
  const banners = data.banners;
  const activeBanner = banners[0];
  const categories = data.categories;
  const activeCategory = categories[0];
  const announcements = activeCategory?.items.slice(0, 6) ?? [];
  const playtime = data.playtimeSeconds;

  return (
    <>
      <div className="absolute right-4 top-4 z-20 lg:right-8 lg:top-8 flex flex-col items-end gap-2 pointer-events-none">
        <span className={`${PILL_BASE} ${PILL_TEXT} gap-1.5 px-4`}>
          <span className="w-1.5 h-1.5 rounded-full bg-emerald-400/80" />
          <span>{zh ? "官服" : "Official"}</span>
        </span>
        {game === "endfield" ? (
          <span className={`${PILL_BASE} ${PILL_TEXT} gap-1.5 px-4`}>
            <svg
              className="w-4 h-4"
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
              strokeWidth={1.8}
            >
              <rect x="3" y="4" width="18" height="16" rx="2" />
              <circle cx="8.5" cy="9.5" r="1.5" />
              <path d="M21 15l-5-5-6 6-3-3-4 4" />
            </svg>
            <span>{t("launcher.screenshots.open_gallery")}</span>
          </span>
        ) : null}
      </div>

      {/* Spacer */}
      <div className="flex-1" />

      <div className="flex flex-col lg:flex-row lg:items-end lg:justify-between gap-3 lg:gap-4">
        <div className="lg-media-chip lg-hairline flex flex-col lg:flex-row items-stretch h-auto lg:h-40 max-w-2xl w-full lg:flex-1 min-w-0 rounded-xl overflow-hidden">
          {activeBanner ? (
            <div className="relative shrink-0 my-1 ml-1 flex items-center justify-center overflow-hidden rounded-lg bg-black/15 lg:bg-transparent">
              <div className="relative z-[1] h-full flex items-center">
                <img
                  src={activeBanner.imageUrl}
                  alt="Banner"
                  className="h-24 w-auto object-contain rounded-lg lg:h-full"
                />
              </div>
              <span className="absolute inset-y-0 left-0 z-[2] hidden sm:flex w-7 items-center justify-center rounded-l-lg bg-gradient-to-r from-black/45 to-transparent text-white/85 opacity-0 group-hover:opacity-100">
                <ChevronLeftIcon className="w-4 h-4" />
              </span>
              <span className="absolute inset-y-0 right-0 z-[2] hidden sm:flex w-7 items-center justify-center rounded-r-lg bg-gradient-to-l from-black/45 to-transparent text-white/85 opacity-0 group-hover:opacity-100">
                <ChevronRightIcon className="w-4 h-4" />
              </span>
              {banners.length > 1 ? (
                <div className="absolute bottom-1 left-1/2 z-[2] flex -translate-x-1/2 items-center gap-1 rounded-full bg-black/40 px-1.5 py-1">
                  {banners.map((_, i) => (
                    <span
                      key={i}
                      className={`h-1.5 rounded-full ${
                        i === 0 ? "w-3 bg-white" : "w-1.5 bg-white/45"
                      }`}
                    />
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}

          {categories.length > 0 ? (
            <div className="flex-1 flex flex-col min-w-0 overflow-hidden max-h-32 lg:max-h-none">
              <div className="flex items-center gap-0 px-3 pt-2 shrink-0 overflow-x-auto scroll-touch [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                {categories.map((cat, i) => (
                  <span
                    key={cat.name}
                    className={`px-3 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 ${
                      i === 0
                        ? "text-white border-b-2 border-white"
                        : "text-white/50"
                    }`}
                  >
                    {cat.name}
                  </span>
                ))}
              </div>
              <div className="flex-1 px-3 pb-2 pt-1 space-y-0.5 overflow-y-auto scroll-touch">
                {announcements.map((item, i) => (
                  <div
                    key={`${item.title}-${i}`}
                    className="flex items-center justify-between py-1.5 px-1 rounded-lg"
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
            </div>
          ) : null}
        </div>

        <div className="shrink-0 w-full lg:w-auto self-end mb-2 pointer-events-none">
          <div className="relative flex flex-wrap items-center justify-end gap-2 lg:inline-flex lg:flex-nowrap">
            <GlassTooltip>
              <span className={`${PILL_BASE} ${PILL_TEXT} gap-1.5 px-4 tabular-nums`}>
                <svg
                  className="w-3.5 h-3.5"
                  fill="none"
                  stroke="currentColor"
                  viewBox="0 0 24 24"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth={2}
                    d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z"
                  />
                </svg>
                <span className="min-w-[3.6em] text-left">
                  {formatElapsed(playtime)}
                </span>
              </span>
              <GlassTooltip.Content>
                {t("launcher.playtime_tooltip", { game: t(`game.${game}`) })}
              </GlassTooltip.Content>
            </GlassTooltip>

            <span
              className={`${PILL_BASE} lg-media-chip-interactive relative min-w-[120px] px-5 gap-2.5 text-sm font-semibold text-white justify-center`}
            >
              <svg
                className="w-4 h-4"
                fill="currentColor"
                viewBox="0 0 24 24"
                aria-hidden="true"
              >
                <path d="M8 5v14l11-7z" />
              </svg>
              <span className="relative z-10">{t("launcher.start_game")}</span>
            </span>
          </div>
        </div>
      </div>

      <GuideMarker />
    </>
  );
}
