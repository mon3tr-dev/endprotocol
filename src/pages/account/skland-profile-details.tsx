import { useTranslation } from "react-i18next";
import { Img } from "@/utils/imageLoader";
import { GlassButton, GlassSpinner } from "@/components/ui/glass";
import { CollapsibleText } from "@/components/ui/collapsible-text";
import type { SklandGameInfo, SklandUserInfo } from "@/utils/accountService";

/**
 * 森空岛用户资料详情（Modal 内容，数据来自 GET /web/v1/user）
 */
export function SklandProfileDetails({
  userInfo,
  gameList,
  isLoading,
  errorMessage,
  onRetry,
}: {
  userInfo?: SklandUserInfo;
  gameList: SklandGameInfo[];
  isLoading: boolean;
  errorMessage?: string;
  onRetry: () => void;
}) {
  const { t } = useTranslation();

  if (!userInfo) {
    if (isLoading) {
      return (
        <div className="flex items-center justify-center gap-3 py-10 text-sm text-muted">
          <GlassSpinner color="primary" size="sm" />
          {t("settings.account.loading")}
        </div>
      );
    }
    return (
      <div className="space-y-3 py-8 text-center">
        <p className="text-sm text-danger-text">
          {t("settings.account.skland_profile_failed")}
        </p>
        {errorMessage && (
          <p className="break-all text-xs text-muted">{errorMessage}</p>
        )}
        <GlassButton variant="outline" size="sm" onPress={onRetry}>
          {t("settings.account.retry")}
        </GlassButton>
      </div>
    );
  }

  // level 为 0 的游戏不展示
  const games = userInfo.scoreInfoList.filter((score) => score.level > 0);
  // gameId → 游戏图标（来自 GET /web/v1/game，等级接口返回的是等级图标）
  const gameIcons = new Map(
    gameList.map((game) => [game.gameId, game.iconUrl] as const),
  );
  const stats = userInfo.stats
    ? [
        {
          key: "follow",
          label: t("settings.account.skland_follow"),
          value: userInfo.stats.follow,
        },
        {
          key: "fans",
          label: t("settings.account.skland_fans"),
          value: userInfo.stats.fans,
        },
        {
          key: "liked",
          label: t("settings.account.skland_liked"),
          value: userInfo.stats.liked,
        },
        {
          key: "collect",
          label: t("settings.account.skland_collect"),
          value: userInfo.stats.collect,
        },
        {
          key: "comment",
          label: t("settings.account.skland_comment"),
          value: userInfo.stats.comment,
        },
        {
          key: "pub",
          label: t("settings.account.skland_publish"),
          value: userInfo.stats.pub,
        },
      ]
    : [];

  return (
    <div className="space-y-5">
      {/* 基本资料 */}
      <div className="flex items-center gap-4">
        {/* 挂件的透明开孔约为整图的 61%，102–104px 时正好套住 64px 头像 */}
        <div
          className={`relative flex shrink-0 items-center justify-center ${
            userInfo.pendant?.iconUrl ? "h-[104px] w-[104px]" : "h-16 w-16"
          }`}
        >
          <div className="h-16 w-16 overflow-hidden rounded-full border border-separator/60 bg-content2/30">
            {userInfo.avatar ? (
              <Img
                src={userInfo.avatar}
                alt={userInfo.nickname}
                className="h-full w-full object-cover"
              />
            ) : (
              <div className="flex h-full items-center justify-center text-lg font-semibold text-muted">
                S
              </div>
            )}
          </div>
          {/* 头像框（挂件）套在头像外侧；max-w-none 覆盖 img 的 max-width:100% 限制 */}
          {userInfo.pendant?.iconUrl && (
            <Img
              src={userInfo.pendant.iconUrl}
              alt={userInfo.pendant.title || ""}
              title={userInfo.pendant.title}
              transparentPlaceholder
              className="pointer-events-none absolute inset-0 h-full w-full max-w-none object-contain"
            />
          )}
        </div>
        <div className="min-w-0 flex-1 space-y-1">
          <p className="truncate text-base font-semibold text-foreground">
            {userInfo.nickname || t("settings.account.skland_account")}
          </p>
          <p className="truncate font-mono text-xs text-muted">
            {userInfo.showId || userInfo.id}
          </p>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
            {userInfo.latestIpLocation && (
              <span>
                {t("settings.account.skland_ip_location")}:{" "}
                {userInfo.latestIpLocation}
              </span>
            )}
            {userInfo.isCreator && (
              <span className="text-primary-text">
                {t("settings.account.skland_creator")}
              </span>
            )}
          </div>
        </div>
      </div>

      {userInfo.profile && (
        <div className="space-y-1.5">
          <h3 className="text-xs font-semibold uppercase text-muted">
            {t("settings.account.skland_bio")}
          </h3>
          <CollapsibleText
            text={userInfo.profile}
            lines={4}
            className="text-sm text-foreground/85"
          />
        </div>
      )}

      {/* 游戏等级（level 为 0 的游戏不显示） */}
      {games.length > 0 && (
        <div className="space-y-2">
          <h3 className="text-xs font-semibold uppercase text-muted">
            {t("settings.account.skland_game_levels")}
          </h3>
          <div className="grid gap-2 sm:grid-cols-2">
            {games.map((game) => {
              const iconUrl = gameIcons.get(game.gameId) || "";
              return (
                <div
                  key={game.gameId}
                  className="lg-material-row flex items-center gap-3 rounded-lg border border-separator/60 p-2.5"
                >
                  <div className="h-9 w-9 shrink-0 overflow-hidden rounded-md border border-separator/50 bg-content2/30">
                    {iconUrl ? (
                      <Img
                        src={iconUrl}
                        alt={game.gameName}
                        className="h-full w-full object-contain"
                      />
                    ) : (
                      <div className="flex h-full items-center justify-center text-xs font-semibold text-muted">
                        {game.gameName.charAt(0)}
                      </div>
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium text-foreground">
                      {game.gameName}
                    </p>
                    <p className="truncate text-xs text-muted">
                      {t("settings.account.skland_score")} {game.score}
                      {game.checkedDays > 0
                        ? ` · ${t("settings.account.skland_checked_days")} ${game.checkedDays}`
                        : ""}
                    </p>
                  </div>
                  {/* 等级用等级图标（scoreInfoList[].iconUrl）展示，替代 "Lv.x" 文字 */}
                  {game.iconUrl ? (
                    <Img
                      src={game.iconUrl}
                      alt={`Lv.${game.level}`}
                      title={`Lv.${game.level}`}
                      transparentPlaceholder
                      className="h-7 w-auto max-w-none shrink-0 object-contain"
                    />
                  ) : (
                    <span className="shrink-0 text-xs font-medium text-muted">
                      Lv.{game.level}
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* 社区数据 */}
      {stats.length > 0 && (
        <div className="space-y-2">
          <h3 className="text-xs font-semibold uppercase text-muted">
            {t("settings.account.skland_stats")}
          </h3>
          <div className="grid grid-cols-3 gap-2">
            {stats.map((item) => (
              <div
                key={item.key}
                className="rounded-lg border border-separator/60 bg-content2/20 px-2 py-2 text-center"
              >
                <p className="text-sm font-semibold tabular-nums text-foreground">
                  {item.value}
                </p>
                <p className="truncate text-[11px] text-muted">{item.label}</p>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
