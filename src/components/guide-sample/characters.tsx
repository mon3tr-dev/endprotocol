import { useTranslation } from "react-i18next";
import { GlassButton } from "@/components/ui/glass";
import { Img } from "@/utils/imageLoader";
import { guideSnapshot, type GuideCharacter } from "@/data/guideSnapshot";
import { GuideMarker } from "./shared";

function FloatSelectStatic({ label, value }: { label: string; value: string }) {
  return (
    <div className="relative shrink-0">
      <div className="flex items-center gap-1 h-8 pl-2 pr-1.5 rounded-xl border border-separator/60 bg-background text-[11px]">
        <span className="text-muted whitespace-nowrap">{label}</span>
        <span className="font-semibold text-foreground">{value}</span>
        <svg
          xmlns="http://www.w3.org/2000/svg"
          fill="none"
          viewBox="0 0 12 12"
          className="w-2.5 h-2.5 text-default-500"
        >
          <path
            fill="currentColor"
            fillRule="evenodd"
            d="M6 8.617 2.04 4.289h7.92z"
            clipRule="evenodd"
          />
        </svg>
      </div>
    </div>
  );
}

function rarityLineColor(rarity: number): string {
  switch (rarity) {
    case 6:
      return "#ff7100";
    case 5:
      return "#ffcc00";
    case 4:
      return "#b380ff";
    default:
      return "transparent";
  }
}

function OperatorCard({ char }: { char: GuideCharacter }) {
  const cover = char.illustration || char.avatarRt || char.avatar;
  return (
    <div className="group relative aspect-[3/4] rounded-xl overflow-hidden border border-separator/60 lg-material-flat">
      <Img
        src={cover}
        alt={char.name}
        className="absolute inset-0 w-full h-full object-cover"
        transparentPlaceholder
        draggable={false}
      />
      <div className="absolute inset-x-0 top-0 h-1/5 bg-gradient-to-b from-black/55 to-transparent pointer-events-none" />

      {/* 左上：职业 + 属性图标 */}
      <div className="absolute top-1.5 left-1.5 z-10 flex flex-col gap-0.5">
        <img
          src={`/assets/icons/profession/${char.professionKey}.png`}
          alt={char.professionName}
          title={char.professionName}
          className="w-6 h-6 object-contain drop-shadow-[0_1px_1px_rgba(0,0,0,0.6)]"
          draggable={false}
        />
        <img
          src={`/assets/icons/property/${char.propertyKey}.png`}
          alt={char.propertyName}
          title={char.propertyName}
          className="w-6 h-6 object-contain drop-shadow-[0_1px_1px_rgba(0,0,0,0.6)]"
          draggable={false}
        />
      </div>

      {/* 右下：潜能 */}
      {char.potentialLevel > 0 ? (
        <div className="absolute bottom-[33px] right-1.5 z-10">
          <img
            src={`/assets/icons/potential/potential_${char.potentialLevel}.png`}
            alt=""
            className="w-7 h-7 object-contain"
            draggable={false}
          />
        </div>
      ) : null}

      {/* 底部：精英化 + 等级 + 名称 + 稀有度色条 */}
      <div className="absolute inset-x-0 bottom-0 z-10">
        <div className="px-2 py-1 flex items-center gap-1.5">
          <img
            src={`/assets/icons/evolve/phase-${char.evolvePhase}.png`}
            alt=""
            className="w-5 h-5 object-contain shrink-0 drop-shadow-[0_1px_1px_rgba(0,0,0,0.6)]"
            draggable={false}
          />
          <span className="text-xs font-bold text-gray-800 drop-shadow-[0_1px_1px_rgba(255,255,255,0.5)] shrink-0">
            Lv.{char.level}
          </span>
          <span className="flex-1 min-w-0 text-sm font-medium text-black dark:text-white truncate text-right">
            {char.name}
          </span>
        </div>
        <div
          className="h-[3px] w-full"
          style={{ backgroundColor: rarityLineColor(char.rarity) }}
        />
      </div>
    </div>
  );
}

/**
 * 干员数据页的静态模板：与真实页面一致的头像网格、筛选条与干员卡片，
 * 数据全部来自内置离线快照（27 名终末地干员）。
 */
export default function GuideCharacters() {
  const { t } = useTranslation();
  const chars = [...guideSnapshot.endfield.chars].sort((a, b) => {
    if (b.rarity !== a.rarity) return b.rarity - a.rarity;
    if (b.level !== a.level) return b.level - a.level;
    return a.name.localeCompare(b.name, "zh-Hans-CN");
  });

  return (
    <div className="max-w-6xl mx-auto space-y-8 pb-12">
      <div>
        <h1 className="text-2xl lg:text-3xl font-bold text-foreground tracking-tight">
          {t("sidebar.characters")}
        </h1>
        <p className="text-foreground/70 mt-1.5 text-sm">
          {chars.length} / {guideSnapshot.endfield.chars.length}{" "}
          {t("common.characters")}
        </p>
      </div>

      {/* 筛选条（静态展示） */}
      <div className="lg-material rounded-xl border border-separator/90 overflow-hidden">
        <div className="overflow-x-auto [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          <div className="flex flex-nowrap items-center gap-1.5 p-2 w-max min-w-full">
            <FloatSelectStatic
              label={t("filters.profession")}
              value={t("filters.all_professions")}
            />
            <FloatSelectStatic
              label={t("filters.rarity")}
              value={t("filters.all_rarities")}
            />
            <FloatSelectStatic
              label={t("filters.property")}
              value={t("filters.all_properties")}
            />
            <FloatSelectStatic
              label={t("filters.weapon")}
              value={t("filters.all_weapons")}
            />
            <FloatSelectStatic
              label={t("filters.mainAttr")}
              value={t("filters.all_mainAttrs")}
            />
            <FloatSelectStatic
              label={t("filters.subAttr")}
              value={t("filters.all_subAttrs")}
            />
            <GlassButton
              size="sm"
              variant="outline"
              isIconOnly
              tabIndex={-1}
              className="rounded-full! shrink-0 pointer-events-none"
              aria-label={t("common.clear")}
            >
              <svg
                className="w-4 h-4"
                fill="none"
                stroke="currentColor"
                viewBox="0 0 24 24"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"
                />
              </svg>
            </GlassButton>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 2xl:grid-cols-7 gap-3">
        {chars.map((char) => (
          <OperatorCard key={char.id} char={char} />
        ))}
      </div>

      <GuideMarker />
    </div>
  );
}
