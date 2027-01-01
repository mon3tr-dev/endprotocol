import { useTranslation } from "react-i18next";
import { Img } from "@/utils/imageLoader";
import { CheckStatus } from "@/components/check-status";
import { GameBadge } from "@/components/ui/game-badge";
import { GlassButton } from "@/components/ui/glass";
import { LinkIcon, UnlinkIcon } from "@/components/ui/app-icon";
import { resolveServerLabel } from "@/types";
import type { RoleDisplayInfo } from "@/utils/accountService";

export function GameRoleRow({  role,
  isBound,
  isActive,
  actionLabel,
  isBusy,
  isDisabled,
  onSetActive,
  onAction,
  u8Authorized,
  isAuthBusy,
  onAuthorizeU8,
  onRevokeU8,
}: {
  role: RoleDisplayInfo;
  isBound: boolean;
  isActive: boolean;
  actionLabel: string;
  isBusy: boolean;
  isDisabled: boolean;
  onSetActive?: () => void;
  onAction: () => void;
  /** 该角色是否已授权 u8token（抽卡令牌）；仅已绑定角色会传 */
  u8Authorized?: boolean;
  isAuthBusy?: boolean;
  onAuthorizeU8?: () => void;
  onRevokeU8?: () => void;
}) {
  const { i18n } = useTranslation();
  const zh = i18n.language === "zh";
  const showU8Actions = isBound && Boolean(onAuthorizeU8 || onRevokeU8);

  return (
    /*
     * 行内布局（窄屏关键）：
     * 右侧按钮区是 `shrink-0`，在 Android 窄屏（卡片内可用宽度约 338px）下
     * 「授权抽卡 + 设为当前 + 解绑」三个按钮实测宽 263px，会把昵称列**压成 0 宽**
     * —— 名字整条消失（两个按钮时也只剩 25px，显示成「S…」）。
     * 修法：① 整行允许换行（`flex-wrap`），空间不够时按钮区整体落到第二行；
     * ② 给昵称列 `min-w-[7rem]`（本注释原先就写着这个意图，但代码里一直没写），
     * 保证它永远至少 112px，名字读得出来。按钮区自身的 `flex-wrap`
     * 继续负责把多个按钮在第二行里排布。
     */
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
          {/* 游戏标识：终末地与明日方舟的账户数据来源不同，必须能一眼分清 */}
          <GameBadge game={role.game} variant="short" />
          <p className="truncate text-xs text-muted">
            Lv.{role.level} · {resolveServerLabel(role.serverId, i18n.language)}
          </p>
        </div>
        {/*
          验证抽卡授权时把「已等了几秒」显示在角色行里：这一步要串两次
          鹰角通行证接口，慢的时候十几秒，只有转圈会被当成卡死。
        */}
        {isAuthBusy && <CheckStatus active scope="u8" className="mt-1" />}
      </div>
      {/*
        按钮区：窄容器下允许换行，与上面的 `min-w-[7rem]` 配合 ——
        外层 `flex-wrap` 会把整块推到第二行，块内的 `flex-wrap` 再排布按钮。
      */}
      <div className="flex flex-wrap items-center justify-end gap-2">
        {/*
          「抽卡」只占一个按钮：未授权时是实心「授权抽卡」，已授权时变成带勾的
          描边按钮（再点即取消）。原先「已授权抽卡」徽标 +「取消授权」按钮 +
          「设为当前」+「解绑」四个控件挤在一行，会把昵称压成一两个字。
        */}
        {showU8Actions && (
          <GlassButton
            size="sm"
            variant={u8Authorized ? "outline" : "primary"}
            isDisabled={isDisabled}
            isLoading={isAuthBusy}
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
            onPress={u8Authorized ? onRevokeU8 : onAuthorizeU8}
            aria-label={
              u8Authorized
                ? zh
                  ? "已授权抽卡，点击取消"
                  : "Gacha authorized, click to revoke"
                : zh
                  ? "授权访问抽卡记录"
                  : "Authorize gacha record access"
            }
            title={
              u8Authorized
                ? zh
                  ? "点击取消授权"
                  : "Click to revoke"
                : zh
                  ? "点击授权抽卡"
                  : "Click to authorize"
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
        )}
        {isBound &&
          (isActive ? (
            <span className="rounded-full bg-success/15 px-2 py-1 text-[10px] font-semibold text-success-text">
              {i18n.language === "zh" ? "当前" : "ACTIVE"}
            </span>
          ) : (
            <GlassButton
              size="sm"
              variant="ghost"
              isDisabled={isDisabled}
              onPress={onSetActive}
              aria-label={
                i18n.language === "zh"
                  ? "设为当前游戏账户"
                  : "Set as active game account"
              }
            >
              {i18n.language === "zh" ? "设为当前" : "Set active"}
            </GlassButton>
          ))}
        <GlassButton
          size="sm"
          variant={isBound ? "outline" : "primary"}
          isDisabled={isDisabled}
          isLoading={isBusy}
          startContent={
            isBound ? <UnlinkIcon size={14} /> : <LinkIcon size={14} />
          }
          onPress={onAction}
          aria-label={actionLabel}
        >
          {actionLabel}
        </GlassButton>
      </div>
    </div>
  );
}
