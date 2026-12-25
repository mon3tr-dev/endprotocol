import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { GlassButton } from "@/components/ui/glass";
import { GameBadge, normalizeGameId } from "@/components/ui/game-badge";
import { ChevronDownIcon, InfoIcon, LinkIcon, UnlinkIcon } from "@/components/ui/app-icon";
import { Img } from "@/utils/imageLoader";
import { resolveServerLabel } from "@/types";
import { getGuideSelectedAccountId, guideSnapshot } from "@/data/guideSnapshot";
import { GUIDE_NOW_MS, GuideMarker } from "./shared";

type GuideRole = {
  roleId: string;
  nickname: string;
  level: number;
  serverId: string;
  game: string;
  avatarUrl: string;
  u8Authorized: boolean;
};

function RoleGroup({
  title,
  count,
  emptyLabel,
  children,
}: {
  title: string;
  count: number;
  emptyLabel: string;
  children: ReactNode;
}) {
  return (
    <section className="min-w-0 space-y-2">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <h3 className="text-xs font-semibold uppercase text-muted">{title}</h3>
        </div>
        <span className="text-xs tabular-nums text-muted">{count}</span>
      </div>
      {count === 0 ? (
        <p className="rounded-lg border border-dashed border-separator/70 px-3 py-5 text-center text-xs text-muted">
          {emptyLabel}
        </p>
      ) : (
        <div className="space-y-2">{children}</div>
      )}
    </section>
  );
}

function GameRoleRow({
  role,
  isBound,
  isActive,
  actionLabel,
  u8Authorized,
}: {
  role: GuideRole;
  isBound: boolean;
  isActive: boolean;
  actionLabel: string;
  u8Authorized?: boolean;
}) {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");

  return (
    <div className="lg-material-row flex min-w-0 flex-wrap items-center gap-3 rounded-lg border border-separator/60 p-2.5">
      <div className="h-10 w-10 shrink-0 overflow-hidden rounded-md border border-separator/50 bg-content2/30">
        {role.avatarUrl ? (
          <Img
            src={role.avatarUrl}
            alt={role.nickname}
            className="h-full w-full object-cover"
          />
        ) : (
          <div className="flex h-full items-center justify-center text-sm font-semibold text-muted">
            {role.nickname.charAt(0).toUpperCase()}
          </div>
        )}
      </div>
      <div className="min-w-[7rem] flex-1">
        <p className="truncate text-sm font-medium text-foreground">
          {role.nickname}
        </p>
        <div className="flex min-w-0 items-center gap-1.5">
          <GameBadge game={role.game} variant="short" />
          <p className="truncate text-xs text-muted">
            Lv.{role.level} · {resolveServerLabel(role.serverId, i18n.language)}
          </p>
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-end gap-2">
        {isBound ? (
          <GlassButton
            size="sm"
            variant={u8Authorized ? "outline" : "primary"}
            tabIndex={-1}
            className="pointer-events-none"
            startContent={
              u8Authorized ? (
                <svg
                  width={14}
                  height={14}
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth={2.5}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M20 6L9 17l-5-5" />
                </svg>
              ) : undefined
            }
          >
            {u8Authorized
              ? zh
                ? "抽卡已授权"
                : "Gacha on"
              : zh
                ? "授权抽卡"
                : "Authorize"}
          </GlassButton>
        ) : null}
        {isBound &&
          (isActive ? (
            <span className="rounded-full bg-success/15 px-2 py-1 text-[10px] font-semibold text-success-text">
              {zh ? "当前" : "ACTIVE"}
            </span>
          ) : (
            <GlassButton
              size="sm"
              variant="ghost"
              tabIndex={-1}
              className="pointer-events-none"
            >
              {zh ? "设为当前" : "Set active"}
            </GlassButton>
          ))}
        <GlassButton
          size="sm"
          variant={isBound ? "outline" : "primary"}
          tabIndex={-1}
          className="pointer-events-none"
          startContent={isBound ? <UnlinkIcon size={14} /> : <LinkIcon size={14} />}
        >
          {actionLabel}
        </GlassButton>
      </div>
    </div>
  );
}

/**
 * 账户管理页的静态模板：复刻真实 `pages/account.tsx` 的森空岛账户卡片
 * 与展开区（角色分组、绑定状态、抽卡授权），数据来自离线快照，全部静态展开。
 */
export default function GuideAccount() {
  const { t, i18n } = useTranslation();
  const currentAccountId = getGuideSelectedAccountId();
  const sklandAccounts = guideSnapshot.sklandAccounts;
  const groupsByUser = new Map(
    guideSnapshot.accountGroups.map((g) => [g.userId, g]),
  );
  const lastRefreshText = new Date(GUIDE_NOW_MS).toLocaleString(
    i18n.language === "zh" ? "zh-CN" : "en-US",
  );

  return (
    <div className="max-w-6xl mx-auto space-y-8 pb-12 relative">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 sm:gap-4">
        <div className="min-w-0">
          <h1 className="text-xl sm:text-2xl lg:text-3xl font-bold text-foreground tracking-tight">
            {t("settings.account.title")}
          </h1>
          <p className="text-foreground/70 mt-1.5 text-sm">
            {t("settings.account.subtitle")}
          </p>
        </div>
        <div className="flex gap-2 max-w-full overflow-x-auto scroll-touch [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          <GlassButton
            variant="ghost"
            tabIndex={-1}
            className="lg-material border border-separator/70 shrink-0 pointer-events-none"
          >
            {t("settings.account.refresh_data")}
          </GlassButton>
          <GlassButton
            variant="primary"
            tabIndex={-1}
            className="shrink-0 pointer-events-none"
          >
            {t("settings.account.add_account")}
          </GlassButton>
        </div>
      </div>

      <div className="text-sm text-muted/60">
        {t("settings.account.last_refresh")}: {lastRefreshText}
      </div>

      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-semibold text-foreground">
            {t("settings.account.skland_accounts")}
          </h2>
          <span className="text-xs text-muted">{sklandAccounts.length}</span>
        </div>

        <div className="space-y-3">
          {sklandAccounts.map((sklandAccount) => {
            const group = groupsByUser.get(sklandAccount.userId);
            const boundRoleDetails = group?.roles ?? [];
            const unboundRoleDetails = group?.unboundRoles ?? [];
            const boundByGame = {
              endfield: boundRoleDetails.filter(
                (role) => normalizeGameId(role.game) === "endfield",
              ),
              arknights: boundRoleDetails.filter(
                (role) => normalizeGameId(role.game) === "arknights",
              ),
            };
            const unboundByGame = {
              endfield: unboundRoleDetails.filter(
                (role) => normalizeGameId(role.game) === "endfield",
              ),
              arknights: unboundRoleDetails.filter(
                (role) => normalizeGameId(role.game) === "arknights",
              ),
            };
            const gamesInAccount = (["endfield", "arknights"] as const).filter(
              (game) =>
                boundByGame[game].length > 0 || unboundByGame[game].length > 0,
            );
            const visibleGames =
              gamesInAccount.length > 0
                ? gamesInAccount
                : (["endfield"] as const);
            const boundGames = (["endfield", "arknights"] as const).filter(
              (game) => boundByGame[game].length > 0,
            );
            const boundRoleCount = boundRoleDetails.length;

            return (
              <article
                key={sklandAccount.userId}
                className="lg-material overflow-hidden rounded-xl border shadow-sm border-separator/70"
              >
                <div className="flex w-full items-center gap-2 p-4 transition-colors lg-hoverable">
                  <div className="flex min-w-0 flex-1 items-center gap-3 text-left">
                    <div className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-primary/30 bg-primary/10 text-sm font-semibold text-primary-text">
                      {sklandAccount.avatar ? (
                        <Img
                          src={sklandAccount.avatar}
                          alt={sklandAccount.nickname || sklandAccount.userId}
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        "S"
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-semibold text-foreground">
                        {sklandAccount.nickname ||
                          t("settings.account.skland_account")}
                      </p>
                      <p className="truncate text-xs text-muted">
                        {sklandAccount.userId}
                      </p>
                    </div>
                    {boundGames.length > 0 ? (
                      <span className="flex shrink-0 items-center gap-1">
                        {boundGames.map((game) => (
                          <GameBadge key={game} game={game} variant="icon" size="md" />
                        ))}
                      </span>
                    ) : null}
                    <span className="hidden shrink-0 text-xs text-muted sm:block">
                      {t("settings.account.bound_role_count", {
                        count: boundRoleCount,
                      })}
                    </span>
                  </div>
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-separator/60 text-muted">
                    <InfoIcon size={16} />
                  </span>
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-separator/60 text-muted">
                    <svg
                      width={16}
                      height={16}
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth={2}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <path d="M3 6h18" />
                      <path d="M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2" />
                      <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
                      <path d="M10 11v6M14 11v6" />
                    </svg>
                  </span>
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-muted">
                    <ChevronDownIcon
                      size={18}
                      className="transition-transform duration-300 ease-out rotate-180"
                    />
                  </span>
                </div>

                <div className="lg-material-sub grid overflow-hidden border-t border-separator/60 opacity-100">
                  <div className="min-h-0 overflow-hidden">
                    <div className="p-4 sm:p-5">
                      <div className="space-y-5">
                        {visibleGames.map((game) => (
                          <div key={game} className="space-y-3">
                            {visibleGames.length > 1 ? (
                              <div className="flex items-center gap-2 border-b border-separator/60 pb-2">
                                <GameBadge game={game} variant="full" size="md" />
                              </div>
                            ) : null}
                            <div className="grid gap-5 lg:grid-cols-2">
                              <RoleGroup
                                title={t("settings.account.bound_game_roles")}
                                count={boundByGame[game].length}
                                emptyLabel={t("settings.account.no_bound_game_roles")}
                              >
                                {boundByGame[game].map((role) => (
                                  <GameRoleRow
                                    key={`${sklandAccount.userId}:${role.serverId}:${role.roleId}`}
                                    role={role}
                                    isBound
                                    isActive={currentAccountId === role.roleId}
                                    actionLabel={t("settings.account.unbind_role")}
                                    u8Authorized={role.u8Authorized}
                                  />
                                ))}
                              </RoleGroup>
                              <RoleGroup
                                title={t("settings.account.unbound_game_roles")}
                                count={unboundByGame[game].length}
                                emptyLabel={t("settings.account.no_unbound_game_roles")}
                              >
                                {unboundByGame[game].map((role) => (
                                  <GameRoleRow
                                    key={`${sklandAccount.userId}:${role.serverId}:${role.roleId}`}
                                    role={role}
                                    isBound={false}
                                    isActive={false}
                                    actionLabel={t("settings.account.bind_role")}
                                  />
                                ))}
                              </RoleGroup>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      </section>

      <GuideMarker />
    </div>
  );
}
