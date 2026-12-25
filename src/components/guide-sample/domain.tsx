import { useTranslation } from "react-i18next";
import { GlassCard } from "@/components/ui/glass";
import { Img } from "@/utils/imageLoader";
import {
  formatDateTime,
  formatMoney,
  getMoneyName,
} from "@/components/cards/domain-info/domain-shared";
import { getGuideRole, guideSnapshot } from "@/data/guideSnapshot";
import {
  GuideAccountButton,
  GuideMarker,
  GuidePageHeading,
  GuideRefreshButton,
  guidePercent,
} from "./shared";

/**
 * 地区信息页的静态模板：区域切换胶囊、概览（区域 / 等级 / 调度券）
 * 与据点卡片列表，数据来自离线快照里的两个终末地地区。
 */
export default function GuideDomain() {
  const { t, i18n } = useTranslation();
  const domains = guideSnapshot.endfield.domains;
  const domain = domains[0];
  const account = getGuideRole(guideSnapshot.selectedAccountId);
  const settlements = domain?.settlements ?? [];
  const moneyName =
    getMoneyName(domain?.domainId, i18n.language) || t("domain_page.money");

  return (
    <div className="max-w-6xl mx-auto pb-6">
      <GuidePageHeading
        iconKey="map"
        title={t("sidebar.domain")}
        subtitle={t("domain_page.subtitle")}
        actions={
          <>
            {account ? (
              <GuideAccountButton game={account.game} name={account.nickname} />
            ) : null}
            <GuideRefreshButton />
          </>
        }
      />

      <div className="space-y-5">
        {/* 区域切换胶囊（静态指示器停在第一个区域） */}
        {domains.length > 1 ? (
          <div className="relative w-full max-w-2xl mx-auto rounded-full p-1.5 flex lg-control border border-separator/70">
            <span
              aria-hidden
              className="pointer-events-none absolute top-1.5 bottom-1.5 left-1.5 rounded-full lg-control border border-primary/50"
              style={{
                width: `calc((100% - 0.75rem) / ${domains.length})`,
                transform: "translateX(0%)",
              }}
            />
            {domains.map((d, idx) => {
              const active = idx === 0;
              return (
                <div
                  key={d.domainId}
                  className={`relative z-10 flex-1 h-10 rounded-full text-sm lg:text-base font-semibold flex items-center justify-center gap-2 min-w-0 ${
                    active
                      ? "text-primary-text"
                      : "text-foreground/70"
                  }`}
                >
                  <span className="truncate max-w-[60%]">
                    {d.name || t("common.unknown")}
                  </span>
                  <span className="shrink-0 text-xs lg:text-sm opacity-80">
                    Lv.{d.level ?? "--"}
                  </span>
                </div>
              );
            })}
          </div>
        ) : null}

        {/* 概览 */}
        {domain ? (
          <>
            <GlassCard className="p-4 lg:p-5 border border-separator/90">
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                <div className="col-span-2 lg:col-span-1 min-w-0 flex flex-col justify-center">
                  <p className="text-xs text-muted mb-1">
                    {t("domain_page.domain")}
                  </p>
                  <p className="text-lg font-semibold text-foreground truncate">
                    {domain.name || t("common.unknown")}
                  </p>
                </div>
                <div className="min-w-0 flex flex-col justify-center">
                  <p className="text-xs text-muted mb-1">
                    {t("card:domain_info_level")}
                  </p>
                  <p className="text-2xl lg:text-3xl font-bold text-foreground font-mono leading-none">
                    {domain.level ?? "--"}
                  </p>
                </div>
                <div className="col-span-2 min-w-0 flex flex-col justify-center gap-2">
                  <div className="flex items-baseline justify-between gap-2 min-w-0">
                    <p className="text-xs text-muted truncate">{moneyName}</p>
                    <p className="text-sm font-mono text-foreground shrink-0">
                      {formatMoney(domain.moneyMgr?.count)}
                      <span className="text-muted">
                        /{formatMoney(domain.moneyMgr?.total)}
                      </span>
                    </p>
                  </div>
                  <div className="h-1.5 rounded-full lg-inset overflow-hidden">
                    <div
                      className="h-full rounded-full bg-gradient-to-r from-success/70 to-success"
                      style={{
                        width: `${guidePercent(
                          Number(domain.moneyMgr?.count) || 0,
                          Number(domain.moneyMgr?.total) || 0,
                        )}%`,
                      }}
                    />
                  </div>
                </div>
              </div>
            </GlassCard>

            {/* 据点 */}
            <section className="space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold uppercase text-muted">
                  {t("card:domain_info_settlements")}
                </h2>
                <span className="text-xs tabular-nums text-muted">
                  {settlements.length}
                </span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3">
                {settlements.map((s) => {
                  const expPct = guidePercent(
                    Number(s.exp) || 0,
                    Number(s.expToLevelUp) || 0,
                  );
                  const moneyPct = guidePercent(
                    Number(s.remainMoney) || 0,
                    Number(s.moneyMax) || 0,
                  );
                  return (
                    <GlassCard
                      key={s.id}
                      className="p-3.5 border border-separator/80 min-w-0"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        {s.officerCharAvatar ? (
                          <Img
                            src={s.officerCharAvatar}
                            alt={s.officerCharIds ?? ""}
                            className="w-10 h-10 rounded-lg border border-separator shrink-0 avatar-feather"
                          />
                        ) : (
                          <div className="w-10 h-10 rounded-lg border border-separator/60 bg-content2/30 flex items-center justify-center text-xs font-semibold text-muted shrink-0">
                            {(s.name ?? "?").charAt(0)}
                          </div>
                        )}
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <p className="text-sm font-medium text-foreground truncate">
                              {s.name ?? "--"}
                            </p>
                            {s.isFinalMaxLevel ? (
                              <span className="shrink-0 text-[10px] font-semibold text-success-text">
                                MAX
                              </span>
                            ) : null}
                          </div>
                          <p className="text-xs text-muted">
                            {t("card:domain_info_settlement_level")} Lv.
                            {s.level ?? "--"}
                          </p>
                        </div>
                      </div>

                      <div className="mt-3 space-y-2.5">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="text-[11px] text-muted shrink-0 w-16 truncate">
                            {moneyName}
                          </span>
                          <div className="flex-1 min-w-0 h-1.5 rounded-full lg-inset overflow-hidden">
                            <div
                              className="h-full rounded-full bg-gradient-to-r from-success/70 to-success"
                              style={{ width: `${moneyPct}%` }}
                            />
                          </div>
                          <span className="text-[11px] text-foreground font-mono shrink-0">
                            {formatMoney(s.remainMoney)}
                            <span className="text-muted">
                              /{formatMoney(s.moneyMax)}
                            </span>
                          </span>
                        </div>
                        {!s.isFinalMaxLevel && Number(s.expToLevelUp) > 0 ? (
                          <div className="flex items-center gap-2 min-w-0">
                            <span className="text-[11px] text-muted shrink-0 w-16">
                              {t("card:domain_info_settlement_exp")}
                            </span>
                            <div className="flex-1 min-w-0 h-1.5 rounded-full lg-inset overflow-hidden">
                              <div
                                className="h-full rounded-full bg-gradient-to-r from-primary/70 to-primary"
                                style={{ width: `${expPct}%` }}
                              />
                            </div>
                            <span className="text-[11px] text-foreground font-mono shrink-0">
                              {formatMoney(s.exp)}
                              <span className="text-muted">
                                /{formatMoney(s.expToLevelUp)}
                              </span>
                            </span>
                          </div>
                        ) : null}
                        <div className="flex items-center justify-between text-[11px] text-muted pt-0.5 border-t border-separator/50">
                          <span>{t("card:domain_info_settlement_last_tick")}</span>
                          <span className="font-mono">
                            {formatDateTime(s.lastTickTime)}
                          </span>
                        </div>
                      </div>
                    </GlassCard>
                  );
                })}
              </div>
            </section>
          </>
        ) : null}
      </div>

      <GuideMarker />
    </div>
  );
}
