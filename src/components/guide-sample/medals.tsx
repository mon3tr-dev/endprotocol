import { useTranslation } from "react-i18next";
import { MedalBrowser } from "@/components/cards/achievement/medal-browser";
import { guideSnapshot } from "@/data/guideSnapshot";
import { GuideMarker } from "./shared";

/**
 * 蚀刻章页的静态模板：直接复用真实的 `MedalBrowser`（纯本地状态，
 * 不发起任何接口请求），数据来自离线快照里的 138 枚蚀刻章。
 */
export default function GuideMedals() {
  const { t } = useTranslation();
  const medals = guideSnapshot.endfield.medals;

  return (
    <div className="max-w-6xl mx-auto h-full flex flex-col">
      <div className="mb-4 shrink-0">
        <h1 className="text-2xl lg:text-3xl font-bold text-foreground tracking-tight">
          {t("sidebar.medals")}
        </h1>
        <p className="text-foreground/70 mt-1.5 text-sm">
          {medals.length} {t("sidebar.medals")}
        </p>
      </div>

      <div className="flex-1 min-h-0 flex flex-col">
        <MedalBrowser medals={medals} />
      </div>

      <GuideMarker />
    </div>
  );
}
