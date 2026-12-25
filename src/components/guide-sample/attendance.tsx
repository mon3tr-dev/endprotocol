import { useTranslation } from "react-i18next";
import {
  GlassButton,
  GlassCard,
  GlassSwitch,
} from "@/components/ui/glass";
import { AccountNameLine } from "@/components/ui/game-badge";
import { Img } from "@/utils/imageLoader";
import { resolveServerLabel } from "@/types";
import {
  AttendanceRewards,
} from "@/components/cards/attendance/attendance-rewards";
import { rewardAt } from "@/components/cards/attendance";
import {
  getGuideRole,
  guideSnapshot,
  type GuideAttendanceData,
} from "@/data/guideSnapshot";
import { GuideMarker } from "./shared";

function BatchIcon() {
  return (
    <svg
      className="w-4 h-4"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
    >
      <path
        strokeLinecap="round"
        strokeLinejoin="round"
        d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2"
      />
      <path
        strokeLinecap="round"
        strokeLinejoin="round"
        d="M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2"
      />
      <path strokeLinecap="round" strokeLinejoin="round" d="M9 14l2 2 4-4" />
    </svg>
  );
}

function RewardSummary({
  label,
  reward,
  claimed,
}: {
  label: string;
  reward: { name: string; icon: string; count: number } | null;
  claimed: boolean;
}) {
  return (
    <div className="min-w-0">
      <p className="text-xs text-muted mb-1.5">{label}</p>
      {reward ? (
        <div className={`flex items-center gap-2.5 ${claimed ? "opacity-45" : ""}`}>
          <div className="relative w-10 h-10 shrink-0">
            <Img
              src={reward.icon}
              alt={reward.name}
              className="w-full h-full object-contain rounded"
            />
            {claimed && (
              <div className="absolute inset-0 flex items-center justify-center">
                <svg
                  className="w-7 h-7 text-default-700"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth={3}
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    d="M5 13l4 4L19 7"
                  />
                </svg>
              </div>
            )}
          </div>
          <div className="min-w-0 leading-tight">
            <p className="text-sm font-medium truncate">{reward.name}</p>
            <p className="text-xs text-muted">x{reward.count}</p>
          </div>
        </div>
      ) : (
        <p className="text-xs text-muted">--</p>
      )}
    </div>
  );
}

/**
 * 每日签到页的静态模板：今日/明日奖励、签到状态、自动签到开关、
 * 角色切换与真实 `AttendanceRewards` 月历奖励表，全部来自离线快照。
 */
export default function GuideAttendance() {
  const { t, i18n } = useTranslation();
  const attendance = guideSnapshot.attendance;
  const roleId = attendance.defaultRoleId;
  const data: GuideAttendanceData | undefined = attendance.byRoleId[roleId];
  const account = getGuideRole(roleId);

  const roleOptions = attendance.roleIds
    .map((id) => getGuideRole(id))
    .filter((a): a is NonNullable<typeof a> => Boolean(a));

  const todayReward = rewardAt(data ?? null, data?.todayIndex ?? null);
  const tomorrowReward = rewardAt(data ?? null, data?.tomorrowIndex ?? null);
  const signedToday = Boolean(data?.hasToday);
  const autoSign = attendance.autoSignRoleIds.includes(roleId);

  return (
    <div className="max-w-6xl mx-auto space-y-6 pb-12">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-2xl lg:text-3xl font-bold text-foreground tracking-tight">
            {t("sidebar.attendance")}
          </h1>
          {account ? (
            <p className="text-foreground/70 mt-1.5 text-sm">
              <AccountNameLine game={account.game}>
                {account.nickname}
              </AccountNameLine>
              {" · "}
              {resolveServerLabel(account.server, i18n.language)} · Lv.
              {account.level}
            </p>
          ) : null}
        </div>

        <GlassButton
          variant="secondary"
          size="md"
          tabIndex={-1}
          className="shrink-0 pointer-events-none"
          startContent={<BatchIcon />}
        >
          {t("card:attendance_batch_sign")}
        </GlassButton>
      </div>

      <GlassCard className="p-4 sm:p-6 border border-separator/90">
        <div className="flex flex-col gap-5 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex gap-4 sm:gap-6">
            <RewardSummary
              label={t("card:attendance_today")}
              reward={todayReward}
              claimed={signedToday}
            />
            <div className="w-px bg-separator self-stretch" />
            <RewardSummary
              label={t("card:attendance_tomorrow")}
              reward={tomorrowReward}
              claimed={false}
            />
          </div>

          <div className="flex flex-col sm:flex-row sm:items-center gap-3">
            <span
              className={`text-sm font-medium ${
                signedToday ? "text-success-text" : "text-warning-text"
              }`}
            >
              {t(
                signedToday
                  ? "card:attendance_signed"
                  : "card:attendance_not_signed",
              )}
            </span>
            <div className="flex flex-col sm:flex-row gap-2">
              <GlassButton
                variant="primary"
                size="md"
                tabIndex={-1}
                className="w-full sm:w-auto pointer-events-none"
              >
                {signedToday
                  ? t("card:attendance_already_signed")
                  : t("card:attendance_sign_btn")}
              </GlassButton>
              <GlassButton
                variant="secondary"
                size="md"
                tabIndex={-1}
                className="w-full sm:w-auto pointer-events-none"
              >
                {t("card:attendance_refresh")}
              </GlassButton>
            </div>
          </div>
        </div>

        <div className="mt-5 pt-4 border-t border-separator flex items-center justify-between gap-4">
          <div className="min-w-0">
            <p className="text-sm font-medium">{t("card:attendance_auto_sign")}</p>
            <p className="text-xs text-muted">
              {t("card:attendance_auto_sign_persist_hint")}
            </p>
          </div>
          <GlassSwitch isSelected={autoSign} className="pointer-events-none">
            <GlassSwitch.Control>
              <GlassSwitch.Thumb />
            </GlassSwitch.Control>
          </GlassSwitch>
        </div>

        {roleOptions.length > 1 ? (
          <div className="mt-5 pt-4 border-t border-separator">
            <p className="text-xs text-muted mb-2">
              {t("card:attendance_select_account")}
            </p>
            <div className="flex flex-wrap gap-2">
              {roleOptions.map((role) => {
                const active = role.id === roleId;
                return (
                  <div
                    key={role.id}
                    className={`flex items-center gap-2 rounded-xl border px-3 py-1.5 text-xs ${
                      active
                        ? "border-primary text-foreground"
                        : "border-separator text-muted"
                    }`}
                  >
                    <span className="flex items-center">
                      <AccountNameLine game={role.game}>
                        {role.nickname}
                      </AccountNameLine>
                    </span>
                    <span className="opacity-70">
                      {resolveServerLabel(role.server, i18n.language)}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        ) : null}
      </GlassCard>

      <GlassCard className="p-4 sm:p-6 border border-separator/90">
        <AttendanceRewards attendanceData={data ?? null} />
      </GlassCard>

      <GuideMarker />
    </div>
  );
}
